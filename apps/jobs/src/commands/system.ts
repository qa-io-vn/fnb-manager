import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Environment } from "../config/env-file.js";
import {
	type CommandContext,
	flag,
	type OptionValues,
	stringOption,
	UsageError,
} from "../context.js";
import { SYSTEM_ID } from "../shop/manifest.js";
import { type CommandSpec, HELP_OPTION } from "./spec.js";

// Per-system checks of a workflow's matrix leg (repo split step 6). They print
// brand keys (brand-1 …), secret NAMES and system ids only, never a value.

const APP_SECRET = /^ZALO_APP_SECRET_BRAND_([1-9][0-9]?)$/;
const HAS_APP_SECRET = /^HAS_ZALO_APP_SECRET_BRAND_([1-9][0-9]?)$/;

export interface ZaloAppRow {
	readonly brand_key: string;
	readonly secret_name: string;
	readonly status: string;
}

/**
 * The Zalo App secrets this leg can see, by NAME. A workflow passes
 * HAS_ZALO_APP_SECRET_BRAND_<n> = "true" or "false" (the expression
 * secrets.X != '', so no value reaches the step); a local run may set the
 * secret itself, and a set, non-empty secret counts as present.
 */
export function presentAppSecrets(env: Environment): Set<string> {
	const present = new Set<string>();
	for (const [name, value] of Object.entries(env)) {
		const has = HAS_APP_SECRET.exec(name);
		if (has !== null && value?.trim().toLowerCase() === "true") {
			present.add(`ZALO_APP_SECRET_BRAND_${has[1]}`);
		}
		if (APP_SECRET.test(name) && (value ?? "").trim() !== "") {
			present.add(name);
		}
	}
	return present;
}

export interface SecretProblem {
	/** missing: an active row's secret is absent; misplaced: a secret no row names; row: a malformed row. */
	readonly kind: "missing" | "misplaced" | "row";
	readonly secret: string;
	readonly message: string;
}

/**
 * Presence and absence: every active Zalo App row of this system needs its
 * secret, and a secret that no row of this system names belongs to another
 * system (test S12: brand-3's secret planted in p1 fails).
 */
export function systemSecretProblems(
	rows: readonly ZaloAppRow[],
	present: ReadonlySet<string>,
): SecretProblem[] {
	const problems: SecretProblem[] = [];
	const named = new Set(rows.map((row) => row.secret_name));
	for (const row of rows) {
		if (!APP_SECRET.test(row.secret_name)) {
			problems.push({
				kind: "row",
				secret: "(row)",
				message: `${row.brand_key}: its Zalo App row names a secret that is not ZALO_APP_SECRET_BRAND_<n>`,
			});
			continue;
		}
		if (row.status === "active" && !present.has(row.secret_name)) {
			problems.push({
				kind: "missing",
				secret: row.secret_name,
				message: `${row.brand_key}: the Zalo App is active in this system's rows, but ${row.secret_name} is missing from the leg's environment`,
			});
		}
	}
	for (const secret of [...present].sort()) {
		if (!named.has(secret)) {
			problems.push({
				kind: "misplaced",
				secret,
				message: `${secret} is set, but no Zalo App row of this system names it: it belongs to another system's environment`,
			});
		}
	}
	return problems;
}

async function zaloAppRows(context: CommandContext): Promise<ZaloAppRow[]> {
	const { sql } = context.services.db();
	return sql<ZaloAppRow[]>`
		select b.brand_key, za.secret_name, za.status::text as status
		from public.zalo_apps za
		join public.brands b on b.id = za.brand_id
		order by b.brand_key
	`;
}

async function checkSecrets(
	context: CommandContext,
	values: OptionValues,
): Promise<number> {
	const system = systemOption(values);
	const rows = await zaloAppRows(context);
	const present = presentAppSecrets(context.env);
	const requirePresent = values["require-present"] === true;
	const all = systemSecretProblems(rows, present);
	// A missing secret fails only with --require-present: a leg that reads no Zalo App secret (deploy-mini-apps)
	// or reports a missing one itself (zalo-tokens' refresh) must not turn red for it. A misplaced secret always fails.
	const problems = all.filter(
		(problem) => requirePresent || problem.kind !== "missing",
	);
	const warnings = all.filter((problem) => !problems.includes(problem));
	const label = system === null ? "this system" : `system ${system}`;
	context.output.line(
		`${label}: ${rows.length} Zalo App row(s) (${rows.map((row) => `${row.brand_key} ${row.status}`).join(", ") || "none"}); ${present.size} Zalo App secret(s) in the environment`,
	);
	for (const problem of warnings) {
		context.output.line(`warning: ${problem.message}`);
	}
	for (const problem of problems) context.output.error(problem.message);
	if (problems.length === 0) {
		context.output.line(
			warnings.length === 0
				? `${label}: every Zalo App secret is where it belongs`
				: `${label}: no Zalo App secret is out of place`,
		);
		return 0;
	}
	return 1;
}

function systemOption(values: OptionValues): string | null {
	const system = stringOption(values, "system");
	if (system === undefined) return null;
	if (!SYSTEM_ID.test(system)) {
		throw new UsageError("--system must be a system id such as p1");
	}
	return system;
}

export interface Capabilities {
	readonly schemaVersion: string | null;
	readonly systemId: string | null;
	readonly features: readonly string[];
}

export function parseCapabilities(value: unknown): Capabilities {
	const record =
		typeof value === "object" && value !== null
			? (value as Record<string, unknown>)
			: {};
	const system =
		typeof record.system === "object" && record.system !== null
			? (record.system as Record<string, unknown>)
			: {};
	return {
		schemaVersion:
			typeof record.schema_version === "string" ? record.schema_version : null,
		systemId: typeof system.id === "string" ? system.id : null,
		features: Array.isArray(record.features)
			? record.features.filter(
					(feature): feature is string => typeof feature === "string",
				)
			: [],
	};
}

/** The newest migration version of the checkout: what the code expects. */
export function newestMigration(rootDir: string): string | null {
	let names: string[];
	try {
		names = readdirSync(join(rootDir, "supabase", "migrations"));
	} catch {
		return null;
	}
	const versions = names
		.map((name) => /^(\d{14})_.+\.sql$/.exec(name)?.[1])
		.filter((version): version is string => version !== undefined)
		.sort();
	return versions.at(-1) ?? null;
}

export async function readCapabilities(
	context: CommandContext,
): Promise<Capabilities | null> {
	const { sql } = context.services.db();
	const [found] = await sql<{ present: boolean }[]>`
		select to_regprocedure('public.app_capabilities()') is not null as present
	`;
	if (found?.present !== true) return null;
	const [row] = await sql<{ capabilities: unknown }[]>`
		select public.app_capabilities() as capabilities
	`;
	return parseCapabilities(row?.capabilities);
}

export interface SkewVerdict {
	readonly lines: string[];
	readonly failed: boolean;
}

/**
 * The skew check of one leg: the system answers its schema version and id. A
 * different id always fails (the leg's environment points at another system);
 * a lag behind the code, a missing id or a missing app_capabilities() is a
 * warning, and fails only with strict (after a migrate, where none may remain).
 * With requireId (the backup leg) a database that cannot say which system it
 * is fails too: a dump of an unnamed database would be stored under this
 * leg's name whichever database the connection string reaches.
 */
export function skewVerdict(
	capabilities: Capabilities | null,
	expected: {
		system: string | null;
		version: string | null;
		strict: boolean;
		requireId?: boolean;
	},
): SkewVerdict {
	const lines: string[] = [];
	let failed = false;
	let soft = false;
	const requireId = expected.requireId === true;
	if (capabilities === null) {
		lines.push(
			requireId
				? "error: this database has no app_capabilities(), so it cannot say which system it is: apply the migrations, then fnb system identify --system <id>"
				: "warning: this system has no app_capabilities() yet (it predates the migration that adds it)",
		);
		return { lines, failed: expected.strict || requireId };
	}
	const id = capabilities.systemId;
	if (expected.system !== null && id !== null && id !== expected.system) {
		lines.push(
			`error: the database answers system ${id}, but this leg is system ${expected.system}: its environment points at another system`,
		);
		failed = true;
	}
	if (id === null) {
		lines.push(
			requireId
				? "error: the system has no id, and this leg needs one (fnb system identify --system <id> sets it once)"
				: "warning: the system has no id yet (fnb system identify --system <id> sets it once)",
		);
		if (requireId) failed = true;
		else soft = true;
	}
	const version = capabilities.schemaVersion;
	if (expected.version !== null && version !== expected.version) {
		lines.push(
			`warning: schema ${version ?? "unknown"}, the code expects ${expected.version}: the system lags behind main (migrate it)`,
		);
		soft = true;
	}
	lines.unshift(
		`system ${id ?? "(no id)"}: schema ${version ?? "unknown"}, ${capabilities.features.length} feature(s)`,
	);
	return { lines, failed: failed || (expected.strict && soft) };
}

async function capabilitiesCommand(
	context: CommandContext,
	values: OptionValues,
): Promise<number> {
	const system = systemOption(values);
	const expectVersion =
		stringOption(values, "expect") ?? newestMigration(context.rootDir);
	if (expectVersion !== null && !/^\d{14}$/.test(expectVersion)) {
		throw new UsageError("--expect must be a migration version (14 digits)");
	}
	const verdict = skewVerdict(await readCapabilities(context), {
		system,
		version: expectVersion,
		strict: flag(values, "strict"),
		requireId: flag(values, "require-id"),
	});
	for (const line of verdict.lines) {
		if (line.startsWith("error:")) context.output.error(line);
		else context.output.line(line);
	}
	return verdict.failed ? 1 : 0;
}

/**
 * Writes the system id once (app.set_system_id): the same id again changes
 * nothing, another id is refused by the database (exit 1).
 */
async function identify(
	context: CommandContext,
	values: OptionValues,
): Promise<number> {
	const system = systemOption(values);
	if (system === null) throw new UsageError("--system is required");
	const before = await readCapabilities(context);
	if (before === null) {
		context.output.error(
			"this database has no app_capabilities() yet: apply the migrations first",
		);
		return 1;
	}
	if (before.systemId !== null && before.systemId !== system) {
		context.output.error(
			`this database is system ${before.systemId} and cannot become ${system}: its environment points at another system`,
		);
		return 1;
	}
	const { sql } = context.services.db();
	await sql`select app.set_system_id(${system})`;
	context.output.line(
		before.systemId === system
			? `system ${system}: already identified, nothing changed`
			: `system ${system}: identified (written once, never changed)`,
	);
	return 0;
}

export const systemIdentifyCommand: CommandSpec = {
	path: ["system", "identify"],
	summary:
		"Write this database's system id once (p1, p2 …), so a leg or fnb shop up can tell which system it reaches",
	usage: "fnb system identify --system <id>",
	options: { ...HELP_OPTION, system: { type: "string" } },
	details: [
		"Needs DATABASE_URL (or SUPABASE_DB_URL) of the system, after the migrations. The migrate leg runs it with its own id.",
		"The id is written once: the same id again changes nothing; another id is refused (exit 1), since it means the environment points at another system.",
	],
	run: identify,
};

export const systemCheckSecretsCommand: CommandSpec = {
	path: ["system", "check-secrets"],
	summary:
		"Check that this system's environment holds the Zalo App secrets of its own brands, and no other",
	usage: "fnb system check-secrets [--system <id>] [--require-present]",
	options: {
		...HELP_OPTION,
		system: { type: "string" },
		"require-present": { type: "boolean" },
	},
	details: [
		"Needs DATABASE_URL (or SUPABASE_DB_URL) of the system. Reads the Zalo App rows (brand key, secret name, status) and the secrets the leg can see: HAS_ZALO_APP_SECRET_BRAND_<n>=true|false (a workflow passes secrets.X != '', so no value reaches the step) or, locally, ZALO_APP_SECRET_BRAND_<n> itself.",
		"Fails (exit 1) when a secret is set that no row of this system names (it belongs to another system: brand-3's secret in p1 fails). An active row whose secret is missing is a warning, and fails only with --require-present. Prints brand keys and secret names, never a value.",
	],
	run: checkSecrets,
};

export const systemCapabilitiesCommand: CommandSpec = {
	path: ["system", "capabilities"],
	summary:
		"Read the system's app_capabilities(): its id and schema version, against the leg and the code",
	usage:
		"fnb system capabilities [--system <id>] [--expect <version>] [--strict] [--require-id]",
	options: {
		...HELP_OPTION,
		system: { type: "string" },
		expect: { type: "string" },
		strict: { type: "boolean" },
		"require-id": { type: "boolean" },
	},
	details: [
		"Needs DATABASE_URL (or SUPABASE_DB_URL). --expect defaults to the newest migration of the checkout.",
		"A system id other than --system fails (exit 1): the leg's environment points at another system. A schema behind the code, a system without an id or without app_capabilities() is a warning, and fails only with --strict (the migrate leg, after applying).",
		"--require-id (the backup leg) also fails on a database without an id or without app_capabilities(): a dump must come from a database that names itself. A schema behind the code stays a warning.",
	],
	run: capabilitiesCommand,
};

export const systemCommands: readonly CommandSpec[] = [
	systemIdentifyCommand,
	systemCheckSecretsCommand,
	systemCapabilitiesCommand,
];
