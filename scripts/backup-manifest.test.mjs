// node --test scripts/backup-manifest.test.mjs: the weekly backup's manifest (backup.yml, operations.md 4.10).
// Techniques: a decision table of two snapshots (same system and version, another version, an unknown version on
// one side, another system); equivalence partitions of the data dump's lines (a header, a row, a row that looks like
// a header, the end marker, a block that never ends); boundary values of the floor of public tables (one under, at,
// one over); a decision table of the dump folder (each core file missing or empty, each extra piece missing); error
// guessing for a snapshot of another system and for a file that is not a snapshot; and the command line run for real
// in a temporary folder (exit codes 0, 1, 2 and 3, the manifest written, the snapshots removed, `missing=` written for
// the workflow, no row count in the output).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	buildManifest,
	CORE_FILES,
	copyBlocks,
	EXTRA_FILES,
	MANIFEST_FILE,
	MIN_PUBLIC_TABLES,
	parseSnapshot,
	schemaVerdict,
} from "./backup-manifest.mjs";

const SCRIPT = fileURLToPath(new URL("./backup-manifest.mjs", import.meta.url));
const STAMP = "20261207T192300Z";
const V = "20261207100000";

function snapshot(overrides = {}) {
	return {
		system_id: "p1",
		schema_version: V,
		server_version: "17.6",
		taken_at: "2026-12-07T19:23:00.000Z",
		counts: { "public.stores": 3, "app.system_info": 1, "auth.users": 4 },
		uncounted: [],
		storage_policies: 6,
		cron_jobs: 7,
		...overrides,
	};
}

test("two snapshots are the same only for one system at one schema version (decision table)", () => {
	const cases = [
		[snapshot(), snapshot(), true, null],
		[
			snapshot(),
			snapshot({ schema_version: "20261208100000" }),
			false,
			/schema version changed from 20261207100000 to 20261208100000/,
		],
		[
			snapshot({ schema_version: null }),
			snapshot(),
			false,
			/from unknown to 20261207100000/,
		],
		[
			snapshot({ schema_version: null }),
			snapshot({ schema_version: null }),
			true,
			null,
		],
		[
			snapshot(),
			snapshot({ system_id: "p2" }),
			false,
			/system id changed from p1 to p2/,
		],
	];
	for (const [before, after, same, reason] of cases) {
		const verdict = schemaVerdict(before, after);
		assert.equal(verdict.same, same);
		if (reason === null) assert.equal(verdict.reason, null);
		else assert.match(verdict.reason, reason);
	}
});

test("a snapshot must name a system and hold counts; anything else is refused (error guessing)", () => {
	assert.equal(parseSnapshot(JSON.stringify(snapshot()), "x").system_id, "p1");
	for (const text of [
		"not json",
		"null",
		"[]",
		JSON.stringify({ counts: {} }),
		JSON.stringify(snapshot({ system_id: "prod" })),
		JSON.stringify(snapshot({ counts: null })),
		JSON.stringify(snapshot({ schema_version: 20261207 })),
	]) {
		assert.throws(() => parseSnapshot(text, "before.json"), /before\.json/);
	}
});

const DATA = [
	"SET session_replication_role = replica;",
	'COPY "public"."stores" ("id", "name") FROM stdin;',
	"1\tone",
	// a row whose text is a COPY header: inside a block it is a row, not a table
	'COPY "public"."ghost" ("id") FROM stdin;',
	"\\.",
	'COPY "public"."empty" ("id") FROM stdin;',
	"\\.",
	'COPY "app"."system_info" ("singleton", "system_id") FROM stdin;',
	"t\tp1",
	"\\.",
	'COPY "auth"."users" ("id") FROM stdin;',
	"\\.",
	"RESET ALL;",
];

test("the data dump's tables are read from its COPY headers, an empty table included, a row that looks like a header not", async () => {
	const blocks = await copyBlocks(DATA);
	assert.deepEqual(blocks.schemas, { public: 2, app: 1, auth: 1 });
	assert.deepEqual(blocks.tables, [
		"public.stores",
		"public.empty",
		"app.system_info",
		"auth.users",
	]);
	assert.deepEqual(await copyBlocks([]), { schemas: {}, tables: [] });
});

test("a data dump that ends inside a table's rows is refused as cut short", async () => {
	await assert.rejects(
		copyBlocks(DATA.slice(0, 3)),
		/ends inside the rows of public\.stores/,
	);
});

function inputs(overrides = {}) {
	const file = { bytes: 10, sha256: "0".repeat(64) };
	return {
		system: "p1",
		stamp: STAMP,
		before: snapshot(),
		after: snapshot(),
		files: Object.fromEntries(
			[...CORE_FILES, ...EXTRA_FILES].map((name) => [name, file]),
		),
		blocks: {
			schemas: { public: 2, app: 1 },
			tables: ["public.stores", "public.empty", "app.system_info"],
		},
		tools: { supabase_cli: "3.0.0", age: "1.1.1", node: "v22.0.0" },
		minPublicTables: 2,
		...overrides,
	};
}

test("the manifest holds the system, the stamp, both counts, the tools and what is missing", () => {
	const manifest = buildManifest(
		inputs({
			after: snapshot({
				taken_at: "2026-12-07T19:24:10.000Z",
				counts: {
					"public.stores": 4,
					"app.system_info": 1,
					"auth.users": 4,
				},
			}),
		}),
	);
	assert.equal(manifest.manifest, 1);
	assert.equal(manifest.system_id, "p1");
	assert.equal(manifest.stamp, STAMP);
	assert.equal(manifest.schema_version, V);
	assert.deepEqual(manifest.taken, {
		before: "2026-12-07T19:23:00.000Z",
		after: "2026-12-07T19:24:10.000Z",
	});
	assert.equal(manifest.counts.before["public.stores"], 3);
	assert.equal(manifest.counts.after["public.stores"], 4);
	assert.equal(manifest.storage_policies, 6);
	assert.equal(manifest.cron_jobs, 7);
	assert.deepEqual(manifest.copy_blocks, { public: 2, app: 1 });
	assert.deepEqual(manifest.missing, []);
	assert.deepEqual(manifest.tables_without_rows_block, []);
	assert.equal(manifest.tools.age, "1.1.1");
});

test("the floor of public tables: one under is refused, at the floor and over it pass (boundary values)", () => {
	assert.ok(
		MIN_PUBLIC_TABLES >= 100,
		"the default floor is the documented one",
	);
	assert.throws(
		() => buildManifest(inputs({ minPublicTables: 3 })),
		/carries 2 table\(s\) of the public schema, fewer than the floor of 3/,
	);
	assert.equal(buildManifest(inputs({ minPublicTables: 2 })).manifest, 1);
	assert.equal(buildManifest(inputs({ minPublicTables: 1 })).manifest, 1);
	// the default floor refuses a dump of a database that is not the application's
	assert.throws(
		() => buildManifest(inputs({ minPublicTables: undefined })),
		/fewer than the floor of 100/,
	);
	assert.throws(
		() =>
			buildManifest(inputs({ blocks: { schemas: { auth: 20 }, tables: [] } })),
		/carries 0 table\(s\) of the public schema/,
	);
});

test("a missing or empty core file is refused; a missing extra piece is recorded (decision table)", () => {
	for (const name of CORE_FILES) {
		const files = { ...inputs().files };
		delete files[name];
		assert.throws(
			() => buildManifest(inputs({ files })),
			new RegExp(`no ${name.replace(".", "\\.")}, or it is empty`),
		);
	}
	for (const name of EXTRA_FILES) {
		const files = { ...inputs().files };
		delete files[name];
		assert.deepEqual(buildManifest(inputs({ files })).missing, [name]);
	}
	const none = Object.fromEntries(
		CORE_FILES.map((name) => [name, inputs().files[name]]),
	);
	assert.deepEqual(buildManifest(inputs({ files: none })).missing, EXTRA_FILES);
});

test("snapshots of another system or of two schema versions make no manifest (negative cases)", () => {
	assert.throws(
		() => buildManifest(inputs({ before: snapshot({ system_id: "p2" }) })),
		/before\.json is a snapshot of system p2, but this leg is system p1/,
	);
	assert.throws(
		() => buildManifest(inputs({ after: snapshot({ system_id: "p2" }) })),
		/after\.json is a snapshot of system p2/,
	);
	assert.throws(
		() =>
			buildManifest(
				inputs({ after: snapshot({ schema_version: "20261208100000" }) }),
			),
		/schema version changed .* while the dumps ran/,
	);
	assert.throws(() => buildManifest(inputs({ system: "prod" })), /system id/);
	assert.throws(() => buildManifest(inputs({ stamp: "today" })), /UTC stamp/);
});

test("a table of public or app that held rows but has no rows block in the dump is named; an empty one and a platform table are not", () => {
	const counts = {
		"public.stores": 3,
		"public.lost": 5,
		"public.never_filled": 0,
		"app.also_lost": 1,
		"auth.schema_migrations": 70,
	};
	const manifest = buildManifest(
		inputs({
			before: snapshot({ counts }),
			after: snapshot({ counts }),
		}),
	);
	assert.deepEqual(manifest.tables_without_rows_block, [
		"app.also_lost",
		"public.lost",
	]);
});

function dumpFolder(overrides = {}) {
	const directory = mkdtempSync(join(tmpdir(), "backup-manifest-"));
	const files = {
		"roles.sql": "-- roles\n",
		"schema.sql": "-- schema\n",
		"data.sql": `${DATA.join("\n")}\n`,
		"migrations.sql": "-- history\n",
		"storage-schema.sql": "-- storage\n",
		"platform-schema.sql": "-- platform\n",
		"cron-jobs.sql": "-- jobs\n",
		"before.json": JSON.stringify(
			snapshot({ counts: { "public.stores": 987654 } }),
		),
		"after.json": JSON.stringify(
			snapshot({ counts: { "public.stores": 987654 } }),
		),
		...overrides,
	};
	for (const [name, content] of Object.entries(files)) {
		if (content !== null) writeFileSync(join(directory, name), content);
	}
	return directory;
}

function run(args, env = {}) {
	const result = spawnSync(process.execPath, [SCRIPT, ...args], {
		encoding: "utf8",
		env: { ...process.env, GITHUB_OUTPUT: "", ...env },
	});
	return {
		status: result.status,
		output: `${result.stdout}${result.stderr}`,
	};
}

test("write: the manifest is written, the snapshots are removed, missing= reaches the workflow, and no row count is printed", () => {
	const directory = dumpFolder({ "cron-jobs.sql": null, "migrations.sql": "" });
	const output = join(directory, "github-output");
	writeFileSync(output, "");
	try {
		const result = run(
			[
				"write",
				"--dir",
				directory,
				"--system",
				"p1",
				"--stamp",
				STAMP,
				"--min-public-tables",
				"2",
			],
			{
				GITHUB_OUTPUT: output,
				AGE_VERSION: "1.1.1\n",
				SUPABASE_CLI_VERSION: "3.0.0",
			},
		);
		assert.equal(result.status, 0, result.output);
		const manifest = JSON.parse(
			readFileSync(join(directory, MANIFEST_FILE), "utf8"),
		);
		assert.deepEqual(manifest.missing, ["migrations.sql", "cron-jobs.sql"]);
		assert.deepEqual(manifest.copy_blocks, { public: 2, app: 1, auth: 1 });
		assert.equal(
			manifest.files["data.sql"].bytes,
			`${DATA.join("\n")}\n`.length,
		);
		assert.match(manifest.files["data.sql"].sha256, /^[0-9a-f]{64}$/);
		assert.deepEqual(manifest.tools, {
			supabase_cli: "3.0.0",
			age: "1.1.1",
			node: process.version,
		});
		assert.equal(manifest.counts.before["public.stores"], 987654);
		assert.ok(!existsSync(join(directory, "before.json")));
		assert.ok(!existsSync(join(directory, "after.json")));
		assert.equal(
			readFileSync(output, "utf8"),
			"missing=migrations.sql cron-jobs.sql\n",
		);
		assert.match(result.output, /MISSING migrations\.sql cron-jobs\.sql/);
		assert.match(
			result.output,
			/tables in the data dump: app 1, auth 1, public 2/,
		);
		// security: the job log is public; a row count is not printed
		assert.doesNotMatch(result.output, /987654/);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("write: a complete dump writes an empty missing=, and a refused dump writes no manifest (exit 1)", () => {
	const complete = dumpFolder();
	const output = join(complete, "github-output");
	writeFileSync(output, "");
	try {
		const args = [
			"write",
			"--dir",
			complete,
			"--system",
			"p1",
			"--stamp",
			STAMP,
		];
		assert.equal(
			run([...args, "--min-public-tables", "2"], { GITHUB_OUTPUT: output })
				.status,
			0,
		);
		assert.equal(readFileSync(output, "utf8"), "missing=\n");
	} finally {
		rmSync(complete, { recursive: true, force: true });
	}
	for (const [overrides, pattern] of [
		[{}, /fewer than the floor of 100/],
		[{ "data.sql": "" }, /no data\.sql, or it is empty/],
		[{ "roles.sql": null }, /no roles\.sql/],
		[{ "after.json": null }, /after\.json could not be read/],
		[
			{
				"after.json": JSON.stringify(
					snapshot({ schema_version: "20270101000000" }),
				),
			},
			/schema version changed/,
		],
		[{ "data.sql": `${DATA.slice(0, 3).join("\n")}\n` }, /cut short/],
	]) {
		const directory = dumpFolder(overrides);
		try {
			const floor = pattern.source.includes("floor")
				? []
				: ["--min-public-tables", "1"];
			const result = run([
				"write",
				"--dir",
				directory,
				"--system",
				"p1",
				"--stamp",
				STAMP,
				...floor,
			]);
			assert.equal(result.status, 1, result.output);
			assert.match(result.output, pattern);
			assert.ok(!existsSync(join(directory, MANIFEST_FILE)));
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	}
});

test("same-schema: exit 0 for the same version, 3 for another, 1 for an unreadable file, 2 for a wrong call", () => {
	const directory = mkdtempSync(join(tmpdir(), "backup-schema-"));
	try {
		const a = join(directory, "a.json");
		const b = join(directory, "b.json");
		const c = join(directory, "c.json");
		writeFileSync(a, JSON.stringify(snapshot()));
		writeFileSync(b, JSON.stringify(snapshot({ taken_at: "later" })));
		writeFileSync(
			c,
			JSON.stringify(snapshot({ schema_version: "20270101000000" })),
		);
		assert.equal(run(["same-schema", a, b]).status, 0);
		const changed = run(["same-schema", a, c]);
		assert.equal(changed.status, 3);
		assert.match(changed.output, /schema version changed/);
		assert.equal(
			run(["same-schema", a, join(directory, "none.json")]).status,
			1,
		);
		assert.equal(run(["same-schema", a]).status, 2);
		assert.equal(run(["write", "--dir", directory]).status, 2);
		assert.equal(run([]).status, 2);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
