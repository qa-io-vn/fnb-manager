import {
	createMemoryStorage,
	createZaloCustomerSessionClient,
} from "@fnb/zalo-mini";
import {
	createRestOrderingClient,
	type OrderingClient,
	type PaymentMethod,
} from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";
import { DEMO_POLICY_VERSION } from "./fixtures";
import {
	DEMO_ORDERING_STORE,
	DEMO_SIZES,
	DEMO_ZONE_IDS,
} from "./ordering-fixtures";
import { createOrderingWorld } from "./ordering-world";
import { createDemoWorld, DEMO_DEFAULTS, demoSettingsFrom } from "./world";

// Test design (ISTQB) for the demo world's iPOS bill step (ADR-079), the stand-in the customer app's component and
// browser tests run on: it answers as pgTAP 330 to 335 prove the server does.
// - equivalence partitions of the store: native (regression: online methods, no step) and iPOS with the step (the
//   counter method only, takeaway at the counter allowed, an online method refused payment_not_allowed);
// - state transitions at the till: accepted → preparing → ready, "Bắt đầu giao" and "Hoàn thành" held until the bill
//   is saved, out → delivered with the stamps credited at once (the bill within 1.000đ) or pending (beyond it), then
//   held or reversed by the nightly match or a manager;
// - decision table of the stamps' line: a member waiting, credited with the drinks counted, pending, held, reversed;
//   a visitor not_member; a cancelled member's order none; an order without the step null;
// - the URL switch: `?till=ipos` turns the step on, nothing else does.

const CAKE = DEMO_SIZES.bananaCake; // 25 000, not counted for stamps
const LOTUS = DEMO_SIZES.lotusTea; // 49 000, a drink

async function setup(options: {
	readonly member?: boolean;
	readonly till?: boolean;
	readonly online?: boolean;
	readonly takeaway?: boolean;
}) {
	const member = options.member ?? true;
	const world = createDemoWorld({
		...DEMO_DEFAULTS,
		member,
		delivery: "free",
		tillBill: options.till ?? true,
	});
	const ordering = createOrderingWorld(
		world.now,
		null,
		options.online ?? false,
		member,
		true,
		options.takeaway ?? false,
		undefined,
		true,
		false,
		"free",
		() => DEMO_POLICY_VERSION,
		true,
		true,
		options.till ?? true,
	);
	world.extend(ordering);
	const sessions = createZaloCustomerSessionClient({
		endpoint: "demo",
		brandKey: "brand-1",
		publishableKey: "demo",
		storage: createMemoryStorage(),
		getAccessToken: async () => "mock-zalo-access-token",
		fetch: world.sessionFetch,
		now: world.now,
	});
	const state = await sessions.connect();
	if (state.status !== "ready") throw new Error("no session");
	const client: OrderingClient = createRestOrderingClient(
		world.rest(state.session.accessToken),
	);
	let requests = 0;
	const place = (
		type: "delivery" | "takeaway" = "delivery",
		payment: PaymentMethod = "counter",
		lines: readonly { size: string; qty: number }[] = [{ size: LOTUS, qty: 2 }],
		total = 98_000,
	) => {
		requests += 1;
		return client.placeOrder({
			request_id: `12345678-1234-4234-8234-${String(requests).padStart(12, "0")}`,
			store: DEMO_ORDERING_STORE,
			type,
			lines,
			payment,
			expected_total: total,
			...(type === "delivery"
				? {
						delivery: {
							zone: DEMO_ZONE_IDS.whole,
							address: "Tòa Mẫu A, căn 12.05",
							receiver_name: "Khách Mẫu",
							receiver_phone: "0912 345 678",
							note: null,
							policy_version: DEMO_POLICY_VERSION,
						},
					}
				: {}),
		});
	};
	const read = async (id: string) => {
		const answer = await client.order(id);
		if (answer.state !== "ok") throw new Error("no order");
		return answer.order;
	};
	return { client, till: ordering.till, place, read };
}

describe("the store of the step", () => {
	it("is turned on by ?till=ipos only", () => {
		expect(demoSettingsFrom("?till=ipos").tillBill).toBe(true);
		expect(demoSettingsFrom("").tillBill).toBe(false);
		expect(demoSettingsFrom("?till=native").tillBill).toBe(false);
	});

	it("says its till and takes the counter method only, even where online ways are configured", async () => {
		const { client } = await setup({ online: true });
		const menu = await client.menu(DEMO_ORDERING_STORE, null);
		expect(menu.ordering).toMatchObject({
			tillMode: "ipos",
			tillBill: "required",
			paymentMethods: ["counter"],
		});
	});

	it("refuses an online way to pay and takes a takeaway at the counter", async () => {
		const { place } = await setup({ online: true, takeaway: true });
		expect(await place("takeaway", "zalo_checkout")).toMatchObject({
			state: "refused",
			refusal: "payment_not_allowed",
		});
		const takeaway = await place("takeaway", "counter");
		expect(takeaway.state).toBe("placed");
		expect(takeaway.order?.tillBillRequired).toBe(true);
	});

	it("leaves a native store as it was (regression)", async () => {
		const { client, place, read } = await setup({ till: false });
		const menu = await client.menu(DEMO_ORDERING_STORE, null);
		expect(menu.ordering).toMatchObject({
			tillMode: "native",
			tillBill: "off",
		});
		const placed = await place();
		const order = await read(placed.order?.id ?? "");
		expect(order.tillBillRequired).toBe(false);
		expect(order.stamps).toBeNull();
	});
});

describe("the step at the till", () => {
	it("holds 'Bắt đầu giao' until the bill, then credits a member's drinks once delivered", async () => {
		const { place, till, read } = await setup({});
		const placed = await place();
		const id = placed.order?.id ?? "";
		expect(placed.order?.tillBillRequired).toBe(true);
		expect((await read(id)).stamps).toEqual({
			card: "phone",
			member: true,
			state: "waiting",
			stamps: 0,
		});
		till.act("start");
		till.act("done");
		expect(till.act("ship")).toBe("ready");
		expect(till.saveBill("001234")).toBe(true);
		expect(till.act("ship")).toBe("out_for_delivery");
		expect((await read(id)).stamps?.state).toBe("waiting");
		expect(till.act("deliver")).toBe("completed");
		expect((await read(id)).stamps).toEqual({
			card: "phone",
			member: true,
			state: "credited",
			stamps: 2,
		});
		till.matchBill("reversed");
		expect((await read(id)).stamps?.state).toBe("reversed");
	});

	it.each([
		[97_000, "credited"],
		[99_000, "credited"],
		[96_999, "pending"],
		[99_001, "pending"],
	])(
		"a bill of %d against 98.000đ leaves the stamps %s",
		async (total, state) => {
			const { place, till, read } = await setup({});
			const placed = await place();
			till.act("start");
			till.act("done");
			till.saveBill("001234", total);
			till.act("ship");
			till.act("deliver");
			expect((await read(placed.order?.id ?? "")).stamps?.state).toBe(state);
		},
	);

	it("holds a takeaway's 'Hoàn thành' until the bill", async () => {
		const { place, till } = await setup({ takeaway: true });
		await place("takeaway", "counter", [{ size: CAKE, qty: 1 }], 25_000);
		till.act("start");
		till.act("done");
		till.act("pay");
		expect(till.act("complete")).toBe("ready");
		till.saveBill("0007");
		expect(till.act("complete")).toBe("completed");
	});

	it("tells a visitor they earn nothing, and a cancelled member's order none", async () => {
		const visitor = await setup({ member: false });
		const placed = await visitor.place();
		expect((await visitor.read(placed.order?.id ?? "")).stamps).toMatchObject({
			member: false,
			state: "not_member",
		});
		const member = await setup({});
		const other = await member.place();
		member.till.act("cancel");
		expect((await member.read(other.order?.id ?? "")).stamps?.state).toBe(
			"none",
		);
		expect(member.till.saveBill("001234")).toBe(false);
	});

	it("holds the stamps when the nightly match flags the bill", async () => {
		const { place, till, read } = await setup({});
		const placed = await place();
		till.act("start");
		till.act("done");
		till.saveBill("001234", 90_000);
		till.act("ship");
		till.act("deliver");
		expect((await read(placed.order?.id ?? "")).stamps?.state).toBe("pending");
		till.matchBill("held");
		expect((await read(placed.order?.id ?? "")).stamps?.state).toBe("held");
		till.matchBill("credited");
		expect((await read(placed.order?.id ?? "")).stamps?.state).toBe("credited");
	});
});
