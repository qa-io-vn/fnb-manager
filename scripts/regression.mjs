#!/usr/bin/env node
// The one-command test packs of docs/test-plan.md section 2.13:
//   node scripts/regression.mjs --smoke        (pnpm test:smoke, under 5 minutes locally)
//   node scripts/regression.mjs                (pnpm test:regression, the full pack)
//   node scripts/regression.mjs --acceptance   (pnpm test:acceptance, the 7 acceptance criteria of the owner's plan,
//                                               phase 1: docs/test-plan.md section 10.15, rerun before every update)
// Every step runs in order and the pack keeps going after a failure; the summary
// names each step's result, duration and why it skipped, and the exit code is 1
// when any step failed. It never resets the database, never reads .env, never
// touches the real tenant and never calls the POS or Zalo: switches that would
// (LIVE, E2E_TUNNEL, LOYALTY_FAST_LANE) are removed from every step's environment
// and IPOS_REAL_API is forced to off.

import { spawn, spawnSync } from "node:child_process";
import {
	createWriteStream,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WINDOWS = process.platform === "win32";
const MINUTE = 60_000;
const OUTPUT_TAIL_BYTES = 4 * 1024 * 1024;

const SMOKE_UNIT_PACKAGES = [
	"@fnb/core",
	"@fnb/connector-ipos",
	"@fnb/zalo-mini",
	"@fnb/zalo",
	"@fnb/notify",
	"@fnb/reports",
];

// Structural coverage (V8) is reported for these, never gated: no threshold is
// set anywhere, so the step fails only when a test fails (docs/test-gaps.md G-40).
const COVERAGE_PACKAGES = [
	"@fnb/core",
	"@fnb/zalo-mini",
	"@fnb/zalo-customer",
	"@fnb/zalo-staff",
];

const SMOKE_PGTAP = (number) =>
	number === 3 ||
	number === 47 ||
	(number >= 60 && number <= 72) ||
	number === 80 ||
	(number >= 90 && number <= 98) ||
	(number >= 130 && number <= 139) ||
	(number >= 161 && number <= 163) ||
	number === 170;

// The staff Mini App's smoke run covers its loyalty specs only; the full pack runs them all.
const SMOKE_STAFF_SPECS = [
	"e2e/check-in.spec.ts",
	"e2e/redemption.spec.ts",
	"e2e/loyalty-queue.spec.ts",
];

// The acceptance pack (docs/test-plan.md section 10.15): the suites behind the 7 criteria of the owner's plan, phase 1.
// Criterion 1 tables and ways to pay, 2 sold out within 5 seconds, 3 no duplicate and no false "paid", 4 a cancelled
// paid order refunded with its stamps and the log, 5 nobody off the roster at the counter, 6 the day's revenue equal to
// the gateway and the counted cash, 7 the month's worked days equal to the recorded clock-ins and clock-outs. 301 is
// criterion 6 with refunds handed back on a later business day (defect D-1, ADR-071); 302 is the reader of the money
// held for a manager (criteria 3 and 6: Quản lý → Tiền chờ xử lý); 307 is criterion 4 as the customer hears it: the
// cancellation and the refund in the inbox (C12) and by ZBS with the amount and the day; 313 is criterion 6 with
// vouchers on the orders (C13, ADR-074): the discounted totals in the sales facts, the e-invoice lines and the day.
const ACCEPTANCE_PGTAP = new Set([
	44, 46, 49, 260, 262, 263, 265, 266, 267, 268, 269, 270, 271, 273, 274, 275,
	276, 277, 279, 290, 295, 296, 298, 299, 300, 301, 302, 307, 313,
]);

const ACCEPTANCE_UNIT = [
	["@fnb/core", ["test/unit/order-lifecycle.test.ts"]],
	["@fnb/zalo", ["test/unit/web-login.test.ts"]],
	[
		"@fnb/zalo-mini",
		[
			"test/unit/ordering-contract.test.ts",
			"test/unit/payment-client.test.ts",
			"test/unit/payment-contract.test.ts",
		],
	],
	[
		"@fnb/counter",
		[
			"src/lib/zalo-login.test.ts",
			"src/lib/cash.test.ts",
			"src/orders/board-model.test.ts",
			"src/orders/payment-shift.test.tsx",
			"src/orders/refund-shift.test.tsx",
			"src/orders/vietqr.test.tsx",
			"src/orders/offer.test.ts",
			"src/tables/tables-menu.test.ts",
			"src/shift/shift.test.ts",
			"src/shift/reconciliation.test.ts",
			"src/shift/reconciliation-view.test.tsx",
			"src/manager/manager.test.ts",
			"src/manager/payment-exceptions.test.ts",
			"src/manager/payment-exceptions-page.test.tsx",
		],
	],
	[
		"@fnb/zalo-customer",
		[
			"src/ordering/cart.test.ts",
			"src/ordering/order-view.test.ts",
			"src/ordering/ordering-flow.test.tsx",
			"src/ordering/payment-flow.test.tsx",
			"src/ordering/payment-port.test.ts",
			"src/ordering/payment-step.test.ts",
			"src/ordering/inbox.test.ts",
		],
	],
];

// The Edge Functions behind criteria 1, 3, 4 (payments) and 5 (the counter's sign-in).
const ACCEPTANCE_FUNCTIONS = [
	"counter-session",
	"checkout-order",
	"checkout-webhook",
	"bank-webhook",
	"payments-job",
];

// Playwright filters the end-to-end tests behind the criteria by their title ("criterion N") or tag (@criterion-N).
const ACCEPTANCE_GREP = "criterion";
const CUSTOMER_ORDERING_PROJECTS = [
	"ordering-light",
	"ordering-dark",
	"ordering-webkit",
	"payment-light",
	"payment-dark",
	"payment-webkit",
	// C17: a takeaway booked for a pick-up time, paid online (criteria 1 and 3)
	"takeaway-360-light",
	"takeaway-390-dark",
	"takeaway-webkit",
];

const SMOKE_WEB_DEMO_SPECS = [
	"e2e/demo/loyalty.spec.ts",
	"e2e/demo/settings-loyalty.spec.ts",
	"e2e/demo/settings-rewards.spec.ts",
	"e2e/demo/operations.spec.ts",
	"e2e/demo/announcements.spec.ts",
];

// Failures that only this Windows build machine shows; CI on Linux is green.
// They stay red: the summary names them so nobody mistakes them for a regression.
const KNOWN_WINDOWS_ISSUES = [
	{
		label: "design-tokens: the biome .cmd shim (spawnSync ENOENT)",
		failure: /generated\.test\.ts > generated token files/,
	},
	{
		label: "reports: the reference-sheet path test (a drive-letter path)",
		failure:
			/reference-sheet\.test\.ts > .*hourly file only in the sheet's own folder/,
	},
	{
		label: "web: CRLF wording sheets (core.autocrlf)",
		failure: /wording-sheets\.test\.ts/,
	},
];

// Removed from every step: each would reach a real system or a real tenant.
const FORBIDDEN_VARIABLES = [
	"LIVE",
	"LIVE_TENANT",
	"LIVE_ACCEPTANCE",
	"LIVE_REFERENCE_SHEET",
	"E2E_TUNNEL",
	"LOYALTY_FAST_LANE",
	"POS_ACCOUNTS_JSON",
	"IPOS_APP_KEY",
];

// The switches of the gated suites (test-plan section 5.3). Unit steps run
// without them, so a unit step never turns into an integration run.
const GATE_VARIABLES = [
	"DATABASE_URL",
	"NOTIFY_INTEGRATION",
	"ZALO_INTEGRATION",
	"LOYALTY_INTEGRATION",
	// the regression workflow sets these two as well (DATAPACK_INTEGRATION since 2026-11-24): left in, the jobs unit
	// step ran the datapack integration suite without a database and failed every night
	"DATAPACK_INTEGRATION",
	"PARITY_POSTGRES",
	"ZALO_LOCAL_DEV",
	"PARITY_DATABASE",
	"SUPABASE_URL",
	"SUPABASE_SECRET_KEY",
	"SUPABASE_SERVICE_ROLE_KEY",
	"SUPABASE_PUBLISHABLE_KEY",
];

function parseArguments(argv) {
	const options = {
		smoke: false,
		acceptance: false,
		list: false,
		only: null,
		skip: new Set(),
		reportDir: null,
	};
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		const value = () => {
			const next = argv[index + 1];
			if (next === undefined) {
				throw new Error(`${argument} needs a value`);
			}
			index += 1;
			return next;
		};
		if (argument === "--") continue;
		if (argument === "--smoke") options.smoke = true;
		else if (argument === "--acceptance") options.acceptance = true;
		else if (argument === "--list") options.list = true;
		else if (argument === "--only") options.only = new Set(value().split(","));
		else if (argument === "--skip")
			for (const id of value().split(",")) options.skip.add(id);
		else if (argument === "--report-dir") options.reportDir = value();
		else if (argument === "--help" || argument === "-h") {
			process.stdout.write(
				[
					"usage: node scripts/regression.mjs [--smoke | --acceptance] [--list] [--only <id,...>] [--skip <id,...>] [--report-dir <dir>]",
					"",
					"  --smoke       the smoke pack (pnpm test:smoke); without it the full regression pack",
					"  --acceptance  the acceptance pack of the owner's plan, phase 1 (pnpm test:acceptance; the local stack is needed)",
					"  --list        print the steps and their gates without running anything",
					"  --only, --skip  step ids from --list",
					"  --report-dir  where the JSON report and step logs go (default: <os temp>/fnb-regression)",
					"",
					"Switches read from the shell (never from .env): DATABASE_URL (local stack only), NOTIFY_INTEGRATION=1,",
					"ZALO_INTEGRATION=1, LOYALTY_INTEGRATION=1, ZALO_LOCAL_DEV=1, PARITY_POSTGRES=1, E2E_PORT_OFFSET,",
					"REGRESSION_MAX_WORKERS (default 2), DENO (path to deno).",
					"",
				].join("\n"),
			);
			process.exit(0);
		} else {
			throw new Error(`unknown argument ${argument}`);
		}
	}
	if (options.smoke && options.acceptance) {
		throw new Error("--smoke and --acceptance are two packs: choose one");
	}
	return options;
}

function isLocalDatabaseUrl(url) {
	try {
		const host = new URL(url).hostname;
		return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(host);
	} catch {
		return false;
	}
}

function quote(value) {
	return /[\s"&|<>^()%!]/.test(value)
		? `"${value.replace(/"/g, '""')}"`
		: value;
}

function baseEnvironment() {
	const environment = { ...process.env };
	for (const name of FORBIDDEN_VARIABLES) {
		delete environment[name];
	}
	environment.IPOS_REAL_API = "off";
	environment.E2E_PORT_OFFSET = process.env.E2E_PORT_OFFSET ?? "40";
	environment.FORCE_COLOR = "0";
	environment.NO_COLOR = "1";
	return environment;
}

function withoutGates(environment) {
	const copy = { ...environment };
	for (const name of GATE_VARIABLES) {
		delete copy[name];
	}
	return copy;
}

function commandExists(command) {
	const probe = WINDOWS
		? spawnSync("where", [command], { stdio: "ignore", shell: true })
		: spawnSync("sh", ["-c", `command -v ${command}`], { stdio: "ignore" });
	return probe.status === 0;
}

function denoCommand() {
	if (process.env.DENO) {
		return existsSync(process.env.DENO) ? process.env.DENO : null;
	}
	return commandExists("deno") ? "deno" : null;
}

let stackProbe = null;
function localStackRunning() {
	if (stackProbe === null) {
		const probe = spawnSync(
			WINDOWS ? "pnpm.cmd" : "pnpm",
			["exec", "supabase", "status", "-o", "env"],
			{
				cwd: ROOT,
				encoding: "utf8",
				shell: WINDOWS,
				timeout: 2 * MINUTE,
				env: baseEnvironment(),
			},
		);
		stackProbe = /^API_URL=/m.test(probe.stdout ?? "");
	}
	return stackProbe;
}

function workspacePackages() {
	const found = [];
	for (const folder of ["packages", "apps"]) {
		for (const name of readdirSync(join(ROOT, folder)).sort()) {
			const file = join(ROOT, folder, name, "package.json");
			if (!existsSync(file)) continue;
			const manifest = JSON.parse(readFileSync(file, "utf8"));
			found.push({
				name: manifest.name,
				dir: join(folder, name),
				scripts: manifest.scripts ?? {},
			});
		}
	}
	return found;
}

function pgtapFiles(filter) {
	const directory = join(ROOT, "supabase", "tests");
	return readdirSync(directory)
		.filter((name) => /^\d+_.*\.sql$/.test(name))
		.filter((name) => filter(Number(name.split("_")[0])))
		.sort(
			(left, right) => Number(left.split("_")[0]) - Number(right.split("_")[0]),
		)
		.map((name) => `supabase/tests/${name}`);
}

function functionFolders() {
	const directory = join(ROOT, "supabase", "functions");
	return readdirSync(directory, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && entry.name !== "_shared")
		.map((entry) => entry.name)
		.sort();
}

const workers = () =>
	`--maxWorkers=${process.env.REGRESSION_MAX_WORKERS ?? "2"}`;

// A gate answers null to run, or the reason the step is skipped.
const gates = {
	stack: () =>
		localStackRunning()
			? null
			: "the local Supabase stack is not running (pnpm db:start; never db reset)",
	database: () => {
		const url = process.env.DATABASE_URL;
		if (!url) return "DATABASE_URL is not set in the shell";
		return isLocalDatabaseUrl(url)
			? null
			: "DATABASE_URL does not name a loopback host; the packs run on the local stack only";
	},
	switch: (name) => () => {
		const refused = gates.database();
		if (refused !== null) return refused;
		return process.env[name] === "1" ? null : `${name}=1 is not set`;
	},
	deno: () =>
		denoCommand()
			? null
			: "deno is not on PATH (install Deno 2.7.3 or set DENO)",
};

function all(...checks) {
	return () => {
		for (const check of checks) {
			const reason = check();
			if (reason !== null) return reason;
		}
		return null;
	};
}

function pnpm(...args) {
	return { command: "pnpm", args };
}

// The same loop as ci.yml's "Type-check and test every Edge Function with Deno":
// one row per kind of check, one command per function folder.
function denoSteps(kind) {
	const folder = (name) => join("supabase", "functions", name);
	const steps = [];
	if (kind === "full") {
		steps.push({
			id: "deno-check",
			title: "Deno type-check of every Edge Function",
			level: "static",
			gate: gates.deno,
			commands: () =>
				functionFolders().map((name) => ({
					command: denoCommand(),
					args: ["check", "index.ts"],
					cwd: folder(name),
				})),
		});
	}
	steps.push({
		id: "deno-test",
		title: "Deno tests of every Edge Function and _shared",
		level: "unit",
		gate: gates.deno,
		unitEnvironment: true,
		commands: () => [
			...functionFolders().map((name) => ({
				command: denoCommand(),
				args: ["test", "--permit-no-files"],
				cwd: folder(name),
			})),
			{ command: denoCommand(), args: ["test"], cwd: folder("_shared") },
		],
	});
	return steps;
}

function stepCommands(step) {
	if (step.commands) return step.commands();
	if (step.run) return [{ ...step.run(), cwd: step.cwd }];
	return [{ command: step.command, args: step.args, cwd: step.cwd }];
}

function smokeSteps() {
	return [
		{
			id: "typecheck",
			title: "Type-check every package",
			level: "static",
			...pnpm("typecheck"),
		},
		...SMOKE_UNIT_PACKAGES.map((name) => ({
			id: `unit-${name.replace("@fnb/", "")}`,
			title: `Unit tests: ${name}`,
			level: "unit",
			unitEnvironment: true,
			...pnpm("--filter", name, "run", "test", workers()),
		})),
		{
			id: "pgtap-loyalty",
			title: "pgTAP: RLS, operations and loyalty subset",
			level: "database",
			gate: gates.stack,
			...pnpm("exec", "supabase", "test", "db", ...pgtapFiles(SMOKE_PGTAP)),
		},
		...denoSteps("smoke"),
		{
			id: "e2e-zalo-staff-light",
			title: "Staff Mini App loyalty Playwright (phone-light)",
			level: "e2e",
			timeout: 15 * MINUTE,
			unitEnvironment: true,
			...pnpm(
				"--filter",
				"@fnb/zalo-staff",
				"exec",
				"playwright",
				"test",
				"--project=phone-light",
				...SMOKE_STAFF_SPECS,
			),
		},
		{
			id: "e2e-zalo-customer-light",
			title: "Customer Mini App demo Playwright (phone-light)",
			level: "e2e",
			timeout: 15 * MINUTE,
			unitEnvironment: true,
			...pnpm(
				"--filter",
				"@fnb/zalo-customer",
				"exec",
				"playwright",
				"test",
				"--project=phone-light",
			),
		},
		{
			id: "e2e-web-demo-loyalty",
			title: "Web demo Playwright: loyalty, rewards, operations, announcements",
			level: "e2e",
			timeout: 15 * MINUTE,
			unitEnvironment: true,
			...pnpm(
				"--filter",
				"@fnb/web",
				"exec",
				"playwright",
				"test",
				"--project=demo",
				...SMOKE_WEB_DEMO_SPECS,
			),
		},
	];
}

function regressionSteps() {
	const packages = workspacePackages();
	return [
		{
			id: "lint",
			title: "Lint (biome)",
			level: "static",
			...pnpm("lint", "--max-diagnostics=none"),
		},
		{
			id: "typecheck",
			title: "Type-check every package",
			level: "static",
			...pnpm("typecheck"),
		},
		...packages
			.filter((entry) => entry.scripts.test)
			.map((entry) => ({
				id: `unit-${entry.dir.split(/[\\/]/).pop()}`,
				title: `Unit tests: ${entry.name}`,
				level: "unit",
				unitEnvironment: true,
				timeout: 20 * MINUTE,
				...pnpm("--filter", entry.name, "run", "test", workers()),
			})),
		{
			id: "coverage",
			title:
				"Structural coverage (V8) of @fnb/core, @fnb/zalo-mini and both Mini Apps, reported not gated (G-40)",
			level: "unit",
			unitEnvironment: true,
			timeout: 30 * MINUTE,
			commands: () =>
				COVERAGE_PACKAGES.map((name) => ({
					command: "pnpm",
					args: ["--filter", name, "run", "test:coverage", workers()],
				})),
		},
		{
			id: "sql-untested-loyalty",
			title:
				"Loyalty SQL functions of app and public that no pgTAP file names, listed not gated (G-40)",
			level: "static",
			commands: () => [
				{
					command: "node",
					args: ["--test", "scripts/untested-loyalty-functions.test.mjs"],
				},
				{ command: "node", args: ["scripts/untested-loyalty-functions.mjs"] },
			],
		},
		{
			id: "pgtap-all",
			title: "pgTAP: every file",
			level: "database",
			gate: gates.stack,
			timeout: 20 * MINUTE,
			...pnpm("exec", "supabase", "test", "db"),
		},
		{
			id: "pgtap-clock",
			title:
				"pgTAP: every file at 00:30, 06:00, 12:30 and 18:30 Vietnam time on a faked-clock copy (PGTAP_CLOCK)",
			level: "database",
			gate: all(gates.stack, () =>
				process.env.PGTAP_CLOCK === "1"
					? null
					: "PGTAP_CLOCK=1 is not set: the faked-clock run needs libfaketime (CI installs it)",
			),
			timeout: 60 * MINUTE,
			command: "node",
			args: ["scripts/pgtap-clock.mjs"],
		},
		{
			// #118: the audit's own rules and its run on the stack, in one transaction it rolls back, with its self-test
			// (ci.yml's database job runs the same; this step makes the nightly pack and the release check run it too)
			id: "rls-audit",
			title:
				"RLS audit on the stack: no member reads another tenant's or store's rows, anon reads and executes nothing (#118, rolled back)",
			level: "database",
			gate: gates.database,
			timeout: 10 * MINUTE,
			environment: {
				RLS_AUDIT_TEST_DATABASE_URL: process.env.DATABASE_URL ?? "",
			},
			command: "node",
			args: ["--test", "scripts/rls-audit.test.mjs"],
		},
		{
			id: "concurrency-bill-caps",
			title:
				"Concurrency: eight parallel staff bills against a cap of three (scratch tenant, removed afterwards)",
			level: "database",
			gate: gates.stack,
			timeout: 5 * MINUTE,
			command: "bash",
			args: ["supabase/snippets/bill-parallel-caps.sh"],
			// the snippet refuses the shared stack's container unless allowed; a GitHub runner's stack is fresh and its own
			environment:
				process.env.GITHUB_ACTIONS === "true"
					? { BILL_CAPS_ALLOW_SHARED: "1" }
					: {},
		},
		{
			id: "parity-postgres",
			title:
				"Parity on Postgres (the PGlite parity runs in unit-demo-analytics)",
			level: "parity",
			gate: all(gates.database, () =>
				process.env.PARITY_POSTGRES === "1"
					? null
					: "PARITY_POSTGRES=1 is not set: Postgres parity refuses a stack holding non-demo tenants, so it runs on a fresh stack (CI)",
			),
			environment: { PARITY_DATABASE: "postgres" },
			...pnpm(
				"--filter",
				"@fnb/demo-analytics",
				"exec",
				"vitest",
				"run",
				"test/parity",
			),
		},
		...denoSteps("full"),
		{
			id: "function-imports",
			title: "Edge Function import map is current",
			level: "static",
			command: "node",
			args: ["scripts/function-imports.mjs", "--check"],
		},
		{
			id: "check-api-docs",
			title: "API documentation matches the database functions",
			level: "static",
			...pnpm("docs:check-api"),
		},
		{
			id: "check-openapi",
			title: "OpenAPI description matches the local database",
			level: "static",
			gate: gates.stack,
			...pnpm("docs:check-openapi"),
		},
		{
			id: "public-safety",
			title: "Public-safety scan",
			level: "static",
			command: "node",
			args: ["scripts/check-public-safe.mjs"],
		},
		{
			id: "public-safety-rules",
			title: "Public-safety scan rules (forbidden-terms list)",
			level: "static",
			command: "node",
			args: ["--test", "scripts/check-public-safe.test.mjs"],
		},
		{
			id: "e2e-zalo-staff",
			title: "Staff Mini App Playwright (both themes, budget)",
			level: "e2e",
			timeout: 30 * MINUTE,
			unitEnvironment: true,
			...pnpm("--filter", "@fnb/zalo-staff", "test:e2e"),
		},
		{
			id: "e2e-zalo-customer",
			title: "Customer Mini App Playwright (both themes, budget)",
			level: "e2e",
			timeout: 30 * MINUTE,
			unitEnvironment: true,
			...pnpm("--filter", "@fnb/zalo-customer", "test:e2e"),
		},
		{
			id: "e2e-zalo-customer-local",
			title: "Customer Mini App against the local stack",
			level: "e2e",
			gate: all(gates.stack, () =>
				process.env.ZALO_LOCAL_DEV === "1"
					? null
					: "ZALO_LOCAL_DEV=1 is not set",
			),
			timeout: 20 * MINUTE,
			...pnpm("--filter", "@fnb/zalo-customer", "test:e2e:local"),
		},
		{
			id: "e2e-zalo-staff-local",
			title: "Staff Mini App against the local stack",
			level: "e2e",
			gate: all(gates.stack, () =>
				process.env.ZALO_LOCAL_DEV === "1"
					? null
					: "ZALO_LOCAL_DEV=1 is not set",
			),
			timeout: 20 * MINUTE,
			...pnpm("--filter", "@fnb/zalo-staff", "test:e2e:local"),
		},
		{
			id: "e2e-web-demo",
			title: "Web Playwright: demo and pages projects",
			level: "e2e",
			timeout: 45 * MINUTE,
			unitEnvironment: true,
			...pnpm(
				"--filter",
				"@fnb/web",
				"exec",
				"playwright",
				"test",
				"--project=demo",
				"--project=pages",
				"--project=listed",
			),
		},
		{
			id: "e2e-web-live",
			title: "Web Playwright: live project on the local stack",
			level: "e2e",
			gate: all(gates.database, gates.stack, () =>
				existsSync(join(ROOT, "apps", "web", ".env.local"))
					? null
					: "apps/web/.env.local is missing (written from pnpm db:status)",
			),
			timeout: 45 * MINUTE,
			...pnpm(
				"--filter",
				"@fnb/web",
				"exec",
				"playwright",
				"test",
				"--project=live",
			),
		},
		{
			// CI never ran the counter's browser checks: they need a stack with the counter's fixtures, so until
			// 2026-12-01 they ran only on a developer's PC. The nightly pack's fresh stack is that stack.
			id: "e2e-counter",
			title:
				"Counter Playwright on the local stack (tablets, phones, WebKit, Pages)",
			level: "e2e",
			gate: all(gates.database, gates.stack),
			timeout: 60 * MINUTE,
			...pnpm(
				"--filter",
				"@fnb/counter",
				"exec",
				"node",
				"scripts/with-local-stack.mjs",
				"playwright",
				"test",
			),
		},
		{
			// Ordering at the table with both sides in one test (since 2026-12-26): a guest's phone on the ordering
			// site and the counter's tablet, on one synthetic shop. It takes the counter pack's ports, so it runs
			// after that pack, never beside it.
			id: "e2e-journey",
			title:
				"Table ordering journey on the local stack: a guest's phone and the counter in one test (Chromium, WebKit)",
			level: "e2e",
			gate: all(gates.database, gates.stack),
			timeout: 30 * MINUTE,
			...pnpm(
				"--filter",
				"@fnb/counter",
				"exec",
				"node",
				"scripts/with-local-stack.mjs",
				"playwright",
				"test",
				"-c",
				"playwright.journey.config.ts",
			),
		},
		{
			id: "it-sync",
			title: "Integration: sync repository on Postgres",
			level: "integration",
			gate: gates.database,
			...pnpm(
				"--filter",
				"@fnb/sync",
				"exec",
				"vitest",
				"run",
				"test/integration",
			),
		},
		{
			id: "it-jobs",
			title:
				"Integration: fnb CLI on the local stack (fixture tenants; the read-only real-tenant fidelity check excluded)",
			level: "integration",
			gate: gates.database,
			timeout: 20 * MINUTE,
			...pnpm(
				"--filter",
				"@fnb/jobs",
				"exec",
				"vitest",
				"run",
				"test/integration",
				"--exclude",
				"test/integration/ipos-snapshot-fidelity.test.ts",
				"--exclude",
				"test/integration/loyalty-pipeline.test.ts",
				// One file at a time: loyalty-fields counts the whole database before and after its script, and another
				// file creating fixture tenants meanwhile failed it on every nightly run
				"--no-file-parallelism",
			),
		},
		{
			id: "it-loyalty-pipeline",
			title:
				"Integration: loyalty pipeline, sync to wallet (LOYALTY_INTEGRATION)",
			level: "integration",
			gate: gates.switch("LOYALTY_INTEGRATION"),
			timeout: 15 * MINUTE,
			...pnpm(
				"--filter",
				"@fnb/jobs",
				"exec",
				"vitest",
				"run",
				"test/integration/loyalty-pipeline.test.ts",
			),
		},
		{
			// Reads every tenant of the local stack in one read-only transaction and
			// prints counts, shares, booleans and the labels store-N and entry-N,
			// never a phone, a code or a name; no POS call. The URL is DATABASE_URL
			// from the shell, gated to a loopback host above; the script has no default.
			id: "loyalty-fields-live",
			title:
				"Loyalty fields on the synced data, read-only counts on the local stack (G-11, no POS call)",
			level: "integration",
			gate: all(gates.database, gates.stack),
			timeout: 5 * MINUTE,
			...pnpm("--filter", "@fnb/jobs", "run", "live:loyalty-fields"),
		},
		{
			id: "it-notify",
			title: "Integration: notification dispatcher (NOTIFY_INTEGRATION)",
			level: "integration",
			gate: gates.switch("NOTIFY_INTEGRATION"),
			timeout: 20 * MINUTE,
			...pnpm("--filter", "@fnb/notify", "test:integration"),
		},
		{
			id: "it-datapack",
			title:
				"Integration: plan publishing and validator parity (DATAPACK_INTEGRATION)",
			level: "integration",
			gate: all(gates.switch("DATAPACK_INTEGRATION"), () =>
				process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY
					? null
					: "SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY of the local stack are not set",
			),
			timeout: 20 * MINUTE,
			...pnpm(
				"--filter",
				"@fnb/jobs",
				"exec",
				"vitest",
				"run",
				"test/integration/datapack.test.ts",
			),
		},
		{
			id: "it-zalo",
			title: "Integration: Zalo session and phone (ZALO_INTEGRATION)",
			level: "integration",
			gate: all(gates.switch("ZALO_INTEGRATION"), () =>
				process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY
					? null
					: "SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY of the local stack are not set",
			),
			timeout: 20 * MINUTE,
			...pnpm("--filter", "@fnb/zalo", "test:integration"),
		},
		{
			id: "it-deno-webhooks",
			title:
				"Integration (Deno): oa-webhook and bot-webhook (ZALO_INTEGRATION)",
			level: "integration",
			gate: all(gates.switch("ZALO_INTEGRATION"), gates.deno),
			commands: () =>
				["oa-webhook", "bot-webhook"].map((folder) => ({
					command: denoCommand(),
					args: ["test", "-A", "integration.test.ts"],
					cwd: join("supabase", "functions", folder),
				})),
		},
		{
			// #53, #67: after every suite that makes notification fixtures (it-jobs' notify-cli, it-notify, it-zalo), as
			// ci.yml's database job checks; read-only
			id: "notify-fixtures-left",
			title:
				"No notification fixture left on the stack: no notify-it- tenant, no _IT poll-state row (NOTIFY_INTEGRATION)",
			level: "integration",
			gate: gates.switch("NOTIFY_INTEGRATION"),
			timeout: 2 * MINUTE,
			command: "node",
			args: ["scripts/notify-fixtures-left.mjs"],
		},
	];
}

// The acceptance pack: what covers the 7 criteria at every level, from the unit tests to both apps end to end, on the
// local stack. The counter's integration and end-to-end suites take the stack's addresses from
// apps/counter/scripts/with-local-stack.mjs (supabase status of the local containers, loopback only); both Playwright
// suites run one after the other, since the counter's built app takes port 5762. Each suite creates its own synthetic
// tenants and removes them; nothing here resets the database.
function acceptanceSteps() {
	const withLocalStack = (...args) => ({
		command: "node",
		args: ["scripts/with-local-stack.mjs", "npx", ...args],
		cwd: join("apps", "counter"),
	});
	return [
		...ACCEPTANCE_UNIT.map(([name, files]) => ({
			id: `acc-unit-${name.replace("@fnb/", "")}`,
			title: `Unit tests behind the criteria: ${name} (${files.length} file${files.length === 1 ? "" : "s"})`,
			level: "unit",
			unitEnvironment: true,
			timeout: 15 * MINUTE,
			...pnpm("--filter", name, "exec", "vitest", "run", ...files, workers()),
		})),
		{
			id: "acc-deno",
			title: `Deno tests of ${ACCEPTANCE_FUNCTIONS.join(", ")}`,
			level: "unit",
			gate: gates.deno,
			unitEnvironment: true,
			commands: () =>
				ACCEPTANCE_FUNCTIONS.map((name) => ({
					command: denoCommand(),
					args: ["test", "--permit-no-files"],
					cwd: join("supabase", "functions", name),
				})),
		},
		{
			id: "acc-pgtap",
			title: `pgTAP behind the criteria (${ACCEPTANCE_PGTAP.size} files, 298 to 301 the acceptance files)`,
			level: "database",
			gate: gates.stack,
			timeout: 10 * MINUTE,
			...pnpm(
				"exec",
				"supabase",
				"test",
				"db",
				...pgtapFiles((number) => ACCEPTANCE_PGTAP.has(number)),
			),
		},
		{
			id: "acc-it-counter",
			title:
				"Integration: the counter's calls on the local stack (counter:integration, acceptance-day among them)",
			level: "integration",
			gate: gates.stack,
			timeout: 15 * MINUTE,
			commands: () => [
				withLocalStack("vitest", "run", "-c", "vitest.integration.config.ts"),
			],
		},
		{
			id: "acc-it-ordering-concurrency",
			title:
				"Integration: competing placements and counter actions on separate connections (criterion 3; DATABASE_URL)",
			level: "integration",
			gate: gates.database,
			timeout: 10 * MINUTE,
			...pnpm(
				"--filter",
				"@fnb/jobs",
				"exec",
				"vitest",
				"run",
				"test/integration/ordering-concurrency.test.ts",
			),
		},
		{
			id: "acc-it-payments",
			title:
				"Integration: one transfer settled once under twenty parallel notifications (criteria 1 and 3; DATABASE_URL)",
			level: "integration",
			gate: gates.database,
			timeout: 10 * MINUTE,
			environment: { PAYMENTS_INTEGRATION: "1" },
			...pnpm("--filter", "@fnb/payments", "test:integration"),
		},
		{
			id: "acc-e2e-counter",
			title: `Counter web app end to end, the tests of the criteria (--grep ${ACCEPTANCE_GREP}; tablets and phones, Chromium and WebKit)`,
			level: "e2e",
			gate: gates.stack,
			timeout: 45 * MINUTE,
			commands: () => [
				withLocalStack("playwright", "test", "--grep", ACCEPTANCE_GREP),
			],
		},
		{
			id: "acc-e2e-customer",
			title: `Customer Mini App ordering end to end, the tests of the criteria (--grep ${ACCEPTANCE_GREP}; ordering and payment projects)`,
			level: "e2e",
			timeout: 30 * MINUTE,
			unitEnvironment: true,
			...pnpm(
				"--filter",
				"@fnb/zalo-customer",
				"exec",
				"playwright",
				"test",
				...CUSTOMER_ORDERING_PROJECTS.map((project) => `--project=${project}`),
				"--grep",
				ACCEPTANCE_GREP,
			),
		},
	];
}

function stripAnsi(text) {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes
	return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
}

// Biome's diagnostics name a file, then its category; on a CRLF working copy
// (core.autocrlf) every file it formats is reported, so a format diagnostic on
// a file whose bytes hold CRLF is the known issue and any other one is not.
function biomeDiagnostics(text) {
	return [
		...text.matchAll(/^(\S[^\n]*?) (format|lint\/\S+|assist\/\S+|parse) ━/gm),
	].map((match) => ({ file: match[1], category: match[2] }));
}

function hasCrlf(file) {
	try {
		return readFileSync(join(ROOT, file)).includes("\r\n");
	} catch {
		return false;
	}
}

function knownIssues(step, output) {
	if (!WINDOWS) return { known: [], others: 0 };
	const text = stripAnsi(output);
	if (step.id === "lint") {
		const diagnostics = biomeDiagnostics(text);
		const crlf = diagnostics.filter(
			(entry) => entry.category === "format" && hasCrlf(entry.file),
		);
		return {
			known:
				crlf.length > 0
					? [
							`biome on a CRLF working copy (core.autocrlf), ${crlf.length} file(s)`,
						]
					: [],
			others: diagnostics.length - crlf.length,
		};
	}
	const failures = text
		.split(/\r?\n/)
		.filter((line) => /^\s*FAIL\s+\S/.test(line) && line.includes(">"))
		.map((line) => line.trim());
	const unique = [...new Set(failures)];
	const known = KNOWN_WINDOWS_ISSUES.filter((issue) =>
		unique.some((line) => issue.failure.test(line)),
	).map((issue) => issue.label);
	const others = unique.filter(
		(line) => !KNOWN_WINDOWS_ISSUES.some((issue) => issue.failure.test(line)),
	).length;
	return { known, others };
}

async function runStep(step, logFile) {
	const environment = {
		...(step.unitEnvironment
			? withoutGates(baseEnvironment())
			: baseEnvironment()),
		...(step.environment ?? {}),
	};
	const log = createWriteStream(logFile);
	let code = 0;
	let output = "";
	for (const command of stepCommands(step)) {
		const result = await runCommand(step, command, environment, log);
		output = (output + result.output).slice(-OUTPUT_TAIL_BYTES);
		if (result.code !== 0 && code === 0) {
			code = result.code;
		}
	}
	await new Promise((resolve) => log.end(resolve));
	return { code, output };
}

function runCommand(step, { command, args, cwd: folder }, environment, log) {
	const cwd = join(ROOT, folder ?? ".");
	const banner = `$ (${relative(ROOT, cwd) || "."}) ${command} ${args.join(" ")}\n`;
	process.stdout.write(banner);
	log.write(`${banner}\n`);
	return new Promise((resolve) => {
		const child = WINDOWS
			? spawn(
					quote(command),
					args.map((value) => quote(String(value))),
					{
						cwd,
						env: environment,
						shell: true,
						windowsHide: true,
					},
				)
			: spawn(command, args, { cwd, env: environment });
		let tail = "";
		const collect = (chunk) => {
			const text = chunk.toString();
			process.stdout.write(text);
			log.write(text);
			tail = (tail + text).slice(-OUTPUT_TAIL_BYTES);
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		const timer = setTimeout(
			() => {
				collect(
					`\nregression: step timed out after ${Math.round((step.timeout ?? 20 * MINUTE) / MINUTE)} min\n`,
				);
				if (WINDOWS) {
					spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
						stdio: "ignore",
					});
				} else {
					child.kill("SIGTERM");
				}
			},
			step.timeout ?? 20 * MINUTE,
		);
		child.on("error", (error) => {
			collect(`\nregression: could not start ${command}: ${error.message}\n`);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ code: code ?? 1, output: tail });
		});
	});
}

function formatDuration(milliseconds) {
	const seconds = Math.round(milliseconds / 1000);
	return seconds < 60
		? `${seconds} s`
		: `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
}

function table(rows) {
	const headers = ["#", "step", "result", "duration", "note"];
	const cells = rows.map((row, index) => [
		String(index + 1),
		row.id,
		row.result,
		row.result === "skip" ? "–" : formatDuration(row.durationMs),
		row.note ?? "",
	]);
	const widths = headers.map((header, column) =>
		Math.max(
			header.length,
			...cells.map((cell) =>
				Math.min(cell[column].length, column === 4 ? 200 : 60),
			),
		),
	);
	const line = (values) =>
		values
			.map((value, column) => value.padEnd(widths[column]))
			.join(" | ")
			.trimEnd();
	return [
		line(headers),
		widths.map((width) => "-".repeat(width)).join("-|-"),
		...cells.map(line),
	].join("\n");
}

/** The run page's summary in Markdown: the counts, then the failed steps, then every step (docs/test-plan.md). */
function stepSummary(report) {
	const cell = (value) =>
		String(value ?? "")
			.replaceAll("|", "\\|")
			.replaceAll("\n", " ")
			.slice(0, 300);
	const rows = (steps) =>
		steps.map(
			(row) =>
				`| ${cell(row.id)} | ${row.result} | ${row.result === "skip" ? "–" : formatDuration(row.durationMs)} | ${cell(row.note)} |`,
		);
	const failed = report.steps.filter((row) => row.result === "fail");
	const head = "| step | result | duration | note |\n| --- | --- | --- | --- |";
	return [
		`## ${report.pack} pack: ${failed.length === 0 ? "all steps passed" : `${failed.length} step(s) FAILED`}`,
		"",
		`${report.counts.pass} passed, ${report.counts.fail} failed, ${report.counts.skip} skipped in ${formatDuration(report.durationMs)} on commit ${report.commit ?? "unknown"} (${report.finishedAt}).`,
		"",
		...(failed.length > 0
			? [
					"### Failed",
					"",
					head,
					...rows(failed),
					"",
					"Each step's log is in the regression-report artifact.",
					"",
				]
			: []),
		"### Every step",
		"",
		head,
		...rows(report.steps),
		"",
	].join("\n");
}

function gitHead() {
	const result = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
		cwd: ROOT,
		encoding: "utf8",
	});
	return result.status === 0 ? result.stdout.trim() : null;
}

async function main() {
	const options = parseArguments(process.argv.slice(2));
	const pack = options.smoke
		? "smoke"
		: options.acceptance
			? "acceptance"
			: "regression";
	let steps = options.smoke
		? smokeSteps()
		: options.acceptance
			? acceptanceSteps()
			: regressionSteps();
	if (options.only) steps = steps.filter((step) => options.only.has(step.id));
	steps = steps.filter((step) => !options.skip.has(step.id));

	if (options.list) {
		for (const step of steps) {
			const gate = step.gate ? step.gate() : null;
			process.stdout.write(
				`${step.id.padEnd(28)} [${step.level}] ${step.title}${gate === null ? "" : `\n    would skip: ${gate}`}\n`,
			);
			for (const { command, args, cwd } of stepCommands(step)) {
				process.stdout.write(
					`    ${cwd ? `(${cwd}) ` : ""}${command ?? "deno"} ${args.join(" ")}\n`,
				);
			}
			// the names the step adds to its environment, never their values (a database URL holds a password)
			const added = Object.entries(step.environment ?? {})
				.filter(([, value]) => value !== "")
				.map(([name]) => name);
			if (added.length > 0)
				process.stdout.write(`    with ${added.sort().join(", ")}\n`);
		}
		return 0;
	}

	const startedAt = new Date();
	const reportDir =
		options.reportDir ??
		join(
			tmpdir(),
			"fnb-regression",
			`${startedAt.toISOString().replace(/[:.]/g, "-")}-${pack}`,
		);
	mkdirSync(reportDir, { recursive: true });

	const results = [];
	for (const [index, step] of steps.entries()) {
		const header = `[${index + 1}/${steps.length}] ${step.id}: ${step.title}`;
		const reason = step.gate ? step.gate() : null;
		if (reason !== null) {
			process.stdout.write(`\n==> ${header}\n    skipped: ${reason}\n`);
			results.push({
				id: step.id,
				title: step.title,
				level: step.level,
				result: "skip",
				durationMs: 0,
				note: reason,
			});
			continue;
		}
		process.stdout.write(`\n==> ${header}\n`);
		const began = Date.now();
		const logFile = join(
			reportDir,
			`${String(index + 1).padStart(2, "0")}-${step.id}.log`,
		);
		const { code, output } = await runStep(step, logFile);
		const durationMs = Date.now() - began;
		let note = "";
		if (code !== 0) {
			const issues = knownIssues(step, output);
			if (issues.known.length > 0) {
				note = `known environment issue: ${issues.known.join("; ")}${issues.others > 0 ? `; plus ${issues.others} other failure(s)` : ""}`;
			}
		}
		results.push({
			id: step.id,
			title: step.title,
			level: step.level,
			result: code === 0 ? "pass" : "fail",
			durationMs,
			exitCode: code,
			note,
			log: logFile,
		});
		process.stdout.write(
			`    ${code === 0 ? "pass" : `FAIL (exit ${code})`} in ${formatDuration(durationMs)}\n`,
		);
	}

	const finishedAt = new Date();
	const failed = results.filter((row) => row.result === "fail");
	const report = {
		pack,
		startedAt: startedAt.toISOString(),
		finishedAt: finishedAt.toISOString(),
		durationMs: finishedAt.getTime() - startedAt.getTime(),
		platform: process.platform,
		node: process.version,
		commit: gitHead(),
		counts: {
			pass: results.filter((row) => row.result === "pass").length,
			fail: failed.length,
			skip: results.filter((row) => row.result === "skip").length,
		},
		steps: results,
	};
	const reportFile = join(reportDir, "report.json");
	writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);
	// The daily report (docs/test-plan.md "Daily testing"): on GitHub the run page shows the summary, failures first.
	if (process.env.GITHUB_STEP_SUMMARY) {
		writeFileSync(process.env.GITHUB_STEP_SUMMARY, stepSummary(report), {
			flag: "a",
		});
	}

	process.stdout.write(
		`\n${pack} pack summary (${formatDuration(report.durationMs)})\n\n${table(results)}\n\n`,
	);
	process.stdout.write(
		`${report.counts.pass} passed, ${report.counts.fail} failed, ${report.counts.skip} skipped. Report: ${reportFile}\n`,
	);
	const known = failed.filter((row) =>
		row.note.startsWith("known environment issue"),
	);
	if (known.length > 0) {
		process.stdout.write(
			`${known.length} failed step(s) carry known Windows environment issues; they stay red until fixed (see docs/test-plan.md section 2.13).\n`,
		);
	}
	return failed.length === 0 ? 0 : 1;
}

main().then(
	(code) => process.exit(code),
	(error) => {
		process.stderr.write(
			`regression: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exit(2);
	},
);
