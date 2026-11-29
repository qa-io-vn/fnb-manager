import type {
	StoreCustomerInfo,
	StoreCustomerInfoChange,
	StoreCustomerInfoFields,
} from "../source";

// What a store tells its customers in the Mini App (C08, ADR-076), as Cài đặt → Cửa hàng edits it: the same checks as
// app.manager_set_store_info, so a draft the page lets through is one the database keeps, and the database's refusal of
// a field (it decides again) lands under that field.

export type CustomerInfoField = keyof StoreCustomerInfoFields;

export const CUSTOMER_INFO_FIELDS: readonly CustomerInfoField[] = [
	"contactPhone",
	"wifiName",
	"wifiPassword",
	"sellerName",
	"sellerRegistrationNo",
	"sellerAddress",
];

/** The wire names of manager_store_info and manager_set_store_info. */
export const CUSTOMER_INFO_COLUMNS: Readonly<
	Record<CustomerInfoField, string>
> = {
	contactPhone: "contact_phone",
	wifiName: "wifi_name",
	wifiPassword: "wifi_password",
	sellerName: "seller_name",
	sellerRegistrationNo: "seller_registration_no",
	sellerAddress: "seller_address",
};

export const WIFI_MAX = 64;
export const SELLER_NAME_MAX = 120;
export const SELLER_ADDRESS_MAX = 200;
export const REGISTRATION_MAX = 30;
export const PHONE_TYPED_MAX = 30;

/** The constraint a refused save names (SettingsWriteError.constraint): one per field and the rate limit. */
export const CUSTOMER_INFO_CONSTRAINT_PREFIX = "store_customer_info.";
export const CUSTOMER_INFO_RATE_LIMITED = `${CUSTOMER_INFO_CONSTRAINT_PREFIX}rate_limited`;

export type CustomerInfoIssue =
	| "phone"
	| "tooLong"
	| "controlChars"
	| "registration"
	| "needsName";

/** The most characters a field takes (tooLong says it). */
export const CUSTOMER_INFO_MAX: Readonly<Record<CustomerInfoField, number>> = {
	contactPhone: PHONE_TYPED_MAX,
	wifiName: WIFI_MAX,
	wifiPassword: WIFI_MAX,
	sellerName: SELLER_NAME_MAX,
	sellerRegistrationNo: REGISTRATION_MAX,
	sellerAddress: SELLER_ADDRESS_MAX,
};

function characters(text: string): number {
	return [...text].length;
}

function hasControl(text: string): boolean {
	for (const character of text) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return true;
	}
	return false;
}

/**
 * A phone as app.loyalty_normalize_phone reads it: spaces, brackets, dots and hyphens dropped; 00 read as +, a national
 * number (0 and 9 or 10 digits) and 84 without the plus read as Vietnamese; then E.164 or null.
 */
export function normalizePhone(text: string): string | null {
	let phone = text.replace(/[\s().-]/g, "");
	if (phone === "") return null;
	if (phone.startsWith("00")) phone = `+${phone.slice(2)}`;
	else if (/^0[1-9]\d{8,9}$/.test(phone)) phone = `+84${phone.slice(1)}`;
	else if (/^84[1-9]\d{8,9}$/.test(phone)) phone = `+${phone}`;
	return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

/** A phone kept as E.164 written the Vietnamese way ("0900 012 345", a landline "028 3800 0318"); others as kept. */
export function formatPhone(e164: string): string {
	const digits = /^\+84(\d{9,10})$/.exec(e164)?.[1];
	if (digits === undefined) return e164;
	const national = `0${digits}`;
	return national.length === 10
		? `${national.slice(0, 4)} ${national.slice(4, 7)} ${national.slice(7)}`
		: `${national.slice(0, 3)} ${national.slice(3, 7)} ${national.slice(7)}`;
}

export type CustomerInfoDraft = Readonly<Record<CustomerInfoField, string>>;

export function customerInfoDraftOf(
	info: StoreCustomerInfoFields,
): CustomerInfoDraft {
	return {
		contactPhone:
			info.contactPhone === null ? "" : formatPhone(info.contactPhone),
		wifiName: info.wifiName ?? "",
		wifiPassword: info.wifiPassword ?? "",
		sellerName: info.sellerName ?? "",
		sellerRegistrationNo: info.sellerRegistrationNo ?? "",
		sellerAddress: info.sellerAddress ?? "",
	};
}

interface Reading {
	readonly value: string | null;
	readonly issue: CustomerInfoIssue | null;
}

function textReading(text: string, max: number, trim = true): Reading {
	const value = trim ? text.trim() : text;
	if (value === "") return { value: null, issue: null };
	if (hasControl(value)) return { value, issue: "controlChars" };
	if (characters(value) > max) return { value, issue: "tooLong" };
	return { value, issue: null };
}

function readField(field: CustomerInfoField, text: string): Reading {
	switch (field) {
		case "contactPhone": {
			const typed = text.trim();
			if (typed === "") return { value: null, issue: null };
			const phone =
				characters(typed) > PHONE_TYPED_MAX ? null : normalizePhone(typed);
			return phone === null
				? { value: typed, issue: "phone" }
				: { value: phone, issue: null };
		}
		case "sellerRegistrationNo": {
			const value = text.trim();
			if (value === "") return { value: null, issue: null };
			return /^[A-Za-z0-9][A-Za-z0-9 ./-]{0,29}$/.test(value) &&
				/\d/.test(value)
				? { value, issue: null }
				: { value, issue: "registration" };
		}
		case "wifiPassword":
			return textReading(text, WIFI_MAX, false);
		default:
			return textReading(text, CUSTOMER_INFO_MAX[field]);
	}
}

export interface CustomerInfoReading {
	/** the fields to send (only the changed ones), or null while a field holds an issue */
	readonly changes: StoreCustomerInfoChange | null;
	readonly changed: readonly CustomerInfoField[];
	readonly issues: Readonly<
		Partial<Record<CustomerInfoField, CustomerInfoIssue>>
	>;
}

/** The draft against the saved information: what changed, what to send and every field's issue. */
export function readCustomerInfoDraft(
	saved: StoreCustomerInfoFields,
	draft: CustomerInfoDraft,
): CustomerInfoReading {
	const changes: Partial<Record<CustomerInfoField, string | null>> = {};
	const changed: CustomerInfoField[] = [];
	const issues: Partial<Record<CustomerInfoField, CustomerInfoIssue>> = {};
	const values: Partial<Record<CustomerInfoField, string | null>> = {};
	for (const field of CUSTOMER_INFO_FIELDS) {
		const reading = readField(field, draft[field]);
		values[field] = reading.value;
		if (reading.issue !== null) issues[field] = reading.issue;
		if (reading.value !== saved[field]) {
			changed.push(field);
			changes[field] = reading.value;
		}
	}
	if (
		values.wifiPassword != null &&
		values.wifiName == null &&
		issues.wifiName === undefined &&
		issues.wifiPassword === undefined
	) {
		issues.wifiName = "needsName";
	}
	return {
		changes:
			Object.keys(issues).length > 0
				? null
				: (changes as StoreCustomerInfoChange),
		changed,
		issues,
	};
}

/** The issue of each field of complete values (the demo source's check, as the database's). */
export function customerInfoProblem(
	values: StoreCustomerInfoFields,
): CustomerInfoField | null {
	const reading = readCustomerInfoDraft(
		{
			contactPhone: null,
			wifiName: null,
			wifiPassword: null,
			sellerName: null,
			sellerRegistrationNo: null,
			sellerAddress: null,
		},
		{
			contactPhone: values.contactPhone ?? "",
			wifiName: values.wifiName ?? "",
			wifiPassword: values.wifiPassword ?? "",
			sellerName: values.sellerName ?? "",
			sellerRegistrationNo: values.sellerRegistrationNo ?? "",
			sellerAddress: values.sellerAddress ?? "",
		},
	);
	return CUSTOMER_INFO_FIELDS.find((field) => field in reading.issues) ?? null;
}

/** The field a refused save names (constraint store_customer_info.<column>), or null. */
export function refusedField(
	constraint: string | null,
): CustomerInfoField | null {
	if (
		constraint === null ||
		!constraint.startsWith(CUSTOMER_INFO_CONSTRAINT_PREFIX)
	) {
		return null;
	}
	const column = constraint.slice(CUSTOMER_INFO_CONSTRAINT_PREFIX.length);
	return (
		CUSTOMER_INFO_FIELDS.find(
			(field) => CUSTOMER_INFO_COLUMNS[field] === column,
		) ?? null
	);
}

/**
 * The values a save leaves, as app.manager_set_store_info computes them, for a source that keeps them itself (the
 * demo): a field left out keeps its value, an empty text or null clears it, texts but the password are trimmed and the
 * phone is kept as E.164 when it can be read (else as typed, for the check to refuse).
 */
export function applyCustomerInfoChange(
	current: StoreCustomerInfoFields,
	change: StoreCustomerInfoChange,
): StoreCustomerInfoFields {
	const next: Record<CustomerInfoField, string | null> = { ...current };
	for (const field of CUSTOMER_INFO_FIELDS) {
		if (!Object.hasOwn(change, field)) continue;
		const value = change[field] ?? null;
		const text =
			value === null || field === "wifiPassword" ? value : value.trim();
		if (text === null || text === "") {
			next[field] = null;
		} else if (field === "contactPhone") {
			next[field] =
				characters(text) > PHONE_TYPED_MAX
					? text
					: (normalizePhone(text) ?? text);
		} else {
			next[field] = text;
		}
	}
	return next;
}

/** A store's information before its first save. */
export function emptyCustomerInfo(storeId: string): StoreCustomerInfo {
	return {
		storeId,
		contactPhone: null,
		wifiName: null,
		wifiPassword: null,
		sellerName: null,
		sellerRegistrationNo: null,
		sellerAddress: null,
		updatedAt: null,
	};
}
