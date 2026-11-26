/**
 * The web dashboard's view of online ordering (ADR-058, phases 1 to 4): the curated online menu of a brand, the
 * per-store ordering settings, closures and availability, the catalogue refresh, and the store's tables with their QR
 * links. Prices are never written here: they come from the POS catalogue.
 */

export const ORDER_TYPES = ["table", "takeaway", "delivery"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

/** The order types the page offers today: delivery is built later (phase 12). */
export const OFFERED_ORDER_TYPES = ["table", "takeaway"] as const;

export interface OrderingBrand {
	readonly id: string;
	readonly brandKey: string;
	readonly name: string;
	readonly storeIds: readonly string[];
}

export interface PosItem {
	readonly posAccountId: string;
	readonly externalId: string;
	readonly name: string;
	readonly baseName: string | null;
	readonly sizeLabel: string | null;
	readonly listPrice: number | null;
	readonly takeawayPrice: number | null;
	readonly active: boolean;
	readonly isModifier: boolean;
}

export interface MenuSection {
	readonly id: string;
	readonly brandId: string;
	readonly name: string;
	readonly sortOrder: number;
	readonly visible: boolean;
	readonly sourceItemTypeExternalId: string | null;
}

export interface MenuItem {
	readonly id: string;
	readonly brandId: string;
	readonly posAccountId: string;
	readonly itemExternalId: string;
	readonly sectionId: string | null;
	readonly visible: boolean;
	readonly displayName: string | null;
	readonly description: string | null;
	readonly photoPath: string | null;
	readonly sortOrder: number;
	readonly variantGroup: string | null;
	readonly orderTypes: readonly OrderType[];
	readonly restricted: boolean;
	readonly pos: PosItem | null;
}

export interface OnlineMenu {
	readonly sections: readonly MenuSection[];
	readonly items: readonly MenuItem[];
}

export interface SectionChange {
	readonly name: string;
	readonly sortOrder: number;
	readonly visible: boolean;
}

export interface ItemChange {
	readonly sectionId: string | null;
	readonly visible: boolean;
	readonly displayName: string | null;
	readonly description: string | null;
	readonly sortOrder: number;
	readonly variantGroup: string | null;
	readonly orderTypes: readonly OrderType[];
	readonly restricted: boolean;
}

export interface SeedResult {
	readonly sectionsCreated: number;
	readonly itemsCreated: number;
	readonly itemsRestricted: number;
	readonly menuVersion: number;
}

/** The columns of ordering_store_settings an owner or manager writes from this page. */
export interface StoreSettingsChange {
	readonly enabled: boolean;
	readonly orderTypes: readonly OrderType[];
	readonly acceptTimeoutMinutes: number;
	readonly prepMinutes: number;
	readonly lastOrderMinutes: number;
	readonly maxOrderAmount: number;
	readonly maxWaitingOrders: number;
	readonly staffPresenceRequired: boolean;
}

export interface StoreSettings extends StoreSettingsChange {
	readonly storeId: string;
	/** false while the store has no settings row yet: the first save inserts it */
	readonly exists: boolean;
	readonly pausedUntil: string | null;
	readonly pausedReason: string | null;
}

export interface PauseResult {
	readonly pausedUntil: string | null;
}

export interface Closure {
	readonly id: string;
	readonly storeId: string;
	readonly startsOn: string;
	readonly endsOn: string;
	readonly reason: string;
}

export interface ClosureChange {
	readonly startsOn: string;
	readonly endsOn: string;
	readonly reason: string;
}

export interface StoreItemAvailability {
	readonly id: string;
	readonly storeId: string;
	readonly posAccountId: string;
	readonly itemExternalId: string;
	readonly offered: boolean;
	readonly soldOutUntil: string | null;
	readonly priceCheckSince: string | null;
}

export interface OfferedChange {
	readonly storeId: string;
	readonly posAccountId: string;
	readonly itemExternalId: string;
	readonly offered: boolean;
	/** the availability row when the store already has one, null to insert it */
	readonly existingId: string | null;
}

export const REFRESH_REFUSALS = ["daily_limit", "not_scheduled"] as const;
export type RefreshRefusal = (typeof REFRESH_REFUSALS)[number] | "other";

export interface RefreshResult {
	readonly state: "requested" | "refused";
	readonly refusal: RefreshRefusal | null;
	readonly requestsToday: number | null;
	readonly retryAfter: string | null;
}

export interface StoreTable {
	readonly id: string;
	readonly storeId: string;
	readonly label: string;
	readonly area: string | null;
	readonly sortOrder: number;
	readonly active: boolean;
	readonly qrVersion: number;
	readonly qrIssuedAt: string | null;
}

export interface TableChange {
	readonly label: string;
	readonly area: string | null;
	readonly sortOrder: number;
	readonly active: boolean;
}

export const QR_LINK_MISSING = ["customer_mini_app", "store_code"] as const;
export type QrLinkMissing = (typeof QR_LINK_MISSING)[number];

export interface TableQrLink {
	readonly id: string;
	readonly label: string;
	readonly area: string | null;
	readonly sortOrder: number;
	readonly qrVersion: number;
	readonly token: string;
	readonly link: string | null;
}

export interface TableQrLinks {
	readonly storeCode: string | null;
	readonly miniAppId: string | null;
	readonly missing: QrLinkMissing | null;
	readonly tables: readonly TableQrLink[];
}

export interface RotatedQr {
	readonly id: string;
	readonly qrVersion: number;
	readonly token: string;
	readonly link: string | null;
}

/** A photo resized in the browser: the main image and its thumbnail, in one format. */
export interface ResizedPhoto {
	readonly extension: "webp" | "jpg";
	readonly contentType: "image/webp" | "image/jpeg";
	readonly main: Blob;
	readonly thumb: Blob;
}

export interface OrderingSource {
	readonly kind: "supabase";
	brands(tenantId: string): Promise<OrderingBrand[]>;
	menu(tenantId: string, brandId: string): Promise<OnlineMenu>;
	seedMenu(brandId: string): Promise<SeedResult>;
	addSection(
		tenantId: string,
		brandId: string,
		change: SectionChange,
	): Promise<void>;
	updateSection(sectionId: string, change: SectionChange): Promise<void>;
	deleteSection(sectionId: string): Promise<void>;
	updateItem(itemId: string, change: ItemChange): Promise<void>;
	uploadPhoto(
		tenantId: string,
		brandId: string,
		itemId: string,
		photo: ResizedPhoto,
	): Promise<string>;
	removePhoto(itemId: string): Promise<void>;
	photoUrl(path: string): string;
	storeSettings(storeId: string): Promise<StoreSettings>;
	saveStoreSettings(
		tenantId: string,
		storeId: string,
		change: StoreSettingsChange,
		exists: boolean,
	): Promise<void>;
	setPause(
		storeId: string,
		minutes: number,
		reason: string | null,
	): Promise<PauseResult>;
	closures(storeId: string): Promise<Closure[]>;
	addClosure(
		tenantId: string,
		storeId: string,
		change: ClosureChange,
	): Promise<void>;
	deleteClosure(closureId: string): Promise<void>;
	storeItems(storeId: string): Promise<StoreItemAvailability[]>;
	setOffered(tenantId: string, change: OfferedChange): Promise<void>;
	requestCatalogueRefresh(posAccountId: string): Promise<RefreshResult>;
	tables(storeId: string): Promise<StoreTable[]>;
	addTable(
		tenantId: string,
		storeId: string,
		change: TableChange,
	): Promise<void>;
	updateTable(tableId: string, change: TableChange): Promise<void>;
	tableQrLinks(storeId: string): Promise<TableQrLinks>;
	rotateTableQr(tableId: string): Promise<RotatedQr>;
}
