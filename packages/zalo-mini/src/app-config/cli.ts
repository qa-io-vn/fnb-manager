import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	defaultAppRoot,
	defaultCounterRoot,
	loadAppCatalogs,
	resolveCopyFiles,
} from "./copy-files.ts";
import {
	AppConfigError,
	appConfigJson,
	buildAppConfig,
	copyCatalogProblems,
	differingFields,
	MINI_APP_KINDS,
	type MiniAppKind,
	type MiniAppRow,
	parseMiniAppConfiguration,
	readAppConfig,
	selectMiniAppRow,
	unconfiguredDifferences,
} from "./index.ts";

const usage = [
	"Usage:",
	"  app-config --config <file> [--brand <key>] --app staff|customer --out <path> [--app-root <folder>] [--counter-root <folder>]",
	"  app-config --config <file> --list [--app-root <folder> --app staff|customer] [--counter-root <folder>]",
	"  app-config --compare <first app-config.json> <second app-config.json>",
	"",
	"--brand may be left out when the file holds one brand. A copy pack (theme.copy) is checked against the",
	"catalogues of its app: apps/zalo-<app> of this workspace, or the folder --app-root names for the app of --app.",
	"A staff row's counter pack (theme.counter_copy) is checked against the counter's own catalogue: apps/counter of this",
	"workspace, or the folder --counter-root names.",
].join("\n");

function readJson(path: string): unknown {
	return JSON.parse(readFileSync(resolve(path), "utf8"));
}

// a row's copy packs against the catalogues of their apps (the key exists, the placeholders are the same): the pack of
// its own Mini App, and a staff row's counter pack against the counter's catalogue (ADR-077 point 8)
function copyProblems(
	row: MiniAppRow,
	appRoot: string | undefined,
	counterRoot: string | undefined,
): string[] {
	const problems: string[] = [];
	const copy = row.theme?.copy;
	if (copy !== undefined && typeof copy !== "string") {
		const root = appRoot ?? defaultAppRoot(row.kind);
		if (existsSync(root)) {
			problems.push(...copyCatalogProblems(copy, loadAppCatalogs(root)));
		} else {
			problems.push(
				`the copy pack cannot be checked: ${root} does not exist (name the app's folder with --app-root)`,
			);
		}
	}
	const counter = row.theme?.counter_copy;
	if (counter !== undefined && typeof counter !== "string") {
		const root = counterRoot ?? defaultCounterRoot();
		if (existsSync(root)) {
			problems.push(
				...copyCatalogProblems(
					counter,
					loadAppCatalogs(root, { shared: false }),
					"theme.counter_copy",
				),
			);
		} else {
			problems.push(
				`the counter's copy pack cannot be checked: ${root} does not exist (name the counter's folder with --counter-root)`,
			);
		}
	}
	return problems;
}

function checkCopy(
	rows: readonly MiniAppRow[],
	appRoot: string | undefined,
	counterRoot: string | undefined,
	kind: MiniAppKind | undefined,
): void {
	const problems = rows.flatMap((row) =>
		// --app-root names one app's folder: it answers only for the rows of that app
		copyProblems(
			row,
			appRoot !== undefined && (kind === undefined || kind === row.kind)
				? appRoot
				: undefined,
			counterRoot,
		).map((problem) => `${row.brand_key} ${row.kind}: ${problem}`),
	);
	if (problems.length > 0) throw new AppConfigError(problems);
}

function run(argv: readonly string[]): number {
	const { values, positionals } = parseArgs({
		args: [...argv],
		allowPositionals: true,
		options: {
			config: { type: "string" },
			brand: { type: "string" },
			app: { type: "string" },
			out: { type: "string" },
			"app-root": { type: "string" },
			"counter-root": { type: "string" },
			list: { type: "boolean", default: false },
			compare: { type: "boolean", default: false },
		},
	});
	if (values.compare) {
		const [first, second] = positionals;
		if (!first || !second || positionals.length !== 2) {
			console.error(usage);
			return 2;
		}
		const left = readJson(first);
		const right = readJson(second);
		readAppConfig(left);
		readAppConfig(right);
		const unexpected = unconfiguredDifferences(left, right);
		if (unexpected.length > 0) {
			console.error(
				`app-config: the files differ outside the configured fields: ${unexpected.join(", ")}`,
			);
			return 1;
		}
		const configured = differingFields(left, right);
		console.log(
			`app-config: the files differ only in configured fields (${configured.length}: ${configured.join(", ") || "none"})`,
		);
		return 0;
	}
	if (!values.config) {
		console.error(usage);
		return 2;
	}
	const appRoot =
		values["app-root"] === undefined ? undefined : resolve(values["app-root"]);
	const counterRoot =
		values["counter-root"] === undefined
			? undefined
			: resolve(values["counter-root"]);
	const kind = MINI_APP_KINDS.find((name) => name === values.app);
	// a pack named by its file is read from beside the configuration file, then checked like an inline one
	const rows = parseMiniAppConfiguration(
		resolveCopyFiles(readJson(values.config), values.config),
	);
	if (values.list) {
		checkCopy(rows, appRoot, counterRoot, kind);
		for (const row of rows) console.log(`${row.brand_key} ${row.kind}`);
		return 0;
	}
	const brands = [...new Set(rows.map((row) => row.brand_key))];
	const brand = values.brand ?? (brands.length === 1 ? brands[0] : undefined);
	if (!brand || !kind || !values.out) {
		console.error(usage);
		return 2;
	}
	const row = selectMiniAppRow(rows, brand, kind);
	checkCopy([row], appRoot, counterRoot, kind);
	const out = resolve(values.out);
	mkdirSync(dirname(out), { recursive: true });
	writeFileSync(out, appConfigJson(buildAppConfig(row)));
	console.log(`app-config: wrote the ${kind} app-config.json of ${brand}`);
	return 0;
}

try {
	process.exitCode = run(process.argv.slice(2));
} catch (error) {
	if (error instanceof AppConfigError) {
		// one problem a line: a copy pack may have several, each naming its language and key
		for (const problem of error.problems) {
			console.error(`app-config: ${problem}`);
		}
		process.exitCode = 1;
	} else {
		throw error;
	}
}
