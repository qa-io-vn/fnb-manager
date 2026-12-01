#!/usr/bin/env node
// The daily test report (docs/test-plan.md "Daily testing"): reads the last nights of the Regression pack and the
// latest CI run on main from GitHub, read-only, and prints what passed, what failed and when it last ran.
//   node scripts/test-report.mjs            the latest night in detail and the last 7 nights in one line each
//   node scripts/test-report.mjs --days 14  more nights in the trend
// The token comes from GITHUB_TOKEN or the local git credential helper; it is never printed. The exit code is 1 when
// the latest night failed or no night ran in the last 36 hours (GitHub's scheduler sometimes skips a night), 0 otherwise.

import { spawnSync } from "node:child_process";

const REPOSITORY = process.env.GITHUB_REPOSITORY ?? "qa-io-vn/fnb-manager";
const API = `https://api.github.com/repos/${REPOSITORY}`;
const STALE_HOURS = 36;

function token() {
	if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
	const answer = spawnSync("git", ["credential", "fill"], {
		input: "protocol=https\nhost=github.com\n\n",
		encoding: "utf8",
	});
	const line = (answer.stdout ?? "")
		.split(/\r?\n/)
		.find((entry) => entry.startsWith("password="));
	return line ? line.slice("password=".length) : null;
}

async function get(path, auth, as = "json") {
	const response = await fetch(
		path.startsWith("http") ? path : `${API}${path}`,
		{
			headers: {
				Accept: "application/vnd.github+json",
				...(auth ? { Authorization: `Bearer ${auth}` } : {}),
			},
			redirect: "follow",
		},
	);
	if (!response.ok)
		throw new Error(
			`GitHub answered ${response.status} for ${path.replace(API, "")}`,
		);
	return as === "text" ? response.text() : response.json();
}

/** The pack's own summary from the job log: the table after "pack summary" and the counts line. */
export function packSummary(log) {
	const lines = log.split(/\r?\n/).map((line) => line.replace(/^\S+Z\s/, ""));
	const start = lines.findIndex((line) => / pack summary \(/.test(line));
	if (start < 0) return null;
	const end = lines.findIndex(
		(line, index) =>
			index > start && /passed, \d+ failed, \d+ skipped/.test(line),
	);
	const block = lines.slice(start, end < 0 ? start + 80 : end + 1);
	const rows = block
		.filter((line) => /^\d+\s+\|/.test(line))
		.map((line) => line.split("|").map((part) => part.trim()))
		.map(([index, id, result, duration, note]) => ({
			index,
			id,
			result,
			duration,
			note,
		}));
	return { title: block[0], counts: end < 0 ? null : lines[end], rows };
}

function age(iso) {
	const hours = (Date.now() - new Date(iso).getTime()) / 3_600_000;
	return hours < 48
		? `${Math.round(hours)} h ago`
		: `${Math.round(hours / 24)} days ago`;
}

async function main() {
	const daysAt = process.argv.indexOf("--days");
	const days =
		daysAt > 0
			? Math.max(1, Math.min(30, Number(process.argv[daysAt + 1]) || 7))
			: 7;
	const auth = token();
	const workflows = await get("/actions/workflows?per_page=100", auth);
	const regression = workflows.workflows.find((entry) =>
		entry.path.endsWith("/regression.yml"),
	);
	const ci = workflows.workflows.find((entry) =>
		entry.path.endsWith("/ci.yml"),
	);
	// a night is a run on main; the pack's runs on a pull request (the release check) test the branch, not main
	const nights = (
		await get(
			`/actions/workflows/${regression.id}/runs?branch=main&per_page=${days}`,
			auth,
		)
	).workflow_runs.filter((run) => run.event !== "pull_request");
	const out = [];
	out.push(
		`Daily test report for ${REPOSITORY} (${new Date().toISOString().slice(0, 16)}Z)`,
		"",
	);
	out.push(`Nightly Regression pack, last ${nights.length} runs:`);
	for (const run of nights) {
		out.push(
			`  ${run.created_at.slice(0, 16)}Z  ${(run.conclusion ?? run.status).padEnd(10)} ${run.event.padEnd(17)} commit ${run.head_sha.slice(0, 7)}  ${run.html_url}`,
		);
	}
	let exitCode = 0;
	const latest = nights.find((run) => run.status === "completed");
	if (!latest) {
		out.push("", "No completed night yet.");
		exitCode = 1;
	} else {
		out.push(
			"",
			`Latest completed night: ${latest.conclusion} (${age(latest.updated_at)}), ${latest.html_url}`,
		);
		if (
			Date.now() - new Date(latest.created_at).getTime() >
			STALE_HOURS * 3_600_000
		) {
			out.push(
				`  STALE: no night has completed in the last ${STALE_HOURS} hours; start Regression by hand (Actions → Regression → Run workflow).`,
			);
			exitCode = 1;
		}
		const jobs = (await get(`/actions/runs/${latest.id}/jobs`, auth)).jobs;
		for (const job of jobs) {
			const summary = packSummary(
				await get(`/actions/jobs/${job.id}/logs`, auth, "text").catch(() => ""),
			);
			if (!summary) {
				const failedSteps = (job.steps ?? [])
					.filter((step) => step.conclusion === "failure")
					.map((step) => step.name);
				out.push(
					`  job "${job.name}": ${job.conclusion}${failedSteps.length ? `, failed step(s): ${failedSteps.join("; ")}` : ""} (no pack summary in its log)`,
				);
				continue;
			}
			out.push(`  ${summary.counts ?? "the pack did not finish"}`);
			const failed = summary.rows.filter((row) => row.result === "fail");
			for (const row of failed)
				out.push(
					`  FAILED ${row.id} (${row.duration})${row.note ? `: ${row.note}` : ""}`,
				);
			const skipped = summary.rows.filter((row) => row.result === "skip");
			if (skipped.length)
				out.push(`  skipped: ${skipped.map((row) => row.id).join(", ")}`);
		}
		if (latest.conclusion !== "success") exitCode = 1;
	}
	const ciRuns = (
		await get(`/actions/workflows/${ci.id}/runs?branch=main&per_page=1`, auth)
	).workflow_runs;
	if (ciRuns[0]) {
		const run = ciRuns[0];
		out.push(
			"",
			`Latest CI on main (quick gates): ${run.conclusion ?? run.status}, commit ${run.head_sha.slice(0, 7)}, ${age(run.created_at)}, ${run.html_url}`,
		);
		if (run.conclusion && run.conclusion !== "success") exitCode = 1;
	}
	out.push(
		"",
		exitCode === 0
			? "Result: green."
			: "Result: needs attention (see docs/test-plan.md, Daily testing: triage).",
	);
	process.stdout.write(`${out.join("\n")}\n`);
	return exitCode;
}

if (process.argv[1]?.endsWith("test-report.mjs")) {
	main().then(
		(code) => process.exit(code),
		(error) => {
			process.stderr.write(
				`test-report: ${error instanceof Error ? error.message : String(error)}\n`,
			);
			process.exit(2);
		},
	);
}
