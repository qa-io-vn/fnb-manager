import { formatVnd } from "@fnb/zalo-mini/format";
import type { StatusPillTone } from "@fnb/zalo-mini/ui-kit";
import { clockOf, dayAndClock } from "../lib/time";
import type {
	TillBillItem,
	TillBillMatchState,
	TillBillQueue,
	TillBillQueueState,
} from "../orders/till-bill";
import { signedVnd } from "../orders/till-bill-view";

/**
 * Quản lý → "Hóa đơn cần đối chiếu" (ADR-079, Design 1 screens 12 to 14), apart from React: the filters, the words and
 * tones of a bill's state, what a row says in each column, and what the dialogs offer. The server decides every state
 * (manager_till_bill_queue); the screen only words it.
 */

export const TILL_BILLS_PATH = "/quan-ly/hoa-don-ipos";

/** The filters drawn (the design's three): Cần xem (the badge), Đã kiểm tra, Khớp. */
export const TILL_BILL_FILTERS = ["open", "checked", "matched"] as const;
export type TillBillFilter = (typeof TILL_BILL_FILTERS)[number] &
	TillBillQueueState;

/** The queue's count for the badge of Quản lý and of the section: the bills a manager must look at. */
export function openBills(
	queue: Pick<TillBillQueue, "counts"> | undefined,
): number {
	const open = queue?.counts?.open;
	return typeof open === "number" && Number.isInteger(open) && open > 0
		? open
		: 0;
}

/** The problem a row shows: the state the nightly match found, or for a checked bill the state that was checked. */
export function shownState(
	item: Pick<TillBillItem, "match_state" | "checked_state">,
): TillBillMatchState {
	if (item.match_state === "checked") return item.checked_state ?? "checked";
	return item.match_state;
}

const TONES: Readonly<Record<TillBillMatchState, StatusPillTone>> = {
	pending: "neutral",
	matched: "positive",
	not_found: "negative",
	amount_differs: "warning",
	voided: "negative",
	missing: "warning",
	not_voided: "negative",
	earned_elsewhere: "warning",
	checked: "neutral",
};

/** A state's pill tone: a word always says it too (never a colour alone). */
export function stateTone(state: TillBillMatchState): StatusPillTone {
	return TONES[state];
}

type Translate = (
	key: string,
	params?: Record<string, string | number>,
) => string;

/** "Giao hàng #027", "Mang đi #031": how the queue names the order. */
export function placeWords(
	item: Pick<TillBillItem, "order">,
	t: Translate,
): string {
	const place =
		item.order.type === "delivery"
			? t("order.delivery")
			: item.order.type === "takeaway"
				? t("order.takeaway")
				: t("tillBills.order");
	return item.order.display_no === null
		? place
		: `${place} ${item.order.display_no}`;
}

/** "#001234", or "Chưa nhập" for a bill released without a number. */
export function typedWords(
	item: Pick<TillBillItem, "bill_no">,
	t: Translate,
): string {
	return item.bill_no === null ? t("tillBills.noNumber") : `#${item.bill_no}`;
}

/** The total the synced invoice holds: "—" without one, "85.000đ (−10.000đ)" when it differs, "· đã hủy" when voided. */
export function iposWords(
	item: Pick<TillBillItem, "invoice">,
	t: Translate,
): { readonly amount: string; readonly difference: string | null } {
	const invoice = item.invoice;
	if (invoice === null)
		return { amount: t("tillBills.none"), difference: null };
	if (invoice.status === "voided")
		return {
			amount: t("tillBills.voidedTotal", {
				amount: formatVnd(invoice.net_amount),
			}),
			difference: null,
		};
	return {
		amount: formatVnd(invoice.net_amount),
		difference:
			invoice.difference === 0
				? null
				: t("tillBills.difference", { amount: signedVnd(invoice.difference) }),
	};
}

/** Who typed the number and when ("Lan · 14:12"), or who let the order go first. */
export function whoWords(
	item: Pick<TillBillItem, "captured" | "later">,
	t: Translate,
): string {
	if (item.captured !== null)
		return t("tillBills.whoAt", {
			name: item.captured.name ?? t("till.someone"),
			time: clockOf(item.captured.at),
		});
	if (item.later !== null)
		return t("tillBills.laterBy", {
			name: item.later.name ?? t("tillBills.someone"),
			time: clockOf(item.later.at),
		});
	return t("tillBills.none");
}

/**
 * The row's small print: the photo, the stamps of a member, the reason given when typing, why it went first, when it
 * was delivered or completed, and who checked it with their note.
 */
export function extraWords(item: TillBillItem, t: Translate): string[] {
	const parts: string[] = [];
	if (item.photo && !item.photo_removed) parts.push(t("tillBills.extra.photo"));
	if (item.stamps.member) {
		const state = item.stamps.state;
		if (
			state === "waiting" ||
			state === "held" ||
			state === "pending" ||
			state === "credited" ||
			state === "reversed"
		)
			parts.push(
				t(`tillBills.extra.stamps.${state}`, { count: item.stamps.stamps }),
			);
	}
	if (item.difference_reason !== null)
		parts.push(
			t("tillBills.extra.reason", {
				reason: t(`till.reason.${item.difference_reason}`),
			}),
		);
	if (item.difference_note !== null && item.difference_note !== "")
		parts.push(t("tillBills.extra.note", { note: item.difference_note }));
	if (item.later !== null)
		parts.push(t("tillBills.extra.later", { reason: item.later.reason }));
	if (item.order.type === "delivery" && item.order.completed_at !== null)
		parts.push(
			t("tillBills.extra.delivered", {
				time: clockOf(item.order.completed_at),
			}),
		);
	else if (item.order.completed_at !== null)
		parts.push(
			t("tillBills.extra.completed", {
				time: clockOf(item.order.completed_at),
			}),
		);
	if (item.checked !== null)
		parts.push(
			t("tillBills.extra.checked", {
				name: item.checked.name ?? t("tillBills.someone"),
				time: dayAndClock(item.checked.at),
				note: item.checked.note,
			}),
		);
	return parts;
}

/** Whether a row offers "Sửa số hóa đơn": while it is not matched (a checked one may still be given its right number). */
export function fixable(item: Pick<TillBillItem, "match_state">): boolean {
	return item.match_state !== "matched";
}

/** Whether a row offers "Đã kiểm tra": only a flagged bill (the server's nothing_to_check otherwise). */
export function checkable(item: Pick<TillBillItem, "match_state">): boolean {
	return (
		item.match_state === "not_found" ||
		item.match_state === "amount_differs" ||
		item.match_state === "voided" ||
		item.match_state === "missing" ||
		item.match_state === "not_voided" ||
		item.match_state === "earned_elsewhere"
	);
}

/** The stamps choices of "Đã kiểm tra": to credit stamps held or pending, to take back what was earned, or to leave them. */
export function stampsChoices(
	item: Pick<TillBillItem, "stamps">,
): readonly ("keep" | "confirm" | "reverse")[] {
	if (!item.stamps.member) return [];
	switch (item.stamps.state) {
		case "held":
		case "pending":
			return ["keep", "confirm", "reverse"];
		case "credited":
			return ["keep", "reverse"];
		default:
			return [];
	}
}

/** "dd/mm" of an ISO date ("2026-11-30" is "30/11"). */
export function shortDate(isoDate: string): string {
	const [, month = "", day = ""] = isoDate.split("-");
	return `${day}/${month}`;
}
