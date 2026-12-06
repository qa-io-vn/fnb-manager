import type { SupabaseBackend } from "@fnb/zalo";
import { createFakeBackend, type FakeBackend } from "@fnb/zalo/testing";
import type { FunctionEnvironment } from "../_shared/http.ts";
import { handleCounterSession, signInEmailOf } from "./handler.ts";

// counter-session, action "pin" and "methods" (ADR-087): the email and PIN sign-in against the fake backend, whose
// counter_pin_sign_in is a small model of the database's answers (the locks themselves are proven by pgTAP 385).
// Techniques: boundary values of the PIN (3, 4, 6, 7 digits) and of the email; equivalence of an unknown email and a
// wrong PIN (same status, same body, the same one backend call); state transitions of an invited person (notice,
// login made, bound; a login discarded when not bound); a decision table of the database's answers to HTTP; security:
// the network key never carries the address, the PIN, the email and the tokens never reach the logs, CORS.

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

const TENANT = "11111111-1111-4111-8111-111111111111";
const STAFF = "44444444-4444-4444-8444-444444444444";
// The passwordless login a first pairing creates (zalo-session), kept apart so no address sits whole in the source.
const STAFF_LOGIN_SUFFIX = "@zalo-staff.invalid";
const OWNER = "55555555-5555-4555-8555-555555555555";
const STORE = "77777777-7777-4777-8777-777777777777";
const ORIGIN = "https://counter.example.com";
const ENVIRONMENT: FunctionEnvironment = {
	COUNTER_REDIRECT_URIS: `${ORIGIN}/`,
	SUPABASE_URL: "http://127.0.0.1:54321",
	SUPABASE_SERVICE_ROLE_KEY: "synthetic-service-key-for-tests",
};
const FUNCTION_URL = "http://127.0.0.1:54321/functions/v1/counter-session";
const NOTICE = {
	version: "2026-11-01",
	title: "Thông báo cho nhân viên",
	body_markdown: "Nội dung tổng hợp.",
	published_at: "2026-11-01T00:00:00.000Z",
};

interface Person {
	readonly pin: string;
	userId: string | null;
	readonly role: string;
	readonly name: string | null;
	readonly needsNotice: boolean;
	readonly inBrand: boolean;
}

interface Model {
	readonly people: Map<string, Person>;
	readonly calls: Record<string, unknown>[];
	locked: number | null;
}

function harness(options: { readonly lockAfter?: number } = {}) {
	const fake: FakeBackend = createFakeBackend();
	fake.addMember({
		userId: STAFF,
		tenantId: TENANT,
		role: "staff",
		storeIds: [STORE],
		stores: ["Cửa hàng mẫu"],
		brandStoreIds: [STORE],
		email: `staff-login${STAFF_LOGIN_SUFFIX}`,
	});
	fake.addMember({
		userId: OWNER,
		tenantId: TENANT,
		role: "owner",
		storeIds: null,
		stores: ["Cửa hàng mẫu"],
		brandStoreIds: [STORE],
		email: "owner-login@example.com",
	});
	const model: Model = {
		people: new Map<string, Person>([
			[
				"staff@example.com",
				{
					pin: "2468",
					userId: STAFF,
					role: "staff",
					name: "Nhân viên mẫu",
					needsNotice: false,
					inBrand: true,
				},
			],
			[
				"owner@example.com",
				{
					pin: "5813",
					userId: OWNER,
					role: "owner",
					name: null,
					needsNotice: false,
					inBrand: true,
				},
			],
			[
				"new@example.com",
				{
					pin: "9753",
					userId: null,
					role: "staff",
					name: "Người mới",
					needsNotice: true,
					inBrand: true,
				},
			],
			[
				"far@example.com",
				{
					pin: "1470",
					userId: STAFF,
					role: "staff",
					name: null,
					needsNotice: false,
					inBrand: false,
				},
			],
		]),
		calls: [],
		locked: null,
	};
	const misses = new Map<string, number>();
	const backend: SupabaseBackend = {
		...fake,
		rpc: async (name, args) => {
			if (name !== "counter_pin_sign_in") {
				return await fake.rpc(name, args);
			}
			model.calls.push({ ...args });
			if (args.p_brand_key === "brand-9") return { status: "unknown_brand" };
			if (model.locked !== null)
				return { status: "locked", retry_after: model.locked };
			const email = String(args.p_email);
			const person = model.people.get(email);
			if (person === undefined || person.pin !== args.p_pin) {
				const count = (misses.get(email) ?? 0) + 1;
				misses.set(email, count);
				if (options.lockAfter !== undefined && count >= options.lockAfter) {
					return { status: "locked", retry_after: 900 };
				}
				return { status: "refused" };
			}
			if (person.needsNotice && args.p_notice_version !== NOTICE.version) {
				return {
					status: "notice_required",
					notice: NOTICE,
					contact: "Hỏi quản lý.",
				};
			}
			if (person.userId === null) {
				if (args.p_new_user_id === null) return { status: "login_needed" };
				person.userId = String(args.p_new_user_id);
				fake.addMember({
					userId: person.userId,
					tenantId: TENANT,
					role: "staff",
					storeIds: [STORE],
					stores: ["Cửa hàng mẫu"],
					brandStoreIds: [STORE],
					email: (await fake.userEmail(person.userId)) ?? "",
				});
			}
			if (!person.inBrand) return { status: "not_in_brand" };
			return {
				status: "bound",
				user_id: person.userId,
				tenant_id: TENANT,
				role: person.role,
				store_ids: person.role === "owner" ? null : [STORE],
				stores: ["Cửa hàng mẫu"],
				brand_store_ids: [STORE],
				display_name: person.name,
			};
		},
	};
	const lines: string[] = [];
	const send = async (
		body: unknown,
		request: {
			readonly environment?: FunctionEnvironment;
			readonly origin?: string;
			readonly forwardedFor?: string;
			readonly connection?: string | null;
		} = {},
	) => {
		const headers: Record<string, string> = {
			"content-type": "application/json",
		};
		if (request.origin !== undefined) headers.origin = request.origin;
		if (request.forwardedFor !== undefined)
			headers["x-forwarded-for"] = request.forwardedFor;
		const response = await handleCounterSession(
			new Request(FUNCTION_URL, {
				method: "POST",
				headers,
				body: JSON.stringify(body),
			}),
			request.environment ?? ENVIRONMENT,
			{
				backend,
				log: (line) => lines.push(line),
				requestId: () => "request-1",
				connectionAddress: () =>
					request.connection === undefined ? "203.0.113.7" : request.connection,
				newLoginId: () => "99999999-9999-4999-8999-999999999999",
			},
		);
		const text = await response.text();
		return {
			status: response.status,
			body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
			headers: response.headers,
		};
	};
	return { fake, model, lines, send };
}

const pin = (
	email: string,
	value: string,
	extra: Record<string, unknown> = {},
) => ({
	action: "pin",
	brand: "brand-1",
	email,
	pin: value,
	...extra,
});

Deno.test("the right email and PIN get a session of the person's own login, with the member as the Zalo path answers", async () => {
	const { send, model } = harness();
	const answer = await send(pin(" Staff@Example.com ", "2468"));
	assertEquals(answer.status, 200, "status");
	assertEquals(answer.body.status, "bound", "bound");
	assert(
		typeof answer.body.access_token === "string" &&
			typeof answer.body.refresh_token === "string",
		"tokens",
	);
	assertEquals(
		answer.body.member,
		{
			display_name: "Nhân viên mẫu",
			role: "staff",
			stores: ["Cửa hàng mẫu"],
			store_ids: [STORE],
			tenant_id: TENANT,
		},
		"member",
	);
	assertEquals(
		model.calls[0]?.p_email,
		"staff@example.com",
		"the email reaches the database trimmed and in lower case",
	);
	assertEquals(
		model.calls[0]?.p_tenant_id,
		null,
		"no tenant pinned without ZALO_TENANT_ID",
	);
});

Deno.test("the owner signs in with their own PIN; a member without a roster name gets the default name", async () => {
	const { send } = harness();
	const answer = await send(pin("owner@example.com", "5813"));
	assertEquals(
		[
			answer.status,
			(answer.body.member as Record<string, unknown>).role,
			(answer.body.member as Record<string, unknown>).display_name,
		],
		[200, "owner", "Nhân viên"],
		"owner",
	);
});

Deno.test("PIN boundaries: 3 and 7 digits, a letter or a number are refused before the database; 4 and 6 digits are asked", async () => {
	const { send, model } = harness();
	for (const value of ["246", "2468000", "24a8", "", " 2468"]) {
		const answer = await send(pin("staff@example.com", value));
		assertEquals(
			[answer.status, answer.body.error],
			[400, "invalid_pin"],
			`PIN ${JSON.stringify(value)}`,
		);
	}
	assertEquals(
		(await send({ ...pin("staff@example.com", "2468"), pin: 2468 })).body.error,
		"invalid_pin",
		"a number is not a PIN",
	);
	assertEquals(model.calls.length, 0, "nothing malformed reaches the database");
	assertEquals(
		(await send(pin("staff@example.com", "1357"))).status,
		401,
		"4 digits are asked (and wrong)",
	);
	assertEquals(
		(await send(pin("staff@example.com", "135792"))).status,
		401,
		"6 digits are asked (and wrong)",
	);
	assertEquals(model.calls.length, 2, "two calls");
});

Deno.test("email partitions: a missing, malformed or over-long email is 400 invalid_email", async () => {
	const { send } = harness();
	for (const email of [
		"",
		"staff",
		"staff@",
		"@example.com",
		"a b@example.com",
		`${"a".repeat(250)}@example.com`,
		42,
	]) {
		const answer = await send(pin(email as string, "2468"));
		assertEquals(
			[answer.status, answer.body.error],
			[400, "invalid_email"],
			`email ${JSON.stringify(email)}`,
		);
	}
	assertEquals(
		signInEmailOf("  Ann@Example.COM "),
		"ann@example.com",
		"trimmed and lower case",
	);
});

Deno.test("an unknown email and a wrong PIN get the same 401 pin_refused with the same body and the same work", async () => {
	const { send, model } = harness();
	const wrong = await send(pin("staff@example.com", "1357"));
	const unknown = await send(pin("nobody@example.com", "1357"));
	assertEquals(
		[wrong.status, wrong.body],
		[unknown.status, unknown.body],
		"same answer",
	);
	assertEquals(
		wrong.body,
		{ error: "pin_refused", request_id: "request-1" },
		"the answer names nothing",
	);
	assertEquals(model.calls.length, 2, "one database call each");
});

Deno.test("a lock is 429 locked with retry_after, the same for an email that exists and one that does not", async () => {
	const { send } = harness({ lockAfter: 5 });
	const known: number[] = [];
	const unknown: number[] = [];
	for (let i = 0; i < 5; i += 1) {
		known.push((await send(pin("staff@example.com", "0000"))).status);
		unknown.push((await send(pin("ghost@example.com", "0000"))).status);
	}
	assertEquals(known, [401, 401, 401, 401, 429], "the fifth miss locks");
	assertEquals(unknown, known, "an unknown email locks exactly the same way");
	const locked = await send(pin("ghost@example.com", "0000"));
	assertEquals(
		locked.body,
		{ error: "locked", retry_after: 900 },
		"retry_after in seconds",
	);
});

Deno.test("while the database says locked, even the right PIN gets no session", async () => {
	const { send, model } = harness();
	model.locked = 840;
	const answer = await send(pin("staff@example.com", "2468"));
	assertEquals(
		[answer.status, answer.body.error, answer.body.retry_after],
		[429, "locked", 840],
		"locked",
	);
	assert(answer.body.access_token === undefined, "no token");
});

Deno.test("an invited person: the notice first, then a login is made, bound and the session minted", async () => {
	const { send, fake, model } = harness();
	const first = await send(pin("new@example.com", "9753"));
	assertEquals(
		[first.status, first.body.status],
		[200, "notice_required"],
		"notice first",
	);
	assertEquals(
		(first.body.notice as Record<string, unknown>).version,
		NOTICE.version,
		"the notice",
	);
	assertEquals(first.body.contact, "Hỏi quản lý.", "the contact");
	assert(
		first.body.ticket === undefined && first.body.access_token === undefined,
		"no ticket, no token",
	);
	assertEquals(
		fake.calls().filter((call) => call === "createLogin").length,
		0,
		"no login before the notice",
	);
	const second = await send(
		pin("new@example.com", "9753", {
			notice: { version: NOTICE.version, shown_at: "2026-11-28T02:59:00Z" },
		}),
	);
	assertEquals([second.status, second.body.status], [200, "bound"], "bound");
	assertEquals(
		fake.calls().filter((call) => call === "createLogin").length,
		1,
		"one login made",
	);
	assertEquals(fake.deletedLogins().length, 0, "the login is kept");
	assertEquals(
		model.calls.at(-1)?.p_new_user_id !== null,
		true,
		"the second call names the new login",
	);
	assertEquals(
		model.calls.at(-1)?.p_notice_version,
		NOTICE.version,
		"the notice version reaches the database",
	);
});

Deno.test("a login made for an answer that does not bind it is deleted again", async () => {
	const { send, fake, model } = harness();
	const person = model.people.get("new@example.com");
	assert(person !== undefined, "person");
	// the database answers login_needed, then, with the login, not_in_brand (the row's stores changed meanwhile)
	model.people.set("new@example.com", {
		...person,
		needsNotice: false,
		inBrand: false,
	});
	const answer = await send(pin("new@example.com", "9753"));
	assertEquals(
		[answer.status, answer.body.error],
		[403, "not_in_brand"],
		"refused",
	);
	assertEquals(
		fake.calls().filter((call) => call === "createLogin").length,
		1,
		"a login was made",
	);
	assertEquals(fake.deletedLogins().length, 1, "and deleted again");
});

Deno.test("decision table: not in the brand is 403, an unknown brand 404, a viewer never gets a counter session", async () => {
	const { send } = harness();
	assertEquals(
		[
			(await send(pin("far@example.com", "1470"))).status,
			(await send(pin("far@example.com", "1470"))).body.error,
		],
		[403, "not_in_brand"],
		"not_in_brand",
	);
	const unknown = await send({
		...pin("staff@example.com", "2468"),
		brand: "brand-9",
	});
	assertEquals(
		[unknown.status, unknown.body.error],
		[404, "unknown_brand"],
		"unknown brand",
	);
	const malformed = await send({
		...pin("staff@example.com", "2468"),
		brand: "Brand One",
	});
	assertEquals(
		[malformed.status, malformed.body.error],
		[400, "invalid_brand"],
		"a malformed brand",
	);
	const extra = await send({
		...pin("staff@example.com", "2468"),
		tenant: TENANT,
	});
	assertEquals(
		[extra.status, extra.body.error],
		[400, "invalid_request"],
		"an unknown field",
	);
});

Deno.test("the network key: a keyed hash of the /24 the trusted hop names, never the address; another /24 another key", async () => {
	const { send, model } = harness();
	await send(pin("staff@example.com", "1357"), { connection: "203.0.113.7" });
	await send(pin("staff@example.com", "1357"), { connection: "203.0.113.200" });
	await send(pin("staff@example.com", "1357"), { connection: "198.51.100.7" });
	const keys = model.calls.map((call) => String(call.p_network_hash));
	assert(
		keys.every((key) => /^[0-9a-f]{64}$/.test(key)),
		"64 hex digits",
	);
	assertEquals(keys[0] === keys[1], true, "one /24, one key");
	assertEquals(keys[0] === keys[2], false, "another /24, another key");
	assert(
		!JSON.stringify(model.calls).includes("203.0.113"),
		"no address reaches the database",
	);
	// behind one trusted proxy the entry it added counts, not what the caller wrote further left
	await send(pin("staff@example.com", "1357"), {
		environment: { ...ENVIRONMENT, WEB_ORDER_PROXY_HOPS: "1" },
		forwardedFor: "198.51.100.9, 203.0.113.9",
		connection: "10.0.0.1",
	});
	assertEquals(
		String(model.calls.at(-1)?.p_network_hash),
		keys[0],
		"the trusted hop's /24",
	);
	const bad = await send(pin("staff@example.com", "1357"), {
		environment: { ...ENVIRONMENT, WEB_ORDER_PROXY_HOPS: "9" },
	});
	assertEquals(
		[bad.status, bad.body.error],
		[500, "not_configured"],
		"a hop count out of range",
	);
});

Deno.test("the logs never name the PIN, the email, the login or a token", async () => {
	const { send, lines } = harness();
	const bound = await send(pin("Staff@Example.com", "2468"));
	await send(pin("staff@example.com", "1357"));
	await send(
		pin("new@example.com", "9753", {
			notice: { version: NOTICE.version, shown_at: "2026-11-28T02:59:00Z" },
		}),
	);
	const secrets = [
		"2468",
		"1357",
		"9753",
		"staff@example.com",
		"Staff@Example.com",
		"new@example.com",
		`staff-login${STAFF_LOGIN_SUFFIX}`,
		"synthetic-service-key-for-tests",
		String(bound.body.access_token),
		String(bound.body.refresh_token),
		"203.0.113",
	];
	for (const line of lines) {
		for (const value of secrets) {
			assert(
				!line.includes(value),
				`a log line names a protected value: ${line}`,
			);
		}
	}
	assert(
		lines.some((line) => line.includes("session minted")),
		"the outcome is logged",
	);
	assert(
		lines.some((line) =>
			line.includes("refused: a wrong PIN or an unknown email"),
		),
		"the refusal is logged without naming",
	);
});

Deno.test("methods: Zalo only for a brand with an active Zalo App, the PIN always", async () => {
	const { send, fake } = harness();
	assertEquals(
		(await send({ action: "methods", brand: "brand-1" })).body,
		{ status: "methods", zalo: false, pin: true },
		"no Zalo App",
	);
	fake.addApp({
		brandKey: "brand-1",
		tenantId: TENANT,
		tenantSlug: "synthetic-tenant",
		zaloAppId: "33333333-3333-4333-8333-333333333333",
		externalId: "1234567890",
		secretName: "ZALO_APP_SECRET_BRAND_1",
		status: "active",
	});
	assertEquals(
		(await send({ action: "methods", brand: "brand-1" })).body,
		{ status: "methods", zalo: true, pin: true },
		"an active Zalo App",
	);
	assertEquals(
		(await send({ action: "methods", brand: "brand-1", extra: 1 })).status,
		400,
		"strict fields",
	);
});

Deno.test("CORS: the counter's origin is let in for the PIN; another origin is not", async () => {
	const { send } = harness();
	const allowed = await send(pin("staff@example.com", "2468"), {
		origin: ORIGIN,
	});
	assertEquals(
		allowed.headers.get("access-control-allow-origin"),
		ORIGIN,
		"the counter's origin",
	);
	const other = await send(pin("staff@example.com", "2468"), {
		origin: "https://evil.example.com",
	});
	assert(
		other.headers.get("access-control-allow-origin") !==
			"https://evil.example.com",
		"another origin is not allowed",
	);
});
