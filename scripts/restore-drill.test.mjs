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
// Since the review of 2026-12-10 also: the five shapes in which a database message carries a value of a row
// (equivalence partitions of where the value stands; security); the restore's role, its three default-privilege
// lines and its rows filter (a decision table of a rows block: whose schema, empty or not), the filter run for real
// under awk; the privileges statement of verify.sql against the snapshot command's, word for word; a decision table
// of the three ways a drill ends (PASS, FAIL, RESTORED NOT COMPARED) with their exit codes; state transitions of the
// stack drill around its lock (started, locked or not, interrupted, stopped); and the recovery block of
// operations.md against restore.sh.
// The steps inside a database container are run for real by scripts/restore-drill-docker.test.mjs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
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
	GATEWAY_CONTAINER,
	lockStack,
	PROJECT_ID,
	parseArgs,
	refusal,
	STOP_COMMAND,
} from "./restore-drill.mjs";
import {
	backupProblem,
	CONTAINER,
	changedFiles,
	DrillFailure,
	EXIT_CODES,
	errorLines,
	expectText,
	judge,
	outcomeOf,
	recipientsLine,
	STACK_CONTAINER,
	stopClass,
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

test("the arguments (equivalence partitions): four are required, a flag needs its value, nothing unknown, the system is a system id", () => {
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

test("the drill refuses the build machine's stack, the repository and a used folder (decision table), and says how to stop a stack an earlier drill left", () => {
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
		// The folder of a drill that was killed: its stack may still run with the restored copy inside, so the
		// refusal says so and names the command that stops it.
		const left = join(scratch, "left");
		mkdirSync(join(left, "supabase"), { recursive: true });
		writeFileSync(join(left, "supabase", "config.toml"), "");
		const stale = refusal({ ...ok, stackDir: left }) ?? "";
		assert.match(
			stale,
			/--stack-dir holds the stack of an earlier drill, which may still be running with a restored copy inside: stop it first \(pnpm exec supabase stop --no-backup --workdir <that folder>\), then delete the folder or name a new one/,
		);
		assert.equal(STOP_COMMAND, "pnpm exec supabase stop --no-backup --workdir");
		assert.doesNotMatch(stale, /new or empty/);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});

test("a backup's parts are found in order from any part or the folder, and a gap is refused (boundary values)", () => {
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

test("the drill stack's config moves every port of the repository's config and turns the seed off (equivalence partitions of the config's lines)", () => {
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

test("a value of a row never leaves through a database message, wherever the message puts it (equivalence partitions of the place; security)", () => {
	// The shapes a tampered backup produced in the review, and their relatives: the value before the message's
	// end, in its middle, at its start, and a value that holds a line break (its quote never closes on this line).
	const cases = [
		[
			'ERROR:  value "900000000077700042" is out of range for type integer',
			'ERROR:  value "<value hidden>" is out of range for type integer',
		],
		[
			'ERROR:  invalid input syntax for type uuid: "LEAKMARKERA9',
			'ERROR:  invalid input syntax for type uuid: "<value hidden>"',
		],
		[
			'ERROR:  syntax error at or near "LEAKMARKER" at character 1',
			'ERROR:  syntax error at or near "<value hidden>" at character 1',
		],
		[
			'ERROR:  time zone "LEAKMARKER/Zone" not recognized',
			'ERROR:  time zone "<value hidden>" not recognized',
		],
		[
			'ERROR:  "1e999" is out of range for type double precision',
			'ERROR:  "<value hidden>" is out of range for type double precision',
		],
		// A value that holds quotes: hidden to the last quote of the line.
		[
			'ERROR:  value "LEAK" and "MARKER" is out of range for type bigint',
			'ERROR:  value "<value hidden>" is out of range for type bigint',
		],
		// What follows a value stays only when it is an ending a message is known to have.
		[
			'ERROR:  invalid input syntax for type integer: "12" LEAKMARKER after it',
			'ERROR:  invalid input syntax for type integer: "<value hidden>"',
		],
		[
			'ERROR:  value "x" is out of range for type integer LEAKMARKER',
			'ERROR:  value "<value hidden>"',
		],
		// A value that reads like a name, but stands where no catalog noun is before it.
		[
			'ERROR:  invalid input value for enum order_status: "leakmarker_name"',
			'ERROR:  invalid input value for enum order_status: "<value hidden>"',
		],
		// A catalog noun before a quoted piece that does not read like a name: hidden all the same.
		[
			'ERROR:  column "LEAK MARKER with spaces" does not exist',
			'ERROR:  column "<value hidden>"',
		],
		// The names a person needs stay: the table, the column, the constraint, a qualified name.
		[
			'ERROR:  null value in column "phone" of relation "drill_people" violates not-null constraint',
			'ERROR:  null value in column "phone" of relation "drill_people" violates not-null constraint',
		],
		[
			'ERROR:  insert or update on table "orders" violates foreign key constraint "orders_store_fkey"',
			'ERROR:  insert or update on table "orders" violates foreign key constraint "orders_store_fkey"',
		],
		[
			"ERROR:  permission denied for table buckets_vectors",
			"ERROR:  permission denied for table buckets_vectors",
		],
		[
			'ERROR:  type "public"."order_status" does not exist',
			'ERROR:  type "public"."order_status" does not exist',
		],
	];
	for (const [line, shown] of cases) {
		const said = errorLines(`psql:<stdin>:7: ${line}`);
		assert.deepEqual(said, [shown], line);
		assert.doesNotMatch(
			said.join("\n"),
			/LEAK|MARKER|leakmarker|900000000077700042|1e999/,
			line,
		);
	}
	// A failure psql reports without an ERROR line gets a class, never the line: the script inside the container
	// answers which kind of line stopped it.
	assert.deepEqual(errorLines("invalid command \\N\nLEAKMARKER\trow"), []);
	assert.match(
		stopClass("CLASS|command\nPOLICIES|0\n"),
		/psql read a line of the dump as one of its own commands: a rows block is damaged/,
	);
	assert.equal(
		stopClass("POLICIES|0\nCLASS|connection\n"),
		"psql could not connect to the database",
	);
	assert.equal(
		stopClass("CLASS|other\n"),
		"psql stopped without a database error",
	);
	// Anything else the container might answer is not repeated.
	assert.equal(
		stopClass("CLASS|LEAKMARKER row\n"),
		"psql stopped without a database error",
	);
	assert.equal(stopClass("POLICIES|0\n"), null);
	assert.equal(stopClass(undefined), null);
});

test("what a failed restore may print (security; equivalence partitions of a log's lines): ERROR and FATAL lines only, with a quoted value at their end hidden", () => {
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

/** The three lines that take a new project's default rights on schema public away before anything is created. */
const DEFAULT_PRIVILEGE_LINES = ["TABLES", "FUNCTIONS", "SEQUENCES"].map(
	(kind) =>
		`ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" REVOKE ALL ON ${kind} FROM "anon", "authenticated", "service_role";`,
);

test("the restore runs as the role a recovery has, and first takes the API roles' default rights on public away (decision table of the statements' order; security)", () => {
	const restoreSh = asset("restore.sh");
	const commands = restoreSh
		.split("\n")
		.filter((line) => !line.trimStart().startsWith("#"))
		.join("\n");
	// Role postgres, which is no superuser: what a recovery into a cloud project may not do fails in the drill.
	assert.match(
		commands,
		/\| psql -U postgres -d postgres -X -q -At -v ON_ERROR_STOP=1 -v VERBOSITY=terse --single-transaction > restore\.log 2>&1/,
	);
	assert.equal(commands.match(/\bpsql -/g).length, 1, "one psql call");
	assert.doesNotMatch(commands, /supabase_admin/);
	// The three lines, each echoed once, before the roles and the schema: an object made before them would keep
	// every right the target database gives anon and every signed-in user.
	const at = [
		...DEFAULT_PRIVILEGE_LINES.map((line) =>
			commands.indexOf(`echo '${line}'`),
		),
		commands.indexOf("cat roles.sql schema.sql"),
	];
	assert.ok(
		at.every(
			(position, index) => position > (index === 0 ? -1 : at[index - 1]),
		),
		`tables, functions, sequences, then roles and schema: ${at}`,
	);
	for (const line of DEFAULT_PRIVILEGE_LINES) {
		assert.equal(commands.split(line).length - 1, 1, line);
	}
	// Inside the one transaction: they are part of the block psql reads, not a call of their own.
	assert.ok(at[0] > commands.indexOf("\n{\n"));
	assert.ok(at[3] < commands.indexOf("} | psql "));
});

/** The awk program of restore.sh's rows(), which leaves a platform table's empty rows block out. */
function rowsProgram() {
	const line = asset("restore.sh")
		.split("\n")
		.find(
			(candidate) =>
				candidate.startsWith("\tawk '") && candidate.endsWith(`' "$1"`),
		);
	assert.ok(line, "restore.sh has the rows() filter");
	return line.slice("\tawk '".length, -`' "$1"`.length);
}

const awkAvailable = spawnSync("awk", ["BEGIN { exit 0 }"]).status === 0;

test("the rows filter (decision table of a rows block: the application's or the platform's, empty or not), run for real under awk", {
	skip: !awkAvailable,
}, () => {
	const dir = mkdtempSync(join(tmpdir(), "drill-rows-"));
	try {
		const input = [
			"SET session_replication_role = replica;",
			// the platform's, empty: left out (role postgres may not write every such table, and nothing is lost)
			'COPY "storage"."buckets_vectors" ("id", "type") FROM stdin;',
			"\\.",
			"",
			// the platform's, with rows: kept whole
			'COPY "auth"."users" ("id", "email") FROM stdin;',
			"1\ta@example.com",
			// a row that reads like a header of an empty block, and one that reads like the end of the input
			'COPY "storage"."vector_indexes" ("id") FROM stdin;',
			"\\\\.",
			"\\.",
			// the application's, empty: kept, so a table the schema lacks still stops the restore
			'COPY "public"."never_filled" ("id") FROM stdin;',
			"\\.",
			'COPY "app"."system_info" ("singleton", "system_id") FROM stdin;',
			"t\tp1",
			"\\.",
			// the platform's, empty, twice in a row, and the last thing of the file
			'COPY "storage"."vector_indexes" ("id") FROM stdin;',
			"\\.",
			'COPY "supabase_functions"."hooks" ("id") FROM stdin;',
			"\\.",
			"RESET ALL;",
			'COPY "storage"."objects" ("id") FROM stdin;',
			"\\.",
		];
		const file = join(dir, "data.sql");
		// The program goes to awk as a file, as it stands in restore.sh: no shell reads its quotes.
		const program = join(dir, "rows.awk");
		writeFileSync(program, rowsProgram());
		writeFileSync(file, `${input.join("\n")}\n`);
		const result = spawnSync("awk", ["-f", program, file], {
			encoding: "utf8",
		});
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(result.stdout.replace(/\r\n/g, "\n").split("\n"), [
			"SET session_replication_role = replica;",
			"",
			'COPY "auth"."users" ("id", "email") FROM stdin;',
			"1\ta@example.com",
			'COPY "storage"."vector_indexes" ("id") FROM stdin;',
			"\\\\.",
			"\\.",
			'COPY "public"."never_filled" ("id") FROM stdin;',
			"\\.",
			'COPY "app"."system_info" ("singleton", "system_id") FROM stdin;',
			"t\tp1",
			"\\.",
			"RESET ALL;",
			"",
		]);
		// Negative: a file without any block passes through unchanged, and so does the application's data alone.
		writeFileSync(file, "SELECT 1;\n-- nothing\n");
		assert.equal(
			spawnSync("awk", ["-f", program, file], {
				encoding: "utf8",
			}).stdout.replace(/\r\n/g, "\n"),
			"SELECT 1;\n-- nothing\n",
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the rights of the API's roles are read by one statement on both sides (error guessing: two copies drifting apart): verify.sql's is the snapshot command's, word for word", () => {
	const words = (text) => text.replace(/\s+/g, " ").trim();
	const source = readFileSync(
		join(ROOT, "apps", "jobs", "src", "commands", "system-snapshot.ts"),
		"utf8",
	).replace(/\r\n/g, "\n");
	const fromSnapshot =
		/const \[rights\] = await sql<\{ privileges: unknown \}\[\]>`\n([\s\S]*?)\n\t`;/.exec(
			source,
		);
	assert.notEqual(fromSnapshot, null, "the snapshot command has the statement");
	const fromVerify =
		/\ncreate temp table drill_privileges as\n([\s\S]*?\) per_role);\n/.exec(
			asset("verify.sql"),
		);
	assert.notEqual(fromVerify, null, "verify.sql has the statement");
	assert.equal(words(fromVerify[1]), words(fromSnapshot[1]));
	// It is a statement of some size, and it reads the three roles and the two schemas and nothing else.
	const statement = words(fromSnapshot[1]);
	assert.ok(statement.length > 2000);
	assert.match(
		statement,
		/rolname in \('anon', 'authenticated', 'service_role'\)/,
	);
	assert.match(statement, /nspname in \('public', 'app'\)/);
	// No template value: nothing of the environment reaches the statement.
	assert.doesNotMatch(fromSnapshot[1], /\$\{/);
	// And the drill's verdict reads what verify.sql answers.
	assert.match(asset("verify.sql"), /\|privilege_diffs=%s'/);
	assert.match(
		asset("verify.sql"),
		/\n {2}set role postgres;\n {2}\\i \/restore\/cron-jobs\.sql\n {2}reset role;\n/,
	);
});

test("the scripts that run inside the container (decision table of the pieces' order): terse psql in one transaction, triggers off before every data file, the count query word for word", () => {
	const restoreSh = asset("restore.sh");
	// What leaves the container of a failed restore: ERROR and FATAL lines, or the class of the line that stopped
	// psql; nothing else of the log.
	assert.match(
		restoreSh,
		/grep -E '\(ERROR\|FATAL\):' restore\.log \| head -5/,
	);
	assert.match(
		restoreSh,
		/\n\telif grep -q 'invalid command' restore\.log; then\n\t\techo 'CLASS\|command'\n/,
	);
	assert.match(
		restoreSh,
		/\n\telif grep -q -E '\^psql: error: ' restore\.log; then\n\t\techo 'CLASS\|connection'\n/,
	);
	assert.match(restoreSh, /\n\telse\n\t\techo 'CLASS\|other'\n\tfi\n/);
	assert.equal(restoreSh.match(/restore\.log/g).length >= 4, true);
	const commands = (text) =>
		text
			.split("\n")
			.filter((line) => !line.trimStart().startsWith("#"))
			.join("\n");
	assert.doesNotMatch(commands(restoreSh), /DETAIL|CONTEXT/);
	const order = [
		"cat roles.sql schema.sql",
		"echo 'SET session_replication_role = replica;'\n\trows data.sql",
		"echo 'SET session_replication_role = replica;'\n\t\trows auth-data.sql",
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
	// A file saved by an editor that puts a byte-order mark first is the same JSON (error guessing).
	assert.equal(
		expectText('\ufeff{"public.stores": 3}\r\n'),
		'{"public.stores":3}',
	);
	// The mark anywhere else is not skipped.
	assert.throws(() => expectText('{\ufeff"public.stores": 3}'), /is not JSON/);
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
	privileges: {
		anon: {
			functions: 2,
			relations: 0,
			sequences: 0,
			schemas: 1,
			digest: "a".repeat(32),
		},
		authenticated: {
			functions: 300,
			relations: 140,
			sequences: 0,
			schemas: 2,
			digest: "b".repeat(32),
		},
		service_role: {
			functions: 280,
			relations: 158,
			sequences: 8,
			schemas: 2,
			digest: "c".repeat(32),
		},
	},
	files: FILES,
	missing: [],
};
const RIGHTS_COMPARED =
	"the rights of the API's roles the manifest recorded: 0 role(s) different";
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
	privilege_diffs: "0",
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
		RIGHTS_COMPARED,
	]);
	assert.deepEqual(verdictOf({}).notes, []);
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
		// The rights: the same rows with other rights are not production's copy.
		[
			{ facts: { privilege_diffs: "2" } },
			/^2 of the API's roles \(anon, authenticated, service_role\) hold other rights on the application's objects than when the backup was made: the restored copy is not production's/,
		],
		// A manifest that records the rights and a count step that did not compare them: never a pass.
		[
			{ facts: { privilege_diffs: "-1" } },
			/^some of the API's roles .* hold other rights/,
		],
		[
			{ facts: { privilege_diffs: undefined } },
			/^some of the API's roles .* hold other rights/,
		],
		[
			{ facts: { privilege_diffs: "2'; x" } },
			/^some of the API's roles .* hold other rights/,
		],
	];
	for (const [change, reason] of cases) {
		const verdict = verdictOf(change);
		assert.equal(verdict.reasons.length, 1, JSON.stringify(change));
		assert.match(verdict.reasons[0], reason);
	}
	// A manifest made before the rights were recorded: not a reason to fail, but said, and not listed as compared.
	const { privileges: _rights, ...withoutRights } = MANIFEST;
	for (const manifest of [
		withoutRights,
		{ ...MANIFEST, privileges: null },
		{ ...MANIFEST, privileges: "all" },
	]) {
		const older = verdictOf({ manifest, facts: { privilege_diffs: "-1" } });
		assert.deepEqual(older.reasons, []);
		assert.equal(older.compared.length, 1);
		assert.deepEqual(older.notes, [
			"the rights of the API's roles were NOT compared: this manifest records none (a backup made before they were recorded)",
		]);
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

test("the three ways a drill ends (decision table): PASS is exit 0, FAIL exit 1, and a restore that was compared with nothing is neither: RESTORED, NOT COMPARED, exit 3", () => {
	assert.deepEqual(EXIT_CODES, { pass: 0, fail: 1, uncompared: 3 });
	const compared = verdictOf({});
	const alone = verdictOf({
		manifest: null,
		facts: { schema_version: "-", privilege_diffs: "-1" },
	});
	const expected = verdictOf({
		manifest: null,
		options: { expect: "counts.json" },
	});
	const failed = verdictOf({ facts: { different: "1" } });
	const failedAlone = verdictOf({ manifest: null, facts: { different: "1" } });
	const cases = [
		[compared, "pass"],
		[expected, "pass"],
		[alone, "uncompared"],
		[failed, "fail"],
		// A reason to fail wins over "not compared".
		[failedAlone, "fail"],
		// A failure before anything was restored has no list of comparisons at all: it is a failure, not "uncompared".
		[{ reasons: ["decryption failed"] }, "fail"],
		[{ reasons: [] }, "pass"],
	];
	for (const [verdict, outcome] of cases) {
		assert.equal(outcomeOf(verdict), outcome, JSON.stringify(verdict.reasons));
	}
	const box = verdictBox({
		verdict: alone,
		seconds: 9,
		cleanup: "container removed",
	}).join("\n");
	assert.match(
		box,
		/\nRESTORE DRILL: RESTORED, NOT COMPARED {3}\(9 s; container removed\)\n/,
	);
	assert.doesNotMatch(box, /RESTORE DRILL: PASS/);
	assert.match(
		box,
		/This is no PASS \(exit 3\): it shows only that the backup decrypts and restores, not that it is complete\./,
	);
	// A note is printed inside the box, where the person reads the result.
	const { privileges: _rights, ...withoutRights } = MANIFEST;
	const noted = verdictBox({
		verdict: verdictOf({
			manifest: withoutRights,
			facts: { privilege_diffs: "-1" },
		}),
		seconds: 9,
		cleanup: "container removed",
	}).join("\n");
	assert.match(noted, /RESTORE DRILL: PASS/);
	assert.match(
		noted,
		/\n {2}note: the rights of the API's roles were NOT compared: this manifest records none/,
	);
});

test("which key a backup was encrypted to (decision table): the manifest's fingerprints beside the key file's, and only well-formed ones are repeated (security)", () => {
	const recorded = {
		recipients: { count: 2, fingerprints: ["0123456789ab", "ba9876543210"] },
	};
	assert.equal(
		recipientsLine(recorded, ["ba9876543210"]),
		"the manifest says it was encrypted to 2 public key(s): 0123456789ab, ba9876543210; this key file's is among them",
	);
	assert.equal(
		recipientsLine(recorded, ["ffffffffffff"]),
		"the manifest says it was encrypted to 2 public key(s): 0123456789ab, ba9876543210; NOTE: this key file's is NOT among them, though it opens the backup",
	);
	// With --age another program reads the key file: the manifest's side is still printed.
	assert.equal(
		recipientsLine(recorded, null),
		"the manifest says it was encrypted to 2 public key(s): 0123456789ab, ba9876543210",
	);
	// A manifest is part of the archive: what is not a fingerprint is not printed.
	assert.equal(
		recipientsLine(
			{ recipients: { fingerprints: ["\u001b[31mLEAK", 7, "0123456789AB"] } },
			null,
		),
		"the manifest says it was encrypted to 3 public key(s): (unreadable)",
	);
	for (const manifest of [
		null,
		{},
		{ recipients: null },
		{ recipients: { fingerprints: [] } },
		{ recipients: { fingerprints: "x" } },
	]) {
		assert.equal(recipientsLine(manifest, ["0123456789ab"]), null);
	}
});

test("the verdict's wording (equivalence partitions of the verdict): what was compared is listed, and a failure before the restore says nothing about the copy", () => {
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
	assert.match(alone, /RESTORE DRILL: RESTORED, NOT COMPARED/);
	assert.match(
		alone,
		/NOT COMPARED WITH PRODUCTION: the archive has no manifest and no --expect was given\./,
	);
	assert.match(alone, /schema unknown \(no migration history restored\)/);

	const failed = box(verdictOf({ facts: { system: "p2", different: "1" } }));
	assert.match(failed, /RESTORE DRILL: FAIL/);
	assert.match(
		failed,
		/\n {2}- 1 table\(s\) hold other row counts than the dump\n {2}- the restored copy is system p2, not p1/,
	);
	assert.doesNotMatch(failed, /This is no PASS|NOT COMPARED/);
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

test("the stack is closed to the network before anything is restored (decision table of the two steps; security): every login gets a random password, on standard input, and the gateway is stopped", async () => {
	const password = "0123456789abcdef0123456789abcdef0123456789abcdef";
	const runner =
		(answers, calls) =>
		async (command, args, options = {}) => {
			calls.push({ command, args, input: options.input });
			return answers[args[0]] ?? { status: 0, stdout: "", stderr: "" };
		};
	// Both steps succeed.
	const calls = [];
	const locked = await lockStack({
		docker: "docker",
		password,
		run: runner(
			{ exec: { status: 0, stdout: "LOCKED|6\n", stderr: "" } },
			calls,
		),
	});
	assert.deepEqual(locked, { roles: 6 });
	assert.deepEqual(
		calls.map((call) => call.args[0]),
		["exec", "stop"],
	);
	assert.deepEqual(calls[0].args.slice(0, 4), [
		"exec",
		"-i",
		STACK_CONTAINER,
		"psql",
	]);
	assert.deepEqual(calls[1].args, ["stop", GATEWAY_CONTAINER]);
	assert.equal(GATEWAY_CONTAINER, `supabase_kong_${PROJECT_ID}`);
	// The password is on no command line: a process list shows arguments.
	assert.ok(calls.every((call) => !call.args.join(" ").includes(password)));
	assert.ok(calls[0].input.includes(`'${password}'`));
	assert.match(
		calls[0].input,
		/for r in select rolname from pg_roles where rolcanlogin loop/,
	);
	assert.match(
		calls[0].input,
		/execute format\('alter role %I password %L', r\.rolname, /,
	);
	// Each way of failing stops the drill, and the gateway step is not what hides a failed password step.
	const failures = [
		[
			{ exec: { status: 1, stdout: "", stderr: "ERROR" } },
			/default database passwords could not be replaced, so nothing was restored into it/,
			["exec"],
		],
		[
			{ exec: { status: 0, stdout: "LOCKED|0\n", stderr: "" } },
			/default database passwords could not be replaced/,
			["exec"],
		],
		[
			{ exec: { status: 0, stdout: "", stderr: "" } },
			/default database passwords could not be replaced/,
			["exec"],
		],
		[
			{
				exec: { status: 0, stdout: "LOCKED|6\n", stderr: "" },
				stop: { status: 1, stdout: "", stderr: "No such container" },
			},
			/API gateway could not be stopped, so nothing was restored into it/,
			["exec", "stop"],
		],
	];
	for (const [answers, problem, expected] of failures) {
		const seen = [];
		await assert.rejects(
			lockStack({ docker: "docker", password, run: runner(answers, seen) }),
			(error) => {
				assert.ok(error instanceof DrillFailure);
				assert.match(error.message, problem);
				assert.ok(!error.message.includes(password));
				return true;
			},
		);
		assert.deepEqual(
			seen.map((call) => call.args[0]),
			expected,
		);
	}
	// Negative: nothing that is not a long random hex string is ever used as a password (it goes into a statement).
	for (const bad of [
		undefined,
		"",
		"postgres",
		"abc",
		`${"a".repeat(31)}`,
		`${"a".repeat(40)}'; drop`,
	]) {
		const seen = [];
		await assert.rejects(
			lockStack({ docker: "docker", password: bad, run: runner({}, seen) }),
			/no password to lock the stack with/,
		);
		assert.deepEqual(seen, []);
	}
});

test("the stack drill around its lock and an interrupt (state transitions): a stack that cannot be locked gets nothing restored, and Ctrl+C stops the stack before the script ends", async () => {
	const dir = mkdtempSync(join(tmpdir(), "drill lock "));
	try {
		const identity = generateIdentity();
		writeFileSync(join(dir, "key.txt"), `${identity}\n`);
		const gzip = Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3, 1, 2, 3]);
		const backup = sealedBackup(dir, identity, gzip);
		const options = (name) => ({
			backup,
			identity: join(dir, "key.txt"),
			system: "p1",
			stackDir: join(dir, name),
			portBase: "569",
			keepStack: false,
		});
		// Started, but the lock fails: stopped, and neither unpack nor restore ran (docker is never called).
		const calls = [];
		const said = [];
		let lockedWith;
		const outcome = await drill(options("unlocked"), {
			stack: async (args) => {
				calls.push(args.join(" "));
				return { status: 0 };
			},
			docker: "no-docker-is-called-here",
			say: (line) => said.push(line),
			lock: async (given) => {
				lockedWith = given;
				calls.push("lock");
				throw new DrillFailure(
					"the stack's default database passwords could not be replaced, so nothing was restored into it",
				);
			},
			signals: new EventEmitter(),
			exit: () => assert.fail("no interrupt, no exit"),
		});
		assert.equal(outcome, "fail");
		assert.deepEqual(
			calls.map((call) => call.split(" ")[0]),
			["start", "lock", "stop"],
		);
		assert.match(calls[2], /^stop --no-backup$/);
		assert.match(
			said.join("\n"),
			/- the stack's default database passwords could not be replaced, so nothing was restored into it/,
		);
		assert.doesNotMatch(
			said.join("\n"),
			/join, decrypt and unpack|restored \d+ tables/,
		);
		// The password is random, long, and never printed.
		assert.match(lockedWith.password, /^[0-9a-f]{48}$/);
		assert.equal(lockedWith.docker, "no-docker-is-called-here");
		assert.ok(!said.join("\n").includes(lockedWith.password));

		// Interrupted while the stack starts: the stack is stopped, and the process ends with 130.
		const signals = new EventEmitter();
		const flow = [];
		const lines = [];
		let finishStart;
		let exited;
		const ended = new Promise((resolve) => {
			exited = resolve;
		});
		const running = drill(options("interrupted"), {
			stack: (args) => {
				flow.push(args[0]);
				if (args[0] === "start") {
					return new Promise((resolve) => {
						finishStart = resolve;
					});
				}
				return Promise.resolve({ status: 0 });
			},
			docker: "no-docker-is-called-here",
			say: (line) => lines.push(line),
			lock: async () => assert.fail("an interrupted drill restores nothing"),
			signals,
			exit: (code) => exited(code),
		});
		while (finishStart === undefined)
			await new Promise((resolve) => setImmediate(resolve));
		assert.equal(signals.listenerCount("SIGINT"), 1);
		assert.equal(signals.listenerCount("SIGTERM"), 1);
		assert.equal(signals.listenerCount("SIGHUP"), 1);
		signals.emit("SIGINT");
		// A second signal while it stops does not start a second stop.
		signals.emit("SIGINT");
		signals.emit("SIGTERM");
		assert.equal(await ended, 130);
		assert.deepEqual(flow, ["start", "stop"]);
		assert.match(
			lines.join("\n"),
			/restore-drill: interrupted; stopping the drill's stack/,
		);
		// The start then returns (in a real run the process is gone by now): nothing more happens to the stack.
		finishStart({ status: 0 });
		assert.equal(await running, "fail");
		assert.deepEqual(flow, ["start", "stop"]);
		assert.equal(
			signals.listenerCount("SIGINT"),
			0,
			"the listeners are removed at the end",
		);
		assert.equal(signals.listenerCount("SIGTERM"), 0);

		// A stop that fails after an interrupt says so, with the command and the folder, and still ends with 130.
		const signals2 = new EventEmitter();
		const lines2 = [];
		let finish2;
		let exited2;
		const ended2 = new Promise((resolve) => {
			exited2 = resolve;
		});
		const running2 = drill(options("stuck"), {
			stack: (args) => {
				if (args[0] === "start") {
					return new Promise((resolve) => {
						finish2 = resolve;
					});
				}
				return Promise.resolve({ status: 1 });
			},
			docker: "no-docker-is-called-here",
			say: (line) => lines2.push(line),
			lock: async () => assert.fail("not reached"),
			signals: signals2,
			exit: (code) => exited2(code),
		});
		while (finish2 === undefined)
			await new Promise((resolve) => setImmediate(resolve));
		signals2.emit("SIGTERM");
		assert.equal(await ended2, 130);
		assert.ok(
			lines2
				.join("\n")
				.includes(
					`restore-drill: the stack did NOT stop, and may hold the restored copy: ${STOP_COMMAND} ${join(dir, "stuck")}`,
				),
		);
		finish2({ status: 1 });
		assert.equal(await running2, "fail");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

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
					lock: async () =>
						assert.fail("a stack that did not start is not locked"),
					signals: new EventEmitter(),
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
		assert.equal(passed, "fail");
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
		// The stack's folder holds its config and nothing of the backup: no plain file is written outside Docker's disk.
		assert.ok(existsSync(join(stackDir, "supabase", "config.toml")));
		assert.ok(!existsSync(join(stackDir, "work")));
		// --keep-stack leaves a started stack; one that never started is not "kept".
		calls.length = 0;
		said.length = 0;
		await assert.rejects(
			run({ stackDir, keepStack: true }),
			/holds the stack of an earlier drill, which may still be running/,
		);
		assert.deepEqual(
			calls,
			[],
			"a folder an earlier drill used starts nothing",
		);
		await run({ keepStack: true });
		assert.deepEqual(calls, ["start"]);
		assert.match(said.join("\n"), /stack KEPT on request/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// The recovery block of docs/operations.md 4.10 is typed by a person on the worst day: it must be the statements the
// drills rehearse, in their order. Decision table of what the block must carry (each line restore.sh pipes into
// psql for a stack) and must not carry (the data unfiltered, a psql that is not on the PC, a relative script path).
test("decision table: the recovery block of operations.md carries restore.sh's statements in restore.sh's order, with the rows filter and the three default-privilege lines", () => {
	const script = readFileSync(
		join(ROOT, "scripts/restore-drill/restore.sh"),
		"utf8",
	).replace(/\r\n/g, "\n");
	const runbook = readFileSync(
		join(ROOT, "docs/operations.md"),
		"utf8",
	).replace(/\r\n/g, "\n");
	const start = runbook.indexOf(
		"#### A real recovery into a new cloud project",
	);
	const end = runbook.indexOf("\n### 4.11 ");
	assert.ok(start > -1 && end > start, "the recovery section");
	const recovery = runbook.slice(start, end);
	const block = /```sh\ncd "\$WORK\/restore"\n([\s\S]*?)\n```/.exec(
		recovery,
	)?.[1];
	assert.ok(block, "the block of step 2");

	// What restore.sh pipes into psql, as its own lines: every echo, cat and rows call of the piped group.
	const group = /\n\{\n([\s\S]*?)\n\} \| psql ([^\n]*)\n/.exec(script);
	assert.ok(group, "the piped group of restore.sh");
	const piped = group[1]
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => /^(echo|cat|rows) /.test(line));
	const privilegeLines = piped.filter((line) =>
		line.startsWith("echo 'ALTER DEFAULT PRIVILEGES "),
	);
	assert.equal(privilegeLines.length, 3);
	// auth-data.sql belongs to archives of before the present workflow, which a recovery does not start from.
	const expected = piped.filter((line) => line !== "rows auth-data.sql");
	const blockLines = block.split("\n").map((line) => line.trim());
	let at = -1;
	for (const line of new Set(expected)) {
		const found = blockLines.indexOf(line, 0);
		assert.ok(found > -1, `the runbook's block lacks: ${line}`);
	}
	// The order of the first occurrences is restore.sh's order.
	for (const line of [
		...privilegeLines,
		"cat roles.sql schema.sql",
		"rows data.sql",
		"cat migrations.sql",
		"cat policies.sql",
	]) {
		const found = blockLines.indexOf(line);
		assert.ok(found > at, `out of order: ${line}`);
		at = found;
	}
	// Triggers are off for the data and for the history, and on again before the policies.
	const replica = "echo 'SET session_replication_role = replica;'";
	assert.equal(blockLines[blockLines.indexOf("rows data.sql") - 1], replica);
	assert.equal(
		blockLines[blockLines.indexOf("cat migrations.sql") - 1],
		replica,
	);
	assert.equal(
		blockLines[blockLines.indexOf("cat policies.sql") - 1],
		"echo 'RESET ALL;'",
	);

	// The two awk programs are the script's, character for character.
	const awkLines = script
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.startsWith("awk '"));
	assert.equal(awkLines.length, 2);
	const [policiesAwk, rowsAwk] = awkLines;
	assert.ok(rowsAwk.endsWith(`' "$1"`));
	assert.ok(blockLines.includes(rowsAwk), "the rows filter differs");
	assert.ok(
		blockLines.includes(
			policiesAwk.replace(
				`"$file" >> policies.sql`,
				"storage-schema.sql > policies.sql",
			),
		),
		"the policies filter differs",
	);

	// The same psql switches, as the same role, in one transaction.
	const psqlLine = blockLines.find((line) => line.includes(" psql "));
	assert.ok(psqlLine, "a psql line");
	for (const flag of [
		"-X",
		"-v ON_ERROR_STOP=1",
		"-v VERBOSITY=terse",
		"--single-transaction",
	]) {
		assert.ok(group[2].includes(flag), `restore.sh: ${flag}`);
		assert.ok(psqlLine.includes(flag), `the runbook: ${flag}`);
	}
	assert.match(group[2], /^-U postgres /);
	assert.match(recovery, /role `postgres`/);

	// Negative cases: what the reviewed block did and must not do again.
	assert.ok(!blockLines.includes("cat data.sql"), "the data unfiltered");
	assert.doesNotMatch(block, /^\} \| psql /m, "a psql that is not on the PC");
	assert.match(
		psqlLine,
		/^\} \| docker run --rm -i "<[^>]+>" psql "<connection string>" /,
	);
	assert.match(psqlLine, / > "\$WORK\/restore\.log" 2>&1$/);
	assert.doesNotMatch(
		recovery,
		/node scripts\//,
		"a script by a relative path",
	);
	assert.match(recovery, /node "\$REPO\/scripts\/age-node\.mjs" --decrypt /);
	assert.match(
		recovery,
		/\*\*Delete the plain dump\*\*: `cd \/ && rm -rf "\$WORK"`/,
	);
});

// Error guessing, security: the drill's steps of 4.10 as a person on Windows runs them. Each line pins one thing
// the review found broken when followed word for word.
test("error guessing: the drill steps of operations.md name Git Bash, full paths, the stop command through pnpm, and the log command that survives path conversion", () => {
	const runbook = readFileSync(
		join(ROOT, "docs/operations.md"),
		"utf8",
	).replace(/\r\n/g, "\n");
	const drillSection = runbook.slice(
		runbook.indexOf("#### The drill"),
		runbook.indexOf("#### A real recovery into a new cloud project"),
	);
	assert.match(drillSection, /\*\*The commands below are for Git Bash\*\*/);
	assert.match(
		drillSection,
		/node "\$REPO\/scripts\/restore-drill-docker\.mjs" --backup "\$CLONE\/database\//,
	);
	assert.match(
		drillSection,
		/node "\$REPO\/scripts\/restore-drill\.mjs" --backup "\$CLONE\/database\//,
	);
	assert.doesNotMatch(drillSection, /node scripts\//);
	assert.ok(
		drillSection.includes(`cd "$REPO" && ${STOP_COMMAND} "<the stack folder>"`),
	);
	assert.doesNotMatch(drillSection, /`supabase stop /);
	assert.ok(
		drillSection.includes(
			`docker exec ${CONTAINER} sh -c 'cat /restore/restore.log'`,
		),
	);
	assert.doesNotMatch(drillSection, /never touches the PC's disk/);
	assert.match(
		drillSection,
		/No plain file is written outside Docker's own disk/,
	);
	assert.match(drillSection, /disk encryption on the PC is what protects/);
	for (const [headline, code] of [
		["PASS", EXIT_CODES.pass],
		["FAIL", EXIT_CODES.fail],
		["RESTORED, NOT COMPARED", EXIT_CODES.uncompared],
	]) {
		assert.match(
			drillSection,
			new RegExp(`\\| \`RESTORE DRILL: ${headline}\`[^|]*\\| ${code} \\|`),
		);
	}
	assert.match(drillSection, /on a trusted network only/);
	assert.match(drillSection, /`--replace` removes the running one first/);
	// The fingerprint comparison of the key (R1-3) is in the runbook, with the command that prints it.
	assert.match(
		runbook,
		/node "<full path of the repository>\/scripts\/age-node\.mjs" fingerprint -i "<private key file>"/,
	);
});

// The net under a plain dump in the repository's folder. Decision table of git's own answer, in a new repository
// that holds only this .gitignore: what a recovery or a drill may leave is ignored, the scripts and documents that
// carry similar names are not.
test("decision table, security: .gitignore ignores a plain dump, an archive, an encrypted backup and its parts at the root, and none of the tracked scripts", (t) => {
	const directory = mkdtempSync(join(tmpdir(), "fnb-ignore-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const git = (...args) =>
		spawnSync("git", args, {
			cwd: directory,
			encoding: "utf8",
			env: {
				...process.env,
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_TERMINAL_PROMPT: "0",
			},
		});
	if (git("init", "--quiet").status !== 0) {
		t.skip("git is not available");
		return;
	}
	writeFileSync(
		join(directory, ".gitignore"),
		readFileSync(join(ROOT, ".gitignore"), "utf8"),
	);
	const ignored = (path) =>
		git("check-ignore", "--quiet", "--no-index", path).status === 0;
	for (const path of [
		"backup.tar.gz",
		"backup-20261207T192300Z.tar.gz",
		"backup-20261207T192300Z.tar.gz.age",
		"backup-20261207T192300Z.tar.gz.age.part-000",
		"work/backup-20261207T192300Z.tar.gz.age",
		"restore/data.sql",
		"restore/roles.sql",
		"dump/data.sql",
		"dump/before.json",
		"backups/SYSTEM",
		"backups/database/p1/backup-20261207T192300Z.tar.gz.age",
		"policies.sql",
		"restore.log",
	]) {
		assert.equal(ignored(path), true, `${path} is not ignored`);
	}
	for (const path of [
		"scripts/restore-drill/restore.sh",
		"scripts/restore-drill/verify.sql",
		"scripts/restore-drill.mjs",
		"scripts/backup-repo.mjs",
		"scripts/backup-manifest.test.mjs",
		".github/workflows/backup.yml",
		"docs/operations.md",
		"supabase/migrations/20261207100000_restore.sql",
		"apps/web/src/backups/index.ts",
	]) {
		assert.equal(ignored(path), false, `${path} is ignored`);
	}
});
