// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	artFor,
	dishArt,
	fontRules,
	kitTheme,
	loadKit,
	plainWords,
} from "./brand-kit";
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

// Decision table of the picture a dish is shown with: (the dish has a drawing) x (the kit has a plain plate).
describe("artFor", () => {
	const plate = "./assets/kit/mon.svg";
	it.each([
		["Ốc hương", plate, "./assets/kit/dia-oc.svg"],
		["Ốc hương", null, "./assets/kit/dia-oc.svg"],
		["Trà đá", plate, plate],
		["Trà đá", null, null],
	])("%s with the plate %s → %s", (name, kitPlate, url) => {
		expect(artFor(name, { dishes, plate: kitPlate })).toBe(url);
	});
	it("a kit of a plate alone draws every dish with it", () => {
		expect(artFor("Ốc hương", { dishes: [], plate })).toBe(plate);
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
		// no mon.svg: a dish without a drawing keeps the platform's mark
		expect(kit.art.plate).toBeNull();
		expect(kit.files.map((file) => file.name).sort()).toEqual([
			"dia-mong-tay.svg",
			"dia-oc.svg",
			"mark-nen-toi.svg",
			"mark.svg",
			"text-face-latin-400-normal.woff2",
		]);
	});
	it("takes the kit's plain plate (mon.svg) and copies it, and never reads it as a dish's drawing", () => {
		const withPlate = mkdtempSync(join(tmpdir(), "order-web-kit-plate-"));
		try {
			mkdirSync(join(withPlate, "illustration"));
			for (const name of ["dia-oc.svg", "mon.svg"])
				writeFileSync(join(withPlate, "illustration", name), "<svg/>");
			const kit = loadKit(withPlate);
			expect(kit.art.plate).toBe("./assets/kit/mon.svg");
			expect(kit.art.dishes.map((dish) => dish.key)).toEqual(["oc"]);
			expect(kit.files.map((file) => file.name).sort()).toEqual([
				"dia-oc.svg",
				"mon.svg",
			]);
		} finally {
			rmSync(withPlate, { recursive: true, force: true });
		}
	});
	it("a kit that does not exist stops the build", () => {
		expect(() => loadKit(join(root, "missing"))).toThrow(/does not exist/);
	});
});

// the design tokens' status colours of each scheme, as the style sheet writes them
const DARK_STATUS =
	"--positive:#6fd39c;--positive-soft:#163826;--negative:#ff8f86;--negative-soft:#44201d;--warning:#f0c060;--warning-soft:#3d2e0c;--neutral-soft:#2d2b31";
const LIGHT_STATUS =
	"--positive:#1b7a48;--positive-soft:#dcf2e4;--negative:#b3261e;--negative-soft:#f9dcd9;--warning:#8a5a00;--warning-soft:#fbe9c4;--neutral-soft:#e8e4dc";

describe("schemeCss", () => {
	it("lets the page's data-scheme win over the phone's setting", () => {
		expect(
			schemeCss(
				"html:root{--a:1}@media (prefers-color-scheme: dark){html:root{--a:2}}",
			),
		).toBe(
			"html:root{--a:1}@media (prefers-color-scheme: dark){html:root:not([data-scheme=light]){--a:2}}" +
				`html:root[data-scheme=dark]{${DARK_STATUS};--a:2}html:root[data-scheme=light]{${LIGHT_STATUS}}`,
		);
	});
	// A defect of 2026-12-26: the tokens' status colours follow the phone only, so the brand's evening on a phone set
	// to light drew a message's light box under the dark palette's light ink (cream on pale pink: unreadable).
	it("gives the scheme the page chose that scheme's status colours, whatever the phone says", () => {
		const css = schemeCss(
			"html:root{--ink:#14233c}@media (prefers-color-scheme: dark){html:root{--ink:#f7f1e3}}",
		);
		const forced = (scheme: string) =>
			new RegExp(`html:root\\[data-scheme=${scheme}\\]\\{([^}]*)\\}`).exec(
				css,
			)?.[1] ?? "";
		expect(forced("dark")).toContain("--negative-soft:#44201d");
		expect(forced("dark")).toContain("--warning-soft:#3d2e0c");
		expect(forced("dark")).toContain("--positive-soft:#163826");
		expect(forced("dark")).toContain("--neutral-soft:#2d2b31");
		expect(forced("dark")).toContain("--ink:#f7f1e3");
		expect(forced("light")).toContain("--negative-soft:#f9dcd9");
		expect(forced("light")).not.toContain("--ink");
		// the phone's own scheme is left to the tokens
		expect(css).toContain(
			"@media (prefers-color-scheme: dark){html:root:not([data-scheme=light]){--ink:#f7f1e3}}",
		);
	});
	it("leaves a status colour the theme sets itself to the theme", () => {
		const css = schemeCss(
			"html:root{--negative-soft:#ffeeee}@media (prefers-color-scheme: dark){html:root{--negative-soft:#330000}}",
		);
		expect(css).toContain("--negative-soft:#330000}");
		expect(css).not.toContain("--negative-soft:#44201d");
		expect(css).not.toContain("--negative-soft:#f9dcd9");
		// its neighbour of the same name's start is still given
		expect(css).toContain("--negative:#ff8f86");
		expect(css).toContain("--negative:#b3261e");
	});
	it("leaves a sheet of another shape alone", () => {
		expect(schemeCss("html:root{--a:1}")).toBe("html:root{--a:1}");
	});
});
