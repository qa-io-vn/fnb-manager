import type { SupabaseClient } from "@supabase/supabase-js";
import {
	AUTH_KEY_PREFIX,
	authStorageKey,
	DEFAULT_SYSTEM_ID,
	type SystemEntry,
	supabaseDefaultStorageKey,
} from "./systems";

/** The suffixes supabase-js (auth-js 2.119) writes after a storage key: the user, the PKCE flow index, the legacy verifier. */
const SESSION_KEY_SUFFIXES = [
	"-user",
	"-flows-code-verifier",
	"-code-verifier",
];
/** A per-flow PKCE verifier slot: `-flow-<flow id>-code-verifier`, the flow id as auth-js validates it. */
const FLOW_VERIFIER_SLOT = /^-flow-[A-Za-z0-9_-]{8,64}-code-verifier$/;

/**
 * A session's keys: the key itself and exactly the keys supabase-js derives from it. Never a bare `<key>-` prefix:
 * system ids may hold a hyphen, so `fnb.auth.p1-b…` belongs to system p1-b, not to p1 (S6).
 */
function sessionKeys(storage: Storage, key: string): string[] {
	const keys: string[] = [];
	for (let index = 0; index < storage.length; index += 1) {
		const name = storage.key(index);
		if (name === null) continue;
		if (name === key) {
			keys.push(name);
			continue;
		}
		if (!name.startsWith(key)) continue;
		const suffix = name.slice(key.length);
		if (
			SESSION_KEY_SUFFIXES.includes(suffix) ||
			FLOW_VERIFIER_SLOT.test(suffix)
		)
			keys.push(name);
	}
	return keys;
}

/** A text claim of an access token, decoded and not verified; null when the token is no JWT or has no such claim. */
export function tokenClaim(token: string, name: string): string | null {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	try {
		const value: unknown = JSON.parse(
			atob((parts[1] ?? "").replace(/-/g, "+").replace(/_/g, "/")),
		);
		const claim = (value as Record<string, unknown> | null)?.[name];
		return typeof claim === "string" ? claim : null;
	} catch {
		return null;
	}
}

export function tokenIssuer(token: string): string | null {
	return tokenClaim(token, "iss");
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

export class ForeignRequestError extends Error {
	constructor(reason: string) {
		super(`request refused: ${reason}`);
		this.name = "ForeignRequestError";
	}
}

/**
 * Security S1: a system's client only ever talks to that system, and only with that system's tokens. The request's
 * origin must be the system's, and a bearer must be its publishable key or a token whose issuer is its Auth
 * (`<url>/auth/v1`); otherwise it throws before anything is sent. Supabase would refuse a foreign token anyway; this
 * catches our own mix-up early and never leaks a token into another project's logs. The token is decoded, not verified.
 */
export function guardedFetch(
	system: Pick<SystemEntry, "url" | "publishableKey">,
	base: typeof fetch = (...args) => fetch(...args),
): typeof fetch {
	const origin = new URL(system.url).origin;
	const issuer = `${origin}/auth/v1`;
	return (input, init) => {
		let target: URL;
		try {
			target = new URL(requestUrl(input));
		} catch {
			return Promise.reject(new ForeignRequestError("not a URL"));
		}
		if (target.origin !== origin) {
			return Promise.reject(
				new ForeignRequestError("another system's address"),
			);
		}
		const authorization = requestHeaders(input, init).get("authorization");
		if (authorization !== null) {
			const bearer = /^Bearer (.+)$/i.exec(authorization)?.[1] ?? "";
			if (bearer !== system.publishableKey && tokenIssuer(bearer) !== issuer) {
				return Promise.reject(
					new ForeignRequestError("a token of another system"),
				);
			}
		}
		return base(input, init);
	};
}

function deviceStorage(): Storage | null {
	try {
		return window.localStorage;
	} catch {
		return null;
	}
}

/**
 * The listed system that was the single project before (legacy) takes over the session saved under supabase-js's
 * default key once, so the upgrade signs nobody out; the old keys are removed afterwards.
 */
export function adoptLegacySession(
	system: SystemEntry,
	storage: Storage | null = deviceStorage(),
): void {
	if (storage === null || !system.legacy || system.id === DEFAULT_SYSTEM_ID)
		return;
	const target = authStorageKey(system);
	const source = supabaseDefaultStorageKey(system.url);
	try {
		if (storage.getItem(target) !== null || storage.getItem(source) === null)
			return;
		for (const name of sessionKeys(storage, source)) {
			const value = storage.getItem(name);
			const moved = `${target}${name.slice(source.length)}`;
			if (value !== null) storage.setItem(moved, value);
			storage.removeItem(name);
		}
	} catch {
		return;
	}
}

/** Removes every key of a system's session (the session, the PKCE verifiers, the user); never another system's. */
export function forgetStoredSession(
	system: SystemEntry,
	storage: Storage | null = deviceStorage(),
): void {
	if (storage === null) return;
	try {
		for (const name of sessionKeys(storage, authStorageKey(system))) {
			storage.removeItem(name);
		}
	} catch {
		return;
	}
}

/**
 * Whether the device holds a session of a system. For the listed entry of the single project of before that is also
 * the session still under supabase-js's own key: it moves to the entry's key only when the entry's client is first
 * made (adoptLegacySession), and until then the switcher must not offer a sign-in for a system that opens at once.
 */
export function hasStoredSession(
	system: SystemEntry,
	storage: Storage | null = deviceStorage(),
): boolean {
	try {
		if (storage === null) return false;
		if (storage.getItem(authStorageKey(system)) !== null) return true;
		return (
			system.legacy &&
			system.id !== DEFAULT_SYSTEM_ID &&
			storage.getItem(supabaseDefaultStorageKey(system.url)) !== null
		);
	} catch {
		return false;
	}
}

/**
 * One client per system, each with its own storage key. No client reads a code from the address
 * (detectSessionInUrl false): the app hands a `?code=` to the one system named by `?system=` (system-link.ts).
 * Refresh is off until the system is active (startAutoRefresh), so inactive systems do not race refresh tokens.
 * A reset request writes its own id into the return address (appendPkceFlowIdToRedirects), and the code that comes
 * back is exchanged with that request's verifier only: a link with any other code, or an older e-mail opened first,
 * no longer uses up the verifier of the member's newest request.
 */
export async function createSystemClient(
	system: SystemEntry,
): Promise<SupabaseClient> {
	adoptLegacySession(system);
	const { createClient } = await import("@supabase/supabase-js");
	return createClient(system.url, system.publishableKey, {
		auth: {
			storageKey: authStorageKey(system),
			flowType: "pkce",
			persistSession: true,
			autoRefreshToken: false,
			detectSessionInUrl: false,
			experimental: { appendPkceFlowIdToRedirects: true },
		},
		global: { fetch: guardedFetch(system) },
	});
}

export type SystemClientLoader = (
	system: SystemEntry,
) => Promise<SupabaseClient>;

const clients = new Map<string, Promise<SupabaseClient>>();

/** The client of a system, created on first use and kept for the page's life. */
export const systemClient: SystemClientLoader = (system) => {
	let client = clients.get(system.id);
	if (client === undefined) {
		client = createSystemClient(system);
		clients.set(system.id, client);
	}
	return client;
};

type KnownAuth = Pick<SystemEntry, "url" | "publishableKey">;

function storedAccessToken(storage: Storage, name: string): string | null {
	try {
		const value: unknown = JSON.parse(storage.getItem(name) ?? "null");
		const token = (value as { access_token?: unknown } | null)?.access_token;
		return typeof token === "string" ? token : null;
	} catch {
		return null;
	}
}

/**
 * Sessions saved under keys this build has no system for would stay on the device, and no sign-out of this build
 * would ever remove them: a member who pressed "Đăng xuất" would leave a working session behind. At start the page
 * drops them: every `fnb.auth.*` key that is not a listed system's (the page went back to one system, or a system
 * left the list), and, for a list that leaves out the single project of before, that project's session under
 * supabase-js's own key. `end` is asked to end each dropped session at its Auth where the build knows that Auth
 * (system-link.ts endSessionOf); a session of an Auth the build no longer knows only leaves the device. The demo
 * build (no system) touches nothing. Returns the number of keys removed.
 */
export function forgetUnlistedSessions(
	systems: readonly SystemEntry[],
	single: KnownAuth | null,
	end: (token: string, known: readonly KnownAuth[]) => void,
	storage: Storage | null = deviceStorage(),
): number {
	if (storage === null || systems.length === 0) return 0;
	try {
		const owned = new Set<string>();
		for (const system of systems) {
			for (const name of sessionKeys(storage, authStorageKey(system)))
				owned.add(name);
		}
		const stale: string[] = [];
		for (let index = 0; index < storage.length; index += 1) {
			const name = storage.key(index);
			if (name?.startsWith(AUTH_KEY_PREFIX) && !owned.has(name))
				stale.push(name);
		}
		if (single !== null && !systems.some((system) => system.legacy)) {
			const key = supabaseDefaultStorageKey(single.url);
			stale.push(
				...sessionKeys(storage, key).filter((name) => !owned.has(name)),
			);
		}
		const known = single === null ? systems : [...systems, single];
		for (const name of stale) {
			const token = storedAccessToken(storage, name);
			if (token !== null) end(token, known);
			storage.removeItem(name);
		}
		return stale.length;
	} catch {
		return 0;
	}
}

/** Removes every `fnb.auth.*` key, also of a system no longer listed (sign-out of all). */
export function forgetEveryStoredSession(
	storage: Storage | null = deviceStorage(),
): void {
	if (storage === null) return;
	try {
		const keys: string[] = [];
		for (let index = 0; index < storage.length; index += 1) {
			const key = storage.key(index);
			if (key?.startsWith(AUTH_KEY_PREFIX)) keys.push(key);
		}
		for (const key of keys) storage.removeItem(key);
	} catch {
		return;
	}
}
