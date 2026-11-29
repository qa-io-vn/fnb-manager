import type { BoardState } from "../orders/board-model";
import { EMPTY_BOARD } from "../orders/board-model";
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
