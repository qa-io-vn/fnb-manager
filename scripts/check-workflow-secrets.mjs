#!/usr/bin/env node
// NFR-SEC-08: a cloud secret is exposed only to the steps that use it, never to a whole workflow or job.
//
//   node scripts/check-workflow-secrets.mjs              check every file in .github/workflows
//   node scripts/check-workflow-secrets.mjs --self-test  check the rule on planted workflows
//
// It reads the workflow files as indented text: an `env:` map at the top level or directly under a job that names
// `secrets.` or `secrets[…]` (a matrix leg's `secrets[format(…)]`) is a finding, as is a job-level `secrets: inherit`.
// Step-level `env:` and `with:` maps and a job's `environment:` are allowed.
// The no-echo lint (repo split step 5): an echo or printf in a run block may not print a value that comes from a
// secret or a variable (by its env name, job- or step-level), unless the line masks it (`::add-mask::`) or writes it
// into a pipe or a file of the job; GitHub's step outputs, summary and env count as the log. A `${{ secrets.… }}` or
// `${{ vars.… }}` inside a run block is a finding too.
// It prints `file:line` and the variable, never a value, and exits 1 on any finding.
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// A secret reached by name (secrets.X) or by an expression (secrets[format('ZALO_APP_SECRET_BRAND_{0}', matrix.n)]).
const SECRET_REFERENCE = /\bsecrets\s*(\.|\[)/;
// A value that must not be echoed: a secret, or a variable (vars.X), which GitHub does not mask by itself.
const SENSITIVE_REFERENCE = /\$\{\{[^}]*\b(secrets|vars)\s*(\.|\[)/;

function indentOf(line) {
	return line.length - line.trimStart().length;
}

/** Findings for one workflow text: `{ line, scope, name }` per secret outside a step. */
export function findWideSecrets(text) {
	const lines = text.replace(/\r/g, "").split("\n");
	const findings = [];
	let inJobs = false;
	let jobIndent = -1;
	let envBlock = null;
	lines.forEach((raw, index) => {
		const line = raw.replace(/\s+#.*$/, "");
		if (line.trim() === "" || line.trimStart().startsWith("#")) return;
		const indent = indentOf(line);
		if (envBlock !== null && indent <= envBlock.indent) envBlock = null;
		if (indent === 0) {
			inJobs = /^jobs:\s*$/.test(line);
			jobIndent = -1;
			if (/^env:\s*$/.test(line)) envBlock = { indent: 0, scope: "workflow" };
			return;
		}
		if (inJobs && jobIndent === -1 && /^\s+[\w-]+:\s*$/.test(line)) {
			jobIndent = indent;
		}
		if (inJobs && indent === jobIndent + 2 && jobIndent !== -1) {
			if (/^\s+env:\s*$/.test(line)) {
				envBlock = { indent, scope: "job" };
				return;
			}
			if (/^\s+secrets:\s*inherit\s*$/.test(line)) {
				findings.push({
					line: index + 1,
					scope: "job",
					name: "secrets: inherit",
				});
			}
		}
		if (envBlock !== null && SECRET_REFERENCE.test(line)) {
			findings.push({
				line: index + 1,
				scope: envBlock.scope,
				name: line.trim().split(":")[0],
			});
		}
	});
	return findings;
}

function namesIn(lines) {
	const names = new Set();
	for (const line of lines) {
		const match = /^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
		if (match && SENSITIVE_REFERENCE.test(match[2])) names.add(match[1]);
	}
	return names;
}

// An echo or printf that writes into a pipe or a file of the job (not GitHub's step outputs, summary or env)
// does not reach the log.
function writesAway(line) {
	if (/(^|[^|])\|(?!\|)/.test(line.replace(/\|\|/g, ""))) return true;
	const redirect = /(?<![0-9&])>>?\s*("?)([^\s"]+)\1/.exec(line);
	return redirect !== null && !/^\$\{?GITHUB_/.test(redirect[2]);
}

/**
 * The no-echo lint (repo split step 5): a step's echo or printf may not print a value that comes from a secret or a
 * variable, by its env name ($NAME, ${NAME}) or by an expression in the shell line; `::add-mask::` lines and writes
 * into a pipe or a file are allowed. Any `${{ secrets.… }}` or `${{ vars.… }}` inside a run block is a finding too:
 * such values reach the shell through env. Returns `{ line, name }` per finding, never a value.
 */
export function findEchoedValues(text) {
	const lines = text.replace(/\r/g, "").split("\n");
	const findings = [];
	let jobIndent = -1;
	let inJobs = false;
	let jobNames = new Set();
	let step = null;
	let block = null;
	const finishStep = () => {
		if (step === null) return;
		const sensitive = new Set([...jobNames, ...namesIn(step.env)]);
		for (const { line, number } of step.run) {
			if (SENSITIVE_REFERENCE.test(line)) {
				findings.push({
					line: number,
					name: "an expression of secrets or vars in a run line",
				});
				continue;
			}
			// One command at a time: `test -n "$TOKEN" || echo "missing"` prints no value.
			for (const command of line.split(/;|&&|\|\|/)) {
				if (!/\b(echo|printf)\b/.test(command)) continue;
				if (command.includes("::add-mask::") || writesAway(command)) continue;
				for (const name of sensitive) {
					if (new RegExp(`\\$\\{?${name}\\b`).test(command)) {
						findings.push({ line: number, name });
					}
				}
			}
		}
		step = null;
	};
	lines.forEach((raw, index) => {
		const number = index + 1;
		if (raw.trim() === "" || raw.trimStart().startsWith("#")) {
			return;
		}
		const indent = indentOf(raw);
		if (block !== null && indent <= block.indent) block = null;
		if (block !== null) {
			if (block.kind === "run") step.run.push({ line: raw, number });
			else if (block.kind === "step-env") step.env.push(raw);
			else if (block.kind === "job-env") block.lines.push(raw);
			if (block.kind === "job-env") jobNames = namesIn(block.lines);
			return;
		}
		if (indent === 0) {
			finishStep();
			inJobs = /^jobs:\s*$/.test(raw);
			jobIndent = -1;
			return;
		}
		if (!inJobs) return;
		if (jobIndent === -1 || indent <= jobIndent) {
			if (/^\s+[\w-]+:\s*$/.test(raw)) {
				finishStep();
				jobIndent = indent;
				jobNames = new Set();
			}
			return;
		}
		if (indent === jobIndent + 2 && /^\s+env:\s*$/.test(raw)) {
			finishStep();
			block = { kind: "job-env", indent, lines: [] };
			return;
		}
		const item = /^(\s+)- (.*)$/.exec(raw);
		if (item && indent > jobIndent + 2) {
			finishStep();
			step = { indent, env: [], run: [] };
			raw = `${item[1]}  ${item[2]}`;
		}
		if (step === null) return;
		const key = /^\s+(env|run):\s*(.*)$/.exec(raw);
		if (key && indentOf(raw) === step.indent + 2) {
			if (key[1] === "env" && key[2] === "") {
				block = { kind: "step-env", indent: step.indent + 2 };
			} else if (key[1] === "run") {
				if (/^[|>][-+]?$/.test(key[2])) {
					block = { kind: "run", indent: step.indent + 2 };
				} else {
					step.run.push({ line: key[2], number });
				}
			}
		}
	});
	finishStep();
	return findings;
}

export function checkDirectory(directory) {
	const findings = [];
	for (const name of readdirSync(directory).sort()) {
		if (!/\.ya?ml$/.test(name)) continue;
		const text = readFileSync(join(directory, name), "utf8");
		for (const finding of findWideSecrets(text)) {
			findings.push({ file: name, ...finding });
		}
		for (const finding of findEchoedValues(text)) {
			findings.push({ file: name, scope: "echo", ...finding });
		}
	}
	return findings;
}

function report(findings, label) {
	for (const finding of findings) {
		console.error(
			finding.scope === "echo"
				? `${label}/${finding.file}:${finding.line}: a shell line prints ${finding.name}; mask it, write it to a file, or leave it out of echo`
				: `${label}/${finding.file}:${finding.line}: ${finding.scope}-level secret ${finding.name}; move it to the steps that use it`,
		);
	}
}

function expression(text) {
	return ["$", "{{ ", text, " }}"].join("");
}

function secretRef(name) {
	return ["$", "{{ secrets.", name, " }}"].join("");
}

function selfTest() {
	const folder = mkdtempSync(join(tmpdir(), "workflow-secrets-"));
	const failures = [];
	try {
		const fixtures = {
			"job-level.yml": [
				"name: planted",
				"jobs:",
				"  build:",
				"    runs-on: ubuntu-latest",
				"    env:",
				`      TOKEN: ${secretRef("TOKEN")}`,
				"      PLAIN: value",
				"    steps:",
				"      - run: echo",
			],
			"workflow-level.yml": [
				"name: planted",
				"env:",
				`  PASSWORD: ${secretRef("PASSWORD")}`,
				"jobs:",
				"  build:",
				"    runs-on: ubuntu-latest",
				"    steps:",
				"      - run: echo",
			],
			"inherit.yml": [
				"name: planted",
				"jobs:",
				"  call:",
				"    uses: ./.github/workflows/other.yml",
				"    secrets: inherit",
			],
			"step-level.yml": [
				"name: allowed",
				"env:",
				"  PLAIN: value",
				"jobs:",
				"  build:",
				"    runs-on: ubuntu-latest",
				"    env:",
				"      CI: '1'",
				"    steps:",
				"      - name: Link",
				"        env:",
				`          TOKEN: ${secretRef("TOKEN")}`,
				"        run: echo",
				"      - uses: some/action@v1",
				"        with:",
				`          token: ${secretRef("TOKEN")}`,
				"  second:",
				"    runs-on: ubuntu-latest",
				"    steps:",
				"      - name: Check",
				"        env:",
				`          ID: ${secretRef("ID")}`,
				"        run: echo",
			],
			"matrix-secret.yml": [
				"name: planted",
				"jobs:",
				"  run:",
				"    runs-on: ubuntu-latest",
				`    environment: ${expression("matrix.environment")}`,
				"    env:",
				`      APP: \${{ secrets[format('ZALO_APP_SECRET_BRAND_{0}', matrix.n)] }}`,
				"    steps:",
				"      - run: echo",
			],
			"echo.yml": [
				"name: planted echoes",
				"jobs:",
				"  run:",
				"    runs-on: ubuntu-latest",
				"    environment: system-p1",
				"    env:",
				`      URL: ${expression("vars.SUPABASE_URL")}`,
				"    steps:",
				"      - name: Prints",
				"        env:",
				`          TOKEN: ${secretRef("TOKEN")}`,
				`          PLAIN: ${expression("github.sha")}`,
				"        run: |",
				'          echo "token $TOKEN"',
				['          printf "%s" "$', '{URL}" >> "$GITHUB_STEP_SUMMARY"'].join(
					"",
				),
				'          echo "url=$URL" >> "$GITHUB_OUTPUT"',
				`          echo ${expression("vars.SUPABASE_URL")}`,
				'          echo "::add-mask::$TOKEN"',
				'          printf "%s\\n" "$TOKEN" > key.txt',
				'          printf "%s" "$TOKEN" | some-command --stdin',
				'          echo "plain $PLAIN"',
				'          test -n "$TOKEN" || echo "missing"',
				`      - run: echo "\${{ secrets[format('A_{0}', matrix.n)] }}"`,
			],
		};
		for (const [name, lines] of Object.entries(fixtures)) {
			writeFileSync(join(folder, name), `${lines.join("\n")}\n`);
		}
		const findings = checkDirectory(folder);
		const summary = findings.map(
			(finding) =>
				`${finding.file}:${finding.line}:${finding.scope}:${finding.name}`,
		);
		const wanted = [
			"echo.yml:14:echo:TOKEN",
			"echo.yml:15:echo:URL",
			"echo.yml:16:echo:URL",
			"echo.yml:17:echo:an expression of secrets or vars in a run line",
			"echo.yml:23:echo:an expression of secrets or vars in a run line",
			"inherit.yml:5:job:secrets: inherit",
			"job-level.yml:6:job:TOKEN",
			"matrix-secret.yml:7:job:APP",
			"workflow-level.yml:3:workflow:PASSWORD",
		];
		if (JSON.stringify(summary) !== JSON.stringify(wanted)) {
			failures.push(
				`findings ${JSON.stringify(summary)}, wanted ${JSON.stringify(wanted)}`,
			);
		}
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
	if (failures.length > 0) {
		for (const failure of failures) console.error(`self-test: ${failure}`);
		process.exit(1);
	}
	console.log("check-workflow-secrets self-test: all checks passed");
}

function main(argv) {
	if (argv.includes("--self-test")) {
		selfTest();
		return;
	}
	const findings = checkDirectory(join(ROOT, ".github", "workflows"));
	if (findings.length > 0) {
		report(findings, ".github/workflows");
		process.exit(1);
	}
	console.log("check-workflow-secrets: no workflow- or job-level secret");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	main(process.argv.slice(2));
}
