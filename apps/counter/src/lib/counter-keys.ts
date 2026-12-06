/**
 * The counter's storage per system (design proposal 1.9 and S11, review row 21): a counter belongs to one system,
 * named at build by VITE_SYSTEM_ID, and keeps its session, its member and its chosen store under keys of that system
 * (`fnb-counter-auth.<system>` …), so two counter builds that ever met on one origin could not read each other's
 * session. The keys of before (`fnb-counter-auth` …) move once on first start, and only when the saved session was
 * issued by this system's Auth; a session of another system stays where it is for that system's counter.
 */

export const SYSTEM_ID = /^[a-z0-9-]{1,16}$/;
export const DEFAULT_SYSTEM_ID = "default";

export const LEGACY_KEYS = {
	auth: "fnb-counter-auth",
	member: "fnb-counter-member",
	store: "fnb-counter-store",
} as const;

export interface CounterKeys {
	readonly auth: string;
	readonly member: string;
	readonly store: string;
}

/** The system id of a build: VITE_SYSTEM_ID when it is a valid id, "default" otherwise. */
export function systemIdOf(value: string | undefined): string {
	const id = (value ?? "").trim();
	return SYSTEM_ID.test(id) ? id : DEFAULT_SYSTEM_ID;
}

export function counterKeys(systemId: string): CounterKeys {
	return {
		auth: `${LEGACY_KEYS.auth}.${systemId}`,
		member: `${LEGACY_KEYS.member}.${systemId}`,
		store: `${LEGACY_KEYS.store}.${systemId}`,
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

/**
 * Moves the keys of before to this system's keys, once: nothing when this system already has a session, when there
 * is no session of before, or when that session was issued by another Auth. Answers whether it moved.
 */
export function migrateCounterKeys(
	storage: Storage | null,
	keys: CounterKeys,
	issuer: string,
): boolean {
	if (storage === null) return false;
	try {
		if (storage.getItem(keys.auth) !== null) return false;
		const legacy = storage.getItem(LEGACY_KEYS.auth);
		if (legacy === null || sessionIssuer(legacy) !== issuer) return false;
		for (const suffix of AUTH_SUFFIXES) {
			const value = storage.getItem(`${LEGACY_KEYS.auth}${suffix}`);
			if (value !== null) storage.setItem(`${keys.auth}${suffix}`, value);
			storage.removeItem(`${LEGACY_KEYS.auth}${suffix}`);
		}
		for (const name of ["member", "store"] as const) {
			const value = storage.getItem(LEGACY_KEYS[name]);
			if (value !== null && storage.getItem(keys[name]) === null)
				storage.setItem(keys[name], value);
			storage.removeItem(LEGACY_KEYS[name]);
		}
		return true;
	} catch {
		return false;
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
