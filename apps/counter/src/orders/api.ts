import type { SupabaseClient } from "@supabase/supabase-js";
import { query, rpc } from "../lib/rpc";
import type { ActAnswer, Order, PayAnswer, RefundAnswer } from "./types";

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
 * What the counter can settle now of the refunds an order owes: those due (a cancellation's or a failed delivery's,
 * counter_refund's "due refund") and those a provider failed (handed back in cash then). A refund pending at a payment
 * gateway is not among them: the gateway answers it. 0 without the order's money.
 */
export function refundToSettle(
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
 * How the next refund of an order goes back, as counter_refund decides it: a due refund's method; cash for a refund a
 * provider failed; else the method of the last payment taken. Null without the order's money. A VietQR refund is the
 * shop's own transfer back to the customer, never cash from the drawer.
 */
export function refundMethod(
	order: Pick<Order, "money" | "payment_status">,
): string | null {
	const refunds = order.money?.refunds ?? [];
	const due = refunds.find((each) => each.status === "due");
	if (due !== undefined) return due.method;
	if (refunds.some((each) => each.status === "failed")) return "cash";
	const paid = (order.money?.payments ?? []).filter(
		(each) => each.status === "succeeded",
	);
	return paid.at(-1)?.method ?? null;
}
