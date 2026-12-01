import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	forbiddenPatterns,
	holdsForbiddenTerm,
	SHOWN_NAMES_QUERY,
	shownNameFindings,
} from "./check-shown-names.mjs";

// scripts:check-shown-names (the third review of 2026-12-01, #3): the check that no name the apps show (a tenant's
// name, a brand's display name, a store's shown name) holds a line of the private forbidden-terms list.
// Techniques: equivalence partitions of a name (a term as a whole word in any case, in NFD, inside a longer word, no
// term); a decision table of the kind of row (tenant, brand, store) × a name with or without a term; error guessing of
// a finding that would print the name, the term or a label holding the term; the query reading each shown name by
// the database's own rule (app.store_name); and the check without the private list, which has nothing to check.

const SCRIPT = fileURLToPath(
	new URL("./check-shown-names.mjs", import.meta.url),
);
const TERM = "Qzxwvu Ployk";
const PATTERNS = forbiddenPatterns(`${TERM}\nx\n\n  Brrnq  \n`);

test("a listed term is matched as a whole word, ignoring case and Unicode form; a one-character line is ignored", () => {
	assert.equal(PATTERNS.length, 2);
	assert.equal(holdsForbiddenTerm("Quán QZXWVU ployk mới", PATTERNS), true);
	assert.equal(
		holdsForbiddenTerm("qzxwvu ployk".normalize("NFD"), PATTERNS),
		true,
	);
	assert.equal(holdsForbiddenTerm("brrnq", PATTERNS), true);
	assert.equal(holdsForbiddenTerm("qzxwvu ploykish", PATTERNS), false);
	assert.equal(holdsForbiddenTerm("aqzxwvu ployk", PATTERNS), false);
	assert.equal(holdsForbiddenTerm("x y z", PATTERNS), false);
});

test("a brand, a store or a tenant whose shown name holds a term is reported by kind and label, never by name or term", () => {
	const rows = [
		{ kind: "brand", tenant: "tenant-a", key: "brand-1", name: "Qzxwvu Ployk" },
		{ kind: "brand", tenant: "tenant-a", key: "brand-2", name: "Tên mới" },
		{
			kind: "store",
			tenant: "tenant-a",
			key: "cn-1",
			name: "qzxwvu ployk Quận 1",
		},
		{ kind: "store", tenant: "tenant-a", key: "cn-2", name: "Cửa hàng mẫu 2" },
		{ kind: "tenant", tenant: "tenant-b", key: "tenant-b", name: "Brrnq" },
		{ kind: "store", tenant: "tenant-b", key: "cn-3", name: null },
	];
	const findings = shownNameFindings(rows, PATTERNS);
	assert.deepEqual(findings, [
		"brand tenant-a/brand-1",
		"store tenant-a/cn-1",
		"tenant tenant-b/tenant-b",
	]);
	const printed = findings.join("\n").toLowerCase();
	assert.doesNotMatch(printed, /qzx|ployk|brrnq|quận/);
});

test("a label that holds a term is withheld, the row named by its place", () => {
	const findings = shownNameFindings(
		[
			{ kind: "store", tenant: "tenant-a", key: "cn-1", name: "Tên mới" },
			{
				kind: "store",
				tenant: "tenant-a",
				key: "brrnq-1",
				name: "Brrnq Quận 3",
			},
		],
		PATTERNS,
	);
	assert.deepEqual(findings, ["store (row 2, label withheld)"]);
});

test("no name holding a term, no finding", () => {
	assert.deepEqual(
		shownNameFindings(
			[{ kind: "brand", tenant: "tenant-a", key: "brand-1", name: "Tên mới" }],
			PATTERNS,
		),
		[],
	);
	assert.deepEqual(shownNameFindings([], PATTERNS), []);
});

test("the query reads every tenant's name, every brand's display name and every store's name as app.store_name shows it", () => {
	assert.match(SHOWN_NAMES_QUERY, /from public\.tenants t/);
	assert.match(SHOWN_NAMES_QUERY, /b\.display_name\s+from public\.brands b/);
	assert.match(
		SHOWN_NAMES_QUERY,
		/app\.store_name\(s\)\s+from public\.stores s/,
	);
	assert.doesNotMatch(SHOWN_NAMES_QUERY, /\b(insert|update|delete)\b/i);
});

test("without the private list there is nothing to check, and no database is read", () => {
	const root = mkdtempSync(join(tmpdir(), "shown-names-"));
	try {
		const run = spawnSync(process.execPath, [SCRIPT], {
			cwd: root,
			encoding: "utf8",
			env: { ...process.env, DATABASE_URL: "postgres://example.com:1/none" },
		});
		assert.equal(run.status, 0);
		assert.match(run.stdout, /nothing to check/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("an argument is refused with the usage", () => {
	const run = spawnSync(process.execPath, [SCRIPT, "postgres://x"], {
		encoding: "utf8",
	});
	assert.equal(run.status, 2);
	assert.match(run.stderr, /Usage: node scripts\/check-shown-names\.mjs/);
});
