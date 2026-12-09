import { SYSTEM_ID, type SystemEntry } from "./systems";

/**
 * `?system=<id>` in the address picks the system a link is for: a shared link, or the return from a password-reset
 * e-mail (`?system=<id>&code=…`). Only a listed id is taken; anything else is refused and the code is never
 * exchanged, so no client consumes another system's code (security S2, S3). A code without `system` is taken only
 * when the build has a single system (links sent before the list existed).
 */
export type SystemLink =
	| { readonly kind: "none" }
	| {
			readonly kind: "system";
			readonly systemId: string;
			readonly code: string | null;
	  }
	| { readonly kind: "refused" };

const LINK_PARAMETERS = [
	"system",
	"code",
	"error",
	"error_code",
	"error_description",
];

export function readSystemLink(
	search: string,
	systems: readonly Pick<SystemEntry, "id">[],
): SystemLink {
	const parameters = new URLSearchParams(search);
	const named = parameters.getAll("system");
	const codes = parameters.getAll("code");
	if (named.length === 0 && codes.length === 0) return { kind: "none" };
	if (named.length > 1 || codes.length > 1) return { kind: "refused" };
	const code = codes[0] ?? null;
	if (code !== null && !/^[A-Za-z0-9_-]{1,512}$/.test(code)) {
		return { kind: "refused" };
	}
	const id = named[0];
	if (id === undefined) {
		const only = systems.length === 1 ? systems[0] : undefined;
		return only === undefined
			? { kind: "refused" }
			: { kind: "system", systemId: only.id, code };
	}
	if (!SYSTEM_ID.test(id) || !systems.some((system) => system.id === id)) {
		return { kind: "refused" };
	}
	return { kind: "system", systemId: id, code };
}

/** The address without the link's parameters, the route (hash) kept. */
export function addressWithoutLink(href: string): string {
	const url = new URL(href);
	for (const name of LINK_PARAMETERS) url.searchParams.delete(name);
	return url.href;
}

/** A session's tokens as Auth writes them into a fragment; the names only, a value is never read. */
const TOKEN_IN_FRAGMENT =
	/(?:^|[#&?])(?:access_token|refresh_token|provider_token|provider_refresh_token)=/;

/**
 * Auth answers a link that cannot use PKCE (an invitation, or a recovery that anyone asked for without a challenge)
 * with a whole session in the address fragment: `#access_token=…&refresh_token=…`, after the route when the return
 * address had one (`#/mat-khau-moi#access_token=…`). No client of this page reads it (ADR-088), and it must not
 * stay in the address bar either, where a forwarded address, a screenshot or the next person at the device finds a
 * working session. Returns the address with such a fragment cut back to its route (the path alone), or null when
 * the fragment names no token.
 */
export function addressWithoutTokens(href: string): string | null {
	const start = href.indexOf("#");
	if (start === -1) return null;
	const fragment = href.slice(start + 1);
	if (!TOKEN_IN_FRAGMENT.test(fragment)) return null;
	const route = fragment.startsWith("/")
		? (fragment.split(/[#?&]/, 1)[0] ?? "")
		: "";
	const base = href.slice(0, start);
	return route === "" ? base : `${base}#${route}`;
}

/**
 * Takes a session's tokens out of the address, and so out of this history entry (Back does not bring them back).
 * main.tsx calls it before the router and the session provider exist, and again whenever the fragment changes.
 */
export function forgetTokensInAddress(
	target: Pick<Window, "location" | "history"> = window,
): boolean {
	const cleaned = addressWithoutTokens(target.location.href);
	if (cleaned === null) return false;
	target.history.replaceState(target.history.state, "", cleaned);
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
