import {
	DELIVERY_FAILURE_REASONS,
	DELIVERY_FIELD_REFUSALS,
	type DeliveryField,
	type DeliveryFieldProblem,
	type DeliveryZone,
	type Menu,
	ORDERING_REASONS,
	type OrderingState,
	type PaymentMethod,
} from "@fnb/zalo-mini/ordering";
import { deliveryReasonKey } from "../../order-view";
import type { Fulfilment } from "../takeaway/takeaway";

// Delivery (ADR-078, the owner's rules for C05): how a zone's fee, its free-from hint, its minimum and its minutes read,
// which zone is chosen, which ordering state a fulfilment follows, and the words of a refusal or a failed delivery.
// The server prices every order and computes the fee; these helpers only arrange its answers for the screens.

/** The fee as the screens show it: "Miễn phí giao" for 0 (never "0 đ"), else the amount in a PriceText. */
export type FeeWords =
	| { readonly kind: "free" }
	| { readonly kind: "fee"; readonly amount: number };

export function feeWords(fee: number): FeeWords {
	return fee <= 0 ? { kind: "free" } : { kind: "fee", amount: fee };
}

/**
 * "Miễn phí giao từ {amount}": the subtotal from which a zone's delivery is free, shown only while it costs something
 * (no hint on a free zone, none when the zone is never free).
 */
export function freeFromHint(zone: DeliveryZone): number | null {
	return zone.fee > 0 && zone.freeFrom !== null ? zone.freeFrom : null;
}

/** A zone's minimum order, or null for none (0 says nothing). */
export function minimumOf(zone: DeliveryZone): number | null {
	return zone.minOrder > 0 ? zone.minOrder : null;
}

/** Whether a subtotal is under the zone's minimum (the server's below_minimum; the subtotal is before discounts). */
export function belowMinimum(zone: DeliveryZone, subtotal: number): boolean {
	return zone.minOrder > 0 && subtotal < zone.minOrder;
}

/**
 * The fee the server will compute for a subtotal: 0 from the zone's free_from on (app.delivery_fee_for). The screens
 * show the server's own check; this only words a zone before the basket is checked.
 */
export function zoneFee(zone: DeliveryZone, subtotal: number): number {
	return zone.freeFrom !== null && subtotal >= zone.freeFrom ? 0 : zone.fee;
}

/**
 * The zone the order goes to: the only one when the store has one (shown as a fixed line, owner's rule 2), else the
 * customer's choice while it is still a zone of the store, else none.
 */
export function chosenZone(
	zones: readonly DeliveryZone[],
	chosen: string | null,
): DeliveryZone | null {
	if (zones.length === 1) return zones[0] ?? null;
	return zones.find((zone) => zone.id === chosen) ?? null;
}

/**
 * Whether the store offers delivery at all: the menu says so and the store takes the counter method, since a delivery
 * is paid at the door (the server offers none without it; an older answer is guarded here too).
 */
export function deliveryAvailable(menu: Menu): boolean {
	return (
		menu.delivery.offered &&
		menu.delivery.ordering.paymentMethods.includes("counter")
	);
}

/** Whether the store offers delivery and takes one now (its ordering state for delivery, orderingFor). */
export function deliveryOpen(menu: Menu): boolean {
	return orderingFor(menu, "delivery").accepting;
}

/**
 * The ordering state a fulfilment follows. For a delivery (C14): app.ordering_state for 'delivery' differs from the
 * store's own only by the type (ordering_off when delivery is not among the store's order types), so delivery's state
 * is derived from the store's state, which the version poll keeps fresh (customer_menu_version answers only the
 * store's), instead of the delivery state read once with the menu. A customer who opened the app before the store
 * opened, or during a pause, sees delivery open as soon as the poll says the store takes orders. A delivery the store
 * does not offer at all (no active zone, or not the counter method: a delivery is paid at the door) reads as off, and
 * so does a store that took delivery or the counter method off its types since (the polled state names them).
 */
export function orderingFor(menu: Menu, fulfilment: Fulfilment): OrderingState {
	if (fulfilment !== "delivery") return menu.ordering;
	if (!deliveryAvailable(menu))
		return {
			...menu.delivery.ordering,
			accepting: false,
			reason: menu.delivery.ordering.reason ?? "ordering_off",
		};
	const store = menu.ordering;
	if (!store.accepting) return store;
	return store.orderTypes.includes("delivery") &&
		store.paymentMethods.includes("counter")
		? store
		: { ...store, accepting: false, reason: "ordering_off" };
}

/**
 * Why the store takes no delivery now, as a key of the delivery words: null while it does, and null when it does not
 * deliver at all ("Chưa nhận giao hàng" says enough).
 */
export function deliveryHoldKey(
	ordering: OrderingState,
	offered: boolean,
): string | null {
	if (!offered || ordering.accepting) return null;
	return deliveryReasonKey(ordering.reason);
}

/**
 * Keeps only the latest of several answers to the same question (the cart check asked again when the zone changes):
 * `next()` numbers a new question, `latest(n)` says whether question n is still the last one asked, so an answer that
 * comes back late cannot show another zone's fee, minimum or total.
 */
export function latestOnly(): {
	next(): number;
	latest(question: number): boolean;
} {
	let last = 0;
	return {
		next: () => {
			last += 1;
			return last;
		},
		latest: (question) => question === last,
	};
}

/**
 * The delivery refusals of C05 that leave the customer nothing to change in the app (C11): the store takes no payment
 * at the door, no delivery order at all, not this account, or not this area. "Gọi cho quán" goes with their words.
 */
export const CONTACT_SHOP_REFUSALS: readonly string[] = [
	"payment_not_allowed",
	"ordering_off",
	"blocked",
	"zone_not_served",
];

/** Whether a refusal of a delivery asks the customer to contact the shop ("Gọi cho quán" under it). */
export function asksToContactShop(refusal: string | null): boolean {
	return refusal !== null && CONTACT_SHOP_REFUSALS.includes(refusal);
}

/**
 * Whether the store's state as a newer cart check reads it (C14) no longer holds what a refusal said, so its words (and
 * "Gọi cho quán") leave C05 as "Đặt món" turns on again: a hold of the store (an ordering reason: closed, paused,
 * ordering_off…) once it takes this order, payment_not_allowed once it takes the way the refused order was paid. Any
 * other refusal (a field, a zone, the minimum, a price) is about the basket, and stays until the next tap.
 */
export function refusalLifted(
	refusal: string | null,
	ordering: OrderingState,
	payment: PaymentMethod | null,
): boolean {
	if (refusal === null || !ordering.accepting) return false;
	if ((ORDERING_REASONS as readonly string[]).includes(refusal)) return true;
	return (
		refusal === "payment_not_allowed" &&
		payment !== null &&
		ordering.paymentMethods.includes(payment)
	);
}

/** The words of a failed delivery's reason; a reason this app does not know reads as other. */
export function failureKey(reason: string | null): string {
	return (DELIVERY_FAILURE_REASONS as readonly string[]).includes(reason ?? "")
		? `order.deliveryFailed.${reason}`
		: "order.deliveryFailed.other";
}

/** The field a placement refusal is about (DELIVERY_FIELD_REFUSALS), or null; only the table's own codes count. */
export function refusalField(refusal: string | null): DeliveryField | null {
	return refusal !== null && Object.hasOwn(DELIVERY_FIELD_REFUSALS, refusal)
		? (DELIVERY_FIELD_REFUSALS[refusal] ?? null)
		: null;
}

/** The words of a field's problem under the field. */
export function fieldProblemKey(
	field: DeliveryField,
	problem: DeliveryFieldProblem,
): string {
	if (problem === "control") return "checkout.field.control";
	if (field === "zone") return "checkout.field.zoneRequired";
	if (field === "receiverPhone")
		return problem === "required"
			? "checkout.field.phoneRequired"
			: "checkout.field.phoneInvalid";
	if (problem === "too_long")
		return field === "address"
			? "checkout.field.addressTooLong"
			: field === "receiverName"
				? "checkout.field.nameTooLong"
				: "checkout.field.noteTooLong";
	return field === "address"
		? "checkout.field.addressRequired"
		: "checkout.field.nameRequired";
}
