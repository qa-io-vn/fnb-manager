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

function tokenIssuer(token: string): string | null {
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

export function hasStoredSession(
	system: SystemEntry,
	storage: Storage | null = deviceStorage(),
): boolean {
	try {
		return storage?.getItem(authStorageKey(system)) != null;
	} catch {
		return false;
	}
}

/**
 * One client per system, each with its own storage key. No client reads a code from the address
 * (detectSessionInUrl false): the app hands a `?code=` to the one system named by `?system=` (system-link.ts).
 * Refresh is off until the system is active (startAutoRefresh), so inactive systems do not race refresh tokens.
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
