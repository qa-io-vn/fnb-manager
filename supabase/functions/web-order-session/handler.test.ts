import type { MintedSession } from "@fnb/zalo";
import { UpstreamError } from "@fnb/zalo";
import type { FunctionEnvironment } from "../_shared/http.ts";
import {
	deviceHash,
	guestToken,
	handleWebOrderSession,
	MAX_BODY_BYTES,
	networkHash,
	networkOf,
	originBrands,
	parseSessionRequest,
	proxyHops,
	type SessionBackend,
	signDevice,
	verifyDevice,
} from "./handler.ts";

// web-order-session: the ordering website's sign-in against a fake database and a fake Auth, never the real ones.
// Use cases (a table guest, a delivery guest, a returning guest, a refused one), equivalence partitions and boundary
// values of every body field (a store code of 40 and 41 characters, a table token of 15, 16, 64 and 65), a decision
// table of the token rules (mode x token), state transitions of the device id (none -> issued -> kept; foreign or
// tampered -> replaced), the trusted-hop address (0 to 5 hops, a spoofed left entry, fewer entries than hops, an
// invalid setting), the /24 and /64 networks, the token verification for re-use (no token, the project key, a guest
// token on a known or a new device, a token Auth refuses), the two-step minting (create -> created; a refusal or a
// failure on the second call deletes the new user), the database's refusals mapped to answers (422, 429 with
// Retry-After for the limits, the soft ceiling and the daily cap), CORS, the body limit, the content type, the method,
// configuration errors, and the security properties: the device and network keys are opaque, and no log line carries
// a token, an address, a device id, a store code or a table token.

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) {
		throw new Error(message);
	}
}

function assertEquals(actual: unknown, expected: unknown, label: string): void {
	const left = JSON.stringify(actual);
	const right = JSON.stringify(expected);
	assert(left === right, `${label}: expected ${right}, got ${left}`);
}

const BRAND = "bbbbbbbb-bbbb-4bbb-8bbb-000000000001";
const OTHER_BRAND = "bbbbbbbb-bbbb-4bbb-8bbb-000000000002";
const SITE = "https://order.example.com";
const OTHER_SITE = "https://order.other.example.com";
const FUNCTION_URL = "http://127.0.0.1:54321/functions/v1/web-order-session";
const KEY = "synthetic-web-order-key-0001";
const TABLE_TOKEN = "AbCdEfGhIjKlMnOpQrStUv";
const STORE = "wa-1";
const NEW_USER = "eeeeeeee-eeee-4eee-8eee-000000000101";
const OLD_USER = "eeeeeeee-eeee-4eee-8eee-000000000102";
const UUIDS = [
	"11111111-1111-4111-8111-111111111111",
	"22222222-2222-4222-8222-222222222222",
	"33333333-3333-4333-8333-333333333333",
	"44444444-4444-4444-8444-444444444444",
];
const NOW = Date.parse("2026-12-04T03:00:00Z");
const ENVIRONMENT: FunctionEnvironment = {
	WEB_ORDER_ORIGINS: `${SITE}=${BRAND}, ${OTHER_SITE}=${OTHER_BRAND}, http://evil.example.com=${BRAND}, https://bad.example.com=not-a-uuid`,
	WEB_ORDER_KEY: KEY,
	WEB_ORDER_PROXY_HOPS: "1",
};
const SESSION: MintedSession = {
	accessToken: "synthetic-access-token-0001",
	refreshToken: "synthetic-refresh-token-0001",
	expiresAt: 1_800_000_000,
};

function jwt(claims: Record<string, unknown>): string {
	const encode = (value: unknown) =>
		btoa(JSON.stringify(value))
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
	return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(claims)}.c2lnbmF0dXJlLXN5bnRoZXRpYw`;
}

const GUEST_TOKEN = jwt({
	sub: OLD_USER,
	role: "authenticated",
	app_metadata: { kind: "customer", channel: "web", brand_id: BRAND },
});
const ANON_TOKEN = jwt({ role: "anon", iss: "supabase" });

interface Call {
	readonly name: string;
	readonly args: unknown;
}

interface SendOptions {
	readonly origin?: string | null;
	readonly method?: string;
	readonly contentType?: string;
	readonly environment?: FunctionEnvironment;
	readonly headers?: Record<string, string>;
	readonly raw?: string;
	readonly connection?: string | null;
}

interface Harness {
	readonly calls: Call[];
	readonly lines: string[];
	answers: unknown[];
	sessionUserAnswer: string | null;
	rpcFailure: Error | null;
	secondRpcFailure: Error | null;
	send(body: unknown, options?: SendOptions): Promise<Response>;
	rpcArgs(index?: number): Record<string, unknown>;
	named(name: string): Call[];
}

function harness(): Harness {
	let uuid = 0;
	const state: Harness = {
		calls: [],
		lines: [],
		answers: [],
		sessionUserAnswer: OLD_USER,
		rpcFailure: null,
		secondRpcFailure: null,
		async send(body, options = {}) {
			const backend: SessionBackend = {
				async rpc(name, args) {
					state.calls.push({ name, args });
					const rpcs = state.named("web_guest_sign_in").length;
					if (state.rpcFailure !== null) throw state.rpcFailure;
					if (rpcs === 2 && state.secondRpcFailure !== null) {
						throw state.secondRpcFailure;
					}
					return state.answers.shift();
				},
				async userEmail(userId) {
					state.calls.push({ name: "userEmail", args: userId });
					return userId === OLD_USER ? "guest-old@example.com" : undefined;
				},
				async mintSession(email) {
					state.calls.push({ name: "mintSession", args: email });
					return SESSION;
				},
				async sessionUser(token) {
					state.calls.push({ name: "sessionUser", args: token });
					return state.sessionUserAnswer;
				},
				async createLogin(email, metadata) {
					state.calls.push({ name: "createLogin", args: { email, metadata } });
					return NEW_USER;
				},
				async deleteLogin(userId) {
					state.calls.push({ name: "deleteLogin", args: userId });
				},
			};
			const headers = new Headers(options.headers);
			if (options.origin !== null)
				headers.set("origin", options.origin ?? SITE);
			headers.set("content-type", options.contentType ?? "application/json");
			if (!headers.has("x-forwarded-for")) {
				headers.set("x-forwarded-for", "203.0.113.45");
			}
			const method = options.method ?? "POST";
			return handleWebOrderSession(
				new Request(FUNCTION_URL, {
					method,
					headers,
					...(method === "POST" || method === "PUT"
						? { body: options.raw ?? JSON.stringify(body) }
						: {}),
				}),
				options.environment ?? ENVIRONMENT,
				{
					backend,
					log: (line) => state.lines.push(line),
					requestId: () => "request-0001",
					connectionAddress: () =>
						options.connection === undefined
							? "198.51.100.7"
							: options.connection,
					newUuid: () => UUIDS[uuid++ % UUIDS.length] as string,
					now: () => NOW,
				},
			);
		},
		rpcArgs(index = 0) {
			return state.named("web_guest_sign_in")[index]?.args as Record<
				string,
				unknown
			>;
		},
		named(name) {
			return state.calls.filter((call) => call.name === name);
		},
	};
	return state;
}

const table = { mode: "table", store: STORE, table_token: TABLE_TOKEN };
const delivery = { mode: "delivery", store: STORE };

function created(mode = "table") {
	return {
		state: "created",
		user_id: NEW_USER,
		tenant_id: "dddddddd-dddd-4ddd-8ddd-000000000001",
		brand_id: BRAND,
		mode,
		table: mode === "table" ? { label: "Bàn 5", area: "Tầng 1" } : null,
		gate_expires_at: "2026-12-04T15:00:00+00:00",
	};
}

const create = {
	state: "create",
	tenant_id: "dddddddd-dddd-4ddd-8ddd-000000000001",
	brand_id: BRAND,
	app_metadata: {
		kind: "customer",
		channel: "web",
		tenant_id: "dddddddd-dddd-4ddd-8ddd-000000000001",
		brand_id: BRAND,
		customer_id: null,
	},
};

async function body(response: Response): Promise<Record<string, unknown>> {
	return (await response.json()) as Record<string, unknown>;
}

// 1. Origins ------------------------------------------------------------------------------------------------------------

Deno.test("originBrands keeps https origins with a brand uuid, drops plain http, bad uuids and extra parts", () => {
	assertEquals(
		[...originBrands(ENVIRONMENT).entries()],
		[
			[SITE, BRAND],
			[OTHER_SITE, OTHER_BRAND],
		],
		"origins",
	);
	assertEquals(
		[
			...originBrands({
				WEB_ORDER_ORIGINS: `http://localhost:5173=${BRAND},${SITE}=${BRAND}=x`,
			}).keys(),
		],
		[],
		"loopback without local dev, three parts",
	);
	assertEquals(
		[
			...originBrands({
				WEB_ORDER_ORIGINS: `http://localhost:5173=${BRAND}`,
				ZALO_LOCAL_DEV: "1",
			}).keys(),
		],
		["http://localhost:5173"],
		"loopback with local dev",
	);
});

Deno.test("another origin is refused with 403 and no CORS headers, and the database is not called", async () => {
	for (const origin of [
		"https://evil.example.com",
		"http://evil.example.com",
		null,
	]) {
		const h = harness();
		const response = await h.send(table, { origin });
		assertEquals(response.status, 403, `status for ${origin}`);
		assertEquals(
			response.headers.get("access-control-allow-origin"),
			null,
			"no CORS",
		);
		assertEquals(h.calls.length, 0, "no call");
	}
});

Deno.test("a preflight from an ordering origin is answered with CORS for that origin", async () => {
	const response = await handleWebOrderSession(
		new Request(FUNCTION_URL, {
			method: "OPTIONS",
			headers: {
				origin: SITE,
				"access-control-request-method": "POST",
				"access-control-request-headers": "authorization, content-type",
			},
		}),
		ENVIRONMENT,
	);
	assertEquals(
		response.headers.get("access-control-allow-origin"),
		SITE,
		"allowed origin",
	);
});

Deno.test("the method, the content type and the body size are checked before the database", async () => {
	const h = harness();
	assertEquals((await h.send(table, { method: "GET" })).status, 405, "GET");
	assertEquals(
		(await h.send(table, { contentType: "text/plain" })).status,
		415,
		"text/plain",
	);
	const padded = JSON.stringify({ ...delivery, device: "x" }).replace(
		'"x"',
		`"${"x".repeat(MAX_BODY_BYTES)}"`,
	);
	assertEquals((await h.send(null, { raw: padded })).status, 413, "too large");
	assertEquals((await h.send(null, { raw: "[1]" })).status, 400, "an array");
	assertEquals(h.calls.length, 0, "no call");
});

// 2. The body -----------------------------------------------------------------------------------------------------------

Deno.test("parseSessionRequest: the fields, the modes and the token rules (decision table)", () => {
	const ok = (value: Record<string, unknown>) => {
		try {
			parseSessionRequest(value);
			return true;
		} catch {
			return false;
		}
	};
	const cases: [Record<string, unknown>, boolean, string][] = [
		[table, true, "table with a token"],
		[delivery, true, "delivery without a token"],
		[{ mode: "takeaway", store: STORE }, true, "takeaway without a token"],
		[{ mode: "table", store: STORE }, false, "table without a token"],
		[{ ...delivery, table_token: TABLE_TOKEN }, false, "delivery with a token"],
		[{ ...delivery, table_token: null }, true, "delivery with a null token"],
		[{ mode: "dine_in", store: STORE }, false, "an unknown mode"],
		[
			{ mode: "Table", store: STORE, table_token: TABLE_TOKEN },
			false,
			"a mode in another case",
		],
		[{ ...delivery, extra: 1 }, false, "an unknown field"],
		[{ ...delivery, store: "a".repeat(40) }, true, "a store code of 40"],
		[{ ...delivery, store: "a".repeat(41) }, false, "a store code of 41"],
		[{ ...delivery, store: "" }, false, "an empty store code"],
		[{ ...delivery, store: "wa 1" }, false, "a store code with a space"],
		[{ ...table, table_token: "a".repeat(15) }, false, "a token of 15"],
		[{ ...table, table_token: "a".repeat(16) }, true, "a token of 16"],
		[{ ...table, table_token: "a".repeat(64) }, true, "a token of 64"],
		[{ ...table, table_token: "a".repeat(65) }, false, "a token of 65"],
		[
			{ ...table, table_token: `${"a".repeat(20)}+/` },
			false,
			"a token outside base64url",
		],
		[{ ...delivery, device: 5 }, false, "a device that is not text"],
		[{ ...delivery, device: "x".repeat(101) }, false, "a device of 101"],
		[{ ...delivery, elapsed_ms: 0 }, true, "elapsed 0"],
		[{ ...delivery, elapsed_ms: -1 }, false, "elapsed -1"],
		[{ ...delivery, elapsed_ms: 1.5 }, false, "elapsed 1.5"],
		[{ ...delivery, elapsed_ms: 86_400_001 }, false, "elapsed over a day"],
	];
	for (const [value, expected, label] of cases) {
		assertEquals(ok(value), expected, label);
	}
});

Deno.test("an invalid body answers 400 invalid_request without echoing it or calling the database", async () => {
	const h = harness();
	const response = await h.send({ mode: "table", store: "<script>" });
	assertEquals(response.status, 400, "status");
	const text = await response.text();
	assert(!text.includes("script"), "not echoed");
	assertEquals(JSON.parse(text).error, "invalid_request", "code");
	assertEquals(h.calls.length, 0, "no call");
});

// 3. The device id ------------------------------------------------------------------------------------------------------

Deno.test("a device id verifies for its brand only, and not once tampered", async () => {
	const device = await signDevice(KEY, UUIDS[0] as string, BRAND);
	assertEquals(await verifyDevice(KEY, device, BRAND), UUIDS[0], "own brand");
	assertEquals(
		await verifyDevice(KEY, device, OTHER_BRAND),
		null,
		"other brand",
	);
	assertEquals(
		await verifyDevice("another-key", device, BRAND),
		null,
		"other key",
	);
	const tampered = `${UUIDS[1]}${device.slice(36)}`;
	assertEquals(
		await verifyDevice(KEY, tampered, BRAND),
		null,
		"other uuid, same signature",
	);
	assertEquals(
		await verifyDevice(
			KEY,
			`${device.slice(0, -1)}${device.endsWith("A") ? "B" : "A"}`,
			BRAND,
		),
		null,
		"signature changed",
	);
	assertEquals(await verifyDevice(KEY, null, BRAND), null, "none");
	assertEquals(
		await verifyDevice(KEY, "not-a-device", BRAND),
		null,
		"malformed",
	);
});

Deno.test("the device key is 64 hex characters, stable, distinct per device and does not contain the uuid", async () => {
	const one = await deviceHash(KEY, UUIDS[0] as string);
	assert(/^[0-9a-f]{64}$/.test(one), "64 hex");
	assertEquals(await deviceHash(KEY, UUIDS[0] as string), one, "stable");
	assert(one !== (await deviceHash(KEY, UUIDS[1] as string)), "distinct");
	assert(!one.includes("11111111"), "opaque");
});

Deno.test("device states: none -> issued; kept -> the same key; foreign or tampered -> a new one", async () => {
	const h = harness();
	h.answers = [create, created("delivery")];
	const first = await body(await h.send(delivery));
	const issued = first.device as string;
	assert(issued.startsWith(UUIDS[0] as string), "a new id is issued");
	assertEquals(
		await verifyDevice(KEY, issued, BRAND),
		UUIDS[0],
		"and verifies",
	);
	const firstKey = h.rpcArgs().p_device_hash;

	const kept = harness();
	kept.answers = [create, created("delivery")];
	const again = await body(await kept.send({ ...delivery, device: issued }));
	assertEquals(again.device, issued, "a valid id is kept");
	assertEquals(kept.rpcArgs().p_device_hash, firstKey, "with the same key");

	const foreign = harness();
	foreign.answers = [create, created("delivery")];
	const otherBrand = await signDevice(KEY, UUIDS[2] as string, OTHER_BRAND);
	const replaced = await body(
		await foreign.send({ ...delivery, device: otherBrand }),
	);
	assert(replaced.device !== otherBrand, "a foreign id is replaced");
	assert(
		foreign.rpcArgs().p_device_hash !==
			(await deviceHash(KEY, UUIDS[2] as string)),
		"and not counted as that device",
	);
	assert(
		foreign.lines.some((line) => line.includes("device id not verified")),
		"logged as such",
	);
});

// 4. The network ----------------------------------------------------------------------------------------------------------

Deno.test("networkOf: a /24 for IPv4, a /64 for IPv6, unknown for anything else", () => {
	const cases: [string | null, string][] = [
		["203.0.113.45", "203.0.113.0/24"],
		["203.0.113.255", "203.0.113.0/24"],
		["203.0.114.1", "203.0.114.0/24"],
		["256.1.1.1", "unknown"],
		["2001:db8:1:2:3:4:5:6", "2001:0db8:0001:0002::/64"],
		["2001:db8:1:2::9", "2001:0db8:0001:0002::/64"],
		["2001:DB8:1:2:ffff::1", "2001:0db8:0001:0002::/64"],
		["2001:db8::1", "2001:0db8:0000:0000::/64"],
		["::1", "0000:0000:0000:0000::/64"],
		["::ffff:203.0.113.9", "203.0.113.0/24"],
		["fe80::1%eth0", "fe80:0000:0000:0000::/64"],
		["1:2:3:4:5:6:7:8:9", "unknown"],
		["1::2::3", "unknown"],
		["2001:db8:zz::1", "unknown"],
		["localhost", "unknown"],
		[null, "unknown"],
	];
	for (const [address, expected] of cases) {
		assertEquals(networkOf(address), expected, `network of ${address}`);
	}
});

Deno.test("proxyHops: empty is 0, 0 to 5 are taken, anything else is invalid", () => {
	const hops = (value: string | undefined) =>
		proxyHops(value === undefined ? {} : { WEB_ORDER_PROXY_HOPS: value });
	assertEquals(
		[undefined, "", "0", "1", "5", "6", "-1", "1.5", "two"].map(hops),
		[0, 0, 0, 1, 5, null, null, null, null],
		"hops",
	);
});

Deno.test("the network key comes from the trusted hop: spoofed entries on the left are ignored", async () => {
	const keyOf = async (
		forwarded: string,
		hops: string,
		connection?: string | null,
	) => {
		const h = harness();
		h.answers = [create, created("delivery")];
		await h.send(delivery, {
			headers: { "x-forwarded-for": forwarded },
			environment: { ...ENVIRONMENT, WEB_ORDER_PROXY_HOPS: hops },
			...(connection === undefined ? {} : { connection }),
		});
		return h.rpcArgs().p_network_hash;
	};
	const real = await networkHash(KEY, "203.0.113.0/24");
	assertEquals(await keyOf("203.0.113.45", "1"), real, "one hop");
	assertEquals(
		await keyOf("10.0.0.1, 203.0.113.46", "1"),
		real,
		"a spoofed left entry",
	);
	assertEquals(
		await keyOf("203.0.113.47, 198.51.100.1", "2"),
		real,
		"two hops",
	);
	assertEquals(
		await keyOf("203.0.113.47", "2", null),
		await networkHash(KEY, "unknown"),
		"fewer entries than hops",
	);
	assertEquals(
		await keyOf("10.9.9.9", "0", "203.0.113.48"),
		real,
		"no proxy: the connection",
	);
	assert(
		/^[0-9a-f]{64}$/.test(real) && !real.includes("203"),
		"the key is opaque",
	);
});

Deno.test("an invalid hop setting or a missing key answers 500 not_configured", async () => {
	const h = harness();
	const hops = await h.send(delivery, {
		environment: { ...ENVIRONMENT, WEB_ORDER_PROXY_HOPS: "9" },
	});
	assertEquals(
		[hops.status, (await body(hops)).error],
		[500, "not_configured"],
		"hops",
	);
	const { WEB_ORDER_KEY: _, ...withoutKey } = ENVIRONMENT;
	const key = await h.send(delivery, { environment: withoutKey });
	assertEquals(
		[key.status, (await body(key)).error],
		[500, "not_configured"],
		"key",
	);
	assertEquals(h.calls.length, 0, "no call");
});

// 5. Re-use of a verified guest ---------------------------------------------------------------------------------------------

Deno.test("guestToken: only a Bearer token claiming a web guest is considered", () => {
	const of = (value?: string) =>
		guestToken(
			new Request(
				FUNCTION_URL,
				value === undefined ? {} : { headers: { authorization: value } },
			),
		);
	assertEquals(of(), null, "none");
	assertEquals(of(`Bearer ${ANON_TOKEN}`), null, "the project key");
	assertEquals(
		of(
			`Bearer ${jwt({ role: "authenticated", app_metadata: { kind: "customer" } })}`,
		),
		null,
		"a Mini App customer",
	);
	assertEquals(of(`Bearer ${GUEST_TOKEN}`), GUEST_TOKEN, "a web guest");
	assertEquals(of(`Basic ${GUEST_TOKEN}`), null, "another scheme");
	assertEquals(of("Bearer not.a-jwt"), null, "not a JWT");
});

Deno.test("re-use: a guest token on a known device is verified with Auth and passed as the verified user", async () => {
	const device = await signDevice(KEY, UUIDS[3] as string, BRAND);
	const h = harness();
	h.answers = [{ ...created(), state: "reused", user_id: OLD_USER }];
	const response = await h.send(
		{ ...table, device },
		{ headers: { authorization: `Bearer ${GUEST_TOKEN}` } },
	);
	assertEquals(response.status, 200, "status");
	assertEquals(h.named("sessionUser").length, 1, "Auth asked");
	assertEquals(h.rpcArgs().p_verified_user, OLD_USER, "verified user");
	assertEquals(
		h.named("userEmail")[0]?.args,
		OLD_USER,
		"its email is looked up",
	);
	assertEquals(
		h.named("mintSession")[0]?.args,
		"guest-old@example.com",
		"a session for it",
	);
	assertEquals(h.named("createLogin").length, 0, "no new user");
	assertEquals((await body(response)).state, "reused", "answer");
});

Deno.test("re-use: no verified user without a token, with the project key, on a new device, or when Auth refuses", async () => {
	const device = await signDevice(KEY, UUIDS[3] as string, BRAND);
	const cases: [
		Record<string, unknown>,
		string | undefined,
		string | null,
		number,
		string,
	][] = [
		[{ ...table, device }, undefined, OLD_USER, 0, "no token"],
		[{ ...table, device }, ANON_TOKEN, OLD_USER, 0, "the project key"],
		[table, GUEST_TOKEN, OLD_USER, 0, "a new device"],
		[{ ...table, device }, GUEST_TOKEN, null, 1, "Auth refuses the token"],
	];
	for (const [request, token, authAnswer, asked, label] of cases) {
		const h = harness();
		h.sessionUserAnswer = authAnswer;
		h.answers = [create, created()];
		await h.send(
			request,
			token === undefined
				? {}
				: { headers: { authorization: `Bearer ${token}` } },
		);
		assertEquals(h.named("sessionUser").length, asked, `${label}: Auth asked`);
		assertEquals(
			h.rpcArgs().p_verified_user,
			null,
			`${label}: no verified user`,
		);
	}
});

// 6. Minting ------------------------------------------------------------------------------------------------------------

Deno.test("minting: create -> a new Auth user of the reserved domain -> bound -> a session, the device and the table", async () => {
	const h = harness();
	h.answers = [create, created()];
	const response = await h.send(table);
	assertEquals(response.status, 200, "status");
	const answer = await body(response);
	const first = h.rpcArgs(0);
	assertEquals(
		[
			first.p_brand,
			first.p_origin,
			first.p_mode,
			first.p_store_code,
			first.p_table_token,
			first.p_new_user_id,
		],
		[BRAND, SITE, "table", STORE, TABLE_TOKEN, null],
		"first call",
	);
	const login = h.named("createLogin")[0]?.args as {
		email: string;
		metadata: unknown;
	};
	assert(
		/^guest-[0-9a-f-]{36}@guest\.invalid$/.test(login.email),
		"a reserved email",
	);
	assertEquals(
		login.metadata,
		create.app_metadata,
		"the metadata of the database",
	);
	assertEquals(h.rpcArgs(1).p_new_user_id, NEW_USER, "second call binds it");
	assertEquals(
		h.rpcArgs(1).p_device_hash,
		first.p_device_hash,
		"on the same device",
	);
	assertEquals(h.named("mintSession")[0]?.args, login.email, "session for it");
	assertEquals(
		answer,
		{
			state: "created",
			session: {
				access_token: SESSION.accessToken,
				refresh_token: SESSION.refreshToken,
				expires_at: SESSION.expiresAt,
			},
			device: await signDevice(KEY, UUIDS[0] as string, BRAND),
			mode: "table",
			table: { label: "Bàn 5", area: "Tầng 1" },
			gate_expires_at: "2026-12-04T15:00:00+00:00",
		},
		"answer",
	);
	assertEquals(response.headers.get("cache-control"), "no-store", "not cached");
	assertEquals(h.named("deleteLogin").length, 0, "nothing deleted");
});

Deno.test("minting: a refusal on the second call deletes the new user and answers the refusal", async () => {
	const h = harness();
	h.answers = [create, { state: "refused", refusal: "over_capacity" }];
	const response = await h.send(delivery);
	assertEquals(response.status, 429, "status");
	assertEquals(h.named("deleteLogin")[0]?.args, NEW_USER, "deleted");
	assertEquals(h.named("mintSession").length, 0, "no session");
});

Deno.test("minting: a failure on the second call deletes the new user and answers 503", async () => {
	const h = harness();
	h.answers = [create];
	h.secondRpcFailure = new UpstreamError("supabase", "status", 500);
	const response = await h.send(delivery);
	assertEquals(response.status, 503, "status");
	assertEquals(h.named("deleteLogin")[0]?.args, NEW_USER, "deleted");
});

Deno.test("minting: a create answer for another brand or channel is not trusted", async () => {
	for (const metadata of [
		{ ...create.app_metadata, brand_id: OTHER_BRAND },
		{ ...create.app_metadata, channel: "zalo" },
	]) {
		const h = harness();
		h.answers = [{ ...create, app_metadata: metadata }];
		const response = await h.send(delivery);
		assertEquals(response.status, 502, "status");
		assertEquals(h.named("createLogin").length, 0, "no user created");
	}
});

Deno.test("an answer of the database that is neither refused nor a guest answers 502", async () => {
	for (const answer of [
		null,
		{ state: "created" },
		{ state: "created", user_id: "x" },
		{ state: "odd" },
	]) {
		const h = harness();
		h.answers = [answer];
		const response = await h.send(delivery);
		assertEquals(response.status, 502, `answer ${JSON.stringify(answer)}`);
		assertEquals(h.named("mintSession").length, 0, "no session");
	}
});

// 7. Refusals: the gates, the limits, the soft ceiling and the cap --------------------------------------------------------

Deno.test("the gates' refusals answer 422 with the code only (not_accepting with the ordering state)", async () => {
	for (const code of [
		"mode_not_offered",
		"store_unknown",
		"table_unknown",
		"blocked",
	]) {
		const h = harness();
		h.answers = [{ state: "refused", refusal: code, table_id: "x" }];
		const response = await h.send(code === "table_unknown" ? table : delivery);
		assertEquals(
			[response.status, await body(response)],
			[422, { state: "refused", refusal: code }],
			code,
		);
	}
	const h = harness();
	h.answers = [
		{
			state: "refused",
			refusal: "not_accepting",
			ordering: { accepting: false, reason: "closed" },
		},
	];
	const response = await h.send(delivery);
	assertEquals(
		[response.status, await body(response)],
		[
			422,
			{
				state: "refused",
				refusal: "not_accepting",
				ordering: { accepting: false, reason: "closed" },
			},
		],
		"not_accepting",
	);
});

Deno.test("the limits, the soft ceiling and the daily cap answer 429 with Retry-After", async () => {
	const cases: [Record<string, unknown>, string][] = [
		[
			{
				state: "refused",
				refusal: "rate_limited",
				retry_at: "2026-12-04T03:10:00Z",
			},
			"600",
		],
		[
			{
				state: "refused",
				refusal: "rate_limited",
				retry_at: "2026-12-04T02:00:00Z",
			},
			"1",
		],
		[{ state: "refused", refusal: "busy_try_later" }, "3600"],
		[{ state: "refused", refusal: "over_capacity" }, "3600"],
	];
	for (const [answer, retry] of cases) {
		const h = harness();
		h.answers = [answer];
		const response = await h.send(delivery);
		assertEquals(
			[
				response.status,
				response.headers.get("retry-after"),
				(await body(response)).refusal,
			],
			[429, retry, answer.refusal],
			JSON.stringify(answer),
		);
		assertEquals(h.named("createLogin").length, 0, "no user created");
	}
});

Deno.test("an unknown refusal answers 502, an unreachable database 503", async () => {
	const h = harness();
	h.answers = [{ state: "refused", refusal: "something_new" }];
	assertEquals((await h.send(delivery)).status, 502, "unknown refusal");
	const down = harness();
	down.rpcFailure = new TypeError("connection refused");
	assertEquals((await down.send(delivery)).status, 503, "down");
});

// 8. What the logs keep ---------------------------------------------------------------------------------------------------

Deno.test("no log line carries a token, an address, a device id, a store code or a table token", async () => {
	const device = await signDevice(KEY, UUIDS[3] as string, BRAND);
	const lines: string[] = [];
	for (const [answers, request] of [
		[[create, created()], { ...table, device }],
		[
			[{ ...created(), state: "reused", user_id: OLD_USER }],
			{ ...table, device },
		],
		[[{ state: "refused", refusal: "rate_limited" }], table],
		[[create, created()], { ...table, device: "tampered-device-id" }],
	] as [unknown[], Record<string, unknown>][]) {
		const h = harness();
		h.answers = answers;
		await h.send(request, {
			headers: {
				authorization: `Bearer ${GUEST_TOKEN}`,
				"x-forwarded-for": "203.0.113.45",
			},
		});
		lines.push(...h.lines);
	}
	assert(lines.length >= 4, "lines were written");
	for (const secret of [
		GUEST_TOKEN,
		SESSION.accessToken,
		SESSION.refreshToken,
		"203.0.113",
		UUIDS[3] as string,
		"tampered-device-id",
		STORE,
		TABLE_TOKEN,
		KEY,
	]) {
		assert(
			!lines.some((line) => line.includes(secret)),
			`no ${secret.slice(0, 12)} in the logs`,
		);
	}
});

Deno.test("a limit's retry-after is exposed to the ordering page (and every answer to it carries the exposure)", async () => {
	for (const answer of [
		{ state: "refused", refusal: "busy_try_later" },
		{
			state: "refused",
			refusal: "rate_limited",
			retry_at: "2026-12-04T02:00:00Z",
		},
		{ state: "refused", refusal: "over_capacity" },
	]) {
		const h = harness();
		h.answers = [answer];
		const response = await h.send(delivery);
		assertEquals(response.status, 429, `${answer.refusal} status`);
		assertEquals(
			response.headers.get("access-control-allow-origin"),
			SITE,
			`${answer.refusal} origin`,
		);
		assertEquals(
			response.headers.get("access-control-expose-headers"),
			"retry-after",
			`${answer.refusal} exposed`,
		);
		assert(
			response.headers.get("retry-after") !== null,
			`${answer.refusal} has retry-after`,
		);
	}
	const refused = harness();
	const foreign = await refused.send(delivery, {
		origin: "https://evil.example.com",
	});
	assertEquals(
		foreign.headers.get("access-control-expose-headers"),
		null,
		"nothing exposed to another origin",
	);
});
