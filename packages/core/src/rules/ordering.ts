// Online ordering rules (ADR-058, docs/deep-dives/online-ordering.md sections 3.1, 3.4, 5.7 and 12.3). The database
// owns every decision; these pure functions are the oracle its pgTAP and back-to-back tests compare against, and
// the vocabulary the apps share. They hold no brand, store or tenant data.

export type OrderType = "table" | "takeaway" | "delivery";

export const ORDER_TYPES: readonly OrderType[] = [
	"table",
	"takeaway",
	"delivery",
];

/** The POS prices one online price is computed from; null means the POS holds no value. */
export interface PosPrices {
	readonly itemListPrice: number | null;
	readonly itemTakeawayPrice: number | null;
	readonly storeListPrice: number | null;
	readonly storeTakeawayPrice: number | null;
}

/**
 * The one price rule of section 3.1: a table order takes the store's list price, else the item's; takeaway and
 * delivery take the store's takeaway price, else the item's takeaway price, else the store's list price, else the
 * item's. Null when no price applies. Mirrors app.online_item_price.
 */
export function onlineItemPrice(
	prices: PosPrices,
	orderType: OrderType,
): number | null {
	if (orderType === "table") {
		return prices.storeListPrice ?? prices.itemListPrice;
	}
	return (
		prices.storeTakeawayPrice ??
		prices.itemTakeawayPrice ??
		prices.storeListPrice ??
		prices.itemListPrice
	);
}

export const MAX_ONLINE_PRICE = 100_000_000;

/** Whether a POS price can be charged online: positive, whole dong and at most 100,000,000 (app.online_price_valid). */
export function isChargeablePrice(price: number | null | undefined): boolean {
	return (
		typeof price === "number" &&
		Number.isFinite(price) &&
		price > 0 &&
		Number.isInteger(price) &&
		price <= MAX_ONLINE_PRICE
	);
}

/** The reasons a store holds online orders, in the order app.ordering_state checks them (section 3.4). */
export const ACCEPTING_REASONS = [
	"ordering_off",
	"hours_unknown",
	"closed_today",
	"paused",
	"closed_now",
	"last_orders_passed",
	"no_staff_online",
	"busy",
] as const;

export type AcceptingReason = (typeof ACCEPTING_REASONS)[number];

export interface AcceptingInput {
	/** Settings exist, ordering is enabled and the order type is offered. */
	readonly enabled: boolean;
	readonly hoursKnown: boolean;
	readonly closedToday: boolean;
	readonly paused: boolean;
	readonly openNow: boolean;
	readonly beforeLastOrder: boolean;
	/** A staff poll in the last 180 seconds, or presence not required. */
	readonly staffPresent: boolean;
	/** Fewer placed orders than max_waiting_orders. */
	readonly underWaitingLimit: boolean;
}

export interface AcceptingDecision {
	readonly accepting: boolean;
	readonly reason: AcceptingReason | null;
}

/** The accepting decision table of section 3.4 with the priority of its reasons. */
export function acceptingDecision(input: AcceptingInput): AcceptingDecision {
	const failing: readonly [boolean, AcceptingReason][] = [
		[!input.enabled, "ordering_off"],
		[!input.hoursKnown, "hours_unknown"],
		[input.closedToday, "closed_today"],
		[input.paused, "paused"],
		[!input.openNow, "closed_now"],
		[!input.beforeLastOrder, "last_orders_passed"],
		[!input.staffPresent, "no_staff_online"],
		[!input.underWaitingLimit, "busy"],
	];
	const first = failing.find(([fails]) => fails);
	return first
		? { accepting: false, reason: first[1] }
		: { accepting: true, reason: null };
}

export const STAFF_PRESENCE_SECONDS = 180;

/** Whether a staff poll at seenAt still counts at now: 179 s fresh, 180 s stale. */
export function staffPresent(seenAt: Date, now: Date): boolean {
	const age = now.getTime() - seenAt.getTime();
	return age >= 0 && age < STAFF_PRESENCE_SECONDS * 1000;
}

/** The last instant an online order is taken before a span closes; an order at or after it is last_orders_passed. */
export function lastOrderAt(closesAt: Date, lastOrderMinutes: number): Date {
	if (
		!Number.isInteger(lastOrderMinutes) ||
		lastOrderMinutes < 0 ||
		lastOrderMinutes > 120
	) {
		throw new RangeError("last_order_minutes is a whole number from 0 to 120");
	}
	return new Date(closesAt.getTime() - lastOrderMinutes * 60_000);
}

/** An order number as staff call it out: # and three digits, four or more from 1,000 (#007, #1000). */
export function formatOrderNumber(orderNo: number): string {
	if (!Number.isInteger(orderNo) || orderNo < 1) {
		throw new RangeError("an order number is a whole number from 1");
	}
	return `#${String(orderNo).padStart(3, "0")}`;
}

export const ORDER_LINE_LIMITS = {
	maxLines: 30,
	minQuantity: 1,
	maxQuantity: 20,
	maxOptionsPerLine: 10,
	orderNoteLength: 200,
	lineNoteLength: 100,
} as const;

/** A line total as the database computes it: quantity x (unit price + options), whole dong. */
export function orderLineTotal(
	quantity: number,
	unitPrice: number,
	optionsAmount: number,
): number {
	if (
		!Number.isInteger(quantity) ||
		quantity < ORDER_LINE_LIMITS.minQuantity ||
		quantity > ORDER_LINE_LIMITS.maxQuantity
	) {
		throw new RangeError("a quantity is a whole number from 1 to 20");
	}
	if (!Number.isInteger(unitPrice) || !Number.isInteger(optionsAmount)) {
		throw new RangeError("prices are whole dong");
	}
	return quantity * (unitPrice + optionsAmount);
}
