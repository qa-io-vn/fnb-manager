// node --test scripts/backup-manifest.test.mjs: the weekly backup's manifest (backup.yml, operations.md 4.10).
// Techniques: a decision table of two snapshots (same system and version, another version, an unknown version on
// one side, another system); equivalence partitions of the data dump's lines (a header, a row, a row that looks like
// a header, the end marker, a block that never ends); boundary values of the floor of public tables (one under, at,
// one over); a decision table of the dump folder (each core file missing or empty, each extra piece missing); error
// guessing for a snapshot of another system and for a file that is not a snapshot; and the command line run for real
// in a temporary folder (exit codes 0, 1, 2 and 3, the manifest written, the snapshots removed, `missing=` and
// `incomplete=` written for the workflow, no row count in the output). A decision table of the tables without a rows
// block (the application's own, the four platform tables a recovery needs, any other platform table; rows before,
// after or never); equivalence partitions of the recipients text; and error guessing for a start through a linked
// folder, which once did nothing and answered exit 0.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { recipientFingerprint } from "./age-node.mjs";
import {
	buildManifest,
	CORE_FILES,
	copyBlocks,
	describeRecipients,
	EXTRA_FILES,
	incompleteLine,
	MANIFEST_FILE,
	MIN_PUBLIC_TABLES,
	parseSnapshot,
	RECOVERY_TABLES,
	schemaVerdict,
} from "./backup-manifest.mjs";

// Two public keys of test identities that protect nothing (the first is the one scripts/age-node.test.mjs checks
// against the reference implementation).
const RECIPIENT =
	"age1g24p08hr40yxpw4lp9j6quv7m65cetaqwnfjkz5g4sfjlxhcpe8qcdg5v7";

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

test("the data dump's tables are read from its COPY headers, an empty table included, a row that looks like a header not (equivalence partitions)", async () => {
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

test("a data dump that ends inside a table's rows is refused as cut short (error guessing)", async () => {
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
			schemas: { public: 2, app: 1, auth: 1 },
			tables: [
				"public.stores",
				"public.empty",
				"app.system_info",
				"auth.users",
			],
		},
		tools: { supabase_cli: "3.0.0", age: "1.1.1", node: "v22.0.0" },
		minPublicTables: 2,
		...overrides,
	};
}

test("the manifest holds the system, the stamp, both counts, the rights, the tools and what is missing (equivalence partitions)", () => {
	const manifest = buildManifest(
		inputs({
			after: snapshot({
				taken_at: "2026-12-07T19:24:10.000Z",
				counts: {
					"public.stores": 4,
					"app.system_info": 1,
					"auth.users": 4,
				},
				privileges: { anon: { functions: 0, digest: "aa" } },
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
	assert.deepEqual(manifest.copy_blocks, { public: 2, app: 1, auth: 1 });
	assert.deepEqual(manifest.missing, []);
	assert.deepEqual(manifest.tables_without_rows_block, []);
	assert.equal(manifest.tools.age, "1.1.1");
	// The rights are the LAST snapshot's, and a snapshot that could not read them records null, never a guess.
	assert.deepEqual(manifest.privileges, {
		anon: { functions: 0, digest: "aa" },
	});
	assert.equal(buildManifest(inputs()).privileges, null);
	assert.equal(buildManifest(inputs()).recipients, null);
	const recipients = { count: 1, fingerprints: ["0123456789ab"] };
	assert.deepEqual(
		buildManifest(inputs({ recipients })).recipients,
		recipients,
	);
});

test("which keys a backup is encrypted to (equivalence partitions): a count and short fingerprints, never a key (security)", () => {
	const one = describeRecipients(`${RECIPIENT}\n`);
	assert.deepEqual(one, {
		count: 1,
		fingerprints: [recipientFingerprint(RECIPIENT)],
	});
	assert.match(one.fingerprints[0], /^[0-9a-f]{12}$/);
	assert.ok(!JSON.stringify(one).includes("age1"));
	// Comments and empty lines are no keys; a repeated key is counted as often as age would encrypt to it.
	const two = describeRecipients(
		`# the owner\n${RECIPIENT}\r\n\n# a second copy\n${RECIPIENT}\n`,
	);
	assert.equal(two.count, 2);
	assert.deepEqual(describeRecipients(""), { count: 0, fingerprints: [] });
	assert.deepEqual(describeRecipients(undefined), {
		count: 0,
		fingerprints: [],
	});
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

test("a table that held rows but has no rows block in the dump is named (decision table): the application's own and the four a recovery needs; an empty one and any other platform table are not", () => {
	const counts = {
		"public.stores": 3,
		"public.lost": 5,
		"public.never_filled": 0,
		"app.also_lost": 1,
		"auth.schema_migrations": 70,
		"auth.users": 50,
		"auth.identities": 50,
		"auth.sessions": 9,
		"storage.buckets": 2,
		"storage.objects": 300,
		"storage.migrations": 40,
	};
	const manifest = buildManifest(
		inputs({
			before: snapshot({ counts }),
			after: snapshot({ counts }),
			blocks: {
				schemas: { public: 2, app: 1 },
				tables: ["public.stores", "public.empty", "app.system_info"],
			},
		}),
	);
	assert.deepEqual(manifest.tables_without_rows_block, [
		"app.also_lost",
		"auth.identities",
		"auth.users",
		"public.lost",
		"storage.buckets",
		"storage.objects",
	]);
	assert.deepEqual(RECOVERY_TABLES, [
		"auth.users",
		"auth.identities",
		"storage.buckets",
		"storage.objects",
	]);
	// With their blocks in the dump nothing is named, whatever the other platform tables hold.
	const whole = buildManifest(
		inputs({
			before: snapshot({
				counts: { ...counts, "public.lost": 0, "app.also_lost": 0 },
			}),
			after: snapshot({
				counts: { ...counts, "public.lost": 0, "app.also_lost": 0 },
			}),
			blocks: {
				schemas: { public: 2, app: 1, auth: 2, storage: 2 },
				tables: ["public.stores", "app.system_info", ...RECOVERY_TABLES],
			},
		}),
	);
	assert.deepEqual(whole.tables_without_rows_block, []);
	// Rows on one side only: a table filled, or emptied, while the dump ran is still one that held rows.
	const filled = buildManifest(
		inputs({
			before: snapshot({ counts: { "public.stores": 3, "auth.users": 0 } }),
			after: snapshot({
				counts: { "public.stores": 3, "auth.users": 0, "public.new_one": 2 },
			}),
			blocks: { schemas: { public: 2 }, tables: ["public.stores"] },
		}),
	);
	assert.deepEqual(filled.tables_without_rows_block, ["public.new_one"]);
	const emptied = buildManifest(
		inputs({
			before: snapshot({
				counts: { "public.stores": 3, "storage.objects": 1 },
			}),
			after: snapshot({ counts: { "public.stores": 3, "storage.objects": 0 } }),
			blocks: { schemas: { public: 2 }, tables: ["public.stores"] },
		}),
	);
	assert.deepEqual(emptied.tables_without_rows_block, ["storage.objects"]);
});

test("the incomplete line for the workflow (boundary values of its length; security): plain names only, at most twelve, the rest counted", () => {
	assert.equal(incompleteLine([]), "");
	assert.equal(incompleteLine(["auth.users"]), "1 table(s): auth.users");
	const many = Array.from({ length: 13 }, (_, index) => `public.t${index}`);
	assert.equal(
		incompleteLine(many.slice(0, 12)),
		`12 table(s): ${many.slice(0, 12).join(", ")}`,
	);
	assert.equal(
		incompleteLine(many),
		`13 table(s): ${many.slice(0, 12).join(", ")}, and 1 more`,
	);
	assert.equal(
		incompleteLine(many, 2),
		"13 table(s): public.t0, public.t1, and 11 more",
	);
	// A table's name is data from the database: one that could write a second output line, or a workflow command,
	// is counted and not printed.
	const hostile = incompleteLine([
		"public.fine",
		"public.x\nfile=stolen",
		"public.::error::x",
		"public.a b",
	]);
	assert.equal(hostile, "4 table(s): public.fine, and 3 more");
	assert.doesNotMatch(hostile, /\n|::|stolen/);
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

test("write (equivalence partition: a dump with a missing piece): the manifest is written, the snapshots are removed, missing= reaches the workflow, and no row count or key is printed (security)", () => {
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
				BACKUP_AGE_RECIPIENT: `${RECIPIENT}\n`,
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
			"missing=migrations.sql cron-jobs.sql\nincomplete=\n",
		);
		assert.deepEqual(manifest.recipients, {
			count: 1,
			fingerprints: [recipientFingerprint(RECIPIENT)],
		});
		assert.ok(
			!readFileSync(join(directory, MANIFEST_FILE), "utf8").includes("age1"),
		);
		assert.doesNotMatch(result.output, /age1|::error::/);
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

test("write (decision table of the dump folder): a complete dump writes an empty missing= and incomplete=, and a refused dump writes no manifest (exit 1)", () => {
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
		assert.equal(readFileSync(output, "utf8"), "missing=\nincomplete=\n");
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

test("write, a dump that is not whole (decision table; the reviewer's two cases): the manifest is still written, incomplete= names the tables for the workflow's last step, and an error line is printed", () => {
	const head = "SET session_replication_role = replica;";
	const block = (name) => {
		const [schema, table] = name.split(".");
		return [`COPY "${schema}"."${table}" ("id") FROM stdin;`, "1", "\\."];
	};
	const publicTables = Array.from(
		{ length: 254 },
		(_, index) => `public.t${String(index).padStart(3, "0")}`,
	);
	const platform = {
		"auth.users": 50,
		"auth.identities": 50,
		"storage.objects": 300,
		"auth.sessions": 7,
	};
	const counts = {
		...Object.fromEntries(publicTables.map((name) => [name, 5])),
		...platform,
	};
	const snapshots = {
		"before.json": JSON.stringify(snapshot({ counts })),
		"after.json": JSON.stringify(snapshot({ counts })),
	};
	const dumpOf = (tables) =>
		`${[head, ...tables.flatMap(block), "RESET ALL;"].join("\n")}\n`;
	const cases = [
		// 120 of the 254 public tables that held rows: the stream ended between two blocks.
		[
			"a stream that ended between two blocks",
			dumpOf([...publicTables.slice(0, 120), ...Object.keys(platform)]),
			/^incomplete=134 table\(s\): public\.t120, public\.t121, .*public\.t131, and 122 more$/m,
		],
		// Every public table, but no rows of the logins and the files: a CLI that stopped dumping auth and storage.
		[
			"no rows of auth and storage",
			dumpOf(publicTables),
			/^incomplete=3 table\(s\): auth\.identities, auth\.users, storage\.objects$/m,
		],
		// Control: everything there.
		[
			"a whole dump",
			dumpOf([...publicTables, ...Object.keys(platform)]),
			/^incomplete=$/m,
		],
	];
	for (const [label, data, expected] of cases) {
		const directory = dumpFolder({ "data.sql": data, ...snapshots });
		const output = join(directory, "github-output");
		writeFileSync(output, "");
		try {
			const result = run(
				["write", "--dir", directory, "--system", "p1", "--stamp", STAMP],
				{ GITHUB_OUTPUT: output },
			);
			// Exit 0: the backup is stored first, and the workflow's last step makes the leg red.
			assert.equal(result.status, 0, `${label}: ${result.output}`);
			assert.ok(existsSync(join(directory, MANIFEST_FILE)), label);
			const written = readFileSync(output, "utf8");
			assert.match(written, expected, label);
			assert.match(written, /^missing=$/m, label);
			assert.equal(
				written.split("\n").length,
				3,
				`${label}: two lines, no more`,
			);
			const whole = label === "a whole dump";
			assert.equal(
				/::error::The data dump is not whole/.test(result.output),
				!whole,
				label,
			);
			// security: names of tables, never a row count
			assert.doesNotMatch(result.output, /\b(50|300)\b/, label);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	}
});

test("the floor counts blocks, not rows (boundary value, as documented): 120 public tables without a single row pass it, and nothing is called incomplete", () => {
	const tables = Array.from(
		{ length: 120 },
		(_, index) => `COPY "public"."t${index}" ("id") FROM stdin;\n\\.`,
	);
	const counts = Object.fromEntries(
		Array.from({ length: 120 }, (_, index) => [`public.t${index}`, 0]),
	);
	const directory = dumpFolder({
		"data.sql": `${tables.join("\n")}\n`,
		"before.json": JSON.stringify(snapshot({ counts })),
		"after.json": JSON.stringify(snapshot({ counts })),
	});
	try {
		const result = run([
			"write",
			"--dir",
			directory,
			"--system",
			"p1",
			"--stamp",
			STAMP,
		]);
		// An emptied database is not this script's to stop: the half-size rule of the push does that.
		assert.equal(result.status, 0, result.output);
		assert.doesNotMatch(result.output, /::error::/);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("recipients (equivalence partitions): the count and the fingerprints for the summary, exit 1 without a key, and no key in the output (security)", () => {
	const one = run(["recipients"], { BACKUP_AGE_RECIPIENT: `${RECIPIENT}\n` });
	assert.equal(one.status, 0);
	assert.equal(
		one.output,
		`1 public key(s), fingerprint: ${recipientFingerprint(RECIPIENT)}\n`,
	);
	assert.doesNotMatch(one.output, /age1/);
	for (const value of ["", "\n", "# only a comment\n"]) {
		const none = run(["recipients"], { BACKUP_AGE_RECIPIENT: value });
		assert.equal(none.status, 1);
		assert.match(none.output, /BACKUP_AGE_RECIPIENT holds no public key/);
	}
	assert.equal(run(["recipients", "extra"]).status, 2);
});

test("started through a linked folder the commands still run (error guessing): a manifest step that does nothing and exits 0 would pass every guard", () => {
	const directory = mkdtempSync(join(tmpdir(), "backup-manifest-link-"));
	try {
		const linked = join(directory, "linked scripts");
		symlinkSync(
			fileURLToPath(new URL(".", import.meta.url)),
			linked,
			"junction",
		);
		const start = (script, args, env = {}) => {
			const result = spawnSync(
				process.execPath,
				[join(linked, script), ...args],
				{
					encoding: "utf8",
					env: { ...process.env, GITHUB_OUTPUT: "", ...env },
				},
			);
			return {
				status: result.status,
				output: `${result.stdout}${result.stderr}`,
			};
		};
		// Each of these exits 0 without a word when the script does not notice that it was started.
		const missing = start("backup-manifest.mjs", [
			"same-schema",
			join(directory, "none-1.json"),
			join(directory, "none-2.json"),
		]);
		assert.equal(missing.status, 1, missing.output);
		assert.match(missing.output, /could not be read/);
		const write = start("backup-manifest.mjs", [
			"write",
			"--dir",
			join(directory, "no such folder"),
			"--system",
			"p1",
			"--stamp",
			STAMP,
		]);
		assert.equal(write.status, 1, write.output);
		assert.equal(start("backup-manifest.mjs", []).status, 2);
		const drill = start("restore-drill-docker.mjs", []);
		assert.equal(drill.status, 2, drill.output);
		assert.match(drill.output, /--backup is required|usage|needs/);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("same-schema (decision table of the exit code): 0 for the same version, 3 for another, 1 for an unreadable file, 2 for a wrong call", () => {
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
