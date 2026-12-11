import { type SystemEntry, systemsFromEnv } from "./systems";

export interface SupabaseConfig {
	url: string;
	publishableKey: string;
}

export function supabaseConfigFrom(
	url: string | undefined,
	publishableKey: string | undefined,
): SupabaseConfig | null {
	const trimmedUrl = url?.trim() ?? "";
	const trimmedKey = publishableKey?.trim() ?? "";
	if (trimmedUrl === "" || trimmedKey === "") return null;
	return { url: trimmedUrl, publishableKey: trimmedKey };
}

/** The single project of before a list (VITE_SUPABASE_URL and its key), or null; set beside a list as well. */
export const singleProject: SupabaseConfig | null = supabaseConfigFrom(
	import.meta.env.VITE_SUPABASE_URL,
	import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
);

/** The systems of this build (systems.ts); empty in the demo build. */
export const configuredSystems: readonly SystemEntry[] = systemsFromEnv({
	VITE_SYSTEMS: import.meta.env.VITE_SYSTEMS,
	VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
	VITE_SUPABASE_PUBLISHABLE_KEY: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
});
