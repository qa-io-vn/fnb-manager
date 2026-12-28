import type {
	CallReason,
	OrderStatus,
	TabLine,
	TableTab,
} from "@fnb/zalo-mini/ordering";
import {
	STORE_CODE_PATTERN,
	TABLE_TOKEN_PATTERN,
} from "../session/guest-session";

// Table mode's own logic (design proposal "multi-system and web ordering" 2.3, table screens 1, 6, 7 and 8), kept free
// of React so the decision tables can be tested: the table's link in the address, the round's steps, the table's tab
// added up by dish, and the words of a staff call.

/** The table link of a card: `#/s/<store>?t=<token>` (in the fragment, so no host log or Referer carries it). */
export interface TableEntry {
	readonly store: string;
	/** the card's token; null when the address carries none (a reload, or a link without it) */
	readonly token: string | null;
}

/** Reads the store of the path and the token of the fragment's query; null for a store the build cannot take. */
export function tableEntryFrom(
	store: string | undefined,
	search: string,
): TableEntry | null {
	const code = store?.trim() ?? "";
	if (!STORE_CODE_PATTERN.test(code)) return null;
	const raw = new URLSearchParams(search).get("t")?.trim() ?? "";
	return {
		store: code,
		token: TABLE_TOKEN_PATTERN.test(raw) ? raw : null,
	};
}

/** The steps of a round as a guest at the table sees them: no payment step, no ETA (the bill comes at the end). */
export const ROUND_STEPS = [
	"placed",
	"preparing",
	"serving",
	"completed",
] as const;
export type RoundStep = (typeof ROUND_STEPS)[number];

export type RoundState =
	| { readonly kind: "step"; readonly step: RoundStep; readonly index: number }
	| { readonly kind: "cancelled" };

/** Where a round stands: accepted → Đã gửi, preparing → Đang làm, ready and serving → Đang mang ra bàn. */
export function roundState(status: OrderStatus): RoundState {
	switch (status) {
		case "awaiting_payment":
		case "accepted":
			return { kind: "step", step: "placed", index: 0 };
		case "preparing":
			return { kind: "step", step: "preparing", index: 1 };
		case "ready":
		case "serving":
		case "out_for_delivery":
			return { kind: "step", step: "serving", index: 2 };
		case "completed":
			return { kind: "step", step: "completed", index: 3 };
		default:
			return { kind: "cancelled" };
	}
}

/**
 * The headline of a round's page. Until a staff member takes the order on, it only says the order was sent: "the
 * kitchen has your order" before anybody at the shop touched it was not true, and a guest who read it stopped
 * looking for staff when nobody had seen the order. From "preparing" on the shop has it.
 */
export function roundHeadline(
	status: OrderStatus,
): "table.round.sent" | "table.round.received" | "table.round.cancelledTitle" {
	const state = roundState(status);
	if (state.kind === "cancelled") return "table.round.cancelledTitle";
	return state.step === "placed" ? "table.round.sent" : "table.round.received";
}

export interface TabDish {
	readonly key: string;
	readonly line: TabLine;
	readonly quantity: number;
	/** the rounds it came in, by their number (null: not numbered) */
	readonly rounds: readonly (number | null)[];
}

function dishKey(line: TabLine): string {
	return JSON.stringify([
		line.itemName,
		line.sizeLabel,
		line.options.map((option) => option.name).sort(),
	]);
}

/**
 * The table's dishes added up across every round from every phone (the same dish with the same size and options is
 * one row), in the order first ordered. Cancelled rounds are not on the tab the server answers.
 */
export function tabDishes(tab: TableTab): readonly TabDish[] {
	const dishes = new Map<string, TabDish>();
	const rounds = [...tab.rounds].sort((a, b) =>
		a.placedAt.localeCompare(b.placedAt),
	);
	for (const round of rounds)
		for (const line of round.lines) {
			const key = dishKey(line);
			const known = dishes.get(key);
			dishes.set(
				key,
				known === undefined
					? { key, line, quantity: line.quantity, rounds: [round.orderNo] }
					: {
							...known,
							quantity: known.quantity + line.quantity,
							rounds: known.rounds.includes(round.orderNo)
								? known.rounds
								: [...known.rounds, round.orderNo],
						},
			);
		}
	return [...dishes.values()];
}

/** The running total of the rounds shown, and what is still to pay (the server's figures, checked against the rounds). */
export function tabTotals(tab: TableTab): {
	readonly total: number;
	readonly unpaid: number;
	readonly rounds: number;
	readonly mine: number;
} {
	return {
		total: tab.rounds.reduce((sum, round) => sum + round.total, 0),
		unpaid: tab.rounds
			.filter((round) => !round.paid)
			.reduce((sum, round) => sum + round.total, 0),
		rounds: tab.rounds.length,
		mine: tab.rounds.filter((round) => round.mine).length,
	};
}

/** The message key of a call reason's name (the brand's copy pack may say it its own way). */
export function reasonKey(reason: CallReason | null): string {
	return reason === null
		? "table.call.reason.none"
		: `table.call.reason.${reason}`;
}

/** "Đã gọi · Tính tiền, Thêm đá": the reasons of the open call, bill first; "Đã gọi nhân viên" without one. */
export function calledText(
	reasons: readonly CallReason[],
	t: (
		key: string,
		values?: Readonly<Record<string, string | number>>,
	) => string,
): string {
	if (reasons.length === 0) return t("table.call.calledPlain");
	const ordered = [...reasons].sort((a, b) =>
		a === "bill" ? -1 : b === "bill" ? 1 : 0,
	);
	return t("table.call.called", {
		reasons: ordered.map((reason) => t(reasonKey(reason))).join(", "),
	});
}

/** When a round reached each step (null for a step not reached, or a time the server did not record). */
export function stepTimes(order: {
	readonly placedAt: string;
	readonly acceptedAt: string | null;
	readonly preparingAt: string | null;
	readonly doneAt: string | null;
	readonly completedAt: string | null;
	readonly status: OrderStatus;
}): Readonly<Record<RoundStep, string | null>> {
	const state = roundState(order.status);
	const reached = state.kind === "step" ? state.index : -1;
	const at = (index: number, time: string | null) =>
		index <= reached ? time : null;
	return {
		placed: at(0, order.acceptedAt ?? order.placedAt),
		preparing: at(1, order.preparingAt),
		serving: at(2, order.doneAt),
		completed: at(3, order.completedAt),
	};
}
