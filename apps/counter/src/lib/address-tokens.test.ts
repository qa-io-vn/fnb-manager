import { afterEach, describe, expect, it, vi } from "vitest";
import {
	accessTokensIn,
	addressWithoutTokens,
	endSessionOf,
	forgetTokensInAddress,
} from "./address-tokens";

// counter:unit/address-tokens (ADR-088, security): a session's tokens in the address fragment are never read by the
// counter and do not stay in its address bar. The counter shares the manager page's host, so Auth returns a recovery
// asked for with the counter's address to it, and without PKCE the link carries a member's working session.
// - EP of the fragment: none, a route, tokens alone, tokens after a route, tokens among a route's own parameters;
// - BVA of the token's place: the first parameter and a later one; one token name alone;
// - error guessing: a route whose text only contains the word, the error fragment of Auth, the query of the Zalo
//   callback (code and state), which is not this function's; the '#' before the tokens percent-encoded;
// - EP of the query: a token of a mail template (token_hash), a session's tokens, the counter's own parameters;
// - security, a decision table of the token's issuer (this system's Auth, another Auth, no JWT): the session of a
//   token found in the address is ended at the counter's own Auth and nowhere else, because the browser's history
//   list keeps the address it first opened.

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
		// error guessing: the '#' before the tokens arrives percent-encoded; no token is written back
		[
			"https://manager.example/counter/#/ban%23access_token=aaa.bbb.ccc&refresh_token=rrr&type=recovery",
			"https://manager.example/counter/#/ban",
		],
		[
			"https://manager.example/counter/#/don%23access_token=aaa.bbb.ccc%26refresh_token=rrr",
			"https://manager.example/counter/#/don",
		],
		// EP of the query: tokens there leave it, the counter's own parameters stay
		[
			"https://manager.example/counter/?lang=en&token_hash=aaa&type=recovery#/don",
			"https://manager.example/counter/?lang=en&type=recovery#/don",
		],
		[
			"https://manager.example/counter/?access_token=aaa.bbb.ccc&refresh_token=rrr",
			"https://manager.example/counter/",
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
		"https://manager.example/counter/?lang=en&my_token=1#/don",
	])("equivalence partition, no token: %s is left alone", (address) => {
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

describe("the session of a token found in the counter's address is ended at its Auth (security)", () => {
	const system = {
		supabaseUrl: "https://system-one.example",
		publishableKey: "sb_publishable_AbCdEfGh12345678",
	};
	const encode = (value: unknown) =>
		btoa(JSON.stringify(value)).replace(/=+$/, "");
	const tokenOf = (issuer: string) =>
		`${encode({ alg: "HS256" })}.${encode({ iss: issuer })}.c2ln`;
	const own = tokenOf("https://system-one.example/auth/v1");
	const answer = () => vi.fn(async () => new Response(null, { status: 204 }));

	it("boundary values: reads at most two access tokens of an address, in the fragment, the query and after an encoded '#'", () => {
		expect(accessTokensIn("https://manager.example/counter/#/don")).toEqual([]);
		expect(
			accessTokensIn(
				`https://manager.example/counter/#access_token=${own}&x=1`,
			),
		).toEqual([own]);
		expect(
			accessTokensIn(
				`https://manager.example/counter/?access_token=a.b.c#/don%23access_token%3D${own}&access_token=d.e.f`,
			),
		).toEqual(["a.b.c", own]);
		expect(
			accessTokensIn(
				"https://manager.example/counter/#/ghi-chu/my_access_token=1",
			),
		).toEqual([]);
	});

	it("equivalence classes of a name's spelling: a name encoded in part, once or twice, is still read", () => {
		expect(
			accessTokensIn(
				`https://manager.example/counter/?access%5Ftoken=${own}#/don`,
			),
		).toEqual([own]);
		expect(
			accessTokensIn(
				`https://manager.example/counter/#/don%2523access%255Ftoken%253D${own}`,
			),
		).toEqual([own]);
		expect(
			accessTokensIn(
				`https://manager.example/counter/?access_token=${own}&q=%E0%A4%A`,
			),
		).toEqual([own]);
	});

	it("decision table, this system's token: one POST to its logout, scope local, with its key and the token", async () => {
		const send = answer();
		endSessionOf(own, system, send);
		await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
		const [address, init] = send.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(address).toBe(
			"https://system-one.example/auth/v1/logout?scope=local",
		);
		expect(init.method).toBe("POST");
		const headers = new Headers(init.headers);
		expect(headers.get("apikey")).toBe(system.publishableKey);
		expect(headers.get("authorization")).toBe(`Bearer ${own}`);
	});

	it.each([
		["another Auth's token", tokenOf("https://elsewhere.example/auth/v1")],
		["this host over http", tokenOf("http://system-one.example/auth/v1")],
		["no JWT at all", "TOKENAAA111aaa"],
	])("decision table, %s: nothing is sent anywhere", (_name, token) => {
		const send = answer();
		endSessionOf(token, system, send);
		expect(send).not.toHaveBeenCalled();
	});

	it("error guessing: a counter without a backend, and a logout that cannot be sent, break nothing", async () => {
		const send = vi.fn(async () => {
			throw new TypeError("offline");
		});
		expect(() => endSessionOf(own, null, send)).not.toThrow();
		expect(send).not.toHaveBeenCalled();
		expect(() => endSessionOf(own, system, send)).not.toThrow();
		await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
	});

	it.each([
		[
			"the fragment",
			`/?lang=en#/don#access_token=${own}&refresh_token=rrr&type=recovery`,
		],
		["the query", `/?lang=en&access_token=${own}&refresh_token=rrr`],
		[
			"the fragment after an encoded '#'",
			`/?lang=en#/don%23access_token=${own}&refresh_token=rrr`,
		],
	])(
		"security, decision table of where a token stands, %s: the address is cut and its session is ended once",
		async (_place, address) => {
			window.history.replaceState(null, "", address);
			const send = answer();
			expect(forgetTokensInAddress(system, window, send)).toBe(true);
			expect(window.location.href).not.toContain(own);
			expect(window.location.href).not.toMatch(/refresh_token|rrr/);
			expect(window.location.search).toBe("?lang=en");
			await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
			expect(forgetTokensInAddress(system, window, send)).toBe(false);
			expect(send).toHaveBeenCalledTimes(1);
		},
	);
});
