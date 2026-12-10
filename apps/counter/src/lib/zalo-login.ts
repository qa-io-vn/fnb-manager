import type { CounterEnvironment } from "../env";
import { appAddress } from "./base-path";
import { counterKeys, DEFAULT_SYSTEM_ID } from "./counter-keys";

/**
 * The browser half of Zalo's web login (ADR-066): the PKCE verifier is made and kept here (sessionStorage of the tab,
 * removed at the callback), the state the function answered is kept to compare at the callback (CSRF), and the
 * function does everything that needs the App secret.
 */

export const LOGIN_MAX_AGE_MS = 10 * 60_000;

/**
 * The key a started sign-in is kept under in the tab's storage: this counter's own, named after its system and its
 * brand like its other keys (lib/counter-keys.ts). The tab's storage belongs to the origin too, so in a tab that goes
 * from one shop's counter to another's on the same host, neither reads nor removes what the other started.
 */
export function loginKeyOf(
	environment: Pick<CounterEnvironment, "systemId" | "brand">,
): string {
	return counterKeys(
		environment.systemId ?? DEFAULT_SYSTEM_ID,
		environment.brand,
	).login;
}

export type MemberRole = "owner" | "manager" | "staff";

export interface Member {
	readonly display_name: string;
	readonly role: MemberRole;
	readonly stores: readonly string[];
	readonly store_ids: readonly string[] | null;
	readonly tenant_id: string;
}

export interface StaffNotice {
	readonly version: string;
	readonly title: string;
	readonly body_markdown: string;
	readonly published_at: string;
}

export type SessionAnswer =
	| {
			readonly status: "bound";
			readonly access_token: string;
			readonly refresh_token: string;
			readonly expires_at: number;
			readonly member: Member;
	  }
	| {
			readonly status: "unpaired" | "notice_required";
			/** sealed by the function on the Zalo path; none on the PIN path, which sends the email and PIN again */
			readonly ticket?: string;
			readonly ticket_expires_at?: string;
			readonly reason?: "code_refused" | "wait" | "notice_outdated";
			readonly retry_after?: number;
			readonly notice?: StaffNotice;
			readonly contact?: string;
	  };

export class LoginError extends Error {
	readonly code: string;
	/** seconds until a lock ends (the PIN sign-in's 429) */
	readonly retryAfter: number | undefined;
	constructor(code: string, retryAfter?: number) {
		super(code);
		this.name = "LoginError";
		this.code = code;
		this.retryAfter = retryAfter;
	}
}

interface Pending {
	readonly verifier: string;
	readonly state: string;
	readonly redirect: string;
	readonly at: number;
}

export function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

export function newVerifier(): string {
	return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function challengeOf(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	return base64Url(new Uint8Array(digest));
}

/**
 * The address Zalo brings the person back to: the app's own address, its origin and the base path the build was made
 * for (at the root of a host, or a folder such as "/<repository>/counter/"). It is the address the function's list
 * holds (COUNTER_REDIRECT_URIS), so it never carries a query, a hash or "index.html", whatever the page was opened as.
 */
export function returnAddress(
	location: Pick<Location, "origin">,
	basePath: string,
): string {
	return appAddress(location.origin, basePath);
}

async function post(
	environment: CounterEnvironment,
	body: Readonly<Record<string, unknown>>,
	fetchImpl: typeof fetch,
): Promise<Record<string, unknown>> {
	let response: Response;
	try {
		response = await fetchImpl(environment.sessionUrl, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				apikey: environment.publishableKey,
			},
			body: JSON.stringify({ ...body, brand: environment.brand }),
		});
	} catch {
		throw new LoginError("network");
	}
	let answer: unknown;
	try {
		answer = await response.json();
	} catch {
		throw new LoginError("unreadable");
	}
	const record =
		answer !== null && typeof answer === "object" && !Array.isArray(answer)
			? (answer as Record<string, unknown>)
			: {};
	if (!response.ok) {
		const retryAfter =
			typeof record.retry_after === "number" &&
			Number.isInteger(record.retry_after) &&
			record.retry_after > 0
				? record.retry_after
				: undefined;
		throw new LoginError(
			typeof record.error === "string" ? record.error : "failed",
			retryAfter,
		);
	}
	return record;
}

/** Starts the login: keeps the verifier and the state for this tab and answers Zalo's authorise address. */
export async function startLogin(
	environment: CounterEnvironment,
	options: {
		readonly location: Pick<Location, "origin">;
		/** the build's base path (import.meta.env.BASE_URL) */
		readonly basePath: string;
		readonly storage: Pick<Storage, "setItem">;
		readonly fetch?: typeof fetch;
		readonly now?: () => number;
	},
): Promise<string> {
	const verifier = newVerifier();
	const redirect = returnAddress(options.location, options.basePath);
	const answer = await post(
		environment,
		{
			action: "start",
			redirect_uri: redirect,
			code_challenge: await challengeOf(verifier),
		},
		options.fetch ?? fetch,
	);
	if (
		typeof answer.authorize_url !== "string" ||
		typeof answer.state !== "string"
	) {
		throw new LoginError("unreadable");
	}
	const pending: Pending = {
		verifier,
		state: answer.state,
		redirect,
		at: (options.now ?? Date.now)(),
	};
	options.storage.setItem(loginKeyOf(environment), JSON.stringify(pending));
	return answer.authorize_url;
}

/** The code and state Zalo put on the return address, or an error Zalo named, or null when this is no return. */
export function callbackOf(
	search: string,
):
	| { readonly code: string; readonly state: string }
	| { readonly error: string }
	| null {
	const params = new URLSearchParams(search);
	const code = params.get("code");
	const state = params.get("state");
	if (code !== null && state !== null) {
		return { code, state };
	}
	if (params.has("error") || (state !== null && code === null)) {
		return { error: params.get("error") ?? "denied" };
	}
	return null;
}

function pendingOf(
	storage: Pick<Storage, "getItem">,
	key: string,
	now: number,
): Pending | null {
	try {
		const raw = storage.getItem(key);
		if (raw === null) return null;
		const value = JSON.parse(raw) as Partial<Pending>;
		if (
			typeof value.verifier !== "string" ||
			typeof value.state !== "string" ||
			typeof value.redirect !== "string" ||
			typeof value.at !== "number" ||
			now - value.at > LOGIN_MAX_AGE_MS
		) {
			return null;
		}
		return value as Pending;
	} catch {
		return null;
	}
}

function sessionAnswerOf(answer: Record<string, unknown>): SessionAnswer {
	if (
		answer.status === "bound" &&
		typeof answer.access_token === "string" &&
		typeof answer.refresh_token === "string" &&
		answer.member !== null &&
		typeof answer.member === "object"
	) {
		return answer as unknown as SessionAnswer;
	}
	if (
		(answer.status === "unpaired" || answer.status === "notice_required") &&
		typeof answer.ticket === "string"
	) {
		return answer as unknown as SessionAnswer;
	}
	throw new LoginError("unreadable");
}

/**
 * Finishes the login at the return address. The state must be the one this tab started with: a return the tab did
 * not start (a forged link, another tab, an old one) is refused before anything is sent.
 */
export async function finishLogin(
	environment: CounterEnvironment,
	callback: { readonly code: string; readonly state: string },
	options: {
		readonly storage: Pick<Storage, "getItem" | "removeItem">;
		readonly fetch?: typeof fetch;
		readonly now?: () => number;
	},
): Promise<SessionAnswer> {
	const key = loginKeyOf(environment);
	const pending = pendingOf(options.storage, key, (options.now ?? Date.now)());
	options.storage.removeItem(key);
	if (pending === null || pending.state !== callback.state) {
		throw new LoginError("state_mismatch");
	}
	return sessionAnswerOf(
		await post(
			environment,
			{
				action: "callback",
				redirect_uri: pending.redirect,
				code: callback.code,
				state: callback.state,
				code_verifier: pending.verifier,
			},
			options.fetch ?? fetch,
		),
	);
}

/** The pairing step: the ticket with a six-digit code and/or the staff notice accepted. */
export async function pairLogin(
	environment: CounterEnvironment,
	input: {
		readonly ticket: string;
		readonly pairingCode: string | null;
		readonly notice: {
			readonly version: string;
			readonly shownAt: string;
		} | null;
	},
	fetchImpl: typeof fetch = fetch,
): Promise<SessionAnswer> {
	return sessionAnswerOf(
		await post(
			environment,
			{
				action: "pair",
				ticket: input.ticket,
				...(input.pairingCode === null
					? {}
					: { pairing_code: input.pairingCode }),
				...(input.notice === null
					? {}
					: {
							notice: {
								version: input.notice.version,
								shown_at: input.notice.shownAt,
							},
						}),
			},
			fetchImpl,
		),
	);
}

/** ADR-087: the sign-ins the brand's counter offers (Zalo only when the brand has a Zalo App). */
export interface SignInMethods {
	readonly zalo: boolean;
	readonly pin: boolean;
}

/**
 * The sign-ins to offer: VITE_COUNTER_SIGN_IN fixes them in a build ("pin" for a shop without a Zalo App, "zalo"),
 * else the function says; when it cannot be asked both are offered, as before.
 */
export async function signInMethods(
	environment: CounterEnvironment,
	fetchImpl: typeof fetch = fetch,
): Promise<SignInMethods> {
	if (environment.signInMethods === "pin") return { zalo: false, pin: true };
	if (environment.signInMethods === "zalo") return { zalo: true, pin: false };
	try {
		const answer = await post(environment, { action: "methods" }, fetchImpl);
		return { zalo: answer.zalo !== false, pin: answer.pin !== false };
	} catch {
		return { zalo: true, pin: true };
	}
}

export const PIN_PATTERN = /^[0-9]{4,6}$/;
export const SIGN_IN_EMAIL_PATTERN = /^[^@\s]{1,200}@[^@\s]+\.[^@\s]+$/;

/** What the PIN field keeps of a typed or pasted text: its digits, at most six. */
export function pinDigits(value: string): string {
	return value.replace(/\D/g, "").slice(0, 6);
}

/** The email as the function and the database take it: trimmed, lower case. */
export function normalEmail(value: string): string {
	return value.trim().toLowerCase();
}

/** Whether the form may be sent: one address and a PIN of 4 to 6 digits. */
export function pinFormValid(email: string, pin: string): boolean {
	const normal = normalEmail(email);
	return (
		normal.length <= 254 &&
		SIGN_IN_EMAIL_PATTERN.test(normal) &&
		PIN_PATTERN.test(pin)
	);
}

/**
 * ADR-087: the email and PIN sign-in. A lock answers LoginError "pin_locked" with the seconds to wait; a wrong PIN and
 * an unknown email the same "pin_refused". The notice step sends the email and PIN again with the notice accepted.
 */
export async function pinLogin(
	environment: CounterEnvironment,
	input: {
		readonly email: string;
		readonly pin: string;
		readonly notice?: {
			readonly version: string;
			readonly shownAt: string;
		} | null;
	},
	fetchImpl: typeof fetch = fetch,
): Promise<SessionAnswer> {
	let answer: Record<string, unknown>;
	try {
		answer = await post(
			environment,
			{
				action: "pin",
				email: normalEmail(input.email),
				pin: input.pin,
				...(input.notice === undefined || input.notice === null
					? {}
					: {
							notice: {
								version: input.notice.version,
								shown_at: input.notice.shownAt,
							},
						}),
			},
			fetchImpl,
		);
	} catch (error) {
		if (error instanceof LoginError && error.code === "locked") {
			throw new LoginError("pin_locked", error.retryAfter);
		}
		throw error;
	}
	if (answer.status === "notice_required") {
		return answer as unknown as SessionAnswer;
	}
	return sessionAnswerOf(answer);
}
