/**
 * The systems of a build as the post-build checks see them: VITE_SYSTEMS (already validated by vite.config.ts,
 * which fails the build on a bad list) or the two single-system variables. Plain JavaScript so the checks run
 * without a TypeScript loader.
 */

function jwtRole(token) {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	try {
		return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")).role;
	} catch {
		return null;
	}
}

/** a publishable key or an anon JWT; never a secret or service_role key (those stay findings of the scan) */
export function isPublishableKey(key) {
	if (typeof key !== "string") return false;
	if (/^sb_publishable_[A-Za-z0-9_-]{8,}$/.test(key)) return true;
	return key.startsWith("eyJ") && jwtRole(key) === "anon";
}

export function buildSystems(env) {
	const raw = env.VITE_SYSTEMS?.trim() ?? "";
	if (raw !== "") {
		const list = JSON.parse(raw);
		return list.map((entry) => ({
			url: entry.url,
			publishableKey: entry.publishableKey,
			defaultTenantId: entry.defaultTenantId ?? null,
		}));
	}
	const url = env.VITE_SUPABASE_URL?.trim() ?? "";
	const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
	return url !== "" && key !== ""
		? [{ url, publishableKey: key, defaultTenantId: null }]
		: [];
}
