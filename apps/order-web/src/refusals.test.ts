import { describe, expect, it } from "vitest";
import {
	type RefusalAction,
	refusalOffersContact,
	refusalOutcome,
	type TableRefusalAction,
	tableRefusalOutcome,
} from "./refusals";
import { testCatalogs, testTableCatalogs } from "./test/catalogs";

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

// Decision table: which delivery refusals show the shop's own contact (webOrdering.contact) under their words. Every
// code of the table above is here, so a new code must be decided too. The words that send the guest to the shop or to
// its link offer it; a step the guest takes on the page, a missing network and an unknown code do not.
const OFFERS_CONTACT: Readonly<Record<string, boolean>> = {
	gate_expired: false,
	busy_try_later: true,
	rate_limited: true,
	over_capacity: true,
	mode_not_offered: true,
	store_unknown: true,
	not_accepting: true,
	blocked: true,
	too_many_open_orders: true,
	network: false,
	server: true,
	no_staff_online: true,
	ordering_off: true,
	paused: true,
	closed_now: true,
	closed_today: true,
	hours_unknown: true,
	last_orders_passed: true,
	busy: true,
	zone_not_served: false,
	delivery_address_invalid: false,
	receiver_name_invalid: false,
	receiver_phone_invalid: false,
	delivery_note_invalid: false,
	below_minimum: false,
	item_unavailable: false,
	option_invalid: false,
	price_changed: false,
	privacy_notice_missing: false,
	policy_outdated: false,
	something_new: false,
};

describe("refusalOffersContact (decision table)", () => {
	it.each(TABLE)("%s", (code) => {
		const expected = code === null ? false : OFFERS_CONTACT[code];
		expect(expected, `${code} is decided`).not.toBeUndefined();
		expect(refusalOffersContact(code)).toBe(expected);
	});
	it("every refusal whose words name the shop to call offers its contact", () => {
		for (const [code] of TABLE) {
			const words = testCatalogs.vi[refusalOutcome(code).key] ?? "";
			if (/gọi quán/i.test(words))
				expect(refusalOffersContact(code), `${code}: ${words}`).toBe(true);
		}
	});
	it("no table refusal sends the guest away from the table: its words name the staff or the table's QR, never a call to the shop", () => {
		for (const [code] of AT_TABLE) {
			const words = testTableCatalogs.vi[tableRefusalOutcome(code).key] ?? "";
			expect(words, `${code}`).not.toMatch(/gọi quán|zalo|nhắn/i);
		}
	});
});

// The same at a table (2D′): the gate is never passed again with the kept token (rescan), the staff call is the way out.
const AT_TABLE: readonly (readonly [
	string | null,
	string,
	TableRefusalAction,
])[] = [
	["gate_expired", "table.refusal.gate_expired", "rescan"],
	["table_unknown", "table.refusal.table_unknown", "rescan"],
	["store_unknown", "table.refusal.store_unknown", "rescan"],
	["busy_try_later", "table.refusal.busy_try_later", "retry_later"],
	["rate_limited", "table.refusal.rate_limited", "retry_later"],
	["over_capacity", "table.refusal.over_capacity", "retry_later"],
	["server", "table.refusal.server", "retry_later"],
	["too_many_open_orders", "table.refusal.too_many_open_orders", "call_staff"],
	["mode_not_offered", "table.refusal.mode_not_offered", "call_staff"],
	["not_accepting", "table.refusal.not_accepting", "call_staff"],
	["blocked", "table.refusal.blocked", "call_staff"],
	["no_staff_online", "ordering.refusal.no_staff_online", "call_staff"],
	["paused", "order.reason.paused", "call_staff"],
	["closed_now", "order.reason.closed_now", "call_staff"],
	["item_unavailable", "", "back_to_cart"],
	["price_changed", "", "back_to_cart"],
	["policy_outdated", "", "reload_legal"],
	["network", "table.refusal.network", "none"],
	["something_new", "", "none"],
	[null, "", "none"],
];

describe("tableRefusalOutcome", () => {
	it.each(AT_TABLE)("%s", (code, key, action) => {
		const outcome = tableRefusalOutcome(code);
		expect(outcome.action).toBe(action);
		if (key !== "") expect(outcome.key).toBe(key);
		expect(
			Object.hasOwn(testTableCatalogs.vi, outcome.key),
			`vi ${outcome.key}`,
		).toBe(true);
		expect(
			Object.hasOwn(testTableCatalogs.en, outcome.key),
			`en ${outcome.key}`,
		).toBe(true);
	});
	it("says the design's words for the three named refusals", () => {
		const vi = testTableCatalogs.vi;
		expect(vi[tableRefusalOutcome("no_staff_online").key]).toBe(
			"Quán chưa nhận gọi món qua điện thoại lúc này, vui lòng gọi nhân viên",
		);
		expect(vi[tableRefusalOutcome("gate_expired").key]).toBe(
			"Quét lại mã QR trên bàn",
		);
		expect(vi[tableRefusalOutcome("busy_try_later").key]).toBe(
			"Quán đang đông đơn qua web, vui lòng thử lại sau ít phút hoặc gọi nhân viên",
		);
	});
});
