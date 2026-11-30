import { formatVnd } from "@fnb/zalo-mini/format";
import { VIETNAM_OFFSET_MS } from "../lib/time";
import { billChip, billLetsLeave, type TillBill } from "./till-bill";
import type { Order, OrderStatus } from "./types";

/**
 * What the counter's screens of the iPOS bill step (ADR-079, the owner's Design 1) decide, apart from React: when the
 * board shows the chip, how the bill card is drawn in each state, which step the gate holds, how a total is typed and
 * read back, and what the door money says. Every rule here mirrors the server's (till-bill.ts holds the server's own
 * checks); the screen only words them.
 */

/** The states before the order leaves the counter: the lines and the bill card come first then (Design 1's layout). */
const BEFORE_LEAVING: readonly OrderStatus[] = [
	"awaiting_payment",
	"accepted",
	"preparing",
	"ready",
	"serving",
];

/** Whether an order goes through the bill step: an app order of an iPOS store, as the server flagged it at placement. */
export function hasTillBill(order: Pick<Order, "till_bill_required">): boolean {
	return order.till_bill_required === true;
}

/**
 * Design 1's layout of the order: before an order of the step leaves, its lines and the bill card come first and the
 * delivery card (the address, "Gọi", "Mở bản đồ") last; once it is on its way (and after) the delivery card is back on
 * top, for the door. Any other order keeps the delivery card on top, as before.
 */
export function deliveryCardFirst(
	order: Pick<Order, "type" | "status" | "till_bill_required">,
): boolean {
	if (order.type !== "delivery") return false;
	if (!hasTillBill(order)) return true;
	return !BEFORE_LEAVING.includes(order.status);
}

/**
 * The board's chip: "Chưa nhập iPOS" from Đang pha on (none in Mới, where nothing is made yet) until a number is
 * saved, a released order ("Nhập sau") included; "HĐ #…" once saved; nothing for a closed order or one without the
 * step.
 */
export function boardChip(
	order: Pick<Order, "till_bill_required" | "till_bill" | "status">,
): ReturnType<typeof billChip> {
	if (
		order.status === "awaiting_payment" ||
		order.status === "accepted" ||
		order.status === "completed" ||
		order.status === "cancelled" ||
		order.status === "delivery_failed"
	)
		return null;
	return billChip(order);
}

/** The gate the order meets next, or null: "Bắt đầu giao" for a delivery that is ready, "Hoàn thành" for the rest. */
export function gateOf(
	order: Pick<Order, "type" | "status" | "till_bill_required" | "till_bill">,
): "delivery" | "takeaway" | null {
	if (billLetsLeave(order)) return null;
	if (order.type === "delivery")
		return order.status === "ready" ? "delivery" : null;
	return order.status === "ready" || order.status === "serving"
		? "takeaway"
		: null;
}

/** How the bill card is drawn: the form, the saved bill, or nothing (a closed order that never got a number). */
export type CardMode = "form" | "saved" | "none";

export function cardMode(
	order: Pick<Order, "till_bill_required" | "till_bill" | "status">,
	editing: boolean,
): CardMode {
	const bill = order.till_bill;
	if (!hasTillBill(order) || bill === null || bill === undefined) return "none";
	const closedUnsold =
		order.status === "cancelled" || order.status === "delivery_failed";
	if (bill.state === "saved")
		return editing && !closedUnsold ? "form" : "saved";
	// a cancelled or failed order takes no bill (the server's order_closed)
	return closedUnsold ? "none" : "form";
}

/**
 * Whether "Sửa" is offered on a saved bill: by staff of the store until the end of the business day, by owners and
 * managers after it, never on an order that ended unsold.
 */
export function editOffered(
	order: Pick<Order, "status">,
	bill: Pick<TillBill, "editable_until">,
	manager: boolean,
	now: number,
): boolean {
	if (order.status === "cancelled" || order.status === "delivery_failed")
		return false;
	return manager || now < Date.parse(bill.editable_until);
}

/** The business day a bill may be edited in, as "30/11": the Vietnam date of the instant just before editable_until. */
export function editDay(editableUntil: string): string {
	const local = new Date(Date.parse(editableUntil) - 1 + VIETNAM_OFFSET_MS);
	const two = (value: number) => String(value).padStart(2, "0");
	return `${two(local.getUTCDate())}/${two(local.getUTCMonth() + 1)}`;
}

/**
 * A total as typed: whole đồng, with the dots, spaces or commas of grouping and an "đ" allowed ("75.000", "75 000",
 * "75000đ"); null for anything else (a letter, a sign, a decimal part such as "75.5", nothing typed).
 */
export function parseTotal(text: string): number | null {
	const trimmed = text.trim().replace(/\s*(đ|₫|d)$/iu, "");
	if (trimmed === "") return null;
	if (!/^[0-9]{1,3}([.,\s][0-9]{3})*$|^[0-9]+$/.test(trimmed)) return null;
	const value = Number(trimmed.replace(/[.,\s]/g, ""));
	return Number.isSafeInteger(value) ? value : null;
}

/** A whole amount the way the field shows it: "75.000" (grouped with dots, no "đ"). */
export function totalText(value: number): string {
	return String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** A difference with its sign: "−5.000đ", "+5.000đ", "0đ". */
export function signedVnd(difference: number): string {
	if (difference === 0) return formatVnd(0);
	return `${difference < 0 ? "−" : "+"}${formatVnd(Math.abs(difference))}`;
}

/** The bill number as the field takes it: the spaces a keyboard adds at either end are dropped, the rest kept. */
export function typedBillNo(value: string): string {
	return value.replace(/^\s+|\s+$/g, "");
}

/**
 * The money taken for an order of the step (cash or a transfer at the door, or at the till for a takeaway): the last
 * payment that went through; null while none did. It is iPOS's money, never the drawer's (settled at the till).
 */
export function doorPayment(order: Pick<Order, "money">): {
	readonly method: "cash" | "transfer" | "card";
	readonly amount: number;
} | null {
	const paid = (order.money?.payments ?? []).filter(
		(each) => each.status === "succeeded",
	);
	const last = paid.at(-1);
	if (last !== undefined) {
		const method =
			last.method === "transfer" || last.method === "card"
				? last.method
				: "cash";
		return { method, amount: last.amount };
	}
	return null;
}

/** The ways to take an order's money for iPOS: cash and a transfer at the door; a card too at the counter. */
export function tillPayMethods(
	order: Pick<Order, "type">,
): readonly ("cash" | "transfer" | "card")[] {
	return order.type === "delivery"
		? ["cash", "transfer"]
		: ["cash", "card", "transfer"];
}

/**
 * Whether "Thu tiền" belongs on an order now as far as the step goes: a delivery of the step is paid at the door, so
 * only once it is on its way (Design 1 shows no "Thu tiền" before); any other order as before.
 */
export function payableNow(
	order: Pick<Order, "type" | "status" | "till_bill_required">,
): boolean {
	if (!hasTillBill(order) || order.type !== "delivery") return true;
	return order.status === "out_for_delivery";
}
