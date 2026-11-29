import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { RpcError } from "../lib/rpc";
import {
	brandToImport,
	type CounterMenu,
	importMenuFromPos,
	parseImportAnswer,
} from "./menu-api";

// counter:unit/menu-import (ADR-060): the API half of the owner's one-time import of the menu from the POS.
// - equivalence classes of the answer: imported with counts, refused as data (each known refusal), and what is no
//   answer (not an object, an unknown state, an unknown refusal, counts missing or not whole numbers);
// - boundary values of a count: 0 (a POS with nothing to sell) taken, -1, 1.5, NaN, a string and null refused;
// - the call: one RPC, import_menu_from_pos, with the brand and the store and nothing else;
// - the brand the import fills: the one brand covering the store when the menu has no item; none when the menu has an
//   item, when no brand covers the store, or when several do.

const BRAND = "22222222-0000-4000-8000-0000000000b1";
const OTHER_BRAND = "22222222-0000-4000-8000-0000000000b2";
const STORE = "11111111-0000-4000-8000-00000000000a";

const COUNTS = {
	categories: 3,
	items: 12,
	sizes: 17,
	restricted: 2,
	option_groups: 4,
	options: 9,
};

function menu(
	overrides: Partial<Pick<CounterMenu, "items" | "stamp_cards">>,
): CounterMenu {
	return {
		store_id: STORE,
		business_date: "2026-11-29",
		day_ends_at: "2026-11-30T00:00:00+07:00",
		ordering: { accepting: true, reason: null },
		items: [],
		option_groups: [],
		stamp_cards: [{ brand_id: BRAND, enabled: true, stamps_per_reward: 9 }],
		...overrides,
	};
}

const item = (brand: string) => ({
	id: "33333333-0000-4000-8000-000000000001",
	brand_id: brand,
	category: "Đồ uống",
	name: "Cà phê",
	order_types: ["table"],
	available: true,
	sold_out_until: null,
	sizes: [{ id: "s1", label: null, price: 29_000, is_default: true }],
	option_group_ids: [],
	counts_for_stamps: true,
});

describe("parseImportAnswer: equivalence classes", () => {
	it("takes an import with its six counts", () => {
		expect(
			parseImportAnswer({
				state: "imported",
				counts: COUNTS,
				menu_version: "7",
			}),
		).toEqual({ state: "imported", counts: COUNTS });
	});

	it.each(["already_imported", "menu_not_empty"] as const)(
		"takes the refusal %s as data",
		(refusal) => {
			expect(parseImportAnswer({ state: "refused", refusal })).toEqual({
				state: "refused",
				refusal,
			});
		},
	);

	it.each([
		["null", null],
		["a string", "imported"],
		["a number", 1],
		["an empty object", {}],
		["an unknown state", { state: "queued", counts: COUNTS }],
		[
			"a refusal this app does not know",
			{ state: "refused", refusal: "later" },
		],
		["a refusal without a code", { state: "refused" }],
		["an import without counts", { state: "imported" }],
		["counts that are null", { state: "imported", counts: null }],
		[
			"a count missing",
			{ state: "imported", counts: { ...COUNTS, options: undefined } },
		],
	])("refuses %s as no answer", (_name, value) => {
		expect(() => parseImportAnswer(value)).toThrow(RpcError);
	});
});

describe("parseImportAnswer: boundary values of a count", () => {
	const answerWith = (items: unknown) => ({
		state: "imported",
		counts: { ...COUNTS, items },
	});

	it("takes 0 (the POS had nothing to sell) and 1", () => {
		expect(parseImportAnswer(answerWith(0))).toMatchObject({
			counts: { items: 0 },
		});
		expect(parseImportAnswer(answerWith(1))).toMatchObject({
			counts: { items: 1 },
		});
	});

	it.each([
		["-1", -1],
		["1.5", 1.5],
		["NaN", Number.NaN],
		["Infinity", Number.POSITIVE_INFINITY],
		["a numeric string", "12"],
		["null", null],
		["a boolean", true],
	])("refuses %s", (_name, value) => {
		expect(() => parseImportAnswer(answerWith(value))).toThrow(RpcError);
	});
});

describe("importMenuFromPos: the call", () => {
	it("makes one RPC with the brand and the store, and answers what it parsed", async () => {
		const rpc = vi.fn(async () => ({
			data: { state: "imported", counts: COUNTS },
			error: null,
		}));
		const answer = await importMenuFromPos(
			{ rpc } as unknown as SupabaseClient,
			BRAND,
			STORE,
		);
		expect(rpc).toHaveBeenCalledTimes(1);
		expect(rpc).toHaveBeenCalledWith("import_menu_from_pos", {
			p_brand: BRAND,
			p_store: STORE,
		});
		expect(answer).toEqual({ state: "imported", counts: COUNTS });
	});

	it("passes a database refusal on with its SQLSTATE", async () => {
		const rpc = vi.fn(async () => ({
			data: null,
			error: { code: "42501", message: "only an owner" },
		}));
		await expect(
			importMenuFromPos({ rpc } as unknown as SupabaseClient, BRAND, STORE),
		).rejects.toMatchObject({ code: "42501" });
	});

	it("says the network when nothing answered", async () => {
		const rpc = vi.fn(async () => {
			throw new TypeError("Failed to fetch");
		});
		await expect(
			importMenuFromPos({ rpc } as unknown as SupabaseClient, BRAND, STORE),
		).rejects.toMatchObject({ network: true });
	});
});

describe("brandToImport", () => {
	it("is the one brand covering the store when the menu has no item", () => {
		expect(brandToImport(menu({}))).toBe(BRAND);
	});

	it("is none when the menu has an item (a brand with a menu never imports)", () => {
		expect(brandToImport(menu({ items: [item(BRAND)] }))).toBeNull();
	});

	it("is none when no brand covers the store", () => {
		expect(brandToImport(menu({ stamp_cards: [] }))).toBeNull();
	});

	it("is none when several brands cover it: the choice is not the screen's", () => {
		expect(
			brandToImport(
				menu({
					stamp_cards: [
						{ brand_id: BRAND, enabled: true, stamps_per_reward: 9 },
						{ brand_id: OTHER_BRAND, enabled: true, stamps_per_reward: 9 },
					],
				}),
			),
		).toBeNull();
	});
});
