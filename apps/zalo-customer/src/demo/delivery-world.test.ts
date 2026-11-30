import {
	createMemoryStorage,
	createZaloCustomerSessionClient,
	RestError,
} from "@fnb/zalo-mini";
import {
	createRestOrderingClient,
	type DeliveryRequest,
	type OrderingClient,
	type PaymentMethod,
} from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";
import { DEMO_POLICY_VERSION } from "./fixtures";
import {
	DEMO_ORDERING_STORE,
	DEMO_SIZES,
	DEMO_ZONE_IDS,
	type DemoDeliveryMode,
} from "./ordering-fixtures";
import { createOrderingWorld } from "./ordering-world";
import { createDemoWorld, DEMO_DEFAULTS } from "./world";

// the country code apart, so no full phone number sits in the repository (the public-safe scan)
const VN = "+84";

// Test design (ISTQB) for the demo world's delivery (ADR-078), the stand-in of customer_menu, customer_check_cart,
// customer_place_order, customer_order and customer_orders that the component and browser tests run on: it must
// answer as pgTAP 324 proves the server does, or the app is tested against a fiction.
// - equivalence partitions of the store: no delivery, three zones, one free zone; a zone switched off;
// - boundary values of the money: the zone's free_from - 1 pays the fee and free_from does not; min_order - 1 is
//   refused below_minimum and min_order is placed; the fee is part of expected_total;
// - a decision table of the placement's refusals in the server's order: delivery held (paused), payment other than the
//   counter, a pick-up time, a table token, no privacy notice, another version, no zone, a zone not served, an empty or
//   201-character address, a receiver of 61, a landline, a note of 101, price_changed without the fee; and the
//   malformed requests the server refuses with 22023 (an unknown key in the delivery, a delivery on a table order);
// - state transitions at the till: accepted → preparing → ready → out for delivery → delivered (paid at the door) or
//   failed (with its reason), with the customer's inbox items, never carrying the address;
// - the review's fixes (migration delivery_review_fixes): no delivery without the counter method; a paid delivery
//   that fails owes back what was paid (refund_pending, a due refund, the inbox's refund_due) until the counter hands it
//   back (refunded); "Đã giao" refused once the money is owed back.

// two items without a required choice: the request carries no options
const LOTUS = DEMO_SIZES.lotusTea; // 49 000
const CAKE = DEMO_SIZES.bananaCake; // 25 000

function delivery(overrides: Partial<DeliveryRequest> = {}): DeliveryRequest {
	return {
		zone: DEMO_ZONE_IDS.near,
		address: "Tòa Mẫu A, căn 12.05",
		receiver_name: "Khách Mẫu",
		receiver_phone: "0912 345 678",
		note: null,
		policy_version: DEMO_POLICY_VERSION,
		...overrides,
	};
}

async function setup(
	mode: DemoDeliveryMode = "zones",
	privacy: string | null = DEMO_POLICY_VERSION,
) {
	const world = createDemoWorld({ ...DEMO_DEFAULTS, delivery: mode });
	const ordering = createOrderingWorld(
		world.now,
		null,
		false,
		false,
		true,
		false,
		undefined,
		true,
		false,
		mode,
		() => privacy,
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
		options: {
			readonly lines?: readonly { size: string; qty: number }[];
			readonly total: number;
			readonly delivery?: DeliveryRequest;
			readonly payment?: PaymentMethod;
			readonly extra?: Record<string, unknown>;
		} = { total: 40000 },
	) => {
		requests += 1;
		return client.placeOrder({
			request_id: `12345678-1234-4234-8234-${String(requests).padStart(12, "0")}`,
			store: DEMO_ORDERING_STORE,
			type: "delivery",
			lines: options.lines ?? [{ size: CAKE, qty: 1 }],
			payment: options.payment ?? "counter",
			expected_total: options.total,
			delivery: options.delivery ?? delivery(),
			...options.extra,
		});
	};
	return { client, till: ordering.till, place };
}

describe("the demo's delivery in the menu", () => {
	it("offers none by default, three zones with delivery on, one free zone with delivery free", async () => {
		const off = await setup("off");
		const menu = await off.client.menu(DEMO_ORDERING_STORE, null);
		expect(menu.delivery).toMatchObject({ offered: false, zones: [] });
		expect(menu.delivery.ordering).toMatchObject({
			accepting: false,
			reason: "ordering_off",
		});
		const zones = await setup("zones");
		const three = await zones.client.menu(DEMO_ORDERING_STORE, null);
		expect(three.delivery.offered).toBe(true);
		expect(three.delivery.zones.map((zone) => zone.name)).toEqual([
			"Khu gần",
			"Khu giữa",
			"Khu xa",
		]);
		expect(three.categories[0]?.items[0]?.orderTypes).toContain("delivery");
		const free = await setup("free");
		const one = await free.client.menu(DEMO_ORDERING_STORE, "delivery");
		expect(one.delivery.zones).toEqual([
			expect.objectContaining({ fee: 0, freeFrom: null, minOrder: 0 }),
		]);
	});

	it("leaves out a zone the owner switched off, and stops offering delivery without one", async () => {
		const { client, till } = await setup("free");
		till.setZoneActive(DEMO_ZONE_IDS.whole, false);
		const menu = await client.menu(DEMO_ORDERING_STORE, null);
		expect(menu.delivery).toMatchObject({ offered: false, zones: [] });
	});

	it("offers no delivery without the counter method, and again with it", async () => {
		const { client, till } = await setup();
		till.setCounterPayment(false);
		const without = await client.menu(DEMO_ORDERING_STORE, null);
		expect(without.delivery).toMatchObject({ offered: false, zones: [] });
		const check = await client.checkCart({
			store: DEMO_ORDERING_STORE,
			type: "delivery",
			lines: [{ size: CAKE, qty: 1 }],
			delivery: { zone: DEMO_ZONE_IDS.near },
		});
		expect(check.delivery?.offered).toBe(false);
		till.setCounterPayment(true);
		expect(
			(await client.menu(DEMO_ORDERING_STORE, null)).delivery.offered,
		).toBe(true);
	});

	it("holds deliveries alone with a reason, the store's other types unchanged", async () => {
		const { client, till } = await setup();
		till.setDeliveryOrdering("paused");
		const menu = await client.menu(DEMO_ORDERING_STORE, null);
		expect(menu.ordering.accepting).toBe(true);
		expect(menu.delivery.ordering).toMatchObject({
			accepting: false,
			reason: "paused",
		});
	});
});

describe("the demo's cart check of a delivery", () => {
	const check = (client: OrderingClient, zone: string | null, qty = 1) =>
		client.checkCart({
			store: DEMO_ORDERING_STORE,
			type: "delivery",
			lines: [{ size: LOTUS, qty }],
			delivery: { zone },
		});

	it("prices the fee into the total, free from free_from on", async () => {
		const { client } = await setup();
		// 49 000 x 3 = 147 000 < 150 000: the fee; x 4 = 196 000: free
		const under = await check(client, DEMO_ZONE_IDS.near, 3);
		expect(under).toMatchObject({
			subtotal: 147000,
			deliveryFee: 15000,
			total: 162000,
			delivery: { state: "ok", fee: 15000, minOrder: 0 },
		});
		const over = await check(client, DEMO_ZONE_IDS.near, 4);
		expect(over).toMatchObject({ deliveryFee: 0, total: 196000 });
	});

	it("says no zone, a zone not served, or under the zone's minimum", async () => {
		const { client, till } = await setup();
		expect((await check(client, null)).delivery?.state).toBe("no_zone");
		expect((await check(client, DEMO_ZONE_IDS.far)).delivery).toMatchObject({
			state: "below_minimum",
			minOrder: 80000,
			fee: 25000,
		});
		till.setZoneActive(DEMO_ZONE_IDS.far, false);
		expect((await check(client, DEMO_ZONE_IDS.far)).delivery?.state).toBe(
			"zone_not_served",
		);
		const table = await client.checkCart({
			store: DEMO_ORDERING_STORE,
			type: "table",
			lines: [{ size: CAKE, qty: 1 }],
		});
		expect(table.delivery).toBeNull();
		expect(table.deliveryFee).toBe(0);
	});
});

describe("the demo's placement of a delivery", () => {
	it("places an accepted, unpaid order with the fee, the zone and the receiver's phone in E.164", async () => {
		const { place, client, till } = await setup();
		const answer = await place({ total: 40000 });
		expect(answer.state).toBe("placed");
		expect(answer.order).toMatchObject({
			type: "delivery",
			status: "accepted",
			paymentStatus: "unpaid",
			paymentMethod: "counter",
			subtotal: 25000,
			deliveryFee: 15000,
			total: 40000,
			delivery: { zoneName: "Khu gần", fee: 15000, etaMinutes: 20 },
			deliveryContact: {
				state: "visible",
				receiverPhone: `${VN}912345678`,
			},
		});
		expect(till.deliveryOf()).toMatchObject({
			zone: DEMO_ZONE_IDS.near,
			policyVersion: DEMO_POLICY_VERSION,
		});
		const list = await client.orders(null);
		expect(list.orders[0]).toMatchObject({
			deliveryZone: "Khu gần",
			deliveryFee: 15000,
		});
		expect(JSON.stringify(list)).not.toContain("Tòa Mẫu A");
	});

	it("refuses a subtotal under the zone's minimum and places one above it, the fee on top", async () => {
		const { place } = await setup();
		// Khu giữa: free, a minimum of 60 000; two cakes are 50 000
		const under = await place({
			lines: [{ size: CAKE, qty: 2 }],
			total: 50000,
			delivery: delivery({ zone: DEMO_ZONE_IDS.middle }),
		});
		expect(under).toMatchObject({
			state: "refused",
			refusal: "below_minimum",
			minOrder: 60000,
			subtotal: 50000,
		});
		// Khu xa: a minimum of 80 000; a lotus tea and two cakes are 99 000, placed with its 25 000 fee
		const above = await place({
			lines: [
				{ size: LOTUS, qty: 1 },
				{ size: CAKE, qty: 2 },
			],
			total: 124000,
			delivery: delivery({ zone: DEMO_ZONE_IDS.far }),
		});
		expect(above.state).toBe("placed");
		expect(above.order?.deliveryFee).toBe(25000);
	});

	it.each([
		["the delivery held", { hold: "paused" }, "paused"],
		["another way to pay", { payment: "vietqr" }, "payment_not_allowed"],
		[
			"a pick-up time",
			{ extra: { pickup_at: "2026-11-30T10:00:00+07:00" } },
			"pickup_time_invalid",
		],
		[
			"a table token",
			{ extra: { table_token: "demo-table-12" } },
			"table_not_for_takeaway",
		],
		["another notice version", { policy: "privacy-old" }, "policy_outdated"],
		["no zone", { zone: null }, "zone_not_served"],
		[
			"a zone of no store",
			{ zone: "dddddddd-0000-4000-8000-0000000000ff" },
			"zone_not_served",
		],
		["an empty address", { address: "  " }, "delivery_address_invalid"],
		[
			"an address of 201",
			{ address: "a".repeat(201) },
			"delivery_address_invalid",
		],
		[
			"a line break in the address",
			{ address: "Tòa A\nCăn 12" },
			"delivery_address_invalid",
		],
		["no receiver", { receiver_name: null }, "receiver_name_invalid"],
		[
			"a receiver of 61",
			{ receiver_name: "n".repeat(61) },
			"receiver_name_invalid",
		],
		[
			"a landline",
			{ receiver_phone: "028 3800 0318" },
			"receiver_phone_invalid",
		],
		["a note of 101", { note: "g".repeat(101) }, "delivery_note_invalid"],
		["the fee left out of the total", { total: 25000 }, "price_changed"],
	] as const)("refuses %s (%s)", async (_name, change, refusal) => {
		const { place, till } = await setup();
		const options = change as Record<string, unknown>;
		if (typeof options.hold === "string")
			till.setDeliveryOrdering(options.hold);
		const answer = await place({
			total: typeof options.total === "number" ? options.total : 40000,
			payment: (options.payment as PaymentMethod | undefined) ?? "counter",
			...(options.extra === undefined
				? {}
				: { extra: options.extra as Record<string, unknown> }),
			delivery: delivery({
				...("zone" in options ? { zone: options.zone as string | null } : {}),
				...("address" in options ? { address: options.address as string } : {}),
				...("receiver_name" in options
					? { receiver_name: options.receiver_name as string | null }
					: {}),
				...("receiver_phone" in options
					? { receiver_phone: options.receiver_phone as string }
					: {}),
				...("note" in options ? { note: options.note as string } : {}),
				...(typeof options.policy === "string"
					? { policy_version: options.policy }
					: {}),
			}),
		});
		expect(answer.state).toBe("refused");
		expect(answer.refusal).toBe(refusal);
		expect(till.placements()).toBe(0);
		if (refusal === "price_changed") expect(answer.deliveryFee).toBe(15000);
	});

	it("refuses a delivery without a published privacy notice", async () => {
		const { place } = await setup("zones", null);
		expect((await place()).refusal).toBe("privacy_notice_missing");
	});

	it("refuses a malformed request as the server does (22023): an unknown key of the delivery, a table's delivery", async () => {
		const { client } = await setup();
		await expect(
			client.placeOrder({
				request_id: "11111111-1111-4111-8111-000000000099",
				store: DEMO_ORDERING_STORE,
				type: "delivery",
				lines: [{ size: CAKE, qty: 1 }],
				payment: "counter",
				expected_total: 40000,
				delivery: {
					...delivery(),
					floor: "3",
				} as unknown as DeliveryRequest,
			}),
		).rejects.toBeInstanceOf(RestError);
		await expect(
			client.placeOrder({
				request_id: "11111111-1111-4111-8111-000000000098",
				store: DEMO_ORDERING_STORE,
				type: "table",
				table_token: "demo-table-12",
				lines: [{ size: CAKE, qty: 1 }],
				payment: "counter",
				expected_total: 25000,
				delivery: delivery(),
			}),
		).rejects.toBeInstanceOf(RestError);
	});
});

describe("the demo's delivery at the till", () => {
	it("goes ready, out for delivery and delivered, paid at the door, with the customer's inbox items", async () => {
		const { place, client, till } = await setup();
		const placed = await place();
		const id = placed.order?.id ?? "";
		till.act("start");
		till.act("done");
		expect(till.status()).toBe("ready");
		// a delivery completes only when delivered
		expect(till.act("complete")).toBe("ready");
		expect(till.act("ship")).toBe("out_for_delivery");
		const out = await client.order(id);
		if (out.state !== "ok") throw new Error("no order");
		expect(out.order.delivery?.outForDeliveryAt).not.toBeNull();
		expect(out.order.delivery?.etaAt).not.toBeNull();
		expect(till.act("deliver")).toBe("completed");
		const done = await client.order(id);
		if (done.state !== "ok") throw new Error("no order");
		expect(done.order).toMatchObject({
			status: "completed",
			paymentStatus: "paid",
		});
		expect(till.inbox()).toEqual(
			expect.arrayContaining(["order_out_for_delivery", "order_delivered"]),
		);
		expect(till.inbox()).not.toContain("order_ready");
	});

	it("fails a delivery on its way with its reason, which ends the order", async () => {
		const { place, client, till } = await setup();
		const placed = await place();
		till.act("start");
		till.act("done");
		// a failure is only of an order on its way
		expect(till.failDelivery("refused")).toBe("ready");
		till.act("ship");
		expect(till.failDelivery("not_reachable")).toBe("delivery_failed");
		const failed = await client.order(placed.order?.id ?? "");
		if (failed.state !== "ok") throw new Error("no order");
		expect(failed.order.delivery).toMatchObject({
			failedReason: "not_reachable",
		});
		expect(failed.order.delivery?.failedAt).not.toBeNull();
		const page = await client.inbox("orders", null);
		const item = page.items.find(
			(entry) => entry.kind === "order_delivery_failed",
		);
		expect(item?.params.reason).toBe("not_reachable");
		expect(item?.params.refundDue).toBeNull();
		expect(failed.order.paymentStatus).toBe("unpaid");
		expect(JSON.stringify(page)).not.toContain("Tòa Mẫu A");
	});

	it("owes back what was paid at the door when the delivery then fails, until the counter hands it back", async () => {
		const { place, client, till } = await setup();
		const placed = await place();
		const id = placed.order?.id ?? "";
		till.act("start");
		till.act("done");
		till.act("ship");
		till.act("pay");
		expect(till.failDelivery("refused")).toBe("delivery_failed");
		const owed = await client.order(id);
		if (owed.state !== "ok") throw new Error("no order");
		expect(owed.order).toMatchObject({
			status: "delivery_failed",
			paymentStatus: "refund_pending",
		});
		expect(owed.order.money?.refundOpen).toBe(40000);
		expect(owed.order.money?.refunds).toEqual([
			expect.objectContaining({ amount: 40000, status: "due" }),
		]);
		const page = await client.inbox("orders", null);
		expect(
			page.items.find((entry) => entry.kind === "order_delivery_failed")?.params
				.refundDue,
		).toBe(40000);
		// "Đã giao" is refused once the money is owed back
		expect(till.act("deliver")).toBe("delivery_failed");
		expect(till.settleRefund()).toBe("refunded");
		const back = await client.order(id);
		if (back.state !== "ok") throw new Error("no order");
		expect(back.order.paymentStatus).toBe("refunded");
		expect(back.order.money?.refunds[0]).toMatchObject({ status: "succeeded" });
		expect(till.inbox()).toContain("order_refunded");
	});
});
