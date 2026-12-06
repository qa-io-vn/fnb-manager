// @vitest-environment node
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadOrderWebConfig, neutralBrandOf } from "./order-web-config";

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
