import { describe, expect, it } from "vitest";
import type { RestClient } from "../../src/data/rest-client";
import {
	readCartCheck,
	readMenu,
	readPlaceAnswer,
	readPricedLine,
} from "../../src/ordering/contract";
import {
	CUSTOMER_LANGUAGES,
	type CustomerLanguage,
	chosenOptionText,
	DEFAULT_CUSTOMER_LANGUAGE,
	effectiveLanguage,
	isCustomerLanguage,
	LANGUAGE_FUNCTIONS,
	lineItemName,
	lineSizeLabel,
	MENU_MARK_COPY_KEYS,
	MENU_MARK_SYMBOLS,
	MENU_MARKS,
	menuMarks,
	pickOptionalText,
	pickText,
	readCustomerLanguage,
	readSetLanguageAnswer,
	setLanguageArgs,
} from "../../src/ordering/language-contract";
import { createRestOrderingClient } from "../../src/ordering/rest-ordering-client";

// Test design (ISTQB) for the bilingual menu and the customer's language (ADR-080, docs/api.md 3.37):
// - equivalence partitions of the language code (the three codes; another code, capitals, spaces, a number, absent)
//   for the reader, the answer and the argument builder;
// - a decision table of the shown language: the choice (follow_zalo, vi, en) x Zalo's own language (vi, en);
// - the field-by-field fallback: English present, empty, spaces only or absent, in either language, for required and
//   optional texts, menu fields and order lines (an order from before ADR-080 has no English fields);
// - the readers of the English fields, the removed items and toppings of a refused basket or placement, and an answer
//   from before ADR-080 (no English field) read as null;
// - the marks: the fixed order, an unknown code left out, each mark once, and the catalogue keys a copy pack overrides.

const SIZE = "11111111-1111-4111-8111-111111111101";
const ITEM = "22222222-2222-4222-8222-222222222201";
const CATEGORY = "33333333-3333-4333-8333-333333333301";
const GROUP = "44444444-4444-4444-8444-444444444401";
const OPTION = "55555555-5555-4555-8555-555555555501";

const ORDERING = {
	accepting: true,
	reason: null,
	till_mode: "native",
	order_types: ["table"],
	payment_methods: ["counter"],
	opens_at: null,
	closes_at: null,
	last_order_at: null,
	paused_until: null,
	closure_reason: null,
	closure_ends_on: null,
};

function menu(english: boolean) {
	const en = <T>(value: T) => (english ? value : undefined);
	return {
		store: {
			code: "mau-1",
			name: "Quán Mẫu Một",
			address: null,
			opening_hours: { mon: [["07:00", "22:00"]] },
		},
		order_type: null,
		ordering: ORDERING,
		menu_version: 3,
		currency: "VND",
		categories: [
			{
				id: CATEGORY,
				name: "Cà phê",
				name_en: en("Coffee"),
				subtitle_vi: en("Pha mỗi sáng"),
				subtitle_en: en("Brewed every morning"),
				tagline_vi: en(null),
				tagline_en: en("brewed slowly — worth the wait"),
				items: [
					{
						id: ITEM,
						name: "Cà phê sữa mẫu",
						name_en: en("Sample iced milk coffee"),
						description: "cà phê, sữa, đá",
						description_en: en(null),
						photo_path: null,
						labels: ["must_try", "unknown_mark"],
						order_types: ["table"],
						counts_for_stamps: true,
						sizes: [
							{
								id: SIZE,
								label: "Nóng",
								label_en: en("Hot"),
								price: 35000,
								is_default: true,
							},
						],
						option_group_ids: [GROUP],
					},
				],
			},
		],
		option_groups: [
			{
				id: GROUP,
				name: "Topping",
				name_en: en("Add-ons"),
				min_select: 0,
				max_select: 2,
				options: [
					{
						id: OPTION,
						name: "Trân châu",
						name_en: en("Pearls"),
						price_delta: 10000,
						is_default: false,
					},
				],
			},
		],
		unavailable_items: [],
	};
}

const LINE = {
	line_no: 1,
	item_id: ITEM,
	size_id: SIZE,
	item_name: "Cà phê sữa mẫu",
	item_name_en: "Sample milk coffee",
	size_label: "Nóng",
	size_label_en: "Hot",
	quantity: 1,
	unit_price: 35000,
	options: [
		{
			group_id: GROUP,
			group: "Topping",
			group_en: "Add-ons",
			option_id: OPTION,
			name: "Trân châu",
			name_en: "Pearls",
			price: 10000,
		},
	],
	options_amount: 10000,
	line_total: 45000,
	counts_for_stamps: true,
	note: null,
};

describe("the customer's language", () => {
	it("knows the three codes and nothing else", () => {
		expect(CUSTOMER_LANGUAGES).toEqual(["follow_zalo", "vi", "en"]);
		expect(DEFAULT_CUSTOMER_LANGUAGE).toBe("follow_zalo");
		for (const code of CUSTOMER_LANGUAGES)
			expect(isCustomerLanguage(code)).toBe(true);
		for (const other of ["EN", "fr", " en", "", "theo_zalo", 1, null])
			expect(isCustomerLanguage(other)).toBe(false);
	});

	it("reads an absent language as following Zalo and refuses an unknown one", () => {
		expect(readCustomerLanguage(undefined)).toBe("follow_zalo");
		expect(readCustomerLanguage(null)).toBe("follow_zalo");
		expect(readCustomerLanguage("en")).toBe("en");
		expect(() => readCustomerLanguage("EN")).toThrow(/customer language/);
		expect(() => readCustomerLanguage(0)).toThrow(/customer language/);
	});

	it("reads the setting's answer, and refuses one that is not the shape", () => {
		expect(readSetLanguageAnswer({ language: "vi", changed: false })).toEqual({
			language: "vi",
			changed: false,
		});
		expect(() => readSetLanguageAnswer({ language: "vi" })).toThrow(/changed/);
		expect(() =>
			readSetLanguageAnswer({ language: "de", changed: true }),
		).toThrow(/language/);
		expect(() => readSetLanguageAnswer([])).toThrow();
		expect(() => readSetLanguageAnswer(null)).toThrow();
	});

	it("builds the argument the SQL declares, and refuses another code before any call", () => {
		expect(setLanguageArgs("en")).toEqual({ p_language: "en" });
		expect(() => setLanguageArgs("fr" as CustomerLanguage)).toThrow();
	});

	it("shows the customer's choice, or Zalo's own language when it follows Zalo (decision table)", () => {
		const table: [CustomerLanguage, "vi" | "en", "vi" | "en"][] = [
			["follow_zalo", "vi", "vi"],
			["follow_zalo", "en", "en"],
			["vi", "en", "vi"],
			["vi", "vi", "vi"],
			["en", "vi", "en"],
			["en", "en", "en"],
		];
		for (const [choice, zalo, shown] of table)
			expect(effectiveLanguage(choice, zalo)).toBe(shown);
	});

	it("calls customer_set_language with its parameter name", async () => {
		const calls: { fn: string; args: unknown }[] = [];
		const rest: RestClient = {
			select: async () => [],
			rpc: async (fn, args) => {
				calls.push({ fn, args });
				return { language: "en", changed: true };
			},
		};
		const answer = await createRestOrderingClient(rest).setLanguage("en");
		expect(answer).toEqual({ language: "en", changed: true });
		expect(calls).toEqual([
			{ fn: LANGUAGE_FUNCTIONS.setLanguage, args: { p_language: "en" } },
		]);
		expect(LANGUAGE_FUNCTIONS.setLanguage).toBe("customer_set_language");
	});
});

describe("the field-by-field fallback", () => {
	it("shows English only when chosen and present", () => {
		expect(pickText("Trà sữa", "Milk tea", "en")).toBe("Milk tea");
		expect(pickText("Trà sữa", "Milk tea", "vi")).toBe("Trà sữa");
		expect(pickText("Trà sữa", null, "en")).toBe("Trà sữa");
		expect(pickText("Trà sữa", undefined, "en")).toBe("Trà sữa");
		expect(pickText("Trà sữa", "", "en")).toBe("Trà sữa");
		expect(pickText("Trà sữa", "   ", "en")).toBe("Trà sữa");
	});

	it("leaves an optional text empty only when neither language has it", () => {
		expect(pickOptionalText(null, null, "en")).toBeNull();
		expect(pickOptionalText("", undefined, "vi")).toBeNull();
		expect(pickOptionalText("trà, sữa", null, "en")).toBe("trà, sữa");
		expect(pickOptionalText(null, "tea, milk", "en")).toBe("tea, milk");
		expect(pickOptionalText(null, "tea, milk", "vi")).toBeNull();
	});

	it("names an order line, its size and its toppings, and an order from before the English names", () => {
		const line = readPricedLine(LINE);
		expect(lineItemName(line, "en")).toBe("Sample milk coffee");
		expect(lineItemName(line, "vi")).toBe("Cà phê sữa mẫu");
		expect(lineSizeLabel(line, "en")).toBe("Hot");
		const option = line.options[0];
		expect(option && chosenOptionText(option, "en")).toEqual({
			name: "Pearls",
			group: "Add-ons",
		});
		const old = readPricedLine({
			...LINE,
			item_name_en: undefined,
			size_label_en: undefined,
			options: [
				{
					group_id: GROUP,
					group: "Topping",
					option_id: OPTION,
					name: "Trân châu",
					price: 10000,
				},
			],
		});
		expect(old.itemNameEn).toBeNull();
		expect(lineItemName(old, "en")).toBe("Cà phê sữa mẫu");
		expect(lineSizeLabel(old, "en")).toBe("Nóng");
		const oldOption = old.options[0];
		expect(oldOption && chosenOptionText(oldOption, "en")).toEqual({
			name: "Trân châu",
			group: "Topping",
		});
		expect(
			lineSizeLabel({ sizeLabel: null, sizeLabelEn: null }, "en"),
		).toBeNull();
	});

	it("keeps markup in a name as text", () => {
		expect(pickText("<b>x</b>", "<img src=x onerror=alert(1)>", "en")).toBe(
			"<img src=x onerror=alert(1)>",
		);
	});
});

describe("the menu's English fields", () => {
	it("reads every English field of a group, an item, a size, a topping group and a topping", () => {
		const read = readMenu(menu(true));
		const category = read.categories[0];
		expect(category).toMatchObject({
			name: "Cà phê",
			nameEn: "Coffee",
			subtitleVi: "Pha mỗi sáng",
			subtitleEn: "Brewed every morning",
			taglineVi: null,
			taglineEn: "brewed slowly — worth the wait",
		});
		const item = category?.items[0];
		expect(item).toMatchObject({
			nameEn: "Sample iced milk coffee",
			descriptionEn: null,
		});
		expect(item?.sizes[0]?.labelEn).toBe("Hot");
		expect(read.optionGroups[0]?.nameEn).toBe("Add-ons");
		expect(read.optionGroups[0]?.options[0]?.nameEn).toBe("Pearls");
		// an English description missing shows the Vietnamese one, the English name beside it
		expect(item && pickText(item.name, item.nameEn, "en")).toBe(
			"Sample iced milk coffee",
		);
		expect(
			item && pickOptionalText(item.description, item.descriptionEn, "en"),
		).toBe("cà phê, sữa, đá");
	});

	it("reads an answer from before ADR-080 with every English field null", () => {
		const read = readMenu(menu(false));
		const category = read.categories[0];
		expect(category?.nameEn).toBeNull();
		expect(category?.subtitleEn).toBeNull();
		expect(category?.items[0]?.nameEn).toBeNull();
		expect(category?.items[0]?.sizes[0]?.labelEn).toBeNull();
		expect(read.optionGroups[0]?.nameEn).toBeNull();
	});

	it("refuses an English field that is not text", () => {
		const bad = menu(true);
		const item = bad.categories[0]?.items[0] as Record<string, unknown>;
		item.name_en = 7;
		expect(() => readMenu(bad)).toThrow(/English name/);
	});

	it("reads the items and toppings a refused basket or placement names as removed", () => {
		const check = readCartCheck({
			state: "refused",
			refusal: "item_unavailable",
			unavailable_items: [ITEM, SIZE],
			removed_items: [SIZE],
			removed_options: [],
			bad_lines: [],
			lines: [],
			subtotal: null,
			discount_amount: 0,
			total: null,
			reward: null,
			voucher: null,
			voucher_detail: null,
			offer: null,
			delivery_fee: 0,
			delivery: null,
			menu_version: 4,
			ordering: ORDERING,
		});
		expect(check.removedItems).toEqual([SIZE]);
		expect(check.removedOptions).toEqual([]);
		const placed = readPlaceAnswer({
			state: "refused",
			refusal: "option_invalid",
			replayed: false,
			order: null,
			lines: [1],
			removed_options: [OPTION],
		});
		expect(placed.badLines).toEqual([1]);
		expect(placed.removedOptions).toEqual([OPTION]);
		expect(placed.removedItems).toEqual([]);
		expect(() =>
			readPlaceAnswer({
				state: "refused",
				refusal: "item_unavailable",
				replayed: false,
				order: null,
				unavailable_items: [ITEM],
				removed_items: ["not-a-uuid"],
			}),
		).toThrow(/removed items/);
	});
});

describe("the marks", () => {
	it("are three codes in a fixed order, each with a catalogue key a copy pack may override", () => {
		expect(MENU_MARKS).toEqual(["best_seller", "must_try", "new"]);
		expect(MENU_MARK_COPY_KEYS).toEqual({
			best_seller: "menu.mark.best_seller",
			must_try: "menu.mark.must_try",
			new: "menu.mark.new",
		});
		expect(MENU_MARK_SYMBOLS).toEqual({
			best_seller: "★",
			must_try: "✦",
			new: null,
		});
	});

	it("keep the known marks of an item, each once, in the fixed order", () => {
		expect(menuMarks(["new", "unknown_mark", "best_seller", "new"])).toEqual([
			"best_seller",
			"new",
		]);
		expect(menuMarks([])).toEqual([]);
		const read = readMenu(menu(true));
		expect(menuMarks(read.categories[0]?.items[0]?.labels ?? [])).toEqual([
			"must_try",
		]);
	});
});
