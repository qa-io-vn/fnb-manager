/**
 * The counter's storage per system and per brand (design proposal 1.9 and S11, review row 21).
 *
 * A counter belongs to one system, named at build by VITE_SYSTEM_ID, and to one brand, the brand key it signs in with
 * (VITE_BRAND_KEY). It keeps its session, its member and its chosen store under names of both
 * (`fnb-counter-auth.<system>.<brand>` …). Storage belongs to the origin, not to the folder a build is served from, so
 * two shops' counters of one system served from two folders of one host share it: with names of the system alone a
 * till would start as the member the other shop's till saved. The brand is the one the sign-in function is asked for,
 * so a build cannot leave it out and still sign in. The member is saved with the system and the brand whose counter
 * saved it, and a value that names another reads as nothing saved.
 *
 * The names of before (`fnb-counter-auth.<system>` …, and the first builds' `fnb-counter-auth` …) name no brand, and
 * nothing in what they hold does either. They are looked at once, at the first start of a build with the new names, and
 * taken over only when the saved session was issued by this system's Auth and the device shows that no other counter
 * can have saved it: the service worker keeps each counter's app shell in a cache of the origin (public/sw.js), so the
 * folders in it are the counters that ran here. A counter whose folder was not there when its build with the new names
 * first started is new to the device: no build of before of it ever ran here, and it is not counted. With another
 * counter's folder left, without this one's, or without the cache, the keys of before stay where they are, the person
 * signs in once more, and nobody takes them over later.
 */

export const SYSTEM_ID = /^[a-z0-9-]{1,16}$/;
export const DEFAULT_SYSTEM_ID = "default";

/** The names of the first builds: no system and no brand in them. */
export const LEGACY_KEYS = {
	auth: "fnb-counter-auth",
	member: "fnb-counter-member",
	store: "fnb-counter-store",
} as const;

const SETTLED_KEY = "fnb-counter-keys";

/** The family of the service worker's caches (public/sw.js) and the page each counter keeps in it. */
export const SHELL_CACHE_FAMILY = "fnb-counter-shell-";
const SHELL_PAGE = "index.html";

export interface SavedKeys {
	readonly auth: string;
	readonly member: string;
	readonly store: string;
}

export interface CounterKeys extends SavedKeys {
	/** set once the keys of before were looked at (they are never looked at again): what was decided, and how */
	readonly settled: string;
}

/** Whose counter a saved value is: the system and the brand of the build that saved it. */
export interface KeyOwner {
	readonly systemId: string;
	readonly brand: string;
}

/** The system id of a build: VITE_SYSTEM_ID when it is a valid id, "default" otherwise. */
export function systemIdOf(value: string | undefined): string {
	const id = (value ?? "").trim();
	return SYSTEM_ID.test(id) ? id : DEFAULT_SYSTEM_ID;
}

/** The names of before the brand: every counter of a system on one origin shared them. */
export function systemKeys(systemId: string): SavedKeys {
	return {
		auth: `${LEGACY_KEYS.auth}.${systemId}`,
		member: `${LEGACY_KEYS.member}.${systemId}`,
		store: `${LEGACY_KEYS.store}.${systemId}`,
	};
}

/**
 * The names of one brand's counter of one system. A system id holds no dot, so the two parts never run together,
 * whatever the brand key is.
 */
export function counterKeys(systemId: string, brand: string): CounterKeys {
	const owner = `${systemId}.${brand}`;
	return {
		auth: `${LEGACY_KEYS.auth}.${owner}`,
		member: `${LEGACY_KEYS.member}.${owner}`,
		store: `${LEGACY_KEYS.store}.${owner}`,
		settled: `${SETTLED_KEY}.${owner}`,
	};
}

/** The keys supabase-js derives from a storage key: the user and the PKCE verifier. */
const AUTH_SUFFIXES = ["", "-user", "-code-verifier"] as const;

/** The issuer of a JWT (decoded, never verified), or null for anything else. */
export function tokenIssuer(token: string): string | null {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	try {
		const value: unknown = JSON.parse(
			atob((parts[1] ?? "").replace(/-/g, "+").replace(/_/g, "/")),
		);
		const iss = (value as { iss?: unknown } | null)?.iss;
		return typeof iss === "string" ? iss : null;
	} catch {
		return null;
	}
}

/** The Auth issuer of a system: `<its API address>/auth/v1`. */
export function issuerOf(supabaseUrl: string): string {
	return `${supabaseUrl.replace(/\/+$/, "")}/auth/v1`;
}

function sessionIssuer(raw: string): string | null {
	try {
		const value = JSON.parse(raw) as { access_token?: unknown } | null;
		return typeof value?.access_token === "string"
			? tokenIssuer(value.access_token)
			: null;
	} catch {
		return null;
	}
}

/** What the member key holds: the member of the last sign-in, bound to the system and the brand that saved it. */
export function memberValue(
	owner: KeyOwner,
	member: unknown,
	userId: string,
): string {
	return JSON.stringify({
		member,
		userId,
		system: owner.systemId,
		brand: owner.brand,
	});
}

/**
 * The member a counter saved, or null: nothing saved, not readable, or saved by a counter of another system or another
 * brand (a value without both names is nobody's).
 */
export function savedMember(
	storage: Pick<Storage, "getItem">,
	key: string,
	owner: KeyOwner,
): { readonly member: unknown; readonly userId: string } | null {
	try {
		const raw = storage.getItem(key);
		if (raw === null) return null;
		const value = JSON.parse(raw) as {
			member?: unknown;
			userId?: unknown;
			system?: unknown;
			brand?: unknown;
		} | null;
		if (
			value === null ||
			typeof value !== "object" ||
			value.member === undefined ||
			value.member === null ||
			typeof value.userId !== "string" ||
			value.system !== owner.systemId ||
			value.brand !== owner.brand
		)
			return null;
		return { member: value.member, userId: value.userId };
	} catch {
		return null;
	}
}

function folderOfShellPage(address: string): string | null {
	try {
		const path = new URL(address).pathname;
		return path.endsWith(`/${SHELL_PAGE}`)
			? path.slice(0, -SHELL_PAGE.length)
			: null;
	} catch {
		return null;
	}
}

/**
 * The folders of the counters this device installed on the origin, read from the app shells the service worker keeps
 * (each counter's worker puts `<its folder>index.html` in a cache of the family, and removes no other counter's).
 * Null when the device has no such record to read: no cache storage (an address that is not secure, a browser without
 * it) or a storage that refuses.
 */
export async function installedCounterFolders(
	caches: Pick<CacheStorage, "keys" | "open"> | undefined,
): Promise<string[] | null> {
	if (caches === undefined) return null;
	try {
		const folders = new Set<string>();
		for (const name of await caches.keys()) {
			if (!name.startsWith(SHELL_CACHE_FAMILY)) continue;
			const cache = await caches.open(name);
			for (const request of await cache.keys()) {
				const folder = folderOfShellPage(request.url);
				if (folder !== null) folders.add(folder);
			}
		}
		return [...folders].sort();
	} catch {
		return null;
	}
}

/**
 * What became of the keys of before: "moved" (taken over), "settled" (looked at on an earlier start), "own" (this
 * counter has a session already), "none" (no session of this system under them), "shared" (the device does not show
 * that only this counter can have saved them: they stay where they are) or "unavailable" (no storage).
 */
export type KeysOfBefore =
	| "moved"
	| "settled"
	| "own"
	| "none"
	| "shared"
	| "unavailable";

export interface CounterBuild extends KeyOwner {
	/** the Auth issuer of the build's system (issuerOf) */
	readonly issuer: string;
	/** the folder the build is served from (its base path, "/" on a host of its own) */
	readonly folder: string;
}

/**
 * What a build writes under its settled key at its first start: what it decided, the folder it runs from, and whether
 * it was new to the device then (its app shell was not kept yet, so no build of before of this counter ran here).
 */
interface Settled {
	readonly keys: KeysOfBefore;
	readonly folder: string;
	readonly fresh: boolean;
}

/** The folders of the counters that were new to the device when they settled: they saved nothing under the names of before. */
function newcomers(storage: Storage): Set<string> {
	const folders = new Set<string>();
	for (let index = 0; index < storage.length; index += 1) {
		const key = storage.key(index);
		if (key === null || !key.startsWith(`${SETTLED_KEY}.`)) continue;
		try {
			const value = JSON.parse(storage.getItem(key) ?? "") as Partial<Settled>;
			if (value?.fresh === true && typeof value.folder === "string")
				folders.add(value.folder);
		} catch {
			// not a settled value: it names no newcomer
		}
	}
	return folders;
}

/**
 * Settles the keys of before for this build, once: its first start decides, and no later start looks again. They are
 * taken over (the session with its member and chosen store, the member bound to this system and brand) only when this
 * counter has no session yet, the saved session was issued by this system's Auth, and `installed` answers this build's
 * folder and, apart from counters that were new to the device, no other. Otherwise nothing of them is read, changed or
 * removed: they may be another counter's, whose own build still reads them.
 */
export async function adoptKeysOfBefore(
	storage: Storage | null,
	build: CounterBuild,
	installed: () => Promise<readonly string[] | null>,
): Promise<KeysOfBefore> {
	if (storage === null) return "unavailable";
	try {
		const keys = counterKeys(build.systemId, build.brand);
		if (storage.getItem(keys.settled) !== null) return "settled";
		const folders = await installed();
		// asked again after the wait: another tab of this counter may have settled meanwhile
		if (storage.getItem(keys.settled) !== null) return "settled";
		const settle = (outcome: KeysOfBefore): KeysOfBefore => {
			const settled: Settled = {
				keys: outcome,
				folder: build.folder,
				fresh: folders !== null && !folders.includes(build.folder),
			};
			storage.setItem(keys.settled, JSON.stringify(settled));
			return outcome;
		};
		if (storage.getItem(keys.auth) !== null) return settle("own");
		const before = [systemKeys(build.systemId), LEGACY_KEYS].find((names) => {
			const saved = storage.getItem(names.auth);
			return saved !== null && sessionIssuer(saved) === build.issuer;
		});
		if (before === undefined) return settle("none");
		if (folders === null || !folders.includes(build.folder))
			return settle("shared");
		const fresh = newcomers(storage);
		if (folders.some((folder) => folder !== build.folder && !fresh.has(folder)))
			return settle("shared");
		for (const suffix of AUTH_SUFFIXES) {
			const value = storage.getItem(`${before.auth}${suffix}`);
			if (value !== null) storage.setItem(`${keys.auth}${suffix}`, value);
		}
		const member = unboundMember(storage.getItem(before.member));
		if (member !== null)
			storage.setItem(
				keys.member,
				memberValue(build, member.member, member.userId),
			);
		const store = storage.getItem(before.store);
		if (store !== null) storage.setItem(keys.store, store);
		for (const suffix of AUTH_SUFFIXES)
			storage.removeItem(`${before.auth}${suffix}`);
		storage.removeItem(before.member);
		storage.removeItem(before.store);
		return settle("moved");
	} catch {
		return "unavailable";
	}
}

/** The member the keys of before hold: saved without a system or a brand. */
function unboundMember(
	raw: string | null,
): { readonly member: unknown; readonly userId: string } | null {
	if (raw === null) return null;
	try {
		const value = JSON.parse(raw) as {
			member?: unknown;
			userId?: unknown;
		} | null;
		if (
			value === null ||
			typeof value !== "object" ||
			value.member === undefined ||
			value.member === null ||
			typeof value.userId !== "string"
		)
			return null;
		return { member: value.member, userId: value.userId };
	} catch {
		return null;
	}
}

export class ForeignRequestError extends Error {
	constructor(reason: string) {
		super(`request refused: ${reason}`);
		this.name = "ForeignRequestError";
	}
}

function requestUrl(input: RequestInfo | URL): string {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.href;
	return input.url;
}

function requestHeaders(input: RequestInfo | URL, init?: RequestInit): Headers {
	if (init?.headers !== undefined) return new Headers(init.headers);
	return typeof input === "object" && "headers" in input
		? new Headers(input.headers)
		: new Headers();
}

/**
 * The `iss` guard (S1, S11): the counter's client talks only to its system's API, and only with its publishable key
 * or a token its Auth issued; anything else throws before it is sent, so a token never reaches another project's logs.
 */
export function guardedFetch(
	system: { readonly supabaseUrl: string; readonly publishableKey: string },
	base: typeof fetch = (...args) => fetch(...args),
): typeof fetch {
	const origin = new URL(system.supabaseUrl).origin;
	const issuer = issuerOf(system.supabaseUrl);
	return (input, init) => {
		let target: URL;
		try {
			target = new URL(requestUrl(input));
		} catch {
			return Promise.reject(new ForeignRequestError("not a URL"));
		}
		if (target.origin !== origin)
			return Promise.reject(
				new ForeignRequestError("another system's address"),
			);
		const authorization = requestHeaders(input, init).get("authorization");
		if (authorization !== null) {
			const bearer = /^Bearer (.+)$/i.exec(authorization)?.[1] ?? "";
			if (bearer !== system.publishableKey && tokenIssuer(bearer) !== issuer)
				return Promise.reject(
					new ForeignRequestError("a token of another system"),
				);
		}
		return base(input, init);
	};
}
