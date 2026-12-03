#!/usr/bin/env node
// The pgTAP suite at faked clock times (#323). About 140 pgTAP lines read now() or current_date, and some failed only
// at certain hours of the day. This script runs every file of supabase/tests (or the ones named) against a copy of a
// local stack's database whose clock is faked by libfaketime, at 00:30, 06:00, 12:30 and 18:30 Vietnam time by
// default, and reports every file that fails at any of them.
//
//   node scripts/pgtap-clock.mjs                              every file at the four times, on this checkout's stack
//   node scripts/pgtap-clock.mjs --times 00:30 --days-ahead 30 15_analytics_queries.sql 17_analytics_access.sql
//   node scripts/pgtap-clock.mjs --container supabase_db_<project_id> --report-dir <folder>
//
// How: inside the stack's database container, pg_basebackup copies the running database (a replication connection
// over the container's loopback, read-only for the source) to /tmp/pgtap-clock, and a second postmaster serves the
// copy on a Unix socket only, with libfaketime preloaded, pg_cron's jobs off and pg_net's worker pointed at a database
// that does not exist, so the copy runs no schedule and sends no request. Each time is the next occurrence of that
// Vietnam time after now (plus --days-ahead days, to play a stack seeded that many days ago); the copy is restarted
// for each time and removed at the end. The source database is never written.
//
// libfaketime must be the glibc build (the database image runs glibc binaries in an Alpine container): --lib <file>,
// else PGTAP_CLOCK_LIB=<file> from the shell (how the release check passes it on a PC), else the Debian or Ubuntu
// package's file on this machine (CI: sudo apt-get install -y libfaketime), else a copy left
// in the container by an earlier run. On a PC the shared stack (project FNB_Managment) is refused unless --allow-shared;
// in CI (CI=true) the stack is the job's own fresh one.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_TIMES = ["00:30", "06:00", "12:30", "18:30"];
export const VIETNAM_OFFSET_MINUTES = 7 * 60;
export const SHARED_PROJECT_ID = "FNB_Managment";
const WORK = "/tmp/pgtap-clock";
const PORT = 5440;
export const HOST_LIBS = [
	"/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1",
	"/usr/lib/faketime/libfaketime.so.1",
];

const HBA_FILE = "/etc/postgresql/pg_hba.conf";
const HBA_MARK = "# pgtap-clock";

/**
 * The shell lines that let pg_basebackup's replication connection in over the container's loopback, and take that
 * permission away again. The stack's pg_hba.conf trusts 127.0.0.1 for "all" databases, which in PostgreSQL never
 * matches a replication connection, so on a fresh stack the copy failed with "no pg_hba.conf entry for replication
 * connection". The line is marked, added once, and removed after the copy (rewriting the file in place, so its owner
 * stays postgres); each change is followed by a reload. Only the container's configuration changes, never the database.
 */
export function replicationAccess(hbaFile = HBA_FILE) {
	const line = `host replication supabase_admin 127.0.0.1/32 trust ${HBA_MARK}`;
	const reload =
		'psql -h 127.0.0.1 -U supabase_admin -d postgres -X -tAc "select pg_reload_conf()" >/dev/null';
	return {
		line,
		allow: `grep -qF '${HBA_MARK}' ${hbaFile} || echo '${line}' >> ${hbaFile}; ${reload}`,
		revoke: `grep -vF '${HBA_MARK}' ${hbaFile} > ${hbaFile}.pgtap-clock && cat ${hbaFile}.pgtap-clock > ${hbaFile}; rm -f ${hbaFile}.pgtap-clock; ${reload}`,
	};
}

/** The library named for the run: --lib, else PGTAP_CLOCK_LIB from the environment (blank counts as unset), else null. */
export function namedLibrary(flag, environment = process.env) {
	if (flag) return flag;
	const named = environment.PGTAP_CLOCK_LIB?.trim();
	return named ? named : null;
}

/** "HH:MM" in Vietnam time, validated. */
export function parseTime(text) {
	const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
	if (!match) throw new Error(`not a time HH:MM: ${JSON.stringify(text)}`);
	return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * The faked instant for a Vietnam time of day: its next occurrence strictly after `now`, moved `daysAhead` whole days
 * later. Returned as the UTC wall clock libfaketime takes ("@YYYY-MM-DD HH:MM:SS", read with TZ=UTC).
 */
export function fakedInstant(now, vietnamTime, daysAhead = 0) {
	if (!Number.isInteger(daysAhead) || daysAhead < 0 || daysAhead > 3660) {
		throw new Error(
			`days ahead must be a whole number from 0 to 3660: ${daysAhead}`,
		);
	}
	const minutes = parseTime(vietnamTime);
	const local = new Date(now.getTime() + VIETNAM_OFFSET_MINUTES * 60_000);
	const candidate = Date.UTC(
		local.getUTCFullYear(),
		local.getUTCMonth(),
		local.getUTCDate(),
		Math.floor(minutes / 60),
		minutes % 60,
	);
	let localInstant = candidate;
	if (localInstant <= local.getTime()) localInstant += 86_400_000;
	localInstant += daysAhead * 86_400_000;
	const utc = new Date(localInstant - VIETNAM_OFFSET_MINUTES * 60_000);
	return utc.toISOString().slice(0, 19).replace("T", " ");
}

/**
 * The verdict of one file's psql output. A file passes when it printed a plan, every planned test reported ok, no test
 * reported not ok and psql said no ERROR.
 */
export function judgeTap(stdout, stderr = "") {
	const lines = stdout.split(/\r?\n/);
	let planned = null;
	const failed = [];
	let passed = 0;
	for (const line of lines) {
		const plan = /^1\.\.(\d+)$/.exec(line.trim());
		if (plan) planned = Number(plan[1]);
		if (/^ok \d+/.test(line)) passed += 1;
		if (/^not ok \d+/.test(line)) failed.push(line.trim());
	}
	const errors = `${stdout}\n${stderr}`
		.split(/\r?\n/)
		.filter((line) => /\bERROR:/.test(line))
		.map((line) => line.trim());
	const ran = passed + failed.length;
	const ok =
		planned !== null &&
		failed.length === 0 &&
		errors.length === 0 &&
		ran === planned;
	return { ok, planned, passed, failed, errors };
}

function parseArgs(argv) {
	const options = {
		times: [...DEFAULT_TIMES],
		daysAhead: 0,
		container: null,
		lib: null,
		reportDir: null,
		allowShared: false,
		files: [],
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		const value = () => {
			const next = argv[i + 1];
			if (next === undefined) throw new Error(`${arg} needs a value`);
			i += 1;
			return next;
		};
		if (arg === "--times") options.times = value().split(",").filter(Boolean);
		else if (arg === "--days-ahead") options.daysAhead = Number(value());
		else if (arg === "--container") options.container = value();
		else if (arg === "--lib") options.lib = value();
		else if (arg === "--report-dir") options.reportDir = value();
		else if (arg === "--allow-shared") options.allowShared = true;
		else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}`);
		else options.files.push(arg);
	}
	for (const time of options.times) parseTime(time);
	return options;
}

function projectId(root) {
	const config = readFileSync(join(root, "supabase", "config.toml"), "utf8");
	const match = /^project_id\s*=\s*"([^"]+)"/m.exec(config);
	if (!match) throw new Error("supabase/config.toml has no project_id");
	return match[1];
}

function run(command, args, options = {}) {
	const result = spawnSync(command, args, {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
		...options,
	});
	if (result.error) throw result.error;
	return result;
}

function dockerExec(
	container,
	script,
	{ detach = false, user = "postgres" } = {},
) {
	const args = ["exec"];
	if (detach) args.push("-d");
	args.push("-u", user, container, "sh", "-c", script);
	return run("docker", args);
}

function must(result, what) {
	if (result.status !== 0) {
		throw new Error(
			`${what} failed: ${(result.stderr || result.stdout || "").trim().slice(0, 800)}`,
		);
	}
	return result;
}

function findLibrary(container, explicit) {
	if (explicit) {
		if (!existsSync(explicit))
			throw new Error(`--lib or PGTAP_CLOCK_LIB: ${explicit} does not exist`);
		return explicit;
	}
	const onHost = HOST_LIBS.find((path) => existsSync(path));
	if (onHost) return onHost;
	const left = dockerExec(
		container,
		`test -s ${WORK}/libfaketime.so.1 || test -s /tmp/libfaketime.so.1`,
	);
	if (left.status === 0) return null;
	throw new Error(
		"no glibc libfaketime.so.1: pass --lib <file> or set PGTAP_CLOCK_LIB (from the Debian or Ubuntu package libfaketime), or on Linux run sudo apt-get install -y libfaketime",
	);
}

function prepare(container, library) {
	must(
		dockerExec(
			container,
			`rm -rf ${WORK}/data ${WORK}/tests ${WORK}/out && mkdir -p ${WORK}/out`,
			{ user: "root" },
		),
		"clean the work folder",
	);
	must(
		dockerExec(
			container,
			`mkdir -p ${WORK} && chown postgres ${WORK} ${WORK}/out`,
			{ user: "root" },
		),
		"make the work folder",
	);
	if (library) {
		must(
			run("docker", ["cp", library, `${container}:${WORK}/libfaketime.so.1`]),
			"copy libfaketime",
		);
	} else {
		must(
			dockerExec(
				container,
				`test -s ${WORK}/libfaketime.so.1 || cp /tmp/libfaketime.so.1 ${WORK}/libfaketime.so.1`,
				{ user: "root" },
			),
			"reuse libfaketime",
		);
	}
	must(
		dockerExec(container, `chmod 755 ${WORK}/libfaketime.so.1`, {
			user: "root",
		}),
		"make libfaketime readable",
	);
	const access = replicationAccess();
	must(
		dockerExec(container, access.allow, { user: "root" }),
		"allow the copy's replication connection (pg_hba.conf)",
	);
	try {
		must(
			dockerExec(
				container,
				`pg_basebackup -h 127.0.0.1 -U supabase_admin -D ${WORK}/data -X stream -c fast && chmod 700 ${WORK}/data`,
			),
			"copy the database (pg_basebackup)",
		);
	} finally {
		dockerExec(container, access.revoke, { user: "root" });
	}
}

function startCopy(container, instant) {
	const settings = [
		"-c config_file=/etc/postgresql/postgresql.conf",
		"-c hba_file=/etc/postgresql/pg_hba.conf",
		`-c data_directory=${WORK}/data`,
		`-c port=${PORT}`,
		"-c listen_addresses=",
		`-c unix_socket_directories=${WORK}`,
		"-c cron.launch_active_jobs=off",
		"-c pg_net.database_name=pgtap_clock_no_database",
	].join(" ");
	const launch = [
		'P=$(readlink -f "$(command -v postgres)")',
		'W="$(dirname "$P")/.postgres-wrapped"',
		'[ -x "$W" ] || W="$P"',
		`L=$(strings "$W" | grep -o -m1 '/nix/store/[^/]*/lib/ld-linux-x86-64.so.2' | head -1)`,
		`G=$(grep -a -o -m1 "NIX_PGLIBDIR='[^']*'" "$P" | sed "s/^NIX_PGLIBDIR='//; s/'$//")`,
		`export TZ=UTC FAKETIME="@${instant}" FAKETIME_DONT_FAKE_MONOTONIC=1`,
		'[ -n "$G" ] && export NIX_PGLIBDIR="$G"',
		`if [ -n "$L" ] && [ -x "$L" ]; then exec "$L" --preload ${WORK}/libfaketime.so.1 --argv0 "$P" "$W" ${settings} > ${WORK}/postgres.log 2>&1; fi`,
		`LD_PRELOAD=${WORK}/libfaketime.so.1 exec postgres ${settings} > ${WORK}/postgres.log 2>&1`,
	].join("\n");
	must(dockerExec(container, launch, { detach: true }), "start the copy");
	for (let attempt = 0; attempt < 60; attempt += 1) {
		const probe = dockerExec(
			container,
			`psql -h ${WORK} -p ${PORT} -U supabase_admin -d postgres -X -tAc "select to_char(now() at time zone 'UTC', 'YYYY-MM-DD HH24:MI')"`,
		);
		if (probe.status === 0) return probe.stdout.trim();
		spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 500)"]);
	}
	const log = dockerExec(container, `tail -20 ${WORK}/postgres.log`);
	throw new Error(`the copy did not start:\n${log.stdout}`);
}

function stopCopy(container) {
	dockerExec(
		container,
		`pg_ctl -D ${WORK}/data -m fast -w stop >/dev/null 2>&1 || true`,
	);
}

function runFiles(container, files) {
	const list = files.map((file) => `'${file}'`).join(" ");
	must(
		dockerExec(
			container,
			`psql -h ${WORK} -p ${PORT} -U postgres -d postgres -X -q -c "create extension if not exists pgtap with schema extensions" >/dev/null && ` +
				`cd ${WORK}/tests && for f in ${list}; do psql -h ${WORK} -p ${PORT} -U postgres -d postgres -X -q -t -A -f "$f" > ${WORK}/out/"$f".out 2> ${WORK}/out/"$f".err; done; true`,
		),
		"run the files",
	);
	const results = [];
	for (const file of files) {
		const out = dockerExec(container, `cat ${WORK}/out/'${file}'.out`).stdout;
		const err = dockerExec(container, `cat ${WORK}/out/'${file}'.err`).stdout;
		results.push({ file, ...judgeTap(out, err) });
	}
	return results;
}

function main() {
	const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
	const options = parseArgs(process.argv.slice(2));
	const project = projectId(root);
	const container = options.container ?? `supabase_db_${project}`;
	if (
		!options.allowShared &&
		process.env.CI !== "true" &&
		container === `supabase_db_${SHARED_PROJECT_ID}`
	) {
		throw new Error(
			"this is the shared stack: pass --allow-shared to copy it (the copy is read-only for the source)",
		);
	}
	const testsDir = join(root, "supabase", "tests");
	const all = readdirSync(testsDir)
		.filter((name) => name.endsWith(".sql"))
		.sort();
	const files = options.files.length
		? options.files.map((file) => basename(file))
		: all;
	for (const file of files) {
		if (!all.includes(file)) throw new Error(`no such pgTAP file: ${file}`);
		if (!/^[\w.-]+$/.test(file))
			throw new Error(`unexpected file name: ${file}`);
	}
	const library = findLibrary(container, namedLibrary(options.lib));
	prepare(container, library);
	must(
		run("docker", ["cp", testsDir, `${container}:${WORK}/tests`]),
		"copy the tests",
	);
	must(
		dockerExec(container, `chown -R postgres ${WORK}/tests`, { user: "root" }),
		"own the tests",
	);

	const now = new Date();
	const report = {
		started: now.toISOString(),
		container,
		daysAhead: options.daysAhead,
		runs: [],
	};
	let failures = 0;
	try {
		for (const time of options.times) {
			const instant = fakedInstant(now, time, options.daysAhead);
			const clock = startCopy(container, instant);
			try {
				const results = runFiles(container, files);
				const failed = results.filter((result) => !result.ok);
				failures += failed.length;
				report.runs.push({
					vietnamTime: time,
					utc: instant,
					databaseClock: clock,
					files: results.length,
					failed,
				});
				console.log(
					`${time} Vietnam (UTC ${instant}, database ${clock}): ${results.length - failed.length} of ${results.length} files pass`,
				);
				for (const result of failed) {
					console.log(
						`  ${result.file}: planned ${result.planned ?? "none"}, ${result.passed} ok, ${result.failed.length} not ok`,
					);
					for (const line of [...result.failed, ...result.errors].slice(0, 8))
						console.log(`    ${line}`);
				}
			} finally {
				stopCopy(container);
			}
		}
	} finally {
		dockerExec(container, `rm -rf ${WORK}/data ${WORK}/tests ${WORK}/out`, {
			user: "root",
		});
	}
	if (options.reportDir) {
		mkdirSync(options.reportDir, { recursive: true });
		writeFileSync(
			join(options.reportDir, "pgtap-clock.json"),
			`${JSON.stringify(report, null, 2)}\n`,
		);
	}
	console.log(
		failures === 0
			? "every file passes at every time"
			: `${failures} file runs failed`,
	);
	process.exitCode = failures === 0 ? 0 : 1;
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
	try {
		main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 2;
	}
}
