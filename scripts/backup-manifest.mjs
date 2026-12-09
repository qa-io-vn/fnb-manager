#!/usr/bin/env node
// The weekly backup's manifest (backup.yml, operations.md 4.10): what the archive holds and what the database said
// about itself while it was dumped. A restore drill compares the restored copy with it, so no production access is
// needed later, and a recovery reads it to know which pieces came along.
//
//   node scripts/backup-manifest.mjs same-schema <before.json> <after.json>
//       exit 0 when both snapshots (fnb system snapshot) name the same system and schema version, 3 when a migration
//       landed between them (the dumps are then taken again), 1 when a file cannot be read
//   node scripts/backup-manifest.mjs write --dir <dump folder> --system <id> --stamp <UTC stamp>
//                                          [--min-public-tables <n>]
//       checks the dump, writes <dump folder>/manifest.json and removes before.json and after.json
//
// `write` refuses (exit 1) a dump that lacks one of the three core files, one whose data dump carries fewer tables of
// the public schema than the floor (a dump of an empty or the wrong database), and snapshots of another system or of
// two schema versions. A missing extra piece (the migration history, the storage and platform definitions, the
// pg_cron jobs) is recorded under "missing" and written to $GITHUB_OUTPUT as `missing=…`: the backup is stored
// without it and the workflow then fails, so a problem in an extra never costs the backup itself.
// It prints file names, sizes and counts of tables, never a row count or a row.

import { createHash } from "node:crypto";
import {
	appendFileSync,
	createReadStream,
	existsSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const MANIFEST_VERSION = 1;
export const MANIFEST_FILE = "manifest.json";
/** Without these three there is no backup. */
export const CORE_FILES = ["roles.sql", "schema.sql", "data.sql"];
/** What a recovery or a drill also needs; see operations.md 4.10 for what each one is for. */
export const EXTRA_FILES = [
	"migrations.sql",
	"storage-schema.sql",
	"platform-schema.sql",
	"cron-jobs.sql",
];
/**
 * The floor of the data dump: tables of the public schema it must carry (pg_dump writes a COPY block for every
 * table, an empty one too). The schema has more than 150 on 2026-12-10; a dump with fewer than 100 is not this
 * application's database.
 */
export const MIN_PUBLIC_TABLES = 100;

const SYSTEM_ID = /^p[1-9][0-9]?$/;
const STAMP = /^\d{8}T\d{6}Z$/;
const COPY_HEADER = /^COPY "([^"]+)"\."([^"]+)" \(.*\) FROM stdin;$/;

export class ManifestError extends Error {}

/** A snapshot file of `fnb system snapshot`, with the fields the manifest needs checked. */
export function parseSnapshot(text, label) {
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		throw new ManifestError(`${label} is not valid JSON`);
	}
	if (
		typeof value !== "object" ||
		value === null ||
		typeof value.system_id !== "string" ||
		!SYSTEM_ID.test(value.system_id) ||
		typeof value.counts !== "object" ||
		value.counts === null
	) {
		throw new ManifestError(`${label} is not a snapshot of a named system`);
	}
	if (
		value.schema_version !== null &&
		typeof value.schema_version !== "string"
	) {
		throw new ManifestError(`${label} holds an unreadable schema version`);
	}
	return value;
}

/** Whether two snapshots are of the same system at the same schema version, and why not. */
export function schemaVerdict(before, after) {
	if (before.system_id !== after.system_id) {
		return {
			same: false,
			reason: `the system id changed from ${before.system_id} to ${after.system_id}`,
		};
	}
	if (before.schema_version !== after.schema_version) {
		return {
			same: false,
			reason: `the schema version changed from ${before.schema_version ?? "unknown"} to ${after.schema_version ?? "unknown"}`,
		};
	}
	return { same: true, reason: null };
}

/**
 * The tables a data dump carries, read from its COPY headers: `{ schemas: { public: 152, … }, tables: [ … ] }`.
 * A row that looks like a header is inside a block and is not counted; a block that never ends is an error.
 */
export async function copyBlocks(lines) {
	const schemas = {};
	const tables = [];
	let open = null;
	for await (const line of lines) {
		if (open !== null) {
			if (line === "\\.") open = null;
			continue;
		}
		const header = COPY_HEADER.exec(line);
		if (header === null) continue;
		const [, schema, table] = header;
		schemas[schema] = (schemas[schema] ?? 0) + 1;
		tables.push(`${schema}.${table}`);
		open = `${schema}.${table}`;
	}
	if (open !== null) {
		throw new ManifestError(
			`the data dump ends inside the rows of ${open}: it was cut short`,
		);
	}
	return { schemas, tables };
}

function sha256(file) {
	return new Promise((resolve, reject) => {
		const hash = createHash("sha256");
		createReadStream(file)
			.on("data", (chunk) => hash.update(chunk))
			.on("error", reject)
			.on("end", () => resolve(hash.digest("hex")));
	});
}

function fileLines(file) {
	return createInterface({
		input: createReadStream(file, { encoding: "utf8" }),
		crlfDelay: Number.POSITIVE_INFINITY,
	});
}

/**
 * The manifest of one dump folder. `facts` gives what could only be read from disk: `files` (name → bytes and
 * sha256, for the files that exist and are not empty) and `blocks` (the data dump's COPY blocks).
 */
export function buildManifest({
	system,
	stamp,
	before,
	after,
	files,
	blocks,
	tools,
	minPublicTables = MIN_PUBLIC_TABLES,
}) {
	if (!SYSTEM_ID.test(system ?? "")) {
		throw new ManifestError("--system must be a system id such as p1");
	}
	if (!STAMP.test(stamp ?? "")) {
		throw new ManifestError(
			"--stamp must be a UTC stamp such as 20261207T192300Z",
		);
	}
	for (const [label, snapshot] of [
		["before.json", before],
		["after.json", after],
	]) {
		if (snapshot.system_id !== system) {
			throw new ManifestError(
				`${label} is a snapshot of system ${snapshot.system_id}, but this leg is system ${system}`,
			);
		}
	}
	const verdict = schemaVerdict(before, after);
	if (!verdict.same) {
		throw new ManifestError(`${verdict.reason} while the dumps ran`);
	}
	for (const name of CORE_FILES) {
		if (files[name] === undefined) {
			throw new ManifestError(`the dump has no ${name}, or it is empty`);
		}
	}
	const publicTables = blocks.schemas.public ?? 0;
	if (publicTables < minPublicTables) {
		throw new ManifestError(
			`the data dump carries ${publicTables} table(s) of the public schema, fewer than the floor of ${minPublicTables}: this is not a dump of the application's database`,
		);
	}
	// Tables of the application's own schemas that held rows when the dump ran but have no rows block in it.
	const dumped = new Set(blocks.tables);
	const withoutBlock = Object.keys(after.counts)
		.filter((name) => /^(public|app)\./.test(name))
		.filter((name) => !dumped.has(name))
		.filter((name) => (before.counts[name] ?? 0) > 0 || after.counts[name] > 0)
		.sort();
	const missing = EXTRA_FILES.filter((name) => files[name] === undefined);
	return {
		manifest: MANIFEST_VERSION,
		system_id: system,
		stamp,
		schema_version: after.schema_version,
		server_version: after.server_version ?? null,
		taken: { before: before.taken_at ?? null, after: after.taken_at ?? null },
		counts: { before: before.counts, after: after.counts },
		uncounted: [
			...new Set([...(before.uncounted ?? []), ...(after.uncounted ?? [])]),
		].sort(),
		storage_policies: after.storage_policies ?? null,
		cron_jobs: after.cron_jobs ?? null,
		copy_blocks: blocks.schemas,
		tables_without_rows_block: withoutBlock,
		files,
		missing,
		tools,
	};
}

async function describeFiles(directory) {
	const files = {};
	for (const name of [...CORE_FILES, ...EXTRA_FILES]) {
		const path = join(directory, name);
		if (!existsSync(path)) continue;
		const bytes = statSync(path).size;
		if (bytes === 0) continue;
		files[name] = { bytes, sha256: await sha256(path) };
	}
	return files;
}

function readSnapshot(path, label) {
	let text;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		throw new ManifestError(`${label} could not be read`);
	}
	return parseSnapshot(text, label);
}

export async function writeManifest({
	directory,
	system,
	stamp,
	minPublicTables,
	env = process.env,
}) {
	const before = readSnapshot(join(directory, "before.json"), "before.json");
	const after = readSnapshot(join(directory, "after.json"), "after.json");
	const files = await describeFiles(directory);
	const blocks =
		files["data.sql"] === undefined
			? { schemas: {}, tables: [] }
			: await copyBlocks(fileLines(join(directory, "data.sql")));
	const manifest = buildManifest({
		system,
		stamp,
		before,
		after,
		files,
		blocks,
		minPublicTables,
		tools: {
			supabase_cli: (env.SUPABASE_CLI_VERSION ?? "").trim() || null,
			age: (env.AGE_VERSION ?? "").trim() || null,
			node: process.version,
		},
	});
	writeFileSync(
		join(directory, MANIFEST_FILE),
		`${JSON.stringify(manifest, null, "\t")}\n`,
		{ mode: 0o600 },
	);
	rmSync(join(directory, "before.json"), { force: true });
	rmSync(join(directory, "after.json"), { force: true });
	return manifest;
}

function usage() {
	return "usage: backup-manifest.mjs same-schema <before.json> <after.json> | write --dir <folder> --system <id> --stamp <stamp> [--min-public-tables <n>]";
}

async function main(argv) {
	const [command, ...rest] = argv;
	if (command === "same-schema" && rest.length === 2) {
		const verdict = schemaVerdict(
			readSnapshot(rest[0], "the first snapshot"),
			readSnapshot(rest[1], "the second snapshot"),
		);
		if (verdict.same) return 0;
		console.error(`backup-manifest: ${verdict.reason}`);
		return 3;
	}
	if (command === "write") {
		const { values } = parseArgs({
			args: rest,
			options: {
				dir: { type: "string" },
				system: { type: "string" },
				stamp: { type: "string" },
				"min-public-tables": { type: "string" },
			},
		});
		if (!values.dir || !values.system || !values.stamp) {
			console.error(usage());
			return 2;
		}
		const floor = values["min-public-tables"];
		if (floor !== undefined && !/^\d{1,6}$/.test(floor)) {
			console.error(
				"backup-manifest: --min-public-tables must be a whole number",
			);
			return 2;
		}
		const manifest = await writeManifest({
			directory: values.dir,
			system: values.system,
			stamp: values.stamp,
			minPublicTables: floor === undefined ? undefined : Number(floor),
		});
		const missing = manifest.missing.join(" ");
		if (process.env.GITHUB_OUTPUT) {
			appendFileSync(process.env.GITHUB_OUTPUT, `missing=${missing}\n`);
		}
		const blocks = Object.entries(manifest.copy_blocks)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([schema, count]) => `${schema} ${count}`)
			.join(", ");
		console.log(
			`manifest: system ${manifest.system_id}, schema ${manifest.schema_version ?? "unknown"}, tables in the data dump: ${blocks}`,
		);
		console.log(
			`manifest: files ${Object.keys(manifest.files).join(", ")}${missing === "" ? "" : `; MISSING ${missing}`}`,
		);
		if (manifest.tables_without_rows_block.length > 0) {
			console.log(
				`::warning::${manifest.tables_without_rows_block.length} table(s) held rows but have no rows block in the data dump: ${manifest.tables_without_rows_block.join(", ")}`,
			);
		}
		return 0;
	}
	console.error(usage());
	return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	main(process.argv.slice(2)).then(
		(code) => process.exit(code),
		(error) => {
			if (error instanceof ManifestError) {
				console.error(`backup-manifest: ${error.message}`);
				process.exit(1);
			}
			throw error;
		},
	);
}
