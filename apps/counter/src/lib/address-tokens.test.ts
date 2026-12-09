import { afterEach, describe, expect, it } from "vitest";
import { addressWithoutTokens, forgetTokensInAddress } from "./address-tokens";

// counter:unit/address-tokens (ADR-088, security): a session's tokens in the address fragment are never read by the
// counter and do not stay in its address bar. The counter shares the manager page's host, so Auth returns a recovery
// asked for with the counter's address to it, and without PKCE the link carries a member's working session.
// - EP of the fragment: none, a route, tokens alone, tokens after a route, tokens among a route's own parameters;
// - BVA of the token's place: the first parameter and a later one; one token name alone;
// - error guessing: a route whose text only contains the word, the error fragment of Auth, the query of the Zalo
//   callback (code and state), which is not this function's.

const tokens =
	"access_token=aaa.bbb.ccc&expires_at=4102444800&expires_in=3600&refresh_token=rrr&token_type=bearer&type=recovery";

afterEach(() => window.history.replaceState(null, "", "/"));

describe("tokens in the counter's address fragment (EP, BVA)", () => {
	it.each([
		[
			`https://manager.example/counter/#${tokens}`,
			"https://manager.example/counter/",
		],
		[
			`https://manager.example/counter/#/don#${tokens}`,
			"https://manager.example/counter/#/don",
		],
		[
			`https://owner.example/repository/counter/#/quan-ly/nhan-su#${tokens}`,
			"https://owner.example/repository/counter/#/quan-ly/nhan-su",
		],
		[
			"https://manager.example/counter/#/don#refresh_token=rrr",
			"https://manager.example/counter/#/don",
		],
		[
			"https://manager.example/counter/#type=invite&refresh_token=rrr",
			"https://manager.example/counter/",
		],
		[
			"https://manager.example/counter/#/don/7?access_token=aaa.bbb.ccc",
			"https://manager.example/counter/#/don/7",
		],
		[
			"https://manager.example/counter/?lang=en#provider_token=ppp",
			"https://manager.example/counter/?lang=en",
		],
	])("%s is cut back to %s", (address, cleaned) => {
		expect(addressWithoutTokens(address)).toBe(cleaned);
		expect(cleaned).not.toMatch(/aaa|rrr|ppp/);
	});

	it.each([
		"https://manager.example/counter/",
		"https://manager.example/counter/#/don",
		"https://manager.example/counter/#/don/7?in=1",
		"https://manager.example/counter/?code=abc&state=def",
		"https://manager.example/counter/#/ghi-chu/my_access_token=1",
		"https://manager.example/counter/#error=access_denied&error_code=otp_expired",
	])("%s names no token in its fragment and is left alone", (address) => {
		expect(addressWithoutTokens(address)).toBeNull();
	});
});

describe("the counter's address bar (security)", () => {
	it("the address and its history entry lose the tokens; the route, the query and the entry's state stay", () => {
		window.history.replaceState(
			{ key: "kept" },
			"",
			`/?lang=en#/don#${tokens}`,
		);
		const entries = window.history.length;
		expect(forgetTokensInAddress()).toBe(true);
		expect(window.location.href).not.toMatch(
			/access_token|refresh_token|aaa|rrr/,
		);
		expect(window.location.search).toBe("?lang=en");
		expect(window.location.hash).toBe("#/don");
		// the entry was replaced, not followed by a new one: Back cannot bring the tokens back
		expect(window.history.length).toBe(entries);
		expect(window.history.state).toEqual({ key: "kept" });
		expect(forgetTokensInAddress()).toBe(false);
	});

	it("an address without tokens is not touched", () => {
		window.history.replaceState(null, "", "/?code=abc&state=def#/don");
		expect(forgetTokensInAddress()).toBe(false);
		expect(window.location.search).toBe("?code=abc&state=def");
		expect(window.location.hash).toBe("#/don");
	});
});
