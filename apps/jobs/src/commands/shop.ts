import { readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import {
	type CommandContext,
	type OptionValues,
	stringList,
	UsageError,
} from "../context.js";
import {
	assertPrivateOutput,
	insideRepository,
	PathRefusedError,
	realPathOf,
	resolveUserPath,
} from "../datapack/files.js";
import {
	checkShopFiles,
	crossShopProblems,
	problemLines,
	SECRET_NAMES_FILE,
	SHOP_FILE,
	type ShopManifest,
	type ShopProblem,
} from "../shop/manifest.js";
import { loadSystems } from "../shop/systems.js";
import { type CommandSpec, HELP_OPTION } from "./spec.js";

/** The synthetic shop fixtures, the one tracked place a shop may be read from. */
export const SHOP_FIXTURES = ["apps", "jobs", "test", "fixtures", "shops"];

/**
 * Resolves a --shop folder. A shop folder holds private data, so it is read
 * only from outside the repository or from below docs/private/ where git
 * ignores it (docs/private/shops/<brand-key> links to the owner's shop
 * repository); the synthetic fixtures are the one tracked exception.
 */
export function shopFolder(context: CommandContext, path: string): string {
	const target = resolveUserPath(path, context.env);
	const fixtures = realPathOf(join(context.rootDir, ...SHOP_FIXTURES));
	const inside = insideRepository(realPathOf(target), fixtures);
	if (inside !== null && inside !== "" && !inside.split(sep).includes("..")) {
		return realPathOf(target);
	}
	try {
		return assertPrivateOutput(target, context.rootDir);
	} catch (error) {
		if (error instanceof PathRefusedError) {
			throw new UsageError(
				"--shop must be a folder outside the repository or below docs/private/",
			);
		}
		throw error;
	}
}

function readText(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}

export interface CheckedShop {
	readonly label: string;
	readonly folder: string;
	readonly manifest: ShopManifest | null;
	readonly problems: ShopProblem[];
}

export function checkShopFolder(
	folder: string,
	label: string,
	deployedSystems: readonly string[],
): CheckedShop {
	const shopText = readText(join(folder, SHOP_FILE));
	const secretsText = readText(join(folder, SECRET_NAMES_FILE));
	const missing: ShopProblem[] = [];
	if (shopText === null) {
		missing.push({ file: SHOP_FILE, field: "(file)", message: "is missing" });
	}
	if (secretsText === null) {
		missing.push({
			file: SECRET_NAMES_FILE,
			field: "(file)",
			message: "is missing",
		});
	}
	if (shopText === null || secretsText === null) {
		return { label, folder, manifest: null, problems: missing };
	}
	const result = checkShopFiles(shopText, secretsText, { deployedSystems });
	return {
		label,
		folder,
		manifest: result.manifest,
		problems: result.problems,
	};
}

function shopLabel(
	context: CommandContext,
	folder: string,
	index: number,
): string {
	if (context.output.ci) return `shop ${index + 1}`;
	const inside = relative(resolve(context.rootDir), folder);
	return inside.startsWith("..") ? folder : inside.split(sep).join("/");
}

async function shopCheck(
	context: CommandContext,
	values: OptionValues,
): Promise<number> {
	const paths = stringList(values, "shop");
	if (paths.length === 0) throw new UsageError("--shop is required");
	const systems = loadSystems(context.rootDir).systems.map(
		(system) => system.id,
	);
	const checked = paths.map((path, index) => {
		const folder = shopFolder(context, path);
		return checkShopFolder(folder, shopLabel(context, folder, index), systems);
	});
	const cross = crossShopProblems(
		checked.flatMap((shop) =>
			shop.manifest === null
				? []
				: [{ label: shop.label, manifest: shop.manifest }],
		),
	);
	let failed = cross.length > 0;
	for (const shop of checked) {
		if (shop.problems.length === 0) {
			const manifest = shop.manifest as ShopManifest;
			context.output.line(
				`${shop.label}: ok (${manifest.brandKey}, system ${manifest.system}, ${manifest.status})`,
			);
			continue;
		}
		failed = true;
		context.output.line(`${shop.label}: ${shop.problems.length} problem(s)`);
		for (const line of problemLines(shop.problems)) {
			context.output.line(`  ${line}`);
		}
	}
	for (const line of problemLines(cross)) context.output.line(line);
	return failed ? 1 : 0;
}

export const shopCheckCommand: CommandSpec = {
	path: ["shop", "check"],
	summary:
		"Check shop folders: shop.json and secrets.names.json (names only, never values)",
	usage: "fnb shop check --shop <folder> [--shop <folder> …]",
	options: {
		...HELP_OPTION,
		shop: { type: "string", multiple: true },
	},
	details: [
		"Each folder holds shop.json (brandKey, tenantSlug, system, systemHost, codeRef, status, modes, pos, origins, zalo) and secrets.names.json ({secrets: [{name, store, note?}]}).",
		"Refused: an unknown field, a system id that is not p<n>, an active shop on a system missing from config/systems.json, an active shop without a mode, a mode twice, one address twice, a secret stored in another system's environment, a name listed twice, and any value shaped like a secret, URL, email, phone or id in the names file.",
		"With several --shop folders, one brand key or one counter, order or website address in two shops is refused too (the manager page is shared).",
		"Messages name the file and the field, never the value. A folder is read only outside the repository, below docs/private/ where git ignores it, or from the synthetic fixtures. Exit 0 when every shop passes, 1 when one has a problem, 2 on a usage error.",
	],
	run: shopCheck,
};

export const shopCommands: readonly CommandSpec[] = [shopCheckCommand];
