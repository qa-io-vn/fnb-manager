import { describe, expect, it } from "vitest";
import {
	CUSTOMER_SESSION_STORAGE_KEY,
	createZaloCustomerSessionClient,
} from "../../src/session/customer-session-client";
import {
	AUTH_REFRESH_PATH,
	canRefresh,
	PROFILE_MAX_AGE_MS,
	readRenewedTokens,
	refreshEndpointOf,
	refreshTokens,
} from "../../src/session/refresh";
import { SESSION_STORAGE_KEY } from "../../src/session/session-store";
import {
	createStandInSessionClient,
	STAND_IN_CONTACT,
	STAND_IN_REFUSALS,
	standInSettingsFrom,
} from "../../src/session/stand-in";
import type { StoredSession } from "../../src/session/types";
import {
	createZaloSessionClient,
	failureOfStatus,
	sdkErrorCode,
} from "../../src/session/zalo-session-client";
import {
	createMemoryStorage,
	type NativeStorage,
} from "../../src/storage/native-storage";

// Test design (ISTQB) for renewing a session (deep dive B16) and for the staff app's sign-in failures (S2):
// - a decision table of the stored session (fresh, expired with a young profile, an old profile, no profile time, no
//   refresh token, no refresh endpoint) against Auth's answer (renewed, refused, no network, 5xx or 429): which
//   endpoint is called, what the app ends in and what stays stored;
// - boundary values of the profile's age (0, just under and exactly PROFILE_MAX_AGE_MS, a clock ahead) and of the
//   HTTP status (400, 401, 403, 404, 428, 429, 430, 499, 500, 599);
// - equivalence partitions of Auth's answer (a well-formed one, expires_in only, a missing or empty token, no expiry);
// - state transitions: a spent refresh token is not tried again; a deactivated member (Auth refuses, zalo-session
//   answers unpaired) ends unpaired with nothing stored;
// - error guessing: two renewals at once share one refresh (rotation), an error code that is not a short code never
//   reaches the detail, a refreshed session keeps the member zalo-session read.

const NOW_MS = Date.UTC(2026, 10, 30, 3, 0, 0);
const NOW_S = NOW_MS / 1000;
const FUNCTION_URL = "https://project.example.com/functions/v1/zalo-session";
const REFRESH_URL = `https://project.example.com${AUTH_REFRESH_PATH}`;

interface Recorded {
	readonly url: string;
	readonly headers: Record<string, string>;
	readonly body: Record<string, unknown>;
}

type Answer =
	| Error
	| { readonly status: number; readonly body?: unknown }
	| { readonly json: unknown };

/** A fetch that answers by URL: the refresh endpoint and zalo-session each take their own queue of answers. */
function router(routes: Record<string, readonly Answer[]>) {
	const requests: Recorded[] = [];
	const seen: Record<string, number> = {};
	const send: typeof fetch = async (input, init) => {
		const url = String(input);
		requests.push({
			url,
			headers: init?.headers as Record<string, string>,
			body: JSON.parse(String(init?.body)),
		});
		const queue = routes[url] ?? [];
		const index = seen[url] ?? 0;
		seen[url] = index + 1;
		const answer = queue[Math.min(index, queue.length - 1)];
		if (answer === undefined) throw new Error(`no answer for ${url}`);
		if (answer instanceof Error) throw answer;
		if ("json" in answer)
			return new Response(JSON.stringify(answer.json), { status: 200 });
		return new Response(JSON.stringify(answer.body ?? {}), {
			status: answer.status,
		});
	};
	return { send, requests };
}

const MEMBER = {
	displayName: "Thành viên thử",
	role: "staff" as const,
	stores: ["Cửa hàng Mẫu 1"],
};

function stored(overrides: Partial<StoredSession> = {}): StoredSession {
	return {
		accessToken: "old-access",
		refreshToken: "old-refresh",
		expiresAt: NOW_S - 10,
		member: MEMBER,
		profileAt: NOW_MS - 60 * 60 * 1000,
		...overrides,
	};
}

/** A session an older build stored: no profile time, so the next renewal signs in through Zalo. */
function withoutProfile(): StoredSession {
	const { profileAt: _dropped, ...rest } = stored();
	return rest;
}

function renewed(access = "new-access", refresh = "new-refresh") {
	return {
		json: {
			access_token: access,
			token_type: "bearer",
			expires_in: 3600,
			expires_at: NOW_S + 3600,
			refresh_token: refresh,
			user: { id: "user-1" },
		},
	};
}

function bound(access = "minted-access") {
	return {
		json: {
			status: "bound",
			access_token: access,
			refresh_token: "minted-refresh",
			expires_at: NOW_S + 3600,
			member: {
				display_name: "Thành viên thử",
				role: "manager",
				stores: ["Cửa hàng Mẫu 1", "Cửa hàng Mẫu 2"],
			},
		},
	};
}

function staffClient(
	routes: Record<string, readonly Answer[]>,
	options: {
		readonly session?: StoredSession | null;
		readonly refresh?: boolean;
		readonly storage?: NativeStorage;
		readonly now?: () => number;
		readonly token?: () => Promise<string>;
	} = {},
) {
	const storage = options.storage ?? createMemoryStorage();
	const session = options.session === undefined ? stored() : options.session;
	if (session !== null)
		storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
	const fetcher = router(routes);
	let tokens = 0;
	const client = createZaloSessionClient({
		endpoint: FUNCTION_URL,
		...(options.refresh === false ? {} : { refreshEndpoint: REFRESH_URL }),
		brandKey: "brand-1",
		publishableKey: "publishable-test",
		storage,
		getAccessToken:
			options.token ??
			(async () => {
				tokens += 1;
				return `zalo-token-${tokens}`;
			}),
		fetch: fetcher.send,
		now: options.now ?? (() => NOW_MS),
	});
	const kept = (): StoredSession | null =>
		JSON.parse(storage.getItem(SESSION_STORAGE_KEY) ?? "null");
	return {
		client,
		storage,
		requests: fetcher.requests,
		kept,
		zaloTokens: () => tokens,
	};
}

describe("the refresh helpers", () => {
	it("put Auth's refresh endpoint after the data endpoint, with or without a trailing slash", () => {
		expect(refreshEndpointOf("https://project.example.com")).toBe(REFRESH_URL);
		expect(refreshEndpointOf("https://project.example.com/ ")).toBe(
			REFRESH_URL,
		);
		expect(refreshEndpointOf("/supabase")).toBe(
			"/supabase/auth/v1/token?grant_type=refresh_token",
		);
	});

	it("renew with the refresh token only while the profile is younger than the limit (boundaries)", () => {
		const young = { refreshToken: "r", profileAt: NOW_MS };
		expect(canRefresh(young, NOW_MS)).toBe(true);
		expect(canRefresh(young, NOW_MS + PROFILE_MAX_AGE_MS - 1)).toBe(true);
		expect(canRefresh(young, NOW_MS + PROFILE_MAX_AGE_MS)).toBe(false);
		// a clock set far back (the profile time far ahead) is not trusted either
		expect(canRefresh(young, NOW_MS - PROFILE_MAX_AGE_MS)).toBe(false);
		expect(canRefresh({ refreshToken: "", profileAt: NOW_MS }, NOW_MS)).toBe(
			false,
		);
		expect(canRefresh({ refreshToken: "r" }, NOW_MS)).toBe(false);
		expect(
			canRefresh({ refreshToken: "r", profileAt: Number.NaN }, NOW_MS),
		).toBe(false);
	});

	it("read Auth's answer: expires_at, else expires_in; a missing or empty token or no expiry is refused", () => {
		const base = { access_token: "a", refresh_token: "r" };
		expect(readRenewedTokens({ ...base, expires_at: 99 }, NOW_MS)).toEqual({
			accessToken: "a",
			refreshToken: "r",
			expiresAt: 99,
		});
		expect(
			readRenewedTokens({ ...base, expires_in: 3600 }, NOW_MS)?.expiresAt,
		).toBe(NOW_S + 3600);
		expect(readRenewedTokens({ ...base, expires_in: 0 }, NOW_MS)).toBeNull();
		expect(readRenewedTokens(base, NOW_MS)).toBeNull();
		expect(
			readRenewedTokens({ ...base, access_token: "", expires_at: 1 }, NOW_MS),
		).toBeNull();
		expect(
			readRenewedTokens({ ...base, refresh_token: "", expires_at: 1 }, NOW_MS),
		).toBeNull();
		expect(readRenewedTokens(null, NOW_MS)).toBeNull();
		expect(readRenewedTokens([base], NOW_MS)).toBeNull();
	});

	it("send the refresh token to Auth with the publishable key, and sort its answers", async () => {
		const ask = async (answer: Answer) => {
			const fetcher = router({ [REFRESH_URL]: [answer] });
			const outcome = await refreshTokens({
				endpoint: REFRESH_URL,
				publishableKey: "publishable-test",
				refreshToken: "old-refresh",
				send: fetcher.send,
				nowMs: NOW_MS,
			});
			return { outcome, requests: fetcher.requests };
		};
		const ok = await ask(renewed());
		expect(ok.requests).toEqual([
			{
				url: REFRESH_URL,
				headers: {
					"content-type": "application/json",
					apikey: "publishable-test",
				},
				body: { refresh_token: "old-refresh" },
			},
		]);
		expect(ok.outcome).toEqual({
			kind: "renewed",
			tokens: {
				accessToken: "new-access",
				refreshToken: "new-refresh",
				expiresAt: NOW_S + 3600,
			},
		});
		expect(
			(
				await ask({
					status: 400,
					body: { error_code: "refresh_token_not_found" },
				})
			).outcome,
		).toEqual({
			kind: "refused",
			detail: "refresh 400 refresh_token_not_found",
		});
		expect((await ask({ status: 401 })).outcome).toEqual({
			kind: "refused",
			detail: "refresh 401",
		});
		expect((await ask({ status: 503 })).outcome).toEqual({
			kind: "unreachable",
			reason: "unavailable",
			detail: "refresh 503",
		});
		expect((await ask({ status: 429 })).outcome).toMatchObject({
			kind: "unreachable",
			reason: "unavailable",
		});
		expect((await ask(new TypeError("offline"))).outcome).toEqual({
			kind: "unreachable",
			reason: "network",
			detail: "refresh fetch",
		});
		expect((await ask({ json: { access_token: "a" } })).outcome).toEqual({
			kind: "refused",
			detail: "refresh answer",
		});
		// a message rather than a short code never reaches the detail
		expect(
			(await ask({ status: 400, body: { error: "Invalid Refresh Token: x" } }))
				.outcome,
		).toEqual({ kind: "refused", detail: "refresh 400" });
	});
});

describe("renewing the staff session (B16)", () => {
	it("renews an expired session with its refresh token, without Zalo or zalo-session, and keeps the member", async () => {
		const { client, requests, kept, zaloTokens } = staffClient({
			[REFRESH_URL]: [renewed()],
		});
		const state = await client.connect();
		expect(state).toEqual({
			status: "signed-in",
			session: {
				accessToken: "new-access",
				refreshToken: "new-refresh",
				expiresAt: NOW_S + 3600,
				member: MEMBER,
				profileAt: NOW_MS - 60 * 60 * 1000,
			},
		});
		expect(requests.map((request) => request.url)).toEqual([REFRESH_URL]);
		expect(zaloTokens()).toBe(0);
		expect(kept()?.refreshToken).toBe("new-refresh");
	});

	it("signs in through Zalo when Auth refuses, after dropping the spent refresh token", async () => {
		const { client, requests, kept } = staffClient({
			[REFRESH_URL]: [
				{ status: 400, body: { error_code: "refresh_token_not_found" } },
			],
			[FUNCTION_URL]: [bound()],
		});
		const state = await client.connect();
		expect(requests.map((request) => request.url)).toEqual([
			REFRESH_URL,
			FUNCTION_URL,
		]);
		expect(state.status === "signed-in" && state.session.accessToken).toBe(
			"minted-access",
		);
		// zalo-session read the member afresh (a new role and store), and the profile time with it
		expect(kept()?.member.role).toBe("manager");
		expect(kept()?.profileAt).toBe(NOW_MS);
	});

	it("ends unpaired with nothing stored for a deactivated member: Auth refuses, zalo-session answers unpaired", async () => {
		const { client, storage } = staffClient({
			[REFRESH_URL]: [
				{ status: 400, body: { error_code: "session_not_found" } },
			],
			[FUNCTION_URL]: [{ json: { status: "unpaired" } }],
		});
		expect(await client.connect()).toEqual({
			status: "unpaired",
			codeRejected: false,
		});
		expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull();
	});

	it("keeps the session and does not sign in again when Auth cannot be reached", async () => {
		const offline = staffClient({ [REFRESH_URL]: [new TypeError("offline")] });
		expect(await offline.client.connect()).toEqual({
			status: "failed",
			reason: "network",
			detail: "refresh fetch",
		});
		expect(offline.requests).toHaveLength(1);
		expect(offline.kept()?.refreshToken).toBe("old-refresh");
		const down = staffClient({ [REFRESH_URL]: [{ status: 503 }] });
		expect(await down.client.connect()).toEqual({
			status: "failed",
			reason: "unavailable",
			detail: "refresh 503",
		});
		expect(down.kept()?.accessToken).toBe("old-access");
	});

	it("signs in through Zalo straight away for an old profile, a session without a profile time, no refresh token or no endpoint", async () => {
		const cases = [
			{ session: stored({ profileAt: NOW_MS - PROFILE_MAX_AGE_MS }) },
			{ session: withoutProfile() },
			{ session: stored({ refreshToken: "" }) },
			{ session: stored(), refresh: false },
		];
		for (const { session, refresh } of cases) {
			const { client, requests } = staffClient(
				{ [FUNCTION_URL]: [bound()] },
				{ session, ...(refresh === false ? { refresh } : {}) },
			);
			expect((await client.connect()).status).toBe("signed-in");
			expect(requests.map((request) => request.url)).toEqual([FUNCTION_URL]);
		}
	});

	it("asks nobody for a fresh session", async () => {
		const { client, requests } = staffClient(
			{},
			{ session: stored({ expiresAt: NOW_S + 3600 }) },
		);
		expect((await client.connect()).status).toBe("signed-in");
		expect(requests).toEqual([]);
	});

	it("shares one refresh between renewals that overlap, so a rotated token is not spent twice", async () => {
		const { client, requests } = staffClient({ [REFRESH_URL]: [renewed()] });
		const [first, second] = await Promise.all([
			client.connect(),
			client.connect(),
		]);
		expect(second).toBe(first);
		expect(requests).toHaveLength(1);
	});

	it("does not try a spent refresh token again after the sign-in through Zalo failed", async () => {
		const { client, requests } = staffClient({
			[REFRESH_URL]: [{ status: 400 }],
			[FUNCTION_URL]: [new TypeError("offline"), bound()],
		});
		expect((await client.connect()).status).toBe("failed");
		expect((await client.connect()).status).toBe("signed-in");
		expect(requests.map((request) => request.url)).toEqual([
			REFRESH_URL,
			FUNCTION_URL,
			FUNCTION_URL,
		]);
	});

	it("renews the session the minted one replaced, an hour later, with the refresh token zalo-session gave", async () => {
		let now = NOW_MS;
		const { client, requests } = staffClient(
			{ [FUNCTION_URL]: [bound()], [REFRESH_URL]: [renewed("second")] },
			{ session: null, now: () => now },
		);
		expect((await client.connect()).status).toBe("signed-in");
		now += 3600 * 1000;
		const later = await client.connect();
		expect(later.status === "signed-in" && later.session.accessToken).toBe(
			"second",
		);
		expect(requests[1]?.body).toEqual({ refresh_token: "minted-refresh" });
	});
});

describe("the staff app's sign-in failures (S2)", () => {
	it("word each status apart (boundaries of the 4xx and 5xx ranges)", () => {
		expect(
			[400, 401, 403, 404, 428, 429, 430, 499, 500, 503, 599].map(
				failureOfStatus,
			),
		).toEqual([
			"refused",
			"refused",
			"forbidden",
			"refused",
			"refused",
			"unavailable",
			"refused",
			"refused",
			"unavailable",
			"unavailable",
			"unavailable",
		]);
	});

	it("carry the status and zalo-session's code, keep the session on an outage and drop it on a refusal", async () => {
		const table = [
			{
				answer: { status: 401, body: { error: "zalo_token_refused" } },
				state: {
					status: "failed",
					reason: "refused",
					detail: "session 401 zalo_token_refused",
				},
				kept: false,
			},
			{
				answer: { status: 403, body: { error: "app_disabled" } },
				state: {
					status: "failed",
					reason: "forbidden",
					detail: "session 403 app_disabled",
				},
				kept: false,
			},
			{
				answer: { status: 500, body: { error: "session_unavailable" } },
				state: {
					status: "failed",
					reason: "unavailable",
					detail: "session 500 session_unavailable",
				},
				kept: true,
			},
			{
				answer: { status: 503, body: { error: "zalo_unavailable" } },
				state: {
					status: "failed",
					reason: "unavailable",
					detail: "session 503 zalo_unavailable",
				},
				kept: true,
			},
			{
				answer: { status: 429, body: { error: "too_many_requests" } },
				state: {
					status: "failed",
					reason: "unavailable",
					detail: "session 429 too_many_requests",
				},
				kept: true,
			},
			{
				answer: { status: 400, body: { error: "Not <a> code" } },
				state: { status: "failed", reason: "refused", detail: "session 400" },
				kept: false,
			},
			{
				answer: new TypeError("offline"),
				state: { status: "failed", reason: "network", detail: "session fetch" },
				kept: true,
			},
		] as const;
		for (const row of table) {
			// an old profile: the stored session is renewed through zalo-session, which answers the row
			const { client, kept } = staffClient(
				{ [FUNCTION_URL]: [row.answer] },
				{ session: withoutProfile() },
			);
			expect(await client.connect()).toEqual(row.state);
			expect(kept() !== null).toBe(row.kept);
		}
	});

	it("name a Zalo SDK failure by its code, and a missing token", async () => {
		const failing = staffClient(
			{},
			{
				session: null,
				token: async () => {
					throw Object.assign(new Error("denied"), { code: -1401 });
				},
			},
		);
		expect(await failing.client.connect()).toEqual({
			status: "failed",
			reason: "zalo",
			detail: "zalo-sdk -1401",
		});
		const empty = staffClient({}, { session: null, token: async () => "" });
		expect(await empty.client.connect()).toEqual({
			status: "failed",
			reason: "zalo",
			detail: "zalo-sdk no-token",
		});
		expect(sdkErrorCode({ code: "x".repeat(40) })).toHaveLength(20);
		expect(sdkErrorCode("plain")).toBe("error");
	});
});

describe("renewing the customer session (B16)", () => {
	const customerSession = (
		overrides: Record<string, unknown> = {},
	): Record<string, unknown> => ({
		accessToken: "old-access",
		refreshToken: "old-refresh",
		expiresAt: NOW_S - 10,
		customer: {
			tenantId: "tenant-1",
			customerId: "customer-1",
			displayName: "Khách thử",
		},
		profileAt: NOW_MS - 1000,
		...overrides,
	});
	const minted = {
		json: {
			status: "customer",
			access_token: "minted-access",
			refresh_token: "minted-refresh",
			expires_at: NOW_S + 3600,
			customer: { tenant_id: "tenant-1", customer_id: "customer-1" },
		},
	};

	function customerClient(
		routes: Record<string, readonly Answer[]>,
		session: Record<string, unknown> = customerSession(),
	) {
		const storage = createMemoryStorage();
		storage.setItem(CUSTOMER_SESSION_STORAGE_KEY, JSON.stringify(session));
		const fetcher = router(routes);
		return {
			requests: fetcher.requests,
			client: createZaloCustomerSessionClient({
				endpoint: FUNCTION_URL,
				refreshEndpoint: REFRESH_URL,
				brandKey: "brand-1",
				publishableKey: "publishable-test",
				storage,
				getAccessToken: async () => "zalo-access",
				fetch: fetcher.send,
				now: () => NOW_MS,
			}),
		};
	}

	it("renews an expired session with its refresh token and keeps the customer", async () => {
		const { client, requests } = customerClient({ [REFRESH_URL]: [renewed()] });
		const state = await client.connect();
		expect(state.status === "ready" && state.session).toMatchObject({
			accessToken: "new-access",
			refreshToken: "new-refresh",
			customer: { customerId: "customer-1" },
		});
		expect(requests.map((request) => request.url)).toEqual([REFRESH_URL]);
	});

	it("signs in through Zalo when Auth refuses", async () => {
		const { client, requests } = customerClient({
			[REFRESH_URL]: [{ status: 400 }],
			[FUNCTION_URL]: [minted],
		});
		const state = await client.connect();
		expect(state.status === "ready" && state.session.accessToken).toBe(
			"minted-access",
		);
		expect(requests.map((request) => request.url)).toEqual([
			REFRESH_URL,
			FUNCTION_URL,
		]);
	});

	it("words Auth out of reach as a network failure or a refusal, with the detail", async () => {
		expect(
			await customerClient({
				[REFRESH_URL]: [new TypeError("offline")],
			}).client.connect(),
		).toEqual({ status: "failed", reason: "network", detail: "refresh fetch" });
		expect(
			await customerClient({
				[REFRESH_URL]: [{ status: 502 }],
			}).client.connect(),
		).toEqual({ status: "failed", reason: "refused", detail: "refresh 502" });
	});

	it("renews an expired session on refresh, but drops one the server refused while it was still fresh", async () => {
		const expired = customerClient({ [REFRESH_URL]: [renewed()] });
		expect((await expired.client.refresh()).status).toBe("ready");
		expect(expired.requests.map((request) => request.url)).toEqual([
			REFRESH_URL,
		]);
		const fresh = customerClient(
			{ [FUNCTION_URL]: [minted] },
			customerSession({ expiresAt: NOW_S + 3600 }),
		);
		expect((await fresh.client.refresh()).status).toBe("ready");
		expect(fresh.requests.map((request) => request.url)).toEqual([
			FUNCTION_URL,
		]);
	});
});

describe("the stand-in's new scenarios", () => {
	const member = MEMBER;
	let zaloAsked = 0;
	const standIn = (scenario: string, now = () => NOW_MS) =>
		createStandInSessionClient({
			settings: standInSettingsFrom(`?session=${scenario}`),
			member,
			storage: createMemoryStorage(),
			getAccessToken: async () => {
				zaloAsked += 1;
				return "mock-token";
			},
			now,
		});

	it("reads them from the address", () => {
		for (const scenario of ["no-notice", "refused", "forbidden", "outage"])
			expect(standInSettingsFrom(`?session=${scenario}`).scenario).toBe(
				scenario,
			);
	});

	it("answers a shop without a staff notice: unpaired, the contact, no notice", async () => {
		expect(await standIn("no-notice").connect()).toEqual({
			status: "unpaired",
			codeRejected: false,
			contact: STAND_IN_CONTACT,
		});
	});

	it("refuses the session with each failure's status and code, and still answers the texts", async () => {
		for (const [scenario, refusal] of Object.entries(STAND_IN_REFUSALS)) {
			const client = standIn(scenario);
			const state = await client.connect();
			expect(state).toEqual({
				status: "failed",
				reason: failureOfStatus(refusal.status),
				detail: `session ${refusal.status} ${refusal.error}`,
			});
			expect((await client.texts())?.contact).toBe(STAND_IN_CONTACT);
		}
	});

	it("renews a paired member's session through its own Auth an hour later, without signing in again", async () => {
		let now = NOW_MS;
		const client = standIn("bound", () => now);
		expect((await client.connect()).status).toBe("signed-in");
		const asked = zaloAsked;
		now += 3600 * 1000;
		const later = await client.connect();
		expect(later.status === "signed-in" && later.session.expiresAt).toBe(
			Math.floor(now / 1000) + 3600,
		);
		expect(zaloAsked).toBe(asked);
	});
});
