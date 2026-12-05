import type { Translate } from "@fnb/zalo-mini";
import {
	isOpenStatus,
	ORDERING_REASONS,
	type Order,
	type OrderingState,
	type OrderSummary,
	PLACE_REFUSALS,
} from "@fnb/zalo-mini/ordering";

// How the customer app shows an order (design spec C06, C14; native-till.md 5.1 and 5.2). The lifecycle and the money
// are apart on the server: a table order paid at the counter is accepted at once and unpaid ("Chưa thu tiền"), so the
// screen reads both. Nothing here moves an order: the counter does, and the screen only follows.

/** What the order screen headlines, one per row of its state table (a delivery's own rows, ADR-078). */
export type OrderStage =
	| "awaiting_payment"
	| "pay_at_counter"
	| "accepted"
	| "preparing"
	| "serving"
	| "ready"
	| "completed"
	| "cancelled"
	| "delivery_accepted"
	| "delivery_ready"
	| "out_for_delivery"
	| "delivered"
	| "delivery_failed";

/** A delivery: accepted (paid to the shipper later), preparing, ready to go, on its way, delivered or failed. */
function deliveryStage(order: Order): OrderStage {
	switch (order.status) {
		case "accepted":
			return "delivery_accepted";
		case "preparing":
			return "preparing";
		case "ready":
			return "delivery_ready";
		case "out_for_delivery":
			return "out_for_delivery";
		case "completed":
			return "delivered";
		case "delivery_failed":
			return "delivery_failed";
		case "awaiting_payment":
			return "awaiting_payment";
		default:
			return "cancelled";
	}
}

export function orderStage(order: Order): OrderStage {
	if (order.type === "delivery") return deliveryStage(order);
	switch (order.status) {
		case "awaiting_payment":
			return "awaiting_payment";
		case "accepted":
			// a table order paid at the counter is made once paid; a takeaway of the iPOS bill step (ADR-079) is made at
			// once and paid when it is picked up
			return order.paymentStatus === "unpaid" &&
				order.paymentMethod === "counter" &&
				!takeawayAtCounter(order)
				? "pay_at_counter"
				: "accepted";
		case "preparing":
			return "preparing";
		case "serving":
			return "serving";
		case "ready":
			return "ready";
		case "completed":
			return "completed";
		default:
			return "cancelled";
	}
}

/**
 * A takeaway of a store of the iPOS bill step (ADR-079), still unpaid: made at once, paid at the counter when it is
 * picked up ("Trả tại quầy khi lấy món"), never asked to pay first.
 */
export function takeawayAtCounter(
	order: Pick<Order, "type" | "paymentMethod" | "tillBillRequired">,
): boolean {
	return (
		order.type === "takeaway" &&
		order.paymentMethod === "counter" &&
		order.tillBillRequired === true
	);
}

export function isTerminal(order: Pick<Order, "status">): boolean {
	return (
		order.status === "completed" ||
		order.status === "cancelled" ||
		order.status === "delivery_failed"
	);
}

export type StepKey =
	| "placed"
	| "paid"
	| "preparing"
	| "serving"
	| "ready"
	| "completed"
	| "out_for_delivery"
	| "delivered"
	| "delivery_failed";

export interface TimelineStep {
	readonly key: StepKey;
	readonly at: string | null;
	/** failed: the delivery's last step, which did not go as planned */
	readonly state: "done" | "current" | "todo" | "failed";
}

/**
 * The steps of the order's timeline with the time each one happened. A table order: placed, paid at the counter,
 * preparing, on its way to the table, done. A takeaway order: placed, preparing, ready at the counter, done. A step is
 * done when its time is known; the first step not done is the current one, unless the order was cancelled.
 */
export function timelineSteps(order: Order): readonly TimelineStep[] {
	if (order.type === "delivery") return deliverySteps(order);
	const table = order.type === "table";
	const raw: readonly { key: StepKey; at: string | null }[] = table
		? [
				{ key: "placed", at: order.placedAt },
				{
					key: "paid",
					at:
						order.paymentStatus === "unpaid"
							? null
							: (order.paidAt ?? order.completedAt),
				},
				{ key: "preparing", at: order.preparingAt },
				{ key: "serving", at: order.doneAt },
				{ key: "completed", at: order.completedAt },
			]
		: [
				{ key: "placed", at: order.placedAt },
				{ key: "preparing", at: order.preparingAt },
				{ key: "ready", at: order.doneAt },
				{ key: "completed", at: order.completedAt },
			];
	let currentGiven = order.status === "cancelled";
	return raw.map((step) => {
		if (step.at !== null) return { ...step, state: "done" };
		if (!currentGiven) {
			currentGiven = true;
			return { ...step, state: "current" };
		}
		return { ...step, state: "todo" };
	});
}

/**
 * A delivery's steps: placed, preparing, ready, on its way, delivered; a failed delivery ends on its failure instead,
 * and a cancelled one has no current step.
 */
function deliverySteps(order: Order): readonly TimelineStep[] {
	const failed = order.status === "delivery_failed";
	const raw: readonly { key: StepKey; at: string | null }[] = [
		{ key: "placed", at: order.placedAt },
		{ key: "preparing", at: order.preparingAt },
		{ key: "ready", at: order.doneAt },
		{ key: "out_for_delivery", at: order.delivery?.outForDeliveryAt ?? null },
		failed
			? { key: "delivery_failed", at: order.delivery?.failedAt ?? null }
			: { key: "delivered", at: order.completedAt },
	];
	let currentGiven = order.status === "cancelled" || failed;
	return raw.map((step) => {
		if (step.key === "delivery_failed")
			return { ...step, state: "failed" as const };
		if (step.at !== null) return { ...step, state: "done" as const };
		if (!currentGiven) {
			currentGiven = true;
			return { ...step, state: "current" as const };
		}
		return { ...step, state: "todo" as const };
	});
}

/**
 * "Dự kiến giao lúc HH:MM" from the server's eta_at, while a delivery is on its way to the customer or being made;
 * once the estimate has passed it says it is nearly there; nothing without an estimate or once it ended.
 */
export function deliveryEtaLine(
	order: Pick<Order, "status" | "delivery">,
	now: number,
): ReadyLine | null {
	if (
		order.status !== "accepted" &&
		order.status !== "preparing" &&
		order.status !== "ready" &&
		order.status !== "out_for_delivery"
	)
		return null;
	const etaAt = order.delivery?.etaAt ?? null;
	if (etaAt === null) return null;
	const at = Date.parse(etaAt);
	if (!Number.isFinite(at)) return null;
	return now < at ? { kind: "at", at: etaAt } : { kind: "soon" };
}

/** The words of why the store takes no delivery now; a reason this app does not know reads as off. */
export function deliveryReasonKey(reason: string | null): string {
	return (ORDERING_REASONS as readonly string[]).includes(reason ?? "")
		? `delivery.reason.${reason}`
		: "delivery.reason.ordering_off";
}

/** Minutes from now until the order should be ready, when the server gave an estimate; never below 1. */
export function etaMinutes(order: Order, now: number): number | null {
	if (order.readyEstimateAt === null) return null;
	const left = Date.parse(order.readyEstimateAt) - now;
	return Math.max(1, Math.ceil(left / 60_000));
}

export type ReadyLine =
	| { readonly kind: "at"; readonly at: string }
	| { readonly kind: "soon" };

/**
 * "Dự kiến xong lúc HH:MM" (C06, C14) from the server's ready_estimate_at: shown while the order is accepted or being
 * made; once the estimate has passed it says the order is nearly done (the late line takes over five minutes later);
 * nothing without an estimate or in any other state.
 */
export function readyLine(
	order: Pick<Order, "status" | "readyEstimateAt">,
	now: number,
): ReadyLine | null {
	if (order.status !== "accepted" && order.status !== "preparing") return null;
	if (order.readyEstimateAt === null) return null;
	const at = Date.parse(order.readyEstimateAt);
	if (!Number.isFinite(at)) return null;
	return now < at
		? { kind: "at", at: order.readyEstimateAt }
		: { kind: "soon" };
}

export const LATE_AFTER_MS = 5 * 60_000;

/** An order still being made five minutes after its estimate (the "late" line, no character on it). */
export function isLate(order: Order, now: number): boolean {
	if (order.readyEstimateAt === null) return false;
	if (order.status !== "accepted" && order.status !== "preparing") return false;
	return now >= Date.parse(order.readyEstimateAt) + LATE_AFTER_MS;
}

/** The customer may cancel while the order waits for its online payment, or is accepted and still unpaid. */
export function canCancel(order: Order): boolean {
	return (
		order.status === "awaiting_payment" ||
		(order.status === "accepted" && order.paymentStatus === "unpaid")
	);
}

/** "Gọi nhân viên" waits two minutes after a call before it can be pressed again (design spec C06). */
export const CALL_WAIT_MS = 120_000;

export function callWaiting(calledAt: number | null, now: number): boolean {
	return calledAt !== null && now - calledAt < CALL_WAIT_MS;
}

export function openOrders(
	orders: readonly OrderSummary[],
): readonly OrderSummary[] {
	return orders.filter((order) => isOpenStatus(order.status));
}

/** The short status of an open order, in the words of the strip above the tabs and of the basket bar. */
function openOrderStatusKey(order: OrderSummary): string {
	// a delivery is paid to the shipper: accepted and ready read as a delivery's
	if (
		order.type === "delivery" &&
		(order.status === "accepted" || order.status === "ready")
	)
		return `strip.status.delivery_${order.status}`;
	// an unpaid takeaway accepted is one of a store of the iPOS bill step (elsewhere it is paid first): made at once
	if (
		order.status === "accepted" &&
		order.paymentStatus === "unpaid" &&
		order.type !== "takeaway"
	)
		return "strip.status.pay_at_counter";
	return `strip.status.${order.status}`;
}

/**
 * The open order's two lines on the basket bar: "Đơn #012" and its status, or one line for an unpaid order without a
 * number. The strip above the tabs joins them with " · ", so it never reads " · Chờ thanh toán" (deep dive C12).
 */
export function openOrderLines(
	order: OrderSummary,
	t: Translate,
): readonly [string, string | null] {
	const status = t(openOrderStatusKey(order));
	if (order.displayNo !== null)
		return [t("order.kicker", { number: order.displayNo }), status];
	if (order.status === "awaiting_payment")
		return [t("order.stage.awaiting_payment"), null];
	return [t("order.title"), status];
}

/** The i18n key of a refusal of the ordering functions; an unknown one is worded generally. */
export function refusalKey(refusal: string | null): string {
	if (refusal === null) return "order.problem.unknown";
	if ((ORDERING_REASONS as readonly string[]).includes(refusal))
		return `order.reason.${refusal}`;
	if ((PLACE_REFUSALS as readonly string[]).includes(refusal))
		return `order.problem.${refusal}`;
	return "order.problem.unknown";
}

/**
 * The words of a refused placement or basket check whose item or option left the app's menu (ADR-080: archived, hidden
 * from the app, a size or a topping that no longer exists): "vừa bị gỡ khỏi thực đơn", not "vừa hết"; null for any
 * other refusal, which refusalKey words.
 */
export function removedRefusalKey(
	refusal: string | null,
	removedItems: readonly string[] | undefined,
	removedOptions: readonly string[] | undefined,
): string | null {
	if (refusal === "item_unavailable" && (removedItems?.length ?? 0) > 0)
		return "order.problem.item_removed";
	if (refusal === "option_invalid" && (removedOptions?.length ?? 0) > 0)
		return "order.problem.option_removed";
	return null;
}

/** Whether a refusal sends the customer back to the basket (the basket changed under them). */
export function refusalBacksToCart(refusal: string | null): boolean {
	return (
		refusal === "item_unavailable" ||
		refusal === "option_invalid" ||
		refusal === "price_changed"
	);
}

/** Why the store takes no order now, or null when it does: the C15 state for closed reasons, a notice otherwise. */
export function closedKind(
	ordering: OrderingState,
): "closed" | "paused" | "unavailable" | null {
	if (ordering.accepting) return null;
	switch (ordering.reason) {
		case "closed_now":
		case "closed_today":
		case "last_orders_passed":
		case "hours_unknown":
			return "closed";
		case "paused":
			return "paused";
		default:
			return "unavailable";
	}
}
