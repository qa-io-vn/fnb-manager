import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	type AppConfig,
	type BrandCopy,
	type BrandTheme,
	buildAppConfig,
	buildCounterCopyOf,
	buildThemeOf,
	parseMiniAppConfiguration,
	readAppConfig,
	selectMiniAppRow,
} from "@fnb/zalo-mini/app-config";
import { loadAppCatalogs, resolveCopyFiles } from "@fnb/zalo-mini/vite";
import type { Plugin } from "vite";

/**
 * The brand of a counter build (ADR-066): its look and names come from the same configuration as the brand's staff
 * Mini App, so the code stays generic. COUNTER_APP_CONFIG names the brand's generated app-config.json (private, made
 * by the app-config command); without it the synthetic configuration of the repository is used for VITE_BRAND_KEY
 * (brand-1 by default). The configuration reaches the app as the virtual module "virtual:counter-config".
 *
 * The neutral build (COUNTER_NEUTRAL_BRAND=1, the public deploy and its CI build, which never have a brand file and must
 * not show the synthetic shop's invented name to the real shop's staff) has no title at all: the sign-in screen says a
 * line without a brand and the top bar asks the database for the brand's display name after the sign-in. A brand file
 * (COUNTER_APP_CONFIG) still wins: its title is the brand's own.
 *
 * The brand's own words for the counter (ADR-077 point 8) are the staff row's theme.counter_copy. The generated file
 * carries the pack itself; the synthetic configuration may name a file beside it. The pack is checked again here
 * against the counter's own catalogue (its key exists, its placeholders are the app's), so a hand-edited file does not
 * get past the build; a brand without a pack reads no catalogue.
 */

export const VIRTUAL_COUNTER_CONFIG = "virtual:counter-config";
const RESOLVED = `\0${VIRTUAL_COUNTER_CONFIG}`;
export const SYNTHETIC_BRAND = "brand-1";
export const NEUTRAL_BRAND_FLAG = "COUNTER_NEUTRAL_BRAND";
const SYNTHETIC_CONFIGURATION = join(
	import.meta.dirname,
	"..",
	"..",
	"..",
	"packages",
	"zalo-mini",
	"config",
	"synthetic-brands.json",
);

export interface CounterConfig {
	readonly brand: string;
	readonly title: { readonly vi: string; readonly en: string };
	readonly theme: BrandTheme | null;
	/** the brand's words for the counter's messages (ADR-077 point 8); null keeps the catalogue's */
	readonly copy: BrandCopy | null;
}

/**
 * Whether the build is the neutral one: "1" or "true" (any case, spaces around) is on; unset, empty, spaces only, "0"
 * and "false" are off. Any other value fails the build, so a mistyped flag cannot quietly leave the invented name in a
 * build that was meant to have none.
 */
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

const NO_TITLE = { vi: "", en: "" } as const;

function counterCopy(config: AppConfig, appRoot: string): BrandCopy | null {
	if (config.theme?.counter_copy === undefined) return null;
	return buildCounterCopyOf(
		config,
		loadAppCatalogs(appRoot, { shared: false }),
	);
}

export function loadCounterConfig(
	env: Readonly<Record<string, string | undefined>>,
	appRoot: string,
): CounterConfig {
	const brand = env.VITE_BRAND_KEY?.trim() || SYNTHETIC_BRAND;
	const neutral = neutralBrandOf(env);
	const configured = env.COUNTER_APP_CONFIG?.trim() ?? "";
	if (configured !== "") {
		const path = resolve(appRoot, configured);
		if (!existsSync(path)) {
			throw new Error(`COUNTER_APP_CONFIG names ${path}, which does not exist`);
		}
		const config = readAppConfig(JSON.parse(readFileSync(path, "utf8")));
		return {
			brand,
			title: config.app.headerTitle,
			theme: buildThemeOf(config),
			copy: counterCopy(config, appRoot),
		};
	}
	const rows = parseMiniAppConfiguration(
		resolveCopyFiles(
			JSON.parse(readFileSync(SYNTHETIC_CONFIGURATION, "utf8")),
			SYNTHETIC_CONFIGURATION,
		),
	);
	const named = rows.some(
		(row) => row.brand_key === brand && row.kind === "staff",
	);
	const config = buildAppConfig(
		selectMiniAppRow(rows, named ? brand : SYNTHETIC_BRAND, "staff"),
	);
	return {
		brand,
		// the synthetic shop's name is a stand-in for tests and local work: the neutral build shows none
		title: neutral ? NO_TITLE : config.app.headerTitle,
		theme: buildThemeOf(config),
		copy: counterCopy(config, appRoot),
	};
}

export function counterConfig(appRoot: string): Plugin {
	let config: CounterConfig | null = null;
	return {
		name: "fnb-counter-config",
		configResolved(resolved) {
			config = loadCounterConfig({ ...process.env, ...resolved.env }, appRoot);
		},
		resolveId(id) {
			return id === VIRTUAL_COUNTER_CONFIG ? RESOLVED : null;
		},
		load(id) {
			if (id !== RESOLVED || config === null) return null;
			return `export default ${JSON.stringify(config)};`;
		},
	};
}
