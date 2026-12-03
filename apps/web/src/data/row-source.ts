import type { IsoDate } from "../lib/business-dates";

export type PaymentKind =
	| "cash"
	| "card"
	| "bank_transfer"
	| "ewallet"
	| "voucher"
	| "other";

export const paymentKinds: readonly PaymentKind[] = [
	"cash",
	"card",
	"bank_transfer",
	"ewallet",
	"voucher",
	"other",
];

/**
 * `refund` is a native refund handed back on a later business day than its order's: a document of negative amounts
 * on the refund's day, in the sums and never counted as an invoice (ADR-071).
 */
export type InvoiceStatus = "completed" | "edited" | "voided" | "refund";

export type LineKind = "item" | "modifier" | "service" | "package" | "other";

export interface TenantRow {
	id: string;
	/**
	 * The name the app shows for the tenant: its brands' display names (ADR-081), which every member reads
	 * (tenant_brand_names); tenants.name only for a tenant with no named brand.
	 */
	name: string;
	currencyCode: string;
	timeZone: string;
	countryCode: string;
}

export interface StoreRow {
	id: string;
	tenantId: string;
	/** the name the app shows (app.store_name): the owner's display name when set, else the name on iPOS */
	name: string;
	/** the name on iPOS (stores.name), which the nightly sync writes */
	posName?: string;
	/** the owner's display name (stores.display_name), null when unset */
	displayName?: string | null;
	code: string | null;
	timeZone: string;
	businessDayStartMinutes: number;
	posAccountId: string;
}

/**
 * A store's names, for every store the member reads, closed ones too: what text written before a rename is rewritten
 * with (ADR-081). The owner can rename a closed store, and old alerts, digests and plans still name it.
 */
export interface NamedStore {
	readonly id: string;
	/** the shown name: the owner's display name when set, else the name on iPOS */
	readonly name: string;
	/** the name on iPOS (stores.name) */
	readonly posName?: string;
}

export interface InvoiceRow {
	id: string;
	storeId: string;
	businessDate: IsoDate;
	soldAt: string;
	netAmount: number;
	status: InvoiceStatus;
}

export interface InvoiceLineRow {
	invoiceId: string;
	storeId: string;
	lineKind: LineKind;
	itemExternalId: string | null;
	itemName: string;
	quantity: number;
	netAmount: number;
}

export interface PaymentRow {
	invoiceId: string;
	storeId: string;
	businessDate: IsoDate;
	methodExternalId: string | null;
	methodName: string | null;
	amount: number;
}

export interface PaymentMethodRow {
	posAccountId: string;
	externalId: string;
	name: string;
	kind: PaymentKind;
}

export interface SyncCheckRow {
	storeId: string;
	businessDate: IsoDate;
	isMatched: boolean;
}

export type Freshness =
	| { kind: "sample" }
	| { kind: "never" }
	| { kind: "synced"; finishedAt: Date };

export type VerificationRows =
	| { kind: "sample" }
	| { kind: "checked"; checks: SyncCheckRow[] };

export interface StoreDates {
	storeIds: readonly string[];
	dates: readonly IsoDate[];
}

export interface RowSource {
	readonly kind: "supabase" | "demo";
	tenants(): Promise<TenantRow[]>;
	stores(tenantId: string): Promise<StoreRow[]>;
	/** every store of the tenant the member reads, active or not, with its names; stores() when absent */
	storeNames?(tenantId: string): Promise<NamedStore[]>;
	paymentMethods(tenantId: string): Promise<PaymentMethodRow[]>;
	excludedDates(
		tenant: TenantRow,
		dates: readonly IsoDate[],
	): Promise<IsoDate[]>;
	invoices(scope: StoreDates): Promise<InvoiceRow[]>;
	invoiceLines(scope: StoreDates): Promise<InvoiceLineRow[]>;
	payments(scope: StoreDates): Promise<PaymentRow[]>;
	freshness(tenantId: string): Promise<Freshness>;
	verification(scope: StoreDates): Promise<VerificationRows>;
}
