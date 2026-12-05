import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Static checks of the package (design proposal "multi-system and web ordering" 2.8):
// - platform-free: no file of src imports zmp-sdk or zmp-ui, nor @fnb/zalo-mini's React shell (`/react`, whose boot
//   imports zmp-sdk), nor a host app's file;
// - security: nothing in src touches the device's storage directly (localStorage, sessionStorage, indexedDB, cookies,
//   Zalo's nativeStorage); a write or removal of a key happens only on the Platform's storage port, inside the one
//   module that keeps something on the device (the delivery details).

const SRC = join(import.meta.dirname, "..", "src");

function sources(dir: string = SRC): readonly string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return sources(path);
		return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
	});
}

const FILES = sources().map((path) => ({
	name: relative(SRC, path).split("\\").join("/"),
	text: readFileSync(path, "utf8"),
}));

/** Every module a file imports or re-exports, statically or lazily. */
function specifiers(text: string): readonly string[] {
	const found: string[] = [];
	for (const match of text.matchAll(
		/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g,
	))
		if (match[1] !== undefined) found.push(match[1]);
	return found;
}

describe("the package is platform-free", () => {
	it("has sources to check", () => {
		expect(FILES.length).toBeGreaterThan(10);
		expect(FILES.map((file) => file.name)).toContain("index.ts");
	});

	it.each([
		["zmp-sdk", /^zmp-sdk(\/|$)/],
		["zmp-ui", /^zmp-ui(\/|$)/],
		[
			"@fnb/zalo-mini/react (its boot imports zmp-sdk)",
			/^@fnb\/zalo-mini\/react(\/|$)/,
		],
		["@fnb/zalo-mini/testing", /^@fnb\/zalo-mini\/testing(\/|$)/],
		[
			"a host app's file",
			/^(\.\.\/)+(\.\.\/)?(apps|zalo-customer)\b|^@fnb\/zalo-customer/,
		],
		["a virtual module of the Mini App build", /^virtual:/],
	])("no file imports %s", (_name, pattern) => {
		const offenders = FILES.filter((file) =>
			specifiers(file.text).some((specifier) => pattern.test(specifier)),
		).map((file) => file.name);
		expect(offenders).toEqual([]);
	});

	it("the check itself catches each kind of import", () => {
		expect(specifiers('import { a } from "zmp-sdk";')).toEqual(["zmp-sdk"]);
		expect(specifiers('const m = await import("zmp-ui");')).toEqual(["zmp-ui"]);
		expect(specifiers('export * from "zmp-sdk/apis";')).toEqual([
			"zmp-sdk/apis",
		]);
		expect(specifiers('import "zmp-ui/zaui.css";')).toEqual([
			"zmp-ui/zaui.css",
		]);
	});

	it("the package's manifest depends on neither zmp-sdk nor zmp-ui", () => {
		const manifest = JSON.parse(
			readFileSync(join(SRC, "..", "package.json"), "utf8"),
		) as Record<string, Record<string, string> | undefined>;
		const all = {
			...manifest.dependencies,
			...manifest.devDependencies,
			...manifest.peerDependencies,
		};
		expect(Object.keys(all).filter((name) => name.startsWith("zmp-"))).toEqual(
			[],
		);
	});
});

describe("the storage port is the only way to keep something on the device", () => {
	const DIRECT =
		/\b(localStorage|sessionStorage|indexedDB|nativeStorage)\b|document\.cookie|\bcaches\.open\b/;

	it("no file touches the device's storage directly", () => {
		const offenders = FILES.filter((file) =>
			DIRECT.test(
				// comments may name them
				file.text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, ""),
			),
		).map((file) => file.name);
		expect(offenders).toEqual([]);
	});

	it("keys are written and removed only on the storage port, in the delivery memory", () => {
		const writers = FILES.filter((file) =>
			/\.(setItem|removeItem|clear)\s*\(/.test(file.text),
		).map((file) => file.name);
		expect(writers).toEqual(["modes/delivery/memory.ts"]);
		const memory = FILES.find(
			(file) => file.name === "modes/delivery/memory.ts",
		);
		const calls = [
			...(memory?.text ?? "").matchAll(
				/([\w.]+)\.(setItem|removeItem|clear)\s*\(/g,
			),
		].map((match) => `${match[1]}.${match[2]}`);
		expect(calls).toEqual(["storage.setItem", "storage.removeItem"]);
	});
});
