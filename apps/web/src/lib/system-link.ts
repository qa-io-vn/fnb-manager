import { guardedFetch, tokenIssuer } from "./supabase";
import { SYSTEM_ID, type SystemEntry } from "./systems";

/**
 * `?system=<id>` in the address picks the system a link is for: a shared link, or the return from a password-reset
 * e-mail (`?system=<id>&code=…&sb_flow_id=…`). Only a listed id is taken; anything else is refused and the code is
 * never exchanged, so no client consumes another system's code (security S2, S3). A code without `system` is taken
 * only when the build has a single system (links sent before the list existed). `flowId` names the reset request the
 * code answers (auth-js writes it into the return address), so the code is exchanged with that request's verifier
 * and a code of any other origin cannot use it up.
 */
export type SystemLink =
	| { readonly kind: "none" }
	| {
			readonly kind: "system";
			readonly systemId: string;
			readonly code: string | null;
			readonly flowId: string | null;
	  }
	| { readonly kind: "refused" };

/** auth-js's name for the reset request a code answers, and the shape it validates (PKCE_FLOW_ID_PARAM). */
const FLOW_PARAMETER = "sb_flow_id";
const FLOW_ID = /^[A-Za-z0-9_-]{8,64}$/;

const AUTH_ERROR_PARAMETERS = ["error", "error_code", "error_description"];
const LINK_PARAMETERS = [
	"system",
	"code",
	FLOW_PARAMETER,
	...AUTH_ERROR_PARAMETERS,
];

export function readSystemLink(
	search: string,
	systems: readonly Pick<SystemEntry, "id">[],
): SystemLink {
	const parameters = new URLSearchParams(search);
	const named = parameters.getAll("system");
	const codes = parameters.getAll("code");
	const flows = parameters.getAll(FLOW_PARAMETER);
	if (named.length === 0 && codes.length === 0) return { kind: "none" };
	if (named.length > 1 || codes.length > 1 || flows.length > 1) {
		return { kind: "refused" };
	}
	const code = codes[0] ?? null;
	if (code !== null && !/^[A-Za-z0-9_-]{1,512}$/.test(code)) {
		return { kind: "refused" };
	}
	const flow = code === null ? null : (flows[0] ?? null);
	if (flow !== null && !FLOW_ID.test(flow)) return { kind: "refused" };
	const id = named[0];
	if (id === undefined) {
		const only = systems.length === 1 ? systems[0] : undefined;
		return only === undefined
			? { kind: "refused" }
			: { kind: "system", systemId: only.id, code, flowId: flow };
	}
	if (!SYSTEM_ID.test(id) || !systems.some((system) => system.id === id)) {
		return { kind: "refused" };
	}
	return { kind: "system", systemId: id, code, flowId: flow };
}

/** The address without the link's parameters, the route (hash) kept. */
export function addressWithoutLink(href: string): string {
	const url = new URL(href);
	for (const name of LINK_PARAMETERS) url.searchParams.delete(name);
	return url.href;
}

/**
 * A session's tokens as Auth writes them into a fragment; the `#`, `&` or `?` before a name and the `=` after it may
 * arrive percent-encoded when something between the mail and the browser rewrote the link.
 */
const TOKEN_IN_FRAGMENT =
	/(?:^|[#&?]|%23|%26|%3f)(?:access_token|refresh_token|provider_token|provider_refresh_token)(?:=|%3d)/i;
/** Auth's refusal of a link, written as the whole fragment or after the route. */
const AUTH_ERROR_IN_FRAGMENT =
	/(?:^|#|%23)(?:error|error_code|error_description)=/i;
const ACCESS_TOKEN =
	/(?:^|[#&?]|%23|%26|%3f)access_token(?:=|%3d)([A-Za-z0-9._-]+)/gi;
/** Query parameters that are a credential by themselves: a session's tokens and a one-time token of a mail template. */
const TOKEN_PARAMETERS = new Set([
	"access_token",
	"refresh_token",
	"provider_token",
	"provider_refresh_token",
	"token_hash",
	"token",
]);
/** What a route of this page is written with; the first other character ends the route when tokens follow it. */
const ROUTE = /^\/[A-Za-z0-9/_-]*/;

function parameterName(pair: string): string {
	const raw = pair.split("=", 1)[0] ?? "";
	try {
		return decodeURIComponent(raw).toLowerCase();
	} catch {
		return raw.toLowerCase();
	}
}

function queryWithout(address: string, names: ReadonlySet<string>): string {
	const mark = address.indexOf("?");
	if (mark === -1) return address;
	const pairs = address.slice(mark + 1).split("&");
	const kept = pairs.filter((pair) => !names.has(parameterName(pair)));
	if (kept.length === pairs.length) return address;
	const path = address.slice(0, mark);
	return kept.length === 0 ? path : `${path}?${kept.join("&")}`;
}

function cutAddress(
	href: string,
	names: ReadonlySet<string>,
	inFragment: RegExp,
): string | null {
	const start = href.indexOf("#");
	const before = start === -1 ? href : href.slice(0, start);
	const fragment = start === -1 ? null : href.slice(start + 1);
	const base = queryWithout(before, names);
	const found = fragment !== null && inFragment.test(fragment);
	if (base === before && !found) return null;
	if (fragment === null) return base;
	if (!found) return `${base}#${fragment}`;
	const route = ROUTE.exec(fragment)?.[0] ?? "";
	return route === "" ? base : `${base}#${route}`;
}

/**
 * Auth answers a link that cannot use PKCE (an invitation, or a recovery that anyone asked for without a challenge)
 * with a whole session in the address fragment: `#access_token=…&refresh_token=…`, after the route when the return
 * address had one (`#/mat-khau-moi#access_token=…`). No client of this page reads it (ADR-088), and it must not
 * stay in the address bar either, where a forwarded address, a screenshot or the next person at the device finds a
 * working session. Returns the address with such a fragment cut back to its route (the path alone, in the letters a
 * route is written with) and without a token in its query (a mail template that links with `token_hash`), or null
 * when the address names no token.
 */
export function addressWithoutTokens(href: string): string | null {
	return cutAddress(href, TOKEN_PARAMETERS, TOKEN_IN_FRAGMENT);
}

/** The address without Auth's refusal of a link (an expired or used one), in the query and in the fragment. */
export function addressWithoutAuthError(href: string): string | null {
	return cutAddress(
		href,
		new Set(AUTH_ERROR_PARAMETERS),
		AUTH_ERROR_IN_FRAGMENT,
	);
}

/** The access tokens an address carries (query or fragment), at most two; read only to end their sessions. */
export function accessTokensIn(href: string): string[] {
	const found = new Set<string>();
	// A name may arrive percent-encoded in part (access%5Ftoken), which the address cleaner decodes and cuts: read the
	// address as given and decoded up to three times, so every token it cuts is also one whose session is ended.
	let text = href;
	for (let round = 0; round < 4; round += 1) {
		for (const match of text.matchAll(ACCESS_TOKEN)) {
			if (match[1] !== undefined && found.size < 2) found.add(match[1]);
		}
		let decoded: string;
		try {
			decoded = decodeURIComponent(text);
		} catch {
			break;
		}
		if (decoded === text) break;
		text = decoded;
	}
	return [...found];
}

type ListedAuth = Pick<SystemEntry, "url" | "publishableKey">;

/** The issuer of a project's tokens, `<origin>/auth/v1`; null for a URL that is none. */
function authOf(url: string): string | null {
	try {
		return `${new URL(url).origin}/auth/v1`;
	} catch {
		return null;
	}
}

/**
 * Ends, at the Auth that issued it, the session whose access token stood in an address. The browser's own history
 * list keeps the address it first opened, whatever the page does to the address bar afterwards, so the session is
 * treated as leaked: its refresh token stops working at once (the access token itself runs out within the hour).
 * Only a listed system's Auth is asked, with that system's key, through the guard that lets no token leave for
 * another origin; a token of any other issuer is dropped unread. Nobody is signed in and nothing is stored.
 */
export function endSessionOf(
	token: string,
	systems: readonly ListedAuth[],
	send?: typeof fetch,
): void {
	const issuer = tokenIssuer(token);
	if (issuer === null) return;
	const system = systems.find((entry) => authOf(entry.url) === issuer);
	if (system === undefined) return;
	void guardedFetch(system, send)(`${issuer}/logout?scope=local`, {
		method: "POST",
		headers: {
			apikey: system.publishableKey,
			authorization: `Bearer ${token}`,
		},
		keepalive: true,
	}).catch(() => undefined);
}

const linkListeners = new Set<() => void>();
let linkUnusable = false;

/**
 * Whether this page was opened with a link it could not use: one that carried a session's tokens, Auth's refusal, or
 * a code that could not be exchanged. The page then says so once (shell/system-link-notice.tsx) instead of showing
 * a plain sign-in screen. A flag only: no value of the link is kept.
 */
export const unusableLink = {
	seen: (): boolean => linkUnusable,
	set(value: boolean): void {
		if (linkUnusable === value) return;
		linkUnusable = value;
		for (const listener of linkListeners) listener();
	},
	subscribe(listener: () => void): () => void {
		linkListeners.add(listener);
		return () => linkListeners.delete(listener);
	},
};

/**
 * Takes a session's tokens and Auth's refusal out of the address, and so out of the address bar and of this entry of
 * the tab's Back list. The browser's history list is not the page's to change: it keeps the address as first opened,
 * which is why the session of a token found here is ended (endSessionOf). main.tsx calls it before the router and
 * the session provider exist, and again whenever the fragment changes.
 */
export function forgetTokensInAddress(
	systems: readonly ListedAuth[] = [],
	target: Pick<Window, "location" | "history"> = window,
	send?: typeof fetch,
): boolean {
	const href = target.location.href;
	const withoutTokens = addressWithoutTokens(href);
	const cleaned =
		addressWithoutAuthError(withoutTokens ?? href) ?? withoutTokens;
	if (cleaned === null) return false;
	const tokens = withoutTokens === null ? [] : accessTokensIn(href);
	target.history.replaceState(target.history.state, "", cleaned);
	for (const token of tokens) endSessionOf(token, systems, send);
	unusableLink.set(true);
	return true;
}

/** The address the app sends to Auth for a password reset of one system: this page, `?system=<id>`, the route. */
export function systemRedirectUrl(
	location: Pick<Location, "origin" | "pathname">,
	systemId: string,
	route: string,
): string {
	return `${location.origin}${location.pathname}?system=${encodeURIComponent(systemId)}#${route}`;
}
