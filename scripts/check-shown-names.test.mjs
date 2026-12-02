import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	holdsRetiredName,
	retiredNamePatterns,
	SHOWN_NAMES_QUERY,
	SHOWN_TEXT_SOURCES,
	shownNameFindings,
} from "./check-shown-names.mjs";

// scripts:check-shown-names (the third review of 2026-12-01, #3): the check that no name the apps show (a tenant's
// name, a brand's display name, a store's shown name) holds a line of the private retired-names list.
// Techniques: equivalence partitions of a name (a retired name as a whole word in any case, in NFD, inside a longer
// word, none; a # note line); a decision table of the kind of row (tenant, brand, store) × a name with or without a
// retired name; error guessing of a finding that would print the name, the retired name or a label holding it; the
// query reading each shown name by the database's own rule (app.store_name); the check without the private list, which
// has nothing to check; and the regression of 2026-12-01: the forbidden-terms list (every real name, the brand's
// current one too) is never read, so the brand's current name is not a finding.

const SCRIPT = fileURLToPath(
	new URL("./check-shown-names.mjs", import.meta.url),
);
const TERM = "Qzxwvu Ployk";
const PATTERNS = retiredNamePatterns(
	`# earlier names of brand-1\n${TERM}\nx\n\n  Brrnq  \n# Tên mới\n`,
);

test("a listed name is matched as a whole word, ignoring case and Unicode form; a one-character line and a # note are ignored", () => {
	assert.equal(PATTERNS.length, 2);
	assert.equal(holdsRetiredName("Quán QZXWVU ployk mới", PATTERNS), true);
	assert.equal(
		holdsRetiredName("qzxwvu ployk".normalize("NFD"), PATTERNS),
		true,
	);
	assert.equal(holdsRetiredName("brrnq", PATTERNS), true);
	assert.equal(holdsRetiredName("qzxwvu ploykish", PATTERNS), false);
	assert.equal(holdsRetiredName("aqzxwvu ployk", PATTERNS), false);
	assert.equal(holdsRetiredName("x y z", PATTERNS), false);
	assert.equal(holdsRetiredName("Tên mới", PATTERNS), false);
	assert.equal(holdsRetiredName("# earlier names of brand-1", PATTERNS), false);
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

test("the forbidden-terms list alone is never read: the brand's current name is not a finding, and no database is read", () => {
	const root = mkdtempSync(join(tmpdir(), "shown-names-"));
	try {
		mkdirSync(join(root, "docs", "private"), { recursive: true });
		writeFileSync(
			join(root, "docs", "private", "forbidden-terms.txt"),
			"Tên mới\nQzxwvu Ployk\n",
		);
		const run = spawnSync(process.execPath, [SCRIPT], {
			cwd: root,
			encoding: "utf8",
			env: { ...process.env, DATABASE_URL: "postgres://example.com:1/none" },
		});
		assert.equal(run.status, 0);
		assert.match(
			run.stdout,
			/no docs\/private\/retired-names\.txt, nothing to check/,
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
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

// #350: the stored texts the apps show beyond the names (menus in both languages, offers, announcements, the Mini Apps'
// and the OA's texts, legal pages, the receipt's seller) are read too, each named by its row id and column.
test("the query also reads the stored texts the apps show, every listed column of every listed table", () => {
	const tables = new Map(
		SHOWN_TEXT_SOURCES.map(([, table, columns]) => [table, columns]),
	);
	assert.deepEqual(tables.get("menu_items"), [
		"name",
		"name_en",
		"description",
		"description_en",
	]);
	assert.ok(tables.get("menu_categories")?.includes("tagline_en"));
	assert.ok(tables.get("announcements")?.includes("body"));
	assert.ok(tables.get("mini_apps")?.includes("header_title_vi"));
	assert.ok(tables.get("oa_menus")?.includes("welcome_text"));
	for (const [kind, table, columns] of SHOWN_TEXT_SOURCES) {
		assert.ok(
			SHOWN_NAMES_QUERY.includes(`select '${kind}', t.slug, x.id::text`) &&
				SHOWN_NAMES_QUERY.includes(`from public.${table} x`),
			table,
		);
		for (const column of columns)
			assert.ok(
				SHOWN_NAMES_QUERY.includes(`('${column}', x.${column})`),
				`${table}.${column}`,
			);
	}
	assert.match(
		SHOWN_NAMES_QUERY,
		/i\.seller_name\s+from public\.store_customer_info i/,
	);
	assert.doesNotMatch(SHOWN_NAMES_QUERY, /\b(insert|update|delete)\b/i);
});

test("a menu item's English name holding a retired name is reported by kind, row and column, never by the text", () => {
	const findings = shownNameFindings(
		[
			{
				kind: "menu_item",
				tenant: "tenant-a",
				key: "0001.name_en",
				name: "Qzxwvu Ployk latte",
			},
			{
				kind: "menu_item",
				tenant: "tenant-a",
				key: "0001.name",
				name: "Cà phê sữa",
			},
		],
		PATTERNS,
	);
	assert.deepEqual(findings, ["menu_item tenant-a/0001.name_en"]);
});
