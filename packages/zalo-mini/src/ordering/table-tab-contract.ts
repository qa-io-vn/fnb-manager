import { ORDER_STATUSES, type OrderStatus } from "./contract";

/**
 * The table's tab and the reasons of a staff call (design proposal "multi-system and web ordering" 2.3, table screens
 * 7 and 8; docs/api.md customer_table_orders, customer_call_staff). "Bàn 5 đã gọi" shows every round the table ordered
 * from every phone and from the counter, with dishes, quantities and states, and one running total; it never carries
 * a login, a name, a phone or a note. A call names one of a fixed set of reasons; the brand's copy pack names each.
 */

/** The reasons a table may call staff for, bill first (app.table_call_reasons). */
export const CALL_REASONS = [
	"bill",
	"ice",
	"clear",
	"tableware",
	"other",
] as const;
export type CallReason = (typeof CALL_REASONS)[number];

export function isCallReason(value: unknown): value is CallReason {
	return (CALL_REASONS as readonly unknown[]).includes(value);
}

/** Known reasons of an answer, in its order; an unknown code (a newer server) is left out, not an error. */
export function readCallReasons(value: unknown): readonly CallReason[] {
	if (!Array.isArray(value)) return [];
	const reasons: CallReason[] = [];
	for (const entry of value)
		if (isCallReason(entry) && !reasons.includes(entry)) reasons.push(entry);
	return reasons;
}

export interface TabLine {
	readonly itemName: string;
	readonly itemNameEn: string | null;
	readonly sizeLabel: string | null;
	readonly sizeLabelEn: string | null;
	readonly quantity: number;
	readonly options: readonly {
		readonly name: string;
		readonly nameEn: string | null;
	}[];
}

export interface TabRound {
	readonly orderNo: number | null;
	readonly status: OrderStatus;
	readonly paid: boolean;
	readonly placedAt: string;
	readonly total: number;
	/** the caller placed it (nothing else about who did) */
	readonly mine: boolean;
	readonly lines: readonly TabLine[];
}

export interface TableTab {
	readonly label: string;
	readonly area: string | null;
	readonly rounds: readonly TabRound[];
	readonly total: number;
	readonly unpaid: number;
	/** the open staff call of the table, until staff clear it */
	readonly call: {
		readonly calledAt: string;
		readonly reasons: readonly CallReason[];
	} | null;
}

export type TableTabAnswer =
	| { readonly state: "ok"; readonly tab: TableTab }
	| {
			readonly state: "refused";
			readonly refusal: string;
			readonly retryAt: string | null;
	  };

type Row = Readonly<Record<string, unknown>>;

function invalid(what: string): never {
	throw new Error(`the table tab has no valid ${what}`);
}

function record(value: unknown, what: string): Row {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Row)
		: invalid(what);
}

function list(value: unknown, what: string): readonly unknown[] {
	return Array.isArray(value) ? value : invalid(what);
}

function text(value: unknown, what: string): string {
	return typeof value === "string" && value.trim() !== ""
		? value
		: invalid(what);
}

function optionalText(value: unknown, what: string): string | null {
	if (value === null || value === undefined) return null;
	return typeof value === "string" ? value.trim() || null : invalid(what);
}

function amount(value: unknown, what: string): number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? value
		: invalid(what);
}

function instant(value: unknown, what: string): string {
	return typeof value === "string" && !Number.isNaN(Date.parse(value))
		? value
		: invalid(what);
}

function readLine(value: unknown): TabLine {
	const row = record(value, "line");
	const quantity = amount(row.quantity, "quantity");
	if (quantity < 1) invalid("quantity");
	return {
		itemName: text(row.item_name, "item name"),
		itemNameEn: optionalText(row.item_name_en, "item English name"),
		sizeLabel: optionalText(row.size_label, "size"),
		sizeLabelEn: optionalText(row.size_label_en, "size English name"),
		quantity,
		options: list(row.options ?? [], "options").map((entry) => {
			const option = record(entry, "option");
			return {
				name: text(option.name, "option name"),
				nameEn: optionalText(option.name_en, "option English name"),
			};
		}),
	};
}

function readRound(value: unknown): TabRound {
	const row = record(value, "round");
	const status = ORDER_STATUSES.find((candidate) => candidate === row.status);
	if (status === undefined) invalid("round state");
	const orderNo =
		row.order_no === null || row.order_no === undefined
			? null
			: amount(row.order_no, "round number");
	return {
		orderNo,
		status,
		paid: row.payment_status === "paid",
		placedAt: instant(row.placed_at, "round time"),
		total: amount(row.total, "round total"),
		mine: row.mine === true,
		lines: list(row.lines, "lines").map(readLine),
	};
}

/** customer_table_orders' answer; anything malformed throws (the screen shows it as a failed load). */
export function readTableTab(value: unknown): TableTabAnswer {
	const row = record(value, "answer");
	if (row.state === "refused")
		return {
			state: "refused",
			refusal: text(row.refusal, "refusal"),
			retryAt:
				row.retry_at === null || row.retry_at === undefined
					? null
					: instant(row.retry_at, "retry time"),
		};
	if (row.state !== "ok") invalid("state");
	const table = record(row.table, "table");
	const call =
		row.call === null || row.call === undefined
			? null
			: record(row.call, "call");
	return {
		state: "ok",
		tab: {
			label: text(table.label, "table label"),
			area: optionalText(table.area, "table area"),
			rounds: list(row.rounds, "rounds").map(readRound),
			total: amount(row.total, "total"),
			unpaid: amount(row.unpaid, "unpaid"),
			call:
				call === null
					? null
					: {
							calledAt: instant(call.called_at, "call time"),
							reasons: readCallReasons(call.reasons),
						},
		},
	};
}

/** The arguments of customer_call_staff: the Mini App's two, or three with a reason. */
export function callArgs(
	store: string,
	token: string,
	reason: CallReason | null,
): Readonly<Record<string, string>> {
	return reason === null
		? { p_store_code: store, p_table_token: token }
		: { p_store_code: store, p_table_token: token, p_reason: reason };
}
