import { describe, expect, it } from "vitest";
import {
	authStorageKey,
	isPublishableKey,
	parseSystemsList,
	type SystemEntry,
	singleProjectOrigin,
	storageNamespaceOf,
	supabaseDefaultStorageKey,
	systemOrigin,
	systemsFromEnv,
} from "./systems";
import { systemsSchema, validateSystemsForBuild } from "./systems-schema";

function jwt(payload: Record<string, unknown>): string {
	const encode = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.c2lnbmF0dXJlLXBhcnQ`;
}

const PUBLISHABLE = "sb_publishable_AbCdEfGh12345678";
const ANON_JWT = jwt({ iss: "supabase", role: "anon" });
const SERVICE_JWT = jwt({ iss: "supabase", role: "service_role" });
const SECRET = ["sb", "secret", "AbCdEfGh12345678"].join("_");

function entry(change: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: "p1",
		label: "Hệ thống 1",
		url: "https://aaaaaaaaaaaaaaaaaaaa.supabase.co",
		publishableKey: PUBLISHABLE,
		...change,
	};
}

function list(count: number): Record<string, unknown>[] {
	return Array.from({ length: count }, (_, index) =>
		entry({
			id: `p${index + 1}`,
			url: `https://project${index + 1}.supabase.co`,
		}),
	);
}

/** One table for both readers: the build's zod schema and the run-time plain parser must agree on every case. */
const cases: [string, unknown, boolean][] = [
	// list size: equivalence classes and boundaries (0, 1, 2, 16 accepted up to the limit; 17 refused)
	["0 systems", [], false],
	["1 system", list(1), true],
	["2 systems", list(2), true],
	["16 systems (the limit)", list(16), true],
	["17 systems", list(17), false],
	["not an array", entry(), false],
	// id: lengths 1 and 16 accepted, 0 and 17 refused; uppercase, spaces, the reserved demo refused
	["id of 1 character", [entry({ id: "a" })], true],
	["id of 16 characters", [entry({ id: "a".repeat(16) })], true],
	["id of 0 characters", [entry({ id: "" })], false],
	["id of 17 characters", [entry({ id: "a".repeat(17) })], false],
	["id in uppercase", [entry({ id: "P1" })], false],
	["id with a dot", [entry({ id: "p.1" })], false],
	["id with a slash", [entry({ id: "../p1" })], false],
	["the reserved id demo", [entry({ id: "demo" })], false],
	// the page of one system saves its choices under "default": a listed system of that id would open on a device
	// that never chose it
	["the reserved id default", [entry({ id: "default" })], false],
	["an id that only begins with default", [entry({ id: "default-2" })], true],
	[
		"an id twice",
		[entry(), entry({ url: "https://other.supabase.co" })],
		false,
	],
	// url: https; http only on loopback; no credentials, path, query or fragment; one origin once
	["https URL", [entry()], true],
	[
		"https URL with a trailing slash",
		[entry({ url: "https://x.supabase.co/" })],
		true,
	],
	["http on 127.0.0.1", [entry({ url: "http://127.0.0.1:54321" })], true],
	["http on localhost", [entry({ url: "http://localhost:54321" })], true],
	["http off loopback", [entry({ url: "http://x.supabase.co" })], false],
	[
		"URL with credentials",
		[entry({ url: ["https://user:pass", "x.supabase.co"].join("@") })],
		false,
	],
	["URL with a path", [entry({ url: "https://x.supabase.co/rest/v1" })], false],
	["URL with a query", [entry({ url: "https://x.supabase.co/?a=1" })], false],
	["URL with a fragment", [entry({ url: "https://x.supabase.co/#a" })], false],
	["not a URL", [entry({ url: "not a url" })], false],
	["a javascript: URL", [entry({ url: "javascript:alert(1)" })], false],
	["one URL twice", [entry(), entry({ id: "p2" })], false],
	// key classes: publishable and anon JWT accepted; service_role JWT, secret key, empty refused
	["publishable key", [entry()], true],
	["legacy anon JWT", [entry({ publishableKey: ANON_JWT })], true],
	["service_role JWT", [entry({ publishableKey: SERVICE_JWT })], false],
	["secret key", [entry({ publishableKey: SECRET })], false],
	["empty key", [entry({ publishableKey: "" })], false],
	[
		"short publishable key",
		[entry({ publishableKey: "sb_publishable_x" })],
		false,
	],
	// label: 1 and 40 characters accepted; empty, blank and 41 refused
	["label of 40 characters", [entry({ label: "L".repeat(40) })], true],
	["label of 41 characters", [entry({ label: "L".repeat(41) })], false],
	["blank label", [entry({ label: "  " })], false],
	["no label", [{ ...entry(), label: undefined }], false],
	// optional fields
	[
		"a default tenant",
		[entry({ defaultTenantId: "11111111-1111-1111-1111-111111111111" })],
		true,
	],
	["a null default tenant", [entry({ defaultTenantId: null })], true],
	[
		"a default tenant that is not a uuid",
		[entry({ defaultTenantId: "x" })],
		false,
	],
	["an accent colour", [entry({ accent: "#1f6f5c" })], true],
	["an accent that is not a colour", [entry({ accent: "red" })], false],
	["an unknown field", [entry({ secret: "x" })], false],
];

describe("the systems list (design 1.3, tests 1.13 partitions and boundaries)", () => {
	it.each(cases)(
		"%s: accepted %s by both readers",
		(_name, value, accepted) => {
			const raw = JSON.stringify(value);
			expect(parseSystemsList(raw) !== null).toBe(accepted);
			expect(systemsSchema.safeParse(value).success).toBe(accepted);
		},
	);

	it("refuses text that is not JSON", () => {
		expect(parseSystemsList("[{")).toBeNull();
		expect(() => validateSystemsForBuild("[{")).toThrow(/not JSON/);
	});

	it("returns each system's origin for the policy", () => {
		expect(
			validateSystemsForBuild(
				JSON.stringify([entry({ url: "https://x.supabase.co/" })]),
			),
		).toEqual(["https://x.supabase.co"]);
	});

	it("S5: the build fails on a secret key and names the field, never the value", () => {
		const raw = JSON.stringify([
			entry(),
			entry({ id: "p2", url: "https://b.supabase.co", publishableKey: SECRET }),
		]);
		let message = "";
		try {
			validateSystemsForBuild(raw);
		} catch (error) {
			message = String(error);
		}
		expect(message).toContain("1.publishableKey");
		expect(message).not.toContain(SECRET);
		expect(message).not.toContain(PUBLISHABLE);
	});

	// Error guessing: an address that is right but spelled another way must not be reported as a wrong scheme or a
	// path, which sends the owner looking for the wrong thing. Equivalence partitions of the message.
	it.each([
		["upper-case letters", "https://X.supabase.co", /lower case/],
		["the default port written out", "https://x.supabase.co:443", /lower case/],
		["white space around it", " https://x.supabase.co", /lower case/],
		["a path", "https://x.supabase.co/rest/v1", /must be https/],
		["http off loopback", "http://x.supabase.co", /must be https/],
		[
			"upper-case letters and a path",
			"https://X.supabase.co/rest",
			/must be https/,
		],
	])(
		"decision table, the build's message for a url with %s names that cause",
		(_name, url, message) => {
			let text = "";
			try {
				validateSystemsForBuild(JSON.stringify([entry({ url })]));
			} catch (error) {
				text = String(error);
			}
			expect(text).toMatch(/^Error: VITE_SYSTEMS is invalid: 0\.url: /);
			expect(text).toMatch(message);
			expect(text.split("; ")).toHaveLength(1);
			expect(text).not.toContain("supabase.co");
		},
	);

	it("the build's message for a reserved id says which ids are reserved (decision table: demo, default)", () => {
		for (const id of ["demo", "default"]) {
			expect(() =>
				validateSystemsForBuild(JSON.stringify([entry({ id })])),
			).toThrow(/0\.id: id is reserved/);
		}
	});

	it("normalises a trailing slash to the origin", () => {
		expect(
			parseSystemsList(
				JSON.stringify([entry({ url: "https://x.supabase.co/" })]),
			)?.[0]?.url,
		).toBe("https://x.supabase.co");
	});
});

describe("key and URL classes", () => {
	it.each([
		[PUBLISHABLE, true],
		[ANON_JWT, true],
		[SERVICE_JWT, false],
		[SECRET, false],
		["eyJ.not.ajwt", false],
		[42, false],
	])("isPublishableKey(%s) is %s", (key, expected) => {
		expect(isPublishableKey(key)).toBe(expected);
	});

	it.each([
		["https://x.supabase.co", "https://x.supabase.co"],
		["http://[::1]:54321", "http://[::1]:54321"],
		[" https://x.supabase.co", null],
		["ftp://x.supabase.co", null],
		["HTTPS://X.SUPABASE.CO", null],
	])("systemOrigin(%s) is %s", (url, expected) => {
		expect(systemOrigin(url)).toBe(expected);
	});
});

describe("the single project's URL in any spelling the page of one system works with", () => {
	// Equivalence partitions: spellings supabase-js reads as the same project (found), and addresses that never
	// worked as the single project (none). Boundary: the default port written out, and another port.
	it.each([
		["https://old.supabase.co", "https://old.supabase.co"],
		["https://old.supabase.co/", "https://old.supabase.co"],
		["  https://old.supabase.co\n", "https://old.supabase.co"],
		["https://Old.Supabase.co", "https://old.supabase.co"],
		["HTTPS://old.supabase.co", "https://old.supabase.co"],
		["https://old.supabase.co:443", "https://old.supabase.co"],
		["https://old.supabase.co:8443", "https://old.supabase.co:8443"],
		["http://127.0.0.1:54321", "http://127.0.0.1:54321"],
		["https://old.supabase.co/rest/v1", null],
		["https://old.supabase.co/?a=1", null],
		["http://old.supabase.co", null],
		[["https://user:pass", "old.supabase.co"].join("@"), null],
		["not a url", null],
		["", null],
	])(
		"equivalence partitions of the single project's address: singleProjectOrigin(%j) is %s",
		(value, expected) => {
			expect(singleProjectOrigin(value)).toBe(expected);
		},
	);

	it.each(["https://Old.Supabase.co", "HTTPS://old.supabase.co:443/"])(
		"equivalence partition, another spelling of one address: a list beside VITE_SUPABASE_URL=%s still marks that project's entry, so its members stay signed in",
		(spelled) => {
			const systems = systemsFromEnv({
				VITE_SYSTEMS: JSON.stringify([
					entry({ id: "p2", url: "https://new.supabase.co" }),
					entry({ id: "p1", url: "https://old.supabase.co" }),
				]),
				VITE_SUPABASE_URL: spelled,
				VITE_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
			});
			expect(systems.map((system) => [system.id, system.legacy])).toEqual([
				["p2", false],
				["p1", true],
			]);
		},
	);
});

describe("systemsFromEnv", () => {
	const url = "https://old.supabase.co";

	it("is empty in the demo build (no list, no single project)", () => {
		expect(systemsFromEnv({})).toEqual([]);
		expect(systemsFromEnv({ VITE_SUPABASE_URL: url })).toEqual([]);
	});

	it("falls back to one default system from the two old variables (today's behaviour)", () => {
		const [system, ...rest] = systemsFromEnv({
			VITE_SUPABASE_URL: url,
			VITE_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
		});
		expect(rest).toEqual([]);
		expect(system).toMatchObject({ id: "default", url, legacy: true });
		expect(authStorageKey(system as SystemEntry)).toBe("sb-old-auth-token");
		expect(storageNamespaceOf(system as SystemEntry)).toBe("");
	});

	it("marks the listed system whose URL was the single project as legacy, once", () => {
		const systems = systemsFromEnv({
			VITE_SYSTEMS: JSON.stringify([
				entry({ id: "p1", url }),
				entry({ id: "p2", url: "https://new.supabase.co" }),
			]),
			VITE_SUPABASE_URL: url,
			VITE_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
		});
		expect(systems.map((system) => [system.id, system.legacy])).toEqual([
			["p1", true],
			["p2", false],
		]);
		expect(systems.map(authStorageKey)).toEqual(["fnb.auth.p1", "fnb.auth.p2"]);
		expect(systems.map(storageNamespaceOf)).toEqual(["", "p2."]);
	});

	it("refuses the whole list at run time when one entry is wrong (no partial list)", () => {
		expect(
			systemsFromEnv({
				VITE_SYSTEMS: JSON.stringify([entry(), entry({ id: "P2" })]),
				VITE_SUPABASE_URL: url,
				VITE_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
			}),
		).toEqual([]);
	});

	it("gives two systems on one loopback host different session keys (the default key would collide)", () => {
		const systems = systemsFromEnv({
			VITE_SYSTEMS: JSON.stringify([
				entry({ id: "p1", url: "http://127.0.0.1:57321" }),
				entry({ id: "p2", url: "http://127.0.0.1:57421" }),
			]),
		});
		expect(supabaseDefaultStorageKey("http://127.0.0.1:57321")).toBe(
			supabaseDefaultStorageKey("http://127.0.0.1:57421"),
		);
		expect(new Set(systems.map(authStorageKey)).size).toBe(2);
	});
});
