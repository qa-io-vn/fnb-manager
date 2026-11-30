import { ConnectorAuthError } from "@fnb/connector-core";
import { IposNetworkError, LOGIN_PATH } from "@fnb/connector-ipos";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type AccountEntry,
	connectAccount,
	lineLogger,
} from "../../src/index.js";
import { IPOS_ENTRY } from "../support/snapshot.js";

// runner:unit/connect-login-retry (the nightly sync's login retry, wired through connectAccount):
// - equivalence partitions of the login answers on a fake fetch: works at once, unreachable then works, unreachable on
//   every attempt, a refusal of the credentials (401), another 4xx (404), a 5xx then works;
// - decision table: a retry policy given or not x a retryable failure or not -> how many requests are counted;
// - boundary values: a policy of zero waits (one attempt), the counted requests (1, 2, 3);
// - security: the lines written hold no e-mail, password, application key or JWT; the mock connector ignores both
//   options, and the global fetch is never used;
// - lineLogger: warnings and errors become one line with their context, debug and info stay quiet, empty fields drop.

const ENTRY = IPOS_ENTRY as Extract<AccountEntry, { connector: "ipos-fabi" }>;
const APP_KEY = ENTRY.appAccessToken ?? "";
const COMPANY = "00000000-0000-4000-8000-0000000007c1";

function base64Url(text: string): string {
	return Buffer.from(text, "utf8").toString("base64url");
}

function jwt(): string {
	const claims = {
		id: "00000000-0000-4000-8000-0000000007a1",
		cp: COMPANY,
		exp: Math.floor(Date.now() / 1000) + 7 * 86_400,
	};
	return `${base64Url('{"alg":"HS256"}')}.${base64Url(JSON.stringify(claims))}.${base64Url("sig")}`;
}

const TOKEN = jwt();

function loginAnswer(): Response {
	return new Response(
		JSON.stringify({
			data: {
				user: { id: "u-1", email: ENTRY.email },
				company: { id: COMPANY },
				brands: [],
				cities: [],
				stores: [],
				token: TOKEN,
			},
			track_id: "t-1",
		}),
		{ status: 200, headers: { "content-type": "application/json" } },
	);
}

function failure(status: number): Response {
	return new Response(
		JSON.stringify({
			error: { code: status, message: "the server's own words" },
			track_id: "t-2",
		}),
		{ status, headers: { "content-type": "application/json" } },
	);
}

type Answer = Response | Error;

function fakeFetch(answers: readonly (() => Answer)[]) {
	const paths: string[] = [];
	const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
		const url = new URL(typeof input === "string" ? input : input.toString());
		paths.push(url.pathname);
		const answer = answers[Math.min(paths.length - 1, answers.length - 1)];
		const value = answer?.() ?? new Error("no answer");
		if (value instanceof Error) throw value;
		return value;
	});
	return { fetch, paths };
}

const unreachable = () => new TypeError("fetch failed");

afterEach(() => {
	vi.restoreAllMocks();
});

function expectNoSecret(lines: readonly string[]): void {
	const text = lines.join("\n");
	expect(text).not.toContain(ENTRY.email);
	expect(text).not.toContain(ENTRY.password);
	expect(text).not.toContain(APP_KEY);
	expect(text).not.toContain(TOKEN);
	expect(text).not.toContain("the server's own words");
}

describe("connectAccount with a login retry policy", () => {
	it("logs in with one request when iPOS answers at once, and writes nothing", async () => {
		const network = vi.spyOn(globalThis, "fetch");
		const { fetch, paths } = fakeFetch([loginAnswer]);
		const lines: string[] = [];

		const session = await connectAccount(
			IPOS_ENTRY,
			{},
			{
				fetch,
				loginRetry: { waitsMs: [0, 0] },
				log: (line) => lines.push(line),
			},
		);

		expect(paths).toEqual([LOGIN_PATH]);
		expect(session.httpRequests()).toBe(1);
		expect(lines).toEqual([]);
		expect(network).not.toHaveBeenCalled();
	});

	it("tries again when iPOS cannot be reached, writing one line per retry without a secret", async () => {
		const { fetch, paths } = fakeFetch([unreachable, loginAnswer]);
		const lines: string[] = [];

		const session = await connectAccount(
			IPOS_ENTRY,
			{},
			{
				fetch,
				loginRetry: { waitsMs: [0, 0] },
				log: (line) => lines.push(line),
			},
		);

		expect(paths).toEqual([LOGIN_PATH, LOGIN_PATH]);
		expect(session.httpRequests()).toBe(2);
		expect(lines).toEqual([
			`ipos login could not reach iPOS, retrying (endpoint ${LOGIN_PATH}, attempt 1, attempts 3, reason unreachable, waitMs 0)`,
		]);
		expectNoSecret(lines);
	});

	it("retries a 5xx answer the same way", async () => {
		const { fetch, paths } = fakeFetch([() => failure(503), loginAnswer]);
		const lines: string[] = [];

		await connectAccount(
			IPOS_ENTRY,
			{},
			{
				fetch,
				loginRetry: { waitsMs: [0, 0] },
				log: (line) => lines.push(line),
			},
		);

		expect(paths).toHaveLength(2);
		expect(lines[0]).toContain("reason http 503");
		expectNoSecret(lines);
	});

	it("gives up after the last attempt with the network failure and a closing line", async () => {
		const { fetch, paths } = fakeFetch([unreachable]);
		const lines: string[] = [];

		const failed = await connectAccount(
			IPOS_ENTRY,
			{},
			{
				fetch,
				loginRetry: { waitsMs: [0, 0] },
				log: (line) => lines.push(line),
			},
		).catch((error: unknown) => error);

		expect(failed).toBeInstanceOf(IposNetworkError);
		expect(failed).not.toBeInstanceOf(ConnectorAuthError);
		expect(paths).toHaveLength(3);
		expect(lines).toHaveLength(3);
		expect(lines.at(-1)).toBe(
			`ipos login could not reach iPOS on any attempt (endpoint ${LOGIN_PATH}, attempts 3, reason unreachable)`,
		);
		expectNoSecret(lines);
	});

	it("never retries a refusal of the credentials: one request, an auth error, no line", async () => {
		const { fetch, paths } = fakeFetch([() => failure(401), loginAnswer]);
		const lines: string[] = [];

		await expect(
			connectAccount(
				IPOS_ENTRY,
				{},
				{
					fetch,
					loginRetry: { waitsMs: [0, 0] },
					log: (line) => lines.push(line),
				},
			),
		).rejects.toBeInstanceOf(ConnectorAuthError);
		expect(paths).toHaveLength(1);
		expect(lines).toEqual([]);
	});

	it("never retries another 4xx", async () => {
		const { fetch, paths } = fakeFetch([() => failure(404), loginAnswer]);

		await expect(
			connectAccount(
				IPOS_ENTRY,
				{},
				{ fetch, loginRetry: { waitsMs: [0, 0] } },
			),
		).rejects.toThrow("HTTP 404");
		expect(paths).toHaveLength(1);
	});

	it("a policy of no waits makes a single attempt", async () => {
		const { fetch, paths } = fakeFetch([unreachable, loginAnswer]);

		await expect(
			connectAccount(IPOS_ENTRY, {}, { fetch, loginRetry: { waitsMs: [] } }),
		).rejects.toBeInstanceOf(IposNetworkError);
		expect(paths).toHaveLength(1);
	});

	it("without a policy keeps the quick retries of the transport and writes nothing (the Edge Function's path)", async () => {
		const { fetch, paths } = fakeFetch([() => failure(401)]);
		const lines: string[] = [];

		await expect(
			connectAccount(
				IPOS_ENTRY,
				{},
				{ fetch, log: (line) => lines.push(line) },
			),
		).rejects.toBeInstanceOf(ConnectorAuthError);
		expect(paths).toHaveLength(1);
		expect(lines).toEqual([]);
	});

	it("the mock connector takes both options and makes no request", async () => {
		const network = vi.spyOn(globalThis, "fetch");
		const entry: AccountEntry = { key: "mock-1", connector: "mock", seed: 1 };
		const lines: string[] = [];

		const session = await connectAccount(
			entry,
			{},
			{ loginRetry: { waitsMs: [0, 0] }, log: (line) => lines.push(line) },
		);

		expect(session.httpRequests()).toBe(0);
		expect(session.ipos).toBeNull();
		expect(lines).toEqual([]);
		expect(network).not.toHaveBeenCalled();
	});
});

describe("lineLogger", () => {
	it("writes warnings and errors as one line each and keeps debug and info quiet", () => {
		const lines: string[] = [];
		const logger = lineLogger((line) => lines.push(line));

		logger.debug("debug", { a: 1 });
		logger.info("info", { a: 1 });
		logger.warn("warned", { endpoint: "/x", attempt: 1, timedOut: false });
		logger.error("failed");
		logger.warn("sparse", { kept: "yes", empty: null, missing: undefined });

		expect(lines).toEqual([
			"warned (endpoint /x, attempt 1, timedOut false)",
			"failed",
			"sparse (kept yes)",
		]);
	});
});
