import { describe, expect, it, vi } from "vitest";
import {
	parseCapabilities,
	presentAppSecrets,
	skewVerdict,
	systemSecretProblems,
	type ZaloAppRow,
} from "../../src/commands/system.js";
import { fakeSql } from "../support/fake-services.js";
import { runFakeCli } from "../support/run-fake-cli.js";

vi.mock("../../src/services.js", async () => {
	const { FakeServices } = await import("../support/fake-services.js");
	return { Services: FakeServices };
});

// ISTQB design for the per-leg system checks (repo split step 6): presence and
// absence of each brand's Zalo App secret (S12: brand-3's secret planted in p1
// fails), the HAS_ flags as the workflow passes them, and the skew verdict's
// classes (same, lagging, other system, no id, no function, strict).

const P1_ROWS: ZaloAppRow[] = [
	{
		brand_key: "brand-1",
		secret_name: "ZALO_APP_SECRET_BRAND_1",
		status: "active",
	},
	{
		brand_key: "brand-2",
		secret_name: "ZALO_APP_SECRET_BRAND_2",
		status: "active",
	},
];

function present(...numbers: number[]): Set<string> {
	return new Set(numbers.map((n) => `ZALO_APP_SECRET_BRAND_${n}`));
}

describe("which Zalo App secrets a leg can see", () => {
	it("reads the HAS_ flags (true in any case) and a set secret, and ignores false, empty and other names", () => {
		expect(
			presentAppSecrets({
				HAS_ZALO_APP_SECRET_BRAND_1: "true",
				HAS_ZALO_APP_SECRET_BRAND_2: "TRUE ",
				HAS_ZALO_APP_SECRET_BRAND_3: "false",
				HAS_ZALO_APP_SECRET_BRAND_4: "",
				ZALO_APP_SECRET_BRAND_5: "x",
				ZALO_APP_SECRET_BRAND_6: "  ",
				ZALO_OA_SECRET_BRAND_7: "x",
				HAS_ZALO_APP_SECRET_BRAND_0: "true",
				HAS_ZALO_APP_SECRET_BRAND_100: "true",
			}),
		).toEqual(present(1, 2, 5));
	});
});

describe("presence and absence (check-system-secrets)", () => {
	it("passes when every active row has its secret and no other secret is set", () => {
		expect(systemSecretProblems(P1_ROWS, present(1, 2))).toEqual([]);
	});

	it("S12: fails when brand-3's secret is planted in p1, whose rows do not name it", () => {
		const problems = systemSecretProblems(P1_ROWS, present(1, 2, 3));
		expect(problems).toEqual([
			{
				kind: "misplaced",
				secret: "ZALO_APP_SECRET_BRAND_3",
				message: expect.stringContaining("belongs to another system"),
			},
		]);
	});

	it("reports an active row's missing secret as kind missing", () => {
		expect(
			systemSecretProblems(P1_ROWS, present(1)).map((p) => [p.kind, p.secret]),
		).toEqual([["missing", "ZALO_APP_SECRET_BRAND_2"]]);
	});

	it("does not need the secret of a disabled row, and accepts it when present", () => {
		const rows: ZaloAppRow[] = [
			P1_ROWS[0] as ZaloAppRow,
			{
				brand_key: "brand-2",
				secret_name: "ZALO_APP_SECRET_BRAND_2",
				status: "disabled",
			},
		];
		expect(systemSecretProblems(rows, present(1))).toEqual([]);
		expect(systemSecretProblems(rows, present(1, 2))).toEqual([]);
	});

	it("with no rows (a new system), any secret is out of place and none is needed", () => {
		expect(systemSecretProblems([], present())).toEqual([]);
		expect(systemSecretProblems([], present(1)).map((p) => p.secret)).toEqual([
			"ZALO_APP_SECRET_BRAND_1",
		]);
	});

	it("flags a row whose secret name is not ZALO_APP_SECRET_BRAND_<n>", () => {
		const rows: ZaloAppRow[] = [
			{ brand_key: "brand-1", secret_name: "SOMETHING_ELSE", status: "active" },
		];
		expect(systemSecretProblems(rows, present())).toHaveLength(1);
	});
});

describe("fnb system check-secrets", () => {
	const database = (rows: ZaloAppRow[]) => ({
		sql: fakeSql([
			(query) =>
				query.includes("public.zalo_apps")
					? rows.map((row) => ({ ...row }))
					: undefined,
		]),
	});

	it("exits 0 on p1 with brand-1 and brand-2 and prints no value", async () => {
		const run = await runFakeCli(
			["system", "check-secrets", "--system", "p1"],
			database(P1_ROWS),
			{
				env: {
					HAS_ZALO_APP_SECRET_BRAND_1: "true",
					HAS_ZALO_APP_SECRET_BRAND_2: "true",
				},
			},
		);
		expect(run.code).toBe(0);
		expect(run.stdout).toContain(
			"system p1: 2 Zalo App row(s) (brand-1 active, brand-2 active); 2 Zalo App secret(s)",
		);
	});

	it("S12 through the CLI: exits 1 naming the planted secret, never its value", async () => {
		const value = "planted-value-that-must-not-print";
		const run = await runFakeCli(
			["system", "check-secrets", "--system", "p1"],
			database(P1_ROWS),
			{
				env: {
					HAS_ZALO_APP_SECRET_BRAND_1: "true",
					HAS_ZALO_APP_SECRET_BRAND_2: "true",
					ZALO_APP_SECRET_BRAND_3: value,
				},
			},
		);
		expect(run.code).toBe(1);
		expect(run.stderr).toContain(
			"ZALO_APP_SECRET_BRAND_3 is set, but no Zalo App row of this system names it",
		);
		expect(run.stdout + run.stderr).not.toContain(value);
	});

	// The first p1 run after the split (2026-12-03): brand-1's Zalo App row is active, but its secret lives as an
	// Edge Function secret, not in the GitHub environment. Missing is a warning by default, a failure on request.
	it("exits 0 with a warning when an active row's secret is missing, by default", async () => {
		const run = await runFakeCli(
			["system", "check-secrets", "--system", "p1"],
			database([P1_ROWS[0] as ZaloAppRow]),
		);
		expect(run.code).toBe(0);
		expect(run.stdout).toContain(
			"warning: brand-1: the Zalo App is active in this system's rows, but ZALO_APP_SECRET_BRAND_1 is missing",
		);
		expect(run.stdout).toContain(
			"system p1: no Zalo App secret is out of place",
		);
	});

	it("exits 1 on a missing secret with --require-present", async () => {
		const run = await runFakeCli(
			["system", "check-secrets", "--system", "p1", "--require-present"],
			database([P1_ROWS[0] as ZaloAppRow]),
		);
		expect(run.code).toBe(1);
		expect(run.stderr).toContain("ZALO_APP_SECRET_BRAND_1 is missing");
	});

	it("still exits 1 on a misplaced secret while another is missing (S12 is never a warning)", async () => {
		const run = await runFakeCli(
			["system", "check-secrets", "--system", "p1"],
			database([P1_ROWS[0] as ZaloAppRow]),
			{ env: { HAS_ZALO_APP_SECRET_BRAND_3: "true" } },
		);
		expect(run.code).toBe(1);
		expect(run.stderr).toContain("ZALO_APP_SECRET_BRAND_3 is set");
		expect(run.stdout).toContain("warning: brand-1");
	});

	it("refuses a malformed --system", async () => {
		const run = await runFakeCli(
			["system", "check-secrets", "--system", "prod"],
			database([]),
		);
		expect(run.code).toBe(2);
	});
});

describe("the skew verdict", () => {
	const caps = (systemId: string | null, schemaVersion: string | null) =>
		parseCapabilities({
			schema_version: schemaVersion,
			features: ["system_info"],
			system: { id: systemId },
		});
	const V = "20261203120000";

	it("passes on the same system at the code's version", () => {
		const verdict = skewVerdict(caps("p1", V), {
			system: "p1",
			version: V,
			strict: true,
		});
		expect(verdict.failed).toBe(false);
		expect(verdict.lines).toEqual([`system p1: schema ${V}, 1 feature(s)`]);
	});

	it("always fails when the database answers another system than the leg", () => {
		for (const strict of [false, true]) {
			const verdict = skewVerdict(caps("p2", V), {
				system: "p1",
				version: V,
				strict,
			});
			expect(verdict.failed).toBe(true);
			expect(verdict.lines.join("\n")).toContain("points at another system");
		}
	});

	it("warns on a lag, a missing id and a missing function, and fails on them only when strict", () => {
		for (const input of [caps("p1", "20261101000000"), caps(null, V), null]) {
			expect(
				skewVerdict(input, { system: "p1", version: V, strict: false }).failed,
			).toBe(false);
			expect(
				skewVerdict(input, { system: "p1", version: V, strict: true }).failed,
			).toBe(true);
		}
	});

	// Decision table for --require-id (the backup leg): the id (same, other, none) and the function (present,
	// absent), with and without the flag. Only "same id" passes with the flag; a lag behind the code stays a warning.
	it("with requireId a database without an id or without app_capabilities() fails, and says how to name it", () => {
		const expected = { system: "p1", version: V, strict: false };
		const cases: [ReturnType<typeof caps> | null, boolean, boolean, string][] =
			[
				[caps("p1", V), false, false, "system p1"],
				[caps("p1", V), true, false, "system p1"],
				[caps(null, V), false, false, "warning: the system has no id yet"],
				[caps(null, V), true, true, "error: the system has no id"],
				[null, false, false, "warning: this system has no app_capabilities()"],
				[null, true, true, "error: this database has no app_capabilities()"],
				[caps("p2", V), false, true, "points at another system"],
				[caps("p2", V), true, true, "points at another system"],
			];
		for (const [input, requireId, failed, text] of cases) {
			const verdict = skewVerdict(input, { ...expected, requireId });
			expect(verdict.failed).toBe(failed);
			expect(verdict.lines.join("\n")).toContain(text);
		}
		const lagging = skewVerdict(caps("p1", "20261101000000"), {
			...expected,
			requireId: true,
		});
		expect(lagging.failed).toBe(false);
		expect(lagging.lines.join("\n")).toContain("lags behind main");
	});

	it("reads a malformed answer as unknown rather than failing to parse", () => {
		expect(parseCapabilities("x")).toEqual({
			schemaVersion: null,
			systemId: null,
			features: [],
		});
	});
});

// The backup leg calls the command, not the function: a flag that is declared but never handed to the verdict
// would leave every test of skewVerdict green. Decision table through the command line: the id (same, none,
// other) and the function (present, absent) against --require-id (given, left out).
describe("fnb system capabilities --require-id", () => {
	const V = "20261203120000";
	const database = (system: string | null, present = true) => ({
		sql: fakeSql([
			(query) =>
				query.includes("to_regprocedure") ? [{ present }] : undefined,
			(query) =>
				query.includes("public.app_capabilities()")
					? [
							{
								capabilities: {
									schema_version: V,
									features: ["system_identity"],
									system: { id: system },
								},
							},
						]
					: undefined,
		]),
	});
	const run = (db: ReturnType<typeof database>, extra: string[] = []) =>
		runFakeCli(
			["system", "capabilities", "--system", "p1", "--expect", V, ...extra],
			db,
		);

	it("decision table: without the flag a database with no id or no function is a warning (exit 0); with it both are an error (exit 1)", async () => {
		const cases: [ReturnType<typeof database>, string[], number, string][] = [
			[database("p1"), [], 0, "system p1"],
			[database("p1"), ["--require-id"], 0, "system p1"],
			[database(null), [], 0, "warning: the system has no id yet"],
			[database(null), ["--require-id"], 1, "error: the system has no id"],
			[
				database(null, false),
				[],
				0,
				"warning: this system has no app_capabilities()",
			],
			[
				database(null, false),
				["--require-id"],
				1,
				"error: this database has no app_capabilities()",
			],
			[database("p2"), [], 1, "points at another system"],
			[database("p2"), ["--require-id"], 1, "points at another system"],
		];
		for (const [db, extra, code, text] of cases) {
			const result = await run(db, extra);
			expect([extra.join(" "), result.code]).toEqual([extra.join(" "), code]);
			expect(result.stdout + result.stderr).toContain(text);
		}
	});

	it("negative case: the refusal goes to stderr, tells how to name the database, and the command writes nothing", async () => {
		const db = database(null);
		const result = await run(db, ["--require-id"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("fnb system identify --system <id>");
		expect(db.sql.queries.some((query) => /set_system_id/.test(query))).toBe(
			false,
		);
	});
});

describe("fnb system identify", () => {
	const database = (system: string | null, present = true) =>
		({
			sql: fakeSql([
				(query) =>
					query.includes("to_regprocedure") ? [{ present }] : undefined,
				(query) =>
					query.includes("public.app_capabilities()")
						? [
								{
									capabilities: {
										schema_version: null,
										features: [],
										system: { id: system },
									},
								},
							]
						: undefined,
				(query) =>
					query.includes("app.set_system_id")
						? [{ set_system_id: "p2" }]
						: undefined,
			]),
		}) as { sql: ReturnType<typeof fakeSql> };
	const wrote = (db: { sql: ReturnType<typeof fakeSql> }) =>
		db.sql.queries.some((query) => query.includes("app.set_system_id"));

	it("writes the id on a system without one", async () => {
		const db = database(null);
		const run = await runFakeCli(["system", "identify", "--system", "p2"], db);
		expect(run.code).toBe(0);
		expect(run.stdout).toContain("system p2: identified");
		expect(wrote(db)).toBe(true);
	});

	it("changes nothing visible on the same id", async () => {
		const run = await runFakeCli(
			["system", "identify", "--system", "p2"],
			database("p2"),
		);
		expect(run.code).toBe(0);
		expect(run.stdout).toContain("already identified");
	});

	it("refuses another id without trying to write it", async () => {
		const db = database("p1");
		const run = await runFakeCli(["system", "identify", "--system", "p2"], db);
		expect(run.code).toBe(1);
		expect(run.stderr).toContain(
			"this database is system p1 and cannot become p2",
		);
		expect(wrote(db)).toBe(false);
	});

	it("refuses a database without app_capabilities(), and a missing or malformed --system", async () => {
		const run = await runFakeCli(
			["system", "identify", "--system", "p1"],
			database(null, false),
		);
		expect(run.code).toBe(1);
		expect(run.stderr).toContain("apply the migrations first");
		for (const argv of [
			["system", "identify"],
			["system", "identify", "--system", "p0"],
		]) {
			expect((await runFakeCli(argv, database(null))).code).toBe(2);
		}
	});
});
