import { describe, expect, it } from "vitest";
import {
	DEFAULT_WEB_ORDERING,
	readWebOrdering,
	WebOrderingError,
} from "./web-ordering";

// webOrdering in a brand's app-config.json: equivalence classes (absent, valid, each invalid kind) and the store
// boundaries (code length 40/41, name length 80/81, 20/21 stores).

describe("readWebOrdering", () => {
	it("absent is delivery with no stores", () => {
		expect(readWebOrdering(undefined)).toEqual(DEFAULT_WEB_ORDERING);
		expect(DEFAULT_WEB_ORDERING.modes).toEqual(["delivery"]);
	});
	it("reads delivery with stores", () => {
		expect(
			readWebOrdering({
				modes: ["delivery"],
				entry: "delivery",
				stores: [{ code: "s-1", name: "Store one" }],
			}),
		).toEqual({
			modes: ["delivery"],
			entry: "delivery",
			stores: [{ code: "s-1", name: "Store one" }],
			darkFrom: null,
			startIn: null,
			scheme: null,
			sizesOnRow: false,
		});
	});
	it("reads table with its evening (2D′)", () => {
		expect(readWebOrdering({ modes: ["table"], darkFrom: "17:30" })).toEqual({
			modes: ["table"],
			entry: "table",
			stores: [],
			darkFrom: "17:30",
			startIn: null,
			scheme: null,
			sizesOnRow: false,
		});
		expect(
			readWebOrdering({ modes: ["delivery", "table"], entry: "table" }).entry,
		).toBe("table");
	});
	it("takes the evening's boundaries: 12:00 and 23:59", () => {
		expect(
			readWebOrdering({ modes: ["table"], darkFrom: "12:00" }).darkFrom,
		).toBe("12:00");
		expect(
			readWebOrdering({ modes: ["table"], darkFrom: "23:59" }).darkFrom,
		).toBe("23:59");
	});
	it.each(["vi", "en"] as const)(
		"takes the language the page opens in: %s",
		(startIn) => {
			expect(readWebOrdering({ modes: ["table"], startIn }).startIn).toBe(
				startIn,
			);
		},
	);
	// the palette kept all day: equivalence partitions (each palette, none), and its rule with the evening
	it.each(["light", "dark"] as const)(
		"takes the palette the page keeps all day: %s",
		(scheme) => {
			expect(readWebOrdering({ modes: ["table"], scheme }).scheme).toBe(scheme);
			expect(readWebOrdering({ modes: ["table"], scheme }).darkFrom).toBeNull();
		},
	);
	it("keeps no palette when none is named", () => {
		expect(readWebOrdering({ modes: ["table"] }).scheme).toBeNull();
		expect(
			readWebOrdering({ modes: ["table"], scheme: null }).scheme,
		).toBeNull();
		expect(
			readWebOrdering({ modes: ["table"], scheme: null, darkFrom: "17:30" })
				.darkFrom,
		).toBe("17:30");
	});
	// sizes on the menu row: on, off, and not named (off)
	it.each([
		[true, true],
		[false, false],
		[undefined, false],
		[null, false],
	] as const)("reads sizesOnRow %s as %s", (given, read) => {
		expect(
			readWebOrdering({
				modes: ["table"],
				...(given === undefined ? {} : { sizesOnRow: given }),
			}).sizesOnRow,
		).toBe(read);
	});
	it("follows the phone when no start language is named", () => {
		expect(readWebOrdering({ modes: ["table"] }).startIn).toBeNull();
		expect(
			readWebOrdering({ modes: ["table"], startIn: null }).startIn,
		).toBeNull();
	});
	it.each([
		["not an object", []],
		[
			"a start language the site has no words in",
			{ modes: ["table"], startIn: "fr" },
		],
		["a start language in capitals", { modes: ["table"], startIn: "VI" }],
		["a start language not a word", { modes: ["table"], startIn: true }],
		["a palette the site does not have", { modes: ["table"], scheme: "sepia" }],
		["a palette in capitals", { modes: ["table"], scheme: "Light" }],
		["a palette not a word", { modes: ["table"], scheme: true }],
		[
			"a palette for all day beside an evening",
			{ modes: ["table"], scheme: "light", darkFrom: "17:30" },
		],
		["sizes on the row as a word", { modes: ["table"], sizesOnRow: "yes" }],
		["sizes on the row as a number", { modes: ["table"], sizesOnRow: 1 }],
		["unknown key", { modes: ["delivery"], extra: 1 }],
		["empty modes", { modes: [] }],
		["unknown mode", { modes: ["drone"] }],
		["an evening before noon", { modes: ["table"], darkFrom: "11:59" }],
		["an evening of 24:00", { modes: ["table"], darkFrom: "24:00" }],
		["an evening not a time", { modes: ["table"], darkFrom: 1730 }],
		["takeaway is not built yet", { modes: ["delivery", "takeaway"] }],
		["mode twice", { modes: ["delivery", "delivery"] }],
		["entry not a mode", { modes: ["delivery"], entry: "table" }],
		["stores not a list", { modes: ["delivery"], stores: {} }],
		[
			"store code with a slash",
			{ modes: ["delivery"], stores: [{ code: "a/b", name: "x" }] },
		],
		[
			"store code of 41",
			{ modes: ["delivery"], stores: [{ code: "a".repeat(41), name: "x" }] },
		],
		[
			"store name of 81",
			{ modes: ["delivery"], stores: [{ code: "a", name: "n".repeat(81) }] },
		],
		[
			"empty store name",
			{ modes: ["delivery"], stores: [{ code: "a", name: "" }] },
		],
		[
			"21 stores",
			{
				modes: ["delivery"],
				stores: Array.from({ length: 21 }, (_, i) => ({
					code: `s${i}`,
					name: "x",
				})),
			},
		],
	])("refuses %s", (_name, value) => {
		expect(() => readWebOrdering(value)).toThrow(WebOrderingError);
	});
	it("takes the boundaries: a code of 40, a name of 80, 20 stores", () => {
		expect(
			readWebOrdering({
				modes: ["delivery"],
				stores: [{ code: "a".repeat(40), name: "n".repeat(80) }],
			}).stores,
		).toHaveLength(1);
		expect(
			readWebOrdering({
				modes: ["delivery"],
				stores: Array.from({ length: 20 }, (_, i) => ({
					code: `s${i}`,
					name: "x",
				})),
			}).stores,
		).toHaveLength(20);
	});
});
