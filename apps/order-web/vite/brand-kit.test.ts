// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { dishArt, fontRules, kitTheme, loadKit, plainWords } from "./brand-kit";
import { schemeCss } from "./order-web-config";

// A brand kit at build time (2D′): a synthetic kit in a temporary folder, never a brand's own files.

const dishes = [
	{ key: "mongtay", url: "./assets/kit/dia-mong-tay.svg" },
	{ key: "oc", url: "./assets/kit/dia-oc.svg" },
	{ key: "so", url: "./assets/kit/dia-so.svg" },
];

describe("plainWords and dishArt", () => {
	it("drops the marks and đ", () => {
		expect(plainWords("Ốc móng tay xào ĐẬU")).toEqual([
			"oc",
			"mong",
			"tay",
			"xao",
			"dau",
		]);
	});
	it.each([
		["Ốc móng tay xào bơ", "./assets/kit/dia-mong-tay.svg"],
		["Ốc hương", "./assets/kit/dia-oc.svg"],
		["Sò điệp nướng", "./assets/kit/dia-so.svg"],
		// "so" must be a whole word: "sốt" is not "sò"
		["Sốt me", null],
		["Trà đá", null],
		["", null],
	])("%s → %s", (name, url) => {
		expect(dishArt(name, dishes)).toBe(url);
	});
});

describe("kitTheme", () => {
	it("brings an outline of 3 to 2 and a border of 1.2 to 1, keeps the palettes", () => {
		const theme = kitTheme({
			light: { primary: "#112233" },
			dark: { primary: "#445566" },
			shape: {
				card: 16,
				control: "pill",
				border: 1.2,
				outline: 3,
				shadow: false,
				extra: 1,
			},
			type: { body: 16, display: "X" },
			tagline_vi: "a",
			unknown: 1,
		});
		expect(theme).toEqual({
			light: { primary: "#112233" },
			dark: { primary: "#445566" },
			shape: {
				card: 16,
				control: "pill",
				border: 1,
				outline: 2,
				shadow: false,
			},
			type: { body: 16 },
			tagline_vi: "a",
		});
	});
	it("leaves out a body size the platform does not take", () => {
		expect(kitTheme({ type: { body: 18 } })).toEqual({});
	});
});

describe("fontRules", () => {
	const files = [
		"display-face-latin-700-normal.woff2",
		"display-face-vietnamese-700-normal.woff2",
		"text-face-latin-400-normal.woff2",
		"other-latin-400-normal.woff2",
	];
	it("declares the two families with their subsets and the page's properties", () => {
		const css = fontRules(files, {
			display: "Display Face",
			text: "Text Face",
		});
		expect(css.match(/@font-face/g)).toHaveLength(3);
		expect(css).toContain(
			'src:url("./kit/display-face-vietnamese-700-normal.woff2")',
		);
		expect(css).toContain("U+1EA0-1EF9");
		expect(css).toContain('--font-sans:"Text Face"');
		expect(css).toContain('--brand-display-font:"Display Face"');
		expect(css).not.toContain("other-latin");
	});
	it("refuses a family name that could break out of the rule", () => {
		expect(fontRules(files, { display: 'X";}body{', text: null })).toBe("");
	});
	it("declares nothing for a family without files", () => {
		expect(fontRules([], { display: "Display Face", text: "Text Face" })).toBe(
			"",
		);
	});
});

describe("loadKit", () => {
	const root = mkdtempSync(join(tmpdir(), "order-web-kit-"));
	afterAll(() => rmSync(root, { recursive: true, force: true }));
	it("reads the theme, the logo pairs, the dish drawings and the fonts", () => {
		mkdirSync(join(root, "logo"));
		mkdirSync(join(root, "illustration"));
		mkdirSync(join(root, "fonts"));
		writeFileSync(
			join(root, "theme.json"),
			JSON.stringify({ shape: { outline: 3 }, type: { text: "Text Face" } }),
		);
		for (const name of ["mark.svg", "mark-nen-toi.svg", "lockup-header.svg"])
			writeFileSync(join(root, "logo", name), "<svg/>");
		for (const name of ["dia-oc.svg", "dia-mong-tay.svg", "khung.svg"])
			writeFileSync(join(root, "illustration", name), "<svg/>");
		writeFileSync(join(root, "fonts", "text-face-latin-400-normal.woff2"), "");
		writeFileSync(join(root, "fonts", "unused-latin-400-normal.woff2"), "");
		const kit = loadKit(root);
		expect(kit.theme).toEqual({ shape: { outline: 2 } });
		expect(kit.art.mark).toEqual({
			light: "./assets/kit/mark.svg",
			dark: "./assets/kit/mark-nen-toi.svg",
		});
		// the lockup has no dark file: the platform's header then
		expect(kit.art.lockup).toBeNull();
		expect(kit.art.dishes.map((dish) => dish.key)).toEqual(["mongtay", "oc"]);
		expect(kit.files.map((file) => file.name).sort()).toEqual([
			"dia-mong-tay.svg",
			"dia-oc.svg",
			"mark-nen-toi.svg",
			"mark.svg",
			"text-face-latin-400-normal.woff2",
		]);
	});
	it("a kit that does not exist stops the build", () => {
		expect(() => loadKit(join(root, "missing"))).toThrow(/does not exist/);
	});
});

describe("schemeCss", () => {
	it("lets the page's data-scheme win over the phone's setting", () => {
		expect(
			schemeCss(
				"html:root{--a:1}@media (prefers-color-scheme: dark){html:root{--a:2}}",
			),
		).toBe(
			"html:root{--a:1}@media (prefers-color-scheme: dark){html:root:not([data-scheme=light]){--a:2}}html:root[data-scheme=dark]{--a:2}",
		);
	});
	it("leaves a sheet of another shape alone", () => {
		expect(schemeCss("html:root{--a:1}")).toBe("html:root{--a:1}");
	});
});
