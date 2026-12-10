// node --test scripts/notify-workflows.test.mjs: the workflow side of notifications step 12c (FR-NOT-26, FR-NOT-42,
// FR-OPS-09, NFR-SEC-07, NFR-SEC-08): the failure listener notify-on-failure.yml, the keep-alive workflow's exit 1 after
// it re-enabled a workflow, the notify check at the end of notify.yml and the digest revision in sync.yml. The files
// are read as indented text, step by step; the listener's database step and the keep-alive step run for real under
// bash with fake `node` and `gh` commands on the PATH, so no test reaches GitHub, a database or a provider.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	bashAvailable,
	expression,
	readWorkflow as read,
	runStep,
	stepsOf,
	WORKFLOWS,
} from "./workflow-steps.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const SECRET = /\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}/;
const TOKEN_SECRETS = new Set([
	"SUPABASE_DB_URL",
	"NOTIFY_FALLBACK_TARGETS",
	"NOTIFY_ZALO_BOT_TOKEN",
	"NOTIFY_EMAIL_API_KEY",
	"NOTIFY_EMAIL_FROM",
	"NOTIFY_EMAIL_FROM_NAME",
	"NOTIFY_TELEGRAM_BOT_TOKEN",
	"NOTIFY_WEBHOOK_SECRET",
]);

function secretsOf(step) {
	return Object.values(step.env)
		.map((value) => SECRET.exec(value)?.[1])
		.filter((name) => name !== undefined);
}

function workflowNames() {
	return readdirSync(WORKFLOWS)
		.filter((file) => file.endsWith(".yml"))
		.map((file) => ({
			file,
			name: /^name:\s*(.+)$/m.exec(read(file))?.[1].trim(),
		}));
}

const LISTENER = "notify-on-failure.yml";

function watchedNames(text) {
	const lines = text.split("\n");
	const start = lines.indexOf("    workflows:");
	assert.notEqual(start, -1, "the listener names no workflows");
	const names = [];
	for (let index = start + 1; index < lines.length; index += 1) {
		const match = /^ {6}- (.+)$/.exec(lines[index]);
		if (!match) break;
		names.push(match[1].trim());
	}
	return names;
}

test("the listener watches exactly the scheduled and deploying workflows, each by the name its file carries", () => {
	const text = read(LISTENER);
	assert.match(text, /^on:\n {2}workflow_run:\n/m);
	assert.match(text, /^ {4}types: \[completed\]$/m);
	const watched = watchedNames(text);
	assert.deepEqual(watched, [
		"Sync",
		"Backup database",
		"Migrate database",
		"Deploy web app",
		"Deploy Edge Functions",
		"Notify",
		"Scheduled workflows active",
		"Zalo tokens",
	]);
	const names = new Map(workflowNames().map((entry) => [entry.name, entry]));
	for (const name of watched) {
		assert.ok(names.has(name), `no workflow file is named "${name}"`);
	}
	for (const unwatched of [
		"CI",
		"Regression",
		"Security",
		"Cron probe (peak minutes)",
		"Cron probe (off-peak minutes)",
		"Notify on workflow failure",
	]) {
		assert.ok(!watched.includes(unwatched), `${unwatched} must not be watched`);
	}
});

test("the listener runs only for a failed, timed-out or never-started run outside pull requests, read-only, one group per run", () => {
	const text = read(LISTENER);
	const condition = /^ {4}if: >-\n((?: {6}.+\n)+)/m.exec(text)?.[1] ?? "";
	assert.match(
		condition,
		/github\.event\.workflow_run\.event != 'pull_request' &&/,
	);
	assert.match(
		condition,
		/contains\(fromJSON\('\["failure", "timed_out", "startup_failure"\]'\), github\.event\.workflow_run\.conclusion\)/,
	);
	assert.match(text, /^permissions:\n {2}contents: read\n\n/m);
	assert.doesNotMatch(text, /write/);
	// Decision table of the condition itself: the event (schedule, manual, push, pull request) against the
	// conclusion. A cancelled run alerts only when a schedule started it: GitHub ends a job at its time limit as
	// cancelled, and nothing else would report a scheduled backup that hung.
	const fires = listenerCondition(condition);
	for (const event of ["schedule", "workflow_dispatch", "push"]) {
		for (const conclusion of ["failure", "timed_out", "startup_failure"]) {
			assert.equal(fires(event, conclusion), true, `${event} ${conclusion}`);
		}
		for (const conclusion of ["success", "skipped", "neutral"]) {
			assert.equal(fires(event, conclusion), false, `${event} ${conclusion}`);
		}
	}
	assert.equal(fires("schedule", "cancelled"), true);
	assert.equal(fires("workflow_dispatch", "cancelled"), false);
	assert.equal(fires("push", "cancelled"), false);
	for (const conclusion of ["failure", "timed_out", "cancelled", "success"]) {
		assert.equal(fires("pull_request", conclusion), false, conclusion);
	}
	assert.match(
		text,
		/^ {2}group: notify-on-failure-\$\{\{ github\.event\.workflow_run\.id \}\}$/m,
	);
});

/** The listener's `if:` as a function of the run's event and conclusion (the expression read as JavaScript). */
function listenerCondition(condition) {
	const source = condition
		.replace(/\s+/g, " ")
		.replace(
			/contains\(fromJSON\('(\[[^']+\])'\), ([\w.]+)\)/g,
			"$1.includes($2)",
		)
		.replace(/github\.event\.workflow_run\.event/g, "event")
		.replace(/github\.event\.workflow_run\.conclusion/g, "conclusion")
		.replace(/!=|==/g, (operator) => (operator === "==" ? "===" : "!=="));
	assert.match(source, /^[\w\s'"[\],.()&|!=]+$/, "an unexpected expression");
	return new Function("event", "conclusion", `return (${source});`);
}

test("equivalence partitioning of a run's end: a cancelled scheduled run is recorded as timed_out, a conclusion fnb notify job-failed accepts", () => {
	const text = read(LISTENER);
	assert.match(
		text,
		/^ {6}CONCLUSION: \$\{\{ github\.event\.workflow_run\.conclusion == 'cancelled' && 'timed_out' \|\| github\.event\.workflow_run\.conclusion \}\}$/m,
	);
	// The command and the database function behind it refuse any other word, "cancelled" included.
	const accepted = /FAILED_CONCLUSIONS = \[([^\]]+)\]/
		.exec(
			readFileSync(join(ROOT, "apps/jobs/src/commands/notify-job.ts"), "utf8"),
		)[1]
		.split(",")
		.map((word) => word.trim().replace(/"/g, ""))
		.filter((word) => word !== "");
	assert.deepEqual(accepted, ["failure", "timed_out", "startup_failure"]);
});

test("event values reach the listener's steps through env only, never interpolated into a shell line", () => {
	const text = read(LISTENER);
	for (const step of stepsOf(text, "alert")) {
		if (step.run === undefined) continue;
		assert.doesNotMatch(
			step.run,
			/\$\{\{/,
			`step "${step.name ?? step.uses}" interpolates an expression into its shell`,
		);
	}
	for (const [variable, field] of [
		["WORKFLOW_NAME", "name"],
		["RUN_ID", "id"],
		["RUN_ATTEMPT", "run_attempt"],
		["RUN_STARTED_AT", "run_started_at"],
	]) {
		assert.match(
			text,
			new RegExp(
				`^ {6}${variable}: \\$\\{\\{ github\\.event\\.workflow_run\\.${field} \\}\\}$`,
				"m",
			),
		);
	}
});

test("secrets reach only the configuration check and the steps that run fnb or the fallback script, and each masks first", () => {
	const steps = stepsOf(read(LISTENER), "alert");
	const masked = new Set();
	for (const step of steps) {
		const secrets = secretsOf(step);
		const label = step.name ?? step.uses;
		if (step.uses !== undefined || step.name === "Install") {
			assert.deepEqual(secrets, [], `${label} must hold no secret`);
			continue;
		}
		if (step.id === "config") {
			assert.deepEqual(secrets.sort(), [
				"NOTIFY_FALLBACK_TARGETS",
				"SUPABASE_DB_URL",
			]);
			continue;
		}
		for (const secret of secrets) {
			assert.ok(TOKEN_SECRETS.has(secret), `${label}: unexpected ${secret}`);
		}
		if (secrets.length === 0) continue;
		const firstLine = step.run.split("\n")[0];
		if (firstLine === "node scripts/notify-fallback.mjs mask") {
			for (const secret of secrets) masked.add(secret);
			continue;
		}
		if (firstLine === "node apps/jobs/bin/fnb.mjs mask-credentials") {
			continue;
		}
		assert.match(
			firstLine,
			/^node scripts\/notify-fallback\.mjs send /,
			`${label} holds secrets without masking them first`,
		);
		for (const secret of secrets) {
			assert.ok(masked.has(secret), `${label}: ${secret} was never masked`);
		}
	}
	const order = steps.map((step) => step.name ?? step.uses);
	assert.ok(
		order.indexOf("Mask the fallback targets") <
			order.indexOf("pnpm/action-setup@v4"),
		"the masking runs before anything is installed or logged",
	);
	const checkout = steps.find((step) => step.uses === "actions/checkout@v5");
	assert.ok(checkout.keys.includes("with"));
	assert.match(read(LISTENER), /persist-credentials: false/);
});

test("the direct send runs when nothing was recorded, the install's outcome and the exit code reaching it through env", () => {
	const steps = stepsOf(read(LISTENER), "alert");
	const byId = Object.fromEntries(
		steps.filter((step) => step.id).map((step) => [step.id, step]),
	);
	assert.equal(byId.pnpm["continue-on-error"], "true");
	assert.equal(byId.install["continue-on-error"], "true");
	assert.equal(byId.install.if, "steps.pnpm.outcome == 'success'");
	assert.equal(byId.database["continue-on-error"], "true");
	assert.equal(byId.database.if, "steps.install.outcome == 'success'");
	const send = steps.at(-1);
	assert.equal(send.name, "Send directly without the database");
	assert.equal(
		send.if,
		"steps.config.outputs.configured == 'true' && steps.database.outputs.exit_code != '0'",
	);
	assert.equal(send.env.INSTALL_OUTCOME, "${{ steps.install.outcome }}");
	assert.equal(
		send.env.DATABASE_EXIT,
		"${{ steps.database.outputs.exit_code }}",
	);
	assert.match(
		send.run,
		/--install "\$INSTALL_OUTCOME" --database-exit "\$DATABASE_EXIT"$/,
	);
});

test("the database step records the job-failed exit code for the direct send, and only a recorded event (0) skips it", {
	skip: !bashAvailable,
}, () => {
	const database = stepsOf(read(LISTENER), "alert").find(
		(step) => step.id === "database",
	);
	for (const code of [0, 1, 2, 3, 4]) {
		const result = runStep(
			database.run,
			{
				WORKFLOW_NAME: 'Sync"; touch injected; echo "',
				CONCLUSION: "failure",
				RUN_ID: "1",
				RUN_ATTEMPT: "1",
				RUN_STARTED_AT: "2026-12-01T20:23:00Z",
				CODE: String(code),
			},
			{
				node: [
					'printf "%s\\n" "$*" >> "$CALLS"',
					'if [ "$3" = "job-failed" ]; then exit "$CODE"; fi',
					"exit 0",
				].join("\n"),
			},
		);
		assert.equal(result.status, code, `exit ${code} passes through`);
		assert.equal(result.output, `exit_code=${code}\n`);
		const calls = result.calls.trim().split("\n");
		assert.equal(calls[0], "apps/jobs/bin/fnb.mjs mask-credentials");
		assert.equal(
			calls[1],
			'apps/jobs/bin/fnb.mjs notify job-failed --workflow Sync"; touch injected; echo " --conclusion failure --run-id 1 --attempt 1 --started-at 2026-12-01T20:23:00Z',
		);
	}
	const masking = runStep(
		database.run,
		{ CODE: "0" },
		{
			node: '[ "$2" = "mask-credentials" ] && exit 1; exit 0',
		},
	);
	assert.notEqual(masking.status, 0);
	assert.equal(
		masking.output,
		"",
		"a failed masking records no exit code, so the direct send still runs",
	);
});

test("Scheduled workflows active exits 1 after re-enabling a workflow and keeps its summary; with none disabled it exits 0", {
	skip: !bashAvailable,
}, () => {
	const text = read("workflows-active.yml");
	assert.match(text, /^ {6}GH_REPO: \$\{\{ github\.repository \}\}$/m);
	const [step] = stepsOf(text, "check");
	const disabled = runStep(
		step.run,
		{},
		{
			gh: [
				'printf "%s\\n" "$*" >> "$CALLS"',
				'if [ "$1 $2" = "workflow list" ]; then printf "101 Sync\\n202 Backup database\\n"; fi',
				"exit 0",
			].join("\n"),
		},
	);
	assert.equal(disabled.status, 1);
	assert.match(disabled.summary, /^Re-enabled: Sync$/m);
	assert.match(disabled.summary, /^Re-enabled: Backup database$/m);
	assert.match(disabled.summary, /failure listener/);
	assert.match(disabled.calls, /^workflow enable 101$/m);
	assert.match(disabled.calls, /^workflow enable 202$/m);
	assert.match(disabled.stdout, /::warning::/);
	const active = runStep(
		step.run,
		{},
		{
			gh: 'printf "%s\\n" "$*" >> "$CALLS"; exit 0',
		},
	);
	assert.equal(active.status, 0);
	assert.equal(active.summary, "All workflows active\n");
	assert.doesNotMatch(active.calls, /enable/);
});

test("decision table of the first step's end: Scheduled workflows active then checks the week's backups, whatever its first step did, with the workflow's own token only", () => {
	const text = read("workflows-active.yml");
	const steps = stepsOf(text, "check");
	assert.deepEqual(
		steps.map((step) => step.name ?? step.uses),
		[
			"Re-enable workflows disabled by inactivity",
			"actions/checkout@v5",
			"Each system stored a backup within 8 days",
		],
	);
	const [, checkout, freshness] = steps;
	// the re-enable step exits 1 on purpose; the backup check must still run
	assert.equal(checkout.if, expression("!cancelled()"));
	assert.equal(freshness.if, expression("!cancelled()"));
	assert.equal(freshness.run, "node scripts/backup-freshness.mjs");
	assert.match(text, /persist-credentials: false/);
	for (const path of [
		"config/systems.json",
		"scripts/system-plan.mjs",
		"scripts/backup-freshness.mjs",
	]) {
		assert.ok(text.includes(`            ${path}\n`), `${path} is checked out`);
	}
	assert.doesNotMatch(text, /secrets\./);
	assert.match(text, /^ {6}GH_TOKEN: \$\{\{ github\.token \}\}$/m);
	assert.match(text, /^ {4}timeout-minutes: 10$/m);
	assert.match(
		text,
		/^permissions:\n {2}actions: write\n {2}contents: read\n/m,
	);
});

test("Notify ends with fnb notify check, run even after a failed tick, holding only the database URL", () => {
	const steps = stepsOf(read("notify.yml"), "tick");
	const last = steps.at(-1);
	assert.equal(last.name, "Check the notification pipeline");
	assert.equal(
		last.if,
		"always() && steps.config.outputs.configured == 'true'",
	);
	assert.deepEqual(secretsOf(last), ["SUPABASE_DB_URL"]);
	assert.deepEqual(Object.keys(last.env), ["SUPABASE_DB_URL"]);
	assert.equal(last.run, "node apps/jobs/bin/fnb.mjs notify check");
});

test("Sync builds the due digests and revises the last two after the nightly, with the dispatcher's gate left intact", () => {
	const text = read("sync.yml");
	const steps = stepsOf(text, "sync");
	const digest = steps.find((step) => /fnb\.mjs digest/.test(step.run ?? ""));
	assert.equal(digest.run, "node apps/jobs/bin/fnb.mjs digest --due --revise");
	assert.equal(
		digest.if,
		"always() && steps.config.outputs.configured == 'true'",
	);
	assert.deepEqual(secretsOf(digest), ["SUPABASE_DB_URL"]);
	const sync = steps.findIndex((step) => step.name === "Sync the window");
	const tick = steps.findIndex((step) => /notify tick$/.test(step.run ?? ""));
	assert.ok(sync < steps.indexOf(digest) && steps.indexOf(digest) < tick);
	// The gate stays as it was; the plan job of the per-system matrix (repo split step 6) joins it, and a failed plan
	// runs no leg.
	assert.match(text, /^ {4}needs: \[tonight, plan\]$/m);
	assert.match(
		text,
		/^ {4}if: \$\{\{ !cancelled\(\) && needs\.plan\.result == 'success' && \(needs\.tonight\.result == 'skipped' \|\| needs\.tonight\.outputs\.run == 'true'\) \}\}$/m,
	);
	assert.match(text, /run: node scripts\/nightly-already-ran\.mjs sync$/m);
});
