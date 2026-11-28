import { RestError } from "@fnb/zalo-mini";
import { REFUSAL_INVALID } from "@fnb/zalo-mini/loyalty";
import { OFFER_FUNCTIONS } from "@fnb/zalo-mini/ordering";
import { DEMO_ITEMS } from "./ordering-fixtures";

// C13 in the demo world (the stand-in data of browser mode): the customer's vouchers, the promo codes that issue them
// and the pricing of one voucher on a basket, answered as the database answers them (docs/api.md 3.32, ADR-074;
// migrations native_offers and voucher_orders). The order functions of the ordering world call `price`, `hold`,
// `release` and `use` where the server's do. Everything is synthetic: the offers, the codes and their names.

/** The demo's codes, typed in tests as a customer would. */
export const DEMO_PROMO_CODES = {
	/** an offer of 10,000 off an order of 50,000 or more, once per customer */
	bigOrder: "DONLON",
	/** an offer that ended: answered as an unknown code */
	ended: "HETHAN",
} as const;

/** A line of a priced basket, as the ordering world prices it. */
export interface DemoOfferLine {
	readonly line_no: number;
	readonly item_id: string;
	readonly unit_price: number;
	readonly line_total: number;
}

export interface DemoOfferOrder {
	readonly id: string;
	readonly display_no: string | null;
	readonly status: string;
}

export type DemoVoucherPrice =
	| {
			readonly ok: true;
			readonly discount: number;
			readonly name: string;
			readonly lineNo: number | null;
			readonly rewardKind: string;
	  }
	| {
			readonly ok: false;
			readonly refusal: string;
			readonly detail: Readonly<Record<string, unknown>>;
	  };

interface DemoWindow {
	readonly days: readonly number[];
	readonly from: string;
	readonly to: string;
}

interface DemoCoupon {
	readonly id: string;
	readonly name: string;
	readonly description: string | null;
	readonly kind: "free_item" | "percent_off" | "amount_off" | "free_upgrade";
	readonly percent: number | null;
	readonly amount: number | null;
	readonly maxAmount: number | null;
	readonly minBill: number;
	readonly items: readonly string[] | null;
	readonly excluded: readonly string[];
	readonly window: DemoWindow | null;
	readonly perCustomer: number | null;
	readonly validDays: number;
	readonly active: boolean;
	/** the last day it applies, YYYY-MM-DD, or null */
	readonly validUntil: string | null;
}

interface DemoVoucher {
	readonly id: string;
	readonly couponId: string;
	readonly source: "code" | "campaign";
	readonly code: string | null;
	status: "available" | "held" | "used";
	readonly issuedAt: string;
	readonly expiresAt: string;
	orderId: string | null;
	usedAt: string | null;
}

interface DemoCode {
	readonly code: string;
	readonly couponId: string;
	readonly perLogin: number;
	readonly totalLimit: number | null;
	claimed: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Vietnam's clock has no daylight saving: the wall clock is UTC+7. */
const VN_OFFSET = 7 * HOUR;
const MISSES_ALLOWED = 10;
const LOCK_MS = 15 * 60_000;

const coupon = (
	id: string,
	fields: Partial<DemoCoupon> & Pick<DemoCoupon, "name" | "kind">,
): DemoCoupon => ({
	id,
	description: null,
	percent: null,
	amount: null,
	maxAmount: null,
	minBill: 0,
	items: null,
	excluded: [],
	window: null,
	perCustomer: null,
	validDays: 30,
	active: true,
	validUntil: null,
	...fields,
});

const COUPONS: readonly DemoCoupon[] = [
	coupon("77777777-0000-4000-8000-000000000001", {
		name: "Mừng khách mới",
		kind: "free_item",
		items: [DEMO_ITEMS.bananaCake],
		perCustomer: 1,
	}),
	coupon("77777777-0000-4000-8000-000000000002", {
		name: "Cà phê sáng sớm",
		kind: "percent_off",
		percent: 20,
		maxAmount: 15000,
		items: [DEMO_ITEMS.milkCoffee, DEMO_ITEMS.blackCoffee, DEMO_ITEMS.bacXiu],
		window: { days: [1, 2, 3, 4, 5], from: "00:00", to: "10:00" },
	}),
	coupon("77777777-0000-4000-8000-000000000003", {
		name: "Sinh nhật bạn",
		kind: "free_item",
		items: [DEMO_ITEMS.bananaCake],
	}),
	coupon("77777777-0000-4000-8000-000000000004", {
		name: "Ưu đãi đơn lớn",
		kind: "amount_off",
		amount: 10000,
		minBill: 50000,
		perCustomer: 1,
	}),
	coupon("77777777-0000-4000-8000-000000000005", {
		name: "Ưu đãi đã qua",
		kind: "amount_off",
		amount: 5000,
		minBill: 20000,
		validUntil: "2026-01-31",
	}),
];

const couponOf = (id: string) => COUPONS.find((entry) => entry.id === id);

/** The wall clock in Vietnam at an instant: its date (YYYY-MM-DD), ISO weekday and "HH:MM:SS". */
function wallClock(at: number) {
	const local = new Date(at + VN_OFFSET);
	const iso = local.toISOString();
	return {
		date: iso.slice(0, 10),
		weekday: local.getUTCDay() === 0 ? 7 : local.getUTCDay(),
		time: iso.slice(11, 19),
	};
}

/** The end of a voucher's last day in Vietnam: valid_days after the issue day, never past the offer's last day. */
function expiryOf(offer: DemoCoupon, issued: number): string {
	const issueDay = Date.parse(`${wallClock(issued).date}T00:00:00Z`);
	let last = issueDay + offer.validDays * DAY;
	if (offer.validUntil !== null)
		last = Math.min(last, Date.parse(`${offer.validUntil}T00:00:00Z`));
	return new Date(last + DAY - VN_OFFSET).toISOString();
}

function windowOpen(window: DemoWindow | null, at: number): boolean {
	if (window === null) return true;
	const clock = wallClock(at);
	return (
		window.days.includes(clock.weekday) &&
		clock.time >= `${window.from}:00` &&
		clock.time < `${window.to}:00`
	);
}

/** The discount of an offer on priced lines, as app.order_voucher_discount computes it; null when nothing comes off. */
export function demoVoucherDiscount(
	offer: Pick<
		DemoCoupon,
		"kind" | "percent" | "amount" | "maxAmount" | "items" | "excluded"
	>,
	lines: readonly DemoOfferLine[],
	smallestSize: (itemId: string) => number | null,
): { readonly discount: number; readonly lineNo: number | null } | null {
	const covered = lines.filter(
		(line) =>
			(offer.items === null || offer.items.includes(line.item_id)) &&
			!offer.excluded.includes(line.item_id),
	);
	if (covered.length === 0) return null;
	const base = covered.reduce((sum, line) => sum + line.line_total, 0);
	switch (offer.kind) {
		case "free_item": {
			const gift = [...covered].sort(
				(a, b) => a.unit_price - b.unit_price || a.line_no - b.line_no,
			)[0];
			return gift === undefined || gift.unit_price <= 0
				? null
				: { discount: gift.unit_price, lineNo: gift.line_no };
		}
		case "free_upgrade": {
			const upgrades = covered
				.map((line) => ({
					lineNo: line.line_no,
					discount:
						line.unit_price - (smallestSize(line.item_id) ?? line.unit_price),
				}))
				.sort((a, b) => b.discount - a.discount || a.lineNo - b.lineNo);
			const best = upgrades[0];
			return best === undefined || best.discount <= 0 ? null : best;
		}
		case "percent_off": {
			// rounded half up to the đồng, as numeric round() of the database
			const raw = Math.round((base * (offer.percent ?? 0)) / 100);
			const discount = Math.min(raw, offer.maxAmount ?? base, base);
			return discount > 0 ? { discount, lineNo: null } : null;
		}
		case "amount_off": {
			const discount = Math.min(offer.amount ?? 0, base);
			return discount > 0 ? { discount, lineNo: null } : null;
		}
	}
}

export interface DemoOffersOptions {
	readonly seed: boolean;
	itemName(itemId: string): string | null;
	smallestSize(itemId: string): number | null;
	order(orderId: string): DemoOfferOrder | null;
	/** the stamp card's state for customer_offers' card and rewards */
	card(): {
		readonly enabled: boolean;
		readonly rewardName: string;
		readonly stampsPerReward: number;
		readonly stamps: number;
		readonly rewards: readonly {
			readonly id: string;
			readonly status: "available" | "used";
			readonly issuedAt: string;
			readonly usedAt: string | null;
			readonly orderId: string | null;
		}[];
	};
}

export interface OffersWorld {
	answer(fn: string, args: Readonly<Record<string, unknown>>): unknown;
	price(
		voucherId: string,
		lines: readonly DemoOfferLine[],
		subtotal: number,
	): DemoVoucherPrice;
	hold(voucherId: string, orderId: string): void;
	release(orderId: string): void;
	use(orderId: string): void;
	/** C19: every voucher goes with the account */
	clear(): void;
	readonly changingFunctions: readonly string[];
}

export function createOffersWorld(
	now: () => number,
	options: DemoOffersOptions,
): OffersWorld {
	const vouchers: DemoVoucher[] = [];
	const codes: DemoCode[] = [
		{
			code: DEMO_PROMO_CODES.bigOrder,
			couponId: "77777777-0000-4000-8000-000000000004",
			perLogin: 1,
			totalLimit: 100,
			claimed: 0,
		},
		{
			code: DEMO_PROMO_CODES.ended,
			couponId: "77777777-0000-4000-8000-000000000005",
			perLogin: 1,
			totalLimit: null,
			claimed: 0,
		},
	];
	let issued = 0;
	let misses = 0;
	let windowStart = 0;
	let lockedUntil = 0;
	const iso = (at: number = now()) => new Date(at).toISOString();

	const issue = (
		couponId: string,
		source: DemoVoucher["source"],
		code: string | null,
		at: number,
	): DemoVoucher => {
		const offer = couponOf(couponId);
		if (offer === undefined) throw new Error("no such offer");
		issued += 1;
		const voucher: DemoVoucher = {
			id: `66666666-0000-4000-8000-${String(issued).padStart(12, "0")}`,
			couponId,
			source,
			code,
			status: "available",
			issuedAt: iso(at),
			expiresAt: expiryOf(offer, at),
			orderId: null,
			usedAt: null,
		};
		vouchers.push(voucher);
		return voucher;
	};

	if (options.seed) {
		const start = now();
		issue(
			"77777777-0000-4000-8000-000000000001",
			"campaign",
			null,
			start - DAY,
		);
		issue(
			"77777777-0000-4000-8000-000000000002",
			"campaign",
			null,
			start - DAY,
		);
		const birthday = issue(
			"77777777-0000-4000-8000-000000000003",
			"campaign",
			null,
			start - 10 * DAY,
		);
		birthday.status = "used";
		birthday.usedAt = iso(start - 5 * DAY);
	}

	const stateOf = (voucher: DemoVoucher, at: number): string => {
		const offer = couponOf(voucher.couponId);
		if (voucher.status === "used") return "used";
		if (voucher.status === "held") return "held";
		if (
			Date.parse(voucher.expiresAt) <= at ||
			(offer?.validUntil != null && wallClock(at).date > offer.validUntil)
		)
			return "expired";
		if (offer === undefined || !offer.active) return "unavailable";
		return "usable";
	};

	const voucherJson = (voucher: DemoVoucher, at: number) => {
		const offer = couponOf(voucher.couponId);
		if (offer === undefined) throw new Error("no such offer");
		const names = (ids: readonly string[] | null) =>
			(ids ?? []).flatMap((id) => {
				const name = options.itemName(id);
				return name === null ? [] : [name];
			});
		return {
			id: voucher.id,
			coupon_id: offer.id,
			name: offer.name,
			description: offer.description,
			kind: offer.kind,
			percent: offer.percent,
			amount: offer.amount,
			max_amount: offer.maxAmount,
			min_bill: offer.minBill,
			items: names(offer.items),
			excluded: names(offer.excluded),
			window: offer.window,
			per_customer: offer.perCustomer,
			source: voucher.source,
			state: stateOf(voucher, at),
			issued_at: voucher.issuedAt,
			expires_at: voucher.expiresAt,
			last_day: wallClock(Date.parse(voucher.expiresAt) - 1000).date,
			starts_on: null,
			used_at: voucher.usedAt,
			open_now: windowOpen(offer.window, at),
			order: voucher.orderId === null ? null : options.order(voucher.orderId),
		};
	};

	const RANK: Readonly<Record<string, number>> = {
		usable: 0,
		held: 1,
		unavailable: 2,
		used: 3,
		expired: 4,
	};

	const list = () => {
		const at = now();
		const card = options.card();
		return {
			now: iso(at),
			card: {
				enabled: card.enabled,
				reward_name: card.rewardName,
				stamps_per_reward: card.stampsPerReward,
				stamps: card.stamps,
			},
			rewards: card.rewards.map((reward) => ({
				id: reward.id,
				status: reward.status,
				issued_at: reward.issuedAt,
				used_at: reward.usedAt,
				order: reward.orderId === null ? null : options.order(reward.orderId),
			})),
			vouchers: vouchers
				.filter(
					(voucher) =>
						voucher.status === "held" ||
						Date.parse(voucher.usedAt ?? voucher.expiresAt) > at - 90 * DAY,
				)
				.map((voucher) => voucherJson(voucher, at))
				.sort(
					(a, b) =>
						(RANK[a.state] ?? 9) - (RANK[b.state] ?? 9) ||
						a.expires_at.localeCompare(b.expires_at),
				),
		};
	};

	const refusedClaim = (refusal: string, retryAt: number | null) => ({
		state: "refused",
		refusal,
		replayed: false,
		voucher: null,
		retry_at: retryAt === null ? null : iso(retryAt),
		minutes:
			retryAt === null
				? null
				: Math.max(1, Math.ceil((retryAt - now()) / 60_000)),
	});

	const claim = (args: Readonly<Record<string, unknown>>) => {
		const typed = args.p_code;
		// a code over 64 characters is 22023, as the database answers it
		if (typeof typed !== "string" || [...typed].length > 64)
			throw new RestError(400, REFUSAL_INVALID);
		const at = now();
		if (lockedUntil > at) return refusedClaim("locked", lockedUntil);
		const normal = /^[A-Za-z0-9 \t-]*$/.test(typed)
			? typed.replace(/[ \t-]+/g, "").toUpperCase()
			: "";
		const found = /^[A-Z0-9]{4,32}$/.test(normal)
			? codes.find((entry) => entry.code === normal)
			: undefined;
		const offer = found === undefined ? undefined : couponOf(found.couponId);
		if (
			found === undefined ||
			offer === undefined ||
			!offer.active ||
			(offer.validUntil !== null && wallClock(at).date > offer.validUntil) ||
			(found.totalLimit !== null && found.claimed >= found.totalLimit)
		) {
			if (windowStart + LOCK_MS <= at) {
				windowStart = at;
				misses = 0;
			}
			misses += 1;
			if (misses >= MISSES_ALLOWED) {
				lockedUntil = at + LOCK_MS;
				misses = 0;
				return refusedClaim("locked", lockedUntil);
			}
			return refusedClaim("invalid", null);
		}
		const mine = vouchers.filter((voucher) => voucher.code === found.code);
		const ofOffer = vouchers.filter(
			(voucher) => voucher.couponId === found.couponId,
		);
		if (
			mine.length >= found.perLogin ||
			(offer.perCustomer !== null && ofOffer.length >= offer.perCustomer)
		) {
			const live = mine.find(
				(voucher) =>
					voucher.status !== "used" && Date.parse(voucher.expiresAt) > at,
			);
			return live === undefined
				? refusedClaim("used", null)
				: {
						state: "claimed",
						refusal: null,
						replayed: true,
						voucher: voucherJson(live, at),
						retry_at: null,
						minutes: null,
					};
		}
		const voucher = issue(found.couponId, "code", found.code, at);
		found.claimed += 1;
		return {
			state: "claimed",
			refusal: null,
			replayed: false,
			voucher: voucherJson(voucher, at),
			retry_at: null,
			minutes: null,
		};
	};

	return {
		answer(fn, args) {
			if (fn === OFFER_FUNCTIONS.offers) return list();
			if (fn === OFFER_FUNCTIONS.claimCode) return claim(args);
			return undefined;
		},
		price(voucherId, lines, subtotal) {
			const at = now();
			const voucher = vouchers.find((entry) => entry.id === voucherId);
			const offer =
				voucher === undefined ? undefined : couponOf(voucher.couponId);
			if (voucher === undefined || offer === undefined)
				return { ok: false, refusal: "voucher_unknown", detail: {} };
			if (voucher.status === "used")
				return { ok: false, refusal: "voucher_used", detail: {} };
			if (voucher.status === "held") {
				const holder =
					voucher.orderId === null ? null : options.order(voucher.orderId);
				return {
					ok: false,
					refusal: "voucher_held",
					detail: { held_by: holder },
				};
			}
			const state = stateOf(voucher, at);
			if (state === "expired")
				return { ok: false, refusal: "voucher_expired", detail: {} };
			if (state === "unavailable")
				return { ok: false, refusal: "voucher_unavailable", detail: {} };
			if (!windowOpen(offer.window, at))
				return {
					ok: false,
					refusal: "voucher_outside_window",
					detail: { window: offer.window },
				};
			if (subtotal < offer.minBill)
				return {
					ok: false,
					refusal: "voucher_min_bill",
					detail: { min_bill: offer.minBill },
				};
			const priced = demoVoucherDiscount(offer, lines, options.smallestSize);
			if (priced === null)
				return { ok: false, refusal: "voucher_not_applicable", detail: {} };
			return {
				ok: true,
				discount: priced.discount,
				name: offer.name,
				lineNo: priced.lineNo,
				rewardKind: offer.kind,
			};
		},
		hold(voucherId, orderId) {
			const voucher = vouchers.find((entry) => entry.id === voucherId);
			if (voucher === undefined) return;
			voucher.status = "held";
			voucher.orderId = orderId;
		},
		release(orderId) {
			for (const voucher of vouchers)
				if (voucher.orderId === orderId && voucher.status === "held") {
					voucher.status = "available";
					voucher.orderId = null;
				}
		},
		use(orderId) {
			for (const voucher of vouchers)
				if (voucher.orderId === orderId && voucher.status === "held") {
					voucher.status = "used";
					voucher.usedAt = iso();
				}
		},
		clear() {
			vouchers.length = 0;
		},
		changingFunctions: [OFFER_FUNCTIONS.claimCode],
	};
}
