import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	type AppConfig,
	type BrandCopy,
	brandThemeCss,
	buildAppConfig,
	buildThemeOf,
	copyCatalogProblems,
	copyWithin,
	DEFAULT_STATUS_COLOURS,
	isEmptyCopy,
	parseMiniAppConfiguration,
	readAppConfig,
	selectMiniAppRow,
} from "@fnb/zalo-mini/app-config";
import { loadAppCatalogs, resolveCopyFiles } from "@fnb/zalo-mini/vite";
import { loadEnv, type Plugin } from "vite";
import {
	type BrandArt,
	KIT_ASSET_DIR,
	KIT_FLAG,
	type LoadedKit,
	loadKit,
	NO_ART,
} from "./brand-kit.ts";
import { readWebOrdering, type WebOrdering } from "./web-ordering.ts";

/**
 * The brand of an ordering site build (design proposal 2.3): one build per brand, from the same configuration as the
 * brand's customer Mini App (ADR-056, ADR-059, ADR-077), so the code stays generic. ORDER_WEB_APP_CONFIG names the
 * brand's generated app-config.json (private, made by the app-config command for the customer row, with the
 * `webOrdering` section added); without it the synthetic configuration of the repository is used for VITE_BRAND_KEY
 * (brand-1 by default) with the default web ordering (delivery, no store named).
 *
 * The neutral build (ORDER_WEB_NEUTRAL_BRAND=1, like the counter's COUNTER_NEUTRAL_BRAND) carries no brand at all: no
 * name, no theme, no copy pack; the page names the shop from the store's menu once a store is open. A brand file still
 * wins over the flag.
 *
 * Two virtual modules reach the app: "virtual:order-web-config" (the brand, its names, its copy pack checked against
 * the messages this app carries, its web ordering and the shared messages of @fnb/zalo-mini) and
 * "virtual:order-web-theme.css" (the brand's palette as a style sheet the build emits as a file: the page's CSP has no
 * 'unsafe-inline' for styles, so the theme cannot be a style element written at start-up as the counter does).
 *
 * ORDER_WEB_WEB_ORDERING names a file holding the `webOrdering` section alone (it wins over the app config's), and
 * ORDER_WEB_KIT a brand's design kit (vite/brand-kit.ts): its palette and shape over the app config's theme, its art and
 * its fonts. The dark palette follows the phone, or the clock from `webOrdering.darkFrom` (src/scheme.ts sets
 * data-scheme on the page). The build's modes are also compile-time constants (__ORDER_WEB_DELIVERY__,
 * __ORDER_WEB_TABLE__), so a table build ships no delivery screen and a delivery build no table screen.
 */

export const VIRTUAL_CONFIG = "virtual:order-web-config";
export const VIRTUAL_THEME = "virtual:order-web-theme.css";
const RESOLVED_CONFIG = `\0${VIRTUAL_CONFIG}`;
export const SYNTHETIC_BRAND = "brand-1";
export const NEUTRAL_BRAND_FLAG = "ORDER_WEB_NEUTRAL_BRAND";
export const WEB_ORDERING_FLAG = "ORDER_WEB_WEB_ORDERING";

/** The catalog folder of the mode a build leaves out (its payment words): the copy pack is checked against the build's. */
export function otherModeFolder(mode: "delivery" | "table"): string {
	return mode === "table" ? "src/delivery/i18n" : "src/table/i18n";
}
const PACKAGES = join(import.meta.dirname, "..", "..", "..", "packages");
const SYNTHETIC_CONFIGURATION = join(
	PACKAGES,
	"zalo-mini",
	"config",
	"synthetic-brands.json",
);
const SHARED_MESSAGES = join(PACKAGES, "zalo-mini", "src", "i18n", "messages");

export interface OrderWebConfig {
	readonly brand: string;
	/** the shop's name in each language; empty in the neutral build */
	readonly title: { readonly vi: string; readonly en: string };
	/** the brand's words over the messages (ADR-077), within what this app shows; null keeps the messages */
	readonly copy: BrandCopy | null;
	readonly webOrdering: WebOrdering;
	readonly art: BrandArt;
	/** @fnb/zalo-mini's shared messages (the popup's close, the spoken prices), read at build time */
	readonly sharedMessages: {
		readonly vi: Readonly<Record<string, string>>;
		readonly en: Readonly<Record<string, string>>;
	};
}

export interface LoadedConfig {
	readonly config: OrderWebConfig;
	/** the brand's theme as a style sheet; empty without one */
	readonly themeCss: string;
	/** the kit's files to copy into the build (assets/kit/) */
	readonly kitFiles: LoadedKit["files"];
}

/**
 * The theme's style sheet with the dark palette under the page's scheme: the phone's (prefers-color-scheme) unless the
 * page says light or dark itself (data-scheme on the root, set by the brand's evening). A scheme the page chose also
 * carries that scheme's status colours (statusDefaults).
 */
export function schemeCss(css: string): string {
	const match =
		/^html:root\{(.*)\}@media \(prefers-color-scheme: dark\)\{html:root\{(.*)\}\}$/s.exec(
			css,
		);
	if (match === null) return css;
	const [, light = "", dark = ""] = match;
	const forcedDark = [statusDefaults("dark", dark), dark]
		.filter((part) => part !== "")
		.join(";");
	const forcedLight = statusDefaults("light", light);
	return (
		`html:root{${light}}@media (prefers-color-scheme: dark){html:root:not([data-scheme=light]){${dark}}}html:root[data-scheme=dark]{${forcedDark}}` +
		(forcedLight === "" ? "" : `html:root[data-scheme=light]{${forcedLight}}`)
	);
}

/**
 * The status colours a scheme the page chose itself needs. The design tokens' own follow the phone
 * (prefers-color-scheme), so without these a page that says dark on a phone set to light keeps the light boxes of
 * messages under the dark palette's light ink, which cannot be read (and the other way round in the day on a phone set
 * to dark). A colour the theme sets itself is the theme's.
 */
function statusDefaults(mode: "light" | "dark", declared: string): string {
	return Object.entries(DEFAULT_STATUS_COLOURS[mode])
		.map(
			([token, colour]) =>
				[`--${token.replaceAll("_", "-")}`, colour.toLowerCase()] as const,
		)
		.filter(([name]) => !declared.includes(`${name}:`))
		.map(([name, colour]) => `${name}:${colour}`)
		.join(";");
}

/** The kit's theme laid over an app config's (the raw JSON, snake case). */
function withKit(
	raw: Record<string, unknown>,
	kit: LoadedKit | null,
): Record<string, unknown> {
	if (kit?.theme === null || kit === null) return raw;
	const theme = (raw.theme ?? {}) as Record<string, unknown>;
	return { ...raw, theme: { ...theme, ...kit.theme } };
}

function webOrderingOf(
	env: Readonly<Record<string, string | undefined>>,
	appRoot: string,
	fromConfig: unknown,
): WebOrdering {
	const file = env[WEB_ORDERING_FLAG]?.trim() ?? "";
	if (file === "") return readWebOrdering(fromConfig);
	const path = resolve(appRoot, file);
	if (!existsSync(path))
		throw new Error(`${WEB_ORDERING_FLAG} names ${path}, which does not exist`);
	return readWebOrdering(readJson(path));
}

function kitOf(
	env: Readonly<Record<string, string | undefined>>,
	appRoot: string,
): LoadedKit | null {
	const dir = env[KIT_FLAG]?.trim() ?? "";
	return dir === "" ? null : loadKit(resolve(appRoot, dir));
}

/** "1"/"true" on, unset/""/"0"/"false" off; anything else fails the build (a mistyped flag must not ship a name). */
export function neutralBrandOf(
	env: Readonly<Record<string, string | undefined>>,
): boolean {
	const value = (env[NEUTRAL_BRAND_FLAG] ?? "").trim().toLowerCase();
	if (value === "" || value === "0" || value === "false") return false;
	if (value === "1" || value === "true") return true;
	throw new Error(
		`${NEUTRAL_BRAND_FLAG} must be 1 or 0 (or true or false), not "${value}"`,
	);
}

function readJson(path: string): unknown {
	return JSON.parse(readFileSync(path, "utf8"));
}

/** The brand's customer copy pack, kept to the messages this app carries and checked against them. */
export function webCopyOf(
	config: AppConfig,
	catalogs: Readonly<Record<"vi" | "en", Readonly<Record<string, string>>>>,
): BrandCopy | null {
	const copy = config.theme?.copy;
	if (copy === undefined) return null;
	if (typeof copy === "string")
		throw new Error(
			`theme.copy names the file ${copy}: the app-config command writes the pack into app-config.json`,
		);
	const within = copyWithin(copy, catalogs);
	const problems = copyCatalogProblems(within, catalogs, "theme.copy");
	if (problems.length > 0) throw new Error(problems.join("; "));
	return isEmptyCopy(within) ? null : within;
}

function sharedMessages(): OrderWebConfig["sharedMessages"] {
	return {
		vi: readJson(join(SHARED_MESSAGES, "vi.json")) as Record<string, string>,
		en: readJson(join(SHARED_MESSAGES, "en.json")) as Record<string, string>,
	};
}

export function loadOrderWebConfig(
	env: Readonly<Record<string, string | undefined>>,
	appRoot: string,
): LoadedConfig {
	const brand = env.VITE_BRAND_KEY?.trim() || SYNTHETIC_BRAND;
	const neutral = neutralBrandOf(env);
	const catalogsOf = (entry: WebOrdering["entry"]) =>
		loadAppCatalogs(appRoot, {
			without: [otherModeFolder(entry === "table" ? "table" : "delivery")],
		});
	const configured = env.ORDER_WEB_APP_CONFIG?.trim() ?? "";
	if (configured !== "") {
		const path = resolve(appRoot, configured);
		if (!existsSync(path))
			throw new Error(
				`ORDER_WEB_APP_CONFIG names ${path}, which does not exist`,
			);
		const kit = kitOf(env, appRoot);
		const raw = withKit(readJson(path) as Record<string, unknown>, kit);
		const config = readAppConfig(raw);
		const theme = buildThemeOf(config);
		const webOrdering = webOrderingOf(env, appRoot, raw.webOrdering);
		return {
			config: {
				brand,
				title: config.app.headerTitle,
				copy: webCopyOf(config, catalogsOf(webOrdering.entry)),
				webOrdering,
				art: kit?.art ?? NO_ART,
				sharedMessages: sharedMessages(),
			},
			themeCss:
				(theme === null ? "" : schemeCss(brandThemeCss(theme))) +
				(kit?.fontCss ?? ""),
			kitFiles: kit?.files ?? [],
		};
	}
	if (neutral) {
		return {
			config: {
				brand,
				title: { vi: "", en: "" },
				copy: null,
				webOrdering: webOrderingOf(env, appRoot, undefined),
				art: NO_ART,
				sharedMessages: sharedMessages(),
			},
			themeCss: "",
			kitFiles: [],
		};
	}
	const rows = parseMiniAppConfiguration(
		resolveCopyFiles(
			readJson(SYNTHETIC_CONFIGURATION),
			SYNTHETIC_CONFIGURATION,
		),
	);
	const named = rows.some(
		(row) => row.brand_key === brand && row.kind === "customer",
	);
	const kit = kitOf(env, appRoot);
	const config = readAppConfig(
		withKit(
			JSON.parse(
				JSON.stringify(
					buildAppConfig(
						selectMiniAppRow(rows, named ? brand : SYNTHETIC_BRAND, "customer"),
					),
				),
			) as Record<string, unknown>,
			kit,
		),
	);
	const webOrdering = webOrderingOf(env, appRoot, undefined);
	const theme = buildThemeOf(config);
	return {
		config: {
			brand,
			title: config.app.headerTitle,
			copy: webCopyOf(config, catalogsOf(webOrdering.entry)),
			webOrdering,
			art: kit?.art ?? NO_ART,
			sharedMessages: sharedMessages(),
		},
		themeCss:
			(theme === null ? "" : schemeCss(brandThemeCss(theme))) +
			(kit?.fontCss ?? ""),
		kitFiles: kit?.files ?? [],
	};
}

const PAGE_TITLE = "<title>Đặt món</title>";
const PAGE_ICON = 'href="./icon.svg"';

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

/**
 * The page's own title and icon for a brand: the shop's name before "Đặt món" in the tab, the history and a shared
 * link, and the kit's mark as the icon. A build without a name (the neutral one) keeps the title, a build without a
 * kit the icon.
 */
export function brandIndexHtml(
	html: string,
	config: Pick<OrderWebConfig, "title" | "art">,
): string {
	const name = config.title.vi.trim();
	const titled =
		name === ""
			? html
			: html.replace(
					PAGE_TITLE,
					`<title>${escapeHtml(name)} · Đặt món</title>`,
				);
	return config.art.mark === null
		? titled
		: titled.replace(PAGE_ICON, `href="${config.art.mark.light}"`);
}

export function orderWebConfig(appRoot: string): Plugin {
	let loaded: LoadedConfig | null = null;
	return {
		name: "fnb-order-web-config",
		config(user, { mode }) {
			// the build serves its entry mode (a guest session has one): the other mode's screens are left out of the bundle
			const env = {
				...process.env,
				...loadEnv(mode, user.envDir ?? appRoot, ""),
			};
			const { entry } = webOrderingOf(
				env,
				appRoot,
				appConfigWebOrdering(env, appRoot),
			);
			return {
				define: {
					__ORDER_WEB_DELIVERY__: JSON.stringify(entry === "delivery"),
					__ORDER_WEB_TABLE__: JSON.stringify(entry === "table"),
				},
			};
		},
		configResolved(resolved) {
			loaded = loadOrderWebConfig({ ...process.env, ...resolved.env }, appRoot);
		},
		buildStart() {
			for (const file of loaded?.kitFiles ?? [])
				this.emitFile({
					type: "asset",
					fileName: `${KIT_ASSET_DIR}/${file.name}`,
					source: readFileSync(file.path),
				});
		},
		transformIndexHtml(html) {
			return loaded === null ? html : brandIndexHtml(html, loaded.config);
		},
		resolveId(id) {
			if (id === VIRTUAL_CONFIG) return RESOLVED_CONFIG;
			// kept without the \0 mark so Vite's CSS pipeline takes it and the build emits it as a style sheet file
			if (id === VIRTUAL_THEME) return VIRTUAL_THEME;
			return null;
		},
		load(id) {
			if (loaded === null) return null;
			if (id === RESOLVED_CONFIG)
				return `export default ${JSON.stringify(loaded.config)};`;
			if (id === VIRTUAL_THEME) return loaded.themeCss;
			return null;
		},
	};
}

/** The webOrdering section of the app config file a build names, if any (for the mode constants). */
function appConfigWebOrdering(
	env: Readonly<Record<string, string | undefined>>,
	appRoot: string,
): unknown {
	const configured = env.ORDER_WEB_APP_CONFIG?.trim() ?? "";
	if (configured === "") return undefined;
	const path = resolve(appRoot, configured);
	return existsSync(path)
		? (readJson(path) as Record<string, unknown>).webOrdering
		: undefined;
}
