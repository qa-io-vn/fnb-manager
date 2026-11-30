import {
	DELIVERY_FAILURE_REASONS,
	DELIVERY_FIELD_REFUSALS,
	type DeliveryField,
	type DeliveryFieldProblem,
	type DeliveryZone,
	type Menu,
	type OrderingState,
} from "@fnb/zalo-mini/ordering";
import { deliveryReasonKey } from "./order-view";
import type { Fulfilment } from "./takeaway";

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

/** Whether the store offers delivery and takes one now (its ordering state for delivery). */
export function deliveryOpen(menu: Menu): boolean {
	return deliveryAvailable(menu) && menu.delivery.ordering.accepting;
}

/**
 * The ordering state a fulfilment follows: delivery's own (whether the store takes a delivery now), else the
 * store's. A delivery the store does not offer at all reads as off, and the store's own hold (paused, closed, busy,
 * which the version poll keeps fresh while delivery's state is read with the menu) holds deliveries too: the server
 * applies the same rules to every type.
 */
export function orderingFor(menu: Menu, fulfilment: Fulfilment): OrderingState {
	if (fulfilment !== "delivery") return menu.ordering;
	if (!deliveryAvailable(menu))
		return {
			...menu.delivery.ordering,
			accepting: false,
			reason: menu.delivery.ordering.reason ?? "ordering_off",
		};
	return menu.ordering.accepting ? menu.delivery.ordering : menu.ordering;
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
