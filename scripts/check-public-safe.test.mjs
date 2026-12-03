import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(
	new URL("./check-public-safe.mjs", import.meta.url),
);
const TERM = "Qzxwvu Ployk";

function repository(withList) {
	const root = mkdtempSync(join(tmpdir(), "public-safe-"));
	execFileSync("git", ["init", "-q"], { cwd: root });
	writeFileSync(join(root, ".gitignore"), "docs/private/\n");
	mkdirSync(join(root, "docs", "private"), { recursive: true });
	if (withList) {
		writeFileSync(
			join(root, "docs", "private", "forbidden-terms.txt"),
			`${TERM}\nx\n`,
		);
	}
	writeFileSync(
		join(root, "notes.md"),
		"Line one.\nWe met QZXWVU   PLOYK today.\n".replace("   ", " "),
	);
	writeFileSync(join(root, "decomposed.md"), "qzxwvu ployk".normalize("NFD"));
	writeFileSync(join(root, "qzxwvu ployk.md"), "nothing here\n");
	writeFileSync(
		join(root, "longer.md"),
		"qzxwvu ploykish and aqzxwvu ployk are other words\n",
	);
	return root;
}

function scan(root) {
	return spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: "utf8" });
}

test("a listed term is refused as a whole word in contents and paths, ignoring case, and never printed", () => {
	const root = repository(true);
	try {
		const run = scan(root);
		assert.equal(run.status, 1);
		assert.match(run.stdout, /notes\.md:2 forbidden term$/m);
		assert.match(run.stdout, /decomposed\.md:1 forbidden term$/m);
		assert.match(
			run.stdout,
			/^\(git ls-files entry \d+, path withheld\):0 forbidden term in path$/m,
		);
		assert.doesNotMatch(run.stdout, /longer\.md/);
		assert.doesNotMatch(run.stdout.toLowerCase(), /qzx|ployk/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("without the private list the rule is skipped, and the scan says no real name was checked", () => {
	const root = repository(false);
	try {
		const run = scan(root);
		assert.equal(run.status, 0);
		assert.match(run.stdout, /no findings/);
		assert.match(
			run.stdout,
			/^public-safe scan: warning: docs\/private\/forbidden-terms\.txt and docs\/private\/identifiers\.txt missing or empty, so no real name from them was checked$/m,
		);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// The local gate (scripts/verify.sh) passes --require-lists: a checkout without the private lists, such as a fresh
// worktree, must not report a vacuous pass. Equivalence classes: both lists / one list / none / a list with no usable
// line (boundary: "x" is below the 2-character minimum of a term, "abc" below the 4 of an identifier).
function lists(root, { terms, identifiers }) {
	if (terms !== undefined) {
		writeFileSync(join(root, "docs", "private", "forbidden-terms.txt"), terms);
	}
	if (identifiers !== undefined) {
		writeFileSync(
			join(root, "docs", "private", "identifiers.txt"),
			identifiers,
		);
	}
}

function cleanRepository() {
	const root = mkdtempSync(join(tmpdir(), "public-safe-lists-"));
	execFileSync("git", ["init", "-q"], { cwd: root });
	writeFileSync(join(root, ".gitignore"), "docs/private/\n");
	mkdirSync(join(root, "docs", "private"), { recursive: true });
	writeFileSync(join(root, "notes.md"), "Nothing private here.\n");
	return root;
}

function scanWith(root, args) {
	return spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: root,
		encoding: "utf8",
	});
}

for (const [label, given, status, reported] of [
	[
		"both lists",
		{ terms: `${TERM}\n`, identifiers: "zqxjkv-id\n" },
		0,
		/^public-safe scan: 1 forbidden term\(s\) and 1 private identifier\(s\) checked$/m,
	],
	[
		"the identifiers list missing",
		{ terms: `${TERM}\n` },
		1,
		/^public-safe scan: error: docs\/private\/identifiers\.txt missing or empty, so no real name from it was checked$/m,
	],
	[
		"the terms list missing",
		{ identifiers: "zqxjkv-id\n" },
		1,
		/^public-safe scan: error: docs\/private\/forbidden-terms\.txt missing or empty/m,
	],
	[
		"no list",
		{},
		1,
		/error: docs\/private\/forbidden-terms\.txt and docs\/private\/identifiers\.txt missing/,
	],
	[
		"lists with no usable line",
		{ terms: "x\n\n", identifiers: "abc\n" },
		1,
		/error: docs\/private\/forbidden-terms\.txt and docs\/private\/identifiers\.txt missing or empty/,
	],
]) {
	test(`--require-lists with ${label} exits ${status}`, () => {
		const root = cleanRepository();
		try {
			lists(root, given);
			const run = scanWith(root, ["--require-lists"]);
			assert.equal(run.status, status, run.stdout);
			assert.match(run.stdout, reported);
			assert.match(run.stdout, /no findings/);
			assert.doesNotMatch(run.stdout.toLowerCase(), /qzx|ployk|zqxjkv/);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
}

test("an unknown argument is a usage error (exit 2), so a typo cannot drop the list requirement", () => {
	const root = cleanRepository();
	try {
		const run = scanWith(root, ["--require-list"]);
		assert.equal(run.status, 2);
		assert.match(run.stderr, /usage: node scripts\/check-public-safe\.mjs/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a finding still fails the scan when the lists are present, with or without --require-lists", () => {
	const root = cleanRepository();
	try {
		lists(root, { terms: `${TERM}\n`, identifiers: "zqxjkv-id\n" });
		writeFileSync(join(root, "leak.md"), "see zqxjkv-id here\n");
		for (const args of [[], ["--require-lists"]]) {
			const run = scanWith(root, args);
			assert.equal(run.status, 1);
			assert.match(run.stdout, /leak\.md:1 private identifier/);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a shop manifest copied into the public tree with a real shop's name, an email or a phone is caught", () => {
	const root = repository(true);
	try {
		mkdirSync(
			join(root, "apps", "jobs", "test", "fixtures", "shops", "brand-9"),
			{
				recursive: true,
			},
		);
		writeFileSync(
			join(
				root,
				"apps",
				"jobs",
				"test",
				"fixtures",
				"shops",
				"brand-9",
				"shop.json",
			),
			`${JSON.stringify(
				{
					brandKey: "brand-9",
					tenantSlug: "qzxwvu ployk",
					todo: [`owner shop.owner${"@"}realmail.vn`, `+84${"912345678"}`],
				},
				null,
				"\t",
			)}\n`,
		);
		const run = scan(root);
		assert.equal(run.status, 1);
		const shop = run.stdout
			.split("\n")
			.filter((line) => line.includes("brand-9"));
		assert.ok(shop.some((line) => /:3 forbidden term$/.test(line)));
		assert.ok(shop.some((line) => /email address/.test(line)));
		assert.ok(shop.some((line) => /vietnamese phone number/.test(line)));
		assert.doesNotMatch(run.stdout.toLowerCase(), /qzx|ployk/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
