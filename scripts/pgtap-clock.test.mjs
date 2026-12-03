import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_TIMES,
	fakedInstant,
	judgeTap,
	namedLibrary,
	parseTime,
	replicationAccess,
} from "./pgtap-clock.mjs";

describe("parseTime", () => {
	it("reads the boundaries of the day", () => {
		assert.equal(parseTime("00:00"), 0);
		assert.equal(parseTime("23:59"), 23 * 60 + 59);
		assert.equal(parseTime("12:30"), 750);
	});
	for (const bad of [
		"24:00",
		"23:60",
		"7:00",
		"07:5",
		"",
		" 07:00",
		"07:00 ",
		"ab:cd",
		"-1:00",
		"07:00;rm",
	]) {
		it(`refuses ${JSON.stringify(bad)}`, () => {
			assert.throws(() => parseTime(bad), /not a time/);
		});
	}
	it("knows the four default times of the issue", () => {
		assert.deepEqual(DEFAULT_TIMES, ["00:30", "06:00", "12:30", "18:30"]);
	});
});

describe("fakedInstant", () => {
	const at = (iso) => new Date(iso);
	it("gives the same Vietnam day when the time is still ahead", () => {
		assert.equal(
			fakedInstant(at("2026-12-03T05:00:00Z"), "18:30"),
			"2026-12-03 11:30:00",
		);
	});
	it("moves to the next Vietnam day when the time has passed", () => {
		assert.equal(
			fakedInstant(at("2026-12-03T05:00:00Z"), "06:00"),
			"2026-12-03 23:00:00",
		);
	});
	it("treats the exact minute as passed, so the instant is always ahead of now", () => {
		assert.equal(
			fakedInstant(at("2026-12-03T05:30:00Z"), "12:30"),
			"2026-12-04 05:30:00",
		);
		assert.equal(
			fakedInstant(at("2026-12-03T05:29:59Z"), "12:30"),
			"2026-12-03 05:30:00",
		);
	});
	it("puts 00:30 Vietnam time on the UTC day before", () => {
		assert.equal(
			fakedInstant(at("2026-12-03T05:00:00Z"), "00:30"),
			"2026-12-03 17:30:00",
		);
	});
	it("uses the Vietnam date, not the UTC date, near midnight", () => {
		assert.equal(
			fakedInstant(at("2026-12-03T17:10:00Z"), "00:30"),
			"2026-12-03 17:30:00",
		);
		assert.equal(
			fakedInstant(at("2026-12-03T17:40:00Z"), "00:30"),
			"2026-12-04 17:30:00",
		);
	});
	it("crosses a month and a year end", () => {
		assert.equal(
			fakedInstant(at("2026-12-31T16:00:00Z"), "00:30"),
			"2026-12-31 17:30:00",
		);
		assert.equal(
			fakedInstant(at("2026-12-31T18:00:00Z"), "00:30"),
			"2027-01-01 17:30:00",
		);
	});
	it("adds whole days ahead", () => {
		assert.equal(
			fakedInstant(at("2026-12-03T05:00:00Z"), "18:30", 60),
			"2027-02-01 11:30:00",
		);
	});
	for (const bad of [-1, 1.5, Number.NaN, 3661]) {
		it(`refuses ${bad} days ahead`, () => {
			assert.throws(
				() => fakedInstant(at("2026-12-03T05:00:00Z"), "18:30", bad),
				/days ahead/,
			);
		});
	}
	it("accepts 3660 days ahead", () => {
		assert.match(
			fakedInstant(at("2026-12-03T05:00:00Z"), "18:30", 3660),
			/^2036-/,
		);
	});
});

describe("judgeTap", () => {
	it("passes a complete plan", () => {
		const verdict = judgeTap("1..2\nok 1 - a\nok 2 - b\n");
		assert.equal(verdict.ok, true);
		assert.equal(verdict.passed, 2);
	});
	it("fails a not ok line and lists it", () => {
		const verdict = judgeTap("1..2\nok 1 - a\nnot ok 2 - b\n# Failed test 2\n");
		assert.equal(verdict.ok, false);
		assert.deepEqual(verdict.failed, ["not ok 2 - b"]);
	});
	it("fails a file that stopped before its plan was done", () => {
		const verdict = judgeTap("1..3\nok 1 - a\nok 2 - b\n");
		assert.equal(verdict.ok, false);
	});
	it("fails a file that ran more tests than planned", () => {
		assert.equal(judgeTap("1..1\nok 1 - a\nok 2 - b\n").ok, false);
	});
	it("fails a file with no plan", () => {
		const verdict = judgeTap("ok 1 - a\n");
		assert.equal(verdict.ok, false);
		assert.equal(verdict.planned, null);
	});
	it("fails an ERROR from psql even when every printed test passed", () => {
		const verdict = judgeTap(
			"1..1\nok 1 - a\n",
			"psql:/tmp/t.sql:9: ERROR:  boom\n",
		);
		assert.equal(verdict.ok, false);
		assert.equal(verdict.errors.length, 1);
	});
	it("reads CRLF output", () => {
		assert.equal(judgeTap("1..1\r\nok 1 - a\r\n").ok, true);
	});
	it("does not count a TODO-looking comment as a test", () => {
		assert.equal(judgeTap("1..1\n# ok 2 - not a test\nok 1 - a\n").ok, true);
	});
});

describe("replicationAccess", () => {
	const access = replicationAccess("/etc/postgresql/pg_hba.conf");
	it("adds a replication line for supabase_admin on the loopback only, marked", () => {
		assert.equal(
			access.line,
			"host replication supabase_admin 127.0.0.1/32 trust # pgtap-clock",
		);
		assert.ok(
			access.allow.startsWith(
				"grep -qF '# pgtap-clock' /etc/postgresql/pg_hba.conf || echo '",
			),
		);
	});
	it("removes only the marked line and reloads after each change", () => {
		assert.equal(
			access.revoke.startsWith(
				"grep -vF '# pgtap-clock' /etc/postgresql/pg_hba.conf > /etc/postgresql/pg_hba.conf.pgtap-clock && cat /etc/postgresql/pg_hba.conf.pgtap-clock > /etc/postgresql/pg_hba.conf; rm -f /etc/postgresql/pg_hba.conf.pgtap-clock;",
			),
			true,
		);
		for (const script of [access.allow, access.revoke])
			assert.ok(script.includes("select pg_reload_conf()"));
	});
	it("never opens replication to every host or user", () => {
		assert.doesNotMatch(access.line, /0\.0\.0\.0|::|\ball\b/);
	});
});

describe("namedLibrary: --lib, else PGTAP_CLOCK_LIB, else none", () => {
	// Equivalence partitions of the flag (given, absent) × the variable (a path, blank, unset); the flag wins.
	const rows = [
		[
			"/a/libfaketime.so.1",
			{ PGTAP_CLOCK_LIB: "/b/libfaketime.so.1" },
			"/a/libfaketime.so.1",
		],
		["/a/libfaketime.so.1", {}, "/a/libfaketime.so.1"],
		[
			null,
			{ PGTAP_CLOCK_LIB: "C:liblibfaketime.so.1" },
			"C:liblibfaketime.so.1",
		],
		[
			null,
			{ PGTAP_CLOCK_LIB: "  /b/libfaketime.so.1 " },
			"/b/libfaketime.so.1",
		],
		[null, { PGTAP_CLOCK_LIB: "   " }, null],
		[null, { PGTAP_CLOCK_LIB: "" }, null],
		[null, {}, null],
	];
	for (const [flag, environment, expected] of rows) {
		it(`--lib ${JSON.stringify(flag)} with ${JSON.stringify(environment)} names ${JSON.stringify(expected)}`, () => {
			assert.equal(namedLibrary(flag, environment), expected);
		});
	}
});
