#!/usr/bin/env node
// The fallback gate of the nightly workflows (ADR-082). The database dispatches the nightly Sync and Regression pack
// through GitHub's workflow-dispatch API; the GitHub schedules stay only as a fallback, later in the night. This
// script, the first job of a scheduled run, decides whether that fallback runs: it skips when the same night's run
// already exists, so the POS is never pulled twice in one night, and runs when the dispatcher did not start the night.
//
//   node scripts/nightly-already-ran.mjs sync         in sync.yml's gate job (event schedule)
//   node scripts/nightly-already-ran.mjs regression   in regression.yml's gate job
//
// It reads GITHUB_REPOSITORY, GITHUB_RUN_ID and GITHUB_TOKEN (the job's own token, actions: read) from the Actions
// environment, calls only GET endpoints of the Actions API, never prints the token, writes run=true or run=false to
// GITHUB_OUTPUT with the reason in the step summary, and exits 1 when it cannot decide (the workflow then fails
// closed for the Sync and open for the Regression pack).

import { appendFileSync } from "node:fs";

export const TIME_ZONE = "Asia/Ho_Chi_Minh";

/**
 * What a night of each workflow looks like. `title` is the run-name a dispatched nightly run carries (set by the
 * workflow from its inputs); `slot` is the database's dispatch time in Asia/Ho_Chi_Minh; `branch` limits the runs that
 * count to one branch (the Regression pack tests main; any Sync run loads the same POS data, whatever its branch).
 */
export const NIGHTLY = {
	sync: {
		workflow: "sync.yml",
		title: "Sync nightly (dispatched)",
		slot: "03:23",
		branch: null,
	},
	regression: {
		workflow: "regression.yml",
		title: "Regression nightly (dispatched)",
		slot: "02:40",
		branch: "main",
	},
};

const LOCAL = new Intl.DateTimeFormat("en-CA", {
	timeZone: TIME_ZONE,
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

/** The calendar date and the minute of the day of an instant in Asia/Ho_Chi_Minh. */
export function localParts(iso) {
	const parts = Object.fromEntries(
		LOCAL.formatToParts(new Date(iso)).map((part) => [part.type, part.value]),
	);
	return {
		date: `${parts.year}-${parts.month}-${parts.day}`,
		minutes: Number(parts.hour) * 60 + Number(parts.minute),
		time: `${parts.hour}:${parts.minute}`,
	};
}

function slotMinutes(slot) {
	const [hours, minutes] = slot.split(":").map(Number);
	return hours * 60 + minutes;
}

/**
 * Whether a scheduled fallback run should run. `self` is the current run and `runs` the workflow's recent runs, both
 * as the Actions API answers them. The night of a run is its calendar date in Asia/Ho_Chi_Minh, the date sync.yml's
 * "yesterday" is computed from:
 * - a run that is not scheduled (dispatched, by hand) is never gated;
 * - a scheduled run created before the night's dispatch time is a run of the previous night held back by GitHub: it
 *   skips, since the dispatch, or the next fallback, loads the same window (the nightly Sync takes 14 days);
 * - it skips when a dispatched nightly run (by its run-name) was created the same night, before or after it, or when an
 *   earlier scheduled run of the same night, created after the dispatch time, exists (GitHub started the schedule
 *   twice; earlier by created_at, and by the lower run id within the same second);
 * - otherwise it runs: the dispatcher is off or failed, and the night must not be lost.
 */
export function decideNight({ profile, self, runs }) {
	if (self.event !== "schedule") {
		return {
			run: true,
			reason: `a ${self.event} run is never gated; only the scheduled fallback is`,
		};
	}
	const own = localParts(self.created_at);
	const slot = slotMinutes(profile.slot);
	if (own.minutes < slot) {
		return {
			run: false,
			reason: `this scheduled run was created at ${own.time} ${TIME_ZONE}, before the night's dispatch at ${profile.slot}: it is the previous night's fallback held back by GitHub, and tonight's run covers its window`,
		};
	}
	const ownTime = Date.parse(self.created_at);
	const sameNight = runs.filter(
		(run) =>
			run.id !== self.id &&
			localParts(run.created_at).date === own.date &&
			(profile.branch === null || run.head_branch === profile.branch),
	);
	const dispatched = sameNight.find(
		(run) =>
			run.event === "workflow_dispatch" && run.display_title === profile.title,
	);
	if (dispatched) {
		return {
			run: false,
			reason: `tonight's ${profile.workflow} run was dispatched at ${localParts(dispatched.created_at).time} ${TIME_ZONE} (run ${dispatched.id}, ${dispatched.status}${dispatched.conclusion ? `, ${dispatched.conclusion}` : ""}): the fallback is not needed`,
			found: dispatched.id,
		};
	}
	// created_at has whole seconds only: of two runs GitHub created in the same second, the one with the lower run id is
	// the earlier, so exactly one of them runs.
	const earlierSchedule = sameNight.find(
		(run) =>
			run.event === "schedule" &&
			(Date.parse(run.created_at) < ownTime ||
				(Date.parse(run.created_at) === ownTime && run.id < self.id)) &&
			localParts(run.created_at).minutes >= slot,
	);
	if (earlierSchedule) {
		return {
			run: false,
			reason: `GitHub already started this night's schedule (run ${earlierSchedule.id}): one fallback a night`,
			found: earlierSchedule.id,
		};
	}
	return {
		run: true,
		reason: `no ${profile.workflow} run was dispatched this night (${own.date} in ${TIME_ZONE}): the fallback runs it`,
	};
}

/** The runs to compare with: newest first, paged until a page ends before the night or 5 pages were read. */
export async function readRuns({ api, repository, profile, self, get }) {
	const nightStart = localParts(self.created_at).date;
	const runs = [];
	for (let page = 1; page <= 5; page += 1) {
		const answer = await get(
			`${api}/repos/${repository}/actions/workflows/${profile.workflow}/runs?per_page=100&page=${page}`,
		);
		const batch = answer.workflow_runs ?? [];
		runs.push(...batch);
		const oldest = batch.at(-1);
		if (
			batch.length < 100 ||
			!oldest ||
			localParts(oldest.created_at).date < nightStart
		) {
			break;
		}
	}
	return runs;
}

export function githubGetter(token, fetchImpl = fetch) {
	return async (url) => {
		const response = await fetchImpl(url, {
			headers: {
				Accept: "application/vnd.github+json",
				Authorization: `Bearer ${token}`,
				"X-GitHub-Api-Version": "2022-11-28",
				"User-Agent": "nightly-fallback-gate",
			},
		});
		if (!response.ok) {
			throw new Error(
				`GitHub answered ${response.status} for ${new URL(url).pathname}`,
			);
		}
		return response.json();
	};
}

/** The whole gate: read the run and its workflow's runs, decide, and report. Returns the decision. */
export async function gate({ name, env, get, write = () => {} }) {
	const profile = Object.hasOwn(NIGHTLY, name ?? "") ? NIGHTLY[name] : null;
	if (!profile) {
		throw new Error(
			`unknown workflow "${name}"; use ${Object.keys(NIGHTLY).join(" or ")}`,
		);
	}
	const repository = env.GITHUB_REPOSITORY;
	const runId = env.GITHUB_RUN_ID;
	if (!repository || !/^\d+$/.test(runId ?? "")) {
		throw new Error("GITHUB_REPOSITORY and GITHUB_RUN_ID must be set");
	}
	const api = env.GITHUB_API_URL || "https://api.github.com";
	const self = await get(`${api}/repos/${repository}/actions/runs/${runId}`);
	const runs = await readRuns({ api, repository, profile, self, get });
	const decision = decideNight({ profile, self, runs });
	write(decision);
	return decision;
}

async function main() {
	const name = process.argv[2];
	const token = process.env.GITHUB_TOKEN;
	if (!token) throw new Error("GITHUB_TOKEN must be set");
	const decision = await gate({
		name,
		env: process.env,
		get: githubGetter(token),
		write: ({ run, reason }) => {
			if (process.env.GITHUB_OUTPUT) {
				appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
			}
			if (process.env.GITHUB_STEP_SUMMARY) {
				appendFileSync(
					process.env.GITHUB_STEP_SUMMARY,
					`${run ? "Runs" : "Skipped"}: ${reason}\n`,
				);
			}
		},
	});
	process.stdout.write(
		`${decision.run ? "run" : "skip"}: ${decision.reason}\n`,
	);
}

if (process.argv[1]?.endsWith("nightly-already-ran.mjs")) {
	main().catch((error) => {
		process.stderr.write(
			`nightly-already-ran: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exit(1);
	});
}
