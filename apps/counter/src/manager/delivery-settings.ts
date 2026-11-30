import { formatVnd } from "@fnb/zalo-mini/format";
import type { SupabaseClient } from "@supabase/supabase-js";
import { query, RpcError } from "../lib/rpc";

/**
 * Quản lý → Thực đơn và giá → Giao hàng (ADR-078): whether the store takes delivery orders ('delivery' among
 * store_ordering_settings.order_types) and its delivery zones (public.delivery_zones), the owner's and managers' direct
 * writes under row-level security, the house pattern of the settings tables (takeaway-settings.ts). A zone is a name,
 * the areas the owner types (wards, streets, buildings: no map, no location), the fee in whole đồng (0 is free
 * delivery), the subtotal from which delivery is free, the minimum order and the minutes a delivery takes; zones are
 * never deleted, only switched off and on. The bounds below are the table's CHECK constraints (23514) and its unique
 * index on the active names (23505), so the form refuses what the server would; the server stays the control.
 */

export const NAME_MAX = 60;
export const AREAS_MIN = 1;
export const AREAS_MAX = 50;
export const AREA_MAX = 60;
export const FEE_MAX = 1_000_000;
export const FREE_FROM_MAX = 100_000_000;
export const MIN_ORDER_MAX = 100_000_000;
export const ETA_MIN = 5;
export const ETA_MAX = 240;
export const SORT_MAX = 100_000;

/** A zone as the table holds it (numeric columns may come as text from PostgREST). */
export interface DeliveryZone {
	readonly id: string;
	readonly name: string;
	readonly area_names: readonly string[];
	readonly fee: number;
	readonly free_from: number | null;
	readonly min_order: number;
	readonly eta_minutes: number;
	readonly active: boolean;
	readonly sort_order: number;
}

/** What a zone write sends: every column the grants let the browser write, the store's keys apart. */
export interface ZoneValues {
	readonly name: string;
	readonly area_names: readonly string[];
	readonly fee: number;
	readonly free_from: number | null;
	readonly min_order: number;
	readonly eta_minutes: number;
	readonly sort_order: number;
}

/** The form as typed: text, so "abc", "1.5" or a negative number is refused in words rather than lost. */
export interface ZoneForm {
	readonly name: string;
	/** one area per line */
	readonly areas: string;
	readonly fee: string;
	/** empty for "never free" */
	readonly freeFrom: string;
	/** empty is 0, no minimum */
	readonly minOrder: string;
	readonly eta: string;
}

export type ZoneField = keyof ZoneForm;

/** A refused field: the catalogue key of its message and the values it names. */
export interface ZoneError {
	readonly key: string;
	readonly params?: Readonly<Record<string, string | number>>;
}

export type ZoneCheck =
	| { readonly ok: true; readonly value: ZoneValues }
	| {
			readonly ok: false;
			readonly errors: Readonly<Partial<Record<ZoneField, ZoneError>>>;
	  };

export const EMPTY_ZONE_FORM: ZoneForm = {
	name: "",
	areas: "",
	fee: "0",
	freeFrom: "",
	minOrder: "0",
	eta: "30",
};

// the characters PostgreSQL's [[:cntrl:]] matches on the server: C0, DEL and C1
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what the check refuses
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;

/** Spaces off both ends, as PostgreSQL's btrim(text) takes them (only U+0020: a tab stays and is refused). */
function spaceTrim(value: string): string {
	return value.replace(/^ +| +$/g, "");
}

/** Characters as PostgreSQL's char_length counts them (code points). */
function lengthOf(value: string): number {
	return [...value].length;
}

/** app.native_text_valid: 1 to max characters, no leading or trailing space, no control character (one line). */
export function textValid(value: string, max: number): boolean {
	return (
		lengthOf(value) >= 1 &&
		lengthOf(value) <= max &&
		value === spaceTrim(value) &&
		!CONTROL.test(value)
	);
}

/**
 * A whole number of đồng typed in a field: digits, or digits grouped by threes with dots, commas or spaces
 * ("15.000", "1 000 000"), with an optional "đ"; null for an empty field, NaN for anything else (a fraction such as
 * "1.5", a sign, letters, groups that are not threes).
 */
export function dongOf(text: string): number | null {
	const plain = text.trim().replace(/\s*đ$/iu, "");
	if (plain === "") return null;
	if (/^\d{1,12}$/.test(plain)) return Number(plain);
	if (/^\d{1,3}(?:([.,\s])\d{3})(?:\1\d{3})*$/.test(plain))
		return Number(plain.replace(/[.,\s]/g, ""));
	return Number.NaN;
}

/** A whole number of minutes: digits only; null for an empty field, NaN for anything else. */
function minutesOf(text: string): number | null {
	const plain = text.trim();
	if (plain === "") return null;
	return /^\d{1,6}$/.test(plain) ? Number(plain) : Number.NaN;
}

function wholeIn(value: number | null, min: number, max: number): boolean {
	return (
		value !== null && Number.isInteger(value) && value >= min && value <= max
	);
}

/** The areas typed, one per line, each with its spaces taken off both ends; empty lines left out. */
export function areasOf(text: string): string[] {
	return text
		.split(/\r?\n/)
		.map(spaceTrim)
		.filter((line) => line !== "");
}

/**
 * The checks of each column against its CHECK constraint, on values as they will be sent: the name, the areas (1 to
 * 50, each a valid text of 60, none twice whatever the case), the fee (0 to 1,000,000), free_from (null or 0 to
 * 100,000,000), the minimum (0 to 100,000,000), the minutes (5 to 240) and the place in the list (0 to 100,000), all
 * whole numbers. `activeNames` are the lower-cased names of the store's other active zones: two active zones may not
 * share a name (the unique index, 23505).
 */
export function checkZoneValues(
	value: ZoneValues,
	activeNames: ReadonlySet<string> = new Set(),
): Partial<Record<ZoneField, ZoneError>> {
	const errors: Partial<Record<ZoneField, ZoneError>> = {};
	if (!textValid(value.name, NAME_MAX))
		errors.name = { key: "deliverySettings.error.name" };
	else if (activeNames.has(value.name.toLowerCase()))
		errors.name = { key: "deliverySettings.error.nameTaken" };
	const areas = value.area_names;
	if (areas.length < AREAS_MIN || areas.length > AREAS_MAX)
		errors.areas = { key: "deliverySettings.error.areasCount" };
	else {
		const seen = new Set<string>();
		for (const [index, area] of areas.entries()) {
			if (lengthOf(area) > AREA_MAX) {
				errors.areas = {
					key: "deliverySettings.error.areaLength",
					params: { line: index + 1 },
				};
				break;
			}
			if (!textValid(area, AREA_MAX)) {
				errors.areas = {
					key: "deliverySettings.error.areaLine",
					params: { line: index + 1 },
				};
				break;
			}
			const lower = area.toLowerCase();
			if (seen.has(lower)) {
				errors.areas = {
					key: "deliverySettings.error.areaDuplicate",
					params: { name: area },
				};
				break;
			}
			seen.add(lower);
		}
	}
	if (!wholeIn(value.fee, 0, FEE_MAX))
		errors.fee = { key: "deliverySettings.error.fee" };
	if (value.free_from !== null && !wholeIn(value.free_from, 0, FREE_FROM_MAX))
		errors.freeFrom = { key: "deliverySettings.error.freeFrom" };
	if (!wholeIn(value.min_order, 0, MIN_ORDER_MAX))
		errors.minOrder = { key: "deliverySettings.error.minOrder" };
	if (!wholeIn(value.eta_minutes, ETA_MIN, ETA_MAX))
		errors.eta = { key: "deliverySettings.error.eta" };
	if (!wholeIn(value.sort_order, 0, SORT_MAX))
		errors.name ??= { key: "deliverySettings.error.invalid" };
	return errors;
}

/** The fields in the order the form shows them (the first refused one takes the focus). */
export const ZONE_FIELDS: readonly ZoneField[] = [
	"name",
	"areas",
	"fee",
	"freeFrom",
	"minOrder",
	"eta",
];

/**
 * The form's values as the table takes them, or the message of each field the table would refuse. The name and the
 * areas lose their spaces at both ends (what the owner meant); an empty minimum is 0 (no minimum) and an empty
 * "free from" is null (never free).
 */
export function checkZone(
	form: ZoneForm,
	context: {
		readonly zones: readonly DeliveryZone[];
		/** the zone being edited, or null for a new one */
		readonly editing: string | null;
	},
): ZoneCheck {
	const fee = dongOf(form.fee);
	const freeFrom = dongOf(form.freeFrom);
	const minOrder = dongOf(form.minOrder) ?? 0;
	const eta = minutesOf(form.eta);
	const editing =
		context.editing === null
			? undefined
			: context.zones.find((zone) => zone.id === context.editing);
	const sortOrder =
		editing?.sort_order ??
		Math.min(
			SORT_MAX,
			context.zones.reduce((max, zone) => Math.max(max, zone.sort_order), -1) +
				1,
		);
	// an edited zone that is switched off may share a name with an active one; a new zone is active
	const active = editing === undefined ? true : editing.active;
	const activeNames = new Set(
		active
			? context.zones
					.filter((zone) => zone.active && zone.id !== context.editing)
					.map((zone) => zone.name.toLowerCase())
			: [],
	);
	const value: ZoneValues = {
		name: spaceTrim(form.name),
		area_names: areasOf(form.areas),
		fee: fee ?? Number.NaN,
		free_from: freeFrom,
		min_order: minOrder,
		eta_minutes: eta ?? Number.NaN,
		sort_order: sortOrder,
	};
	const errors = checkZoneValues(value, activeNames);
	return Object.keys(errors).length > 0
		? { ok: false, errors }
		: { ok: true, value };
}

/** A zone as the form shows it again. */
export function zoneFormOf(zone: DeliveryZone): ZoneForm {
	return {
		name: zone.name,
		areas: zone.area_names.join("\n"),
		fee: String(zone.fee),
		freeFrom: zone.free_from === null ? "" : String(zone.free_from),
		minOrder: String(zone.min_order),
		eta: String(zone.eta_minutes),
	};
}

type Translate = (
	key: string,
	params?: Record<string, string | number>,
) => string;

/**
 * A zone's terms in words, as the list shows them (the owner's decision: a fee of 0 is "Miễn phí giao", never "0đ",
 * and then no "Miễn phí giao từ"; a minimum of 0 shows no minimum): the fee, free from, the minimum, the minutes.
 */
export function zoneTerms(
	zone: Pick<DeliveryZone, "fee" | "free_from" | "min_order" | "eta_minutes">,
	t: Translate,
): string[] {
	// free from 0 is free for every order: said the same way as a fee of 0
	const free = zone.fee === 0 || zone.free_from === 0;
	const terms = [
		free
			? t("delivery.feeFree")
			: t("deliverySettings.feeLine", { amount: formatVnd(zone.fee) }),
	];
	if (!free && zone.free_from !== null)
		terms.push(
			t("deliverySettings.freeFromLine", {
				amount: formatVnd(zone.free_from),
			}),
		);
	if (zone.min_order > 0)
		terms.push(
			t("deliverySettings.minOrderLine", {
				amount: formatVnd(zone.min_order),
			}),
		);
	terms.push(t("deliverySettings.etaLine", { minutes: zone.eta_minutes }));
	return terms;
}

/** The store's delivery switch: whether 'delivery' is among the order types it takes. */
export function deliveryOn(orderTypes: readonly string[]): boolean {
	return orderTypes.includes("delivery");
}

export type DeliveryWarning = "noActiveZone" | "noCounterPayment";

/**
 * Why customers do not see delivery although the owner switched it on (app.delivery_offered): no active zone, and the
 * store not taking payment at the counter (a delivery is paid at the door, so without the counter method every
 * delivery would be refused). Empty when nothing is missing or delivery is off.
 */
export function deliveryWarnings(
	settings: {
		readonly orderTypes: readonly string[];
		readonly paymentMethods: readonly string[];
	},
	zones: readonly Pick<DeliveryZone, "active">[],
): DeliveryWarning[] {
	if (!deliveryOn(settings.orderTypes)) return [];
	const warnings: DeliveryWarning[] = [];
	if (!zones.some((zone) => zone.active)) warnings.push("noActiveZone");
	if (!settings.paymentMethods.includes("counter"))
		warnings.push("noCounterPayment");
	return warnings;
}

const TYPE_ORDER = ["table", "takeaway", "delivery"] as const;

/** The order types with delivery added or taken away, in the table's order; the others kept as they are. */
export function withDelivery(
	orderTypes: readonly string[],
	on: boolean,
): string[] {
	const next = new Set(orderTypes.filter((type) => type !== "delivery"));
	if (on) next.add("delivery");
	return TYPE_ORDER.filter((type) => next.has(type));
}

function zoneOf(row: Record<string, unknown>): DeliveryZone {
	const money = (value: unknown) => Math.round(Number(value));
	return {
		id: String(row.id),
		name: String(row.name),
		area_names: Array.isArray(row.area_names)
			? row.area_names.map((area) => String(area))
			: [],
		fee: money(row.fee),
		free_from:
			row.free_from === null || row.free_from === undefined
				? null
				: money(row.free_from),
		min_order: money(row.min_order),
		eta_minutes: Number(row.eta_minutes),
		active: row.active === true,
		sort_order: Number(row.sort_order),
	};
}

const ZONE_COLUMNS =
	"id, name, area_names, fee, free_from, min_order, eta_minutes, active, sort_order";

/** What the delivery page reads of the store's ordering settings: the order types it takes and the ways customers pay. */
export interface OrderingSettings {
	readonly orderTypes: readonly string[];
	readonly paymentMethods: readonly string[];
}

/** The store's order types and payment methods, or null for a store without ordering settings (an iPOS store, or no row this person reads). */
export async function loadOrderingSettings(
	client: SupabaseClient,
	storeId: string,
): Promise<OrderingSettings | null> {
	const row = await query<{
		order_types: string[];
		payment_methods: string[] | null;
	} | null>(
		client
			.from("store_ordering_settings")
			.select("order_types, payment_methods")
			.eq("store_id", storeId)
			.maybeSingle(),
	);
	return row === null
		? null
		: {
				orderTypes: [...row.order_types],
				paymentMethods: [...(row.payment_methods ?? [])],
			};
}

/**
 * Switches delivery on or off for the store. RLS lets an update that is not allowed touch no row without an error
 * (staff, a manager of another store), so a write that changed nothing is refused as 42501.
 */
export async function saveDeliveryOn(
	client: SupabaseClient,
	storeId: string,
	orderTypes: readonly string[],
	on: boolean,
): Promise<string[]> {
	const rows = await query<{ order_types: string[] }[]>(
		client
			.from("store_ordering_settings")
			.update({ order_types: withDelivery(orderTypes, on) })
			.eq("store_id", storeId)
			.select("order_types"),
	);
	const saved = rows[0];
	if (saved === undefined) throw new RpcError("42501", "no row written");
	return [...saved.order_types];
}

/** The store's zones, in the owner's order then by name (active and switched off alike). */
export async function loadZones(
	client: SupabaseClient,
	storeId: string,
): Promise<DeliveryZone[]> {
	const rows = await query<Record<string, unknown>[]>(
		client
			.from("delivery_zones")
			.select(ZONE_COLUMNS)
			.eq("store_id", storeId)
			.order("sort_order")
			.order("name")
			.order("id"),
	);
	return rows.map(zoneOf);
}

/** A new zone of the store, active; created_by is the caller (the default the insert policy checks). */
export async function insertZone(
	client: SupabaseClient,
	scope: { readonly tenantId: string; readonly storeId: string },
	value: ZoneValues,
): Promise<DeliveryZone> {
	const rows = await query<Record<string, unknown>[]>(
		client
			.from("delivery_zones")
			.insert({
				tenant_id: scope.tenantId,
				store_id: scope.storeId,
				name: value.name,
				area_names: value.area_names,
				fee: value.fee,
				free_from: value.free_from,
				min_order: value.min_order,
				eta_minutes: value.eta_minutes,
				active: true,
				sort_order: value.sort_order,
			})
			.select(ZONE_COLUMNS),
	);
	const saved = rows[0];
	if (saved === undefined) throw new RpcError("42501", "no row written");
	return zoneOf(saved);
}

/** Changes a zone's terms or switches it off or on; an update RLS skipped (no row) is refused as 42501. */
export async function updateZone(
	client: SupabaseClient,
	zoneId: string,
	change: Partial<ZoneValues> & { readonly active?: boolean },
): Promise<DeliveryZone> {
	const rows = await query<Record<string, unknown>[]>(
		client
			.from("delivery_zones")
			.update(change)
			.eq("id", zoneId)
			.select(ZONE_COLUMNS),
	);
	const saved = rows[0];
	if (saved === undefined) throw new RpcError("42501", "no row written");
	return zoneOf(saved);
}

/** The words of a refused write: another store's (RLS), a bound (23514), an active name taken (23505), the network. */
export function deliveryWriteError(error: unknown): string {
	if (
		error instanceof RpcError &&
		(error.code === "42501" || /row-level security/i.test(error.message))
	)
		return "deliverySettings.error.scope";
	if (error instanceof RpcError && error.code === "23514")
		return "deliverySettings.error.invalid";
	if (error instanceof RpcError && error.code === "23505")
		return "deliverySettings.error.duplicate";
	if (error instanceof RpcError && error.network) return "common.network";
	return "common.failed";
}
