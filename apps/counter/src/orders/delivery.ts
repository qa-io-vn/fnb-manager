import { formatPhone, formatVnd } from "@fnb/zalo-mini/format";
import { timeOn } from "./order-bits";
import type {
	DeliveryContact,
	DeliveryFailureReason,
	Order,
	TimelineEvent,
} from "./types";

/**
 * Delivery at the counter (ADR-078): the words and links of a delivery order. The store's own staff deliver it, the
 * customer pays the shipper at the door, and the counter records the payment when the shipper is back. Every helper
 * here is pure: what to call, what to show and what to send, mirrored from the database's own checks
 * (counter_delivery_act, app.delivery_contact_json) so the screen refuses what the server would.
 */

type Translate = (
	key: string,
	params?: Record<string, string | number>,
) => string;

/** The reasons of a failed delivery, as counter_delivery_act takes them; "other" needs the shipper's words. */
export const DELIVERY_FAILURE_REASONS: readonly DeliveryFailureReason[] = [
	"not_reachable",
	"refused",
	"address_wrong",
	"other",
];

/** The most characters of the words of "other" (the server's 100, counted as PostgreSQL counts them: code points). */
export const FAILURE_TEXT_MAX = 100;

// the characters PostgreSQL's [[:cntrl:]] matches on the server: C0, DEL and C1 (so the words stay on one line)
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what the check refuses
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;
/** a phone number in the words: nine digits or more, each followed by at most one other character (the server's) */
const PHONE_IN_TEXT = /([0-9][^0-9]?){9,}/u;

export type FailureCheck =
	| { readonly ok: true; readonly code: string }
	| {
			readonly ok: false;
			/** required: no reason or no words; tooLong: over 100; oneLine: a line break or control; phone: a number */
			readonly error: "reason" | "required" | "tooLong" | "oneLine" | "phone";
	  };

/**
 * The reason sent with "Giao không thành công": the code itself, or "other:<words>" with the words trimmed. The words
 * are at most 100 characters on one line and never a phone number (the server's 22023 otherwise): the shipper writes
 * what happened, never the address or the receiver's number.
 */
export function checkFailureReason(
	reason: DeliveryFailureReason | null,
	text: string,
): FailureCheck {
	if (reason === null) return { ok: false, error: "reason" };
	if (reason !== "other") return { ok: true, code: reason };
	const words = text.replace(/^ +| +$/g, "");
	if (words === "") return { ok: false, error: "required" };
	if (CONTROL.test(words)) return { ok: false, error: "oneLine" };
	if ([...words].length > FAILURE_TEXT_MAX)
		return { ok: false, error: "tooLong" };
	if (PHONE_IN_TEXT.test(words)) return { ok: false, error: "phone" };
	return { ok: true, code: `other:${words}` };
}

/** The address on a map: Google Maps' search for the address as typed; null when there is nothing to look for. */
export function mapsUrl(address: string | null | undefined): string | null {
	if (address === null || address === undefined || address.trim() === "")
		return null;
	return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

/** A Vietnamese mobile kept in E.164, the only phone the server stores for a receiver. */
const RECEIVER_PHONE = /^\+84[35789][0-9]{8}$/;

/** "tel:" and the receiver's phone when it is a Vietnamese mobile in E.164; null for anything else (never a link built from other text). */
export function telHref(phone: string | null | undefined): string | null {
	return typeof phone === "string" && RECEIVER_PHONE.test(phone)
		? `tel:${phone}`
		: null;
}

/** The receiver's phone written the Vietnamese way ("0912 345 678"), or the text as kept. */
export function phoneWords(phone: string): string {
	return formatPhone(phone);
}

/** The receiver's phone as it is copied: the Vietnamese way without spaces ("0912345678"); null when not a mobile. */
export function phoneToCopy(phone: string | null | undefined): string | null {
	return typeof phone === "string" && RECEIVER_PHONE.test(phone)
		? `0${phone.slice(3)}`
		: null;
}

/** A fee in words: "Miễn phí giao" for 0 (never "0đ"), else the amount ("15.000đ"). */
export function feeWords(fee: number, t: Translate): string {
	return fee === 0 ? t("delivery.feeFree") : formatVnd(fee);
}

/** The order's delivery fee: the order's own figure, else the delivery's, else 0. */
export function deliveryFeeOf(
	order: Pick<Order, "delivery_fee" | "delivery">,
): number {
	return order.delivery_fee ?? order.delivery?.fee ?? 0;
}

/** "Giao hàng · Phường Mẫu 1", the way the ticket and the order name a delivery; "Giao hàng" without a zone. */
export function deliveryPlace(
	order: Pick<Order, "delivery">,
	t: Translate,
): string {
	const zone = order.delivery?.zone_name ?? null;
	return zone === null || zone === ""
		? t("order.delivery")
		: t("delivery.place", { zone });
}

/** The words of "other" from the order's log: the text of its last failed-delivery event, or null. */
function failureText(
	timeline: readonly TimelineEvent[] | undefined,
): string | null {
	const event = [...(timeline ?? [])]
		.reverse()
		.find((each) => each.action === "delivery_failed");
	if (event === undefined) return null;
	if (event.reason_text !== null && event.reason_text !== undefined)
		return event.reason_text;
	return event.reason_code?.startsWith("other:")
		? event.reason_code.slice(6)
		: null;
}

/** Why a delivery failed, in words ("Không liên lạc được người nhận", "Lý do khác: …"); null when it did not fail. */
export function failureWords(order: Order, t: Translate): string | null {
	if (order.status !== "delivery_failed") return null;
	const code = order.delivery?.failed_reason ?? null;
	if (code === "other") {
		const text = failureText(order.timeline);
		return text === null
			? t("delivery.failReason.other")
			: t("delivery.failedOther", { text });
	}
	return code !== null &&
		(DELIVERY_FAILURE_REASONS as readonly string[]).includes(code)
		? t(`delivery.failReason.${code}`)
		: t("delivery.failedUnknown");
}

/** "Dự kiến tới 14:35" while a delivery is open and its arrival is known; null otherwise. */
export function etaWords(
	order: Order,
	now: number,
	t: Translate,
): string | null {
	const at = order.delivery?.eta_at ?? null;
	if (at === null || !Number.isFinite(Date.parse(at))) return null;
	return t("delivery.eta", { time: timeOn(at, now) });
}

/** The refusals of counter_delivery_act said in words; anything unknown is "not done, try again". */
const DELIVERY_REFUSALS = new Set([
	"not_delivery",
	"not_allowed",
	"already_cancelled",
	"already_completed",
	"already_failed",
	"payment_required",
	"payment_pending",
	"shipper_unknown",
	// the iPOS bill step (ADR-079)
	"till_bill_required",
	"till_payment_recorded",
]);

export function deliveryRefusalKey(refusal: string | null): string {
	return refusal !== null && DELIVERY_REFUSALS.has(refusal)
		? `delivery.refusal.${refusal}`
		: "delivery.refusal.failed";
}

type VisibleContact = Extract<DeliveryContact, { state: "visible" }>;

/** Whether the server answered the contact as visible (the privacy window was open when the order was read). */
export function contactVisible(
	contact: DeliveryContact | null | undefined,
): contact is VisibleContact {
	return contact?.state === "visible";
}

/**
 * The contact as the screen may still show it at `now`: visible only while the privacy window is open on the
 * counter's clock too. An order read while open and kept on screen past its visible_until (24 hours after it ended)
 * shows the masked hints instead: no address, no link, no copy, as the server would answer it then.
 */
export function contactAt(
	contact: DeliveryContact | null | undefined,
	now: number,
): DeliveryContact | null {
	if (contact === null || contact === undefined) return null;
	if (contact.state !== "visible" || contact.visible_until === null)
		return contact;
	const until = Date.parse(contact.visible_until);
	if (!Number.isFinite(until) || now < until) return contact;
	return {
		state: "masked",
		receiver_name_hint: `${[...contact.receiver_name][0] ?? ""}…`,
		receiver_phone_hint: `…${contact.receiver_phone.slice(-3)}`,
	};
}

/**
 * The money an order still holds: paid, less what was refunded and what is already on its way back (the due refund a
 * failed delivery or a cancellation opens is that amount). Without the order's money (a board copy) a paid order holds
 * its total and any other none.
 */
export function moneyHeld(
	order: Pick<Order, "money" | "payment_status" | "total">,
): number {
	const money = order.money;
	if (money === undefined)
		return order.payment_status === "paid" ? order.total : 0;
	return Math.max(0, money.paid - money.refunded - money.refund_open);
}

/** When the screen should read the order again for its contact to hide: one second after visible_until; else null. */
export function contactReloadAt(
	contact: DeliveryContact | null | undefined,
): number | null {
	if (contact?.state !== "visible" || contact.visible_until === null)
		return null;
	const until = Date.parse(contact.visible_until);
	return Number.isFinite(until) ? until + 1_000 : null;
}
