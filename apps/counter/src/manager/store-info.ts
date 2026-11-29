import { formatPhone } from "@fnb/zalo-mini/format";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RpcError, rpc } from "../lib/rpc";

// Quản lý → Cửa hàng (C08, ADR-076): what the device's store tells its customers in the app (GA-051 to GA-053,
// GA-056): the phone they copy on "Gọi cho quán", the Wi-Fi of "Wi-Fi của quán" and the seller of "Thông tin người
// bán". manager_store_info reads it for an owner or manager of the store and manager_set_store_info saves it; the form
// checks what the database checks (app.manager_set_store_info), so a refusal is said under its field before any call,
// and a refusal the server still gives is said under the field it names.

export const STORE_INFO_PATH = "/quan-ly/cua-hang";

/** The database's bounds (migration store_customer_info). */
export const PHONE_MAX = 30;
export const WIFI_MAX = 64;
export const SELLER_NAME_MAX = 120;
export const SELLER_ADDRESS_MAX = 200;
export const REGISTRATION_MAX = 30;

export const STORE_INFO_FIELDS = [
	"contact_phone",
	"wifi_name",
	"wifi_password",
	"seller_name",
	"seller_registration_no",
	"seller_address",
] as const;
export type StoreInfoField = (typeof STORE_INFO_FIELDS)[number];

export interface StoreInfo {
	/** E.164, as the database keeps it */
	readonly contact_phone: string | null;
	readonly wifi_name: string | null;
	readonly wifi_password: string | null;
	readonly seller_name: string | null;
	readonly seller_registration_no: string | null;
	readonly seller_address: string | null;
	/** null before the first save */
	readonly updated_at: string | null;
}

/** manager_store_info: the store, the tenant's name the app falls back to and the information. */
export interface StoreInfoPage {
	readonly store: {
		readonly id: string;
		readonly code: string | null;
		readonly name: string;
		readonly address: string | null;
	};
	readonly entity_name: string | null;
	readonly info: StoreInfo;
}

export type StoreInfoForm = Readonly<Record<StoreInfoField, string>>;

export type StoreInfoAnswer =
	| {
			readonly state: "saved";
			readonly info: StoreInfo;
	  }
	| {
			readonly state: "refused";
			/** invalid (with the field) or rate_limited (with retry_at) */
			readonly refusal: string;
			readonly field: StoreInfoField | null;
			readonly retry_at: string | null;
	  };

/** The words under each field when its value cannot be saved. */
export const FIELD_ERRORS: Readonly<Record<StoreInfoField, string>> = {
	contact_phone: "storeInfo.error.phone",
	wifi_name: "storeInfo.error.wifiName",
	wifi_password: "storeInfo.error.wifiPassword",
	seller_name: "storeInfo.error.sellerName",
	seller_registration_no: "storeInfo.error.registration",
	seller_address: "storeInfo.error.sellerAddress",
};

/** The saved information as the form shows it: the phone written the Vietnamese way, an unset field empty. */
export function formOf(info: StoreInfo): StoreInfoForm {
	return {
		contact_phone:
			info.contact_phone === null ? "" : formatPhone(info.contact_phone),
		wifi_name: info.wifi_name ?? "",
		wifi_password: info.wifi_password ?? "",
		seller_name: info.seller_name ?? "",
		seller_registration_no: info.seller_registration_no ?? "",
		seller_address: info.seller_address ?? "",
	};
}

/** How many characters the database counts (code points, not UTF-16 units). */
export function characters(text: string): number {
	return [...text].length;
}

// a control character: what app.native_text_valid refuses on one line (a line break, a tab…)
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what the check looks for
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** What app.loyalty_normalize_phone reads: a Vietnamese number with or without its 0, +84, 84 or 00; null otherwise. */
export function normalizePhone(text: string): string | null {
	let phone = text.replace(/[\s().-]/g, "");
	if (phone === "") return null;
	if (phone.startsWith("00")) phone = `+${phone.slice(2)}`;
	else if (/^0[1-9]\d{8,9}$/.test(phone)) phone = `+84${phone.slice(1)}`;
	else if (/^84[1-9]\d{8,9}$/.test(phone)) phone = `+${phone}`;
	return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : null;
}

/** One line of 1 to max characters without control characters (after trimming), or empty. */
function lineOk(text: string, max: number): boolean {
	return text === "" || (characters(text) <= max && !CONTROL.test(text));
}

export type StoreInfoCheck =
	| { readonly ok: true; readonly value: StoreInfoForm }
	| {
			readonly ok: false;
			readonly errors: Readonly<Partial<Record<StoreInfoField, string>>>;
	  };

/**
 * The form as the database will check it: texts trimmed (the password kept as typed), an empty field clears its value.
 * Answers the values to send (every field, so the save is the form as it is) or the words under each field.
 */
export function checkStoreInfo(form: StoreInfoForm): StoreInfoCheck {
	const value: StoreInfoForm = {
		contact_phone: form.contact_phone.trim(),
		wifi_name: form.wifi_name.trim(),
		wifi_password: form.wifi_password,
		seller_name: form.seller_name.trim(),
		seller_registration_no: form.seller_registration_no.trim(),
		seller_address: form.seller_address.trim(),
	};
	const errors: Partial<Record<StoreInfoField, string>> = {};
	if (
		value.contact_phone !== "" &&
		(characters(value.contact_phone) > PHONE_MAX ||
			normalizePhone(value.contact_phone) === null)
	)
		errors.contact_phone = FIELD_ERRORS.contact_phone;
	if (!lineOk(value.wifi_name, WIFI_MAX))
		errors.wifi_name = FIELD_ERRORS.wifi_name;
	if (!lineOk(value.wifi_password, WIFI_MAX))
		errors.wifi_password = FIELD_ERRORS.wifi_password;
	else if (value.wifi_password !== "" && value.wifi_name === "")
		errors.wifi_name = "storeInfo.error.wifiNameNeeded";
	if (!lineOk(value.seller_name, SELLER_NAME_MAX))
		errors.seller_name = FIELD_ERRORS.seller_name;
	if (
		value.seller_registration_no !== "" &&
		!(
			/^[A-Za-z0-9][A-Za-z0-9 ./-]{0,29}$/.test(value.seller_registration_no) &&
			/\d/.test(value.seller_registration_no)
		)
	)
		errors.seller_registration_no = FIELD_ERRORS.seller_registration_no;
	if (!lineOk(value.seller_address, SELLER_ADDRESS_MAX))
		errors.seller_address = FIELD_ERRORS.seller_address;
	return Object.keys(errors).length === 0
		? { ok: true, value }
		: { ok: false, errors };
}

export async function loadStoreInfo(
	client: SupabaseClient,
	store: string,
): Promise<StoreInfoPage> {
	return await rpc<StoreInfoPage>(client, "manager_store_info", {
		p_store: store,
	});
}

export async function saveStoreInfo(
	client: SupabaseClient,
	store: string,
	value: StoreInfoForm,
): Promise<StoreInfoAnswer> {
	return await rpc<StoreInfoAnswer>(client, "manager_set_store_info", {
		p_store: store,
		p_info: value,
	});
}

/** Where a refusal of the server is said: under its field, or above the button. */
export function refusalPlace(
	answer: Extract<StoreInfoAnswer, { state: "refused" }>,
):
	| { readonly field: StoreInfoField; readonly key: string }
	| { readonly field: null; readonly key: string } {
	if (answer.refusal === "invalid" && answer.field !== null)
		return { field: answer.field, key: FIELD_ERRORS[answer.field] };
	if (answer.refusal === "rate_limited")
		return { field: null, key: "storeInfo.rateLimited" };
	return { field: null, key: "common.failed" };
}

/** The words of a call that failed: not allowed (not an owner or manager of the store), no network, anything else. */
export function storeInfoError(error: unknown): string {
	if (error instanceof RpcError && error.forbidden)
		return "storeInfo.error.scope";
	if (error instanceof RpcError && error.network) return "common.network";
	return "common.failed";
}
