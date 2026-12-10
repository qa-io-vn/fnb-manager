import { afterEach, describe, expect, it, vi } from "vitest";
import {
	accessTokensIn,
	addressWithoutAuthError,
	addressWithoutLink,
	addressWithoutTokens,
	endSessionOf,
	forgetTokensInAddress,
	readSystemLink,
	systemRedirectUrl,
	unusableLink,
} from "./system-link";

const two = [{ id: "p1" }, { id: "p2" }];
const one = [{ id: "default" }];

/** Decision table: {system named: listed, unlisted, malformed, absent} × {code: present, absent} × {systems: 1, 2}. */
describe("readSystemLink (security S2, S3)", () => {
	it.each([
		["", two, { kind: "none" }],
		["?other=1", two, { kind: "none" }],
		[
			"?system=p2",
			two,
			{ kind: "system", systemId: "p2", code: null, flowId: null },
		],
		[
			"?system=p2&code=abc-123",
			two,
			{ kind: "system", systemId: "p2", code: "abc-123", flowId: null },
		],
		["?system=p9", two, { kind: "refused" }],
		["?system=p9&code=abc", two, { kind: "refused" }],
		["?system=..%2F", two, { kind: "refused" }],
		["?system=https%3A%2F%2Fevil.example", two, { kind: "refused" }],
		["?system=P2", two, { kind: "refused" }],
		["?system=", two, { kind: "refused" }],
		["?system=p1&system=p2", two, { kind: "refused" }],
		["?code=abc", two, { kind: "refused" }],
		[
			"?code=abc",
			one,
			{ kind: "system", systemId: "default", code: "abc", flowId: null },
		],
		["?system=p2&code=a%22b", two, { kind: "refused" }],
		["?system=p2&code=a&code=b", two, { kind: "refused" }],
	])("%s with %j systems → %j", (search, systems, expected) => {
		expect(readSystemLink(search, systems)).toEqual(expected);
	});

	// The id of the reset request a code answers (auth-js writes sb_flow_id into the return address). Equivalence
	// partitions: with a code, without one, absent; boundary values of its length (7 refused, 8 and 64 taken, 65
	// refused); error guessing: twice, and characters that could leave a storage key's name.
	it.each([
		[
			`?code=abc&sb_flow_id=${"f".repeat(8)}&system=p2`,
			{ kind: "system", systemId: "p2", code: "abc", flowId: "f".repeat(8) },
		],
		[
			`?code=abc&sb_flow_id=${"f".repeat(64)}&system=p2`,
			{ kind: "system", systemId: "p2", code: "abc", flowId: "f".repeat(64) },
		],
		[`?code=abc&sb_flow_id=${"f".repeat(7)}&system=p2`, { kind: "refused" }],
		[`?code=abc&sb_flow_id=${"f".repeat(65)}&system=p2`, { kind: "refused" }],
		["?code=abc&sb_flow_id=..%2F..%2Fother-key&system=p2", { kind: "refused" }],
		[
			"?code=abc&sb_flow_id=aaaaaaaa&sb_flow_id=bbbbbbbb&system=p2",
			{ kind: "refused" },
		],
		[
			"?sb_flow_id=aaaaaaaa&system=p2",
			{ kind: "system", systemId: "p2", code: null, flowId: null },
		],
	])(
		"equivalence partitions and boundaries of the reset request's id: %s → %j",
		(search, expected) => {
			expect(readSystemLink(search, two)).toEqual(expected);
		},
	);
});

describe("the address after a link", () => {
	it("drops the link's parameters and keeps the route", () => {
		expect(
			addressWithoutLink(
				"https://manager.example/?system=p2&code=abc&keep=1#/mat-khau-moi",
			),
		).toBe("https://manager.example/?keep=1#/mat-khau-moi");
	});

	it("drops the reset request's id with the code (equivalence partition: a link of this page's own request)", () => {
		expect(
			addressWithoutLink(
				"https://manager.example/?code=abc&sb_flow_id=aaaaaaaa&system=p2#/mat-khau-moi",
			),
		).toBe("https://manager.example/#/mat-khau-moi");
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
		// error guessing: the '#' before the tokens arrives percent-encoded (something rewrote the link); the route is
		// cut at the first character a route is not written with, so no token is written back
		[
			"https://manager.example/#/mat-khau-moi%23access_token=aaa.bbb.ccc&refresh_token=rrr&type=recovery",
			"https://manager.example/#/mat-khau-moi",
		],
		[
			"https://manager.example/#/cai-dat/cua-hang%23access_token=aaa.bbb.ccc%26refresh_token=rrr",
			"https://manager.example/#/cai-dat/cua-hang",
		],
		[
			"https://manager.example/#%23ACCESS_TOKEN%3Daaa.bbb.ccc",
			"https://manager.example/",
		],
		// equivalence partition: tokens in the query, as a mail template that links with token_hash would send them
		[
			`https://manager.example/?${tokens}`,
			"https://manager.example/?expires_at=4102444800&expires_in=3600&token_type=bearer&type=recovery",
		],
		[
			"https://manager.example/?system=p2&token_hash=aaa&type=recovery#/mat-khau-moi",
			"https://manager.example/?system=p2&type=recovery#/mat-khau-moi",
		],
		[
			"https://manager.example/?token=aaa&refresh_token=rrr",
			"https://manager.example/",
		],
		[
			`https://manager.example/?access_token=aaa.bbb.ccc&system=p2#/mat-khau-moi#${tokens}`,
			"https://manager.example/?system=p2#/mat-khau-moi",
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
		"https://manager.example/?my_token=1&tokens=2#/bao-cao/ngay",
	])("equivalence partition, no token: %s is left alone", (address) => {
		expect(addressWithoutTokens(address)).toBeNull();
	});

	// Auth's refusal of a link (expired, used): written into the query and, a second time, as the fragment, where the
	// router would read it as a route. Equivalence partitions: query, fragment, both, after a route; error guessing:
	// a route's own parameter of the same name is not Auth's.
	it.each([
		[
			"https://manager.example/?system=p2&error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid",
			"https://manager.example/?system=p2",
		],
		[
			"https://manager.example/#error_code=otp_expired",
			"https://manager.example/",
		],
		[
			"https://manager.example/#/mat-khau-moi#error=access_denied&error_code=otp_expired",
			"https://manager.example/#/mat-khau-moi",
		],
		[
			"https://manager.example/?error_code=otp_expired#/dang-nhap",
			"https://manager.example/#/dang-nhap",
		],
	])(
		"equivalence partition, Auth's refusal in %s: cut back to %s",
		(address, cleaned) => {
			expect(addressWithoutAuthError(address)).toBe(cleaned);
		},
	);

	it.each([
		"https://manager.example/#/cai-dat/ket-noi?error=1",
		"https://manager.example/?system=p2#/mat-khau-moi",
	])(
		"equivalence partition, no refusal of Auth: %s is left alone",
		(address) => {
			expect(addressWithoutAuthError(address)).toBeNull();
		},
	);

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

	it("error guessing: with the '#' percent-encoded the address written back holds no token", () => {
		window.history.replaceState(
			null,
			"",
			"/#/mat-khau-moi%23access_token=aaa.bbb.ccc&refresh_token=rrr&type=recovery",
		);
		expect(forgetTokensInAddress()).toBe(true);
		expect(window.location.hash).toBe("#/mat-khau-moi");
		expect(window.location.href).not.toMatch(/aaa|rrr|token/);
	});

	it("equivalence partition: a token in the query leaves the address before anything is fetched", () => {
		window.history.replaceState(
			null,
			"",
			"/?system=p2&token_hash=aaa&type=recovery#/mat-khau-moi",
		);
		expect(forgetTokensInAddress()).toBe(true);
		expect(window.location.search).toBe("?system=p2&type=recovery");
		expect(window.location.hash).toBe("#/mat-khau-moi");
	});

	it("an address without tokens is not touched", () => {
		window.history.replaceState({ key: "kept" }, "", "/?system=p2#/bao-cao");
		expect(forgetTokensInAddress()).toBe(false);
		expect(window.location.search).toBe("?system=p2");
		expect(window.location.hash).toBe("#/bao-cao");
	});
});

/**
 * Security (ADR-088): the browser's own history list keeps the address a link first opened with, tokens included,
 * whatever the page does to the address bar. So a session whose access token stood in an address is ended at the
 * Auth that issued it. ISTQB: a decision table of the token's issuer (a listed system, the other listed system, an
 * Auth that is not listed, no JWT at all) × the place of the token (fragment, query, after an encoded '#'); a state
 * transition of the notice (nothing → a link that could not be used → dismissed); error guessing for a request that
 * fails and for a second token.
 */
describe("the session of a token found in the address is ended at its Auth", () => {
	const KEY_ONE = "sb_publishable_AbCdEfGh12345678one";
	const KEY_TWO = "sb_publishable_AbCdEfGh12345678two";
	const listed = [
		{ url: "https://system-one.example", publishableKey: KEY_ONE },
		{ url: "https://system-two.example", publishableKey: KEY_TWO },
	];
	const encode = (value: unknown) =>
		btoa(JSON.stringify(value))
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
	const tokenOf = (issuer: string, session = "s-1") =>
		`${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: issuer, session_id: session })}.c2ln`;
	const fromTwo = tokenOf("https://system-two.example/auth/v1");
	const answer = () => vi.fn(async () => new Response(null, { status: 204 }));

	afterEach(() => {
		window.history.replaceState(null, "", "/");
		unusableLink.set(false);
	});

	it("reads the access tokens of an address, whatever their place, and never more than two (boundary: 0, 1, 2, 3)", () => {
		expect(accessTokensIn("https://manager.example/#/bao-cao")).toEqual([]);
		expect(
			accessTokensIn(`https://manager.example/#access_token=${fromTwo}&x=1`),
		).toEqual([fromTwo]);
		expect(
			accessTokensIn(
				`https://manager.example/?access_token=a.b.c#/mat-khau-moi%23access_token%3D${fromTwo}`,
			),
		).toEqual(["a.b.c", fromTwo]);
		expect(
			accessTokensIn(
				"https://manager.example/?access_token=a.b.c#access_token=d.e.f&access_token=g.h.i",
			),
		).toHaveLength(2);
		// a route's own word is not a token
		expect(
			accessTokensIn("https://manager.example/#/ghi-chu/my_access_token=1"),
		).toEqual([]);
	});

	it("equivalence classes of a name's spelling: a name encoded in part, once or twice, is read as the cleaner cuts it", () => {
		const once = `https://manager.example/?access%5Ftoken=${fromTwo}#/bao-cao`;
		expect(accessTokensIn(once)).toEqual([fromTwo]);
		expect(addressWithoutTokens(once)).not.toContain(fromTwo);
		expect(
			accessTokensIn(
				`https://manager.example/#/x%2523access%255Ftoken%253D${fromTwo}`,
			),
		).toEqual([fromTwo]);
		// a broken escape stops the decoding, not the reading of what was already found
		expect(
			accessTokensIn(
				`https://manager.example/?access_token=${fromTwo}&q=%E0%A4%A`,
			),
		).toEqual([fromTwo]);
	});

	it("decision table, a listed issuer: one POST to that system's logout, scope local, with its key and the token", async () => {
		const send = answer();
		endSessionOf(fromTwo, listed, send);
		await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
		const [address, init] = send.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(address).toBe(
			"https://system-two.example/auth/v1/logout?scope=local",
		);
		expect(init.method).toBe("POST");
		const headers = new Headers(init.headers);
		expect(headers.get("apikey")).toBe(KEY_TWO);
		expect(headers.get("authorization")).toBe(`Bearer ${fromTwo}`);
		expect(init.body).toBeUndefined();
	});

	it.each([
		[
			"an Auth that is not listed",
			tokenOf("https://elsewhere.example/auth/v1"),
		],
		[
			"a listed host under another path",
			tokenOf("https://system-two.example/other/auth/v1"),
		],
		["a listed host over http", tokenOf("http://system-two.example/auth/v1")],
		["no JWT at all", "TOKENAAA111aaa"],
		["a JWT without an issuer", `${encode({})}.${encode({})}.c2ln`],
	])(
		"decision table, %s: nothing is sent anywhere (security)",
		(_name, token) => {
			const send = answer();
			endSessionOf(token, listed, send);
			expect(send).not.toHaveBeenCalled();
		},
	);

	it("security: with no listed system (the demo build) a token is dropped unread", () => {
		const send = answer();
		endSessionOf(fromTwo, [], send);
		expect(send).not.toHaveBeenCalled();
	});

	it("error guessing: a logout that cannot be sent does not break the page", async () => {
		const send = vi.fn(async () => {
			throw new TypeError("offline");
		});
		expect(() => endSessionOf(fromTwo, listed, send)).not.toThrow();
		await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
	});

	it.each([
		[
			"the fragment",
			(token: string) =>
				`/?system=p2#/mat-khau-moi#access_token=${token}&refresh_token=rrr&type=recovery`,
		],
		[
			"the query",
			(token: string) => `/?access_token=${token}&refresh_token=rrr`,
		],
		[
			"the fragment after an encoded '#'",
			(token: string) =>
				`/#/mat-khau-moi%23access_token=${token}&refresh_token=rrr`,
		],
	])(
		"security, decision table of where a token stands, %s: the address is cut, its session is ended once, and the page notes the link",
		async (_place, address) => {
			window.history.replaceState(null, "", address(fromTwo));
			const send = answer();
			expect(unusableLink.seen()).toBe(false);
			expect(forgetTokensInAddress(listed, window, send)).toBe(true);
			expect(window.location.href).not.toContain(fromTwo);
			expect(window.location.href).not.toMatch(/refresh_token|rrr/);
			await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
			expect((send.mock.calls[0] as unknown as [string])[0]).toBe(
				"https://system-two.example/auth/v1/logout?scope=local",
			);
			expect(unusableLink.seen()).toBe(true);
			// the address is clean now: a second run sends nothing more
			expect(forgetTokensInAddress(listed, window, send)).toBe(false);
			expect(send).toHaveBeenCalledTimes(1);
		},
	);

	it("state transition of the notice: Auth's refusal in the address is cut and noted, nothing is sent, and the notice can be dismissed", () => {
		window.history.replaceState(
			null,
			"",
			"/?system=p2&error=access_denied&error_code=otp_expired#error=access_denied&error_code=otp_expired",
		);
		const send = answer();
		const heard = vi.fn();
		const stop = unusableLink.subscribe(heard);
		expect(forgetTokensInAddress(listed, window, send)).toBe(true);
		expect(window.location.search).toBe("?system=p2");
		expect(window.location.hash).toBe("");
		expect(send).not.toHaveBeenCalled();
		expect(unusableLink.seen()).toBe(true);
		expect(heard).toHaveBeenCalledTimes(1);
		unusableLink.set(false);
		expect(unusableLink.seen()).toBe(false);
		expect(heard).toHaveBeenCalledTimes(2);
		stop();
	});

	it("equivalence partition: an ordinary address notes no link and sends nothing", () => {
		window.history.replaceState(null, "", "/?system=p2&code=abc#/mat-khau-moi");
		const send = answer();
		expect(forgetTokensInAddress(listed, window, send)).toBe(false);
		expect(unusableLink.seen()).toBe(false);
		expect(send).not.toHaveBeenCalled();
	});
});
