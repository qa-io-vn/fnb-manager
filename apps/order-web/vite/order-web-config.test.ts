// @vitest-environment node
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	buildAppConfig,
	parseMiniAppConfiguration,
	selectMiniAppRow,
} from "@fnb/zalo-mini/app-config";
import { resolveCopyFiles } from "@fnb/zalo-mini/vite";
import { describe, expect, it } from "vitest";
import { loadOrderWebConfig, neutralBrandOf } from "./order-web-config";
import { WebOrderingError } from "./web-ordering";

const appRoot = fileURLToPath(new URL("..", import.meta.url));

describe("neutralBrandOf", () => {
	it.each([
		[undefined, false],
		["", false],
		["0", false],
		["false", false],
		["1", true],
		["true", true],
		[" TRUE ", true],
	])("%s is %s", (value, neutral) => {
		expect(neutralBrandOf({ ORDER_WEB_NEUTRAL_BRAND: value })).toBe(neutral);
	});
	it.each(["yes", "2", "on"])("refuses %s", (value) => {
		expect(() => neutralBrandOf({ ORDER_WEB_NEUTRAL_BRAND: value })).toThrow();
	});
});

describe("loadOrderWebConfig", () => {
	it("a neutral build has no name, no theme and no copy pack", () => {
		const loaded = loadOrderWebConfig(
			{ ORDER_WEB_NEUTRAL_BRAND: "1" },
			appRoot,
		);
		expect(loaded.config.title).toEqual({ vi: "", en: "" });
		expect(loaded.config.copy).toBeNull();
		expect(loaded.themeCss).toBe("");
		expect(loaded.config.webOrdering.modes).toEqual(["delivery"]);
	});
	it("the default build is the synthetic brand-1 with its name", () => {
		const loaded = loadOrderWebConfig({}, appRoot);
		expect(loaded.config.brand).toBe("brand-1");
		expect(loaded.config.title.vi).not.toBe("");
		expect(Object.keys(loaded.config.sharedMessages.vi).length).toBeGreaterThan(
			0,
		);
	});
	it("an app config file that does not exist stops the build", () => {
		expect(() =>
			loadOrderWebConfig({ ORDER_WEB_APP_CONFIG: "missing.json" }, appRoot),
		).toThrow(/does not exist/);
	});
});

describe("loadOrderWebConfig with a webOrdering file", () => {
	it("reads the table fixture's modes and evening", () => {
		const loaded = loadOrderWebConfig(
			{
				VITE_BRAND_KEY: "brand-3",
				ORDER_WEB_WEB_ORDERING: "e2e/fixtures/web-ordering.table.json",
			},
			appRoot,
		);
		expect(loaded.config.webOrdering).toMatchObject({
			modes: ["table"],
			entry: "table",
			darkFrom: "17:30",
		});
		expect(loaded.config.art.dishes).toEqual([]);
	});
	it("a webOrdering file that does not exist stops the build", () => {
		expect(() =>
			loadOrderWebConfig({ ORDER_WEB_WEB_ORDERING: "missing.json" }, appRoot),
		).toThrow(/does not exist/);
	});
});

// The shop's contact (webOrdering.contact) on its way into a build: equivalence partitioning of where the section comes
// from (no file, the tracked fixture, the tracked example, a file with a wrong value), and the security case: a build
// whose file names an address that is not https on its expected host never produces a configuration.
describe("loadOrderWebConfig and the shop's contact", () => {
	const NO_CONTACT = { zalo: null, phone: null, website: null };
	const FULL = {
		zalo: "https://zalo.me/0900000000",
		phone: "0900000000",
		website: "https://example.com/",
	};
	/** a webOrdering file of the test's own, outside the repository */
	function fileWith(contact: unknown): string {
		const path = join(
			mkdtempSync(join(tmpdir(), "order-web-contact-")),
			"web-ordering.json",
		);
		writeFileSync(path, JSON.stringify({ modes: ["delivery"], contact }));
		return path;
	}

	it("a build without the section carries no contact: the synthetic brand, the neutral build, the table fixture", () => {
		expect(loadOrderWebConfig({}, appRoot).config.webOrdering.contact).toEqual(
			NO_CONTACT,
		);
		expect(
			loadOrderWebConfig({ ORDER_WEB_NEUTRAL_BRAND: "1" }, appRoot).config
				.webOrdering.contact,
		).toEqual(NO_CONTACT);
		expect(
			loadOrderWebConfig(
				{
					VITE_BRAND_KEY: "brand-3",
					ORDER_WEB_WEB_ORDERING: "e2e/fixtures/web-ordering.table.json",
				},
				appRoot,
			).config.webOrdering.contact,
		).toEqual(NO_CONTACT);
	});
	it("reads the delivery fixture's contact into the build's configuration", () => {
		const loaded = loadOrderWebConfig(
			{ ORDER_WEB_WEB_ORDERING: "e2e/fixtures/web-ordering.delivery.json" },
			appRoot,
		);
		expect(loaded.config.webOrdering).toEqual({
			modes: ["delivery"],
			entry: "delivery",
			stores: [],
			darkFrom: null,
			contact: FULL,
		});
	});
	it("the tracked example (web-ordering.example.json) is a configuration a build takes", () => {
		const loaded = loadOrderWebConfig(
			{ ORDER_WEB_WEB_ORDERING: "web-ordering.example.json" },
			appRoot,
		);
		expect(loaded.config.webOrdering.contact).toEqual(FULL);
		expect(loaded.config.webOrdering.stores).toEqual([
			{ code: "s-1", name: "Shop one" },
		]);
	});
	it("what reaches the page is what was checked, as JSON the virtual module carries", () => {
		const loaded = loadOrderWebConfig(
			{ ORDER_WEB_WEB_ORDERING: fileWith({ website: "https://EXAMPLE.com" }) },
			appRoot,
		);
		expect(
			JSON.parse(JSON.stringify(loaded.config)).webOrdering.contact,
		).toEqual({ ...NO_CONTACT, website: "https://example.com/" });
	});
	/** a brand's generated app-config.json (the synthetic brand-1's) with a webOrdering section, as build-brand.mjs merges it */
	function appConfigWith(webOrdering: unknown): string {
		const synthetic = join(
			appRoot,
			"..",
			"..",
			"packages",
			"zalo-mini",
			"config",
			"synthetic-brands.json",
		);
		const rows = parseMiniAppConfiguration(
			resolveCopyFiles(JSON.parse(readFileSync(synthetic, "utf8")), synthetic),
		);
		const appConfig = JSON.parse(
			JSON.stringify(
				buildAppConfig(selectMiniAppRow(rows, "brand-1", "customer")),
			),
		) as Record<string, unknown>;
		const path = join(
			mkdtempSync(join(tmpdir(), "order-web-app-config-")),
			"app-config.json",
		);
		writeFileSync(path, JSON.stringify({ ...appConfig, webOrdering }));
		return path;
	}

	it("a brand's app config carries the section into the build (the path build-brand.mjs takes)", () => {
		const loaded = loadOrderWebConfig(
			{
				ORDER_WEB_APP_CONFIG: appConfigWith({
					modes: ["delivery"],
					stores: [{ code: "s-1", name: "Shop one" }],
					contact: FULL,
				}),
			},
			appRoot,
		);
		expect(loaded.config.title.vi).not.toBe("");
		expect(loaded.config.webOrdering.contact).toEqual(FULL);
		expect(
			loadOrderWebConfig(
				{ ORDER_WEB_APP_CONFIG: appConfigWith({ modes: ["delivery"] }) },
				appRoot,
			).config.webOrdering.contact,
		).toEqual(NO_CONTACT);
	});
	it("a brand's app config with a wrong contact stops the build (security)", () => {
		expect(() =>
			loadOrderWebConfig(
				{
					ORDER_WEB_APP_CONFIG: appConfigWith({
						modes: ["delivery"],
						contact: { ...FULL, website: "javascript:alert(1)" },
					}),
				},
				appRoot,
			),
		).toThrow(/contact.website must be an https address/);
	});
	it.each([
		["a javascript: chat", { zalo: "javascript:alert(1)" }],
		["a data: website", { website: "data:text/html,<p>" }],
		["a chat on another host", { zalo: "https://example.com/0900000000" }],
		["a website on plain http", { website: "http://example.com/" }],
		["a phone that is not digits", { phone: "0900 000 000" }],
		["an unknown field", { ...FULL, facebook: "https://example.com/" }],
	])("%s stops the build (security)", (_name, contact) => {
		expect(() =>
			loadOrderWebConfig(
				{ ORDER_WEB_WEB_ORDERING: fileWith(contact) },
				appRoot,
			),
		).toThrow(WebOrderingError);
	});
});

describe("loadOrderWebConfig with a brand kit", () => {
	it("lays the synthetic kit over the brand: its palette, its art, its files", () => {
		const loaded = loadOrderWebConfig(
			{
				VITE_BRAND_KEY: "brand-3",
				ORDER_WEB_WEB_ORDERING: "e2e/fixtures/web-ordering.table.json",
				ORDER_WEB_KIT: "e2e/fixtures/kit",
			},
			appRoot,
		);
		expect(loaded.themeCss).toContain("html:root[data-scheme=dark]");
		expect(loaded.themeCss.toLowerCase()).toContain("#b4461a");
		expect(loaded.config.art.mark).toEqual({
			light: "./assets/kit/mark.svg",
			dark: "./assets/kit/mark-nen-toi.svg",
		});
		expect(loaded.config.art.dishes.map((dish) => dish.key).sort()).toEqual([
			"oc",
			"so",
		]);
		expect(loaded.kitFiles.map((file) => file.name)).toContain("dia-oc.svg");
	});
});
