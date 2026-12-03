// node --test scripts/system-workflows.test.mjs: which jobs run in a system's GitHub Environment (repo split
// step 5), and that each masks the system's variables before it installs or prints anything. The files are read
// as text; nothing reaches GitHub.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findEchoedValues } from "./check-workflow-secrets.mjs";

const WORKFLOWS = fileURLToPath(
	new URL("../.github/workflows", import.meta.url),
);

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

test("a system job that reads a variable masks it with mask-values before installing", () => {
	for (const file of ["sync.yml", "deploy-mini-apps.yml"]) {
		const text = read(file);
		const mask = text.indexOf("run: node scripts/mask-values.mjs SUPABASE_URL");
		const install = text.indexOf("run: pnpm install --frozen-lockfile");
		assert.ok(mask > -1, `${file} does not mask SUPABASE_URL`);
		assert.ok(mask < install, `${file} installs before it masks`);
	}
	assert.match(
		read("deploy-mini-apps.yml"),
		/set \+a\n\s+# .+\n\s+node scripts\/mask-values\.mjs APP_ID ZMP_TOKEN\n/,
	);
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
	"notify-on-failure.yml": "alert",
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
		if (file === "notify-on-failure.yml") continue;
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
