import { afterEach, describe, expect, it, vi } from "vitest";
import {
	adoptLegacySession,
	createSystemClient,
	ForeignRequestError,
	forgetEveryStoredSession,
	forgetStoredSession,
	forgetUnlistedSessions,
	guardedFetch,
	hasStoredSession,
	tokenClaim,
} from "./supabase";
import type { SystemEntry } from "./systems";

function jwt(payload: Record<string, unknown>): string {
	const encode = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${encode({ alg: "HS256" })}.${encode(payload)}.signature`;
}

function system(id: string, url: string, legacy = false): SystemEntry {
	return {
		id,
		label: id,
		url,
		publishableKey: `sb_publishable_${id}xxxxxxxx`,
		defaultTenantId: null,
		accent: null,
		legacy,
	};
}

const p1 = system("p1", "http://127.0.0.1:57321");
const p2 = system("p2", "http://127.0.0.1:57421");
const tokenOf = (target: SystemEntry) =>
	jwt({ iss: `${target.url}/auth/v1`, sub: "u1", role: "authenticated" });

afterEach(() => window.localStorage.clear());

describe("guardedFetch (security S1)", () => {
	const ok = () => vi.fn(async () => new Response("{}"));

	it("sends a request to its own system with its own token", async () => {
		const base = ok();
		await guardedFetch(p1, base)(`${p1.url}/rest/v1/tenants`, {
			headers: { Authorization: `Bearer ${tokenOf(p1)}` },
		});
		expect(base).toHaveBeenCalledOnce();
	});

	it("sends a request that carries only the publishable key", async () => {
		const base = ok();
		await guardedFetch(p1, base)(`${p1.url}/auth/v1/token`, {
			headers: new Headers({ Authorization: `Bearer ${p1.publishableKey}` }),
		});
		expect(base).toHaveBeenCalledOnce();
	});

	it("sends a request without a bearer", async () => {
		const base = ok();
		await guardedFetch(p1, base)(`${p1.url}/auth/v1/settings`);
		expect(base).toHaveBeenCalledOnce();
	});

	it("throws on a forged token of another system, and nothing is sent", async () => {
		const base = ok();
		await expect(
			guardedFetch(p1, base)(`${p1.url}/rest/v1/tenants`, {
				headers: { Authorization: `Bearer ${tokenOf(p2)}` },
			}),
		).rejects.toBeInstanceOf(ForeignRequestError);
		expect(base).not.toHaveBeenCalled();
	});

	it("throws on the other system's publishable key", async () => {
		const base = ok();
		await expect(
			guardedFetch(p1, base)(`${p1.url}/rest/v1/tenants`, {
				headers: { Authorization: `Bearer ${p2.publishableKey}` },
			}),
		).rejects.toThrow(/another system/);
		expect(base).not.toHaveBeenCalled();
	});

	it("throws on a bearer that is no token at all", async () => {
		const base = ok();
		await expect(
			guardedFetch(p1, base)(`${p1.url}/rest/v1/x`, {
				headers: { Authorization: "Bearer not-a-token" },
			}),
		).rejects.toBeInstanceOf(ForeignRequestError);
		expect(base).not.toHaveBeenCalled();
	});

	it("throws on a request to another system's address, even with its own token", async () => {
		const base = ok();
		await expect(
			guardedFetch(p1, base)(`${p2.url}/rest/v1/tenants`, {
				headers: { Authorization: `Bearer ${tokenOf(p1)}` },
			}),
		).rejects.toThrow(/address/);
		expect(base).not.toHaveBeenCalled();
	});

	it("reads the headers of a Request object", async () => {
		const base = ok();
		const request = new Request(`${p1.url}/rest/v1/x`, {
			headers: { Authorization: `Bearer ${tokenOf(p2)}` },
		});
		await expect(guardedFetch(p1, base)(request)).rejects.toBeInstanceOf(
			ForeignRequestError,
		);
		expect(base).not.toHaveBeenCalled();
	});
});

describe("stored sessions per system", () => {
	const stored = (target: SystemEntry, userId: string) =>
		JSON.stringify({
			access_token: tokenOf(target),
			refresh_token: "r",
			token_type: "bearer",
			expires_in: 3600,
			expires_at: Math.floor(Date.now() / 1000) + 3600,
			user: { id: userId, aud: "authenticated" },
		});

	it("a system's client reads its own session and never the other's", async () => {
		window.localStorage.setItem("fnb.auth.p1", stored(p1, "user-of-p1"));
		const [one, two] = await Promise.all([
			createSystemClient(p1),
			createSystemClient(p2),
		]);
		const [first, second] = await Promise.all([
			one.auth.getSession(),
			two.auth.getSession(),
		]);
		expect(first.data.session?.user.id).toBe("user-of-p1");
		expect(second.data.session).toBeNull();
		await one.auth.stopAutoRefresh();
		await two.auth.stopAutoRefresh();
	});

	it("forgets one system's keys and keeps the other's", () => {
		for (const key of [
			"fnb.auth.p1",
			"fnb.auth.p1-code-verifier",
			"fnb.auth.p1-flow-abcdef0123456789-code-verifier",
			"fnb.auth.p1-user",
			"fnb.auth.p10",
			"fnb.auth.p2",
		]) {
			window.localStorage.setItem(key, "x");
		}
		forgetStoredSession(p1);
		expect(hasStoredSession(p1)).toBe(false);
		expect(Object.keys(window.localStorage).sort()).toEqual([
			"fnb.auth.p10",
			"fnb.auth.p2",
		]);
		expect(hasStoredSession(p2)).toBe(true);
	});

	it("forgets p1 and keeps every key of p1-b, whose id starts with p1 and a hyphen (S6)", () => {
		const p1b = system("p1-b", "http://127.0.0.1:57521");
		const own = [
			"fnb.auth.p1",
			"fnb.auth.p1-code-verifier",
			"fnb.auth.p1-flows-code-verifier",
			"fnb.auth.p1-flow-0123456789abcdef0123456789abcdef-code-verifier",
			"fnb.auth.p1-user",
		];
		const kept = [
			"fnb.auth.p1-b",
			"fnb.auth.p1-b-code-verifier",
			"fnb.auth.p1-b-flows-code-verifier",
			"fnb.auth.p1-b-flow-0123456789abcdef0123456789abcdef-code-verifier",
			"fnb.auth.p1-b-user",
			"fnb.auth.p1-flow-short-code-verifier",
			"fnb.auth.p1-other",
		];
		for (const key of [...own, ...kept]) window.localStorage.setItem(key, "x");
		forgetStoredSession(p1);
		expect(Object.keys(window.localStorage).sort()).toEqual([...kept].sort());
		expect(hasStoredSession(p1)).toBe(false);
		expect(hasStoredSession(p1b)).toBe(true);
	});

	it("forgets p1-b and keeps p1's keys", () => {
		const p1b = system("p1-b", "http://127.0.0.1:57521");
		for (const key of [
			"fnb.auth.p1",
			"fnb.auth.p1-user",
			"fnb.auth.p1-b",
			"fnb.auth.p1-b-user",
		]) {
			window.localStorage.setItem(key, "x");
		}
		forgetStoredSession(p1b);
		expect(Object.keys(window.localStorage).sort()).toEqual([
			"fnb.auth.p1",
			"fnb.auth.p1-user",
		]);
	});

	it("sign-out of all removes every fnb.auth key, also of a system no longer listed", () => {
		window.localStorage.setItem("fnb.auth.p1", "x");
		window.localStorage.setItem("fnb.auth.gone", "x");
		window.localStorage.setItem("fnb.preferences.v2", "{}");
		forgetEveryStoredSession();
		expect(window.localStorage.getItem("fnb.auth.p1")).toBeNull();
		expect(window.localStorage.getItem("fnb.auth.gone")).toBeNull();
		expect(window.localStorage.getItem("fnb.preferences.v2")).toBe("{}");
	});
});

/**
 * Security (ADR-088): Auth answers an invitation with tokens in the fragment, since an invitation cannot use PKCE.
 * No client reads them, so a link alone signs nobody in and a crafted link cannot plant its sender's session.
 * Equivalence partitions of the link: an invitation and a recovery without PKCE, both at the page's root, the one
 * place where supabase-js would look for tokens. Tokens after a route (#/mat-khau-moi#access_token=…) are a shape
 * supabase-js never reads, so that partition is pinned where it can fail: by the provider
 * (session-provider.test.tsx) and by the address clean-up (system-link.test.ts).
 */
describe("tokens in the address (an invitation's link)", () => {
	const fragment = (type: string) =>
		`access_token=${tokenOf(p2)}&expires_at=4102444800&expires_in=3600&refresh_token=r&token_type=bearer&type=${type}`;

	afterEach(() => {
		window.history.replaceState(null, "", "/");
		vi.unstubAllGlobals();
	});

	it.each([
		[
			"an invitation at the page's root",
			() => `/?system=p2#${fragment("invite")}`,
		],
		["a recovery without PKCE", () => `/#${fragment("recovery")}`],
	])(
		"%s: the system's client stays signed out, stores nothing and asks Auth nothing",
		async (_name, address) => {
			const fetched = vi.fn(async () => new Response("{}"));
			vi.stubGlobal("fetch", fetched);
			window.history.replaceState(null, "", address());
			const client = await createSystemClient(p2);
			const { data } = await client.auth.getSession();
			expect(data.session).toBeNull();
			expect(fetched).not.toHaveBeenCalled();
			expect(hasStoredSession(p2)).toBe(false);
			expect(Object.keys(window.localStorage)).toEqual([]);
			await client.auth.stopAutoRefresh();
		},
	);
});

/**
 * The two client options behind rule S2 and ADR-088. Each case fails when its option flips, which a mutation run
 * showed (detectSessionInUrl true; flowType implicit): the cases above pass under either change alone.
 * ISTQB: error guessing (a code meant for another system in the address while a client is created on a device that
 * holds a verifier) and a use case (the reset request of the page).
 */
describe("the client's options: no code is taken from the address, and a reset uses PKCE (S2)", () => {
	afterEach(() => {
		window.history.replaceState(null, "", "/");
		vi.unstubAllGlobals();
	});

	it("S2: a client created while another system's ?code= stands in the address asks Auth nothing and keeps its own verifier", async () => {
		const fetched = vi.fn(async () => new Response("{}", { status: 400 }));
		vi.stubGlobal("fetch", fetched);
		const verifier = JSON.stringify("verifier-of-p1/recovery");
		window.localStorage.setItem("fnb.auth.p1-code-verifier", verifier);
		window.history.replaceState(null, "", "/?system=p2&code=code-of-p2");
		const client = await createSystemClient(p1);
		const { data } = await client.auth.getSession();
		expect(data.session).toBeNull();
		expect(fetched).not.toHaveBeenCalled();
		expect(window.localStorage.getItem("fnb.auth.p1-code-verifier")).toBe(
			verifier,
		);
		expect(window.location.search).toBe("?system=p2&code=code-of-p2");
		await client.auth.stopAutoRefresh();
	});

	it("a reset the page asks for carries a PKCE challenge, and its verifier is kept under this system's key only", async () => {
		const requests: { url: string; body: string }[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				requests.push({
					url: String(input),
					body: typeof init?.body === "string" ? init.body : "",
				});
				return new Response("{}", {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}),
		);
		const client = await createSystemClient(p2);
		const address = ["member", "example.test"].join("@");
		const { error } = await client.auth.resetPasswordForEmail(address, {
			redirectTo: "https://manager.example/?system=p2#/mat-khau-moi",
		});
		expect(error).toBeNull();
		expect(requests).toHaveLength(1);
		const [request] = requests;
		expect(request?.url.startsWith(`${p2.url}/auth/v1/recover?`)).toBe(true);
		const body = JSON.parse(request?.body ?? "{}") as Record<string, unknown>;
		expect(typeof body.code_challenge).toBe("string");
		expect(String(body.code_challenge).length).toBeGreaterThanOrEqual(43);
		expect(["s256", "plain"]).toContain(body.code_challenge_method);
		const keys = Object.keys(window.localStorage);
		expect(keys.some((key) => key.endsWith("code-verifier"))).toBe(true);
		expect(keys.every((key) => key.startsWith("fnb.auth.p2-"))).toBe(true);
		await client.auth.stopAutoRefresh();
	});
});

/**
 * A reset request and the code that answers it (the finding: any link with a code used up the one stored verifier,
 * so the member's own link then failed). auth-js keeps one verifier per request and writes the request's id into
 * the return address; the page hands that id back with the code. ISTQB: a use case (ask, a stranger's link first,
 * then the member's own), a state transition of the stored verifiers (two requests, the older e-mail opened first),
 * and error guessing (a code without any id).
 */
describe("a reset request keeps its own verifier until its own code comes back", () => {
	afterEach(() => {
		window.history.replaceState(null, "", "/");
		vi.unstubAllGlobals();
	});

	interface Sent {
		readonly url: string;
		readonly body: Record<string, unknown>;
	}

	function refusingAuth(): Sent[] {
		const sent: Sent[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				sent.push({
					url,
					body: JSON.parse(
						typeof init?.body === "string" ? init.body : "{}",
					) as Record<string, unknown>,
				});
				// the recovery request is accepted; every code is refused, which is enough to see what was sent
				return new Response(
					url.includes("/token?")
						? JSON.stringify({ code: "flow_state_not_found", message: "x" })
						: "{}",
					{
						status: url.includes("/token?") ? 404 : 200,
						headers: { "content-type": "application/json" },
					},
				);
			}),
		);
		return sent;
	}

	const flowOf = (request: Sent | undefined) =>
		new URL(
			new URL(request?.url ?? "").searchParams.get("redirect_to") ?? "",
		).searchParams.get("sb_flow_id") ?? "";
	const verifierOf = (flowId: string) =>
		String(
			JSON.parse(
				window.localStorage.getItem(
					`fnb.auth.p2-flow-${flowId}-code-verifier`,
				) ?? '""',
			),
		).split("/")[0] ?? "";
	const address = ["member", "example.test"].join("@");
	const redirectTo = "https://manager.example/?system=p2#/mat-khau-moi";

	it("use case, a reset is requested: the request's id travels in the return address, beside ?system= and before the route", async () => {
		const sent = refusingAuth();
		const client = await createSystemClient(p2);
		await client.auth.resetPasswordForEmail(address, { redirectTo });
		const returned = new URL(
			new URL(sent[0]?.url ?? "").searchParams.get("redirect_to") ?? "",
		);
		expect(returned.origin).toBe("https://manager.example");
		expect(returned.searchParams.get("system")).toBe("p2");
		expect(returned.searchParams.get("sb_flow_id")).toMatch(
			/^[A-Za-z0-9_-]{8,64}$/,
		);
		expect(returned.hash).toBe("#/mat-khau-moi");
		await client.auth.stopAutoRefresh();
	});

	it("security: a link with any other code, opened first, does not use up the verifier of the member's own request", async () => {
		const sent = refusingAuth();
		const client = await createSystemClient(p2);
		await client.auth.resetPasswordForEmail(address, { redirectTo });
		const flowId = flowOf(sent[0]);
		const verifier = verifierOf(flowId);
		expect(verifier.length).toBeGreaterThanOrEqual(43);
		// someone sends the member a link with a code of their own: no id of a request of this device
		const stranger = await client.auth.exchangeCodeForSession("a-code");
		expect(stranger.error).not.toBeNull();
		expect(verifierOf(flowId)).toBe(verifier);
		// the member's own link: the code goes to Auth with the verifier of the request it answers
		await client.auth.exchangeCodeForSession("the-members-code", { flowId });
		const own = sent.filter((request) => request.url.includes("/token?"));
		expect(own.at(-1)?.body).toEqual({
			auth_code: "the-members-code",
			code_verifier: verifier,
		});
		await client.auth.stopAutoRefresh();
	});

	it("state transition: asked twice, the older e-mail opened first still finds its own verifier, and the newer one keeps its own", async () => {
		const sent = refusingAuth();
		const client = await createSystemClient(p2);
		await client.auth.resetPasswordForEmail(address, { redirectTo });
		await client.auth.resetPasswordForEmail(address, { redirectTo });
		const [older, newer] = [flowOf(sent[0]), flowOf(sent[1])];
		expect(older).not.toBe(newer);
		const [olderVerifier, newerVerifier] = [
			verifierOf(older),
			verifierOf(newer),
		];
		await client.auth.exchangeCodeForSession("older-code", { flowId: older });
		await client.auth.exchangeCodeForSession("newer-code", { flowId: newer });
		const bodies = sent
			.filter((request) => request.url.includes("/token?"))
			.map((request) => request.body);
		expect(bodies).toEqual([
			{ auth_code: "older-code", code_verifier: olderVerifier },
			{ auth_code: "newer-code", code_verifier: newerVerifier },
		]);
		await client.auth.stopAutoRefresh();
	});

	it("error guessing: an id that no request of this device has asks Auth nothing", async () => {
		const sent = refusingAuth();
		const client = await createSystemClient(p2);
		await client.auth.resetPasswordForEmail(address, { redirectTo });
		const { error } = await client.auth.exchangeCodeForSession("a-code", {
			flowId: "ffffffffffffffff",
		});
		expect(error).not.toBeNull();
		expect(sent.filter((request) => request.url.includes("/token?"))).toEqual(
			[],
		);
		expect(verifierOf(flowOf(sent[0])).length).toBeGreaterThanOrEqual(43);
		await client.auth.stopAutoRefresh();
	});
});

/**
 * Sessions under keys the running build has no system for (the finding: they stayed on the device and no sign-out
 * of that build removed them). ISTQB decision table: {build: one system, a list with the single project's entry, a
 * list without it, the demo build} × {key: this build's own, another id's, supabase-js's own key of the single
 * project}; security: a dropped session is ended only at an Auth the build knows, and keys of another prefix or of
 * the counter are never touched.
 */
describe("sessions the build has no system for leave the device at start", () => {
	const single = {
		url: "https://abc.supabase.co",
		publishableKey: "sb_publishable_AbCdEfGh12345678",
	};
	const one: SystemEntry = {
		...system("default", single.url, true),
		publishableKey: single.publishableKey,
	};
	const stored = (target: { url: string }) =>
		JSON.stringify({
			access_token: jwt({ iss: `${target.url}/auth/v1`, session_id: "s" }),
			refresh_token: "r",
		});
	const keys = () => Object.keys(window.localStorage).sort();

	it("decision table, the page of one system: it drops every fnb.auth.* key, ends the session of its own project and only removes the other", () => {
		const other = system("p2", "https://other.supabase.co");
		window.localStorage.setItem("sb-abc-auth-token", stored(single));
		window.localStorage.setItem("fnb.auth.p1", stored(single));
		window.localStorage.setItem("fnb.auth.p1-user", "{}");
		window.localStorage.setItem("fnb.auth.p2", stored(other));
		window.localStorage.setItem("fnb.auth.p2-code-verifier", '"v"');
		window.localStorage.setItem("fnb.preferences.v2", "{}");
		window.localStorage.setItem("fnb-counter-auth.p1", stored(single));
		const end = vi.fn();
		expect(forgetUnlistedSessions([one], single, end)).toBe(4);
		expect(keys()).toEqual([
			"fnb-counter-auth.p1",
			"fnb.preferences.v2",
			"sb-abc-auth-token",
		]);
		// both tokens are handed over with the Auths this build knows: only its own project is among them
		expect(end).toHaveBeenCalledTimes(2);
		for (const [token, known] of end.mock.calls as [
			string,
			{ url: string }[],
		][]) {
			expect(typeof token).toBe("string");
			expect(known.map((auth) => auth.url)).toEqual([single.url, single.url]);
		}
	});

	it("decision table, a list with the single project's entry: both listed sessions stay, and the session still under supabase-js's key (it is adopted later)", () => {
		const listed = [
			system("p1", single.url, true),
			system("p2", "https://other.supabase.co"),
		];
		window.localStorage.setItem("sb-abc-auth-token", stored(single));
		window.localStorage.setItem(
			"fnb.auth.p2",
			stored(listed[1] as SystemEntry),
		);
		window.localStorage.setItem(
			"fnb.auth.p2-flow-aaaaaaaabbbbbbbb-code-verifier",
			'"v"',
		);
		const end = vi.fn();
		expect(forgetUnlistedSessions(listed, single, end)).toBe(0);
		expect(keys()).toHaveLength(3);
		expect(end).not.toHaveBeenCalled();
	});

	it("decision table, a list without the single project's entry: that project's session under supabase-js's key is dropped, and a system that left the list", () => {
		const listed = [
			system("p2", "https://other.supabase.co"),
			system("p3", "https://third.supabase.co"),
		];
		window.localStorage.setItem("sb-abc-auth-token", stored(single));
		window.localStorage.setItem("sb-abc-auth-token-code-verifier", '"v"');
		window.localStorage.setItem(
			"fnb.auth.p2",
			stored(listed[0] as SystemEntry),
		);
		window.localStorage.setItem(
			"fnb.auth.p9",
			stored({ url: "https://gone.supabase.co" }),
		);
		window.localStorage.setItem("sb-zzz-auth-token", "another app's");
		const end = vi.fn();
		expect(forgetUnlistedSessions(listed, single, end)).toBe(3);
		expect(keys()).toEqual(["fnb.auth.p2", "sb-zzz-auth-token"]);
		expect(end).toHaveBeenCalledTimes(2);
	});

	it("security: system ids may hold a hyphen, so p1-b's keys are not p1's and stay when p1-b is listed", () => {
		const listed = [
			system("p1", single.url, true),
			system("p1-b", "https://other.supabase.co"),
		];
		window.localStorage.setItem(
			"fnb.auth.p1-b",
			stored(listed[1] as SystemEntry),
		);
		window.localStorage.setItem("fnb.auth.p1-b-user", "{}");
		expect(forgetUnlistedSessions(listed, single, vi.fn())).toBe(0);
		expect(
			forgetUnlistedSessions([listed[0] as SystemEntry], single, vi.fn()),
		).toBe(2);
		expect(keys()).toEqual([]);
	});

	it("error guessing: the demo build (no system) touches nothing, and a stored value that is no session is removed without a token", () => {
		window.localStorage.setItem("fnb.auth.p1", stored(single));
		const end = vi.fn();
		expect(forgetUnlistedSessions([], null, end)).toBe(0);
		expect(keys()).toEqual(["fnb.auth.p1"]);
		window.localStorage.setItem("fnb.auth.p1", "{not json");
		expect(forgetUnlistedSessions([one], single, end)).toBe(1);
		expect(end).not.toHaveBeenCalled();
		expect(keys()).toEqual([]);
	});
});

describe("a token's claims, read and never verified (error guessing)", () => {
	it.each([
		[
			jwt({ iss: "https://a.example/auth/v1", session_id: "s-1" }),
			"session_id",
			"s-1",
		],
		[jwt({ iss: "https://a.example/auth/v1" }), "session_id", null],
		[jwt({ session_id: 7 }), "session_id", null],
		["not-a-token", "iss", null],
		["a.b.c", "iss", null],
		["", "iss", null],
	])(
		"equivalence partitions of a token's claim: tokenClaim(%s, %s) is %s",
		(token, name, expected) => {
			expect(tokenClaim(token, name)).toBe(expected);
		},
	);
});

describe("the session saved before the list (upgrade, design 1.3)", () => {
	const legacy = system("p1", "https://abc.supabase.co", true);

	it("equivalence partition: before its first use the single project's entry already counts as signed in on this device, and no other entry does", () => {
		expect(hasStoredSession(legacy)).toBe(false);
		window.localStorage.setItem("sb-abc-auth-token", "session");
		expect(hasStoredSession(legacy)).toBe(true);
		// an entry of the same URL that is not marked, and the page of one system itself, read their own key only
		expect(hasStoredSession({ ...legacy, legacy: false })).toBe(false);
		expect(hasStoredSession(system("p2", "https://other.supabase.co"))).toBe(
			false,
		);
		expect(
			hasStoredSession(system("default", "https://abc.supabase.co", true)),
		).toBe(true);
	});

	it("moves to the listed system's key once, so nobody is signed out", () => {
		window.localStorage.setItem("sb-abc-auth-token", "session");
		window.localStorage.setItem("sb-abc-auth-token-code-verifier", "verifier");
		window.localStorage.setItem("sb-abc-auth-token-user", "user");
		adoptLegacySession(legacy);
		expect(window.localStorage.getItem("fnb.auth.p1")).toBe("session");
		expect(window.localStorage.getItem("fnb.auth.p1-code-verifier")).toBe(
			"verifier",
		);
		expect(window.localStorage.getItem("fnb.auth.p1-user")).toBe("user");
		expect(
			Object.keys(window.localStorage).filter((key) => key.startsWith("sb-")),
		).toEqual([]);
	});

	it("never overwrites a session the listed system already has", () => {
		window.localStorage.setItem("sb-abc-auth-token", "old");
		window.localStorage.setItem("fnb.auth.p1", "new");
		adoptLegacySession(legacy);
		expect(window.localStorage.getItem("fnb.auth.p1")).toBe("new");
	});

	it("leaves a system that was not the single project alone", () => {
		window.localStorage.setItem("sb-abc-auth-token", "old");
		adoptLegacySession({ ...legacy, legacy: false });
		expect(window.localStorage.getItem("fnb.auth.p1")).toBeNull();
		expect(window.localStorage.getItem("sb-abc-auth-token")).toBe("old");
	});
});
