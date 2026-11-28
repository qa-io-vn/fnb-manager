// The wire contract of C13 "Ưu đãi của tôi" (docs/api.md 3.32, ADR-074): the customer's offers (the stamp card's
// rewards and the vouchers of the native offers) and the claim of a promo code. Snake case is the wire; the readers
// return camel case and refuse anything malformed. A voucher's discount is never computed here: the server prices it
// on the basket (customer_check_cart, customer_place_order) and the app only shows what it answered.

export const OFFER_FUNCTIONS = {
	offers: "customer_offers",
	claimCode: "customer_claim_code",
} as const;

/** "Áp dụng" is enabled from 4 characters (C13); a code holds at most 32 once its spaces and hyphens are removed. */
export const PROMO_CODE_MIN = 4;
export const PROMO_CODE_MAX = 32;
/** What the field takes before the server refuses the request itself (22023). */
export const PROMO_CODE_INPUT_MAX = 64;

export const REWARD_KINDS = [
	"free_item",
	"percent_off",
	"amount_off",
	"free_upgrade",
] as const;
export type RewardKind = (typeof REWARD_KINDS)[number];

/** How C13 shows a voucher now: usable, on an open order, used, ended, or switched off (or not started yet). */
export const VOUCHER_STATES = [
	"usable",
	"held",
	"used",
	"expired",
	"unavailable",
] as const;
export type VoucherState = (typeof VOUCHER_STATES)[number];

/** The refusals of customer_claim_code: unknown, expired, used up and foreign codes all read invalid. */
export const CLAIM_REFUSALS = ["invalid", "used", "locked"] as const;
export type ClaimRefusal = (typeof CLAIM_REFUSALS)[number];

/** The refusals of a voucher on a basket (customer_check_cart's `voucher`, customer_place_order's refusal). */
export const VOUCHER_REFUSALS = [
	"voucher_unknown",
	"voucher_used",
	"voucher_held",
	"voucher_expired",
	"voucher_unavailable",
	"voucher_store",
	"voucher_outside_window",
	"voucher_min_bill",
	"voucher_not_applicable",
] as const;
export type VoucherRefusal = (typeof VOUCHER_REFUSALS)[number];

/** A weekly window on the store's wall clock: ISO days (1 Monday … 7 Sunday), from (inclusive) and to (exclusive). */
export interface OfferWindow {
	readonly days: readonly number[];
	/** "07:00" */
	readonly from: string;
	/** "10:00" */
	readonly to: string;
}

/** The order holding or that used an offer. */
export interface OfferOrder {
	readonly id: string;
	/** "#007", or null for an order without a number yet */
	readonly displayNo: string | null;
	readonly status: string;
}

export interface Voucher {
	readonly id: string;
	readonly couponId: string;
	readonly name: string;
	readonly description: string | null;
	readonly kind: RewardKind;
	/** percent_off: the percent (it may have decimals) */
	readonly percent: number | null;
	/** amount_off: the amount in whole đồng */
	readonly amount: number | null;
	/** percent_off: the most it takes off */
	readonly maxAmount: number | null;
	/** the smallest basket it applies to (0 for any) */
	readonly minBill: number;
	/** the items it gives or discounts; empty for the whole basket */
	readonly items: readonly string[];
	/** the items it never discounts */
	readonly excluded: readonly string[];
	readonly window: OfferWindow | null;
	/** how many times one customer may have it, null for no limit (1: "Áp dụng 1 lần cho mỗi khách") */
	readonly perCustomer: number | null;
	readonly source: "code" | "campaign";
	readonly state: VoucherState;
	readonly issuedAt: string;
	readonly expiresAt: string;
	/** the last day it is valid, YYYY-MM-DD */
	readonly lastDay: string;
	/** the offer's first day, YYYY-MM-DD, or null */
	readonly startsOn: string | null;
	readonly usedAt: string | null;
	/** whether its window is open now at the store asked for; null without a store */
	readonly openNow: boolean | null;
	readonly order: OfferOrder | null;
}

/** A reward of the stamp card ("Ly thứ 10 em mời"): available, or used on an order. */
export interface StampRewardOffer {
	readonly id: string;
	readonly status: "available" | "used";
	readonly issuedAt: string;
	readonly usedAt: string | null;
	readonly order: OfferOrder | null;
}

export interface Offers {
	readonly now: string;
	readonly card: {
		readonly enabled: boolean;
		readonly rewardName: string;
		readonly stampsPerReward: number;
		readonly stamps: number;
	};
	readonly rewards: readonly StampRewardOffer[];
	readonly vouchers: readonly Voucher[];
}

export type ClaimAnswer =
	| {
			readonly state: "claimed";
			/** a second tap: the voucher the first one gave */
			readonly replayed: boolean;
			readonly voucher: Voucher;
	  }
	| {
			readonly state: "refused";
			readonly refusal: ClaimRefusal;
			/** locked: when the lock ends, and the whole minutes left */
			readonly retryAt: string | null;
			readonly minutes: number | null;
	  };

/** The offer applied to a basket or an order: a voucher, or the stamp card's reward. */
export interface AppliedOffer {
	readonly kind: "voucher" | "reward";
	readonly voucherId: string | null;
	readonly name: string | null;
	readonly amount: number;
	/** the basket's line a gift or an upgrade went to (from 1) */
	readonly lineNo: number | null;
}

/** Why a voucher did not apply, with what the refusal names. */
export interface VoucherDetail {
	readonly minBill: number | null;
	readonly window: OfferWindow | null;
	readonly heldBy: OfferOrder | null;
}

type Row = Readonly<Record<string, unknown>>;

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

function invalid(what: string): never {
	throw new Error(`the offers answer has no valid ${what}`);
}

function record(value: unknown, what: string): Row {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Row)
		: invalid(what);
}

function list(value: unknown, what: string): readonly unknown[] {
	if (value === null || value === undefined) return [];
	return Array.isArray(value) ? value : invalid(what);
}

function uuid(value: unknown, what: string): string {
	return typeof value === "string" && UUID_PATTERN.test(value)
		? value
		: invalid(what);
}

function text(value: unknown, what: string, max: number): string {
	return typeof value === "string" &&
		value.trim() !== "" &&
		[...value].length <= max
		? value
		: invalid(what);
}

function optionalText(
	value: unknown,
	what: string,
	max: number,
): string | null {
	if (value === null || value === undefined) return null;
	return text(value, what, max);
}

function count(value: unknown, what: string): number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? value
		: invalid(what);
}

function optionalCount(value: unknown, what: string): number | null {
	return value === null || value === undefined ? null : count(value, what);
}

function instant(value: unknown, what: string): string {
	return typeof value === "string" && !Number.isNaN(Date.parse(value))
		? value
		: invalid(what);
}

function optionalInstant(value: unknown, what: string): string | null {
	return value === null || value === undefined ? null : instant(value, what);
}

function day(value: unknown, what: string): string {
	return typeof value === "string" && DATE_PATTERN.test(value)
		? value
		: invalid(what);
}

function oneOf<T extends string>(
	allowed: readonly T[],
	value: unknown,
	what: string,
): T {
	return allowed.find((candidate) => candidate === value) ?? invalid(what);
}

/**
 * A promo code as the server compares it: spaces and hyphens removed, letters in upper case, 4 to 32 ASCII letters and
 * digits; null for anything else (a Vietnamese mark, another character, too short or too long), which the server
 * would answer as an unknown code.
 */
export function normalizePromoCode(input: string): string | null {
	if ([...input].length > PROMO_CODE_INPUT_MAX) return null;
	if (!/^[A-Za-z0-9 \t-]*$/.test(input)) return null;
	const code = input.replace(/[ \t-]+/g, "").toUpperCase();
	return code.length >= PROMO_CODE_MIN && code.length <= PROMO_CODE_MAX
		? code
		: null;
}

/** Whether "Áp dụng" is enabled: 4 characters at least, spaces and hyphens not counted (C13). */
export function promoCodeReady(input: string): boolean {
	return input.replace(/[\s-]+/g, "").length >= PROMO_CODE_MIN;
}

export function readOfferWindow(value: unknown): OfferWindow | null {
	if (value === null || value === undefined) return null;
	const row = record(value, "window");
	const days = list(row.days, "window days").map((entry) =>
		typeof entry === "number" &&
		Number.isInteger(entry) &&
		entry >= 1 &&
		entry <= 7
			? entry
			: invalid("window day"),
	);
	if (days.length === 0 || new Set(days).size !== days.length)
		invalid("window days");
	const from =
		typeof row.from === "string" && TIME_PATTERN.test(row.from)
			? row.from
			: invalid("window start");
	const to =
		typeof row.to === "string" && TIME_PATTERN.test(row.to)
			? row.to
			: invalid("window end");
	if (to <= from) invalid("window hours");
	return { days: [...days].sort((a, b) => a - b), from, to };
}

function readOfferOrder(value: unknown): OfferOrder | null {
	if (value === null || value === undefined) return null;
	const row = record(value, "order");
	return {
		id: uuid(row.id, "order id"),
		displayNo: optionalText(row.display_no, "order number", 10),
		status:
			typeof row.status === "string" && CODE_PATTERN.test(row.status)
				? row.status
				: invalid("order status"),
	};
}

function percentOf(value: unknown): number | null {
	if (value === null || value === undefined) return null;
	const parsed = typeof value === "string" ? Number(value) : value;
	return typeof parsed === "number" &&
		Number.isFinite(parsed) &&
		parsed > 0 &&
		parsed <= 100
		? parsed
		: invalid("percent");
}

export function readVoucher(value: unknown): Voucher {
	const row = record(value, "voucher");
	const source = oneOf(["code", "campaign"] as const, row.source, "source");
	return {
		id: uuid(row.id, "voucher id"),
		couponId: uuid(row.coupon_id, "offer id"),
		name: text(row.name, "offer name", 120),
		description: optionalText(row.description, "description", 500),
		kind: oneOf(REWARD_KINDS, row.kind, "reward kind"),
		percent: percentOf(row.percent),
		amount: optionalCount(row.amount, "amount"),
		maxAmount: optionalCount(row.max_amount, "cap"),
		minBill: count(row.min_bill ?? 0, "minimum bill"),
		items: list(row.items, "items").map((entry) => text(entry, "item", 120)),
		excluded: list(row.excluded, "excluded items").map((entry) =>
			text(entry, "excluded item", 120),
		),
		window: readOfferWindow(row.window),
		perCustomer: optionalCount(row.per_customer, "per-customer limit"),
		source,
		state: oneOf(VOUCHER_STATES, row.state, "voucher state"),
		issuedAt: instant(row.issued_at, "issue time"),
		expiresAt: instant(row.expires_at, "end time"),
		lastDay: day(row.last_day, "last day"),
		startsOn:
			row.starts_on === null || row.starts_on === undefined
				? null
				: day(row.starts_on, "first day"),
		usedAt: optionalInstant(row.used_at, "use time"),
		openNow:
			row.open_now === null || row.open_now === undefined
				? null
				: typeof row.open_now === "boolean"
					? row.open_now
					: invalid("open now"),
		order: readOfferOrder(row.order),
	};
}

function readStampRewardOffer(value: unknown): StampRewardOffer {
	const row = record(value, "reward");
	return {
		id: uuid(row.id, "reward id"),
		status: oneOf(["available", "used"] as const, row.status, "reward status"),
		issuedAt: instant(row.issued_at, "reward issued"),
		usedAt: optionalInstant(row.used_at, "reward used"),
		order: readOfferOrder(row.order),
	};
}

export function readOffers(value: unknown): Offers {
	const row = record(value, "offers");
	const card = record(row.card, "card");
	return {
		now: instant(row.now, "time"),
		card: {
			enabled: card.enabled === true,
			rewardName: text(card.reward_name, "reward name", 60),
			stampsPerReward: count(card.stamps_per_reward, "stamps per reward"),
			stamps: count(card.stamps ?? 0, "stamps"),
		},
		rewards: list(row.rewards, "rewards").map(readStampRewardOffer),
		vouchers: list(row.vouchers, "vouchers").map(readVoucher),
	};
}

export function readClaimAnswer(value: unknown): ClaimAnswer {
	const row = record(value, "claim");
	if (row.state === "claimed")
		return {
			state: "claimed",
			replayed: row.replayed === true,
			voucher: readVoucher(row.voucher),
		};
	if (row.state === "refused")
		return {
			state: "refused",
			refusal: oneOf(CLAIM_REFUSALS, row.refusal, "claim refusal"),
			retryAt: optionalInstant(row.retry_at, "retry time"),
			minutes: optionalCount(row.minutes, "minutes"),
		};
	return invalid("claim state");
}

/** customer_check_cart's `offer` and an order's `offer`: what took the discount off. */
export function readAppliedOffer(value: unknown): AppliedOffer | null {
	if (value === null || value === undefined) return null;
	const row = record(value, "offer");
	const kind = oneOf(["voucher", "reward"] as const, row.kind, "offer kind");
	return {
		kind,
		voucherId:
			row.voucher_id === null || row.voucher_id === undefined
				? null
				: uuid(row.voucher_id, "voucher id"),
		name: optionalText(row.name, "offer name", 120),
		amount: count(row.amount, "offer amount"),
		lineNo:
			row.line_no === null || row.line_no === undefined
				? null
				: typeof row.line_no === "number" &&
						Number.isInteger(row.line_no) &&
						row.line_no >= 1
					? row.line_no
					: invalid("offer line"),
	};
}

/** What a voucher's refusal names: the minimum bill, the window, or the order holding it. */
export function readVoucherDetail(value: unknown): VoucherDetail {
	const row =
		value === null || value === undefined ? {} : record(value, "detail");
	return {
		minBill: optionalCount(row.min_bill, "minimum bill"),
		window: readOfferWindow(row.window),
		heldBy: readOfferOrder(row.held_by),
	};
}

export function offersArgs(
	store: string | null,
): Readonly<Record<string, unknown>> {
	return { p_store: store };
}

/** The claim's argument: the code as typed (the server normalises it); refused here past 64 characters. */
export function claimCodeArgs(code: string): Readonly<Record<string, unknown>> {
	if ([...code].length > PROMO_CODE_INPUT_MAX)
		throw new Error("a promo code is at most 64 characters as typed");
	return { p_code: code };
}

/** Whether a refusal of the placement or the cart check is a voucher's (the basket's offer is then shown refused). */
export function isVoucherRefusal(
	refusal: string | null,
): refusal is VoucherRefusal {
	return (VOUCHER_REFUSALS as readonly string[]).includes(refusal ?? "");
}
