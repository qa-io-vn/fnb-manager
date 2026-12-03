#!/usr/bin/env node
// The weekly backup's last mile (#352): backup.yml dumps the cloud database, packs it and encrypts it with `age` to the
// owner's public recipient; this script checks the target and stores the encrypted file in a private repository of the
// organisation, keeping the newest BACKUP_KEEP backups. The repository holding the code stays public; only encrypted
// dumps go to the private one, and the private key never leaves the owner.
//
//   node scripts/backup-repo.mjs check-target            the target is "owner/name", not this repository, and private
//   node scripts/backup-repo.mjs push <file.tar.gz.age>  split, prune to the retention, push one orphan commit
//
// It reads BACKUP_REPO (owner/name), BACKUP_REPO_TOKEN (a fine-grained token with contents read and write on that
// repository only), BACKUP_KEEP (how many backups to keep, 1 to 52, default 8) and GITHUB_REPOSITORY. The token goes
// to git as an HTTP header through the environment (GIT_CONFIG_*), never in a URL, an argument or the output. Each
// push is one commit with no parent on the branch `backups`, so a backup past the retention leaves the repository's
// history too. A file over PART_BYTES is stored in numbered parts, since GitHub refuses files over 100 MB.

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	closeSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

export const BRANCH = "backups";
export const FOLDER = "database";
export const DEFAULT_KEEP = 8;
export const MAX_KEEP = 52;
export const PART_BYTES = 50 * 1024 * 1024;

const REPO_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const BACKUP_FILE = /^backup-(\d{8}T\d{6}Z)\.tar\.gz\.age(?:\.part-(\d{3}))?$/;

/** The UTC stamp of a backup file or part, or null for any other name. */
export function backupStampOf(name) {
	const match = BACKUP_FILE.exec(name);
	return match ? match[1] : null;
}

/** BACKUP_KEEP read strictly: empty means the default, anything but a whole number of 1 to 52 is refused. */
export function parseKeep(value) {
	if (value === undefined || value === "") return DEFAULT_KEEP;
	if (!/^\d+$/.test(value))
		throw new Error("BACKUP_KEEP must be a whole number of 1 to 52");
	const keep = Number(value);
	if (keep < 1 || keep > MAX_KEEP) {
		throw new Error("BACKUP_KEEP must be a whole number of 1 to 52");
	}
	return keep;
}

/** Which files of the folder to delete so that only the newest `keep` backups stay; other names are left alone. */
export function planRetention(names, keep) {
	const stamps = [
		...new Set(names.map(backupStampOf).filter((stamp) => stamp !== null)),
	].sort();
	const kept = new Set(stamps.slice(Math.max(0, stamps.length - keep)));
	return names
		.filter((name) => {
			const stamp = backupStampOf(name);
			return stamp !== null && !kept.has(stamp);
		})
		.sort();
}

/** The names a file of `size` bytes is stored under: itself, or numbered parts of at most `partBytes`. */
export function partNames(name, size, partBytes = PART_BYTES) {
	if (size <= partBytes) return [name];
	const count = Math.ceil(size / partBytes);
	if (count > 999) throw new Error("the backup is too large to store in parts");
	return Array.from(
		{ length: count },
		(_, index) => `${name}.part-${String(index).padStart(3, "0")}`,
	);
}

/** The target checks that need no network: a well-formed "owner/name" that is not the repository running the job. */
export function targetProblem(repo, source) {
	if (typeof repo !== "string" || !REPO_NAME.test(repo)) {
		return "BACKUP_REPO must be owner/name";
	}
	if (
		typeof source === "string" &&
		repo.toLowerCase() === source.toLowerCase()
	) {
		return "BACKUP_REPO must not be the repository holding the code";
	}
	return null;
}

/** Asks GitHub whether the target is private; refuses a public or unreadable one. Never puts the token in a message. */
export async function checkTarget({ repo, source, token, fetchImpl = fetch }) {
	const problem = targetProblem(repo, source);
	if (problem !== null) throw new Error(problem);
	if (!token) throw new Error("BACKUP_REPO_TOKEN is missing");
	let response;
	try {
		response = await fetchImpl(`https://api.github.com/repos/${repo}`, {
			headers: {
				accept: "application/vnd.github+json",
				authorization: `Bearer ${token}`,
				"x-github-api-version": "2022-11-28",
			},
		});
	} catch {
		throw new Error("the backup repository could not be reached");
	}
	if (!response.ok) {
		throw new Error(
			`the backup repository could not be read (HTTP ${response.status})`,
		);
	}
	const body = await response.json();
	if (body?.private !== true) {
		throw new Error("the backup repository is not private; nothing was stored");
	}
	if (body?.archived === true) {
		throw new Error("the backup repository is archived; nothing was stored");
	}
	return { repo };
}

/** The environment that gives git the token as an Authorization header for github.com only. */
export function gitAuthEnv(token, base = process.env) {
	const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
	return {
		...base,
		GIT_TERMINAL_PROMPT: "0",
		GIT_CONFIG_COUNT: "1",
		GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
		GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
	};
}

/** Copies `file` into `folder` under its part names. */
export function writeParts(file, folder, partBytes = PART_BYTES) {
	const size = statSync(file).size;
	const names = partNames(basename(file), size, partBytes);
	if (names.length === 1) {
		copyFileSync(file, join(folder, names[0]));
		return names;
	}
	const input = openSync(file, "r");
	try {
		const buffer = Buffer.alloc(partBytes);
		for (const name of names) {
			const read = readSync(input, buffer, 0, partBytes, null);
			writeFileSync(join(folder, name), buffer.subarray(0, read));
		}
	} finally {
		closeSync(input);
	}
	return names;
}

/** Runs git and answers its exit status; a non-zero one throws unless `allowFailure` (a signal counts as -1). */
function defaultGit(args, { cwd, env, allowFailure = false }) {
	const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
	const status = result.status ?? -1;
	if (status !== 0 && !allowFailure) {
		throw new Error(`git ${args[0]} failed (exit ${status})`);
	}
	return status;
}

/** `git ls-remote --exit-code` answers 2 when no ref matches: the branch is absent, a first run. */
const LS_REMOTE_NO_MATCH = 2;

/**
 * Stores `file` in the backup repository: fetch the branch (absent on the first run), add the parts, delete what
 * falls out of the retention, and push one orphan commit in place of the branch.
 *
 * The forced push replaces the branch, so the earlier backups survive only if they were read first. `ls-remote` tells
 * an absent branch (a first run) from a failure to reach or read the repository; a failure, a failed fetch, or a
 * branch that exists but holds no backup stops the run before anything is pushed.
 */
export function pushBackup({
	file,
	repo,
	token,
	keep,
	git = defaultGit,
	workDir = mkdtempSync(join(tmpdir(), "fnb-backup-")),
	partBytes = PART_BYTES,
	now = new Date(),
	remoteUrl = `https://github.com/${repo}.git`,
}) {
	const stamp = backupStampOf(basename(file));
	if (stamp === null) {
		throw new Error("the file must be named backup-<UTC stamp>.tar.gz.age");
	}
	const url = remoteUrl;
	const env = gitAuthEnv(token);
	const run = (args, options = {}) =>
		git(args, { cwd: workDir, env, ...options });
	try {
		mkdirSync(workDir, { recursive: true });
		run(["init", "--quiet"]);
		const listed = run(
			[
				"ls-remote",
				"--quiet",
				"--exit-code",
				"--heads",
				url,
				`refs/heads/${BRANCH}`,
			],
			{ allowFailure: true },
		);
		const folder = join(workDir, FOLDER);
		if (listed === 0) {
			run(["fetch", "--quiet", "--depth", "1", url, `refs/heads/${BRANCH}`]);
			run(["checkout", "--quiet", "FETCH_HEAD"]);
			const earlier = existsSync(folder)
				? readdirSync(folder).filter((name) => backupStampOf(name) !== null)
				: [];
			if (earlier.length === 0) {
				throw new Error(
					`the branch ${BRANCH} exists but holds no backup; nothing was pushed`,
				);
			}
		} else if (listed !== LS_REMOTE_NO_MATCH) {
			throw new Error(
				`git ls-remote failed (exit ${listed}); nothing was pushed`,
			);
		}
		mkdirSync(folder, { recursive: true });
		const added = writeParts(file, folder, partBytes);
		const removed = planRetention(readdirSync(folder), keep);
		for (const name of removed) rmSync(join(folder, name));
		run(["checkout", "--quiet", "--orphan", "next"]);
		run(["add", "--all"]);
		run([
			"-c",
			"user.name=fnb backup",
			"-c",
			"user.email=backup@users.noreply.github.com",
			"commit",
			"--quiet",
			"--message",
			`Backup ${stamp} (kept ${keep}, ${now.toISOString().slice(0, 10)})`,
		]);
		run(["push", "--quiet", "--force", url, `next:refs/heads/${BRANCH}`]);
		const kept = new Set(
			readdirSync(folder)
				.map(backupStampOf)
				.filter((value) => value !== null),
		);
		return { added, removed, kept: [...kept].sort() };
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
}

async function main() {
	const [command, file] = process.argv.slice(2);
	const env = process.env;
	const summary = (line) => {
		if (env.GITHUB_STEP_SUMMARY)
			appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
		console.log(line);
	};
	if (command === "check-target") {
		await checkTarget({
			repo: env.BACKUP_REPO,
			source: env.GITHUB_REPOSITORY,
			token: env.BACKUP_REPO_TOKEN,
		});
		summary("Backup repository: private, not the code repository.");
		return;
	}
	if (command === "push" && file) {
		const problem = targetProblem(env.BACKUP_REPO, env.GITHUB_REPOSITORY);
		if (problem !== null) throw new Error(problem);
		const result = pushBackup({
			file,
			repo: env.BACKUP_REPO,
			token: env.BACKUP_REPO_TOKEN,
			keep: parseKeep(env.BACKUP_KEEP),
		});
		summary(
			`Stored ${result.added.length} file(s); removed ${result.removed.length} past the retention; ${result.kept.length} backup(s) kept, oldest ${result.kept[0]}.`,
		);
		return;
	}
	throw new Error("usage: backup-repo.mjs check-target | push <file>");
}

if (process.argv[1]?.endsWith("backup-repo.mjs")) {
	main().catch((error) => {
		console.error(`backup-repo: ${error.message}`);
		process.exit(1);
	});
}
