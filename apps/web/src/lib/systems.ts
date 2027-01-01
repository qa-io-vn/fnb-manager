/**
 * The shop systems this manager page lists: one Supabase project each (URL + publishable key). The build validates
 * VITE_SYSTEMS with zod (systems-schema.ts, never in the bundle); at run time this small plain parser reads the same
 * string with the same rules and refuses the whole list on any doubt. Without VITE_SYSTEMS the page has one system,
 * `default`, from VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY, which keeps supabase-js's own storage key so
 * nobody signed in before the upgrade is signed out.
 */
export interface SystemEntry {
	readonly id: string;
	readonly label: string;
	readonly url: string;
	readonly publishableKey: string;
	readonly defaultTenantId: string | null;
	readonly accent: string | null;
	/** the system that was the single project before the list: its session and local data keep their old keys */
	readonly legacy: boolean;
}

export const MAX_SYSTEMS = 16;
export const MAX_LABEL_LENGTH = 40;
export const DEFAULT_SYSTEM_ID = "default";
export const SYSTEM_ID = /^[a-z0-9-]{1,16}$/;
/** `demo` is the demo build's scope; `default` is the id the page of one system saves its choices under. */
export const RESERVED_IDS: ReadonlySet<string> = new Set([
	"demo",
	DEFAULT_SYSTEM_ID,
]);
export const TENANT_UUID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACCENT = /^#[0-9a-f]{6}$/i;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const ENTRY_FIELDS = new Set([
	"id",
	"label",
	"url",
	"publishableKey",
	"defaultTenantId",
	"accent",
]);

function decodedJwtPayload(token: string): Record<string, unknown> | null {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	try {
		const base64 = (parts[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
		const value: unknown = JSON.parse(atob(base64));
		return typeof value === "object" && value !== null
			? (value as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

/** a publishable key (sb_publishable_…) or a legacy anon JWT; a secret or service_role key never */
export function isPublishableKey(key: unknown): key is string {
	if (typeof key !== "string") return false;
	if (/^sb_publishable_[A-Za-z0-9_-]{8,}$/.test(key)) return true;
	if (!/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) {
		return false;
	}
	return decodedJwtPayload(key)?.role === "anon";
}

/** https, or http on a loopback host; no credentials, path, query or fragment; returns the origin */
export function systemOrigin(url: unknown): string | null {
	if (typeof url !== "string" || url.trim() !== url || url === "") return null;
	let parsed: URL;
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
 * The origin of the single project's URL (VITE_SUPABASE_URL) in whatever spelling the one-system page works with:
 * supabase-js reads the URL with the browser's parser, so upper-case letters, the default port written out, a last
 * slash or white space around it all name the same project, and the listed entry of that project must be found.
 * A URL with a path, a query or credentials never worked as the single project and is none.
 */
export function singleProjectOrigin(url: string): string | null {
	let parsed: URL;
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

function parseEntry(value: unknown): SystemEntry | null {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return null;
	const entry = value as Record<string, unknown>;
	if (Object.keys(entry).some((key) => !ENTRY_FIELDS.has(key))) return null;
	const { id, label, url, publishableKey } = entry;
	const defaultTenantId = entry.defaultTenantId ?? null;
	const accent = entry.accent ?? null;
	if (typeof id !== "string" || !SYSTEM_ID.test(id) || RESERVED_IDS.has(id))
		return null;
	if (
		typeof label !== "string" ||
		label.trim() === "" ||
		label.length > MAX_LABEL_LENGTH
	)
		return null;
	const origin = systemOrigin(url);
	if (origin === null || !isPublishableKey(publishableKey)) return null;
	if (
		defaultTenantId !== null &&
		(typeof defaultTenantId !== "string" || !TENANT_UUID.test(defaultTenantId))
	)
		return null;
	if (accent !== null && (typeof accent !== "string" || !ACCENT.test(accent)))
		return null;
	return {
		id,
		label: label.trim(),
		url: origin,
		publishableKey,
		defaultTenantId,
		accent,
		legacy: false,
	};
}

/** The plain run-time parser: the list, or null when anything in it is wrong (the build refuses the same input). */
export function parseSystemsList(raw: string): SystemEntry[] | null {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SYSTEMS)
		return null;
	const entries: SystemEntry[] = [];
	for (const item of value) {
		const entry = parseEntry(item);
		if (entry === null) return null;
		if (entries.some((seen) => seen.id === entry.id || seen.url === entry.url))
			return null;
		entries.push(entry);
	}
	return entries;
}

export interface SystemsEnv {
	readonly VITE_SYSTEMS?: string | undefined;
	readonly VITE_SUPABASE_URL?: string | undefined;
	readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string | undefined;
}

/**
 * The systems of this build. A list marks as legacy the entry whose URL is the old single VITE_SUPABASE_URL, so its
 * session moves to the new key once; no list means one `default` system from the two old variables; none at all
 * means the demo build (an empty array).
 */
export function systemsFromEnv(env: SystemsEnv): readonly SystemEntry[] {
	const raw = env.VITE_SYSTEMS?.trim() ?? "";
	const oldUrl = env.VITE_SUPABASE_URL?.trim() ?? "";
	const oldKey = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
	if (raw !== "") {
		const list = parseSystemsList(raw);
		if (list === null) return [];
		const legacyOrigin = oldUrl === "" ? null : singleProjectOrigin(oldUrl);
		return list.map((entry) =>
			entry.url === legacyOrigin ? { ...entry, legacy: true } : entry,
		);
	}
	if (oldUrl === "" || oldKey === "") return [];
	return [
		{
			id: DEFAULT_SYSTEM_ID,
			label: "",
			url: oldUrl,
			publishableKey: oldKey,
			defaultTenantId: null,
			accent: null,
			legacy: true,
		},
	];
}

/** supabase-js's own key for a URL: `sb-<first label of the host>-auth-token` */
export function supabaseDefaultStorageKey(url: string): string {
	return `sb-${new URL(url).hostname.split(".")[0]}-auth-token`;
}

export const AUTH_KEY_PREFIX = "fnb.auth.";

/** Where a system's session lives: today's key for the one-system fallback, `fnb.auth.<id>` for a listed system. */
export function authStorageKey(system: SystemEntry): string {
	return system.id === DEFAULT_SYSTEM_ID
		? supabaseDefaultStorageKey(system.url)
		: `${AUTH_KEY_PREFIX}${system.id}`;
}

/** The namespace of a system's other local data (data packs, notes, export tallies); "" keeps today's keys. */
export function storageNamespaceOf(system: SystemEntry): string {
	return system.legacy ? "" : `${system.id}.`;
}

export function systemShortName(system: SystemEntry): string {
	return system.label === "" ? system.id : system.label;
}

export function systemHost(system: SystemEntry): string {
	return new URL(system.url).host;
}
