import { isoDateIn } from "@fnb/ordering";

// The shop's hours as a delivery refusal already tells them (the store's ordering state: no call is made for them):
// when it opens next, and until when it is open now. The server reads the next opening from the regular opening hours
// alone (app.ordering_next_opening), so while a closure holds the store (`closed_today`, with the closure's last day)
// the opening it names may fall inside the closure: the page then tells no opening at all, which is less than the
// guest would like and never wrong. The page cannot see a closure that starts tomorrow; only the server can.

/**
 * The hours of a store's ordering state: the next opening and the closing time, with why the store takes no order now
 * and, during a closure, the closure's last day. A screen's own `OrderingState` fits as it is.
 */
export interface ShopHours {
	readonly opensAt: string | null;
	readonly closesAt: string | null;
	/** the ordering state's reason (`closed_now`, `closed_today`, `no_staff_online`…), when the refusal tells it */
	readonly reason?: string | null;
	/** the last day of the closure that holds the store now (the shop's date, YYYY-MM-DD), when one does */
	readonly closureEndsOn?: string | null;
}

const SHOP_DATE = /^\d{4}-\d{2}-\d{2}$/;

function instant(value: unknown): string | null {
	return typeof value === "string" && !Number.isNaN(Date.parse(value))
		? value
		: null;
}

function text(value: unknown): string | null {
	return typeof value === "string" && value !== "" ? value : null;
}

/** The hours in the gate's refusal (`ordering` as the server sends it); null when it tells none. */
export function hoursOfRefusal(
	ordering: Readonly<Record<string, unknown>> | null,
): ShopHours | null {
	if (ordering === null) return null;
	const opensAt = instant(ordering.opens_at);
	const closesAt = instant(ordering.closes_at);
	return opensAt === null && closesAt === null
		? null
		: {
				opensAt,
				closesAt,
				reason: text(ordering.reason),
				closureEndsOn: text(ordering.closure_ends_on),
			};
}

export type HoursLine =
	/** closed now: "Mở lại lúc 07:00 ngày mai" */
	| { readonly kind: "reopens"; readonly at: string }
	/** open, yet not taking web deliveries: "Quán đang mở cửa đến 22:00" */
	| { readonly kind: "open_until"; readonly at: string };

/** Whether the store is closed for the day by a closure (a holiday, a day off). */
function closedByClosure(hours: ShopHours): boolean {
	return hours.reason === "closed_today";
}

/**
 * Whether a closure still holds on the day of the opening the state names: its last day is that day or a later one,
 * or is not told (an end the page cannot read is no promise of an opening).
 */
function closureHoldsAt(hours: ShopHours, opensAt: string): boolean {
	const endsOn = hours.closureEndsOn ?? null;
	if (endsOn === null || !SHOP_DATE.test(endsOn)) return true;
	return endsOn >= isoDateIn(Date.parse(opensAt));
}

/**
 * The one line of hours worth telling at an instant (ms): the next opening while it is still ahead, else the closing
 * time while the shop is open; null when the refusal tells neither, when both have passed (a page left open), or when
 * a closure makes them untrue: no opening on a day the closure still holds, and no "open until" on a day off.
 */
export function hoursLine(
	hours: ShopHours | null,
	now: number,
): HoursLine | null {
	if (hours === null) return null;
	if (hours.opensAt !== null && Date.parse(hours.opensAt) > now)
		return closedByClosure(hours) && closureHoldsAt(hours, hours.opensAt)
			? null
			: { kind: "reopens", at: hours.opensAt };
	if (
		hours.opensAt === null &&
		hours.closesAt !== null &&
		Date.parse(hours.closesAt) > now &&
		!closedByClosure(hours)
	)
		return { kind: "open_until", at: hours.closesAt };
	return null;
}

/**
 * The instant a refused landing asks the gate again: the opening a closed store names (the first moment the answer can
 * be another one), or null when the refusal names none or a closure still holds then.
 */
export function reopeningOf(hours: ShopHours | null): string | null {
	if (hours === null || hours.opensAt === null) return null;
	return closedByClosure(hours) && closureHoldsAt(hours, hours.opensAt)
		? null
		: hours.opensAt;
}
