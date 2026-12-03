#!/usr/bin/env node
// The restore drill (#352, operations.md 4.10): a weekly backup restored into a throwaway local Supabase stack that
// this script starts, counts and stops. It never touches the build machine's own stack, which holds the real tenant.
//
//   node scripts/restore-drill.mjs --backup <file.tar.gz.age | its first .part-000 | a folder of one backup's parts>
//                                  --identity <age private key file> --stack-dir <new or empty folder outside the repo>
//                                  [--port-base 569] [--expect <counts.json>] [--counts-out <counts.json>]
//                                  [--age <age command>] [--keep-stack]
//   node scripts/restore-drill.mjs --count-query   prints the count query, to run in the cloud project's SQL editor
//
// Steps: join the parts, decrypt with `age --decrypt` (the owner's private key, kept offline; `--age` names another
// age-compatible command), unpack, write the stack's config.toml from supabase/config.toml with its own project id
// and ports <port base>20 to <port base>29 and no migrations or seed, start it, restore the roles, the schema and the
// data in one transaction with triggers off (the auth data of an older backup too, when its data dump lacks it), count
// every table of the public and app schemas and auth.users, compare with --expect, and stop the stack without keeping its volume.
// The decrypted files are deleted whatever happens. Exit 1 on any refusal, failure or count that differs.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const PROJECT_ID = "fnb_restore_drill";
export const DEFAULT_PORT_BASE = "569";
export const FORBIDDEN_PORT_BASES = new Set(["543"]);
export const STACK_EXCLUDES =
	"studio,imgproxy,edge-runtime,logflare,vector,realtime,supavisor,postgres-meta,mailpit";
export const ARCHIVE_FILES = ["roles.sql", "schema.sql", "data.sql"];

const PART = /\.part-(\d{3})$/;

export function parseArgs(argv) {
	const options = {
		portBase: DEFAULT_PORT_BASE,
		age: "age",
		keepStack: false,
	};
	const valued = {
		"--backup": "backup",
		"--identity": "identity",
		"--stack-dir": "stackDir",
		"--port-base": "portBase",
		"--expect": "expect",
		"--counts-out": "countsOut",
		"--age": "age",
	};
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === "--keep-stack") {
			options.keepStack = true;
		} else if (argument in valued) {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith("--")) {
				throw new Error(`${argument} needs a value`);
			}
			options[valued[argument]] = value;
			index += 1;
		} else {
			throw new Error(`unknown argument ${argument}`);
		}
	}
	for (const required of ["backup", "identity", "stackDir"]) {
		if (!options[required]) throw new Error(`--${kebab(required)} is required`);
	}
	return options;
}

function kebab(name) {
	return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/** Why the drill must not run with these options, or null. */
export function refusal(options, root = ROOT) {
	if (!/^[1-6]\d\d$/.test(options.portBase)) {
		return "--port-base must be three digits, 100 to 655";
	}
	if (FORBIDDEN_PORT_BASES.has(options.portBase)) {
		return "--port-base 543 is the build machine's own stack, which holds the real tenant";
	}
	const stackDir = resolve(options.stackDir);
	const inside = relative(resolve(root), stackDir);
	if (inside === "" || (!inside.startsWith("..") && !isAbsolute(inside))) {
		return "--stack-dir must be outside the repository";
	}
	if (existsSync(stackDir)) {
		if (!statSync(stackDir).isDirectory()) return "--stack-dir is not a folder";
		if (readdirSync(stackDir).length > 0)
			return "--stack-dir must be new or empty";
	}
	return null;
}

/** The backup's encrypted files in order: one file, or every part of one backup. */
export function backupParts(path) {
	const absolute = resolve(path);
	if (!existsSync(absolute)) throw new Error("the backup was not found");
	if (statSync(absolute).isDirectory()) {
		const names = readdirSync(absolute).filter(
			(name) => name.endsWith(".age") || PART.test(name),
		);
		const prefixes = new Set(names.map((name) => name.replace(PART, "")));
		if (prefixes.size !== 1) {
			throw new Error("the folder must hold the files of exactly one backup");
		}
		return orderedParts(names.map((name) => join(absolute, name)));
	}
	if (!PART.test(absolute)) return [absolute];
	const prefix = absolute.replace(PART, "");
	const folder = dirname(absolute);
	return orderedParts(
		readdirSync(folder)
			.map((name) => join(folder, name))
			.filter((file) => file.replace(PART, "") === prefix && PART.test(file)),
	);
}

function orderedParts(files) {
	if (files.length === 1 && !PART.test(files[0])) return files;
	const sorted = [...files].sort();
	sorted.forEach((file, index) => {
		const number = Number(PART.exec(file)?.[1]);
		if (number !== index)
			throw new Error(`part ${String(index).padStart(3, "0")} is missing`);
	});
	return sorted;
}

/** supabase/config.toml for the drill stack: its own project id, ports <base>xx, no seed. */
export function drillConfig(source, portBase) {
	let replaced = 0;
	const text = source
		.replace(/^project_id = ".*"$/m, `project_id = "${PROJECT_ID}"`)
		.replace(/\b543(\d\d)\b/g, (_, last) => {
			replaced += 1;
			return `${portBase}${last}`;
		})
		.replace(/(\[db\.seed\][^[]*?enabled = )true/, "$1false");
	if (!text.includes(`project_id = "${PROJECT_ID}"`) || replaced === 0) {
		throw new Error("supabase/config.toml is not in the expected shape");
	}
	return text;
}

/** The SQL fed to psql in one transaction, in the order Supabase documents: roles, schema, then data with triggers off. */
export function restoreScript(files) {
	for (const name of ARCHIVE_FILES) {
		if (files[name] === undefined) throw new Error(`the backup has no ${name}`);
	}
	const parts = [
		files["roles.sql"],
		files["schema.sql"],
		"SET session_replication_role = replica;",
		files["data.sql"],
	];
	const dataHasAuth = /^COPY "auth"\./m.test(files["data.sql"]);
	if (files["auth-data.sql"] !== undefined && !dataHasAuth) {
		parts.push(
			"SET session_replication_role = replica;",
			files["auth-data.sql"],
		);
	}
	return `${parts.join("\n")}\n`;
}

export const COUNT_QUERY = `select coalesce(json_object_agg(t.table_schema || '.' || t.table_name,
  (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text::bigint
  order by t.table_schema, t.table_name), '{}'::json)
from information_schema.tables t
where t.table_type = 'BASE TABLE' and (t.table_schema in ('public', 'app') or (t.table_schema = 'auth' and t.table_name = 'users'));`;

/** Tables whose counts differ between the restore and what was expected, with both numbers. */
export function compareCounts(actual, expected) {
	const names = [
		...new Set([...Object.keys(actual), ...Object.keys(expected)]),
	].sort();
	return names
		.filter((name) => actual[name] !== expected[name])
		.map((name) => ({
			table: name,
			expected: expected[name] ?? null,
			restored: actual[name] ?? null,
		}));
}

function run(command, args, { input, cwd } = {}) {
	const result = spawnSync(command, args, {
		cwd,
		input,
		encoding: "utf8",
		maxBuffer: 1024 * 1024 * 1024,
	});
	if (result.error)
		throw new Error(`${command} could not start: ${result.error.message}`);
	if (result.status !== 0) {
		const tail = `${result.stderr ?? ""}`
			.trim()
			.split("\n")
			.slice(-5)
			.join("\n");
		throw new Error(
			`${command} ${args[0]} failed (exit ${result.status})\n${tail}`,
		);
	}
	return result.stdout;
}

function ageCommand(age) {
	return age.endsWith(".mjs") ? [process.execPath, [age]] : [age, []];
}

export function drill(options) {
	const problem = refusal(options);
	if (problem !== null) throw new Error(problem);
	const stackDir = resolve(options.stackDir);
	const work = join(stackDir, "work");
	mkdirSync(work, { recursive: true });
	const cli = join(ROOT, "node_modules", "supabase", "dist", "supabase.js");
	const supabase = (args) =>
		run(process.execPath, [cli, ...args, "--workdir", stackDir], {
			cwd: stackDir,
		});
	let started = false;
	try {
		const encrypted = join(work, "backup.tar.gz.age");
		writeFileSync(
			encrypted,
			Buffer.concat(
				backupParts(options.backup).map((file) => readFileSync(file)),
			),
		);
		const archive = join(work, "backup.tar.gz");
		const [ageBin, ageArgs] = ageCommand(options.age);
		run(ageBin, [
			...ageArgs,
			"--decrypt",
			"-i",
			resolve(options.identity),
			"-o",
			archive,
			encrypted,
		]);
		const unpacked = join(work, "restore");
		mkdirSync(unpacked);
		run("tar", ["-xzf", "backup.tar.gz", "-C", "restore"], { cwd: work });
		const files = {};
		for (const name of [...ARCHIVE_FILES, "auth-data.sql"]) {
			const file = join(unpacked, name);
			if (existsSync(file)) files[name] = readFileSync(file, "utf8");
		}
		const sql = restoreScript(files);
		rmSync(work, { recursive: true, force: true });

		mkdirSync(join(stackDir, "supabase", "migrations"), { recursive: true });
		writeFileSync(
			join(stackDir, "supabase", "config.toml"),
			drillConfig(
				readFileSync(join(ROOT, "supabase", "config.toml"), "utf8"),
				options.portBase,
			),
		);
		started = true;
		supabase(["start", "-x", STACK_EXCLUDES]);
		const psql = (input) =>
			run(
				"docker",
				[
					"exec",
					"-i",
					`supabase_db_${PROJECT_ID}`,
					"psql",
					"-U",
					"supabase_admin",
					"-d",
					"postgres",
					"-X",
					"-q",
					"-At",
					"-v",
					"ON_ERROR_STOP=1",
					"--single-transaction",
				],
				{ input },
			);
		psql(sql);
		const counts = JSON.parse(psql(COUNT_QUERY).trim());
		if (options.countsOut)
			writeFileSync(
				options.countsOut,
				`${JSON.stringify(counts, null, "\t")}\n`,
			);
		const tables = Object.keys(counts).length;
		const rows = Object.values(counts).reduce((sum, value) => sum + value, 0);
		console.log(`restore-drill: restored ${tables} tables, ${rows} rows`);
		if (options.expect) {
			const differences = compareCounts(
				counts,
				JSON.parse(readFileSync(options.expect, "utf8")),
			);
			if (differences.length > 0) {
				for (const row of differences) {
					console.error(
						`restore-drill: ${row.table}: expected ${row.expected}, restored ${row.restored}`,
					);
				}
				throw new Error(`${differences.length} table(s) differ`);
			}
			console.log("restore-drill: every count matches");
		}
		return counts;
	} finally {
		rmSync(work, { recursive: true, force: true });
		if (started && !options.keepStack) {
			try {
				supabase(["stop", "--no-backup"]);
			} catch (error) {
				console.error(
					`restore-drill: the stack did not stop: ${error.message}`,
				);
			}
		}
	}
}

if (process.argv[1]?.endsWith("restore-drill.mjs")) {
	try {
		if (process.argv[2] === "--count-query") console.log(COUNT_QUERY);
		else drill(parseArgs(process.argv.slice(2)));
	} catch (error) {
		console.error(`restore-drill: ${error.message}`);
		process.exit(1);
	}
}
