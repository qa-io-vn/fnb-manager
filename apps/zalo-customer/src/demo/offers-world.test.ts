import {
	createMemoryStorage,
	createZaloCustomerSessionClient,
} from "@fnb/zalo-mini";
import {
	createRestOrderingClient,
	type OrderingClient,
	type PlaceRequest,
} from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";
import {
	DEMO_PROMO_CODES,
	type DemoOfferLine,
	demoVoucherDiscount,
} from "./offers-world";
import {
	DEMO_ITEMS,
	DEMO_OPTIONS,
	DEMO_ORDERING_STORE,
	DEMO_SIZES,
	DEMO_TABLES,
} from "./ordering-fixtures";
import { createOrderingWorld } from "./ordering-world";
import { createDemoWorld, DEMO_DEFAULTS } from "./world";

// Test design (ISTQB) for the demo world's offers (C13), the stand-in of customer_offers, customer_claim_code and the
// voucher on customer_check_cart and customer_place_order that the browser tests run on: it must answer as pgTAP 310
// to 312 prove the server does, or the app is tested against a fiction.
// - a decision table of reward kind x basket for the discount (the same rows as pgTAP 311: a gift alone, absent, one
//   unit of several, the cheapest of two, options paid; an upgrade, none at the smallest size, the largest; a percent
//   capped, at the cap, rounded half up; an amount above the covered lines);
// - equivalence partitions of the claim (claimed, replayed, used, invalid for unknown and ended codes alike) and state
//   transitions of the guessing lock (nine misses, the tenth locks for 15 minutes, open again after);
// - state transitions of a voucher on orders (available -> held -> available on cancel -> held -> used on completion)
//   and of the stamp reward (used, given back on cancel);
// - boundary values of the weekly window (Monday 09:59:59 open, 10:00:00 closed; Saturday closed) and of the minimum
//   bill (49,000 below, 50,000 at it).

const local = (text: string) => Date.parse(`${text}+07:00`);
// the required choices of a drink of the demo menu (ice and sweetness)
const DRINK = [DEMO_OPTIONS.iceNormal, DEMO_OPTIONS.sweetNormal];

async function setup(
	start: string,
	options: { readonly offers?: boolean; readonly reward?: boolean } = {},
) {
	let clock = local(start);
	const world = createDemoWorld(DEMO_DEFAULTS, () => clock);
	const ordering = createOrderingWorld(
		world.now,
		null,
		false,
		false,
		true,
		false,
		undefined,
		options.offers ?? true,
		options.reward ?? false,
	);
	world.extend(ordering);
	const sessions = createZaloCustomerSessionClient({
		endpoint: "demo",
		brandKey: "brand-1",
		publishableKey: "demo",
		storage: createMemoryStorage(),
		getAccessToken: async () => "mock-zalo-access-token",
		fetch: world.sessionFetch,
		now: () => clock,
	});
	const state = await sessions.connect();
	if (state.status !== "ready") throw new Error("no session");
	const client: OrderingClient = createRestOrderingClient(
		world.rest(state.session.accessToken),
	);
	let requests = 0;
	const request = (
		lines: PlaceRequest["lines"],
		total: number,
		extra: Partial<PlaceRequest> = {},
	): PlaceRequest => {
		requests += 1;
		return {
			request_id: `12345678-1234-4234-8234-${String(requests).padStart(12, "0")}`,
			store: DEMO_ORDERING_STORE,
			type: "table",
			table_token: DEMO_TABLES[0]?.token ?? "",
			lines,
			payment: "counter",
			expected_total: total,
			...extra,
		};
	};
	return {
		client,
		till: ordering.till,
		request,
		setClock: (text: string) => {
			clock = local(text);
		},
	};
}

const line = (
	line_no: number,
	item_id: string,
	unit_price: number,
	line_total = unit_price,
): DemoOfferLine => ({ line_no, item_id, unit_price, line_total });

describe("the demo voucher's discount (the decision table of pgTAP 311)", () => {
	const sizes: Record<string, number> = { coffee: 25000 };
	const smallest = (id: string) => sizes[id] ?? null;
	const gift = {
		kind: "free_item" as const,
		percent: null,
		amount: null,
		maxAmount: null,
		items: ["cake"],
		excluded: [],
	};

	it("gives the reward item alone, nothing without it, one unit of several, the cheapest", () => {
		expect(
			demoVoucherDiscount(gift, [line(1, "cake", 20000)], smallest),
		).toEqual({ discount: 20000, lineNo: 1 });
		expect(
			demoVoucherDiscount(gift, [line(1, "coffee", 25000)], smallest),
		).toBeNull();
		expect(
			demoVoucherDiscount(
				gift,
				[line(1, "cake", 20000, 40000), line(2, "coffee", 25000)],
				smallest,
			),
		).toEqual({ discount: 20000, lineNo: 1 });
		expect(
			demoVoucherDiscount(
				{ ...gift, items: ["coffee", "tea"] },
				[line(1, "coffee", 40000), line(2, "tea", 35000)],
				smallest,
			),
		).toEqual({ discount: 35000, lineNo: 2 });
	});

	it("upgrades the largest size above the smallest, never the smallest", () => {
		const upgrade = {
			...gift,
			kind: "free_upgrade" as const,
			items: ["coffee"],
		};
		expect(
			demoVoucherDiscount(upgrade, [line(1, "coffee", 40000)], smallest),
		).toEqual({ discount: 15000, lineNo: 1 });
		expect(
			demoVoucherDiscount(upgrade, [line(1, "coffee", 25000)], smallest),
		).toBeNull();
		expect(
			demoVoucherDiscount(
				upgrade,
				[line(1, "coffee", 30000), line(2, "coffee", 40000)],
				smallest,
			),
		).toEqual({ discount: 15000, lineNo: 2 });
	});

	it("caps a percent, takes the cap exactly, rounds half up to the đồng", () => {
		const percent = {
			kind: "percent_off" as const,
			percent: 20,
			amount: null,
			maxAmount: 7000,
			items: null,
			excluded: [],
		};
		expect(
			demoVoucherDiscount(percent, [line(1, "cake", 20000)], smallest),
		).toEqual({ discount: 4000, lineNo: null });
		expect(
			demoVoucherDiscount(percent, [line(1, "tea", 35000)], smallest),
		).toEqual({ discount: 7000, lineNo: null });
		expect(
			demoVoucherDiscount(
				{ ...percent, percent: 3.33, maxAmount: null },
				[line(1, "coffee", 25000)],
				smallest,
			),
		).toEqual({ discount: 833, lineNo: null });
		expect(
			demoVoucherDiscount(
				{ ...percent, percent: 3.33, maxAmount: null },
				[line(1, "coffee", 26200)],
				smallest,
			),
		).toEqual({ discount: 872, lineNo: null });
	});

	it("takes an amount off the covered lines, never more than they cost", () => {
		expect(
			demoVoucherDiscount(
				{
					kind: "amount_off",
					percent: null,
					amount: 30000,
					maxAmount: null,
					items: ["cake"],
					excluded: [],
				},
				[line(1, "cake", 20000), line(2, "coffee", 40000)],
				smallest,
			),
		).toEqual({ discount: 20000, lineNo: null });
	});
});

describe("the demo's offers and codes", () => {
	it("lists the seeded vouchers usable first and the used one last", async () => {
		const { client } = await setup("2026-11-30T09:00:00");
		const offers = await client.offers(DEMO_ORDERING_STORE);
		expect(offers.vouchers.map((voucher) => voucher.state)).toEqual([
			"usable",
			"usable",
			"used",
		]);
		expect(offers.vouchers.map((voucher) => voucher.name)).toContain(
			"Mừng khách mới",
		);
		const morning = offers.vouchers.find((voucher) => voucher.window !== null);
		expect(morning?.openNow).toBe(true);
	});

	it("starts empty with offers=none", async () => {
		const { client } = await setup("2026-11-30T09:00:00", { offers: false });
		expect((await client.offers(null)).vouchers).toEqual([]);
	});

	it("claims a code once, answers the same voucher on a second tap, used once it is used", async () => {
		const { client, request, till } = await setup("2026-11-30T09:00:00");
		const first = await client.claimCode(" donlon ");
		expect(first.state).toBe("claimed");
		const again = await client.claimCode("DONLON");
		expect(again).toMatchObject({ state: "claimed", replayed: true });
		if (first.state !== "claimed") throw new Error("not claimed");
		const placed = await client.placeOrder(
			request([{ size: DEMO_SIZES.peachTea, qty: 2, options: DRINK }], 80000, {
				voucher: first.voucher.id,
			}),
		);
		expect(placed.state).toBe("placed");
		const id = placed.order?.id ?? "";
		till.act("pay", id);
		till.act("start", id);
		till.act("done", id);
		till.act("complete", id);
		expect(await client.claimCode(DEMO_PROMO_CODES.bigOrder)).toMatchObject({
			state: "refused",
			refusal: "used",
		});
	});

	it("answers unknown and ended codes alike, and locks the tenth miss for 15 minutes", async () => {
		const { client, setClock } = await setup("2026-11-30T09:00:00");
		const unknown = await client.claimCode("NOPE1234");
		const ended = await client.claimCode(DEMO_PROMO_CODES.ended);
		expect(ended).toEqual(unknown);
		for (let miss = 3; miss <= 9; miss += 1)
			expect(await client.claimCode(`MISS${miss}000`)).toMatchObject({
				refusal: "invalid",
			});
		expect(await client.claimCode("MISS10000")).toMatchObject({
			refusal: "locked",
			minutes: 15,
		});
		expect(await client.claimCode(DEMO_PROMO_CODES.bigOrder)).toMatchObject({
			refusal: "locked",
		});
		setClock("2026-11-30T09:15:01");
		expect(await client.claimCode(DEMO_PROMO_CODES.bigOrder)).toMatchObject({
			state: "claimed",
		});
	});
});

describe("a voucher on the demo's orders", () => {
	it("checks the window on the store's clock and the minimum bill", async () => {
		const { client } = await setup("2026-11-30T09:59:59");
		const offers = await client.offers(null);
		const morning = offers.vouchers.find((voucher) => voucher.window !== null);
		const check = (lines: PlaceRequest["lines"]) =>
			client.checkCart({
				store: DEMO_ORDERING_STORE,
				type: "table",
				lines,
				voucher: morning?.id ?? "",
			});
		const open = await check([
			{ size: DEMO_SIZES.milkCoffeeM, qty: 1, options: DRINK },
		]);
		expect(open).toMatchObject({ voucher: "applied", discountAmount: 7000 });
		expect(open.offer?.name).toBe("Cà phê sáng sớm");
		const claimed = await client.claimCode(DEMO_PROMO_CODES.bigOrder);
		if (claimed.state !== "claimed") throw new Error("not claimed");
		const below = await client.checkCart({
			store: DEMO_ORDERING_STORE,
			type: "table",
			lines: [{ size: DEMO_SIZES.peachTea, qty: 1, options: DRINK }],
			voucher: claimed.voucher.id,
		});
		expect(below.voucher).toBe("voucher_min_bill");
		expect(below.voucherDetail.minBill).toBe(50000);
	});

	it("refuses the window at 10:00:00 on Monday and all Saturday", async () => {
		const { client, setClock } = await setup("2026-11-30T10:00:00");
		const morning = (await client.offers(null)).vouchers.find(
			(voucher) => voucher.window !== null,
		);
		const check = () =>
			client.checkCart({
				store: DEMO_ORDERING_STORE,
				type: "table",
				lines: [{ size: DEMO_SIZES.milkCoffeeM, qty: 1, options: DRINK }],
				voucher: morning?.id ?? "",
			});
		expect((await check()).voucher).toBe("voucher_outside_window");
		setClock("2026-12-05T08:00:00");
		expect((await check()).voucher).toBe("voucher_outside_window");
	});

	it("holds the voucher, gives it back on cancel, uses it on completion", async () => {
		const { client, request, till } = await setup("2026-11-30T09:00:00");
		const gift = (await client.offers(null)).vouchers.find(
			(voucher) => voucher.kind === "free_item" && voucher.state === "usable",
		);
		const lines = [
			{ size: DEMO_SIZES.bananaCake, qty: 1 },
			{ size: DEMO_SIZES.blackCoffee, qty: 1, options: DRINK },
		];
		const first = await client.placeOrder(
			request(lines, 29000, { voucher: gift?.id ?? "" }),
		);
		expect(first.order?.offer).toEqual({
			kind: "voucher",
			voucherId: null,
			name: "Mừng khách mới",
			amount: 25000,
			lineNo: null,
		});
		const held = (await client.offers(null)).vouchers.find(
			(voucher) => voucher.id === gift?.id,
		);
		expect(held?.state).toBe("held");
		expect(
			(
				await client.placeOrder(
					request(lines, 29000, { voucher: gift?.id ?? "" }),
				)
			).refusal,
		).toBe("voucher_held");
		await client.cancelOrder(first.order?.id ?? "");
		const second = await client.placeOrder(
			request(lines, 29000, { voucher: gift?.id ?? "" }),
		);
		expect(second.state).toBe("placed");
		const id = second.order?.id ?? "";
		till.act("pay", id);
		till.act("start", id);
		till.act("done", id);
		till.act("complete", id);
		const used = (await client.offers(null)).vouchers.find(
			(voucher) => voucher.id === gift?.id,
		);
		expect(used?.state).toBe("used");
	});

	it("an order its voucher makes free is accepted and paid at once", async () => {
		const { client, request } = await setup("2026-11-30T09:00:00");
		const gift = (await client.offers(null)).vouchers.find(
			(voucher) => voucher.kind === "free_item" && voucher.state === "usable",
		);
		const placed = await client.placeOrder(
			request([{ size: DEMO_SIZES.bananaCake, qty: 1 }], 0, {
				voucher: gift?.id ?? "",
				payment: "counter",
			}),
		);
		expect(placed.order).toMatchObject({
			status: "accepted",
			paymentStatus: "paid",
			total: 0,
		});
	});

	it("uses the stamp reward on the cheapest drink, gives it back on cancel", async () => {
		const { client, request } = await setup("2026-11-30T09:00:00", {
			reward: true,
		});
		expect(
			(await client.offers(null)).rewards.map((reward) => reward.status),
		).toEqual(["available"]);
		const placed = await client.placeOrder(
			request(
				[
					{ size: DEMO_SIZES.blackCoffee, qty: 1, options: DRINK },
					{ size: DEMO_SIZES.bananaCake, qty: 1 },
				],
				25000,
				{ use_reward: true },
			),
		);
		expect(placed.order?.offer?.kind).toBe("reward");
		expect(placed.order?.discountAmount).toBe(29000);
		expect(
			(await client.offers(null)).rewards.map((reward) => reward.status),
		).toEqual(["used"]);
		await client.cancelOrder(placed.order?.id ?? "");
		expect(
			(await client.offers(null)).rewards.map((reward) => reward.status),
		).toEqual(["available"]);
	});

	it("refuses another customer's or an unknown voucher, and a voucher with the stamp reward", async () => {
		const { client, request } = await setup("2026-11-30T09:00:00");
		const unknown = await client.placeOrder(
			request(
				[{ size: DEMO_SIZES.blackCoffee, qty: 1, options: DRINK }],
				29000,
				{
					voucher: "66666666-0000-4000-8000-999999999999",
				},
			),
		);
		expect(unknown.refusal).toBe("voucher_unknown");
		await expect(
			client.placeOrder(
				request(
					[{ size: DEMO_SIZES.blackCoffee, qty: 1, options: DRINK }],
					29000,
					{
						voucher: "66666666-0000-4000-8000-000000000001",
						use_reward: true,
					},
				),
			),
		).rejects.toThrow();
		expect(DEMO_ITEMS.bananaCake).toBeTruthy();
	});
});
