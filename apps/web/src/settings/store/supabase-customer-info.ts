import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
	SettingsWriteError,
	type StoreCustomerInfo,
	type StoreCustomerInfoChange,
} from "../source";
import { type PostgrestFailure, writeErrorOf } from "../supabase-common";
import {
	CUSTOMER_INFO_COLUMNS,
	CUSTOMER_INFO_CONSTRAINT_PREFIX,
	CUSTOMER_INFO_FIELDS,
	CUSTOMER_INFO_RATE_LIMITED,
} from "./customer-info";

// A store's information for customers through the two functions the counter uses as well (docs/api.md, ADR-076):
// manager_store_info reads it, manager_set_store_info saves it and answers a refusal by field in words. Nobody reads
// the table itself, so these are the only calls; a caller who is not an owner or manager of the store gets 42501.

export const STORE_INFO_FUNCTION = "manager_store_info";
export const SET_STORE_INFO_FUNCTION = "manager_set_store_info";

const infoRow = z.object({
	contact_phone: z.string().nullable(),
	wifi_name: z.string().nullable(),
	wifi_password: z.string().nullable(),
	seller_name: z.string().nullable(),
	seller_registration_no: z.string().nullable(),
	seller_address: z.string().nullable(),
	updated_at: z.string().nullable(),
});

const readAnswer = z.object({ info: infoRow });

const saveAnswer = z.object({
	state: z.enum(["saved", "refused"]),
	refusal: z.string().nullable(),
	field: z.string().nullable(),
	info: infoRow.nullable(),
});

type InfoRow = z.infer<typeof infoRow>;

function infoOf(storeId: string, row: InfoRow): StoreCustomerInfo {
	return {
		storeId,
		contactPhone: row.contact_phone,
		wifiName: row.wifi_name,
		wifiPassword: row.wifi_password,
		sellerName: row.seller_name,
		sellerRegistrationNo: row.seller_registration_no,
		sellerAddress: row.seller_address,
		updatedAt: row.updated_at,
	};
}

async function answerOf(
	request: PromiseLike<{ data: unknown; error: PostgrestFailure | null }>,
): Promise<unknown> {
	let result: { data: unknown; error: PostgrestFailure | null };
	try {
		result = await request;
	} catch {
		throw new SettingsWriteError("network");
	}
	if (result.error !== null) throw writeErrorOf(result.error);
	return result.data;
}

export async function readStoreCustomerInfo(
	client: SupabaseClient,
	storeId: string,
): Promise<StoreCustomerInfo> {
	const answer = readAnswer.parse(
		await answerOf(client.rpc(STORE_INFO_FUNCTION, { p_store: storeId })),
	);
	return infoOf(storeId, answer.info);
}

/** The body of a save: the changed fields only, by their wire names. */
export function storeInfoPayload(
	change: StoreCustomerInfoChange,
): Record<string, string | null> {
	const payload: Record<string, string | null> = {};
	for (const field of CUSTOMER_INFO_FIELDS) {
		if (!Object.hasOwn(change, field)) continue;
		payload[CUSTOMER_INFO_COLUMNS[field]] = change[field] ?? null;
	}
	return payload;
}

export async function saveStoreCustomerInfo(
	client: SupabaseClient,
	storeId: string,
	change: StoreCustomerInfoChange,
): Promise<StoreCustomerInfo> {
	const answer = saveAnswer.parse(
		await answerOf(
			client.rpc(SET_STORE_INFO_FUNCTION, {
				p_store: storeId,
				p_info: storeInfoPayload(change),
			}),
		),
	);
	if (answer.state === "refused" || answer.info === null) {
		throw new SettingsWriteError(
			"invalid",
			answer.refusal === "rate_limited"
				? CUSTOMER_INFO_RATE_LIMITED
				: `${CUSTOMER_INFO_CONSTRAINT_PREFIX}${answer.field ?? "unknown"}`,
		);
	}
	return infoOf(storeId, answer.info);
}
