import { guardedFetch, issuerOf, tokenIssuer } from "./counter-keys";

/**
 * A session's tokens as Auth writes them into a fragment; the `#`, `&` or `?` before a name and the `=` after it may
 * arrive percent-encoded when something between the mail and the browser rewrote the link.
 */
const TOKEN_IN_FRAGMENT =
	/(?:^|[#&?]|%23|%26|%3f)(?:access_token|refresh_token|provider_token|provider_refresh_token)(?:=|%3d)/i;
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
/** What a route of the counter is written with; the first other character ends the route when tokens follow it. */
const ROUTE = /^\/[A-Za-z0-9/_-]*/;

function parameterName(pair: string): string {
	const raw = pair.split("=", 1)[0] ?? "";
	try {
		return decodeURIComponent(raw).toLowerCase();
	} catch {
		return raw.toLowerCase();
	}
}

function queryWithoutTokens(address: string): string {
	const mark = address.indexOf("?");
	if (mark === -1) return address;
	const pairs = address.slice(mark + 1).split("&");
	const kept = pairs.filter(
		(pair) => !TOKEN_PARAMETERS.has(parameterName(pair)),
	);
	if (kept.length === pairs.length) return address;
	const path = address.slice(0, mark);
	return kept.length === 0 ? path : `${path}?${kept.join("&")}`;
}

/**
 * The counter shares its host with the manager page, so Auth accepts the counter's address as the return address of
 * a recovery that anyone can ask for with a member's e-mail address. Asked for without PKCE, its link returns with
 * the member's working session in the fragment (`#access_token=…&refresh_token=…`). The counter's client takes no
 * session from an address, and the tokens must not stay in the address bar of a shared tablet either. Returns the
 * address with such a fragment cut back to its route (the path alone, in the letters a route is written with) and
 * without a token in its query, or null when the address names no token. The query of the Zalo sign-in (`code`,
 * `state`) is not this function's. The manager page has the same rule (apps/web/src/lib/system-link.ts, ADR-088).
 */
export function addressWithoutTokens(href: string): string | null {
	const start = href.indexOf("#");
	const before = start === -1 ? href : href.slice(0, start);
	const fragment = start === -1 ? null : href.slice(start + 1);
	const base = queryWithoutTokens(before);
	const found = fragment !== null && TOKEN_IN_FRAGMENT.test(fragment);
	if (base === before && !found) return null;
	if (fragment === null) return base;
	if (!found) return `${base}#${fragment}`;
	const route = ROUTE.exec(fragment)?.[0] ?? "";
	return route === "" ? base : `${base}#${route}`;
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

export interface CounterAuth {
	readonly supabaseUrl: string;
	readonly publishableKey: string;
}

/**
 * Ends, at the counter's own Auth, the session whose access token stood in an address. The browser's history list
 * keeps the address it first opened, whatever the page does to the address bar afterwards, so the session is
 * treated as leaked: its refresh token stops working at once (the access token itself runs out within the hour).
 * Only a token this system's Auth issued is sent, with the system's key, through the guard that lets no token leave
 * for another origin; any other token is dropped unread. Nobody is signed in and nothing is stored.
 */
export function endSessionOf(
	token: string,
	system: CounterAuth | null,
	send?: typeof fetch,
): void {
	if (system === null) return;
	const issuer = issuerOf(system.supabaseUrl);
	if (tokenIssuer(token) !== issuer) return;
	let guarded: typeof fetch;
	try {
		guarded = guardedFetch(system, send);
	} catch {
		return;
	}
	void guarded(`${issuer}/logout?scope=local`, {
		method: "POST",
		headers: {
			apikey: system.publishableKey,
			authorization: `Bearer ${token}`,
		},
		keepalive: true,
	}).catch(() => undefined);
}

/**
 * Takes a session's tokens out of the address, and so out of the address bar and of this entry of the tab's Back
 * list, and ends the session of a token found there (the browser's history list is not the page's to change).
 * main.tsx calls it before the app renders, and again whenever the fragment changes.
 */
export function forgetTokensInAddress(
	system: CounterAuth | null = null,
	target: Pick<Window, "location" | "history"> = window,
	send?: typeof fetch,
): boolean {
	const href = target.location.href;
	const cleaned = addressWithoutTokens(href);
	if (cleaned === null) return false;
	target.history.replaceState(target.history.state, "", cleaned);
	for (const token of accessTokensIn(href)) endSessionOf(token, system, send);
	return true;
}
