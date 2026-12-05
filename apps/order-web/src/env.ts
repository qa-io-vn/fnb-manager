/**
 * Where the ordering site finds its backend: the brand's Supabase project (its Data API with the publishable key, its
 * Auth for refreshing a session) and the web-order-session function that mints a guest's session (ADR-086), on the
 * project unless a test stack serves it elsewhere. Null when the build has no project: the page says it cannot order.
 */
export interface OrderWebEnvironment {
	readonly supabaseUrl: string;
	readonly publishableKey: string;
	readonly sessionUrl: string;
}

export function orderWebEnvironment(
	env: Readonly<Record<string, string | undefined>>,
): OrderWebEnvironment | null {
	const supabaseUrl = (env.VITE_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
	const publishableKey = (env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "").trim();
	if (supabaseUrl === "" || publishableKey === "") return null;
	const sessionUrl =
		(env.VITE_ORDER_SESSION_URL ?? "").trim() ||
		`${supabaseUrl}/functions/v1/web-order-session`;
	return { supabaseUrl, publishableKey, sessionUrl };
}
