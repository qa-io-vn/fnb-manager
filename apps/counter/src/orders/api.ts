import type { SupabaseClient } from "@supabase/supabase-js";
import { query, rpc } from "../lib/rpc";
import type { ActAnswer, Money, Order, PayAnswer, RefundAnswer } from "./types";

export type CounterAction = "start" | "done" | "complete" | "cancel";

/**
 * The cancel reasons the database takes (counter_order_act); "other" carries the words typed; outside_delivery_area
 * only for a delivery (the server's 22023 otherwise), so cancelReasonsFor offers it to delivery orders alone.
 */
export const CANCEL_REASONS = [
	"customer_request",
	"item_unavailable",
	"store_busy",
	"closing_soon",
	"payment_not_received",
	"suspected_prank",
	"outside_delivery_area",
	"other",
] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

/** The reasons offered for an order: "Ngoài khu vực giao" for a delivery only. */
export function cancelReasonsFor(
	order: Pick<Order, "type">,
): readonly CancelReason[] {
	return CANCEL_REASONS.filter(
		(reason) => reason !== "outside_delivery_area" || order.type === "delivery",
	);
}

/** The reason code sent: the code itself, or "other:<text>" with at least five characters of text. */
export function cancelReasonCode(
	reason: CancelReason,
	text: string,
): string | null {
	if (reason !== "other") return reason;
	const words = text.trim().replace(/[\r\n]+/g, " ");
	return words.length >= 5
		? `other:${[...words].slice(0, 120).join("")}`
		: null;
}

export const orderDetail = (client: SupabaseClient, order: string) =>
	rpc<Order>(client, "counter_order", { p_order: order });

export const act = (
	client: SupabaseClient,
	order: Order,
	action: CounterAction,
	reason: string | null = null,
) =>
	rpc<ActAnswer>(client, "counter_order_act", {
		p_order: order.id,
		p_action: action,
		p_expected_version: order.version,
		p_reason: reason,
	});

/** A delivery's steps at the counter (counter_delivery_act, ADR-078). */
export type DeliveryAction =
	| "out_for_delivery"
	| "delivered"
	| "delivery_failed";

/**
 * "Bắt đầu giao", "Đã giao" or "Giao không thành công" with the version seen. The shipper is a roster entry of the
 * store, or null: the server takes the caller's own entry (the person who presses it goes). The reason is a failure's
 * code (checkFailureReason); the server answers like counter_order_act: ok, refused with a refusal, or conflict.
 */
export const deliveryAct = (
	client: SupabaseClient,
	order: Order,
	action: DeliveryAction,
	options: { readonly reason?: string; readonly shipper?: string } = {},
) =>
	rpc<ActAnswer>(client, "counter_delivery_act", {
		p_order: order.id,
		p_action: action,
		p_expected_version: order.version,
		p_reason: options.reason ?? null,
		p_shipper: options.shipper ?? null,
	});

export interface DeliveryShippers {
	readonly store_id: string;
	/** the caller's own roster entry, the default shipper; null for someone not on the roster (an owner) */
	readonly me: string | null;
	readonly shippers: readonly { readonly id: string; readonly name: string }[];
}

/** Who may take a delivery out of the store: the active roster entries working there, and the caller's own. */
export const deliveryShippers = (client: SupabaseClient, store: string) =>
	rpc<DeliveryShippers>(client, "counter_delivery_shippers", {
		p_store: store,
	});

export const recordPayment = (
	client: SupabaseClient,
	order: Order,
	method: "cash" | "card",
) =>
	rpc<PayAnswer>(client, "counter_record_payment", {
		p_order: order.id,
		p_method: method,
		p_amount: order.total,
		p_expected_version: order.version,
	});

export const voidPayment = (
	client: SupabaseClient,
	payment: string,
	reason: string,
) =>
	rpc<{ state: string; refusal: string | null; order?: Order }>(
		client,
		"counter_void_payment",
		{
			p_payment: payment,
			p_reason: reason,
		},
	);

export const refund = (
	client: SupabaseClient,
	order: string,
	amount: number,
	reason: string,
) =>
	rpc<RefundAnswer>(client, "counter_refund", {
		p_order: order,
		p_amount: amount,
		p_reason: reason,
	});

/** Names of the store's people for the order's log (managers read the roster; staff see only their own name). */
export async function rosterNames(
	client: SupabaseClient,
): Promise<ReadonlyMap<string, string>> {
	try {
		const rows = await query<
			{ user_id: string | null; display_name: string }[]
		>(
			client
				.from("staff_roster")
				.select("user_id, display_name")
				.not("user_id", "is", null),
		);
		return new Map(
			rows
				.filter((row) => row.user_id !== null)
				.map((row) => [row.user_id as string, row.display_name]),
		);
	} catch {
		return new Map();
	}
}

/** What may be handed back: what was paid less what was refunded. */
export function refundable(order: Order): number {
	const money = order.money;
	if (money === undefined) return 0;
	return Math.max(0, money.paid - money.refunded);
}

/**
 * The owed refund counter_refund settles next, as it picks it: the first due one (a cancellation's or a failed
 * delivery's), else the oldest a provider failed (handed back in cash then); null when none is owed. The refunds arrive
 * in the order they were asked (requested_at, then id), as the server reads them. A refund pending at a payment
 * gateway is never among them: the gateway answers it.
 */
export function nextRefund(
	order: Pick<Order, "money" | "payment_status">,
): Money["refunds"][number] | null {
	const refunds = order.money?.refunds ?? [];
	return (
		refunds.find((each) => each.status === "due") ??
		refunds.find((each) => each.status === "failed") ??
		null
	);
}

/**
 * What one "Hoàn tiền" settles of the refunds an order owes: the amount of the next one (nextRefund). counter_refund
 * settles one owed refund a call and only for its exact amount: any other amount is a new refund by the way the order
 * was paid, leaving the owed ones open, so the counter never asks for their sum. 0 when none is owed or without the
 * order's money; the rest is offered after the order is read again.
 */
export function refundToSettle(
	order: Pick<Order, "money" | "payment_status">,
): number {
	return nextRefund(order)?.amount ?? 0;
}

/** What the order still owes back in all at the counter: every due refund and every one a provider failed. */
export function refundOwed(
	order: Pick<Order, "money" | "payment_status">,
): number {
	return (order.money?.refunds ?? [])
		.filter((each) => each.status === "due" || each.status === "failed")
		.reduce((sum, each) => sum + each.amount, 0);
}

/** What is on its way back through a payment gateway, waiting for its answer (refunds pending). */
export function refundPending(
	order: Pick<Order, "money" | "payment_status">,
): number {
	return (order.money?.refunds ?? [])
		.filter((each) => each.status === "pending")
		.reduce((sum, each) => sum + each.amount, 0);
}

/**
 * What the order's "Hoàn tiền" offers, which is also the refund dialog's limit (0: no button). While a refund is owed,
 * the next one, for its amount (anyone of the store may press it; the server asks a manager for one a provider failed).
 * Else a manager on a completed order refunds a new amount of what counter_refund accepts: what was paid less what was
 * refunded less what a gateway is still sending back. Nothing for staff then, nor before completion.
 */
export function refundOffer(order: Order, manager: boolean): number {
	if (order.payment_status === "refund_pending") {
		const settle = refundToSettle(order);
		if (settle > 0) return settle;
	}
	return manager && order.status === "completed"
		? Math.max(0, refundable(order) - refundPending(order))
		: 0;
}

/**
 * How the next refund of an order goes back, as counter_refund decides it: the next owed refund's method when it is
 * due, cash when a provider failed it; else the method of the last payment taken. Null without the order's money. A
 * VietQR refund is the shop's own transfer back to the customer, never cash from the drawer.
 */
export function refundMethod(
	order: Pick<Order, "money" | "payment_status">,
): string | null {
	const next = nextRefund(order);
	if (next !== null) return next.status === "due" ? next.method : "cash";
	const paid = (order.money?.payments ?? []).filter(
		(each) => each.status === "succeeded",
	);
	return paid.at(-1)?.method ?? null;
}
