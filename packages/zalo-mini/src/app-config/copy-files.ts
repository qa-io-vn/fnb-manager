import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
	type Catalog,
	LANGUAGES,
	type Language,
	mergeCatalogs,
} from "../i18n/translate.ts";
import { COPY_FILE_PATTERN } from "./copy.ts";
import { AppConfigError, type MiniAppKind } from "./index.ts";

// The files behind a copy pack (ADR-077), for Node only (the command line and the build; never a bundle): the JSON file
// a brand file names in `theme.copy`, and the catalogues of an app that a pack is checked against.

/** The largest copy file read: a pack is a few kilobytes. */
export const COPY_FILE_MAX_BYTES = 256_000;

const SHARED_MESSAGES = join(import.meta.dirname, "..", "i18n", "messages");
const WORKSPACE_ROOT = join(import.meta.dirname, "..", "..", "..", "..");
/** The folder name that marks a catalogue: `<somewhere under src>/i18n/{vi,en}.json`. */
export const CATALOG_FOLDER = "i18n";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inside(folder: string, path: string): boolean {
	const from = relative(folder, path);
	return (
		from !== "" &&
		!from.startsWith("..") &&
		!from.includes(`..${sep}`) &&
		from !== path
	);
}

// the pack a row names, read from beside the configuration file; a name the validator will refuse is left as it is
function readCopyFile(name: string, folder: string, where: string): unknown {
	const path = join(folder, name);
	if (!existsSync(path)) {
		throw new AppConfigError([
			`${where}theme.copy names ${name}, which is not beside the configuration file`,
		]);
	}
	// a link may not lead out of the folder of the configuration file
	if (!inside(realpathSync(folder), realpathSync(path))) {
		throw new AppConfigError([
			`${where}theme.copy names ${name}, which leads outside the folder of the configuration file`,
		]);
	}
	if (statSync(path).size > COPY_FILE_MAX_BYTES) {
		throw new AppConfigError([
			`${where}theme.copy names ${name}, which is larger than ${COPY_FILE_MAX_BYTES} bytes`,
		]);
	}
	try {
		const text = readFileSync(path, "utf8");
		// an editor's byte order mark is not part of the JSON
		return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
	} catch {
		throw new AppConfigError([
			`${where}theme.copy names ${name}, which is not valid JSON`,
		]);
	}
}

/**
 * A configuration with every `theme.copy` that names a file replaced by that file's content, so that the validator
 * checks the pack itself. `configPath` is the configuration file: a copy file is read from its folder only.
 */
export function resolveCopyFiles(
	configuration: unknown,
	configPath: string,
): unknown {
	if (!isRecord(configuration) || !Array.isArray(configuration.mini_apps)) {
		return configuration;
	}
	const folder = dirname(resolve(configPath));
	return {
		...configuration,
		mini_apps: configuration.mini_apps.map((row: unknown, index: number) => {
			if (!isRecord(row) || !isRecord(row.theme)) return row;
			const copy = row.theme.copy;
			if (typeof copy !== "string" || !COPY_FILE_PATTERN.test(copy)) return row;
			return {
				...row,
				theme: {
					...row.theme,
					copy: readCopyFile(copy, folder, `row ${index + 1}: `),
				},
			};
		}),
	};
}

function readCatalog(path: string): Catalog {
	const value: unknown = JSON.parse(readFileSync(path, "utf8"));
	if (
		!isRecord(value) ||
		Object.values(value).some((text) => typeof text !== "string")
	) {
		throw new Error(`${path} is not a catalogue of key and text`);
	}
	return value as Catalog;
}

/**
 * The catalogue folders of an app, relative to its root with forward slashes and in a fixed order: every folder named
 * `i18n` under `src` that holds `vi.json` and `en.json`. Both Mini Apps keep their messages this way, and a unit test
 * of each app holds the convention to what the app really loads.
 */
export function catalogFolders(appRoot: string): string[] {
	const found: string[] = [];
	const walk = (folder: string) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			if (!entry.isDirectory() || entry.name === "node_modules") continue;
			const path = join(folder, entry.name);
			if (
				entry.name === CATALOG_FOLDER &&
				LANGUAGES.every((language) =>
					existsSync(join(path, `${language}.json`)),
				)
			) {
				found.push(relative(appRoot, path).split(sep).join("/"));
				continue;
			}
			walk(path);
		}
	};
	const source = join(appRoot, "src");
	if (existsSync(source)) walk(source);
	return found.sort();
}

export interface AppCatalogOptions {
	/** Catalogue folders (as catalogFolders names them) to leave out: the ones a build does not carry. */
	readonly without?: readonly string[];
}

/**
 * The messages of an app as its screens can show them: the shared messages of this package and every catalogue folder
 * of the app, merged per language (a key defined twice is an error, as in the apps themselves).
 */
export function loadAppCatalogs(
	appRoot: string,
	options: AppCatalogOptions = {},
): Readonly<Record<Language, Catalog>> {
	const folders = catalogFolders(appRoot).filter(
		(folder) => !(options.without ?? []).includes(folder),
	);
	const merged = (language: Language): Catalog =>
		mergeCatalogs(
			readCatalog(join(SHARED_MESSAGES, `${language}.json`)),
			...folders.map((folder) =>
				readCatalog(join(appRoot, folder, `${language}.json`)),
			),
		);
	return { vi: merged("vi"), en: merged("en") };
}

/** Where the Mini App of a kind lives in this workspace: `apps/zalo-staff` or `apps/zalo-customer`. */
export function defaultAppRoot(kind: MiniAppKind): string {
	return join(WORKSPACE_ROOT, "apps", `zalo-${kind}`);
}
