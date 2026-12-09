/** A session's tokens as Auth writes them into a fragment; the names only, a value is never read. */
const TOKEN_IN_FRAGMENT =
	/(?:^|[#&?])(?:access_token|refresh_token|provider_token|provider_refresh_token)=/;

/**
 * The counter shares its host with the manager page, so Auth accepts the counter's address as the return address of
 * a recovery that anyone can ask for with a member's e-mail address. Asked for without PKCE, its link returns with
 * the member's working session in the fragment (`#access_token=…&refresh_token=…`). The counter's client takes no
 * session from an address, and the tokens must not stay in the address bar of a shared tablet either. Returns the
 * address with such a fragment cut back to its route (the path alone), or null when the fragment names no token.
 * The manager page has the same rule (apps/web/src/lib/system-link.ts, ADR-088).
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

/** Takes a session's tokens out of the address and out of this history entry; main.tsx calls it before the app renders. */
export function forgetTokensInAddress(
	target: Pick<Window, "location" | "history"> = window,
): boolean {
	const cleaned = addressWithoutTokens(target.location.href);
	if (cleaned === null) return false;
	target.history.replaceState(target.history.state, "", cleaned);
	return true;
}
