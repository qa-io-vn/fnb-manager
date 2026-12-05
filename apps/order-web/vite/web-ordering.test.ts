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
		});
	});
	it.each([
		["not an object", []],
		["unknown key", { modes: ["delivery"], extra: 1 }],
		["empty modes", { modes: [] }],
		["unknown mode", { modes: ["drone"] }],
		["table is not built yet", { modes: ["table"] }],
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
