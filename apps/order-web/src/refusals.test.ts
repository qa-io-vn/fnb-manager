import { describe, expect, it } from "vitest";
import { type RefusalAction, refusalOutcome } from "./refusals";
import { testCatalogs } from "./test/catalogs";

// Decision table: every refusal a web guest can meet (the gate's, the placement's, the store's state, the delivery
// fields', the basket's, the privacy notice's) → its words and its one next step. Each word key must exist in both
// languages, so no refusal is ever shown as a raw code.

const TABLE: readonly (readonly [string | null, string, RefusalAction])[] = [
	// the gate (web-order-session) and placement codes only the web meets
	["gate_expired", "web.refusal.gate_expired", "regate"],
	["busy_try_later", "web.refusal.busy_try_later", "retry_later"],
	["rate_limited", "web.refusal.rate_limited", "retry_later"],
	["over_capacity", "web.refusal.over_capacity", "retry_later"],
	["mode_not_offered", "web.refusal.mode_not_offered", "call_shop"],
	["store_unknown", "web.refusal.store_unknown", "none"],
	["not_accepting", "web.refusal.not_accepting", "call_shop"],
	["blocked", "web.refusal.blocked", "call_shop"],
	["too_many_open_orders", "web.refusal.too_many_open_orders", "view_orders"],
	["network", "web.refusal.network", "none"],
	["server", "web.refusal.server", "retry_later"],
	// the delivery mode's own payment words
	["no_staff_online", "ordering.refusal.no_staff_online", "call_shop"],
	// the store's state in delivery's words
	["ordering_off", "", "call_shop"],
	["paused", "", "call_shop"],
	["closed_now", "", "call_shop"],
	["closed_today", "", "call_shop"],
	["hours_unknown", "", "call_shop"],
	["last_orders_passed", "", "call_shop"],
	["busy", "", "call_shop"],
	// a delivery field
	["zone_not_served", "", "edit_details"],
	["delivery_address_invalid", "", "edit_details"],
	["receiver_name_invalid", "", "edit_details"],
	["receiver_phone_invalid", "", "edit_details"],
	["delivery_note_invalid", "", "edit_details"],
	// the basket
	["below_minimum", "", "back_to_cart"],
	["item_unavailable", "", "back_to_cart"],
	["option_invalid", "", "back_to_cart"],
	["price_changed", "", "back_to_cart"],
	// the privacy notice
	["privacy_notice_missing", "", "reload_legal"],
	["policy_outdated", "", "reload_legal"],
	// anything else, and no code
	["something_new", "", "none"],
	[null, "", "none"],
];

describe("refusalOutcome", () => {
	it.each(TABLE)("%s", (code, key, action) => {
		const outcome = refusalOutcome(code);
		expect(outcome.action).toBe(action);
		if (key !== "") expect(outcome.key).toBe(key);
		expect(
			Object.hasOwn(testCatalogs.vi, outcome.key),
			`vi ${outcome.key}`,
		).toBe(true);
		expect(
			Object.hasOwn(testCatalogs.en, outcome.key),
			`en ${outcome.key}`,
		).toBe(true);
	});
	it("the store's state is worded for a delivery", () => {
		expect(refusalOutcome("paused").key).not.toBe(
			refusalOutcome("item_unavailable").key,
		);
	});
});
