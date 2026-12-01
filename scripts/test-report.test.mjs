// node --test scripts/test-report.test.mjs: which Regression runs the morning report counts as nights, and its exit
// code (docs/test-plan.md 13.5, ADR-082), over runs shaped as the Actions API answers them; no test reaches GitHub.
// Techniques: equivalence partitions of a run (dispatched full pack on main or on a branch, by-hand smoke, scheduled
// with the pack run, skipped by the gate or run after a failed gate, a scheduled run from before the gate existed, a
// fallback cancelled while it waited or in its gate, a pack cancelled after it started, a run with no job yet);
// a decision table of the exit code (no night, the latest failed, cancelled, older than 36 hours, CI failed or still
// running); boundary values of the 36 hours; and the pack summary read from a job log.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	exitCodeFor,
	isDispatchedNight,
	PACK_JOB,
	packSummary,
	selectNights,
} from "./test-report.mjs";

let nextId = 8_000_000_000;

function run({
	event,
	title,
	branch = "main",
	createdAt = "2026-12-01T19:40:05Z",
	status = "completed",
	conclusion = "success",
}) {
	const id = nextId++;
	return {
		id,
		name: "Regression",
		display_title: title,
		event,
		head_branch: branch,
		head_sha: "0123456789abcdef0123456789abcdef01234567",
		status,
		conclusion: status === "completed" ? conclusion : null,
		created_at: createdAt,
		updated_at: createdAt,
		html_url: `https://github.com/example-owner/example-repo/actions/runs/${id}`,
	};
}

const dispatched = (overrides = {}) =>
	run({
		event: "workflow_dispatch",
		title: "Regression nightly (dispatched)",
		...overrides,
	});
const scheduled = (overrides = {}) =>
	run({
		event: "schedule",
		title: "Regression nightly (GitHub schedule)",
		createdAt: "2026-12-01T21:40:30Z",
		...overrides,
	});

function jobsBook(entries) {
	const asked = [];
	const jobsOf = async (target) => {
		asked.push(target.id);
		return entries.get(target.id) ?? [];
	};
	return { jobsOf, asked };
}

test("a dispatched full pack on main is a night; on another branch, a smoke run or an older by-hand run is not", () => {
	assert.equal(isDispatchedNight(dispatched()), true);
	assert.equal(isDispatchedNight(dispatched({ branch: "feature-x" })), false);
	assert.equal(
		isDispatchedNight(run({ event: "workflow_dispatch", title: "Regression" })),
		false,
	);
	assert.equal(isDispatchedNight(scheduled()), false);
	assert.equal(isDispatchedNight(dispatched({ event: "push" })), false);
});

test("the nights are the dispatched runs and the scheduled runs whose pack ran, newest first", async () => {
	const skippedFallback = scheduled({ createdAt: "2026-12-01T21:40:30Z" });
	const tonight = dispatched({ createdAt: "2026-12-01T19:40:05Z" });
	const smoke = run({
		event: "workflow_dispatch",
		title: "Regression",
		createdAt: "2026-12-01T09:00:00Z",
	});
	const branchPack = dispatched({
		branch: "feature-x",
		createdAt: "2026-12-01T08:00:00Z",
	});
	const lastNightsFallback = scheduled({
		createdAt: "2026-11-30T21:40:30Z",
		conclusion: "failure",
	});
	const gateFailed = scheduled({
		createdAt: "2026-11-29T21:40:30Z",
		conclusion: "failure",
	});
	const beforeTheGate = run({
		event: "schedule",
		title: "Regression",
		createdAt: "2026-11-28T19:40:00Z",
	});
	const runs = [
		skippedFallback,
		tonight,
		smoke,
		branchPack,
		lastNightsFallback,
		gateFailed,
		beforeTheGate,
	];
	const { jobsOf, asked } = jobsBook(
		new Map([
			[
				skippedFallback.id,
				[
					{
						name: "Skip the fallback when tonight's run exists",
						conclusion: "success",
					},
					{ name: PACK_JOB, conclusion: "skipped" },
				],
			],
			[
				lastNightsFallback.id,
				[
					{
						name: "Skip the fallback when tonight's run exists",
						conclusion: "success",
					},
					{ name: PACK_JOB, conclusion: "failure" },
				],
			],
			[
				gateFailed.id,
				[
					{
						name: "Skip the fallback when tonight's run exists",
						conclusion: "failure",
					},
					{ name: PACK_JOB, conclusion: "success" },
				],
			],
			[beforeTheGate.id, [{ name: PACK_JOB, conclusion: "success" }]],
		]),
	);
	const nights = await selectNights(runs, jobsOf, 7);
	assert.deepEqual(
		nights.map((night) => night.id),
		[tonight.id, lastNightsFallback.id, gateFailed.id, beforeTheGate.id],
	);
	assert.deepEqual(
		asked,
		[
			skippedFallback.id,
			lastNightsFallback.id,
			gateFailed.id,
			beforeTheGate.id,
		],
		"jobs are read for scheduled runs only",
	);
});

test("the selection stops at the number of nights asked for", async () => {
	const runs = [dispatched(), dispatched(), dispatched(), scheduled()];
	const { jobsOf, asked } = jobsBook(new Map());
	const nights = await selectNights(runs, jobsOf, 2);
	assert.equal(nights.length, 2);
	assert.deepEqual(asked, [], "no job is read once enough nights are found");
});

test("a scheduled run still in progress, before its pack job exists, is listed as a night", async () => {
	const running = scheduled({ status: "in_progress" });
	const { jobsOf } = jobsBook(
		new Map([
			[
				running.id,
				[
					{
						name: "Skip the fallback when tonight's run exists",
						conclusion: null,
					},
				],
			],
		]),
	);
	assert.deepEqual(
		(await selectNights([running], jobsOf, 7)).map((night) => night.id),
		[running.id],
	);
});

test("a fallback GitHub cancelled before any job started is no night, so a passing dispatched night stays the latest", async () => {
	const tonight = dispatched({ createdAt: "2026-12-01T19:40:05Z" });
	const cancelledWaiting = scheduled({ conclusion: "cancelled" });
	const cancelledInGate = scheduled({ conclusion: "cancelled" });
	const packCancelled = scheduled({
		createdAt: "2026-11-30T21:40:30Z",
		conclusion: "cancelled",
	});
	const runningNoJobs = scheduled({ status: "in_progress" });
	const gate = {
		name: "Skip the fallback when tonight's run exists",
		conclusion: "cancelled",
	};
	const { jobsOf } = jobsBook(
		new Map([
			[cancelledWaiting.id, []],
			[cancelledInGate.id, [gate]],
			[
				packCancelled.id,
				[
					{ ...gate, conclusion: "success" },
					{ name: PACK_JOB, conclusion: "cancelled" },
				],
			],
			[runningNoJobs.id, []],
		]),
	);
	const nights = await selectNights(
		[cancelledWaiting, cancelledInGate, tonight, packCancelled],
		jobsOf,
		7,
	);
	assert.deepEqual(
		nights.map((night) => night.id),
		[tonight.id, packCancelled.id],
		"cancelled while waiting or in the gate: not a night; a pack that started and was cancelled: a night",
	);
	const latest = nights.find((night) => night.status === "completed");
	assert.equal(latest.id, tonight.id);
	assert.equal(
		exitCodeFor({
			latest,
			ci: { conclusion: "success" },
			now: Date.parse("2026-12-02T03:00:00Z"),
		}),
		0,
	);
	assert.deepEqual(
		(await selectNights([runningNoJobs], jobsOf, 7)).map((night) => night.id),
		[runningNoJobs.id],
		"a scheduled run still in progress with no job yet is listed",
	);
});

test("the exit code: 0 only when the latest night passed within 36 hours and CI on main did not fail", () => {
	const now = Date.parse("2026-12-02T03:00:00Z");
	const fresh = dispatched({ createdAt: "2026-12-01T19:40:05Z" });
	const cases = [
		[{ latest: undefined, ci: undefined }, 1, "no completed night"],
		[{ latest: fresh, ci: { conclusion: "success" } }, 0, "green"],
		[{ latest: fresh, ci: undefined }, 0, "no CI run yet"],
		[
			{ latest: fresh, ci: { conclusion: null, status: "in_progress" } },
			0,
			"CI still running",
		],
		[
			{
				latest: { ...fresh, conclusion: "failure" },
				ci: { conclusion: "success" },
			},
			1,
			"the latest night failed",
		],
		[
			{
				latest: { ...fresh, conclusion: "cancelled" },
				ci: { conclusion: "success" },
			},
			1,
			"the latest night was cancelled",
		],
		[{ latest: fresh, ci: { conclusion: "failure" } }, 1, "CI on main failed"],
		[
			{ latest: fresh, ci: { conclusion: "cancelled" } },
			1,
			"CI on main was cancelled",
		],
	];
	for (const [input, expected, label] of cases) {
		assert.equal(exitCodeFor({ ...input, now }), expected, label);
	}
});

test("the 36 hours: exactly 36 hours old is still fresh, a millisecond more is stale", () => {
	const created = "2026-12-01T19:40:00Z";
	const latest = dispatched({ createdAt: created });
	const at36 = Date.parse(created) + 36 * 3_600_000;
	assert.equal(exitCodeFor({ latest, ci: undefined, now: at36 }), 0);
	assert.equal(exitCodeFor({ latest, ci: undefined, now: at36 + 1 }), 1);
});

test("the pack summary is read from a job log, failed and skipped steps listed", () => {
	const log = [
		"2026-12-01T21:00:00.0000000Z regression pack summary (regression, 3 steps)",
		"2026-12-01T21:00:00.0000000Z 1 | lint | pass | 12 s |",
		"2026-12-01T21:00:00.0000000Z 2 | pgtap | fail | 9 min | 352 failed",
		"2026-12-01T21:00:00.0000000Z 3 | e2e-web-live | skip | 0 s | no stack",
		"2026-12-01T21:00:00.0000000Z 1 passed, 1 failed, 1 skipped",
	].join("\n");
	const summary = packSummary(log);
	assert.equal(summary.counts, "1 passed, 1 failed, 1 skipped");
	assert.deepEqual(
		summary.rows.map((row) => [row.id, row.result]),
		[
			["lint", "pass"],
			["pgtap", "fail"],
			["e2e-web-live", "skip"],
		],
	);
	assert.equal(packSummary("no summary here"), null);
});
