// node --test scripts/backup-repo.test.mjs: the weekly backup's push to a private repository (#352).
// Techniques: equivalence partitions and boundary values of BACKUP_KEEP (empty, 0, 1, 52, 53, text, a fraction) and of
// the part size (one byte under, at and over); a decision table of the target (malformed, the code repository in any
// case, public, archived, unreadable, unreachable, private); error guessing of a token in a message, an argument, a URL
// or the backup repository's config (security); a state-transition test of three pushes against a local bare
// repository with real git (first run on an absent branch, a second, a third past the retention), which also proves
// that a backup past the retention leaves the branch's history; a decision table of the remote branch before the
// forced push (absent, present and fetched, present but the fetch fails, present but empty, unreachable), each with a
// stubbed git and the unreachable one also with real git, where every case but the first two pushes nothing; and the
// workflow's wiring read from backup.yml.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BRANCH,
	backupStampOf,
	checkTarget,
	DEFAULT_KEEP,
	gitAuthEnv,
	parseKeep,
	partNames,
	planRetention,
	pushBackup,
	targetProblem,
	writeParts,
} from "./backup-repo.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TOKEN = "test-token-TESTONLY-0123456789abcdef";

test("a backup's stamp is read from its file and part names only", () => {
	assert.equal(
		backupStampOf("backup-20261203T050000Z.tar.gz.age"),
		"20261203T050000Z",
	);
	assert.equal(
		backupStampOf("backup-20261203T050000Z.tar.gz.age.part-007"),
		"20261203T050000Z",
	);
	for (const name of [
		"README.md",
		"backup-20261203T050000Z.tar.gz",
		"backup-20261203.tar.gz.age",
		"backup-20261203T050000Z.tar.gz.age.part-7",
		"../backup-20261203T050000Z.tar.gz.age",
	]) {
		assert.equal(backupStampOf(name), null, name);
	}
});

test("BACKUP_KEEP: empty is the default, 1 and 52 are the bounds, anything else is refused", () => {
	assert.equal(parseKeep(undefined), DEFAULT_KEEP);
	assert.equal(parseKeep(""), DEFAULT_KEEP);
	assert.equal(parseKeep("1"), 1);
	assert.equal(parseKeep("52"), 52);
	for (const value of ["0", "53", "-1", "2.5", "eight", " 8", "1e1"]) {
		assert.throws(() => parseKeep(value), /1 to 52/, value);
	}
});

test("the retention keeps the newest backups whole, parts included, and leaves other files alone", () => {
	const names = [
		"README.md",
		"backup-20261101T192300Z.tar.gz.age",
		"backup-20261108T192300Z.tar.gz.age.part-000",
		"backup-20261108T192300Z.tar.gz.age.part-001",
		"backup-20261115T192300Z.tar.gz.age",
	];
	assert.deepEqual(planRetention(names, 3), []);
	assert.deepEqual(planRetention(names, 2), [
		"backup-20261101T192300Z.tar.gz.age",
	]);
	assert.deepEqual(planRetention(names, 1), [
		"backup-20261101T192300Z.tar.gz.age",
		"backup-20261108T192300Z.tar.gz.age.part-000",
		"backup-20261108T192300Z.tar.gz.age.part-001",
	]);
	assert.deepEqual(planRetention([], 1), []);
});

test("a file is split only above the part size (boundaries)", () => {
	const name = "backup-20261203T050000Z.tar.gz.age";
	assert.deepEqual(partNames(name, 99, 100), [name]);
	assert.deepEqual(partNames(name, 100, 100), [name]);
	assert.deepEqual(partNames(name, 101, 100), [
		`${name}.part-000`,
		`${name}.part-001`,
	]);
	assert.throws(() => partNames(name, 100_000, 100), /too large/);
});

test("the parts join back to the same bytes", () => {
	const dir = mkdtempSync(join(tmpdir(), "backup-parts-"));
	try {
		const file = join(dir, "backup-20261203T050000Z.tar.gz.age");
		const bytes = Buffer.from(Array.from({ length: 250 }, (_, index) => index));
		writeFileSync(file, bytes);
		const out = join(dir, "out");
		mkdirSync(out);
		const names = writeParts(file, out, 100);
		assert.equal(names.length, 3);
		const joined = Buffer.concat(
			names.map((name) => readFileSync(join(out, name))),
		);
		assert.deepEqual(joined, bytes);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the target must be owner/name and not the repository holding the code", () => {
	assert.equal(
		targetProblem("example-org/db-backups", "example-org/app"),
		null,
	);
	for (const repo of [
		undefined,
		"",
		"db-backups",
		"a/b/c",
		"https://github.com/a/b",
		"a/b c",
		"-a/b",
	]) {
		assert.match(
			targetProblem(repo, "example-org/app") ?? "",
			/owner\/name/,
			String(repo),
		);
	}
	assert.match(
		targetProblem("Example-Org/App", "example-org/app") ?? "",
		/not be the repository holding the code/,
	);
});

function answer(status, body) {
	return async () => ({
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
	});
}

test("checkTarget accepts only a private, unarchived repository it can read", async () => {
	const base = {
		repo: "example-org/db-backups",
		source: "example-org/app",
		token: TOKEN,
	};
	let seen;
	await checkTarget({
		...base,
		fetchImpl: async (url, init) => {
			seen = { url, init };
			return answer(200, { private: true, archived: false })();
		},
	});
	assert.equal(seen.url, "https://api.github.com/repos/example-org/db-backups");
	assert.equal(seen.init.headers.authorization, `Bearer ${TOKEN}`);
	const refusals = [
		[answer(200, { private: false }), /not private/],
		[answer(200, {}), /not private/],
		[answer(200, { private: true, archived: true }), /archived/],
		[answer(404, {}), /HTTP 404/],
		[
			async () => {
				throw new Error(`connect failed with ${TOKEN}`);
			},
			/could not be reached/,
		],
	];
	for (const [fetchImpl, pattern] of refusals) {
		await assert.rejects(checkTarget({ ...base, fetchImpl }), (error) => {
			assert.match(error.message, pattern);
			assert.doesNotMatch(error.message, /TESTONLY/);
			return true;
		});
	}
	await assert.rejects(checkTarget({ ...base, token: "" }), /missing/);
	await assert.rejects(
		checkTarget({
			...base,
			source: "example-org/db-backups",
			fetchImpl: answer(200, { private: true }),
		}),
		/holding the code/,
	);
});

test("git gets the token as a header for github.com through the environment, never in an argument (security)", () => {
	const env = gitAuthEnv(TOKEN, {});
	assert.equal(env.GIT_CONFIG_KEY_0, "http.https://github.com/.extraheader");
	assert.equal(
		Buffer.from(
			env.GIT_CONFIG_VALUE_0.replace("AUTHORIZATION: basic ", ""),
			"base64",
		).toString(),
		`x-access-token:${TOKEN}`,
	);
	assert.equal(env.GIT_TERMINAL_PROMPT, "0");
	const calls = [];
	const dir = mkdtempSync(join(tmpdir(), "backup-argv-"));
	try {
		const file = join(dir, "backup-20261203T050000Z.tar.gz.age");
		writeFileSync(file, "x");
		pushBackup({
			file,
			repo: "example-org/db-backups",
			token: TOKEN,
			keep: 2,
			workDir: join(dir, "work"),
			git: (args) => {
				calls.push(args);
				return args[0] === "ls-remote" ? 2 : 0;
			},
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	assert.ok(
		calls.some((args) => args[0] === "push" && args.includes("--force")),
	);
	assert.ok(
		calls.every((args) => !args.join(" ").includes(TOKEN)),
		"no git argument holds the token",
	);
	assert.ok(
		calls
			.flat()
			.filter((arg) => arg.startsWith("https://"))
			.every((url) => url === "https://github.com/example-org/db-backups.git"),
	);
});

/** A stubbed git: `answers` gives the exit status of a subcommand (0 when absent); it throws as the real one does. */
function stubGit(answers, calls, onFetch = () => {}) {
	return (args, { cwd, allowFailure = false }) => {
		calls.push(args[0]);
		const status = answers[args[0]] ?? 0;
		if (args[0] === "fetch" && status === 0) onFetch(cwd);
		if (status !== 0 && !allowFailure) {
			throw new Error(`git ${args[0]} failed (exit ${status})`);
		}
		return status;
	};
}

function pushWith(answers, onFetch) {
	const calls = [];
	const dir = mkdtempSync(join(tmpdir(), "backup-branch-"));
	try {
		const file = join(dir, "backup-20261220T050000Z.tar.gz.age");
		writeFileSync(file, "x");
		let result;
		let error;
		try {
			result = pushBackup({
				file,
				repo: "example-org/db-backups",
				token: TOKEN,
				keep: 8,
				workDir: join(dir, "work"),
				git: stubGit(answers, calls, onFetch),
			});
		} catch (caught) {
			error = caught;
		}
		return { calls, result, error };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const earlierBackup = (cwd) => {
	mkdirSync(join(cwd, "database"), { recursive: true });
	writeFileSync(
		join(cwd, "database", "backup-20261213T050000Z.tar.gz.age.part-000"),
		"y",
	);
};

test("an absent branch is a first run: no fetch, one push", () => {
	const { calls, result, error } = pushWith({ "ls-remote": 2 });
	assert.equal(error, undefined);
	assert.ok(!calls.includes("fetch"));
	assert.ok(calls.includes("push"));
	assert.deepEqual(result.kept, ["20261220T050000Z"]);
});

test("a present branch is fetched and its backups kept beside the new one", () => {
	const { calls, result, error } = pushWith({ "ls-remote": 0 }, earlierBackup);
	assert.equal(error, undefined);
	assert.ok(calls.indexOf("fetch") < calls.indexOf("push"));
	assert.deepEqual(result.kept, ["20261213T050000Z", "20261220T050000Z"]);
});

test("a present branch whose fetch fails pushes nothing, so the earlier backups stay (data loss guard)", () => {
	const { calls, error } = pushWith({ "ls-remote": 0, fetch: 128 });
	assert.match(error?.message ?? "", /git fetch failed/);
	assert.ok(!calls.includes("push"), "no push after a failed fetch");
	assert.ok(!calls.includes("commit"));
});

test("a present branch holding no backup pushes nothing", () => {
	const { calls, error } = pushWith({ "ls-remote": 0 });
	assert.match(error?.message ?? "", /holds no backup/);
	assert.ok(!calls.includes("push"));
});

test("ls-remote failing for any other reason (network, rate limit, a token that cannot read) pushes nothing", () => {
	for (const status of [1, 128, -1]) {
		const { calls, error } = pushWith({ "ls-remote": status });
		assert.match(error?.message ?? "", /ls-remote failed/, `exit ${status}`);
		assert.ok(!calls.includes("fetch"), `exit ${status}`);
		assert.ok(!calls.includes("push"), `exit ${status}`);
	}
});

function git(args, cwd) {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
	return result.stdout.trim();
}

test("three pushes to a bare repository: first run, second, third past the retention (state transitions)", () => {
	const dir = mkdtempSync(join(tmpdir(), "backup-remote-"));
	try {
		const remote = join(dir, "remote.git");
		git(["init", "--quiet", "--bare", remote], dir);
		const stamps = ["20261116T192300Z", "20261123T192300Z", "20261130T192300Z"];
		const results = stamps.map((stamp, index) => {
			const file = join(dir, `backup-${stamp}.tar.gz.age`);
			writeFileSync(file, Buffer.alloc(150 + index, index));
			return pushBackup({
				file,
				repo: "example-org/db-backups",
				token: TOKEN,
				keep: 2,
				partBytes: 100,
				remoteUrl: remote,
				workDir: join(dir, `work-${index}`),
			});
		});
		assert.deepEqual(results[0].removed, []);
		assert.deepEqual(results[0].kept, [stamps[0]]);
		assert.deepEqual(results[1].kept, stamps.slice(0, 2));
		assert.deepEqual(results[2].removed, [
			`backup-${stamps[0]}.tar.gz.age.part-000`,
			`backup-${stamps[0]}.tar.gz.age.part-001`,
		]);
		assert.deepEqual(results[2].kept, stamps.slice(1));
		const files = git(["ls-tree", "-r", "--name-only", BRANCH], remote).split(
			"\n",
		);
		assert.deepEqual(files, [
			`database/backup-${stamps[1]}.tar.gz.age.part-000`,
			`database/backup-${stamps[1]}.tar.gz.age.part-001`,
			`database/backup-${stamps[2]}.tar.gz.age.part-000`,
			`database/backup-${stamps[2]}.tar.gz.age.part-001`,
		]);
		assert.equal(git(["rev-list", "--count", BRANCH], remote), "1");
		assert.doesNotMatch(
			git(["log", "--all", "--format=%B"], remote),
			/TESTONLY/,
		);
		assert.deepEqual(
			readdirSync(dir).filter((name) => name.startsWith("work-")),
			[],
			"the work folders are deleted",
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an unreachable remote with real git pushes nothing and leaves no work folder", () => {
	const dir = mkdtempSync(join(tmpdir(), "backup-unreachable-"));
	try {
		const file = join(dir, "backup-20261220T050000Z.tar.gz.age");
		writeFileSync(file, "x");
		assert.throws(
			() =>
				pushBackup({
					file,
					repo: "example-org/db-backups",
					token: TOKEN,
					keep: 2,
					remoteUrl: join(dir, "missing.git"),
					workDir: join(dir, "work"),
				}),
			/ls-remote failed/,
		);
		assert.ok(!readdirSync(dir).includes("work"));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a file not named as a backup is refused before any git call", () => {
	let called = false;
	assert.throws(
		() =>
			pushBackup({
				file: "dump.sql",
				repo: "example-org/db-backups",
				token: TOKEN,
				keep: 1,
				git: () => {
					called = true;
					return true;
				},
				workDir: join(tmpdir(), "never-made"),
			}),
		/backup-<UTC stamp>/,
	);
	assert.equal(called, false);
});

test("backup.yml dumps by the database URL, checks the target, encrypts and pushes with step-level secrets", () => {
	const text = readFileSync(
		join(ROOT, ".github/workflows/backup.yml"),
		"utf8",
	).replace(/\r\n/g, "\n");
	assert.match(text, /supabase db dump --remote="\$SUPABASE_DB_URL"/);
	assert.doesNotMatch(text, /supabase link/);
	assert.doesNotMatch(text, /BACKUP_S3_|aws s3/);
	assert.match(text, /node scripts\/backup-repo\.mjs check-target/);
	assert.match(text, /node scripts\/backup-repo\.mjs push /);
	assert.match(text, /age -R recipient\.txt/);
	assert.ok(
		text.indexOf("check-target") < text.indexOf("db dump"),
		"the target is checked before anything is dumped",
	);
	assert.match(text, /BACKUP_KEEP: \$\{\{ vars\.BACKUP_KEEP \}\}/);
	assert.match(text, /permissions:\n\s+contents: read/);
	assert.match(text, /rm -rf dump/);
});
