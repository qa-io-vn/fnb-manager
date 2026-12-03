#!/usr/bin/env node
// The release check (docs/test-plan.md section 13.5): the heavy test set that must pass before main moves, on this PC
// or on GitHub, as the owner chose on 2026-12-03 ("support both so we can switch; local is the default for now").
//   node scripts/release-check.mjs [--where local|github] [--ref <branch or sha>] [--only <id,...>] [--skip <id,...>]
//   node scripts/release-check.mjs --where github [--ref <branch>] [--run]
// Where it runs has one source of truth, the repository variable RELEASE_CHECK (local or github; unset means local):
// ci.yml and regression.yml run their heavy jobs on a pull request only when it is github. Here --where wins, then
// RELEASE_CHECK from the shell, then local.
//
// local: checks the ref out (default HEAD) into a throwaway worktree under the OS temp folder, starts a throwaway
// Supabase stack from that worktree's supabase folder (project fnb_release_check, ports 569xx; never the shared stack
// FNB_Managment on 543xx, and it refuses a database on 54322), runs the Regression pack (scripts/regression.mjs) with
// every switch the nightly run sets plus the checks only CI's pull-request jobs run (the Mini App builds for two
// synthetic brands and both apps for the Zalo runtime; pgtap-clock takes the glibc libfaketime from
// PGTAP_CLOCK_LIB), writes report.json and report.md under <os temp>/fnb-release-check/, then stops and removes the
// stack and the worktree, also after a failure or Ctrl+C. Exit 0 only when every step passed.
// github: prints the steps (the variable, the push, the pull request, the report); with --run it pushes the branch and
// opens the pull request itself, with the token from GITHUB_TOKEN or the git credential helper, never printed.
// It never reads .env, never resets a database and never calls the POS, Zalo or a payment provider.

import { spawn, spawnSync } from "node:child_process";
import {
	createWriteStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_LIBS as CLOCK_HOST_LIBS } from "./pgtap-clock.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WINDOWS = process.platform === "win32";
const MINUTE = 60_000;

export const WHERE_VALUES = ["local", "github"];
export const DEFAULT_WHERE = "local";
export const PROJECT_ID = "fnb_release_check";
export const SHARED_PROJECT_ID = "FNB_Managment";
export const SHARED_DATABASE_PORT = 54322;
// 543NN becomes 569NN: the shared stack keeps 543xx, the agents' worktree stacks use 565xx to 567xx
export const SHARED_PORT_RANGE = [54300, 54399];
export const PORT_SHIFT = 2600;
export const THROWAWAY_PORT_RANGE = [56900, 56999];
// the services regression.yml starts without (its "supabase start -x" list)
export const EXCLUDED_SERVICES =
	"studio,imgproxy,edge-runtime,logflare,vector,realtime,supavisor,postgres-meta";
// steps that skip on GitHub too (regression.yml does not set ZALO_LOCAL_DEV); any other skip is a failure here
export const EXPECTED_SKIPS = new Set([
	"e2e-zalo-customer-local",
	"e2e-zalo-staff-local",
]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * The glibc libfaketime the pack's pgtap-clock step copies into the throwaway database container: PGTAP_CLOCK_LIB from
 * the shell (a PC: the file from the Debian or Ubuntu package libfaketime, see docs/test-plan.md section 13.5), else the
 * package's own file on a Linux machine. Answers { path } or { problem }; a run that includes pgtap-clock stops before
 * the checkout on a problem rather than finding out two hours later.
 */
export function clockLibrary(environment = process.env, exists = existsSync) {
	const named = environment.PGTAP_CLOCK_LIB?.trim();
	if (named) {
		return exists(named)
			? { path: named }
			: { problem: `PGTAP_CLOCK_LIB names ${named}, which does not exist` };
	}
	const onHost = CLOCK_HOST_LIBS.find((path) => exists(path));
	if (onHost) return { path: onHost };
	return {
		problem:
			"no glibc libfaketime.so.1 for the pgtap-clock step: set PGTAP_CLOCK_LIB to the file from the Debian or Ubuntu package libfaketime (docs/test-plan.md section 13.5), or --skip pgtap-clock for a partial run",
	};
}

/**
 * The Regression pack's environment on the throwaway stack: every switch regression.yml's pack job sets (its env block,
 * kept equal by release-check.test.mjs), the stack's addresses and keys, and the throwaway stack's database and mail for
 * the suites whose defaults name the shared stack.
 */
export function packEnvironment({
	databaseUrl,
	apiUrl,
	publishable,
	secret,
	mailPort,
	clockLib,
	maxWorkers = "2",
}) {
	return {
		// what regression.yml sets for the nightly pack
		DATABASE_URL: databaseUrl,
		PARITY_POSTGRES: "1",
		LOYALTY_INTEGRATION: "1",
		NOTIFY_INTEGRATION: "1",
		ZALO_INTEGRATION: "1",
		DATAPACK_INTEGRATION: "1",
		PGTAP_CLOCK: "1",
		REGRESSION_MAX_WORKERS: maxWorkers,
		// regression.yml installs libfaketime on the runner; here pgtap-clock.mjs is handed the file
		...(clockLib ? { PGTAP_CLOCK_LIB: clockLib } : {}),
		SUPABASE_URL: apiUrl,
		SUPABASE_PUBLISHABLE_KEY: publishable,
		SUPABASE_SECRET_KEY: secret,
		// the defaults some suites fall back to name the shared stack: these name the throwaway one
		E2E_DATABASE_URL: databaseUrl,
		...(mailPort ? { E2E_MAIL_URL: `http://127.0.0.1:${mailPort}` } : {}),
	};
}

/** Whether a run with these --only and --skip includes the step. */
export function includesStep(options, id) {
	return (!options.only || options.only.has(id)) && !options.skip.has(id);
}

const USAGE = [
	"usage: node scripts/release-check.mjs [--where local|github] [--ref <branch or sha>] [--only <id,...>] [--skip <id,...>] [--run]",
	"  --where  local (this PC, a throwaway stack) or github (a pull request); default RELEASE_CHECK from the shell, else local",
	"  --ref    what to test: a branch, tag or commit (default HEAD; github mode needs a branch)",
	"  --only, --skip  step ids (node scripts/regression.mjs --list, plus mini-app-builds, mini-app-zalo-runtime, mini-app-zalo-runtime-staff and mini-app-development-probe)",
	"  --run    github mode only: push the branch and open the pull request instead of printing the steps",
].join("\n");

// ---------------------------------------------------------------------------------------------------------------
// Arguments and the switch

export function parseArguments(argv) {
	const options = {
		where: null,
		ref: null,
		only: null,
		skip: new Set(),
		run: false,
		help: false,
	};
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		const value = () => {
			const next = argv[index + 1];
			if (next === undefined || next.startsWith("--")) {
				throw new Error(`${argument} needs a value`);
			}
			index += 1;
			return next;
		};
		const ids = () =>
			new Set(
				value()
					.split(",")
					.map((id) => id.trim())
					.filter(Boolean),
			);
		if (argument === "--") continue;
		if (argument === "--where") options.where = value();
		else if (argument.startsWith("--where="))
			options.where = argument.slice("--where=".length);
		else if (argument === "--ref") options.ref = value();
		else if (argument === "--only") options.only = ids();
		else if (argument === "--skip") options.skip = ids();
		else if (argument === "--run") options.run = true;
		else if (argument === "--help" || argument === "-h") options.help = true;
		else throw new Error(`unknown argument ${argument}`);
	}
	return options;
}

function normalise(value) {
	return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Where the release check runs: --where, else RELEASE_CHECK from the environment, else local. Both compare as GitHub's
 * expressions do (case does not matter); an empty RELEASE_CHECK counts as unset; anything else is refused rather than
 * guessed.
 */
export function resolveWhere(flag, environment = process.env) {
	if (flag !== null && flag !== undefined) {
		const where = normalise(flag);
		if (!WHERE_VALUES.includes(where)) {
			throw new Error(
				`--where must be local or github, not ${JSON.stringify(flag)}`,
			);
		}
		return { where, source: "--where" };
	}
	const variable = normalise(environment.RELEASE_CHECK);
	if (variable === "") return { where: DEFAULT_WHERE, source: "default" };
	if (!WHERE_VALUES.includes(variable)) {
		throw new Error(
			`RELEASE_CHECK must be local or github (or unset), not ${JSON.stringify(environment.RELEASE_CHECK)}`,
		);
	}
	return { where: variable, source: "RELEASE_CHECK" };
}

// ---------------------------------------------------------------------------------------------------------------
// The throwaway stack's configuration and its guards

function shiftPort(port) {
	return port >= SHARED_PORT_RANGE[0] && port <= SHARED_PORT_RANGE[1]
		? port + PORT_SHIFT
		: port;
}

/** The ports of supabase/config.toml by section: api, db, db.pooler, studio, local_smtp (or inbucket). */
export function configPorts(text) {
	const ports = {};
	let section = "";
	for (const line of text.split(/\r?\n/)) {
		const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
		if (header) {
			section = header[1].trim();
			continue;
		}
		const port = /^\s*(port|shadow_port)\s*=\s*(\d+)\s*$/.exec(line);
		if (port) {
			const key = port[1] === "shadow_port" ? `${section}.shadow` : section;
			ports[key] = Number(port[2]);
		}
	}
	return ports;
}

export function configProjectId(text) {
	const match = /^[ \t]*project_id[ \t]*=[ \t]*"([^"]*)"[ \t]*\r?$/m.exec(text);
	return match ? match[1] : null;
}

/**
 * The ref's supabase/config.toml made into the throwaway stack's: project_id fnb_release_check and every 543NN port
 * (set or commented out) moved to 569NN; nothing else changes. Refused when the result would still name the shared
 * stack.
 */
export function rewriteConfig(text) {
	const projectLines = text.match(/^[ \t]*project_id[ \t]*=.*$/gm) ?? [];
	if (projectLines.length !== 1) {
		throw new Error(
			`supabase/config.toml must hold one project_id line, found ${projectLines.length}`,
		);
	}
	const rewritten = text
		.replace(/^([ \t]*project_id[ \t]*=[ \t]*)"[^"]*"/m, `$1"${PROJECT_ID}"`)
		.replace(
			/^([ \t]*#?[ \t]*[a-z0-9_]*port[ \t]*=[ \t]*)(\d+)/gm,
			(_, head, port) => `${head}${shiftPort(Number(port))}`,
		);
	const ports = configPorts(rewritten);
	assertThrowawayStack({
		projectId: configProjectId(rewritten),
		databasePort: ports.db,
	});
	return { text: rewritten, ports };
}

function urlPort(url) {
	const parsed = new URL(url);
	if (parsed.port) return Number(parsed.port);
	return parsed.protocol.startsWith("postgres") ? 5432 : 80;
}

/**
 * The guard before anything starts, runs or is removed: the project is the throwaway one, never the shared stack; the
 * database port is in 569xx and never 54322; a database or API URL, when given, is a loopback address on a 569xx port.
 */
export function assertThrowawayStack({
	projectId,
	databasePort,
	databaseUrl,
	apiUrl,
}) {
	if (
		typeof projectId !== "string" ||
		projectId.toLowerCase() !== PROJECT_ID.toLowerCase()
	) {
		throw new Error(
			`refusing: the stack's project is ${JSON.stringify(projectId)}, not the throwaway ${PROJECT_ID}`,
		);
	}
	const inRange = (port) =>
		Number.isInteger(port) &&
		port >= THROWAWAY_PORT_RANGE[0] &&
		port <= THROWAWAY_PORT_RANGE[1];
	const check = (port, what) => {
		if (port === SHARED_DATABASE_PORT) {
			throw new Error(
				`refusing: ${what} is port ${SHARED_DATABASE_PORT}, the shared stack's database`,
			);
		}
		if (!inRange(port)) {
			throw new Error(
				`refusing: ${what} is port ${port}, outside the throwaway range ${THROWAWAY_PORT_RANGE.join("-")}`,
			);
		}
	};
	check(databasePort, "the database");
	for (const [url, what] of [
		[databaseUrl, "DATABASE_URL"],
		[apiUrl, "the API URL"],
	]) {
		if (url === undefined) continue;
		let host;
		try {
			host = new URL(url).hostname;
		} catch {
			throw new Error(`refusing: ${what} is not a URL`);
		}
		if (!LOOPBACK_HOSTS.has(host)) {
			throw new Error(`refusing: ${what} is not a loopback address`);
		}
		check(urlPort(url), what);
	}
}

/** `supabase status -o env` as an object (the values hold keys: never print them). */
export function parseStatus(output) {
	const values = {};
	for (const line of output.split(/\r?\n/)) {
		const match = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
		if (match) values[match[1]] = match[2];
	}
	return values;
}

// ---------------------------------------------------------------------------------------------------------------
// The checks only CI's pull-request jobs run (the Regression pack runs everything else of them)

/** ci.yml's "Build the customer Mini App for the Zalo runtime" step, command for command. */
function zaloRuntimeCommands(root, config) {
	const generated = join(
		root,
		"apps",
		"zalo-customer",
		"node_modules",
		".cache",
		"app-config",
		"zalo-brand-1.json",
	);
	const commands = [
		{
			command: "pnpm",
			args: [
				"--filter",
				"@fnb/zalo-mini",
				"app-config",
				"--config",
				config,
				"--brand",
				"brand-1",
				"--app",
				"customer",
				"--out",
				generated,
			],
		},
	];
	for (const ordering of ["off", "on"]) {
		commands.push({
			command: "pnpm",
			args: [
				"--filter",
				"@fnb/zalo-customer",
				"exec",
				"vite",
				"build",
				"--outDir",
				`dist/zalo-${ordering}`,
				"--emptyOutDir",
			],
			environment: {
				MINI_APP_CONFIG: generated,
				VITE_ZALO_RUNTIME: "zalo",
				VITE_BRAND_KEY: "brand-1",
				VITE_SUPABASE_URL: "https://example.invalid",
				VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
				VITE_MINI_APP_STAGE: "testing",
				VITE_ORDERING: ordering,
			},
		});
	}
	commands.push({
		command: "node",
		args: [
			"packages/zalo-mini/scripts/check-budget.mjs",
			"--app",
			"apps/zalo-customer",
			"--dist",
			"dist/zalo-off",
			"--dist",
			"dist/zalo-on",
		],
	});
	return commands;
}

/** ci.yml's "Build the staff Mini App for the Zalo runtime" step, command for command. */
function staffZaloRuntimeCommands(root, config) {
	const generated = join(
		root,
		"apps",
		"zalo-staff",
		"node_modules",
		".cache",
		"app-config",
		"zalo-brand-1.json",
	);
	return [
		{
			command: "pnpm",
			args: [
				"--filter",
				"@fnb/zalo-mini",
				"app-config",
				"--config",
				config,
				"--brand",
				"brand-1",
				"--app",
				"staff",
				"--out",
				generated,
			],
		},
		{
			command: "pnpm",
			args: [
				"--filter",
				"@fnb/zalo-staff",
				"exec",
				"vite",
				"build",
				"--outDir",
				"dist/zalo",
				"--emptyOutDir",
			],
			environment: {
				MINI_APP_CONFIG: generated,
				VITE_ZALO_RUNTIME: "zalo",
				VITE_BRAND_KEY: "brand-1",
				VITE_SUPABASE_URL: "https://example.invalid",
				VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
				VITE_MINI_APP_STAGE: "testing",
			},
		},
		{
			command: "node",
			args: [
				"packages/zalo-mini/scripts/check-budget.mjs",
				"--app",
				"apps/zalo-staff",
				"--dist",
				"dist/zalo",
			],
		},
	];
}

/**
 * ci.yml's mini-apps job before its browser checks: both Mini Apps for two synthetic brands, both apps for the Zalo
 * runtime (G-107), and a Development build. release-check.test.mjs keeps every check-budget call of that job here.
 */
export function ciOnlySteps(root) {
	const config = join(
		root,
		"packages",
		"zalo-mini",
		"config",
		"synthetic-brands.json",
	);
	const builds = [];
	for (const app of ["staff", "customer"]) {
		const generated = join(
			root,
			"apps",
			`zalo-${app}`,
			"node_modules",
			".cache",
			"app-config",
		);
		for (const brand of ["brand-1", "brand-2"]) {
			const out = join(generated, `${brand}.json`);
			builds.push({
				command: "pnpm",
				args: [
					"--filter",
					"@fnb/zalo-mini",
					"app-config",
					"--config",
					config,
					"--brand",
					brand,
					"--app",
					app,
					"--out",
					out,
				],
			});
			builds.push({
				command: "pnpm",
				args: [
					"--filter",
					`@fnb/zalo-${app}`,
					"exec",
					"vite",
					"build",
					"--outDir",
					`dist/${brand}`,
					"--emptyOutDir",
				],
				environment: { MINI_APP_CONFIG: out, VITE_MINI_APP_STAGE: "testing" },
			});
		}
		builds.push({
			command: "pnpm",
			args: [
				"--filter",
				"@fnb/zalo-mini",
				"app-config",
				"--compare",
				join(generated, "brand-1.json"),
				join(generated, "brand-2.json"),
			],
		});
		builds.push({
			command: "node",
			args: [
				"packages/zalo-mini/scripts/check-budget.mjs",
				"--app",
				`apps/zalo-${app}`,
				"--dist",
				"dist/brand-1",
				"--dist",
				"dist/brand-2",
			],
		});
	}
	return [
		{
			id: "mini-app-builds",
			title:
				"Both Mini Apps built for two synthetic brands from configuration, within the budgets (ci.yml mini-apps)",
			level: "build",
			timeout: 30 * MINUTE,
			commands: builds,
		},
		{
			// G-107: a Zalo-runtime build loads the real SDK (through the shim in packages/zalo-mini/src/sdk) where the
			// builds above load the mocked one; synthetic values only, no real ids or keys
			id: "mini-app-zalo-runtime",
			title:
				"The customer Mini App built for the Zalo runtime, loyalty and ordering, within the first-load budget (ci.yml mini-apps, G-107)",
			level: "build",
			timeout: 20 * MINUTE,
			commands: zaloRuntimeCommands(root, config),
		},
		{
			// G-107 for the staff app: English, the rarely seen entry screens and the till screens' texts load on demand
			id: "mini-app-zalo-runtime-staff",
			title:
				"The staff Mini App built for the Zalo runtime within the first-load budget (ci.yml mini-apps, G-107)",
			level: "build",
			timeout: 15 * MINUTE,
			commands: staffZaloRuntimeCommands(root, config),
		},
		{
			id: "mini-app-development-probe",
			title:
				"A Development build carries the probe screen the Testing builds refuse (ci.yml mini-apps)",
			level: "build",
			timeout: 10 * MINUTE,
			commands: [
				{
					command: "pnpm",
					args: [
						"--filter",
						"@fnb/zalo-customer",
						"exec",
						"vite",
						"build",
						"--outDir",
						"dist/development",
						"--emptyOutDir",
					],
					environment: { VITE_MINI_APP_STAGE: "development" },
				},
				{
					check: () =>
						folderContains(
							join(root, "apps", "zalo-customer", "dist", "development"),
							"phone-probe",
						)
							? null
							: "the Development build holds no phone-probe",
				},
			],
		},
	];
}

function folderContains(folder, text) {
	if (!existsSync(folder)) return false;
	for (const entry of readdirSync(folder)) {
		const path = join(folder, entry);
		if (statSync(path).isDirectory()) {
			if (folderContains(path, text)) return true;
		} else if (readFileSync(path, "latin1").includes(text)) {
			return true;
		}
	}
	return false;
}

// ---------------------------------------------------------------------------------------------------------------
// The report

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** Test counts read from a step's log: Vitest, Playwright, pg_prove (pgTAP), node:test and Deno; null when none. */
export function parseTestCounts(log) {
	const counts = { passed: 0, failed: 0, skipped: 0 };
	let found = false;
	const add = (key, value) => {
		counts[key] += Number(value);
		found = true;
	};
	for (const raw of log.split(/\r?\n/)) {
		const line = raw.replace(ANSI, "").trim();
		let match = /^Tests\s+(.*)\(\d+\)$/.exec(line);
		if (match) {
			// Vitest: "Tests  2 failed | 40 passed | 1 skipped (43)"
			for (const part of match[1].split("|")) {
				const piece = /(\d+)\s+(passed|failed|skipped|todo)/.exec(part);
				if (piece) add(piece[2] === "todo" ? "skipped" : piece[2], piece[1]);
			}
			continue;
		}
		match = /^Files=\d+,\s*Tests=(\d+)/.exec(line);
		if (match) {
			// pg_prove: "Files=228, Tests=21329, ..." (failures are named on "Failed n/m subtests" lines)
			add("passed", match[1]);
			continue;
		}
		match = /^Failed (\d+)\/\d+ subtests/.exec(line);
		if (match) {
			counts.passed -= Number(match[1]);
			add("failed", match[1]);
			continue;
		}
		match = /^# (pass|fail|skipped) (\d+)$/.exec(line);
		if (match) {
			// node:test
			add(
				match[1] === "pass"
					? "passed"
					: match[1] === "fail"
						? "failed"
						: "skipped",
				match[2],
			);
			continue;
		}
		match =
			/^(?:ok|FAILED) \| (\d+) passed(?: \(\d+ steps?\))? \| (\d+) failed/.exec(
				line,
			);
		if (match) {
			// Deno
			add("passed", match[1]);
			add("failed", match[2]);
			continue;
		}
		match =
			/^(\d+) (passed|failed|skipped|flaky|did not run)(?: \([\d.]+m?s?\))?$/.exec(
				line,
			);
		if (match) {
			// Playwright: "164 passed (5.2m)", "2 failed", "3 skipped", "1 flaky"
			const key =
				match[2] === "flaky"
					? "passed"
					: match[2] === "did not run"
						? "skipped"
						: match[2];
			add(key, match[1]);
		}
	}
	return found ? counts : null;
}

/** The release check's report from the step results (regression.mjs's report rows and the CI-only steps). */
export function buildReport({
	ref,
	commit,
	where,
	startedAt,
	finishedAt,
	steps,
	filtered,
}) {
	const rows = steps.map((step) => {
		const unexpectedSkip =
			step.result === "skip" && !EXPECTED_SKIPS.has(step.id);
		return { ...step, unexpectedSkip };
	});
	const counts = {
		pass: rows.filter((row) => row.result === "pass").length,
		fail: rows.filter((row) => row.result === "fail").length,
		skip: rows.filter((row) => row.result === "skip").length,
		unexpectedSkip: rows.filter((row) => row.unexpectedSkip).length,
	};
	const tests = { passed: 0, failed: 0, skipped: 0 };
	for (const row of rows) {
		if (!row.tests) continue;
		for (const key of Object.keys(tests)) tests[key] += row.tests[key];
	}
	const ok =
		rows.length > 0 && counts.fail === 0 && counts.unexpectedSkip === 0;
	return {
		kind: "release-check",
		where,
		ref,
		commit,
		startedAt,
		finishedAt,
		filtered: Boolean(filtered),
		ok,
		counts,
		tests,
		failures: rows
			.filter((row) => row.result === "fail" || row.unexpectedSkip)
			.map((row) => ({
				id: row.id,
				title: row.title,
				note: row.note ?? "",
				log: row.log ?? null,
			})),
		steps: rows,
	};
}

export function exitCode(report) {
	return report.ok ? 0 : 1;
}

function duration(milliseconds) {
	const seconds = Math.round((milliseconds ?? 0) / 1000);
	return seconds < 60
		? `${seconds} s`
		: `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export function reportMarkdown(report) {
	const cell = (text) =>
		String(text ?? "")
			.replace(/\|/g, "\\|")
			.replace(/\r?\n/g, " ");
	const tests = (row) =>
		row.tests
			? `${row.tests.passed} passed, ${row.tests.failed} failed, ${row.tests.skipped} skipped`
			: "";
	const lines = [
		`# Release check (${report.where}): ${report.ok ? "green" : "RED"}`,
		"",
		`Ref ${report.ref} (${report.commit ?? "unknown commit"}), ${report.startedAt} to ${report.finishedAt}.`,
		`Steps: ${report.counts.pass} passed, ${report.counts.fail} failed, ${report.counts.skip} skipped (${report.counts.unexpectedSkip} not expected).`,
		`Tests read from the logs: ${report.tests.passed} passed, ${report.tests.failed} failed, ${report.tests.skipped} skipped.`,
	];
	if (report.filtered)
		lines.push(
			"",
			"Filtered with --only or --skip: a partial run, not a release check.",
		);
	if (report.failures.length > 0) {
		lines.push("", "## Failures", "");
		for (const failure of report.failures) {
			lines.push(
				`- ${failure.id}: ${failure.title}${failure.note ? ` (${failure.note})` : ""}${failure.log ? `; log ${failure.log}` : ""}`,
			);
		}
	}
	lines.push(
		"",
		"## Steps",
		"",
		"| step | result | duration | tests | note |",
		"| --- | --- | --- | --- | --- |",
	);
	for (const row of report.steps) {
		const result = row.unexpectedSkip ? "skip (not expected)" : row.result;
		lines.push(
			`| ${cell(row.id)} | ${result} | ${duration(row.durationMs)} | ${tests(row)} | ${cell(row.note)} |`,
		);
	}
	return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// GitHub mode

/** owner/name from the origin URL (https or ssh), else GITHUB_REPOSITORY. */
export function repositoryFromRemote(url, environment = process.env) {
	const match = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(
		url ?? "",
	);
	if (match) return `${match[1]}/${match[2]}`;
	if (environment.GITHUB_REPOSITORY) return environment.GITHUB_REPOSITORY;
	throw new Error(
		"cannot tell the GitHub repository from the origin remote; set GITHUB_REPOSITORY",
	);
}

export function githubSteps({ repository, branch, commit }) {
	const target = branch ?? "<branch>";
	return [
		`Release check on GitHub for ${target}${commit ? ` (${commit})` : ""}:`,
		`1. The repository variable RELEASE_CHECK must be github, or a pull request runs the quick gates only: https://github.com/${repository}/settings/variables/actions (Actions variables; unset or local keeps the check on the PC).`,
		`2. Push the branch: git push origin ${target}`,
		`3. Open the pull request to main: https://github.com/${repository}/compare/main...${target}?expand=1 (or node scripts/release-check.mjs --where github --ref ${target} --run)`,
		`4. Wait for CI's full jobs and the Regression pack on the merge result (about 70 to 85 minutes): https://github.com/${repository}/actions?query=branch%3A${encodeURIComponent(target)}; the pack's report is the run's regression-report artifact.`,
		`5. Only when both are green, fast-forward main to the tested commit: git push origin ${commit ?? "<tested commit>"}:main`,
		"6. Then read the report of main: node scripts/test-report.mjs",
	];
}

/**
 * Opens (or finds) the pull request of `branch` into main and reads RELEASE_CHECK. `request` is fetch; the token goes
 * only into the Authorization header and is never returned or logged.
 */
export async function openPullRequest({
	request,
	token,
	repository,
	branch,
	title,
}) {
	if (!token)
		throw new Error(
			"no GitHub token: set GITHUB_TOKEN or sign in with the git credential helper",
		);
	const api = `https://api.github.com/repos/${repository}`;
	const call = async (path, init = {}) => {
		const response = await request(`${api}${path}`, {
			...init,
			headers: {
				Accept: "application/vnd.github+json",
				Authorization: `Bearer ${token}`,
				"X-GitHub-Api-Version": "2022-11-28",
				...(init.body ? { "Content-Type": "application/json" } : {}),
			},
		});
		return {
			status: response.status,
			body:
				response.status === 204
					? null
					: await response.json().catch(() => null),
		};
	};
	const notes = [];
	const variable = await call("/actions/variables/RELEASE_CHECK");
	const value =
		variable.status === 200 ? normalise(variable.body?.value) : null;
	if (value === null) {
		notes.push(
			`could not read the repository variable RELEASE_CHECK (GitHub answered ${variable.status}); unless it is github, the pull request runs the quick gates only`,
		);
	} else if (value !== "github") {
		notes.push(
			`the repository variable RELEASE_CHECK is ${JSON.stringify(value || "(empty)")}: the pull request runs the quick gates only; set it to github first`,
		);
	}
	const owner = repository.split("/")[0];
	const open = await call(
		`/pulls?state=open&base=main&head=${encodeURIComponent(`${owner}:${branch}`)}`,
	);
	if (open.status !== 200)
		throw new Error(
			`GitHub answered ${open.status} when listing pull requests`,
		);
	if (Array.isArray(open.body) && open.body.length > 0) {
		return { url: open.body[0].html_url, created: false, notes };
	}
	const created = await call("/pulls", {
		method: "POST",
		body: JSON.stringify({
			title,
			head: branch,
			base: "main",
			body: "The release check on GitHub (docs/test-plan.md section 13.5): CI's full jobs and the Regression pack run on the merge result; main moves by a fast-forward to the tested commit only when both are green.",
		}),
	});
	if (created.status !== 201)
		throw new Error(
			`GitHub answered ${created.status} when opening the pull request`,
		);
	return { url: created.body.html_url, created: true, notes };
}

function gitToken() {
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

function git(args, options = {}) {
	const result = spawnSync("git", args, {
		cwd: ROOT,
		encoding: "utf8",
		...options,
	});
	if (result.status !== 0) {
		throw new Error(
			`git ${args[0]} failed: ${(result.stderr ?? "").trim().split(/\r?\n/).pop()}`,
		);
	}
	return (result.stdout ?? "").trim();
}

async function runGithub(options) {
	const commit = git([
		"rev-parse",
		"--verify",
		`${options.ref ?? "HEAD"}^{commit}`,
	]);
	let branch = options.ref;
	if (branch === null) {
		branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
	}
	const isBranch =
		spawnSync(
			"git",
			["show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
			{ cwd: ROOT },
		).status === 0;
	const repository = repositoryFromRemote(
		spawnSync("git", ["remote", "get-url", "origin"], {
			cwd: ROOT,
			encoding: "utf8",
		}).stdout?.trim(),
	);
	const shortCommit = commit.slice(0, 12);
	if (!options.run) {
		process.stdout.write(
			`${githubSteps({ repository, branch: isBranch ? branch : null, commit: shortCommit }).join("\n")}\n`,
		);
		if (!isBranch || branch === "main") {
			process.stdout.write(
				`\n${branch} is not a release branch: a pull request to main needs a branch other than main (git switch -c <name> ${shortCommit}).\n`,
			);
		}
		return 0;
	}
	if (!isBranch || branch === "main" || branch === "HEAD") {
		throw new Error(
			"--run needs a local branch other than main (--ref <branch>)",
		);
	}
	process.stdout.write(`git push origin ${branch}\n`);
	const push = spawnSync("git", ["push", "origin", `${branch}:${branch}`], {
		cwd: ROOT,
		stdio: "inherit",
	});
	if (push.status !== 0) throw new Error("git push failed");
	const result = await openPullRequest({
		request: fetch,
		token: gitToken(),
		repository,
		branch,
		title: git(["log", "-1", "--format=%s", commit]).slice(0, 200),
	});
	for (const note of result.notes) process.stdout.write(`note: ${note}\n`);
	process.stdout.write(
		`${result.created ? "Opened" : "Already open"}: ${result.url}\n`,
	);
	process.stdout.write(
		`${githubSteps({ repository, branch, commit: shortCommit }).slice(4).join("\n")}\n`,
	);
	return 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Local mode

function quote(value) {
	return /[\s"&|<>^()%!]/.test(value)
		? `"${value.replace(/"/g, '""')}"`
		: value;
}

function spawnCommand(command, args, { cwd, env }) {
	return WINDOWS
		? spawn(
				quote(command),
				args.map((value) => quote(String(value))),
				{ cwd, env, shell: true, windowsHide: true },
			)
		: spawn(command, args, { cwd, env });
}

function runCommand({
	command,
	args,
	cwd,
	env,
	log,
	timeout = 20 * MINUTE,
	echo = true,
}) {
	const banner = `$ ${command} ${args.join(" ")}\n`;
	if (echo) process.stdout.write(banner);
	log?.write(banner);
	return new Promise((resolve) => {
		const child = spawnCommand(command, args, { cwd, env });
		let output = "";
		const collect = (chunk) => {
			const text = chunk.toString();
			if (echo) process.stdout.write(text);
			log?.write(text);
			output = (output + text).slice(-4 * 1024 * 1024);
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		const timer = setTimeout(() => {
			collect(
				`\nrelease-check: timed out after ${Math.round(timeout / MINUTE)} min\n`,
			);
			if (WINDOWS)
				spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
					stdio: "ignore",
				});
			else child.kill("SIGTERM");
		}, timeout);
		child.on("error", (error) =>
			collect(
				`\nrelease-check: could not start ${command}: ${error.message}\n`,
			),
		);
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ code: code ?? 1, output });
		});
	});
}

/** Synchronous, quiet, for setup and clean-up; the output is returned, never printed (status holds keys). */
function runQuiet(command, args, { cwd, env, timeout = 10 * MINUTE }) {
	const result = WINDOWS
		? spawnSync(
				quote(command),
				args.map((value) => quote(String(value))),
				{ cwd, env, encoding: "utf8", shell: true, windowsHide: true, timeout },
			)
		: spawnSync(command, args, { cwd, env, encoding: "utf8", timeout });
	return {
		code: result.status ?? 1,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? "",
	};
}

function hasCommand(command) {
	const probe = WINDOWS
		? spawnSync("where", [command], { stdio: "ignore", shell: true })
		: spawnSync("sh", ["-c", `command -v ${command}`], { stdio: "ignore" });
	return probe.status === 0;
}

// Never carried into the throwaway run: switches that reach a real system, and a shell's own stack addresses.
const DROPPED_VARIABLES = [
	"LIVE",
	"LIVE_TENANT",
	"LIVE_ACCEPTANCE",
	"LIVE_REFERENCE_SHEET",
	"E2E_TUNNEL",
	"LOYALTY_FAST_LANE",
	"POS_ACCOUNTS_JSON",
	"IPOS_APP_KEY",
	"SUPABASE_ACCESS_TOKEN",
	"SUPABASE_DB_URL",
	"ZALO_LOCAL_DEV",
	"E2E_LOGIN_EMAIL",
	"E2E_LOGIN_PASSWORD",
	"E2E_TENANT_SLUG",
];

function baseEnvironment() {
	const environment = { ...process.env };
	for (const name of DROPPED_VARIABLES) delete environment[name];
	environment.SUPABASE_PROJECT_ID = PROJECT_ID;
	environment.IPOS_REAL_API = "off";
	return environment;
}

async function runLocal(options) {
	const commit = git([
		"rev-parse",
		"--verify",
		`${options.ref ?? "HEAD"}^{commit}`,
	]);
	const ref = options.ref ?? git(["rev-parse", "--abbrev-ref", "HEAD"]);
	const startedAt = new Date();
	const reportDir = join(
		tmpdir(),
		"fnb-release-check",
		`${startedAt.toISOString().replace(/[:.]/g, "-")}-${commit.slice(0, 8)}`,
	);
	mkdirSync(reportDir, { recursive: true });
	// a short path: pnpm's store paths are long and Windows counts 260 characters
	const temporary = mkdtempSync(join(tmpdir(), "fnbrc-"));
	const checkout = join(temporary, "r");
	const pnpm = hasCommand("pnpm")
		? { command: "pnpm", prefix: [] }
		: { command: "npx", prefix: ["-y", "pnpm@9.15.3"] };
	// every supabase command passes the guard first: the checkout's config must name the throwaway project and ports
	const supabase = (...args) => {
		const config = readFileSync(
			join(checkout, "supabase", "config.toml"),
			"utf8",
		);
		assertThrowawayStack({
			projectId: configProjectId(config),
			databasePort: configPorts(config).db,
		});
		return [pnpm.command, [...pnpm.prefix, "exec", "supabase", ...args]];
	};
	let environment = baseEnvironment();
	let stackStarted = false;
	let cleaned = false;

	const cleanUp = () => {
		if (cleaned) return;
		cleaned = true;
		process.stdout.write("\n==> Removing the throwaway stack and worktree\n");
		if (stackStarted) {
			try {
				// the guard runs before the stop too: it removes volumes, so it must only ever name the throwaway project
				const [command, args] = supabase("stop", "--no-backup");
				const stopped = runQuiet(command, args, {
					cwd: checkout,
					env: environment,
					timeout: 5 * MINUTE,
				});
				process.stdout.write(
					`    supabase stop --no-backup (${PROJECT_ID}): exit ${stopped.code}\n`,
				);
			} catch (error) {
				process.stderr.write(
					`    no stop: ${error instanceof Error ? error.message : String(error)}\n`,
				);
			}
		}
		spawnSync("git", ["worktree", "remove", "--force", checkout], {
			cwd: ROOT,
			stdio: "ignore",
		});
		spawnSync("git", ["worktree", "prune"], { cwd: ROOT, stdio: "ignore" });
		rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
		process.stdout.write(`    removed ${temporary}\n`);
	};
	const interrupted = (signal) => {
		process.stdout.write(`\nrelease-check: ${signal}, cleaning up\n`);
		try {
			cleanUp();
		} finally {
			process.exit(130);
		}
	};
	process.once("SIGINT", interrupted);
	process.once("SIGTERM", interrupted);

	const steps = [];
	const setupLog = createWriteStream(join(reportDir, "00-setup.log"));
	const setupStep = async (id, title, run) => {
		process.stdout.write(`\n==> ${id}: ${title}\n`);
		const began = Date.now();
		const problem = await run();
		const row = {
			id,
			title,
			level: "setup",
			result: problem ? "fail" : "pass",
			durationMs: Date.now() - began,
			note: problem ?? "",
			log: join(reportDir, "00-setup.log"),
		};
		steps.push(row);
		if (problem) throw new Error(`${id}: ${problem}`);
	};
	let clockLib = null;
	try {
		if (includesStep(options, "pgtap-clock")) {
			await setupStep(
				"clock-library",
				"the glibc libfaketime for the pack's pgtap-clock step (PGTAP_CLOCK_LIB)",
				() => {
					const found = clockLibrary();
					if (found.problem) return found.problem;
					clockLib = found.path;
					setupLog.write(`libfaketime ${clockLib}\n`);
					return null;
				},
			);
		}
		await setupStep(
			"checkout",
			`the ref ${ref} (${commit.slice(0, 12)}) in a throwaway worktree, LF line endings`,
			() => {
				// LF as on GitHub, so Biome and the wording sheets see the committed bytes
				const added = spawnSync(
					"git",
					[
						"-c",
						"core.autocrlf=false",
						"-c",
						"core.eol=lf",
						"worktree",
						"add",
						"--detach",
						checkout,
						commit,
					],
					{ cwd: ROOT, encoding: "utf8" },
				);
				setupLog.write(added.stdout + added.stderr);
				return added.status === 0 ? null : "git worktree add failed";
			},
		);
		const configFile = join(checkout, "supabase", "config.toml");
		let ports;
		await setupStep(
			"stack-config",
			`supabase/config.toml rewritten to ${PROJECT_ID} on 569xx ports`,
			() => {
				const rewritten = rewriteConfig(readFileSync(configFile, "utf8"));
				writeFileSync(configFile, rewritten.text);
				ports = rewritten.ports;
				setupLog.write(`ports ${JSON.stringify(ports)}\n`);
				return null;
			},
		);
		await setupStep("install", "pnpm install --frozen-lockfile", async () => {
			const result = await runCommand({
				command: pnpm.command,
				args: [...pnpm.prefix, "install", "--frozen-lockfile"],
				cwd: checkout,
				env: environment,
				log: setupLog,
				timeout: 30 * MINUTE,
			});
			return result.code === 0 ? null : `exit ${result.code}`;
		});
		await setupStep(
			"stack-start",
			`a fresh throwaway stack (supabase start -x ${EXCLUDED_SERVICES})`,
			async () => {
				// a leftover of an earlier interrupted run goes first, so the stack is fresh
				const [stopCommand, stopArgs] = supabase("stop", "--no-backup");
				runQuiet(stopCommand, stopArgs, {
					cwd: checkout,
					env: environment,
					timeout: 5 * MINUTE,
				});
				stackStarted = true;
				const [command, args] = supabase("start", "-x", EXCLUDED_SERVICES);
				const result = await runCommand({
					command,
					args,
					cwd: checkout,
					env: environment,
					log: setupLog,
					timeout: 30 * MINUTE,
					echo: false,
				});
				return result.code === 0
					? null
					: `supabase start: exit ${result.code} (see the setup log)`;
			},
		);
		await setupStep(
			"stack-env",
			"the throwaway stack's addresses for the suites and apps/web/.env.local",
			() => {
				const [command, args] = supabase("status", "-o", "env");
				const status = parseStatus(
					runQuiet(command, args, { cwd: checkout, env: environment }).stdout,
				);
				if (!status.API_URL || !status.DB_URL)
					return "supabase status named no API_URL or DB_URL";
				assertThrowawayStack({
					projectId: PROJECT_ID,
					databasePort: urlPort(status.DB_URL),
					databaseUrl: status.DB_URL,
					apiUrl: status.API_URL,
				});
				const publishable = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
				const secret = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
				if (!publishable || !secret) return "supabase status named no keys";
				writeFileSync(
					join(checkout, "apps", "web", ".env.local"),
					`VITE_SUPABASE_URL=${status.API_URL}\nVITE_SUPABASE_PUBLISHABLE_KEY=${publishable}\n`,
				);
				const mailPort = ports.local_smtp ?? ports.inbucket;
				environment = {
					...environment,
					...packEnvironment({
						databaseUrl: status.DB_URL,
						apiUrl: status.API_URL,
						publishable,
						secret,
						mailPort,
						clockLib,
						maxWorkers: process.env.REGRESSION_MAX_WORKERS ?? "2",
					}),
				};
				setupLog.write(
					`API ${status.API_URL}, database port ${urlPort(status.DB_URL)}, mail port ${mailPort ?? "none"}\n`,
				);
				return null;
			},
		);

		// The Regression pack (the ref's own scripts/regression.mjs), then the checks only CI's pull-request jobs run.
		process.stdout.write("\n==> The Regression pack on the throwaway stack\n");
		const packDir = join(reportDir, "regression");
		const packArgs = ["scripts/regression.mjs", "--report-dir", packDir];
		if (options.only) packArgs.push("--only", [...options.only].join(","));
		if (options.skip.size > 0)
			packArgs.push("--skip", [...options.skip].join(","));
		const pack = await runCommand({
			command: "node",
			args: packArgs,
			cwd: checkout,
			env: environment,
			timeout: 240 * MINUTE,
		});
		const packReport = join(packDir, "report.json");
		if (existsSync(packReport)) {
			for (const row of JSON.parse(readFileSync(packReport, "utf8")).steps) {
				const tests =
					row.log && existsSync(row.log)
						? parseTestCounts(readFileSync(row.log, "utf8"))
						: null;
				steps.push({ ...row, tests });
			}
		} else {
			steps.push({
				id: "regression-pack",
				title: "scripts/regression.mjs",
				level: "pack",
				result: "fail",
				durationMs: 0,
				note: `no report (exit ${pack.code})`,
			});
		}

		const extra = ciOnlySteps(checkout).filter((step) =>
			includesStep(options, step.id),
		);
		for (const step of extra) {
			process.stdout.write(`\n==> ${step.id}: ${step.title}\n`);
			const logFile = join(reportDir, `ci-${step.id}.log`);
			const log = createWriteStream(logFile);
			const began = Date.now();
			let code = 0;
			let output = "";
			for (const entry of step.commands) {
				if (entry.check) {
					const problem = entry.check();
					if (problem) {
						log.write(`${problem}\n`);
						code = code || 1;
					}
					continue;
				}
				const command = entry.command === "pnpm" ? pnpm.command : entry.command;
				const args =
					entry.command === "pnpm"
						? [...pnpm.prefix, ...entry.args]
						: entry.args;
				const result = await runCommand({
					command,
					args,
					cwd: checkout,
					env: { ...environment, ...(entry.environment ?? {}) },
					log,
					timeout: step.timeout,
				});
				output += result.output;
				if (result.code !== 0 && code === 0) code = result.code;
			}
			await new Promise((resolve) => log.end(resolve));
			steps.push({
				id: step.id,
				title: step.title,
				level: step.level,
				result: code === 0 ? "pass" : "fail",
				durationMs: Date.now() - began,
				exitCode: code,
				note: "",
				log: logFile,
				tests: parseTestCounts(output),
			});
		}
	} catch (error) {
		process.stderr.write(
			`release-check: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		if (!steps.some((row) => row.result === "fail")) {
			steps.push({
				id: "release-check",
				title: "the release check itself",
				level: "setup",
				result: "fail",
				durationMs: 0,
				note: error instanceof Error ? error.message : String(error),
			});
		}
	} finally {
		await new Promise((resolve) => setupLog.end(resolve));
		try {
			cleanUp();
		} catch (error) {
			process.stderr.write(
				`release-check: clean-up: ${error instanceof Error ? error.message : String(error)}\n`,
			);
		}
		process.removeListener("SIGINT", interrupted);
		process.removeListener("SIGTERM", interrupted);
	}

	const report = buildReport({
		ref,
		commit,
		where: "local",
		startedAt: startedAt.toISOString(),
		finishedAt: new Date().toISOString(),
		steps,
		filtered: options.only !== null || options.skip.size > 0,
	});
	writeFileSync(
		join(reportDir, "report.json"),
		`${JSON.stringify(report, null, 2)}\n`,
	);
	writeFileSync(join(reportDir, "report.md"), reportMarkdown(report));
	process.stdout.write(
		`\n${reportMarkdown(report)}\nReport: ${join(reportDir, "report.md")}\n`,
	);
	return exitCode(report);
}

async function main() {
	const options = parseArguments(process.argv.slice(2));
	if (options.help) {
		process.stdout.write(`${USAGE}\n`);
		return 0;
	}
	const { where, source } = resolveWhere(options.where);
	process.stdout.write(`Release check: ${where} (from ${source})\n`);
	if (where === "github") return runGithub(options);
	if (options.run) throw new Error("--run is for github mode only");
	return runLocal(options);
}

if (process.argv[1]?.endsWith("release-check.mjs")) {
	main().then(
		(code) => process.exit(code),
		(error) => {
			process.stderr.write(
				`release-check: ${error instanceof Error ? error.message : String(error)}\n`,
			);
			process.exit(2);
		},
	);
}
