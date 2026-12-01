import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { RpcError } from "../lib/rpc";
import {
	archiveMenuItem,
	cleanText,
	descriptionProblem,
	type EditorItem,
	type EditorToppingGroup,
	ITEM_MARKS,
	itemRequest,
	MENU_EDITOR_FUNCTIONS,
	MENU_LIMITS,
	managerMenu,
	menuPriceLog,
	moved,
	newGroupRequest,
	newItemRequest,
	parseItemSaveAnswer,
	parseManagerMenu,
	parsePriceLog,
	parseReorderAnswer,
	priceChanges,
	reorderMenu,
	sameIds,
	saveMenuGroup,
	saveMenuItem,
	saveToppings,
	textProblem,
	toppingsRequest,
	validateGroup,
	validateItem,
	validateToppings,
} from "./menu-editor-api";

// counter:unit/menu-editor-api (ADR-080, Design 2 screens 16 to 26): the menu editor's data layer.
// - equivalence partitions and boundaries of every text the forms check, mirroring app.menu_text_valid and the save
//   functions (0, the bound and one past; spaces only; a line break, a tab, a C1 control and a bidirectional control;
//   a link and a phone number in a description; markup and symbols kept as text);
// - the sizes: 0, 1, 10 and 11; a price of 0, 1, 100,000,000, 100,000,001 and a fraction; labels required when there
//   are several, twice in two cases, an English label without a label; two defaults;
// - the toppings: the maximum per cup 0/1/20/21, a minimum above it, amounts -1/0/1,000,000/1,000,001, a name twice;
// - screen 22's confirmation: changed, added and kept sizes; none for a new item;
// - the order (Lên / Xuống and the keyboard path): moves within the list, at both ends, out of range; the same ids;
// - the calls: the function names and parameter names the SQL declares, a reorder of other ids refused before any call;
// - the answers: each state, a refusal without its code and a state the counter does not know refused as no answer.

const BRAND = "bbbbbbbb-bbbb-4bbb-8bbb-000000000001";
const GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const ITEM = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const SIZE_M = "cccccccc-cccc-4ccc-8ccc-000000000001";
const SIZE_L = "cccccccc-cccc-4ccc-8ccc-000000000002";
const TOPPINGS = "dddddddd-dddd-4ddd-8ddd-000000000001";

const item: EditorItem = {
	id: ITEM,
	brand_id: BRAND,
	category_id: GROUP,
	name: "Trà mẫu A",
	name_en: "Sample flower milk tea",
	description: "trà, sữa, hương hoa",
	description_en: null,
	labels: ["new", "best_seller"],
	photo_path: null,
	visible: true,
	in_app: true,
	counts_for_stamps: true,
	order_types: ["table", "takeaway"],
	sizes: [
		{
			id: SIZE_M,
			label: "M",
			label_en: null,
			price: 50000,
			is_default: true,
			active: true,
		},
		{
			id: SIZE_L,
			label: "L",
			label_en: null,
			price: 60000,
			is_default: false,
			active: true,
		},
	],
	option_group_ids: [TOPPINGS],
	restricted: false,
	sort_order: 10,
	version: 3,
	archived_at: null,
};

const toppings: EditorToppingGroup = {
	id: TOPPINGS,
	brand_id: BRAND,
	name: "Topping",
	name_en: "Add-ons",
	min_select: 0,
	max_select: 2,
	options: [
		{
			id: "eeeeeeee-eeee-4eee-8eee-000000000001",
			name: "Topping mẫu",
			name_en: "Sample topping",
			price: 10000,
			active: true,
			is_default: false,
		},
	],
	item_ids: [ITEM],
	sort_order: 10,
	version: 2,
};

function recording(answer: unknown) {
	const calls: { fn: string; args: unknown }[] = [];
	const client = {
		rpc: async (fn: string, args: unknown) => {
			calls.push({ fn, args });
			return { data: answer, error: null };
		},
	} as unknown as SupabaseClient;
	return { calls, client };
}

function first<T>(list: readonly T[]): T {
	const value = list[0];
	if (value === undefined) throw new Error("empty list");
	return value;
}

describe("the texts a form checks", () => {
	it("trims spaces at both ends and keeps an empty text as none", () => {
		expect(cleanText("  Trà đào  ")).toBe("Trà đào");
		expect(cleanText("   ")).toBeNull();
		expect(cleanText(null)).toBeNull();
	});

	it("bound a name at its length, counted in characters", () => {
		expect(textProblem("a".repeat(60), 60, true)).toBeNull();
		expect(textProblem("a".repeat(61), 60, true)).toBe("too_long");
		expect(textProblem("ệ".repeat(60), 60, true)).toBeNull();
		expect(textProblem("", 60, true)).toBe("required");
		expect(textProblem("  ", 60, false)).toBeNull();
	});

	it("keep a name on one line, without a control or a bidirectional character", () => {
		for (const broken of [
			"Trà\nđào",
			"Trà\tđào",
			"Trà\u0085đào",
			"Trà‮đào",
			"Trà⁦đào",
			"Trà‏đào",
		])
			expect(textProblem(broken, 60, true)).toBe("one_line");
		expect(textProblem("<b>Trà</b> ♡ — ✦", 60, true)).toBeNull();
	});

	it("refuse what app.menu_text_valid refuses by code point: the Arabic letter mark, the separators and invisible characters", () => {
		for (const broken of [
			"Trà\u{61c}đào",
			"Trà\u{2028}đào",
			"Trà\u{2029}đào",
			"Trà\u{200b}đào",
			"Trà\u{2060}đào",
			"Trà\u{2064}đào",
			"\u{feff}Trà đào",
		])
			expect(textProblem(broken, 60, true)).toBe("one_line");
		// the joiners stay: an emoji sequence and a script need them
		expect(textProblem("Trà\u{200c}đào", 60, true)).toBeNull();
		expect(textProblem("Bếp \u{1f468}\u{200d}\u{1f373}", 60, true)).toBeNull();
	});

	it("refuse a description with a link or a phone number, keep one with prices", () => {
		expect(descriptionProblem("xem www.example.com")).toBe("link");
		expect(descriptionProblem("shop.vn/menu")).toBe("link");
		expect(descriptionProblem("https://example.com")).toBe("link");
		expect(descriptionProblem("gọi 0901 234 567")).toBe("phone");
		expect(descriptionProblem("Giảm 20.000đ cho đơn 100.000đ")).toBeNull();
		expect(descriptionProblem("d".repeat(200))).toBeNull();
		expect(descriptionProblem("d".repeat(201))).toBe("too_long");
		expect(descriptionProblem(null)).toBeNull();
	});
});

describe("an item's request and its rules", () => {
	it("starts from the item as read, with the marks in their fixed order", () => {
		const request = itemRequest(item);
		expect(request.labels).toEqual(["best_seller", "new"]);
		expect(request.sizes[0]).toEqual({
			id: SIZE_M,
			label: "M",
			label_en: null,
			price: 50000,
			is_default: true,
		});
		expect(Object.keys(request).sort()).toEqual(
			[
				"brand_id",
				"category_id",
				"counts_for_stamps",
				"description",
				"description_en",
				"id",
				"in_app",
				"labels",
				"name",
				"name_en",
				"option_group_ids",
				"order_types",
				"photo_path",
				"sizes",
				"visible",
			].sort(),
		);
		expect(validateItem(request)).toEqual([]);
	});

	it("makes a new item of one size with fresh ids", () => {
		let n = 0;
		const request = newItemRequest(BRAND, GROUP, "  Trà đào ", 45000, () => {
			n += 1;
			return `aaaaaaaa-aaaa-4aaa-8aaa-00000000010${n}`;
		});
		expect(request.name).toBe("Trà đào");
		expect(request.id).not.toBe(request.sizes[0]?.id);
		expect(request.sizes).toHaveLength(1);
		expect(validateItem(request)).toEqual([]);
	});

	it("checks the prices at their bounds", () => {
		const at = (price: number) =>
			validateItem({
				...itemRequest(item),
				sizes: [
					{ id: SIZE_M, label: null, label_en: null, price, is_default: true },
				],
			});
		expect(at(MENU_LIMITS.priceMin)).toEqual([]);
		expect(at(MENU_LIMITS.priceMax)).toEqual([]);
		expect(at(0)).toEqual([{ field: "sizes.0.price", rule: "price" }]);
		expect(at(100_000_001)).toEqual([
			{ field: "sizes.0.price", rule: "price" },
		]);
		expect(at(35000.5)).toEqual([{ field: "sizes.0.price", rule: "price" }]);
	});

	it("checks the sizes: their count, labels and default", () => {
		const base = itemRequest(item);
		const size = (n: number, label: string | null) => ({
			id: `cccccccc-cccc-4ccc-8ccc-0000000001${String(n).padStart(2, "0")}`,
			label,
			label_en: null,
			price: 1000,
			is_default: false,
		});
		expect(validateItem({ ...base, sizes: [] })).toContainEqual({
			field: "sizes",
			rule: "size_count",
		});
		expect(
			validateItem({
				...base,
				sizes: Array.from({ length: 10 }, (_, n) => size(n, `S${n}`)),
			}),
		).toEqual([]);
		expect(
			validateItem({
				...base,
				sizes: Array.from({ length: 11 }, (_, n) => size(n, `S${n}`)),
			}),
		).toContainEqual({ field: "sizes", rule: "size_count" });
		expect(
			validateItem({ ...base, sizes: [size(1, "M"), size(2, null)] }),
		).toContainEqual({ field: "sizes.1.label", rule: "label_required" });
		expect(
			validateItem({ ...base, sizes: [size(1, "M"), size(2, "m")] }),
		).toContainEqual({ field: "sizes.1.label", rule: "label_twice" });
		expect(
			validateItem({
				...base,
				sizes: [{ ...size(1, null), label_en: "Hot" }],
			}),
		).toContainEqual({
			field: "sizes.0.label_en",
			rule: "label_en_without_label",
		});
		expect(
			validateItem({
				...base,
				sizes: [
					{ ...size(1, "M"), is_default: true },
					{ ...size(2, "L"), is_default: true },
				],
			}),
		).toContainEqual({ field: "sizes", rule: "default_twice" });
	});

	it("checks the marks, the order types and the topping groups", () => {
		const base = itemRequest(item);
		expect(ITEM_MARKS).toEqual(["best_seller", "must_try", "new"]);
		expect(validateItem({ ...base, labels: ["new", "new"] })).toContainEqual({
			field: "labels",
			rule: "mark",
		});
		expect(validateItem({ ...base, order_types: [] })).toContainEqual({
			field: "order_types",
			rule: "order_types",
		});
		expect(
			validateItem({
				...base,
				option_group_ids: Array.from({ length: 11 }, (_, n) => `g${n}`),
			}),
		).toContainEqual({ field: "option_group_ids", rule: "topping_count" });
		expect(validateItem({ ...base, name_en: "x".repeat(61) })).toContainEqual({
			field: "name_en",
			rule: "too_long",
		});
	});
});

describe("a group's and the toppings' rules", () => {
	it("bounds a group's name, subtitle and tagline", () => {
		const group = newGroupRequest(BRAND, "Cafe", () => GROUP);
		expect(validateGroup(group)).toEqual([]);
		expect(
			validateGroup({
				...group,
				name: "g".repeat(40),
				subtitle_en: "s".repeat(60),
				tagline_vi: "t".repeat(120),
			}),
		).toEqual([]);
		expect(
			validateGroup({
				...group,
				name: "g".repeat(41),
				subtitle_vi: "s".repeat(61),
				tagline_en: "t".repeat(121),
			}),
		).toEqual([
			{ field: "name", rule: "too_long" },
			{ field: "subtitle_vi", rule: "too_long" },
			{ field: "tagline_en", rule: "too_long" },
		]);
	});

	it("bounds the maximum per cup and a topping's amount", () => {
		const request = toppingsRequest(toppings);
		expect(validateToppings(request)).toEqual([]);
		expect(validateToppings({ ...request, max_select: 1 })).toEqual([]);
		expect(validateToppings({ ...request, max_select: 20 })).toEqual([]);
		expect(validateToppings({ ...request, max_select: 0 })).toContainEqual({
			field: "max_select",
			rule: "max_per_cup",
		});
		expect(validateToppings({ ...request, max_select: 21 })).toContainEqual({
			field: "max_select",
			rule: "max_per_cup",
		});
		expect(
			validateToppings({ ...request, min_select: 3, max_select: 2 }),
		).toContainEqual({ field: "min_select", rule: "min_above_max" });
		const priced = (price: number) =>
			validateToppings({
				...request,
				options: [{ ...first(request.options), price }],
			});
		expect(priced(0)).toEqual([]);
		expect(priced(1_000_000)).toEqual([]);
		expect(priced(-1)).toContainEqual({
			field: "options.0.price",
			rule: "price",
		});
		expect(priced(1_000_001)).toContainEqual({
			field: "options.0.price",
			rule: "price",
		});
		expect(
			validateToppings({
				...request,
				options: [
					first(request.options),
					{ ...first(request.options), id: "x", name: "topping MẪU" },
				],
			}),
		).toContainEqual({ field: "options.1.name", rule: "name_twice" });
	});
});

describe("screen 22 and the order", () => {
	it("lists the changed, added and kept prices against the item as read", () => {
		const request = itemRequest(item);
		const after = {
			...request,
			sizes: [
				{ ...first(request.sizes), price: 55000 },
				request.sizes[1] ?? first(request.sizes),
				{
					id: "new-size",
					label: "H",
					label_en: "Hot",
					price: 55000,
					is_default: false,
				},
			],
		};
		expect(priceChanges(item, after)).toEqual({
			changed: [
				{ size_id: SIZE_M, label: "M", old_price: 50000, new_price: 55000 },
				{ size_id: "new-size", label: "H", old_price: null, new_price: 55000 },
			],
			kept: [
				{ size_id: SIZE_L, label: "L", old_price: 60000, new_price: 60000 },
			],
		});
		expect(priceChanges(null, request)).toEqual({ changed: [], kept: [] });
	});

	it("moves an id within the list, never past its ends", () => {
		const order = ["a", "b", "c"];
		expect(moved(order, 0, 1)).toEqual(["b", "a", "c"]);
		expect(moved(order, 2, -1)).toEqual(["a", "c", "b"]);
		expect(moved(order, 0, -1)).toBe(order);
		expect(moved(order, 2, 1)).toBe(order);
		expect(moved(order, 0, 5)).toEqual(["b", "c", "a"]);
		expect(moved(order, 3, -1)).toBe(order);
		expect(sameIds(order, ["c", "a", "b"])).toBe(true);
		expect(sameIds(order, ["a", "b"])).toBe(false);
		expect(sameIds(order, ["a", "a", "b"])).toBe(false);
		expect(sameIds(["a", "a"], ["a", "a"])).toBe(false);
	});
});

describe("the calls", () => {
	const saved = {
		state: "saved",
		refusal: null,
		replayed: false,
		item,
		price_changes: [],
		menu_version: 9,
	};

	it("call the functions the SQL declares with its parameter names", async () => {
		const menu = recording({
			store_id: "s",
			brand_id: BRAND,
			can_edit: true,
			menu_version: 9,
			groups: [],
			items: [item],
			option_groups: [toppings],
			archived_items: [],
			counts: { items: 1, toppings: 1 },
		});
		expect((await managerMenu(menu.client, "s")).items).toHaveLength(1);
		expect(menu.calls).toEqual([
			{ fn: MENU_EDITOR_FUNCTIONS.menu, args: { p_store: "s" } },
		]);
		const log = recording({ entries: [], next_before: null });
		await menuPriceLog(log.client, "s", 42, 20);
		expect(log.calls[0]).toEqual({
			fn: "manager_menu_price_log",
			args: { p_store: "s", p_before: 42, p_limit: 20 },
		});
		const save = recording(saved);
		const request = itemRequest(item);
		expect((await saveMenuItem(save.client, request, 3)).state).toBe("saved");
		expect(save.calls[0]).toEqual({
			fn: "manager_save_menu_item",
			args: { p_item: request, p_expected_version: 3 },
		});
		const group = recording({
			...saved,
			item: undefined,
			group: { id: GROUP, name: "Cafe" },
		});
		await saveMenuGroup(
			group.client,
			newGroupRequest(BRAND, "Cafe", () => GROUP),
			0,
		);
		expect(group.calls[0]?.fn).toBe("manager_save_menu_group");
		const archive = recording({ ...saved, state: "archived" });
		expect((await archiveMenuItem(archive.client, ITEM, 3)).state).toBe(
			"archived",
		);
		expect(archive.calls[0]).toEqual({
			fn: "manager_archive_menu_item",
			args: { p_item: ITEM, p_expected_version: 3 },
		});
		const topping = recording({ ...saved, item: undefined, toppings });
		await saveToppings(topping.client, toppingsRequest(toppings), 2);
		expect(topping.calls[0]).toEqual({
			fn: "manager_save_toppings",
			args: { p_group: toppingsRequest(toppings), p_expected_version: 2 },
		});
		const order = recording({
			state: "reordered",
			refusal: null,
			replayed: false,
			order: ["b", "a"],
			menu_version: 10,
		});
		expect(
			(
				await reorderMenu(
					order.client,
					BRAND,
					"items",
					GROUP,
					["a", "b"],
					["b", "a"],
				)
			).value,
		).toEqual(["b", "a"]);
		expect(order.calls[0]).toEqual({
			fn: "manager_reorder_menu",
			args: {
				p_brand: BRAND,
				p_kind: "items",
				p_parent: GROUP,
				p_seen: ["a", "b"],
				p_order: ["b", "a"],
			},
		});
	});

	it("refuse a reorder of other ids before calling", async () => {
		const order = recording({});
		await expect(
			reorderMenu(order.client, BRAND, "groups", null, ["a", "b"], ["a", "c"]),
		).rejects.toMatchObject({ code: "22023" });
		expect(order.calls).toEqual([]);
	});

	it("read each state of an answer and refuse what the counter does not know", () => {
		expect(parseItemSaveAnswer(saved).value?.id).toBe(ITEM);
		const conflict = parseItemSaveAnswer({
			...saved,
			state: "conflict",
			refusal: "conflict",
		});
		expect(conflict.state).toBe("conflict");
		expect(conflict.value?.version).toBe(3);
		const unknown = parseItemSaveAnswer({
			...saved,
			state: "refused",
			refusal: "item_unknown",
			item: null,
		});
		expect(unknown.value).toBeNull();
		expect(() => parseItemSaveAnswer({ ...saved, state: "deleted" })).toThrow(
			RpcError,
		);
		expect(() =>
			parseItemSaveAnswer({ ...saved, state: "refused", refusal: null }),
		).toThrow(RpcError);
		expect(() => parseItemSaveAnswer({ ...saved, menu_version: -1 })).toThrow(
			RpcError,
		);
		expect(
			parseReorderAnswer({
				state: "conflict",
				refusal: "conflict",
				replayed: false,
				order: ["a"],
				menu_version: 1,
			}).value,
		).toEqual(["a"]);
		expect(() => parseManagerMenu({ can_edit: true })).toThrow(RpcError);
		expect(() =>
			parsePriceLog({ entries: [{ kind: "deleted", new_price: 1 }] }),
		).toThrow(RpcError);
		expect(
			parsePriceLog({
				entries: [{ kind: "new_size", new_price: 50000 }],
				next_before: 12,
			}).next_before,
		).toBe(12);
	});
});
