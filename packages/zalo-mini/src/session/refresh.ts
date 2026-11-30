// Renewing an expired session with its Supabase refresh token (deep dive B16). A session lasts an hour (jwt_expiry);
// signing in through zalo-session again costs one Auth verify (30 per 5 minutes per IP, ADR-037) and needs the Zalo
// relay, so both session clients first ask Auth for new tokens and sign in through Zalo only when Auth refuses. The
// tokens prove nothing by themselves: row-level security and the membership still decide every call, and a member
// who is deactivated or withdraws loses every Auth session (app.deactivate_staff deletes them), so the refresh is
// refused and the app signs in through Zalo, which answers unpaired.

/** Where Auth renews a session, after the data endpoint's URL (the project's URL, or /supabase locally). */
export const AUTH_REFRESH_PATH = "/auth/v1/token?grant_type=refresh_token";

/**
 * How long a session keeps the profile zalo-session gave it (the member's role and stores, the customer's membership)
 * while it is renewed with its refresh token. Past it, the app signs in through Zalo again, which reads them afresh.
 */
export const PROFILE_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/** A detail is a short technical code for a Development build's error line, never a token. */
export const DETAIL_CODE_PATTERN = /^[a-z_]{1,40}$/;

export function refreshEndpointOf(dataUrl: string): string {
	return `${dataUrl.trim().replace(/\/+$/, "")}${AUTH_REFRESH_PATH}`;
}

export interface RenewedTokens {
	readonly accessToken: string;
	readonly refreshToken: string;
	readonly expiresAt: number;
}

export type RefreshOutcome =
	| { readonly kind: "renewed"; readonly tokens: RenewedTokens }
	/** Auth will not renew it (a revoked session, a used or unknown token, a malformed answer): sign in through Zalo. */
	| { readonly kind: "refused"; readonly detail: string }
	/** Auth could not be asked (no network, a 5xx, a 429): keep the session and try later, without signing in again. */
	| {
			readonly kind: "unreachable";
			readonly reason: "network" | "unavailable";
			readonly detail: string;
	  };

interface RenewableSession {
	readonly refreshToken: string;
	readonly profileAt?: number;
}

/** Whether a stored session may be renewed with its refresh token rather than by signing in through Zalo. */
export function canRefresh(session: RenewableSession, nowMs: number): boolean {
	if (session.refreshToken === "") return false;
	const at = session.profileAt;
	if (at === undefined || !Number.isFinite(at)) return false;
	return nowMs - at < PROFILE_MAX_AGE_MS && at - nowMs < PROFILE_MAX_AGE_MS;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The error code of a JSON answer ("error" or "error_code"), when it is a short code. */
export async function answerCodeOf(response: Response): Promise<string | null> {
	try {
		const body: unknown = await response.json();
		if (!isRecord(body)) return null;
		const code = body.error_code ?? body.error;
		return typeof code === "string" && DETAIL_CODE_PATTERN.test(code)
			? code
			: null;
	} catch {
		return null;
	}
}

export function readRenewedTokens(
	value: unknown,
	nowMs: number,
): RenewedTokens | null {
	if (!isRecord(value)) return null;
	const { access_token, refresh_token, expires_at, expires_in } = value;
	if (typeof access_token !== "string" || access_token === "") return null;
	if (typeof refresh_token !== "string" || refresh_token === "") return null;
	const expiresAt =
		typeof expires_at === "number" && Number.isFinite(expires_at)
			? expires_at
			: typeof expires_in === "number" &&
					Number.isFinite(expires_in) &&
					expires_in > 0
				? Math.floor(nowMs / 1000) + expires_in
				: null;
	if (expiresAt === null) return null;
	return {
		accessToken: access_token,
		refreshToken: refresh_token,
		expiresAt,
	};
}

export interface RefreshRequest {
	readonly endpoint: string;
	readonly publishableKey: string;
	readonly refreshToken: string;
	readonly send: typeof fetch;
	readonly nowMs: number;
}

export async function refreshTokens(
	request: RefreshRequest,
): Promise<RefreshOutcome> {
	let response: Response;
	try {
		response = await request.send(request.endpoint, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				apikey: request.publishableKey,
			},
			body: JSON.stringify({ refresh_token: request.refreshToken }),
		});
	} catch {
		return { kind: "unreachable", reason: "network", detail: "refresh fetch" };
	}
	if (!response.ok) {
		const code = await answerCodeOf(response);
		const detail = `refresh ${response.status}${code === null ? "" : ` ${code}`}`;
		return response.status >= 500 || response.status === 429
			? { kind: "unreachable", reason: "unavailable", detail }
			: { kind: "refused", detail };
	}
	let tokens: RenewedTokens | null = null;
	try {
		tokens = readRenewedTokens(await response.json(), request.nowMs);
	} catch {
		tokens = null;
	}
	return tokens === null
		? { kind: "refused", detail: "refresh answer" }
		: { kind: "renewed", tokens };
}
