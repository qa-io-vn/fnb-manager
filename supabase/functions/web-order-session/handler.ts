import type { JsonObject } from "@fnb/sync";
import {
	createSupabaseBackend,
	type MintedSession,
	serviceKeyFrom,
	UpstreamError,
} from "@fnb/zalo";
import {
	type FunctionEnvironment,
	HttpError,
	json,
	type RequestContext,
	readJsonObject,
	requireMethod,
	serveFunction,
} from "../_shared/http.ts";

/**
 * web-order-session (ADR-086; design proposal "multi-system and web ordering", Part 2, guest identity G1): the
 * ordering website's sign-in. A guest who scanned a table card (the table gate) or opened the delivery page (the
 * delivery gate) gets a Supabase session of a web guest of the brand, without a phone, a password or a Zalo account.
 * The function
 *
 * - answers CORS, and takes a request, only from the ordering origins of WEB_ORDER_ORIGINS, each naming its brand
 *   (`https://order.example.com=<brand uuid>`, comma separated; a loopback origin only with ZALO_LOCAL_DEV=1);
 * - reads at most 1 KiB of JSON with exactly the known fields: mode (table, delivery or takeaway), store (its code),
 *   table_token (with the table mode only), device (the signed device id it gave earlier) and elapsed_ms;
 * - keeps a device id for the browser, `<uuid>.<HMAC-SHA-256 under WEB_ORDER_KEY of the uuid and the brand>`; an id
 *   that does not verify for this brand is replaced by a new one (a new device, counted as such);
 * - derives the device key and the network key the database counts with, HMAC-SHA-256 under WEB_ORDER_KEY of the
 *   device uuid, and of the caller's /24 (IPv4) or /64 (IPv6) network taken WEB_ORDER_PROXY_HOPS trusted hops from
 *   the end of x-forwarded-for; neither the address nor the device id reaches the database or the logs;
 * - re-uses the guest of a valid access token (a Bearer token of a web guest, verified with Supabase Auth) only when
 *   the database confirms it is a guest of this brand on this device; any other token is ignored;
 * - calls web_guest_sign_in with the service role: the database checks the origin and the mode, the store, the table
 *   token, the blocks and the limits (per device, per new-device network, the store's soft ceiling and the project's
 *   daily cap) and records the gate; when it answers create, the function creates the Auth user (an email of the
 *   reserved .invalid domain that can receive nothing) and calls again to bind it;
 * - mints a session for the guest and answers it with the device id, the mode, the table's label and area, and when
 *   the gate expires (12 hours).
 *
 * The logs carry outcome codes only: no token, address, device id, store code or table token.
 */

export const FUNCTION_NAME = "web-order-session";
export const ORIGINS_VARIABLE = "WEB_ORDER_ORIGINS";
export const KEY_VARIABLE = "WEB_ORDER_KEY";
export const PROXY_HOPS_VARIABLE = "WEB_ORDER_PROXY_HOPS";
export const MAX_BODY_BYTES = 1024;
export const MODES = ["table", "delivery", "takeaway"] as const;
export type WebOrderMode = (typeof MODES)[number];
export const GUEST_EMAIL_DOMAIN = "guest.invalid";

const FIELDS = ["mode", "store", "table_token", "device", "elapsed_ms"];
const ORIGIN_PATTERN = /^https:\/\/[a-z0-9.-]+(:[0-9]{1,5})?$/;
const LOOPBACK_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost):[0-9]{1,5}$/;
const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ANY_UUID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STORE_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
const TABLE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const DEVICE_PATTERN = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/;
const HOPS_PATTERN = /^[0-5]$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6_TEXT = /^[0-9A-Za-z:.%]{2,64}$/;
const JWT_PATTERN = /^[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/;
const REFUSALS = new Set([
	"mode_not_offered",
	"store_unknown",
	"not_accepting",
	"table_unknown",
	"blocked",
]);
const LATER = new Set(["rate_limited", "busy_try_later", "over_capacity"]);

export interface SessionBackend {
	rpc(name: string, args: Readonly<Record<string, unknown>>): Promise<unknown>;
	userEmail(userId: string): Promise<string | null | undefined>;
	mintSession(email: string): Promise<MintedSession>;
	sessionUser(accessToken: string): Promise<string | null>;
	createLogin(
		email: string,
		appMetadata?: Readonly<Record<string, unknown>>,
	): Promise<string>;
	deleteLogin(userId: string): Promise<void>;
}

export interface WebOrderSessionDependencies {
	readonly backend?: SessionBackend;
	readonly log?: (line: string) => void;
	readonly requestId?: () => string;
	readonly connectionAddress?: (request: Request) => string | null;
	readonly newUuid?: () => string;
	readonly now?: () => number;
}

/** The brand of each allowed ordering origin. */
export function originBrands(
	environment: FunctionEnvironment,
): Map<string, string> {
	const brands = new Map<string, string>();
	for (const entry of (environment[ORIGINS_VARIABLE] ?? "").split(",")) {
		const [origin, brand, extra] = entry.trim().split("=");
		if (
			origin === undefined ||
			brand === undefined ||
			extra !== undefined ||
			!ANY_UUID.test(brand.trim())
		) {
			continue;
		}
		const site = origin.trim();
		const local =
			environment.ZALO_LOCAL_DEV === "1" && LOOPBACK_ORIGIN.test(site);
		if (ORIGIN_PATTERN.test(site) || local) {
			brands.set(site, brand.trim().toLowerCase());
		}
	}
	return brands;
}

export interface SessionRequest {
	readonly mode: WebOrderMode;
	readonly store: string;
	readonly tableToken: string | null;
	readonly device: string | null;
}

/** The strict reading of the body: only the known fields, each in its shape; 400 invalid_request otherwise. */
export function parseSessionRequest(
	body: Readonly<Record<string, unknown>>,
): SessionRequest {
	const invalid = (): never => {
		throw new HttpError(400, "invalid_request");
	};
	if (!Object.keys(body).every((name) => FIELDS.includes(name))) invalid();
	const mode = body.mode;
	if (
		typeof mode !== "string" ||
		!(MODES as readonly string[]).includes(mode)
	) {
		invalid();
	}
	const store = body.store;
	if (typeof store !== "string" || !STORE_PATTERN.test(store)) invalid();
	const token = body.table_token ?? null;
	if (mode === "table") {
		if (typeof token !== "string" || !TABLE_TOKEN_PATTERN.test(token)) {
			invalid();
		}
	} else if (token !== null) {
		invalid();
	}
	const device = body.device ?? null;
	if (device !== null && (typeof device !== "string" || device.length > 100)) {
		invalid();
	}
	const elapsed = body.elapsed_ms;
	if (
		elapsed !== undefined &&
		(typeof elapsed !== "number" ||
			!Number.isInteger(elapsed) ||
			elapsed < 0 ||
			elapsed > 86_400_000)
	) {
		invalid();
	}
	return {
		mode: mode as WebOrderMode,
		store: store as string,
		tableToken: token as string | null,
		device: device as string | null,
	};
}

function base64url(bytes: ArrayBuffer): string {
	let binary = "";
	for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

function hex(bytes: ArrayBuffer): string {
	return [...new Uint8Array(bytes)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

async function hmac(secret: string, message: string): Promise<ArrayBuffer> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
}

/** Compares two strings in time independent of where they differ. */
function sameText(left: string, right: string): boolean {
	if (left.length !== right.length) return false;
	let difference = 0;
	for (let index = 0; index < left.length; index += 1) {
		difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
	}
	return difference === 0;
}

/** A device id: the uuid and its signature for the brand. */
export async function signDevice(
	secret: string,
	uuid: string,
	brand: string,
): Promise<string> {
	return `${uuid}.${base64url(await hmac(secret, `device:${uuid}:${brand}`))}`;
}

/** The uuid of a device id signed for this brand, or null for a missing, malformed or foreign one. */
export async function verifyDevice(
	secret: string,
	device: string | null,
	brand: string,
): Promise<string | null> {
	const match = device === null ? null : DEVICE_PATTERN.exec(device);
	const uuid = match?.[1];
	if (match === null || uuid === undefined || !UUID_PATTERN.test(uuid)) {
		return null;
	}
	return sameText(await signDevice(secret, uuid, brand), device as string)
		? uuid
		: null;
}

/** The key the database counts a device with: 64 hex characters, never the device id itself. */
export async function deviceHash(
	secret: string,
	uuid: string,
): Promise<string> {
	return hex(await hmac(secret, `device-key:${uuid}`));
}

/** The network of an address: its /24 for IPv4, its /64 for IPv6, or "unknown". */
export function networkOf(address: string | null): string {
	if (address === null) return "unknown";
	const v4 = IPV4.exec(address);
	if (v4 !== null) {
		const parts = v4.slice(1, 5).map(Number);
		if (parts.every((part) => part <= 255)) {
			return `${parts.slice(0, 3).join(".")}.0/24`;
		}
		return "unknown";
	}
	const text = address.toLowerCase().replace(/%.*$/, "");
	if (!text.includes(":")) return "unknown";
	const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
	if (mapped?.[1] !== undefined) return networkOf(mapped[1]);
	const halves = text.split("::");
	if (halves.length > 2) return "unknown";
	const head = halves[0] === "" ? [] : (halves[0] ?? "").split(":");
	const tail =
		halves.length === 2 && halves[1] !== "" ? (halves[1] ?? "").split(":") : [];
	const missing = 8 - head.length - tail.length;
	if (
		(halves.length === 2 && missing < 1) ||
		(halves.length === 1 && missing !== 0)
	) {
		return "unknown";
	}
	const groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
	if (!groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) {
		return "unknown";
	}
	return `${groups
		.slice(0, 4)
		.map((group) => group.padStart(4, "0"))
		.join(":")}::/64`;
}

/** The key the database counts a network with: 64 hex characters, never the address. */
export async function networkHash(
	secret: string,
	network: string,
): Promise<string> {
	return hex(await hmac(secret, `network:${network}`));
}

/** The number of trusted proxy hops, 0 to 5; null when the variable is set to anything else. */
export function proxyHops(environment: FunctionEnvironment): number | null {
	const raw = environment[PROXY_HOPS_VARIABLE]?.trim() ?? "";
	if (raw === "") return 0;
	return HOPS_PATTERN.test(raw) ? Number(raw) : null;
}

/**
 * The caller's address: the connection's with no proxy, else the entry the given number of trusted hops from the end
 * of x-forwarded-for (the entries a caller writes itself are further left); null when there is no such valid entry.
 */
export function sourceAddress(
	request: Request,
	hops: number,
	connectionAddress: string | null,
): string | null {
	const valid = (value: string | null | undefined): string | null => {
		const text = value?.trim() ?? "";
		return IPV4.test(text) || (text.includes(":") && IPV6_TEXT.test(text))
			? text
			: null;
	};
	if (hops === 0) return valid(connectionAddress);
	const entries = (request.headers.get("x-forwarded-for") ?? "")
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry !== "");
	return entries.length < hops ? null : valid(entries[entries.length - hops]);
}

/** A Bearer token that claims to be a web guest's session; null for none, the project key or any other token. */
export function guestToken(request: Request): string | null {
	const header = request.headers.get("authorization") ?? "";
	const token = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(header)?.[1];
	const payload =
		token === undefined ? undefined : JWT_PATTERN.exec(token)?.[1];
	if (token === undefined || payload === undefined) return null;
	try {
		const claims: unknown = JSON.parse(
			atob(payload.replace(/-/g, "+").replace(/_/g, "/")),
		);
		if (claims === null || typeof claims !== "object") return null;
		const record = claims as Record<string, unknown>;
		const metadata = record.app_metadata as Record<string, unknown> | undefined;
		return record.role === "authenticated" && metadata?.channel === "web"
			? token
			: null;
	} catch {
		return null;
	}
}

function backendOf(
	environment: FunctionEnvironment,
	dependencies: WebOrderSessionDependencies,
): SessionBackend {
	if (dependencies.backend !== undefined) return dependencies.backend;
	const url = environment.SUPABASE_URL;
	const key = serviceKeyFrom(environment);
	if (url === undefined || url.trim() === "" || key === null) {
		throw new HttpError(500, "not_configured");
	}
	return createSupabaseBackend({ url, key });
}

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

async function upstream<T>(
	context: RequestContext,
	work: () => Promise<T>,
): Promise<T> {
	try {
		return await work();
	} catch (error) {
		if (error instanceof UpstreamError || error instanceof TypeError) {
			context.log("backend unavailable");
			throw new HttpError(503, "backend_unavailable");
		}
		throw error;
	}
}

function refusal(
	answer: Record<string, unknown>,
	context: RequestContext,
	now: number,
): Response {
	const code = typeof answer.refusal === "string" ? answer.refusal : "";
	if (LATER.has(code)) {
		const retryAt =
			typeof answer.retry_at === "string"
				? Date.parse(answer.retry_at)
				: Number.NaN;
		const seconds = Number.isNaN(retryAt)
			? 3600
			: Math.max(1, Math.ceil((retryAt - now) / 1000));
		context.log(`refused: ${code}`);
		return json({ state: "refused", refusal: code }, 429, {
			"retry-after": String(seconds),
		});
	}
	if (REFUSALS.has(code)) {
		context.log(`refused: ${code}`);
		const ordering = record(answer.ordering);
		return json(
			code === "not_accepting" && Object.keys(ordering).length > 0
				? { state: "refused", refusal: code, ordering: ordering as JsonObject }
				: { state: "refused", refusal: code },
			422,
		);
	}
	context.log("unexpected answer from the database");
	throw new HttpError(502, "unexpected_answer");
}

async function webOrderSession(
	request: Request,
	context: RequestContext,
	dependencies: WebOrderSessionDependencies,
): Promise<Response> {
	requireMethod(request, "POST");
	const origin = request.headers.get("origin") ?? "";
	const brand = originBrands(context.environment).get(origin);
	if (brand === undefined) {
		context.log("refused: origin_not_allowed");
		throw new HttpError(403, "origin_not_allowed");
	}
	const type = (request.headers.get("content-type") ?? "")
		.split(";")[0]
		?.trim()
		.toLowerCase();
	if (type !== "application/json") {
		throw new HttpError(415, "unsupported_media_type");
	}
	const secret = context.secret(KEY_VARIABLE);
	const hops = proxyHops(context.environment);
	if (hops === null) {
		context.log(`the variable ${PROXY_HOPS_VARIABLE} is not 0 to 5`);
		throw new HttpError(500, "not_configured");
	}
	const { body } = await readJsonObject(request, MAX_BODY_BYTES);
	const parsed = parseSessionRequest(body);
	const now = (dependencies.now ?? Date.now)();

	const known = await verifyDevice(secret, parsed.device, brand);
	if (parsed.device !== null && known === null) {
		context.log("device id not verified: a new one is issued");
	}
	const uuid = known ?? (dependencies.newUuid ?? (() => crypto.randomUUID()))();
	const device = await signDevice(secret, uuid, brand);
	const address = sourceAddress(
		request,
		hops,
		dependencies.connectionAddress?.(request) ?? null,
	);
	const backend = backendOf(context.environment, dependencies);
	const token = guestToken(request);
	if (token !== null) context.protect(token);
	const verified =
		token === null || known === null
			? null
			: await upstream(context, () => backend.sessionUser(token));

	const args = {
		p_brand: brand,
		p_origin: origin,
		p_mode: parsed.mode,
		p_store_code: parsed.store,
		p_table_token: parsed.tableToken,
		p_device_hash: await deviceHash(secret, uuid),
		p_network_hash: await networkHash(secret, networkOf(address)),
		p_verified_user: verified,
		p_new_user_id: null,
	};
	let answer = record(
		await upstream(context, () => backend.rpc("web_guest_sign_in", args)),
	);
	let email: string | null = null;
	if (answer.state === "create") {
		const metadata = record(answer.app_metadata);
		if (metadata.channel !== "web" || metadata.brand_id !== brand) {
			context.log("unexpected answer from the database");
			throw new HttpError(502, "unexpected_answer");
		}
		email = `guest-${(dependencies.newUuid ?? (() => crypto.randomUUID()))()}@${GUEST_EMAIL_DOMAIN}`;
		const created = await upstream(context, () =>
			backend.createLogin(email as string, metadata),
		);
		try {
			answer = record(
				await backend.rpc("web_guest_sign_in", {
					...args,
					p_new_user_id: created,
				}),
			);
		} catch (error) {
			await backend.deleteLogin(created).catch(() => undefined);
			if (error instanceof UpstreamError || error instanceof TypeError) {
				context.log("backend unavailable");
				throw new HttpError(503, "backend_unavailable");
			}
			throw error;
		}
		if (answer.state !== "created") {
			await upstream(context, () => backend.deleteLogin(created));
		}
	}
	if (answer.state === "refused") return refusal(answer, context, now);
	if (
		(answer.state !== "created" && answer.state !== "reused") ||
		typeof answer.user_id !== "string" ||
		!ANY_UUID.test(answer.user_id)
	) {
		context.log("unexpected answer from the database");
		throw new HttpError(502, "unexpected_answer");
	}
	const userId = answer.user_id;
	if (email === null) {
		const stored = await upstream(context, () => backend.userEmail(userId));
		if (typeof stored !== "string") {
			context.log("the guest has no email");
			throw new HttpError(502, "unexpected_answer");
		}
		email = stored;
	}
	const session = await upstream(context, () =>
		backend.mintSession(email as string),
	);
	context.protect(session.accessToken);
	context.protect(session.refreshToken);
	context.log(`${answer.state} ${parsed.mode}`);
	const table = record(answer.table);
	return json(
		{
			state: answer.state,
			session: {
				access_token: session.accessToken,
				refresh_token: session.refreshToken,
				expires_at: session.expiresAt,
			},
			device,
			mode: parsed.mode,
			table:
				parsed.mode === "table"
					? {
							label: typeof table.label === "string" ? table.label : null,
							area: typeof table.area === "string" ? table.area : null,
						}
					: null,
			gate_expires_at:
				typeof answer.gate_expires_at === "string"
					? answer.gate_expires_at
					: null,
		},
		200,
	);
}

export function handleWebOrderSession(
	request: Request,
	environment: FunctionEnvironment,
	dependencies: WebOrderSessionDependencies = {},
): Promise<Response> {
	return serveFunction(
		request,
		environment,
		(incoming, context) => webOrderSession(incoming, context, dependencies),
		{
			name: FUNCTION_NAME,
			origins: [...originBrands(environment).keys()],
			// the page reads how long a limit lasts (429 rate_limited, busy_try_later, over_capacity)
			exposeHeaders: ["retry-after"],
			...(dependencies.log === undefined ? {} : { log: dependencies.log }),
			...(dependencies.requestId === undefined
				? {}
				: { requestId: dependencies.requestId }),
		},
	);
}
