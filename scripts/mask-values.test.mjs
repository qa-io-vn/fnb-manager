// node --test scripts/mask-values.test.mjs: the mask step of the per-system jobs (repo split step 5).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { maskLines, maskParts } from "./mask-values.mjs";

const SCRIPT = fileURLToPath(new URL("./mask-values.mjs", import.meta.url));
const REF = "abcdefghijklmnopqrst";
const URL_VALUE = `https://${REF}.supabase.co`;

test("a URL is masked whole, by host and by its project ref", () => {
	assert.deepEqual(maskParts(URL_VALUE), [
		URL_VALUE,
		`${REF}.supabase.co`,
		REF,
	]);
});

test("a database URL also masks the user and the ref inside it", () => {
	// Joined at run time, so the public-safe scan does not read "pw@host" as an email address.
	const value = [
		"postgresql://postgres.",
		REF,
		":pw",
		"@",
		"aws-0-region.pooler.example.com:5432/postgres",
	].join("");
	const parts = maskParts(value);
	assert.ok(parts.includes(value));
	assert.ok(parts.includes(`postgres.${REF}`));
	assert.ok(parts.includes(REF));
	assert.ok(parts.includes("aws-0-region.pooler.example.com"));
});

test("a short first label (below 6 characters) is not masked alone, to keep the log readable", () => {
	assert.deepEqual(maskParts("https://abc.example.com"), [
		"https://abc.example.com",
		"abc.example.com",
	]);
});

test("each line of a multi-line value is masked; empty and unset values give nothing", () => {
	assert.deepEqual(maskLines(["A", "B", "C"], { A: "one\ntwo\n", B: "" }), [
		"::add-mask::one",
		"::add-mask::two",
	]);
});

test("outside GitHub Actions it prints nothing; without a name it exits 2", () => {
	const quiet = spawnSync(process.execPath, [SCRIPT, "V"], {
		env: { ...process.env, GITHUB_ACTIONS: "", V: URL_VALUE },
		encoding: "utf8",
	});
	assert.equal(quiet.status, 0);
	assert.equal(quiet.stdout, "");
	const loud = spawnSync(process.execPath, [SCRIPT, "V"], {
		env: { ...process.env, GITHUB_ACTIONS: "true", V: URL_VALUE },
		encoding: "utf8",
	});
	assert.equal(loud.stdout.split("\n").filter(Boolean).length, 3);
	assert.ok(
		loud.stdout
			.split("\n")
			.filter(Boolean)
			.every((line) => line.startsWith("::add-mask::")),
	);
	assert.equal(spawnSync(process.execPath, [SCRIPT]).status, 2);
});
