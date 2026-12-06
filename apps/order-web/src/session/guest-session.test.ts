import { describe, expect, it, vi } from "vitest";
import { prefixedStorage } from "../storage";
import {
	DEVICE,
	fakeToken,
	GUEST_ID,
	guestToken,
	TENANT_ID,
} from "../test/tokens";
import {
	canProve,
	type GuestSession,
	mintGuestSession,
	nextStep,
	readMintAnswer,
	readStoredSession,
	refreshGuestSession,
	SESSION_KEY,
	storedDevice,
	storeSession,
	tokenClaims,
} from "./guest-session";

const NOW = Date.UTC(2026, 11, 6, 3, 0, 0);
const HOUR = 3_600_000;

function session(overrides: Partial<GuestSession> = {}): GuestSession {
	return {
		accessToken: guestToken(),
		refreshToken: "refresh-1",
		expiresAt: Math.floor(NOW / 1000) + 3600,
		gateExpiresAt: NOW + 12 * HOUR,
		store: "s1",
		mode: "delivery",
		table: null,
		userId: GUEST_ID,
		tenantId: TENANT_ID,
		...overrides,
	};
}

describe("tokenClaims", () => {
	it("reads a web guest's login and tenant", () => {
		expect(tokenClaims(guestToken())).toEqual({
			userId: GUEST_ID,
			tenantId: TENANT_ID,
		});
	});
	it.each([
		[
			"a Zalo customer's token",
			fakeToken({
				sub: GUEST_ID,
				app_metadata: { tenant_id: TENANT_ID, channel: "zalo" },
			}),
		],
		[
			"no tenant",
			fakeToken({ sub: GUEST_ID, app_metadata: { channel: "web" } }),
		],
		[
			"no subject",
			fakeToken({ app_metadata: { tenant_id: TENANT_ID, channel: "web" } }),
		],
		["not a JWT", "abc"],
		["a payload that is not JSON", "a.bm90IGpzb24.c"],
	])("refuses %s", (_name, token) => {
		expect(tokenClaims(token)).toBeNull();
	});
});

describe("the kept session", () => {
	it("round-trips without the login or the tenant written", () => {
		const storage = prefixedStorage("brand-1", window.localStorage);
		storeSession(storage, session());
		const raw = storage.getItem(SESSION_KEY);
		expect(JSON.parse(raw ?? "{}")).not.toHaveProperty("userId");
		expect(readStoredSession(raw)).toEqual(session());
		storeSession(storage, null);
		expect(storage.getItem(SESSION_KEY)).toBeNull();
	});
	it.each([
		["nothing", null],
		["empty", ""],
		["not JSON", "{"],
		["another mode", JSON.stringify({ ...session(), mode: "table" })],
		["a bad store code", JSON.stringify({ ...session(), store: "a/b" })],
		["no refresh token", JSON.stringify({ ...session(), refreshToken: "" })],
		[
			"a refresh token of 201",
			JSON.stringify({ ...session(), refreshToken: "r".repeat(201) }),
		],
		[
			"a gate that is not a number",
			JSON.stringify({ ...session(), gateExpiresAt: "soon" }),
		],
		[
			"another channel's token",
			JSON.stringify({
				...session(),
				accessToken: fakeToken({
					sub: "x",
					app_metadata: { tenant_id: "t", channel: "zalo" },
				}),
			}),
		],
	])("drops %s", (_name, raw) => {
		expect(readStoredSession(raw)).toBeNull();
	});
	it("round-trips a table guest's table", () => {
		const storage = prefixedStorage("brand-3", window.localStorage);
		const kept = session({
			mode: "table",
			table: { token: "tableToken5aaaaaaaaaa", label: "Bàn 5", area: null },
		});
		storeSession(storage, kept);
		expect(readStoredSession(storage.getItem(SESSION_KEY))).toEqual(kept);
		storeSession(storage, null);
	});
	it.each([
		["a table session without its table", { mode: "table", table: null }],
		[
			"a table token of 15",
			{ mode: "table", table: { token: "a".repeat(15) } },
		],
		[
			"a table token of 65",
			{ mode: "table", table: { token: "a".repeat(65) } },
		],
		[
			"a table token with a slash",
			{ mode: "table", table: { token: "a/".repeat(10) } },
		],
		["a delivery session with a table", { table: { token: "a".repeat(22) } }],
	])("drops %s", (_name, extra) => {
		expect(
			readStoredSession(JSON.stringify({ ...session(), ...extra })),
		).toBeNull();
	});
	it("keeps a table token of 16 and of 64, and drops an over-long label", () => {
		for (const token of ["a".repeat(16), "b".repeat(64)])
			expect(
				readStoredSession(
					JSON.stringify({
						...session(),
						mode: "table",
						table: { token, label: "x".repeat(61) },
					}),
				)?.table,
			).toEqual({ token, label: null, area: null });
	});
	it("keeps only a well-formed signed device id", () => {
		const storage = prefixedStorage("brand-1", window.localStorage);
		storage.setItem("device", DEVICE);
		expect(storedDevice(storage)).toBe(DEVICE);
		storage.setItem("device", "forged");
		expect(storedDevice(storage)).toBeNull();
		storage.removeItem("device");
		expect(storedDevice(storage)).toBeNull();
	});
});

// The decision table of 2.2 step 6 as the page lives it.
describe("nextStep", () => {
	it.each([
		["no session", null, "s1", NOW, "gate"],
		["another store's", session({ store: "s2" }), "s1", NOW, "gate"],
		["the gate ended", session({ gateExpiresAt: NOW }), "s1", NOW, "gate"],
		[
			"the gate ended and the token too",
			session({
				gateExpiresAt: NOW - 1,
				expiresAt: Math.floor(NOW / 1000) - 1,
			}),
			"s1",
			NOW,
			"gate",
		],
		[
			"the token ends within a minute",
			session({ expiresAt: Math.floor(NOW / 1000) + 60 }),
			"s1",
			NOW,
			"refresh",
		],
		[
			"the token ends in 61 s",
			session({ expiresAt: Math.floor(NOW / 1000) + 61 }),
			"s1",
			NOW,
			"use",
		],
		["all valid", session(), "s1", NOW, "use"],
	] as const)("%s → %s", (_name, kept, store, now, step) => {
		expect(nextStep(kept, store, now)).toBe(step);
	});
	it("a token can prove the guest only while it is valid past the margin", () => {
		expect(canProve(session(), NOW)).toBe(true);
	});
});

describe("nextStep at a table (the table gate's decision table)", () => {
	const TOKEN = "tableToken5aaaaaaaaaa";
	const OTHER = "tableToken6bbbbbbbbbb";
	const atTable = (overrides: Partial<GuestSession> = {}) =>
		session({
			mode: "table",
			table: { token: TOKEN, label: "Bàn 5", area: null },
			...overrides,
		});
	it.each([
		["no session, a card scanned", null, "s1", TOKEN, "gate"],
		["no session, no card", null, "s1", null, "rescan"],
		["this table's card, gate valid", atTable(), "s1", TOKEN, "use"],
		["no card, gate valid (a reload)", atTable(), "s1", null, "use"],
		["another table's card", atTable(), "s1", OTHER, "gate"],
		[
			"another store's session, a card",
			atTable({ store: "s2" }),
			"s1",
			TOKEN,
			"gate",
		],
		[
			"another store's session, no card",
			atTable({ store: "s2" }),
			"s1",
			null,
			"rescan",
		],
		[
			"the gate ended, no card",
			atTable({ gateExpiresAt: NOW }),
			"s1",
			null,
			"rescan",
		],
		[
			"the gate ended 1 ms ago, no card",
			atTable({ gateExpiresAt: NOW - 1 }),
			"s1",
			null,
			"rescan",
		],
		[
			"the gate ends in 1 ms, no card",
			atTable({ gateExpiresAt: NOW + 1 }),
			"s1",
			null,
			"use",
		],
		[
			"the gate ended, the card again",
			atTable({ gateExpiresAt: NOW }),
			"s1",
			TOKEN,
			"gate",
		],
		["a delivery session, a card", session(), "s1", TOKEN, "gate"],
		[
			"the token ends within a minute",
			atTable({ expiresAt: Math.floor(NOW / 1000) + 60 }),
			"s1",
			TOKEN,
			"refresh",
		],
	] as const)("%s → %s", (_name, kept, store, token, step) => {
		expect(nextStep(kept, store, NOW, { mode: "table", token })).toBe(step);
	});
	it("a delivery build never uses a table session", () => {
		expect(nextStep(atTable(), "s1", NOW)).toBe("gate");
	});
	it("a token can prove the guest only while it is valid past the margin (2)", () => {
		expect(canProve(session(), NOW)).toBe(true);
		expect(
			canProve(session({ expiresAt: Math.floor(NOW / 1000) + 60 }), NOW),
		).toBe(false);
		expect(canProve(null, NOW)).toBe(false);
	});
});

describe("readMintAnswer", () => {
	const ok = {
		state: "created",
		session: {
			access_token: guestToken(),
			refresh_token: "r",
			expires_at: 2_000_000_000,
		},
		device: DEVICE,
		mode: "delivery",
		table: null,
		gate_expires_at: "2026-12-06T15:00:00Z",
	};
	it("a created or reused session", () => {
		const result = readMintAnswer(200, ok, "s1", null, NOW);
		expect(result).toMatchObject({
			kind: "ok",
			device: DEVICE,
			session: {
				store: "s1",
				userId: GUEST_ID,
				gateExpiresAt: Date.parse("2026-12-06T15:00:00Z"),
			},
		});
		expect(
			readMintAnswer(200, { ...ok, state: "reused" }, "s1", null, NOW).kind,
		).toBe("ok");
	});
	it("a gate end it cannot read is 12 hours from now", () => {
		const result = readMintAnswer(
			200,
			{ ...ok, gate_expires_at: null },
			"s1",
			null,
			NOW,
		);
		expect(result.kind === "ok" && result.session.gateExpiresAt).toBe(
			NOW + 12 * HOUR,
		);
	});
	it.each([
		["a forged device", { ...ok, device: "x" }],
		[
			"another channel's token",
			{
				...ok,
				session: {
					...ok.session,
					access_token: fakeToken({
						sub: "a",
						app_metadata: { tenant_id: "t", channel: "zalo" },
					}),
				},
			},
		],
		[
			"no refresh token",
			{ ...ok, session: { ...ok.session, refresh_token: 1 } },
		],
		["an unknown state", { ...ok, state: "maybe" }],
	])("200 with %s is a server failure", (_name, body) => {
		expect(readMintAnswer(200, body, "s1", null, NOW)).toEqual({
			kind: "failed",
			reason: "server",
		});
	});
	it.each([
		"mode_not_offered",
		"store_unknown",
		"not_accepting",
		"blocked",
		"table_unknown",
	])("422 %s is refused", (refusal) => {
		expect(
			readMintAnswer(422, { state: "refused", refusal }, "s1", null, NOW),
		).toEqual({ kind: "refused", refusal, ordering: null });
	});
	it("422 not_accepting carries the ordering state", () => {
		expect(
			readMintAnswer(
				422,
				{
					state: "refused",
					refusal: "not_accepting",
					ordering: { reason: "closed" },
				},
				"s1",
				null,
				NOW,
			),
		).toMatchObject({ ordering: { reason: "closed" } });
	});
	it.each([
		["120", 120],
		[null, 60],
		["0", 60],
		["-5", 60],
		["soon", 60],
		["99999", 3600],
	])("429 with retry-after %s waits %s s", (header, seconds) => {
		expect(
			readMintAnswer(
				429,
				{ state: "refused", refusal: "busy_try_later" },
				"s1",
				header,
				NOW,
			),
		).toEqual({
			kind: "later",
			refusal: "busy_try_later",
			retryAfterSeconds: seconds,
		});
	});
	it.each([403, 415, 400, 500, 502])("%s is a server failure", (status) => {
		expect(
			readMintAnswer(
				status,
				{ refusal: "origin_not_allowed" },
				"s1",
				null,
				NOW,
			),
		).toEqual({ kind: "failed", reason: "server" });
	});
});

describe("readMintAnswer at a table", () => {
	const ok = {
		state: "created",
		session: {
			access_token: guestToken(),
			refresh_token: "r",
			expires_at: 2_000_000_000,
		},
		device: DEVICE,
		mode: "table",
		table: { label: "Bàn 5", area: "Sân" },
		gate_expires_at: "2026-12-06T15:00:00Z",
	};
	it("keeps the card's token with the server's names", () => {
		const result = readMintAnswer(200, ok, "s1", null, NOW, {
			mode: "table",
			token: "tableToken5aaaaaaaaaa",
		});
		expect(result.kind === "ok" && result.session).toMatchObject({
			mode: "table",
			table: { token: "tableToken5aaaaaaaaaa", label: "Bàn 5", area: "Sân" },
		});
	});
	it("a refusal at the table gate is read as one", () => {
		expect(
			readMintAnswer(
				422,
				{ state: "refused", refusal: "table_unknown" },
				"s1",
				null,
				NOW,
				{
					mode: "table",
					token: "tableToken5aaaaaaaaaa",
				},
			),
		).toMatchObject({ kind: "refused", refusal: "table_unknown" });
	});
});

describe("mintGuestSession", () => {
	it("sends the mode and the card's token at a table", async () => {
		const send = vi.fn(
			async () =>
				new Response(
					JSON.stringify({ state: "refused", refusal: "table_unknown" }),
					{ status: 422 },
				),
		);
		await mintGuestSession(
			"https://p.example/functions/v1/web-order-session",
			{
				store: "s1",
				device: null,
				elapsedMs: 10,
				proof: null,
				tableToken: "tableToken5aaaaaaaaaa",
			},
			() => NOW,
			send as unknown as typeof fetch,
		);
		const [, init] = send.mock.calls[0] as unknown as [string, RequestInit];
		expect(JSON.parse(String(init.body))).toMatchObject({
			mode: "table",
			store: "s1",
			table_token: "tableToken5aaaaaaaaaa",
		});
	});
	it("posts the store, the device and the page's age, with the session as proof", async () => {
		const send = vi.fn(
			async () =>
				new Response(JSON.stringify({ state: "refused", refusal: "blocked" }), {
					status: 422,
				}),
		);
		await mintGuestSession(
			"https://p.example/functions/v1/web-order-session",
			{ store: "s1", device: DEVICE, elapsedMs: 1234.4, proof: "tok" },
			() => NOW,
			send as unknown as typeof fetch,
		);
		const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://p.example/functions/v1/web-order-session");
		expect(JSON.parse(String(init.body))).toEqual({
			mode: "delivery",
			store: "s1",
			device: DEVICE,
			elapsed_ms: 1234,
		});
		expect((init.headers as Record<string, string>).authorization).toBe(
			"Bearer tok",
		);
		expect(init.credentials).toBe("omit");
	});
	it("sends no device and no proof when there are none", async () => {
		const send = vi.fn(async () => new Response("{}", { status: 500 }));
		const result = await mintGuestSession(
			"u",
			{ store: "s1", device: null, elapsedMs: -5, proof: null },
			() => NOW,
			send as unknown as typeof fetch,
		);
		const [, init] = send.mock.calls[0] as unknown as [string, RequestInit];
		expect(JSON.parse(String(init.body))).toEqual({
			mode: "delivery",
			store: "s1",
			elapsed_ms: 0,
		});
		expect(init.headers).not.toHaveProperty("authorization");
		expect(result).toEqual({ kind: "failed", reason: "server" });
	});
	it.each([
		["the exposed retry-after", { "retry-after": "120" }, 120],
		["no retry-after the page may read", {}, 60],
	])("a limit waits %s", async (_name, headers, seconds) => {
		const send = vi.fn(
			async () =>
				new Response(
					JSON.stringify({ state: "refused", refusal: "rate_limited" }),
					{
						status: 429,
						headers,
					},
				),
		);
		expect(
			await mintGuestSession(
				"u",
				{ store: "s1", device: null, elapsedMs: 0, proof: null },
				() => NOW,
				send as unknown as typeof fetch,
			),
		).toEqual({
			kind: "later",
			refusal: "rate_limited",
			retryAfterSeconds: seconds,
		});
	});
	it("a network error is a network failure", async () => {
		const send = vi.fn(async () => {
			throw new TypeError("offline");
		});
		expect(
			await mintGuestSession(
				"u",
				{ store: "s1", device: null, elapsedMs: 0, proof: null },
				() => NOW,
				send as unknown as typeof fetch,
			),
		).toEqual({ kind: "failed", reason: "network" });
	});
});

describe("refreshGuestSession", () => {
	const call = (response: Response | Error) =>
		refreshGuestSession("https://p.example", "pk", "r1", (async () => {
			if (response instanceof Error) throw response;
			return response;
		}) as unknown as typeof fetch);
	it("a rotated session", async () => {
		expect(
			await call(
				new Response(
					JSON.stringify({
						access_token: "a",
						refresh_token: "r2",
						expires_at: 5,
					}),
					{ status: 200 },
				),
			),
		).toEqual({
			kind: "ok",
			accessToken: "a",
			refreshToken: "r2",
			expiresAt: 5,
		});
	});
	it.each([400, 401])("%s means the refresh token ended", async (status) => {
		expect(await call(new Response("{}", { status }))).toEqual({
			kind: "ended",
		});
	});
	it("a 500, an odd body or no network fails", async () => {
		expect(await call(new Response("{}", { status: 500 }))).toEqual({
			kind: "failed",
		});
		expect(await call(new Response("{}", { status: 200 }))).toEqual({
			kind: "failed",
		});
		expect(await call(new TypeError("offline"))).toEqual({ kind: "failed" });
	});
});
