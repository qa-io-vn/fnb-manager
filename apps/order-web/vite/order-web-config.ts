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
	isEmptyCopy,
	parseMiniAppConfiguration,
	readAppConfig,
	selectMiniAppRow,
} from "@fnb/zalo-mini/app-config";
import { loadAppCatalogs, resolveCopyFiles } from "@fnb/zalo-mini/vite";
import type { Plugin } from "vite";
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
 */

export const VIRTUAL_CONFIG = "virtual:order-web-config";
export const VIRTUAL_THEME = "virtual:order-web-theme.css";
const RESOLVED_CONFIG = `\0${VIRTUAL_CONFIG}`;
export const SYNTHETIC_BRAND = "brand-1";
export const NEUTRAL_BRAND_FLAG = "ORDER_WEB_NEUTRAL_BRAND";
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
	const catalogs = loadAppCatalogs(appRoot);
	const configured = env.ORDER_WEB_APP_CONFIG?.trim() ?? "";
	if (configured !== "") {
		const path = resolve(appRoot, configured);
		if (!existsSync(path))
			throw new Error(
				`ORDER_WEB_APP_CONFIG names ${path}, which does not exist`,
			);
		const raw = readJson(path) as Record<string, unknown>;
		const config = readAppConfig(raw);
		const theme = buildThemeOf(config);
		return {
			config: {
				brand,
				title: config.app.headerTitle,
				copy: webCopyOf(config, catalogs),
				webOrdering: readWebOrdering(raw.webOrdering),
				sharedMessages: sharedMessages(),
			},
			themeCss: theme === null ? "" : brandThemeCss(theme),
		};
	}
	if (neutral) {
		return {
			config: {
				brand,
				title: { vi: "", en: "" },
				copy: null,
				webOrdering: readWebOrdering(undefined),
				sharedMessages: sharedMessages(),
			},
			themeCss: "",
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
	const config = buildAppConfig(
		selectMiniAppRow(rows, named ? brand : SYNTHETIC_BRAND, "customer"),
	);
	const theme = buildThemeOf(config);
	return {
		config: {
			brand,
			title: config.app.headerTitle,
			copy: webCopyOf(config, catalogs),
			webOrdering: readWebOrdering(undefined),
			sharedMessages: sharedMessages(),
		},
		themeCss: theme === null ? "" : brandThemeCss(theme),
	};
}

export function orderWebConfig(appRoot: string): Plugin {
	let loaded: LoadedConfig | null = null;
	return {
		name: "fnb-order-web-config",
		configResolved(resolved) {
			loaded = loadOrderWebConfig({ ...process.env, ...resolved.env }, appRoot);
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
