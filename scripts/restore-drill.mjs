#!/usr/bin/env node
// The restore drill (#352, operations.md 4.10): a weekly backup restored into a throwaway local Supabase stack that
// this script starts, counts and stops. It never touches the build machine's own stack, which holds the real tenant.
// On a machine where a second stack must not be started, use scripts/restore-drill-docker.mjs instead.
//
//   node scripts/restore-drill.mjs --backup <file.tar.gz.age | its first .part-000 | a folder of one backup's parts>
//                                  --identity <age private key file> --system <id>
//                                  --stack-dir <new or empty folder outside the repo>
//                                  [--port-base 569] [--expect <counts.json>] [--counts-out <counts.json>]
//                                  [--age <age command>] [--keep-stack]
//   node scripts/restore-drill.mjs --count-query   prints the count query, to run in the cloud project's SQL editor
//
// Steps: check that the key opens the backup (the owner's private key, kept offline; scripts/age-node.mjs decrypts,
// or the age-compatible command named by --age), write the stack's config.toml from supabase/config.toml with its own
// project id and ports <port base>20 to <port base>29 and no migrations or seed, start it, stream the decrypted
// archive into the stack's database container (the plain dump never touches this disk), restore the roles, the
// schema and the data in one transaction with triggers off, then the migration history and the storage policies
// when the archive has them, count every table, compare, and stop the stack without keeping its volume.
//
// What is compared: every table with the rows of its own COPY block; the restored copy's system id with --system;
// the archive's manifest when it has one (the counts taken when the backup was made, the files' hashes, the
// migration history, the storage policies); and the production counts of --expect. Without a manifest and without
// --expect the result says NOT COMPARED WITH PRODUCTION. The backup's pg_cron jobs are not applied here, because a
// stack would run them; the Docker drill applies them. It prints table names and counts, never a row
// (scripts/restore-drill-core.mjs). Exit 1 on any refusal, failure or difference.

import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	backupParts,
	backupProblem,
	DrillFailure,
	decrypted,
	execute,
	expectText,
	judge,
	keyProblem,
	restore,
	STACK_CONTAINER,
	SYSTEM_ID,
	unpack,
	verdictBox,
	verify,
} from "./restore-drill-core.mjs";

export { backupParts } from "./restore-drill-core.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const PROJECT_ID = "fnb_restore_drill";
export const DEFAULT_PORT_BASE = "569";
export const FORBIDDEN_PORT_BASES = new Set(["543"]);
export const STACK_EXCLUDES =
	"studio,imgproxy,edge-runtime,logflare,vector,realtime,supavisor,postgres-meta,mailpit";

export function parseArgs(argv) {
	const options = {
		portBase: DEFAULT_PORT_BASE,
		keepStack: false,
	};
	const valued = {
		"--backup": "backup",
		"--identity": "identity",
		"--system": "system",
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
	for (const required of ["backup", "identity", "system", "stackDir"]) {
		if (!options[required]) throw new Error(`--${kebab(required)} is required`);
	}
	if (!SYSTEM_ID.test(options.system)) {
		throw new Error("--system must be a system id such as p1");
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

/** The counts of the application's tables and auth.users as one JSON object: what --expect holds and --counts-out writes. */
export const COUNT_QUERY = `select coalesce(json_object_agg(t.table_schema || '.' || t.table_name,
  (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text::bigint
  order by t.table_schema, t.table_name), '{}'::json)
from information_schema.tables t
where t.table_type = 'BASE TABLE' and (t.table_schema in ('public', 'app') or (t.table_schema = 'auth' and t.table_name = 'users'));`;

/**
 * The drill. `stack(args)` runs the Supabase CLI for the drill's stack folder and answers `{ status }`, `docker` is
 * the docker command, `say` prints a line. Answers whether it passed.
 */
export async function drill(
	options,
	{ stack, docker = "docker", say = console.log } = {},
) {
	const problem = refusal(options);
	if (problem !== null) throw new Error(problem);
	const parts = backupParts(options.backup);
	const broken = backupProblem(parts);
	if (broken !== null) throw new Error(broken);
	const expect =
		options.expect === undefined
			? undefined
			: expectText(readFileSync(options.expect, "utf8"));
	const source = { parts, identityFile: options.identity, age: options.age };
	// A wrong key is the failure that matters most, so it is found before a stack exists.
	const locked = await keyProblem(source);
	if (locked !== null) throw new Error(locked);

	const stackDir = resolve(options.stackDir);
	const cli = join(ROOT, "node_modules", "supabase", "dist", "supabase.js");
	const supabase =
		stack ??
		((args) =>
			execute(process.execPath, [cli, ...args, "--workdir", stackDir], {
				env: {
					...process.env,
					SUPABASE_NO_UPDATE_NOTIFIER: "1",
					SUPABASE_TELEMETRY_DISABLED: "1",
					DO_NOT_TRACK: "1",
				},
			}));
	const started = Date.now();
	let verdict = { reasons: ["no verdict was reached"] };
	let up = false;
	let cleanup = "no stack was started";
	try {
		mkdirSync(join(stackDir, "supabase", "migrations"), { recursive: true });
		writeFileSync(
			join(stackDir, "supabase", "config.toml"),
			drillConfig(
				readFileSync(join(ROOT, "supabase", "config.toml"), "utf8"),
				options.portBase,
			),
		);
		up = true;
		const start = await supabase(["start", "-x", STACK_EXCLUDES]);
		if (start.status !== 0) {
			throw new DrillFailure(
				`the drill's stack did not start (supabase start, exit ${start.status})`,
			);
		}
		const archive = await unpack({
			docker,
			container: STACK_CONTAINER,
			source: decrypted(source),
			say,
		});
		const restored = await restore({
			docker,
			container: STACK_CONTAINER,
			flavour: "stack",
			say,
		});
		const facts = await verify({
			docker,
			container: STACK_CONTAINER,
			flavour: "stack",
			expect,
			countsOut:
				options.countsOut === undefined
					? undefined
					: (text) => writeFileSync(options.countsOut, text),
			say,
		});
		say(
			`restore-drill: restored ${facts.official_tables} tables, ${facts.official_rows} rows (public, app and auth.users)`,
		);
		verdict = judge({
			facts,
			archive,
			options: { ...options, flavour: "stack" },
			policies: restored.policies,
		});
		if (archive.files["cron-jobs.sql"] !== undefined) {
			say(
				"restore-drill: the backup's pg_cron jobs were not applied here (a stack would run them); scripts/restore-drill-docker.mjs applies and counts them",
			);
		}
	} catch (error) {
		if (!(error instanceof DrillFailure)) throw error;
		verdict = { reasons: [error.message] };
	} finally {
		if (up && !options.keepStack) {
			const stop = await supabase(["stop", "--no-backup"]);
			cleanup =
				stop.status === 0
					? "stack stopped, and the decrypted dump gone with its volume"
					: "the stack did NOT stop: run supabase stop --no-backup in the stack folder";
		} else if (up) {
			cleanup =
				"stack KEPT on request, with the plain dump inside its database container";
		}
	}
	for (const line of verdictBox({
		verdict,
		seconds: Math.round((Date.now() - started) / 1000),
		cleanup,
	})) {
		say(line);
	}
	return verdict.reasons.length === 0;
}

if (process.argv[1]?.endsWith("restore-drill.mjs")) {
	const fail = (error) => {
		console.error(`restore-drill: ${error.message}`);
		process.exit(1);
	};
	try {
		if (process.argv[2] === "--count-query") {
			console.log(COUNT_QUERY);
		} else {
			drill(parseArgs(process.argv.slice(2))).then(
				(passed) => process.exit(passed ? 0 : 1),
				fail,
			);
		}
	} catch (error) {
		fail(error);
	}
}
