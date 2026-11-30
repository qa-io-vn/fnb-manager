import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { fetchAllPages, fetchOnce } from "../../data/paginate";
import {
	type BrandEntry,
	type BrandMenuState,
	type BrandNameSaved,
	MENU_IMPORT_STORE_NOT_IN_BRAND,
	type MenuImportAnswer,
	type MenuImportPreview,
	SettingsWriteError,
} from "../source";
import {
	type AuditOf,
	nullableNumeric,
	onlyRow,
	type PostgrestFailure,
	writeErrorOf,
	writtenRows,
} from "../supabase-common";
import {
	importSizeRows,
	menuImportPreviewOf,
	optionItemIdsOf,
} from "./import-preview";
import { parseMenuImportAnswer } from "./menu-import";

// Cài đặt → Thương hiệu on the live database, with no new migration:
// - the brands: `brands` under brands_select_for_managers (owners and managers of the tenant), renamed through
//   brands_update_for_owners (an owner with every store; a manager's update matches no row and is refused);
// - the menu state: `menu_imports` and `menu_items` of the brand (owners, managers and viewers read them);
// - the preview: the store's POS catalogue (`items`, `store_items`, `item_option_groups`,
//   `item_option_group_options`), which every data member of the tenant reads;
// - the import: one call of import_menu_from_pos (owner-only; 42501 otherwise, 22023 for a store not of the brand).

export const MENU_IMPORT_FUNCTION = "import_menu_from_pos";

const brandRow = z.object({
	id: z.string(),
	brand_key: z.string(),
	display_name: z.string(),
	store_ids: z.array(z.string()),
	updated_at: z.string(),
	updated_by: z.string().nullable(),
});

export const BRAND_SELECT =
	"id,brand_key,display_name,store_ids,updated_at,updated_by";

const brandNameRow = z.object({
	id: z.string(),
	display_name: z.string(),
	updated_at: z.string(),
	updated_by: z.string().nullable(),
});

const importRow = z.object({
	brand_id: z.string(),
	store_id: z.string(),
	imported_at: z.string(),
});

const menuItemRow = z.object({ brand_id: z.string() });

const storeAccountRow = z.object({ pos_account_id: z.string() });

const posItemRow = z.object({
	external_id: z.string(),
	name: z.string(),
	base_name: z.string().nullable(),
	size_label: z.string().nullable(),
	item_type_external_id: z.string().nullable(),
	list_price: nullableNumeric,
	is_modifier: z.boolean(),
	active: z.boolean(),
});

const storePriceRow = z.object({
	item_external_id: z.string(),
	list_price: nullableNumeric,
	active: z.boolean(),
});

const optionGroupRow = z.object({ external_id: z.string() });

const optionRow = z.object({
	group_external_id: z.string(),
	item_external_id: z.string(),
});

/** brand-2 before brand-10: the number after the key's dash, then the key. */
export function byBrandKey(
	left: { readonly brandKey: string },
	right: { readonly brandKey: string },
): number {
	const number = (key: string) => Number(/-(\d+)$/.exec(key)?.[1] ?? "0");
	return (
		number(left.brandKey) - number(right.brandKey) ||
		left.brandKey.localeCompare(right.brandKey)
	);
}

export async function readBrands(
	client: SupabaseClient,
	tenantId: string,
	auditsFor: (tenantId: string) => Promise<AuditOf>,
): Promise<BrandEntry[]> {
	const [brands, imports, auditOf] = await Promise.all([
		fetchAllPages(brandRow, (from, to) =>
			client
				.from("brands")
				.select(BRAND_SELECT)
				.eq("tenant_id", tenantId)
				.order("brand_key")
				.order("id")
				.range(from, to),
		),
		fetchAllPages(importRow, (from, to) =>
			client
				.from("menu_imports")
				.select("brand_id,store_id,imported_at")
				.eq("tenant_id", tenantId)
				.order("brand_id")
				.range(from, to),
		),
		auditsFor(tenantId),
	]);
	const importOf = new Map(imports.map((row) => [row.brand_id, row]));
	const menus = await Promise.all(
		brands.map(async (brand): Promise<BrandMenuState> => {
			const imported = importOf.get(brand.id);
			if (imported !== undefined) {
				return {
					kind: "imported",
					storeId: imported.store_id,
					importedAt: imported.imported_at,
				};
			}
			const items = await fetchOnce(
				menuItemRow,
				client
					.from("menu_items")
					.select("brand_id")
					.eq("tenant_id", tenantId)
					.eq("brand_id", brand.id)
					.limit(1),
			);
			return items.length > 0 ? { kind: "hasItems" } : { kind: "empty" };
		}),
	);
	return brands
		.map(
			(brand, index): BrandEntry => ({
				brandId: brand.id,
				brandKey: brand.brand_key,
				displayName: brand.display_name,
				storeIds: brand.store_ids,
				menu: menus[index] ?? { kind: "hasItems" },
				audit: auditOf(brand.updated_at, brand.updated_by),
			}),
		)
		.sort(byBrandKey);
}

export async function saveBrandName(
	client: SupabaseClient,
	tenantId: string,
	brandId: string,
	displayName: string,
	auditsFor: (tenantId: string) => Promise<AuditOf>,
): Promise<BrandNameSaved> {
	const row = onlyRow(
		await writtenRows(
			brandNameRow,
			client
				.from("brands")
				.update({ display_name: displayName })
				.eq("tenant_id", tenantId)
				.eq("id", brandId)
				.select("id,display_name,updated_at,updated_by"),
		),
	);
	const auditOf = await auditsFor(tenantId);
	return {
		brandId: row.id,
		displayName: row.display_name,
		audit: auditOf(row.updated_at, row.updated_by),
	};
}

export async function readMenuImportPreview(
	client: SupabaseClient,
	tenantId: string,
	storeId: string,
): Promise<MenuImportPreview> {
	const [store] = await fetchOnce(
		storeAccountRow,
		client
			.from("stores")
			.select("pos_account_id")
			.eq("tenant_id", tenantId)
			.eq("id", storeId),
	);
	if (store === undefined) throw new Error("the store is not visible");
	const account = store.pos_account_id;
	const [items, prices, groups, options] = await Promise.all([
		fetchAllPages(posItemRow, (from, to) =>
			client
				.from("items")
				.select(
					"external_id,name,base_name,size_label,item_type_external_id,list_price,is_modifier,active",
				)
				.eq("tenant_id", tenantId)
				.eq("pos_account_id", account)
				.eq("active", true)
				.eq("is_modifier", false)
				.order("external_id")
				.range(from, to),
		),
		fetchAllPages(storePriceRow, (from, to) =>
			client
				.from("store_items")
				.select("item_external_id,list_price,active")
				.eq("tenant_id", tenantId)
				.eq("store_id", storeId)
				.order("item_external_id")
				.range(from, to),
		),
		fetchAllPages(optionGroupRow, (from, to) =>
			client
				.from("item_option_groups")
				.select("external_id")
				.eq("tenant_id", tenantId)
				.eq("pos_account_id", account)
				.eq("active", true)
				.order("external_id")
				.range(from, to),
		),
		fetchAllPages(optionRow, (from, to) =>
			client
				.from("item_option_group_options")
				.select("group_external_id,item_external_id")
				.eq("tenant_id", tenantId)
				.eq("pos_account_id", account)
				.order("group_external_id")
				.order("item_external_id")
				.range(from, to),
		),
	]);
	const optionIds = optionItemIdsOf(
		new Set(groups.map((group) => group.external_id)),
		options.map((row) => ({
			groupExternalId: row.group_external_id,
			itemExternalId: row.item_external_id,
		})),
	);
	return menuImportPreviewOf(
		importSizeRows(
			items.map((item) => ({
				externalId: item.external_id,
				name: item.name,
				baseName: item.base_name,
				sizeLabel: item.size_label,
				itemTypeExternalId: item.item_type_external_id,
				listPrice: item.list_price,
				isModifier: item.is_modifier,
				active: item.active,
			})),
			prices.map((row) => ({
				itemExternalId: row.item_external_id,
				listPrice: row.list_price,
				active: row.active,
			})),
			optionIds,
		),
	);
}

/**
 * A refused call by its SQLSTATE, as the counter reads it: 42501 (not an owner with every store of the brand) and
 * 22023 (a store not of the brand, named) are refusals for good; no answer is no network; anything else, a PostgREST
 * error about the session included, is a failure the owner may try again, never the final "only the owner" refusal.
 */
export function importErrorOf(error: PostgrestFailure): SettingsWriteError {
	if (error.code === "42501") return new SettingsWriteError("forbidden");
	if (error.code === "22023") {
		return new SettingsWriteError("invalid", MENU_IMPORT_STORE_NOT_IN_BRAND);
	}
	const read = writeErrorOf(error);
	return read.code === "network" ? read : new SettingsWriteError("invalid");
}

export async function callMenuImport(
	client: SupabaseClient,
	brandId: string,
	storeId: string,
): Promise<MenuImportAnswer> {
	let result: { data: unknown; error: PostgrestFailure | null };
	try {
		result = await client.rpc(MENU_IMPORT_FUNCTION, {
			p_brand: brandId,
			p_store: storeId,
		});
	} catch {
		throw new SettingsWriteError("network");
	}
	if (result.error !== null) throw importErrorOf(result.error);
	return parseMenuImportAnswer(result.data);
}
