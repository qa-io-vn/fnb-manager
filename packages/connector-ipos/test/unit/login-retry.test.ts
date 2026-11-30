import { afterEach, describe, expect, it, vi } from "vitest";
import {
	assertLoginRetryPolicy,
	createAuthSession,
	createMemoryTokenStore,
	type LoginRetryPolicy,
	NIGHTLY_LOGIN_RETRY,
	retryableLoginFailure,
} from "../../src/auth.js";
import {
	createIposClient,
	createIposConnector,
	IposAuthError,
	IposHttpError,
	IposNetworkError,
	IposSchemaError,
	type IposLogger,
	LOGIN_PATH,
	LOGIN_RETRY_MAX_WAIT_MS,
	LOGIN_RETRY_MAX_WAITS,
} from "../../src/index.js";
import { createTransport, type FetchLike } from "../../src/http.js";
import {
	envelope,
	errorEnvelope,
	makeJwt,
	makeLoginPayload,
	TEST_APP_ACCESS_TOKEN,
	TEST_EMAIL,
	TEST_PASSWORD,
} from "../fixtures/factories.js";
import {
	createFakeFetch,
	type FakeResponse,
	jsonResponse,
	type Responder,
	routeByPath,
} from "../fixtures/fake-fetch.js";

// connector-ipos:unit/login-retry (the nightly sync failed on about half the nights with "iPOS
// /api/accounts/v1/user/login could not be reached": the runner sometimes cannot reach iPOS for a minute):
// - equivalence partitions of one login attempt's outcome: an answer; a failure at the network level (unreachable, a
//   reset connection, no answer within the request timeout); a 5xx; a refusal of the credentials (401, 403); any other
//   4xx (400, 404, 429); a 200 whose body is not the login's shape;
// - state transitions of the login: works at once (one request, no wait), fails then works (two requests, one wait),
//   fails on every attempt (three requests, two waits, the last failure thrown), refused (one request, no wait);
// - boundary values: the status around the retried range (499, 500, 599, 600), the policy's waits (none, one, the most
//   it may hold and one more, 0 ms, the longest and one more, a negative or not-a-number wait);
// - decision table of the policy: a policy or none x a retryable failure or not -> retried or thrown at once;
// - security: no logged line holds the e-mail, the password, the JWT, the app key or the server's message;
// - regression: without a policy the login keeps the transport's quick retries and nothing else.

const SERVER_SECRET_MESSAGE = "user manager@example.com not found";

interface Logged {
	level: "debug" | "info" | "warn" | "error";
	message: string;
	context: Record<string, unknown>;
}

function recordingLogger(): { logger: IposLogger; lines: Logged[] } {
	const lines: Logged[] = [];
	const push =
		(level: Logged["level"]) =>
		(message: string, context: Record<string, unknown> = {}) => {
			lines.push({ level, message, context });
		};
	return {
		lines,
		logger: {
			debug: push("debug"),
			info: push("info"),
			warn: push("warn"),
			error: push("error"),
		},
	};
}

function networkFailure(code = "ENOTFOUND"): Error {
	return new TypeError("fetch failed", {
		cause: Object.assign(new Error(`getaddrinfo ${code}`), { code }),
	});
}

function ok(token = makeJwt()): FakeResponse {
	return jsonResponse(envelope(makeLoginPayload(token)));
}

function failing(status: number): FakeResponse {
	return jsonResponse(errorEnvelope(status, SERVER_SECRET_MESSAGE), status);
}

/** A session on a fake fetch: the transport's own quick retries are on (3) so a test sees which one decides. */
function session(
	responder: Responder,
	loginRetry: LoginRetryPolicy | undefined,
	fetchOverride?: FetchLike,
) {
	const fake = createFakeFetch(routeByPath({ [LOGIN_PATH]: responder }));
	const { logger, lines } = recordingLogger();
	const waits: number[] = [];
	const quickWaits: number[] = [];
	const tokenStore = createMemoryTokenStore();
	const transport = createTransport({
		baseUrl: "https://pos.example.test",
		fetchImpl: fetchOverride ?? fake.fetch,
		defaultHeaders: { access_token: TEST_APP_ACCESS_TOKEN },
		retry: { attempts: 3, baseDelayMs: 500 },
		logger,
		requestTimeoutMs: 20,
		sleep: async (ms) => {
			quickWaits.push(ms);
		},
	});
	const auth = createAuthSession({
		email: TEST_EMAIL,
		password: TEST_PASSWORD,
		tokenStore,
		transport,
		logger,
		...(loginRetry === undefined ? {} : { loginRetry }),
		sleep: async (ms) => {
			waits.push(ms);
		},
	});
	return { auth, fake, lines, waits, quickWaits, tokenStore };
}

function expectNoSecret(lines: readonly Logged[], token?: string): void {
	const text = JSON.stringify(lines);
	expect(text).not.toContain(TEST_EMAIL);
	expect(text).not.toContain(TEST_PASSWORD);
	expect(text).not.toContain(TEST_APP_ACCESS_TOKEN);
	expect(text).not.toContain(SERVER_SECRET_MESSAGE);
	if (token !== undefined) expect(text).not.toContain(token);
}

afterEach(() => {
	vi.useRealTimers();
});

describe("the nightly login retry policy", () => {
	it("is three attempts over about two minutes", () => {
		expect(NIGHTLY_LOGIN_RETRY.waitsMs).toEqual([30_000, 90_000]);
		const total = NIGHTLY_LOGIN_RETRY.waitsMs.reduce((sum, w) => sum + w, 0);
		expect(total).toBe(120_000);
	});

	it.each([
		["no wait", []],
		["one wait of 0 ms", [0]],
		["the most waits", Array.from({ length: LOGIN_RETRY_MAX_WAITS }, () => 1)],
		["the longest wait", [LOGIN_RETRY_MAX_WAIT_MS]],
	])("accepts %s", (_label, waitsMs) => {
		expect(assertLoginRetryPolicy({ waitsMs })).toEqual({ waitsMs });
	});

	it.each([
		[
			"one wait too many",
			Array.from({ length: LOGIN_RETRY_MAX_WAITS + 1 }, () => 1),
		],
		["a wait one millisecond too long", [LOGIN_RETRY_MAX_WAIT_MS + 1]],
		["a negative wait", [-1]],
		["a wait that is not a number", [Number.NaN]],
		["an endless wait", [Number.POSITIVE_INFINITY]],
	])("refuses %s before any request", (_label, waitsMs) => {
		const request = vi.fn(() => Promise.reject(new Error("never called")));
		expect(() =>
			createAuthSession({
				email: TEST_EMAIL,
				password: TEST_PASSWORD,
				tokenStore: createMemoryTokenStore(),
				transport: { request },
				logger: recordingLogger().logger,
				loginRetry: { waitsMs },
			}),
		).toThrow(RangeError);
		expect(request).not.toHaveBeenCalled();
	});
});

describe("which login failures are retried", () => {
	it.each([
		[
			"an unreachable host",
			new IposNetworkError(LOGIN_PATH, null),
			"unreachable",
		],
		[
			"no answer in time",
			new IposNetworkError(LOGIN_PATH, null, "no answer within 30000 ms", true),
			"timeout",
		],
		["HTTP 500", httpError(500), "http 500"],
		["HTTP 503", httpError(503), "http 503"],
		["HTTP 599", httpError(599), "http 599"],
	])("retries %s", (_label, error, reason) => {
		expect(retryableLoginFailure(error)).toBe(reason);
	});

	it.each([
		["HTTP 400", httpError(400)],
		["HTTP 403 (a refusal turned into IposAuthError later)", httpError(403)],
		["HTTP 404", httpError(404)],
		["HTTP 429", httpError(429)],
		["HTTP 499", httpError(499)],
		["HTTP 600", httpError(600)],
		[
			"a refusal of the credentials",
			new IposAuthError({
				endpoint: LOGIN_PATH,
				status: 401,
				trackId: null,
				serverMessage: null,
			}),
		],
		["a body that is not the login's", new IposSchemaError(LOGIN_PATH, [])],
		["an abort", new DOMException("stopped", "AbortError")],
		["anything else", new Error("boom")],
	])("does not retry %s", (_label, error) => {
		expect(retryableLoginFailure(error)).toBeNull();
	});
});

function httpError(status: number): IposHttpError {
	return new IposHttpError({
		status,
		endpoint: LOGIN_PATH,
		trackId: null,
		serverMessage: SERVER_SECRET_MESSAGE,
	});
}

describe("a login with the nightly policy", () => {
	it("makes exactly one request and waits for nothing when the first attempt works", async () => {
		const token = makeJwt();
		const run = session(() => ok(token), NIGHTLY_LOGIN_RETRY);

		const payload = await run.auth.login();

		expect(payload.token).toBe(token);
		expect(run.fake.requestsTo(LOGIN_PATH)).toHaveLength(1);
		expect(run.waits).toEqual([]);
		expect(run.quickWaits).toEqual([]);
		expect(run.lines.filter((line) => line.level === "warn")).toEqual([]);
		expect((await run.tokenStore.get(TEST_EMAIL))?.token).toBe(token);
	});

	it("tries again after 30 s when iPOS cannot be reached, then logs in", async () => {
		const token = makeJwt();
		let calls = 0;
		const retried = session(() => {
			calls += 1;
			return calls === 1 ? networkFailure() : ok(token);
		}, NIGHTLY_LOGIN_RETRY);

		const payload = await retried.auth.login();

		expect(payload.token).toBe(token);
		expect(retried.fake.requestsTo(LOGIN_PATH)).toHaveLength(2);
		expect(retried.waits).toEqual([30_000]);
		expect(retried.quickWaits).toEqual([]);
		expect((await retried.tokenStore.get(TEST_EMAIL))?.token).toBe(token);
		const warnings = retried.lines.filter((line) => line.level === "warn");
		expect(warnings).toEqual([
			{
				level: "warn",
				message: "ipos login could not reach iPOS, retrying",
				context: {
					endpoint: LOGIN_PATH,
					attempt: 1,
					attempts: 3,
					reason: "unreachable",
					waitMs: 30_000,
				},
			},
		]);
		expectNoSecret(retried.lines, token);
	});

	it.each([
		["a reset connection", () => networkFailure("ECONNRESET"), "unreachable"],
		["HTTP 502", () => failing(502), "http 502"],
		["HTTP 503", () => failing(503), "http 503"],
	])("retries %s and then logs in", async (_label, first, reason) => {
		let calls = 0;
		const run = session(() => {
			calls += 1;
			return calls === 1 ? first() : ok();
		}, NIGHTLY_LOGIN_RETRY);

		await run.auth.login();

		expect(run.fake.requestsTo(LOGIN_PATH)).toHaveLength(2);
		expect(run.waits).toEqual([30_000]);
		expect(
			run.lines.find((line) => line.level === "warn")?.context.reason,
		).toBe(reason);
		expectNoSecret(run.lines);
	});

	it("retries a login that gets no answer within the request timeout", async () => {
		let calls = 0;
		const hanging: FetchLike = (_input, init) => {
			calls += 1;
			if (calls === 3) {
				return Promise.resolve(
					new Response(JSON.stringify(envelope(makeLoginPayload())), {
						status: 200,
					}),
				);
			}
			return new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(init.signal?.reason),
				);
			});
		};
		const run = session(() => ok(), NIGHTLY_LOGIN_RETRY, hanging);

		await run.auth.login();

		expect(calls).toBe(3);
		expect(run.waits).toEqual([30_000, 90_000]);
		expect(
			run.lines
				.filter((line) => line.level === "warn")
				.map((line) => line.context.reason),
		).toEqual(["timeout", "timeout"]);
	});

	it("gives up after three attempts over two minutes and throws the network failure", async () => {
		const run = session(() => networkFailure(), NIGHTLY_LOGIN_RETRY);

		const failure = await run.auth.login().catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(IposNetworkError);
		expect((failure as Error).message).toBe(
			`iPOS ${LOGIN_PATH} could not be reached`,
		);
		expect(run.fake.requestsTo(LOGIN_PATH)).toHaveLength(3);
		expect(run.waits).toEqual([30_000, 90_000]);
		expect(run.quickWaits).toEqual([]);
		expect(
			run.lines
				.filter((line) => line.level !== "debug")
				.map((line) => [line.level, line.context.attempt ?? null]),
		).toEqual([
			["warn", 1],
			["warn", 2],
			["error", null],
		]);
		expect(run.lines.at(-1)).toEqual({
			level: "error",
			message: "ipos login could not reach iPOS on any attempt",
			context: { endpoint: LOGIN_PATH, attempts: 3, reason: "unreachable" },
		});
		expect(await run.tokenStore.get(TEST_EMAIL)).toBeNull();
		expectNoSecret(run.lines);
	});

	it("throws the last 5xx when every attempt is answered with one", async () => {
		const run = session(() => failing(503), NIGHTLY_LOGIN_RETRY);

		const failure = await run.auth.login().catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(IposHttpError);
		expect((failure as IposHttpError).status).toBe(503);
		expect(run.fake.requestsTo(LOGIN_PATH)).toHaveLength(3);
		expectNoSecret(run.lines);
	});

	it.each([
		[401, IposAuthError],
		[403, IposAuthError],
	])(
		"never retries a refusal of the credentials (HTTP %i)",
		async (status, kind) => {
			const run = session(() => failing(status), NIGHTLY_LOGIN_RETRY);

			const failure = await run.auth.login().catch((error: unknown) => error);

			expect(failure).toBeInstanceOf(kind);
			expect(run.fake.requestsTo(LOGIN_PATH)).toHaveLength(1);
			expect(run.waits).toEqual([]);
			expect(run.lines.filter((line) => line.level === "warn")).toEqual([]);
		},
	);

	it.each([400, 404, 422, 429, 499])(
		"never retries another 4xx (HTTP %i)",
		async (status) => {
			const run = session(() => failing(status), NIGHTLY_LOGIN_RETRY);

			const failure = await run.auth.login().catch((error: unknown) => error);

			expect(failure).toBeInstanceOf(IposHttpError);
			expect((failure as IposHttpError).status).toBe(status);
			expect(run.fake.requestsTo(LOGIN_PATH)).toHaveLength(1);
			expect(run.waits).toEqual([]);
			expect(run.quickWaits).toEqual([]);
		},
	);

	it("never retries a 200 whose body is not the login's shape", async () => {
		const run = session(
			() => jsonResponse(envelope({ unexpected: true })),
			NIGHTLY_LOGIN_RETRY,
		);

		await expect(run.auth.login()).rejects.toBeInstanceOf(IposSchemaError);
		expect(run.fake.requestsTo(LOGIN_PATH)).toHaveLength(1);
	});

	it("shares one login between callers that ask while it is retrying", async () => {
		let calls = 0;
		const run = session(() => {
			calls += 1;
			return calls === 1 ? networkFailure() : ok();
		}, NIGHTLY_LOGIN_RETRY);

		await Promise.all([
			run.auth.login(),
			run.auth.getToken(),
			run.auth.login(),
		]);

		expect(run.fake.requestsTo(LOGIN_PATH)).toHaveLength(2);
		expect(run.waits).toEqual([30_000]);
	});

	it("a policy without waits makes one request and no quick retry", async () => {
		const run = session(() => networkFailure(), { waitsMs: [] });

		await expect(run.auth.login()).rejects.toBeInstanceOf(IposNetworkError);
		expect(run.fake.requestsTo(LOGIN_PATH)).toHaveLength(1);
		expect(run.lines.find((line) => line.level === "error")?.context).toEqual({
			endpoint: LOGIN_PATH,
			attempts: 1,
			reason: "unreachable",
		});
	});
});

describe("a login without a policy (regression)", () => {
	it("keeps the transport's quick retries and no long wait", async () => {
		const run = session(() => networkFailure(), undefined);

		await expect(run.auth.login()).rejects.toBeInstanceOf(IposNetworkError);
		expect(run.fake.requestsTo(LOGIN_PATH)).toHaveLength(3);
		expect(run.quickWaits).toEqual([500, 1000]);
		expect(run.waits).toEqual([]);
		expect(
			run.lines.some((line) => line.message.startsWith("ipos login could")),
		).toBe(false);
	});

	it("still refuses a 401 at once", async () => {
		const run = session(() => failing(401), undefined);

		await expect(run.auth.login()).rejects.toBeInstanceOf(IposAuthError);
		expect(run.fake.requestsTo(LOGIN_PATH)).toHaveLength(1);
	});
});

describe("the policy through the client and the connector", () => {
	it("the client waits 30 s, then 90 s, between its three attempts", async () => {
		vi.useFakeTimers();
		const fake = createFakeFetch(
			routeByPath({ [LOGIN_PATH]: () => networkFailure() }),
		);
		const client = createIposClient({
			email: TEST_EMAIL,
			password: TEST_PASSWORD,
			appAccessToken: TEST_APP_ACCESS_TOKEN,
			fetch: fake.fetch,
			loginRetry: NIGHTLY_LOGIN_RETRY,
		});

		const outcome = client.login().catch((error: unknown) => error);
		await vi.advanceTimersByTimeAsync(0);
		expect(fake.requestsTo(LOGIN_PATH)).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(29_999);
		expect(fake.requestsTo(LOGIN_PATH)).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(fake.requestsTo(LOGIN_PATH)).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(89_999);
		expect(fake.requestsTo(LOGIN_PATH)).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(await outcome).toBeInstanceOf(IposNetworkError);
		expect(fake.requestsTo(LOGIN_PATH)).toHaveLength(3);
	});

	it("the connector's authenticate retries the login and still refuses bad credentials at once", async () => {
		let calls = 0;
		const flaky = createFakeFetch(
			routeByPath({
				[LOGIN_PATH]: () => {
					calls += 1;
					return calls === 1 ? networkFailure() : ok();
				},
			}),
		);
		const { logger, lines } = recordingLogger();
		const connector = createIposConnector({
			fetch: flaky.fetch,
			logger,
			loginRetry: { waitsMs: [0, 0] },
		});
		await connector.authenticate({
			email: TEST_EMAIL,
			password: TEST_PASSWORD,
			appAccessToken: TEST_APP_ACCESS_TOKEN,
		});
		expect(flaky.requestsTo(LOGIN_PATH)).toHaveLength(2);
		expectNoSecret(lines);

		const refusing = createFakeFetch(
			routeByPath({ [LOGIN_PATH]: () => failing(401) }),
		);
		const refused = createIposConnector({
			fetch: refusing.fetch,
			loginRetry: { waitsMs: [0, 0] },
		});
		await expect(
			refused.authenticate({
				email: TEST_EMAIL,
				password: TEST_PASSWORD,
				appAccessToken: TEST_APP_ACCESS_TOKEN,
			}),
		).rejects.toMatchObject({ name: "ConnectorAuthError" });
		expect(refusing.requestsTo(LOGIN_PATH)).toHaveLength(1);
	});
});
