import type { SupabaseClient } from "@supabase/supabase-js";
import { rpc } from "./rpc";

/**
 * The call behind the brand's name on the counter's screens (brand-name.tsx): counter_brand answers {display_name} of the
 * brand that holds the store to an owner, manager or staff member whose scope holds it (the table `brands` is readable by
 * managers only, so this is how a staff member learns it). A store of no brand answers null.
 */

/** The longest display name the table `brands` holds (its check), so a longer text from anywhere is cut. */
export const BRAND_NAME_MAX = 80;

/** The display name of an answer of counter_brand, cleaned; null for anything else (a null, another shape, a blank). */
export function brandNameOf(answer: unknown): string | null {
	if (typeof answer !== "object" || answer === null) return null;
	const name = (answer as { display_name?: unknown }).display_name;
	if (typeof name !== "string") return null;
	// a control character or a run of spaces is one space; the text is drawn as text whatever it holds
	const clean = name.replace(/[\p{Cc}\s]+/gu, " ").trim();
	if (clean === "") return null;
	return [...clean].slice(0, BRAND_NAME_MAX).join("");
}

/**
 * The brand's letters for a screen too narrow for its name (the top bar on a phone, where a long name would be cut to
 * one letter): the first letter or digit of each of its first two words, in capitals ("Quán Mẫu Một" gives "QM"); null
 * for a name with no letter or digit.
 */
export function brandInitials(name: string): string | null {
	const letters = name
		.normalize("NFC")
		.split(/\s+/)
		.map((word) => word.match(/[\p{L}\p{N}]/u)?.[0])
		.filter((letter): letter is string => letter !== undefined)
		.slice(0, 2)
		.join("");
	return letters === "" ? null : letters.toLocaleUpperCase("vi");
}

/** What counter_brand tells of the store's brand: its display name, or null (a store of no brand, an unusable answer). */
export async function counterBrandName(
	client: SupabaseClient,
	storeId: string,
): Promise<string | null> {
	return brandNameOf(
		await rpc<unknown>(client, "counter_brand", { p_store: storeId }),
	);
}
