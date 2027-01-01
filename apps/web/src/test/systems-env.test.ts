import { describe, expect, it } from "vitest";
import {
	type BuildEnv,
	buildSystems,
	legacySystem,
	isPublishableKey as scriptAcceptsKey,
	systemsReport,
} from "../../scripts/systems-env.mjs";
import {
	authStorageKey,
	isPublishableKey,
	storageNamespaceOf,
	systemsFromEnv,
} from "../lib/systems";

/**
 * The deployed build's environment (deploy-web.yml, phase 1D): the systems list beside the two single-system
 * variables. The post-build checks read it with scripts/systems-env.mjs and the app with lib/systems.ts; one table
 * runs both, so they cannot drift apart. ISTQB: a decision table of {list} × {single project}, equivalence
 * partitions of a blank list, a decision table of the listed key beside the single variable's key (a key rotation
 * that changed only one of them), and the log-hygiene cases of the report line.
 */
function jwt(payload: Record<string, unknown>): string {
	const encode = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.c2lnbmF0dXJlLXBhcnQ`;
}

const KEY_ONE = "sb_publishable_AbCdEfGh12345678";
const KEY_TWO = "sb_publishable_AbCdEfGh12345678two";
const SECRET = ["sb", "secret", "AbCdEfGh12345678"].join("_");
const ONE = "https://system-one.example";
const TWO = "https://system-two.example";

const first = {
	id: "p1",
	label: "Quán một",
	url: ONE,
	publishableKey: KEY_ONE,
};
const second = {
	id: "p2",
	label: "Quán hai",
	url: TWO,
	publishableKey: KEY_TWO,
};
const single = {
	VITE_SUPABASE_URL: ONE,
	VITE_SUPABASE_PUBLISHABLE_KEY: KEY_ONE,
};
const listOf = (...entries: object[]) => JSON.stringify(entries);

/** Decision table: the list × the single project → the entry that keeps its session (null: none). */
const combinations: [string, BuildEnv, number | null][] = [
	[
		"two listed, the single project first",
		{ ...single, VITE_SYSTEMS: listOf(first, second) },
		0,
	],
	[
		"two listed, the single project second",
		{ ...single, VITE_SYSTEMS: listOf(second, first) },
		1,
	],
	[
		"one listed, and it is the single project",
		{ ...single, VITE_SYSTEMS: listOf(first) },
		0,
	],
	[
		"the single project's URL written with a slash at the end",
		{
			...single,
			VITE_SUPABASE_URL: `${ONE}/`,
			VITE_SYSTEMS: listOf(first, second),
		},
		0,
	],
	[
		"the single project's URL with spaces around it",
		{
			...single,
			VITE_SUPABASE_URL: `  ${ONE}\n`,
			VITE_SYSTEMS: listOf(first, second),
		},
		0,
	],
	[
		"the single project's URL written with upper-case letters",
		{
			...single,
			VITE_SUPABASE_URL: "https://System-One.Example",
			VITE_SYSTEMS: listOf(first, second),
		},
		0,
	],
	[
		"the single project's URL with an upper-case scheme and the default port",
		{
			...single,
			VITE_SUPABASE_URL: "HTTPS://system-one.example:443/",
			VITE_SYSTEMS: listOf(second, first),
		},
		1,
	],
	[
		"the single project's URL on another port (another origin)",
		{
			...single,
			VITE_SUPABASE_URL: "https://system-one.example:8443",
			VITE_SYSTEMS: listOf(first, second),
		},
		null,
	],
	[
		"the listed URL written with a slash at the end",
		{ ...single, VITE_SYSTEMS: listOf({ ...first, url: `${ONE}/` }, second) },
		0,
	],
	[
		"the single project is not listed",
		{
			...single,
			VITE_SUPABASE_URL: "https://system-zero.example",
			VITE_SYSTEMS: listOf(first, second),
		},
		null,
	],
	[
		"the single project's URL carries a path (not a system address)",
		{
			...single,
			VITE_SUPABASE_URL: `${ONE}/rest/v1`,
			VITE_SYSTEMS: listOf(first, second),
		},
		null,
	],
	[
		"the single project's URL is the listed host over http",
		{
			...single,
			VITE_SUPABASE_URL: "http://system-one.example",
			VITE_SYSTEMS: listOf(first, second),
		},
		null,
	],
	[
		"a list and no single project",
		{ VITE_SYSTEMS: listOf(first, second) },
		null,
	],
	[
		"a list and a single project without its key",
		{ VITE_SUPABASE_URL: ONE, VITE_SYSTEMS: listOf(first, second) },
		0,
	],
];

describe("the deployed combination: the list beside the two single-system variables", () => {
	it.each(combinations)(
		"decision table, %s: the build's reader and the app agree on the system that keeps its session",
		(_name, env, expected) => {
			const app = systemsFromEnv(env);
			const marked = app.findIndex((system) => system.legacy);
			expect(marked === -1 ? null : marked).toBe(expected);
			expect(legacySystem(env).index).toBe(expected);
			expect(app.filter((system) => system.legacy).length).toBeLessThanOrEqual(
				1,
			);
			expect(
				buildSystems(env).map((system) => system.url.replace(/\/$/, "")),
			).toEqual(app.map((system) => system.url));
		},
	);

	it("use case, the list is deployed over a one-system page: the first system keeps its session key and device data, and the second gets its own", () => {
		const systems = systemsFromEnv({
			...single,
			VITE_SYSTEMS: listOf(first, second),
		});
		expect(systems.map((system) => [system.id, system.legacy])).toEqual([
			["p1", true],
			["p2", false],
		]);
		expect(systems.map(authStorageKey)).toEqual(["fnb.auth.p1", "fnb.auth.p2"]);
		expect(systems.map(storageNamespaceOf)).toEqual(["", "p2."]);
		expect(systems.map((system) => system.publishableKey)).toEqual([
			KEY_ONE,
			KEY_TWO,
		]);
	});

	it("decision table, two keys for one project: the page takes the listed key of the legacy system, never the single variable's", () => {
		const systems = systemsFromEnv({
			VITE_SUPABASE_URL: ONE,
			VITE_SUPABASE_PUBLISHABLE_KEY: KEY_TWO,
			VITE_SYSTEMS: listOf(first),
		});
		expect(systems.map((system) => system.publishableKey)).toEqual([KEY_ONE]);
	});
});

describe("a blank list is no list (the variable unset, empty or only white space)", () => {
	const blanks: [string, string | undefined][] = [
		["unset", undefined],
		["empty", ""],
		["a space", " "],
		["a line break", "\n"],
		["tabs, spaces and a Windows line break", "\t \r\n  "],
	];

	it.each(blanks)(
		"equivalence partition of a blank list, %s: the one system of before, under today's storage key",
		(_name, value) => {
			const env = { ...single, VITE_SYSTEMS: value };
			expect(buildSystems(env)).toEqual(buildSystems(single));
			expect(buildSystems(env)).toEqual([
				{ url: ONE, publishableKey: KEY_ONE, defaultTenantId: null },
			]);
			const app = systemsFromEnv(env);
			expect(app).toEqual(systemsFromEnv(single));
			expect(app.map((system) => [system.id, system.legacy])).toEqual([
				["default", true],
			]);
			expect(app.map(authStorageKey)).toEqual(["sb-system-one-auth-token"]);
			expect(legacySystem(env)).toEqual({
				listed: 0,
				single: true,
				index: null,
				keyDiffers: false,
			});
		},
	);

	it.each(blanks)(
		"equivalence partition of a blank list, %s and no single project: the demo build",
		(_name, value) => {
			expect(buildSystems({ VITE_SYSTEMS: value })).toEqual([]);
			expect(systemsFromEnv({ VITE_SYSTEMS: value })).toEqual([]);
			expect(systemsReport({ VITE_SYSTEMS: value })).toEqual({
				warning: false,
				line: "no system (the demo build)",
			});
		},
	);
});

describe("the build's line about its systems", () => {
	it("says which entry is the single project of before, counted from 1 (boundary: the first and the last entry)", () => {
		expect(
			systemsReport({ ...single, VITE_SYSTEMS: listOf(second, first) }),
		).toEqual({
			warning: false,
			line: "2 listed systems; entry 2 of 2 is the single project of before the list, so its members stay signed in",
		});
		expect(
			systemsReport({ ...single, VITE_SYSTEMS: listOf(first) }).line,
		).toMatch(/^1 listed system; entry 1 of 1 /);
		expect(
			systemsReport({ ...single, VITE_SYSTEMS: listOf(first, second) }).line,
		).toMatch(/^2 listed systems; entry 1 of 2 /);
	});

	it("equivalence partitions of the build (one system, a list without a single project): the line names each", () => {
		expect(systemsReport(single)).toEqual({
			warning: false,
			line: "one system, from VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY (no list)",
		});
		expect(systemsReport({ VITE_SYSTEMS: listOf(first, second) })).toEqual({
			warning: false,
			line: "2 listed systems; no single project is set beside the list",
		});
	});

	it("decision table, the single project is not listed: the build warns, in the owner's words for the variable", () => {
		const report = systemsReport({
			...single,
			VITE_SUPABASE_URL: "https://system-zero.example",
			VITE_SYSTEMS: listOf(first, second),
		});
		expect(report.warning).toBe(true);
		expect(report.line).toMatch(
			/^2 listed systems, and VITE_SUPABASE_URL \(the repository variable SUPABASE_URL\) is not the URL of any of them: members of that project sign in again and each device's saved choices start over$/,
		);
	});

	// Decision table of a key rotation (docs/operations.md 4.8): the page takes a listed system's key from the list
	// alone, so a rotation that changed only the variable, or only the list, leaves one app on the old key.
	const rotation: [string, BuildEnv, boolean][] = [
		[
			"the entry's key is the variable's (the other system's differs, as it must)",
			{ ...single, VITE_SYSTEMS: listOf(first, second) },
			false,
		],
		[
			"only the variable has the new key",
			{
				...single,
				VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_AbCdEfGh12345678new",
				VITE_SYSTEMS: listOf(first, second),
			},
			true,
		],
		[
			"only the list has the new key, and the entry stands last",
			{
				...single,
				VITE_SYSTEMS: listOf(second, {
					...first,
					publishableKey: "sb_publishable_AbCdEfGh12345678new",
				}),
			},
			true,
		],
		[
			"the variable's key has spaces around it",
			{
				...single,
				VITE_SUPABASE_PUBLISHABLE_KEY: ` ${KEY_ONE}\n`,
				VITE_SYSTEMS: listOf(first, second),
			},
			false,
		],
		[
			"the variable's key is not set (nothing to compare)",
			{ VITE_SUPABASE_URL: ONE, VITE_SYSTEMS: listOf(first, second) },
			false,
		],
		[
			"no entry is the single project (the other warning)",
			{
				...single,
				VITE_SUPABASE_URL: "https://system-zero.example",
				VITE_SYSTEMS: listOf(first, second),
			},
			false,
		],
	];

	it.each(rotation)(
		"decision table, a key rotation, %s: the build warns only when the single project's entry and the variable disagree",
		(_name, env, differs) => {
			expect(legacySystem(env).keyDiffers).toBe(differs);
			const report = systemsReport(env);
			if (differs) {
				expect(report.warning).toBe(true);
				expect(report.line).toMatch(
					/ is the single project of before the list, so its members stay signed in; that entry's publishableKey is not VITE_SUPABASE_PUBLISHABLE_KEY \(the repository variable SUPABASE_PUBLISHABLE_KEY\): /,
				);
				// every holder of the variable's key is named, so a rotation rebuilds each of them
				for (const holder of [
					"the counter",
					"the Mini Apps",
					"the ordering site",
				]) {
					expect(report.line).toContain(holder);
				}
			} else {
				expect(report.line).not.toContain("publishableKey");
			}
			for (const value of [
				"sb_publishable",
				"NewKey",
				KEY_ONE,
				"system-one",
				"https://",
				"p1",
				"Quán",
			]) {
				expect(report.line).not.toContain(value);
			}
		},
	);

	it.each(combinations)(
		"security, %s: the line holds no id, label, URL or key (it reaches a public log)",
		(_name, env) => {
			const { line } = systemsReport(env);
			for (const value of [
				"p1",
				"p2",
				"Quán",
				"system-one",
				"system-two",
				"system-zero",
				"https://",
				"sb_publishable",
				KEY_ONE,
			]) {
				expect(line).not.toContain(value);
			}
		},
	);
});

describe("the key classes of the post-build check", () => {
	it.each([
		["a publishable key", KEY_ONE],
		["an anon JWT", jwt({ iss: "supabase", role: "anon" })],
		["a service_role JWT", jwt({ iss: "supabase", role: "service_role" })],
		["a secret key", SECRET],
		["an empty key", ""],
		["a number", 42],
		["three dots and no JWT", "eyJ.not.ajwt"],
	])(
		"equivalence partition of key classes, %s: the script and the app give the same answer",
		(_name, key) => {
			expect(scriptAcceptsKey(key)).toBe(isPublishableKey(key));
		},
	);

	it("S5, security (equivalence partition of key classes): a secret key or a service_role JWT is never an allowed value of the bundle check", () => {
		expect(scriptAcceptsKey(SECRET)).toBe(false);
		expect(
			scriptAcceptsKey(jwt({ iss: "supabase", role: "service_role" })),
		).toBe(false);
	});
});
