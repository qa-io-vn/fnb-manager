import { describe, expect, it, vi } from "vitest";
import type { CounterEnvironment } from "../env";
import {
	callbackOf,
	challengeOf,
	finishLogin,
	LOGIN_MAX_AGE_MS,
	LoginError,
	loginKeyOf,
	pairLogin,
	pinDigits,
	pinFormValid,
	pinLogin,
	returnAddress,
	signInMethods,
	startLogin,
} from "./zalo-login";

// counter:unit/zalo-login (ADR-066): the browser half of the web login. Equivalence classes of a return address
// (code and state, an error, a state without a code, nothing), the PKCE pair, the stored state compared at the
// callback (CSRF: none, another, expired at 10 minutes and one millisecond, the same), and the shapes sent.
// The key a started sign-in is kept under (decision table: the counter that returns x the one that started; security:
// another shop's counter in the same tab never reaches the verifier, nor removes it).

const ENV: CounterEnvironment = {
	supabaseUrl: "http://127.0.0.1:54321",
	publishableKey: "sb_publishable_synthetic",
	sessionUrl: "http://127.0.0.1:5767",
	checkoutUrl: "http://127.0.0.1:54321/functions/v1/checkout-order",
	brand: "brand-1",
};

/** the key this counter keeps a started sign-in under */
const LOGIN_KEY = loginKeyOf(ENV);

function memoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		clear: () => map.clear(),
		getItem: (key) => map.get(key) ?? null,
		key: () => null,
		removeItem: (key) => void map.delete(key),
		setItem: (key, value) => void map.set(key, value),
	};
}

function answer(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

describe("the return address", () => {
	it.each([
		["?code=abc&state=xyz", { code: "abc", state: "xyz" }],
		["?error=access_denied&state=xyz", { error: "access_denied" }],
		["?state=xyz", { error: "denied" }],
		["", null],
		["?lang=en", null],
	])("%s", (search, expected) => {
		expect(callbackOf(search)).toEqual(expected);
	});

	it("is the app's own address, never the page's query or hash", () => {
		expect(returnAddress({ origin: "https://counter.example.com" }, "/")).toBe(
			"https://counter.example.com/",
		);
	});

	it("is the build's folder on a host the manager app shares (issue #334)", () => {
		expect(
			returnAddress({ origin: "https://shop.example.com" }, "/repo/counter/"),
		).toBe("https://shop.example.com/repo/counter/");
	});
});

describe("starting and finishing", () => {
	it("sends the S256 challenge of a 43-character verifier and keeps the verifier with the state", async () => {
		const storage = memoryStorage();
		const fetch = vi.fn(
			async (_url: string | URL | Request, init?: RequestInit) => {
				const body = JSON.parse(String(init?.body));
				expect(body).toMatchObject({
					action: "start",
					brand: "brand-1",
					redirect_uri: "https://counter.example.com/",
				});
				expect(body.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
				return answer({
					status: "authorize",
					authorize_url: "https://zalo.example/authorize",
					state: "s".repeat(60),
				});
			},
		);
		const url = await startLogin(ENV, {
			location: { origin: "https://counter.example.com" },
			basePath: "/",
			storage,
			fetch: fetch as unknown as typeof globalThis.fetch,
			now: () => 1000,
		});
		expect(url).toBe("https://zalo.example/authorize");
		const pending = JSON.parse(storage.getItem(LOGIN_KEY) ?? "{}");
		expect(pending.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
		const sent = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
		expect(sent.code_challenge).toBe(await challengeOf(pending.verifier));
		expect(pending).toMatchObject({
			state: "s".repeat(60),
			redirect: "https://counter.example.com/",
			at: 1000,
		});
	});

	it("in a folder of a shared host, starts and finishes with the folder's address, the one the function's list holds (issue #334)", async () => {
		const storage = memoryStorage();
		const folder = "https://shop.example.com/repo/counter/";
		const sent: Record<string, unknown>[] = [];
		const fetch = vi.fn(
			async (_url: string | URL | Request, init?: RequestInit) => {
				const body = JSON.parse(String(init?.body));
				sent.push(body);
				return body.action === "start"
					? answer({
							status: "authorize",
							authorize_url: "https://zalo.example/authorize",
							state: "s".repeat(60),
						})
					: answer({ status: "unpaired", ticket: "t".repeat(60) });
			},
		);
		await startLogin(ENV, {
			// the page may have been opened with a file name or a query: the address does not follow it
			location: { origin: "https://shop.example.com" },
			basePath: "/repo/counter/",
			storage,
			fetch: fetch as unknown as typeof globalThis.fetch,
			now: () => 1000,
		});
		await finishLogin(
			ENV,
			{ code: "c", state: "s".repeat(60) },
			{ storage, fetch: fetch as never, now: () => 2000 },
		);
		expect(sent.map((body) => [body.action, body.redirect_uri])).toEqual([
			["start", folder],
			["callback", folder],
		]);
	});

	it("refuses a return it did not start, another state, or one older than ten minutes, before sending anything", async () => {
		const fetch = vi.fn();
		const cases: [string | null, number][] = [
			[null, 0],
			[
				JSON.stringify({
					verifier: "v".repeat(43),
					state: "other",
					redirect: "r",
					at: 0,
				}),
				0,
			],
			[
				JSON.stringify({
					verifier: "v".repeat(43),
					state: "mine",
					redirect: "r",
					at: 0,
				}),
				LOGIN_MAX_AGE_MS + 1,
			],
			["not json", 0],
		];
		for (const [stored, now] of cases) {
			const storage = memoryStorage();
			if (stored !== null) storage.setItem(LOGIN_KEY, stored);
			await expect(
				finishLogin(
					ENV,
					{ code: "c", state: "mine" },
					{ storage, fetch: fetch as never, now: () => now },
				),
			).rejects.toMatchObject({ code: "state_mismatch" });
			expect(storage.getItem(LOGIN_KEY)).toBeNull();
		}
		expect(fetch).not.toHaveBeenCalled();
	});

	it("sends the code, the state, the verifier and the same return address at ten minutes exactly", async () => {
		const storage = memoryStorage();
		storage.setItem(
			LOGIN_KEY,
			JSON.stringify({
				verifier: "v".repeat(43),
				state: "mine",
				redirect: "https://counter.example.com/",
				at: 0,
			}),
		);
		const fetch = vi.fn(async () =>
			answer({
				status: "unpaired",
				ticket: "t".repeat(60),
				notice: {
					version: "1",
					title: "T",
					body_markdown: "B",
					published_at: "x",
				},
			}),
		);
		const result = await finishLogin(
			ENV,
			{ code: "c", state: "mine" },
			{ storage, fetch: fetch as never, now: () => LOGIN_MAX_AGE_MS },
		);
		expect(result.status).toBe("unpaired");
		expect(
			JSON.parse(
				String(
					(fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body,
				),
			),
		).toEqual({
			action: "callback",
			redirect_uri: "https://counter.example.com/",
			code: "c",
			state: "mine",
			code_verifier: "v".repeat(43),
			brand: "brand-1",
		});
	});

	it("turns a refusal into a typed error and a broken network into 'network'", async () => {
		const storage = memoryStorage();
		storage.setItem(
			LOGIN_KEY,
			JSON.stringify({
				verifier: "v".repeat(43),
				state: "mine",
				redirect: "r",
				at: 0,
			}),
		);
		await expect(
			finishLogin(
				ENV,
				{ code: "c", state: "mine" },
				{
					storage,
					fetch: (async () => answer({ error: "state_refused" }, 401)) as never,
					now: () => 0,
				},
			),
		).rejects.toEqual(new LoginError("state_refused"));
		await expect(
			pairLogin(
				ENV,
				{ ticket: "t", pairingCode: "123456", notice: null },
				(async () => {
					throw new TypeError("Failed to fetch");
				}) as never,
			),
		).rejects.toMatchObject({ code: "network" });
	});

	it("pairs with the code and the notice acceptance, leaving out what is not given", async () => {
		const fetch = vi.fn(async () =>
			answer({ status: "notice_required", ticket: "t".repeat(60) }),
		);
		await pairLogin(
			ENV,
			{
				ticket: "t1",
				pairingCode: null,
				notice: { version: "2026-11-01", shownAt: "2026-11-28T00:00:00.000Z" },
			},
			fetch as never,
		);
		expect(
			JSON.parse(
				String(
					(fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body,
				),
			),
		).toEqual({
			action: "pair",
			ticket: "t1",
			notice: { version: "2026-11-01", shown_at: "2026-11-28T00:00:00.000Z" },
			brand: "brand-1",
		});
	});
});

// counter:unit/pin-login (ADR-087): the email and PIN sign-in's browser half. Boundary values of the PIN (3, 4, 6, 7
// digits) and partitions of the email; the shapes sent (trimmed lower-case email, the notice only when accepted); the
// answers mapped (bound, notice_required without a ticket, a refusal, a lock with its seconds); the methods asked or
// fixed by the build.
describe("the email and PIN sign-in", () => {
	it.each([
		["staff@example.com", "135", false],
		["staff@example.com", "1357", true],
		["staff@example.com", "135792", true],
		["staff@example.com", "1357924", false],
		["staff@example.com", "13a7", false],
		["", "1357", false],
		["staff.example.com", "1357", false],
		["  Staff@Example.com ", "1357", true],
		[`${"a".repeat(250)}@example.com`, "1357", false],
	])("the form %j with PIN %j may be sent: %s", (email, pin, expected) => {
		expect(pinFormValid(email, pin)).toBe(expected);
	});

	it.each([
		["12a4", "124"],
		["1357924", "135792"],
		[" 1 3 5 7 ", "1357"],
		["", ""],
	])("the PIN field keeps the digits of %j: %j", (typed, kept) => {
		expect(pinDigits(typed)).toBe(kept);
	});

	it("sends the action, the brand, the email trimmed in lower case and the PIN", async () => {
		const fetchMock = vi.fn(async () =>
			answer({
				status: "bound",
				access_token: "a",
				refresh_token: "r",
				expires_at: 1,
				member: {
					display_name: "x",
					role: "staff",
					stores: [],
					store_ids: null,
					tenant_id: "t",
				},
			}),
		);
		const result = await pinLogin(
			ENV,
			{ email: " Staff@Example.com ", pin: "1357" },
			fetchMock as unknown as typeof fetch,
		);
		expect(result.status).toBe("bound");
		const [, init] = fetchMock.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(JSON.parse(String(init.body))).toEqual({
			action: "pin",
			email: "staff@example.com",
			pin: "1357",
			brand: "brand-1",
		});
	});

	it("sends the notice only when accepted, and takes a notice answer without a ticket", async () => {
		const fetchMock = vi.fn(async () =>
			answer({
				status: "notice_required",
				notice: {
					version: "n-1",
					title: "t",
					body_markdown: "b",
					published_at: "2026-11-01T00:00:00Z",
				},
			}),
		);
		const result = await pinLogin(
			ENV,
			{
				email: "a@example.com",
				pin: "1357",
				notice: { version: "n-1", shownAt: "2026-11-28T03:00:00.000Z" },
			},
			fetchMock as unknown as typeof fetch,
		);
		expect(result.status).toBe("notice_required");
		const [, init] = fetchMock.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(JSON.parse(String(init.body)).notice).toEqual({
			version: "n-1",
			shown_at: "2026-11-28T03:00:00.000Z",
		});
	});

	it("names a refusal pin_refused and a lock pin_locked with its seconds", async () => {
		await expect(
			pinLogin(ENV, { email: "a@example.com", pin: "1357" }, (async () =>
				answer({ error: "pin_refused" }, 401)) as unknown as typeof fetch),
		).rejects.toMatchObject({ code: "pin_refused" });
		await expect(
			pinLogin(ENV, { email: "a@example.com", pin: "1357" }, (async () =>
				answer(
					{ error: "locked", retry_after: 840 },
					429,
				)) as unknown as typeof fetch),
		).rejects.toMatchObject({ code: "pin_locked", retryAfter: 840 });
		await expect(
			pinLogin(ENV, { email: "a@example.com", pin: "1357" }, (async () => {
				throw new TypeError("offline");
			}) as unknown as typeof fetch),
		).rejects.toBeInstanceOf(LoginError);
	});

	it("asks the function for the methods, fixes them by the build, and offers both when it cannot ask", async () => {
		expect(
			await signInMethods(ENV, (async () =>
				answer({
					status: "methods",
					zalo: false,
					pin: true,
				})) as unknown as typeof fetch),
		).toEqual({ zalo: false, pin: true });
		expect(
			await signInMethods({ ...ENV, signInMethods: "pin" }, (async () => {
				throw new Error("not asked");
			}) as unknown as typeof fetch),
		).toEqual({ zalo: false, pin: true });
		expect(await signInMethods({ ...ENV, signInMethods: "zalo" })).toEqual({
			zalo: true,
			pin: false,
		});
		expect(
			await signInMethods(ENV, (async () => {
				throw new TypeError("offline");
			}) as unknown as typeof fetch),
		).toEqual({ zalo: true, pin: true });
	});
});

describe("the key of a started sign-in (two shops' counters in one tab of one host)", () => {
	const PENDING = JSON.stringify({
		verifier: "v".repeat(43),
		state: "mine",
		redirect: "https://shops.example.com/shop-a-quay/",
		at: 0,
	});
	const unpaired = () =>
		answer({
			status: "unpaired",
			ticket: "t".repeat(60),
			notice: {
				version: "1",
				title: "T",
				body_markdown: "B",
				published_at: "x",
			},
		});

	// equivalence partitioning: a system that is named, one that is left out, and the brand
	it("names the system and the brand, as the counter's other keys do", () => {
		expect(loginKeyOf(ENV)).toBe("fnb-counter-login.default.brand-1");
		expect(loginKeyOf({ systemId: "p2", brand: "brand-2" })).toBe(
			"fnb-counter-login.p2.brand-2",
		);
		expect(loginKeyOf({ ...ENV, brand: "brand-2" })).not.toBe(loginKeyOf(ENV));
		expect(loginKeyOf({ ...ENV, systemId: "p2" })).not.toBe(loginKeyOf(ENV));
	});

	// decision table: who returns (the counter that started, another brand's, another system's) x the same state
	it.each([
		["another shop's counter", { ...ENV, brand: "brand-2" }],
		["another system's counter", { ...ENV, systemId: "p2" }],
	])(
		"a return at %s neither reads nor removes what this counter started (security)",
		async (_, other) => {
			const storage = memoryStorage();
			storage.setItem(loginKeyOf(ENV), PENDING);
			const fetch = vi.fn(async () => unpaired());
			// the same state on the address: only the key keeps the other counter from the verifier
			await expect(
				finishLogin(
					other,
					{ code: "c", state: "mine" },
					{ storage, fetch: fetch as never, now: () => 0 },
				),
			).rejects.toMatchObject({ code: "state_mismatch" });
			expect(fetch).not.toHaveBeenCalled();
			expect(storage.getItem(loginKeyOf(ENV))).toBe(PENDING);
			// state transition: the counter that started it still finishes, once
			const result = await finishLogin(
				ENV,
				{ code: "c", state: "mine" },
				{ storage, fetch: fetch as never, now: () => 0 },
			);
			expect(result.status).toBe("unpaired");
			expect(storage.getItem(loginKeyOf(ENV))).toBeNull();
		},
	);

	it("keeps what it starts under its own key and leaves another counter's started sign-in where it is", async () => {
		const storage = memoryStorage();
		const other = loginKeyOf({ ...ENV, brand: "brand-2" });
		storage.setItem(other, PENDING);
		const fetch = vi.fn(async () =>
			answer({
				status: "authorize",
				authorize_url: "https://zalo.example/authorize",
				state: "s".repeat(60),
			}),
		);
		await startLogin(ENV, {
			location: { origin: "https://shops.example.com" },
			basePath: "/shop-b-quay/",
			storage,
			fetch: fetch as unknown as typeof globalThis.fetch,
			now: () => 1000,
		});
		expect(storage.getItem(other)).toBe(PENDING);
		expect(JSON.parse(storage.getItem(loginKeyOf(ENV)) ?? "{}")).toMatchObject({
			redirect: "https://shops.example.com/shop-b-quay/",
		});
	});

	it("does not read a sign-in started under the name of before, which named no counter", async () => {
		const storage = memoryStorage();
		storage.setItem("fnb-counter-login", PENDING);
		const fetch = vi.fn(async () => unpaired());
		await expect(
			finishLogin(
				ENV,
				{ code: "c", state: "mine" },
				{ storage, fetch: fetch as never, now: () => 0 },
			),
		).rejects.toMatchObject({ code: "state_mismatch" });
		expect(fetch).not.toHaveBeenCalled();
	});
});
