import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The names the apps show, checked against the private list of retired names, which must never be shown (the owner's
// rule: the brand's earlier names and old store names). It is not the forbidden-terms list: that one keeps every real
// name out of the tracked files, the brand's current name too, which the apps must show. This check keeps the retired
// names out of the data the apps show, which no file scan sees: a brand row inserted once with
// the brand's first name and never renamed is shown in the web's tenant picker, Cảnh báo's link notice, the counter's
// top bar and the Zalo apps (the third review of 2026-12-01, #3), and the stored texts the apps show (SHOWN_TEXT_SOURCES,
// #350): menus, offers, announcements, the Mini Apps' and the OA's texts. It reads, in a read-only transaction, every tenant's
// name (the web's fallback when no brand can be read), every brand's display name and every store's shown name
// (app.store_name: the owner's display name, else the iPOS name), and reports each that holds a line of
// docs/private/retired-names.txt (lines starting with # are notes) as a whole word, ignoring case after NFC, the rule of
// check-public-safe.mjs. A finding names the row by its kind, its tenant's slug and its brand key or store code, never
// the name or the retired name.

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const clientAnchor = join(repoRoot, "packages", "sync", "package.json");
const supabaseConfigPath = join(repoRoot, "supabase", "config.toml");
const statementTimeoutMs = 15000;
const localHosts = new Set([
	"localhost",
	"127.0.0.1",
	"::1",
	"[::1]",
	"host.docker.internal",
	"db",
	"db.supabase.internal",
]);
const plaintextSslModes = new Set(["disable", "false", "allow", "prefer"]);

const usage = `Usage: node scripts/check-shown-names.mjs

Reads every tenant's name, every brand's display name and every store's shown
name (app.store_name) in a read-only transaction and reports each that holds a
line of docs/private/retired-names.txt, the names that must never be shown again
(whole word, ignoring case after NFC; lines starting with # are notes). A
finding names the row by kind, tenant slug and brand key or store code, never
the name. Without the private list there is nothing to check.

  DATABASE_URL set      read through the postgres client of the workspace; a
                        host that is not local gets TLS, and a URL that allows
                        plaintext (disable, allow, prefer) is refused
  DATABASE_URL not set  docker exec psql in the database container of the
                        local Supabase stack

Run it from the repository root. Pass the database URL in DATABASE_URL, never
as an argument.

Exit codes: 0 no name shows a retired name, 1 a name shows one, 2 usage or
connection error.`;

/**
 * The stored texts the apps show beyond the names (#350): menus, offers, announcements, the Mini Apps' and the OA's
 * texts, legal pages and the receipt's seller. Each is [kind, table, columns]; the row's key is its id.
 */
export const SHOWN_TEXT_SOURCES = [
	[
		"menu_category",
		"menu_categories",
		[
			"name",
			"name_en",
			"subtitle_vi",
			"subtitle_en",
			"tagline_vi",
			"tagline_en",
		],
	],
	[
		"menu_item",
		"menu_items",
		["name", "name_en", "description", "description_en"],
	],
	["menu_size", "menu_item_sizes", ["label", "label_en"]],
	["topping_group", "menu_option_groups", ["name", "name_en"]],
	["topping", "menu_options", ["name", "name_en"]],
	["announcement", "announcements", ["title", "body"]],
	["mini_app", "mini_apps", ["title", "header_title_vi", "header_title_en"]],
	[
		"oa_menu",
		"oa_menus",
		[
			"welcome_text",
			"member_text",
			"joined_text",
			"form_title",
			"form_subtitle",
		],
	],
	["legal_document", "legal_documents", ["title", "body_markdown"]],
	["coupon", "coupons", ["name", "description"]],
	["promotion", "promotions", ["name"]],
	["loyalty_programme", "loyalty_programmes", ["name"]],
	["delivery_zone", "delivery_zones", ["name"]],
	["table", "store_tables", ["label"]],
];

function shownTextSelect([kind, table, columns]) {
	const values = columns
		.map((column) => `('${column}', x.${column})`)
		.join(", ");
	return `  select '${kind}', t.slug, x.id::text || '.' || v.col, v.text
  from public.${table} x
  join public.tenants t on t.id = x.tenant_id
  cross join lateral (values ${values}) as v (col, text)
  where v.text is not null`;
}

/**
 * One row per name or text shown: its kind, its tenant's slug, its key (the tenant's slug, a brand key, a store code,
 * or a text's row id and column).
 */
export const SHOWN_NAMES_QUERY = `
select coalesce(json_agg(r order by r.kind, r.tenant, r.key), '[]'::json)::text as payload
from (
  select 'tenant' as kind, t.slug as tenant, t.slug as key, t.name as name
  from public.tenants t
  union all
  select 'brand', t.slug, b.brand_key, b.display_name
  from public.brands b
  join public.tenants t on t.id = b.tenant_id
  union all
  select 'store', t.slug, coalesce(s.code, s.id::text), app.store_name(s)
  from public.stores s
  join public.tenants t on t.id = s.tenant_id
  union all
  select 'seller', t.slug, coalesce(s.code, s.id::text), i.seller_name
  from public.store_customer_info i
  join public.stores s on s.id = i.store_id
  join public.tenants t on t.id = s.tenant_id
${SHOWN_TEXT_SOURCES.map(
	(source) => `  union all
${shownTextSelect(source)}`,
).join("\n")}
) r`;

class SetupError extends Error {}

/**
 * The lines of the private list (two characters or longer, not a # note) as whole-word patterns, ignoring case after
 * NFC.
 */
export function retiredNamePatterns(listText) {
	return listText
		.split("\n")
		.map((line) => line.trim().normalize("NFC"))
		.filter((line) => line.length >= 2 && !line.startsWith("#"))
		.map(
			(term) =>
				new RegExp(
					`(?<![\\p{L}\\p{N}_])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`,
					"iu",
				),
		);
}

export function holdsRetiredName(text, patterns) {
	const normalized = text.normalize("NFC");
	return patterns.some((pattern) => pattern.test(normalized));
}

/**
 * The rows whose shown name holds a retired name, each as "<kind> <tenant>/<key>"; a label that holds one itself is
 * withheld and the row named by its place in the answer.
 */
export function shownNameFindings(rows, patterns) {
	const findings = [];
	rows.forEach((row, index) => {
		if (typeof row.name !== "string") return;
		if (!holdsRetiredName(row.name, patterns)) return;
		const label = `${row.tenant}/${row.key}`;
		findings.push(
			holdsRetiredName(label, patterns)
				? `${row.kind} (row ${index + 1}, label withheld)`
				: `${row.kind} ${label}`,
		);
	});
	return findings;
}

function tlsOption(url) {
	let parsed;
	try {
		parsed = new URL(url);
	} catch {
		throw new SetupError("DATABASE_URL is not a valid URL");
	}
	const host = parsed.hostname.toLowerCase();
	if (localHosts.has(host) || host.startsWith("supabase_db_")) return {};
	const mode = parsed.searchParams.get("sslmode");
	if (mode === null) return { ssl: "require" };
	if (plaintextSslModes.has(mode.toLowerCase())) {
		throw new SetupError(
			"DATABASE_URL lets the connection to a remote host fall back to plaintext; drop its sslmode or set sslmode=require, verify-ca or verify-full",
		);
	}
	return {};
}

async function rowsThroughUrl(url) {
	const ssl = tlsOption(url);
	let entry;
	try {
		entry = createRequire(clientAnchor).resolve("postgres");
	} catch {
		throw new SetupError(
			"the postgres client of the workspace is not installed; run pnpm install",
		);
	}
	const { default: postgres } = await import(pathToFileURL(entry).href);
	const sql = postgres(url, {
		max: 1,
		connect_timeout: 15,
		onnotice: () => undefined,
		connection: { application_name: "fnb-check-shown-names" },
		...ssl,
	});
	try {
		const rows = await sql.begin("read only", async (transaction) => {
			await transaction.unsafe(
				`set local statement_timeout to ${statementTimeoutMs}`,
			);
			return transaction.unsafe(SHOWN_NAMES_QUERY);
		});
		return JSON.parse(rows[0].payload);
	} catch (error) {
		// the message of a failed read names no row; a credential in it is cut
		const message = error instanceof Error ? error.message : String(error);
		throw new SetupError(
			`the names could not be read: ${message.replace(/\/\/[^/@\s]*@/g, "//***@")}`,
		);
	} finally {
		await sql.end({ timeout: 5 });
	}
}

function localDatabaseContainer() {
	let config;
	try {
		config = readFileSync(supabaseConfigPath, "utf8");
	} catch {
		throw new SetupError("supabase/config.toml is missing");
	}
	const projectId = /^project_id\s*=\s*"([^"]+)"/m.exec(config);
	if (projectId === null) {
		throw new SetupError("supabase/config.toml names no project_id");
	}
	return `supabase_db_${projectId[1]}`;
}

function rowsThroughContainer(container) {
	const result = spawnSync(
		"docker",
		[
			"exec",
			"-e",
			`PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=${statementTimeoutMs}`,
			container,
			"psql",
			"-U",
			"postgres",
			"-d",
			"postgres",
			"-X",
			"-q",
			"-A",
			"-t",
			"-v",
			"ON_ERROR_STOP=1",
			"-c",
			SHOWN_NAMES_QUERY,
		],
		{ encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
	);
	if (result.error) {
		throw new SetupError(
			`docker could not be run (${result.error.message}); set DATABASE_URL or start the local stack with pnpm db:start`,
		);
	}
	if (result.status !== 0) {
		throw new SetupError(
			`psql in ${container} failed (exit ${result.status}); set DATABASE_URL or start the local stack with pnpm db:start`,
		);
	}
	return JSON.parse(result.stdout.trim());
}

async function main(argv) {
	if (argv.includes("--help") || argv.includes("-h")) {
		console.log(usage);
		return 0;
	}
	if (argv.length > 0) {
		console.error(usage);
		return 2;
	}
	const listFile = join(process.cwd(), "docs/private/retired-names.txt");
	if (!existsSync(listFile)) {
		console.log(
			"check-shown-names: no docs/private/retired-names.txt, nothing to check",
		);
		return 0;
	}
	const patterns = retiredNamePatterns(readFileSync(listFile, "utf8"));
	let rows;
	try {
		const url = process.env.DATABASE_URL;
		rows =
			url !== undefined && url !== ""
				? await rowsThroughUrl(url)
				: rowsThroughContainer(localDatabaseContainer());
	} catch (error) {
		console.error(
			`check-shown-names: ${error instanceof SetupError ? error.message : String(error)}`,
		);
		return 2;
	}
	const findings = shownNameFindings(rows, patterns);
	if (findings.length === 0) {
		console.log(
			`check-shown-names: ${rows.length} names checked, none shows a retired name`,
		);
		return 0;
	}
	for (const finding of findings) {
		console.log(`check-shown-names: ${finding} shows a retired name`);
	}
	console.log(
		`check-shown-names: ${findings.length} of ${rows.length} names show a retired name; the owner renames them (a brand: Cài đặt → Thương hiệu, owner_set_brand_name; a store: Cài đặt → Cửa hàng → Tên hiển thị, owner_set_store_name)`,
	);
	return 1;
}

if (
	process.argv[1] !== undefined &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	process.exitCode = await main(process.argv.slice(2));
}
