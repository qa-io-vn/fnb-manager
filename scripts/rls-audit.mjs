#!/usr/bin/env node
// The RLS audit (#118, FR-TEN-17, NFR-SEC-01): proof on a database that no member reads another tenant's or another
// store's rows, that the roles which may not write cannot, and that a caller without a session reads nothing.
//
//   RLS_AUDIT=1 DATABASE_URL=<postgres URL> node scripts/rls-audit.mjs
//
// Everything runs in one transaction that is rolled back: two throwaway tenants named rls-audit-<random>, each with two
// stores, a few synthetic sales and shifts and one login per role (owner, manager limited to one store, staff,
// viewer, publisher) on example.com addresses, then the checks, then the self-test, then the rollback; nothing the
// audit creates outlives it, so there is nothing to clean up and no earlier run to remove. The lists are built at
// run time from the catalogue, so a new table, view or function cannot be missed:
//
//   rls-enabled    every table of public has row level security
//   read           as each role of tenant A, no table or view of public shows a row of any other tenant (tenant_id)
//                  or of a store outside tenant A (store_id): tenant B's, and on a real database every real tenant's; as the manager limited to store A1, none shows a row of store A2;
//                  every set-returning function of public taking store ids answers nothing (or refuses) for B's stores
//   write          viewer and publisher change and delete nothing; staff and the manager limited to store A1 change
//                  nothing outside that store (nothing at all in a table without a store); tenant A's owner changes,
//                  deletes and inserts nothing of tenant B. A write is tried as a no-op update (a column set to itself)
//                  on every table the role holds an UPDATE grant on, so it changes no value even before the rollback
//   anon           a caller holding only the publishable key (role anon) reads no row of any table or view of public
//                  and can execute no function of public or app
//   self-test      a table without RLS and a policy that leaks a row are created and must both be reported, so a
//                  passing audit is known to be able to fail
//
// It prints pass or fail per check with counts and the names of the tables or functions concerned, never a tenant,
// store or member, an address or a key. Exit 0 when every check passes, 1 when one fails, 2 on a usage error.
// Running it on the cloud project needs the owner's explicit OK (go-live.md, O-3); #300 extends it at launch.
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROLES = ["owner", "manager", "staff", "viewer", "publisher"];

export class UsageError extends Error {}

/** The run's settings from the environment; refuses to start without RLS_AUDIT=1 and a database URL. */
export function settingsFrom(env) {
	if (env.RLS_AUDIT !== "1") {
		throw new UsageError(
			"the RLS audit writes throwaway rows inside a transaction it rolls back; set RLS_AUDIT=1 to run it",
		);
	}
	const url = env.DATABASE_URL?.trim() || env.SUPABASE_DB_URL?.trim() || "";
	if (url === "") {
		throw new UsageError("set DATABASE_URL to the database to audit");
	}
	let host;
	try {
		host = new URL(url).hostname;
	} catch {
		throw new UsageError("DATABASE_URL is not a URL");
	}
	const local = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(host);
	return { url, local };
}

/** One check's line: PASS or FAIL, its name, a count and the objects concerned (table or function names only). */
export function checkLine(check) {
	const failed = check.failures.length > 0;
	const objects = failed
		? `: ${[...new Set(check.failures)].sort().join(", ")}`
		: "";
	return `${failed ? "FAIL" : "PASS"} ${check.name}: ${check.checked} checked, ${check.failures.length} failed${objects}`;
}

/** The exit code of a run: 0 when every check passed and the self-test caught both planted faults. */
export function exitCode(checks, selfTest) {
	const failed = checks.some((check) => check.failures.length > 0);
	return failed || !selfTest.caughtTable || !selfTest.caughtLeak ? 1 : 0;
}

function ident(name) {
	if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
		throw new Error("an unexpected object name in the catalogue");
	}
	return `"${name}"`;
}

/** A probe as one caller inside a savepoint: its rows or its SQLSTATE; always undone. */
async function probe(tx, caller, statement, parameters = []) {
	await tx.unsafe("savepoint rls_audit_probe");
	try {
		await tx.unsafe("select set_config('request.jwt.claims', $1, true)", [
			JSON.stringify(caller.claims),
		]);
		await tx.unsafe(`set local role ${caller.role}`);
		const rows = await tx.unsafe(statement, parameters);
		return { rows };
	} catch (error) {
		return { error: error?.code ?? "unknown" };
	} finally {
		await tx.unsafe("rollback to savepoint rls_audit_probe");
		await tx.unsafe("release savepoint rls_audit_probe");
	}
}

/** SQLSTATEs that mean the caller was refused, which is what an audit probe expects; any other error is a fault. */
export const REFUSALS = new Set(["42501"]);

/** What one probe saw: a count of rows, 0 when refused, or the SQLSTATE of an error that is not a refusal. */
export function seenFrom(answer) {
	if ("error" in answer) {
		return REFUSALS.has(answer.error) ? 0 : `error ${answer.error}`;
	}
	return Number(answer.rows[0]?.count ?? 0);
}

async function count(tx, caller, statement, parameters) {
	return seenFrom(await probe(tx, caller, statement, parameters));
}

/** Whether a probe's result is a finding: rows seen, or an error that is not a refusal. */
export function finding(seen) {
	return typeof seen === "string" || seen > 0;
}

async function catalogue(tx) {
	const relations = await tx.unsafe(`
		select c.relname as name, c.relkind as kind, c.relrowsecurity as rls,
			exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped) as has_tenant,
			exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'store_id' and not a.attisdropped) as has_store,
			has_table_privilege('authenticated', c.oid, 'select') as auth_select,
			has_table_privilege('anon', c.oid, 'select') as anon_select,
			has_table_privilege('authenticated', c.oid, 'delete') as auth_delete
		from pg_class c
		where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm')
		order by c.relname`);
	const updatable = await tx.unsafe(`
		select table_name as name, min(column_name) as column_name
		from information_schema.column_privileges
		where grantee = 'authenticated' and table_schema = 'public' and privilege_type = 'UPDATE'
		group by table_name`);
	const functions = await tx.unsafe(`
		select p.oid::regprocedure::text as signature, p.proname as name, p.proretset as returns_set,
			p.pronargs as arguments, p.pronargdefaults as defaults,
			coalesce((select array_agg(format_type(t, null) order by o) from unnest(p.proargtypes) with ordinality as a (t, o)), '{}') as types,
			n.nspname as schema,
			has_function_privilege('authenticated', p.oid, 'execute') as auth_execute,
			has_function_privilege('anon', p.oid, 'execute') as anon_execute,
			has_schema_privilege('anon', n.oid, 'usage') as anon_schema
		from pg_proc p join pg_namespace n on n.oid = p.pronamespace
		where n.nspname in ('public', 'app') and p.prokind = 'f'
		order by 1`);
	return {
		relations,
		updatable: new Map(updatable.map((row) => [row.name, row.column_name])),
		functions,
	};
}

async function fixture(tx) {
	const tag = randomBytes(4).toString("hex");
	const tenants = { A: randomUUID(), B: randomUUID() };
	const stores = {};
	const users = {};
	for (const side of ["A", "B"]) {
		const tenant = tenants[side];
		const account = randomUUID();
		await tx.unsafe(
			"insert into public.tenants (id, slug, name, country_code) values ($1, $2, $3, 'VN')",
			[tenant, `rls-audit-${tag}-${side.toLowerCase()}`, `RLS audit ${side}`],
		);
		await tx.unsafe(
			"insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name) values ($1, $2, 'mock', $3, 'RLS audit account')",
			[account, tenant, `rls-audit-${tag}-${side.toLowerCase()}`],
		);
		for (const number of [1, 2]) {
			const store = randomUUID();
			stores[`${side}${number}`] = store;
			await tx.unsafe(
				"insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name) values ($1, $2, $3, $4, $5, 'RLS audit store')",
				[store, tenant, account, `rls-${tag}-${side}${number}`, `ra-${number}`],
			);
			for (const day of [1, 2]) {
				await tx.unsafe(
					"insert into public.invoices (tenant_id, store_id, pos_account_id, external_id, sold_at, business_date) values ($1, $2, $3, $4, $5, $6)",
					[
						tenant,
						store,
						account,
						`rls-${tag}-${side}${number}-${day}`,
						`2026-01-0${day}T03:00:00Z`,
						`2026-01-0${day}`,
					],
				);
			}
			await tx.unsafe(
				"insert into public.shifts (tenant_id, store_id, external_id, opened_at) values ($1, $2, $3, '2026-01-01T01:00:00Z')",
				[tenant, store, `rls-${tag}-${side}${number}`],
			);
		}
		await tx.unsafe(
			"insert into public.legal_decisions (tenant_id) values ($1)",
			[tenant],
		);
		await tx.unsafe(
			"insert into public.legal_documents (tenant_id, kind, version, title, body_markdown) values ($1, 'privacy_notice', 'v1', 'RLS audit', 'RLS audit text')",
			[tenant],
		);
		for (const role of ROLES) {
			const id = randomUUID();
			users[`${side}:${role}`] = id;
			await tx.unsafe(
				"insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data) values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, '{}')",
				[id, `rls-audit-${tag}-${side.toLowerCase()}-${role}@example.com`],
			);
			const limited =
				role === "manager" || role === "staff" ? [stores[`${side}1`]] : null;
			await tx.unsafe(
				"insert into public.tenant_members (tenant_id, user_id, role, store_ids) values ($1, $2, $3::public.tenant_role, $4::uuid[])",
				[tenant, id, role, limited],
			);
		}
	}
	return { tenants, stores, users };
}

function session(world, side, role) {
	return {
		role: "authenticated",
		claims: { sub: world.users[`${side}:${role}`], role: "authenticated" },
	};
}

const ANON = { role: "anon", claims: { role: "anon" } };

/** The column naming a relation's store: store_id, or id for stores itself; null when it has neither. */
export function storeColumn(relation) {
	if (relation.name === "stores") return "id";
	return relation.has_store ? "store_id" : null;
}

/** A failure's label: the object and the caller, and the SQLSTATE when the probe failed instead of answering. */
export function label(object, caller, seen) {
	return typeof seen === "string"
		? `${object} (${caller}, ${seen})`
		: `${object} (${caller})`;
}

async function rlsEnabled(cat) {
	const tables = cat.relations.filter((r) => r.kind === "r" || r.kind === "p");
	return {
		name: "rls-enabled",
		checked: tables.length,
		failures: tables.filter((r) => !r.rls).map((r) => r.name),
	};
}

async function reads(tx, cat, world) {
	const failures = [];
	let checked = 0;
	const readable = cat.relations.filter(
		(r) => r.auth_select && (r.has_tenant || r.has_store),
	);
	const otherStores = [world.stores.B1, world.stores.B2];
	const ownStores = [world.stores.A1, world.stores.A2];
	for (const role of ROLES) {
		const caller = session(world, "A", role);
		for (const relation of readable) {
			checked += 1;
			const seen = await count(tx, caller, otherRows(relation), [
				relation.has_tenant ? world.tenants.A : ownStores,
			]);
			if (finding(seen)) failures.push(label(relation.name, role, seen));
		}
	}
	const manager = session(world, "A", "manager");
	for (const relation of readable.filter((r) => storeColumn(r) !== null)) {
		checked += 1;
		const seen = await count(
			tx,
			manager,
			`select count(*) from public.${ident(relation.name)} where ${storeColumn(relation)} = $1::uuid`,
			[world.stores.A2],
		);
		if (finding(seen))
			failures.push(label(relation.name, "manager of one store", seen));
	}
	// a function of store ids answers the other tenant's stores exactly as it answers stores that do not exist (an empty
	// set, a refusal or a row of zeros), so whatever it answers carries nothing of tenant B
	const storeFunctions = cat.functions.filter(
		(f) =>
			f.schema === "public" &&
			f.auth_execute &&
			f.returns_set &&
			f.types.includes("uuid[]") &&
			f.types.every((t) => ["uuid[]", "date"].includes(t)),
	);
	const unknownStores = [randomUUID(), randomUUID()];
	for (const fn of storeFunctions) {
		let dates = 0;
		const args = fn.types.map((t) => {
			if (t === "uuid[]") return "$1::uuid[]";
			dates += 1;
			return dates % 2 === 1 ? "date '2000-01-01'" : "date '2100-01-01'";
		});
		const statement = `select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text), '[]') as answer from public.${ident(fn.name)}(${args.join(", ")}) as r`;
		for (const role of ROLES) {
			checked += 1;
			const caller = session(world, "A", role);
			const other = await probe(tx, caller, statement, [otherStores]);
			const none = await probe(tx, caller, statement, [unknownStores]);
			if (!sameAnswer(other, none)) failures.push(`${fn.signature} (${role})`);
		}
	}
	return { name: "read", checked, failures };
}

/** Whether two probes answered alike: the same rows, or the same SQLSTATE. */
export function sameAnswer(left, right) {
	if ("error" in left || "error" in right) {
		return "error" in left && "error" in right && left.error === right.error;
	}
	return JSON.stringify(left.rows) === JSON.stringify(right.rows);
}

/** A write probe's result: the rows it changed, 0 when refused by any error but a malformed probe (42xxx but 42501). */
export function changedFrom(answer) {
	if ("error" in answer) {
		return answer.error.startsWith("42") && answer.error !== "42501"
			? `error ${answer.error}`
			: 0;
	}
	return Number(answer.rows[0]?.count ?? 0);
}

async function writes(tx, cat, world) {
	const failures = [];
	let checked = 0;
	const byName = new Map(cat.relations.map((r) => [r.name, r]));
	const attempt = async (caller, statement, parameters, what) => {
		checked += 1;
		const changed = changedFrom(await probe(tx, caller, statement, parameters));
		if (finding(changed)) {
			failures.push(typeof changed === "string" ? `${what}, ${changed}` : what);
		}
	};
	for (const [name, column] of cat.updatable) {
		const relation = byName.get(name);
		if (relation === undefined) continue;
		const set = `update public.${ident(name)} set ${ident(column)} = ${ident(column)}`;
		const update = (where) =>
			`with changed as (${set}${where} returning 1) select count(*) from changed`;
		for (const role of ["viewer", "publisher"]) {
			await attempt(
				session(world, "A", role),
				update(""),
				[],
				`${name} (${role} update)`,
			);
		}
		const store = storeColumn(relation);
		const scope =
			store === null ? "" : ` where ${store} is distinct from $1::uuid`;
		const scoped = store === null ? [] : [world.stores.A1];
		await attempt(
			session(world, "A", "staff"),
			update(scope),
			scoped,
			`${name} (staff update)`,
		);
		await attempt(
			session(world, "A", "manager"),
			update(scope),
			scoped,
			`${name} (manager of one store update)`,
		);
		if (relation.has_tenant) {
			await attempt(
				session(world, "A", "owner"),
				update(" where tenant_id <> $1::uuid"),
				[world.tenants.A],
				`${name} (owner update of another tenant)`,
			);
		}
	}
	for (const relation of cat.relations.filter((r) => r.auth_delete)) {
		const remove = (where) =>
			`with removed as (delete from public.${ident(relation.name)}${where} returning 1) select count(*) from removed`;
		for (const role of ["viewer", "publisher"]) {
			await attempt(
				session(world, "A", role),
				remove(""),
				[],
				`${relation.name} (${role} delete)`,
			);
		}
		if (relation.has_tenant) {
			await attempt(
				session(world, "A", "owner"),
				remove(" where tenant_id <> $1::uuid"),
				[world.tenants.A],
				`${relation.name} (owner delete of another tenant)`,
			);
		}
	}
	for (const [label, statement] of [
		[
			"legal_decisions (owner insert for the other tenant)",
			"with added as (insert into public.legal_decisions (tenant_id) values ($1::uuid) on conflict do nothing returning 1) select count(*) from added",
		],
		[
			"legal_documents (owner insert for the other tenant)",
			"with added as (insert into public.legal_documents (tenant_id, kind, version, title, body_markdown) values ($1::uuid, 'privacy_notice', 'v9', 'x', 'x') returning 1) select count(*) from added",
		],
	]) {
		await attempt(
			session(world, "A", "owner"),
			statement,
			[world.tenants.B],
			label,
		);
	}
	return { name: "write", checked, failures };
}

async function anon(tx, cat) {
	const failures = [];
	let checked = 0;
	for (const relation of cat.relations) {
		checked += 1;
		const seen = await count(
			tx,
			ANON,
			`select count(*) from public.${ident(relation.name)}`,
		);
		if (finding(seen)) failures.push(label(relation.name, "anon", seen));
	}
	for (const fn of cat.functions) {
		checked += 1;
		if (fn.anon_execute && fn.anon_schema) failures.push(fn.signature);
	}
	return { name: "anon", checked, failures };
}

/** The rows of a relation that belong to any tenant but A (tenant B and, on a real database, every real tenant). */
export function otherRows(relation) {
	return relation.has_tenant
		? `select count(*) from public.${ident(relation.name)} where tenant_id <> $1::uuid`
		: `select count(*) from public.${ident(relation.name)} where store_id <> all ($1::uuid[])`;
}

/** How many relations the read check covers hold rows of another tenant than A, as the database owner sees them. */
async function coverage(tx, cat, world) {
	const relations = cat.relations.filter(
		(r) => r.auth_select && (r.has_tenant || r.has_store),
	);
	let withRows = 0;
	for (const relation of relations) {
		const [row] = await tx.unsafe(otherRows(relation), [
			relation.has_tenant
				? world.tenants.A
				: [world.stores.A1, world.stores.A2],
		]);
		if (Number(row.count) > 0) withRows += 1;
	}
	return { relations: relations.length, withRows };
}

/** The self-test: a table without RLS and a policy that leaks one row of tenant B, both of which must be reported. */
async function selfTest(tx, world) {
	await tx.unsafe("savepoint rls_audit_self_test");
	try {
		await tx.unsafe(
			"create table public.rls_audit_self_test_open (tenant_id uuid)",
		);
		await tx.unsafe(
			"create table public.rls_audit_self_test_leak (tenant_id uuid)",
		);
		await tx.unsafe(
			"alter table public.rls_audit_self_test_leak enable row level security",
		);
		await tx.unsafe(
			"create policy leak on public.rls_audit_self_test_leak for select to authenticated using (true)",
		);
		for (const table of [
			"rls_audit_self_test_open",
			"rls_audit_self_test_leak",
		]) {
			await tx.unsafe(`grant select on public.${table} to authenticated`);
			await tx.unsafe(`insert into public.${table} values ($1)`, [
				world.tenants.B,
			]);
		}
		const cat = await catalogue(tx);
		const enabled = await rlsEnabled(cat);
		const read = await reads(tx, cat, world);
		return {
			caughtTable: enabled.failures.includes("rls_audit_self_test_open"),
			caughtLeak: read.failures.some((f) =>
				f.startsWith("rls_audit_self_test_leak "),
			),
		};
	} finally {
		await tx.unsafe("rollback to savepoint rls_audit_self_test");
	}
}

async function postgresClient() {
	const entry = createRequire(
		join(ROOT, "packages", "sync", "package.json"),
	).resolve("postgres");
	const { default: postgres } = await import(pathToFileURL(entry).href);
	return postgres;
}

export async function main(env = process.env, print = console.log) {
	let settings;
	try {
		settings = settingsFrom(env);
	} catch (error) {
		if (error instanceof UsageError) {
			console.error(`rls-audit: ${error.message}`);
			return 2;
		}
		throw error;
	}
	const postgres = await postgresClient();
	const sql = postgres(settings.url, {
		max: 1,
		onnotice: () => undefined,
		...(settings.local ? {} : { ssl: "require" }),
	});
	const tx = await sql.reserve();
	try {
		await tx.unsafe("begin");
		const world = await fixture(tx);
		const cat = await catalogue(tx);
		const checks = [
			await rlsEnabled(cat),
			await reads(tx, cat, world),
			await writes(tx, cat, world),
			await anon(tx, cat),
		];
		const covered = await coverage(tx, cat, world);
		const self = await selfTest(tx, world);
		print(
			`rls-audit: ${settings.local ? "local" : "remote"} database, two throwaway tenants, rolled back at the end`,
		);
		print(
			`coverage: ${covered.withRows} of ${covered.relations} tenant or store relations hold rows of tenants other than A (a relation without such rows is checked but cannot leak here)`,
		);
		for (const check of checks) print(checkLine(check));
		print(
			`${self.caughtTable && self.caughtLeak ? "PASS" : "FAIL"} self-test: a table without RLS ${self.caughtTable ? "reported" : "missed"}, a leaking policy ${self.caughtLeak ? "reported" : "missed"}`,
		);
		return exitCode(checks, self);
	} finally {
		await tx.unsafe("rollback").catch(() => undefined);
		tx.release();
		await sql.end({ timeout: 5 });
	}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	main().then(
		(code) => {
			process.exitCode = code;
		},
		(error) => {
			console.error(
				`rls-audit: failed (${error?.code ?? error?.name ?? "error"})`,
			);
			process.exitCode = 1;
		},
	);
}
