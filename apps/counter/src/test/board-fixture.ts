import type { BoardState } from "../orders/board-model";
import { EMPTY_BOARD } from "../orders/board-model";
import type { TillBill, TillBillItem } from "../orders/till-bill";
import type { Order, OrderLine, OrderStatus } from "../orders/types";

// Synthetic orders and boards for the component tests of the queue and the order (all values invented).

export function line(
	name: string,
	quantity = 1,
	overrides: Partial<OrderLine> = {},
): OrderLine {
	return {
		line_no: 1,
		item_id: "aaaaaaaa-0000-4000-8000-000000000001",
		size_id: "aaaaaaaa-0000-4000-8000-000000000002",
		item_name: name,
		size_label: null,
		quantity,
		unit_price: 30_000,
		options: [],
		options_amount: 0,
		line_total: 30_000 * quantity,
		counts_for_stamps: true,
		note: null,
		...overrides,
	};
}

export function orderOf(
	id: string,
	status: OrderStatus,
	overrides: Partial<Order> = {},
): Order {
	return {
		id,
		order_no: 1,
		display_no: "#A01",
		business_date: "2026-11-28",
		source: "native-app",
		type: "table",
		table: { id: "t", label: "Bàn 7" },
		pickup_at: null,
		status,
		payment_status: "paid",
		payment_method: "counter",
		version: 1,
		subtotal: 30_000,
		discount_amount: 0,
		total: 30_000,
		note: null,
		placed_at: "2026-11-28T03:00:00Z",
		accepted_at: "2026-11-28T03:00:00Z",
		preparing_at: null,
		done_at: null,
		completed_at: null,
		paid_at: "2026-11-28T03:00:00Z",
		cancelled_at: null,
		cancel_reason: null,
		lines: [line("Mẫu một")],
		...overrides,
	};
}

/** A loaded board holding the orders, taking orders unless told otherwise. */
export function boardOf(
	orders: readonly Order[],
	overrides: Partial<BoardState> = {},
): BoardState {
	return {
		...EMPTY_BOARD,
		loaded: true,
		lastOkAt: Date.parse("2026-11-28T03:05:00Z"),
		ordering: { accepting: true, reason: null },
		orders: new Map(orders.map((order) => [order.id, order])),
		...overrides,
	};
}

/**
 * The iPOS bill of an order of the step (ADR-079) as counter_board and counter_order carry it: missing by default, at
 * version 0, editable by staff until the end of 28/11 (Vietnam time), the customer a member waiting for the stamps.
 */
export function tillBillOf(overrides: Partial<TillBill> = {}): TillBill {
	return {
		required: true,
		state: "missing",
		id: null,
		version: 0,
		bill_no: null,
		bill_total: null,
		order_total: 29_000,
		difference: null,
		difference_reason: null,
		difference_note: null,
		photo: false,
		captured_by: null,
		captured_by_name: null,
		captured_at: null,
		edited_by: null,
		edited_by_name: null,
		edited_at: null,
		later: null,
		editable_until: "2026-11-28T17:00:00Z",
		staff_may_edit: true,
		match_state: "pending",
		stamps: { card: "phone", member: true, state: "waiting", stamps: 0 },
		...overrides,
	};
}

/** A saved bill: number 001234 at the order's total, typed by a synthetic staff member at 14:12. */
export function savedBillOf(overrides: Partial<TillBill> = {}): TillBill {
	return tillBillOf({
		state: "saved",
		id: "bbbbbbbb-0000-4000-8000-000000000001",
		version: 1,
		bill_no: "001234",
		bill_total: 29_000,
		difference: 0,
		captured_by: "u1",
		captured_by_name: "Thu ngân mẫu",
		captured_at: "2026-11-28T07:12:00Z",
		...overrides,
	});
}

/** An app delivery of the step (paid at the door), ready by default. */
export function tillOrderOf(
	id: string,
	status: OrderStatus,
	overrides: Partial<Order> = {},
): Order {
	return orderOf(id, status, {
		display_no: "#027",
		type: "delivery",
		table: null,
		source: "native-app",
		payment_status: "unpaid",
		payment_method: "counter",
		paid_at: null,
		total: 29_000,
		subtotal: 29_000,
		delivery_fee: 0,
		till_bill_required: true,
		till_bill: tillBillOf(),
		...overrides,
	});
}

/** A bill of the managers' list (manager_till_bill_queue): delivery #027 of 75.000đ, typed 001234, not found on iPOS. */
export function tillBillItemOf(
	overrides: Partial<TillBillItem> = {},
): TillBillItem {
	return {
		id: "bbbbbbbb-0000-4000-8000-000000000001",
		version: 2,
		business_date: "2026-11-30",
		order: {
			id: "oooooooo-0000-4000-8000-000000000027",
			display_no: "#027",
			type: "delivery",
			status: "completed",
			placed_at: "2026-11-30T07:02:00Z",
			out_for_delivery_at: "2026-11-30T07:20:00Z",
			completed_at: "2026-11-30T07:45:00Z",
			total: 75_000,
		},
		bill_no: "001234",
		bill_total: 75_000,
		order_total: 75_000,
		difference_reason: null,
		difference_note: null,
		photo: true,
		photo_removed: false,
		captured: { by: "u1", name: "Thu ngân mẫu", at: "2026-11-30T07:12:00Z" },
		edited: null,
		later: null,
		match_state: "not_found",
		checked_state: null,
		matched_at: null,
		checked: null,
		invoice: null,
		stamps: { card: "phone", member: true, state: "held", stamps: 0 },
		...overrides,
	};
}
