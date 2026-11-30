import { describe, expect, it } from "vitest";
import {
	MENU_IMPORT_STORE_NOT_IN_BRAND,
	type MenuImportCounts,
	SettingsWriteError,
} from "../source";
import {
	IMPORT_IDLE,
	type ImportFlowEvent,
	type ImportFlowState,
	importFlow,
	importOutcomeOfError,
	MenuImportAnswerError,
	parseMenuImportAnswer,
} from "./menu-import";

// Test design (ISTQB) of the one-time menu import as Cài đặt → Thương hiệu reads and drives it:
// - equivalence partitions of import_menu_from_pos's answer: imported (with counts, with zero counts, with an extra
//   field such as menu_version), refused already_imported, refused menu_not_empty; and the malformed answers, each an
//   error and never numbers: not an object (null, a string, a number, an array), an unknown state, an unknown or
//   missing refusal, no counts, counts that are not an object, a missing count, a count that is negative, a
//   fraction, a string, NaN, Infinity, beyond the safe integers;
// - decision table of a thrown call: forbidden (42501) and the named 22023 are refusals for good, a network failure
//   and anything else (another SQLSTATE, a malformed answer, a plain Error) may pass;
// - state transition table of the flow: idle → confirming (ask) → running (confirm) → done | refused | failed;
//   confirming → idle (cancel); failed → running (try again) or idle (cancel); every event the table does not list
//   leaves the state as it is (cancel or ask while running, a late answer when not running, anything after done or
//   refused).

const COUNTS = {
	categories: 3,
	items: 12,
	sizes: 17,
	restricted: 2,
	option_groups: 4,
	options: 9,
};

const PARSED: MenuImportCounts = {
	categories: 3,
	items: 12,
	sizes: 17,
	restricted: 2,
	optionGroups: 4,
	options: 9,
};

describe("the import's answer (equivalence partitions)", () => {
	it("reads an import with its counts, ignoring fields it does not use", () => {
		expect(
			parseMenuImportAnswer({
				state: "imported",
				counts: COUNTS,
				menu_version: 2,
			}),
		).toEqual({ state: "imported", counts: PARSED });
	});

	it("reads an import that made nothing as counts of zero", () => {
		const zero = Object.fromEntries(Object.keys(COUNTS).map((key) => [key, 0]));
		expect(parseMenuImportAnswer({ state: "imported", counts: zero })).toEqual({
			state: "imported",
			counts: {
				categories: 0,
				items: 0,
				sizes: 0,
				restricted: 0,
				optionGroups: 0,
				options: 0,
			},
		});
	});

	it.each([["already_imported"], ["menu_not_empty"]] as const)(
		"reads the refusal %s",
		(refusal) => {
			expect(parseMenuImportAnswer({ state: "refused", refusal })).toEqual({
				state: "refused",
				refusal,
			});
		},
	);

	it.each([
		["null", null],
		["undefined", undefined],
		["a string", "imported"],
		["a number", 1],
		["an array", [{ state: "imported", counts: COUNTS }]],
		["an unknown state", { state: "done", counts: COUNTS }],
		["no state", { counts: COUNTS }],
		["an unknown refusal", { state: "refused", refusal: "not_owner" }],
		["a refusal without its reason", { state: "refused" }],
		["an import without counts", { state: "imported" }],
		["counts that are not an object", { state: "imported", counts: [1, 2] }],
		["counts as a string", { state: "imported", counts: "12" }],
	])("refuses %s as no answer", (_name, value) => {
		expect(() => parseMenuImportAnswer(value)).toThrow(MenuImportAnswerError);
	});

	it.each([
		["missing", undefined],
		["negative", -1],
		["a fraction", 1.5],
		["a string", "12"],
		["null", null],
		["NaN", Number.NaN],
		["Infinity", Number.POSITIVE_INFINITY],
		["beyond the safe integers", Number.MAX_SAFE_INTEGER + 1],
	])("refuses a count that is %s, for each count", (_name, bad) => {
		for (const key of Object.keys(COUNTS)) {
			const counts: Record<string, unknown> = { ...COUNTS, [key]: bad };
			if (bad === undefined) delete counts[key];
			expect(
				() => parseMenuImportAnswer({ state: "imported", counts }),
				key,
			).toThrow(MenuImportAnswerError);
		}
	});
});

describe("a thrown call (decision table)", () => {
	it.each([
		[
			"42501",
			new SettingsWriteError("forbidden"),
			{ kind: "refused", refusal: "notOwner" },
		],
		[
			"22023 (a store not of the brand)",
			new SettingsWriteError("invalid", MENU_IMPORT_STORE_NOT_IN_BRAND),
			{ kind: "refused", refusal: "notInBrand" },
		],
		[
			"no network",
			new SettingsWriteError("network"),
			{ kind: "failed", failure: "network" },
		],
		[
			"another SQLSTATE",
			new SettingsWriteError("invalid"),
			{ kind: "failed", failure: "failed" },
		],
		[
			"a duplicate",
			new SettingsWriteError("duplicate"),
			{ kind: "failed", failure: "failed" },
		],
		[
			"a malformed answer",
			new MenuImportAnswerError(),
			{ kind: "failed", failure: "failed" },
		],
		["a plain error", new Error("boom"), { kind: "failed", failure: "failed" }],
		["not an error", "boom", { kind: "failed", failure: "failed" }],
	])("reads %s", (_name, error, outcome) => {
		expect(importOutcomeOfError(error)).toEqual(outcome);
	});
});

describe("the flow (state transitions)", () => {
	const STORE = "store-a";
	const confirming: ImportFlowState = { step: "confirming", storeId: STORE };
	const running: ImportFlowState = { step: "running", storeId: STORE };
	const failed: ImportFlowState = {
		step: "failed",
		storeId: STORE,
		failure: "network",
	};
	const done: ImportFlowState = {
		step: "done",
		storeId: STORE,
		counts: PARSED,
	};
	const refused: ImportFlowState = {
		step: "refused",
		refusal: "alreadyImported",
	};
	const imported: ImportFlowEvent = {
		type: "answered",
		answer: { state: "imported", counts: PARSED },
	};

	it.each([
		["idle", IMPORT_IDLE, { type: "ask", storeId: STORE }, confirming],
		["confirming", confirming, { type: "cancel" }, IMPORT_IDLE],
		["confirming", confirming, { type: "confirm" }, running],
		["running", running, imported, done],
		[
			"running",
			running,
			{
				type: "answered",
				answer: { state: "refused", refusal: "already_imported" },
			},
			{ step: "refused", refusal: "alreadyImported" },
		],
		[
			"running",
			running,
			{
				type: "answered",
				answer: { state: "refused", refusal: "menu_not_empty" },
			},
			{ step: "refused", refusal: "menuNotEmpty" },
		],
		[
			"running",
			running,
			{ type: "threw", error: new SettingsWriteError("forbidden") },
			{ step: "refused", refusal: "notOwner" },
		],
		[
			"running",
			running,
			{
				type: "threw",
				error: new SettingsWriteError(
					"invalid",
					MENU_IMPORT_STORE_NOT_IN_BRAND,
				),
			},
			{ step: "refused", refusal: "notInBrand" },
		],
		[
			"running",
			running,
			{ type: "threw", error: new SettingsWriteError("network") },
			failed,
		],
		[
			"running",
			running,
			{ type: "threw", error: new MenuImportAnswerError() },
			{ step: "failed", storeId: STORE, failure: "failed" },
		],
		["failed", failed, { type: "confirm" }, running],
		["failed", failed, { type: "cancel" }, IMPORT_IDLE],
	] as const)(
		"moves %s on %j",
		(_from, state: ImportFlowState, event: ImportFlowEvent, next) => {
			expect(importFlow(state, event)).toEqual(next);
		},
	);

	it.each([
		["idle", IMPORT_IDLE, { type: "confirm" }],
		["idle", IMPORT_IDLE, { type: "cancel" }],
		["idle", IMPORT_IDLE, imported],
		["confirming", confirming, { type: "ask", storeId: "store-b" }],
		["confirming", confirming, imported],
		["running", running, { type: "cancel" }],
		["running", running, { type: "confirm" }],
		["running", running, { type: "ask", storeId: "store-b" }],
		["failed", failed, imported],
		["done", done, { type: "ask", storeId: STORE }],
		["done", done, { type: "confirm" }],
		["done", done, { type: "cancel" }],
		["refused", refused, { type: "ask", storeId: STORE }],
		["refused", refused, { type: "confirm" }],
		["refused", refused, { type: "threw", error: new Error("late") }],
	] as const)(
		"keeps %s on %j",
		(_from, state: ImportFlowState, event: ImportFlowEvent) => {
			expect(importFlow(state, event)).toBe(state);
		},
	);
});
