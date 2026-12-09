// node --test scripts/restore-drill-docker.test.mjs: the restore drill in one throwaway container (#352,
// operations.md 4.10), on synthetic backups this file makes and encrypts to a key it throws away.
//
// Without Docker: a decision table of the arguments with boundary values of --minutes and of the system id; a
// decision table of what may be a reference container (never the stack of supabase/config.toml); the `docker run`
// the drill issues (no network, no published port, no volume, removes itself, never pulls) and its timer; the
// refusal when no Docker answers.
// With Docker and a Supabase Postgres image already on the machine (otherwise these are skipped, and the first test
// says why): a decision table of the refusals before anything starts (exit 2); the failures before a container
// exists (another key, not an archive inside, a short file); state transitions of the container (absent, started,
// removed; kept on request, found and replaced by the next drill; removed by its own timer; a foreign container of
// that name is never touched); equivalence partitions of the archive (plain, in three parts, with a manifest and
// every piece, with a platform schema it does not define, without its data, cut short, hostile member names);
// error guessing and security cases of a restore that fails (a missing table, a NOT NULL violation, an unreadable
// number: the row's values never leave the container); and the steps of the stack drill (scripts/restore-drill.mjs)
// run for real in the drill's own container. Every case ends with the container gone, and no case prints a key or a
// row.
//
// RESTORE_DRILL_TEST_REFERENCE=<database container of a running local stack that is not this repository's own>
// also runs the --reference case, which copies the platform's definitions out of that container (read-only).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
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
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import {
	encryptChunks,
	parseRecipients,
	writeIdentityFile,
} from "./age-node.mjs";
import { buildManifest, copyBlocks } from "./backup-manifest.mjs";
import {
	CONTAINER,
	decrypted,
	judge,
	platform,
	restore,
	STACK_CONTAINER,
	unpack,
	verify,
} from "./restore-drill-core.mjs";
import {
	DEFAULT_MINUTES,
	LABEL,
	ownStackId,
	parseArgs,
	Refusal,
	referenceProblem,
	removeContainer,
	runArgs,
	startContainer,
	timerArgs,
} from "./restore-drill-docker.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = join(ROOT, "scripts", "restore-drill-docker.mjs");
const AGE_NODE = join(ROOT, "scripts", "age-node.mjs");
const IMAGE_REPOSITORY = "public.ecr.aws/supabase/postgres";
/** A row value of the fixtures. No output of any drill may hold it. */
const MARKER = "row-value-5d1c-never-printed";
const EMAIL = "someone@example.com";

// ---- what is on this machine -------------------------------------------------------------------------------------------

const docker = (args, options = {}) =>
	spawnSync("docker", args, {
		encoding: "utf8",
		windowsHide: true,
		...options,
	});
const dockerAnswers =
	docker(["version", "--format", "{{.Server.Version}}"]).status === 0;
const images = dockerAnswers
	? (
			docker([
				"images",
				IMAGE_REPOSITORY,
				"--format",
				"{{.Repository}}:{{.Tag}}",
			]).stdout ?? ""
		)
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line !== "")
	: [];
const IMAGE = process.env.RESTORE_DRILL_TEST_IMAGE || images[0];
const containerListed = () =>
	(
		docker([
			"ps",
			"-a",
			"--filter",
			`name=^${CONTAINER}$`,
			"--format",
			"{{.Names}}",
		]).stdout ?? ""
	).trim() !== "";
const occupied = dockerAnswers && containerListed();
const SKIP = !dockerAnswers
	? "Docker does not answer on this machine"
	: IMAGE === undefined
		? `no ${IMAGE_REPOSITORY} image is on this machine, and the drill never pulls one`
		: occupied
			? `a container named ${CONTAINER} exists already`
			: false;

const scratch = mkdtempSync(join(tmpdir(), "drill docker "));
after(() => {
	if (!SKIP && containerListed()) docker(["rm", "-f", "-v", CONTAINER]);
	rmSync(scratch, { recursive: true, force: true });
});

// ---- synthetic backups -------------------------------------------------------------------------------------------------

/** A tar.gz of the entries, written here so that a test can also name a member no tar command would write. */
function tarGz(entries) {
	const blocks = [];
	for (const [name, content] of entries) {
		const body = Buffer.isBuffer(content) ? content : Buffer.from(content);
		const header = Buffer.alloc(512);
		header.write(name, 0, 100, "utf8");
		header.write("0000600\0", 100, 8, "latin1");
		header.write("0000000\0", 108, 8, "latin1");
		header.write("0000000\0", 116, 8, "latin1");
		header.write(
			`${body.length.toString(8).padStart(11, "0")}\0`,
			124,
			12,
			"latin1",
		);
		header.write(
			`${Math.floor(Date.UTC(2026, 0, 3) / 1000)
				.toString(8)
				.padStart(11, "0")}\0`,
			136,
			12,
			"latin1",
		);
		header.write("        ", 148, 8, "latin1");
		header.write("0", 156, 1, "latin1");
		header.write("ustar\0", 257, 6, "latin1");
		header.write("00", 263, 2, "latin1");
		let sum = 0;
		for (const byte of header) sum += byte;
		header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "latin1");
		blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
	}
	blocks.push(Buffer.alloc(1024));
	return gzipSync(Buffer.concat(blocks));
}

const identityFile = join(scratch, "throwaway key.txt");
const recipient = writeIdentityFile(identityFile);
const otherIdentityFile = join(scratch, "another key.txt");
writeIdentityFile(otherIdentityFile);

function sealed(bytes) {
	let at = 0;
	const read = (wanted) => {
		const piece = bytes.subarray(at, at + wanted);
		at += piece.length;
		return piece;
	};
	return Buffer.concat([...encryptChunks(read, parseRecipients(recipient))]);
}

let made = 0;
/** Writes an encrypted backup into its own folder (whose name has a space) and returns the file's path. */
function backupFile(bytes, { parts = 1, stamp = "20260103T000000Z" } = {}) {
	made += 1;
	const folder = join(scratch, `backup ${made}`);
	mkdirSync(folder);
	const file = join(folder, `backup-${stamp}.tar.gz.age`);
	if (parts === 1) {
		writeFileSync(file, bytes);
		return file;
	}
	const size = Math.ceil(bytes.length / parts);
	for (let index = 0; index < parts; index += 1) {
		writeFileSync(
			`${file}.part-${String(index).padStart(3, "0")}`,
			bytes.subarray(index * size, (index + 1) * size),
		);
	}
	return `${file}.part-000`;
}

const ROLES = 'CREATE ROLE "drill_reader" NOLOGIN;\n';
const ITEMS = ["1\tfirst\t\\N", "2\tsecond\tx", "3\tthird\ty"];

/**
 * The application's schema of the fixtures. A trigger refuses every row of drill_items, and drill_notes points at
 * drill_items but is dumped before it: both restore only with triggers off.
 */
function schemaSql({ cron = false } = {}) {
	return [
		"SET check_function_bodies = false;",
		cron
			? 'CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "pg_catalog";'
			: "",
		'CREATE SCHEMA IF NOT EXISTS "app";',
		'CREATE TABLE "app"."system_info" ("id" "text" NOT NULL PRIMARY KEY);',
		'CREATE TABLE "public"."drill_items" ("id" integer NOT NULL PRIMARY KEY, "note" "text" NOT NULL, "detail" "text");',
		'CREATE TABLE "public"."drill_notes" ("item_id" integer NOT NULL REFERENCES "public"."drill_items" ("id"), "note" "text");',
		'CREATE TABLE "public"."drill_lines" ("line" "text");',
		'CREATE TABLE "public"."drill_empty" ("id" integer NOT NULL PRIMARY KEY);',
		'CREATE FUNCTION "public"."drill_allowed"() RETURNS boolean LANGUAGE "sql" STABLE AS $$ select true $$;',
		'CREATE FUNCTION "public"."drill_refuse"() RETURNS "trigger" LANGUAGE "plpgsql" AS $$ begin raise exception \'a trigger ran during the restore\'; end $$;',
		'CREATE TRIGGER "drill_refuse" BEFORE INSERT ON "public"."drill_items" FOR EACH ROW EXECUTE FUNCTION "public"."drill_refuse"();',
		'CREATE FUNCTION "public"."app_capabilities"() RETURNS "jsonb" LANGUAGE "plpgsql" STABLE AS $$',
		"declare version text;",
		"begin",
		"  if to_regclass('supabase_migrations.schema_migrations') is not null then",
		"    execute 'select max(version) from supabase_migrations.schema_migrations' into version;",
		"  end if;",
		"  return jsonb_build_object('schema_version', version, 'features', '[]'::jsonb,",
		"    'system', jsonb_build_object('id', (select id from app.system_info limit 1)));",
		"end $$;",
		"",
	].join("\n");
}

/**
 * The data dump of the fixtures: 5 tables, 10 rows. Three rows of drill_lines look like a COPY header, like SQL and
 * like the end of a block; they are rows.
 */
function dataSql({ items = ITEMS, system = "p1", more = [] } = {}) {
	return [
		'COPY "public"."drill_lines" ("line") FROM stdin;',
		'COPY "public"."drill_items" ("id", "note", "detail") FROM stdin;',
		'SELECT pg_sleep(60); DROP TABLE "public"."drill_items";',
		"\\\\.",
		MARKER,
		"\\.",
		"",
		'COPY "public"."drill_notes" ("item_id", "note") FROM stdin;',
		"1\tdumped before the item it points at",
		"3\t\\N",
		"\\.",
		"",
		'COPY "app"."system_info" ("id") FROM stdin;',
		system,
		"\\.",
		"",
		'COPY "public"."drill_items" ("id", "note", "detail") FROM stdin;',
		...items,
		"\\.",
		"",
		'COPY "public"."drill_empty" ("id") FROM stdin;',
		"\\.",
		"",
		...more,
		"",
	].join("\n");
}

const STORAGE_ROWS = [
	'COPY "storage"."buckets" ("id", "name") FROM stdin;',
	"drill\tdrill",
	"\\.",
];
const AUTH_ROWS = [
	'COPY "auth"."users" ("id", "email") FROM stdin;',
	`00000000-0000-4000-8000-000000000001\t${EMAIL}`,
	"\\.",
];
/** The storage schema as the backup dumps it, with a policy that calls a function of the application. */
const STORAGE_SCHEMA = [
	'CREATE SCHEMA IF NOT EXISTS "storage";',
	'CREATE TABLE IF NOT EXISTS "storage"."buckets" ("id" "text" NOT NULL PRIMARY KEY, "name" "text" NOT NULL);',
	'CREATE TABLE IF NOT EXISTS "storage"."objects" ("id" "uuid" NOT NULL PRIMARY KEY, "bucket_id" "text", "name" "text");',
	'ALTER TABLE "storage"."objects" ENABLE ROW LEVEL SECURITY;',
	'CREATE POLICY "drill_read" ON "storage"."objects" FOR SELECT',
	'  USING ((("bucket_id" = \'drill\'::"text") AND "public"."drill_allowed"()));',
	'GRANT SELECT ON TABLE "storage"."objects" TO "authenticated";',
	"",
].join("\n");
/** The other platform schemas. One table belongs to a role that a bare database does not have. */
const PLATFORM_SCHEMA = [
	'CREATE SCHEMA IF NOT EXISTS "auth";',
	'CREATE TABLE IF NOT EXISTS "auth"."users" ("id" "uuid" NOT NULL PRIMARY KEY, "email" "text");',
	'ALTER TABLE "auth"."users" OWNER TO "supabase_auth_admin";',
	'CREATE SCHEMA IF NOT EXISTS "supabase_migrations";',
	'CREATE TABLE IF NOT EXISTS "supabase_migrations"."schema_migrations" ("version" "text" NOT NULL PRIMARY KEY, "statements" "text"[], "name" "text");',
	'ALTER TABLE "supabase_migrations"."schema_migrations" OWNER TO "drill_platform_owner";',
	"",
].join("\n");
const MIGRATIONS = [
	'COPY "supabase_migrations"."schema_migrations" ("version", "statements", "name") FROM stdin;',
	"20260101000000\t{}\tfirst",
	"20260102000000\t{}\tsecond",
	"\\.",
	"",
].join("\n");
const CRON_JOBS =
	"select cron.schedule('drill-nightly', '0 3 * * *', 'select 1');\n";

const plainEntries = (overrides = {}) =>
	Object.entries({
		"roles.sql": ROLES,
		"schema.sql": schemaSql(),
		"data.sql": dataSql(),
		...overrides,
	}).filter(([, content]) => content !== undefined);

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/**
 * A backup with every piece the workflow packs, and the manifest scripts/backup-manifest.mjs writes for it.
 * `counts` changes what the database is said to have held before and after the dump; `change` the finished manifest.
 */
async function fullEntries({
	counts = {},
	change = (manifest) => manifest,
} = {}) {
	const files = {
		"roles.sql": ROLES,
		"schema.sql": schemaSql({ cron: true }),
		"data.sql": dataSql({ more: [...AUTH_ROWS, "", ...STORAGE_ROWS] }),
		"migrations.sql": MIGRATIONS,
		"storage-schema.sql": STORAGE_SCHEMA,
		"platform-schema.sql": PLATFORM_SCHEMA,
		"cron-jobs.sql": CRON_JOBS,
	};
	const held = {
		"app.system_info": 1,
		"auth.users": 1,
		"public.drill_empty": 0,
		"public.drill_items": 3,
		"public.drill_lines": 4,
		"public.drill_notes": 2,
		"storage.buckets": 1,
		"storage.objects": 0,
		"supabase_migrations.schema_migrations": 2,
	};
	const snapshot = (moment) => ({
		system_id: "p1",
		schema_version: "20260102000000",
		server_version: "17",
		taken_at: "2026-01-03T00:00:00.000Z",
		counts: Object.fromEntries(
			Object.entries(held).map(([name, rows]) => [
				name,
				counts[name]?.[moment] ?? rows,
			]),
		),
		uncounted: [],
		storage_policies: 1,
		cron_jobs: 1,
	});
	const manifest = buildManifest({
		system: "p1",
		stamp: "20260103T000000Z",
		before: snapshot("before"),
		after: snapshot("after"),
		files: Object.fromEntries(
			Object.entries(files).map(([name, text]) => [
				name,
				{ bytes: Buffer.byteLength(text), sha256: sha256(text) },
			]),
		),
		blocks: await copyBlocks(files["data.sql"].split("\n")),
		tools: { supabase_cli: "0.0.0", age: "test", node: process.version },
		minPublicTables: 1,
	});
	return [
		...Object.entries(files),
		["manifest.json", `${JSON.stringify(change(manifest), null, "\t")}\n`],
	];
}

// ---- running the drill -------------------------------------------------------------------------------------------------

/** Runs the drill as a person does. Whatever it printed holds no key, no row value and no address. */
function drill(args, { env = process.env, image = true } = {}) {
	const result = spawnSync(
		process.execPath,
		[
			SCRIPT,
			...(image && !args.includes("--image") ? ["--image", IMAGE] : []),
			...args,
		],
		{ encoding: "utf8", env, windowsHide: true, timeout: 600_000 },
	);
	const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.replace(
		/\r\n/g,
		"\n",
	);
	assert.doesNotMatch(text, /AGE-SECRET-KEY-/i, "no key in the output");
	assert.ok(!text.includes(MARKER), "no row value in the output");
	assert.ok(!text.includes(EMAIL), "no address in the output");
	assert.doesNotMatch(text, /\b(DETAIL|CONTEXT|LINE \d+):/, "error lines only");
	return { status: result.status, text };
}

const basic = (backup, system = "p1") => [
	"--backup",
	backup,
	"--identity",
	identityFile,
	"--system",
	system,
];
const insideContainer = (script) =>
	docker(["exec", CONTAINER, "sh", "-c", script]);

function assertGone(note) {
	assert.equal(containerListed(), false, `${note}: the container is gone`);
}

// ---- without Docker ----------------------------------------------------------------------------------------------------

test("the arguments (decision table, boundary values of --minutes and of the system id): three are required, nothing unknown, and no flag opens a port", () => {
	const required = [
		"--backup",
		"b.age",
		"--identity",
		"key.txt",
		"--system",
		"p1",
	];
	assert.deepEqual(parseArgs(required), {
		keep: false,
		keepOnFailure: false,
		minutes: DEFAULT_MINUTES,
		backup: "b.age",
		identity: "key.txt",
		system: "p1",
	});
	assert.equal(DEFAULT_MINUTES, 30);
	for (const flag of ["--backup", "--identity", "--system"]) {
		const at = required.indexOf(flag);
		const without = [...required.slice(0, at), ...required.slice(at + 2)];
		assert.throws(() => parseArgs(without), new Refusal(`${flag} is required`));
	}
	const options = parseArgs([
		...required,
		"--expect",
		"counts.json",
		"--counts-out",
		"out.json",
		"--image",
		"example.com/postgres:1",
		"--reference",
		"supabase_db_other",
		"--platform-sql",
		"platform.sql",
		"--save-platform-sql",
		"saved.sql",
		"--age",
		"age",
		"--minutes",
		"45",
		"--keep",
		"--keep-on-failure",
	]);
	assert.deepEqual(
		[
			options.expect,
			options.countsOut,
			options.image,
			options.reference,
			options.platformSql,
			options.savePlatformSql,
			options.age,
			options.minutes,
			options.keep,
			options.keepOnFailure,
		],
		[
			"counts.json",
			"out.json",
			"example.com/postgres:1",
			"supabase_db_other",
			"platform.sql",
			"saved.sql",
			"age",
			45,
			true,
			true,
		],
	);
	// The system id: p1 to p99.
	for (const system of ["p1", "p9", "p10", "p99"]) {
		assert.equal(
			parseArgs(["--backup", "b", "--identity", "k", "--system", system])
				.system,
			system,
		);
	}
	for (const system of ["p0", "p100", "P1", "1", "p1;", "p 1", "p01"]) {
		assert.throws(
			() => parseArgs(["--backup", "b", "--identity", "k", "--system", system]),
			/--system must be a system id such as p1/,
			system,
		);
	}
	// --minutes: 1 to 240, whole.
	for (const [minutes, expected] of [
		["1", 1],
		["2", 2],
		["239", 239],
		["240", 240],
	]) {
		assert.equal(
			parseArgs([...required, "--minutes", minutes]).minutes,
			expected,
		);
	}
	for (const minutes of [
		"0",
		"241",
		"999",
		"1000",
		"1.5",
		"-5",
		"1e2",
		"ten",
		" 5",
	]) {
		assert.throws(
			() => parseArgs([...required, "--minutes", minutes]),
			/--minutes must be a whole number of 1 to 240/,
			minutes,
		);
	}
	// A flag needs its value, and the next flag is not one.
	assert.throws(
		() => parseArgs([...required, "--expect"]),
		/--expect needs a value/,
	);
	assert.throws(
		() => parseArgs(["--backup", "--identity", "k", "--system", "p1"]),
		/--backup needs a value/,
	);
	// Nothing lets a caller publish a port, join a network, mount a folder or pull an image.
	for (const flag of [
		"--port",
		"-p",
		"--publish",
		"--network",
		"--volume",
		"--pull",
		"--stack-dir",
		"extra",
	]) {
		assert.throws(
			() => parseArgs([...required, flag, "1"]),
			new Refusal(`unknown argument ${flag}`),
		);
	}
});

test("what may be a reference (decision table): a container name, never the stack with real data, never the drill's own container", () => {
	const own = ownStackId();
	assert.match(
		own ?? "",
		/^[A-Za-z0-9_.-]+$/,
		"supabase/config.toml names this repository's stack",
	);
	assert.equal(referenceProblem("supabase_db_other_stack", own), null);
	assert.equal(referenceProblem("postgres17", own), null);
	for (const name of [
		`supabase_db_${own}`,
		`supabase_db_${own}`.toLowerCase(),
		`supabase_db_${own}`.toUpperCase(),
		`supabase_storage_${own}`,
		`anything_${own}`,
	]) {
		assert.match(
			referenceProblem(name, own) ?? "",
			/the stack with real data; it is never a reference/,
			name,
		);
	}
	// A name that only holds the stack's id is another stack's.
	assert.equal(referenceProblem(`supabase_db_${own}_copy`, own), null);
	assert.equal(referenceProblem(`supabase_db_x${own}`, own), null);
	assert.match(
		referenceProblem(CONTAINER, own) ?? "",
		/the drill's own container is no reference/,
	);
	for (const name of [
		"",
		"a b",
		"-rm",
		"x;y",
		"$(id)",
		"a/b",
		"../x",
		"x\ny",
	]) {
		assert.equal(
			referenceProblem(name, own),
			"--reference must be a container name",
			JSON.stringify(name),
		);
	}
	// Without a config.toml there is no stack to protect, and a name is still checked.
	assert.equal(referenceProblem("supabase_db_other_stack", null), null);
	assert.equal(
		referenceProblem("x;y", null),
		"--reference must be a container name",
	);

	const root = join(scratch, "a repository");
	mkdirSync(join(root, "supabase"), { recursive: true });
	writeFileSync(
		join(root, "supabase", "config.toml"),
		'# a stack\nproject_id = "example_stack"\n[api]\nport = 1\n',
	);
	assert.equal(ownStackId(root), "example_stack");
	writeFileSync(join(root, "supabase", "config.toml"), "[api]\nport = 1\n");
	assert.equal(ownStackId(root), null);
});

test("the container the drill starts (security): no network, no published port, no volume, removed when it stops, never pulled, its password not on the command line", () => {
	const args = runArgs("example.com/postgres:1");
	const after = (flag) => args[args.indexOf(flag) + 1];
	assert.equal(args[0], "run");
	assert.equal(after("--network"), "none");
	assert.equal(after("--pull"), "never");
	assert.equal(after("--name"), CONTAINER);
	assert.equal(CONTAINER, "fnb_restore_drill");
	assert.equal(after("--label"), `${LABEL}=1`);
	assert.ok(args.includes("--rm"));
	assert.ok(args.includes("-d"));
	// The password is the caller's environment variable of that name: its value is no argument.
	assert.equal(after("-e"), "POSTGRES_PASSWORD");
	assert.equal(args.filter((arg) => arg === "-e").length, 1);
	for (const forbidden of [
		"-p",
		"-P",
		"--publish",
		"--publish-all",
		"-v",
		"--volume",
		"--mount",
		"--privileged",
		"--net",
		"--add-host",
		"--link",
	]) {
		assert.ok(!args.includes(forbidden), forbidden);
	}
	assert.ok(
		!args.some((arg) =>
			/^(-p|--publish|--network=|--net=|-v=|--volume=)/.test(arg),
		),
	);
	// The image, then the server with scheduled jobs switched off: a restored pg_cron job never runs.
	const image = args.indexOf("example.com/postgres:1");
	assert.deepEqual(args.slice(image), [
		"example.com/postgres:1",
		"postgres",
		"-D",
		"/etc/postgresql",
		"-c",
		"cron.launch_active_jobs=off",
	]);
	assert.ok(image > args.indexOf("-e"), "every option comes before the image");

	// The timer inside the container (boundary values of --minutes): it stops the server, and --rm removes the rest.
	for (const [minutes, seconds] of [
		[1, 60],
		[30, 1800],
		[240, 14400],
	]) {
		assert.deepEqual(timerArgs(minutes), [
			"exec",
			"-d",
			CONTAINER,
			"sh",
			"-c",
			`sleep ${seconds}; kill -INT 1`,
		]);
	}

	// What the script itself may ask of Docker: nothing that copies the dump out, pulls, or keeps an image or volume.
	const source = readFileSync(SCRIPT, "utf8");
	assert.doesNotMatch(
		source,
		/"(cp|pull|commit|push|save|export|volume|network)",/,
	);
	assert.match(source, /docker\(\["rm", "-f", "-v", CONTAINER\]\)/);
});

test("the steps refuse every container but the drill's two (security): nothing is asked of Docker for another name", async () => {
	const never = "docker-must-not-be-called";
	const say = () => {};
	for (const container of [
		"supabase_db_other_stack",
		`supabase_db_${ownStackId()}`,
		"",
		"fnb_restore_drill2",
	]) {
		await assert.rejects(
			restore({ docker: never, container, flavour: "docker", say }),
			/that container is not a drill's; nothing was touched/,
			container,
		);
		await assert.rejects(
			verify({ docker: never, container, flavour: "docker", say }),
			/that container is not a drill's; nothing was touched/,
		);
		await assert.rejects(
			unpack({
				docker: never,
				container,
				source: { chunks: [], close() {}, failure: async () => null },
				say,
			}),
			/that container is not a drill's; nothing was touched/,
		);
	}
	// The platform's schemas are dropped and made again: only in the drill's own container, never in a stack's.
	await assert.rejects(
		platform({
			docker: never,
			container: STACK_CONTAINER,
			needed: ["auth"],
			definition: { from: "archive" },
			say,
		}),
		/only the drill's own container gets platform schemas/,
	);
});

test("without Docker the drill refuses and says so (error guessing): wrong usage and a missing engine are exit 2", () => {
	const usage = spawnSync(process.execPath, [SCRIPT], {
		encoding: "utf8",
		windowsHide: true,
	});
	assert.equal(usage.status, 2);
	assert.match(
		usage.stderr,
		/^restore-drill: refused: --backup is required\n?$/,
	);
	assert.equal(usage.stdout, "");

	const empty = join(scratch, "no commands here");
	mkdirSync(empty);
	const env = Object.fromEntries(
		Object.entries(process.env).filter(
			([name]) => name.toLowerCase() !== "path",
		),
	);
	env.PATH = empty;
	const backup = backupFile(sealed(tarGz(plainEntries())));
	const result = spawnSync(process.execPath, [SCRIPT, ...basic(backup)], {
		encoding: "utf8",
		env,
		windowsHide: true,
	});
	assert.equal(result.status, 2);
	assert.match(
		result.stderr,
		/^restore-drill: refused: (docker was not found|the Docker engine does not answer)\n?$/,
	);
	assert.equal(result.stdout, "");
});

// ---- with Docker -------------------------------------------------------------------------------------------------------

test("the Docker cases run only where Docker and a Supabase Postgres image are (precondition)", (t) => {
	// A container of that name that was there before the tests is not theirs to remove: say so instead of skipping.
	assert.equal(
		occupied,
		false,
		`a container named ${CONTAINER} exists before the tests; if it is a drill's leftover, remove it (docker rm -f -v ${CONTAINER})`,
	);
	if (SKIP) t.skip(SKIP);
});

test("refusals before anything starts (decision table): exit 2, one line that says why, no container", {
	skip: SKIP,
}, () => {
	const good = backupFile(sealed(tarGz(plainEntries())));
	const folder = (files) => {
		made += 1;
		const path = join(scratch, `refused ${made}`);
		mkdirSync(path);
		for (const [name, content] of files)
			writeFileSync(join(path, name), content);
		return path;
	};
	const empty = folder([["backup-20260103T000000Z.tar.gz.age", ""]]);
	const plain = folder([
		["backup-20260103T000000Z.tar.gz.age", tarGz(plainEntries())],
	]);
	const gap = folder([
		["backup-20260103T000000Z.tar.gz.age.part-000", "x"],
		["backup-20260103T000000Z.tar.gz.age.part-002", "x"],
	]);
	const two = folder([
		["backup-20260103T000000Z.tar.gz.age", "x"],
		["backup-20260110T000000Z.tar.gz.age", "x"],
	]);
	const notJson = join(scratch, "not.json");
	writeFileSync(notJson, "public.drill_items 3");
	const notCounts = join(scratch, "not-counts.json");
	writeFileSync(notCounts, '{"public.drill_items": "3; drop table x"}');
	const emptySql = join(scratch, "empty.sql");
	writeFileSync(emptySql, "");
	const cases = [
		[
			[
				"--backup",
				good,
				"--identity",
				join(scratch, "no key.txt"),
				"--system",
				"p1",
			],
			/the age key file was not found/,
		],
		[
			["--backup", good, "--identity", scratch, "--system", "p1"],
			/the age key file was not found/,
		],
		[basic(join(scratch, "no backup.age")), /the backup was not found/],
		[
			basic(join(empty, "backup-20260103T000000Z.tar.gz.age")),
			/the backup is empty/,
		],
		[
			basic(join(plain, "backup-20260103T000000Z.tar.gz.age")),
			/does not start like an age file/,
		],
		[
			basic(join(gap, "backup-20260103T000000Z.tar.gz.age.part-000")),
			/part 001 is missing/,
		],
		[basic(two), /the files of exactly one backup/],
		[
			[...basic(good), "--expect", join(scratch, "no counts.json")],
			/--expect names no readable file/,
		],
		[[...basic(good), "--expect", notJson], /--expect is not JSON/],
		[
			[...basic(good), "--expect", notCounts],
			/--expect must be the JSON of restore-drill\.mjs --count-query/,
		],
		[
			[...basic(good), "--platform-sql", emptySql],
			/--platform-sql names no readable file/,
		],
		[
			[...basic(good), "--reference", `supabase_db_${ownStackId()}`],
			/the stack with real data; it is never a reference/,
		],
		[
			[...basic(good), "--reference", CONTAINER],
			/the drill's own container is no reference/,
		],
		[
			[...basic(good), "--reference", "drill_test_no_such_container"],
			/the reference container is not running/,
		],
		[
			[...basic(good), "--image", "example.com/not-on-this-machine:0"],
			/that image is not on this machine \(it is never pulled here\)/,
		],
	];
	for (const [args, reason] of cases) {
		const { status, text } = drill(args);
		assert.equal(status, 2, text);
		assert.match(text, reason);
		assert.match(text.trim(), /^restore-drill: refused: [^\n]+$/, "one line");
		assertGone(`${reason}`);
	}
	assert.equal(
		docker(["image", "inspect", "example.com/not-on-this-machine:0"]).status ===
			0,
		false,
		"the image was not pulled",
	);
});

test("a container of that name that is not a drill's is never touched (state transition, security)", {
	skip: SKIP,
}, (t) => {
	// Somebody else's container that happens to have the name: it lacks the drill's label.
	const created = docker([
		"create",
		"--pull",
		"never",
		"--name",
		CONTAINER,
		"--network",
		"none",
		IMAGE,
		"true",
	]);
	assert.equal(created.status, 0, created.stderr);
	t.after(() => docker(["rm", "-f", "-v", CONTAINER]));
	const before = docker([
		"inspect",
		CONTAINER,
		"--format",
		"{{.Id}} {{.State.Status}}",
	]).stdout;
	const { status, text } = drill(
		basic(backupFile(sealed(tarGz(plainEntries())))),
	);
	assert.equal(status, 2, text);
	assert.match(
		text,
		/a container named fnb_restore_drill exists and is not a drill's; nothing was touched/,
	);
	assert.equal(
		docker(["inspect", CONTAINER, "--format", "{{.Id}} {{.State.Status}}"])
			.stdout,
		before,
	);
});

test("the key and what it opens are checked before a container exists (equivalence partitions): another key, no archive inside, a short file", {
	skip: SKIP,
}, () => {
	const good = backupFile(sealed(tarGz(plainEntries())));
	const notArchive = backupFile(
		sealed(Buffer.from("roles, schema and data, but not packed\n")),
	);
	const whole = sealed(tarGz(plainEntries()));
	const short = backupFile(whole.subarray(0, whole.length - 40));
	const cases = [
		[
			["--backup", good, "--identity", otherIdentityFile, "--system", "p1"],
			/- decryption failed: this key does not open the file: it was encrypted to another key/,
		],
		// The same with an age command named by the caller, which says only that it failed.
		[
			[
				"--backup",
				good,
				"--identity",
				otherIdentityFile,
				"--system",
				"p1",
				"--age",
				AGE_NODE,
			],
			/- decryption failed: this key file does not open the backup \(another key, or the file is damaged\)/,
		],
		[
			basic(notArchive),
			/- the key opens the file, but what is inside is not the gzip archive the workflow makes/,
		],
		[basic(short), /- decryption failed: the file is (damaged or )?cut short/],
	];
	for (const [args, reason] of cases) {
		const { status, text } = drill(args);
		assert.equal(status, 1, text);
		assert.match(text, reason);
		assert.match(
			text,
			/RESTORE DRILL: FAIL {3}\(\d+ s; no container was started\)/,
		);
		assert.doesNotMatch(text, /1\/6 start the throwaway database/);
		assertGone(`${reason}`);
	}
});

test("a backup without a manifest restores, is counted, and its PASS says what it was not compared with; in three parts with --expect it is compared (state transitions: kept, then replaced)", {
	skip: SKIP,
}, () => {
	const bytes = sealed(tarGz(plainEntries()));
	const counts = join(scratch, "counts of the copy.json");
	// Without --image: the only Supabase Postgres image on the machine is the one (two would be a refusal).
	const first = drill([...basic(backupFile(bytes)), "--counts-out", counts], {
		image: images.length !== 1,
	});
	assert.equal(first.status, 0, first.text);
	assert.match(
		first.text,
		/RESTORE DRILL: PASS {3}\(\d+ s; container removed, and the decrypted dump with it\)/,
	);
	assert.match(
		first.text,
		/1\/6 start the throwaway database \(fnb_restore_drill, no network, no published port\)/,
	);
	assert.doesNotMatch(first.text, /other member\(s\)/);
	assert.match(first.text, /scheduled jobs off/);
	assert.match(first.text, /decrypt with: {2}scripts\/age-node\.mjs/);
	assert.match(first.text, /no manifest in this archive/);
	assert.match(
		first.text,
		/the dump carries rows for, but no definition of: \(none\)/,
	);
	// The three rows that look like a header, like SQL and like the end of a block are rows; drill_items exists still.
	assert.match(
		first.text,
		/5 tables, 10 rows in the dump, 10 rows restored, 0 table\(s\) different/,
	);
	assert.match(first.text, /public\.drill_lines +4\n/);
	assert.match(
		first.text,
		/the restored copy says: system p1, schema unknown \(no migration history restored\)/,
	);
	assert.match(
		first.text,
		/NOT COMPARED WITH PRODUCTION: the archive has no manifest and no --expect was given\./,
	);
	assert.match(
		first.text,
		/This PASS shows only that the backup decrypts and restores, not that it is complete\./,
	);
	assertGone("after a PASS");
	const counted = JSON.parse(readFileSync(counts, "utf8"));
	for (const [table, rows] of [
		["app.system_info", 1],
		["public.drill_empty", 0],
		["public.drill_items", 3],
		["public.drill_lines", 4],
		["public.drill_notes", 2],
	]) {
		assert.equal(counted[table], rows, table);
	}
	assert.ok(
		Object.keys(counted).every((name) =>
			/^(public|app)\.|^auth\.users$/.test(name),
		),
	);

	// The same backup in three parts, named by its first part, decrypted by a command the caller names, compared
	// with the counts "production" gave, and kept on request.
	const second = drill([
		...basic(backupFile(bytes, { parts: 3 })),
		"--expect",
		counts,
		"--age",
		AGE_NODE,
		"--keep",
	]);
	assert.equal(second.status, 0, second.text);
	assert.match(second.text, /and 2 more part\(s\)/);
	assert.match(second.text, /decrypt with: {2}age-node\.mjs/);
	assert.match(
		second.text,
		/compared with the production counts given with --expect: 0 different/,
	);
	assert.doesNotMatch(second.text, /NOT COMPARED|shows only/);
	assert.match(
		second.text,
		/RESTORE DRILL: PASS {3}\(\d+ s; container KEPT on request, with the plain dump inside; it stops itself 30 min after its start \(remove it now: docker rm -f -v fnb_restore_drill\)\)/,
	);
	assert.equal(containerListed(), true, "kept");
	// Nothing reaches it from outside: no network of any kind, no published port.
	const inspected = docker([
		"inspect",
		CONTAINER,
		"--format",
		"{{.HostConfig.NetworkMode}}|{{json .NetworkSettings.Ports}}|{{json .HostConfig.PortBindings}}|{{.HostConfig.AutoRemove}}",
	]).stdout.trim();
	const [network, ports, bindings, autoRemove] = inspected.split("|");
	assert.equal(network, "none");
	assert.match(ports, /^(\{\}|null)$/);
	assert.match(bindings, /^(\{\}|null)$/);
	assert.equal(autoRemove, "true");
	// The plain dump is inside, readable by its owner only, and nowhere on this machine's disk.
	assert.match(
		insideContainer("ls -l /restore/data.sql").stdout,
		/^-rw-------/,
	);
	assert.equal(existsSync(join(scratch, "data.sql")), false);

	// The next drill finds the container an earlier one left, removes it, and starts its own.
	const third = drill([...basic(backupFile(bytes)), "--expect", counts]);
	assert.equal(third.status, 0, third.text);
	assert.match(
		third.text,
		/restore-drill: removing the container an earlier drill left behind/,
	);
	assert.match(third.text, /RESTORE DRILL: PASS/);
	assertGone("after the drill that replaced a kept container");
});

test("a backup with a manifest and every piece (the workflow's archive): platform schemas from the archive, history, policies and jobs come back, counts lie within what the manifest recorded", {
	skip: SKIP,
}, async () => {
	// drill_notes held 1 row before the dump and 3 after it: the 2 in the dump lie between (boundary: a range).
	const entries = await fullEntries({
		counts: { "public.drill_notes": { before: 1, after: 3 } },
	});
	const counts = join(scratch, "counts of the full copy.json");
	const passed = drill([
		...basic(backupFile(sealed(tarGz(entries)))),
		"--counts-out",
		counts,
	]);
	assert.equal(passed.status, 0, passed.text);
	assert.match(
		passed.text,
		/manifest: system p1, schema 20260102000000, stamp 20260103T000000Z/,
	);
	assert.match(
		passed.text,
		/the dump carries rows for, but no definition of: auth storage supabase_migrations/,
	);
	assert.match(
		passed.text,
		/definition taken from the archive \(platform-schema\.sql, storage-schema\.sql\)/,
	);
	assert.match(passed.text, /role created for the drill: drill_platform_owner/);
	assert.match(
		passed.text,
		/auth: 1 tables; storage: 2 tables; supabase_migrations: 1 tables/,
	);
	assert.match(
		passed.text,
		/8 tables, 14 rows in the dump, 14 rows restored, 0 table\(s\) different/,
	);
	assert.match(
		passed.text,
		/migration history: 2 {4}policies on storage tables: 1 {4}pg_cron jobs: 1 {4}vault secrets: \d+ \(never in a backup\)/,
	);
	assert.match(
		passed.text,
		/the restored copy says: system p1, schema 20260102000000/,
	);
	assert.match(
		passed.text,
		/compared with the backup's manifest \(counts taken when it was dumped\): 8 table\(s\), 0 different/,
	);
	assert.doesNotMatch(passed.text, /NOT COMPARED|shows only/);
	assert.match(
		passed.text,
		/RESTORE DRILL: PASS {3}\(\d+ s; container removed, and the decrypted dump with it\)/,
	);
	assertGone("after a PASS");
	const counted = JSON.parse(readFileSync(counts, "utf8"));
	assert.deepEqual(counted, {
		"app.system_info": 1,
		"auth.users": 1,
		"public.drill_empty": 0,
		"public.drill_items": 3,
		"public.drill_lines": 4,
		"public.drill_notes": 2,
	});

	// Everything that can differ, at once (decision table of the verdict, end to end): another system is asked for,
	// the manifest recorded 4 rows where the dump holds 3, a file is not the one the manifest recorded, the job count
	// is another, and production counted one row more.
	const wrong = await fullEntries({
		counts: { "public.drill_items": { before: 4, after: 4 } },
		change: (manifest) => ({
			...manifest,
			cron_jobs: 2,
			storage_policies: 3,
			schema_version: "20260105000000",
			files: {
				...manifest.files,
				"roles.sql": {
					...manifest.files["roles.sql"],
					sha256: sha256("another file"),
				},
			},
		}),
	});
	const expected = join(scratch, "production counts.json");
	writeFileSync(
		expected,
		JSON.stringify({
			...counted,
			"public.drill_items": 4,
			"public.drill_gone": 7,
		}),
	);
	const failed = drill([
		...basic(backupFile(sealed(tarGz(wrong))), "p2"),
		"--expect",
		expected,
	]);
	assert.equal(failed.status, 1, failed.text);
	for (const reason of [
		"- the restored copy is system p1, not p2: this is another system's backup",
		"- the manifest says system p1, not p2",
		"- not the files the manifest recorded (size or hash differs): roles.sql",
		"- 1 table(s) differ from the counts taken when the backup was made",
		"- the restored migration history ends at 20260102000000, the manifest says 20260105000000",
		"- 1 polic(ies) on storage tables after the restore, 3 when the backup was made",
		"- 1 pg_cron job(s) after cron-jobs.sql, 2 when the backup was made",
		"- 2 table(s) differ from the production counts given with --expect",
	]) {
		assert.ok(failed.text.includes(reason), `${reason}\n${failed.text}`);
	}
	assert.match(
		failed.text,
		/MANIFEST public\.drill_items: 4 when it was dumped, restored 3/,
	);
	assert.match(
		failed.text,
		/EXPECTED public\.drill_gone: production 7, restored absent/,
	);
	assert.match(
		failed.text,
		/EXPECTED public\.drill_items: production 4, restored 3/,
	);
	assert.match(
		failed.text,
		/RESTORE DRILL: FAIL {3}\(\d+ s; container removed, and the decrypted dump with it\)/,
	);
	assertGone("after a FAIL");
});

test("an archive that does not define a platform schema its data needs (a backup made before the definitions were packed): FAIL with the way out, and --platform-sql is that way", {
	skip: SKIP,
}, () => {
	const bytes = sealed(
		tarGz(plainEntries({ "data.sql": dataSql({ more: STORAGE_ROWS }) })),
	);
	const without = drill(basic(backupFile(bytes)));
	assert.equal(without.status, 1, without.text);
	assert.match(
		without.text,
		/the dump carries rows for, but no definition of: storage/,
	);
	assert.match(
		without.text,
		/- this archive does not hold the platform's definitions \(a backup made before they were added\): give --reference <a running local stack's database container> or --platform-sql <a file saved with --save-platform-sql>/,
	);
	assertGone("after a FAIL");

	const given = join(scratch, "platform given.sql");
	writeFileSync(given, STORAGE_SCHEMA);
	const saved = join(scratch, "platform saved.sql");
	// --keep-on-failure keeps no drill that passed.
	const withFile = drill([
		...basic(backupFile(bytes)),
		"--platform-sql",
		given,
		"--save-platform-sql",
		saved,
		"--keep-on-failure",
	]);
	assert.equal(withFile.status, 0, withFile.text);
	assert.match(
		withFile.text,
		/RESTORE DRILL: PASS {3}\(\d+ s; container removed, and the decrypted dump with it\)/,
	);
	assert.match(
		withFile.text,
		/definition taken from the file given with --platform-sql/,
	);
	assert.match(withFile.text, /storage: 2 tables/);
	assert.match(withFile.text, /definition saved to platform saved\.sql/);
	assert.equal(readFileSync(saved, "utf8"), STORAGE_SCHEMA);
	// A policy of a definition that came from somewhere else is not this backup's, so it is not applied.
	assert.match(withFile.text, /policies on storage tables: 0 /);
	assert.match(
		withFile.text,
		/6 tables, 11 rows in the dump, 11 rows restored, 0 table\(s\) different/,
	);
	assert.match(withFile.text, /NOT COMPARED WITH PRODUCTION/);
	assertGone("after a PASS");

	// A definition that creates a schema which is not the platform's is refused: the drill drops what it defines.
	const hostile = join(scratch, "platform hostile.sql");
	writeFileSync(
		hostile,
		`${STORAGE_SCHEMA}CREATE SCHEMA IF NOT EXISTS "public";\n`,
	);
	const refused = drill([
		...basic(backupFile(bytes)),
		"--platform-sql",
		hostile,
	]);
	assert.equal(refused.status, 1, refused.text);
	assert.match(
		refused.text,
		/- the platform definition creates a schema that is not the platform's/,
	);
	assertGone("after a FAIL");
});

test("archives that are not what the workflow makes (equivalence partitions, error guessing): no data, a dump cut inside a table, a file cut inside the stream", {
	skip: SKIP,
}, () => {
	// Which drill is kept (decision table with the PASS cases above): a failed one with --keep-on-failure is, a
	// failed one with --keep alone is not.
	const noData = drill([
		...basic(
			backupFile(sealed(tarGz(plainEntries({ "data.sql": undefined })))),
		),
		"--keep-on-failure",
	]);
	assert.equal(noData.status, 1, noData.text);
	assert.match(noData.text, /- the backup has no data\.sql/);
	assert.match(
		noData.text,
		/RESTORE DRILL: FAIL {3}\(\d+ s; container KEPT on request, with the plain dump inside/,
	);
	assert.equal(containerListed(), true, "a failed drill kept to look at");

	const open = dataSql().replace(
		/\\\.\n\nCOPY "public"\."drill_empty"[\s\S]*$/,
		"",
	);
	assert.match(
		open,
		/3\tthird\ty\n$/,
		"the fixture ends inside the rows of drill_items",
	);
	const cutDump = drill([
		...basic(backupFile(sealed(tarGz(plainEntries({ "data.sql": open }))))),
		"--keep",
	]);
	assert.equal(cutDump.status, 1, cutDump.text);
	assert.match(
		cutDump.text,
		/restore-drill: removing the container an earlier drill left behind/,
	);
	assert.match(
		cutDump.text,
		/- the data dump ends inside a table's rows: the backup was cut short/,
	);
	assert.match(
		cutDump.text,
		/RESTORE DRILL: FAIL {3}\(\d+ s; container removed, and the decrypted dump with it\)/,
	);
	assertGone("a dump cut short");

	// 300 KiB that do not compress: the key opens the first chunk, and the stream breaks while it is unpacked.
	const large = sealed(
		tarGz([...plainEntries(), ["padding.bin", randomBytes(300 * 1024)]]),
	);
	const cutFile = drill(
		basic(backupFile(large.subarray(0, Math.floor(large.length / 2)))),
	);
	assert.equal(cutFile.status, 1, cutFile.text);
	assert.match(
		cutFile.text,
		/0\/6 check that the key opens the backup\n {2}yes/,
	);
	assert.match(
		cutFile.text,
		/- decryption failed: the file is (damaged or )?cut short/,
	);
	assert.match(
		cutFile.text,
		/RESTORE DRILL: FAIL {3}\(\d+ s; container removed, and the decrypted dump with it\)/,
	);
	assertGone("a file cut short");
});

test("a member that names a place outside the archive writes nothing there (security), and a drill can be kept to look at", {
	skip: SKIP,
}, (t) => {
	t.after(() => docker(["rm", "-f", "-v", CONTAINER]));
	const bytes = sealed(
		tarGz([
			["../escape.txt", "outside\n"],
			["/escape-absolute.txt", "outside\n"],
			["../../tmp/escape-deeper.txt", "outside\n"],
			...plainEntries(),
		]),
	);
	const result = drill([
		...basic(backupFile(bytes)),
		"--keep",
		"--keep-on-failure",
	]);
	assert.match(
		result.text,
		/container KEPT on request, with the plain dump inside/,
	);
	assert.equal(containerListed(), true);
	const outside = insideContainer(
		"ls /escape.txt /escape-absolute.txt /tmp/escape-deeper.txt /restore/../escape.txt 2>/dev/null | wc -l",
	);
	assert.equal(
		outside.stdout.trim(),
		"0",
		"nothing was written outside /restore",
	);
	// The image's tar takes the leading "../" and "/" off such names (another tar refuses the archive): either way the
	// members stay under /restore, where nothing reads them, and the drill says that they are there.
	if (result.status === 0) {
		assert.match(
			result.text,
			/note: 3 other member\(s\) of the archive are not pieces the workflow packs; nothing reads them/,
		);
		assert.match(
			result.text,
			/5 tables, 10 rows in the dump, 10 rows restored/,
		);
	} else {
		assert.match(result.text, /- the decrypted archive could not be unpacked/);
	}
});

test("a restore that fails prints the error and never the row (security, error guessing): a missing table, a NOT NULL violation, a number that is none", {
	skip: SKIP,
}, () => {
	const cases = [
		[
			dataSql({
				more: [
					'COPY "public"."drill_missing" ("id", "note") FROM stdin;',
					`1\t${MARKER}`,
					"\\.",
				],
			}),
			/ERROR: {2}relation "public\.drill_missing" does not exist/,
		],
		[
			dataSql({ items: [...ITEMS, `4\t\\N\t${MARKER}`] }),
			/ERROR: {2}null value in column "note" of relation "drill_items" violates not-null constraint/,
		],
		[
			dataSql({ items: [...ITEMS, `${MARKER}\tfourth\t\\N`] }),
			/ERROR: {2}invalid input syntax for type integer: "<value hidden>"/,
		],
	];
	for (const [data, line] of cases) {
		const { status, text } = drill(
			basic(backupFile(sealed(tarGz(plainEntries({ "data.sql": data }))))),
		);
		assert.equal(status, 1, text);
		assert.match(text, line);
		assert.match(
			text,
			/- the restore stopped with an error and was rolled back/,
		);
		// One transaction: nothing of the backup stayed, and no count was taken of half a restore.
		assert.doesNotMatch(text, /5\/6 count every table/);
		assert.equal((text.match(/ERROR:/g) ?? []).length, 1, text);
		assertGone(`${line}`);
	}
});

test("the stack drill's steps, run in the drill's own container: the history's tables are made when the stack has none, the archive's policies are applied, its jobs are not", {
	skip: SKIP,
}, async (t) => {
	t.after(() => removeContainer());
	const said = [];
	const say = (line) => said.push(line);
	const answer = await startContainer(IMAGE, 5);
	assert.match(answer, /^PostgreSQL \d+.*, scheduled jobs off$/);
	// What a stack's storage service makes when it starts. The login tables are in the image.
	const service = insideContainer(
		"psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 -c 'create schema if not exists storage; create table storage.buckets (id text primary key, name text not null); create table storage.objects (id uuid primary key, bucket_id text, name text); alter table storage.objects enable row level security;'",
	);
	assert.equal(service.status, 0, service.stderr);
	const file = backupFile(sealed(tarGz(await fullEntries())));
	const archive = await unpack({
		docker: "docker",
		container: CONTAINER,
		source: decrypted({ parts: [file], identityFile }),
		say,
	});
	assert.equal(archive.manifest.system_id, "p1");
	assert.deepEqual(Object.keys(archive.files).sort(), [
		"cron-jobs.sql",
		"data.sql",
		"manifest.json",
		"migrations.sql",
		"platform-schema.sql",
		"roles.sql",
		"schema.sql",
		"storage-schema.sql",
	]);
	const restored = await restore({
		docker: "docker",
		container: CONTAINER,
		flavour: "stack",
		say,
	});
	assert.equal(restored.policies, 1);
	const facts = await verify({
		docker: "docker",
		container: CONTAINER,
		flavour: "stack",
		say,
	});
	assert.equal(facts.migrations, "2");
	assert.equal(facts.schema_version, "20260102000000");
	assert.equal(facts.storage_policies, "1");
	assert.equal(
		facts.cron_jobs,
		"0",
		"a stack would run the jobs, so its drill does not create them",
	);
	assert.equal(facts.system, "p1");
	assert.equal(facts.different, "0");
	const verdict = judge({
		facts,
		archive,
		options: { system: "p1", flavour: "stack" },
		policies: restored.policies,
	});
	assert.deepEqual(verdict.reasons, []);
	assert.equal(verdict.schemaVersion, "20260102000000");
	assert.equal(verdict.compared.length, 1);
	const text = said.join("\n");
	assert.ok(!text.includes(MARKER) && !text.includes(EMAIL));
	assert.equal(await removeContainer(), true);
	assertGone("after the steps");
});

test("the --reference case: the platform's definitions are copied out of another local stack, read-only", {
	skip:
		SKIP ||
		(process.env.RESTORE_DRILL_TEST_REFERENCE
			? false
			: "RESTORE_DRILL_TEST_REFERENCE names no reference container"),
}, () => {
	const reference = process.env.RESTORE_DRILL_TEST_REFERENCE;
	const bytes = sealed(
		tarGz(plainEntries({ "data.sql": dataSql({ more: STORAGE_ROWS }) })),
	);
	// Without --image: the drill takes the image the reference runs.
	const { status, text } = drill(
		[...basic(backupFile(bytes)), "--reference", reference],
		{ image: false },
	);
	assert.equal(status, 0, text);
	assert.ok(
		text.includes(
			`definition copied from ${reference} (schema only, read-only): it is that stack's, not production's`,
		),
	);
	assert.match(
		text,
		/6 tables, 11 rows in the dump, 11 rows restored, 0 table\(s\) different/,
	);
	assert.match(text, /policies on storage tables: 0 /);
	assertGone("after a PASS");
});

test("a container nobody removed removes itself (state transition): the timer inside it stops it after --minutes", {
	skip: SKIP,
}, async (t) => {
	t.after(() => docker(["rm", "-f", "-v", CONTAINER]));
	const started = Date.now();
	const { status, text } = drill([
		...basic(backupFile(sealed(tarGz(plainEntries())))),
		"--keep",
		"--minutes",
		"1",
	]);
	assert.equal(status, 0, text);
	assert.match(
		text,
		/it stops and removes itself after 1 minutes whatever happens to this script/,
	);
	assert.match(
		text,
		/container KEPT on request, with the plain dump inside; it stops itself 1 min after its start/,
	);
	assert.equal(containerListed(), true, "kept, and nobody removes it");
	while (containerListed() && Date.now() - started < 150_000) {
		await new Promise((done) => setTimeout(done, 3000));
	}
	const seconds = Math.round((Date.now() - started) / 1000);
	assert.equal(
		containerListed(),
		false,
		`gone by itself (waited ${seconds} s)`,
	);
	assert.ok(seconds >= 55, `not before its minute was over (${seconds} s)`);
});
