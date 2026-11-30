import { MENU } from "@fnb/connector-mock";
import { describe, expect, it } from "vitest";
import {
	IMPORT_PRICE_MAX,
	importPriceValid,
	importSizeRows,
	looksRestricted,
	menuImportCountsOf,
	menuImportPreviewOf,
	optionItemIdsOf,
	type PosCatalogueItem,
} from "./import-preview";

// Test design (ISTQB) of what the page counts before the one-time import, mirroring app.native_import_size_rows:
// - equivalence partitions of a POS item: taken (active, not a modifier, priced), and left out for each rule alone
//   (inactive, a modifier, switched off at the store, no price, an option of an active option group); an option of an
//   inactive group is taken; the store's price wins over the item's, and a store row without a price falls back;
// - boundary values of the price at 0, 1, 100,000,000 and 100,000,001 dong, and a fraction of a dong;
// - the counts: sizes of one base name make one item, the same size label in two cases makes one size, a blank base
//   name falls back to the name, item types make categories, an item of no type is a category of its own;
// - the empty catalogue: zero of everything, which the page treats as "nothing to import".

function item(overrides: Partial<PosCatalogueItem> = {}): PosCatalogueItem {
	return {
		externalId: "ITEM-1",
		name: "Trà sữa",
		baseName: "Trà sữa",
		sizeLabel: null,
		itemTypeExternalId: "TYPE-DRINK",
		listPrice: 35_000,
		isModifier: false,
		active: true,
		...overrides,
	};
}

describe("the POS items the import takes (equivalence partitions)", () => {
	it("takes an active priced item that is not a modifier", () => {
		expect(importSizeRows([item()], [], new Set())).toEqual([
			{
				externalId: "ITEM-1",
				typeSource: "TYPE-DRINK",
				baseName: "Trà sữa",
				sizeLabel: null,
				typeName: null,
				price: 35_000,
			},
		]);
	});

	it.each([
		["inactive", item({ active: false }), [], new Set<string>()],
		["a modifier", item({ isModifier: true }), [], new Set<string>()],
		["without a price", item({ listPrice: null }), [], new Set<string>()],
		[
			"switched off at the store",
			item(),
			[{ itemExternalId: "ITEM-1", listPrice: 35_000, active: false }],
			new Set<string>(),
		],
		["an option of an active option group", item(), [], new Set(["ITEM-1"])],
	])("leaves out an item %s", (_name, candidate, prices, options) => {
		expect(importSizeRows([candidate], prices, options)).toEqual([]);
	});

	it("reads the options of active groups only", () => {
		const memberships = [
			{ groupExternalId: "G-ACTIVE", itemExternalId: "OPT-1" },
			{ groupExternalId: "G-OFF", itemExternalId: "OPT-2" },
		];
		expect([...optionItemIdsOf(new Set(["G-ACTIVE"]), memberships)]).toEqual([
			"OPT-1",
		]);
	});

	it("prices an item at the store's price, else the item's", () => {
		const rows = importSizeRows(
			[
				item({ externalId: "A" }),
				item({ externalId: "B", baseName: "Trà đào" }),
			],
			[
				{ itemExternalId: "A", listPrice: 39_000, active: true },
				{ itemExternalId: "B", listPrice: null, active: true },
			],
			new Set(),
		);
		expect(rows.map((row) => [row.externalId, row.price])).toEqual([
			["A", 39_000],
			["B", 35_000],
		]);
	});

	it("leaves out an item whose store price is out of bounds even when its own is fine", () => {
		expect(
			importSizeRows(
				[item()],
				[{ itemExternalId: "ITEM-1", listPrice: 0, active: true }],
				new Set(),
			),
		).toEqual([]);
	});
});

describe("the price (boundary values)", () => {
	it.each([
		[0, false],
		[1, true],
		[IMPORT_PRICE_MAX, true],
		[IMPORT_PRICE_MAX + 1, false],
		[35_000.5, false],
		[-1, false],
		[null, false],
	])("a price of %s is taken: %s", (price, taken) => {
		expect(importPriceValid(price)).toBe(taken);
		expect(
			importSizeRows([item({ listPrice: price })], [], new Set()),
		).toHaveLength(taken ? 1 : 0);
	});
});

describe("the counts", () => {
	it("makes one item per base name and type, one size per label, one category per type", () => {
		const rows = importSizeRows(
			[
				item({ externalId: "M", sizeLabel: "M" }),
				item({ externalId: "L", sizeLabel: "L", listPrice: 45_000 }),
				item({ externalId: "L2", sizeLabel: " l ", listPrice: 45_000 }),
				item({
					externalId: "T",
					name: "Trà đào",
					baseName: "  ",
					itemTypeExternalId: "TYPE-DRINK",
				}),
				item({
					externalId: "S",
					name: "Bánh flan",
					baseName: null,
					itemTypeExternalId: "TYPE-SNACK",
				}),
				item({
					externalId: "N",
					name: "Món chưa phân loại",
					baseName: null,
					itemTypeExternalId: null,
				}),
			],
			[],
			new Set(),
		);
		expect(rows.find((row) => row.externalId === "T")?.baseName).toBe(
			"Trà đào",
		);
		expect(menuImportPreviewOf(rows)).toEqual({
			categories: 3,
			items: 4,
			sizes: 5,
		});
	});

	it("counts nothing for an empty catalogue, or one with nothing to sell", () => {
		const nothing = { categories: 0, items: 0, sizes: 0 };
		expect(menuImportPreviewOf(importSizeRows([], [], new Set()))).toEqual(
			nothing,
		);
		expect(
			menuImportPreviewOf(
				importSizeRows(
					[item({ active: false }), item({ isModifier: true })],
					[],
					new Set(),
				),
			),
		).toEqual(nothing);
	});

	it("guesses alcohol and beer by the name or the item type, as app.native_restricted_guess does", () => {
		expect(looksRestricted("Bia Sài Gòn", null)).toBe(true);
		expect(looksRestricted("Trà sữa", "Đồ uống có cồn")).toBe(true);
		expect(looksRestricted("Gừng mật ong", null)).toBe(false);
		expect(looksRestricted("Trà sữa", "Trà sữa")).toBe(false);
	});

	it("counts the demo catalogue the way the import would: its drinks, snacks and sold toppings, not its options or modifiers", () => {
		const items = MENU.catalog.items.map((entry) => ({
			externalId: entry.externalId,
			name: entry.name,
			baseName: entry.baseName,
			sizeLabel: entry.sizeLabel ?? null,
			itemTypeExternalId: entry.itemTypeExternalId ?? null,
			itemTypeName: entry.itemTypeName ?? null,
			listPrice: entry.listPrice,
			isModifier: entry.isModifier,
			active: entry.active,
		}));
		const counts = menuImportCountsOf(
			items,
			(MENU.catalog.optionGroups ?? []).map((group) => ({ ...group })),
		);
		// the oracle is the mock's own roles: drinks, snacks and the toppings no option group offers are sold; free
		// toppings cost nothing and modifiers are modifiers
		const optionIds = new Set(
			(MENU.catalog.optionGroups ?? [])
				.filter((group) => group.active)
				.flatMap((group) => group.optionItemExternalIds),
		);
		const sold = [
			...MENU.drinks,
			...MENU.snacks,
			...MENU.toppings.filter((topping) => !optionIds.has(topping.externalId)),
		];
		expect(counts.sizes).toBe(sold.length);
		expect(counts.items).toBe(
			new Set(
				sold.map((entry) => `${entry.itemTypeExternalId}|${entry.baseName}`),
			).size,
		);
		expect(counts.optionGroups).toBeGreaterThan(0);
		expect(counts.options).toBeGreaterThan(0);
		expect(counts.restricted).toBe(0);
	});
});
