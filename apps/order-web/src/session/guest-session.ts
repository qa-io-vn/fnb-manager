import type { PlatformStorage } from "@fnb/ordering";

// A web guest's session (ADR-086; design proposal 2.2 G1): minted by the web-order-session function after the delivery
// gate, kept on this browser under the brand's prefix with the signed device id the function gave, refreshed at the
// project's Auth when its access token ends, and passed through the gate again (with the session as proof, counted by
// the function's limits) only when there is none, the gate's 12 hours are over, the store changed, or a placement
// answered gate_expired. Nothing about a refused or failed mint is kept.

export const SESSION_KEY = "session";
export const DEVICE_KEY = "device";
/** refresh an access token this long before it ends */
export const REFRESH_MARGIN_SECONDS = 60;
const DEVICE_PATTERN = /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/;
const JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
export const STORE_CODE_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

export interface GuestSession {
	readonly accessToken: string;
	readonly refreshToken: string;
	/** when the access token ends (seconds since the epoch) */
	readonly expiresAt: number;
	/** when the gate ends (ms since the epoch): a write needs the gate again after it */
	readonly gateExpiresAt: number;
	/** the store the gate was passed at */
	readonly store: string;
	readonly mode: "delivery";
	/** the guest's login (the token's sub) and tenant (its app_metadata) */
	readonly userId: string;
	readonly tenantId: string;
}

/** The claims of an access token the page needs (no signature check: the server checks every call). */
export function tokenClaims(
	token: string,
): { readonly userId: string; readonly tenantId: string } | null {
	if (!JWT_PATTERN.test(token)) return null;
	try {
		const payload = (token.split(".")[1] ?? "")
			.replace(/-/g, "+")
			.replace(/_/g, "/");
		const claims = JSON.parse(atob(payload)) as {
			sub?: unknown;
			app_metadata?: { tenant_id?: unknown; channel?: unknown };
		};
		const userId = claims.sub;
		const tenantId = claims.app_metadata?.tenant_id;
		return typeof userId === "string" &&
			userId !== "" &&
			typeof tenantId === "string" &&
			tenantId !== "" &&
			claims.app_metadata?.channel === "web"
			? { userId, tenantId }
			: null;
	} catch {
		return null;
	}
}

/** A session read back from the browser, or null for anything malformed. */
export function readStoredSession(raw: string | null): GuestSession | null {
	if (raw === null || raw === "") return null;
	try {
		const row = JSON.parse(raw) as Record<string, unknown>;
		const { accessToken, refreshToken, expiresAt, gateExpiresAt, store, mode } =
			row;
		if (
			typeof accessToken !== "string" ||
			typeof refreshToken !== "string" ||
			refreshToken === "" ||
			refreshToken.length > 200 ||
			typeof expiresAt !== "number" ||
			!Number.isFinite(expiresAt) ||
			typeof gateExpiresAt !== "number" ||
			!Number.isFinite(gateExpiresAt) ||
			typeof store !== "string" ||
			!STORE_CODE_PATTERN.test(store) ||
			mode !== "delivery"
		)
			return null;
		const claims = tokenClaims(accessToken);
		if (claims === null) return null;
		return {
			accessToken,
			refreshToken,
			expiresAt,
			gateExpiresAt,
			store,
			mode,
			...claims,
		};
	} catch {
		return null;
	}
}

export function storeSession(
	storage: PlatformStorage,
	session: GuestSession | null,
): void {
	if (session === null) {
		storage.removeItem(SESSION_KEY);
		return;
	}
	const { userId: _u, tenantId: _t, ...kept } = session;
	storage.setItem(SESSION_KEY, JSON.stringify(kept));
}

/** The signed device id kept for this brand, or null for none or a malformed one (the function then issues one). */
export function storedDevice(storage: PlatformStorage): string | null {
	const device = storage.getItem(DEVICE_KEY);
	return device !== null && DEVICE_PATTERN.test(device) ? device : null;
}

export type SessionStep =
	/** the session can be used as it is */
	| "use"
	/** its access token ends: refresh it at Auth first */
	| "refresh"
	/** none, another store's, or its gate is over: pass the gate (with the session as proof when there is one) */
	| "gate";

/**
 * What to do with the session kept for a store at a time (ms): the decision table of 2.2 step 6 as the page sees it.
 * The gate decides first (a write needs it); a valid gate with an ending token only needs a refresh.
 */
export function nextStep(
	session: GuestSession | null,
	store: string,
	now: number,
): SessionStep {
	if (session === null || session.store !== store) return "gate";
	if (session.gateExpiresAt <= now) return "gate";
	if (session.expiresAt * 1000 <= now + REFRESH_MARGIN_SECONDS * 1000)
		return "refresh";
	return "use";
}

/** Whether the access token can prove the guest to the gate (it must still be valid: the function verifies it). */
export function canProve(session: GuestSession | null, now: number): boolean {
	return (
		session !== null &&
		session.expiresAt * 1000 > now + REFRESH_MARGIN_SECONDS * 1000
	);
}

export type MintResult =
	| {
			readonly kind: "ok";
			readonly session: GuestSession;
			readonly device: string;
	  }
	/** the gate is closed for this store now: the mode is not offered, the store is unknown or not taking orders */
	| {
			readonly kind: "refused";
			readonly refusal: string;
			readonly ordering: Readonly<Record<string, unknown>> | null;
	  }
	/** a limit: try later (rate_limited, busy_try_later, over_capacity) */
	| {
			readonly kind: "later";
			readonly refusal: string;
			readonly retryAfterSeconds: number;
	  }
	| { readonly kind: "failed"; readonly reason: "network" | "server" };

export interface MintRequest {
	readonly store: string;
	readonly device: string | null;
	/** how long the page was open before asking (friction against scripts, never authentication) */
	readonly elapsedMs: number;
	/** the existing session's access token, sent as proof of the same guest */
	readonly proof: string | null;
}

function record(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

/** Reads the function's answer; anything unexpected is a server failure (never a session). */
export function readMintAnswer(
	status: number,
	body: unknown,
	store: string,
	retryAfter: string | null,
	now: number,
): MintResult {
	const row = record(body);
	if (status === 200 && (row.state === "created" || row.state === "reused")) {
		const session = record(row.session);
		const accessToken = session.access_token;
		const refreshToken = session.refresh_token;
		const expiresAt = session.expires_at;
		const device = row.device;
		const gate =
			typeof row.gate_expires_at === "string"
				? Date.parse(row.gate_expires_at)
				: Number.NaN;
		const claims =
			typeof accessToken === "string" ? tokenClaims(accessToken) : null;
		if (
			claims === null ||
			typeof accessToken !== "string" ||
			typeof refreshToken !== "string" ||
			typeof expiresAt !== "number" ||
			typeof device !== "string" ||
			!DEVICE_PATTERN.test(device)
		)
			return { kind: "failed", reason: "server" };
		return {
			kind: "ok",
			device,
			session: {
				accessToken,
				refreshToken,
				expiresAt,
				// a gate without an end the page can read is taken as 12 hours from now
				gateExpiresAt: Number.isNaN(gate) ? now + 12 * 3_600_000 : gate,
				store,
				mode: "delivery",
				...claims,
			},
		};
	}
	const refusal = typeof row.refusal === "string" ? row.refusal : "";
	if (status === 429 && refusal !== "") {
		const seconds = Number.parseInt(retryAfter ?? "", 10);
		return {
			kind: "later",
			refusal,
			retryAfterSeconds:
				Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) : 60,
		};
	}
	if (status === 422 && refusal !== "") {
		const ordering = record(row.ordering);
		return {
			kind: "refused",
			refusal,
			ordering: Object.keys(ordering).length > 0 ? ordering : null,
		};
	}
	return { kind: "failed", reason: "server" };
}

/** Passes the delivery gate: POST web-order-session from this origin (the browser sends Origin itself). */
export async function mintGuestSession(
	sessionUrl: string,
	request: MintRequest,
	now: () => number = Date.now,
	send: typeof fetch = (input, init) => fetch(input, init),
): Promise<MintResult> {
	let response: Response;
	try {
		response = await send(sessionUrl, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(request.proof === null
					? {}
					: { authorization: `Bearer ${request.proof}` }),
			},
			body: JSON.stringify({
				mode: "delivery",
				store: request.store,
				...(request.device === null ? {} : { device: request.device }),
				elapsed_ms: Math.max(
					0,
					Math.min(86_400_000, Math.round(request.elapsedMs)),
				),
			}),
			credentials: "omit",
			referrerPolicy: "no-referrer",
			cache: "no-store",
		});
	} catch {
		return { kind: "failed", reason: "network" };
	}
	let body: unknown = null;
	try {
		body = await response.json();
	} catch {
		body = null;
	}
	return readMintAnswer(
		response.status,
		body,
		request.store,
		response.headers.get("retry-after"),
		now(),
	);
}

export type RefreshResult =
	| {
			readonly kind: "ok";
			readonly accessToken: string;
			readonly refreshToken: string;
			readonly expiresAt: number;
	  }
	/** the refresh token is no longer valid (revoked 24 h after the last gate, or used): pass the gate anew */
	| { readonly kind: "ended" }
	| { readonly kind: "failed" };

/** Refreshes the session at the project's Auth (the refresh token is rotated). */
export async function refreshGuestSession(
	supabaseUrl: string,
	publishableKey: string,
	refreshToken: string,
	send: typeof fetch = (input, init) => fetch(input, init),
): Promise<RefreshResult> {
	let response: Response;
	try {
		response = await send(
			`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`,
			{
				method: "POST",
				headers: {
					apikey: publishableKey,
					"content-type": "application/json",
				},
				body: JSON.stringify({ refresh_token: refreshToken }),
				credentials: "omit",
				referrerPolicy: "no-referrer",
				cache: "no-store",
			},
		);
	} catch {
		return { kind: "failed" };
	}
	if (response.status === 400 || response.status === 401)
		return { kind: "ended" };
	if (!response.ok) return { kind: "failed" };
	try {
		const row = record(await response.json());
		const accessToken = row.access_token;
		const nextRefresh = row.refresh_token;
		const expiresAt = row.expires_at;
		if (
			typeof accessToken === "string" &&
			typeof nextRefresh === "string" &&
			typeof expiresAt === "number"
		)
			return {
				kind: "ok",
				accessToken,
				refreshToken: nextRefresh,
				expiresAt,
			};
	} catch {
		// an unreadable answer is a failure
	}
	return { kind: "failed" };
}
