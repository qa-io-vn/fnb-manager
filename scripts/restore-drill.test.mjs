// node --test scripts/restore-drill.test.mjs: the restore drills' rules (#352, operations.md 4.10), without Docker.
// Techniques: equivalence partitions of the arguments (missing, unknown, a flag without its value, a system id that
// is not one); a decision table of the refusals (the build machine's port base 543, a malformed base, the repository
// or a folder inside it, a file, a folder that is not empty); boundary values of the parts (one file, contiguous
// parts from any part, a gap, a folder of two backups) and of the file's start (empty, not an age file); the config
// rewrite checked against the repository's own config.toml; equivalence partitions and security cases of what a
// failed restore may print (ERROR and FATAL lines only, no DETAIL or CONTEXT, a quoted value at the end hidden); a
// decision table of the verdict (the counts, the system id, the manifest's counts, files, history, policies and
// jobs, --expect) and of its wording (PASS, FAIL, "not compared with production"); the wiring of the scripts that
// run inside the container (terse psql, one transaction, the count query word for word); and the drill's own flow
// before a stack exists and around a stack that does not start, with the Supabase CLI replaced by a function.
// The steps inside a database container are run for real by scripts/restore-drill-docker.test.mjs.

import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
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
	encryptChunks,
	generateIdentity,
	identityToRecipient,
	parseRecipients,
} from "./age-node.mjs";
import {
	backupParts,
	COUNT_QUERY,
	DEFAULT_PORT_BASE,
	drill,
	drillConfig,
	PROJECT_ID,
	parseArgs,
	refusal,
} from "./restore-drill.mjs";
import {
	backupProblem,
	CONTAINER,
	changedFiles,
	errorLines,
	expectText,
	judge,
	STACK_CONTAINER,
	tagged,
	verdictBox,
} from "./restore-drill-core.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ASSETS = join(ROOT, "scripts", "restore-drill");
const asset = (name) =>
	readFileSync(join(ASSETS, name), "utf8").replace(/\r\n/g, "\n");
const required = [
	"--backup",
	"b.age",
	"--identity",
	"key.txt",
	"--system",
	"p1",
	"--stack-dir",
];

test("the arguments: four are required, a flag needs its value, nothing unknown, the system is a system id", () => {
	const options = parseArgs([...required, "drill"]);
	assert.equal(options.portBase, DEFAULT_PORT_BASE);
	assert.equal(
		options.age,
		undefined,
		"scripts/age-node.mjs decrypts unless --age names a command",
	);
	assert.equal(options.system, "p1");
	assert.equal(options.keepStack, false);
	assert.equal(parseArgs([...required, "d", "--keep-stack"]).keepStack, true);
	assert.equal(parseArgs([...required, "d", "--age", "age"]).age, "age");
	assert.throws(
		() => parseArgs(["--backup", "b.age", "--identity", "k", "--system", "p1"]),
		/--stack-dir is required/,
	);
	assert.throws(
		() =>
			parseArgs(["--backup", "b.age", "--identity", "k", "--stack-dir", "d"]),
		/--system is required/,
	);
	for (const system of ["p0", "P1", "1", "p100", "p1;"]) {
		assert.throws(
			() =>
				parseArgs([
					"--backup",
					"b",
					"--identity",
					"k",
					"--stack-dir",
					"d",
					"--system",
					system,
				]),
			/--system must be a system id/,
			system,
		);
	}
	assert.throws(() => parseArgs([...required]), /--stack-dir needs a value/);
	assert.throws(() => parseArgs([...required, "--port-base"]), /needs a value/);
	assert.throws(
		() => parseArgs([...required, "d", "--yes"]),
		/unknown argument --yes/,
	);
});

test("the drill refuses the build machine's stack, the repository and a used folder", () => {
	const scratch = mkdtempSync(join(tmpdir(), "drill-refusal-"));
	try {
		const ok = { portBase: "569", stackDir: join(scratch, "new") };
		assert.equal(refusal(ok), null);
		assert.equal(refusal({ ...ok, portBase: "568" }), null);
		assert.match(refusal({ ...ok, portBase: "543" }) ?? "", /real tenant/);
		for (const portBase of ["54", "5430", "099", "700", "abc", ""]) {
			assert.match(
				refusal({ ...ok, portBase }) ?? "",
				/three digits/,
				portBase,
			);
		}
		assert.match(
			refusal({ ...ok, stackDir: ROOT }) ?? "",
			/outside the repository/,
		);
		assert.match(
			refusal({ ...ok, stackDir: join(ROOT, "supabase", "drill") }) ?? "",
			/outside the repository/,
		);
		const used = join(scratch, "used");
		mkdirSync(used);
		writeFileSync(join(used, "x"), "");
		assert.match(refusal({ ...ok, stackDir: used }) ?? "", /new or empty/);
		assert.match(
			refusal({ ...ok, stackDir: join(used, "x") }) ?? "",
			/not a folder/,
		);
		mkdirSync(join(scratch, "empty"));
		assert.equal(refusal({ ...ok, stackDir: join(scratch, "empty") }), null);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});

test("a backup's parts are found in order from any part or the folder, and a gap is refused", () => {
	const dir = mkdtempSync(join(tmpdir(), "drill-parts-"));
	try {
		const name = "backup-20261203T050000Z.tar.gz.age";
		const single = join(dir, "single");
		mkdirSync(single);
		writeFileSync(join(single, name), "x");
		assert.deepEqual(backupParts(join(single, name)), [join(single, name)]);
		assert.deepEqual(backupParts(single), [join(single, name)]);

		const parts = join(dir, "parts");
		mkdirSync(parts);
		for (const part of ["002", "000", "001"])
			writeFileSync(join(parts, `${name}.part-${part}`), part);
		const expected = ["000", "001", "002"].map((part) =>
			join(parts, `${name}.part-${part}`),
		);
		assert.deepEqual(backupParts(join(parts, `${name}.part-001`)), expected);
		assert.deepEqual(backupParts(parts), expected);

		const gap = join(dir, "gap");
		mkdirSync(gap);
		for (const part of ["000", "002"])
			writeFileSync(join(gap, `${name}.part-${part}`), part);
		assert.throws(() => backupParts(gap), /part 001 is missing/);

		const two = join(dir, "two");
		mkdirSync(two);
		writeFileSync(join(two, name), "x");
		writeFileSync(join(two, "backup-20261126T050000Z.tar.gz.age"), "y");
		assert.throws(() => backupParts(two), /exactly one backup/);
		assert.throws(() => backupParts(join(dir, "absent")), /not found/);
		mkdirSync(join(dir, "none"));
		assert.throws(() => backupParts(join(dir, "none")), /holds no backup file/);

		// The file's start (boundary values): empty, one byte short of an age file's first line, that line, a gzip archive.
		const file = join(dir, "start.age");
		for (const [bytes, problem] of [
			["", /the backup is empty/],
			["age-encryption.org/v", /does not start like an age file/],
			["age-encryption.org/v1", null],
			["age-encryption.org/v1\n-> X25519 abc\n", null],
			[Buffer.from([0x1f, 0x8b, 8, 0]), /does not start like an age file/],
		]) {
			writeFileSync(file, bytes);
			if (problem === null) assert.equal(backupProblem([file]), null);
			else assert.match(backupProblem([file]) ?? "", problem);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the drill stack's config moves every port of the repository's config and turns the seed off", () => {
	const source = readFileSync(join(ROOT, "supabase", "config.toml"), "utf8");
	const config = drillConfig(source, "569");
	assert.match(config, new RegExp(`^project_id = "${PROJECT_ID}"$`, "m"));
	assert.doesNotMatch(config, /\b543\d\d\b/);
	assert.match(config, /^port = 56922$/m);
	assert.match(config, /\[db\.seed\][^[]*enabled = false/);
	assert.throws(
		() => drillConfig("[api]\nport = 8000\n", "569"),
		/expected shape/,
	);
	// The only containers the steps write to: the drill's own, and the database of the drill's own stack.
	assert.equal(STACK_CONTAINER, `supabase_db_${PROJECT_ID}`);
	assert.equal(CONTAINER, PROJECT_ID);
});

test("what a failed restore may print (security): ERROR and FATAL lines only, with a quoted value at their end hidden", () => {
	// A real psql log of a failing COPY at default verbosity: the row is in DETAIL and CONTEXT.
	const log = [
		"SET",
		'psql:<stdin>:12: ERROR:  null value in column "phone" of relation "drill_people" violates not-null constraint',
		"DETAIL:  Failing row contains (2, null, MARKER-NOTE-second-row).",
		'CONTEXT:  COPY drill_people, line 2: "2\t\\N\tMARKER-NOTE-second-row"',
		"LINE 1: insert into x values ('MARKER-in-a-statement')",
		"NOTICE:  something else MARKER-notice",
		"psql:<stdin>:13: FATAL:  terminating connection due to administrator command",
	].join("\n");
	assert.deepEqual(errorLines(log), [
		'ERROR:  null value in column "phone" of relation "drill_people" violates not-null constraint',
		"FATAL:  terminating connection due to administrator command",
	]);
	// Messages that carry a piece of the input themselves, terse or not: the piece is hidden, the names stay.
	const cases = [
		[
			'ERROR:  invalid input syntax for type uuid: "MARKER-value"',
			'ERROR:  invalid input syntax for type uuid: "<value hidden>"',
		],
		[
			'ERROR:  invalid input value for enum "public"."order_status": "MARKER"',
			'ERROR:  invalid input value for enum "public"."order_status": "<value hidden>"',
		],
		[
			'ERROR:  syntax error at or near "MARKER"',
			'ERROR:  syntax error at or near "<value hidden>"',
		],
		[
			'ERROR:  date/time field value out of range: "MARKER with "quotes" inside"',
			'ERROR:  date/time field value out of range: "<value hidden>"',
		],
		[
			'ERROR:  duplicate key value violates unique constraint "stores_pkey"',
			'ERROR:  duplicate key value violates unique constraint "stores_pkey"',
		],
		[
			'ERROR:  relation "public.drill_added_later" does not exist',
			'ERROR:  relation "public.drill_added_later" does not exist',
		],
		[
			"ERROR:  escape \u001b[31m and tab\there",
			"ERROR:  escape ?[31m and tab?here",
		],
	];
	for (const [line, shown] of cases) {
		assert.deepEqual(errorLines(`psql:<stdin>:3: ${line}`), [shown], line);
	}
	for (const said of [
		errorLines(log),
		...cases.map(([line]) => errorLines(line)),
	]) {
		assert.ok(!said.join("\n").includes("MARKER"), said.join("\n"));
	}
	// At most five lines of 300 characters; a log without an error gives nothing.
	const many = Array.from(
		{ length: 9 },
		(_, index) => `ERROR:  number ${index} ${"x".repeat(400)}`,
	);
	assert.equal(errorLines(many.join("\n")).length, 5);
	assert.ok(errorLines(many.join("\n")).every((line) => line.length === 300));
	assert.deepEqual(errorLines("COPY 3\nSET\n"), []);
	assert.deepEqual(errorLines(undefined), []);
	assert.deepEqual(
		tagged("FILE|a.sql|3|abc\nnoise\nFILE|b.sql|4|def\nRESULT|x=1\n", "FILE"),
		[
			["a.sql", "3", "abc"],
			["b.sql", "4", "def"],
		],
	);
});

test("the scripts that run inside the container: terse psql in one transaction, triggers off before every data file, the count query word for word", () => {
	const restoreSh = asset("restore.sh");
	assert.match(
		restoreSh,
		/\| psql -U supabase_admin -d postgres -X -q -At -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction > restore\.log 2>&1/,
	);
	// What leaves the container of a failed restore: ERROR and FATAL lines, nothing else of the log.
	assert.match(
		restoreSh,
		/grep -E '\(ERROR\|FATAL\):' restore\.log \| head -5/,
	);
	const commands = (text) =>
		text
			.split("\n")
			.filter((line) => !line.trimStart().startsWith("#"))
			.join("\n");
	assert.doesNotMatch(commands(restoreSh), /DETAIL|CONTEXT/);
	const order = [
		"cat roles.sql schema.sql",
		"echo 'SET session_replication_role = replica;'\n\tcat data.sql",
		"echo 'SET session_replication_role = replica;'\n\t\tcat auth-data.sql",
		"echo 'SET session_replication_role = replica;'\n\t\tcat migrations.sql",
		"cat policies.sql",
	];
	const at = order.map((piece) => restoreSh.indexOf(piece));
	assert.ok(
		at.every(
			(position, index) => position > (index === 0 ? -1 : at[index - 1]),
		),
		`roles and schema, data, an older backup's auth data, the migration history, the policies: ${at}`,
	);
	// An older backup's auth rows are added only when the data dump has none.
	assert.match(
		restoreSh,
		/if \[ -f auth-data\.sql \] && ! grep -q -E '\^COPY "auth"\\\.' data\.sql; then/,
	);
	for (const name of ["platform.sh", "verify.sh"]) {
		assert.match(asset(name), /-v VERBOSITY=terse/, name);
		assert.doesNotMatch(commands(asset(name)), /DETAIL|CONTEXT/, name);
	}
	// The pg_cron jobs are applied only where verify.sh is told to, which only the Docker drill does.
	assert.match(
		asset("verify.sh"),
		/if \[ "\$APPLY_CRON" = "1" \] && \[ -s cron-jobs\.sql \]; then apply_cron=1; fi/,
	);
	// verify.sql counts what COUNT_QUERY counts in production, so --expect and --counts-out compare like with like.
	const query = COUNT_QUERY.replace(/;$/, "").replace(
		"'{}'::json)\n",
		"'{}'::json) as counts\n",
	);
	assert.ok(
		asset("verify.sql").includes(query),
		"the count query of verify.sql is COUNT_QUERY",
	);
	assert.match(COUNT_QUERY, /table_schema in \('public', 'app'\)/);
	assert.match(COUNT_QUERY, /table_name = 'users'/);
});

test("--expect is the count query's JSON and nothing else (equivalence partitions)", () => {
	assert.equal(
		expectText('{\n\t"public.stores": 3,\n\t"auth.users": 0\n}\n'),
		'{"public.stores":3,"auth.users":0}',
	);
	for (const [text, problem] of [
		["not json", /is not JSON/],
		["[]", /table names with whole numbers/],
		["{}", /table names with whole numbers/],
		['{"public.stores": "3"}', /table names with whole numbers/],
		['{"public.stores": -1}', /table names with whole numbers/],
		['{"public.stores": 1.5}', /table names with whole numbers/],
		['{"stores": 1}', /table names with whole numbers/],
		['{"public.x\'; drop table y; --": 1}', /table names with whole numbers/],
		["null", /table names with whole numbers/],
	]) {
		assert.throws(() => expectText(text), problem, text);
	}
});

const FILES = {
	"roles.sql": { bytes: 10, sha256: "a".repeat(64) },
	"schema.sql": { bytes: 20, sha256: "b".repeat(64) },
	"data.sql": { bytes: 30, sha256: "c".repeat(64) },
	"migrations.sql": { bytes: 40, sha256: "d".repeat(64) },
	"storage-schema.sql": { bytes: 50, sha256: "e".repeat(64) },
	"platform-schema.sql": { bytes: 60, sha256: "f".repeat(64) },
	"cron-jobs.sql": { bytes: 70, sha256: "0".repeat(64) },
};
const MANIFEST = {
	manifest: 1,
	system_id: "p1",
	schema_version: "20261207100000",
	storage_policies: 6,
	cron_jobs: 7,
	counts: { before: {}, after: {} },
	files: FILES,
	missing: [],
};
const FACTS = {
	tables: "254",
	dumped: "7601",
	restored: "7601",
	different: "0",
	expect_diffs: "0",
	official_tables: "215",
	official_rows: "5951",
	manifest_compared: "254",
	manifest_diffs: "0",
	storage_policies: "6",
	cron_jobs: "7",
	migrations: "220",
	system: "p1",
	schema_version: "20261207100000",
};

function verdictOf({
	facts = {},
	manifest = MANIFEST,
	files = FILES,
	options = {},
}) {
	return judge({
		facts: { ...FACTS, ...facts },
		archive: { manifest, files },
		options: { system: "p1", flavour: "docker", ...options },
		policies: 6,
	});
}

test("the verdict (decision table): each thing that differs is a reason to fail, and nothing else is", () => {
	assert.deepEqual(verdictOf({}).reasons, []);
	assert.deepEqual(verdictOf({}).compared, [
		"the backup's manifest (counts taken when it was dumped): 254 table(s), 0 different",
	]);
	// what differs → the reason
	const cases = [
		[{ facts: { tables: "0" } }, /the dump holds no table/],
		[
			{ facts: { restored: "0" } },
			/no row was restored: an empty backup is not a backup/,
		],
		[
			{ facts: { different: "2" } },
			/2 table\(s\) hold other row counts than the dump/,
		],
		[{ facts: { official_tables: "0" } }, /no table in public or app/],
		[
			{ facts: { system: "p2" } },
			/the restored copy is system p2, not p1: this is another system's backup/,
		],
		[{ facts: { system: "-" } }, /does not say which system it is/],
		[{ facts: { system: "p1'; drop" } }, /does not say which system it is/],
		[
			{ manifest: { ...MANIFEST, system_id: "p2" } },
			/the manifest says system p2, not p1/,
		],
		[
			{ facts: { manifest_diffs: "3" } },
			/3 table\(s\) differ from the counts taken when the backup was made/,
		],
		[
			{
				files: { ...FILES, "data.sql": { bytes: 31, sha256: "c".repeat(64) } },
			},
			/not the files the manifest recorded \(size or hash differs\): data\.sql/,
		],
		[
			{
				files: {
					...FILES,
					"schema.sql": { bytes: 20, sha256: "9".repeat(64) },
				},
			},
			/size or hash differs\): schema\.sql/,
		],
		[
			{ manifest: { ...MANIFEST, missing: ["cron-jobs.sql"] } },
			/the backup was stored without: cron-jobs\.sql/,
		],
		[
			{ facts: { schema_version: "20261101000000" } },
			/the restored migration history ends at 20261101000000, the manifest says 20261207100000/,
		],
		[
			{ facts: { schema_version: "-" } },
			/history ends at nothing, the manifest says 20261207100000/,
		],
		[
			{ facts: { storage_policies: "5" } },
			/5 polic\(ies\) on storage tables after the restore, 6 when the backup was made/,
		],
		[
			{ facts: { cron_jobs: "0" } },
			/0 pg_cron job\(s\) after cron-jobs\.sql, 7 when the backup was made/,
		],
		[
			{ facts: { expect_diffs: "1" }, options: { expect: "counts.json" } },
			/1 table\(s\) differ from the production counts given with --expect/,
		],
	];
	for (const [change, reason] of cases) {
		const verdict = verdictOf(change);
		assert.equal(verdict.reasons.length, 1, JSON.stringify(change));
		assert.match(verdict.reasons[0], reason);
	}
	// Another system's backup given to this system's drill: the copy and the manifest both say so.
	assert.deepEqual(verdictOf({ options: { system: "p2" } }).reasons, [
		"the restored copy is system p1, not p2: this is another system's backup",
		"the manifest says system p1, not p2",
	]);
	// A stack would run the jobs, so its drill does not apply them and does not count them.
	assert.deepEqual(
		verdictOf({ facts: { cron_jobs: "0" }, options: { flavour: "stack" } })
			.reasons,
		[],
	);
	// A piece the archive does not hold is not compared: an archive without the history or the storage definitions.
	const {
		"migrations.sql": _history,
		"storage-schema.sql": _storage,
		...core
	} = FILES;
	assert.deepEqual(
		verdictOf({
			files: core,
			manifest: { ...MANIFEST, files: core },
			facts: { schema_version: "-", storage_policies: "0" },
		}).reasons,
		[],
	);
	// An archive made before the manifest existed: the counts, the system id and --expect are what is left.
	const old = verdictOf({
		manifest: null,
		facts: {
			manifest_compared: "-1",
			manifest_diffs: "-1",
			schema_version: "-",
		},
	});
	assert.deepEqual(old.reasons, []);
	assert.deepEqual(old.compared, []);
	assert.equal(old.schemaVersion, null);
	const expected = verdictOf({
		manifest: null,
		options: { expect: "counts.json" },
	});
	assert.deepEqual(expected.compared, [
		"the production counts given with --expect: 0 different",
	]);
	assert.deepEqual(changedFiles(FILES, MANIFEST), []);
	assert.deepEqual(changedFiles(core, MANIFEST), [
		"migrations.sql",
		"storage-schema.sql",
	]);
});

test("the verdict's wording: a PASS that was compared with nothing says so inside the box", () => {
	const box = (verdict) =>
		verdictBox({ verdict, seconds: 46, cleanup: "container removed" }).join(
			"\n",
		);
	const passed = box(verdictOf({}));
	assert.match(passed, /RESTORE DRILL: PASS {3}\(46 s; container removed\)/);
	assert.match(
		passed,
		/the restored copy says: system p1, schema 20261207100000/,
	);
	assert.match(passed, /compared with the backup's manifest/);
	assert.doesNotMatch(passed, /NOT COMPARED/);

	const alone = box(
		verdictOf({ manifest: null, facts: { schema_version: "-" } }),
	);
	assert.match(alone, /RESTORE DRILL: PASS/);
	assert.match(
		alone,
		/NOT COMPARED WITH PRODUCTION: the archive has no manifest and no --expect was given\./,
	);
	assert.match(
		alone,
		/This PASS shows only that the backup decrypts and restores, not that it is complete\./,
	);
	assert.match(alone, /schema unknown \(no migration history restored\)/);

	const failed = box(verdictOf({ facts: { system: "p2", different: "1" } }));
	assert.match(failed, /RESTORE DRILL: FAIL/);
	assert.match(
		failed,
		/\n {2}- 1 table\(s\) hold other row counts than the dump\n {2}- the restored copy is system p2, not p1/,
	);
	assert.doesNotMatch(failed, /This PASS/);
	// A failure before anything was restored has nothing to say about the copy.
	const early = verdictBox({
		verdict: {
			reasons: ["decryption failed: this key file does not open the backup"],
		},
		seconds: 1,
		cleanup: "no container was started",
	}).join("\n");
	assert.match(
		early,
		/FAIL {3}\(1 s; no container was started\)\n {2}- decryption failed/,
	);
	assert.doesNotMatch(early, /restored copy says|NOT COMPARED/);
});

function sealedBackup(dir, identity, bytes) {
	const file = join(dir, "backup-20261207T192300Z.tar.gz.age");
	let at = 0;
	const read = (wanted) => {
		const piece = bytes.subarray(at, at + wanted);
		at += piece.length;
		return piece;
	};
	writeFileSync(
		file,
		Buffer.concat([
			...encryptChunks(read, parseRecipients(identityToRecipient(identity))),
		]),
	);
	return file;
}

test("the drill's flow around the stack (state transitions): nothing starts for a wrong key, and a stack that does not start is stopped", async () => {
	const dir = mkdtempSync(join(tmpdir(), "drill flow "));
	try {
		const [right, wrong] = [generateIdentity(), generateIdentity()];
		writeFileSync(join(dir, "right.txt"), `${right}\n`);
		writeFileSync(join(dir, "wrong.txt"), `# another key\n${wrong}\n`);
		const gzip = Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3, 1, 2, 3]);
		const backup = sealedBackup(dir, right, gzip);
		mkdirSync(join(dir, "text"));
		const notArchive = sealedBackup(
			join(dir, "text"),
			right,
			Buffer.from("just text"),
		);
		const calls = [];
		const said = [];
		const run = (overrides, startStatus = 1) =>
			drill(
				{
					backup,
					identity: join(dir, "right.txt"),
					system: "p1",
					stackDir: join(dir, `stack-${calls.length}-${said.length}`),
					portBase: "569",
					keepStack: false,
					...overrides,
				},
				{
					stack: async (args) => {
						calls.push(args[0]);
						return { status: args[0] === "start" ? startStatus : 0 };
					},
					docker: "no-docker-is-called-here",
					say: (line) => said.push(line),
				},
			);
		// Before a stack exists: each of these stops the drill, and the CLI is never called.
		const early = [
			[
				{ identity: join(dir, "wrong.txt") },
				/this key does not open the file: it was encrypted to another key/,
			],
			[
				{ identity: join(dir, "absent.txt") },
				/the identity file could not be read/,
			],
			[
				{ backup: notArchive },
				/what is inside is not the gzip archive the workflow makes/,
			],
			[{ backup: join(dir, "right.txt") }, /does not start like an age file/],
			[{ backup: join(dir, "none.age") }, /the backup was not found/],
			[{ portBase: "543" }, /real tenant/],
			[{ stackDir: join(ROOT, "drill") }, /outside the repository/],
		];
		for (const [overrides, problem] of early) {
			await assert.rejects(run(overrides), (error) => {
				assert.match(error.message, problem);
				assert.ok(
					!error.message.includes(right) && !error.message.includes(wrong),
				);
				return true;
			});
		}
		writeFileSync(join(dir, "expect.json"), "[1, 2]");
		await assert.rejects(
			run({ expect: join(dir, "expect.json") }),
			/table names with whole numbers/,
		);
		assert.deepEqual(calls, [], "no stack was started");
		assert.deepEqual(said, [], "nothing was printed");

		// The key opens the backup, the stack does not start: the drill fails, says so, and stops what it began.
		const stackDir = join(dir, "the stack");
		const passed = await run({ stackDir });
		assert.equal(passed, false);
		assert.deepEqual(calls, ["start", "stop"]);
		const text = said.join("\n");
		assert.match(text, /RESTORE DRILL: FAIL/);
		assert.match(
			text,
			/- the drill's stack did not start \(supabase start, exit 1\)/,
		);
		assert.match(
			text,
			/stack stopped, and the decrypted dump gone with its volume/,
		);
		assert.ok(!text.includes(right), "no key in the output");
		// The stack's folder holds its config and nothing of the backup: the plain dump never touches this disk.
		assert.ok(existsSync(join(stackDir, "supabase", "config.toml")));
		assert.ok(!existsSync(join(stackDir, "work")));
		// --keep-stack leaves a started stack; one that never started is not "kept".
		calls.length = 0;
		said.length = 0;
		await run({ keepStack: true });
		assert.deepEqual(calls, ["start"]);
		assert.match(said.join("\n"), /stack KEPT on request/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
