import type { MenuImportCounts, MenuImportPreview } from "../source";

// What the one-time import would take from a store's POS catalogue, counted in the browser from the catalogue tables
// an owner reads under RLS (items, store_items, item_option_groups, item_option_group_options). The rules are those of
// app.native_import_size_rows (migration menu_import_without_temp_table): an active item that is not a modifier, is
// not switched off at the store, is priced at a whole number of dong between 1 and 100,000,000 (the store's price,
// else the item's) and is not an option of an active POS option group becomes a size; its base name (else its name)
// within its item type makes an item, each item type a category. The page shows the count before the import and
// refuses to import from a catalogue with nothing to take, since that would use up the one import.

export const IMPORT_PRICE_MIN = 1;
export const IMPORT_PRICE_MAX = 100_000_000;

export interface PosCatalogueItem {
	readonly externalId: string;
	readonly name: string;
	readonly baseName: string | null;
	readonly sizeLabel: string | null;
	readonly itemTypeExternalId: string | null;
	/** only the demo's import uses it, for the alcohol guess */
	readonly itemTypeName?: string | null;
	readonly listPrice: number | null;
	readonly isModifier: boolean;
	readonly active: boolean;
}

export interface StoreItemPrice {
	readonly itemExternalId: string;
	readonly listPrice: number | null;
	readonly active: boolean;
}

export interface PosOptionGroupMembership {
	readonly groupExternalId: string;
	readonly itemExternalId: string;
}

export interface ImportSizeRow {
	readonly externalId: string;
	readonly typeSource: string;
	readonly baseName: string;
	readonly sizeLabel: string | null;
	readonly typeName: string | null;
	readonly price: number;
}

/** Postgres's btrim(text): spaces only, not other whitespace. */
function trimSpaces(text: string): string {
	return text.replace(/^ +| +$/g, "");
}

function emptyToNull(text: string | null): string | null {
	if (text === null) return null;
	const trimmed = trimSpaces(text);
	return trimmed === "" ? null : trimmed;
}

/** app.native_price_valid between the import's bounds. */
export function importPriceValid(price: number | null): price is number {
	return (
		price !== null &&
		Number.isInteger(price) &&
		price >= IMPORT_PRICE_MIN &&
		price <= IMPORT_PRICE_MAX
	);
}

/** The POS items that are options of an active POS option group: they become options, never sizes. */
export function optionItemIdsOf(
	activeGroupIds: ReadonlySet<string>,
	memberships: readonly PosOptionGroupMembership[],
): Set<string> {
	return new Set(
		memberships
			.filter((row) => activeGroupIds.has(row.groupExternalId))
			.map((row) => row.itemExternalId),
	);
}

/** The rows app.native_import_size_rows answers for the store. */
export function importSizeRows(
	items: readonly PosCatalogueItem[],
	storePrices: readonly StoreItemPrice[],
	optionItemIds: ReadonlySet<string>,
): ImportSizeRow[] {
	const atStore = new Map(storePrices.map((row) => [row.itemExternalId, row]));
	const rows: ImportSizeRow[] = [];
	for (const item of items) {
		if (!item.active || item.isModifier) continue;
		if (optionItemIds.has(item.externalId)) continue;
		const store = atStore.get(item.externalId);
		if (store !== undefined && !store.active) continue;
		const price = store?.listPrice ?? item.listPrice;
		if (!importPriceValid(price)) continue;
		rows.push({
			externalId: item.externalId,
			typeSource: item.itemTypeExternalId ?? "",
			baseName: emptyToNull(item.baseName) ?? item.name,
			sizeLabel: emptyToNull(item.sizeLabel),
			typeName: item.itemTypeName ?? null,
			price,
		});
	}
	return rows;
}

function itemKey(row: ImportSizeRow): string {
	return `${row.typeSource}\u0000${row.baseName}`;
}

function sizeKey(row: ImportSizeRow): string {
	return `${itemKey(row)}\u0000${(row.sizeLabel ?? "").toLowerCase()}`;
}

/** Categories, items and sizes the import would make from these rows. */
export function menuImportPreviewOf(
	rows: readonly ImportSizeRow[],
): MenuImportPreview {
	return {
		categories: new Set(rows.map((row) => row.typeSource)).size,
		items: new Set(rows.map(itemKey)).size,
		sizes: new Set(rows.map(sizeKey)).size,
	};
}

// app.native_restricted_guess: a name or item type that looks like alcohol or beer.
const RESTRICTED =
	/(^|[^\p{L}\p{N}_])(bia|beer|rượu|ruou|wine|vang đỏ|vang trắng|whisky|whiskey|vodka|soju|sake|cocktail|champagne|tequila|cider|gin|rum|brandy|cognac|alcohol|đồ uống có cồn)(?![\p{L}\p{N}_])/iu;

export function looksRestricted(
	name: string,
	typeName: string | null,
): boolean {
	return RESTRICTED.test(`${name} ${typeName ?? ""}`.toLowerCase());
}

export interface PosOptionGroup {
	readonly externalId: string;
	readonly name: string;
	readonly active: boolean;
	readonly optionItemExternalIds: readonly string[];
	readonly appliesToItemExternalIds: readonly string[];
}

/**
 * The counts the import would answer for a catalogue, for the demo, which has no database: the preview's three, the
 * items it would hide, and the active option groups that target an imported size with their distinct option names.
 */
export function menuImportCountsOf(
	items: readonly PosCatalogueItem[],
	groups: readonly PosOptionGroup[],
): MenuImportCounts {
	const activeGroups = groups.filter(
		(group) => group.active && trimSpaces(group.name) !== "",
	);
	const optionIds = optionItemIdsOf(
		new Set(activeGroups.map((group) => group.externalId)),
		activeGroups.flatMap((group) =>
			group.optionItemExternalIds.map((itemExternalId) => ({
				groupExternalId: group.externalId,
				itemExternalId,
			})),
		),
	);
	const rows = importSizeRows(items, [], optionIds);
	const preview = menuImportPreviewOf(rows);
	const restricted = new Set(
		rows
			.filter((row) => looksRestricted(row.baseName, row.typeName))
			.map(itemKey),
	).size;
	const sizeIds = new Set(rows.map((row) => row.externalId));
	const byId = new Map(items.map((item) => [item.externalId, item]));
	const targeting = activeGroups.filter((group) =>
		group.appliesToItemExternalIds.some((id) => sizeIds.has(id)),
	);
	const options = targeting.reduce((total, group) => {
		const names = new Set(
			group.optionItemExternalIds
				.map((id) => trimSpaces(byId.get(id)?.name ?? "").toLowerCase())
				.filter((name) => name !== ""),
		);
		return total + names.size;
	}, 0);
	return {
		...preview,
		restricted,
		optionGroups: targeting.length,
		options,
	};
}
