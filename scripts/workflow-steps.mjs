// Shared by the tests that read .github/workflows as indented text (notify-workflows, backup-repo, system-workflows):
// the steps of a job, and a way to run one step's shell for real under bash with fake commands first on the PATH, so
// no test reaches GitHub, a database or a provider.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const WORKFLOWS = fileURLToPath(
	new URL("../.github/workflows", import.meta.url),
);

/** A GitHub expression as a workflow carries it, written so that no string here reads as a JavaScript template. */
export function expression(text) {
	return ["$", "{{ ", text, " }}"].join("");
}

/** A workflow file's text with LF line endings. */
export function readWorkflow(file) {
	return readFileSync(join(WORKFLOWS, file), "utf8").replace(/\r\n/g, "\n");
}

function indentOf(line) {
	return line.length - line.trimStart().length;
}

function parseKey(step, text) {
	if (text.trimStart().startsWith("#")) return null;
	const match = /^([\w-]+):\s*(.*)$/.exec(text);
	if (!match) return null;
	const [, key, value] = match;
	step.keys.push(key);
	if (key === "env" && value === "") return { key: "env" };
	if (key === "run" && (value === "|" || value === ">-")) {
		const block = { key: "run", lines: [] };
		step.run = "";
		return block;
	}
	step[key] = value;
	return null;
}

/** The steps of one job as `{ name, uses, if, env, run, keys }`, read from the indented text. */
export function stepsOf(text, job) {
	const lines = text.split("\n");
	const jobLine = lines.indexOf(`  ${job}:`);
	assert.notEqual(jobLine, -1, `job ${job} not found`);
	let index = lines.findIndex(
		(line, at) => at > jobLine && line === "    steps:",
	);
	assert.notEqual(index, -1, `job ${job} has no steps`);
	const steps = [];
	let step = null;
	let block = null;
	for (index += 1; index < lines.length; index += 1) {
		const line = lines[index];
		if (line.trim() === "") {
			if (block?.key === "run") block.lines.push("");
			continue;
		}
		const indent = indentOf(line);
		if (indent < 6) break;
		if (indent === 6 && line.startsWith("      - ")) {
			step = { env: {}, keys: [], run: undefined };
			steps.push(step);
			block = null;
			const rest = line.slice(8);
			block = parseKey(step, rest);
			continue;
		}
		if (block !== null && indent > 8) {
			if (block.key === "env") {
				const match = /^\s+([A-Z_][A-Z0-9_]*):\s*(.*)$/.exec(line);
				if (match) step.env[match[1]] = match[2];
			} else if (block.key === "run") {
				block.lines.push(line.slice(10));
				step.run = block.lines.join("\n");
			}
			continue;
		}
		if (indent === 8) {
			block = parseKey(step, line.slice(8));
		}
	}
	return steps;
}

/** Writes each fake command as an executable bash script into `directory`. */
export function fakeCommands(directory, scripts) {
	for (const [name, body] of Object.entries(scripts)) {
		const path = join(directory, name);
		writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`);
		chmodSync(path, 0o755);
	}
}

export const bashAvailable = spawnSync("bash", ["-c", "exit 0"]).status === 0;

/**
 * Runs a step's shell under bash in an empty folder, with `fakes` first on the PATH and GitHub's output, summary and
 * a call log as files. `inspect(cwd)` runs before the folder is deleted, and its answer comes back as `inspected`.
 * `strict` uses the flags GitHub gives a `run:` block (-e -o pipefail, no profile).
 */
export function runStep(
	script,
	environment,
	fakes,
	{ inspect, strict = false } = {},
) {
	const directory = mkdtempSync(join(tmpdir(), "workflow-step-"));
	try {
		const bin = join(directory, "bin");
		const cwd = join(directory, "cwd");
		mkdirSync(bin);
		mkdirSync(cwd);
		fakeCommands(bin, fakes);
		const output = join(directory, "output");
		const summary = join(directory, "summary");
		const calls = join(directory, "calls");
		writeFileSync(output, "");
		writeFileSync(summary, "");
		writeFileSync(calls, "");
		const scriptFile = join(directory, "step.sh");
		writeFileSync(scriptFile, script);
		const flags = strict
			? ["--noprofile", "--norc", "-eo", "pipefail", scriptFile]
			: ["-e", scriptFile];
		const result = spawnSync("bash", flags, {
			cwd,
			encoding: "utf8",
			env: {
				PATH: `${bin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH}`,
				GITHUB_OUTPUT: output,
				GITHUB_STEP_SUMMARY: summary,
				CALLS: calls,
				...environment,
			},
		});
		return {
			status: result.status,
			stdout: result.stdout,
			stderr: result.stderr,
			output: readFileSync(output, "utf8"),
			summary: readFileSync(summary, "utf8"),
			calls: readFileSync(calls, "utf8"),
			inspected: inspect === undefined ? undefined : inspect(cwd),
		};
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}
