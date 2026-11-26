import {
	type ClosureChange,
	type ItemChange,
	type MenuItem,
	type MenuSection,
	OFFERED_ORDER_TYPES,
	type OrderType,
	type SectionChange,
	type StoreSettingsChange,
	type StoreTable,
	type TableChange,
} from "./source";

/**
 * The checks of the online-menu and table rows, mirrored from the database's CHECK constraints so the page refuses a
 * value before the database does (migrations online_menu, ordering_availability and store_tables). Lengths count
 * characters as Postgres does (code points of the NFC form), not UTF-16 units.
 */

export const SECTION_NAME_MAX = 40;
export const DISPLAY_NAME_MAX = 60;
export const DESCRIPTION_MAX = 60;
export const VARIANT_GROUP_MAX = 40;
export const CLOSURE_REASON_MAX = 80;
export const TABLE_LABEL_MAX = 20;
export const TABLE_AREA_MAX = 40;
export const SORT_ORDER_MAX = 100_000;
/** ordering_closures: ends_on - starts_on is at most 61, so a closure covers at most 62 days */
export const CLOSURE_MAX_DAYS = 62;
export const PAUSE_MAX_MINUTES = 1440;

export interface IntegerRange {
	readonly min: number;
	readonly max: number;
}

export const SETTINGS_RANGES = {
	acceptTimeoutMinutes: { min: 3, max: 30 },
	prepMinutes: { min: 5, max: 120 },
	lastOrderMinutes: { min: 0, max: 120 },
	maxOrderAmount: { min: 50_000, max: 20_000_000 },
	maxWaitingOrders: { min: 3, max: 100 },
} as const satisfies Readonly<
	Record<
		Exclude<
			keyof StoreSettingsChange,
			"enabled" | "orderTypes" | "staffPresenceRequired"
		>,
		IntegerRange
	>
>;

export type SettingsNumberField = keyof typeof SETTINGS_RANGES;

export const DEFAULT_STORE_SETTINGS: StoreSettingsChange = {
	enabled: false,
	orderTypes: ["table", "takeaway"],
	acceptTimeoutMinutes: 10,
	prepMinutes: 15,
	lastOrderMinutes: 30,
	maxOrderAmount: 2_000_000,
	maxWaitingOrders: 15,
	staffPresenceRequired: true,
};

export type TextIssue = "empty" | "long" | "space" | "control";
export type DescriptionIssue = TextIssue | "link" | "phone";

/** The text as stored: NFC, as Postgres compares it. */
export function normalText(text: string): string {
	return text.normalize("NFC");
}

export function characterCount(text: string): number {
	return [...normalText(text)].length;
}

const CONTROL = /\p{Cc}/u;
const LINK =
	/(https?:\/\/|www\.|[a-z0-9-]+\.(com|vn|net|org|me|io)(?![a-z0-9]))/i;
const PHONE = /(\+?[0-9][ .-]?){9,}/;

/** online_menu_text_valid: 1 to max characters, no leading or trailing space, no control character (no line break). */
export function textIssue(text: string, max: number): TextIssue | null {
	const value = normalText(text);
	if (value.length === 0) return "empty";
	if (CONTROL.test(value)) return "control";
	if (value !== value.trim()) return "space";
	if (characterCount(value) > max) return "long";
	return null;
}

/** online_menu_description_valid: a text of at most 60 characters on one line, without a link or a phone number. */
export function descriptionIssue(text: string): DescriptionIssue | null {
	const plain = textIssue(text, DESCRIPTION_MAX);
	if (plain !== null) return plain;
	if (LINK.test(text)) return "link";
	if (PHONE.test(text)) return "phone";
	return null;
}

/** An optional text field: empty means null (the POS name, no description, no group). */
export function optionalText(text: string): string | null {
	const value = normalText(text);
	return value.length === 0 ? null : value;
}

/** ordering_types_valid, narrowed to the types the page offers: 1 or 2 of table and takeaway, each once. */
export function orderTypesIssue(
	types: readonly OrderType[],
): "empty" | "unknown" | "repeated" | null {
	if (types.length === 0) return "empty";
	if (
		types.some(
			(type) => !(OFFERED_ORDER_TYPES as readonly string[]).includes(type),
		)
	)
		return "unknown";
	if (new Set(types).size !== types.length) return "repeated";
	return null;
}

/** The order types in their fixed order (table, takeaway, delivery), each once. */
export function orderedTypes(types: Iterable<OrderType>): OrderType[] {
	const chosen = new Set(types);
	return (["table", "takeaway", "delivery"] as const).filter((type) =>
		chosen.has(type),
	);
}

/** A whole number written with or without thousands separators; null when the text is not one. */
export function parseWholeNumber(text: string): number | null {
	const compact = text.replace(/[\s.,_]/g, "");
	if (!/^\d{1,12}$/.test(compact)) return null;
	return Number(compact);
}

export function inRange(value: number | null, range: IntegerRange): boolean {
	return (
		value !== null &&
		Number.isInteger(value) &&
		value >= range.min &&
		value <= range.max
	);
}

export function sortOrderValid(value: number | null): boolean {
	return inRange(value, { min: 0, max: SORT_ORDER_MAX });
}

export interface SectionDraft {
	readonly name: string;
	readonly sortOrder: string;
	readonly visible: boolean;
}

export interface SectionReading {
	readonly change: SectionChange | null;
	readonly nameIssue: TextIssue | null;
	readonly sortIssue: boolean;
}

export function sectionDraftOf(section: MenuSection | null): SectionDraft {
	return section === null
		? { name: "", sortOrder: "0", visible: true }
		: {
				name: section.name,
				sortOrder: String(section.sortOrder),
				visible: section.visible,
			};
}

export function readSectionDraft(draft: SectionDraft): SectionReading {
	const nameIssue = textIssue(draft.name, SECTION_NAME_MAX);
	const sortOrder = parseWholeNumber(draft.sortOrder);
	const sortIssue = !sortOrderValid(sortOrder);
	return {
		nameIssue,
		sortIssue,
		change:
			nameIssue === null && !sortIssue && sortOrder !== null
				? {
						name: normalText(draft.name),
						sortOrder,
						visible: draft.visible,
					}
				: null,
	};
}

export interface ItemDraft {
	readonly sectionId: string | null;
	readonly visible: boolean;
	readonly displayName: string;
	readonly description: string;
	readonly sortOrder: string;
	readonly variantGroup: string;
	readonly orderTypes: readonly OrderType[];
	readonly restricted: boolean;
}

export type ItemIssue =
	| { readonly field: "displayName"; readonly issue: TextIssue }
	| { readonly field: "description"; readonly issue: DescriptionIssue }
	| { readonly field: "variantGroup"; readonly issue: TextIssue }
	| { readonly field: "sortOrder"; readonly issue: "range" }
	| {
			readonly field: "orderTypes";
			readonly issue: "empty" | "unknown" | "repeated";
	  }
	| { readonly field: "visible"; readonly issue: "restricted" | "section" };

export interface ItemReading {
	readonly change: ItemChange | null;
	readonly issues: readonly ItemIssue[];
}

export function itemDraftOf(item: MenuItem): ItemDraft {
	return {
		sectionId: item.sectionId,
		visible: item.visible,
		displayName: item.displayName ?? "",
		description: item.description ?? "",
		sortOrder: String(item.sortOrder),
		variantGroup: item.variantGroup ?? "",
		orderTypes: item.orderTypes.filter((type) =>
			(OFFERED_ORDER_TYPES as readonly string[]).includes(type),
		),
		restricted: item.restricted,
	};
}

export function readItemDraft(draft: ItemDraft): ItemReading {
	const issues: ItemIssue[] = [];
	const displayName = optionalText(draft.displayName);
	if (displayName !== null) {
		const issue = textIssue(displayName, DISPLAY_NAME_MAX);
		if (issue !== null) issues.push({ field: "displayName", issue });
	}
	const description = optionalText(draft.description);
	if (description !== null) {
		const issue = descriptionIssue(description);
		if (issue !== null) issues.push({ field: "description", issue });
	}
	const variantGroup = optionalText(draft.variantGroup);
	if (variantGroup !== null) {
		const issue = textIssue(variantGroup, VARIANT_GROUP_MAX);
		if (issue !== null) issues.push({ field: "variantGroup", issue });
	}
	const sortOrder = parseWholeNumber(draft.sortOrder);
	if (!sortOrderValid(sortOrder))
		issues.push({ field: "sortOrder", issue: "range" });
	const typesIssue = orderTypesIssue(draft.orderTypes);
	if (typesIssue !== null)
		issues.push({ field: "orderTypes", issue: typesIssue });
	if (draft.visible && draft.restricted)
		issues.push({ field: "visible", issue: "restricted" });
	else if (draft.visible && draft.sectionId === null)
		issues.push({ field: "visible", issue: "section" });
	return {
		issues,
		change:
			issues.length === 0 && sortOrder !== null
				? {
						sectionId: draft.sectionId,
						visible: draft.visible,
						displayName,
						description,
						sortOrder,
						variantGroup,
						orderTypes: orderedTypes(draft.orderTypes),
						restricted: draft.restricted,
					}
				: null,
	};
}

/** The name shown online: the display name, else the POS base name, else the POS name (as customer_menu does). */
export function shownNameOf(item: MenuItem): string {
	return (
		item.displayName ??
		(item.pos?.baseName?.trim() ? item.pos.baseName.trim() : null) ??
		item.pos?.name ??
		item.itemExternalId
	);
}

/** Whether a section can be deleted: the database refuses while it still holds a visible item. */
export function sectionHoldsVisibleItems(
	sectionId: string,
	items: readonly MenuItem[],
): boolean {
	return items.some((item) => item.sectionId === sectionId && item.visible);
}

export interface SettingsDraft {
	readonly enabled: boolean;
	readonly orderTypes: readonly OrderType[];
	readonly acceptTimeoutMinutes: string;
	readonly prepMinutes: string;
	readonly lastOrderMinutes: string;
	readonly maxOrderAmount: string;
	readonly maxWaitingOrders: string;
	readonly staffPresenceRequired: boolean;
}

export interface SettingsReading {
	readonly change: StoreSettingsChange | null;
	readonly invalid: readonly SettingsNumberField[];
	readonly orderTypesIssue: "empty" | "unknown" | "repeated" | null;
}

export function settingsDraftOf(settings: StoreSettingsChange): SettingsDraft {
	return {
		enabled: settings.enabled,
		orderTypes: settings.orderTypes.filter((type) =>
			(OFFERED_ORDER_TYPES as readonly string[]).includes(type),
		),
		acceptTimeoutMinutes: String(settings.acceptTimeoutMinutes),
		prepMinutes: String(settings.prepMinutes),
		lastOrderMinutes: String(settings.lastOrderMinutes),
		maxOrderAmount: String(settings.maxOrderAmount),
		maxWaitingOrders: String(settings.maxWaitingOrders),
		staffPresenceRequired: settings.staffPresenceRequired,
	};
}

export function readSettingsDraft(draft: SettingsDraft): SettingsReading {
	const values = {} as Record<SettingsNumberField, number>;
	const invalid: SettingsNumberField[] = [];
	for (const field of Object.keys(SETTINGS_RANGES) as SettingsNumberField[]) {
		const value = parseWholeNumber(draft[field]);
		if (value === null || !inRange(value, SETTINGS_RANGES[field])) {
			invalid.push(field);
		} else {
			values[field] = value;
		}
	}
	const typesIssue = orderTypesIssue(draft.orderTypes);
	return {
		invalid,
		orderTypesIssue: typesIssue,
		change:
			invalid.length === 0 && typesIssue === null
				? {
						enabled: draft.enabled,
						orderTypes: orderedTypes(draft.orderTypes),
						staffPresenceRequired: draft.staffPresenceRequired,
						...values,
					}
				: null,
	};
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function dayNumber(iso: string): number | null {
	if (!ISO_DATE.test(iso)) return null;
	const time = Date.parse(`${iso}T00:00:00Z`);
	if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== iso)
		return null;
	return time / 86_400_000;
}

/** The number of days a closure covers, both ends included; null for a malformed date. */
export function closureDays(startsOn: string, endsOn: string): number | null {
	const start = dayNumber(startsOn);
	const end = dayNumber(endsOn);
	return start === null || end === null ? null : end - start + 1;
}

export type ClosureIssue =
	| "date"
	| "order"
	| "tooLong"
	| { readonly reason: TextIssue };

export function closureIssue(change: ClosureChange): ClosureIssue | null {
	const days = closureDays(change.startsOn, change.endsOn);
	if (days === null) return "date";
	if (days < 1) return "order";
	if (days > CLOSURE_MAX_DAYS) return "tooLong";
	const reason = textIssue(change.reason, CLOSURE_REASON_MAX);
	return reason === null ? null : { reason };
}

export interface TableDraft {
	readonly label: string;
	readonly area: string;
	readonly sortOrder: string;
	readonly active: boolean;
}

export interface TableReading {
	readonly change: TableChange | null;
	readonly labelIssue: TextIssue | "duplicate" | null;
	readonly areaIssue: TextIssue | null;
	readonly sortIssue: boolean;
}

export function tableDraftOf(table: StoreTable | null): TableDraft {
	return table === null
		? { label: "", area: "", sortOrder: "0", active: true }
		: {
				label: table.label,
				area: table.area ?? "",
				sortOrder: String(table.sortOrder),
				active: table.active,
			};
}

/** store_tables: a label of 1 to 20 characters, unique (case-insensitive) among the store's active tables. */
export function readTableDraft(
	draft: TableDraft,
	others: readonly StoreTable[],
): TableReading {
	const label = normalText(draft.label);
	let labelIssue: TextIssue | "duplicate" | null = textIssue(
		label,
		TABLE_LABEL_MAX,
	);
	if (
		labelIssue === null &&
		draft.active &&
		others.some(
			(table) =>
				table.active &&
				normalText(table.label).toLocaleLowerCase("vi") ===
					label.toLocaleLowerCase("vi"),
		)
	) {
		labelIssue = "duplicate";
	}
	const area = optionalText(draft.area);
	const areaIssue = area === null ? null : textIssue(area, TABLE_AREA_MAX);
	const sortOrder = parseWholeNumber(draft.sortOrder);
	const sortIssue = !sortOrderValid(sortOrder);
	return {
		labelIssue,
		areaIssue,
		sortIssue,
		change:
			labelIssue === null &&
			areaIssue === null &&
			!sortIssue &&
			sortOrder !== null
				? { label, area, sortOrder, active: draft.active }
				: null,
	};
}

/** The pause a manager may set from the web: 1 to 1,440 minutes; 0 resumes. */
export function pauseMinutesValid(minutes: number | null): boolean {
	return inRange(minutes, { min: 0, max: PAUSE_MAX_MINUTES });
}

/** Whether a POS price can be charged online: positive and whole dong (online_price_valid). */
export function chargeablePrice(price: number | null): boolean {
	return price !== null && price > 0 && Number.isInteger(price);
}

/** The POS price for a type, as app.online_item_price reads the account-wide catalogue (store prices may differ). */
export function posPriceOf(
	item: MenuItem,
	type: "table" | "takeaway",
): number | null {
	if (item.pos === null) return null;
	return type === "table"
		? item.pos.listPrice
		: (item.pos.takeawayPrice ?? item.pos.listPrice);
}
