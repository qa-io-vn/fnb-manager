import type { SupabaseClient } from "@supabase/supabase-js";
import { RpcError, rpc } from "../lib/rpc";

/** counter_menu: every item on sale at the store with its sizes, its sold-out state and its option groups. */
export interface CounterMenuItem {
	readonly id: string;
	readonly brand_id: string;
	readonly category: string;
	readonly name: string;
	readonly order_types: readonly string[];
	readonly available: boolean;
	readonly sold_out_until: string | null;
	readonly sizes: readonly {
		readonly id: string;
		readonly label: string | null;
		readonly price: number;
		readonly is_default: boolean;
	}[];
	readonly option_group_ids: readonly string[];
	/** whether a unit of it earns a stamp when an order of a member completes (migration counter_menu_stamp_flag) */
	readonly counts_for_stamps: boolean;
}

/** A brand's stamp card as counter_menu answers it: on or off, and how many stamps make a reward. */
export interface StampCardSetting {
	readonly brand_id: string;
	readonly enabled: boolean;
	readonly stamps_per_reward: number;
}

export interface OptionGroup {
	readonly id: string;
	readonly name: string;
	readonly min_select: number;
	readonly max_select: number;
	readonly options: readonly {
		readonly id: string;
		readonly name: string;
		readonly price_delta: number;
		readonly is_default: boolean;
	}[];
}

export interface CounterMenu {
	readonly store_id: string;
	readonly business_date: string;
	readonly day_ends_at: string;
	readonly ordering: {
		readonly accepting: boolean;
		readonly reason: string | null;
		readonly paused_until?: string | null;
	};
	readonly items: readonly CounterMenuItem[];
	readonly option_groups: readonly OptionGroup[];
	/** the stamp card of each brand covering the store */
	readonly stamp_cards: readonly StampCardSetting[];
}

export const counterMenu = (client: SupabaseClient, store: string) =>
	rpc<CounterMenu>(client, "counter_menu", { p_store: store });

export const setSoldOut = (
	client: SupabaseClient,
	store: string,
	item: string,
	soldOut: boolean,
) =>
	rpc<{ item_id: string; sold_out: boolean; sold_out_until: string | null }>(
		client,
		"counter_set_sold_out",
		{
			p_store: store,
			p_item: item,
			p_sold_out: soldOut,
			p_until: null,
		},
	);

export const setPause = (
	client: SupabaseClient,
	store: string,
	minutes: number,
	reason: string | null,
) =>
	rpc<{ paused_until: string | null; paused_reason: string | null }>(
		client,
		"counter_set_pause",
		{
			p_store: store,
			p_minutes: minutes,
			p_reason: reason,
		},
	);

/**
 * Where an item stands on the Món tab (the design's "Hết hôm nay" / "Bán lại"): on sale; sold out for the rest of the
 * business day (counter_set_sold_out's default, so it is on sale again when the next day starts); sold out until any
 * other time set elsewhere (the server takes any time within 7 days, earlier or later than the day's end); or not
 * offered at the store at all (no time to come back), which the counter cannot switch back on.
 */
export type SoldOutState = "available" | "today" | "until" | "not_offered";

/**
 * How far a sold-out time may sit from the day's end and still be "the rest of today": counter_set_sold_out writes the
 * same instant counter_menu answers as day_ends_at (app.store_business_day_end), so only a rounding of the fraction of a
 * second is allowed for.
 */
export const DAY_END_TOLERANCE_MS = 1000;

export function soldOutState(
	item: Pick<CounterMenuItem, "available" | "sold_out_until">,
	dayEndsAt: string,
): SoldOutState {
	if (item.available) return "available";
	if (item.sold_out_until === null) return "not_offered";
	const until = Date.parse(item.sold_out_until);
	const dayEnd = Date.parse(dayEndsAt);
	// an unreadable time is shown as it is ("until"), never as today
	if (Number.isNaN(until) || Number.isNaN(dayEnd)) return "until";
	// only the day's end itself is "Hết hôm nay · sáng mai tự bán lại": an earlier time (14:00 today) is back on sale
	// before tomorrow morning and a later one after it, so either is shown as its time ("Tạm hết đến 14:00")
	return Math.abs(until - dayEnd) < DAY_END_TOLERANCE_MS ? "today" : "until";
}

/** The items grouped by category, in the order the menu answered them. */
export function byCategory(
	items: readonly CounterMenuItem[],
): [string, CounterMenuItem[]][] {
	const groups = new Map<string, CounterMenuItem[]>();
	for (const item of items)
		groups.set(item.category, [...(groups.get(item.category) ?? []), item]);
	return [...groups.entries()];
}

/** A search over names without accents and case ("ca phe" finds "Cà phê"). */
export function folded(text: string): string {
	return text
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.replace(/đ/g, "d")
		.replace(/Đ/g, "D")
		.toLowerCase()
		.trim();
}

export function matches(item: CounterMenuItem, search: string): boolean {
	const query = folded(search);
	return (
		query === "" ||
		folded(item.name).includes(query) ||
		folded(item.category).includes(query)
	);
}

/** What the one-time import made, as import_menu_from_pos counts it (ADR-060). */
export interface MenuImportCounts {
	readonly categories: number;
	readonly items: number;
	readonly sizes: number;
	/** items kept hidden because they look like alcohol or beer */
	readonly restricted: number;
	readonly option_groups: number;
	readonly options: number;
}

/** The refusals the function answers as data (a database refusal comes as an RpcError instead: 42501, 22023). */
export type MenuImportRefusal = "already_imported" | "menu_not_empty";

export type MenuImportAnswer =
	| { readonly state: "imported"; readonly counts: MenuImportCounts }
	| { readonly state: "refused"; readonly refusal: MenuImportRefusal };

const COUNT_KEYS = [
	"categories",
	"items",
	"sizes",
	"restricted",
	"option_groups",
	"options",
] as const;

/**
 * The function's answer, checked: a count that is not a whole number of at least zero, a state or a refusal this app
 * does not know, or anything that is not an object is no answer (an RpcError, so the screen says it failed instead
 * of showing numbers that mean nothing).
 */
export function parseImportAnswer(value: unknown): MenuImportAnswer {
	const bad = () =>
		new RpcError("unknown", "the import answered nothing usable");
	if (typeof value !== "object" || value === null) throw bad();
	const answer = value as Record<string, unknown>;
	if (answer.state === "refused") {
		if (
			answer.refusal === "already_imported" ||
			answer.refusal === "menu_not_empty"
		)
			return { state: "refused", refusal: answer.refusal };
		throw bad();
	}
	if (answer.state !== "imported") throw bad();
	const counts = answer.counts;
	if (typeof counts !== "object" || counts === null) throw bad();
	const read = counts as Record<string, unknown>;
	const parsed: Record<string, number> = {};
	for (const key of COUNT_KEYS) {
		const count = read[key];
		if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
			throw bad();
		parsed[key] = count;
	}
	return { state: "imported", counts: parsed as unknown as MenuImportCounts };
}

/**
 * The owner's one-time import of a brand's menu from the POS catalogue of a store (ADR-060). One call; the server
 * decides who may and whether the menu is still empty.
 */
export async function importMenuFromPos(
	client: SupabaseClient,
	brand: string,
	store: string,
): Promise<MenuImportAnswer> {
	return parseImportAnswer(
		await rpc<unknown>(client, "import_menu_from_pos", {
			p_brand: brand,
			p_store: store,
		}),
	);
}

/**
 * The brand whose empty menu the import fills at this store: the one brand covering the store (counter_menu names each
 * brand covering it in stamp_cards) that has no item on the menu. Null when the menu has items, or when no brand or
 * more than one brand is without items: the choice is then not this screen's to make.
 */
export function brandToImport(menu: CounterMenu): string | null {
	if (menu.items.length > 0) return null;
	const brands = [...new Set(menu.stamp_cards.map((card) => card.brand_id))];
	return brands.length === 1 ? (brands[0] ?? null) : null;
}
