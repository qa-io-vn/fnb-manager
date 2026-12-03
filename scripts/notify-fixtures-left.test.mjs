// The notification fixture check's own rules (node --test scripts/notify-fixtures-left.test.mjs; no database): the
// verdict's boundaries, the loopback guard's partitions, the query naming what ci.yml's database job counts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	databaseUrlFrom,
	LEFTOVER_QUERY,
	verdict,
} from "./notify-fixtures-left.mjs";

describe("verdict: only 0 and 0 pass", () => {
	const rows = [
		[{ tenants: 0, poll_rows: 0 }, true, "0:0"],
		[{ tenants: 1, poll_rows: 0 }, false, "1:0"],
		[{ tenants: 0, poll_rows: 1 }, false, "0:1"],
		[{ tenants: 3, poll_rows: 2 }, false, "3:2"],
		[{ tenants: "0", poll_rows: "0" }, true, "0:0"],
		[{}, false, "NaN:NaN"],
		[undefined, false, "NaN:NaN"],
	];
	for (const [row, ok, counts] of rows) {
		it(`${JSON.stringify(row)} is ${ok ? "clean" : "a leftover"}`, () => {
			const result = verdict(row);
			assert.equal(result.ok, ok);
			assert.match(result.line, new RegExp(`left: ${counts}`));
		});
	}
});

describe("the database URL: a loopback stack only", () => {
	for (const url of [
		"postgresql://postgres:postgres@127.0.0.1:54322/postgres",
		"postgresql://postgres:postgres@localhost:57122/postgres",
		"postgresql://postgres:postgres@[::1]:57122/postgres",
	]) {
		it(`takes ${new URL(url).host}`, () => {
			assert.equal(databaseUrlFrom({ DATABASE_URL: url }), url);
		});
	}
	for (const [environment, message] of [
		[{}, /set DATABASE_URL/],
		[{ DATABASE_URL: "  " }, /set DATABASE_URL/],
		[{ DATABASE_URL: "not a url" }, /not a URL/],
		[
			{ DATABASE_URL: "postgresql://db.example.com:5432/postgres" },
			/loopback/,
		],
	]) {
		it(`refuses ${JSON.stringify(environment)}`, () => {
			assert.throws(() => databaseUrlFrom(environment), message);
		});
	}
});

it("counts what ci.yml's database job counts", () => {
	const ci = readFileSync(
		new URL("../.github/workflows/ci.yml", import.meta.url),
		"utf8",
	);
	for (const piece of [
		"from public.tenants where slug like 'notify-it-%'",
		"from app.bot_poll_state where right(secret_name, 3) = '_IT'",
	]) {
		assert.ok(ci.includes(piece), `ci.yml: ${piece}`);
		assert.ok(LEFTOVER_QUERY.includes(piece), `the script: ${piece}`);
	}
	assert.doesNotMatch(LEFTOVER_QUERY, /\b(insert|update|delete|drop|alter)\b/i);
});
