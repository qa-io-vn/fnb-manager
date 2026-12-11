// node --test scripts/backup-freshness.test.mjs: the weekly check that every system stored a backup (operations.md 2.1).
// Techniques: a decision table of one leg (the push step succeeded, was skipped, failed, is absent; the job still
// runs, ended green, ended red; a job that is no leg); a decision table of a system's history (stored this week,
// stored only earlier, never stored and skipping, skipped after having stored, failed, no run at all); boundary
// values of the 8 days (one second under, exactly, one second over); a state-transition walk of one system through
// the weeks (not configured, partly configured, first backup, a missed week, secrets removed); error guessing for a
// manual run that covered only another system and for a skip that hides behind a green run; and the reader of the
// Actions API with a stubbed fetch (the calls it makes, an HTTP error, an unreachable API, no token in a message).
// And the script started as a process, as workflows-active.yml starts it, with Node's fetch replaced by a canned
// Actions API: a decision table of its exit code (the only thing that turns the Monday check red), and the two
// schedules and the backup's concurrency rule pinned.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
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

test("the reader lists the backup workflow's runs and each run's jobs of the latest attempt, with the token as a header only (equivalence partitions of a run's date; security)", async () => {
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

test("the step and the job this check reads are the ones backup.yml carries (decision table of the step's condition)", () => {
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

const SCRIPT = fileURLToPath(
	new URL("./backup-freshness.mjs", import.meta.url),
);

/**
 * Starts the script as the workflow does, with fetch replaced before it loads: the canned answers come from a file,
 * every call is written to a log, and nothing can reach the network (an address that is not canned answers 404).
 */
function startScript(api, env = {}, script = SCRIPT) {
	const directory = mkdtempSync(join(tmpdir(), "backup-freshness-"));
	try {
		const answers = join(directory, "answers.json");
		const calls = join(directory, "calls.log");
		const summary = join(directory, "summary.md");
		const preload = join(directory, "preload.mjs");
		writeFileSync(answers, JSON.stringify(api));
		writeFileSync(calls, "");
		writeFileSync(summary, "");
		writeFileSync(
			preload,
			[
				'import { appendFileSync, readFileSync } from "node:fs";',
				"const api = JSON.parse(readFileSync(process.env.FRESHNESS_TEST_ANSWERS, 'utf8'));",
				"globalThis.fetch = async (url, init) => {",
				"\tappendFileSync(process.env.FRESHNESS_TEST_CALLS, url + ' ' + (init?.headers?.authorization === undefined ? 'no token' : 'token') + '\\n');",
				"\tif (api.status !== undefined) return { ok: false, status: api.status, json: async () => ({}) };",
				"\tconst path = String(url).replace('https://api.github.com/repos/example-org/app', '');",
				"\tif (!(path in api.paths)) return { ok: false, status: 404, json: async () => ({}) };",
				"\treturn { ok: true, status: 200, json: async () => api.paths[path] };",
				"};",
				"",
			].join("\n"),
		);
		const result = spawnSync(
			process.execPath,
			["--import", pathToFileURL(preload).href, script],
			{
				encoding: "utf8",
				env: {
					...process.env,
					GH_REPO: "example-org/app",
					GITHUB_REPOSITORY: "",
					GH_TOKEN: TOKEN,
					GITHUB_STEP_SUMMARY: summary,
					FRESHNESS_TEST_ANSWERS: answers,
					FRESHNESS_TEST_CALLS: calls,
					...env,
				},
			},
		);
		return {
			status: result.status,
			output: `${result.stdout}${result.stderr}`,
			summary: readFileSync(summary, "utf8"),
			calls: readFileSync(calls, "utf8").split("\n").filter(Boolean),
		};
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

/** A canned Actions API: one backup run that started some hours ago, with these legs. */
function cannedRun(legs) {
	const started = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
	return {
		paths: {
			[`/actions/workflows/${WORKFLOW_FILE}/runs?per_page=${MAX_RUNS}`]: {
				workflow_runs: [{ id: 77, run_started_at: started }],
			},
			"/actions/runs/77/jobs?per_page=100&filter=latest": { jobs: legs },
		},
	};
}

test("the script as the Monday check starts it (decision table of the exit code): 0 only when every system stored a backup; 1 for one system without, no run, a refused API and no token", () => {
	// The systems are config/systems.json's: the script reads the file itself.
	assert.ok(
		existsSync(
			fileURLToPath(new URL("../config/systems.json", import.meta.url)),
		),
	);
	const stored = (system) => job(system, "success", [step("success")]);
	const failed = (system) => job(system, "failure", [step("failure")]);

	const both = startScript(cannedRun([stored("p1"), stored("p2")]));
	assert.equal(both.status, 0, both.output);
	assert.match(
		both.output,
		/^p1: a backup was stored 0 day\(s\) ago \(run 77\)$/m,
	);
	assert.match(
		both.output,
		/^p2: a backup was stored 0 day\(s\) ago \(run 77\)$/m,
	);
	assert.doesNotMatch(both.output, /::error::/);
	assert.match(both.summary, /Backup of p1: a backup was stored/);
	assert.match(both.summary, /Backup of p2: a backup was stored/);
	assert.equal(both.calls.length, 2);
	assert.ok(both.calls.every((call) => call.endsWith(" token")));

	// Each system alone without a backup: the second one too, so a check of the first system only is told.
	for (const [legs, missing, fine] of [
		[[stored("p1"), failed("p2")], "p2", "p1"],
		[[failed("p1"), stored("p2")], "p1", "p2"],
		[[stored("p1")], "p2", "p1"],
	]) {
		const one = startScript(cannedRun(legs));
		assert.equal(one.status, 1, one.output);
		assert.match(one.output, new RegExp(`^${missing}: FAILED: `, "m"));
		assert.match(one.output, new RegExp(`^${fine}: a backup was stored`, "m"));
		assert.match(
			one.output,
			/::error::A system has no backup from the last 8 days/,
		);
		assert.match(one.summary, new RegExp(`Backup of ${missing}: FAILED`));
	}

	const none = startScript({
		paths: {
			[`/actions/workflows/${WORKFLOW_FILE}/runs?per_page=${MAX_RUNS}`]: {
				workflow_runs: [],
			},
		},
	});
	assert.equal(none.status, 1, none.output);
	assert.match(none.output, /p1: FAILED: no "Backup database" run/);

	// Negative cases: what cannot be checked is a failure, never a pass.
	const refused = startScript({ status: 403 });
	assert.equal(refused.status, 1, refused.output);
	assert.match(
		refused.output,
		/could not be checked: GitHub answered HTTP 403/,
	);
	const noToken = startScript(cannedRun([stored("p1"), stored("p2")]), {
		GH_TOKEN: "",
	});
	assert.equal(noToken.status, 1, noToken.output);
	assert.match(noToken.output, /could not be checked: GH_TOKEN is missing/);
	assert.equal(noToken.calls.length, 0, "nothing is asked without a token");
	const noRepo = startScript(cannedRun([stored("p1"), stored("p2")]), {
		GH_REPO: "",
	});
	assert.equal(noRepo.status, 1, noRepo.output);
	// security: the token is in no output of any case
	for (const result of [both, none, refused, noToken, noRepo]) {
		assert.doesNotMatch(`${result.output}${result.summary}`, /TESTONLY/);
	}
});

test("the two schedules and the backup's concurrency rule (boundary values of the week): the backup on Sunday evening UTC, the check some hours later, and a run started by hand never cancels the weekly one", () => {
	const backup = readWorkflow("backup.yml");
	const check = readWorkflow("workflows-active.yml");
	const scheduleOf = (text) =>
		/^on:\n {2}schedule:\n {4}- cron: "([^"]+)"\n/m.exec(text)?.[1];
	assert.equal(scheduleOf(backup), "23 19 * * 0");
	assert.equal(scheduleOf(check), "17 2 * * 1");
	// One schedule each: a second line would be another slot nobody documented.
	assert.equal(backup.match(/- cron:/g).length, 1);
	assert.equal(check.match(/- cron:/g).length, 1);
	// The check runs after the backup's slot and within the 8 days the script allows.
	const [backupMinute, backupHour, , , backupDay] = scheduleOf(backup)
		.split(" ")
		.map(Number);
	const [checkMinute, checkHour, , , checkDay] = scheduleOf(check)
		.split(" ")
		.map(Number);
	const hoursLater =
		(checkDay - backupDay) * 24 +
		checkHour -
		backupHour +
		(checkMinute - backupMinute) / 60;
	assert.ok(
		hoursLater > 1 && hoursLater < 24,
		`${hoursLater} hours between the two`,
	);
	assert.match(
		backup,
		/^concurrency:\n {2}group: backup\n {2}cancel-in-progress: false\n/m,
	);
	assert.doesNotMatch(backup, /cancel-in-progress: true/);
	const steps = stepsOf(check, "check");
	const fresh = steps.find(
		(entry) => entry.run === "node scripts/backup-freshness.mjs",
	);
	assert.notEqual(fresh, undefined, "the check starts the script");
	assert.equal(fresh.if, expression("!cancelled()"));
});

// Error guessing: a checkout reached through a linked folder (a junction, a symlinked workspace). A script that
// compares its own path with the path it was started by, as text, then does nothing and exits 0, and the Monday
// check would be green without having looked. The state behind the link is the same script, so the answers must be.
test("error guessing: started through a linked folder the check still runs: red for a system without a backup, green when every system stored one", () => {
	const directory = mkdtempSync(join(tmpdir(), "backup-freshness-link-"));
	try {
		const linked = join(directory, "linked scripts");
		symlinkSync(
			fileURLToPath(new URL(".", import.meta.url)),
			linked,
			"junction",
		);
		const script = join(linked, "backup-freshness.mjs");
		const stored = (system) => job(system, "success", [step("success")]);
		const failed = (system) => job(system, "failure", [step("failure")]);

		const red = startScript(
			cannedRun([stored("p1"), failed("p2")]),
			{},
			script,
		);
		assert.equal(red.status, 1, red.output);
		assert.match(red.output, /^p2: FAILED: /m);
		assert.equal(red.calls.length, 2);

		const green = startScript(
			cannedRun([stored("p1"), stored("p2")]),
			{},
			script,
		);
		assert.equal(green.status, 0, green.output);
		assert.match(green.output, /^p1: a backup was stored/m);
		assert.equal(green.calls.length, 2);

		// Negative case: without a token it is a failure here too, not silence.
		const noToken = startScript(
			cannedRun([stored("p1"), stored("p2")]),
			{ GH_TOKEN: "" },
			script,
		);
		assert.equal(noToken.status, 1, noToken.output);
		assert.notEqual(noToken.output.trim(), "");
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
