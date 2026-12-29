// node --test scripts/nightly-already-ran.test.mjs: the fallback gate of the nightly workflows (ADR-082), over answers
// shaped as the Actions API's workflow-run objects (GET /repos/{repo}/actions/runs/{id} and
// GET /repos/{repo}/actions/workflows/{file}/runs), with a fake network: no test reaches GitHub.
// Techniques: a decision table of the run's event × a dispatched run of the same night (none, done, failed, running,
// created after the fallback, of another night, another title, another branch) × the profile; boundary values of the
// night (23:59:59 and 00:00 in Asia/Ho_Chi_Minh) and of the dispatch time (03:22 and 03:23); state transitions of two
// scheduled runs of one night (the earlier runs, the later skips; created in the same second, the lower run id runs);
// paging; error guessing of a token in an error message, a run without a run id, an unknown workflow; a consistency
// check that the workflows, the migration and this script agree on the run-names, the gate and the times; and the
// workflows' wiring read job by job (the gated job's exact needs and if, the gate's condition, permissions, output and
// decide step, the Sync's single concurrency queue).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	decideNight,
	gate,
	githubGetter,
	localParts,
	NIGHTLY,
	readRuns,
} from "./nightly-already-ran.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = fileURLToPath(
	new URL("./nightly-already-ran.mjs", import.meta.url),
);
const REPOSITORY = "example-owner/example-repo";

let nextId = 7_000_000_000;

/** A workflow run as the Actions API answers it (the fields the gate and the report read, and some it ignores). */
function run({
	workflow = "sync.yml",
	event,
	title,
	createdAt,
	branch = "main",
	status = "completed",
	conclusion = "success",
	id = nextId++,
}) {
	const name = workflow === "sync.yml" ? "Sync" : "Regression";
	return {
		id,
		name,
		node_id: `WFR_${id}`,
		head_branch: branch,
		head_sha: "0123456789abcdef0123456789abcdef01234567",
		path: `.github/workflows/${workflow}`,
		display_title: title ?? name,
		run_number: 100,
		event,
		status,
		conclusion: status === "completed" ? conclusion : null,
		workflow_id: 123456,
		url: `https://api.github.com/repos/${REPOSITORY}/actions/runs/${id}`,
		html_url: `https://github.com/${REPOSITORY}/actions/runs/${id}`,
		created_at: createdAt,
		updated_at: createdAt,
		run_attempt: 1,
		run_started_at: createdAt,
	};
}

// The night of 2026-12-02 in Asia/Ho_Chi_Minh runs from 2026-12-01T17:00:00Z to 2026-12-02T16:59:59Z.
const SYNC_DISPATCH = "2026-12-01T20:23:04Z"; // 03:23 in Vietnam
const SYNC_FALLBACK = "2026-12-01T21:53:40Z"; // 04:53
const REGRESSION_DISPATCH = "2026-12-01T19:40:02Z"; // 02:40
const REGRESSION_FALLBACK = "2026-12-01T21:40:30Z"; // 04:40

const syncFallback = (overrides = {}) =>
	run({
		event: "schedule",
		title: "Sync nightly (GitHub schedule)",
		createdAt: SYNC_FALLBACK,
		...overrides,
	});
const syncDispatched = (overrides = {}) =>
	run({
		event: "workflow_dispatch",
		title: NIGHTLY.sync.title,
		createdAt: SYNC_DISPATCH,
		...overrides,
	});

test("the night and the minute of the day are read in Asia/Ho_Chi_Minh, turning at 17:00 UTC", () => {
	assert.deepEqual(localParts("2026-12-01T16:59:59Z"), {
		date: "2026-12-01",
		minutes: 23 * 60 + 59,
		time: "23:59",
	});
	assert.deepEqual(localParts("2026-12-01T17:00:00Z"), {
		date: "2026-12-02",
		minutes: 0,
		time: "00:00",
	});
	assert.equal(localParts(SYNC_DISPATCH).time, "03:23");
	assert.equal(localParts(REGRESSION_DISPATCH).time, "02:40");
});

test("a run that is not scheduled is never gated: a by-hand or dispatched run behaves as before", () => {
	for (const event of ["workflow_dispatch", "push", "repository_dispatch"]) {
		const self = run({ event, createdAt: SYNC_FALLBACK });
		const decision = decideNight({
			profile: NIGHTLY.sync,
			self,
			runs: [self, syncDispatched()],
		});
		assert.equal(decision.run, true, event);
	}
});

test("the fallback runs when the dispatcher started nothing this night, so no night is lost", () => {
	const self = syncFallback();
	const yesterday = syncDispatched({ createdAt: "2026-11-30T20:23:04Z" });
	const decision = decideNight({
		profile: NIGHTLY.sync,
		self,
		runs: [self, yesterday],
	});
	assert.equal(decision.run, true);
	assert.match(
		decision.reason,
		/no sync\.yml run was dispatched this night \(2026-12-02/,
	);
});

test("the fallback skips when tonight's dispatched run exists, whatever its state, so the Sync never runs twice", () => {
	const states = [
		{ status: "completed", conclusion: "success" },
		{ status: "completed", conclusion: "failure" },
		{ status: "completed", conclusion: "cancelled" },
		{ status: "in_progress" },
		{ status: "queued" },
	];
	for (const state of states) {
		const self = syncFallback();
		const dispatched = syncDispatched(state);
		const decision = decideNight({
			profile: NIGHTLY.sync,
			self,
			runs: [self, dispatched],
		});
		assert.equal(decision.run, false, JSON.stringify(state));
		assert.equal(decision.found, dispatched.id);
	}
});

test("a dispatched run counts from midnight in Vietnam, and one created after the fallback counts too", () => {
	const self = syncFallback();
	const atMidnight = syncDispatched({ createdAt: "2026-12-01T17:00:00Z" });
	assert.equal(
		decideNight({ profile: NIGHTLY.sync, self, runs: [atMidnight, self] }).run,
		false,
		"a nightly started by hand at 00:00 loaded the same yesterday",
	);
	const justBefore = syncDispatched({ createdAt: "2026-12-01T16:59:59Z" });
	assert.equal(
		decideNight({ profile: NIGHTLY.sync, self, runs: [self, justBefore] }).run,
		true,
		"one at 23:59:59 the evening before loaded another yesterday",
	);
	const afterwards = syncDispatched({
		createdAt: "2026-12-01T21:54:10Z",
		status: "queued",
	});
	assert.equal(
		decideNight({ profile: NIGHTLY.sync, self, runs: [afterwards, self] }).run,
		false,
		"a nightly dispatched while the fallback waited is the night's run",
	);
});

test("only a nightly-shaped dispatch counts: a manual window, a dry run (named Sync) or another workflow's title does not", () => {
	const self = syncFallback();
	for (const title of [
		"Sync",
		"Sync nightly (GitHub schedule)",
		NIGHTLY.regression.title,
		"sync nightly (dispatched)",
	]) {
		const other = syncDispatched({ title });
		assert.equal(
			decideNight({ profile: NIGHTLY.sync, self, runs: [self, other] }).run,
			true,
			title,
		);
	}
});

test("the Regression gate counts only main; the Sync gate counts any branch, since every Sync loads the same POS data", () => {
	const regressionSelf = run({
		workflow: "regression.yml",
		event: "schedule",
		title: "Regression nightly (GitHub schedule)",
		createdAt: REGRESSION_FALLBACK,
	});
	const onBranch = run({
		workflow: "regression.yml",
		event: "workflow_dispatch",
		title: NIGHTLY.regression.title,
		createdAt: REGRESSION_DISPATCH,
		branch: "feature-x",
	});
	const onMain = { ...onBranch, id: nextId++, head_branch: "main" };
	assert.equal(
		decideNight({
			profile: NIGHTLY.regression,
			self: regressionSelf,
			runs: [regressionSelf, onBranch],
		}).run,
		true,
	);
	assert.equal(
		decideNight({
			profile: NIGHTLY.regression,
			self: regressionSelf,
			runs: [regressionSelf, onMain],
		}).run,
		false,
	);
	const syncOnBranch = syncDispatched({ branch: "feature-x" });
	const self = syncFallback();
	assert.equal(
		decideNight({ profile: NIGHTLY.sync, self, runs: [self, syncOnBranch] })
			.run,
		false,
	);
});

test("a scheduled run created before the night's dispatch time is the previous night's, held back: it skips", () => {
	const late = syncFallback({ createdAt: "2026-12-01T20:22:59Z" }); // 03:22
	const decision = decideNight({
		profile: NIGHTLY.sync,
		self: late,
		runs: [late],
	});
	assert.equal(decision.run, false);
	assert.match(decision.reason, /before the night's dispatch at 03:23/);
	const onTime = syncFallback({ createdAt: "2026-12-01T20:23:00Z" }); // 03:23
	assert.equal(
		decideNight({ profile: NIGHTLY.sync, self: onTime, runs: [onTime] }).run,
		true,
	);
	const regressionLate = run({
		workflow: "regression.yml",
		event: "schedule",
		createdAt: "2026-12-01T19:39:59Z",
	});
	assert.equal(
		decideNight({ profile: NIGHTLY.regression, self: regressionLate, runs: [] })
			.run,
		false,
	);
});

test("when GitHub starts the schedule twice in a night the earlier one runs and the later one skips", () => {
	const first = syncFallback();
	const second = syncFallback({ createdAt: "2026-12-01T22:10:00Z" });
	assert.equal(
		decideNight({ profile: NIGHTLY.sync, self: first, runs: [second, first] })
			.run,
		true,
	);
	const later = decideNight({
		profile: NIGHTLY.sync,
		self: second,
		runs: [second, first],
	});
	assert.equal(later.run, false);
	assert.equal(later.found, first.id);
	const heldBack = syncFallback({ createdAt: "2026-12-01T17:30:00Z" }); // 00:30, the previous night's, skipped itself
	assert.equal(
		decideNight({ profile: NIGHTLY.sync, self: first, runs: [first, heldBack] })
			.run,
		true,
		"a held-back run of the previous night does not take this night's place",
	);
});

test("two scheduled runs created in the same second: the lower run id runs, the higher skips, whatever the list order", () => {
	const lower = syncFallback({ id: 100 });
	const higher = syncFallback({ id: 101 });
	assert.equal(lower.created_at, higher.created_at);
	for (const runs of [
		[higher, lower],
		[lower, higher],
	]) {
		assert.equal(
			decideNight({ profile: NIGHTLY.sync, self: lower, runs }).run,
			true,
		);
		const second = decideNight({ profile: NIGHTLY.sync, self: higher, runs });
		assert.equal(second.run, false);
		assert.equal(second.found, lower.id);
	}
	const regressionRun = (id) =>
		run({
			workflow: "regression.yml",
			event: "schedule",
			title: "Regression nightly (GitHub schedule)",
			createdAt: REGRESSION_FALLBACK,
			id,
		});
	const [first, twin] = [regressionRun(200), regressionRun(201)];
	assert.deepEqual(
		[first, twin].map(
			(self) =>
				decideNight({
					profile: NIGHTLY.regression,
					self,
					runs: [twin, first],
				}).run,
		),
		[true, false],
		"the Regression gate breaks the tie the same way",
	);
});

test("the gate reads the run and its workflow's runs with GET only and reports the decision", async () => {
	const self = syncFallback({ id: 9001 });
	const dispatched = syncDispatched({ id: 9000 });
	const asked = [];
	const get = async (url) => {
		asked.push(url);
		if (url.endsWith("/actions/runs/9001")) return self;
		if (url.includes("/actions/workflows/sync.yml/runs")) {
			return { total_count: 2, workflow_runs: [self, dispatched] };
		}
		throw new Error(`unexpected ${url}`);
	};
	const written = [];
	const decision = await gate({
		name: "sync",
		env: { GITHUB_REPOSITORY: REPOSITORY, GITHUB_RUN_ID: "9001" },
		get,
		write: (value) => written.push(value),
	});
	assert.equal(decision.run, false);
	assert.deepEqual(written, [decision]);
	assert.deepEqual(asked, [
		`https://api.github.com/repos/${REPOSITORY}/actions/runs/9001`,
		`https://api.github.com/repos/${REPOSITORY}/actions/workflows/sync.yml/runs?per_page=100&page=1`,
	]);
});

test("the gate refuses an unknown workflow and a missing run id before any call", async () => {
	const get = async () => {
		throw new Error("no call expected");
	};
	await assert.rejects(
		gate({
			name: "deploy",
			env: { GITHUB_REPOSITORY: REPOSITORY, GITHUB_RUN_ID: "1" },
			get,
		}),
		/unknown workflow "deploy"/,
	);
	await assert.rejects(
		gate({
			name: "__proto__",
			env: { GITHUB_REPOSITORY: REPOSITORY, GITHUB_RUN_ID: "1" },
			get,
		}),
		/unknown workflow/,
	);
	await assert.rejects(
		gate({
			name: "sync",
			env: { GITHUB_REPOSITORY: REPOSITORY, GITHUB_RUN_ID: "1/../../x" },
			get,
		}),
		/GITHUB_RUN_ID must be set/,
	);
	await assert.rejects(
		gate({ name: "sync", env: {}, get }),
		/GITHUB_REPOSITORY/,
	);
});

test("runs are paged while a full page still reaches into the night, at most five pages", async () => {
	const self = syncFallback();
	const tonight = (count) =>
		Array.from({ length: count }, () => syncDispatched({ title: "Sync" }));
	const pages = [];
	const get = async (url) => {
		pages.push(Number(new URL(url).searchParams.get("page")));
		return { workflow_runs: tonight(100) };
	};
	await readRuns({
		api: "https://api.github.com",
		repository: REPOSITORY,
		profile: NIGHTLY.sync,
		self,
		get,
	});
	assert.deepEqual(pages, [1, 2, 3, 4, 5]);
	pages.length = 0;
	const older = Array.from({ length: 100 }, () =>
		syncDispatched({ title: "Sync", createdAt: "2026-11-29T01:00:00Z" }),
	);
	await readRuns({
		api: "https://api.github.com",
		repository: REPOSITORY,
		profile: NIGHTLY.sync,
		self,
		get: async (url) => {
			pages.push(Number(new URL(url).searchParams.get("page")));
			return { workflow_runs: older };
		},
	});
	assert.deepEqual(
		pages,
		[1],
		"a page ending before the night is the last one read",
	);
	pages.length = 0;
	await readRuns({
		api: "https://api.github.com",
		repository: REPOSITORY,
		profile: NIGHTLY.sync,
		self,
		get: async (url) => {
			pages.push(Number(new URL(url).searchParams.get("page")));
			return { workflow_runs: tonight(99) };
		},
	});
	assert.deepEqual(pages, [1], "a short page is the last one");
});

test("the GitHub getter sends the token only as a bearer header and never puts it in an error", async () => {
	const token = "test-token-not-real";
	const seen = [];
	const fake = async (url, init) => {
		seen.push({ url, init });
		return {
			ok: false,
			status: 401,
			json: async () => ({ message: "Bad credentials" }),
		};
	};
	const get = githubGetter(token, fake);
	await assert.rejects(
		get(`https://api.github.com/repos/${REPOSITORY}/actions/runs/1?x=${token}`),
		(error) => {
			assert.match(
				error.message,
				/GitHub answered 401 for \/repos\/example-owner\/example-repo\/actions\/runs\/1$/,
			);
			assert.equal(error.message.includes(token), false);
			return true;
		},
	);
	assert.equal(seen[0].init.headers.Authorization, `Bearer ${token}`);
	assert.equal(seen[0].init.headers["X-GitHub-Api-Version"], "2022-11-28");
	assert.equal(seen[0].init.method, undefined, "a GET");
	assert.equal(seen[0].init.body, undefined);
});

test("the command fails without a token, a run id or a known workflow, and never prints the token", () => {
	const env = {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		GITHUB_API_URL: "http://127.0.0.1:9",
	};
	const noToken = spawnSync(process.execPath, [SCRIPT, "sync"], {
		env,
		encoding: "utf8",
	});
	assert.equal(noToken.status, 1);
	assert.match(noToken.stderr, /GITHUB_TOKEN must be set/);
	const withToken = { ...env, GITHUB_TOKEN: "test-token-not-real" };
	const unknown = spawnSync(process.execPath, [SCRIPT, "deploy"], {
		env: withToken,
		encoding: "utf8",
	});
	assert.equal(unknown.status, 1);
	assert.match(unknown.stderr, /unknown workflow "deploy"/);
	const noRun = spawnSync(process.execPath, [SCRIPT, "sync"], {
		env: { ...withToken, GITHUB_REPOSITORY: REPOSITORY },
		encoding: "utf8",
	});
	assert.equal(noRun.status, 1);
	assert.match(noRun.stderr, /GITHUB_RUN_ID must be set/);
	for (const result of [noToken, unknown, noRun]) {
		assert.equal(
			`${result.stdout}${result.stderr}`.includes("test-token-not-real"),
			false,
		);
	}
});

test("the workflows, the migration and the gate agree on the run-names, the gate job and the times", () => {
	const read = (path) =>
		readFileSync(`${ROOT}${path}`, "utf8").replace(/\r\n/g, "\n");
	const migration = read(
		"supabase/migrations/20261201600000_github_dispatcher.sql",
	);
	const utcToVietnam = (cron) => {
		const [minute, hour] = cron.split(" ").map(Number);
		const total = (hour * 60 + minute + 7 * 60) % (24 * 60);
		return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
	};
	for (const [name, profile] of Object.entries(NIGHTLY)) {
		const workflow = read(`.github/workflows/${profile.workflow}`);
		const runName = workflow
			.split("\n")
			.find((line) => line.startsWith("run-name:"));
		assert.ok(
			runName?.includes(`'${profile.title}'`),
			`${profile.workflow} names its dispatched night "${profile.title}"`,
		);
		assert.ok(
			workflow.includes(`run: node scripts/nightly-already-ran.mjs ${name}\n`),
			`${profile.workflow} gates its schedule with this script`,
		);
		assert.match(
			workflow,
			/permissions:\n\s+actions: read\n\s+contents: read\n/,
			`${profile.workflow}'s gate reads Actions only`,
		);
		assert.match(
			workflow,
			/if: github\.event_name == 'schedule'\n/,
			`${profile.workflow} gates only scheduled runs`,
		);
		const job = migration.match(
			new RegExp(
				`\\('${name}'(?:::text)?, '${profile.workflow.replace(".", "\\.")}'(?:::text)?, '([^']+)'(?:::jsonb)?, 'github-dispatch-${name}'(?:::text)?, '([^']+)'`,
			),
		);
		assert.ok(job, `the migration dispatches ${name}`);
		assert.equal(
			utcToVietnam(job[2]),
			profile.slot,
			`the database dispatches ${name} at ${profile.slot} in Vietnam`,
		);
		// The Sync has no schedule since 2026-12-30 (the owner's rule); scripts/system-workflows.test.mjs keeps it so.
		if (name === "sync") continue;
		const fallback = workflow.match(
			/^ {4}- cron: "(\d+) (\d+) \* \* \*"(\n\s+timezone: "Asia\/Ho_Chi_Minh")?/m,
		);
		assert.ok(fallback, `${profile.workflow} keeps a daily schedule`);
		const fallbackVietnam = fallback[3]
			? Number(fallback[2]) * 60 + Number(fallback[1])
			: (Number(fallback[2]) * 60 + Number(fallback[1]) + 7 * 60) % (24 * 60);
		const [slotHour, slotMinute] = profile.slot.split(":").map(Number);
		assert.ok(
			fallbackVietnam >= slotHour * 60 + slotMinute + 60,
			`${profile.workflow}'s fallback is at least an hour after the dispatch`,
		);
	}
	assert.match(migration, /'\{"kind": "nightly"\}'/);
	assert.match(migration, /'\{"pack": "regression"\}'/);
});

/** A GitHub Actions expression as a workflow writes it: a dollar sign and the inner text in double braces. */
const expression = (inner) => `\${{ ${inner} }}`;

/** The jobs of a workflow as { id: the lines of its block }, read by indentation (two spaces a level, as written). */
function workflowJobs(text) {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const jobs = {};
	let current = null;
	for (const line of lines.slice(lines.indexOf("jobs:") + 1)) {
		if (/^\S/.test(line)) break;
		const head = line.match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
		if (head) {
			current = head[1];
			jobs[current] = [];
		} else if (current) {
			jobs[current].push(line);
		}
	}
	return jobs;
}

/** A job's own key (four spaces): its value as written, undefined when absent. */
function jobKey(block, key) {
	return block
		.find((line) => line.startsWith(`    ${key}:`))
		?.slice(`    ${key}:`.length)
		.trim();
}

/** A job's map (permissions, outputs) as { key: value as written }. */
function jobMap(block, key) {
	const at = block.indexOf(`    ${key}:`);
	if (at < 0) return undefined;
	const map = {};
	for (const line of block.slice(at + 1)) {
		const entry = line.match(/^ {6}([A-Za-z0-9_-]+): (.*)$/);
		if (!entry) break;
		map[entry[1]] = entry[2];
	}
	return map;
}

/** A job's steps, each as { key: value as written } of its own keys (the env map's entries under "env."). */
function jobSteps(block) {
	const steps = [];
	let map = null;
	let nested = null;
	for (const line of block.slice(block.indexOf("    steps:") + 1)) {
		const start = line.match(/^ {6}- ([A-Za-z0-9_-]+):\s*(.*)$/);
		const own = line.match(/^ {8}([A-Za-z0-9_-]+):\s*(.*)$/);
		const inner = line.match(/^ {10}([A-Za-z0-9_-]+): (.*)$/);
		if (start) {
			map = { [start[1]]: start[2] };
			nested = start[2] === "" ? start[1] : null;
			steps.push(map);
		} else if (own && map) {
			map[own[1]] = own[2];
			nested = own[2] === "" ? own[1] : null;
		} else if (inner && map && nested) {
			map[`${nested}.${inner[1]}`] = inner[2];
		} else if (/^ {0,4}\S/.test(line)) {
			break;
		}
	}
	return steps;
}

test("the workflows wire the gate exactly: only its decision lets a scheduled Sync or pack run (the Sync fails closed, the pack open)", () => {
	const gated = {
		// the Sync also waits for the plan job of the per-system matrix (repo split step 6), which reads only
		// config/systems.json, holds no secret and calls nothing; a failed plan stops the Sync
		sync: {
			job: "sync",
			jobs: ["plan", "tonight", "sync"],
			needs: "[tonight, plan]",
			if: expression(
				"!cancelled() && needs.plan.result == 'success' && (needs.tonight.result == 'skipped' || needs.tonight.outputs.run == 'true')",
			),
		},
		// the pack's last clause is the release check's switch (RELEASE_CHECK, scripts/release-check.test.mjs): it only
		// holds back pull requests, so the gate's decision alone still decides a scheduled run
		regression: {
			job: "pack",
			if: expression(
				"!cancelled() && (needs.tonight.result == 'skipped' || needs.tonight.outputs.run != 'false') && (github.event_name != 'pull_request' || vars.RELEASE_CHECK == 'github')",
			),
		},
	};
	for (const [name, profile] of Object.entries(NIGHTLY)) {
		const text = readFileSync(
			`${ROOT}.github/workflows/${profile.workflow}`,
			"utf8",
		);
		const jobs = workflowJobs(text);
		const { job, if: condition } = gated[name];
		assert.deepEqual(
			Object.keys(jobs),
			gated[name].jobs ?? ["tonight", job],
			`${profile.workflow} holds the gate and the one job it gates, nothing that runs ungated`,
		);
		const tonight = jobs.tonight;
		assert.equal(
			jobKey(tonight, "if"),
			"github.event_name == 'schedule'",
			`${profile.workflow}'s gate runs for scheduled runs only`,
		);
		assert.deepEqual(
			jobMap(tonight, "permissions"),
			{ actions: "read", contents: "read" },
			`${profile.workflow}'s gate reads Actions and the code, nothing more`,
		);
		assert.deepEqual(
			jobMap(tonight, "outputs"),
			{ run: expression("steps.decide.outputs.run") },
			`${profile.workflow}'s gate hands on the script's decision`,
		);
		const decide = jobSteps(tonight).filter((step) => step.id === "decide");
		assert.equal(decide.length, 1, `${profile.workflow} has one decide step`);
		assert.equal(decide[0].run, `node scripts/nightly-already-ran.mjs ${name}`);
		assert.equal(decide[0]["env.GITHUB_TOKEN"], expression("github.token"));
		assert.equal(
			jobKey(jobs[job], "needs"),
			gated[name].needs ?? "tonight",
			`${profile.workflow}'s ${job} job waits for the gate`,
		);
		assert.equal(
			jobKey(jobs[job], "if"),
			condition,
			`${profile.workflow}'s ${job} job runs exactly when the gate allows it`,
		);
	}
	const sync = readFileSync(
		`${ROOT}.github/workflows/sync.yml`,
		"utf8",
	).replace(/\r\n/g, "\n");
	assert.match(
		sync,
		/\nconcurrency:\n {2}group: sync\n {2}cancel-in-progress: false\n/,
		"every Sync run joins one queue, so a second scheduled run waits and then finds the first",
	);
});
