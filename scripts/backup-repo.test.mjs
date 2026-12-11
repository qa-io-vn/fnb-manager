// node --test scripts/backup-repo.test.mjs: the weekly backup's push to a private repository (#352) and the guards
// that keep a bad run from costing the stored backups.
// Techniques, named again at each test: equivalence partitions and boundary values (BACKUP_KEEP, the part size, the
// age header, half the stored size); decision tables (the target, the retention with its two guards, the remote
// branch before the push, the four secrets of "Check cloud configuration", the dump step's ways out); state
// transitions (pushes against a local bare repository with real git: first run, later runs, the retention, the older
// layout taken over); error guessing and security cases (a token in a message, an argument or a URL, another system's
// repository, a push that raced this one, git's reason with the repository and credentials removed, plain dump files
// left behind by a failed step). The workflow's steps are read from backup.yml and their shell is run for real under
// bash with fake commands, so no test reaches GitHub, a database or the network.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { recipientFingerprint } from "./age-node.mjs";
import { MIN_PUBLIC_TABLES } from "./backup-manifest.mjs";
import {
	AGE_HEADER,
	BRANCH,
	backupStampOf,
	checkTarget,
	DEFAULT_KEEP,
	fileProblem,
	gitAuthEnv,
	gitFailureReason,
	guardedRetention,
	MARKER,
	parseKeep,
	partNames,
	planRetention,
	pushBackup,
	pushReport,
	runPush,
	targetProblem,
	writeParts,
} from "./backup-repo.mjs";
import {
	bashAvailable,
	expression,
	readWorkflow,
	runStep,
	stepsOf,
} from "./workflow-steps.mjs";

const SCRIPT = fileURLToPath(new URL("./backup-repo.mjs", import.meta.url));
const MANIFEST_SCRIPT = fileURLToPath(
	new URL("./backup-manifest.mjs", import.meta.url),
);
const TOKEN = "test-token-TESTONLY-0123456789abcdef";
const REPO = "example-org/db-backups";

/** The bytes of a file that starts as an age file does, `size` bytes long. */
function ageBytes(size, fill = 0) {
	const head = Buffer.from(AGE_HEADER, "latin1");
	assert.ok(size >= head.length, "a fixture holds at least the header");
	return Buffer.concat([head, Buffer.alloc(size - head.length, fill)]);
}

function ageFile(dir, stamp, size, fill) {
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `backup-${stamp}.tar.gz.age`);
	writeFileSync(file, ageBytes(size, fill));
	return file;
}

test("a backup's stamp is read from its file and part names only (equivalence partitions)", () => {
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

test("BACKUP_KEEP (boundary values): empty is the default, 1 and 52 are the bounds, anything else is refused", () => {
	assert.equal(parseKeep(undefined), DEFAULT_KEEP);
	assert.equal(parseKeep(""), DEFAULT_KEEP);
	assert.equal(parseKeep("1"), 1);
	assert.equal(parseKeep("52"), 52);
	for (const value of ["0", "53", "-1", "2.5", "eight", " 8", "1e1"]) {
		assert.throws(() => parseKeep(value), /1 to 52/, value);
	}
});

test("the retention keeps the newest backups whole, parts included, and leaves other files alone (equivalence partitions)", () => {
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

test("the guarded retention (decision table): the new backup must be kept, and one run removes one backup unless allowed", () => {
	const name = (stamp) => `backup-${stamp}.tar.gz.age`;
	const [a, b, c, d, e] = [
		"20261101T192300Z",
		"20261108T192300Z",
		"20261115T192300Z",
		"20261122T192300Z",
		"20261129T192300Z",
	];
	const all = [a, b, c, d, e].map(name);
	// stored names, keep, the new stamp, allowPrune → removed stamps, held back
	const cases = [
		["nothing past the retention", all, 5, e, false, [], 0],
		["one past the retention", all, 4, e, false, [a], 0],
		["three past it: only the oldest goes", all, 2, e, false, [a], 2],
		["three past it, allowed", all, 2, e, true, [a, b, c], 0],
		["four past it at keep 1", all, 1, e, false, [a], 3],
		["the first backup of all", [name(e)], 1, e, false, [], 0],
	];
	for (const [
		label,
		names,
		keep,
		stamp,
		allowPrune,
		removed,
		heldBack,
	] of cases) {
		const result = guardedRetention(names, keep, { stamp, allowPrune });
		assert.deepEqual(result.remove, removed.map(name), label);
		assert.equal(result.heldBack, heldBack, label);
	}
	// The new backup is older than every backup the retention keeps: storing it would delete it at once.
	for (const allowPrune of [false, true]) {
		assert.throws(
			() => guardedRetention(all, 2, { stamp: a, allowPrune }),
			/the new backup 20261101T192300Z would not be kept: 2 stored backup\(s\) carry a later stamp/,
		);
	}
	// A backup in parts is removed whole, and counts as one.
	const parts = [
		`${name(a)}.part-000`,
		`${name(a)}.part-001`,
		name(b),
		name(c),
	];
	assert.deepEqual(guardedRetention(parts, 1, { stamp: c }), {
		remove: [`${name(a)}.part-000`, `${name(a)}.part-001`],
		heldBack: 1,
	});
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

test("the parts join back to the same bytes (equivalence partitions: one part, several)", () => {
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

test("only a file that starts with the age header is a backup (boundary values and equivalence partitions)", () => {
	const dir = mkdtempSync(join(tmpdir(), "backup-file-"));
	try {
		const header = Buffer.from(AGE_HEADER, "latin1");
		const cases = [
			["missing", null, /was not found/],
			["empty", Buffer.alloc(0), /is empty/],
			["one byte", Buffer.from("a"), /age header/],
			["the header less its last byte", header.subarray(0, -1), /age header/],
			["the header alone", header, null],
			["the header and a body", ageBytes(64, 7), null],
			[
				"another version of the format",
				Buffer.from("age-encryption.org/v2\nbody"),
				/age header/,
			],
			[
				"the plain archive (gzip)",
				Buffer.from([0x1f, 0x8b, 0x08, 0, 0, 0, 0, 0, 0, 3, 1, 2, 3, 4, 5, 6]),
				/not an encrypted backup/,
			],
			[
				"a plain SQL dump",
				Buffer.from("--\n-- PostgreSQL database dump\n--\n\nSET x = 1;\n"),
				/not an encrypted backup/,
			],
			[
				"the header after a leading byte",
				Buffer.concat([Buffer.from(" "), header]),
				/age header/,
			],
		];
		for (const [label, bytes, problem] of cases) {
			const file = join(dir, "backup-20261203T050000Z.tar.gz.age");
			rmSync(file, { force: true });
			if (bytes !== null) writeFileSync(file, bytes);
			if (problem === null) {
				assert.equal(fileProblem(file), null, label);
				continue;
			}
			assert.match(fileProblem(file) ?? "", problem, label);
			// The push refuses it before git is called at all.
			let called = false;
			assert.throws(
				() =>
					pushBackup({
						file,
						repo: REPO,
						token: TOKEN,
						keep: 2,
						system: "p1",
						workDir: join(dir, "never-made"),
						git: () => {
							called = true;
							return { status: 0, stdout: "", stderr: "" };
						},
					}),
				problem,
				label,
			);
			assert.equal(called, false, label);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the target must be owner/name and not the repository holding the code (decision table)", () => {
	assert.equal(targetProblem(REPO, "example-org/app"), null);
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

test("checkTarget accepts only a private, unarchived repository it can read (decision table)", async () => {
	const base = { repo: REPO, source: "example-org/app", token: TOKEN };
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
			source: REPO,
			fetchImpl: answer(200, { private: true }),
		}),
		/holding the code/,
	);
});

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

/**
 * A stubbed git: `answers` gives a subcommand's exit status (0 when absent) or a whole `{ status, stdout, stderr }`;
 * `rev-parse` answers a commit id unless told otherwise.
 */
function stubGit(answers, calls, onFetch = () => {}) {
	return (args, { cwd }) => {
		calls.push(args);
		const given = answers[args[0]];
		const result =
			typeof given === "object"
				? { status: 0, stdout: "", stderr: "", ...given }
				: { status: given ?? 0, stdout: "", stderr: "" };
		if (args[0] === "fetch" && result.status === 0) onFetch(cwd);
		if (args[0] === "rev-parse" && given === undefined) {
			result.stdout = `${COMMIT}\n`;
		}
		return result;
	};
}

function pushWith(answers, onFetch, overrides = {}) {
	const calls = [];
	const dir = mkdtempSync(join(tmpdir(), "backup-branch-"));
	try {
		const file = ageFile(dir, "20261220T050000Z", 64);
		let result;
		let error;
		try {
			result = pushBackup({
				file,
				repo: REPO,
				token: TOKEN,
				keep: 8,
				system: "p1",
				workDir: join(dir, "work"),
				git: stubGit(answers, calls, onFetch),
				...overrides,
			});
		} catch (caught) {
			error = caught;
		}
		return { calls, names: calls.map((args) => args[0]), result, error };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const earlierBackup = (cwd) => {
	mkdirSync(join(cwd, "database", "p1"), { recursive: true });
	writeFileSync(join(cwd, MARKER), "p1\n");
	writeFileSync(
		join(cwd, "database", "p1", "backup-20261213T050000Z.tar.gz.age.part-000"),
		ageBytes(64),
	);
};

test("error guessing (security): git with the token's environment calls no credential helper, so a refused token erases no saved login", () => {
	const dir = mkdtempSync(join(tmpdir(), "backup-helper-"));
	try {
		const marker = join(dir, "helper-called").split("\\").join("/");
		const config = join(dir, "gitconfig");
		writeFileSync(
			config,
			[
				"[credential]",
				`\thelper = "!f() { echo called >> '${marker}'; }; f"`,
				"",
			].join("\n"),
		);
		const base = {
			...process.env,
			GIT_CONFIG_GLOBAL: config,
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_TERMINAL_PROMPT: "0",
		};
		const reject = (env) =>
			spawnSync("git", ["credential", "reject"], {
				env,
				input: [
					"protocol=https",
					"host=example.invalid",
					"username=x",
					"password=y",
					"",
					"",
				].join("\n"),
				encoding: "utf8",
			});
		// control: the same call without the token's environment reaches the helper
		reject(base);
		assert.ok(existsSync(marker), "the control call reached the helper");
		rmSync(marker);
		reject(gitAuthEnv(TOKEN, base));
		assert.ok(!existsSync(marker), "no helper was asked to erase a login");
		assert.equal(gitAuthEnv(TOKEN, {}).GCM_INTERACTIVE, "never");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("error guessing (security): git gets the token as a header for github.com through the environment, never in an argument", () => {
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
	const { calls, error } = pushWith({ "ls-remote": 2 });
	assert.equal(error, undefined);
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

test("the push carries a lease, never a bare --force: the fetched commit, or 'no branch' on a first run (decision table)", () => {
	const first = pushWith({ "ls-remote": 2 });
	const later = pushWith({ "ls-remote": 0 }, earlierBackup);
	for (const [label, run, lease] of [
		["first run", first, `--force-with-lease=refs/heads/${BRANCH}:`],
		["later run", later, `--force-with-lease=refs/heads/${BRANCH}:${COMMIT}`],
	]) {
		assert.equal(run.error, undefined, label);
		const push = run.calls.find((args) => args[0] === "push");
		assert.ok(push.includes(lease), `${label}: ${push.join(" ")}`);
		assert.ok(!push.includes("--force") && !push.includes("-f"), label);
		assert.equal(push.at(-1), `next:refs/heads/${BRANCH}`, label);
	}
	// A commit id git did not answer as one is not put into a lease.
	for (const stdout of [
		"",
		"HEAD\n",
		`${COMMIT.slice(1)}\n`,
		`${COMMIT} x\n`,
	]) {
		const { names, error } = pushWith(
			{ "ls-remote": 0, "rev-parse": { stdout } },
			earlierBackup,
		);
		assert.match(error?.message ?? "", /no readable commit id/, stdout);
		assert.ok(!names.includes("push"), stdout);
	}
});

test("an absent branch is a first run: no fetch, one push, the system's folder and marker (decision table of the remote branch, 1 of 4)", () => {
	const { names, result, error } = pushWith({ "ls-remote": 2 });
	assert.equal(error, undefined);
	assert.ok(!names.includes("fetch"));
	assert.ok(names.includes("push"));
	assert.equal(result.system, "p1");
	assert.deepEqual(result.kept, ["20261220T050000Z"]);
	assert.deepEqual(result.removed, []);
	assert.equal(result.heldBack, 0);
});

test("a present branch is fetched and its backups kept beside the new one (decision table of the remote branch, 2 of 4)", () => {
	const { names, result, error } = pushWith({ "ls-remote": 0 }, earlierBackup);
	assert.equal(error, undefined);
	assert.ok(names.indexOf("fetch") < names.indexOf("push"));
	assert.deepEqual(result.kept, ["20261213T050000Z", "20261220T050000Z"]);
});

test("a present branch whose fetch fails pushes nothing, so the earlier backups stay (decision table of the remote branch, 3 of 4; data loss guard)", () => {
	const { names, error } = pushWith({
		"ls-remote": 0,
		fetch: { status: 128, stderr: "fatal: early EOF\n" },
	});
	assert.match(
		error?.message ?? "",
		/git fetch failed \(exit 128\): fatal: early EOF/,
	);
	assert.ok(!names.includes("push"), "no push after a failed fetch");
	assert.ok(!names.includes("commit"));
});

test("a present branch holding no backup pushes nothing, and says the way out (decision table of the remote branch, 4 of 4)", () => {
	const { names, error } = pushWith({ "ls-remote": 0 });
	assert.equal(
		error?.message,
		`the branch ${BRANCH} exists but holds no backup, and a push would replace it; nothing was pushed. If the branch really holds no backup, delete the branch ${BRANCH} in the backup repository by hand (the first run makes it again), then run the workflow again`,
	);
	assert.ok(!names.includes("push"));
	assert.ok(!names.includes("commit"));
	// With real git: a branch that holds only a note. It stays as it is, run after run.
	withRemote((dir, remote) => {
		const tip = seedBranch(remote, dir, { "README.md": "backups\n" });
		for (let round = 0; round < 2; round += 1) {
			assert.match(
				refusal(() => store(dir, remote, WEEKS[0], 64)) ?? "",
				/holds no backup, and a push would replace it; nothing was pushed\. .*delete the branch backups in the backup repository by hand/,
			);
			assert.equal(tipOf(remote), tip);
		}
	});
});

test("ls-remote failing for any other reason (network, rate limit, a token that cannot read) pushes nothing and says why (equivalence partitions of the exit code)", () => {
	for (const status of [1, 128, -1]) {
		const { names, error } = pushWith({
			"ls-remote": {
				status,
				stderr: `remote: Repository not found.\nfatal: repository 'https://github.com/${REPO}.git/' not found\n`,
			},
		});
		assert.match(
			error?.message ?? "",
			new RegExp(
				`git ls-remote failed \\(exit ${status}\\): remote: Repository not found\\.; fatal: repository '<backup repository>' not found; nothing was pushed`,
			),
			`exit ${status}`,
		);
		assert.ok(!names.includes("fetch"), `exit ${status}`);
		assert.ok(!names.includes("push"), `exit ${status}`);
	}
});

test("a system id that is not one, or none at all, is refused before any git call (negative cases)", () => {
	for (const system of [
		undefined,
		"",
		"p0",
		"P1",
		"p100",
		"p1/..",
		"1",
		"p1 ",
	]) {
		const { names, error } = pushWith({ "ls-remote": 2 }, undefined, {
			system,
		});
		assert.match(
			error?.message ?? "",
			/--system must be a system id/,
			`${system}`,
		);
		assert.deepEqual(names, [], `${system}`);
	}
});

test("git's reason for a failure is told without the repository, the account or any credential (security, error guessing)", () => {
	const basic = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");
	const context = { repo: REPO, token: TOKEN };
	const cases = [
		[
			"a token without write access",
			`remote: Permission to ${REPO}.git denied to example-bot.\nfatal: unable to access 'https://github.com/${REPO}.git/': The requested URL returned error: 403\n`,
			/^remote: Permission to <backup repository> denied to <account>; fatal: unable to access '<backup repository>': The requested URL returned error: 403$/,
		],
		[
			"an expired token",
			`remote: Invalid username or token. Password authentication is not supported for Git operations.\nfatal: Authentication failed for 'https://github.com/${REPO}.git/'\n`,
			/^remote: Invalid username or token\..*; fatal: Authentication failed for '<backup repository>'$/,
		],
		[
			"a branch rule",
			`remote: error: GH013: Repository rule violations found for refs/heads/backups.\nremote:\n ! [remote rejected] next -> backups (push declined due to repository rule violations)\nerror: failed to push some refs to 'https://github.com/${REPO}.git'\n`,
			/GH013: Repository rule violations.*; ! \[remote rejected\] next -> backups \(push declined due to repository rule violations\); error: failed to push some refs to '<backup repository>'$/,
		],
		[
			"a file over GitHub's limit",
			"remote: error: File database/p1/backup-20261220T050000Z.tar.gz.age is 120.00 MB; this exceeds GitHub's file size limit of 100.00 MB\n ! [remote rejected] next -> backups (pre-receive hook declined)\n",
			/exceeds GitHub's file size limit of 100\.00 MB; ! \[remote rejected\]/,
		],
		[
			"the token inside a URL git echoes",
			`fatal: unable to access 'https://x-access-token:${TOKEN}@github.com/${REPO}.git/': Could not resolve host: github.com\n`,
			/^fatal: unable to access '<url>': Could not resolve host: github\.com$/,
		],
		[
			"the header git was given",
			`error: http.extraheader AUTHORIZATION: basic ${basic} was refused\nfatal: the remote end hung up unexpectedly\n`,
			/^error: http\.extraheader <credential> was refused; fatal: the remote end hung up unexpectedly$/,
		],
		[
			"another site's URL",
			"fatal: unable to access 'https://proxy.example.com:8443/path?key=abc': SSL certificate problem\n",
			/^fatal: unable to access '<url>': SSL certificate problem$/,
		],
		// The token and its base64 form on their own, where no URL and no header name stands before them: only the
		// replacement of the two values themselves hides these.
		[
			"the bare token in a message",
			`fatal: could not use ${TOKEN} here\n`,
			/^fatal: could not use <credential> here$/,
		],
		[
			"the token stuck to other text",
			`error: bad value 'x${TOKEN}y'\n`,
			/^error: bad value 'x<credential>y'$/,
		],
		[
			"the bare base64 credential",
			`error: header ${basic} was refused\nfatal: ${basic}\n`,
			/^error: header <credential> was refused; fatal: <credential>$/,
		],
		["nothing said", "", /^$/],
		[
			"only progress lines",
			"Enumerating objects: 5, done.\n",
			/^Enumerating objects: 5, done\.$/,
		],
	];
	for (const [label, stderr, expected] of cases) {
		const reason = gitFailureReason(stderr, context);
		assert.match(reason, expected, label);
		for (const hidden of [
			TOKEN,
			basic,
			"TESTONLY",
			"example-org",
			"db-backups",
			"example-bot",
		]) {
			assert.ok(!reason.includes(hidden), `${label}: ${hidden} is not told`);
		}
	}
	// Only the last three telling lines, at most 300 characters, and nothing a terminal would act on.
	const long = Array.from(
		{ length: 9 },
		(_, index) => `error: line ${index} ${"x".repeat(200)}`,
	);
	const capped = gitFailureReason(long.join("\n"), context);
	assert.equal(capped.length, 300);
	assert.ok(capped.startsWith("error: line 6 "));
	assert.equal(
		gitFailureReason(
			"fatal: bad \u001b[31mcolour\u0007 and tab\there\n",
			context,
		),
		"fatal: bad ?[31mcolour? and tab?here",
	);
	assert.equal(gitFailureReason(undefined), "");
});

test("a finished push reports what was stored, and warns when the retention was held back (decision table)", () => {
	const result = {
		system: "p2",
		added: ["backup-20261220T050000Z.tar.gz.age"],
		removed: ["backup-20261101T192300Z.tar.gz.age"],
		heldBack: 0,
		kept: ["20261108T192300Z", "20261220T050000Z"],
	};
	assert.deepEqual(pushReport(result, 2), {
		lines: [
			"Stored 1 file(s) for system p2; removed 1 past the retention; 2 backup(s) kept, oldest 20261108T192300Z.",
		],
		warning: null,
	});
	const held = pushReport({ ...result, heldBack: 3 }, 2);
	assert.match(
		held.warning,
		/would remove 3 more backup\(s\); one run removes one/,
	);
	assert.match(
		held.lines[1],
		/retention of 2 would remove 3 more backup\(s\).*allow_prune/,
	);
	// Without a readable retention (null) the report says that nothing was removed, and why.
	const unread = pushReport({ ...result, removed: [], heldBack: 0 }, null);
	assert.equal(unread.warning, null);
	assert.equal(unread.lines.length, 2);
	assert.match(
		unread.lines[1],
		/^No older backup was removed: BACKUP_KEEP is not a whole number of 1 to 52\. Correct the repository variable/,
	);
});

// ---- real git against local bare repositories -----------------------------------------------------------------------

function git(args, cwd) {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
	return result.stdout.trim();
}

function realGit(args, { cwd, env }) {
	const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
	return {
		status: result.status ?? -1,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? "",
	};
}

function bareRemote(dir) {
	const remote = join(dir, "remote.git");
	git(["init", "--quiet", "--bare", remote], dir);
	return remote;
}

/** The commit the remote's branch points at, or null when there is no branch. */
function tipOf(remote) {
	const result = spawnSync(
		"git",
		["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`],
		{ cwd: remote, encoding: "utf8" },
	);
	return result.status === 0 ? result.stdout.trim() : null;
}

function filesOf(remote) {
	return git(["ls-tree", "-r", "--name-only", BRANCH], remote).split("\n");
}

function blobOf(remote, path) {
	const result = spawnSync("git", ["cat-file", "blob", `${BRANCH}:${path}`], {
		cwd: remote,
	});
	assert.equal(result.status, 0, path);
	return result.stdout;
}

let serial = 0;

/** Puts a branch of files into the remote by a plain commit, as an earlier version or another party would have. */
function seedBranch(remote, dir, files) {
	serial += 1;
	const seed = join(dir, `seed-${serial}`);
	mkdirSync(seed);
	git(["init", "--quiet"], seed);
	git(["config", "core.autocrlf", "false"], seed);
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(seed, path)), { recursive: true });
		writeFileSync(join(seed, path), content);
	}
	git(["add", "--all"], seed);
	git(
		[
			"-c",
			"user.name=seed",
			"-c",
			"user.email=seed@example.com",
			"commit",
			"--quiet",
			"--message",
			"seed",
		],
		seed,
	);
	git(
		["push", "--quiet", "--force", remote, `HEAD:refs/heads/${BRANCH}`],
		seed,
	);
	return git(["rev-parse", "HEAD"], seed);
}

/** One real push of a fixture of `size` bytes; `overrides` go to pushBackup. */
function store(dir, remote, stamp, size, overrides = {}) {
	serial += 1;
	const file = ageFile(join(dir, `in-${serial}`), stamp, size, serial % 251);
	return pushBackup({
		file,
		repo: REPO,
		token: TOKEN,
		keep: 8,
		system: "p1",
		remoteUrl: remote,
		workDir: join(dir, `work-${serial}`),
		...overrides,
	});
}

function refusal(action) {
	try {
		action();
	} catch (error) {
		return error.message;
	}
	return null;
}

function withRemote(run) {
	const dir = mkdtempSync(join(tmpdir(), "backup-remote-"));
	try {
		return run(dir, bareRemote(dir));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const WEEKS = [
	"20261102T192300Z",
	"20261109T192300Z",
	"20261116T192300Z",
	"20261123T192300Z",
	"20261130T192300Z",
	"20261207T192300Z",
];

test("three pushes to a bare repository: first run, second, third past the retention (state transitions)", () => {
	withRemote((dir, remote) => {
		const stamps = WEEKS.slice(0, 3);
		const results = stamps.map((stamp, index) =>
			store(dir, remote, stamp, 150 + index, { keep: 2, partBytes: 100 }),
		);
		assert.deepEqual(results[0].removed, []);
		assert.deepEqual(results[0].kept, [stamps[0]]);
		assert.deepEqual(results[1].kept, stamps.slice(0, 2));
		assert.deepEqual(results[2].removed, [
			`backup-${stamps[0]}.tar.gz.age.part-000`,
			`backup-${stamps[0]}.tar.gz.age.part-001`,
		]);
		assert.deepEqual(results[2].kept, stamps.slice(1));
		assert.deepEqual(filesOf(remote), [
			MARKER,
			`database/p1/backup-${stamps[1]}.tar.gz.age.part-000`,
			`database/p1/backup-${stamps[1]}.tar.gz.age.part-001`,
			`database/p1/backup-${stamps[2]}.tar.gz.age.part-000`,
			`database/p1/backup-${stamps[2]}.tar.gz.age.part-001`,
		]);
		assert.equal(blobOf(remote, MARKER).toString(), "p1\n");
		// One commit with no parent: a backup past the retention leaves the history too.
		assert.equal(git(["rev-list", "--count", BRANCH], remote), "1");
		const log = git(["log", "--all", "--format=%B%an%ae"], remote);
		assert.match(log, /^Backup 20261116T192300Z of system p1 \(kept 2, /);
		assert.doesNotMatch(log, /TESTONLY/);
		assert.deepEqual(
			readdirSync(dir).filter((name) => name.startsWith("work-")),
			[],
			"the work folders are deleted",
		);
	});
});

test("the bytes stored are the bytes given, whatever line endings the machine's git converts (error guessing)", () => {
	withRemote((dir, remote) => {
		const config = join(dir, "gitconfig");
		writeFileSync(config, "[core]\n\tautocrlf = true\n");
		const before = process.env.GIT_CONFIG_GLOBAL;
		process.env.GIT_CONFIG_GLOBAL = config;
		try {
			// A body git would take for text, with both kinds of line ending.
			const body = Buffer.from(
				"-> X25519 abc\r\nline two\nline three\r\n".repeat(8),
			);
			const stamps = WEEKS.slice(0, 2);
			for (const stamp of stamps) {
				const file = join(dir, `backup-${stamp}.tar.gz.age`);
				writeFileSync(file, Buffer.concat([Buffer.from(AGE_HEADER), body]));
				pushBackup({
					file,
					repo: REPO,
					token: TOKEN,
					keep: 8,
					system: "p1",
					remoteUrl: remote,
					workDir: join(dir, `work-${stamp}`),
				});
			}
			for (const stamp of stamps) {
				assert.deepEqual(
					blobOf(remote, `database/p1/backup-${stamp}.tar.gz.age`),
					Buffer.concat([Buffer.from(AGE_HEADER), body]),
					stamp,
				);
			}
		} finally {
			if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
			else process.env.GIT_CONFIG_GLOBAL = before;
		}
	});
});

test("a repository of the older layout is taken over: its backups stay readable, count for the retention and the size guard (state transitions)", () => {
	withRemote((dir, remote) => {
		const [old1, old2, fresh, next] = WEEKS;
		seedBranch(remote, dir, {
			"README.md": "backups\n",
			[`database/backup-${old1}.tar.gz.age`]: ageBytes(400, 1),
			[`database/backup-${old2}.tar.gz.age.part-000`]: ageBytes(300, 2),
			[`database/backup-${old2}.tar.gz.age.part-001`]: Buffer.alloc(100, 3),
		});
		// The size guard reads the newest stored backup of the older layout, parts added up: 400 bytes.
		assert.match(
			refusal(() => store(dir, remote, fresh, 199)) ?? "",
			/under half the size of the newest stored one \(400 bytes, 20261109T192300Z\)/,
		);
		const first = store(dir, remote, fresh, 400);
		assert.deepEqual(first.kept, [old1, old2, fresh]);
		assert.deepEqual(filesOf(remote), [
			"README.md",
			MARKER,
			`database/backup-${old1}.tar.gz.age`,
			`database/backup-${old2}.tar.gz.age.part-000`,
			`database/backup-${old2}.tar.gz.age.part-001`,
			`database/p1/backup-${fresh}.tar.gz.age`,
		]);
		assert.deepEqual(
			blobOf(remote, `database/backup-${old1}.tar.gz.age`),
			ageBytes(400, 1),
			"an old backup is stored unchanged",
		);
		// The retention removes the oldest whichever folder it is in, and leaves other files alone.
		const second = store(dir, remote, next, 400, { keep: 3 });
		assert.deepEqual(second.removed, [`backup-${old1}.tar.gz.age`]);
		assert.deepEqual(second.kept, [old2, fresh, next]);
		assert.deepEqual(filesOf(remote), [
			"README.md",
			MARKER,
			`database/backup-${old2}.tar.gz.age.part-000`,
			`database/backup-${old2}.tar.gz.age.part-001`,
			`database/p1/backup-${fresh}.tar.gz.age`,
			`database/p1/backup-${next}.tar.gz.age`,
		]);
	});
});

test("one repository belongs to one system: another system's push is refused and nothing changes (decision table, security)", () => {
	// what the branch holds → who may push
	const cases = [
		[
			"the marker names p1",
			{
				[MARKER]: "p1\n",
				[`database/p1/backup-${WEEKS[0]}.tar.gz.age`]: ageBytes(64),
			},
			/belongs to system p1, not p2: each system needs its own repository; nothing was pushed/,
		],
		[
			"no marker, but p1's folder holds backups",
			{ [`database/p1/backup-${WEEKS[0]}.tar.gz.age`]: ageBytes(64) },
			/holds backups of system p1, not only of p2/,
		],
		[
			"the marker names p2, yet p1's folder holds backups",
			{
				[MARKER]: "p2\n",
				[`database/p1/backup-${WEEKS[0]}.tar.gz.age`]: ageBytes(64),
				[`database/p2/backup-${WEEKS[0]}.tar.gz.age`]: ageBytes(64),
			},
			/holds backups of system p1, not only of p2/,
		],
		[
			"a marker that is not a system id",
			{
				[MARKER]: "../p2 and more\n",
				[`database/backup-${WEEKS[0]}.tar.gz.age`]: ageBytes(64),
			},
			/belongs to system \(unreadable\), not p2/,
		],
	];
	for (const [label, files, problem] of cases) {
		withRemote((dir, remote) => {
			const tip = seedBranch(remote, dir, files);
			assert.match(
				refusal(() => store(dir, remote, WEEKS[1], 64, { system: "p2" })) ?? "",
				problem,
				label,
			);
			assert.equal(tipOf(remote), tip, `${label}: the branch is untouched`);
		});
	}
	// The same system goes on, and an empty folder of another system is no backup of it.
	withRemote((dir, remote) => {
		store(dir, remote, WEEKS[0], 64, { system: "p2" });
		const result = store(dir, remote, WEEKS[1], 64, { system: "p2" });
		assert.deepEqual(result.kept, WEEKS.slice(0, 2));
		assert.deepEqual(filesOf(remote), [
			MARKER,
			`database/p2/backup-${WEEKS[0]}.tar.gz.age`,
			`database/p2/backup-${WEEKS[1]}.tar.gz.age`,
		]);
		assert.equal(blobOf(remote, MARKER).toString(), "p2\n");
	});
});

test("a backup under half the size of the newest stored one is refused unless allowed (boundary values)", () => {
	withRemote((dir, remote) => {
		store(dir, remote, WEEKS[0], 700);
		store(dir, remote, WEEKS[1], 400);
		const tip = tipOf(remote);
		// The newest stored one counts (400 bytes), not the largest (700): half of it is 200.
		for (const size of [22, 100, 199]) {
			assert.match(
				refusal(() => store(dir, remote, WEEKS[2], size)) ?? "",
				new RegExp(
					`the new backup \\(${size} bytes\\) is under half the size of the newest stored one \\(400 bytes, ${WEEKS[1]}\\); nothing was pushed\\. .*allow_smaller`,
				),
				`${size} bytes`,
			);
			assert.equal(tipOf(remote), tip, `${size} bytes: nothing was pushed`);
		}
		assert.deepEqual(store(dir, remote, WEEKS[2], 200).kept, WEEKS.slice(0, 3));
		// 200 bytes are stored now: 99 is under half, and the dispatch input lets it through.
		assert.match(
			refusal(() => store(dir, remote, WEEKS[3], 99)) ?? "",
			/under half/,
		);
		assert.deepEqual(
			store(dir, remote, WEEKS[3], 99, { allowSmaller: true }).kept,
			WEEKS.slice(0, 4),
		);
	});
	// Parts are added up: 3 parts of the newest stored backup make 250 bytes, so 124 is under half and 125 is not.
	withRemote((dir, remote) => {
		store(dir, remote, WEEKS[0], 250, { partBytes: 100 });
		assert.match(
			refusal(() => store(dir, remote, WEEKS[1], 124)) ?? "",
			/newest stored one \(250 bytes/,
		);
		assert.deepEqual(store(dir, remote, WEEKS[1], 125).kept, WEEKS.slice(0, 2));
		// A second push of one stamp replaces the first whole: its parts do not stay beside the new single file.
		store(dir, remote, WEEKS[1], 250, { partBytes: 100 });
		store(dir, remote, WEEKS[1], 125);
		assert.deepEqual(filesOf(remote), [
			MARKER,
			`database/p1/backup-${WEEKS[0]}.tar.gz.age.part-000`,
			`database/p1/backup-${WEEKS[0]}.tar.gz.age.part-001`,
			`database/p1/backup-${WEEKS[0]}.tar.gz.age.part-002`,
			`database/p1/backup-${WEEKS[1]}.tar.gz.age`,
		]);
	});
});

test("a second push of one stamp is measured against the backup before it, never against itself (decision table: smaller or larger than each)", () => {
	// The stored file of the same stamp is much larger than the new one, the backup before it is not: stored.
	withRemote((dir, remote) => {
		store(dir, remote, WEEKS[0], 100);
		store(dir, remote, WEEKS[1], 400);
		const again = store(dir, remote, WEEKS[1], 60);
		assert.deepEqual(again.kept, WEEKS.slice(0, 2));
		assert.equal(
			blobOf(remote, `database/p1/backup-${WEEKS[1]}.tar.gz.age`).length,
			60,
			"the second push replaced the first",
		);
		// One byte under half of the backup before it (100 bytes) is refused, at half it passes.
		assert.match(
			refusal(() => store(dir, remote, WEEKS[1], 49)) ?? "",
			new RegExp(
				`under half the size of the newest stored one \\(100 bytes, ${WEEKS[0]}\\)`,
			),
		);
		assert.equal(store(dir, remote, WEEKS[1], 50).added.length, 1);
	});
	// The other way round: the stored file of the same stamp is small, the backup before it large: refused, and the
	// message names the earlier backup, not the one being replaced.
	withRemote((dir, remote) => {
		store(dir, remote, WEEKS[0], 700);
		store(dir, remote, WEEKS[1], 200, { allowSmaller: true });
		const tip = tipOf(remote);
		assert.match(
			refusal(() => store(dir, remote, WEEKS[1], 150)) ?? "",
			new RegExp(
				`the new backup \\(150 bytes\\) is under half the size of the newest stored one \\(700 bytes, ${WEEKS[0]}\\)`,
			),
		);
		assert.equal(tipOf(remote), tip);
	});
	// Only one stamp stored at all: a second push of it has nothing to be measured against.
	withRemote((dir, remote) => {
		store(dir, remote, WEEKS[0], 700);
		assert.deepEqual(store(dir, remote, WEEKS[0], 30).kept, [WEEKS[0]]);
	});
});

test("a new backup the retention would remove at once is refused, and the stored ones stay (error guessing)", () => {
	withRemote((dir, remote) => {
		store(dir, remote, WEEKS[2], 64, { keep: 2 });
		store(dir, remote, WEEKS[3], 64, { keep: 2 });
		const tip = tipOf(remote);
		const files = filesOf(remote);
		// A runner whose clock is wrong, or a rerun of an old file: its stamp is before both kept backups.
		assert.match(
			refusal(() => store(dir, remote, WEEKS[0], 64, { keep: 2 })) ?? "",
			/the new backup 20261102T192300Z would not be kept: 2 stored backup\(s\) carry a later stamp; nothing was pushed/,
		);
		assert.equal(tipOf(remote), tip);
		assert.deepEqual(filesOf(remote), files);
		// With room in the retention the same old stamp is stored beside them.
		assert.deepEqual(store(dir, remote, WEEKS[0], 64, { keep: 3 }).kept, [
			WEEKS[0],
			WEEKS[2],
			WEEKS[3],
		]);
	});
});

test("one run removes one backup past the retention unless the dispatch input allows more (decision table)", () => {
	withRemote((dir, remote) => {
		for (const stamp of WEEKS.slice(0, 4)) store(dir, remote, stamp, 64);
		// BACKUP_KEEP lowered from 8 to 1 by mistake: four backups are past it, only the oldest goes.
		const held = store(dir, remote, WEEKS[4], 64, { keep: 1 });
		assert.deepEqual(held.removed, [`backup-${WEEKS[0]}.tar.gz.age`]);
		assert.equal(held.heldBack, 3);
		assert.deepEqual(held.kept, WEEKS.slice(1, 5));
		assert.equal(filesOf(remote).length, 5, "the marker and four backups");
		// With allow_prune the retention applies in full.
		const pruned = store(dir, remote, WEEKS[5], 64, {
			keep: 1,
			allowPrune: true,
		});
		assert.deepEqual(
			pruned.removed,
			WEEKS.slice(1, 5).map((stamp) => `backup-${stamp}.tar.gz.age`),
		);
		assert.equal(pruned.heldBack, 0);
		assert.deepEqual(filesOf(remote), [
			MARKER,
			`database/p1/backup-${WEEKS[5]}.tar.gz.age`,
		]);
	});
});

test("a BACKUP_KEEP that cannot be read costs neither this week's backup nor an older one (decision table: unreadable, readable, empty)", () => {
	const env = (keep) => ({
		BACKUP_REPO: REPO,
		BACKUP_REPO_TOKEN: TOKEN,
		GITHUB_REPOSITORY: "example-org/app",
		BACKUP_KEEP: keep,
	});
	withRemote((dir, remote) => {
		for (const stamp of WEEKS.slice(0, 3)) store(dir, remote, stamp, 64);
		const pushTo = (options) => {
			serial += 1;
			return pushBackup({
				...options,
				remoteUrl: remote,
				workDir: join(dir, `work-${serial}`),
			});
		};
		// Every value parseKeep refuses: the backup is stored, nothing is removed, and the problem is handed back.
		let stored = 3;
		for (const keep of ["0", "53", "1000", " 8", "8\n", "1e1", "-1", "eight"]) {
			const fileOfRun = ageFile(
				join(dir, `keep-${stored}`),
				WEEKS[stored],
				64,
				7,
			);
			const run = runPush({
				file: fileOfRun,
				system: "p1",
				env: env(keep),
				push: pushTo,
			});
			stored += 1;
			if (stored === WEEKS.length) stored = 3;
			assert.equal(
				run.keepProblem,
				"BACKUP_KEEP must be a whole number of 1 to 52",
				JSON.stringify(keep),
			);
			assert.deepEqual(run.result.removed, [], JSON.stringify(keep));
			assert.equal(run.result.heldBack, 0);
			assert.ok(
				run.result.kept.includes(WEEKS[0]),
				"the oldest backup is still there",
			);
			assert.deepEqual(run.warnings, []);
			assert.match(
				run.lines.at(-1),
				/^No older backup was removed: BACKUP_KEEP is not a whole number/,
			);
			// security: the value itself (it could hold a line break) is in no line that reaches a file of the run
			assert.ok(run.lines.every((line) => !/\n/.test(line)));
			assert.doesNotMatch(run.keepProblem, /\n|eight|1000/);
		}
		assert.equal(
			filesOf(remote).length,
			1 + WEEKS.length,
			"the marker and all six backups",
		);
		assert.match(
			git(["log", "--format=%s", BRANCH], remote),
			/^Backup \d{8}T\d{6}Z of system p1 \(kept all, /,
		);
		// A readable value works as before: 2 keeps two, and one run removes one (the guard still holds).
		const readable = runPush({
			file: ageFile(join(dir, "keep-readable"), WEEKS[5], 64, 9),
			system: "p1",
			env: env("2"),
			push: pushTo,
		});
		assert.equal(readable.keepProblem, null);
		assert.deepEqual(readable.result.removed, [
			`backup-${WEEKS[0]}.tar.gz.age`,
		]);
		assert.equal(readable.result.heldBack, 3);
		assert.equal(readable.warnings.length, 1);
		// Empty is the default of 8, and no problem.
		const empty = runPush({
			file: ageFile(join(dir, "keep-empty"), WEEKS[5], 64, 9),
			system: "p1",
			env: env(""),
			push: pushTo,
		});
		assert.equal(empty.keepProblem, null);
		assert.deepEqual(empty.result.removed, []);
	});
	// Negative: the target is still checked before anything, whatever BACKUP_KEEP holds.
	let pushed = false;
	assert.throws(
		() =>
			runPush({
				file: "backup-20261220T050000Z.tar.gz.age",
				system: "p1",
				env: { ...env("0"), GITHUB_REPOSITORY: REPO },
				push: () => {
					pushed = true;
				},
			}),
		/must not be the repository holding the code/,
	);
	assert.equal(pushed, false);
});

test("the push command as the workflow runs it, against a local repository (state transitions; security): a wrong BACKUP_KEEP stores the backup, exits 0 and writes keep_problem= for the last step", () => {
	withRemote((dir, remote) => {
		store(dir, remote, WEEKS[0], 64);
		store(dir, remote, WEEKS[1], 64);
		// github.com's address of the backup repository is rewritten to the local one by a git configuration of this
		// run only; the machine's own configuration and credential helper are not read, and nothing can connect.
		const gitConfig = join(dir, "run-gitconfig");
		writeFileSync(
			gitConfig,
			[
				`[url "${remote.replaceAll("\\", "/")}"]`,
				`\tinsteadOf = https://github.com/${REPO}.git`,
				"[user]",
				"\tname = test",
				"\temail = test@example.com",
				"",
			].join("\n"),
		);
		const command = (keep, stamp) => {
			const output = join(dir, `output-${stamp}`);
			const summary = join(dir, `summary-${stamp}`);
			writeFileSync(output, "");
			writeFileSync(summary, "");
			const env = offlineEnv(dir, {
				PATH: process.env.PATH,
				GIT_CONFIG_GLOBAL: gitConfig,
				BACKUP_REPO: REPO,
				BACKUP_REPO_TOKEN: TOKEN,
				GITHUB_REPOSITORY: "example-org/app",
				BACKUP_KEEP: keep,
				GITHUB_OUTPUT: output,
				GITHUB_STEP_SUMMARY: summary,
			});
			const result = spawnSync(
				process.execPath,
				[
					SCRIPT,
					"push",
					ageFile(join(dir, `cli-${stamp}`), stamp, 64, 5),
					"--system",
					"p1",
				],
				{ encoding: "utf8", env, timeout: 60_000 },
			);
			return {
				status: result.status,
				said: `${result.stdout}${result.stderr}`,
				output: readFileSync(output, "utf8"),
				summary: readFileSync(summary, "utf8"),
			};
		};
		const wrong = command("0", WEEKS[2]);
		assert.equal(wrong.status, 0, wrong.said);
		assert.equal(
			wrong.output,
			"keep_problem=BACKUP_KEEP must be a whole number of 1 to 52\n",
		);
		assert.match(
			wrong.said,
			/^::error::BACKUP_KEEP must be a whole number of 1 to 52: the backup was stored and no older one was removed$/m,
		);
		assert.match(
			wrong.summary,
			/Stored 1 file\(s\) for system p1; removed 0 past the retention; 3 backup\(s\) kept/,
		);
		assert.match(
			wrong.summary,
			/No older backup was removed: BACKUP_KEEP is not a whole number/,
		);
		assert.deepEqual(filesOf(remote), [
			MARKER,
			...WEEKS.slice(0, 3).map(
				(stamp) => `database/p1/backup-${stamp}.tar.gz.age`,
			),
		]);
		// A right value: no output line, the retention applied.
		const right = command("3", WEEKS[3]);
		assert.equal(right.status, 0, right.said);
		assert.equal(right.output, "");
		assert.doesNotMatch(right.said, /::error::/);
		assert.deepEqual(filesOf(remote), [
			MARKER,
			...WEEKS.slice(1, 4).map(
				(stamp) => `database/p1/backup-${stamp}.tar.gz.age`,
			),
		]);
		for (const run of [wrong, right]) {
			assert.ok(!`${run.said}${run.output}${run.summary}`.includes("TESTONLY"));
		}
	});
});

test("a push that raced this one is not overwritten: the lease refuses, on a later run and on a first run (state transitions)", () => {
	// A later run: the branch moved between this run's fetch and its push.
	withRemote((dir, remote) => {
		store(dir, remote, WEEKS[0], 64);
		let theirs;
		const message = refusal(() =>
			store(dir, remote, WEEKS[2], 64, {
				git: (args, options) => {
					if (args[0] === "push") {
						theirs = seedBranch(remote, dir, {
							[MARKER]: "p1\n",
							[`database/p1/backup-${WEEKS[1]}.tar.gz.age`]: ageBytes(64, 9),
						});
					}
					return realGit(args, options);
				},
			}),
		);
		assert.match(message ?? "", /^git push failed \(exit 1\): .*stale info/);
		assert.match(
			message ?? "",
			/The branch changed while this run worked \(another run pushed first\); nothing was overwritten\.$/,
		);
		assert.ok(
			!(message ?? "").includes("remote.git"),
			"the remote is not named",
		);
		assert.equal(tipOf(remote), theirs, "the other run's push stands");
		assert.deepEqual(filesOf(remote), [
			MARKER,
			`database/p1/backup-${WEEKS[1]}.tar.gz.age`,
		]);
	});
	// A first run: there was no branch when this run looked, and there is one when it pushes.
	withRemote((dir, remote) => {
		let theirs;
		const message = refusal(() =>
			store(dir, remote, WEEKS[2], 64, {
				git: (args, options) => {
					if (args[0] === "push") {
						theirs = seedBranch(remote, dir, {
							[MARKER]: "p1\n",
							[`database/p1/backup-${WEEKS[1]}.tar.gz.age`]: ageBytes(64, 9),
						});
					}
					return realGit(args, options);
				},
			}),
		);
		assert.match(message ?? "", /^git push failed/);
		assert.match(message ?? "", /nothing was overwritten\.$/);
		assert.equal(tipOf(remote), theirs);
	});
});

test("a lost race as the server words it (decision table of git's reasons): every wording of a lease that did not hold gets the sentence, any other refusal does not", () => {
	const lost = [
		"error: cannot lock ref 'refs/heads/backups': is at 1111111111111111111111111111111111111111 but expected 2222222222222222222222222222222222222222\n ! [remote rejected] next -> backups (failed to update ref)\n",
		" ! [remote rejected] next -> backups (cannot lock ref 'refs/heads/backups': reference already exists)\n",
		" ! [remote rejected] next -> backups (failed to update ref)\n",
		"error: remote said: is at 1111 but expected 2222\n",
		" ! [rejected] next -> backups (stale info)\n",
		" ! [rejected] next -> backups (fetch first)\n",
		" ! [rejected] next -> backups (non-fast-forward)\n",
	];
	for (const stderr of lost) {
		const { error } = pushWith(
			{ "ls-remote": 0, push: { status: 1, stderr } },
			earlierBackup,
		);
		assert.match(error?.message ?? "", /^git push failed \(exit 1\): /, stderr);
		assert.match(
			error?.message ?? "",
			/ The branch changed while this run worked \(another run pushed first\); nothing was overwritten\.$/,
			stderr,
		);
	}
	const other = [
		" ! [remote rejected] next -> backups (pre-receive hook declined)\n",
		"remote: Permission to example-org/db-backups.git denied to example-bot.\n",
		"fatal: the remote end hung up unexpectedly\n",
		"",
	];
	for (const stderr of other) {
		const { error } = pushWith(
			{ "ls-remote": 0, push: { status: 1, stderr } },
			earlierBackup,
		);
		assert.match(error?.message ?? "", /^git push failed \(exit 1\)/, stderr);
		assert.doesNotMatch(
			error?.message ?? "",
			/nothing was overwritten/,
			stderr,
		);
	}
});

test("a push the repository refuses says git's reason, without naming the repository (error guessing)", () => {
	withRemote((dir, remote) => {
		store(dir, remote, WEEKS[0], 64);
		const tip = tipOf(remote);
		const hook = join(remote, "hooks", "pre-receive");
		mkdirSync(dirname(hook), { recursive: true });
		writeFileSync(
			hook,
			'#!/bin/sh\necho "error: GH013: Repository rule violations found for refs/heads/backups." >&2\nexit 1\n',
		);
		chmodSync(hook, 0o755);
		const message = refusal(() => store(dir, remote, WEEKS[1], 64)) ?? "";
		assert.match(message, /^git push failed \(exit 1\): /);
		assert.match(message, /GH013: Repository rule violations found/);
		assert.match(message, /pre-receive hook declined/);
		assert.doesNotMatch(message, /nothing was overwritten/);
		assert.ok(!message.includes("remote.git"), message);
		assert.ok(!message.includes(TOKEN));
		assert.equal(tipOf(remote), tip);
	});
});

test("an unreachable remote with real git pushes nothing, says why and leaves no work folder (error guessing)", () => {
	const dir = mkdtempSync(join(tmpdir(), "backup-unreachable-"));
	try {
		const file = ageFile(dir, "20261220T050000Z", 64);
		const message = refusal(() =>
			pushBackup({
				file,
				repo: REPO,
				token: TOKEN,
				keep: 2,
				system: "p1",
				remoteUrl: join(dir, "missing.git"),
				workDir: join(dir, "work"),
			}),
		);
		assert.match(
			message ?? "",
			/^git ls-remote failed \(exit 128\): fatal: .*does not appear to be a git repository.*; nothing was pushed$/,
		);
		assert.ok(!(message ?? "").includes("missing.git"), message);
		assert.ok(!readdirSync(dir).includes("work"));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a file not named as a backup is refused before any git call (negative case)", () => {
	let called = false;
	assert.throws(
		() =>
			pushBackup({
				file: "dump.sql",
				repo: REPO,
				token: TOKEN,
				keep: 1,
				system: "p1",
				git: () => {
					called = true;
					return { status: 0, stdout: "", stderr: "" };
				},
				workDir: join(tmpdir(), "never-made"),
			}),
		/backup-<UTC stamp>/,
	);
	assert.equal(called, false);
});

/**
 * The environment of a command that must not reach anything: no git is found (the PATH is an empty folder), and
 * should one be found all the same it can neither connect (a proxy on a closed local port), nor read the machine's
 * configuration or credential helper, nor ask. A guard that is broken then shows as a failed test, never as a
 * request to GitHub.
 */
function offlineEnv(dir, extra = {}) {
	const empty = join(dir, "no-commands");
	mkdirSync(empty, { recursive: true });
	const gitConfig = join(dir, "empty-gitconfig");
	writeFileSync(gitConfig, "");
	const env = { ...process.env };
	for (const name of Object.keys(env)) {
		if (/^(path|https?_proxy|all_proxy|no_proxy)$/i.test(name))
			delete env[name];
	}
	return {
		...env,
		PATH: empty,
		HTTPS_PROXY: "http://127.0.0.1:9",
		HTTP_PROXY: "http://127.0.0.1:9",
		ALL_PROXY: "http://127.0.0.1:9",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: gitConfig,
		GCM_INTERACTIVE: "never",
		GIT_TERMINAL_PROMPT: "0",
		GIT_ASKPASS: "",
		GITHUB_OUTPUT: "",
		GITHUB_STEP_SUMMARY: "",
		BACKUP_KEEP: "",
		...extra,
	};
}

test("the command refuses a bad call before it reaches the network, and never prints the token (negative cases)", () => {
	const dir = mkdtempSync(join(tmpdir(), "backup-cli-"));
	try {
		const good = ageFile(dir, "20261220T050000Z", 64);
		const plain = join(dir, "plain", "backup-20261220T050000Z.tar.gz.age");
		mkdirSync(dirname(plain));
		writeFileSync(plain, "-- PostgreSQL database dump\n");
		const base = {
			BACKUP_REPO: REPO,
			BACKUP_REPO_TOKEN: TOKEN,
			GITHUB_REPOSITORY: "example-org/app",
		};
		const cases = [
			[["push", good], base, /--system must be a system id/],
			[["push", good, "--system", "p0"], base, /--system must be a system id/],
			[
				["push", plain, "--system", "p1"],
				base,
				/does not start with the age header/,
			],
			[
				[
					"push",
					join(dir, "backup-20261221T050000Z.tar.gz.age"),
					"--system",
					"p1",
				],
				base,
				/the backup file was not found/,
			],
			[
				["push", good, "--system", "p1"],
				{ ...base, GITHUB_REPOSITORY: REPO },
				/must not be the repository holding the code/,
			],
			[
				["push", good, "--system", "p1"],
				{ ...base, BACKUP_REPO: "" },
				/owner\/name/,
			],
			[["push"], base, /usage: backup-repo\.mjs/],
			[["store", good], base, /usage: backup-repo\.mjs/],
		];
		for (const [args, env, problem] of cases) {
			const result = spawnSync(process.execPath, [SCRIPT, ...args], {
				encoding: "utf8",
				env: offlineEnv(dir, env),
				timeout: 30_000,
			});
			const label = args.join(" ");
			assert.equal(result.status, 1, label);
			assert.match(result.stderr, problem, label);
			assert.doesNotMatch(
				result.stderr,
				/git \w[\w-]* failed/,
				`${label}: git was reached`,
			);
			assert.ok(
				!`${result.stdout}${result.stderr}`.includes("TESTONLY"),
				label,
			);
		}
		// The control: a call with nothing wrong goes on to git, which this environment does not have. So the cases
		// above were stopped by their guard, and not by the missing git.
		const reached = spawnSync(
			process.execPath,
			[SCRIPT, "push", good, "--system", "p1"],
			{ encoding: "utf8", env: offlineEnv(dir, base), timeout: 30_000 },
		);
		assert.equal(reached.status, 1);
		assert.match(reached.stderr, /^backup-repo: git init failed \(exit -1\)$/m);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// ---- the workflow ---------------------------------------------------------------------------------------------------

const workflow = readWorkflow("backup.yml");
const dumpSteps = stepsOf(workflow, "dump");
const stepNamed = (name) => {
	const step = dumpSteps.find((candidate) => candidate.name === name);
	assert.ok(step, `backup.yml has the step "${name}"`);
	return step;
};

test("backup.yml dumps by the database URL, checks the target, encrypts and pushes with step-level secrets (decision table of where each secret may be read)", () => {
	assert.match(workflow, /supabase db dump --remote="\$SUPABASE_DB_URL"/);
	assert.doesNotMatch(workflow, /supabase link/);
	assert.doesNotMatch(workflow, /BACKUP_S3_|aws s3/);
	assert.match(workflow, /node scripts\/backup-repo\.mjs check-target/);
	assert.match(workflow, /age -R recipient\.txt/);
	assert.ok(
		workflow.indexOf("check-target") < workflow.indexOf("db dump"),
		"the target is checked before anything is dumped",
	);
	assert.match(workflow, /BACKUP_KEEP: \$\{\{ vars\.BACKUP_KEEP \}\}/);
	assert.match(workflow, /permissions:\n\s+contents: read/);
	const push = stepNamed("Push to the backup repository");
	assert.match(
		push.run,
		/^node scripts\/backup-repo\.mjs push "\$BACKUP_FILE" --system "\$SYSTEM"$/m,
	);
	// The last step reads the push step's output by this id.
	assert.equal(push.id, "push");
	assert.deepEqual(push.env, {
		BACKUP_REPO: expression("secrets.BACKUP_REPO"),
		BACKUP_REPO_TOKEN: expression("secrets.BACKUP_REPO_TOKEN"),
		BACKUP_KEEP: expression("vars.BACKUP_KEEP"),
		BACKUP_FILE: expression("steps.dump.outputs.file"),
		BACKUP_ALLOW_SMALLER: expression("inputs.allow_smaller"),
		BACKUP_ALLOW_PRUNE: expression("inputs.allow_prune"),
		SYSTEM: expression("matrix.id"),
	});
});

test("the two switches that loosen a guard are dispatch inputs that default to off, so a scheduled run never has them (equivalence partitions: a schedule, a dispatch)", () => {
	for (const input of ["allow_smaller", "allow_prune"]) {
		assert.match(
			workflow,
			new RegExp(
				`\\n      ${input}:\\n        description: [^\\n]+\\n        required: false\\n        type: boolean\\n        default: false\\n`,
			),
			input,
		);
	}
	// On a schedule `inputs.*` is empty, and the script takes only the word "true" as yes.
	const source = readFileSync(SCRIPT, "utf8");
	assert.match(source, /allowSmaller: env\.BACKUP_ALLOW_SMALLER === "true"/);
	assert.match(source, /allowPrune: env\.BACKUP_ALLOW_PRUNE === "true"/);
});

/** "30s", "5m": seconds. */
function secondsOf(limit) {
	const [, amount, unit] = /^(\d+)([sm])$/.exec(limit);
	return Number(amount) * (unit === "m" ? 60 : 1);
}

test("the time limits add up to less than the job's (boundary values): whatever hangs, the step ends by itself and the other steps keep 10 minutes", () => {
	const job = workflow.slice(workflow.indexOf("\n  dump:\n"));
	const jobSeconds = Number(/\n {4}timeout-minutes: (\d+)\n/.exec(job)[1]) * 60;
	const run = stepNamed("Dump and encrypt").run;
	const dumpLimit =
		/^dump\(\) \{ local limit="\$1"; shift; timeout --kill-after=(\d+[sm]) "\$limit" /m.exec(
			run,
		);
	const snapshotLimit =
		/^snapshot\(\) \{ timeout --kill-after=(\d+[sm]) (\d+[sm]) /m.exec(run);
	assert.notEqual(dumpLimit, null);
	assert.notEqual(snapshotLimit, null);
	// Every call of the two functions inside the loop, with the limit it is given.
	const loop = run.slice(
		run.indexOf("while true; do"),
		run.indexOf("\ndone\n"),
	);
	const dumps = [...loop.matchAll(/^\s+dump (\d+[sm]) /gm)].map(
		(match) => match[1],
	);
	const snapshots = loop.match(/^\s+snapshot --out /gm) ?? [];
	assert.deepEqual(dumps, ["5m", "5m", "5m", "1m", "1m", "1m"]);
	assert.equal(snapshots.length, 2);
	// No call that waits for the database is outside the two functions.
	assert.equal(run.match(/supabase db dump/g)?.length, 1);
	assert.equal(run.match(/fnb\.mjs system snapshot/g)?.length, 1);
	const round =
		dumps.reduce(
			(sum, limit) => sum + secondsOf(limit) + secondsOf(dumpLimit[1]),
			0,
		) +
		snapshots.length *
			(secondsOf(snapshotLimit[2]) + secondsOf(snapshotLimit[1]));
	assert.equal(round, 23 * 60 + 20, "one round of dumps, every call hanging");
	// A new round starts only while the step is younger than this many seconds, so the last round starts by then.
	const window = Number(/\[ "\$SECONDS" -ge (\d+) \]; then/.exec(run)[1]);
	assert.equal(window, 300);
	assert.match(run, new RegExp(`a new try starts only within ${window} s\\)`));
	const worst = window + round;
	assert.equal(worst, 28 * 60 + 20);
	assert.ok(
		worst + 10 * 60 <= jobSeconds,
		`the step's worst case (${worst} s) leaves the other steps 10 minutes of the job's ${jobSeconds} s`,
	);
	// The comments say the same numbers.
	assert.match(job, /add up to 28 minutes 20 seconds at most/);
	assert.match(
		run,
		/23 minutes 20 seconds with the time `timeout` gives a process to\n# end/,
	);
	assert.match(run, /28 minutes 20 seconds at most/);
});

test("the dump job is bounded and quiet (decision table of its settings): a job limit, a limit on every dump and snapshot, no stored checkout token, no CLI calls home, TLS", () => {
	const job = workflow.slice(workflow.indexOf("\n  dump:\n"));
	assert.match(job, /\n {4}timeout-minutes: 40\n/);
	assert.match(
		job,
		/\n {4}env:\n(?:\s+#[^\n]*\n)*\s+SUPABASE_NO_UPDATE_NOTIFIER: "1"\n\s+SUPABASE_TELEMETRY_DISABLED: "1"\n\s+DO_NOT_TRACK: "1"\n {4}steps:/,
	);
	// Every checkout of the workflow leaves no token in .git/config for a later step to read.
	const checkouts = workflow.match(/uses: actions\/checkout@v\d+/g) ?? [];
	const withoutToken = workflow.match(
		/uses: actions\/checkout@v\d+\n(?:\s+if: [^\n]+\n)?\s+with:\n\s+persist-credentials: false/g,
	);
	assert.equal(checkouts.length, 2);
	assert.equal(withoutToken?.length, checkouts.length);
	const dump = stepNamed("Dump and encrypt");
	assert.equal(dump.env.PGSSLMODE, "require");
	// The CLI is called for a dump in one place only, under `timeout`.
	assert.equal(dump.run.match(/supabase db dump/g)?.length, 1);
	assert.match(
		dump.run,
		/^dump\(\) \{ local limit="\$1"; shift; timeout --kill-after=30s "\$limit" pnpm exec supabase db dump --remote="\$SUPABASE_DB_URL" "\$@"; \}$/m,
	);
	// The snapshot waits for the database too, and has its limit as well.
	assert.match(
		dump.run,
		/^snapshot\(\) \{ timeout --kill-after=10s 1m node apps\/jobs\/bin\/fnb\.mjs system snapshot --system "\$SYSTEM" "\$@"; \}$/m,
	);
	// An archive is packed only after the manifest step wrote its file and removed the two snapshots.
	const guard = dump.run.indexOf(
		"if [ ! -s dump/manifest.json ] || [ -e dump/before.json ] || [ -e dump/after.json ]; then",
	);
	assert.ok(guard > dump.run.indexOf("backup-manifest.mjs write"));
	assert.ok(guard < dump.run.indexOf("tar -czf"));
	// The trap is set before the first file is written.
	const lines = dump.run.split("\n");
	const trap = lines.findIndex((line) => line.startsWith("trap "));
	assert.equal(
		lines[trap],
		"trap 'rm -rf dump backup-*.tar.gz recipient.txt' EXIT",
	);
	assert.deepEqual(lines.slice(0, 2), ["set -euo pipefail", "umask 077"]);
	assert.ok(
		trap < lines.findIndex((line) => /mkdir|snapshot --out|dump -f/.test(line)),
	);
	const tools = stepNamed("Install age and record the tools");
	assert.match(
		tools.run,
		/age \$\(age --version\).*>> "\$GITHUB_STEP_SUMMARY"/,
	);
});

test("the leg's system check needs a system id, and runs before the dump (decision table of the steps' order)", () => {
	const names = dumpSteps.map((step) => step.name ?? step.uses ?? step.run);
	const check = dumpSteps.find((step) =>
		/system capabilities/.test(step.run ?? ""),
	);
	assert.equal(
		check.run,
		'node apps/jobs/bin/fnb.mjs system capabilities --system "$SYSTEM" --require-id',
	);
	const order = [
		"Check cloud configuration",
		check.name,
		"Check the backup repository",
		"Dump and encrypt",
		"Push to the backup repository",
		"Fail when the stored backup is not whole",
	];
	assert.deepEqual(
		names.filter((name) => order.includes(name)),
		order,
	);
	// A leg that is not configured does nothing after its first step.
	for (const step of dumpSteps.slice(1)) {
		assert.match(
			step.if ?? "",
			/^steps\.config\.outputs\.configured == 'true'/,
			step.name ?? step.uses ?? step.run,
		);
	}
	const last = stepNamed("Fail when the stored backup is not whole");
	assert.equal(
		last.if,
		"steps.config.outputs.configured == 'true' && (steps.dump.outputs.missing != '' || steps.dump.outputs.incomplete != '' || steps.push.outputs.keep_problem != '')",
	);
	assert.deepEqual(last.env, {
		MISSING: expression("steps.dump.outputs.missing"),
		INCOMPLETE: expression("steps.dump.outputs.incomplete"),
		KEEP_PROBLEM: expression("steps.push.outputs.keep_problem"),
	});
	// It is the last step: nothing runs after the leg was made red.
	assert.equal(dumpSteps.at(-1), last);
});

test("Fail when the stored backup is not whole (decision table of its three reasons): each one is named, and the step always ends red", {
	skip: !bashAvailable,
}, () => {
	const step = stepNamed("Fail when the stored backup is not whole");
	const said = {
		MISSING:
			/^::error::The backup was stored, but without: cron-jobs\.sql \(docs\/operations\.md 4\.10 says what each piece is for\)\.$/m,
		INCOMPLETE:
			/^::error::The backup was stored, but its data dump lacks the rows of 1 table\(s\): auth\.users\. It restores without them: do not rely on it \(docs\/operations\.md 4\.10\)\.$/m,
		KEEP_PROBLEM:
			/^::error::The backup was stored and no older one was removed: BACKUP_KEEP must be a whole number of 1 to 52\. Correct the repository variable BACKUP_KEEP\.$/m,
	};
	const values = {
		MISSING: "cron-jobs.sql",
		INCOMPLETE: "1 table(s): auth.users",
		KEEP_PROBLEM: "BACKUP_KEEP must be a whole number of 1 to 52",
	};
	const names = Object.keys(values);
	// Every combination of the three but "none" (the step's condition does not start it then).
	for (let mask = 1; mask < 8; mask += 1) {
		const set = names.filter(
			(_, index) => Math.floor(mask / 2 ** index) % 2 === 1,
		);
		const env = Object.fromEntries(
			names.map((name) => [name, set.includes(name) ? values[name] : ""]),
		);
		const result = runStep(step.run, env, {}, { strict: true });
		assert.equal(result.status, 1, set.join(" "));
		for (const name of names) {
			if (set.includes(name))
				assert.match(result.stdout, said[name], set.join(" "));
			else assert.doesNotMatch(result.stdout, said[name], set.join(" "));
		}
		assert.equal(result.stdout.trim().split("\n").length, set.length);
	}
});

const SECRET_OF = {
	DB_URL: "SUPABASE_DB_URL",
	RECIPIENT: "BACKUP_AGE_RECIPIENT",
	REPO: "BACKUP_REPO",
	TOKEN: "BACKUP_REPO_TOKEN",
};

test("Check cloud configuration (decision table of the four secrets): all set runs, none set skips, anything between fails and names what is missing", {
	skip: !bashAvailable,
}, () => {
	const step = stepNamed("Check cloud configuration");
	assert.deepEqual(
		step.env,
		Object.fromEntries(
			Object.entries(SECRET_OF).map(([name, secret]) => [
				name,
				expression(`secrets.${secret}`),
			]),
		),
	);
	const names = Object.keys(SECRET_OF);
	for (let mask = 0; mask < 16; mask += 1) {
		const set = names.filter((_, index) => (mask & (1 << index)) !== 0);
		const label = `set: ${set.join(", ") || "none"}`;
		const environment = Object.fromEntries(
			names.map((name) => [
				name,
				set.includes(name) ? `value-TESTONLY-${name.toLowerCase()}` : "",
			]),
		);
		const result = runStep(step.run, environment, {}, { strict: true });
		const said = `${result.stdout}${result.stderr}${result.summary}${result.output}`;
		assert.ok(!said.includes("TESTONLY"), `${label}: no value is printed`);
		if (set.length === 4) {
			assert.equal(result.status, 0, label);
			assert.equal(result.output, "configured=true\n", label);
			assert.equal(result.stdout, "", label);
		} else if (set.length === 0) {
			assert.equal(result.status, 0, label);
			assert.equal(result.output, "configured=false\n", label);
			assert.match(
				result.summary,
				/Backups are not configured for this system/,
			);
			assert.doesNotMatch(result.stdout, /::error::/, label);
		} else {
			const missing = names
				.filter((name) => !set.includes(name))
				.map((name) => SECRET_OF[name])
				.join(" ");
			assert.equal(result.status, 1, label);
			assert.equal(
				result.stdout,
				`::error::Backups are partly configured: ${missing} missing. Nothing was backed up.\n`,
				label,
			);
			assert.equal(result.output, "", `${label}: no later step runs`);
			assert.match(result.summary, /partly configured/, label);
		}
	}
});

const DB_URL =
	"postgresql://example-user:TESTONLY-db-password@example.com:5432/postgres";
const RECIPIENT =
	"age1testonlyrecipient0000000000000000000000000000000000000000";

/** A data dump with `count` tables of the public schema and one of auth. */
function dataDump(count) {
	const blocks = Array.from(
		{ length: count },
		(_, index) =>
			`COPY "public"."t${String(index).padStart(3, "0")}" ("id") FROM stdin;\n${index}\n\\.\n`,
	);
	return `${blocks.join("\n")}\nCOPY "auth"."users" ("id") FROM stdin;\n\\.\n`;
}

// The commands the step calls, replaced: each logs its call, none reaches a database.
const DUMP_FAKES = {
	// `timeout --kill-after=30s 5m <command>`: logs its limits, then runs the command, or ends it as a hang would
	// when the command names one of the words of $HANG_ON.
	timeout: [
		'echo "timeout $1 $2" >> "$CALLS"',
		"shift 2",
		"for word in $HANG_ON; do",
		'  case " $* " in *" $word "*) exit 124 ;; esac',
		"done",
		'exec "$@"',
	].join("\n"),
	pnpm: [
		'if [ "$*" = "exec supabase --version" ]; then echo "3.0.0"; exit 0; fi',
		'case " $* " in *" --remote=$SUPABASE_DB_URL "*) ;; *) echo "pnpm: called without the database URL" >&2; exit 9 ;; esac',
		'out=""',
		'previous=""',
		'for argument in "$@"; do',
		'  if [ "$previous" = "-f" ]; then out="$argument"; fi',
		'  previous="$argument"',
		"done",
		'shown=""',
		'for argument in "$@"; do',
		'  case "$argument" in --remote=*) shown="$shown --remote=URL" ;; *) shown="$shown $argument" ;; esac',
		"done",
		'echo "pnpm$shown" >> "$CALLS"',
		'name="$(basename "$out")"',
		'case " $FAIL_DUMPS " in *" $name "*) echo "pg_dump: error: connection to server failed" >&2; exit 1 ;; esac',
		// A dump that wrote a file before it failed: a readable one, so only the exit code tells.
		'case " $WRITE_THEN_FAIL " in *" $name "*)',
		'  if [ "$name" = "data.sql" ]; then cat "$DATA_SQL" > "$out"; else echo "-- the first half of $name" > "$out"; fi',
		'  echo "pg_dump: error: connection to server was lost" >&2; exit 1 ;;',
		"esac",
		'if [ "$name" = "data.sql" ]; then cat "$DATA_SQL" > "$out"; else echo "-- $name" > "$out"; fi',
	].join("\n"),
	age: [
		'if [ "$1" = "--version" ]; then echo "v1.2.1"; exit 0; fi',
		'echo "age $*" >> "$CALLS"',
		'ls > "$SIDE/beside"',
		'if [ -n "$AGE_FAILS" ]; then echo "age: error: malformed recipient" >&2; exit 1; fi',
		'cp recipient.txt "$SIDE/recipient"',
		'tar -tzf "$5" > "$SIDE/members"',
		'tar -xzOf "$5" manifest.json > "$SIDE/manifest.json"',
		"printf 'age-encryption.org/v1\\n' > \"$4\"",
		'cat "$5" >> "$4"',
	].join("\n"),
	// `node apps/jobs/bin/fnb.mjs system snapshot …` answers from $VERSIONS (the nth snapshot takes the nth word, the
	// last one repeats; "refuse" fails as a wrong system does); the manifest script is the real one.
	node: [
		'case "$1" in',
		"  apps/jobs/bin/fnb.mjs)",
		"    shift",
		'    echo "fnb $*" >> "$CALLS"',
		'    out=""; cron=""; system=""',
		'    while [ "$#" -gt 0 ]; do',
		'      case "$1" in',
		'        --out) out="$2"; shift ;;',
		'        --cron-jobs) cron="$2"; shift ;;',
		'        --system) system="$2"; shift ;;',
		"      esac",
		"      shift",
		"    done",
		'    echo x >> "$SIDE/snapshots"',
		'    taken=$(( $(wc -l < "$SIDE/snapshots") ))',
		"    version=''",
		"    at=0",
		"    for word in $VERSIONS; do",
		"      at=$((at + 1))",
		'      if [ "$at" -le "$taken" ]; then version="$word"; fi',
		"    done",
		'    if [ "$version" = "refuse" ]; then',
		'      echo "error: this database is system p9, not $system; nothing was written" >&2',
		"      exit 1",
		"    fi",
		'    printf \'{"system_id":"%s","schema_version":"%s","server_version":"17.6","taken_at":"2026-12-07T19:23:00.000Z","counts":%s,"uncounted":[],"storage_policies":6,"cron_jobs":7}\\n\' "$system" "$version" "$COUNTS" > "$out"',
		'    if [ -n "$cron" ] && [ -z "$NO_CRON" ]; then echo "-- cron jobs" > "$cron"; fi',
		"    exit 0 ;;",
		"  scripts/backup-manifest.mjs)",
		"    shift",
		// A manifest step that does nothing and answers 0, as the script once did when started through a link.
		'    if [ -n "$MANIFEST_SILENT" ] && [ "$1" = "write" ]; then exit 0; fi',
		'    exec "$REAL_NODE" "$MANIFEST_SCRIPT" "$@" ;;',
		'  *) exec "$REAL_NODE" "$@" ;;',
		"esac",
	].join("\n"),
};

/** Runs backup.yml's "Dump and encrypt" for real under bash with the fakes; `setup` overrides the environment. */
function runDump(setup = {}) {
	const side = mkdtempSync(join(tmpdir(), "backup-dump-"));
	try {
		const data = join(side, "data-source.sql");
		writeFileSync(
			data,
			setup.data ?? dataDump(setup.tables ?? MIN_PUBLIC_TABLES),
		);
		const result = runStep(
			`${setup.prefix ?? ""}${stepNamed("Dump and encrypt").run}`,
			{
				SUPABASE_DB_URL: DB_URL,
				BACKUP_AGE_RECIPIENT: RECIPIENT,
				SYSTEM: "p1",
				PGSSLMODE: "require",
				SIDE: side,
				DATA_SQL: data,
				REAL_NODE: process.execPath,
				MANIFEST_SCRIPT,
				VERSIONS: "20261207100000",
				FAIL_DUMPS: "",
				WRITE_THEN_FAIL: "",
				HANG_ON: "",
				AGE_FAILS: "",
				NO_CRON: "",
				MANIFEST_SILENT: "",
				COUNTS: '{"public.t000":1}',
				...setup.env,
			},
			DUMP_FAKES,
			{ strict: true, inspect: (cwd) => readdirSync(cwd).sort() },
		);
		const read = (name) =>
			existsSync(join(side, name))
				? readFileSync(join(side, name), "utf8")
				: null;
		return {
			...result,
			said: `${result.stdout}${result.stderr}${result.summary}${result.output}`,
			left: result.inspected,
			members: read("members")?.trim().split("\n").sort() ?? null,
			manifest: read("manifest.json"),
			recipient: read("recipient"),
			beside: read("beside")?.trim().split("\n").sort() ?? null,
		};
	} finally {
		rmSync(side, { recursive: true, force: true });
	}
}

const ALL_MEMBERS = [
	"cron-jobs.sql",
	"data.sql",
	"manifest.json",
	"migrations.sql",
	"platform-schema.sql",
	"roles.sql",
	"schema.sql",
	"storage-schema.sql",
];

test("Dump and encrypt, a good run (equivalence partition: everything answers): every piece and the manifest are packed, only the encrypted file is left, the URL and the public key are never printed (security)", {
	skip: !bashAvailable,
}, () => {
	const run = runDump();
	assert.equal(run.status, 0, run.stderr);
	assert.deepEqual(run.members, ALL_MEMBERS);
	const [file] = run.left;
	assert.match(file, /^backup-\d{8}T\d{6}Z\.tar\.gz\.age$/);
	assert.deepEqual(run.left, [file], "no plain file is left beside it");
	assert.match(
		run.output,
		new RegExp(`^missing=\\nincomplete=\\nfile=${file}\\n$`),
	);
	// The summary says which key opens the backup, as a fingerprint: an age file does not say, and a wrong
	// recipient would otherwise stay green until somebody drills.
	assert.match(
		run.summary,
		new RegExp(
			`^Backup \\d{8}T\\d{6}Z of system p1: \\d+ bytes encrypted to 1 public key\\(s\\), fingerprint: ${recipientFingerprint(RECIPIENT)}\\n$`,
		),
	);
	assert.deepEqual(JSON.parse(run.manifest).recipients, {
		count: 1,
		fingerprints: [recipientFingerprint(RECIPIENT)],
	});
	assert.equal(run.recipient, `${RECIPIENT}\n`);
	const manifest = JSON.parse(run.manifest);
	assert.equal(manifest.system_id, "p1");
	assert.equal(manifest.schema_version, "20261207100000");
	assert.equal(file, `backup-${manifest.stamp}.tar.gz.age`);
	assert.deepEqual(manifest.tools, {
		supabase_cli: "3.0.0",
		age: "v1.2.1",
		node: process.version,
	});
	assert.deepEqual(manifest.copy_blocks, {
		public: MIN_PUBLIC_TABLES,
		auth: 1,
	});
	assert.deepEqual(manifest.missing, []);
	// The calls, in order: a snapshot, the three core dumps, the three extra ones, a snapshot with the cron jobs,
	// each under its own limit.
	assert.deepEqual(run.calls.trim().split("\n"), [
		"timeout --kill-after=10s 1m",
		"fnb system snapshot --system p1 --out dump/before.json",
		...[
			["5m", "-f dump/schema.sql"],
			["5m", "--data-only --use-copy -f dump/data.sql"],
			["5m", "--role-only -f dump/roles.sql"],
			[
				"1m",
				"--data-only --use-copy --schema supabase_migrations -f dump/migrations.sql",
			],
			["1m", "--schema storage -f dump/storage-schema.sql"],
			[
				"1m",
				"--schema auth,supabase_functions,supabase_migrations -f dump/platform-schema.sql",
			],
		].flatMap(([limit, flags]) => [
			`timeout --kill-after=30s ${limit}`,
			`pnpm exec supabase db dump --remote=URL ${flags}`,
		]),
		"timeout --kill-after=10s 1m",
		"fnb system snapshot --system p1 --out dump/after.json --cron-jobs dump/cron-jobs.sql",
		`age -R recipient.txt -o ${file} ${file.replace(/\.age$/, "")}`,
	]);
	assert.ok(!run.said.includes("TESTONLY"), "neither the URL nor its password");
	assert.ok(!run.said.includes(RECIPIENT));
});

test("Dump and encrypt, its ways out (decision table): a failure leaves no plain file and no file= for the push", {
	skip: !bashAvailable,
}, () => {
	// setup → exit status, what is said
	const failures = [
		[
			"the schema dump fails",
			{ FAIL_DUMPS: "schema.sql" },
			1,
			/pg_dump: error/,
		],
		["the data dump fails", { FAIL_DUMPS: "data.sql" }, 1, /pg_dump: error/],
		["the roles dump fails", { FAIL_DUMPS: "roles.sql" }, 1, /pg_dump: error/],
		["a dump hangs past its limit", { HANG_ON: "dump/data.sql" }, 124, /^$/],
		// A core dump that wrote a file and then failed: the file reads well, so only the exit code stops the step.
		[
			"the schema dump fails after writing half a file",
			{ WRITE_THEN_FAIL: "schema.sql" },
			1,
			/connection to server was lost/,
		],
		[
			"the data dump fails after writing its file",
			{ WRITE_THEN_FAIL: "data.sql" },
			1,
			/connection to server was lost/,
		],
		[
			"the roles dump fails after writing half a file",
			{ WRITE_THEN_FAIL: "roles.sql" },
			1,
			/connection to server was lost/,
		],
		// The snapshots wait for the database too: one that hangs ends the step at its own limit.
		["the first snapshot hangs", { HANG_ON: "dump/before.json" }, 124, /^$/],
		["the second snapshot hangs", { HANG_ON: "dump/after.json" }, 124, /^$/],
		["age refuses the recipient", { AGE_FAILS: "1" }, 1, /malformed recipient/],
		[
			"the first snapshot refuses the database",
			{ VERSIONS: "refuse" },
			1,
			/is system p9, not p1/,
		],
		[
			"the second snapshot refuses the database",
			{ VERSIONS: "20261207100000 refuse" },
			1,
			/is system p9, not p1/,
		],
	];
	for (const [label, env, status, said] of failures) {
		const run = runDump({ env });
		assert.equal(run.status, status, `${label}: ${run.stderr}`);
		assert.match(run.stderr, said, label);
		assert.deepEqual(
			run.left,
			[],
			`${label}: the trap removed every plain file`,
		);
		assert.doesNotMatch(run.output, /file=/, label);
		assert.ok(!run.said.includes("TESTONLY"), label);
	}
	// While age ran, the plain archive and the recipient lay beside it: the trap is what removes them.
	const refused = runDump({ env: { AGE_FAILS: "1" } });
	assert.match(refused.calls, /\nage -R recipient\.txt -o backup-/);
	assert.equal(refused.beside.length, 3);
	assert.deepEqual(refused.beside.slice(1), ["dump", "recipient.txt"]);
	assert.match(refused.beside[0], /^backup-\d{8}T\d{6}Z\.tar\.gz$/);
});

test("Dump and encrypt, a manifest step that does nothing (error guessing): no archive is packed without the manifest, or with the two snapshots", {
	skip: !bashAvailable,
}, () => {
	const run = runDump({ env: { MANIFEST_SILENT: "1" } });
	assert.equal(run.status, 1, run.stderr);
	assert.match(
		run.stdout,
		/^::error::The manifest was not written, so the dump was not checked; nothing was stored\.$/m,
	);
	assert.deepEqual(run.left, []);
	assert.doesNotMatch(run.output, /file=/);
	assert.doesNotMatch(run.calls, /\nage -R/);
	// The same when the dump is one the manifest step would have refused: it never passes unchecked.
	const unchecked = runDump({ tables: 3, env: { MANIFEST_SILENT: "1" } });
	assert.equal(unchecked.status, 1);
	assert.doesNotMatch(unchecked.output, /file=/);
});

test("Dump and encrypt, a dump that is not whole (decision table): the backup is stored, incomplete= names the tables, and the last step makes the leg red", {
	skip: !bashAvailable,
}, () => {
	const whole = dataDump(MIN_PUBLIC_TABLES);
	const withoutLogins = whole.slice(0, whole.indexOf('COPY "auth"."users"'));
	const cases = [
		// The logins held rows when the dump ran, and the data dump has no block for them.
		[
			"no rows of the logins",
			withoutLogins,
			'{"public.t000":1,"auth.users":50,"auth.sessions":9}',
			"1 table(s): auth.users",
		],
		// A table of the application that held rows and is not in the dump: the stream ended between two blocks.
		[
			"a table of the application missing",
			whole,
			'{"public.t000":1,"public.zz_after_the_end":4,"storage.objects":300}',
			"2 table(s): public.zz_after_the_end, storage.objects",
		],
	];
	for (const [label, data, counts, incomplete] of cases) {
		const run = runDump({ data, env: { COUNTS: counts } });
		// Stored first: exit 0 and file= for the push.
		assert.equal(run.status, 0, `${label}: ${run.stderr}`);
		const lines = run.output.trim().split("\n");
		assert.equal(lines[0], "missing=", label);
		assert.equal(lines[1], `incomplete=${incomplete}`, label);
		assert.match(lines[2], /^file=backup-\d{8}T\d{6}Z\.tar\.gz\.age$/, label);
		assert.equal(run.left.length, 1, label);
		assert.deepEqual(run.members, ALL_MEMBERS, label);
		assert.match(
			run.stdout,
			/^::error::The data dump is not whole: \d table\(s\): /m,
			label,
		);
		assert.deepEqual(
			JSON.parse(run.manifest).tables_without_rows_block,
			incomplete.replace(/^\d table\(s\): /, "").split(", "),
			label,
		);
		// security: names and a count of tables, never a row count
		assert.doesNotMatch(run.said, /\b(50|300)\b/, label);
		// Then red: the condition of the last step reads this output, and the step names the tables.
		const last = runStep(
			stepNamed("Fail when the stored backup is not whole").run,
			{ MISSING: "", INCOMPLETE: incomplete, KEEP_PROBLEM: "" },
			{},
			{ strict: true },
		);
		assert.equal(last.status, 1, label);
		assert.ok(last.stdout.includes(`lacks the rows of ${incomplete}.`), label);
	}
	// The control: with the rows blocks there, nothing is called incomplete.
	const complete = runDump({
		env: { COUNTS: '{"public.t000":1,"auth.users":50}' },
	});
	assert.equal(complete.status, 0, complete.stderr);
	assert.match(complete.output, /^missing=\nincomplete=\nfile=/);
	assert.doesNotMatch(complete.stdout, /::error::/);
});

test("Dump and encrypt, a missing extra piece (decision table of the four pieces, failing or hanging): the backup is still made, and the missing piece is named for the last step", {
	skip: !bashAvailable,
}, () => {
	const cases = [
		[{ FAIL_DUMPS: "migrations.sql" }, ["migrations.sql"]],
		[{ FAIL_DUMPS: "storage-schema.sql" }, ["storage-schema.sql"]],
		[{ FAIL_DUMPS: "platform-schema.sql" }, ["platform-schema.sql"]],
		[{ NO_CRON: "1" }, ["cron-jobs.sql"]],
		// An extra dump that hangs is ended at its own minute and left out like one that fails; all three hanging
		// cost three minutes and not the backup.
		[{ HANG_ON: "dump/storage-schema.sql" }, ["storage-schema.sql"]],
		[
			{
				HANG_ON:
					"dump/migrations.sql dump/storage-schema.sql dump/platform-schema.sql",
			},
			["migrations.sql", "storage-schema.sql", "platform-schema.sql"],
		],
		[
			{
				FAIL_DUMPS: "migrations.sql storage-schema.sql platform-schema.sql",
				NO_CRON: "1",
			},
			[
				"migrations.sql",
				"storage-schema.sql",
				"platform-schema.sql",
				"cron-jobs.sql",
			],
		],
	];
	for (const [env, missing] of cases) {
		const label = missing.join(" ");
		const run = runDump({ env });
		assert.equal(run.status, 0, `${label}: ${run.stderr}`);
		assert.match(
			run.output,
			new RegExp(`^missing=${label}\\nincomplete=\\nfile=backup-`),
			label,
		);
		assert.deepEqual(
			run.members,
			ALL_MEMBERS.filter((name) => !missing.includes(name)),
			label,
		);
		assert.deepEqual(JSON.parse(run.manifest).missing, missing, label);
		assert.equal(run.left.length, 1, label);
	}
	// The last step turns that output into a red leg, after the push.
	const step = stepNamed("Fail when the stored backup is not whole");
	const result = runStep(
		step.run,
		{ MISSING: "cron-jobs.sql", INCOMPLETE: "", KEEP_PROBLEM: "" },
		{},
		{ strict: true },
	);
	assert.equal(result.status, 1);
	assert.match(
		result.stdout,
		/^::error::The backup was stored, but without: cron-jobs\.sql /,
	);
});

test("Dump and encrypt, a migration landing between the dumps (state transitions): dumped again, and refused after three tries", {
	skip: !bashAvailable,
}, () => {
	// The schema version each snapshot sees, in order: before and after of the first try, of the second, …
	const once = runDump({
		env: { VERSIONS: "20261207100000 20261208100000 20261208100000" },
	});
	assert.equal(once.status, 0, once.stderr);
	assert.match(
		once.stdout,
		/::warning::A migration landed while the dumps ran; dumping again\./,
	);
	assert.equal(JSON.parse(once.manifest).schema_version, "20261208100000");
	assert.equal(once.calls.match(/-f dump\/schema\.sql/g).length, 2);
	assert.deepEqual(once.members, ALL_MEMBERS);

	const twice = runDump({
		env: { VERSIONS: "1 2 2 3 3" },
	});
	assert.equal(twice.status, 0, twice.stderr);
	assert.equal(twice.calls.match(/-f dump\/schema\.sql/g).length, 3);

	const always = runDump({ env: { VERSIONS: "1 2 3 4 5 6" } });
	assert.equal(always.status, 1);
	assert.match(
		always.stdout,
		/::error::The dumps are not of one schema version \(attempt 3 of 3, \d+ s into the step; a new try starts only within 300 s\); nothing was stored\./,
	);
	assert.equal(always.calls.match(/-f dump\/schema\.sql/g).length, 3);
	assert.deepEqual(always.left, []);
	assert.doesNotMatch(always.output, /file=/);
	assert.doesNotMatch(always.calls, /\nage -R/);
});

test("Dump and encrypt, the window for a new try (boundary values of the step's age): a migration landing in a step older than 300 s is not dumped again, a younger step tries again", {
	skip: !bashAvailable,
}, () => {
	const landed = { VERSIONS: "20261207100000 20261208100000 20261208100000" };
	// bash counts the step's seconds in SECONDS; setting it puts the step at that age. At 300 the window is over.
	for (const age of [300, 301, 2000]) {
		const late = runDump({ prefix: `SECONDS=${age}\n`, env: landed });
		assert.equal(late.status, 1, `${age} s: ${late.stderr}`);
		assert.match(
			late.stdout,
			/::error::The dumps are not of one schema version \(attempt 1 of 3, \d+ s into the step; a new try starts only within 300 s\); nothing was stored\./,
			`${age} s`,
		);
		assert.equal(
			late.calls.match(/-f dump\/schema\.sql/g).length,
			1,
			`${age} s`,
		);
		assert.doesNotMatch(late.stdout, /dumping again/, `${age} s`);
		assert.deepEqual(late.left, [], `${age} s`);
		assert.doesNotMatch(late.output, /file=/, `${age} s`);
	}
	// Well inside the window (the round itself takes some seconds on a busy machine): dumped again and stored.
	const young = runDump({ prefix: "SECONDS=150\n", env: landed });
	assert.equal(young.status, 0, young.stderr);
	assert.equal(young.calls.match(/-f dump\/schema\.sql/g).length, 2);
	assert.equal(JSON.parse(young.manifest).schema_version, "20261208100000");
});

test("Dump and encrypt, the floor of tables (boundary values): a data dump of fewer public tables than the floor is not stored", {
	skip: !bashAvailable,
}, () => {
	const under = runDump({ tables: MIN_PUBLIC_TABLES - 1 });
	assert.equal(under.status, 1);
	assert.match(
		under.stderr,
		new RegExp(
			`carries ${MIN_PUBLIC_TABLES - 1} table\\(s\\) of the public schema, fewer than the floor of ${MIN_PUBLIC_TABLES}`,
		),
	);
	assert.deepEqual(under.left, []);
	assert.doesNotMatch(under.calls, /\nage -R/);
	const empty = runDump({ tables: 0 });
	assert.equal(empty.status, 1);
	assert.deepEqual(empty.left, []);
	const at = runDump({ tables: MIN_PUBLIC_TABLES });
	assert.equal(at.status, 0, at.stderr);
	assert.equal(at.left.length, 1);
});
