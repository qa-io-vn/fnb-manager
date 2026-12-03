import { SettingsWriteError } from "../source";
import { type PostgrestFailure, writeErrorOf } from "../supabase-common";

export async function rpcAnswer(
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
