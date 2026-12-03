import type { PaymentKind } from "@fnb/core";
import type {
	EInvoiceStatus,
	IsoDate,
	PosFeatureStatus,
	ReportSettings,
	TranNoResetPeriod,
} from "@fnb/reports";
import type { Language } from "../i18n";
import type { StoreConnection } from "./connections/connections";
import type { OpeningHours } from "./validation";

export type TenantRole = "owner" | "manager" | "staff" | "viewer" | "publisher";

export type ItemTypeRole = "drink" | "topping" | "food" | "snack" | "other";

export const ITEM_TYPE_ROLES: readonly ItemTypeRole[] = [
	"drink",
	"topping",
	"food",
	"snack",
	"other",
];

export interface Membership {
	readonly role: TenantRole;
	readonly storeIds: readonly string[] | null;
}

export interface ItemTypeEntry {
	readonly posAccountId: string;
	readonly posAccountName: string;
	readonly itemTypeExternalId: string;
	readonly name: string;
	readonly role: ItemTypeRole | null;
	readonly audit: AuditEntry | null;
}

export interface RoleChange {
	readonly posAccountId: string;
	readonly itemTypeExternalId: string;
	readonly role: ItemTypeRole | null;
}

export type AuditAuthor =
	| { readonly kind: "you" }
	| { readonly kind: "member"; readonly role: TenantRole }
	| { readonly kind: "unknown" };

export interface AuditEntry {
	readonly changedAt: string;
	readonly author: AuditAuthor;
}

export interface MemberRoleRow {
	readonly userId: string;
	readonly role: TenantRole;
}

export function auditAuthorOf(
	updatedBy: string | null,
	currentUserId: string | null,
	members: readonly MemberRoleRow[],
): AuditAuthor {
	if (updatedBy === null) return { kind: "unknown" };
	if (updatedBy === currentUserId) return { kind: "you" };
	const member = members.find((row) => row.userId === updatedBy);
	return member === undefined
		? { kind: "unknown" }
		: { kind: "member", role: member.role };
}

export interface ReportSettingsState {
	readonly settings: ReportSettings;
	readonly hasRow: boolean;
	readonly audit: AuditEntry | null;
}

export interface CatchUpStatus {
	readonly inputsChangedAt: string | null;
	readonly pendingFrom: IsoDate | null;
	readonly pendingTo: IsoDate | null;
	readonly pendingDays: number;
	readonly canRefresh: boolean;
}

export const LEGAL_FORMS = [
	"household_business",
	"micro_enterprise",
	"small_enterprise",
	"enterprise",
	"unknown",
] as const;

export type LegalForm = (typeof LEGAL_FORMS)[number];

export const APP_LANGUAGES: readonly Language[] = ["vi", "en"];

export interface TenantProfile {
	readonly legalForm: LegalForm;
	readonly defaultLanguage: Language;
	readonly audit: AuditEntry | null;
}

export interface TenantProfileChange {
	readonly legalForm?: LegalForm;
	readonly defaultLanguage?: Language;
}

export interface StoreProfileFields {
	readonly code: string | null;
	readonly openingHours: OpeningHours | null;
	readonly seatCount: number | null;
	readonly openedOn: IsoDate | null;
	readonly eInvoiceStatus: EInvoiceStatus;
	readonly tranNoResetPeriod: TranNoResetPeriod;
	readonly memberCaptureStatus: PosFeatureStatus;
}

export interface StoreProfile extends StoreProfileFields {
	readonly storeId: string;
	readonly posAccountId: string;
	/** the name the app shows (app.store_name, ADR-081): the owner's display name when set, else the name on iPOS */
	readonly name: string;
	/** the name on iPOS (stores.name), written by the nightly sync; the name when absent */
	readonly posName?: string;
	/** the owner's display name (stores.display_name), null or absent when unset */
	readonly displayName?: string | null;
	readonly address: string | null;
	readonly timeZone: string;
	readonly businessDayStartMinutes: number;
	readonly audit: AuditEntry | null;
}

export type StoreProfileChange = Partial<StoreProfileFields>;

/** A store's names after owner_set_store_name (ADR-081): saved or unchanged, with the names it now has. */
export interface StoreNameSaved {
	readonly state: "saved" | "unchanged";
	readonly storeId: string;
	/** the shown name: the display name, else the iPOS name */
	readonly name: string;
	readonly posName: string;
	readonly displayName: string | null;
}

/**
 * What a store tells its customers in the Mini App (C08, ADR-076): the phone they may call (kept as E.164), the shop's
 * Wi-Fi and the seller's information. Read and written only through manager_store_info and manager_set_store_info, by
 * owners and managers of the store; null is a field left empty.
 */
export interface StoreCustomerInfoFields {
	readonly contactPhone: string | null;
	readonly wifiName: string | null;
	readonly wifiPassword: string | null;
	readonly sellerName: string | null;
	readonly sellerRegistrationNo: string | null;
	readonly sellerAddress: string | null;
}

export interface StoreCustomerInfo extends StoreCustomerInfoFields {
	readonly storeId: string;
	/** when it was last saved, null before the first save */
	readonly updatedAt: string | null;
}

/** A save: a field left out keeps its value, null clears it. */
export type StoreCustomerInfoChange = Partial<StoreCustomerInfoFields>;

export interface ItemEntry {
	readonly posAccountId: string;
	readonly itemExternalId: string;
	readonly name: string;
	readonly sizeLabel: string | null;
	readonly listPrice: number | null;
	readonly isModifier: boolean;
	readonly active: boolean;
	readonly inCatalogue: boolean;
	readonly posItemTypeExternalId: string | null;
	readonly overrideItemTypeExternalId: string | null;
	readonly audit: AuditEntry | null;
}

export interface CategoryOverrideChange {
	readonly posAccountId: string;
	readonly itemExternalId: string;
	readonly itemTypeExternalId: string | null;
}

export interface PaymentMethodEntry {
	readonly posAccountId: string;
	readonly posAccountName: string;
	readonly externalId: string;
	readonly name: string;
	readonly posKind: PaymentKind;
	readonly overrideKind: PaymentKind | null;
	readonly kind: PaymentKind;
	readonly audit: AuditEntry | null;
}

export interface KindOverrideChange {
	readonly posAccountId: string;
	readonly paymentMethodExternalId: string;
	readonly kind: PaymentKind | null;
}

export interface FeeRateChange {
	readonly storeId: string | null;
	readonly paymentMethodExternalId: string;
	readonly feePct: number;
	readonly fixedFeeAmount: number;
	readonly effectiveFrom: IsoDate;
}

export interface FeeRateRow extends FeeRateChange {
	readonly id: string;
	readonly audit: AuditEntry | null;
}

export interface HolidayChange {
	readonly holidayDate: IsoDate;
	readonly name: string;
}

export interface HolidayRow extends HolidayChange {
	readonly id: string;
	readonly countryCode: string;
	readonly kind: string;
	readonly custom: boolean;
	readonly audit: AuditEntry | null;
}

/**
 * Where a brand's native menu stands (ADR-060), as the owner's one-time import needs it: never imported and without an
 * item (the import is offered), imported once (when and from which store's POS catalogue), or holding items that were
 * added by hand (no import any more).
 */
export type BrandMenuState =
	| { readonly kind: "empty" }
	| {
			readonly kind: "imported";
			readonly storeId: string;
			readonly importedAt: string;
	  }
	| { readonly kind: "hasItems" };

/** A brand of the tenant as Cài đặt → Thương hiệu lists it (`brands`, readable by owners and managers). */
export interface BrandEntry {
	readonly brandId: string;
	/** the neutral key (brand-1), never a name */
	readonly brandKey: string;
	/** what the counter's top bar, the customer preview and the ticket show (counter_brand) */
	readonly displayName: string;
	readonly storeIds: readonly string[];
	readonly menu: BrandMenuState;
	readonly audit: AuditEntry | null;
}

/** The brand's name after a save. */
export interface BrandNameSaved {
	readonly brandId: string;
	readonly displayName: string;
	readonly audit: AuditEntry | null;
}

/** What import_menu_from_pos made, as it counts it (ADR-060). */
export interface MenuImportCounts {
	readonly categories: number;
	readonly items: number;
	readonly sizes: number;
	/** items kept hidden because they look like alcohol or beer */
	readonly restricted: number;
	readonly optionGroups: number;
	readonly options: number;
}

/** The refusals import_menu_from_pos answers as data (42501 and 22023 come as a SettingsWriteError instead). */
export type MenuImportRefusal = "already_imported" | "menu_not_empty";

export type MenuImportAnswer =
	| { readonly state: "imported"; readonly counts: MenuImportCounts }
	| { readonly state: "refused"; readonly refusal: MenuImportRefusal };

/**
 * What the POS catalogue of a store would bring into an empty menu, counted the way the import picks its rows
 * (app.native_import_size_rows): categories, items (base names) and sizes. Zero sizes means the one import would make
 * nothing and still be used up.
 */
export interface MenuImportPreview {
	readonly categories: number;
	readonly items: number;
	readonly sizes: number;
}

/** The constraint a SettingsWriteError names when import_menu_from_pos answers 22023 (a store not of the brand). */
export const MENU_IMPORT_STORE_NOT_IN_BRAND = "menu_import.store_not_in_brand";

export interface SettingsSource {
	readonly kind: "supabase" | "demo";
	membership(tenantId: string): Promise<Membership | null>;
	tenantProfile(tenantId: string): Promise<TenantProfile>;
	defaultLanguage(tenantId: string): Promise<Language>;
	updateTenantProfile(
		tenantId: string,
		change: TenantProfileChange,
	): Promise<TenantProfile>;
	storeProfiles(tenantId: string): Promise<StoreProfile[]>;
	updateStoreProfile(
		tenantId: string,
		storeId: string,
		change: StoreProfileChange,
	): Promise<StoreProfile>;
	/**
	 * Sets the store's display name, or clears it with null (the apps show the iPOS name again), through
	 * owner_set_store_name: an owner of the store only (forbidden otherwise), a name the server refuses is invalid.
	 */
	updateStoreName(
		tenantId: string,
		storeId: string,
		displayName: string | null,
	): Promise<StoreNameSaved>;
	storeCustomerInfo(
		tenantId: string,
		storeId: string,
	): Promise<StoreCustomerInfo>;
	updateStoreCustomerInfo(
		tenantId: string,
		storeId: string,
		change: StoreCustomerInfoChange,
	): Promise<StoreCustomerInfo>;
	itemTypes(tenantId: string): Promise<ItemTypeEntry[]>;
	saveRoles(tenantId: string, changes: readonly RoleChange[]): Promise<void>;
	items(tenantId: string): Promise<ItemEntry[]>;
	saveCategoryOverrides(
		tenantId: string,
		changes: readonly CategoryOverrideChange[],
	): Promise<void>;
	paymentMethods(tenantId: string): Promise<PaymentMethodEntry[]>;
	saveKindOverrides(
		tenantId: string,
		changes: readonly KindOverrideChange[],
	): Promise<void>;
	feeRates(tenantId: string): Promise<FeeRateRow[]>;
	saveFeeRates(
		tenantId: string,
		rows: readonly FeeRateChange[],
	): Promise<FeeRateRow[]>;
	holidays(tenantId: string, year: number): Promise<HolidayRow[]>;
	addHoliday(tenantId: string, change: HolidayChange): Promise<HolidayRow>;
	deleteHoliday(tenantId: string, id: string): Promise<void>;
	reportSettings(tenantId: string): Promise<ReportSettingsState>;
	saveReportSettings(
		tenantId: string,
		changes: Partial<ReportSettings>,
	): Promise<void>;
	catchUpStatus(tenantId: string): Promise<CatchUpStatus>;
	refreshChunk(tenantId: string): Promise<CatchUpStatus>;
	/** The tenant's brands with their menu state; owners and managers only (anyone else reads none). */
	brands(tenantId: string): Promise<BrandEntry[]>;
	/** Renames a brand (owners with every store; anyone else is refused as forbidden). */
	updateBrandName(
		tenantId: string,
		brandId: string,
		displayName: string,
	): Promise<BrandNameSaved>;
	/** What the store's POS catalogue would bring into an empty menu (read under the catalogue's RLS). */
	menuImportPreview(
		tenantId: string,
		storeId: string,
	): Promise<MenuImportPreview>;
	/** The one call of import_menu_from_pos; a malformed answer is an error, never numbers. */
	importBrandMenu(
		tenantId: string,
		brandId: string,
		storeId: string,
	): Promise<MenuImportAnswer>;
	/** Each store's connection and sync state (owner_store_connections); owners only, forbidden otherwise. */
	storeConnections(tenantId: string): Promise<StoreConnection[]>;
	/** Pauses (false) or resumes (true) a store's incremental schedule; an owner of the store only. */
	setStoreIncrementalSync(
		tenantId: string,
		storeId: string,
		enabled: boolean,
	): Promise<StoreConnection>;
	/** Asks the next nightly run to sync a finished day of the store again; an owner of the store only. */
	requestStoreResync(
		tenantId: string,
		storeId: string,
		businessDate: IsoDate,
	): Promise<StoreConnection>;
}

export type SettingsWriteCode =
	| "forbidden"
	| "duplicate"
	| "invalid"
	| "frozen"
	| "network";

export function writeCodeOf(error: unknown): SettingsWriteCode {
	return error instanceof SettingsWriteError ? error.code : "network";
}

export class SettingsWriteError extends Error {
	readonly code: SettingsWriteCode;
	readonly constraint: string | null;

	constructor(code: SettingsWriteCode, constraint: string | null = null) {
		super(`settings write refused: ${code}`);
		this.name = "SettingsWriteError";
		this.code = code;
		this.constraint = constraint;
	}
}

export function yearBounds(year: number): { from: IsoDate; to: IsoDate } {
	const padded = String(year).padStart(4, "0");
	return { from: `${padded}-01-01`, to: `${padded}-12-31` };
}

export const NO_CATCH_UP: CatchUpStatus = {
	inputsChangedAt: null,
	pendingFrom: null,
	pendingTo: null,
	pendingDays: 0,
	canRefresh: false,
};
