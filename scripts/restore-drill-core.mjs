// What the two restore drills share (operations.md 4.10): scripts/restore-drill.mjs restores into a throwaway
// Supabase stack it starts, scripts/restore-drill-docker.mjs into one throwaway Postgres container without a
// network. Both hand the work to the steps here.
//
// The backup is decrypted in this process and streamed straight into the database container, where it is unpacked
// under /restore: the plain dump never touches this machine's disk, and it goes away with the container. Everything
// that reads the dump (scripts/restore-drill/*.sh and verify.sql) runs inside that container.
//
// Nothing here prints a row. psql runs with VERBOSITY=terse and its output stays in a log inside the container; of
// that log only ERROR and FATAL lines come out, with a quoted value at their end hidden. Counts and table names are
// printed; the key file is read by the decryption only, and no line of it is ever repeated.

import { spawn } from "node:child_process";
import { once } from "node:events";
import {
	closeSync,
	createReadStream,
	existsSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	AgeError,
	decryptChunks,
	openInput,
	parseIdentities,
	readIdentityFile,
	VERSION_LINE,
} from "./age-node.mjs";

/** The drill's own container, and the database container of the drill's own stack. Nothing else is ever written to. */
export const CONTAINER = "fnb_restore_drill";
export const STACK_CONTAINER = "supabase_db_fnb_restore_drill";
export const ARCHIVE_FILES = ["roles.sql", "schema.sql", "data.sql"];
export const SYSTEM_ID = /^p[1-9][0-9]?$/;

const ASSETS = fileURLToPath(new URL("./restore-drill/", import.meta.url));
const PART = /\.part-(\d{3})$/;

/** A script that runs inside the container, with LF line endings whatever the checkout made of it. */
function asset(name) {
	return readFileSync(join(ASSETS, name), "utf8").replace(/\r\n/g, "\n");
}

// ---- the backup's files ----------------------------------------------------------------------------------------------

/** The backup's encrypted files in order: one file, or every part of one backup. */
export function backupParts(path) {
	const absolute = resolve(path);
	if (!existsSync(absolute)) throw new Error("the backup was not found");
	if (statSync(absolute).isDirectory()) {
		const names = readdirSync(absolute).filter(
			(name) => name.endsWith(".age") || PART.test(name),
		);
		if (names.length === 0) throw new Error("the folder holds no backup file");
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

/** Why these files cannot be a backup, or null: the first must hold bytes and start as an age file does. */
export function backupProblem(parts) {
	const size = statSync(parts[0]).size;
	if (size === 0) return "the backup is empty";
	const head = Buffer.alloc(VERSION_LINE.length);
	const descriptor = openSync(parts[0], "r");
	try {
		readSync(descriptor, head, 0, head.length, 0);
	} finally {
		closeSync(descriptor);
	}
	if (head.toString("latin1") !== VERSION_LINE) {
		return "the backup does not start like an age file (age-encryption.org/v1)";
	}
	return null;
}

export function bytesOf(parts) {
	return parts.reduce((sum, file) => sum + statSync(file).size, 0);
}

/**
 * The production counts of an --expect file, checked and as one line for the container: an object of table names
 * to whole numbers, as `restore-drill.mjs --count-query` answers in the cloud project's SQL editor.
 */
export function expectText(text) {
	let value;
	try {
		value = JSON.parse(text);
	} catch {
		throw new Error("--expect is not JSON");
	}
	if (
		typeof value !== "object" ||
		value === null ||
		Array.isArray(value) ||
		Object.keys(value).length === 0 ||
		Object.entries(value).some(
			([name, count]) =>
				!/^[a-z_][a-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/.test(name) ||
				!Number.isInteger(count) ||
				count < 0,
		)
	) {
		throw new Error(
			"--expect must be the JSON of restore-drill.mjs --count-query: table names with whole numbers",
		);
	}
	return JSON.stringify(value);
}

// ---- what may be printed ---------------------------------------------------------------------------------------------

/**
 * The ERROR and FATAL lines of a psql log, safe to print: nothing else of the log (no DETAIL, no CONTEXT, no LINE),
 * and a quoted piece of the input at the end of a message hidden (invalid input syntax for type uuid: "…", syntax
 * error at or near "…"). Names of tables, columns and constraints stay. At most `limit` lines of 300 characters.
 */
export function errorLines(text, limit = 5) {
	return `${text ?? ""}`
		.split(/\r?\n/)
		.map((line) => /(?:ERROR|FATAL):\s.*$/.exec(line)?.[0])
		.filter((line) => line !== undefined)
		.slice(0, limit)
		.map((line) =>
			line
				.replace(/(:\s+| at or near )".*"\s*$/, '$1"<value hidden>"')
				.replace(/[^\x20-\x7e]/g, "?")
				.slice(0, 300),
		);
}

/** The values of a `NAME|a|b` line protocol: every line that starts with `name|`, split at the bars. */
export function tagged(text, name) {
	return `${text ?? ""}`
		.split(/\r?\n/)
		.filter((line) => line.startsWith(`${name}|`))
		.map((line) => line.slice(name.length + 1).split("|"));
}

// ---- processes -------------------------------------------------------------------------------------------------------

/** Runs a command to its end: `{ status, stdout, stderr }`. `input` goes to its standard input. */
export function execute(command, args, { input, env } = {}) {
	return new Promise((done) => {
		let child;
		try {
			child = spawn(command, args, {
				env: env ?? process.env,
				stdio: ["pipe", "pipe", "pipe"],
				windowsHide: true,
			});
		} catch {
			done({ status: -1, stdout: "", stderr: `${command} could not start` });
			return;
		}
		const out = [];
		const err = [];
		child.stdout.on("data", (chunk) => out.push(chunk));
		child.stderr.on("data", (chunk) => err.push(chunk));
		child.on("error", () =>
			done({ status: -1, stdout: "", stderr: `${command} could not start` }),
		);
		child.on("close", (status) =>
			done({
				status: status ?? -1,
				stdout: Buffer.concat(out).toString("utf8").replace(/\r\n/g, "\n"),
				stderr: Buffer.concat(err).toString("utf8").replace(/\r\n/g, "\n"),
			}),
		);
		child.stdin.on("error", () => {});
		child.stdin.end(input ?? "");
	});
}

/** Feeds chunks into a command's standard input, waiting while it is full: `{ status, sourceError }`. */
export async function pipeInto(chunks, command, args) {
	const child = spawn(command, args, {
		stdio: ["pipe", "ignore", "ignore"],
		windowsHide: true,
	});
	const closed = new Promise((done) => {
		child.on("close", (status) => done(status ?? -1));
		child.on("error", () => done(-1));
	});
	let broken = false;
	child.stdin.on("error", () => {
		broken = true;
	});
	let sourceError = null;
	try {
		for await (const chunk of chunks) {
			if (broken) break;
			if (!child.stdin.write(chunk)) {
				await Promise.race([
					once(child.stdin, "drain").catch(() => {}),
					closed,
				]);
			}
		}
	} catch (error) {
		sourceError = error;
	}
	child.stdin.end();
	return { status: await closed, sourceError };
}

/**
 * The decrypted bytes of a backup: `{ chunks, close, failure }`. Without `age` this process decrypts
 * (scripts/age-node.mjs); with it the named age-compatible command does, and only the path of the key file is given
 * to it. `failure()` says after the stream ended why it failed, or null.
 */
export function decrypted({ parts, identityFile, age }) {
	if (age === undefined) {
		const identities = parseIdentities(readIdentityFile(identityFile));
		const read = openInput(parts);
		return {
			chunks: decryptChunks(read, identities),
			close: () => read.close(),
			failure: async () => null,
		};
	}
	const [command, prefix] = /\.m?js$/.test(age)
		? [process.execPath, [age]]
		: [age, []];
	const child = spawn(
		command,
		[...prefix, "--decrypt", "-i", resolve(identityFile)],
		{ stdio: ["pipe", "pipe", "ignore"], windowsHide: true },
	);
	const closed = new Promise((done) => {
		child.on("close", (status) => done(status ?? -1));
		child.on("error", () => done(-1));
	});
	child.stdin.on("error", () => {});
	(async () => {
		for (const part of parts) {
			for await (const chunk of createReadStream(part)) {
				if (!child.stdin.write(chunk)) {
					await Promise.race([
						once(child.stdin, "drain").catch(() => {}),
						closed,
					]);
				}
			}
		}
		child.stdin.end();
	})().catch(() => {});
	return {
		chunks: child.stdout,
		close: () => {
			child.stdout.destroy();
			child.kill();
		},
		failure: async () =>
			(await closed) === 0 ? null : "the decrypt command refused the file",
	};
}

const WRONG_KEY =
	"decryption failed: this key file does not open the backup (another key, or the file is damaged)";

/** Whether the key opens the backup and a gzip archive is inside, read from its first two bytes: null, or why not. */
export async function keyProblem(options) {
	let source;
	try {
		source = decrypted(options);
	} catch (error) {
		return error instanceof AgeError ? error.message : WRONG_KEY;
	}
	let head = Buffer.alloc(0);
	try {
		for await (const chunk of source.chunks) {
			head = Buffer.concat([head, chunk]);
			if (head.length >= 2) break;
		}
	} catch (error) {
		return error instanceof AgeError
			? `decryption failed: ${error.message}`
			: WRONG_KEY;
	} finally {
		source.close();
	}
	if (head.length < 2) return WRONG_KEY;
	return head[0] === 0x1f && head[1] === 0x8b
		? null
		: "the key opens the file, but what is inside is not the gzip archive the workflow makes";
}

// ---- the steps inside the container ------------------------------------------------------------------------------------

export class DrillFailure extends Error {}

function target(container) {
	if (container !== CONTAINER && container !== STACK_CONTAINER) {
		throw new DrillFailure(
			"that container is not a drill's; nothing was touched",
		);
	}
	return container;
}

/** Decrypts the backup into /restore inside the container, and says what the archive holds. */
export async function unpack({ docker, container, source, say }) {
	const name = target(container);
	const piped = await pipeInto(source.chunks, docker, [
		"exec",
		"-i",
		name,
		"sh",
		"-c",
		"umask 077; rm -rf /restore && mkdir -p /restore && tar -xzf - -C /restore 2> /tmp/unpack.err",
	]);
	source.close();
	const refused = await source.failure();
	if (piped.sourceError !== null || refused !== null) {
		const reason = piped.sourceError;
		throw new DrillFailure(
			reason instanceof AgeError
				? `decryption failed: ${reason.message}`
				: WRONG_KEY,
		);
	}
	if (piped.status !== 0) {
		throw new DrillFailure(
			"the decrypted archive could not be unpacked (not the tar.gz the workflow makes, or cut short)",
		);
	}
	const scan = await execute(docker, ["exec", "-i", name, "sh", "-s"], {
		input: asset("scan.sh"),
	});
	if (scan.status !== 0) {
		throw new DrillFailure("the unpacked archive could not be read");
	}
	const files = Object.fromEntries(
		tagged(scan.stdout, "FILE").map(([file, bytes, sha256]) => [
			file,
			{ bytes: Number(bytes), sha256 },
		]),
	);
	say(
		`  ${Object.entries(files)
			.map(([file, { bytes }]) => `${file} ${bytes} bytes`)
			.join("; ")}`,
	);
	const other = Number(tagged(scan.stdout, "OTHER")[0]?.[0] ?? 0);
	if (other > 0) {
		say(
			`  note: ${other} other member(s) of the archive are not pieces the workflow packs; nothing reads them`,
		);
	}
	for (const needed of ARCHIVE_FILES) {
		if (files[needed] === undefined) {
			throw new DrillFailure(`the backup has no ${needed}`);
		}
	}
	if (tagged(scan.stdout, "UNFINISHED").length > 0) {
		throw new DrillFailure(
			"the data dump ends inside a table's rows: the backup was cut short",
		);
	}
	if (tagged(scan.stdout, "TWICE").length > 0) {
		throw new DrillFailure("the dump carries the rows of one table twice");
	}
	const needed = (tagged(scan.stdout, "NEEDED")[0]?.[0] ?? "")
		.split(" ")
		.filter((schema) => schema !== "");
	for (const schema of needed) {
		if (!/^[a-z_][a-z0-9_]*$/.test(schema)) {
			throw new DrillFailure("unexpected schema name in the dump");
		}
	}
	return {
		files,
		needed,
		manifest: await readManifest({ docker, name, files }),
	};
}

async function readManifest({ docker, name, files }) {
	if (files["manifest.json"] === undefined) return null;
	if (files["manifest.json"].bytes > 5 * 1024 * 1024) {
		throw new DrillFailure(
			"the archive's manifest is not one this drill reads",
		);
	}
	const read = await execute(docker, [
		"exec",
		name,
		"cat",
		"/restore/manifest.json",
	]);
	let manifest;
	try {
		manifest = JSON.parse(read.stdout);
	} catch {
		manifest = null;
	}
	if (
		read.status !== 0 ||
		manifest === null ||
		typeof manifest !== "object" ||
		manifest.manifest !== 1 ||
		typeof manifest.system_id !== "string" ||
		!SYSTEM_ID.test(manifest.system_id) ||
		typeof manifest.counts?.before !== "object" ||
		typeof manifest.counts?.after !== "object" ||
		typeof manifest.files !== "object"
	) {
		throw new DrillFailure(
			"the archive's manifest is not one this drill reads",
		);
	}
	return manifest;
}

/** The files whose size or hash is not what the manifest recorded when the backup was made. */
export function changedFiles(files, manifest) {
	return Object.entries(manifest.files)
		.filter(
			([file, recorded]) =>
				files[file] === undefined ||
				files[file].bytes !== recorded.bytes ||
				files[file].sha256 !== recorded.sha256,
		)
		.map(([file]) => file)
		.sort();
}

/**
 * Gives the drill's own container the platform's schemas (auth, storage, …) the data expects. `definition` says
 * where their definition comes from: `{ from: "archive" }`, `{ from: "file", text }` or
 * `{ from: "reference", container }` (a running local stack's database, only read).
 */
export async function platform({ docker, container, needed, definition, say }) {
	if (container !== CONTAINER) {
		throw new DrillFailure(
			"only the drill's own container gets platform schemas",
		);
	}
	const into = ["exec", "-i", container, "sh", "-c"];
	if (definition.from === "archive") {
		const joined = await execute(docker, [
			...into,
			"cd /restore && cat $(ls platform-schema.sql storage-schema.sql 2>/dev/null) > platform-raw.sql",
		]);
		if (joined.status !== 0)
			throw new DrillFailure("the archive's definitions could not be read");
		say(
			"  definition taken from the archive (platform-schema.sql, storage-schema.sql)",
		);
	} else if (definition.from === "file") {
		const copied = await execute(
			docker,
			[...into, "umask 077; cat > /restore/platform-raw.sql"],
			{ input: definition.text },
		);
		if (copied.status !== 0)
			throw new DrillFailure("the platform definition could not be copied in");
		say("  definition taken from the file given with --platform-sql");
	} else {
		const dump = await execute(docker, [
			"exec",
			definition.container,
			"pg_dump",
			"-U",
			"supabase_admin",
			"-d",
			"postgres",
			"--schema-only",
			"--quote-all-identifiers",
			"--lock-wait-timeout=15s",
			...needed.map((schema) => `--schema=${schema}`),
		]);
		if (dump.status !== 0 || dump.stdout === "") {
			throw new DrillFailure(
				`the platform definition could not be read from ${definition.container}`,
			);
		}
		const copied = await execute(
			docker,
			[...into, "umask 077; cat > /restore/platform-raw.sql"],
			{ input: dump.stdout },
		);
		if (copied.status !== 0)
			throw new DrillFailure("the platform definition could not be copied in");
		say(
			`  definition copied from ${definition.container} (schema only, read-only): it is that stack's, not production's`,
		);
	}
	const applied = await execute(
		docker,
		[
			"exec",
			"-i",
			"-e",
			`PLATFORM_SCHEMAS=${needed.join(" ")}`,
			container,
			"sh",
			"-s",
		],
		{ input: asset("platform.sh") },
	);
	const missing = tagged(applied.stdout, "MISSING")[0]?.[0];
	if (missing !== undefined) {
		throw new DrillFailure(
			`the platform definition has no schema ${/^[a-z_0-9]+$/.test(missing) ? missing : "(unreadable)"}`,
		);
	}
	if (tagged(applied.stdout, "UNEXPECTED").length > 0) {
		throw new DrillFailure(
			"the platform definition creates a schema that is not the platform's",
		);
	}
	if (applied.status !== 0) {
		for (const line of errorLines(applied.stdout)) say(`  ${line}`);
		throw new DrillFailure("the platform's schemas could not be created");
	}
	for (const [role] of tagged(applied.stdout, "ROLE")) {
		say(`  role created for the drill: ${role}`);
	}
	say(
		`  ${tagged(applied.stdout, "TABLES")
			.map(([schema, count]) => `${schema}: ${count} tables`)
			.join("; ")}`,
	);
}

/** The platform definition that was applied (schema only: no row, no secret), to save for a later drill. */
export async function appliedDefinition({ docker, container }) {
	const read = await execute(docker, [
		"exec",
		target(container),
		"cat",
		"/restore/platform-raw.sql",
	]);
	if (read.status !== 0 || read.stdout === "") {
		throw new DrillFailure("the platform definition could not be read back");
	}
	return read.stdout;
}

/** Restores roles, schema, data, the migration history and the policies in one transaction, triggers off. */
export async function restore({ docker, container, flavour, say }) {
	const name = target(container);
	const result = await execute(
		docker,
		["exec", "-i", "-e", `FLAVOUR=${flavour}`, name, "sh", "-s"],
		{ input: asset("restore.sh") },
	);
	if (result.status !== 0) {
		for (const line of errorLines(result.stdout)) say(`  ${line}`);
		throw new DrillFailure(
			"the restore stopped with an error and was rolled back (the lines above; the whole log is /restore/restore.log inside the container)",
		);
	}
	return { policies: Number(tagged(result.stdout, "POLICIES")[0]?.[0] ?? 0) };
}

/** Counts every table and compares: with the dump itself, the manifest, and the production counts of --expect. */
export async function verify({
	docker,
	container,
	flavour,
	expect,
	countsOut,
	say,
}) {
	const name = target(container);
	const into = ["exec", "-i", name, "sh", "-c"];
	for (const [file, text] of [
		["verify.sql", asset("verify.sql")],
		["expected.json", expect ?? ""],
	]) {
		const copied = await execute(
			docker,
			[...into, `umask 077; cat > /restore/${file}`],
			{ input: text },
		);
		if (copied.status !== 0)
			throw new DrillFailure("the count step could not be prepared");
	}
	const counted = await execute(
		docker,
		[
			"exec",
			"-i",
			"-e",
			`APPLY_CRON=${flavour === "docker" ? "1" : "0"}`,
			name,
			"sh",
			"-s",
		],
		{ input: asset("verify.sh") },
	);
	const lines = counted.stdout.split("\n");
	for (const line of lines) {
		if (line.startsWith("  ")) say(line.slice(0, 240));
	}
	const result = tagged(counted.stdout, "RESULT").at(-1);
	if (tagged(counted.stdout, "PSQL_EXIT")[0]?.[0] !== "0" || !result) {
		for (const line of errorLines(counted.stdout)) say(`  ${line}`);
		throw new DrillFailure("the counts could not be taken");
	}
	const facts = Object.fromEntries(
		result.map((pair) => {
			const at = pair.indexOf("=");
			return [pair.slice(0, at), pair.slice(at + 1)];
		}),
	);
	if (countsOut !== undefined) {
		const read = await execute(docker, [
			"exec",
			name,
			"cat",
			"/restore/restored.json",
		]);
		if (read.status !== 0)
			throw new DrillFailure("the counts could not be read");
		countsOut(read.stdout);
	}
	return facts;
}

// ---- the verdict -----------------------------------------------------------------------------------------------------

const number = (value) => (/^-?\d+$/.test(`${value}`) ? Number(value) : null);

/**
 * Why the drill fails (an empty list is a PASS), and what it was compared with. `facts` is verify's answer, `archive`
 * unpack's, `options` the caller's (`system`, `expect`, `flavour`).
 */
export function judge({ facts, archive, options, policies }) {
	const reasons = [];
	const compared = [];
	const { manifest, files } = archive;
	if ((number(facts.tables) ?? 0) === 0)
		reasons.push("the dump holds no table");
	if ((number(facts.restored) ?? 0) === 0) {
		reasons.push("no row was restored: an empty backup is not a backup");
	}
	if (number(facts.different) !== 0) {
		reasons.push(
			`${facts.different} table(s) hold other row counts than the dump`,
		);
	}
	if ((number(facts.official_tables) ?? 0) === 0) {
		reasons.push("no table in public or app after the restore");
	}
	// Which system this is: the restored copy says it itself.
	const restoredSystem = SYSTEM_ID.test(facts.system ?? "")
		? facts.system
		: null;
	if (restoredSystem === null) {
		reasons.push(
			"the restored copy does not say which system it is (no app_capabilities(), or no system id)",
		);
	} else if (restoredSystem !== options.system) {
		reasons.push(
			`the restored copy is system ${restoredSystem}, not ${options.system}: this is another system's backup`,
		);
	}
	if (manifest !== null) {
		if (manifest.system_id !== options.system) {
			reasons.push(
				`the manifest says system ${manifest.system_id}, not ${options.system}`,
			);
		}
		const changed = changedFiles(files, manifest);
		if (changed.length > 0) {
			reasons.push(
				`not the files the manifest recorded (size or hash differs): ${changed.join(", ")}`,
			);
		}
		if (number(facts.manifest_diffs) !== 0) {
			reasons.push(
				`${facts.manifest_diffs} table(s) differ from the counts taken when the backup was made`,
			);
		}
		const missing = Array.isArray(manifest.missing) ? manifest.missing : [];
		if (missing.length > 0) {
			reasons.push(
				`the backup was stored without: ${missing.filter((name) => /^[a-z-]+\.sql$/.test(name)).join(", ")}`,
			);
		}
		if (files["migrations.sql"] !== undefined) {
			const version = manifest.schema_version ?? "-";
			if (facts.schema_version !== version) {
				reasons.push(
					`the restored migration history ends at ${/^\d+$/.test(facts.schema_version ?? "") ? facts.schema_version : "nothing"}, the manifest says ${/^\d+$/.test(version) ? version : "nothing"}`,
				);
			}
		}
		if (
			files["storage-schema.sql"] !== undefined &&
			typeof manifest.storage_policies === "number" &&
			number(facts.storage_policies) !== manifest.storage_policies
		) {
			reasons.push(
				`${facts.storage_policies} polic(ies) on storage tables after the restore, ${manifest.storage_policies} when the backup was made`,
			);
		}
		if (
			options.flavour === "docker" &&
			files["cron-jobs.sql"] !== undefined &&
			typeof manifest.cron_jobs === "number" &&
			number(facts.cron_jobs) !== manifest.cron_jobs
		) {
			reasons.push(
				`${facts.cron_jobs} pg_cron job(s) after cron-jobs.sql, ${manifest.cron_jobs} when the backup was made`,
			);
		}
		compared.push(
			`the backup's manifest (counts taken when it was dumped): ${facts.manifest_compared} table(s), ${facts.manifest_diffs} different`,
		);
	}
	if (options.expect !== undefined) {
		if (number(facts.expect_diffs) !== 0) {
			reasons.push(
				`${facts.expect_diffs} table(s) differ from the production counts given with --expect`,
			);
		}
		compared.push(
			`the production counts given with --expect: ${facts.expect_diffs} different`,
		);
	}
	return {
		reasons,
		compared,
		system: restoredSystem,
		schemaVersion: /^\d+$/.test(facts.schema_version ?? "")
			? facts.schema_version
			: null,
		policies,
	};
}

/** The lines of the box that ends a drill. A PASS that was compared with nothing says so inside the box. */
export function verdictBox({ verdict, seconds, cleanup }) {
	const bar =
		"================================================================";
	const passed = verdict.reasons.length === 0;
	const lines = [
		"",
		bar,
		`RESTORE DRILL: ${passed ? "PASS" : "FAIL"}   (${seconds} s; ${cleanup})`,
	];
	if (!passed) {
		for (const reason of verdict.reasons) lines.push(`  - ${reason}`);
	}
	if (verdict.system !== undefined) {
		lines.push(
			`  the restored copy says: system ${verdict.system ?? "unknown"}, schema ${verdict.schemaVersion ?? "unknown (no migration history restored)"}`,
		);
	}
	if (verdict.compared !== undefined) {
		if (verdict.compared.length === 0) {
			lines.push(
				"  NOT COMPARED WITH PRODUCTION: the archive has no manifest and no --expect was given.",
			);
			if (passed) {
				lines.push(
					"  This PASS shows only that the backup decrypts and restores, not that it is complete.",
				);
			}
		} else {
			for (const entry of verdict.compared)
				lines.push(`  compared with ${entry}`);
		}
	}
	lines.push(bar);
	return lines;
}
