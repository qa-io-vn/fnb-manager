import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

/**
 * A brand's design kit at build time (phase 2D′): the private folder of the brand's identity (its `theme.json`, its
 * `logo/`, its dish drawings in `illustration/` and its self-hosted `fonts/`), named by ORDER_WEB_KIT and never part of
 * the repository. The build takes from it:
 *
 * - the palette, shape and body size of `theme.json` over the brand's app config (the kit is the newer design), with
 *   a value the platform does not support brought to the nearest one it does (an outline of 3 px is drawn at 2 px);
 * - the round mark (light and dark) for the header and the page icon, and the header lockup (the wordmark);
 * - the dish drawings, matched to a dish by its name (`dia-oc.svg` draws "Ốc …"; the longest match wins);
 * - the fonts of `type.display` and `type.text`, as @font-face rules with the Latin and Vietnamese subsets.
 *
 * The files are copied into the build under assets/kit/ with their own names (svg and woff2 only), so the page's CSP
 * ('self' for images and fonts) holds. Nothing is read from a kit unless ORDER_WEB_KIT names it.
 */

export const KIT_FLAG = "ORDER_WEB_KIT";
export const KIT_ASSET_DIR = "assets/kit";
const SAFE_FILE = /^[a-z0-9][a-z0-9-]{0,80}\.(svg|woff2)$/;

/** The art the page shows, as addresses relative to the page (base "./"). */
export interface BrandArt {
	readonly mark: { readonly light: string; readonly dark: string } | null;
	readonly lockup: { readonly light: string; readonly dark: string } | null;
	/** a dish's drawing by a key of its name (letters only, no marks: "oc", "mongtay"), longest first */
	readonly dishes: readonly { readonly key: string; readonly url: string }[];
}

export const NO_ART: BrandArt = { mark: null, lockup: null, dishes: [] };

export interface KitFile {
	/** the name in the build, under assets/kit/ */
	readonly name: string;
	readonly path: string;
}

export interface LoadedKit {
	/** the kit's theme fields, in the app config's shape (snake case), to lay over the brand's */
	readonly theme: Readonly<Record<string, unknown>> | null;
	readonly art: BrandArt;
	readonly fontCss: string;
	readonly files: readonly KitFile[];
}

/** Lower case, no Vietnamese marks, đ as d, only letters and digits: "Ốc móng tay" → "oc mong tay". */
export function plainWords(text: string): string[] {
	return text
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/[đĐ]/g, "d")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((word) => word !== "");
}

/**
 * The drawing of a dish: the longest key that starts at a word of its name and runs over whole words ("mongtay" in
 * "oc mong tay" beats "oc"); null when none does (the platform's default then).
 */
export function dishArt(
	name: string,
	dishes: BrandArt["dishes"],
): string | null {
	const words = plainWords(name);
	let best: { key: string; url: string } | null = null;
	for (let start = 0; start < words.length; start += 1) {
		let joined = "";
		for (let end = start; end < words.length; end += 1) {
			joined += words[end];
			const found = dishes.find((dish) => dish.key === joined);
			if (
				found !== undefined &&
				(best === null || found.key.length > best.key.length)
			)
				best = found;
		}
	}
	return best?.url ?? null;
}

const OUTLINE_WIDTHS = [1.5, 2];
const BORDER_WIDTHS = [1, 1.5, 2];

function nearest(
	value: unknown,
	allowed: readonly number[],
): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
	return allowed.reduce((best, candidate) =>
		Math.abs(candidate - value) < Math.abs(best - value) ? candidate : best,
	);
}

/** The kit's theme.json as app-config theme fields. */
export function kitTheme(
	raw: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	const theme: Record<string, unknown> = {};
	if (typeof raw.light === "object" && raw.light !== null)
		theme.light = raw.light;
	if (typeof raw.dark === "object" && raw.dark !== null) theme.dark = raw.dark;
	for (const key of ["tagline_vi", "tagline_en", "kicker"])
		if (typeof raw[key] === "string") theme[key] = raw[key];
	const shape = raw.shape as Record<string, unknown> | undefined;
	if (typeof shape === "object" && shape !== null) {
		const next: Record<string, unknown> = {};
		for (const key of ["card", "panel", "control", "field", "tile", "sheet"])
			if (typeof shape[key] === "number" || shape[key] === "pill")
				next[key] = shape[key];
		const border = nearest(shape.border, BORDER_WIDTHS);
		if (border !== undefined) next.border = border;
		const outline = nearest(shape.outline, OUTLINE_WIDTHS);
		if (outline !== undefined) next.outline = outline;
		if (typeof shape.shadow === "boolean") next.shadow = shape.shadow;
		theme.shape = next;
	}
	const type = raw.type as Record<string, unknown> | undefined;
	if (
		typeof type === "object" &&
		type !== null &&
		(type.body === 15 || type.body === 16)
	)
		theme.type = { body: type.body };
	return theme;
}

const UNICODE_RANGES: Readonly<Record<string, string>> = {
	latin:
		"U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
	vietnamese:
		"U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB",
};

const FAMILY_PATTERN = /^[A-Za-z0-9 ]{1,40}$/;

function slug(family: string): string {
	return family.toLowerCase().replace(/ /g, "-");
}

/**
 * @font-face rules for the kit's fonts named `<family>-<latin|vietnamese>-<weight>-normal.woff2`, for the families of
 * type.display and type.text, and the two custom properties the page reads (--font-sans, --brand-display-font).
 */
export function fontRules(
	files: readonly string[],
	families: { readonly display: string | null; readonly text: string | null },
): string {
	const rules: string[] = [];
	const declared: string[] = [];
	for (const family of [families.display, families.text]) {
		if (family === null || !FAMILY_PATTERN.test(family)) continue;
		const pattern = new RegExp(
			`^${slug(family)}-(latin|vietnamese)-([1-9]00)-normal\\.woff2$`,
		);
		let any = false;
		for (const file of files) {
			const match = pattern.exec(file);
			if (match === null) continue;
			any = true;
			rules.push(
				`@font-face{font-family:"${family}";font-style:normal;font-weight:${match[2]};font-display:swap;src:url("./kit/${file}") format("woff2");unicode-range:${UNICODE_RANGES[match[1] as string]}}`,
			);
		}
		if (any) declared.push(family);
	}
	const text =
		families.text !== null && declared.includes(families.text)
			? families.text
			: null;
	const display =
		families.display !== null && declared.includes(families.display)
			? families.display
			: null;
	const vars = [
		...(text === null
			? []
			: [`--font-sans:"${text}", ui-sans-serif, system-ui, sans-serif`]),
		...(display === null
			? []
			: [`--brand-display-font:"${display}", var(--font-sans)`]),
	];
	return (
		rules.join("") + (vars.length === 0 ? "" : `html:root{${vars.join(";")}}`)
	);
}

function readJson(path: string): Record<string, unknown> {
	return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function svgFiles(directory: string): string[] {
	return existsSync(directory)
		? readdirSync(directory).filter(
				(name) => SAFE_FILE.test(name) && name.endsWith(".svg"),
			)
		: [];
}

/** Reads a kit folder; a kit without a part leaves that part to the platform. */
export function loadKit(directory: string): LoadedKit {
	if (!existsSync(directory))
		throw new Error(`${KIT_FLAG} names ${directory}, which does not exist`);
	const files: KitFile[] = [];
	const take = (path: string): string => {
		const name = basename(path);
		if (!SAFE_FILE.test(name))
			throw new Error(`the kit file ${name} has an unexpected name`);
		if (!files.some((file) => file.name === name)) files.push({ name, path });
		return `./${KIT_ASSET_DIR}/${name}`;
	};
	const themePath = join(directory, "theme.json");
	const rawTheme = existsSync(themePath) ? readJson(themePath) : null;
	const logo = join(directory, "logo");
	const pair = (light: string, dark: string) =>
		existsSync(join(logo, light)) && existsSync(join(logo, dark))
			? { light: take(join(logo, light)), dark: take(join(logo, dark)) }
			: null;
	const illustration = join(directory, "illustration");
	const dishes = svgFiles(illustration)
		.filter((name) => name.startsWith("dia-"))
		.map((name) => ({
			key: name.slice(4, -4).replace(/-/g, ""),
			url: take(join(illustration, name)),
		}))
		.sort((a, b) => b.key.length - a.key.length);
	const fontsDir = join(directory, "fonts");
	const fontFiles = existsSync(fontsDir)
		? readdirSync(fontsDir).filter(
				(name) => SAFE_FILE.test(name) && name.endsWith(".woff2"),
			)
		: [];
	const type = (rawTheme?.type ?? {}) as Record<string, unknown>;
	const fontCss = fontRules(fontFiles, {
		display: typeof type.display === "string" ? type.display : null,
		text: typeof type.text === "string" ? type.text : null,
	});
	for (const file of fontFiles)
		if (fontCss.includes(`./kit/${file}`)) take(join(fontsDir, file));
	return {
		theme: rawTheme === null ? null : kitTheme(rawTheme),
		art: {
			mark: pair("mark.svg", "mark-nen-toi.svg"),
			lockup: pair("lockup-header.svg", "lockup-header-nen-toi.svg"),
			dishes,
		},
		fontCss,
		files,
	};
}
