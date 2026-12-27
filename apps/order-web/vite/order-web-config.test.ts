// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	brandIndexHtml,
	loadOrderWebConfig,
	neutralBrandOf,
} from "./order-web-config";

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

// Decision table of the page's title and icon: (the build has a name) x (the kit has a mark).
describe("brandIndexHtml", () => {
	const page = readFileSync(
		fileURLToPath(new URL("../index.html", import.meta.url)),
		"utf8",
	);
	const mark = { light: "./assets/kit/mark.svg", dark: "./assets/kit/m2.svg" };
	const art = (withMark: boolean) => ({
		mark: withMark ? mark : null,
		lockup: null,
		dishes: [],
		plate: null,
	});
	const name = (vi: string) => ({ vi, en: "Shop" });
	it("the page as written has the title and the icon this function looks for", () => {
		expect(page).toContain("<title>Đặt món</title>");
		expect(page).toContain('href="./icon.svg"');
	});
	it("a name and a mark: the shop's name in the title, the mark as the icon", () => {
		const html = brandIndexHtml(page, {
			title: name("Quán Mẫu"),
			art: art(true),
		});
		expect(html).toContain("<title>Quán Mẫu · Đặt món</title>");
		expect(html).toContain('<link rel="icon" href="./assets/kit/mark.svg"');
		expect(html).not.toContain("./icon.svg");
	});
	it("a name without a kit keeps the platform's icon", () => {
		const html = brandIndexHtml(page, {
			title: name("Quán Mẫu"),
			art: art(false),
		});
		expect(html).toContain("<title>Quán Mẫu · Đặt món</title>");
		expect(html).toContain('href="./icon.svg"');
	});
	it("no name (the neutral build) keeps the page as written", () => {
		expect(brandIndexHtml(page, { title: name("  "), art: art(false) })).toBe(
			page,
		);
	});
	it("a name is written as text, never as markup", () => {
		const html = brandIndexHtml(page, {
			title: name('A&B </title><script>x</script> "q"'),
			art: art(false),
		});
		expect(html).toContain(
			"<title>A&amp;B &lt;/title&gt;&lt;script&gt;x&lt;/script&gt; &quot;q&quot; · Đặt món</title>",
		);
		expect(html).not.toContain("<script>x");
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
