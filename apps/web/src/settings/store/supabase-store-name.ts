import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { STORE_NAME_REFUSED } from "../display-name";
import { SettingsWriteError, type StoreNameSaved } from "../source";
import { type PostgrestFailure, writeErrorOf } from "../supabase-common";

// Cài đặt → Cửa hàng, "Tên hiển thị" (ADR-081): one call of owner_set_store_name, as the counter's Quản lý → Cửa hàng
// makes it. An owner whose scope holds the store sets the name or clears it with null; 42501 for anyone else (and for
// an unknown store), 22023 for a name app.display_name_valid refuses, before any lookup. The same name again answers
// unchanged and writes nothing; every change is logged by trigger in display_name_changes.

export const STORE_NAME_FUNCTION = "owner_set_store_name";

const storeNameAnswer = z.object({
	state: z.enum(["saved", "unchanged"]),
	store: z.object({
		id: z.string(),
		name: z.string(),
		pos_name: z.string(),
		display_name: z.string().nullable(),
	}),
});

export function storeNameErrorOf(error: PostgrestFailure): SettingsWriteError {
	if (error.code === "22023") {
		return new SettingsWriteError("invalid", STORE_NAME_REFUSED);
	}
	return writeErrorOf(error);
}

export async function saveStoreName(
	client: SupabaseClient,
	storeId: string,
	displayName: string | null,
): Promise<StoreNameSaved> {
	let result: { data: unknown; error: PostgrestFailure | null };
	try {
		result = await client.rpc(STORE_NAME_FUNCTION, {
			p_store: storeId,
			p_name: displayName,
		});
	} catch {
		throw new SettingsWriteError("network");
	}
	if (result.error !== null) throw storeNameErrorOf(result.error);
	const answer = storeNameAnswer.safeParse(result.data);
	if (!answer.success) throw new SettingsWriteError("invalid");
	const { state, store } = answer.data;
	return {
		state,
		storeId: store.id,
		name: store.name,
		posName: store.pos_name,
		displayName: store.display_name,
	};
}
