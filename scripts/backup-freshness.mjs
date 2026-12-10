#!/usr/bin/env node
// A week without a backup must not pass unseen (operations.md 2.1, 4.10). GitHub may start "Backup database" late or
// not at all, and a leg that skips for lack of configuration still ends green, so workflows-active.yml, which runs
// some hours after the backup's slot, asks GitHub what really happened:
//
//   node scripts/backup-freshness.mjs
//
// For each system of config/systems.json it looks for a "Backup database" run that started within 8 days and whose
// leg for that system finished the step "Push to the backup repository". A leg that skipped stored nothing and does
// not count. A system passes without a backup only while it is not configured at all: its newest leg skipped and no
// run in the listed history ever stored one. A system that stored backups and now skips fails at once. Everything
// else fails too (exit 1), and the failure listener reports the failed run. The 8 days leave room for a late start,
// so a week GitHub never started shows at the following week's check: the longest gap before an alert is two weeks.
// It reads GH_TOKEN (the workflow's own token, actions: read) and GH_REPO or GITHUB_REPOSITORY, calls the Actions
// API of this repository only, and prints system ids, run ids and ages, never the token.

import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseSystems, planMatrix } from "./system-plan.mjs";

export const WORKFLOW_FILE = "backup.yml";
/** The name of the step that stores a backup, as backup.yml carries it (scripts/backup-repo.test.mjs pins both). */
export const STORE_STEP = "Push to the backup repository";
export const MAX_AGE_DAYS = 8;
/** How many of the newest runs are read: a year of weekly runs with room for manual ones. */
export const MAX_RUNS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;
const LEG = /\((p[1-9][0-9]?)\)$/;

/**
 * What one job of a backup run did for its system: "stored" (the push step succeeded), "skipped" (the leg ended
 * green without pushing: backups are not configured there), "running", or "failed" (anything else). Null for a job
 * that is no system's leg, such as the plan job.
 */
export function legOf(job) {
	const system = LEG.exec(job?.name ?? "")?.[1];
	if (system === undefined) return null;
	const push = (job.steps ?? []).find((step) => step.name === STORE_STEP);
	if (push?.conclusion === "success") return { system, state: "stored" };
	if (job.status !== "completed") return { system, state: "running" };
	if (job.conclusion === "success") return { system, state: "skipped" };
	return { system, state: "failed" };
}

function days(milliseconds) {
	return Math.floor(milliseconds / DAY_MS);
}

/**
 * The verdict for every system. `runs` are the newest backup runs, each `{ id, startedAt: Date, legs: [legOf] }`.
 * A run counts as fresh when it started at most `maxAgeDays` before `now`.
 */
export function freshnessVerdict(
	systems,
	runs,
	now,
	maxAgeDays = MAX_AGE_DAYS,
) {
	const ordered = [...runs].sort(
		(left, right) => right.startedAt - left.startedAt,
	);
	const lines = [];
	let failed = false;
	for (const system of systems) {
		const legs = ordered
			.map((run) => ({
				run,
				age: now - run.startedAt,
				leg: run.legs.find((leg) => leg.system === system),
			}))
			.filter((entry) => entry.leg !== undefined);
		const stored = legs.filter((entry) => entry.leg.state === "stored");
		const fresh = stored.find((entry) => entry.age <= maxAgeDays * DAY_MS);
		const newest = legs.find((entry) => entry.age <= maxAgeDays * DAY_MS);
		const last =
			stored.length === 0
				? "it has never stored one"
				: `the last one was stored ${days(stored[0].age)} day(s) ago (run ${stored[0].run.id})`;
		// A system that stored backups and now skips lost its secrets: that is a failure the same week, while last
		// week's backup is still young enough to pass.
		if (newest?.leg.state === "skipped" && stored.length > 0) {
			lines.push(
				`${system}: FAILED: its newest leg skipped as not configured (run ${newest.run.id}), but ${last}: its backup secrets are gone`,
			);
			failed = true;
			continue;
		}
		if (fresh !== undefined) {
			lines.push(
				`${system}: a backup was stored ${days(fresh.age)} day(s) ago (run ${fresh.run.id})`,
			);
			continue;
		}
		if (newest === undefined) {
			lines.push(
				`${system}: FAILED: no "Backup database" run for this system started within ${maxAgeDays} days; ${last}`,
			);
			failed = true;
		} else if (newest.leg.state === "skipped") {
			lines.push(
				`${system}: backups are not configured (its leg skips, and ${last})`,
			);
		} else {
			lines.push(
				`${system}: FAILED: no backup was stored within ${maxAgeDays} days (run ${newest.run.id}: ${newest.leg.state}); ${last}`,
			);
			failed = true;
		}
	}
	return { lines, failed };
}

/** Reads the newest backup runs and their legs from the Actions API. Never puts the token in a message. */
export async function readRuns({
	repo,
	token,
	fetchImpl = fetch,
	maxRuns = MAX_RUNS,
}) {
	if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo ?? "")) {
		throw new Error("GH_REPO must be owner/name");
	}
	if (!token) throw new Error("GH_TOKEN is missing");
	const get = async (path) => {
		let response;
		try {
			response = await fetchImpl(
				`https://api.github.com/repos/${repo}${path}`,
				{
					headers: {
						accept: "application/vnd.github+json",
						authorization: `Bearer ${token}`,
						"x-github-api-version": "2022-11-28",
					},
				},
			);
		} catch {
			throw new Error("GitHub could not be reached");
		}
		if (!response.ok) {
			throw new Error(`GitHub answered HTTP ${response.status}`);
		}
		return response.json();
	};
	const list = await get(
		`/actions/workflows/${WORKFLOW_FILE}/runs?per_page=${maxRuns}`,
	);
	const runs = [];
	for (const run of (list?.workflow_runs ?? []).slice(0, maxRuns)) {
		const startedAt = new Date(run.run_started_at ?? run.created_at);
		if (Number.isNaN(startedAt.getTime())) continue;
		const jobs = await get(
			`/actions/runs/${run.id}/jobs?per_page=100&filter=latest`,
		);
		runs.push({
			id: run.id,
			startedAt,
			legs: (jobs?.jobs ?? []).map(legOf).filter((leg) => leg !== null),
		});
	}
	return runs;
}

async function main() {
	const env = process.env;
	const root = fileURLToPath(new URL("..", import.meta.url));
	const systems = planMatrix(
		parseSystems(readFileSync(`${root}/config/systems.json`, "utf8")),
		{ workflow: "backup" },
	).include.map((leg) => leg.id);
	const runs = await readRuns({
		repo: env.GH_REPO || env.GITHUB_REPOSITORY,
		token: env.GH_TOKEN,
	});
	const verdict = freshnessVerdict(systems, runs, new Date());
	for (const line of verdict.lines) {
		console.log(line);
		if (env.GITHUB_STEP_SUMMARY) {
			appendFileSync(env.GITHUB_STEP_SUMMARY, `Backup of ${line}\n\n`);
		}
	}
	if (verdict.failed) {
		console.log(
			"::error::A system has no backup from the last 8 days (docs/operations.md 4.10)",
		);
		process.exit(1);
	}
}

/** Whether this file is the program that was started, also when it was reached through a linked folder. */
function startedDirectly() {
	if (!process.argv[1]) return false;
	try {
		return (
			realpathSync(process.argv[1]) ===
			realpathSync(fileURLToPath(import.meta.url))
		);
	} catch {
		return false;
	}
}

if (startedDirectly()) {
	main().catch((error) => {
		console.error(`backup-freshness: could not be checked: ${error.message}`);
		process.exit(1);
	});
}
