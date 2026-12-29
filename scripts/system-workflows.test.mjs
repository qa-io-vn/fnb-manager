// node --test scripts/system-workflows.test.mjs: which jobs run in a system's GitHub Environment (repo split
// step 5), that each masks the system's variables before it installs or prints anything, and that nothing starts a
// call to the POS by itself (the owner's rule of 2026-12-30). The files are read as text; nothing reaches GitHub.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findEchoedValues } from "./check-workflow-secrets.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORKFLOWS = join(ROOT, ".github", "workflows");

function read(file) {
	return readFileSync(join(WORKFLOWS, file), "utf8").replace(/\r\n/g, "\n");
}

/** `{ job: environment line or null }` for every job of a workflow text. */
function environmentsOf(text) {
	const lines = text.split("\n");
	const start = lines.indexOf("jobs:");
	const jobs = {};
	let job = null;
	for (const line of lines.slice(start + 1)) {
		const name = /^ {2}([\w-]+):\s*$/.exec(line);
		if (name) {
			job = name[1];
			jobs[job] = null;
			continue;
		}
		const environment = /^ {4}environment:\s*(.+)$/.exec(line);
		if (job !== null && environment) jobs[job] = environment[1].trim();
	}
	return jobs;
}

// The jobs that hold a system's secrets. They run in the system's Environment, which deploys from main only.
const SYSTEM_JOBS = {
	"backup.yml": ["dump"],
	"deploy-functions.yml": ["deploy"],
	"deploy-mini-apps.yml": ["deploy"],
	"migrate.yml": ["migrate"],
	"notify-on-failure.yml": ["alert"],
	"notify.yml": ["tick"],
	"sync.yml": ["sync"],
	"zalo-tokens.yml": ["tokens"],
};

function isSystemEnvironment(value) {
	return (
		value === "system-p1" ||
		value === ["$", "{{ matrix.environment }}"].join("")
	);
}

test("every job that holds a system's secrets runs in a system Environment", () => {
	for (const [file, jobs] of Object.entries(SYSTEM_JOBS)) {
		const environments = environmentsOf(read(file));
		for (const job of jobs) {
			assert.ok(job in environments, `${file}: job ${job} is missing`);
			assert.ok(
				isSystemEnvironment(environments[job]),
				`${file}: job ${job} runs in ${environments[job] ?? "no environment"}`,
			);
		}
	}
});

test("no other job runs in an Environment: CI, regression, security and the probes hold no system secret", () => {
	for (const file of readdirSync(WORKFLOWS).filter((name) =>
		name.endsWith(".yml"),
	)) {
		const environments = environmentsOf(read(file));
		for (const [job, environment] of Object.entries(environments)) {
			if ((SYSTEM_JOBS[file] ?? []).includes(job)) continue;
			assert.equal(
				environment,
				null,
				`${file}: job ${job} runs in ${environment}`,
			);
		}
	}
});

test("the pull request's migration dry run is a job of its own, outside the Environment, and the apply never runs on a pull request", () => {
	const text = read("migrate.yml");
	assert.equal(environmentsOf(text)["dry-run"], null);
	assert.match(
		text,
		/^ {2}dry-run:\n {4}name: .+\n {4}if: github\.event_name == 'pull_request' && /m,
	);
	assert.match(
		text,
		/^ {2}migrate:\n {4}name: .+\n {4}needs: plan\n {4}if: github\.event_name != 'pull_request'\n/m,
	);
	assert.doesNotMatch(text.slice(text.indexOf("  migrate:")), /--dry-run/);
	assert.doesNotMatch(text.slice(0, text.indexOf("  migrate:")), /--yes/);
});

// GitHub prints a step's env, job-level env included, at the top of the step's log and masks secrets only. So a
// variable's value reaches a system job's step only from the job's mask step on; before it only as a presence flag
// (vars.X != ''), which holds "true" or "false".
const VARIABLE_VALUE = /\$\{\{\s*vars\.([A-Z0-9_]+)\s*\}\}/g;
// Counts, not names: masking a value such as 14 would blot out every 14 in the log.
const NON_IDENTIFYING_VARIABLES = new Set(["BACKUP_KEEP"]);

/** The env block of a job itself (4 spaces in), not of its steps. */
function jobEnvOf(job) {
	const match = /\n {4}env:\n((?: {6}.+\n)+)/.exec(job);
	return match === null ? "" : match[1];
}

test("no job holds a variable in its job-level env, in any workflow", () => {
	for (const file of readdirSync(WORKFLOWS).filter((name) =>
		name.endsWith(".yml"),
	)) {
		const text = read(file);
		for (const job of Object.keys(environmentsOf(text))) {
			assert.doesNotMatch(
				jobEnvOf(jobText(text, job)),
				/vars\./,
				`${file}: job ${job} holds a variable in its job env`,
			);
		}
	}
});

test("in a system job no step before the mask step holds a variable's value, and the mask step masks each one", () => {
	for (const [file, jobs] of Object.entries(SYSTEM_JOBS)) {
		for (const job of jobs) {
			const steps = stepsOf(jobText(read(file), job));
			const mask = steps.findIndex((step) =>
				step.includes("run: node scripts/mask-values.mjs "),
			);
			const masked = new Set(
				mask === -1
					? []
					: /run: node scripts\/mask-values\.mjs ([A-Z0-9_ ]+)$/m
							.exec(steps[mask])[1]
							.split(" "),
			);
			steps.forEach((step, index) => {
				for (const [, name] of step.matchAll(VARIABLE_VALUE)) {
					if (NON_IDENTIFYING_VARIABLES.has(name)) continue;
					assert.ok(
						mask !== -1 && index >= mask,
						`${file}: ${job} step ${index + 1} holds vars.${name} before the mask step`,
					);
					assert.ok(masked.has(name), `${file}: ${job} never masks ${name}`);
				}
			});
		}
	}
});

test("deploy-mini-apps checks its variables by presence and masks them before installing; sync reads no variable", () => {
	const text = read("deploy-mini-apps.yml");
	const mask = text.indexOf(
		"run: node scripts/mask-values.mjs SUPABASE_URL SUPABASE_PUBLISHABLE_KEY",
	);
	const install = text.indexOf("run: pnpm install --frozen-lockfile");
	assert.ok(mask > -1, "deploy-mini-apps does not mask SUPABASE_URL");
	assert.ok(mask < install, "deploy-mini-apps installs before it masks");
	for (const name of ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY"]) {
		assert.ok(
			text.includes(
				`HAS_${name}: ${["$", "{{ "].join("")}vars.${name} != '' }}`,
			),
			`${name} is not checked by presence`,
		);
	}
	// The mask step's own env header shows the URL; the project ref in it is hidden by GitHub's secret masking.
	const maskStep = stepsOf(jobText(text, "deploy")).find((step) =>
		step.includes("run: node scripts/mask-values.mjs SUPABASE_URL"),
	);
	assert.match(
		maskStep,
		/SUPABASE_PROJECT_ID: \$\{\{ secrets\.SUPABASE_PROJECT_ID \}\}/,
	);
	assert.match(
		text,
		/set \+a\n\s+# .+\n\s+node scripts\/mask-values\.mjs APP_ID ZMP_TOKEN\n/,
	);
	assert.doesNotMatch(read("sync.yml"), /vars\./);
});

test("no workflow echoes a secret or a variable (the no-echo lint over every file)", () => {
	for (const file of readdirSync(WORKFLOWS).filter((name) =>
		name.endsWith(".yml"),
	)) {
		assert.deepEqual(findEchoedValues(read(file)), [], file);
	}
});

// Repo split step 6: one plan job and one matrix leg per system.
const MATRIX_JOBS = {
	"backup.yml": "dump",
	"deploy-functions.yml": "deploy",
	"deploy-mini-apps.yml": "deploy",
	"migrate.yml": "migrate",
	"notify.yml": "tick",
	"sync.yml": "sync",
	"zalo-tokens.yml": "tokens",
};

function jobText(text, job) {
	const start = text.indexOf(`\n  ${job}:\n`);
	assert.notEqual(start, -1, `job ${job} not found`);
	const rest = text.slice(start + 1);
	const next = rest.slice(3).search(/\n {2}[\w-]+:\n/);
	return next === -1 ? rest : rest.slice(0, next + 4);
}

/** The steps of a job's text, each from its "      - " line on. */
function stepsOf(job) {
	const at = job.indexOf("\n    steps:\n");
	assert.notEqual(at, -1, "the job has no steps");
	return job
		.slice(at + "\n    steps:\n".length)
		.split(/\n(?= {6}- )/)
		.filter((step) => step.startsWith("      - "));
}

test("each per-system workflow plans its legs from config/systems.json and runs one leg per system", () => {
	const expression = (text) => ["$", "{{ ", text, " }}"].join("");
	for (const [file, job] of Object.entries(MATRIX_JOBS)) {
		const text = read(file);
		const workflow = file.replace(/\.yml$/, "");
		const plan = jobText(text, "plan");
		assert.match(
			plan,
			new RegExp(
				String.raw`run: node scripts/system-plan\.mjs --workflow ${workflow} --system "\$\{SYSTEM:-(all|p1)\}"`,
			),
			file,
		);
		const leg = jobText(text, job);
		assert.match(
			leg,
			/\n {4}needs: (plan|\[tonight, plan\])\n/,
			`${file}: ${job} does not wait for the plan`,
		);
		assert.ok(
			leg.includes(
				`      matrix: ${expression("fromJSON(needs.plan.outputs.matrix)")}\n`,
			),
			file,
		);
		assert.ok(leg.includes("      fail-fast: false\n"), file);
		assert.ok(
			leg.includes(`    environment: ${expression("matrix.environment")}\n`),
			file,
		);
	}
});

test("a manual run chooses its system; migrate defaults to p1 and sync offers no system without iPOS", () => {
	for (const file of Object.keys(MATRIX_JOBS)) {
		const text = read(file);
		assert.match(
			text,
			/\n {6}system:\n {8}description: .+\n {8}required: false\n {8}type: choice\n/,
			file,
		);
	}
	assert.match(read("migrate.yml"), /default: p1\n/);
	assert.match(read("migrate.yml"), /--system "\$\{SYSTEM:-p1\}"/);
	const sync = read("sync.yml");
	const options = /\n {6}system:\n[\s\S]*?options:\n((?: {10}- .+\n)+)/.exec(
		sync,
	)[1];
	assert.deepEqual(
		options
			.trim()
			.split("\n")
			.map((line) => line.trim()),
		["- all", "- p1"],
	);
});

test("the sync leg refuses a system without iPOS before any other step", () => {
	const leg = jobText(read("sync.yml"), "sync");
	const steps = leg.slice(leg.indexOf("    steps:\n"));
	const first = /\n {6}- name: (.+)\n/.exec(steps)[1];
	assert.equal(first, "Refuse a system without iPOS");
	assert.match(
		steps,
		/if \[ "\$SYSTEM" != "p1" \]; then\n\s+echo "::error::.+"\n\s+exit 1\n/,
	);
});

test("the migrate leg names its system once, then checks the capabilities strictly", () => {
	const text = read("migrate.yml");
	const apply = text.indexOf(
		'run: pnpm exec supabase db push --remote="$SUPABASE_DB_URL" --yes',
	);
	const identify = text.indexOf(
		'run: node apps/jobs/bin/fnb.mjs system identify --system "$SYSTEM"',
	);
	const strict = text.indexOf(
		'run: node apps/jobs/bin/fnb.mjs system capabilities --system "$SYSTEM" --strict',
	);
	assert.ok(
		apply > -1 && identify > apply && strict > identify,
		"migrate: apply, identify, capabilities --strict",
	);
});

test("every leg with a database reads the system's capabilities as its leg; the Zalo legs check the secrets by presence only", () => {
	for (const file of [
		"backup.yml",
		"notify.yml",
		"migrate.yml",
		"sync.yml",
		"zalo-tokens.yml",
		"deploy-mini-apps.yml",
	]) {
		assert.match(
			read(file),
			/run: node apps\/jobs\/bin\/fnb\.mjs system capabilities --system "\$SYSTEM"/,
			file,
		);
	}
	for (const file of ["zalo-tokens.yml", "deploy-mini-apps.yml"]) {
		const text = read(file);
		assert.match(
			text,
			/run: node apps\/jobs\/bin\/fnb\.mjs system check-secrets --system "\$SYSTEM"/,
			file,
		);
		for (let n = 1; n <= 4; n += 1) {
			assert.ok(
				text.includes(
					`HAS_ZALO_APP_SECRET_BRAND_${n}: ${["$", "{{ "].join("")}secrets.ZALO_APP_SECRET_BRAND_${n} != '' }}`,
				),
				`${file}: brand ${n} is not checked by presence`,
			);
		}
	}
});

// A backup is restored as one system's, so its leg cannot go on with a database that has no id (the other legs only
// warn there), and everything the leg writes carries the leg's own id. Decision table: the step, what names the system.
test("the backup leg refuses a database without a system id, and names its own system in the check, the snapshot and the push", () => {
	const text = read("backup.yml");
	const leg = jobText(text, "dump");
	const steps = stepsOf(leg);
	const system = `SYSTEM: ${["$", "{{ matrix.id }}"].join("")}`;
	const indexOf = (marker) => {
		const index = steps.findIndex((step) => step.includes(marker));
		assert.ok(index > -1, `${marker} not found`);
		return index;
	};
	const check = indexOf(
		'run: node apps/jobs/bin/fnb.mjs system capabilities --system "$SYSTEM" --require-id',
	);
	assert.ok(steps[check].endsWith('"$SYSTEM" --require-id'), steps[check]);
	const dump = indexOf("- name: Dump and encrypt\n");
	const push = indexOf("- name: Push to the backup repository\n");
	assert.ok(check < dump && dump < push, "check, dump, push");
	for (const index of [check, dump, push]) {
		assert.ok(steps[index].includes(`\n          ${system}\n`), steps[index]);
	}
	assert.match(
		steps[dump],
		/snapshot\(\) \{ timeout --kill-after=10s 1m node apps\/jobs\/bin\/fnb\.mjs system snapshot --system "\$SYSTEM" "\$@"; \}/,
	);
	assert.match(
		steps[push],
		/\n {10}node scripts\/backup-repo\.mjs push "\$BACKUP_FILE" --system "\$SYSTEM"\n/,
	);
	// No other workflow asks for the id this way: their legs may run before a system is named.
	for (const file of readdirSync(WORKFLOWS).filter(
		(name) => name.endsWith(".yml") && name !== "backup.yml",
	)) {
		assert.doesNotMatch(read(file), /--require-id/, file);
	}
});

// The backup's own switches of the Supabase CLI and its limits sit on the leg that holds the database URL.
test("decision table of which step holds which secret, and a boundary of the limits: the backup leg holds the database URL under a time limit, with the CLI's update check and telemetry off (security)", () => {
	const leg = jobText(read("backup.yml"), "dump");
	// Boundary: the job's limit is above what the dump step's own limits add up to (scripts/backup-repo.test.mjs
	// does the sum), so a hung dump ends as a failed step, which the failure listener reports for every trigger.
	assert.match(leg, /\n {4}timeout-minutes: 40\n/);
	const dumpStep = stepsOf(leg).find((step) =>
		step.includes("- name: Dump and encrypt\n"),
	);
	assert.doesNotMatch(
		dumpStep,
		/^\s*(?!#).*(?<!timeout --kill-after=30s "\$limit" )pnpm exec supabase db dump/m,
		"a dump without a time limit",
	);
	assert.deepEqual(
		jobEnvOf(leg)
			.split("\n")
			.filter((line) => line !== "" && !line.trimStart().startsWith("#")),
		[
			'      SUPABASE_NO_UPDATE_NOTIFIER: "1"',
			'      SUPABASE_TELEMETRY_DISABLED: "1"',
			'      DO_NOT_TRACK: "1"',
		],
	);
	const steps = stepsOf(leg);
	const holding = (secret) =>
		steps
			.filter((step) => step.includes(`secrets.${secret} `))
			.map((step) => /- name: (.+)\n/.exec(step)?.[1]);
	// The presence check sees all four as "set or not"; after it the database URL and the repository's token never
	// meet in one step, so the step that holds the plain dump cannot push and the step that pushes cannot dump.
	assert.deepEqual(holding("SUPABASE_DB_URL"), [
		"Check cloud configuration",
		"The system answers as this leg's system, at the code's schema (skew check)",
		"Dump and encrypt",
	]);
	assert.deepEqual(holding("BACKUP_REPO_TOKEN"), [
		"Check cloud configuration",
		"Check the backup repository",
		"Push to the backup repository",
	]);
	assert.deepEqual(holding("BACKUP_AGE_RECIPIENT"), [
		"Check cloud configuration",
		"Dump and encrypt",
	]);
});

// The weekly check of the backups reads run histories with the workflow's own token: it is not a system job.
test("negative case (security): the backup freshness check runs outside every Environment, with the repository's own token and no secret", () => {
	const text = read("workflows-active.yml");
	assert.deepEqual(environmentsOf(text), { check: null });
	assert.doesNotMatch(text, /secrets\./);
	assert.match(text, /\n {6}GH_TOKEN: \$\{\{ github\.token \}\}\n/);
	assert.match(
		text,
		/\npermissions:\n {2}actions: write\n {2}contents: read\n/,
	);
	assert.match(text, /\n {8}run: node scripts\/backup-freshness\.mjs\n/);
});

test("failure alerts go through system p1 alone: no plan job and no matrix, so one alert per failure even with a broken systems file", () => {
	const text = read("notify-on-failure.yml");
	assert.deepEqual(environmentsOf(text), { alert: "system-p1" });
	const alert = jobText(text, "alert");
	assert.doesNotMatch(alert, /\n {4}needs:/);
	assert.doesNotMatch(alert, /matrix/);
	assert.doesNotMatch(
		text,
		/scripts\/system-plan\.mjs|^ +config\/systems\.json$/m,
	);
});

// A failing secret check must stop neither the OA refresh (two skipped refreshes let the OA access token expire) nor a
// Mini App deploy: it is the leg's last step and runs whatever the earlier steps did.
for (const [file, job, guarded] of [
	[
		"zalo-tokens.yml",
		"tokens",
		[
			"run: node apps/jobs/bin/fnb.mjs zalo oa refresh",
			"run: node apps/jobs/bin/fnb.mjs zalo zmp rotate",
		],
	],
	["deploy-mini-apps.yml", "deploy", ["npx -y zmp-cli@4.0.5 deploy"]],
]) {
	test(`${file}: the secret check comes after the work it must not block and runs even when that work failed`, () => {
		const steps = stepsOf(jobText(read(file), job));
		const check = steps.findIndex((step) =>
			step.includes("run: node apps/jobs/bin/fnb.mjs system check-secrets"),
		);
		assert.equal(
			check,
			steps.length - 1,
			"the secret check is not the leg's last step",
		);
		assert.match(
			steps[check],
			/\n {8}if: steps\.config\.outputs\.configured == 'true' && !cancelled\(\)\n/,
		);
		for (const marker of guarded) {
			const index = steps.findIndex((step) => step.includes(marker));
			assert.ok(index > -1, `${marker} not found`);
			assert.ok(index < check, `${marker} runs after the secret check`);
		}
	});
}

/** The `on:` block of a workflow text, blank lines and comment lines left out. */
function triggersOf(text) {
	const block = /^on:\n((?:(?: .*|#.*)?\n)+)/m.exec(text);
	assert.ok(block, "the workflow has an on: block");
	return block[1].replace(/^[ \t]*(?:#.*)?\n/gm, "");
}

// The owner's rule of 2026-12-30: no continuous or daily call to the POS, only a run somebody starts. The checks below
// name what is allowed and compare whole lines, so a key or an item in quotes or with a comment behind it fails too.
const SYNC_KINDS = ["manual", "backfill", "incremental"];

test("nothing calls the POS by itself: its secrets are in sync.yml alone, which only a person can start", () => {
	const holders = readdirSync(WORKFLOWS).filter((file) =>
		/POS_ACCOUNTS_JSON|IPOS_APP_KEY|IPOS_REAL_API|fast-lane|FAST_LANE|toJSON\(\s*secrets|secrets:\s*inherit/i.test(
			read(file),
		),
	);
	assert.deepEqual(holders, ["sync.yml"]);
	const sync = read("sync.yml");
	assert.doesNotMatch(sync, /fast-lane|FAST_LANE/);
	assert.deepEqual(triggersOf(sync).match(/^ {0,3}\S.*$/gm), [
		"  workflow_dispatch:",
	]);
});

test("the database's nightly dispatch of Sync is refused: sync.yml does not offer the kind it asks for", () => {
	const kind = /^ {6}kind:\n((?: {8,}.*\n)+)/m.exec(
		triggersOf(read("sync.yml")),
	);
	assert.ok(kind, "sync.yml has the input kind");
	const lines = kind[1].trimEnd().split("\n");
	assert.deepEqual(
		lines
			.map((line) => line.trim())
			.filter((line) => !line.startsWith("description: ")),
		[
			"required: true",
			"type: choice",
			"default: manual",
			"options:",
			...SYNC_KINDS.map((name) => `- ${name}`),
		],
	);
});

test("sync.yml's plan runs for a run by hand of an offered kind only, sync needs it, and only the POS steps turn the real API on", () => {
	const text = read("sync.yml");
	assert.deepEqual(jobText(text, "plan").match(/^ {4}if: .*$/gm), [
		`    if: github.event_name == 'workflow_dispatch' && contains(fromJSON('${JSON.stringify(SYNC_KINDS)}'), inputs.kind)`,
	]);
	const sync = jobText(text, "sync");
	assert.match(sync, /^ {4}needs: \[tonight, plan\]$/m);
	assert.match(
		sync,
		/^ {4}if: \S+ !cancelled\(\) && needs\.plan\.result == 'success' && /m,
	);
	assert.deepEqual(
		stepsOf(sync)
			.filter((step) => /^ {10}IPOS_REAL_API: "on"$/m.test(step))
			.map((step) => /^ {6}- name: (.+)$/m.exec(step)?.[1]),
		["Sync the window", "Status"],
	);
	assert.equal(text.match(/IPOS_REAL_API/g).length, 2);
});

// GitHub's ways to start or repeat a run: the CLI, the REST paths, Octokit's methods and the usual ready-made actions.
const STARTS_A_WORKFLOW =
	/\bgh\b[^;]{0,80}?\b(?:workflow["',\s]+run|run["',\s]+rerun)\b|\/dispatches\b|\/rerun\b|rerun-failed-jobs|create(?:Workflow)?Dispatch|reRun(?:Workflow|Job)|uses:.*(?:dispatch|trigger-workflow|workflows\/sync\.ya?ml)/i;

/** Every file below a folder of the repository that a workflow can run: code and shell, no test, no dependency. */
function runnableFiles(folder) {
	return readdirSync(join(ROOT, folder), {
		recursive: true,
		withFileTypes: true,
	})
		.filter(
			(entry) =>
				entry.isFile() &&
				/\.(?:[cm]?[jt]sx?|sh|ps1|ya?ml|json)$/.test(entry.name) &&
				!/\.test\.\w+$/.test(entry.name) &&
				!entry.parentPath.includes("node_modules"),
		)
		.map((entry) => join(entry.parentPath, entry.name));
}

test("no workflow, and no script a workflow runs, starts or repeats another workflow", () => {
	for (const start of [
		"gh workflow run sync.yml",
		"gh -R owner/name run rerun 1 --failed",
		'spawnSync("gh", ["workflow", "run", "sync.yml"])',
		"github.rest.actions.createWorkflowDispatch({})",
		"github.rest.repos.createDispatchEvent({})",
		"github.rest.actions.reRunWorkflowFailedJobs({})",
		"/actions/workflows/1/dispatches",
		"/actions/runs/1/rerun",
		"/actions/runs/1/rerun-failed-jobs",
		"uses: someone/workflow-dispatch@v1",
		"uses: ./.github/workflows/sync.yml",
	]) {
		assert.match(start, STARTS_A_WORKFLOW);
	}
	const files = [
		".github",
		"scripts",
		"apps/jobs/bin",
		"apps/jobs/src",
		"supabase/functions",
		...readdirSync(join(ROOT, "packages")).map(
			(name) => `packages/${name}/src`,
		),
	]
		.filter((folder) => existsSync(join(ROOT, folder)))
		.flatMap(runnableFiles);
	assert.ok(files.length > 100, "the scan reads the code");
	for (const file of files) {
		assert.doesNotMatch(
			readFileSync(file, "utf8"),
			STARTS_A_WORKFLOW,
			`${file} starts or repeats a workflow`,
		);
	}
	// Starting one with the workflow's own token takes this permission; workflows-active.yml enables, it never runs.
	assert.deepEqual(
		readdirSync(WORKFLOWS).filter((file) =>
			/actions["']?:\s*["']?write|write-all/.test(read(file)),
		),
		["workflows-active.yml"],
	);
});

// A push to main applies the migrations to the cloud by itself, so none may turn on a schedule that reaches the POS or
// GitHub. The two switches were built up to 20261201600000; what is newer may redefine them but never use them.
const TURNS_A_SCHEDULE_ON = [
	/(?<!\bfunction\s+(?:"?app"?\.)?"?)\benable_(?:incremental_sync|github_dispatch)"?\s*\(/i,
	/\b(?:update|into)\s+(?:only\s+)?(?:"?app"?\s*\.\s*)?"?(?:incremental_sync|github_dispatch)_settings\b[^;]*\benabled\b(?!"?\s*=\s*false\b)/i,
];

test("no migration turns the incremental sync or the GitHub dispatcher on", () => {
	const turnsOn = (sql) =>
		TURNS_A_SCHEDULE_ON.some((pattern) => pattern.test(sql));
	for (const sql of [
		"select app.enable_incremental_sync('https://example.com');",
		"perform app.enable_github_dispatch ('owner/name');",
		"update app.incremental_sync_settings set enabled = true;",
		"update app.github_dispatch_settings\nset repository = 'a/b', enabled = true;",
		"insert into app.github_dispatch_settings (singleton, enabled) values (true, true);",
	]) {
		assert.ok(turnsOn(sql), sql);
	}
	for (const sql of [
		"select app.disable_incremental_sync();",
		"create or replace function app.enable_github_dispatch(p_repository text)",
		"update app.github_dispatch_settings set enabled = false;",
	]) {
		assert.ok(!turnsOn(sql), sql);
	}
	const migrations = join(ROOT, "supabase", "migrations");
	const newer = readdirSync(migrations).filter(
		(file) => file.endsWith(".sql") && file.slice(0, 14) > "20261201600000",
	);
	assert.ok(newer.length > 0, "the check reads the newer migrations");
	for (const file of newer) {
		assert.ok(
			!turnsOn(readFileSync(join(migrations, file), "utf8")),
			`${file} turns on a schedule that only the owner's word may turn on`,
		);
	}
});
