// The RLS audit's own tests (#118): techniques: equivalence partitions of the guard (RLS_AUDIT unset, 0, true, 1;
// the URL missing, blank, malformed, local, remote); a decision table of the exit code (each check passing or failing
// × the self-test catching both, one or none of its planted faults); partitions of a probe's answer (rows, none, a
// refusal, a malformed probe, any other error) for reads and for writes; boundary of a count (0, 1); and error guessing:
// an object name that could inject SQL is refused, a line never repeats or reorders its objects, and the database run
// (with RLS_AUDIT_TEST_DATABASE_URL, a local stack) passes, catches its planted faults and leaves nothing behind.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	changedFrom,
	checkLine,
	exitCode,
	finding,
	label,
	main,
	otherRows,
	sameAnswer,
	seenFrom,
	settingsFrom,
	storeColumn,
	UsageError,
} from "./rls-audit.mjs";

describe("the guard", () => {
	for (const value of [undefined, "", "0", "true", "yes", " 1"]) {
		it(`refuses to start with RLS_AUDIT=${JSON.stringify(value)}`, () => {
			assert.throws(
				() =>
					settingsFrom({
						RLS_AUDIT: value,
						DATABASE_URL: "postgresql://127.0.0.1/x",
					}),
				UsageError,
			);
		});
	}

	it("refuses to start without a database URL, or with a blank or malformed one", () => {
		for (const url of [undefined, "", "   ", "not a url"]) {
			assert.throws(
				() => settingsFrom({ RLS_AUDIT: "1", DATABASE_URL: url }),
				UsageError,
			);
		}
	});

	it("tells a local database from a remote one", () => {
		assert.equal(
			settingsFrom({
				RLS_AUDIT: "1",
				DATABASE_URL: "postgresql://u:p@127.0.0.1:54322/postgres",
			}).local,
			true,
		);
		assert.equal(
			settingsFrom({
				RLS_AUDIT: "1",
				DATABASE_URL: "postgresql://u:p@localhost/postgres",
			}).local,
			true,
		);
		assert.equal(
			settingsFrom({
				RLS_AUDIT: "1",
				SUPABASE_DB_URL: "postgresql://db.example.invalid:5432/postgres",
			}).local,
			false,
		);
	});

	it("exits 2 without RLS_AUDIT and never opens a connection", async () => {
		const original = console.error;
		const errors = [];
		console.error = (line) => errors.push(line);
		try {
			assert.equal(
				await main({ DATABASE_URL: "postgresql://u:secret@127.0.0.1:1/x" }),
				2,
			);
		} finally {
			console.error = original;
		}
		assert.equal(errors.length, 1);
		assert.doesNotMatch(errors[0], /secret/);
	});
});

describe("a probe's answer", () => {
	it("counts rows for a read, 0 for a refusal, and names any other error", () => {
		assert.equal(seenFrom({ rows: [{ count: "0" }] }), 0);
		assert.equal(seenFrom({ rows: [{ count: "1" }] }), 1);
		assert.equal(seenFrom({ error: "42501" }), 0);
		assert.equal(seenFrom({ error: "42P18" }), "error 42P18");
		assert.equal(seenFrom({ error: "22023" }), "error 22023");
	});

	it("counts rows changed for a write, 0 when any refusal stopped it, and names a malformed probe", () => {
		assert.equal(changedFrom({ rows: [{ count: 2 }] }), 2);
		assert.equal(changedFrom({ error: "42501" }), 0);
		assert.equal(changedFrom({ error: "55000" }), 0);
		assert.equal(changedFrom({ error: "23514" }), 0);
		assert.equal(changedFrom({ error: "42703" }), "error 42703");
	});

	it("is a finding at one row and at a named error, not at none", () => {
		assert.equal(finding(0), false);
		assert.equal(finding(1), true);
		assert.equal(finding("error 42P18"), true);
	});

	it("compares two answers by their rows or their SQLSTATE", () => {
		assert.equal(sameAnswer({ rows: [{ a: 0 }] }, { rows: [{ a: 0 }] }), true);
		assert.equal(sameAnswer({ rows: [{ a: 1 }] }, { rows: [{ a: 0 }] }), false);
		assert.equal(sameAnswer({ error: "42501" }, { error: "42501" }), true);
		assert.equal(sameAnswer({ error: "42501" }, { rows: [] }), false);
		assert.equal(sameAnswer({ error: "42501" }, { error: "22023" }), false);
	});
});

describe("the catalogue's relations", () => {
	it("name their store by store_id, by id for stores, or not at all", () => {
		assert.equal(storeColumn({ name: "stores", has_store: false }), "id");
		assert.equal(storeColumn({ name: "shifts", has_store: true }), "store_id");
		assert.equal(storeColumn({ name: "tenants", has_store: false }), null);
	});

	it("read the rows of every other tenant, not only tenant B's", () => {
		assert.equal(
			otherRows({ name: "invoices", has_tenant: true }),
			'select count(*) from public."invoices" where tenant_id <> $1::uuid',
		);
		assert.equal(
			otherRows({ name: "store_view", has_tenant: false }),
			'select count(*) from public."store_view" where store_id <> all ($1::uuid[])',
		);
	});

	it("refuse an object name that could carry SQL", () => {
		for (const name of ['x"; drop table t; --', "Invoices", "a b", "x;y", ""]) {
			assert.throws(() => otherRows({ name, has_tenant: true }));
		}
	});
});

describe("the output", () => {
	it("passes with counts only, and fails naming each object once, sorted", () => {
		assert.equal(
			checkLine({ name: "read", checked: 3, failures: [] }),
			"PASS read: 3 checked, 0 failed",
		);
		assert.equal(
			checkLine({
				name: "write",
				checked: 5,
				failures: ["b (staff update)", "a (viewer update)", "b (staff update)"],
			}),
			"FAIL write: 5 checked, 3 failed: a (viewer update), b (staff update)",
		);
		assert.equal(label("t", "anon", 2), "t (anon)");
		assert.equal(label("t", "anon", "error 42P18"), "t (anon, error 42P18)");
	});

	it("exits 0 only when every check passes and the self-test caught both faults", () => {
		const pass = [{ failures: [] }, { failures: [] }];
		const fail = [{ failures: [] }, { failures: ["x"] }];
		const cases = [
			[pass, true, true, 0],
			[pass, true, false, 1],
			[pass, false, true, 1],
			[pass, false, false, 1],
			[fail, true, true, 1],
		];
		for (const [checks, caughtTable, caughtLeak, code] of cases) {
			assert.equal(exitCode(checks, { caughtTable, caughtLeak }), code);
		}
	});
});

const database = process.env.RLS_AUDIT_TEST_DATABASE_URL;
describe("a run on a local stack", {
	skip: database ? false : "set RLS_AUDIT_TEST_DATABASE_URL to a local stack",
}, () => {
	it("passes, reports its self-test caught, prints no address or key, and leaves nothing behind", async () => {
		const lines = [];
		const code = await main(
			{ RLS_AUDIT: "1", DATABASE_URL: database },
			(line) => lines.push(line),
		);
		assert.equal(code, 0, lines.join("\n"));
		assert.ok(lines.some((line) => line.startsWith("PASS self-test")));
		assert.equal(lines.filter((line) => line.startsWith("FAIL")).length, 0);
		for (const line of lines) {
			assert.doesNotMatch(
				line,
				/@example\.com|rls-audit-[0-9a-f]{8}|[0-9a-f]{8}-[0-9a-f]{4}-|postgres(ql)?:\/\//,
			);
		}
		const { createRequire } = await import("node:module");
		const { pathToFileURL } = await import("node:url");
		const entry = createRequire(
			new URL("../packages/sync/package.json", import.meta.url),
		).resolve("postgres");
		const { default: postgres } = await import(pathToFileURL(entry).href);
		const sql = postgres(database, { max: 1, onnotice: () => undefined });
		try {
			const [left] = await sql`select
				(select count(*) from public.tenants where slug like 'rls-audit-%')::int as tenants,
				(select count(*) from auth.users where email like 'rls-audit-%')::int as users,
				(select count(*) from pg_class where relname like 'rls_audit_self_test%')::int as tables`;
			assert.deepEqual(left, { tenants: 0, users: 0, tables: 0 });
		} finally {
			await sql.end({ timeout: 5 });
		}
	});
});
