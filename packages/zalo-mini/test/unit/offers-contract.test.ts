import { describe, expect, it } from "vitest";
import type { RestClient } from "../../src/data/rest-client";
import {
	readCartCheck,
	readOrder,
	readPlaceAnswer,
} from "../../src/ordering/contract";
import {
	claimCodeArgs,
	isVoucherRefusal,
	normalizePromoCode,
	OFFER_FUNCTIONS,
	offersArgs,
	promoCodeReady,
	readAppliedOffer,
	readClaimAnswer,
	readOffers,
	readOfferWindow,
	readVoucher,
	readVoucherDetail,
} from "../../src/ordering/offers-contract";
import { createRestOrderingClient } from "../../src/ordering/rest-ordering-client";

// Test design (ISTQB) for C13's wire contract (docs/api.md 3.32, ADR-074):
// - equivalence partitions of a code's normalisation (case, spaces and hyphens, Vietnamese marks, other characters)
//   and of the claim's answers (claimed, a replay, invalid, used, locked with its minutes, an unknown refusal refused);
// - boundary values: a code of 3/4/32/33 characters, 64/65 characters typed; "Áp dụng" enabled from 4 characters;
//   window days 0/1/7/8 and its hours (to after from);
// - decision table of the voucher's fields per kind (percent with a cap, amount, a gift with its items, a window);
// - error guessing on the readers: a percent above 100, a state not known, a malformed day, a voucher id that is not an
//   id; the cart check, the order and the placement's refusal carrying the applied offer and the voucher's detail;
// - the REST client's calls carry the function and parameter names the SQL declares.

const VOUCHER = "aaaaaaaa-aaaa-4aaa-8aaa-000000031301";
const COUPON = "bbbbbbbb-bbbb-4bbb-8bbb-000000031301";
const ORDER = "cccccccc-cccc-4ccc-8ccc-000000031301";

const voucher = (overrides: Record<string, unknown> = {}) => ({
	id: VOUCHER,
	coupon_id: COUPON,
	name: "Cà phê sáng sớm",
	description: null,
	kind: "percent_off",
	percent: 20.0,
	amount: null,
	max_amount: 15000,
	min_bill: 0,
	items: [],
	excluded: ["Bánh"],
	window: { days: [5, 1, 2, 3, 4], from: "07:00", to: "10:00" },
	per_customer: null,
	source: "code",
	state: "usable",
	issued_at: "2026-11-30T02:00:00Z",
	expires_at: "2026-12-30T17:00:00Z",
	last_day: "2026-12-30",
	starts_on: null,
	used_at: null,
	open_now: true,
	order: null,
	...overrides,
});

describe("a promo code as typed", () => {
	it("is read without its case, spaces and hyphens, as the server compares it", () => {
		expect(normalizePromoCode(" chao-ban ")).toBe("CHAOBAN");
		expect(normalizePromoCode("XO 2026")).toBe("XO2026");
	});

	it("refuses Vietnamese marks and other characters", () => {
		expect(normalizePromoCode("chào bạn")).toBeNull();
		expect(normalizePromoCode("CHAO_BAN")).toBeNull();
		expect(normalizePromoCode("CHAO.BAN")).toBeNull();
	});

	it("holds 4 to 32 characters once cleaned", () => {
		expect(normalizePromoCode("ABC")).toBeNull();
		expect(normalizePromoCode("ABCD")).toBe("ABCD");
		expect(normalizePromoCode("A".repeat(32))).toBe("A".repeat(32));
		expect(normalizePromoCode("A".repeat(33))).toBeNull();
		expect(normalizePromoCode("A ".repeat(32))).toBe("A".repeat(32));
		expect(normalizePromoCode("A ".repeat(33))).toBeNull();
	});

	it("enables Áp dụng from 4 characters, spaces and hyphens not counted", () => {
		expect(promoCodeReady("AB C")).toBe(false);
		expect(promoCodeReady("AB-CD")).toBe(true);
		expect(promoCodeReady("chào")).toBe(true);
	});

	it("is sent as typed up to 64 characters, and refused past them", () => {
		expect(claimCodeArgs(" chao ban ")).toEqual({ p_code: " chao ban " });
		expect(claimCodeArgs("A".repeat(64))).toEqual({ p_code: "A".repeat(64) });
		expect(() => claimCodeArgs("A".repeat(65))).toThrow();
	});
});

describe("the offers' readers", () => {
	it("read a voucher of every field", () => {
		const read = readVoucher(voucher());
		expect(read).toMatchObject({
			id: VOUCHER,
			kind: "percent_off",
			percent: 20,
			maxAmount: 15000,
			excluded: ["Bánh"],
			window: { days: [1, 2, 3, 4, 5], from: "07:00", to: "10:00" },
			state: "usable",
			lastDay: "2026-12-30",
			openNow: true,
		});
	});

	it("read a gift with its items, once per customer, held by an order", () => {
		const read = readVoucher(
			voucher({
				kind: "free_item",
				percent: null,
				max_amount: null,
				items: ["Bánh chuối"],
				excluded: [],
				window: null,
				per_customer: 1,
				state: "held",
				open_now: null,
				order: { id: ORDER, display_no: "#007", status: "accepted" },
			}),
		);
		expect(read.items).toEqual(["Bánh chuối"]);
		expect(read.perCustomer).toBe(1);
		expect(read.order).toEqual({
			id: ORDER,
			displayNo: "#007",
			status: "accepted",
		});
		expect(read.window).toBeNull();
	});

	it("read a percent sent as text by a numeric column", () => {
		expect(readVoucher(voucher({ percent: "3.33" })).percent).toBe(3.33);
	});

	it("refuse a percent above 100, an unknown state, a malformed day or id", () => {
		expect(() => readVoucher(voucher({ percent: 101 }))).toThrow();
		expect(() => readVoucher(voucher({ state: "lost" }))).toThrow();
		expect(() => readVoucher(voucher({ last_day: "30/12/2026" }))).toThrow();
		expect(() => readVoucher(voucher({ id: "free" }))).toThrow();
		expect(() => readVoucher(voucher({ kind: "cash" }))).toThrow();
	});

	it("read a window's days 1 to 7 once each, its end after its start", () => {
		expect(
			readOfferWindow({ days: [7, 1], from: "00:00", to: "23:59" }),
		).toEqual({ days: [1, 7], from: "00:00", to: "23:59" });
		expect(() =>
			readOfferWindow({ days: [0], from: "07:00", to: "10:00" }),
		).toThrow();
		expect(() =>
			readOfferWindow({ days: [8], from: "07:00", to: "10:00" }),
		).toThrow();
		expect(() =>
			readOfferWindow({ days: [1, 1], from: "07:00", to: "10:00" }),
		).toThrow();
		expect(() =>
			readOfferWindow({ days: [1], from: "10:00", to: "10:00" }),
		).toThrow();
		expect(() =>
			readOfferWindow({ days: [], from: "07:00", to: "10:00" }),
		).toThrow();
	});

	it("read the offers with the stamp card and its rewards", () => {
		const offers = readOffers({
			now: "2026-11-30T02:00:00Z",
			card: {
				enabled: true,
				reward_name: "Ly miễn phí",
				stamps_per_reward: 9,
				stamps: 4,
			},
			rewards: [
				{
					id: VOUCHER,
					status: "available",
					issued_at: "2026-11-29T02:00:00Z",
					used_at: null,
					order: null,
				},
			],
			vouchers: [voucher()],
		});
		expect(offers.card).toEqual({
			enabled: true,
			rewardName: "Ly miễn phí",
			stampsPerReward: 9,
			stamps: 4,
		});
		expect(offers.rewards).toHaveLength(1);
		expect(offers.vouchers).toHaveLength(1);
	});
});

describe("the claim's answers", () => {
	it("read a claimed voucher and a replay", () => {
		expect(
			readClaimAnswer({
				state: "claimed",
				replayed: false,
				voucher: voucher(),
			}),
		).toMatchObject({ state: "claimed", replayed: false });
		expect(
			readClaimAnswer({ state: "claimed", replayed: true, voucher: voucher() }),
		).toMatchObject({ state: "claimed", replayed: true });
	});

	it("read the three refusals, the lock with its minutes", () => {
		expect(
			readClaimAnswer({
				state: "refused",
				refusal: "invalid",
				retry_at: null,
				minutes: null,
			}),
		).toEqual({
			state: "refused",
			refusal: "invalid",
			retryAt: null,
			minutes: null,
		});
		expect(
			readClaimAnswer({ state: "refused", refusal: "used" }),
		).toMatchObject({ refusal: "used" });
		expect(
			readClaimAnswer({
				state: "refused",
				refusal: "locked",
				retry_at: "2026-11-30T04:15:10Z",
				minutes: 15,
			}),
		).toMatchObject({ refusal: "locked", minutes: 15 });
	});

	it("refuse a refusal the app cannot word", () => {
		expect(() =>
			readClaimAnswer({ state: "refused", refusal: "expired" }),
		).toThrow();
		expect(() => readClaimAnswer({ state: "maybe" })).toThrow();
	});
});

describe("the offer on the basket and the order", () => {
	const ordering = {
		accepting: true,
		reason: null,
		till_mode: "native",
		order_types: ["table"],
		payment_methods: ["counter"],
	};

	it("the cart check reads the voucher applied and its offer", () => {
		const check = readCartCheck({
			state: "ok",
			refusal: null,
			unavailable_items: [],
			bad_lines: [],
			lines: [],
			subtotal: 65000,
			discount_amount: 13000,
			total: 52000,
			reward: null,
			voucher: "applied",
			voucher_detail: null,
			offer: {
				kind: "voucher",
				voucher_id: VOUCHER,
				name: "Giảm 20%",
				amount: 13000,
				line_no: null,
				reward_kind: "percent_off",
			},
			menu_version: 3,
			ordering,
		});
		expect(check.voucher).toBe("applied");
		expect(check.offer).toEqual({
			kind: "voucher",
			voucherId: VOUCHER,
			name: "Giảm 20%",
			amount: 13000,
			lineNo: null,
		});
		expect(check.total).toBe(52000);
	});

	it("the cart check reads a refused voucher with its window", () => {
		const check = readCartCheck({
			state: "ok",
			subtotal: 25000,
			discount_amount: 0,
			total: 25000,
			voucher: "voucher_outside_window",
			voucher_detail: {
				window: { days: [1, 2, 3, 4, 5], from: "07:00", to: "10:00" },
			},
			offer: null,
			menu_version: 3,
			ordering,
		});
		expect(isVoucherRefusal(check.voucher)).toBe(true);
		expect(check.voucherDetail.window?.to).toBe("10:00");
		expect(check.offer).toBeNull();
	});

	it("the order reads its offer, and none without a discount", () => {
		const order = {
			id: ORDER,
			order_no: 7,
			display_no: "#007",
			business_date: "2026-11-30",
			source: "app",
			type: "table",
			table: { label: "Bàn 1" },
			pickup_at: null,
			status: "accepted",
			payment_status: "unpaid",
			payment_method: "counter",
			version: 1,
			subtotal: 30000,
			discount_amount: 10000,
			offer: { kind: "voucher", name: "Giảm 10.000đ", amount: 10000 },
			total: 20000,
			placed_at: "2026-11-30T02:00:00Z",
			lines: [],
		};
		expect(readOrder(order).offer).toEqual({
			kind: "voucher",
			voucherId: null,
			name: "Giảm 10.000đ",
			amount: 10000,
			lineNo: null,
		});
		expect(
			readOrder({ ...order, discount_amount: 0, offer: null, total: 30000 })
				.offer,
		).toBeNull();
	});

	it("a refused placement names the order holding the voucher, or the minimum", () => {
		const held = readPlaceAnswer({
			state: "refused",
			refusal: "voucher_held",
			replayed: false,
			order: null,
			held_by: { id: ORDER, display_no: "#007", status: "accepted" },
		});
		expect(held.refusal).toBe("voucher_held");
		expect(held.voucherDetail.heldBy?.displayNo).toBe("#007");
		const minimum = readPlaceAnswer({
			state: "refused",
			refusal: "voucher_min_bill",
			min_bill: 25000,
		});
		expect(minimum.voucherDetail.minBill).toBe(25000);
		expect(readVoucherDetail(null)).toEqual({
			minBill: null,
			window: null,
			heldBy: null,
		});
	});

	it("an applied offer refuses a line that is not a line number", () => {
		expect(() =>
			readAppliedOffer({ kind: "voucher", amount: 1, line_no: 0 }),
		).toThrow();
		expect(() => readAppliedOffer({ kind: "coupon", amount: 1 })).toThrow();
	});
});

describe("the REST client's offer calls", () => {
	function recording(answer: unknown) {
		const calls: { fn: string; args: unknown }[] = [];
		const rest: RestClient = {
			select: async () => [],
			rpc: async (fn, args) => {
				calls.push({ fn, args });
				return answer;
			},
		};
		return { calls, client: createRestOrderingClient(rest) };
	}

	it("call the functions and parameter names the SQL declares", async () => {
		const list = recording({
			now: "2026-11-30T02:00:00Z",
			card: {
				enabled: false,
				reward_name: "Ly miễn phí",
				stamps_per_reward: 9,
				stamps: 0,
			},
			rewards: [],
			vouchers: [],
		});
		await list.client.offers("of-1");
		expect(list.calls[0]).toEqual({
			fn: OFFER_FUNCTIONS.offers,
			args: offersArgs("of-1"),
		});
		expect(list.calls[0]?.args).toEqual({ p_store: "of-1" });
		const claim = recording({ state: "refused", refusal: "invalid" });
		const answer = await claim.client.claimCode("chao ban");
		expect(claim.calls[0]).toEqual({
			fn: "customer_claim_code",
			args: { p_code: "chao ban" },
		});
		expect(answer.state).toBe("refused");
	});
});
