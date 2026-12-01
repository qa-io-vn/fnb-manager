import type { SupabaseClient } from "@supabase/supabase-js";
import { RpcError, rpc } from "../lib/rpc";

/**
 * Quản lý → "Thực đơn và giá" (ADR-080, Design 2 screens 16 to 26), apart from React: the editor's read, the one call
 * per save (an item, a group, the order, "Xóa món", a topping group), the price log, and the rules a form checks before
 * it saves, which mirror the database's (a request outside them is refused 22023 there). The server decides who may
 * (owners and managers with every store of the brand: `can_edit`), writes the price log, and refuses a stale version
 * as a conflict; the counter always shows the Vietnamese names, the English ones are fields of the form.
 */

export const MENU_EDITOR_FUNCTIONS = {
	menu: "manager_menu",
	priceLog: "manager_menu_price_log",
	saveItem: "manager_save_menu_item",
	saveGroup: "manager_save_menu_group",
	reorder: "manager_reorder_menu",
	archive: "manager_archive_menu_item",
	saveToppings: "manager_save_toppings",
} as const;

/** The bounds the database checks (app.menu_text_valid, the CHECKs and the save functions). */
export const MENU_LIMITS = {
	itemName: 60,
	groupName: 40,
	subtitle: 60,
	tagline: 120,
	description: 200,
	sizeLabel: 20,
	toppingName: 40,
	sizesMax: 10,
	priceMin: 1,
	priceMax: 100_000_000,
	toppingPriceMin: 0,
	toppingPriceMax: 1_000_000,
	maxPerCupMin: 1,
	maxPerCupMax: 20,
	toppingsMax: 50,
	toppingGroupsPerItem: 10,
	toppingItemsMax: 1000,
	reorderMax: 500,
} as const;

export const ITEM_MARKS = ["best_seller", "must_try", "new"] as const;
export type ItemMark = (typeof ITEM_MARKS)[number];
export const ITEM_ORDER_TYPES = ["table", "takeaway", "delivery"] as const;
export type ItemOrderType = (typeof ITEM_ORDER_TYPES)[number];

export interface EditorSize {
	readonly id: string;
	/** null for an item of one size */
	readonly label: string | null;
	readonly label_en: string | null;
	readonly price: number;
	readonly is_default: boolean;
	readonly active: boolean;
}

export interface EditorItem {
	readonly id: string;
	readonly brand_id: string;
	readonly category_id: string;
	readonly name: string;
	readonly name_en: string | null;
	readonly description: string | null;
	readonly description_en: string | null;
	readonly labels: readonly string[];
	readonly photo_path: string | null;
	/** "Đang bán": off hides the item everywhere */
	readonly visible: boolean;
	/** "Hiện trên ứng dụng": off hides it from the customer app only */
	readonly in_app: boolean;
	/** "Tính dấu" */
	readonly counts_for_stamps: boolean;
	readonly order_types: readonly ItemOrderType[];
	readonly sizes: readonly EditorSize[];
	/** the topping groups the item offers ("Có topping"), in order */
	readonly option_group_ids: readonly string[];
	/** alcohol: never on sale */
	readonly restricted: boolean;
	readonly sort_order: number;
	readonly version: number;
	readonly archived_at: string | null;
}

export interface EditorGroup {
	readonly id: string;
	readonly brand_id: string;
	readonly name: string;
	readonly name_en: string | null;
	readonly subtitle_vi: string | null;
	readonly subtitle_en: string | null;
	readonly tagline_vi: string | null;
	readonly tagline_en: string | null;
	readonly in_app: boolean;
	readonly visible: boolean;
	readonly sort_order: number;
	readonly version: number;
	readonly item_count: number;
}

export interface EditorTopping {
	readonly id: string;
	readonly name: string;
	readonly name_en: string | null;
	readonly price: number;
	/** "Đang bán" */
	readonly active: boolean;
	readonly is_default: boolean;
}

export interface EditorToppingGroup {
	readonly id: string;
	readonly brand_id: string;
	readonly name: string;
	readonly name_en: string | null;
	readonly min_select: number;
	/** "Mỗi ly chọn tối đa" */
	readonly max_select: number;
	readonly options: readonly EditorTopping[];
	/** "Món có topping": the items (not archived) that offer the group */
	readonly item_ids: readonly string[];
	readonly sort_order: number;
	readonly version: number;
}

export interface ArchivedItem {
	readonly id: string;
	readonly category_id: string;
	readonly name: string;
	readonly name_en: string | null;
	readonly archived_at: string;
	readonly archived_by: string | null;
	readonly archived_by_name: string | null;
}

export interface ManagerMenu {
	readonly store_id: string;
	/** null for a store of no brand (the menu is then empty) */
	readonly brand_id: string | null;
	/** whether the caller may save: an owner or manager with every store of the brand */
	readonly can_edit: boolean;
	readonly menu_version: number;
	readonly groups: readonly EditorGroup[];
	readonly items: readonly EditorItem[];
	readonly option_groups: readonly EditorToppingGroup[];
	readonly archived_items: readonly ArchivedItem[];
	readonly counts: { readonly items: number; readonly toppings: number };
}

export const PRICE_CHANGE_KINDS = [
	"price",
	"new_item",
	"new_size",
	"new_option",
] as const;
export type PriceChangeKind = (typeof PRICE_CHANGE_KINDS)[number];

/** A row of "Nhật ký giá" (screen 23). */
export interface PriceChange {
	readonly id: number;
	readonly kind: PriceChangeKind;
	readonly item_id: string | null;
	readonly size_id: string | null;
	readonly option_id: string | null;
	/** the item's name as it was (or the topping's subject, "Topping: Trân châu") */
	readonly name: string;
	readonly size_label: string | null;
	readonly subject_name: string;
	readonly old_price: number | null;
	readonly new_price: number;
	readonly changed_by: string | null;
	readonly changed_by_name: string | null;
	readonly changed_at: string;
}

export interface PriceLog {
	readonly entries: readonly PriceChange[];
	/** the cursor of the next page; null at the end */
	readonly next_before: number | null;
}

export interface SizeRequest {
	readonly id: string;
	readonly label: string | null;
	readonly label_en: string | null;
	readonly price: number;
	readonly is_default: boolean;
}

/** What manager_save_menu_item takes: the whole item, every key present. */
export interface ItemRequest {
	readonly id: string;
	readonly brand_id: string;
	readonly category_id: string;
	readonly name: string;
	readonly name_en: string | null;
	readonly description: string | null;
	readonly description_en: string | null;
	readonly labels: readonly ItemMark[];
	readonly photo_path: string | null;
	readonly visible: boolean;
	readonly in_app: boolean;
	readonly counts_for_stamps: boolean;
	readonly order_types: readonly ItemOrderType[];
	readonly sizes: readonly SizeRequest[];
	readonly option_group_ids: readonly string[];
}

export interface GroupRequest {
	readonly id: string;
	readonly brand_id: string;
	readonly name: string;
	readonly name_en: string | null;
	readonly subtitle_vi: string | null;
	readonly subtitle_en: string | null;
	readonly tagline_vi: string | null;
	readonly tagline_en: string | null;
	readonly in_app: boolean;
	readonly visible: boolean;
}

export interface ToppingRequest {
	readonly id: string;
	readonly name: string;
	readonly name_en: string | null;
	readonly price: number;
	readonly active: boolean;
}

export interface ToppingsRequest {
	readonly id: string;
	readonly brand_id: string;
	readonly name: string;
	readonly name_en: string | null;
	readonly min_select: number;
	readonly max_select: number;
	readonly options: readonly ToppingRequest[];
	readonly item_ids: readonly string[];
}

/** How a save ended: saved (or archived, reordered), refused as data, or a conflict with what is there now. */
export interface SaveAnswer<K extends string, T> {
	readonly state: K | "refused" | "conflict";
	/** conflict, or the business refusal (item_unknown, archived, group_unknown, option_group_unknown, size_unknown,
	 * restricted, photo_missing, option_unknown, parent_unknown) */
	readonly refusal: string | null;
	/** the same save again (a double tap, a lost answer): nothing was written */
	readonly replayed: boolean;
	/** what is there now (null when the server names nothing, for an id that is not the brand's) */
	readonly value: T | null;
	/** the price log rows the save wrote (item and toppings saves) */
	readonly price_changes: readonly PriceChange[];
	readonly menu_version: number;
}

export type ItemSaveAnswer = SaveAnswer<"saved", EditorItem>;
export type GroupSaveAnswer = SaveAnswer<"saved", EditorGroup>;
export type ToppingsSaveAnswer = SaveAnswer<"saved", EditorToppingGroup>;
export type ArchiveAnswer = SaveAnswer<"archived", EditorItem>;
export type ReorderAnswer = SaveAnswer<"reordered", readonly string[]>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bad(what: string): never {
	throw new RpcError(
		"unknown",
		`the menu editor answered nothing usable (${what})`,
	);
}

function object(value: unknown, what: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		bad(what);
	return value as Record<string, unknown>;
}

function whole(value: unknown, what: string): number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? value
		: bad(what);
}

function parseAnswer<K extends string, T>(
	value: unknown,
	ok: K,
	key: string,
	read: (value: unknown) => T,
): SaveAnswer<K, T> {
	const row = object(value, "answer");
	const state = row.state as K | "refused" | "conflict";
	if (state !== ok && state !== "refused" && state !== "conflict") bad("state");
	if (state !== ok && typeof row.refusal !== "string") bad("refusal");
	return {
		state,
		refusal: typeof row.refusal === "string" ? row.refusal : null,
		replayed: row.replayed === true,
		value: row[key] === null || row[key] === undefined ? null : read(row[key]),
		price_changes: Array.isArray(row.price_changes)
			? (row.price_changes as PriceChange[])
			: [],
		menu_version: whole(row.menu_version, "menu version"),
	};
}

const asItem = (value: unknown) => {
	const row = object(value, "item");
	if (typeof row.id !== "string" || !Array.isArray(row.sizes)) bad("item");
	return row as unknown as EditorItem;
};
const asGroup = (value: unknown) => {
	const row = object(value, "group");
	if (typeof row.id !== "string" || typeof row.name !== "string") bad("group");
	return row as unknown as EditorGroup;
};
const asToppings = (value: unknown) => {
	const row = object(value, "toppings");
	if (typeof row.id !== "string" || !Array.isArray(row.options))
		bad("toppings");
	return row as unknown as EditorToppingGroup;
};
const asOrder = (value: unknown) => {
	if (!Array.isArray(value) || value.some((id) => typeof id !== "string"))
		bad("order");
	return value as string[];
};

/** The editor's read; an answer that is not the shape is an RpcError, so the screen says it failed. */
export function parseManagerMenu(value: unknown): ManagerMenu {
	const row = object(value, "menu");
	for (const key of ["groups", "items", "option_groups", "archived_items"])
		if (!Array.isArray(row[key])) bad(key);
	if (typeof row.can_edit !== "boolean") bad("can_edit");
	whole(row.menu_version, "menu version");
	const counts = object(row.counts, "counts");
	whole(counts.items, "item count");
	whole(counts.toppings, "topping count");
	return row as unknown as ManagerMenu;
}

export function parsePriceLog(value: unknown): PriceLog {
	const row = object(value, "price log");
	if (!Array.isArray(row.entries)) bad("entries");
	for (const entry of row.entries) {
		const change = object(entry, "price change");
		if (!(PRICE_CHANGE_KINDS as readonly unknown[]).includes(change.kind))
			bad("price change kind");
		whole(change.new_price, "new price");
	}
	return {
		entries: row.entries as PriceChange[],
		next_before:
			row.next_before === null || row.next_before === undefined
				? null
				: whole(row.next_before, "cursor"),
	};
}

export const parseItemSaveAnswer = (value: unknown): ItemSaveAnswer =>
	parseAnswer(value, "saved", "item", asItem);
export const parseGroupSaveAnswer = (value: unknown): GroupSaveAnswer =>
	parseAnswer(value, "saved", "group", asGroup);
export const parseToppingsSaveAnswer = (value: unknown): ToppingsSaveAnswer =>
	parseAnswer(value, "saved", "toppings", asToppings);
export const parseArchiveAnswer = (value: unknown): ArchiveAnswer =>
	parseAnswer(value, "archived", "item", asItem);
export const parseReorderAnswer = (value: unknown): ReorderAnswer =>
	parseAnswer(value, "reordered", "order", asOrder);

// The calls ---------------------------------------------------------------------------------------------------------

export async function managerMenu(
	client: SupabaseClient,
	store: string,
): Promise<ManagerMenu> {
	return parseManagerMenu(
		await rpc<unknown>(client, MENU_EDITOR_FUNCTIONS.menu, { p_store: store }),
	);
}

export async function menuPriceLog(
	client: SupabaseClient,
	store: string,
	before: number | null = null,
	limit = 50,
): Promise<PriceLog> {
	return parsePriceLog(
		await rpc<unknown>(client, MENU_EDITOR_FUNCTIONS.priceLog, {
			p_store: store,
			p_before: before,
			p_limit: limit,
		}),
	);
}

export async function saveMenuItem(
	client: SupabaseClient,
	item: ItemRequest,
	version: number,
): Promise<ItemSaveAnswer> {
	return parseItemSaveAnswer(
		await rpc<unknown>(client, MENU_EDITOR_FUNCTIONS.saveItem, {
			p_item: item,
			p_expected_version: version,
		}),
	);
}

export async function saveMenuGroup(
	client: SupabaseClient,
	group: GroupRequest,
	version: number,
): Promise<GroupSaveAnswer> {
	return parseGroupSaveAnswer(
		await rpc<unknown>(client, MENU_EDITOR_FUNCTIONS.saveGroup, {
			p_group: group,
			p_expected_version: version,
		}),
	);
}

export type ReorderKind = "groups" | "items" | "options";

/** Drag and drop, the keyboard path and Lên / Xuống: the order seen and the new one, the same ids. */
export async function reorderMenu(
	client: SupabaseClient,
	brand: string,
	kind: ReorderKind,
	parent: string | null,
	seen: readonly string[],
	order: readonly string[],
): Promise<ReorderAnswer> {
	if (!sameIds(seen, order))
		throw new RpcError("22023", "a reorder moves the same ids");
	return parseReorderAnswer(
		await rpc<unknown>(client, MENU_EDITOR_FUNCTIONS.reorder, {
			p_brand: brand,
			p_kind: kind,
			p_parent: parent,
			p_seen: seen,
			p_order: order,
		}),
	);
}

export async function archiveMenuItem(
	client: SupabaseClient,
	item: string,
	version: number,
): Promise<ArchiveAnswer> {
	return parseArchiveAnswer(
		await rpc<unknown>(client, MENU_EDITOR_FUNCTIONS.archive, {
			p_item: item,
			p_expected_version: version,
		}),
	);
}

export async function saveToppings(
	client: SupabaseClient,
	group: ToppingsRequest,
	version: number,
): Promise<ToppingsSaveAnswer> {
	return parseToppingsSaveAnswer(
		await rpc<unknown>(client, MENU_EDITOR_FUNCTIONS.saveToppings, {
			p_group: group,
			p_expected_version: version,
		}),
	);
}

// The requests from what the editor read ----------------------------------------------------------------------------

/** An item as the save takes it, from the item as read (the starting point of every edit). */
export function itemRequest(item: EditorItem): ItemRequest {
	return {
		id: item.id,
		brand_id: item.brand_id,
		category_id: item.category_id,
		name: item.name,
		name_en: item.name_en,
		description: item.description,
		description_en: item.description_en,
		labels: ITEM_MARKS.filter((mark) => item.labels.includes(mark)),
		photo_path: item.photo_path,
		visible: item.visible,
		in_app: item.in_app,
		counts_for_stamps: item.counts_for_stamps,
		order_types: item.order_types,
		sizes: item.sizes.map((size) => ({
			id: size.id,
			label: size.label,
			label_en: size.label_en,
			price: size.price,
			is_default: size.is_default,
		})),
		option_group_ids: item.option_group_ids,
	};
}

/** "Thêm món": a new item of one size in a group, on sale and shown in the app; save it with version 0. */
export function newItemRequest(
	brand: string,
	category: string,
	name: string,
	price: number,
	newId: () => string = () => crypto.randomUUID(),
): ItemRequest {
	return {
		id: newId(),
		brand_id: brand,
		category_id: category,
		name: name.trim(),
		name_en: null,
		description: null,
		description_en: null,
		labels: [],
		photo_path: null,
		visible: true,
		in_app: true,
		counts_for_stamps: true,
		order_types: ["table", "takeaway"],
		sizes: [
			{ id: newId(), label: null, label_en: null, price, is_default: true },
		],
		option_group_ids: [],
	};
}

export function groupRequest(group: EditorGroup): GroupRequest {
	return {
		id: group.id,
		brand_id: group.brand_id,
		name: group.name,
		name_en: group.name_en,
		subtitle_vi: group.subtitle_vi,
		subtitle_en: group.subtitle_en,
		tagline_vi: group.tagline_vi,
		tagline_en: group.tagline_en,
		in_app: group.in_app,
		visible: group.visible,
	};
}

/** "Thêm nhóm": a new group, last, shown; save it with version 0. */
export function newGroupRequest(
	brand: string,
	name: string,
	newId: () => string = () => crypto.randomUUID(),
): GroupRequest {
	return {
		id: newId(),
		brand_id: brand,
		name: name.trim(),
		name_en: null,
		subtitle_vi: null,
		subtitle_en: null,
		tagline_vi: null,
		tagline_en: null,
		in_app: true,
		visible: true,
	};
}

export function toppingsRequest(group: EditorToppingGroup): ToppingsRequest {
	return {
		id: group.id,
		brand_id: group.brand_id,
		name: group.name,
		name_en: group.name_en,
		min_select: group.min_select,
		max_select: group.max_select,
		options: group.options.map((option) => ({
			id: option.id,
			name: option.name,
			name_en: option.name_en,
			price: option.price,
			active: option.active,
		})),
		item_ids: group.item_ids,
	};
}

// The rules a form checks before it saves (the database's, field by field) -------------------------------------------

export type FieldRule =
	| "required"
	| "too_long"
	| "one_line"
	| "link"
	| "phone"
	| "price"
	| "label_required"
	| "label_twice"
	| "label_en_without_label"
	| "default_twice"
	| "size_count"
	| "mark"
	| "order_types"
	| "name_twice"
	| "max_per_cup"
	| "min_above_max"
	| "topping_count";

export interface FieldProblem {
	/** the request's field, sizes.1.price for the second size's price */
	readonly field: string;
	readonly rule: FieldRule;
}

/**
 * What app.menu_text_valid refuses by code point: a control character (C0, DEL, C1: what [[:cntrl:]] matches), the
 * line and paragraph separators, a bidirectional control (the Bidi_Control set) and the invisible characters that
 * could make two texts look the same (U+200B, U+2060 to U+2064, U+FEFF); the joiners U+200C and U+200D stay.
 */
function breaksLine(text: string): boolean {
	for (const char of text) {
		const code = char.codePointAt(0) ?? 0;
		if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
		if (
			code === 0x061c ||
			code === 0x200b ||
			code === 0x200e ||
			code === 0x200f ||
			code === 0x2028 ||
			code === 0x2029 ||
			code === 0xfeff
		)
			return true;
		if (
			(code >= 0x202a && code <= 0x202e) ||
			(code >= 0x2060 && code <= 0x2064) ||
			(code >= 0x2066 && code <= 0x2069)
		)
			return true;
	}
	return false;
}
const LINK =
	/(https?:\/\/|www\.|[a-z0-9-]+\.(com|vn|net|org|me|io)(?![a-z0-9_]))/i;
const PHONE = /(\+?[0-9][ .-]?){9,}/;

/** A text as the database keeps it: spaces trimmed at both ends, empty as none. */
export function cleanText(value: string | null | undefined): string | null {
	if (value === null || value === undefined) return null;
	const trimmed = value.replace(/^ +| +$/g, "");
	return trimmed === "" ? null : trimmed;
}

/** The rule a menu text breaks (app.menu_text_valid after the trim), or null; length counts characters, not bytes. */
export function textProblem(
	value: string | null | undefined,
	max: number,
	required: boolean,
): FieldRule | null {
	const text = cleanText(value);
	if (text === null) return required ? "required" : null;
	if (Array.from(text).length > max) return "too_long";
	if (breaksLine(text)) return "one_line";
	return null;
}

/** A description in either language: a text of 200 without a link or a phone number (as Zalo's review asks). */
export function descriptionProblem(
	value: string | null | undefined,
): FieldRule | null {
	const problem = textProblem(value, MENU_LIMITS.description, false);
	if (problem !== null) return problem;
	const text = cleanText(value);
	if (text !== null && LINK.test(text)) return "link";
	if (text !== null && PHONE.test(text)) return "phone";
	return null;
}

function wholeIn(value: number, min: number, max: number): boolean {
	return Number.isSafeInteger(value) && value >= min && value <= max;
}

export function validateItem(item: ItemRequest): readonly FieldProblem[] {
	const problems: FieldProblem[] = [];
	const add = (field: string, rule: FieldRule | null) => {
		if (rule !== null) problems.push({ field, rule });
	};
	add("name", textProblem(item.name, MENU_LIMITS.itemName, true));
	add("name_en", textProblem(item.name_en, MENU_LIMITS.itemName, false));
	add("description", descriptionProblem(item.description));
	add("description_en", descriptionProblem(item.description_en));
	if (
		item.labels.some((label) => !ITEM_MARKS.includes(label)) ||
		new Set(item.labels).size !== item.labels.length
	)
		add("labels", "mark");
	if (
		item.order_types.length === 0 ||
		item.order_types.some((type) => !ITEM_ORDER_TYPES.includes(type)) ||
		new Set(item.order_types).size !== item.order_types.length
	)
		add("order_types", "order_types");
	if (item.sizes.length < 1 || item.sizes.length > MENU_LIMITS.sizesMax)
		add("sizes", "size_count");
	const several = item.sizes.length > 1;
	const seen = new Set<string>();
	item.sizes.forEach((size, index) => {
		const label = cleanText(size.label);
		const labelProblem = textProblem(
			size.label,
			MENU_LIMITS.sizeLabel,
			several,
		);
		add(
			`sizes.${index}.label`,
			labelProblem === "required" ? "label_required" : labelProblem,
		);
		add(
			`sizes.${index}.label_en`,
			textProblem(size.label_en, MENU_LIMITS.sizeLabel, false),
		);
		if (label === null && cleanText(size.label_en) !== null)
			add(`sizes.${index}.label_en`, "label_en_without_label");
		const key = (label ?? "").toLowerCase();
		if (seen.has(key)) add(`sizes.${index}.label`, "label_twice");
		seen.add(key);
		if (!wholeIn(size.price, MENU_LIMITS.priceMin, MENU_LIMITS.priceMax))
			add(`sizes.${index}.price`, "price");
	});
	if (item.sizes.filter((size) => size.is_default).length > 1)
		add("sizes", "default_twice");
	if (item.option_group_ids.length > MENU_LIMITS.toppingGroupsPerItem)
		add("option_group_ids", "topping_count");
	return problems;
}

export function validateGroup(group: GroupRequest): readonly FieldProblem[] {
	const problems: FieldProblem[] = [];
	const add = (field: string, rule: FieldRule | null) => {
		if (rule !== null) problems.push({ field, rule });
	};
	add("name", textProblem(group.name, MENU_LIMITS.groupName, true));
	add("name_en", textProblem(group.name_en, MENU_LIMITS.groupName, false));
	add(
		"subtitle_vi",
		textProblem(group.subtitle_vi, MENU_LIMITS.subtitle, false),
	);
	add(
		"subtitle_en",
		textProblem(group.subtitle_en, MENU_LIMITS.subtitle, false),
	);
	add("tagline_vi", textProblem(group.tagline_vi, MENU_LIMITS.tagline, false));
	add("tagline_en", textProblem(group.tagline_en, MENU_LIMITS.tagline, false));
	return problems;
}

export function validateToppings(
	group: ToppingsRequest,
): readonly FieldProblem[] {
	const problems: FieldProblem[] = [];
	const add = (field: string, rule: FieldRule | null) => {
		if (rule !== null) problems.push({ field, rule });
	};
	add("name", textProblem(group.name, MENU_LIMITS.toppingName, true));
	add("name_en", textProblem(group.name_en, MENU_LIMITS.toppingName, false));
	if (
		!wholeIn(
			group.max_select,
			MENU_LIMITS.maxPerCupMin,
			MENU_LIMITS.maxPerCupMax,
		)
	)
		add("max_select", "max_per_cup");
	if (!wholeIn(group.min_select, 0, MENU_LIMITS.maxPerCupMax))
		add("min_select", "max_per_cup");
	else if (group.min_select > group.max_select)
		add("min_select", "min_above_max");
	if (group.options.length > MENU_LIMITS.toppingsMax)
		add("options", "topping_count");
	const seen = new Set<string>();
	group.options.forEach((option, index) => {
		add(
			`options.${index}.name`,
			textProblem(option.name, MENU_LIMITS.toppingName, true),
		);
		add(
			`options.${index}.name_en`,
			textProblem(option.name_en, MENU_LIMITS.toppingName, false),
		);
		const key = (cleanText(option.name) ?? "").toLowerCase();
		if (key !== "" && seen.has(key)) add(`options.${index}.name`, "name_twice");
		seen.add(key);
		if (
			!wholeIn(
				option.price,
				MENU_LIMITS.toppingPriceMin,
				MENU_LIMITS.toppingPriceMax,
			)
		)
			add(`options.${index}.price`, "price");
	});
	if (group.item_ids.length > MENU_LIMITS.toppingItemsMax)
		add("item_ids", "topping_count");
	return problems;
}

// Screen 22 and the order ----------------------------------------------------------------------------------------------

export interface SizePriceChange {
	readonly size_id: string;
	readonly label: string | null;
	/** null for a size the save adds */
	readonly old_price: number | null;
	readonly new_price: number;
}

/**
 * "Đổi giá …?" (screen 22): what the save will change, size by size, against the item as read: changed and added
 * sizes, and the sizes kept at their price ("giữ nguyên"). A new item has no confirmation (its prices are its first).
 */
export function priceChanges(
	before: EditorItem | null,
	after: ItemRequest,
): {
	readonly changed: readonly SizePriceChange[];
	readonly kept: readonly SizePriceChange[];
} {
	if (before === null) return { changed: [], kept: [] };
	const old = new Map(before.sizes.map((size) => [size.id, size.price]));
	const changed: SizePriceChange[] = [];
	const kept: SizePriceChange[] = [];
	for (const size of after.sizes) {
		const previous = old.get(size.id);
		const change = {
			size_id: size.id,
			label: cleanText(size.label),
			old_price: previous ?? null,
			new_price: size.price,
		};
		(previous === size.price ? kept : changed).push(change);
	}
	return { changed, kept };
}

/** Whether two orders hold the same ids, each once (what a reorder must send). */
export function sameIds(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length || new Set(a).size !== a.length) return false;
	const set = new Set(a);
	return b.every((id) => set.has(id)) && new Set(b).size === b.length;
}

/** Lên / Xuống and the keyboard path: the order with the id at `index` moved by `delta`, kept within the list. */
export function moved(
	order: readonly string[],
	index: number,
	delta: number,
): readonly string[] {
	if (index < 0 || index >= order.length) return order;
	const target = Math.min(order.length - 1, Math.max(0, index + delta));
	if (target === index) return order;
	const next = [...order];
	const [id] = next.splice(index, 1);
	if (id !== undefined) next.splice(target, 0, id);
	return next;
}

/** An id the editor makes for a new row: a UUID, else nothing is sent. */
export function isUuid(value: string): boolean {
	return UUID.test(value);
}
