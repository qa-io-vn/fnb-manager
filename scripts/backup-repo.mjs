#!/usr/bin/env node
// The weekly backup's last mile (#352): backup.yml dumps the cloud database, packs it and encrypts it with `age` to the
// owner's public recipient; this script checks the target and stores the encrypted file in a private repository of the
// organisation, keeping the newest BACKUP_KEEP backups. The repository holding the code stays public; only encrypted
// dumps go to the private one, and the private key never leaves the owner.
//
//   node scripts/backup-repo.mjs check-target                            the target is "owner/name", not this
//                                                                        repository, private and not archived
//   node scripts/backup-repo.mjs push <file.tar.gz.age> --system <id>    split, prune to the retention, push one
//                                                                        orphan commit
//
// It reads BACKUP_REPO (owner/name), BACKUP_REPO_TOKEN (a fine-grained token with contents read and write on the
// backup repositories only), BACKUP_KEEP (how many backups to keep, 1 to 52, default 8), GITHUB_REPOSITORY, and the
// two switches of a manual run, BACKUP_ALLOW_SMALLER and BACKUP_ALLOW_PRUNE ("true" or anything else). The token
// goes to git as an HTTP header through the environment (GIT_CONFIG_*), never in a URL, an argument or the output.
//
// One backup repository belongs to one system. Its branch `backups` holds the file SYSTEM (the system id) and the
// backups under database/<system id>/; files of the older layout, directly under database/, are kept and counted
// until the retention removes them. Each push is one commit with no parent, so a backup past the retention leaves the
// repository's history too. A file over PART_BYTES is stored in numbered parts, since GitHub refuses files over
// 100 MB.
//
// What a push refuses, before anything reaches the repository:
//   - a file that is empty or does not start with the age header (an unencrypted or broken file);
//   - a repository whose SYSTEM file, or whose folders, name another system (two systems sharing one repository);
//   - a file under half the size of the newest stored backup, unless BACKUP_ALLOW_SMALLER (a dump of an empty database);
//   - a new backup that its own retention would remove (a stored backup with a later stamp than the new one).
// It never removes more than one backup per run unless BACKUP_ALLOW_PRUNE, so a wrong BACKUP_KEEP cannot empty the
// branch at once. A BACKUP_KEEP that is no whole number of 1 to 52 does not cost the week's backup: the file is
// stored, no older backup is removed, and the command writes `keep_problem=…` to $GITHUB_OUTPUT, which the workflow's
// last step turns into a red leg. The push carries a lease on the branch as it was fetched ("no branch" on a first run): when another
// run pushed in between, git refuses and nothing is overwritten. A failed git call names git's own reason, with the
// repository and every credential removed.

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
	readFileSync,
	readSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

export const BRANCH = "backups";
export const FOLDER = "database";
export const MARKER = "SYSTEM";
export const DEFAULT_KEEP = 8;
export const MAX_KEEP = 52;
export const PART_BYTES = 50 * 1024 * 1024;
export const AGE_HEADER = "age-encryption.org/v1\n";

const REPO_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const BACKUP_FILE = /^backup-(\d{8}T\d{6}Z)\.tar\.gz\.age(?:\.part-(\d{3}))?$/;
const SYSTEM_ID = /^p[1-9][0-9]?$/;
const COMMIT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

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

/**
 * The retention with its two guards: the new backup must be among those kept, and without `allowPrune` only the
 * oldest backup past the retention is removed. Answers the names to delete and how many backups were held back.
 */
export function guardedRetention(names, keep, { stamp, allowPrune = false }) {
	const planned = planRetention(names, keep);
	const stamps = [...new Set(planned.map(backupStampOf))].sort();
	if (stamps.includes(stamp)) {
		throw new Error(
			`the new backup ${stamp} would not be kept: ${keep} stored backup(s) carry a later stamp; nothing was pushed`,
		);
	}
	if (stamps.length <= 1 || allowPrune) {
		return { remove: planned, heldBack: 0 };
	}
	return {
		remove: planned.filter((name) => backupStampOf(name) === stamps[0]),
		heldBack: stamps.length - 1,
	};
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

/**
 * The environment that gives git the token as an Authorization header for github.com only, and no credential helper.
 * Without the empty helper, a refused token (401) makes git ask the machine's helper for a stored login, and when that
 * is refused as well, tell the helper to erase it: a run on a PC with a saved GitHub login would delete that login.
 */
export function gitAuthEnv(token, base = process.env) {
	const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
	return {
		...base,
		GIT_TERMINAL_PROMPT: "0",
		GCM_INTERACTIVE: "never",
		GIT_CONFIG_COUNT: "2",
		GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
		GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
		GIT_CONFIG_KEY_1: "credential.helper",
		GIT_CONFIG_VALUE_1: "",
	};
}

function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Why a git call failed, safe for a public job log: git's last error lines with the backup repository, every URL,
 * the token in any form and the account name removed. Empty when git said nothing.
 */
export function gitFailureReason(stderr, { repo, token, remoteUrl } = {}) {
	const lines = `${stderr ?? ""}`
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "");
	const telling = lines.filter(
		(line) =>
			/^(fatal:|error:|remote:|! \[)/i.test(line) && !/^remote:$/i.test(line),
	);
	let text = (telling.length > 0 ? telling : lines).slice(-3).join("; ");
	const hidden = [];
	if (token) {
		hidden.push(token);
		hidden.push(Buffer.from(`x-access-token:${token}`).toString("base64"));
	}
	for (const secret of hidden) {
		text = text.split(secret).join("<credential>");
	}
	text = text.replace(/authorization:\s*\S+(\s+\S+)?/gi, "<credential>");
	const hide = (places) => {
		for (const place of places) {
			text = text.replace(
				new RegExp(`${escapeRegExp(place)}/?`, "gi"),
				"<backup repository>",
			);
		}
	};
	// The remote as git was given it, then every other URL whole (one may carry a credential), then the bare name.
	hide([remoteUrl, repo && `https://github.com/${repo}.git`].filter(Boolean));
	text = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"]+/gi, "<url>");
	hide(repo ? [`${repo}.git`, repo] : []);
	return text
		.replace(/denied to [^\s;]+/gi, "denied to <account>")
		.replace(/[^\x20-\x7e]/g, "?")
		.slice(0, 300);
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

/** Why `file` cannot be an encrypted backup, or null: it must exist, hold bytes and start with the age header. */
export function fileProblem(file) {
	let size;
	try {
		size = statSync(file).size;
	} catch {
		return "the backup file was not found";
	}
	if (size === 0) return "the backup file is empty; nothing was pushed";
	const head = Buffer.alloc(AGE_HEADER.length);
	const input = openSync(file, "r");
	try {
		readSync(input, head, 0, head.length, 0);
	} finally {
		closeSync(input);
	}
	if (head.toString("latin1") !== AGE_HEADER) {
		return "the backup file does not start with the age header, so it is not an encrypted backup; nothing was pushed";
	}
	return null;
}

/** Runs git and answers `{ status, stdout, stderr }`; a signal counts as status -1. */
function defaultGit(args, { cwd, env }) {
	const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
	return {
		status: result.status ?? -1,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? "",
	};
}

/** `git ls-remote --exit-code` answers 2 when no ref matches: the branch is absent, a first run. */
const LS_REMOTE_NO_MATCH = 2;

/** The backups of a checked-out branch: `{ dir, name, stamp, bytes }` for both layouts, and other systems' folders. */
function storedBackups(workDir, system) {
	const root = join(workDir, FOLDER);
	const entries = [];
	const foreign = [];
	if (!existsSync(root)) return { entries, foreign };
	const collect = (dir) => {
		for (const name of readdirSync(dir)) {
			const stamp = backupStampOf(name);
			if (stamp === null) continue;
			const path = join(dir, name);
			if (!statSync(path).isFile()) continue;
			entries.push({ dir, name, stamp, bytes: statSync(path).size });
		}
	};
	collect(root);
	for (const name of readdirSync(root)) {
		const path = join(root, name);
		if (!SYSTEM_ID.test(name) || !statSync(path).isDirectory()) continue;
		if (name === system) {
			collect(path);
		} else if (readdirSync(path).some((file) => backupStampOf(file) !== null)) {
			foreign.push(name);
		}
	}
	return { entries, foreign };
}

/**
 * Stores `file` in the backup repository of `system`: fetch the branch (absent on the first run), add the parts,
 * delete what falls out of the retention, and push one orphan commit in place of the branch, with a lease on the
 * branch as it was fetched.
 *
 * The push replaces the branch, so the earlier backups survive only if they were read first. `ls-remote` tells an
 * absent branch (a first run) from a failure to reach or read the repository; a failure, a failed fetch, or a branch
 * that exists but holds no backup stops the run before anything is pushed.
 */
export function pushBackup({
	file,
	repo,
	token,
	keep,
	system,
	allowSmaller = false,
	allowPrune = false,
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
	if (typeof system !== "string" || !SYSTEM_ID.test(system)) {
		throw new Error("--system must be a system id such as p1");
	}
	const broken = fileProblem(file);
	if (broken !== null) throw new Error(broken);
	const url = remoteUrl;
	const env = gitAuthEnv(token);
	const call = (args) => git(args, { cwd: workDir, env });
	const run = (args) => {
		const result = call(args);
		if (result.status !== 0) {
			const reason = gitFailureReason(result.stderr, {
				repo,
				token,
				remoteUrl,
			});
			throw new Error(
				`git ${args[0]} failed (exit ${result.status})${reason === "" ? "" : `: ${reason}`}`,
			);
		}
		return result;
	};
	try {
		mkdirSync(workDir, { recursive: true });
		run(["init", "--quiet"]);
		// The files are stored byte for byte, whatever line-ending conversion the machine's git is set to.
		run(["config", "core.autocrlf", "false"]);
		const listed = call([
			"ls-remote",
			"--quiet",
			"--exit-code",
			"--heads",
			url,
			`refs/heads/${BRANCH}`,
		]);
		// The lease: the branch must still be what this run read. Empty means "there must be no branch".
		let expected = "";
		if (listed.status === 0) {
			run(["fetch", "--quiet", "--depth", "1", url, `refs/heads/${BRANCH}`]);
			expected = run(["rev-parse", "FETCH_HEAD"]).stdout.trim();
			if (!COMMIT_ID.test(expected)) {
				throw new Error(
					"the fetched branch has no readable commit id; nothing was pushed",
				);
			}
			run(["checkout", "--quiet", "FETCH_HEAD"]);
		} else if (listed.status !== LS_REMOTE_NO_MATCH) {
			const reason = gitFailureReason(listed.stderr, {
				repo,
				token,
				remoteUrl,
			});
			throw new Error(
				`git ls-remote failed (exit ${listed.status})${reason === "" ? "" : `: ${reason}`}; nothing was pushed`,
			);
		}
		const marker = join(workDir, MARKER);
		const owner = existsSync(marker)
			? readFileSync(marker, "utf8").trim()
			: null;
		if (owner !== null && owner !== system) {
			throw new Error(
				`this backup repository belongs to system ${SYSTEM_ID.test(owner) ? owner : "(unreadable)"}, not ${system}: each system needs its own repository; nothing was pushed`,
			);
		}
		const { entries, foreign } = storedBackups(workDir, system);
		if (foreign.length > 0) {
			throw new Error(
				`this backup repository holds backups of system ${foreign.sort().join(", ")}, not only of ${system}: each system needs its own repository; nothing was pushed`,
			);
		}
		if (listed.status === 0 && entries.length === 0) {
			// A push replaces the branch, so a branch this run cannot read backups from is never replaced: it may be a
			// new repository whose branch somebody made by hand, or one whose backups were not read.
			throw new Error(
				`the branch ${BRANCH} exists but holds no backup, and a push would replace it; nothing was pushed. If the branch really holds no backup, delete the branch ${BRANCH} in the backup repository by hand (the first run makes it again), then run the workflow again`,
			);
		}
		const size = statSync(file).size;
		const earlier = entries.filter((entry) => entry.stamp !== stamp);
		if (earlier.length > 0 && !allowSmaller) {
			const newest = earlier
				.map((entry) => entry.stamp)
				.sort()
				.at(-1);
			const stored = earlier
				.filter((entry) => entry.stamp === newest)
				.reduce((sum, entry) => sum + entry.bytes, 0);
			if (size * 2 < stored) {
				throw new Error(
					`the new backup (${size} bytes) is under half the size of the newest stored one (${stored} bytes, ${newest}); nothing was pushed. If the data really shrank, run the workflow by hand with allow_smaller`,
				);
			}
		}
		// A second push of one stamp replaces the first whole: no part of the earlier file stays beside the new one.
		for (const entry of entries) {
			if (entry.stamp === stamp) rmSync(join(entry.dir, entry.name));
		}
		const folder = join(workDir, FOLDER, system);
		mkdirSync(folder, { recursive: true });
		const added = writeParts(file, folder, partBytes);
		const { entries: all } = storedBackups(workDir, system);
		// Without a readable retention (keep === null) nothing is removed: a typing mistake in a number must neither
		// cost this week's backup nor remove an older one.
		const { remove, heldBack } =
			keep === null
				? { remove: [], heldBack: 0 }
				: guardedRetention(
						all.map((entry) => entry.name),
						keep,
						{ stamp, allowPrune },
					);
		const doomed = new Set(remove);
		for (const entry of all) {
			if (doomed.has(entry.name)) rmSync(join(entry.dir, entry.name));
		}
		writeFileSync(marker, `${system}\n`);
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
			`Backup ${stamp} of system ${system} (kept ${keep ?? "all"}, ${now.toISOString().slice(0, 10)})`,
		]);
		const pushed = call([
			"push",
			"--quiet",
			`--force-with-lease=refs/heads/${BRANCH}:${expected}`,
			url,
			`next:refs/heads/${BRANCH}`,
		]);
		if (pushed.status !== 0) {
			const reason = gitFailureReason(pushed.stderr, {
				repo,
				token,
				remoteUrl,
			});
			// What git says when the lease did not hold: its own check ("stale info"), or the server's when two pushes
			// arrive at the same moment ("cannot lock ref … but expected …", "failed to update ref").
			const moved =
				/stale info|already exists|fetch first|non-fast-forward|cannot lock ref|failed to update ref|but expected/.test(
					pushed.stderr,
				)
					? " The branch changed while this run worked (another run pushed first); nothing was overwritten."
					: "";
			throw new Error(
				`git push failed (exit ${pushed.status})${reason === "" ? "" : `: ${reason}`}.${moved}`,
			);
		}
		const kept = new Set(
			storedBackups(workDir, system).entries.map((entry) => entry.stamp),
		);
		return {
			system,
			added,
			removed: [...doomed].sort(),
			heldBack,
			kept: [...kept].sort(),
		};
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
}

/** What a finished push reports: the lines of the summary, and a warning when the retention was held back. */
export function pushReport(result, keep) {
	const lines = [
		`Stored ${result.added.length} file(s) for system ${result.system}; removed ${result.removed.length} past the retention; ${result.kept.length} backup(s) kept, oldest ${result.kept[0]}.`,
	];
	if (keep === null) {
		lines.push(
			"No older backup was removed: BACKUP_KEEP is not a whole number of 1 to 52. Correct the repository variable; until then every run adds a backup and removes none.",
		);
		return { lines, warning: null };
	}
	if (result.heldBack === 0) return { lines, warning: null };
	lines.push(
		`The retention of ${keep} would remove ${result.heldBack} more backup(s). One run removes only the oldest: run the workflow by hand with allow_prune to remove the rest.`,
	);
	return {
		lines,
		warning: `The retention would remove ${result.heldBack} more backup(s); one run removes one`,
	};
}

function option(argv, name) {
	const at = argv.indexOf(name);
	return at === -1 ? undefined : argv[at + 1];
}

/**
 * The push as the command runs it: the checks that need no network, the retention read from BACKUP_KEEP, the push,
 * and what to report. A BACKUP_KEEP that cannot be read is no reason to lose the week's backup: the file is stored
 * without removing anything, and `keepProblem` says what is wrong (the caller reports it after the backup is safe).
 */
export function runPush({ file, system, env, push = pushBackup }) {
	const problem = targetProblem(env.BACKUP_REPO, env.GITHUB_REPOSITORY);
	if (problem !== null) throw new Error(problem);
	let keep = null;
	let keepProblem = null;
	try {
		keep = parseKeep(env.BACKUP_KEEP);
	} catch (error) {
		keepProblem = error.message;
	}
	const result = push({
		file,
		repo: env.BACKUP_REPO,
		token: env.BACKUP_REPO_TOKEN,
		keep,
		system,
		allowSmaller: env.BACKUP_ALLOW_SMALLER === "true",
		allowPrune: env.BACKUP_ALLOW_PRUNE === "true",
	});
	const report = pushReport(result, keep);
	return {
		result,
		lines: report.lines,
		warnings: report.warning === null ? [] : [report.warning],
		keepProblem,
	};
}

async function main() {
	const [command, file, ...rest] = process.argv.slice(2);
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
		const { warnings, lines, keepProblem } = runPush({
			file,
			system: option(rest, "--system"),
			env,
		});
		for (const warning of warnings) console.log(`::warning::${warning}`);
		for (const line of lines) summary(line);
		if (keepProblem !== null) {
			// The backup is stored. The workflow's last step fails the leg for this, after the push step succeeded.
			console.log(
				`::error::${keepProblem}: the backup was stored and no older one was removed`,
			);
			if (env.GITHUB_OUTPUT) {
				appendFileSync(env.GITHUB_OUTPUT, `keep_problem=${keepProblem}\n`);
			}
		}
		return;
	}
	throw new Error(
		"usage: backup-repo.mjs check-target | push <file> --system <id>",
	);
}

if (process.argv[1]?.endsWith("backup-repo.mjs")) {
	main().catch((error) => {
		console.error(`backup-repo: ${error.message}`);
		process.exit(1);
	});
}
