// @vitest-environment node
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain node script without types
import {
	checkProject,
	parseArguments,
	secretsIn,
	viteBin,
	viteBuild,
} from "./build-brand.mjs";

/** a value shaped like a secret key, built so the repository holds none */
const SECRET_SHAPED = ["sb", "secret", "x"].join("_");

describe("build-brand", () => {
	it("needs a brand key and a config", () => {
		expect(
			parseArguments(["--brand", "brand-1", "--config", "a.json"]),
		).toEqual({ brand: "brand-1", config: "a.json" });
		expect(() => parseArguments(["--config", "a.json"])).toThrow(/--brand/);
		expect(() =>
			parseArguments(["--brand", "Brand 1", "--config", "a.json"]),
		).toThrow(/--brand/);
		expect(() => parseArguments(["--brand", "brand-1"])).toThrow(/--config/);
		expect(() =>
			parseArguments([
				"--brand",
				"brand-1",
				"--config",
				"a.json",
				"--deploy",
				"x",
			]),
		).toThrow(/unknown/);
	});
	it("takes https projects, loopback http, and never a secret key", () => {
		expect(() =>
			checkProject({
				VITE_SUPABASE_URL: "https://p.supabase.co",
				VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
			}),
		).not.toThrow();
		expect(() =>
			checkProject({
				VITE_SUPABASE_URL: "http://127.0.0.1:54321",
				VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x",
			}),
		).not.toThrow();
		expect(() =>
			checkProject({
				VITE_SUPABASE_URL: "http://p.example",
				VITE_SUPABASE_PUBLISHABLE_KEY: "k",
			}),
		).toThrow(/https/);
		expect(() =>
			checkProject({
				VITE_SUPABASE_URL: "https://p.supabase.co",
				VITE_SUPABASE_PUBLISHABLE_KEY: SECRET_SHAPED,
			}),
		).toThrow(/secret/);
		expect(() => checkProject({})).toThrow();
	});
	it("finds a secret left in a build", () => {
		const directory = mkdtempSync(join(tmpdir(), "order-web-"));
		writeFileSync(join(directory, "ok.js"), "const key = 'sb_publishable_x';");
		expect(secretsIn(directory)).toEqual([]);
		writeFileSync(join(directory, "bad.js"), `const key = '${SECRET_SHAPED}';`);
		expect(secretsIn(directory)).toEqual([join(directory, "bad.js")]);
	});
	it("finds the app's own vite", () => {
		expect(existsSync(viteBin())).toBe(true);
	});
	it("hands an output path with spaces to vite as one argument", () => {
		// a stand-in for vite that writes down the arguments it was given
		const directory = mkdtempSync(join(tmpdir(), "order web build "));
		const bin = join(directory, "fake vite.mjs");
		const record = join(directory, "argv.json");
		writeFileSync(
			bin,
			"import { writeFileSync } from 'node:fs';\n" +
				"writeFileSync(process.env.FAKE_VITE_RECORD, JSON.stringify(process.argv.slice(2)));\n",
		);
		const out = join(directory, "dist with spaces", "brand-1 & co");
		const result = viteBuild(
			out,
			{ ...process.env, FAKE_VITE_RECORD: record },
			bin,
		);
		expect(result.status).toBe(0);
		expect(JSON.parse(readFileSync(record, "utf8"))).toEqual([
			"build",
			"--outDir",
			out,
			"--emptyOutDir",
		]);
	});
	it("takes a kit that exists and refuses one that does not", () => {
		expect(
			parseArguments([
				"--brand",
				"brand-3",
				"--config",
				"c.json",
				"--kit",
				"e2e/fixtures/kit",
			]).kit,
		).toBe("e2e/fixtures/kit");
		expect(() =>
			parseArguments([
				"--brand",
				"brand-3",
				"--config",
				"c.json",
				"--kit",
				"no-such-kit",
			]),
		).toThrow(/does not exist/);
	});
});
