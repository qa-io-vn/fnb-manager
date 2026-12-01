import { createTranslator, type Language } from "@fnb/zalo-mini";
import type {
	ChosenOption,
	Menu,
	MenuItem,
	MenuOption,
	MenuSize,
	OptionGroup,
	Order,
	PricedLine,
} from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";
import {
	addToCart,
	againstMenu,
	type Cart,
	cartLineDetails,
	cartLineName,
	cartOption,
	EMPTY_CART,
	english,
	type NewLine,
	requestLines,
} from "./cart";
import { orderingCatalogs } from "./i18n/catalog";
import { fallbackLang, markText } from "./menu-text";
import { removedRefusalKey } from "./order-view";
import { basketLinesOf } from "./payment-step";
import { lineName, planReorder } from "./reorder";
import { matchesQuery, searchMenu } from "./search";

// Test design (ISTQB) for the bilingual menu's pure parts in the customer app (ADR-080, screens 28 and 29):
// - equivalence partitions of a text's English field: present, null, undefined, empty, blank; and of the shown language
//   (vi, en): the English text only when English is shown and present, otherwise the Vietnamese one field by field,
//   marked lang="vi" only when it stands in for a missing English text in an English screen;
// - decision table of the basket against a new menu: a line's size listed or not, its item listed unavailable or not →
//   gone (blocks the order) and removed (worded "no longer on the menu", ADR-080) or sold out; the English names follow
//   the new menu, a topping the menu no longer has is taken off;
// - decision table of a refusal's words: item_unavailable or option_invalid, with and without the removed lists;
// - the English snapshot: an order's line names in English when the order holds them, Vietnamese for an older order;
//   "Đặt lại" and the basket a counter order hands back keep both languages;
// - the search finds an item by either language's words, with or without marks;
// - the marks: ★ ✦ MỚI in the fixed order, worded by the catalogue or a brand's copy pack;
// - security / error guessing: markup in an English name stays text and never reaches the request; no empty English
//   field is kept on a line (a blank one would otherwise hide the Vietnamese fallback).

const STORE = "mau-1";
const CATEGORY = "cccccccc-0000-4000-8000-000000000201";
const COFFEE = "dddddddd-0000-4000-8000-000000000201";
const CAKE = "dddddddd-0000-4000-8000-000000000202";
const ARCHIVED = "dddddddd-0000-4000-8000-000000000203";
const COFFEE_M = "eeeeeeee-0000-4000-8000-000000000201";
const COFFEE_L = "eeeeeeee-0000-4000-8000-000000000202";
const CAKE_SIZE = "eeeeeeee-0000-4000-8000-000000000203";
const ARCHIVED_SIZE = "eeeeeeee-0000-4000-8000-000000000204";
const EXTRA = "aaaaaaaa-0000-4000-8000-000000000201";
const SHOT = "bbbbbbbb-0000-4000-8000-000000000201";
const CREAM = "bbbbbbbb-0000-4000-8000-000000000202";

const SHOT_OPTION: MenuOption = {
	id: SHOT,
	name: "Thêm một shot",
	nameEn: "Extra shot",
	priceDelta: 10000,
	isDefault: false,
};
// no English name: an English screen shows the Vietnamese one
const CREAM_OPTION: MenuOption = {
	id: CREAM,
	name: "Kem muối",
	nameEn: null,
	priceDelta: 8000,
	isDefault: false,
};
const EXTRA_GROUP: OptionGroup = {
	id: EXTRA,
	name: "Thêm",
	nameEn: "Add-ons",
	minSelect: 0,
	maxSelect: 2,
	options: [SHOT_OPTION, CREAM_OPTION],
};
const MEDIUM: MenuSize = {
	id: COFFEE_M,
	label: "Vừa",
	labelEn: "Medium",
	price: 35000,
	isDefault: true,
};
const LARGE: MenuSize = {
	id: COFFEE_L,
	label: "Lớn",
	labelEn: "Large",
	price: 45000,
	isDefault: false,
};

const COFFEE_ITEM: MenuItem = {
	id: COFFEE,
	categoryId: CATEGORY,
	name: "Cà phê sữa",
	nameEn: "Iced milk coffee",
	description: "Cà phê phin, sữa đặc.",
	descriptionEn: null,
	photoPath: null,
	labels: ["best_seller"],
	orderTypes: ["table"],
	countsForStamps: true,
	sizes: [MEDIUM, LARGE],
	optionGroupIds: [EXTRA],
};

const CAKE_ITEM: MenuItem = {
	id: CAKE,
	categoryId: CATEGORY,
	name: "Bánh chuối",
	nameEn: null,
	description: "Nướng mỗi sáng.",
	descriptionEn: null,
	photoPath: null,
	labels: [],
	orderTypes: ["table"],
	countsForStamps: false,
	sizes: [
		{
			id: CAKE_SIZE,
			label: null,
			labelEn: null,
			price: 25000,
			isDefault: true,
		},
	],
	optionGroupIds: [],
};

function menu(
	options: {
		readonly items?: readonly MenuItem[];
		readonly groups?: readonly OptionGroup[];
		readonly unavailable?: readonly string[];
	} = {},
): Menu {
	const closed = {
		accepting: false,
		reason: "ordering_off",
		tillMode: "native",
		orderTypes: ["table"],
		paymentMethods: ["counter"],
		opensAt: null,
		closesAt: null,
		lastOrderAt: null,
		pausedUntil: null,
		closureReason: null,
		closureEndsOn: null,
	};
	return {
		store: {
			code: STORE,
			name: "Cửa hàng Mẫu 1",
			address: null,
			openingHours: {
				mon: [],
				tue: [],
				wed: [],
				thu: [],
				fri: [],
				sat: [],
				sun: [],
			},
		},
		orderType: null,
		ordering: { ...closed, accepting: true, reason: null },
		delivery: { offered: false, ordering: closed, zones: [] },
		menuVersion: 2,
		categories: [
			{
				id: CATEGORY,
				name: "Đồ uống",
				nameEn: "Drinks",
				items: options.items ?? [COFFEE_ITEM, CAKE_ITEM],
			},
		],
		optionGroups: options.groups ?? [EXTRA_GROUP],
		unavailableItems: options.unavailable ?? [],
	} as Menu;
}

function coffeeLine(overrides: Partial<NewLine> = {}): NewLine {
	return {
		itemId: COFFEE,
		itemName: "Cà phê sữa",
		itemNameEn: "Iced milk coffee",
		sizeId: COFFEE_L,
		sizeLabel: "Lớn",
		sizeLabelEn: "Large",
		unitPrice: 45000,
		options: [cartOption(SHOT_OPTION, EXTRA_GROUP)],
		quantity: 1,
		note: null,
		countsForStamps: true,
		...overrides,
	};
}

function basket(...lines: NewLine[]): Cart {
	let cart: Cart = EMPTY_CART;
	for (const line of lines) cart = addToCart(cart, STORE, line).cart;
	return cart;
}

const BLANKS = [null, undefined, "", "   "] as const;

describe("a menu text's language (equivalence partitions)", () => {
	it("marks the Vietnamese text lang=vi only where it stands in for a missing English one in English", () => {
		expect(fallbackLang("Coffee", "en")).toBeUndefined();
		for (const blank of BLANKS) {
			expect(fallbackLang(blank, "en")).toBe("vi");
			// a Vietnamese screen is all Vietnamese: no mark is needed
			expect(fallbackLang(blank, "vi")).toBeUndefined();
		}
		expect(fallbackLang("Coffee", "vi")).toBeUndefined();
	});

	it("keeps an English field on a line only when it has words, so a blank one never hides the Vietnamese", () => {
		expect(english("itemNameEn", "Iced milk coffee")).toEqual({
			itemNameEn: "Iced milk coffee",
		});
		for (const blank of BLANKS)
			expect(english("itemNameEn", blank)).toEqual({});
		// markup is kept as the text it is; React draws it as text
		expect(english("nameEn", "<b>Latte</b>")).toEqual({
			nameEn: "<b>Latte</b>",
		});
	});

	it("holds both languages' names of a chosen topping, the English ones only when the menu has them", () => {
		expect(cartOption(SHOT_OPTION, EXTRA_GROUP)).toEqual({
			id: SHOT,
			name: "Thêm một shot",
			nameEn: "Extra shot",
			groupName: "Thêm",
			groupNameEn: "Add-ons",
			price: 10000,
		});
		const cream = cartOption(CREAM_OPTION, {
			...EXTRA_GROUP,
			nameEn: null,
		});
		expect(Object.keys(cream).sort()).toEqual(
			["groupName", "id", "name", "price"].sort(),
		);
	});

	it.each<[Language, string, string]>([
		["en", "Iced milk coffee", "Large · Extra shot · Kem muối"],
		["vi", "Cà phê sữa", "Lớn · Thêm một shot · Kem muối"],
	])(
		"names a basket line and its details in %s, each field falling back on its own",
		(language, name, details) => {
			const line = coffeeLine({
				options: EXTRA_GROUP.options.map((option) =>
					cartOption(option, EXTRA_GROUP),
				),
			});
			expect(cartLineName(line, language)).toBe(name);
			expect(cartLineDetails(line, language)).toBe(details);
		},
	);

	it("names a line without any English text in Vietnamese, and a line of one size by its toppings only", () => {
		const cake = {
			itemName: "Bánh chuối",
			sizeLabel: null,
			options: [],
		};
		expect(cartLineName(cake, "en")).toBe("Bánh chuối");
		expect(cartLineDetails(cake, "en")).toBe("");
		expect(
			cartLineDetails(
				{ ...cake, options: [cartOption(SHOT_OPTION, EXTRA_GROUP)] },
				"en",
			),
		).toBe("Extra shot");
		// an English size label without a Vietnamese one still shows in English (pickOptionalText)
		expect(
			cartLineDetails(
				{ sizeLabel: null, sizeLabelEn: "Hot", options: [] },
				"en",
			),
		).toBe("Hot");
		expect(
			cartLineDetails(
				{ sizeLabel: null, sizeLabelEn: "Hot", options: [] },
				"vi",
			),
		).toBe("");
	});
});

describe("the basket against a new menu: removed or sold out (decision table)", () => {
	const tea = {
		itemId: ARCHIVED,
		itemName: "Cà phê trứng",
		itemNameEn: "Egg coffee",
		sizeId: ARCHIVED_SIZE,
		sizeLabel: null,
		unitPrice: 45000,
		options: [],
	} as const;

	it.each([
		// [the case, the menu, gone, removed]
		["still listed and on sale", menu(), [], []],
		[
			"named unavailable while still listed",
			menu({ unavailable: [COFFEE] }),
			[COFFEE],
			[],
		],
		[
			"no longer listed (archived or hidden from the app)",
			menu({ items: [CAKE_ITEM] }),
			[COFFEE],
			[COFFEE],
		],
		[
			"listed, but the line's size removed",
			menu({
				items: [
					{ ...COFFEE_ITEM, sizes: COFFEE_ITEM.sizes.slice(0, 1) },
					CAKE_ITEM,
				],
			}),
			[COFFEE],
			[COFFEE],
		],
		[
			// customer_menu leaves a sold-out item out of the list and names it among the unavailable ones
			"sold out (left out of the list, named unavailable)",
			menu({ items: [CAKE_ITEM], unavailable: [COFFEE] }),
			[COFFEE],
			[],
		],
	] as const)("an item %s", (_case, next, gone, removed) => {
		const result = againstMenu(basket(coffeeLine()), next);
		expect([...result.gone]).toEqual(gone);
		expect([...result.removed]).toEqual(removed);
	});

	it("tells removed items from sold-out ones in one basket", () => {
		const cart = basket(coffeeLine(), {
			...tea,
			quantity: 1,
			note: null,
			countsForStamps: true,
		});
		const result = againstMenu(cart, menu({ unavailable: [COFFEE] }));
		expect([...result.gone].sort()).toEqual([COFFEE, ARCHIVED].sort());
		expect([...result.removed]).toEqual([ARCHIVED]);
	});

	it("takes the English names of the new menu, drops one the menu no longer has, and keeps the Vietnamese ones", () => {
		const renamed = menu({
			items: [
				{
					...COFFEE_ITEM,
					nameEn: "Vietnamese milk coffee",
					sizes: [MEDIUM, { ...LARGE, labelEn: null }],
				},
				CAKE_ITEM,
			],
			groups: [
				{
					...EXTRA_GROUP,
					nameEn: "",
					options: [{ ...SHOT_OPTION, nameEn: "Double shot" }, CREAM_OPTION],
				},
			],
		});
		const result = againstMenu(basket(coffeeLine()), renamed);
		const line = result.cart.lines[0];
		expect(line).toMatchObject({
			itemName: "Cà phê sữa",
			itemNameEn: "Vietnamese milk coffee",
			sizeLabel: "Lớn",
		});
		expect(line).not.toHaveProperty("sizeLabelEn");
		expect(line?.options[0]).toEqual({
			id: SHOT,
			name: "Thêm một shot",
			nameEn: "Double shot",
			groupName: "Thêm",
			price: 10000,
		});
		expect(line && cartLineName(line, "en")).toBe("Vietnamese milk coffee");
		expect(line && cartLineDetails(line, "en")).toBe("Lớn · Double shot");
	});

	it("takes a topping the menu no longer has off its line, and names a price change in both languages", () => {
		const withCream = coffeeLine({
			options: EXTRA_GROUP.options.map((option) =>
				cartOption(option, EXTRA_GROUP),
			),
		});
		const cart = basket(withCream);
		const result = againstMenu(
			cart,
			menu({
				groups: [{ ...EXTRA_GROUP, options: EXTRA_GROUP.options.slice(0, 1) }],
			}),
		);
		expect(result.cart.lines[0]?.options.map((option) => option.id)).toEqual([
			SHOT,
		]);
		expect(result.gone.size).toBe(0);
		expect(result.changes).toEqual([
			{
				key: cart.lines[0]?.key,
				itemName: "Cà phê sữa",
				itemNameEn: "Iced milk coffee",
				before: 45000 + 10000 + 8000,
				after: 45000 + 10000,
			},
		]);
	});

	it("never sends a name, English or Vietnamese, to the server: only the ids, quantity and note", () => {
		const cart = basket(
			coffeeLine({ itemNameEn: "<img src=x onerror=alert(1)>" }),
		);
		const lines = requestLines(cart);
		expect(JSON.stringify(lines)).not.toMatch(/Iced|img|Cà phê|Extra/);
		expect(lines).toEqual([{ size: COFFEE_L, qty: 1, options: [SHOT] }]);
	});
});

describe("a refusal's words when an item or topping left the menu (decision table)", () => {
	it.each([
		["item_unavailable", [COFFEE], undefined, "order.problem.item_removed"],
		["item_unavailable", [], undefined, null],
		["item_unavailable", undefined, undefined, null],
		["item_unavailable", undefined, [SHOT], null],
		["option_invalid", undefined, [SHOT], "order.problem.option_removed"],
		["option_invalid", undefined, [], null],
		["option_invalid", [COFFEE], undefined, null],
		["price_changed", [COFFEE], [SHOT], null],
		[null, [COFFEE], [SHOT], null],
	] as const)(
		"%s with removed items %j and options %j → %s",
		(refusal, items, options, key) => {
			expect(removedRefusalKey(refusal, items, options)).toBe(key);
		},
	);

	it("words each key in both catalogues as removed, never as sold out", () => {
		for (const language of ["vi", "en"] as const) {
			const catalog = orderingCatalogs[language];
			for (const key of [
				"order.problem.item_removed",
				"order.problem.option_removed",
				"cart.removedFromMenu",
				"cart.blockedRemoved",
			]) {
				expect(catalog[key], `${language} ${key}`).toBeTruthy();
				expect(catalog[key]).not.toMatch(/hết|sold out/i);
			}
		}
	});
});

describe("an order's lines in the customer's language (the English snapshot)", () => {
	const SHOT_CHOSEN: ChosenOption = {
		groupId: EXTRA,
		group: "Thêm",
		groupEn: "Add-ons",
		optionId: SHOT,
		name: "Thêm một shot",
		nameEn: "Extra shot",
		price: 10000,
	};
	const snapshotted: PricedLine = {
		lineNo: 1,
		itemId: COFFEE,
		sizeId: COFFEE_L,
		itemName: "Cà phê sữa",
		itemNameEn: "Iced milk coffee",
		sizeLabel: "Lớn",
		sizeLabelEn: "Large",
		quantity: 2,
		unitPrice: 45000,
		options: [SHOT_CHOSEN],
		optionsAmount: 10000,
		lineTotal: 110000,
		countsForStamps: true,
		note: null,
	};
	const older: PricedLine = {
		...snapshotted,
		itemNameEn: null,
		sizeLabelEn: null,
		options: [{ ...SHOT_CHOSEN, groupEn: null, nameEn: null }],
	};

	it.each<[string, PricedLine, Language, string]>([
		["snapshotted", snapshotted, "en", "Iced milk coffee (Large)"],
		["snapshotted", snapshotted, "vi", "Cà phê sữa (Lớn)"],
		["older", older, "en", "Cà phê sữa (Lớn)"],
		[
			"size label only in English",
			{ ...older, sizeLabelEn: "Large" },
			"en",
			"Cà phê sữa (Large)",
		],
		[
			"one size",
			{ ...snapshotted, sizeLabel: null, sizeLabelEn: null },
			"en",
			"Iced milk coffee",
		],
	])("names a %s line in %s", (_case, line, language, name) => {
		expect(lineName(line, language)).toBe(name);
	});

	it("names a line in Vietnamese by default, as the counter reads it", () => {
		expect(lineName(snapshotted)).toBe("Cà phê sữa (Lớn)");
	});

	it("puts a counter order's lines back in the basket with both languages, an older order's with Vietnamese only", () => {
		const back = basketLinesOf({ lines: [snapshotted] } as unknown as Order);
		expect(back[0]).toMatchObject({
			itemName: "Cà phê sữa",
			itemNameEn: "Iced milk coffee",
			sizeLabelEn: "Large",
			options: [
				{
					name: "Thêm một shot",
					nameEn: "Extra shot",
					groupName: "Thêm",
					groupNameEn: "Add-ons",
				},
			],
		});
		const old = basketLinesOf({ lines: [older] } as unknown as Order)[0];
		expect(old).not.toHaveProperty("itemNameEn");
		expect(old).not.toHaveProperty("sizeLabelEn");
		expect(old?.options[0]).not.toHaveProperty("nameEn");
	});

	it('rebuilds "Đặt lại" from the menu\'s names in both languages and words what is left out in English', () => {
		const archived: PricedLine = {
			...snapshotted,
			lineNo: 2,
			itemId: ARCHIVED,
			sizeId: ARCHIVED_SIZE,
			itemName: "Cà phê trứng",
			itemNameEn: "Egg coffee",
			sizeLabel: null,
			sizeLabelEn: null,
			options: [],
		};
		const plan = planReorder(
			{ lines: [snapshotted, archived] },
			menu(),
			new Set(),
			"en",
		);
		expect(plan.leftOut).toEqual([{ name: "Egg coffee", reason: "item_gone" }]);
		expect(plan.lines[0]).toMatchObject({
			itemName: "Cà phê sữa",
			itemNameEn: "Iced milk coffee",
			sizeLabel: "Lớn",
			sizeLabelEn: "Large",
			options: [{ id: SHOT, nameEn: "Extra shot", groupNameEn: "Add-ons" }],
		});
		// the same plan in Vietnamese names the archived item as it was sold
		expect(
			planReorder({ lines: [archived] }, menu(), new Set(), "vi").leftOut,
		).toEqual([{ name: "Cà phê trứng", reason: "item_gone" }]);
	});
});

describe("the menu search in both languages", () => {
	it.each([
		["iced milk", [COFFEE]],
		["MILK coffee", [COFFEE]],
		["ca phe sua", [COFFEE]],
		["cà phê", [COFFEE]],
		// the Vietnamese description of an item with no English one
		["nuong", [CAKE]],
		["banh", [CAKE]],
		["egg", []],
		["", [COFFEE, CAKE]],
	])("finds %j", (query, ids) => {
		const found = searchMenu(menu().categories, query).flatMap((category) =>
			category.items.map((item) => item.id),
		);
		expect(found).toEqual(ids);
	});

	it("needs every word, from either language, in the item", () => {
		expect(matchesQuery(COFFEE_ITEM, "iced sua")).toBe(true);
		expect(matchesQuery(COFFEE_ITEM, "iced tea")).toBe(false);
		expect(matchesQuery(CAKE_ITEM, "banana")).toBe(false);
	});
});

describe("the marks' words", () => {
	const plain = (language: Language) =>
		createTranslator(orderingCatalogs[language]);

	it.each<[Language, string, string, string]>([
		["vi", "★ Bán chạy", "✦ Nên thử", "Mới"],
		["en", "★ Best seller", "✦ Must try", "New"],
	])(
		"are the catalogue's generic words in %s",
		(language, best, must, fresh) => {
			const t = plain(language);
			expect(markText("best_seller", t)).toBe(best);
			expect(markText("must_try", t)).toBe(must);
			expect(markText("new", t)).toBe(fresh);
		},
	);

	it("are a brand's own words where its copy pack overrides them, the symbol kept", () => {
		const t = createTranslator(orderingCatalogs.vi, () => undefined, {
			"menu.mark.best_seller": "Quán gợi ý",
		});
		expect(markText("best_seller", t)).toBe("★ Quán gợi ý");
		expect(markText("must_try", t)).toBe("✦ Nên thử");
	});
});
