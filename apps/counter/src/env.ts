import { systemIdOf } from "./lib/counter-keys";

/**
 * Where the counter finds its backend: the Supabase API with its publishable key, the sign-in function, and the
 * online payment function (checkout-order, the VietQR of "Thu tiền"); and the system it belongs to (VITE_SYSTEM_ID,
 * "default" when unset), which names its storage keys.
 */
export interface CounterEnvironment {
	readonly supabaseUrl: string;
	readonly publishableKey: string;
	readonly sessionUrl: string;
	readonly checkoutUrl: string;
	readonly brand: string;
	/** the system the counter belongs to: its storage keys are this system's (lib/counter-keys.ts) */
	readonly systemId?: string;
	/**
	 * ADR-087: the sign-ins this build offers (VITE_COUNTER_SIGN_IN): "pin" for a shop without a Zalo App, "zalo", or
	 * "auto" (the default), which asks the function
	 */
	readonly signInMethods?: "auto" | "pin" | "zalo";
}

function signInMethodsOf(value: string | undefined): "auto" | "pin" | "zalo" {
	const text = (value ?? "").trim().toLowerCase();
	return text === "pin" || text === "zalo" ? text : "auto";
}

export function counterEnvironment(
	env: Readonly<Record<string, string | undefined>>,
	fallbackBrand: string,
): CounterEnvironment | null {
	const supabaseUrl = (env.VITE_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
	const publishableKey = (env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "").trim();
	if (supabaseUrl === "" || publishableKey === "") {
		return null;
	}
	const sessionUrl =
		(env.VITE_COUNTER_SESSION_URL ?? "").trim() ||
		`${supabaseUrl}/functions/v1/counter-session`;
	const checkoutUrl =
		(env.VITE_CHECKOUT_ORDER_URL ?? "").trim() ||
		`${supabaseUrl}/functions/v1/checkout-order`;
	return {
		supabaseUrl,
		publishableKey,
		sessionUrl,
		checkoutUrl,
		brand: (env.VITE_BRAND_KEY ?? "").trim() || fallbackBrand,
		systemId: systemIdOf(env.VITE_SYSTEM_ID),
		signInMethods: signInMethodsOf(env.VITE_COUNTER_SIGN_IN),
	};
}
