// The release check's own rules (node --test scripts/release-check.test.mjs; no install, no network, no stack):
// where it runs (a decision table of --where, RELEASE_CHECK and the default), the guard that keeps the shared stack
// out, the rewrite of the stack's configuration, the report and exit code from recorded step results, the pull request
// opened over a fake GitHub, and the workflows' wiring (the heavy jobs follow RELEASE_CHECK on a pull request only).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	assertThrowawayStack,
	buildReport,
	ciOnlySteps,
	clockLibrary,
	configPorts,
	configProjectId,
	EXPECTED_SKIPS,
	exitCode,
	githubSteps,
	includesStep,
	openPullRequest,
	PROJECT_ID,
	packEnvironment,
	parseArguments,
	parseStatus,
	parseTestCounts,
	reportMarkdown,
	repositoryFromRemote,
	resolveWhere,
	rewriteConfig,
} from "./release-check.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) =>
	readFileSync(`${ROOT}${path}`, "utf8").replace(/\r\n/g, "\n");

describe("where the release check runs: --where × RELEASE_CHECK × default", () => {
	// Decision table: the flag wins when given and valid; a bad flag is refused whatever the variable says; without a
	// flag the variable decides (case and spaces ignored, as GitHub's == ignores case); empty or unset means local; a
	// bad variable is refused rather than guessed.
	const UNSET = undefined;
	const rows = [
		// flag, RELEASE_CHECK, expected where or "error", expected source
		[null, UNSET, "local", "default"],
		[null, "", "local", "default"],
		[null, "  ", "local", "default"],
		[null, "local", "local", "RELEASE_CHECK"],
		[null, "github", "github", "RELEASE_CHECK"],
		[null, "GitHub", "github", "RELEASE_CHECK"],
		[null, " github ", "github", "RELEASE_CHECK"],
		[null, "cloud", "error"],
		[null, "true", "error"],
		["local", UNSET, "local", "--where"],
		["local", "github", "local", "--where"],
		["local", "cloud", "local", "--where"],
		["github", UNSET, "github", "--where"],
		["github", "local", "github", "--where"],
		["GITHUB", "local", "github", "--where"],
		["remote", UNSET, "error"],
		["remote", "local", "error"],
		["", "github", "error"],
	];
	for (const [flag, variable, expected, source] of rows) {
		test(`--where ${JSON.stringify(flag)}, RELEASE_CHECK ${JSON.stringify(variable)} → ${expected}`, () => {
			const environment = variable === UNSET ? {} : { RELEASE_CHECK: variable };
			if (expected === "error") {
				assert.throws(
					() => resolveWhere(flag, environment),
					/must be local or github/,
				);
			} else {
				assert.deepEqual(resolveWhere(flag, environment), {
					where: expected,
					source,
				});
			}
		});
	}

	test("the arguments: both spellings of --where, --ref, --only and --skip lists, --run", () => {
		assert.deepEqual(parseArguments([]).where, null);
		assert.equal(parseArguments(["--where", "github"]).where, "github");
		assert.equal(parseArguments(["--where=local"]).where, "local");
		assert.equal(parseArguments(["--ref", "release-x"]).ref, "release-x");
		assert.deepEqual(
			[...parseArguments(["--only", "pgtap, check-openapi"]).only],
			["pgtap", "check-openapi"],
		);
		assert.deepEqual([...parseArguments(["--skip", "lint"]).skip], ["lint"]);
		assert.equal(parseArguments(["--run"]).run, true);
		assert.equal(parseArguments([]).only, null);
	});

	test("a missing value or an unknown argument is refused", () => {
		assert.throws(() => parseArguments(["--where"]), /needs a value/);
		assert.throws(() => parseArguments(["--ref", "--run"]), /needs a value/);
		assert.throws(() => parseArguments(["--reset"]), /unknown argument/);
	});
});

describe("the guard: never the shared stack", () => {
	const ok = { projectId: PROJECT_ID, databasePort: 56922 };

	test("the throwaway project on a 569xx port passes, at both ends of the range", () => {
		for (const databasePort of [56900, 56922, 56999]) {
			assert.doesNotThrow(() => assertThrowawayStack({ ...ok, databasePort }));
		}
	});

	test("54322, the shared stack's database, is refused by name", () => {
		assert.throws(
			() => assertThrowawayStack({ ...ok, databasePort: 54322 }),
			/54322, the shared stack's database/,
		);
		assert.throws(
			() =>
				assertThrowawayStack({
					...ok,
					databaseUrl:
						"postgresql://postgres:postgres@127.0.0.1:54322/postgres",
				}),
			/DATABASE_URL is port 54322/,
		);
	});

	test("ports just outside the range, a missing port and the default Postgres port are refused", () => {
		for (const databasePort of [56899, 57000, 54321, undefined, Number.NaN]) {
			assert.throws(
				() => assertThrowawayStack({ ...ok, databasePort }),
				/refusing/,
			);
		}
		assert.throws(
			() =>
				assertThrowawayStack({
					...ok,
					databaseUrl: "postgresql://postgres@127.0.0.1/postgres",
				}),
			/port 5432/,
		);
	});

	test("the shared project, in any case, and a missing project are refused", () => {
		for (const projectId of [
			"FNB_Managment",
			"fnb_managment",
			"fnb_b3",
			"",
			null,
		]) {
			assert.throws(
				() => assertThrowawayStack({ ...ok, projectId }),
				/not the throwaway fnb_release_check/,
			);
		}
	});

	test("a URL off this machine, or no URL at all, is refused", () => {
		assert.throws(
			() =>
				assertThrowawayStack({
					...ok,
					databaseUrl: "postgresql://db.example.com:56922/postgres",
				}),
			/not a loopback address/,
		);
		assert.throws(
			() => assertThrowawayStack({ ...ok, apiUrl: "http://10.0.0.5:56921" }),
			/not a loopback address/,
		);
		assert.throws(
			() => assertThrowawayStack({ ...ok, apiUrl: "not a url" }),
			/not a URL/,
		);
		assert.doesNotThrow(() =>
			assertThrowawayStack({
				...ok,
				databaseUrl: "postgresql://postgres:postgres@127.0.0.1:56922/postgres",
				apiUrl: "http://localhost:56921",
			}),
		);
	});

	test("supabase status -o env is read into values", () => {
		const status = parseStatus(
			'API_URL="http://127.0.0.1:56921"\r\nDB_URL="postgresql://postgres:postgres@127.0.0.1:56922/postgres"\nnoise line\n',
		);
		assert.equal(status.API_URL, "http://127.0.0.1:56921");
		assert.equal(
			status.DB_URL,
			"postgresql://postgres:postgres@127.0.0.1:56922/postgres",
		);
	});
});

describe("the stack's configuration rewrite", () => {
	const original = read("supabase/config.toml");

	test("the repository's config becomes fnb_release_check with every 543xx port moved to 569xx", () => {
		const { text, ports } = rewriteConfig(original);
		assert.equal(configProjectId(original), "FNB_Managment");
		assert.equal(configProjectId(text), PROJECT_ID);
		assert.equal(ports.api, 56921);
		assert.equal(ports.db, 56922);
		assert.equal(ports["db.shadow"], 56920);
		assert.equal(ports.studio, 56923);
		assert.equal(ports.local_smtp, 56924);
		assert.doesNotMatch(
			text,
			/\b543\d\d\b/,
			"a 543xx port is left, set or commented out",
		);
	});

	test("only the project_id and the port lines change", () => {
		const before = original.split("\n");
		const after = rewriteConfig(original).text.split("\n");
		assert.equal(after.length, before.length);
		const changed = before.filter((line, index) => line !== after[index]);
		assert.ok(changed.length >= 6);
		for (const line of changed) {
			assert.match(line, /^\s*(#\s*)?([a-z0-9_]*port|project_id)\s*=/);
		}
	});

	test("a rewrite is idempotent and keeps CRLF line endings", () => {
		const once = rewriteConfig(original).text;
		assert.equal(rewriteConfig(once).text, once);
		const crlf = original.replace(/\n/g, "\r\n");
		assert.equal(rewriteConfig(crlf).text, once.replace(/\n/g, "\r\n"));
	});

	test("ports outside 543xx are left alone, so a database not on 543xx is refused", () => {
		const text =
			'project_id = "x"\n[db]\nport = 5432\n[edge_runtime]\ninspector_port = 8083\n';
		assert.throws(
			() => rewriteConfig(text),
			/port 5432, outside the throwaway range/,
		);
		const fine = rewriteConfig(
			'project_id = "x"\n[db]\nport = 54322\n[edge_runtime]\ninspector_port = 8083\n',
		);
		assert.match(fine.text, /inspector_port = 8083/);
		assert.deepEqual(configPorts(fine.text), { db: 56922 });
	});

	test("no project_id line or two of them is refused", () => {
		assert.throws(
			() => rewriteConfig("[db]\nport = 54322\n"),
			/one project_id line, found 0/,
		);
		assert.throws(
			() =>
				rewriteConfig(
					'project_id = "a"\nproject_id = "b"\n[db]\nport = 54322\n',
				),
			/found 2/,
		);
		assert.throws(
			() => rewriteConfig('project_id = "a"\n[api]\nport = 54321\n'),
			/the database is port undefined/,
		);
	});
});

describe("the report and the exit code from recorded step results", () => {
	const row = (id, result, extra = {}) => ({
		id,
		title: `step ${id}`,
		level: "unit",
		result,
		durationMs: 61_000,
		note: "",
		...extra,
	});
	const make = (steps, filtered = false) =>
		buildReport({
			ref: "release-x",
			commit: "abc",
			where: "local",
			startedAt: "s",
			finishedAt: "f",
			steps,
			filtered,
		});

	test("every step passed: green, exit 0", () => {
		const report = make([
			row("lint", "pass"),
			row("pgtap", "pass", { tests: { passed: 10, failed: 0, skipped: 1 } }),
		]);
		assert.equal(report.ok, true);
		assert.equal(exitCode(report), 0);
		assert.deepEqual(report.counts, {
			pass: 2,
			fail: 0,
			skip: 0,
			unexpectedSkip: 0,
		});
		assert.deepEqual(report.tests, { passed: 10, failed: 0, skipped: 1 });
	});

	test("one failed step: red, exit 1, named in the failures with its log", () => {
		const report = make([
			row("lint", "pass"),
			row("e2e-web-live", "fail", { log: "/tmp/x.log", note: "exit 1" }),
		]);
		assert.equal(exitCode(report), 1);
		assert.deepEqual(report.failures, [
			{
				id: "e2e-web-live",
				title: "step e2e-web-live",
				note: "exit 1",
				log: "/tmp/x.log",
			},
		]);
	});

	test("a failure noted as a known environment issue still fails", () => {
		const report = make([
			row("unit-design-tokens", "fail", {
				note: "known environment issue: the biome .cmd shim",
			}),
		]);
		assert.equal(exitCode(report), 1);
	});

	test("the skips GitHub also makes are expected; any other skip fails the check", () => {
		for (const id of EXPECTED_SKIPS) {
			assert.equal(exitCode(make([row("lint", "pass"), row(id, "skip")])), 0);
		}
		const report = make([
			row("lint", "pass"),
			row("pgtap", "skip", { note: "the local Supabase stack is not running" }),
		]);
		assert.equal(exitCode(report), 1);
		assert.equal(report.counts.unexpectedSkip, 1);
		assert.equal(report.failures[0].id, "pgtap");
	});

	test("no step at all is not a pass", () => {
		assert.equal(exitCode(make([])), 1);
	});

	test("the Markdown report: verdict, counts per step, failures, a partial run marked, pipes escaped", () => {
		const text = reportMarkdown(
			make(
				[
					row("pgtap", "pass", {
						tests: { passed: 21329, failed: 0, skipped: 0 },
					}),
					row("it-sync", "fail", { note: "a | b" }),
					row("e2e-zalo-staff-local", "skip"),
				],
				true,
			),
		);
		assert.match(text, /^# Release check \(local\): RED/);
		assert.match(
			text,
			/\| pgtap \| pass \| 1 min 1 s \| 21329 passed, 0 failed, 0 skipped \|/,
		);
		assert.match(text, /\| it-sync \| fail \| .* \| a \\\| b \|/);
		assert.match(text, /## Failures\n\n- it-sync: step it-sync \(a \| b\)/);
		assert.match(text, /a partial run, not a release check/);
		assert.match(
			text,
			/Steps: 1 passed, 1 failed, 1 skipped \(0 not expected\)/,
		);
	});

	test("test counts are read from Vitest, Playwright, pg_prove, node:test and Deno logs", () => {
		assert.deepEqual(
			parseTestCounts(
				"\u001b[2m      Tests \u001b[22m 2 failed | 40 passed | 1 skipped (43)\n",
			),
			{ passed: 40, failed: 2, skipped: 1 },
		);
		assert.deepEqual(
			parseTestCounts(
				"  164 passed (5.2m)\n  2 failed\n  3 skipped\n  1 flaky\n",
			),
			{ passed: 165, failed: 2, skipped: 3 },
		);
		assert.deepEqual(
			parseTestCounts(
				"Failed 2/45 subtests\nFiles=228, Tests=21329, 30 wallclock secs\nResult: FAIL\n",
			),
			{ passed: 21327, failed: 2, skipped: 0 },
		);
		assert.deepEqual(
			parseTestCounts("# tests 8\n# pass 7\n# fail 1\n# skipped 0\n"),
			{ passed: 7, failed: 1, skipped: 0 },
		);
		assert.deepEqual(
			parseTestCounts(
				"ok | 12 passed | 0 failed (1s)\nok | 3 passed (2 steps) | 0 failed (40ms)\n",
			),
			{ passed: 15, failed: 0, skipped: 0 },
		);
		assert.deepEqual(
			parseTestCounts(" Tests  3 passed (3)\n Tests  4 passed (4)\n"),
			{ passed: 7, failed: 0, skipped: 0 },
			"two commands in one step add up",
		);
		assert.equal(
			parseTestCounts("Checked 2919 files in 3s. No fixes applied.\n"),
			null,
		);
	});
});

describe("GitHub mode, against a fake GitHub", () => {
	const TOKEN = "ghp_synthetic_token_never_printed";
	function fakeGitHub(answers) {
		const calls = [];
		const request = async (url, init) => {
			calls.push({ url, init });
			const path = url.replace("https://api.github.com/repos/owner/repo", "");
			const [status, body] = answers(path, init);
			return { status, json: async () => body };
		};
		return { request, calls };
	}

	test("the repository comes from an https or ssh origin, else GITHUB_REPOSITORY", () => {
		assert.equal(
			repositoryFromRemote("https://github.com/owner/repo.git", {}),
			"owner/repo",
		);
		assert.equal(
			repositoryFromRemote(["git", "github.com:owner/repo.git"].join("@"), {}),
			"owner/repo",
		);
		assert.equal(
			repositoryFromRemote("https://github.com/owner/repo", {}),
			"owner/repo",
		);
		assert.equal(repositoryFromRemote("", { GITHUB_REPOSITORY: "a/b" }), "a/b");
		assert.throws(
			() => repositoryFromRemote("https://example.com/x.git", {}),
			/GITHUB_REPOSITORY/,
		);
	});

	test("the printed steps name the variable, the push, the pull request, the fast-forward and the report", () => {
		const text = githubSteps({
			repository: "owner/repo",
			branch: "release-x",
			commit: "abc123",
		}).join("\n");
		assert.match(text, /RELEASE_CHECK must be github/);
		assert.match(text, /git push origin release-x/);
		assert.match(text, /compare\/main\.\.\.release-x\?expand=1/);
		assert.match(text, /git push origin abc123:main/);
		assert.match(text, /node scripts\/test-report\.mjs/);
	});

	test("opens the pull request when none is open; the token goes in the header only", async () => {
		const github = fakeGitHub((path, init) => {
			if (path === "/actions/variables/RELEASE_CHECK")
				return [200, { name: "RELEASE_CHECK", value: "github" }];
			if (path.startsWith("/pulls?")) return [200, []];
			if (path === "/pulls" && init.method === "POST")
				return [201, { html_url: "https://github.com/owner/repo/pull/7" }];
			return [404, null];
		});
		const result = await openPullRequest({
			request: github.request,
			token: TOKEN,
			repository: "owner/repo",
			branch: "release-x",
			title: "t",
		});
		assert.deepEqual(result, {
			url: "https://github.com/owner/repo/pull/7",
			created: true,
			notes: [],
		});
		assert.match(github.calls[1].url, /head=owner%3Arelease-x/);
		assert.deepEqual(JSON.parse(github.calls[2].init.body).base, "main");
		for (const call of github.calls) {
			assert.equal(call.init.headers.Authorization, `Bearer ${TOKEN}`);
			assert.ok(!call.url.includes(TOKEN));
			assert.ok(!(call.init.body ?? "").includes(TOKEN));
		}
		assert.ok(!JSON.stringify(result).includes(TOKEN));
	});

	test("an open pull request is reused, and a variable not set to github is reported", async () => {
		const github = fakeGitHub((path) => {
			if (path === "/actions/variables/RELEASE_CHECK")
				return [200, { value: "local" }];
			if (path.startsWith("/pulls?"))
				return [200, [{ html_url: "https://github.com/owner/repo/pull/3" }]];
			return [500, null];
		});
		const result = await openPullRequest({
			request: github.request,
			token: TOKEN,
			repository: "owner/repo",
			branch: "b",
			title: "t",
		});
		assert.equal(result.created, false);
		assert.equal(result.url, "https://github.com/owner/repo/pull/3");
		assert.match(result.notes[0], /RELEASE_CHECK is "local".*quick gates only/);
		assert.equal(github.calls.length, 2);
	});

	test("an unreadable variable is a note, a refused pull request an error without the token, no token no call", async () => {
		const github = fakeGitHub((path) => {
			if (path === "/actions/variables/RELEASE_CHECK")
				return [403, { message: "no" }];
			if (path.startsWith("/pulls?")) return [200, []];
			return [422, { message: "no commits between" }];
		});
		await assert.rejects(
			openPullRequest({
				request: github.request,
				token: TOKEN,
				repository: "owner/repo",
				branch: "b",
				title: "t",
			}),
			(error) =>
				/GitHub answered 422/.test(error.message) &&
				!error.message.includes(TOKEN),
		);
		const none = fakeGitHub(() => [200, []]);
		await assert.rejects(
			openPullRequest({
				request: none.request,
				token: null,
				repository: "owner/repo",
				branch: "b",
				title: "t",
			}),
			/no GitHub token/,
		);
		assert.equal(none.calls.length, 0);
	});
});

// The workflows' wiring: a tiny reader of the jobs' "if:" lines and an evaluator of GitHub's expression syntax as far as
// these conditions use it (==, !=, &&, ||, !, parentheses, strings, contexts, cancelled()), with GitHub's rules that
// strings compare without case and an unset variable is the empty string.
function jobConditions(workflow) {
	const lines = workflow.split("\n");
	const start = lines.indexOf("jobs:");
	const jobs = {};
	let current = null;
	for (const line of lines.slice(start + 1)) {
		const job = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
		if (job) {
			current = job[1];
			jobs[current] = { if: null };
			continue;
		}
		const condition = /^ {4}if:\s*(.+)$/.exec(line);
		if (condition && current) jobs[current].if = condition[1].trim();
	}
	return jobs;
}

function evaluate(expression, context) {
	const source = expression.replace(/^\$\{\{\s*/, "").replace(/\s*\}\}$/, "");
	const tokens = source.match(
		/'(?:[^']|'')*'|==|!=|&&|\|\||!|\(|\)|[A-Za-z_][A-Za-z0-9_.-]*/g,
	);
	let index = 0;
	const peek = () => tokens[index];
	const next = () => tokens[index++];
	const truthy = (value) =>
		value !== "" && value !== false && value !== null && value !== undefined;
	const equal = (left, right) =>
		typeof left === "string" && typeof right === "string"
			? left.toLowerCase() === right.toLowerCase()
			: left === right;
	function primary() {
		const token = next();
		if (token === "(") {
			const value = or();
			assert.equal(next(), ")");
			return value;
		}
		if (token === "!") return !truthy(primary());
		if (token.startsWith("'")) return token.slice(1, -1).replace(/''/g, "'");
		if (peek() === "(") {
			next();
			assert.equal(next(), ")");
			assert.ok(token in context.functions, `unknown function ${token}`);
			return context.functions[token]();
		}
		return (
			token
				.split(".")
				.reduce(
					(value, key) =>
						value === undefined || value === null ? undefined : value[key],
					context,
				) ?? ""
		);
	}
	function comparison() {
		let value = primary();
		while (peek() === "==" || peek() === "!=") {
			const operator = next();
			const right = primary();
			value = operator === "==" ? equal(value, right) : !equal(value, right);
		}
		return value;
	}
	function and() {
		let value = comparison();
		while (peek() === "&&") {
			next();
			const right = comparison();
			value = truthy(value) ? right : value;
		}
		return value;
	}
	function or() {
		let value = and();
		while (peek() === "||") {
			next();
			const right = and();
			value = truthy(value) ? value : right;
		}
		return value;
	}
	const value = or();
	assert.equal(index, tokens.length, `unread tokens in ${expression}`);
	return truthy(value);
}

function runs(job, { event, variable }) {
	if (job.if === null) return true;
	const vars = variable === undefined ? {} : { RELEASE_CHECK: variable };
	return evaluate(job.if, {
		github: { event_name: event },
		vars,
		// ADR-082's nightly gate (when present): its job runs on a schedule only and lets the pack through
		needs: {
			tonight:
				event === "schedule"
					? { result: "success", outputs: { run: "true" } }
					: { result: "skipped", outputs: {} },
		},
		functions: {
			cancelled: () => false,
			always: () => true,
			success: () => true,
			failure: () => false,
		},
	});
}

const VARIABLES = [undefined, "", "local", "github", "GitHub", "cloud"];
const isGithub = (variable) =>
	typeof variable === "string" && variable.toLowerCase() === "github";

describe("the workflows follow RELEASE_CHECK on a pull request only", () => {
	const ci = jobConditions(read(".github/workflows/ci.yml"));
	const regression = jobConditions(read(".github/workflows/regression.yml"));
	const HEAVY = ["database", "e2e", "mini-apps", "customer-mini-app-e2e"];

	test("the evaluator reads GitHub's rules: case-blind ==, unset is empty, && and || and parentheses", () => {
		const context = {
			github: { event_name: "pull_request" },
			vars: {},
			functions: {},
		};
		assert.equal(evaluate("vars.RELEASE_CHECK == ''", context), true);
		assert.equal(
			evaluate(`\${{ github.event_name == 'PULL_REQUEST' }}`, context),
			true,
		);
		assert.equal(
			evaluate(
				"github.event_name != 'push' && (github.event_name != 'pull_request' || vars.X == 'a')",
				context,
			),
			false,
		);
		assert.equal(evaluate("!(github.event_name == 'push')", context), true);
	});

	test("CI has its quick jobs and the four heavy ones", () => {
		assert.deepEqual(Object.keys(ci).sort(), [
			"code",
			"customer-mini-app-e2e",
			"database",
			"e2e",
			"mini-apps",
			"secrets",
		]);
		assert.equal(ci.secrets.if, null);
		assert.equal(ci.code.if, null);
	});

	for (const job of HEAVY) {
		test(`ci.yml ${job}: never on a push, always by hand, on a pull request only when RELEASE_CHECK is github`, () => {
			for (const variable of VARIABLES) {
				assert.equal(
					runs(ci[job], { event: "push", variable }),
					false,
					`push, ${variable}`,
				);
				assert.equal(
					runs(ci[job], { event: "workflow_dispatch", variable }),
					true,
					`dispatch, ${variable}`,
				);
				assert.equal(
					runs(ci[job], { event: "pull_request", variable }),
					isGithub(variable),
					`pull request, ${variable}`,
				);
			}
		});
	}

	test("ci.yml's quick gates run on every event, whatever RELEASE_CHECK says", () => {
		for (const event of ["push", "pull_request", "workflow_dispatch"]) {
			for (const variable of VARIABLES) {
				assert.equal(runs(ci.secrets, { event, variable }), true);
				assert.equal(runs(ci.code, { event, variable }), true);
			}
		}
	});

	test("regression.yml's pack: every night and by hand, on a pull request only when RELEASE_CHECK is github", () => {
		for (const variable of VARIABLES) {
			assert.equal(
				runs(regression.pack, { event: "schedule", variable }),
				true,
				`night, ${variable}`,
			);
			assert.equal(
				runs(regression.pack, { event: "workflow_dispatch", variable }),
				true,
				`dispatch, ${variable}`,
			);
			assert.equal(
				runs(regression.pack, { event: "pull_request", variable }),
				isGithub(variable),
				`pull request, ${variable}`,
			);
		}
	});

	test("regression.yml keeps its triggers: the night's schedule, pull requests to main, a run by hand with the pack choice", () => {
		const workflow = read(".github/workflows/regression.yml");
		assert.match(
			workflow,
			/\n {2}schedule:\n(?: {4}#.*\n)* {4}- cron: "\d+ \d+ \* \* \*"/,
		);
		assert.match(workflow, /\n {2}pull_request:\n {4}branches: \[main\]/);
		assert.match(workflow, /\n {2}workflow_dispatch:\n {4}inputs:\n {6}pack:/);
		assert.match(
			workflow,
			/cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/,
		);
	});

	test("ADR-082's nightly gate, where the workflow has it, still holds the pack back on a night already run", () => {
		if (!regression.tonight) return;
		assert.match(regression.pack.if, /needs\.tonight/);
		const context = (variable) => ({
			github: { event_name: "schedule" },
			vars: variable === undefined ? {} : { RELEASE_CHECK: variable },
			needs: { tonight: { result: "success", outputs: { run: "false" } } },
			functions: { cancelled: () => false },
		});
		for (const variable of VARIABLES)
			assert.equal(evaluate(regression.pack.if, context(variable)), false);
	});

	test("CI runs these rules in its secrets job", () => {
		assert.match(
			read(".github/workflows/ci.yml"),
			/run: node --test scripts\/release-check\.test\.mjs/,
		);
	});
});

/** The env block of a job in a workflow, as name → literal value (quotes removed). */
function jobEnvironment(workflow, job) {
	const lines = workflow.split("\n");
	const start = lines.indexOf(`  ${job}:`);
	assert.ok(start >= 0, `no job ${job}`);
	const values = {};
	let inside = false;
	for (const line of lines.slice(start + 1)) {
		if (/^ {2}\S/.test(line)) break;
		if (line === "    env:") {
			inside = true;
			continue;
		}
		if (!inside) continue;
		const entry = /^ {6}([A-Z_][A-Z0-9_]*):\s*(.*)$/.exec(line);
		if (!entry) break;
		values[entry[1]] = entry[2].replace(/^"(.*)"$/, "$1");
	}
	return values;
}

describe("the pack's environment follows regression.yml's", () => {
	const nightly = jobEnvironment(
		read(".github/workflows/regression.yml"),
		"pack",
	);
	const local = packEnvironment({
		databaseUrl: "postgresql://postgres:postgres@127.0.0.1:56922/postgres",
		apiUrl: "http://127.0.0.1:56921",
		publishable: "publishable",
		secret: "secret",
		mailPort: 56924,
		clockLib: "C:/lib/libfaketime.so.1",
	});

	test("regression.yml's pack sets the switches this check mirrors (the reader of its env block works)", () => {
		for (const name of ["DATABASE_URL", "PGTAP_CLOCK", "NOTIFY_INTEGRATION"])
			assert.ok(name in nightly, name);
	});

	test("every variable of regression.yml's pack is set here, each switch to the same value", () => {
		for (const [name, value] of Object.entries(nightly)) {
			assert.ok(
				name in local,
				`${name} is set by regression.yml but not by the release check`,
			);
			if (name === "DATABASE_URL") continue; // the throwaway stack's, never 54322
			assert.equal(local[name], value, name);
		}
		assert.doesNotMatch(local.DATABASE_URL, /:54322\//);
	});

	test("pgtap-clock is handed the library, and no library means no PGTAP_CLOCK_LIB", () => {
		assert.equal(local.PGTAP_CLOCK, "1");
		assert.equal(local.PGTAP_CLOCK_LIB, "C:/lib/libfaketime.so.1");
		const without = packEnvironment({
			databaseUrl: "postgresql://postgres:postgres@127.0.0.1:56922/postgres",
			apiUrl: "http://127.0.0.1:56921",
			publishable: "p",
			secret: "s",
		});
		assert.equal("PGTAP_CLOCK_LIB" in without, false);
		assert.equal("E2E_MAIL_URL" in without, false);
	});

	test("pgtap-clock is no expected skip: a release check runs it", () => {
		assert.equal(EXPECTED_SKIPS.has("pgtap-clock"), false);
	});
});

describe("the faked clock's library: PGTAP_CLOCK_LIB, else the package's file, else a stop", () => {
	const HOST = "/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1";
	// partitions of the variable (a file that exists, one that does not, blank, unset) × the package's file (there, not)
	const rows = [
		[
			{ PGTAP_CLOCK_LIB: "C:/lib/libfaketime.so.1" },
			["C:/lib/libfaketime.so.1"],
			{ path: "C:/lib/libfaketime.so.1" },
		],
		[
			{ PGTAP_CLOCK_LIB: " C:/lib/libfaketime.so.1 " },
			["C:/lib/libfaketime.so.1", HOST],
			{ path: "C:/lib/libfaketime.so.1" },
		],
		[
			{ PGTAP_CLOCK_LIB: "C:/gone.so.1" },
			[HOST],
			/PGTAP_CLOCK_LIB names C:\/gone\.so\.1/,
		],
		[{ PGTAP_CLOCK_LIB: "  " }, [HOST], { path: HOST }],
		[{}, [HOST], { path: HOST }],
		[{}, [], /no glibc libfaketime.*PGTAP_CLOCK_LIB.*--skip pgtap-clock/],
	];
	for (const [environment, files, expected] of rows) {
		test(`${JSON.stringify(environment)} with ${files.length} file(s) there`, () => {
			const found = clockLibrary(environment, (path) => files.includes(path));
			if (expected instanceof RegExp) {
				assert.equal(found.path, undefined);
				assert.match(found.problem, expected);
			} else assert.deepEqual(found, expected);
		});
	}

	test("a run includes pgtap-clock unless --only leaves it out or --skip names it", () => {
		const base = { only: null, skip: new Set() };
		assert.equal(includesStep(base, "pgtap-clock"), true);
		assert.equal(
			includesStep({ ...base, skip: new Set(["pgtap-clock"]) }, "pgtap-clock"),
			false,
		);
		assert.equal(
			includesStep({ ...base, only: new Set(["lint"]) }, "pgtap-clock"),
			false,
		);
		assert.equal(
			includesStep({ ...base, only: new Set(["pgtap-clock"]) }, "pgtap-clock"),
			true,
		);
	});
});

describe("what only CI's pull-request jobs ran still runs here", () => {
	const ci = read(".github/workflows/ci.yml");

	test("every check-budget call of ci.yml's mini-apps job has its twin among the release check's steps", () => {
		const calls = [
			...ci.matchAll(
				/node packages\/zalo-mini\/scripts\/check-budget\.mjs([^\n]*)/g,
			),
		].map((match) =>
			[...match[1].matchAll(/--dist (\S+)/g)].map((dist) => dist[1]).join(" "),
		);
		assert.ok(calls.length >= 2, "ci.yml's check-budget calls were read");
		const mine = ciOnlySteps("/root")
			.flatMap((step) => step.commands)
			.filter(
				(entry) =>
					entry.args?.[0] === "packages/zalo-mini/scripts/check-budget.mjs",
			)
			.map((entry) =>
				entry.args
					.filter((_, index, all) => all[index - 1] === "--dist")
					.join(" "),
			);
		for (const call of calls)
			assert.ok(mine.includes(call), `check-budget --dist ${call}`);
	});

	test("the Zalo-runtime builds set what ci.yml sets, for loyalty and ordering", () => {
		const step = ciOnlySteps("/root").find(
			(entry) => entry.id === "mini-app-zalo-runtime",
		);
		assert.ok(step);
		const builds = step.commands.filter((entry) =>
			entry.args.includes("build"),
		);
		assert.deepEqual(
			builds.map((entry) => entry.environment.VITE_ORDERING),
			["off", "on"],
		);
		for (const build of builds) {
			assert.equal(build.environment.VITE_ZALO_RUNTIME, "zalo");
			assert.equal(build.environment.VITE_MINI_APP_STAGE, "testing");
			assert.match(build.environment.VITE_SUPABASE_URL, /\.invalid$/);
			for (const name of Object.keys(build.environment))
				assert.ok(ci.includes(`${name}=`), `${name} is one of ci.yml's`);
		}
	});

	test("the staff app's Zalo-runtime build sets what ci.yml sets and checks its first-load budget (G-107)", () => {
		const step = ciOnlySteps("/root").find(
			(entry) => entry.id === "mini-app-zalo-runtime-staff",
		);
		assert.ok(step);
		const builds = step.commands.filter((entry) =>
			entry.args.includes("build"),
		);
		assert.equal(builds.length, 1);
		const [build] = builds;
		assert.ok(build.args.includes("@fnb/zalo-staff"));
		assert.equal(build.environment.VITE_ZALO_RUNTIME, "zalo");
		assert.equal(build.environment.VITE_MINI_APP_STAGE, "testing");
		assert.match(build.environment.VITE_SUPABASE_URL, /\.invalid$/);
		for (const name of Object.keys(build.environment))
			assert.ok(ci.includes(`${name}=`), `${name} is one of ci.yml's`);
		// ci.yml builds the staff app for the Zalo runtime and checks that very folder
		assert.match(
			ci,
			/--app staff --out "\$generated"\r?\n.*VITE_ZALO_RUNTIME=zalo .*--filter @fnb\/zalo-staff exec vite build --outDir dist\/zalo --emptyOutDir\r?\n\s+node packages\/zalo-mini\/scripts\/check-budget\.mjs --app apps\/zalo-staff --dist dist\/zalo\r?\n/,
		);
	});

	test("the Regression pack runs the RLS audit on the stack and the notification leftover check (ci.yml's database job)", () => {
		assert.match(
			ci,
			/RLS_AUDIT_TEST_DATABASE_URL:[^\n]*\n\s+run: node --test scripts\/rls-audit\.test\.mjs/,
		);
		const listed = spawnSync(
			process.execPath,
			[
				"scripts/regression.mjs",
				"--list",
				"--only",
				"rls-audit,notify-fixtures-left",
			],
			{
				cwd: ROOT,
				encoding: "utf8",
				env: {
					PATH: process.env.PATH ?? "",
					SystemRoot: process.env.SystemRoot ?? "",
					DATABASE_URL:
						"postgresql://postgres:postgres@127.0.0.1:56922/postgres",
					NOTIFY_INTEGRATION: "1",
				},
				timeout: 60_000,
			},
		);
		assert.equal(listed.status, 0, listed.stderr);
		const out = listed.stdout;
		assert.match(out, /^rls-audit /m);
		assert.match(
			out,
			/node --test scripts\/rls-audit\.test\.mjs\n {4}with RLS_AUDIT_TEST_DATABASE_URL\n/,
		);
		assert.match(out, /^notify-fixtures-left /m);
		assert.match(out, /node scripts\/notify-fixtures-left\.mjs/);
		assert.doesNotMatch(out, /would skip/);
		assert.doesNotMatch(out, /postgres:postgres/);
	});
});
