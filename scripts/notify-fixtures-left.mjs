#!/usr/bin/env node
// No notification fixture is left on the stack (#53, #67): after the notification suites, no tenant whose slug starts
// with notify-it- and no bot poll-state row of a synthetic secret (a name ending in _IT) may remain. The same query as
// ci.yml's database job, run by the Regression pack (step notify-fixtures-left) and so by the release check.
//
//   DATABASE_URL=<local postgres URL> node scripts/notify-fixtures-left.mjs
//
// Read-only: one select. It prints the two counts and never a tenant, a name or the address; it refuses a database URL
// that is not a loopback address. Exit 0 when both counts are 0, 1 when anything is left, 2 on a usage error.

import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const LEFTOVER_QUERY =
	"select (select count(*) from public.tenants where slug like 'notify-it-%')::int as tenants, (select count(*) from app.bot_poll_state where right(secret_name, 3) = '_IT')::int as poll_rows";

/** The database URL from the environment, refused unless it names a loopback host. */
export function databaseUrlFrom(environment) {
	const url = environment.DATABASE_URL?.trim() ?? "";
	if (url === "") throw new Error("set DATABASE_URL to the local stack");
	let host;
	try {
		host = new URL(url).hostname;
	} catch {
		throw new Error("DATABASE_URL is not a URL");
	}
	if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) {
		throw new Error("DATABASE_URL does not name a loopback host");
	}
	return url;
}

/** The verdict on the counts: ok only when nothing is left; the line names the counts only. */
export function verdict(row) {
	const tenants = Number(row?.tenants ?? Number.NaN);
	const pollRows = Number(row?.poll_rows ?? Number.NaN);
	const ok = tenants === 0 && pollRows === 0;
	return {
		ok,
		line: `notify-it- tenants and _IT poll rows left: ${tenants}:${pollRows}${ok ? "" : " (expected 0:0)"}`,
	};
}

async function main() {
	let url;
	try {
		url = databaseUrlFrom(process.env);
	} catch (error) {
		console.error(error.message);
		return 2;
	}
	const entry = createRequire(
		new URL("../packages/sync/package.json", import.meta.url),
	).resolve("postgres");
	const { default: postgres } = await import(pathToFileURL(entry).href);
	const sql = postgres(url, { max: 1, onnotice: () => undefined });
	try {
		const [row] = await sql.unsafe(LEFTOVER_QUERY);
		const result = verdict(row);
		console.log(result.line);
		return result.ok ? 0 : 1;
	} finally {
		await sql.end({ timeout: 5 });
	}
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
	main().then(
		(code) => {
			process.exitCode = code;
		},
		(error) => {
			console.error(error instanceof Error ? error.message : String(error));
			process.exitCode = 2;
		},
	);
}
