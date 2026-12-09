// node --test scripts/backup-freshness.test.mjs: the weekly check that every system stored a backup (operations.md 2.1).
// Techniques: a decision table of one leg (the push step succeeded, was skipped, failed, is absent; the job still
// runs, ended green, ended red; a job that is no leg); a decision table of a system's history (stored this week,
// stored only earlier, never stored and skipping, skipped after having stored, failed, no run at all); boundary
// values of the 8 days (one second under, exactly, one second over); a state-transition walk of one system through
// the weeks (not configured, partly configured, first backup, a missed week, secrets removed); error guessing for a
// manual run that covered only another system and for a skip that hides behind a green run; and the reader of the
// Actions API with a stubbed fetch (the calls it makes, an HTTP error, an unreachable API, no token in a message).

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	freshnessVerdict,
	legOf,
	MAX_AGE_DAYS,
	MAX_RUNS,
	readRuns,
	STORE_STEP,
	WORKFLOW_FILE,
} from "./backup-freshness.mjs";
import { expression, readWorkflow, stepsOf } from "./workflow-steps.mjs";

const NOW = new Date("2026-12-14T02:17:00Z");
const DAY = 24 * 60 * 60 * 1000;
const TOKEN = "test-token-TESTONLY-0123456789abcdef";

const step = (conclusion) => ({ name: STORE_STEP, conclusion });
const job = (system, conclusion, steps = [], status = "completed") => ({
	name: `Encrypted weekly dump to a private repository (${system})`,
	status,
	conclusion,
	steps: [
		{ name: "Check cloud configuration", conclusion: "success" },
		...steps,
	],
});

test("one leg: only a succeeded push step is a stored backup (decision table)", () => {
	const cases = [
		[job("p1", "success", [step("success")]), "stored"],
		// the push succeeded and a later step failed (a missing extra piece): the backup is stored
		[job("p1", "failure", [step("success")]), "stored"],
		[job("p1", "success", [step("skipped")]), "skipped"],
		[job("p1", "success", []), "skipped"],
		[job("p1", "failure", [step("failure")]), "failed"],
		[job("p1", "failure", [step("skipped")]), "failed"],
		[job("p1", "cancelled", [step("skipped")]), "failed"],
		[job("p1", "skipped", []), "failed"],
		[job("p1", null, [], "in_progress"), "running"],
		[job("p1", null, [step("success")], "in_progress"), "stored"],
	];
	for (const [input, state] of cases) {
		assert.deepEqual(
			legOf(input),
			{ system: "p1", state },
			JSON.stringify(input),
		);
	}
	assert.equal(legOf(job("p12", "success", [step("success")])).system, "p12");
	for (const other of [
		{ name: "Choose the systems (config/systems.json)", conclusion: "success" },
		// a matrix that never expanded, because the plan job failed
		{
			name: `Encrypted weekly dump to a private repository (${expression("matrix.id")})`,
		},
		{ name: "Encrypted weekly dump (p0)" },
		{},
		null,
	]) {
		assert.equal(legOf(other), null);
	}
});

const run = (id, ageDays, legs) => ({
	id,
	startedAt: new Date(NOW.getTime() - ageDays * DAY),
	legs: Object.entries(legs).map(([system, state]) => ({ system, state })),
});

test("a system's history (decision table): only a backup stored within 8 days passes, or a system that was never configured", () => {
	const cases = [
		[
			"stored this week",
			[run(9, 0.3, { p1: "stored" })],
			false,
			/a backup was stored 0 day\(s\) ago \(run 9\)/,
		],
		[
			"stored only earlier, this week's run failed",
			[
				run(9, 0.3, { p1: "failed" }),
				run(8, 7.3, { p1: "failed" }),
				run(7, 14.3, { p1: "stored" }),
			],
			true,
			/FAILED: no backup was stored within 8 days \(run 9: failed\); the last one was stored 14 day\(s\) ago \(run 7\)/,
		],
		[
			"never stored, the leg skips",
			[run(9, 0.3, { p1: "skipped" }), run(8, 7.3, { p1: "skipped" })],
			false,
			/backups are not configured \(its leg skips, and it has never stored one\)/,
		],
		[
			"skipped after having stored (the secrets were removed)",
			[run(9, 0.3, { p1: "skipped" }), run(8, 21, { p1: "stored" })],
			true,
			/FAILED: its newest leg skipped as not configured \(run 9\), but the last one was stored 21 day\(s\) ago/,
		],
		[
			"skipped while last week's backup is still young: the skip itself is the failure",
			[run(9, 0.3, { p1: "skipped" }), run(8, 7.3, { p1: "stored" })],
			true,
			/FAILED: its newest leg skipped .* the last one was stored 7 day\(s\) ago \(run 8\): its backup secrets are gone/,
		],
		[
			"skipped once, then stored again by hand",
			[
				run(10, 0.1, { p1: "stored" }),
				run(9, 0.3, { p1: "skipped" }),
				run(8, 7.3, { p1: "stored" }),
			],
			false,
			/a backup was stored 0 day\(s\) ago \(run 10\)/,
		],
		[
			"partly configured: the leg fails and nothing was ever stored",
			[run(9, 0.3, { p1: "failed" })],
			true,
			/FAILED: no backup was stored within 8 days \(run 9: failed\); it has never stored one/,
		],
		[
			"GitHub never started the schedule",
			[run(8, 9, { p1: "stored" })],
			true,
			/FAILED: no "Backup database" run for this system started within 8 days; the last one was stored 9 day\(s\) ago/,
		],
		[
			"no run at all",
			[],
			true,
			/FAILED: no "Backup database" run .* it has never stored one/,
		],
		[
			"still running, last week's is fresh enough",
			[run(9, 0, { p1: "running" }), run(8, 7.3, { p1: "stored" })],
			false,
			/stored 7 day\(s\) ago \(run 8\)/,
		],
		[
			"still running, nothing stored",
			[run(9, 0, { p1: "running" })],
			true,
			/run 9: running/,
		],
	];
	for (const [label, runs, failed, pattern] of cases) {
		const verdict = freshnessVerdict(["p1"], runs, NOW);
		assert.equal(verdict.failed, failed, label);
		assert.match(verdict.lines[0], pattern, label);
		assert.match(verdict.lines[0], /^p1: /, label);
	}
});

test("the 8 days are inclusive to the second (boundary values)", () => {
	assert.equal(MAX_AGE_DAYS, 8);
	const stored = (ageMs) => [
		{
			id: 1,
			startedAt: new Date(NOW.getTime() - ageMs),
			legs: [{ system: "p1", state: "stored" }],
		},
	];
	assert.equal(
		freshnessVerdict(["p1"], stored(8 * DAY - 1000), NOW).failed,
		false,
	);
	assert.equal(freshnessVerdict(["p1"], stored(8 * DAY), NOW).failed, false);
	assert.equal(
		freshnessVerdict(["p1"], stored(8 * DAY + 1000), NOW).failed,
		true,
	);
	// a normal week: last Monday's backup is seven days and some hours old when this Monday's has not started yet
	assert.equal(
		freshnessVerdict(["p1"], stored(7 * DAY + 15 * 60 * 60 * 1000), NOW).failed,
		false,
	);
});

test("each system is judged on its own leg: a fresh backup of one does not cover the other (error guessing)", () => {
	const runs = [
		// a manual run of p2 alone, after the weekly run in which p1 failed
		run(9, 0.1, { p2: "stored" }),
		run(8, 0.3, { p1: "failed", p2: "stored" }),
		run(7, 7.3, { p1: "stored", p2: "stored" }),
	];
	const verdict = freshnessVerdict(["p1", "p2"], runs, NOW);
	assert.equal(verdict.failed, false);
	assert.match(
		verdict.lines[0],
		/^p1: a backup was stored 7 day\(s\) ago \(run 7\)/,
	);
	assert.match(
		verdict.lines[1],
		/^p2: a backup was stored 0 day\(s\) ago \(run 9\)/,
	);
	const later = freshnessVerdict(
		["p1", "p2"],
		runs.map((entry) => ({
			...entry,
			startedAt: new Date(entry.startedAt.getTime() - DAY),
		})),
		NOW,
	);
	assert.equal(
		later.failed,
		true,
		"a day later p1's last backup is over 8 days old",
	);
	assert.match(later.lines[0], /^p1: FAILED/);
	assert.match(later.lines[1], /^p2: a backup was stored/);
	// the runs may arrive in any order
	assert.deepEqual(
		freshnessVerdict(["p1", "p2"], [...runs].reverse(), NOW),
		verdict,
	);
});

test("one system through the weeks (state transitions): not configured, partly, first backup, a missed week, secrets removed", () => {
	const weeks = [
		[{ p1: "skipped" }, false],
		// one secret was set: the leg fails, and so does this check
		[{ p1: "failed" }, true],
		[{ p1: "stored" }, false],
		// GitHub did not start the schedule: last week's backup is 7 days old, still inside the 8
		[null, false],
		// a second missed week
		[null, true],
		[{ p1: "stored" }, false],
		// all four secrets were removed: the leg skips again, which is no longer "not configured"
		[{ p1: "skipped" }, true],
	];
	const history = [];
	weeks.forEach(([legs, failed], week) => {
		const now = new Date(NOW.getTime() + week * 7 * DAY);
		if (legs !== null) {
			history.push({
				id: week,
				startedAt: new Date(now.getTime() - 7 * 60 * 60 * 1000),
				legs: Object.entries(legs).map(([system, state]) => ({
					system,
					state,
				})),
			});
		}
		assert.equal(
			freshnessVerdict(["p1"], history, now).failed,
			failed,
			`week ${week}`,
		);
	});
});

function api(routes, seen = []) {
	return async (url, init) => {
		seen.push({ url, init });
		const path = url.replace(
			"https://api.github.com/repos/example-org/app",
			"",
		);
		const answer = routes[path];
		if (answer === undefined)
			return { ok: false, status: 404, json: async () => ({}) };
		if (answer instanceof Error) throw answer;
		return { ok: true, status: 200, json: async () => answer };
	};
}

test("the reader lists the backup workflow's runs and each run's jobs of the latest attempt, with the token as a header only", async () => {
	const seen = [];
	const runs = await readRuns({
		repo: "example-org/app",
		token: TOKEN,
		fetchImpl: api(
			{
				[`/actions/workflows/${WORKFLOW_FILE}/runs?per_page=${MAX_RUNS}`]: {
					workflow_runs: [
						{
							id: 22,
							run_started_at: "2026-12-13T19:40:00Z",
							created_at: "2026-12-13T19:23:00Z",
						},
						{ id: 11, created_at: "2026-12-06T19:23:00Z" },
						{ id: 5, created_at: "not a date" },
					],
				},
				"/actions/runs/22/jobs?per_page=100&filter=latest": {
					jobs: [
						{
							name: "Choose the systems (config/systems.json)",
							status: "completed",
							conclusion: "success",
						},
						job("p1", "success", [step("success")]),
						job("p2", "success", [step("skipped")]),
					],
				},
				"/actions/runs/11/jobs?per_page=100&filter=latest": {
					jobs: [job("p1", "failure", [step("failure")])],
				},
			},
			seen,
		),
	});
	assert.deepEqual(runs, [
		{
			id: 22,
			startedAt: new Date("2026-12-13T19:40:00Z"),
			legs: [
				{ system: "p1", state: "stored" },
				{ system: "p2", state: "skipped" },
			],
		},
		{
			id: 11,
			startedAt: new Date("2026-12-06T19:23:00Z"),
			legs: [{ system: "p1", state: "failed" }],
		},
	]);
	assert.equal(seen.length, 3, "one list call and one jobs call per dated run");
	for (const call of seen) {
		assert.ok(
			call.url.startsWith(
				"https://api.github.com/repos/example-org/app/actions/",
			),
		);
		assert.doesNotMatch(call.url, /TESTONLY/);
		assert.equal(call.init.headers.authorization, `Bearer ${TOKEN}`);
	}
	const verdict = freshnessVerdict(["p1", "p2"], runs, NOW);
	assert.equal(verdict.failed, false);
	assert.match(verdict.lines[1], /p2: backups are not configured/);
});

test("the reader fails closed and never names the token: an HTTP error, an unreachable API, a missing token, a malformed repository (negative cases)", async () => {
	const base = { repo: "example-org/app", token: TOKEN };
	await assert.rejects(
		readRuns({ ...base, fetchImpl: api({}) }),
		/GitHub answered HTTP 404/,
	);
	await assert.rejects(
		readRuns({
			...base,
			fetchImpl: api({
				[`/actions/workflows/${WORKFLOW_FILE}/runs?per_page=${MAX_RUNS}`]:
					new Error(`connect failed with ${TOKEN}`),
			}),
		}),
		(error) => {
			assert.match(error.message, /GitHub could not be reached/);
			assert.doesNotMatch(error.message, /TESTONLY/);
			return true;
		},
	);
	await assert.rejects(readRuns({ ...base, token: "" }), /GH_TOKEN is missing/);
	for (const repo of [
		undefined,
		"",
		"app",
		"a/b/c",
		"https://github.com/a/b",
	]) {
		await assert.rejects(readRuns({ ...base, repo }), /owner\/name/);
	}
});

test("the step and the job this check reads are the ones backup.yml carries", () => {
	const text = readWorkflow("backup.yml");
	const steps = stepsOf(text, "dump");
	const push = steps.filter((entry) => entry.name === STORE_STEP);
	assert.equal(push.length, 1, `backup.yml has one step named "${STORE_STEP}"`);
	assert.match(push[0].run, /node scripts\/backup-repo\.mjs push /);
	// every step after the configuration check is skipped by an unconfigured leg, the push among them
	assert.equal(push[0].if, "steps.config.outputs.configured == 'true'");
	assert.match(text, /^ {4}name: .+ \(\$\{\{ matrix\.id \}\}\)$/m);
	assert.equal(WORKFLOW_FILE, "backup.yml");
});
