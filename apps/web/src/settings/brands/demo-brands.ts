import { MENU } from "@fnb/connector-mock";
import type { DemoSettingsStore } from "@fnb/demo-analytics";
import { demoAuditOf, demoRowId, markDemoSaved } from "../demo-writes";
import {
	type BrandEntry,
	type BrandMenuState,
	type BrandNameSaved,
	MENU_IMPORT_STORE_NOT_IN_BRAND,
	type MenuImportAnswer,
	type MenuImportCounts,
	type MenuImportPreview,
	SettingsWriteError,
} from "../source";
import { BRAND_NAME_CONSTRAINT, readBrandName } from "./brand-name";
import {
	importSizeRows,
	menuImportCountsOf,
	menuImportPreviewOf,
	optionItemIdsOf,
	type PosCatalogueItem,
	type PosOptionGroup,
} from "./import-preview";

// Cài đặt → Thương hiệu in the demo, with no network: one synthetic brand (brand-1, "Thương hiệu mẫu") covering every
// demo store, whose menu is empty and was never imported, so the owner's whole flow can be tried. The name and the
// import are kept for the session, like every demo change; the import counts the demo catalogue the way the database
// would, and a second import is refused as already imported.

export const DEMO_BRAND_ID = "demo-brand-1";
export const DEMO_BRAND_KEY = "brand-1";
export const DEMO_BRAND_NAME = "Thương hiệu mẫu";

interface DemoBrand {
	readonly brandId: string;
	readonly brandKey: string;
	displayName: string;
	readonly storeIds: readonly string[];
	imported: {
		readonly storeId: string;
		readonly importedAt: string;
		readonly counts: MenuImportCounts;
	} | null;
}

const brandsByStore = new WeakMap<DemoSettingsStore, Map<string, DemoBrand>>();

function demoBrands(store: DemoSettingsStore): Map<string, DemoBrand> {
	const known = brandsByStore.get(store);
	if (known !== undefined) return known;
	const seeded = new Map<string, DemoBrand>([
		[
			DEMO_BRAND_ID,
			{
				brandId: DEMO_BRAND_ID,
				brandKey: DEMO_BRAND_KEY,
				displayName: DEMO_BRAND_NAME,
				storeIds: store.storeProfiles().map((profile) => profile.storeId),
				imported: null,
			},
		],
	]);
	brandsByStore.set(store, seeded);
	return seeded;
}

function nameKey(brandId: string): string {
	return demoRowId("brand", brandId);
}

function menuOf(brand: DemoBrand): BrandMenuState {
	return brand.imported === null
		? { kind: "empty" }
		: {
				kind: "imported",
				storeId: brand.imported.storeId,
				importedAt: brand.imported.importedAt,
			};
}

function brandOf(store: DemoSettingsStore, brandId: string): DemoBrand {
	const brand = demoBrands(store).get(brandId);
	if (brand === undefined) throw new SettingsWriteError("forbidden");
	return brand;
}

function catalogueItems(): PosCatalogueItem[] {
	return MENU.catalog.items.map((item) => ({
		externalId: item.externalId,
		name: item.name,
		baseName: item.baseName,
		sizeLabel: item.sizeLabel ?? null,
		itemTypeExternalId: item.itemTypeExternalId ?? null,
		itemTypeName: item.itemTypeName ?? null,
		listPrice: item.listPrice,
		isModifier: item.isModifier,
		active: item.active,
	}));
}

function catalogueGroups(): PosOptionGroup[] {
	return (MENU.catalog.optionGroups ?? []).map((group) => ({
		externalId: group.externalId,
		name: group.name,
		active: group.active,
		optionItemExternalIds: group.optionItemExternalIds,
		appliesToItemExternalIds: group.appliesToItemExternalIds,
	}));
}

export function listDemoBrands(store: DemoSettingsStore): BrandEntry[] {
	return [...demoBrands(store).values()].map((brand) => ({
		brandId: brand.brandId,
		brandKey: brand.brandKey,
		displayName: brand.displayName,
		storeIds: brand.storeIds,
		menu: menuOf(brand),
		audit: demoAuditOf(store, nameKey(brand.brandId)),
	}));
}

export function saveDemoBrandName(
	store: DemoSettingsStore,
	brandId: string,
	displayName: string,
): BrandNameSaved {
	const brand = brandOf(store, brandId);
	const reading = readBrandName(displayName);
	if (reading.issue !== null || reading.value !== displayName) {
		throw new SettingsWriteError("invalid", BRAND_NAME_CONSTRAINT);
	}
	if (brand.displayName !== displayName) {
		brand.displayName = displayName;
		markDemoSaved(store, [nameKey(brandId)]);
	}
	return {
		brandId,
		displayName: brand.displayName,
		audit: demoAuditOf(store, nameKey(brandId)),
	};
}

export function demoMenuImportPreview(
	store: DemoSettingsStore,
	storeId: string,
): MenuImportPreview {
	if (store.storeProfile(storeId) === null) {
		throw new SettingsWriteError("forbidden");
	}
	const groups = catalogueGroups().filter((group) => group.active);
	const optionIds = optionItemIdsOf(
		new Set(groups.map((group) => group.externalId)),
		groups.flatMap((group) =>
			group.optionItemExternalIds.map((itemExternalId) => ({
				groupExternalId: group.externalId,
				itemExternalId,
			})),
		),
	);
	return menuImportPreviewOf(importSizeRows(catalogueItems(), [], optionIds));
}

export function importDemoBrandMenu(
	store: DemoSettingsStore,
	brandId: string,
	storeId: string,
	now: Date = new Date(),
): MenuImportAnswer {
	const brand = brandOf(store, brandId);
	if (!brand.storeIds.includes(storeId)) {
		throw new SettingsWriteError("invalid", MENU_IMPORT_STORE_NOT_IN_BRAND);
	}
	if (brand.imported !== null) {
		return { state: "refused", refusal: "already_imported" };
	}
	const counts = menuImportCountsOf(catalogueItems(), catalogueGroups());
	brand.imported = { storeId, importedAt: now.toISOString(), counts };
	return { state: "imported", counts };
}
