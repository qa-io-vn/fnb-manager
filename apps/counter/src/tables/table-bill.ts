import type { BoardCall, CallReason, Order } from "../orders/types";

/**
 * "Tính tiền bàn" (design proposal 2.4, ADR-086): the open rounds of a table from every phone and from the counter, as
 * counter_table_bill answers them, and the pure rules of the dialog: which rounds can be paid here, what the chosen
 * ones come to, and how a split by rounds becomes the one or two payments counter_settle_table takes. The server
 * checks every amount again to the dong; these rules only keep the screen honest.
 */
export interface BillOrder extends Order {
	/** unpaid, not of the iPOS bill step and above 0: the counter can take its money in the table's bill */
	readonly payable: boolean;
}

export interface TableBill {
	readonly table: {
		readonly id: string;
		readonly label: string;
		readonly area: string | null;
	};
	readonly orders: readonly BillOrder[];
	readonly total: number;
	readonly unpaid: number;
	readonly paid: number;
	readonly call: {
		readonly id: string;
		readonly called_at: string;
		readonly reasons: readonly CallReason[];
	} | null;
	readonly shift_open: boolean;
}

export type SettleMethod = "cash" | "card";

export interface SettlePayment {
	readonly method: SettleMethod;
	readonly amount: number;
	/** the rounds this payment covers: sent only when there are two payments */
	readonly orders?: readonly string[];
}

export type SettleAnswer =
	| {
			readonly state: "settled";
			readonly refusal: null;
			readonly replayed: boolean;
			readonly settlement_id: string;
			readonly total: number;
			readonly payments: readonly SettlePayment[];
			readonly completed: readonly string[];
			readonly settled_at: string;
	  }
	| {
			readonly state: "refused";
			readonly refusal:
				| "request_conflict"
				| "not_at_table"
				| "order_cancelled"
				| "settled_at_till"
				| "already_paid"
				| "not_payable"
				| "amount_differs"
				| "shift_required";
			readonly replayed: boolean;
			readonly order_no?: number | null;
	  };

/** The rounds the dialog ticks first: every payable one. */
export function payableIds(bill: TableBill): string[] {
	return bill.orders.filter((order) => order.payable).map((order) => order.id);
}

/** Why a round cannot be ticked: already paid, rung up on iPOS, or nothing to pay; null when it can. */
export function notPayableReason(
	order: BillOrder,
): "paid" | "till" | "zero" | "other" | null {
	if (order.payable) return null;
	if (order.payment_status === "paid") return "paid";
	if (order.till_bill_required === true) return "till";
	if (order.total <= 0) return "zero";
	return "other";
}

/** What the chosen payable rounds come to, in whole đồng. */
export function totalOf(
	bill: TableBill,
	ids: ReadonlySet<string> | readonly string[],
): number {
	const chosen = new Set(ids);
	return bill.orders
		.filter((order) => order.payable && chosen.has(order.id))
		.reduce((sum, order) => sum + order.total, 0);
}

/** Ticks or unticks a round; a round that cannot be paid here never joins. */
export function toggleRound(
	bill: TableBill,
	chosen: ReadonlySet<string>,
	id: string,
): Set<string> {
	const next = new Set(chosen);
	if (next.has(id)) next.delete(id);
	else if (bill.orders.some((order) => order.id === id && order.payable))
		next.add(id);
	return next;
}

/**
 * A split by rounds: the chosen rounds in the order of the bill, each in the first payment unless moved to the second.
 * Two payments when both have a round, one otherwise.
 */
export function splitParts(
	bill: TableBill,
	chosen: ReadonlySet<string>,
	second: ReadonlySet<string>,
): { readonly first: string[]; readonly second: string[] } {
	const rounds = bill.orders
		.filter((order) => order.payable && chosen.has(order.id))
		.map((order) => order.id);
	return {
		first: rounds.filter((id) => !second.has(id)),
		second: rounds.filter((id) => second.has(id)),
	};
}

/**
 * The payments counter_settle_table takes, or null while they cannot be sent (nothing chosen, or a split with an empty
 * payment): one payment for every chosen round, or two that each name their rounds and their exact total.
 */
export function settlePayments(
	bill: TableBill,
	chosen: ReadonlySet<string>,
	split: {
		readonly second: ReadonlySet<string>;
		readonly methods: readonly [SettleMethod, SettleMethod];
	} | null,
	method: SettleMethod,
): { readonly orders: string[]; readonly payments: SettlePayment[] } | null {
	const parts = splitParts(bill, chosen, split?.second ?? new Set());
	const orders = [...parts.first, ...parts.second];
	if (orders.length === 0) return null;
	if (split === null)
		return { orders, payments: [{ method, amount: totalOf(bill, orders) }] };
	if (parts.first.length === 0 || parts.second.length === 0) return null;
	return {
		orders,
		payments: [
			{
				method: split.methods[0],
				amount: totalOf(bill, parts.first),
				orders: parts.first,
			},
			{
				method: split.methods[1],
				amount: totalOf(bill, parts.second),
				orders: parts.second,
			},
		],
	};
}

/** A key for what a settlement sends: the request id is kept while it stays the same, so a retry replays. */
export function settleKey(
	tableId: string,
	request: {
		readonly orders: readonly string[];
		readonly payments: readonly SettlePayment[];
	},
): string {
	return JSON.stringify([
		tableId,
		[...request.orders].sort(),
		request.payments.map((payment) => [
			payment.method,
			payment.amount,
			[...(payment.orders ?? [])].sort(),
		]),
	]);
}

const REASON_ORDER: readonly CallReason[] = [
	"bill",
	"ice",
	"clear",
	"tableware",
	"other",
];

/** The calls as the counter lists them: those asking for the bill first, then the oldest (the server's order too). */
export function sortCalls<
	C extends Pick<BoardCall, "called_at" | "label" | "reasons">,
>(calls: readonly C[]): C[] {
	return [...calls].sort(
		(a, b) =>
			Number((b.reasons ?? []).includes("bill")) -
				Number((a.reasons ?? []).includes("bill")) ||
			Date.parse(a.called_at) - Date.parse(b.called_at) ||
			a.label.localeCompare(b.label),
	);
}

/** A call's reasons with "Tính tiền" first, each once; unknown words are dropped. */
export function reasonsOf(
	call: Pick<BoardCall, "reasons"> | null | undefined,
): CallReason[] {
	const asked = new Set(call?.reasons ?? []);
	return REASON_ORDER.filter((reason) => asked.has(reason));
}
