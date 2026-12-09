import { afterEach, describe, expect, it, vi } from "vitest";
import {
	adoptLegacySession,
	createSystemClient,
	ForeignRequestError,
	forgetEveryStoredSession,
	forgetStoredSession,
	guardedFetch,
	hasStoredSession,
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

describe("the session saved before the list (upgrade, design 1.3)", () => {
	const legacy = system("p1", "https://abc.supabase.co", true);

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
