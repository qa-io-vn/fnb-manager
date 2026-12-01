import { describe, expect, it } from "vitest";
import { G, I, S, sampleMenu, T } from "../../test/menu-editor-fixture";
import {
	blankItemDraft,
	blankSize,
	blankToppingsDraft,
	groupChanged,
	groupDraft,
	groupRequestOf,
	itemChanged,
	itemDraft,
	itemPath,
	itemRequestOf,
	itemsOf,
	maxOf,
	mergeGroup,
	mergeItem,
	mergeToppings,
	newItemPath,
	orderedGroups,
	placeOf,
	plusShort,
	priceText,
	problemsByField,
	ruleKey,
	sizeBadge,
	tabPath,
	thousands,
	toppingsChanged,
	toppingsDraft,
	toppingsRequestOf,
	typedPrice,
	typedToppingPrice,
} from "./model";

// counter:unit/menu-editor-model (the forms of Quản lý → "Thực đơn và giá", ADR-080, apart from React):
// - equivalence partitions of the addresses (the list, an item, a new item, each tab, anything else);
// - boundary values of the money written on the screens (0, 999, 1.000, 35.500, 100.000.000) and of a typed price
//   (empty, 0, nine and ten digits, separators, letters); a topping's empty price is free;
// - the size's circle (no name, one or two letters, longer, the English name first);
// - the requests a form makes: texts trimmed, empty ones none, the marks in their order, the toppings' items sorted;
//   whether a form differs from what was read (spaces and "29.000" against 29000 are no change);
// - decision table of the merge after a conflict: a field changed here only, there only, in both, in neither;
// - the words of a rule: its bound and the topping's own price rule.

const menu = sampleMenu();
const milk = menu.items.find((item) => item.id === I.milkCoffee);
const coffee = menu.groups.find((group) => group.id === G.coffee);
const addOns = menu.option_groups.find((group) => group.id === T.addOns);
if (milk === undefined || coffee === undefined || addOns === undefined)
	throw new Error("the sample menu changed");

describe("the addresses (equivalence partitions)", () => {
	it.each([
		["", { tab: "items", item: null }],
		["mon", { tab: "items", item: null }],
		["mon/moi", { tab: "items", item: "new" }],
		[`mon/${I.bacXiu}`, { tab: "items", item: I.bacXiu }],
		[`/mon/${I.bacXiu}/`, { tab: "items", item: I.bacXiu }],
		["topping", { tab: "toppings", item: null }],
		["nhat-ky", { tab: "log", item: null }],
		["giao-hang", { tab: "delivery", item: null }],
		["khong-co", { tab: "items", item: null }],
	])("reads %j", (rest, place) => {
		expect(placeOf(rest)).toEqual(place);
	});

	it("writes them back, a group's id encoded", () => {
		expect(tabPath("items")).toBe("/quan-ly/thuc-don");
		expect(tabPath("toppings")).toBe("/quan-ly/thuc-don/topping");
		expect(tabPath("log")).toBe("/quan-ly/thuc-don/nhat-ky");
		expect(tabPath("delivery")).toBe("/quan-ly/thuc-don/giao-hang");
		expect(itemPath(I.milkCoffee)).toBe(
			`/quan-ly/thuc-don/mon/${I.milkCoffee}`,
		);
		expect(newItemPath(null)).toBe("/quan-ly/thuc-don/mon/moi");
		expect(newItemPath("a&b=c")).toBe(
			"/quan-ly/thuc-don/mon/moi?nhom=a%26b%3Dc",
		);
		for (const tab of ["items", "toppings", "log", "delivery"] as const)
			expect(placeOf(tabPath(tab).replace("/quan-ly/thuc-don", "")).tab).toBe(
				tab,
			);
	});
});

describe("money as the screens write it (boundary values)", () => {
	it.each([
		[0, "0"],
		[999, "999"],
		[1_000, "1.000"],
		[50_000, "50.000"],
		[100_000_000, "100.000.000"],
		[1_234.6, "1.235"],
	])("writes %d in a field as %j", (price, text) => {
		expect(priceText(price)).toBe(text);
	});

	it.each([
		[35_000, "35"],
		[35_500, "35,5"],
		[1_000, "1"],
		[999, "0,999"],
		[100_000_000, "100000"],
	])("writes %d in thousands as %j", (price, text) => {
		expect(thousands(price)).toBe(text);
	});

	it.each([
		[10_000, "+10k"],
		[2_500, "+2.500đ"],
		[0, "+0k"],
		[1_000_000, "+1000k"],
	])("writes a topping's %d as %j", (price, text) => {
		expect(plusShort(price)).toBe(text);
	});

	it.each([
		["", Number.NaN],
		["   ", Number.NaN],
		["0", 0],
		["1", 1],
		["50.000", 50_000],
		["50,000đ", 50_000],
		["100 000 000", 100_000_000],
		["999999999", Number.NaN],
		["1.000.000.000", Number.NaN],
		["12a", Number.NaN],
	])("reads a typed price %j as %d", (text, value) => {
		expect(typedPrice(text)).toBe(value);
	});

	it("reads a topping's empty price as free, letters as nothing", () => {
		expect(typedToppingPrice("")).toBe(0);
		expect(typedToppingPrice("5.000")).toBe(5_000);
		expect(typedToppingPrice("abc")).toBeNaN();
	});
});

describe("the size's circle", () => {
	it.each([
		[null, null, null],
		["", "Hot", null],
		["  ", null, null],
		["M", null, "M"],
		["xl", null, "XL"],
		["Vừa", "Medium", "M"],
		["Nóng", "Hot", "H"],
		["Lớn", "", "L"],
		["Lớn", "  ", "L"],
		["Đá", null, "ĐÁ"],
		["Nhỏ", "S", "S"],
	])("draws %j / %j as %j", (label, labelEn, badge) => {
		expect(sizeBadge(label, labelEn)).toBe(badge);
	});
});

describe("the order of the list", () => {
	it("puts the groups and a group's items in their sort order", () => {
		const shuffled = {
			...menu,
			groups: [...menu.groups].reverse(),
			items: [...menu.items].reverse(),
		};
		expect(orderedGroups(shuffled).map((group) => group.id)).toEqual([
			G.coffee,
			G.tea,
			G.cake,
		]);
		expect(itemsOf(shuffled, G.coffee).map((item) => item.id)).toEqual([
			I.milkCoffee,
			I.bacXiu,
			I.saltCoffee,
		]);
		// alcohol stays in its group's order (a reorder sends the whole group)
		expect(itemsOf(shuffled, G.tea).map((item) => item.id)).toEqual([
			I.peachTea,
			I.beer,
		]);
		expect(itemsOf(shuffled, G.cake)).toEqual([]);
	});
});

describe("the item's request", () => {
	it("reads the item into a form and back into the same request", () => {
		const draft = itemDraft(milk);
		expect(draft.sizes[0]).toEqual({
			id: S.milkM,
			label: "Vừa",
			label_en: "Medium",
			price: "29.000",
			is_default: true,
			added: false,
		});
		expect(draft.sizes[1]?.label_en).toBe("");
		expect(itemRequestOf(draft)).toMatchObject({
			name: "Cà phê sữa",
			name_en: "Iced milk coffee",
			labels: ["best_seller"],
			sizes: [
				{ id: S.milkM, label: "Vừa", label_en: "Medium", price: 29_000 },
				{ id: S.milkL, label: "Lớn", label_en: null, price: 35_000 },
			],
		});
		expect(itemChanged(draft, milk)).toBe(false);
	});

	it("trims texts, makes empty ones none, keeps the marks in their fixed order", () => {
		const draft = {
			...itemDraft(milk),
			name: "  Cà phê  ",
			name_en: "   ",
			description: "",
			labels: ["new", "best_seller"] as const,
		};
		const request = itemRequestOf(draft);
		expect(request.name).toBe("Cà phê");
		expect(request.name_en).toBeNull();
		expect(request.description).toBeNull();
		expect(request.labels).toEqual(["best_seller", "new"]);
	});

	it("sees no change in spaces around a text or a price written another way", () => {
		const draft = itemDraft(milk);
		expect(itemChanged({ ...draft, name: "Cà phê sữa  " }, milk)).toBe(false);
		expect(
			itemChanged(
				{
					...draft,
					sizes: draft.sizes.map((size, index) =>
						index === 0 ? { ...size, price: "29000đ" } : size,
					),
				},
				milk,
			),
		).toBe(false);
		expect(itemChanged({ ...draft, in_app: false }, milk)).toBe(true);
		expect(itemChanged(blankItemDraft("b", G.coffee), null)).toBe(true);
	});

	it("starts a new item on sale, in the app, counting stamps, of one unnamed size, with fresh ids", () => {
		let next = 0;
		const ids = () => {
			next += 1;
			return `id-${next}`;
		};
		const draft = blankItemDraft("brand", G.cake, ids);
		expect(draft).toMatchObject({
			id: "id-1",
			brand_id: "brand",
			category_id: G.cake,
			visible: true,
			in_app: true,
			counts_for_stamps: true,
			order_types: ["table", "takeaway"],
			labels: [],
			sizes: [
				{
					id: "id-2",
					label: "",
					price: "",
					is_default: true,
					added: true,
				},
			],
		});
		expect(blankSize(() => "s")).toEqual({
			id: "s",
			label: "",
			label_en: "",
			price: "",
			is_default: false,
			added: true,
		});
		expect(blankItemDraft("b", G.cake).id).not.toBe(
			blankItemDraft("b", G.cake).id,
		);
	});
});

describe("the merge after a conflict (decision table)", () => {
	// what the manager read, what they typed, what the other device saved
	const theirs = {
		...milk,
		name_en: "Vietnamese coffee",
		description: "Phin, sữa đặc, đá",
		in_app: false,
		version: 4,
	};

	it.each([
		["changed here only", "name", "Cà phê sữa đá", "Cà phê sữa đá"],
		["changed there only", "name_en", undefined, "Vietnamese coffee"],
		["changed in both: what was typed wins", "description", "Phin", "Phin"],
		[
			"changed in neither",
			"description_en",
			undefined,
			"Phin coffee, condensed milk",
		],
	] as const)("keeps a field %s", (_, field, typed, expected) => {
		const mine = {
			...itemDraft(milk),
			...(typed === undefined ? {} : { [field]: typed }),
		};
		const merged = mergeItem(mine, milk, theirs);
		expect(merged[field]).toBe(expected);
		// the switch changed there and not here follows the other device
		expect(merged.in_app).toBe(false);
		// the result is a form of the item as it is now: saving it again changes only what was typed
		expect(itemChanged(merged, theirs)).toBe(typed !== undefined);
	});

	it("keeps the sizes typed when the prices were changed here", () => {
		const mine = itemDraft(milk);
		const typed = {
			...mine,
			sizes: mine.sizes.map((size, index) =>
				index === 0 ? { ...size, price: "31.000" } : size,
			),
		};
		const there = {
			...milk,
			sizes: milk.sizes.map((size, index) =>
				index === 1 ? { ...size, price: 36_000 } : size,
			),
			version: 4,
		};
		expect(
			itemRequestOf(mergeItem(typed, milk, there)).sizes.map(
				(size) => size.price,
			),
		).toEqual([31_000, 35_000]);
		expect(
			itemRequestOf(mergeItem(mine, milk, there)).sizes.map(
				(size) => size.price,
			),
		).toEqual([29_000, 36_000]);
	});

	it("merges a group and a topping group the same way", () => {
		const mineGroup = { ...groupDraft(coffee), tagline_vi: "Mỗi sáng" };
		const theirGroup = { ...coffee, name_en: "Coffees", version: 2 };
		const group = mergeGroup(mineGroup, coffee, theirGroup);
		expect(groupRequestOf(group)).toMatchObject({
			tagline_vi: "Mỗi sáng",
			name_en: "Coffees",
		});
		expect(groupChanged(group, theirGroup)).toBe(true);
		expect(groupChanged(groupDraft(coffee), coffee)).toBe(false);

		const mineToppings = { ...toppingsDraft(addOns), max_select: 3 };
		const theirToppings = { ...addOns, name: "Thêm", version: 5 };
		const toppings = mergeToppings(mineToppings, addOns, theirToppings);
		expect(toppings.max_select).toBe(3);
		expect(toppings.name).toBe("Thêm");
		expect(toppingsChanged(toppingsDraft(addOns), addOns)).toBe(false);
	});
});

describe("the toppings' request", () => {
	it("sorts the items, reads the prices, trims the names", () => {
		const draft = {
			...toppingsDraft(addOns),
			name: " Thêm vào ly ",
			item_ids: [I.saltCoffee, I.milkCoffee, I.bacXiu],
			options: [
				{ id: "o1", name: " Đá ", name_en: "", price: "", active: true },
			],
		};
		expect(toppingsRequestOf(draft)).toEqual({
			id: T.addOns,
			brand_id: addOns.brand_id,
			name: "Thêm vào ly",
			name_en: "Add-ons",
			min_select: 0,
			max_select: 2,
			options: [
				{ id: "o1", name: "Đá", name_en: null, price: 0, active: true },
			],
			item_ids: [I.milkCoffee, I.bacXiu, I.saltCoffee].sort(),
		});
		// the order of the items is no change
		expect(
			toppingsChanged(
				{ ...toppingsDraft(addOns), item_ids: [...addOns.item_ids].reverse() },
				addOns,
			),
		).toBe(false);
	});

	it("starts a new topping group with none to choose and two a cup at most", () => {
		expect(blankToppingsDraft("b", () => "g")).toEqual({
			id: "g",
			brand_id: "b",
			name: "",
			name_en: "",
			min_select: 0,
			max_select: 2,
			options: [],
			item_ids: [],
		});
	});
});

describe("the words of a rule", () => {
	it("keeps the first rule each field breaks", () => {
		const problems = problemsByField([
			{ field: "name", rule: "required" },
			{ field: "name", rule: "too_long" },
			{ field: "sizes.1.label", rule: "label_twice" },
		]);
		expect([...problems]).toEqual([
			["name", "required"],
			["sizes.1.label", "label_twice"],
		]);
	});

	it.each([
		["name", "item", 60],
		["name_en", "item", 60],
		["description_en", "item", 200],
		["sizes.3.label", "item", 20],
		["sizes.3.label_en", "item", 20],
		["name", "group", 40],
		["subtitle_en", "group", 60],
		["tagline_vi", "group", 120],
		["options.2.name", "toppings", 40],
	] as const)("bounds %s of a %s at %d", (field, form, max) => {
		expect(maxOf(field, form)).toBe(max);
	});

	it("words a topping's price apart from an item's", () => {
		expect(ruleKey("options.0.price", "price")).toBe(
			"menuEdit.rule.toppingPrice",
		);
		expect(ruleKey("sizes.0.price", "price")).toBe("menuEdit.rule.price");
		expect(ruleKey("name", "too_long")).toBe("menuEdit.rule.too_long");
	});
});
