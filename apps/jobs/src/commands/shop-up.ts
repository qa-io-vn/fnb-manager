import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findTenant } from "../admin/tenants.js";
import {
	type CommandContext,
	flag,
	type OptionValues,
	stringList,
	stringOption,
	UsageError,
} from "../context.js";
import { problemLines, type ShopManifest } from "../shop/manifest.js";
import { loadSystems } from "../shop/systems.js";
import { checkShopFolder, shopFolder } from "./shop.js";
import { type CommandSpec, HELP_OPTION } from "./spec.js";
import {
	type Capabilities,
	newestMigration,
	readCapabilities,
} from "./system.js";
import { configSet } from "./zalo.js";

// fnb shop up (repo split step 7): brings one shop up on its system, a dry run
// unless --apply. Every step is idempotent. Before any step that reaches the
// database it reads the database's system id (app_capabilities()) and refuses
// when it is not the shop's system: a wrong .env cannot write into another
// system. Output names brand keys, system ids, file names and secret NAMES only.

export const SHOP_UP_STEPS = [
	"check",
	"migrations",
	"functions",
	"rows",
	"zalo",
	"mini-apps",
	"builds",
	"web-systems",
] as const;
export type ShopUpStep = (typeof SHOP_UP_STEPS)[number];

/** The steps that read or write the connected database. */
const DATABASE_STEPS: readonly ShopUpStep[] = ["migrations", "rows", "zalo"];

export function selectedSteps(only: readonly string[]): ShopUpStep[] {
	const names = only.flatMap((value) =>
		value
			.split(",")
			.map((name) => name.trim())
			.filter((name) => name !== ""),
	);
	if (names.length === 0) return [...SHOP_UP_STEPS];
	for (const name of names) {
		if (!(SHOP_UP_STEPS as readonly string[]).includes(name)) {
			throw new UsageError(
				`--only takes ${SHOP_UP_STEPS.join(", ")} (comma-separated or repeated)`,
			);
		}
	}
	// check always runs: every other step trusts the manifest it reads
	return SHOP_UP_STEPS.filter(
		(step) => step === "check" || names.includes(step),
	);
}

export interface GuardVerdict {
	readonly ok: boolean;
	readonly line: string;
}

/**
 * The system-identity guard: the connected database must answer the shop's
 * system id. A database without app_capabilities() or without an id is refused
 * too, since nothing proves which system it is.
 */
export function identityGuard(
	capabilities: Capabilities | null,
	shopSystem: string,
): GuardVerdict {
	if (capabilities === null) {
		return {
			ok: false,
			line: "the connected database has no app_capabilities(): migrate it before fnb shop up",
		};
	}
	if (capabilities.systemId === null) {
		return {
			ok: false,
			line: `the connected database has no system id: run fnb system identify --system ${shopSystem} against the right system first`,
		};
	}
	if (capabilities.systemId !== shopSystem) {
		return {
			ok: false,
			line: `the connected database is system ${capabilities.systemId}, but this shop lives on ${shopSystem}: check DATABASE_URL (or SUPABASE_DB_URL); nothing was changed`,
		};
	}
	return {
		ok: true,
		line: `the connected database is system ${shopSystem}, the shop's system`,
	};
}

function hasDatabase(context: CommandContext): boolean {
	return Boolean(context.env.DATABASE_URL || context.env.SUPABASE_DB_URL);
}

function zaloBrand(path: string): string | null {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
		if (typeof parsed === "object" && parsed !== null) {
			const brand = (parsed as Record<string, unknown>).brand;
			return typeof brand === "string" ? brand : null;
		}
	} catch {
		// a file that is missing or not JSON answers no brand
	}
	return null;
}

interface StepContext {
	readonly context: CommandContext;
	readonly folder: string;
	readonly shop: ShopManifest;
	readonly apply: boolean;
	readonly capabilities: Capabilities | null;
}

type StepResult = "done" | "planned" | "skipped" | "failed";

async function runStep(step: ShopUpStep, s: StepContext): Promise<StepResult> {
	const { context, shop, apply } = s;
	const say = (text: string) => context.output.line(`  ${step}: ${text}`);
	switch (step) {
		case "check":
			return "done";
		case "migrations": {
			if (!shop.systemHost) {
				say(
					`skipped: the shop is a guest on ${shop.system}; its host shop migrates the system`,
				);
				return "skipped";
			}
			const expected = newestMigration(context.rootDir);
			const version = s.capabilities?.schemaVersion ?? null;
			if (version !== null && version === expected) {
				say(`system ${shop.system} is at the code's schema ${version}`);
				return "done";
			}
			say(
				`system ${shop.system} is at schema ${version ?? "unknown"}, the code expects ${expected ?? "unknown"}: run the Migrate database workflow with system ${shop.system}`,
			);
			return apply ? "failed" : "planned";
		}
		case "functions": {
			const names = functionSecretNames(s.folder);
			say(
				`run the Deploy Edge Functions workflow with system ${shop.system}; the functions read ${names.length === 0 ? "no secret of this shop" : names.join(", ")} (set with supabase secrets set, values never here)`,
			);
			return "planned";
		}
		case "rows": {
			if (shop.tenantSlug === null) {
				say("skipped: the shop has no tenantSlug yet");
				return apply ? "failed" : "skipped";
			}
			const { sql } = context.services.db();
			const tenant = await findTenant(sql, shop.tenantSlug);
			if (tenant) {
				say(`the tenant of ${shop.brandKey} exists on ${shop.system}`);
				return "done";
			}
			say(
				`no tenant yet: create it with fnb tenant create --slug <tenantSlug> --name <name> (and its stores with fnb onboard), then run fnb shop up again`,
			);
			return apply ? "failed" : "planned";
		}
		case "zalo": {
			if (shop.zalo.config === null) {
				say("skipped: the shop names no Zalo config file");
				return "skipped";
			}
			const file = join(s.folder, "zalo", shop.zalo.config);
			const brand = zaloBrand(file);
			if (brand !== shop.brandKey) {
				say(
					`zalo/${shop.zalo.config} ${brand === null ? "is missing or holds no brand" : `is for ${brand}, not ${shop.brandKey}`}`,
				);
				return "failed";
			}
			if (!apply) {
				say(
					`would set the ${shop.brandKey} Zalo rows from zalo/${shop.zalo.config} (fnb zalo config set)`,
				);
				return "planned";
			}
			if (shop.tenantSlug === null) return "failed";
			const code = await configSet(context, {
				tenant: shop.tenantSlug,
				file,
			});
			return code === 0 ? "done" : "failed";
		}
		case "mini-apps": {
			say(
				shop.zalo.config === null
					? "skipped: no Zalo config"
					: `build with MINI_APP_CONFIG from pnpm --filter @fnb/zalo-mini app-config on ${shop.system}; the deploy-mini-apps workflow deploys it`,
			);
			return shop.zalo.config === null ? "skipped" : "planned";
		}
		case "builds": {
			const parts = [
				shop.origins.counter === null
					? null
					: "the counter (COUNTER_APP_CONFIG)",
				shop.origins.order === null ? null : "the order web",
			].filter((part): part is string => part !== null);
			say(
				parts.length === 0
					? "skipped: the shop has no counter or order address yet"
					: `build ${parts.join(" and ")} from main and publish them at the shop's addresses`,
			);
			return parts.length === 0 ? "skipped" : "planned";
		}
		case "web-systems": {
			say(
				`the manager page's WEB_SYSTEMS_JSON needs an entry for system ${shop.system} (its SUPABASE_URL and publishable key, set by the owner as a repository variable), and that system's Auth needs the manager page's address: the Site URL with ?system=${shop.system}, an empty redirect list and the two password options (docs/go-live.md, sections 5b and 5c)`,
			);
			return "planned";
		}
	}
}

function functionSecretNames(folder: string): string[] {
	try {
		const parsed = JSON.parse(
			readFileSync(join(folder, "secrets.names.json"), "utf8"),
		) as { secrets?: { name?: unknown; store?: unknown }[] };
		return (parsed.secrets ?? [])
			.filter((secret) => secret.store === "supabase-functions")
			.map((secret) => String(secret.name));
	} catch {
		return [];
	}
}

async function shopUp(
	context: CommandContext,
	values: OptionValues,
): Promise<number> {
	const path = stringOption(values, "shop");
	if (path === undefined) throw new UsageError("--shop is required");
	const apply = flag(values, "apply");
	const steps = selectedSteps(stringList(values, "only"));
	const folder = shopFolder(context, path);
	const systems = loadSystems(context.rootDir).systems.map(
		(system) => system.id,
	);
	const checked = checkShopFolder(folder, "shop", systems);
	if (checked.manifest === null || checked.problems.length > 0) {
		context.output.error(
			`the shop folder has ${checked.problems.length} problem(s); fnb shop up stops before any step`,
		);
		for (const line of problemLines(checked.problems)) {
			context.output.error(`  ${line}`);
		}
		return 1;
	}
	const shop = checked.manifest;
	context.output.line(
		`${shop.brandKey} on system ${shop.system} (${shop.status}): ${apply ? "applying" : "dry run, nothing is changed (pass --apply)"}`,
	);
	if (apply && shop.status !== "active") {
		context.output.error(
			`${shop.brandKey} is ${shop.status}: set status active (and add ${shop.system} to config/systems.json) before --apply`,
		);
		return 1;
	}

	let capabilities: Capabilities | null = null;
	const needsDatabase = steps.some((step) => DATABASE_STEPS.includes(step));
	if (needsDatabase && (apply || hasDatabase(context))) {
		capabilities = await readCapabilities(context);
		const guard = identityGuard(capabilities, shop.system);
		if (!guard.ok) {
			context.output.error(`refused: ${guard.line}`);
			return 1;
		}
		context.output.line(guard.line);
	}
	const skipped = new Set<ShopUpStep>();
	if (needsDatabase && capabilities === null) {
		for (const step of DATABASE_STEPS) skipped.add(step);
		context.output.line(
			"no database configured: the database steps are listed only (--apply needs DATABASE_URL and checks the system id first)",
		);
	}

	let failed = false;
	for (const step of steps) {
		if (skipped.has(step)) {
			context.output.line(`  ${step}: needs the database`);
			continue;
		}
		const result = await runStep(step, {
			context,
			folder,
			shop,
			apply,
			capabilities,
		});
		if (result === "failed") {
			failed = true;
			if (apply) {
				context.output.error(`stopped at ${step}; the steps before it hold`);
				return 1;
			}
		}
	}
	return failed ? 1 : 0;
}

export const shopUpCommand: CommandSpec = {
	path: ["shop", "up"],
	summary:
		"Bring one shop up on its system, step by step (a dry run unless --apply), behind the system-identity guard",
	usage: `fnb shop up --shop <folder> [--apply] [--only ${SHOP_UP_STEPS.join("|")}[,…]]`,
	options: {
		...HELP_OPTION,
		shop: { type: "string" },
		apply: { type: "boolean" },
		only: { type: "string", multiple: true },
	},
	details: [
		`Steps, each idempotent: ${SHOP_UP_STEPS.join(", ")}. The check always runs. Migrations, functions, Mini App and counter builds run through their workflows on the shop's system: the command names them and checks what it can (the schema version, the tenant row); it applies the Zalo rows itself (fnb zalo config set with the shop's zalo/ file).`,
		"Before a database step it reads the connected database's system id (app_capabilities()) and refuses (exit 1, nothing changed) when it is not the shop's system, or when the database has none: a wrong DATABASE_URL cannot write into another system.",
		"--apply needs the shop active and stops at the first step that fails. A dry run without a database lists the steps only.",
	],
	run: shopUp,
};
