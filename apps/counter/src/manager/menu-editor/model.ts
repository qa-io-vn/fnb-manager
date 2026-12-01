import { formatCount, formatVnd } from "@fnb/zalo-mini/format";
import { parseAmount } from "../../lib/cash";
import {
	cleanText,
	type EditorGroup,
	type EditorItem,
	type EditorToppingGroup,
	type FieldProblem,
	type FieldRule,
	type GroupRequest,
	ITEM_MARKS,
	type ItemMark,
	type ItemOrderType,
	type ItemRequest,
	type ManagerMenu,
	MENU_LIMITS,
	type ToppingsRequest,
} from "../../menu/menu-editor-api";

/**
 * The forms of Quản lý → "Thực đơn và giá" (ADR-080, Design 2 screens 16 to 26), apart from React: what a form holds
 * (texts as typed, prices as typed, so nothing typed is lost when a save fails), the request a save sends, whether a
 * form differs from what was read, and the merge after a version conflict (the fields the manager changed stay theirs,
 * the others take what the other device saved). The rules themselves are the data layer's (menu-editor-api.ts).
 */

export const MENU_PATH = "/quan-ly/thuc-don";
export const MENU_TABS = ["items", "toppings", "log", "delivery"] as const;
export type MenuTab = (typeof MENU_TABS)[number];
const TAB_PATHS: Readonly<Record<MenuTab, string>> = {
	items: MENU_PATH,
	toppings: `${MENU_PATH}/topping`,
	log: `${MENU_PATH}/nhat-ky`,
	delivery: `${MENU_PATH}/giao-hang`,
};
export const tabPath = (tab: MenuTab): string => TAB_PATHS[tab];
export const itemPath = (id: string): string => `${MENU_PATH}/mon/${id}`;
export const newItemPath = (group: string | null): string =>
	group === null
		? `${MENU_PATH}/mon/moi`
		: `${MENU_PATH}/mon/moi?nhom=${encodeURIComponent(group)}`;

/** Where the page is, from the part of the address after /quan-ly/thuc-don/. */
export type MenuPlace =
	| { readonly tab: MenuTab; readonly item: null }
	| { readonly tab: "items"; readonly item: "new" | string };

export function placeOf(rest: string): MenuPlace {
	const parts = rest.split("/").filter((part) => part !== "");
	if (parts[0] === "mon" && parts[1] === "moi")
		return { tab: "items", item: "new" };
	if (parts[0] === "mon" && parts[1] !== undefined)
		return { tab: "items", item: parts[1] };
	if (parts[0] === "topping") return { tab: "toppings", item: null };
	if (parts[0] === "nhat-ky") return { tab: "log", item: null };
	if (parts[0] === "giao-hang") return { tab: "delivery", item: null };
	return { tab: "items", item: null };
}

// Money as the screens write it -----------------------------------------------------------------------------------

/** A price as a field shows it: 50000 is "50.000". */
export function priceText(price: number): string {
	return formatCount(Math.round(price));
}

/** A price in thousands, as the list writes it ("Giá: nghìn đồng"): 35000 is "35", 35500 is "35,5". */
export function thousands(price: number): string {
	return String(Math.round(price) / 1000).replace(".", ",");
}

/** A topping's price in the short form of the item editor's help line: 10000 is "+10k", 2500 is "+2.500đ". */
export function plusShort(price: number): string {
	const whole = Math.round(price);
	return whole % 1000 === 0 ? `+${whole / 1000}k` : `+${formatVnd(whole)}`;
}

/**
 * The short sign of a size in its circle, as the printed menu marks sizes (H, M, L): from the English name when there
 * is one ("Nóng" / "Hot" is H), else the Vietnamese; a name of one or two letters as it is, else its first letter.
 */
export function sizeBadge(
	label: string | null,
	labelEn: string | null = null,
): string | null {
	if (cleanText(label) === null) return null;
	const text = cleanText(labelEn) ?? cleanText(label);
	if (text === null) return null;
	if (Array.from(text).length <= 2) return text.toUpperCase();
	return (Array.from(text)[0] ?? "").toUpperCase();
}

// The order of the list -----------------------------------------------------------------------------------------------

const bySort = <T extends { readonly sort_order: number }>(a: T, b: T) =>
	a.sort_order - b.sort_order;

/** The groups in the order customers see them. */
export function orderedGroups(menu: ManagerMenu): readonly EditorGroup[] {
	return [...menu.groups].sort(bySort);
}

/** The items of a group (not archived; alcohol included, so the order sent with a reorder is the whole group's). */
export function itemsOf(
	menu: ManagerMenu,
	group: string,
): readonly EditorItem[] {
	return menu.items.filter((item) => item.category_id === group).sort(bySort);
}

export function toppingGroups(
	menu: ManagerMenu,
): readonly EditorToppingGroup[] {
	return [...menu.option_groups].sort(bySort);
}

export function knownMarks(labels: readonly string[]): readonly ItemMark[] {
	return ITEM_MARKS.filter((mark) => labels.includes(mark));
}

// The item form ---------------------------------------------------------------------------------------------------

export interface SizeDraft {
	readonly id: string;
	readonly label: string;
	readonly label_en: string;
	/** as typed ("50.000") */
	readonly price: string;
	readonly is_default: boolean;
	/** added in this form: its names are open for typing */
	readonly added: boolean;
}

export interface ItemDraft {
	readonly id: string;
	readonly brand_id: string;
	readonly category_id: string;
	readonly name: string;
	readonly name_en: string;
	readonly description: string;
	readonly description_en: string;
	readonly labels: readonly ItemMark[];
	readonly photo_path: string | null;
	readonly visible: boolean;
	readonly in_app: boolean;
	readonly counts_for_stamps: boolean;
	readonly order_types: readonly ItemOrderType[];
	readonly sizes: readonly SizeDraft[];
	readonly option_group_ids: readonly string[];
}

/** An edit in progress: the item as read when it started (null for a new one) and the form. */
export interface ItemEdit {
	readonly base: EditorItem | null;
	readonly draft: ItemDraft;
}

export function itemDraft(item: EditorItem): ItemDraft {
	return {
		id: item.id,
		brand_id: item.brand_id,
		category_id: item.category_id,
		name: item.name,
		name_en: item.name_en ?? "",
		description: item.description ?? "",
		description_en: item.description_en ?? "",
		labels: knownMarks(item.labels),
		photo_path: item.photo_path,
		visible: item.visible,
		in_app: item.in_app,
		counts_for_stamps: item.counts_for_stamps,
		order_types: item.order_types,
		sizes: item.sizes.map((size) => ({
			id: size.id,
			label: size.label ?? "",
			label_en: size.label_en ?? "",
			price: priceText(size.price),
			is_default: size.is_default,
			added: false,
		})),
		option_group_ids: item.option_group_ids,
	};
}

/** "Thêm món": one size without a name, on sale, shown in the app, counted for stamps; saved with version 0. */
export function blankItemDraft(
	brand: string,
	group: string,
	newId: () => string = () => crypto.randomUUID(),
): ItemDraft {
	return {
		id: newId(),
		brand_id: brand,
		category_id: group,
		name: "",
		name_en: "",
		description: "",
		description_en: "",
		labels: [],
		photo_path: null,
		visible: true,
		in_app: true,
		counts_for_stamps: true,
		order_types: ["table", "takeaway"],
		sizes: [
			{
				id: newId(),
				label: "",
				label_en: "",
				price: "",
				is_default: true,
				added: true,
			},
		],
		option_group_ids: [],
	};
}

export function blankSize(
	newId: () => string = () => crypto.randomUUID(),
): SizeDraft {
	return {
		id: newId(),
		label: "",
		label_en: "",
		price: "",
		is_default: false,
		added: true,
	};
}

/** A typed price as a number; anything that is not a whole amount is NaN, so the rules flag it. */
export function typedPrice(text: string): number {
	if (text.trim() === "") return Number.NaN;
	return parseAmount(text) ?? Number.NaN;
}

/** What "Lưu" sends: texts trimmed (empty ones none), prices read. */
export function itemRequestOf(draft: ItemDraft): ItemRequest {
	return {
		id: draft.id,
		brand_id: draft.brand_id,
		category_id: draft.category_id,
		name: cleanText(draft.name) ?? "",
		name_en: cleanText(draft.name_en),
		description: cleanText(draft.description),
		description_en: cleanText(draft.description_en),
		labels: knownMarks(draft.labels),
		photo_path: draft.photo_path,
		visible: draft.visible,
		in_app: draft.in_app,
		counts_for_stamps: draft.counts_for_stamps,
		order_types: draft.order_types,
		sizes: draft.sizes.map((size) => ({
			id: size.id,
			label: cleanText(size.label),
			label_en: cleanText(size.label_en),
			price: typedPrice(size.price),
			is_default: size.is_default,
		})),
		option_group_ids: draft.option_group_ids,
	};
}

// The group form --------------------------------------------------------------------------------------------------

export interface GroupDraft {
	readonly id: string;
	readonly brand_id: string;
	readonly name: string;
	readonly name_en: string;
	readonly subtitle_vi: string;
	readonly subtitle_en: string;
	readonly tagline_vi: string;
	readonly tagline_en: string;
	readonly in_app: boolean;
	readonly visible: boolean;
}

export function groupDraft(group: EditorGroup): GroupDraft {
	return {
		id: group.id,
		brand_id: group.brand_id,
		name: group.name,
		name_en: group.name_en ?? "",
		subtitle_vi: group.subtitle_vi ?? "",
		subtitle_en: group.subtitle_en ?? "",
		tagline_vi: group.tagline_vi ?? "",
		tagline_en: group.tagline_en ?? "",
		in_app: group.in_app,
		visible: group.visible,
	};
}

export function blankGroupDraft(
	brand: string,
	newId: () => string = () => crypto.randomUUID(),
): GroupDraft {
	return {
		id: newId(),
		brand_id: brand,
		name: "",
		name_en: "",
		subtitle_vi: "",
		subtitle_en: "",
		tagline_vi: "",
		tagline_en: "",
		in_app: true,
		visible: true,
	};
}

export function groupRequestOf(draft: GroupDraft): GroupRequest {
	return {
		id: draft.id,
		brand_id: draft.brand_id,
		name: cleanText(draft.name) ?? "",
		name_en: cleanText(draft.name_en),
		subtitle_vi: cleanText(draft.subtitle_vi),
		subtitle_en: cleanText(draft.subtitle_en),
		tagline_vi: cleanText(draft.tagline_vi),
		tagline_en: cleanText(draft.tagline_en),
		in_app: draft.in_app,
		visible: draft.visible,
	};
}

// The topping form ------------------------------------------------------------------------------------------------

export interface ToppingDraft {
	readonly id: string;
	readonly name: string;
	readonly name_en: string;
	readonly price: string;
	readonly active: boolean;
}

export interface ToppingsDraft {
	readonly id: string;
	readonly brand_id: string;
	readonly name: string;
	readonly name_en: string;
	readonly min_select: number;
	readonly max_select: number;
	readonly options: readonly ToppingDraft[];
	readonly item_ids: readonly string[];
}

export interface ToppingsEdit {
	readonly base: EditorToppingGroup | null;
	readonly draft: ToppingsDraft;
}

export function toppingsDraft(group: EditorToppingGroup): ToppingsDraft {
	return {
		id: group.id,
		brand_id: group.brand_id,
		name: group.name,
		name_en: group.name_en ?? "",
		min_select: group.min_select,
		max_select: group.max_select,
		options: group.options.map((option) => ({
			id: option.id,
			name: option.name,
			name_en: option.name_en ?? "",
			price: priceText(option.price),
			active: option.active,
		})),
		item_ids: group.item_ids,
	};
}

/** A new topping group: none to choose, two a cup at most, no item yet; saved with version 0. */
export function blankToppingsDraft(
	brand: string,
	newId: () => string = () => crypto.randomUUID(),
): ToppingsDraft {
	return {
		id: newId(),
		brand_id: brand,
		name: "",
		name_en: "",
		min_select: 0,
		max_select: 2,
		options: [],
		item_ids: [],
	};
}

/** A typed topping price: empty is 0 (a free topping), anything else must be a whole amount. */
export function typedToppingPrice(text: string): number {
	return parseAmount(text) ?? Number.NaN;
}

export function toppingsRequestOf(draft: ToppingsDraft): ToppingsRequest {
	return {
		id: draft.id,
		brand_id: draft.brand_id,
		name: cleanText(draft.name) ?? "",
		name_en: cleanText(draft.name_en),
		min_select: draft.min_select,
		max_select: draft.max_select,
		options: draft.options.map((option) => ({
			id: option.id,
			name: cleanText(option.name) ?? "",
			name_en: cleanText(option.name_en),
			price: typedToppingPrice(option.price),
			active: option.active,
		})),
		item_ids: [...draft.item_ids].sort(),
	};
}

// Differences and the merge after a conflict -----------------------------------------------------------------------

const same = (a: unknown, b: unknown) =>
	JSON.stringify(a) === JSON.stringify(b);

/** Whether a form says something else than what was read (compared as the requests they make). */
export function itemChanged(
	draft: ItemDraft,
	base: EditorItem | null,
): boolean {
	return (
		base === null || !same(itemRequestOf(draft), itemRequestOf(itemDraft(base)))
	);
}

export function groupChanged(
	draft: GroupDraft,
	base: EditorGroup | null,
): boolean {
	return (
		base === null ||
		!same(groupRequestOf(draft), groupRequestOf(groupDraft(base)))
	);
}

export function toppingsChanged(
	draft: ToppingsDraft,
	base: EditorToppingGroup | null,
): boolean {
	return (
		base === null ||
		!same(toppingsRequestOf(draft), toppingsRequestOf(toppingsDraft(base)))
	);
}

/**
 * The form after a version conflict: each field the manager changed (against what they read) keeps what they typed;
 * every other field takes what is there now. The result is based on what is there now, so the next "Lưu" names its
 * version.
 */
function merged<D extends object>(
	mine: D,
	base: D,
	theirs: D,
	request: (draft: D) => object,
): D {
	const typed = request(mine) as Record<string, unknown>;
	const read = request(base) as Record<string, unknown>;
	const typedOwn = mine as unknown as Record<string, unknown>;
	const out: Record<string, unknown> = {
		...(theirs as unknown as Record<string, unknown>),
	};
	for (const key of Object.keys(typedOwn)) {
		if (!same(typed[key], read[key])) out[key] = typedOwn[key];
	}
	return out as unknown as D;
}

export function mergeItem(
	mine: ItemDraft,
	base: EditorItem,
	theirs: EditorItem,
): ItemDraft {
	return merged(mine, itemDraft(base), itemDraft(theirs), itemRequestOf);
}

export function mergeGroup(
	mine: GroupDraft,
	base: EditorGroup,
	theirs: EditorGroup,
): GroupDraft {
	return merged(mine, groupDraft(base), groupDraft(theirs), groupRequestOf);
}

export function mergeToppings(
	mine: ToppingsDraft,
	base: EditorToppingGroup,
	theirs: EditorToppingGroup,
): ToppingsDraft {
	return merged(
		mine,
		toppingsDraft(base),
		toppingsDraft(theirs),
		toppingsRequestOf,
	);
}

// The rules' words ------------------------------------------------------------------------------------------------

/** The first rule each field breaks. */
export function problemsByField(
	problems: readonly FieldProblem[],
): ReadonlyMap<string, FieldRule> {
	const map = new Map<string, FieldRule>();
	for (const problem of problems)
		if (!map.has(problem.field)) map.set(problem.field, problem.rule);
	return map;
}

/** The longest text a field takes (for "Dài quá: tối đa … ký tự"). */
export function maxOf(
	field: string,
	form: "item" | "group" | "toppings",
): number {
	const last = field.split(".").pop() ?? field;
	if (form === "item") {
		if (last === "label" || last === "label_en") return MENU_LIMITS.sizeLabel;
		if (last === "description" || last === "description_en")
			return MENU_LIMITS.description;
		return MENU_LIMITS.itemName;
	}
	if (form === "group") {
		if (last.startsWith("subtitle")) return MENU_LIMITS.subtitle;
		if (last.startsWith("tagline")) return MENU_LIMITS.tagline;
		return MENU_LIMITS.groupName;
	}
	return MENU_LIMITS.toppingName;
}

/** The catalogue key of a broken rule's words; a topping's price has its own bounds. */
export function ruleKey(field: string, rule: FieldRule): string {
	if (rule === "price" && field.startsWith("options."))
		return "menuEdit.rule.toppingPrice";
	return `menuEdit.rule.${rule}`;
}
