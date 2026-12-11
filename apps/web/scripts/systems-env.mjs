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

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The origin of the single project's URL by the rule of src/lib/systems.ts (singleProjectOrigin): any spelling the
 * one-system page works with (upper case, the default port, a last slash, white space), never a path or a query.
 */
function singleProjectOrigin(url) {
	let parsed;
	try {
		parsed = new URL(url.trim());
	} catch {
		return null;
	}
	return systemOrigin(`${parsed.origin}${parsed.pathname}`) !== null &&
		parsed.username === "" &&
		parsed.password === "" &&
		parsed.search === "" &&
		parsed.hash === ""
		? parsed.origin
		: null;
}

/** The origin of a system URL by the rules of src/lib/systems.ts (systemOrigin), or null. */
function systemOrigin(url) {
	if (typeof url !== "string" || url.trim() !== url || url === "") return null;
	let parsed;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	const loopback = LOOPBACK.has(parsed.hostname);
	if (
		parsed.protocol !== "https:" &&
		!(parsed.protocol === "http:" && loopback)
	)
		return null;
	if (parsed.username !== "" || parsed.password !== "") return null;
	if (url !== parsed.origin && url !== `${parsed.origin}/`) return null;
	return parsed.origin;
}

/**
 * Which listed system is the single project of before the list: the entry whose origin is VITE_SUPABASE_URL's, the
 * one src/lib/systems.ts marks legacy, so its members keep their session and what the device saved. `listed` is the
 * length of the list (0 without one), `single` whether the single project is set, and `index` the entry's place in
 * the list or null. `keyDiffers` is true when that entry's key is not VITE_SUPABASE_PUBLISHABLE_KEY: the page takes
 * a listed system's key from the list alone, so after a key rotation that changed only the variable the manager
 * page would still send the old key.
 */
export function legacySystem(env) {
	const raw = env.VITE_SYSTEMS?.trim() ?? "";
	const single = env.VITE_SUPABASE_URL?.trim() ?? "";
	const singleKey = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
	if (raw === "")
		return { listed: 0, single: single !== "", index: null, keyDiffers: false };
	const list = JSON.parse(raw);
	const origin = single === "" ? null : singleProjectOrigin(single);
	const index =
		origin === null
			? -1
			: list.findIndex((entry) => systemOrigin(entry.url) === origin);
	return {
		listed: list.length,
		single: single !== "",
		index: index === -1 ? null : index,
		keyDiffers:
			index !== -1 &&
			singleKey !== "" &&
			list[index].publishableKey !== singleKey,
	};
}

/**
 * What the build did with its systems, in one line for the log: counts and an entry's place in the list (counted
 * from 1, as a person reads the list), never an id, a label, a URL or a key. The line names the build's variables
 * with the repository variables they are filled from, which is what the owner edits. `warning` is true in two
 * cases, and neither breaks the build. A list that leaves out the single project of before: members of that project
 * sign in again and each device's saved choices start over. An entry of that project whose key is not the single
 * variable's: the manager page uses the list's key, and the counter, the Mini Apps and the ordering site the
 * variable's, so one side has the old key after a rotation (docs/operations.md 4.8). The check sees the single
 * project only: a changed key of any other listed system is found by signing in at ?system=<id>.
 */
export function systemsReport(env) {
	const { listed, single, index, keyDiffers } = legacySystem(env);
	if (listed === 0) {
		return {
			warning: false,
			line:
				buildSystems(env).length === 1
					? "one system, from VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY (no list)"
					: "no system (the demo build)",
		};
	}
	const count = `${listed} listed system${listed === 1 ? "" : "s"}`;
	if (index !== null) {
		const kept = `${count}; entry ${index + 1} of ${listed} is the single project of before the list, so its members stay signed in`;
		return keyDiffers
			? {
					warning: true,
					line: `${kept}; that entry's publishableKey is not VITE_SUPABASE_PUBLISHABLE_KEY (the repository variable SUPABASE_PUBLISHABLE_KEY): the manager page uses the list's key, and the counter, the Mini Apps and the ordering site the variable's, so after a key rotation replace both and build each of them again (docs/operations.md 4.8)`,
				}
			: { warning: false, line: kept };
	}
	if (!single) {
		return {
			warning: false,
			line: `${count}; no single project is set beside the list`,
		};
	}
	return {
		warning: true,
		line: `${count}, and VITE_SUPABASE_URL (the repository variable SUPABASE_URL) is not the URL of any of them: members of that project sign in again and each device's saved choices start over`,
	};
}
