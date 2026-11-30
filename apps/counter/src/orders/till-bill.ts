import type { SupabaseClient } from "@supabase/supabase-js";
import { rpc } from "../lib/rpc";
import type { Order, PayAnswer } from "./types";

/**
 * The iPOS bill step (ADR-079, docs/api.md 3.36): at a store whose till is iPOS, an app order is rung up on iPOS and its
 * bill number typed here before it leaves. The types are the server's answers; the helpers are pure and mirror the
 * database's own checks (counter_save_till_bill, counter_till_bill_later, the gate of counter_order_act and
 * counter_delivery_act), so the screen refuses what the server would and words each refusal.
 */

/** A bill total within this many đồng of the order's total passes without a reason (the owner's tolerance). */
export const TILL_BILL_TOLERANCE = 1000;
/** A bill number as iPOS prints it: 1 to 20 digits, leading zeros kept. */
export const BILL_NO_MAX = 20;
/** The note of a difference: at most 120 characters, as PostgreSQL counts them (code points). */
export const DIFFERENCE_NOTE_MAX = 120;
/** The reason of "Nhập sau" and the note of "Đã kiểm tra": at most 200 characters. */
export const TILL_TEXT_MAX = 200;
/** The largest whole-đồng total the server takes. */
export const BILL_TOTAL_MAX = 100_000_000;

/** Why a bill's total differs from the order's by more than the tolerance. */
export const DIFFERENCE_REASONS = [
	"ipos_price_stale",
	"wrong_items",
	"other",
] as const;
export type DifferenceReason = (typeof DIFFERENCE_REASONS)[number];

/** missing: no bill yet (the chip "Chưa nhập iPOS"); saved; later: released by a manager's "Nhập sau", still no number. */
export type TillBillState = "missing" | "saved" | "later";

/** The nightly match of a bill against the synced iPOS invoices. */
export type TillBillMatchState =
	| "pending"
	| "matched"
	| "not_found"
	| "amount_differs"
	| "voided"
	| "missing"
	| "not_voided"
	/** the order's stamps stand and another earn holds the same bill (a scan's capture, a phone path's earn) */
	| "earned_elsewhere"
	| "checked";

/** The states a manager must look at ("Cần xem"). */
export const PROBLEM_STATES: readonly TillBillMatchState[] = [
	"not_found",
	"amount_differs",
	"voided",
	"missing",
	"not_voided",
	"earned_elsewhere",
];

/** The stamps of an order of the step on the one card, the phone programme ("Thẻ tích dấu"). */
export interface TillBillStamps {
	readonly card: "phone";
	readonly member: boolean;
	readonly state:
		| "not_member"
		| "waiting"
		| "pending"
		| "held"
		| "credited"
		| "reversed"
		| "none";
	readonly stamps: number;
}

export interface PersonAt {
	readonly by: string | null;
	readonly name: string | null;
	readonly at: string;
}

/** An order's bill as counter_board and counter_order carry it (app.till_bill_json); null for an order without the step. */
export interface TillBill {
	readonly required: true;
	readonly state: TillBillState;
	readonly id: string | null;
	/** 0 before the first save; every save sends the version it saw */
	readonly version: number;
	readonly bill_no: string | null;
	readonly bill_total: number | null;
	readonly order_total: number;
	readonly difference: number | null;
	readonly difference_reason: DifferenceReason | null;
	readonly difference_note: string | null;
	/** a photo is attached (never its path) */
	readonly photo: boolean;
	readonly captured_by: string | null;
	readonly captured_by_name: string | null;
	readonly captured_at: string | null;
	readonly edited_by: string | null;
	readonly edited_by_name: string | null;
	readonly edited_at: string | null;
	readonly later: {
		readonly by: string | null;
		readonly by_name: string | null;
		readonly at: string;
		readonly reason: string;
	} | null;
	/** the end of the order's business day: staff edit until then, managers after */
	readonly editable_until: string;
	readonly staff_may_edit: boolean;
	readonly match_state: TillBillMatchState;
	readonly stamps: TillBillStamps;
}

export type SaveTillBillRefusal =
	| "not_till_bill"
	| "order_closed"
	| "reason_required"
	| "note_required"
	| "note_invalid"
	| "photo_missing"
	| "bill_no_taken"
	/** the order's stamps stand and another earn already holds the corrected number */
	| "bill_earned_elsewhere"
	| "manager_required"
	| "conflict";

export interface SaveTillBillAnswer {
	readonly state: "saved" | "refused" | "conflict";
	readonly refusal: SaveTillBillRefusal | null;
	readonly replayed: boolean;
	/** with reason_required and note_required: the bill's total less the order's */
	readonly difference?: number;
	/** with bill_no_taken: the order of the store's day that holds the number */
	readonly taken_by?: {
		readonly order_id: string;
		readonly display_no: string | null;
		readonly type: string;
	};
	readonly bill: TillBill | null;
	readonly order: Order;
}

export interface LaterAnswer {
	readonly state: "released" | "refused";
	readonly refusal:
		| "not_till_bill"
		| "bill_saved"
		| "manager_required"
		| "order_closed"
		| null;
	readonly replayed: boolean;
	readonly bill: TillBill | null;
	readonly order: Order;
}

export interface PhotoPlace {
	readonly bucket: string;
	readonly path: string;
	readonly content_type: "image/jpeg";
	readonly max_bytes: number;
}

export type PhotoPathAnswer =
	| { readonly state: "ok"; readonly refusal: null; readonly photo: PhotoPlace }
	| {
			readonly state: "refused";
			readonly refusal: "not_till_bill" | "order_closed";
			readonly photo: null;
	  };

/** A bill of the managers' list "Hóa đơn cần đối chiếu" (app.till_bill_item_json). */
export interface TillBillItem {
	readonly id: string;
	readonly version: number;
	readonly business_date: string;
	readonly order: {
		readonly id: string;
		readonly display_no: string | null;
		readonly type: string;
		readonly status: string;
		readonly placed_at: string;
		readonly out_for_delivery_at: string | null;
		readonly completed_at: string | null;
		readonly total: number;
	};
	readonly bill_no: string | null;
	readonly bill_total: number | null;
	readonly order_total: number;
	readonly difference_reason: DifferenceReason | null;
	readonly difference_note: string | null;
	readonly photo: boolean;
	readonly photo_removed: boolean;
	readonly captured: PersonAt | null;
	readonly edited: PersonAt | null;
	readonly later: (PersonAt & { readonly reason: string }) | null;
	readonly match_state: TillBillMatchState;
	readonly checked_state: TillBillMatchState | null;
	readonly matched_at: string | null;
	readonly checked: (PersonAt & { readonly note: string }) | null;
	readonly invoice: {
		readonly id: string;
		readonly receipt_no: string | null;
		readonly net_amount: number;
		readonly status: "completed" | "edited" | "voided" | "refund";
		readonly sold_at: string;
		/** the iPOS net less the order's total */
		readonly difference: number;
	} | null;
	readonly stamps: TillBillStamps;
}

export type TillBillQueueState =
	| "open"
	| "checked"
	| "matched"
	| "pending"
	| "all";

export interface TillBillQueue {
	readonly store_id: string;
	readonly state: TillBillQueueState;
	/** open is the badge of Quản lý ("Cần xem") */
	readonly counts: {
		readonly open: number;
		readonly checked: number;
		readonly matched: number;
		readonly pending: number;
	};
	readonly last_sync_at: string | null;
	readonly items: readonly TillBillItem[];
}

export interface TillBillCandidates {
	readonly bill: TillBillItem;
	readonly window: { readonly from: string; readonly to: string };
	readonly source: string | null;
	readonly candidates: readonly {
		readonly invoice_id: string;
		readonly receipt_no: string;
		readonly sold_at: string;
		readonly net_amount: number;
		readonly source_name: string | null;
		readonly linked_here: boolean;
		/** another earn already holds this invoice (a scan's capture, a phone path's earn): one sale earns once */
		readonly earned_elsewhere?: boolean;
	}[];
}

export interface ManagerBillAnswer {
	readonly state: "fixed" | "checked" | "refused" | "conflict";
	readonly refusal:
		| "bill_no_taken"
		| "bill_earned_elsewhere"
		| "conflict"
		| "already_checked"
		| "nothing_to_check"
		| "no_stamps"
		| "stamps_reversed"
		| "own_bill"
		| null;
	readonly replayed: boolean;
	readonly taken_by?: {
		readonly order_id: string;
		readonly display_no: string | null;
		readonly type: string;
	};
	readonly bill: TillBillItem;
}

export type BillPhotoAnswer =
	| {
			readonly state: "ok";
			readonly refusal: null;
			readonly photo: {
				readonly bucket: string;
				readonly path: string;
				readonly hash: string;
				readonly signed_seconds: number;
			};
	  }
	| {
			readonly state: "refused";
			readonly refusal: "no_photo" | "photo_removed";
			readonly photo: null;
	  };

// the characters PostgreSQL's [[:cntrl:]] matches on the server: C0, DEL and C1 (so a text stays on one line)
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what the check refuses
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;
/** a phone number in a text: nine digits or more, each followed by at most one other character (the server's) */
const PHONE_IN_TEXT = /([0-9][^0-9]?){9,}/u;

/** A bill number the server takes: 1 to 20 ASCII digits, not zeros only; leading zeros are kept as printed. */
export function billNoValid(value: string): boolean {
	return /^[0-9]{1,20}$/.test(value) && !/^0+$/.test(value);
}

/** The matching form of a number, as the server keys it: leading zeros dropped. */
export function billKey(value: string): string {
	const trimmed = value.trim().toUpperCase();
	if (/^0+$/.test(trimmed)) return "0";
	return trimmed.replace(/^0+/, "");
}

/** Whether a bill total needs a reason and a note: more than 1.000đ away from the order's total, either way. */
export function needsReason(billTotal: number, orderTotal: number): boolean {
	return Math.abs(billTotal - orderTotal) > TILL_BILL_TOLERANCE;
}

export type TextCheck =
	| { readonly ok: true; readonly text: string }
	| {
			readonly ok: false;
			readonly error: "required" | "tooLong" | "oneLine" | "phone";
	  };

/** A note or reason of the step: trimmed, 1 to max characters (code points), one line, never a phone number. */
export function checkTillText(value: string, max: number): TextCheck {
	const text = value.replace(/^\s+|\s+$/g, "");
	if (text === "") return { ok: false, error: "required" };
	if (CONTROL.test(text)) return { ok: false, error: "oneLine" };
	if ([...text].length > max) return { ok: false, error: "tooLong" };
	if (PHONE_IN_TEXT.test(text)) return { ok: false, error: "phone" };
	return { ok: true, text };
}

export interface BillForm {
	readonly billNo: string;
	readonly total: number | null;
	readonly reason: DifferenceReason | null;
	readonly note: string;
}

export type BillFormCheck =
	| {
			readonly ok: true;
			readonly billNo: string;
			readonly total: number;
			readonly reason: DifferenceReason | null;
			readonly note: string | null;
	  }
	| {
			readonly ok: false;
			readonly field: "billNo" | "total" | "reason" | "note";
			readonly error: string;
	  };

/**
 * The form of "Lưu hóa đơn" checked as the server checks it, first problem first: the number (digits, 1 to 20, not
 * zeros only), the total (whole đồng, 0 to 100,000,000), and beyond 1.000đ of difference a reason and a note of 1 to 120
 * characters on one line without a phone number. Within the tolerance the reason and note are not sent (the server would
 * drop them).
 */
export function checkBillForm(
	form: BillForm,
	orderTotal: number,
): BillFormCheck {
	if (!billNoValid(form.billNo)) {
		return {
			ok: false,
			field: "billNo",
			error: form.billNo === "" ? "required" : "digits",
		};
	}
	if (
		form.total === null ||
		!Number.isInteger(form.total) ||
		form.total < 0 ||
		form.total > BILL_TOTAL_MAX
	) {
		return { ok: false, field: "total", error: "whole" };
	}
	if (!needsReason(form.total, orderTotal)) {
		return {
			ok: true,
			billNo: form.billNo,
			total: form.total,
			reason: null,
			note: null,
		};
	}
	if (form.reason === null)
		return { ok: false, field: "reason", error: "required" };
	const note = checkTillText(form.note, DIFFERENCE_NOTE_MAX);
	if (!note.ok) return { ok: false, field: "note", error: note.error };
	return {
		ok: true,
		billNo: form.billNo,
		total: form.total,
		reason: form.reason,
		note: note.text,
	};
}

/**
 * The gate, mirrored: whether an order may leave ("Bắt đầu giao" for a delivery, "Hoàn thành" for the rest) as far as
 * its bill goes; "Xong" is never blocked. An order without the step is never held by it.
 */
export function billLetsLeave(
	order: Pick<Order, "till_bill_required" | "till_bill">,
): boolean {
	if (order.till_bill_required !== true) return true;
	return (
		order.till_bill?.state === "saved" || order.till_bill?.state === "later"
	);
}

/** The board's chip: "Chưa nhập iPOS" until a number is saved (a released order keeps it), the number once saved. */
export function billChip(
	order: Pick<Order, "till_bill_required" | "till_bill">,
):
	| { readonly kind: "missing" }
	| { readonly kind: "saved"; readonly billNo: string }
	| null {
	if (order.till_bill_required !== true || order.till_bill == null) return null;
	if (order.till_bill.state === "saved" && order.till_bill.bill_no !== null) {
		return { kind: "saved", billNo: order.till_bill.bill_no };
	}
	return { kind: "missing" };
}

/** Whether a staff member may still edit the bill at an instant (before the end of the business day); managers always may. */
export function mayEditBill(
	bill: Pick<TillBill, "editable_until">,
	manager: boolean,
	now: Date,
): boolean {
	return manager || now.getTime() < Date.parse(bill.editable_until);
}

/** The photo's object: what the server stores and compares is its SHA-256 in lower-case hex. */
export async function photoHash(bytes: ArrayBuffer): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** "Lưu hóa đơn": the photo is {path, hash} of an object uploaded to photoPath's place, {remove: true}, or null to keep it. */
export const saveTillBill = (
	client: SupabaseClient,
	order: Pick<Order, "id" | "till_bill">,
	form: {
		readonly billNo: string;
		readonly total: number;
		readonly reason: DifferenceReason | null;
		readonly note: string | null;
		readonly photo:
			| { readonly path: string; readonly hash: string }
			| { readonly remove: true }
			| null;
	},
) =>
	rpc<SaveTillBillAnswer>(client, "counter_save_till_bill", {
		p_order: order.id,
		p_bill_no: form.billNo,
		p_total: form.total,
		p_reason: form.reason,
		p_note: form.note,
		p_photo: form.photo,
		p_expected_version: order.till_bill?.version ?? 0,
	});

/**
 * "Đã thu" for an order of the step: the order's total in cash, by card or by a transfer to the shop's account, recorded
 * as settled at the till (never in the app's drawer, no shift needed); refusals as counter_record_payment's.
 */
export const recordTillPayment = (
	client: SupabaseClient,
	order: Pick<Order, "id" | "total" | "version">,
	method: "cash" | "card" | "transfer",
) =>
	rpc<PayAnswer>(client, "counter_record_payment", {
		p_order: order.id,
		p_method: method,
		p_amount: order.total,
		p_expected_version: order.version,
	});

export interface VoidTillPaymentAnswer {
	readonly state: "voided" | "refused";
	readonly refusal:
		| "not_voidable"
		| "order_completed"
		| "has_refunds"
		| "manager_required"
		| null;
	readonly replayed?: boolean;
	readonly order: Order;
}

/**
 * "Bỏ khoản đã thu": undoes the money recorded for an order's iPOS bill (counter_void_payment, with a reason): the person
 * who recorded it within 10 minutes, an owner or manager after that; never once the order completed. The order is
 * unpaid again, so it may be cancelled or its delivery reported as failed; the bill itself is voided on iPOS.
 */
export const voidTillPayment = (
	client: SupabaseClient,
	payment: string,
	reason: string,
) =>
	rpc<VoidTillPaymentAnswer>(client, "counter_void_payment", {
		p_payment: payment,
		p_reason: reason,
	});

/** Where to upload the bill photo (a fresh name each time); then storage.from(bucket).upload(path, jpeg). */
export const tillBillPhotoPath = (client: SupabaseClient, order: string) =>
	rpc<PhotoPathAnswer>(client, "counter_till_bill_photo_path", {
		p_order: order,
	});

/** "Nhập sau": a manager lets the order leave without its bill, with a reason. */
export const releaseTillBill = (
	client: SupabaseClient,
	order: string,
	reason: string,
) =>
	rpc<LaterAnswer>(client, "counter_till_bill_later", {
		p_order: order,
		p_reason: reason,
	});

export const tillBillQueue = (
	client: SupabaseClient,
	store: string,
	state: TillBillQueueState = "open",
) =>
	rpc<TillBillQueue>(client, "manager_till_bill_queue", {
		p_store: store,
		p_state: state,
	});

export const tillBillCandidates = (client: SupabaseClient, bill: string) =>
	rpc<TillBillCandidates>(client, "manager_till_bill_candidates", {
		p_bill: bill,
	});

/** "Lưu số mới": the match runs again at once against the data already synced. */
export const fixTillBill = (
	client: SupabaseClient,
	bill: Pick<TillBillItem, "id" | "version">,
	billNo: string,
) =>
	rpc<ManagerBillAnswer>(client, "manager_fix_till_bill", {
		p_bill: bill.id,
		p_bill_no: billNo,
		p_expected_version: bill.version,
	});

/** "Đã kiểm tra" with a note; the stamps confirmed, reversed or left (null). */
export const checkTillBill = (
	client: SupabaseClient,
	bill: Pick<TillBillItem, "id" | "version">,
	note: string,
	stamps: "confirm" | "reverse" | null = null,
) =>
	rpc<ManagerBillAnswer>(client, "manager_check_till_bill", {
		p_bill: bill.id,
		p_note: note,
		p_stamps: stamps,
		p_expected_version: bill.version,
	});

/** Where the photo is; the screen then asks Storage for a signed link of signed_seconds (managers and owners only). */
export const tillBillPhoto = (client: SupabaseClient, bill: string) =>
	rpc<BillPhotoAnswer>(client, "manager_till_bill_photo", { p_bill: bill });
