#!/usr/bin/env node
// One brand's ordering site (design proposal 2.3: one build per brand, served at its own origin). Reads the brand's
// customer app config (written by `fnb zalo app-config --brand <key> --app customer`), adds the brand's webOrdering
// (modes, entry, stores) from a file of its own when given, and builds into dist/<brand>/ with that brand's name, theme
// and copy pack. The project's address and publishable key come from the environment (VITE_SUPABASE_URL,
// VITE_SUPABASE_PUBLISHABLE_KEY), never from a file here; the build is then scanned for anything that looks secret.
//
// --kit names the brand's private design kit (its theme.json, logo/, illustration/ and fonts/; vite/brand-kit.ts): its
// palette and shape over the app config's, its mark, its dish drawings and its fonts, copied into the build.
//
//   node scripts/build-brand.mjs --brand brand-1 --config <app-config.json> [--web-ordering <file.json>] [--kit <dir>]
//     [--out <dir>]

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BRAND_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SECRET_PATTERNS = [
	/sb_secret_/,
	/service_role/,
	/SUPABASE_SECRET/,
	/-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

export function parseArguments(argv) {
	const options = {};
	for (let index = 0; index < argv.length; index += 1) {
		const name = argv[index];
		const value = argv[index + 1];
		if (
			!["--brand", "--config", "--web-ordering", "--kit", "--out"].includes(
				name,
			)
		)
			throw new Error(`unknown argument ${name}`);
		if (value === undefined || value.startsWith("--"))
			throw new Error(`${name} needs a value`);
		options[name.slice(2)] = value;
		index += 1;
	}
	if (options.brand === undefined || !BRAND_PATTERN.test(options.brand))
		throw new Error(
			"--brand must be a brand key (lower-case letters, digits and dashes)",
		);
	if (options.config === undefined)
		throw new Error("--config names the brand's customer app-config.json");
	if (options.kit !== undefined && !existsSync(resolve(options.kit)))
		throw new Error(
			`--kit names ${resolve(options.kit)}, which does not exist`,
		);
	return options;
}

/** The project's address: https only (a loopback http address for a local stack). */
export function checkProject(env) {
	const url = (env.VITE_SUPABASE_URL ?? "").trim();
	const key = (env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "").trim();
	if (url === "" || key === "")
		throw new Error(
			"VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY are needed",
		);
	const parsed = new URL(url);
	const loopback =
		parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
	if (
		parsed.protocol !== "https:" &&
		!(parsed.protocol === "http:" && loopback)
	)
		throw new Error("VITE_SUPABASE_URL must be https");
	if (/^sb_secret_|service_role/.test(key))
		throw new Error("the publishable key looks like a secret key");
}

/** Files of the build holding something that looks secret. */
export function secretsIn(directory) {
	const found = [];
	for (const name of readdirSync(directory)) {
		const path = join(directory, name);
		if (statSync(path).isDirectory()) found.push(...secretsIn(path));
		else if (/\.(js|html|css|json)$/.test(name)) {
			const text = readFileSync(path, "utf8");
			if (SECRET_PATTERNS.some((pattern) => pattern.test(text)))
				found.push(path);
		}
	}
	return found;
}

/** The app's own vite command line script (what `npx vite` runs), found from the app's dependencies. */
export function viteBin() {
	const require = createRequire(join(appRoot, "package.json"));
	const manifest = require.resolve("vite/package.json");
	const { bin } = JSON.parse(readFileSync(manifest, "utf8"));
	return join(dirname(manifest), typeof bin === "string" ? bin : bin.vite);
}

/**
 * `vite build --outDir <out> --emptyOutDir`, run by this node itself with no shell between: an output path with spaces
 * (or any character a shell would read) reaches vite as one argument on every platform.
 */
export function viteBuild(out, env, bin = viteBin()) {
	return spawnSync(
		process.execPath,
		[bin, "build", "--outDir", out, "--emptyOutDir"],
		{ cwd: appRoot, stdio: "inherit", env },
	);
}

function main() {
	const options = parseArguments(process.argv.slice(2));
	checkProject(process.env);
	const configPath = resolve(options.config);
	if (!existsSync(configPath)) throw new Error(`${configPath} does not exist`);
	const config = JSON.parse(readFileSync(configPath, "utf8"));
	if (options["web-ordering"] !== undefined)
		config.webOrdering = JSON.parse(
			readFileSync(resolve(options["web-ordering"]), "utf8"),
		);
	const cache = join(appRoot, "node_modules", ".cache", "order-web");
	mkdirSync(cache, { recursive: true });
	const merged = join(cache, `${options.brand}.json`);
	writeFileSync(merged, JSON.stringify(config, null, "\t"));
	const out = resolve(options.out ?? join(appRoot, "dist", options.brand));
	const result = viteBuild(out, {
		...process.env,
		ORDER_WEB_APP_CONFIG: merged,
		VITE_BRAND_KEY: options.brand,
		ORDER_WEB_NEUTRAL_BRAND: "",
		ORDER_WEB_KIT: options.kit === undefined ? "" : resolve(options.kit),
		ORDER_WEB_WEB_ORDERING: "",
	});
	if (result.status !== 0) process.exit(result.status ?? 1);
	const leaks = secretsIn(out);
	if (leaks.length > 0) {
		console.error(
			`the build holds something that looks secret:\n${leaks.join("\n")}`,
		);
		process.exit(1);
	}
	console.log(`built ${options.brand} into ${out}`);
}

if (
	process.argv[1] !== undefined &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	try {
		main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	}
}
