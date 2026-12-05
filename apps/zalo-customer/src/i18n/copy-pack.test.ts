/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	copyCatalogProblems,
	type MiniAppBuildConfig,
} from "@fnb/zalo-mini/app-config";
import {
	catalogFolders,
	loadAppCatalogs,
	loadMiniAppConfig,
	miniAppCopy,
	miniAppSettings,
} from "@fnb/zalo-mini/vite";
import { describe, expect, it } from "vitest";
import { orderingCatalogs } from "../ordering/i18n/catalog";
import { catalogs } from "./catalog";

// Integration (ISTQB) of this app's messages with the copy pack of a brand (ADR-077):
// - the catalogues the build and the app-config command find by convention (every folder named i18n under src) are
//   exactly the ones the screens load, with and without ordering: a catalogue kept elsewhere would escape the checks;
// - every message key written in the source exists in both languages (a pack can only replace a text that exists);
// - use case: the synthetic brand-3's pack is valid for this app, its build without ordering leaves the ordering
//   texts out, and a build of a brand without a pack carries none (regression).
const appRoot = join(import.meta.dirname, "..", "..");
const ORDERING = "src/ordering/i18n";
// the ordering screens' messages, which @fnb/ordering declares (its package.json's fnb.catalogs)
const SCREENS = "../../packages/ordering/src/i18n";

// the Development-only probe keeps its own few messages in its module (src/probe/messages.ts): no brand rewords it
const OWN_MESSAGES = ["probe"];

function sources(folder: string): string[] {
	return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
		const path = join(folder, entry.name);
		if (entry.isDirectory())
			return OWN_MESSAGES.includes(entry.name) ? [] : sources(path);
		return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
			? [path]
			: [];
	});
}

describe("the catalogues a copy pack is checked against", () => {
	it("are the ones the app loads: the first-load catalogue, and the ordering one with the flag", () => {
		expect(catalogFolders(appRoot)).toEqual([SCREENS, "src/i18n", ORDERING]);
		expect(loadAppCatalogs(appRoot)).toEqual(orderingCatalogs);
		expect(loadAppCatalogs(appRoot, { without: [ORDERING, SCREENS] })).toEqual(
			catalogs,
		);
	});

	it("hold every message key the source names, in both languages", () => {
		const named = new Map<string, string>();
		for (const file of [
			...sources(join(appRoot, "src")),
			...sources(join(appRoot, SCREENS, "..")),
		]) {
			const text = readFileSync(file, "utf8");
			for (const match of text.matchAll(
				/(?:\bt\(\s*|labelKey:\s*|LabelKey:\s*)"([A-Za-z][\w.-]*)"/g,
			)) {
				if (match[1] !== undefined) named.set(match[1], file);
			}
		}
		// the scan found the screens' calls (a regression of the scan itself would make this test pass on nothing)
		expect(named.size).toBeGreaterThan(400);
		for (const language of ["vi", "en"] as const) {
			const missing = [...named.keys()].filter(
				(key) => !Object.hasOwn(orderingCatalogs[language], key),
			);
			expect(missing, language).toEqual([]);
		}
	});
});

describe("the synthetic brand-3's copy pack in this app", () => {
	const settings = {
		...miniAppSettings({}, "build", appRoot),
		brand: "brand-3",
		// no generated file: the synthetic configuration answers
		appConfigPath: join(appRoot, "no-such-app-config.json"),
	};
	const config = loadMiniAppConfig(settings, "customer");

	it("is valid: every key is a message of the app with the app's placeholders", () => {
		const copy = config.theme?.copy;
		if (copy === undefined || typeof copy === "string")
			throw new Error("brand-3 has no pack");
		expect(copyCatalogProblems(copy, orderingCatalogs)).toEqual([]);
		expect(Object.keys(copy.vi).length).toBeGreaterThan(3);
		// it overrides a shared message, an app message and an ordering message
		expect(copy.vi).toHaveProperty(["popup.close"]);
		expect(copy.vi).toHaveProperty(["home.hello"]);
		expect(
			Object.keys(copy.vi).some((key) => !Object.hasOwn(catalogs.vi, key)),
		).toBe(true);
	});

	it("is embedded whole with ordering and without the ordering texts otherwise", () => {
		const whole = miniAppCopy(config, appRoot);
		const loyalty = miniAppCopy(config, appRoot, [ORDERING, SCREENS]);
		if (whole === null || loyalty === null) throw new Error("no pack");
		expect(Object.keys(whole.vi).length).toBeGreaterThan(
			Object.keys(loyalty.vi).length,
		);
		for (const key of Object.keys(loyalty.vi)) {
			expect(Object.hasOwn(catalogs.vi, key), key).toBe(true);
		}
		expect(loyalty.vi["home.hello"]).toBe("Quán mẫu ba chào bạn!");
	});

	it("leaves the builds of the brands without a pack as they were (regression)", () => {
		for (const brand of ["brand-1", "brand-2"]) {
			const other = loadMiniAppConfig({ ...settings, brand }, "customer");
			expect(miniAppCopy(other, appRoot), brand).toBeNull();
		}
	});
});

describe("the configuration this test build was made with", () => {
	it("carries no copy pack: the synthetic brand-1 has none", async () => {
		const config = (await import("virtual:mini-app-config"))
			.default as MiniAppBuildConfig;
		expect(config.brand).toBe("brand-1");
		expect(config.copy ?? null).toBeNull();
	});
});
