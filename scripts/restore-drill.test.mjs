// node --test scripts/restore-drill.test.mjs: the restore drill's rules (#352, operations.md 4.10), without Docker.
// Techniques: equivalence partitions of the arguments (missing, unknown, a flag without its value); a decision table
// of the refusals (the build machine's port base 543, a malformed base, the repository or a folder inside it, a file,
// a folder that is not empty); boundary values of the parts (one file, contiguous parts from any part, a gap, a folder
// of two backups); the config rewrite checked against the repository's own config.toml (every 543xx port moved, the
// project id, the seed off) and refused on an unexpected shape; the restore order and the auth data of an older
// backup; the count comparison. The whole drill (decrypt, a throwaway stack, restore, counts) is run by hand, as
// operations.md 4.10 records.

import assert from "node:assert/strict";
import {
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
	backupParts,
	COUNT_QUERY,
	compareCounts,
	DEFAULT_PORT_BASE,
	drillConfig,
	PROJECT_ID,
	parseArgs,
	refusal,
	restoreScript,
} from "./restore-drill.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const required = ["--backup", "b.age", "--identity", "key.txt", "--stack-dir"];

test("the arguments: three are required, a flag needs its value, nothing unknown", () => {
	const options = parseArgs([...required, "drill"]);
	assert.equal(options.portBase, DEFAULT_PORT_BASE);
	assert.equal(options.age, "age");
	assert.equal(options.keepStack, false);
	assert.equal(parseArgs([...required, "d", "--keep-stack"]).keepStack, true);
	assert.throws(
		() => parseArgs(["--backup", "b.age", "--identity", "k"]),
		/--stack-dir is required/,
	);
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
});

test("the restore runs roles, schema, then data with triggers off, and adds an older backup's auth data once", () => {
	const files = {
		"roles.sql": "-- roles",
		"schema.sql": "-- schema",
		"data.sql": 'COPY "public"."stores" FROM stdin;\n\\.',
	};
	const script = restoreScript(files);
	const order = [
		"-- roles",
		"-- schema",
		"SET session_replication_role = replica;",
		'COPY "public"',
	];
	const at = order.map((text) => script.indexOf(text));
	assert.ok(
		at.every(
			(position, index) =>
				position >= 0 && (index === 0 || position > at[index - 1]),
		),
	);
	assert.doesNotMatch(script, /-- auth/);
	assert.match(
		restoreScript({ ...files, "auth-data.sql": "-- auth" }),
		/-- auth/,
	);
	const withAuth = {
		...files,
		"data.sql": 'COPY "auth"."users" FROM stdin;\n\\.',
		"auth-data.sql": "-- auth",
	};
	assert.doesNotMatch(restoreScript(withAuth), /-- auth/);
	for (const name of ["roles.sql", "schema.sql", "data.sql"]) {
		const missing = { ...files };
		delete missing[name];
		assert.throws(
			() => restoreScript(missing),
			new RegExp(`no ${name.replace(".", "\\.")}`),
		);
	}
});

test("the count compares every table both ways, and the query counts public, app and auth.users", () => {
	assert.deepEqual(
		compareCounts({ "public.a": 1, "app.b": 2 }, { "public.a": 1, "app.b": 2 }),
		[],
	);
	assert.deepEqual(
		compareCounts(
			{ "public.a": 1, "public.c": 0 },
			{ "public.a": 2, "app.b": 3 },
		),
		[
			{ table: "app.b", expected: 3, restored: null },
			{ table: "public.a", expected: 2, restored: 1 },
			{ table: "public.c", expected: null, restored: 0 },
		],
	);
	assert.match(COUNT_QUERY, /table_schema in \('public', 'app'\)/);
	assert.match(COUNT_QUERY, /table_name = 'users'/);
});
