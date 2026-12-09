// node --test scripts/deploy-web-systems.test.mjs: how deploy-web.yml hands the manager page its systems list
// (the shop switcher, phase 1D). The workflow is read as text. Its two shell blocks run here under bash with a
// stand-in for pnpm, and the guard's expression is evaluated by a reader of exactly its form: contains(…) joined
// by ||, which GitHub compares without regard to case. Nothing reaches GitHub.
//
// ISTQB design. Equivalence partitions of the variable's text (unset, white space, a list with publishable keys,
// with an anon JWT, with a secret key, with a service_role JWT), boundary values of the base64 alignment (the three
// byte offsets a JWT payload can put "service_role" at), a decision table of the build step (list or none ×
// build passes or fails), error guessing (a list over several lines, white space around it, the word in a label)
// and the security cases: no step holds the list before the guard, the guard prints no value, a failed build
// leaves nothing to upload, and nothing switches the guard off or carries the list past it (no condition and no
// continue-on-error on a step of the build job, no variable read except by its name, no workflow-level env).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WORKFLOWS = fileURLToPath(
	new URL("../.github/workflows", import.meta.url),
);
const VARIABLE = "vars.WEB_SYSTEMS_JSON";
const OPEN = ["$", "{{ "].join("");

function read(file) {
	return readFileSync(join(WORKFLOWS, file), "utf8").replace(/\r\n/g, "\n");
}

function jobText(text, job) {
	const start = text.indexOf(`\n  ${job}:\n`);
	assert.notEqual(start, -1, `job ${job} not found`);
	const rest = text.slice(start + 1);
	const next = rest.slice(3).search(/\n {2}[\w-]+:\n/);
	return next === -1 ? rest : rest.slice(0, next + 4);
}

/** The steps of a job, each from its "      - " line on, comment lines left out. */
function stepsOf(job) {
	const code = job
		.split("\n")
		.filter((line) => !line.trimStart().startsWith("#"))
		.join("\n");
	return code
		.split(/\n(?= {6}- )/)
		.slice(1)
		.map((step) => step.trimEnd());
}

/** The shell text of a step's `run: |` block. */
function runBlock(step) {
	const lines = step.split("\n");
	const start = lines.findIndex((line) => /^ {8}run: \|$/.test(line));
	assert.notEqual(start, -1, "the step has no run block");
	const block = [];
	for (const line of lines.slice(start + 1)) {
		if (line.trim() !== "" && !line.startsWith(" ".repeat(10))) break;
		block.push(line.slice(10));
	}
	return `${block.join("\n")}\n`;
}

/** `{ NAME: raw text }` of a step's env map. */
function envOf(step) {
	const lines = step.split("\n");
	const start = lines.findIndex((line) => /^ {8}env:$/.test(line));
	const env = {};
	if (start === -1) return env;
	for (const line of lines.slice(start + 1)) {
		const entry = /^ {10}([A-Z0-9_]+): (.*)$/.exec(line);
		if (entry === null) break;
		env[entry[1]] = entry[2];
	}
	return env;
}

const workflow = read("deploy-web.yml");
const steps = stepsOf(jobText(workflow, "build"));
const guard = steps.find((step) =>
	step.includes("name: Refuse a systems list that holds a secret key"),
);
const managerBuild = steps.find((step) =>
	step.includes("name: Build or use the placeholder"),
);
const counterBuild = steps.find((step) =>
	step.includes("name: Build the counter app into the same site"),
);

/**
 * The guard's expression as GitHub evaluates it: every contains(vars.WEB_SYSTEMS_JSON, '<text>') joined by ||, a
 * string search that ignores case; an unset variable is the empty string.
 */
function guardNeedles() {
	const expression = envOf(guard).LIST_HOLDS_A_SECRET_KEY ?? "";
	const call = `contains\\(${VARIABLE.replace(".", "\\.")}, '([^']+)'\\)`;
	assert.match(
		expression,
		new RegExp(`^\\$\\{\\{ ${call}( \\|\\| ${call})* \\}\\}$`),
		"the guard is no longer contains(…) joined by ||: this test's reader must follow it",
	);
	return [...expression.matchAll(new RegExp(call, "g"))].map(
		(match) => match[1],
	);
}

function guardAnswers(variable) {
	const text = (variable ?? "").toLowerCase();
	return guardNeedles().some((needle) => text.includes(needle.toLowerCase()));
}

function jwt(payload, encoding = "base64url") {
	const encode = (value) =>
		Buffer.from(JSON.stringify(value)).toString(encoding).replace(/=+$/, "");
	return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.c2lnbmF0dXJlLXBhcnQ`;
}

// Joined at run time, so no scan of this repository reads a key in this file.
const PUBLISHABLE = ["sb", "publishable", "AbCdEfGh12345678"].join("_");
const SECRET = ["sb", "secret", "AbCdEfGh12345678"].join("_");
const SERVICE = ["service", "role"].join("_");

function list(secondKey = `${PUBLISHABLE}two`) {
	return JSON.stringify([
		{
			id: "p1",
			label: "System 1",
			url: "https://system-one.example",
			publishableKey: PUBLISHABLE,
		},
		{
			id: "p2",
			label: "System 2",
			url: "https://system-two.example",
			publishableKey: secondKey,
		},
	]);
}

test("the guard is the first step of the build job, and until it has run no step holds the list", () => {
	assert.ok(guard, "the guard step is missing");
	assert.equal(steps[0], guard, "a step runs before the guard");
	// static review: the guard reaches the variable only inside contains(…), which answers true or false
	const bare = `${OPEN}${VARIABLE} }}`;
	assert.ok(!guard.includes(bare), "the guard step holds the list itself");
	const holders = steps.filter((step) => step.includes(bare));
	assert.deepEqual(
		holders,
		[managerBuild],
		"the list is held by the manager build only",
	);
	assert.ok(steps.indexOf(managerBuild) > steps.indexOf(guard));
	assert.doesNotMatch(
		jobText(workflow, "build"),
		/\n {4}env:\n/,
		"the build job has a job-level env",
	);
	assert.doesNotMatch(jobText(workflow, "deploy"), /WEB_SYSTEMS_JSON/);
});

/** The workflow without its comment lines: what GitHub evaluates. */
const workflowCode = workflow
	.split("\n")
	.filter((line) => !line.trimStart().startsWith("#"))
	.join("\n");

test("nothing switches the guard off: no step of the build job is conditional or allowed to fail", () => {
	// error guessing, each a one-line change after which a list with a secret key reaches the build step, whose
	// env GitHub prints in a public log: "if: false" or "continue-on-error: true" on the guard, "if: always()" on
	// a later step
	assert.ok(steps.length >= 2);
	for (const step of steps) {
		const name = step.split("\n")[0].trim();
		assert.doesNotMatch(
			step,
			/^(?: {6}- | {8})if:/m,
			`a step of the build job has a condition: ${name}`,
		);
		assert.doesNotMatch(
			step,
			/^(?: {6}- | {8})continue-on-error:/m,
			`a step of the build job may fail without stopping the run: ${name}`,
		);
	}
	// the guard takes one value, the answer of its expression, and nothing through an action's inputs
	assert.deepEqual(Object.keys(envOf(guard)), ["LIST_HOLDS_A_SECRET_KEY"]);
	assert.doesNotMatch(guard, /^ {8}(?:with|uses):/m);
});

test("no step reads the variables whole or by a computed name, and the workflow has no env of its own", () => {
	// every use of the vars context names one of the three variables: toJSON(vars), vars[...] or a bare vars would
	// hand a step the list (and every other variable) without naming it
	const uses = [...workflowCode.matchAll(/\bvars\b(?:\.([A-Za-z0-9_]+))?/g)];
	assert.ok(uses.length > 0);
	for (const use of uses) {
		assert.ok(
			["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "WEB_SYSTEMS_JSON"].includes(
				use[1],
			),
			`the vars context is read other than by a known name: ${use[0]}`,
		);
	}
	assert.doesNotMatch(workflowCode, /toJSON\s*\(\s*vars\b/i);
	// a workflow-level env would stand in the env header of every step, the guard's included
	assert.doesNotMatch(workflowCode, /^env:/m, "the workflow has an env");
	// outside the guard and the manager build no line names the list at all, and the manager build names it once
	const elsewhere = workflowCode.replace(guard, "").replace(managerBuild, "");
	assert.ok(!elsewhere.includes("WEB_SYSTEMS_JSON"));
	assert.equal(managerBuild.split(VARIABLE).length - 1, 1);
});

test("the manager build keeps the two single-system variables beside the list (the legacy system's session)", () => {
	assert.deepEqual(envOf(managerBuild), {
		VITE_BASE_PATH: `${OPEN}steps.pages.outputs.base_path }}/`,
		VITE_SUPABASE_URL: `${OPEN}vars.SUPABASE_URL }}`,
		VITE_SUPABASE_PUBLISHABLE_KEY: `${OPEN}vars.SUPABASE_PUBLISHABLE_KEY }}`,
		VITE_SYSTEMS: `${OPEN}${VARIABLE} }}`,
	});
});

test("the counter stays one system per build: it never sees the list", () => {
	const env = envOf(counterBuild);
	assert.deepEqual(Object.keys(env).sort(), [
		"COUNTER_NEUTRAL_BRAND",
		"SITE",
		"VITE_BASE_PATH",
		"VITE_SUPABASE_PUBLISHABLE_KEY",
		"VITE_SUPABASE_URL",
	]);
	assert.doesNotMatch(counterBuild, /SYSTEMS/);
});

test("the guard lets a list of publishable keys and anon JWTs through, and an unset or blank variable", () => {
	// equivalence partitions that must pass
	assert.equal(guardAnswers(undefined), false);
	assert.equal(guardAnswers(""), false);
	assert.equal(guardAnswers(" \n\t"), false);
	assert.equal(guardAnswers(list()), false);
	for (let length = 0; length < 60; length += 1) {
		const anon = jwt({
			iss: "supabase",
			ref: "abcdefghijklmnopqrstuvwxyz".repeat(3).slice(0, length),
			role: "anon",
			iat: 1700000000 + length,
			exp: 2000000000 + length,
		});
		assert.equal(
			guardAnswers(list(anon)),
			false,
			`an anon key was refused (ref of ${length})`,
		);
	}
});

test("the guard refuses a secret key, in any case of letters", () => {
	assert.equal(guardAnswers(list(SECRET)), true);
	assert.equal(guardAnswers(list(SECRET.toUpperCase())), true);
	assert.equal(guardAnswers(`  ${list(SECRET)}\n`), true);
});

test("the guard refuses a service_role JWT wherever its payload puts the role (the three base64 alignments)", () => {
	const seen = new Set();
	for (const encoding of ["base64url", "base64"]) {
		// boundary values: a ref of 0 to 59 characters moves "service_role" through every byte offset modulo 3
		for (let length = 0; length < 60; length += 1) {
			const payload = {
				iss: "supabase",
				ref: "abcdefghijklmnopqrstuvwxyz".repeat(3).slice(0, length),
				role: SERVICE,
				iat: 1700000000,
				exp: 2000000000,
			};
			seen.add(JSON.stringify(payload).indexOf(SERVICE) % 3);
			const key = jwt(payload, encoding);
			assert.ok(!key.includes(SERVICE), "the test key shows the role in clear");
			assert.equal(
				guardAnswers(list(key)),
				true,
				`a service_role key passed (${encoding}, ref of ${length})`,
			);
		}
	}
	assert.deepEqual([...seen].sort(), [0, 1, 2]);
	// error guessing: the role named in clear, as a pasted settings object would
	assert.equal(guardAnswers(`{"${SERVICE}":"x"}`), true);
});

test("the guard's base64 texts are exactly the characters of service_role that no neighbour byte changes", () => {
	// For each offset the word is encoded between filler bytes of all zeros and of all ones; the characters both
	// encodings share at the word's place are the ones that depend on the word alone.
	const stable = [0, 1, 2].map((offset) => {
		const encode = (fill) =>
			Buffer.concat([
				Buffer.alloc(offset, fill),
				Buffer.from(SERVICE),
				Buffer.alloc(3, fill),
			]).toString("base64");
		const [zeros, ones] = [encode(0x00), encode(0xff)];
		let shared = "";
		for (let index = 0; index < zeros.length; index += 1) {
			if (zeros[index] === ones[index]) shared += zeros[index];
			else if (shared !== "") break;
		}
		return shared;
	});
	const needles = guardNeedles();
	assert.deepEqual(needles.slice(0, 2), [
		["sb", "secret", ""].join("_"),
		SERVICE,
	]);
	assert.deepEqual(needles.slice(2), stable);
	for (const needle of stable) assert.match(needle, /^[A-Za-z0-9]{15,16}$/);
});

// GitHub runs a step's block with bash -e -o pipefail. On Windows only Git's bash will do (a test started from
// Git Bash); on the runners bash is always there.
const canRunBash = process.platform !== "win32" || Boolean(process.env.MSYSTEM);
const noBash = canRunBash ? false : "bash of Git for Windows is not this shell";

function runStep(script, env, files = {}) {
	const folder = mkdtempSync(join(tmpdir(), "fnb-deploy-web-"));
	try {
		const bin = join(folder, "bin");
		mkdirSync(bin);
		for (const [name, content] of Object.entries(files)) {
			const path = join(folder, name);
			mkdirSync(join(path, ".."), { recursive: true });
			writeFileSync(path, content, { mode: 0o755 });
		}
		writeFileSync(join(folder, "step.sh"), script);
		const output = join(folder, "github-output.txt");
		writeFileSync(output, "");
		const result = spawnSync("bash", ["-eo", "pipefail", "step.sh"], {
			cwd: folder,
			encoding: "utf8",
			env: {
				...process.env,
				PATH: `${bin}${delimiter}${process.env.PATH}`,
				GITHUB_OUTPUT: output.replaceAll("\\", "/"),
				RECORD: folder.replaceAll("\\", "/"),
				...env,
			},
		});
		const recorded = (name) =>
			existsSync(join(folder, name))
				? readFileSync(join(folder, name), "utf8")
				: null;
		return {
			status: result.status,
			log: `${result.stdout}${result.stderr}`,
			output: readFileSync(output, "utf8"),
			state: recorded("systems.state"),
			systems: recorded("systems.value"),
			url: recorded("url.value"),
		};
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

test("the guard's shell stops the run on true without printing a value, and passes on false", {
	skip: noBash,
}, () => {
	// decision table of the one flag
	const stopped = runStep(runBlock(guard), {
		LIST_HOLDS_A_SECRET_KEY: "true",
	});
	assert.equal(stopped.status, 1);
	assert.match(stopped.log, /^::error::The variable WEB_SYSTEMS_JSON holds /);
	assert.equal(stopped.log.trim().split("\n").length, 1);
	for (const flag of ["false", ""]) {
		const passed = runStep(runBlock(guard), {
			LIST_HOLDS_A_SECRET_KEY: flag,
		});
		assert.equal(passed.status, 0);
		assert.equal(passed.log, "");
	}
});

/** Stands in for pnpm: notes whether the build sees VITE_SYSTEMS and its exact text, then passes or fails. */
const PNPM = `#!/usr/bin/env bash
if [ -z "\${VITE_SYSTEMS+set}" ]; then
  printf 'unset' > "$RECORD/systems.state"
else
  printf 'set' > "$RECORD/systems.state"
  printf '%s' "$VITE_SYSTEMS" > "$RECORD/systems.value"
fi
printf '%s' "$VITE_SUPABASE_URL" > "$RECORD/url.value"
printf '%s' "$*" > "$RECORD/arguments.value"
exit "\${PNPM_EXIT:-0}"
`;

function build(variable, exit = "0") {
	return runStep(
		runBlock(managerBuild),
		{
			VITE_BASE_PATH: "/",
			VITE_SUPABASE_URL: "https://system-one.example",
			VITE_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
			VITE_SYSTEMS: variable,
			PNPM_EXIT: exit,
		},
		{ "bin/pnpm": PNPM, "apps/web/package.json": "{}" },
	);
}

test("without a list the build's environment has no VITE_SYSTEMS at all: the one-system build of before", {
	skip: noBash,
}, () => {
	// equivalence partition "no list": GitHub hands an unset variable over as the empty string
	for (const blank of ["", " ", "\n", "\t \r\n  "]) {
		const run = build(blank);
		assert.equal(run.status, 0, run.log);
		assert.equal(run.state, "unset", JSON.stringify(blank));
		assert.equal(run.url, "https://system-one.example");
		assert.equal(run.output, "path=apps/web/dist\n");
	}
});

test("a list reaches the build byte for byte, on one line or on several", {
	skip: noBash,
}, () => {
	const pretty = JSON.stringify(JSON.parse(list()), null, 2);
	for (const value of [list(), pretty, `\n  ${list()}  \n`, "[{"]) {
		const run = build(value);
		assert.equal(run.status, 0, run.log);
		assert.equal(run.state, "set");
		assert.equal(run.systems, value);
		assert.equal(run.url, "https://system-one.example");
	}
});

test("a build that fails (a bad list, a secret key) fails the step, and no site path is left to upload", {
	skip: noBash,
}, () => {
	for (const value of ["", list(), "[{"]) {
		const run = build(value, "1");
		assert.equal(run.status, 1);
		assert.equal(run.output, "");
		assert.equal(run.log, "", "the step printed something of its own");
	}
});

test("CI builds the manager page over two invented systems, the first one the single project of before", () => {
	const ci = read("ci.yml");
	const step = stepsOf(jobText(ci, "code")).find((candidate) =>
		candidate.includes("VITE_SYSTEMS:"),
	);
	assert.ok(step, "ci.yml has no build with a systems list");
	assert.match(step, /run: pnpm --filter @fnb\/web build$/);
	const env = envOf(step);
	const systems = JSON.parse(env.VITE_SYSTEMS.replace(/^'|'$/g, ""));
	assert.equal(systems.length, 2);
	assert.equal(systems[0].url, env.VITE_SUPABASE_URL);
	assert.equal(systems[0].publishableKey, env.VITE_SUPABASE_PUBLISHABLE_KEY);
	for (const system of systems) {
		assert.match(system.url, /^https:\/\/[a-z-]+\.example$/);
		assert.ok(system.publishableKey.startsWith("sb_publishable_"));
	}
	assert.equal(guardAnswers(env.VITE_SYSTEMS), false);
	assert.match(ci, /run: node --test scripts\/deploy-web-systems\.test\.mjs\n/);
});
