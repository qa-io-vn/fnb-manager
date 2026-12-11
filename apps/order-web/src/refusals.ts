import {
	deliveryReasonKey,
	refusalBacksToCart,
	refusalKey,
} from "@fnb/ordering";
import {
	DELIVERY_FIELD_REFUSALS,
	ORDERING_REASONS,
} from "@fnb/zalo-mini/ordering";

// The refusals a web guest can meet, as words and one next step (design proposal 2.3: "refusals are shown as words for
// each refusal code, from the brand's copy"). The words are message keys, so the brand's copy pack (ADR-077) can say
// them its own way; the ones only the web meets are `web.refusal.*`, the payment wording's `no_staff_online` is the
// mode's copy key, and the rest are the ordering screens' own (`order.problem.*`, `order.reason.*`). A decision table
// (refusalOutcome.test.ts) covers every code.

export type RefusalAction =
	/** show "Gọi quán" (the shop decides by phone) */
	| "call_shop"
	/** a limit: wait, or call the shop */
	| "retry_later"
	/** the gate is over: pass it again with the session as proof, then the guest taps again */
	| "regate"
	/** the basket must change (an item gone, below the zone's minimum) */
	| "back_to_cart"
	/** a delivery field is wrong */
	| "edit_details"
	/** the guest already has an open delivery: follow it */
	| "view_orders"
	/** the privacy notice changed or is missing: read the texts again */
	| "reload_legal"
	/** nothing to do but read it (the screen checks the basket again) */
	| "none";

export interface RefusalOutcome {
	readonly key: string;
	readonly action: RefusalAction;
}

/** The codes only the web's gate and placement answer, with their own words. */
const WEB_CODES: Readonly<Record<string, RefusalAction>> = {
	gate_expired: "regate",
	busy_try_later: "retry_later",
	rate_limited: "retry_later",
	over_capacity: "retry_later",
	mode_not_offered: "call_shop",
	store_unknown: "none",
	not_accepting: "call_shop",
	blocked: "call_shop",
	too_many_open_orders: "view_orders",
	network: "none",
	server: "retry_later",
};

/** The words and the next step of a refusal of the gate (minting) or of a placement, for a delivery. */
export function refusalOutcome(code: string | null): RefusalOutcome {
	if (code === null) return { key: refusalKey(null), action: "none" };
	const web = WEB_CODES[code];
	if (web !== undefined) return { key: `web.refusal.${code}`, action: web };
	if (code === "no_staff_online")
		return { key: "ordering.refusal.no_staff_online", action: "call_shop" };
	// the store's state (closed, paused, last orders taken…) in delivery's words
	if ((ORDERING_REASONS as readonly string[]).includes(code))
		return { key: deliveryReasonKey(code), action: "call_shop" };
	if (DELIVERY_FIELD_REFUSALS[code] !== undefined)
		return { key: refusalKey(code), action: "edit_details" };
	if (code === "below_minimum")
		return { key: refusalKey(code), action: "back_to_cart" };
	if (code === "privacy_notice_missing" || code === "policy_outdated")
		return { key: refusalKey(code), action: "reload_legal" };
	if (refusalBacksToCart(code))
		return { key: refusalKey(code), action: "back_to_cart" };
	return { key: refusalKey(code), action: "none" };
}

/**
 * Whether a delivery refusal's screen offers the shop's own contact (the brand's Zalo chat, phone and website,
 * `webOrdering.contact`): where the words send the guest to the shop ("… hoặc gọi quán", "Vui lòng gọi quán") or to
 * the shop's own link (store_unknown), so the guest is not left on a page with nothing to tap. Not where the guest has
 * a step of their own on the page (the basket, a delivery field, the privacy notice, a session being opened again),
 * where only the network is missing, or for a code the page does not know. A table guest calls the staff instead
 * (tableRefusalOutcome): no table refusal sends them away from the table.
 */
export function refusalOffersContact(code: string | null): boolean {
	if (code === "store_unknown") return true;
	const { action } = refusalOutcome(code);
	return (
		action === "call_shop" ||
		action === "retry_later" ||
		action === "view_orders"
	);
}

/** What a table guest can do about a refusal: the delivery's next steps, at a table. */
export type TableRefusalAction =
	/** the gate is over or the card is unknown: scan the table's QR again (the kept token is never re-sent) */
	| "rescan"
	/** ask a member of staff (the call sheet stays on offer) */
	| "call_staff"
	/** a limit: wait, or ask a member of staff */
	| "retry_later"
	/** the basket must change */
	| "back_to_cart"
	/** the privacy notice changed or is missing */
	| "reload_legal"
	| "none";

export interface TableRefusalOutcome {
	readonly key: string;
	readonly action: TableRefusalAction;
}

/** The codes a table guest meets with words of their own (the table's, `table.refusal.*`). */
const TABLE_CODES: Readonly<Record<string, TableRefusalAction>> = {
	gate_expired: "rescan",
	table_unknown: "rescan",
	busy_try_later: "retry_later",
	rate_limited: "retry_later",
	over_capacity: "retry_later",
	server: "retry_later",
	too_many_open_orders: "call_staff",
	mode_not_offered: "call_staff",
	not_accepting: "call_staff",
	blocked: "call_staff",
	store_unknown: "rescan",
	network: "none",
};

/**
 * The words and the next step of a refusal at a table (design proposal 2.3: `gate_expired` "Quét lại mã QR trên bàn",
 * `busy_try_later` "… hoặc gọi nhân viên", `no_staff_online` the table's copy key), with the staff call still offered.
 */
export function tableRefusalOutcome(code: string | null): TableRefusalOutcome {
	if (code === null) return { key: refusalKey(null), action: "none" };
	const table = TABLE_CODES[code];
	if (table !== undefined)
		return { key: `table.refusal.${code}`, action: table };
	if (code === "no_staff_online")
		return { key: "ordering.refusal.no_staff_online", action: "call_staff" };
	if ((ORDERING_REASONS as readonly string[]).includes(code))
		return { key: `order.reason.${code}`, action: "call_staff" };
	if (code === "privacy_notice_missing" || code === "policy_outdated")
		return { key: refusalKey(code), action: "reload_legal" };
	if (refusalBacksToCart(code))
		return { key: refusalKey(code), action: "back_to_cart" };
	return { key: refusalKey(code), action: "none" };
}
