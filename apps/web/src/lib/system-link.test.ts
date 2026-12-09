import { afterEach, describe, expect, it } from "vitest";
import {
	addressWithoutLink,
	addressWithoutTokens,
	forgetTokensInAddress,
	readSystemLink,
	systemRedirectUrl,
} from "./system-link";

const two = [{ id: "p1" }, { id: "p2" }];
const one = [{ id: "default" }];

/** Decision table: {system named: listed, unlisted, malformed, absent} × {code: present, absent} × {systems: 1, 2}. */
describe("readSystemLink (security S2, S3)", () => {
	it.each([
		["", two, { kind: "none" }],
		["?other=1", two, { kind: "none" }],
		["?system=p2", two, { kind: "system", systemId: "p2", code: null }],
		[
			"?system=p2&code=abc-123",
			two,
			{ kind: "system", systemId: "p2", code: "abc-123" },
		],
		["?system=p9", two, { kind: "refused" }],
		["?system=p9&code=abc", two, { kind: "refused" }],
		["?system=..%2F", two, { kind: "refused" }],
		["?system=https%3A%2F%2Fevil.example", two, { kind: "refused" }],
		["?system=P2", two, { kind: "refused" }],
		["?system=", two, { kind: "refused" }],
		["?system=p1&system=p2", two, { kind: "refused" }],
		["?code=abc", two, { kind: "refused" }],
		["?code=abc", one, { kind: "system", systemId: "default", code: "abc" }],
		["?system=p2&code=a%22b", two, { kind: "refused" }],
		["?system=p2&code=a&code=b", two, { kind: "refused" }],
	])("%s with %j systems → %j", (search, systems, expected) => {
		expect(readSystemLink(search, systems)).toEqual(expected);
	});
});

describe("the address after a link", () => {
	it("drops the link's parameters and keeps the route", () => {
		expect(
			addressWithoutLink(
				"https://manager.example/?system=p2&code=abc&keep=1#/mat-khau-moi",
			),
		).toBe("https://manager.example/?keep=1#/mat-khau-moi");
	});

	it("S3: the reset link always returns to this page with a listed id", () => {
		expect(
			systemRedirectUrl(
				{ origin: "https://manager.example", pathname: "/" },
				"p2",
				"/mat-khau-moi",
			),
		).toBe("https://manager.example/?system=p2#/mat-khau-moi");
	});
});

/**
 * Security (ADR-088): a session's tokens in the address fragment are never read, and they do not stay in the address
 * bar either. Anyone who knows a member's e-mail address can make Auth send a recovery without PKCE, whose link
 * returns with the member's working session in the fragment. ISTQB: equivalence partitions of the fragment (none, a
 * route, tokens alone, tokens after a route, tokens among a route's own parameters), boundary values of the token's
 * place (the first parameter, a later one; one token name alone), and error guessing (a route whose text only
 * contains the word, the error fragment of Auth, a PKCE code in the query).
 */
describe("tokens in the address fragment", () => {
	const tokens =
		"access_token=aaa.bbb.ccc&expires_at=4102444800&expires_in=3600&refresh_token=rrr&token_type=bearer&type=recovery";

	afterEach(() => window.history.replaceState(null, "", "/"));

	it.each([
		[`https://manager.example/#${tokens}`, "https://manager.example/"],
		[
			`https://manager.example/?system=p2#${tokens}`,
			"https://manager.example/?system=p2",
		],
		[
			`https://manager.example/?system=p2#/mat-khau-moi#${tokens}`,
			"https://manager.example/?system=p2#/mat-khau-moi",
		],
		[
			`https://owner.example/repository/#/mat-khau-moi#${tokens}`,
			"https://owner.example/repository/#/mat-khau-moi",
		],
		[
			"https://manager.example/#/mat-khau-moi#refresh_token=rrr",
			"https://manager.example/#/mat-khau-moi",
		],
		[
			"https://manager.example/#type=invite&refresh_token=rrr",
			"https://manager.example/",
		],
		[
			"https://manager.example/#provider_token=ppp&provider_refresh_token=qqq",
			"https://manager.example/",
		],
		[
			"https://manager.example/#/bao-cao/ngay?access_token=aaa.bbb.ccc",
			"https://manager.example/#/bao-cao/ngay",
		],
		[
			`https://manager.example/#/bao-cao/ngay?tu=2026-12-01#${tokens}`,
			"https://manager.example/#/bao-cao/ngay",
		],
	])("%s is cut back to %s", (address, cleaned) => {
		expect(addressWithoutTokens(address)).toBe(cleaned);
		expect(cleaned).not.toMatch(/aaa|rrr|ppp|qqq/);
	});

	it.each([
		"https://manager.example/",
		"https://manager.example/#",
		"https://manager.example/#/mat-khau-moi",
		"https://manager.example/?system=p2&code=abc#/mat-khau-moi",
		"https://manager.example/#/bao-cao/ngay?tu=2026-12-01",
		"https://manager.example/#/ghi-chu/my_access_token=1",
		"https://manager.example/#error=access_denied&error_code=otp_expired&error_description=x",
	])("%s names no token in its fragment and is left alone", (address) => {
		expect(addressWithoutTokens(address)).toBeNull();
	});

	it("the page's address and its history entry lose the tokens; the route, the query and the entry's state stay", () => {
		window.history.replaceState(
			{ key: "kept" },
			"",
			`/?system=p2#/mat-khau-moi#${tokens}`,
		);
		const entries = window.history.length;
		expect(forgetTokensInAddress()).toBe(true);
		expect(window.location.href).not.toMatch(
			/access_token|refresh_token|aaa|rrr/,
		);
		expect(window.location.search).toBe("?system=p2");
		expect(window.location.hash).toBe("#/mat-khau-moi");
		// the entry was replaced, not followed by a new one: Back cannot bring the tokens back
		expect(window.history.length).toBe(entries);
		expect(window.history.state).toEqual({ key: "kept" });
		expect(forgetTokensInAddress()).toBe(false);
	});

	it("an address without tokens is not touched", () => {
		window.history.replaceState({ key: "kept" }, "", "/?system=p2#/bao-cao");
		expect(forgetTokensInAddress()).toBe(false);
		expect(window.location.search).toBe("?system=p2");
		expect(window.location.hash).toBe("#/bao-cao");
	});
});
