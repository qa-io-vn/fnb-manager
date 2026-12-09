import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type CronJobRow,
	cronJobsSql,
	splitCounts,
	sqlLiteral,
} from "../../src/commands/system-snapshot.js";
import { fakeSql, type Row } from "../support/fake-services.js";
import { runFakeCli } from "../support/run-fake-cli.js";

vi.mock("../../src/services.js", async () => {
	const { FakeServices } = await import("../support/fake-services.js");
	return { Services: FakeServices };
});

// ISTQB design for fnb system snapshot (what the weekly backup records about the database it dumps):
// equivalence partitions of the database's identity (this system, another, none, no function), a decision table
// of pg_cron (readable with jobs, readable and empty, not readable) against --cron-jobs (given, left out),
// boundary values of a job (no name, switched off, a quote and a backslash in its command), error guessing for
// SQL that a job's own text could smuggle into the exported file (security), and a check that no row count, job
// command or table content reaches the output, which a public job log would show.

const NOW = () => new Date("2026-12-07T19:23:00.000Z");

interface World {
	system?: string | null;
	version?: string | null;
	present?: boolean;
	counts?: Record<string, number | null>;
	policies?: number;
	cronReadable?: boolean;
	jobs?: CronJobRow[];
}

function database(world: World = {}) {
	const capabilities = {
		schema_version:
			world.version === undefined ? "20261207100000" : world.version,
		features: ["system_identity"],
		system: { id: world.system === undefined ? "p1" : world.system },
	};
	const answers: [string, Row[]][] = [
		["to_regprocedure", [{ present: world.present ?? true }]],
		["public.app_capabilities()", [{ capabilities }]],
		["server_version", [{ server_version: "17.6" }]],
		[
			"json_object_agg",
			[
				{
					counts: world.counts ?? {
						"app.system_info": 1,
						"auth.users": 4,
						"public.stores": 3,
					},
				},
			],
		],
		["pg_policies", [{ policies: world.policies ?? 6 }]],
		["to_regclass('cron.job')", [{ readable: world.cronReadable ?? true }]],
		["from cron.job", (world.jobs ?? []) as unknown as Row[]],
	];
	return {
		sql: fakeSql(
			answers.map(
				([marker, rows]) =>
					(query: string) =>
						query.includes(marker) ? rows : undefined,
			),
		),
	};
}

const JOBS: CronJobRow[] = [
	{
		jobname: "sync-incremental",
		schedule: "*/30 * * * *",
		command: "select app.dispatch_incremental_sync()",
		active: true,
		database: null,
		username: null,
	},
	{
		jobname: "notify",
		schedule: "* * * * *",
		command: "select app.notify_tick()",
		active: false,
		database: null,
		username: null,
	},
];

describe("the exported pg_cron jobs", () => {
	it("is one cron.schedule call per job, and switches off a job that was off", () => {
		const text = cronJobsSql(JOBS, {
			system: "p1",
			takenAt: "2026-12-07T19:23:00.000Z",
		});
		expect(text).toContain(
			"-- pg_cron jobs of system p1 at 2026-12-07T19:23:00.000Z: 2 job(s).",
		);
		expect(text).toContain("SET standard_conforming_strings = on;");
		expect(text).toContain(
			"select cron.schedule('sync-incremental', '*/30 * * * *', 'select app.dispatch_incremental_sync()');",
		);
		expect(text).toContain(
			"select cron.alter_job((select jobid from cron.job where jobname = 'notify'), active := false);",
		);
		expect(text.match(/select cron\.schedule\(/g)).toHaveLength(2);
		expect(text.match(/cron\.alter_job/g)).toHaveLength(1);
		expect(text.endsWith(";\n")).toBe(true);
	});

	it("boundary: no job is a file with its header only; a job without a name is scheduled by its two arguments", () => {
		const context = { system: "p2", takenAt: "t" };
		expect(cronJobsSql([], context)).not.toContain("cron.schedule");
		const unnamed = cronJobsSql(
			[{ ...JOBS[0], jobname: null, active: false } as CronJobRow],
			context,
		);
		expect(unnamed).toContain(
			"select cron.schedule('*/30 * * * *', 'select app.dispatch_incremental_sync()');",
		);
		expect(unnamed).toContain("was switched off; it has no name");
		expect(unnamed).not.toContain("alter_job");
	});

	it("notes a job of another database or user", () => {
		const text = cronJobsSql(
			[{ ...JOBS[0], database: "other", username: "someone" } as CronJobRow],
			{ system: "p1", takenAt: "t" },
		);
		expect(text).toContain("-- database other, user someone");
	});

	// Security, error guessing: a job's name or command is data. Whatever it holds, it stays inside one literal.
	it("keeps a quote, a backslash and a comment marker inside the literal (no injection through a job's text)", () => {
		expect(sqlLiteral("it's")).toBe("'it''s'");
		expect(sqlLiteral("a\\'b")).toBe("'a\\''b'");
		const hostile = "x'); drop table public.stores; --";
		const text = cronJobsSql(
			[
				{
					...JOBS[0],
					jobname: hostile,
					command: `select '${hostile}'`,
				} as CronJobRow,
			],
			{ system: "p1", takenAt: "t" },
		);
		const call = text
			.split("\n")
			.find((line) => line.startsWith("select cron.schedule("));
		expect(call).toBe(
			"select cron.schedule('x''); drop table public.stores; --', '*/30 * * * *', 'select ''x''); drop table public.stores; --''');",
		);
		// Every quote inside the call is doubled, so the statement has exactly three literals.
		const literals = call?.match(/'(?:[^']|'')*'/g) ?? [];
		expect(literals).toHaveLength(3);
	});
});

describe("the counts the database answers", () => {
	it("keeps whole numbers, reads a numeric string, and lists a table the role may not read", () => {
		expect(
			splitCounts({
				"public.b": 2,
				"public.a": "10",
				"auth.hidden": null,
				"public.odd": 1.5,
			}),
		).toEqual({
			counts: { "public.a": 10, "public.b": 2 },
			uncounted: ["auth.hidden", "public.odd"],
		});
		expect(splitCounts(null)).toEqual({ counts: {}, uncounted: [] });
		expect(splitCounts("x")).toEqual({ counts: {}, uncounted: [] });
	});
});

describe("fnb system snapshot", () => {
	let directory: string;
	beforeEach(() => {
		directory = mkdtempSync(join(tmpdir(), "fnb-snapshot-"));
	});
	afterEach(() => {
		rmSync(directory, { recursive: true, force: true });
	});
	const run = (world: World, extra: string[] = []) =>
		runFakeCli(
			[
				"system",
				"snapshot",
				"--system",
				"p1",
				"--out",
				join(directory, "facts.json"),
				...extra,
			],
			database(world),
			{ now: NOW },
		);

	it("writes the id, both versions, the counts and the job count, and exports the jobs", async () => {
		const result = await run({ jobs: JOBS }, [
			"--cron-jobs",
			join(directory, "cron-jobs.sql"),
		]);
		expect(result.code).toBe(0);
		expect(
			JSON.parse(readFileSync(join(directory, "facts.json"), "utf8")),
		).toEqual({
			system_id: "p1",
			schema_version: "20261207100000",
			server_version: "17.6",
			taken_at: "2026-12-07T19:23:00.000Z",
			counts: { "app.system_info": 1, "auth.users": 4, "public.stores": 3 },
			uncounted: [],
			storage_policies: 6,
			cron_jobs: 2,
		});
		expect(readFileSync(join(directory, "cron-jobs.sql"), "utf8")).toContain(
			"select cron.schedule('notify', '* * * * *', 'select app.notify_tick()');",
		);
		expect(result.stdout).toBe(
			"system p1: schema 20261207100000, 3 table(s) counted, 2 pg_cron job(s) exported\n",
		);
	});

	// Security: the job log of a public repository shows this output.
	it("prints no row count, no job command and no job name", async () => {
		const result = await run(
			{ jobs: JOBS, counts: { "public.stores": 987654, "auth.users": 4321 } },
			["--cron-jobs", join(directory, "cron-jobs.sql")],
		);
		const output = result.stdout + result.stderr + result.summary;
		for (const hidden of [
			"987654",
			"4321",
			"dispatch_incremental_sync",
			"sync-incremental",
		]) {
			expect(output).not.toContain(hidden);
		}
	});

	it("counts a table it may not read as not readable, and still succeeds", async () => {
		const result = await run({
			counts: { "public.stores": 3, "auth.secrets": null },
		});
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("1 table(s) counted, 1 not readable");
		const facts = JSON.parse(
			readFileSync(join(directory, "facts.json"), "utf8"),
		);
		expect(facts.uncounted).toEqual(["auth.secrets"]);
	});

	it("decision table of pg_cron: not readable is recorded as null with a warning and no file; without --cron-jobs nothing is exported", async () => {
		const unreadable = await run({ cronReadable: false }, [
			"--cron-jobs",
			join(directory, "cron-jobs.sql"),
		]);
		expect(unreadable.code).toBe(0);
		expect(unreadable.stdout).toContain("pg_cron jobs not readable");
		expect(unreadable.stdout).toContain("warning: cron.job is absent");
		expect(readdirSync(directory)).toEqual(["facts.json"]);
		expect(
			JSON.parse(readFileSync(join(directory, "facts.json"), "utf8")).cron_jobs,
		).toBeNull();

		const counted = await run({ jobs: JOBS });
		expect(counted.code).toBe(0);
		expect(counted.stdout).toContain("2 pg_cron job(s)\n");
		expect(readdirSync(directory)).toEqual(["facts.json"]);

		const empty = await run({ jobs: [] }, [
			"--cron-jobs",
			join(directory, "cron-jobs.sql"),
		]);
		expect(empty.stdout).toContain("0 pg_cron job(s) exported");
		expect(readFileSync(join(directory, "cron-jobs.sql"), "utf8")).toContain(
			"0 job(s)",
		);
	});

	// Negative cases: a snapshot of the wrong or an unnamed database must not exist at all.
	it("writes nothing and exits 1 for another system, a database without an id and one without app_capabilities()", async () => {
		for (const [world, text] of [
			[
				{ system: "p2" },
				"the database answers system p2, but this leg is system p1",
			],
			[{ system: null }, "cannot say which system it is"],
			[{ present: false }, "cannot say which system it is"],
		] as [World, string][]) {
			const result = await run(world, [
				"--cron-jobs",
				join(directory, "cron-jobs.sql"),
			]);
			expect(result.code).toBe(1);
			expect(result.stderr).toContain(text);
			expect(readdirSync(directory)).toEqual([]);
		}
	});

	it("records an unknown schema version as null rather than failing (a database without its migration history)", async () => {
		const result = await run({ version: null });
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("schema unknown");
		expect(
			JSON.parse(readFileSync(join(directory, "facts.json"), "utf8"))
				.schema_version,
		).toBeNull();
	});

	it("needs --system as a system id and --out (usage errors exit 2)", async () => {
		for (const argv of [
			["system", "snapshot", "--out", "x.json"],
			["system", "snapshot", "--system", "p1"],
			["system", "snapshot", "--system", "prod", "--out", "x.json"],
		]) {
			expect((await runFakeCli(argv, database())).code).toBe(2);
		}
	});
});
