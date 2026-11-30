import { z } from "zod";
import {
	IposAuthError,
	IposHttpError,
	IposNetworkError,
	IposSchemaError,
} from "./errors.js";
import { sleepUnlessAborted, type Transport } from "./http.js";
import type { IposLogger } from "./logger.js";
import { optionalText } from "./schemas/common.js";
import { type LoginPayload, loginResponseSchema } from "./schemas/login.js";

export const LOGIN_PATH = "/api/accounts/v1/user/login";
export const TOKEN_REFRESH_WINDOW_MS = 12 * 60 * 60 * 1000;

/**
 * How the login tries again when iPOS cannot be reached: the wait before each retry, so a policy of n waits makes at
 * most n + 1 attempts. Only a failure at the network level (no connection, a reset, no answer within the request
 * timeout) or a 5xx answer is retried; a refusal of the credentials (401, 403), any other 4xx (429 included), a body
 * that does not match the schema and an abort end the login at once. Each attempt is one request: the transport's
 * quick retries are off for it. Without a policy the login is one request with the transport's quick retries, as
 * before.
 */
export interface LoginRetryPolicy {
	readonly waitsMs: readonly number[];
}

/**
 * The nightly sync's policy: three attempts over about two minutes (waits of 30 s and 90 s). The runner of the nightly
 * job sometimes cannot reach iPOS for a minute or so; a login that works at once makes no extra call.
 */
export const NIGHTLY_LOGIN_RETRY: LoginRetryPolicy = {
	waitsMs: [30_000, 90_000],
};

/** The most retries a policy may hold, and the longest single wait (10 minutes). */
export const LOGIN_RETRY_MAX_WAITS = 5;
export const LOGIN_RETRY_MAX_WAIT_MS = 600_000;

export function assertLoginRetryPolicy(
	policy: LoginRetryPolicy,
): LoginRetryPolicy {
	if (!Array.isArray(policy.waitsMs)) {
		throw new RangeError("a login retry policy needs a list of waits");
	}
	if (policy.waitsMs.length > LOGIN_RETRY_MAX_WAITS) {
		throw new RangeError(
			`a login retry policy holds at most ${LOGIN_RETRY_MAX_WAITS} waits, got ${policy.waitsMs.length}`,
		);
	}
	for (const wait of policy.waitsMs) {
		if (
			typeof wait !== "number" ||
			!Number.isFinite(wait) ||
			wait < 0 ||
			wait > LOGIN_RETRY_MAX_WAIT_MS
		) {
			throw new RangeError(
				`a login retry wait must be from 0 to ${LOGIN_RETRY_MAX_WAIT_MS} ms, got ${String(wait)}`,
			);
		}
	}
	return policy;
}

/** Why a failed login attempt may be tried again ("unreachable", "timeout", "http 503"), or null when it must not be. */
export function retryableLoginFailure(error: unknown): string | null {
	if (error instanceof IposNetworkError) {
		return error.timedOut ? "timeout" : "unreachable";
	}
	if (
		error instanceof IposHttpError &&
		error.status >= 500 &&
		error.status <= 599
	) {
		return `http ${error.status}`;
	}
	return null;
}

export interface StoredToken {
	token: string;
	expiresAt: number;
	companyUid: string;
	userUid: string;
}

export interface TokenStore {
	get(key: string): Promise<StoredToken | null>;
	set(key: string, token: StoredToken): Promise<void>;
}

export function createMemoryTokenStore(): TokenStore {
	const tokens = new Map<string, StoredToken>();
	return {
		async get(key) {
			return tokens.get(key) ?? null;
		},
		async set(key, token) {
			tokens.set(key, token);
		},
	};
}

export const jwtClaimsSchema = z.looseObject({
	id: z.string(),
	ut: optionalText,
	email: optionalText,
	cp: z.string(),
	iat: z.number().optional(),
	exp: z.number(),
});

export type JwtClaims = z.infer<typeof jwtClaimsSchema>;

function malformedToken(reason: string): IposAuthError {
	return new IposAuthError({
		endpoint: LOGIN_PATH,
		status: null,
		trackId: null,
		serverMessage: reason,
	});
}

export function decodeBase64Url(segment: string): string {
	const base64 = segment.replaceAll("-", "+").replaceAll("_", "/");
	const padding = "=".repeat((4 - (base64.length % 4)) % 4);
	const binary = atob(`${base64}${padding}`);
	const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
	return new TextDecoder("utf-8").decode(bytes);
}

export function decodeJwtPayload(token: string): JwtClaims {
	const segments = token.split(".");
	const payloadSegment = segments[1];
	if (segments.length !== 3 || !payloadSegment) {
		throw malformedToken("login returned a token that is not a JWT");
	}
	let payload: unknown;
	try {
		payload = JSON.parse(decodeBase64Url(payloadSegment));
	} catch {
		throw malformedToken("login returned a JWT whose payload is not JSON");
	}
	const claims = jwtClaimsSchema.safeParse(payload);
	if (!claims.success) {
		throw new IposSchemaError(
			LOGIN_PATH,
			claims.error.issues,
			"returned a JWT with unexpected claims",
		);
	}
	return claims.data;
}

export function toStoredToken(token: string): StoredToken {
	const claims = decodeJwtPayload(token);
	return {
		token,
		expiresAt: claims.exp * 1000,
		companyUid: claims.cp,
		userUid: claims.id,
	};
}

export function isTokenFresh(stored: StoredToken, now: number): boolean {
	return stored.expiresAt - now > TOKEN_REFRESH_WINDOW_MS;
}

export interface AuthSessionOptions {
	email: string;
	password: string;
	tokenStore: TokenStore;
	transport: Transport;
	logger: IposLogger;
	now?: () => number;
	/** retries of a login that cannot reach iPOS (LoginRetryPolicy); none by default */
	loginRetry?: LoginRetryPolicy;
	/** the wait between login attempts (tests pass a fake) */
	sleep?: (ms: number) => Promise<void>;
}

export interface AuthSession {
	getToken(signal?: AbortSignal): Promise<string>;
	login(signal?: AbortSignal): Promise<LoginPayload>;
}

const CREDENTIAL_REJECTION_STATUSES = new Set([401, 403]);

function asAuthError(error: unknown): unknown {
	if (
		error instanceof IposHttpError &&
		CREDENTIAL_REJECTION_STATUSES.has(error.status)
	) {
		return new IposAuthError({
			endpoint: error.endpoint,
			status: error.status,
			trackId: error.trackId,
			serverMessage: error.serverMessage,
		});
	}
	return error;
}

export function settleUnlessAborted<T>(
	work: Promise<T>,
	signal: AbortSignal | undefined,
): Promise<T> {
	if (!signal) {
		return work;
	}
	if (signal.aborted) {
		work.catch(() => undefined);
		return Promise.reject(signal.reason);
	}
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		work.then(resolve, reject).finally(() => {
			signal.removeEventListener("abort", onAbort);
		});
	});
}

export function createAuthSession(options: AuthSessionOptions): AuthSession {
	const { email, password, tokenStore, transport, logger } = options;
	const now = options.now ?? Date.now;
	const loginRetry =
		options.loginRetry === undefined
			? null
			: assertLoginRetryPolicy(options.loginRetry);
	const sleep =
		options.sleep ?? ((ms: number) => sleepUnlessAborted(ms, undefined));
	let inFlightLogin: Promise<LoginPayload> | null = null;

	function requestLogin(): Promise<{ data: LoginPayload }> {
		return transport.request({
			method: "POST",
			path: LOGIN_PATH,
			body: { email, password },
			headers: { "content-type": "application/json" },
			schema: loginResponseSchema,
			// with a policy each attempt is one request, so the policy alone decides how often iPOS is asked
			...(loginRetry === null ? {} : { attempts: 1 }),
		});
	}

	// Only the endpoint, the attempt numbers, the reason and the wait are logged: never the e-mail, the password, a token
	// or the server's message.
	async function requestLoginWithRetries(): Promise<{ data: LoginPayload }> {
		const waits = loginRetry?.waitsMs ?? [];
		const attempts = waits.length + 1;
		for (let attempt = 1; ; attempt += 1) {
			try {
				return await requestLogin();
			} catch (error) {
				const reason =
					loginRetry === null ? null : retryableLoginFailure(error);
				if (reason === null) {
					throw error;
				}
				const waitMs = waits[attempt - 1];
				if (waitMs === undefined) {
					logger.error("ipos login could not reach iPOS on any attempt", {
						endpoint: LOGIN_PATH,
						attempts,
						reason,
					});
					throw error;
				}
				logger.warn("ipos login could not reach iPOS, retrying", {
					endpoint: LOGIN_PATH,
					attempt,
					attempts,
					reason,
					waitMs,
				});
				await sleep(waitMs);
			}
		}
	}

	async function performLogin(): Promise<LoginPayload> {
		logger.debug("ipos login", { endpoint: LOGIN_PATH });
		let payload: LoginPayload;
		try {
			const envelope = await requestLoginWithRetries();
			payload = envelope.data;
		} catch (error) {
			throw asAuthError(error);
		}
		await tokenStore.set(email, toStoredToken(payload.token));
		logger.info("ipos login succeeded", {
			stores: payload.stores.length,
			brands: payload.brands.length,
		});
		return payload;
	}

	function login(signal?: AbortSignal): Promise<LoginPayload> {
		if (signal?.aborted) {
			return Promise.reject(signal.reason);
		}
		if (!inFlightLogin) {
			inFlightLogin = performLogin().finally(() => {
				inFlightLogin = null;
			});
		}
		return settleUnlessAborted(inFlightLogin, signal);
	}

	async function getToken(signal?: AbortSignal): Promise<string> {
		const stored = await tokenStore.get(email);
		if (stored && isTokenFresh(stored, now())) {
			return stored.token;
		}
		const payload = await login(signal);
		return payload.token;
	}

	return { getToken, login };
}
