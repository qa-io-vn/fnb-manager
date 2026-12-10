import { writeFileSync } from "node:fs";
import {
	type CommandContext,
	type OptionValues,
	requiredString,
	stringOption,
	UsageError,
} from "../context.js";
import { SYSTEM_ID } from "../shop/manifest.js";
import { type CommandSpec, HELP_OPTION } from "./spec.js";
import { readCapabilities } from "./system.js";

// What the weekly backup records about the database it dumps (backup.yml): which system it is, its schema version,
// how many rows each table holds, which rights the API's roles hold, and the pg_cron jobs, which no dump carries. It is taken before the first dump and
// after the last, so a migration that lands in between shows as two schema versions, and the restore drill has
// production's own counts to compare with. The command prints ids, versions and counts of tables only: row counts,
// job commands and table contents go to the files, which the workflow packs into the encrypted archive.

/** The schemas whose rows the data dump carries, and the migration history. */
export const SNAPSHOT_SCHEMAS = [
	"public",
	"app",
	"auth",
	"storage",
	"supabase_functions",
	"supabase_migrations",
] as const;

export interface CronJobRow {
	readonly jobname: string | null;
	readonly schedule: string;
	readonly command: string;
	readonly active: boolean;
	readonly database: string | null;
	readonly username: string | null;
}

/** What one of the API's roles may do on the application's objects: how many it holds a right on, and a digest of all. */
export interface RolePrivileges {
	readonly functions: number;
	readonly relations: number;
	readonly sequences: number;
	readonly schemas: number;
	readonly digest: string;
}

export interface SystemSnapshot {
	readonly system_id: string;
	readonly schema_version: string | null;
	readonly server_version: string | null;
	readonly taken_at: string;
	/** Rows per ordinary table, "schema.table": number. */
	readonly counts: Record<string, number>;
	/** Tables the connection's role may not read, so no count exists for them. */
	readonly uncounted: readonly string[];
	/** Policies on the storage schema's tables; they are the application's own and no default dump carries them. */
	readonly storage_policies: number | null;
	/** How many pg_cron jobs were exported; null when cron.job is absent or not readable. */
	readonly cron_jobs: number | null;
	/**
	 * The rights of anon, authenticated and service_role on the functions, relations, sequences and schemas of public
	 * and app. A restore drill compares the restored copy with them: a dump restored into a database whose default
	 * privileges differ comes back with other rights, and nothing else would show it. Null when the answer is unreadable.
	 */
	readonly privileges: Record<string, RolePrivileges> | null;
}

/** A string as a SQL literal under standard_conforming_strings (which the exported file switches on). */
export function sqlLiteral(text: string): string {
	return `'${text.replace(/'/g, "''")}'`;
}

/**
 * The pg_cron jobs as SQL that creates them again: one cron.schedule call per job, and cron.alter_job for a job
 * that was switched off. A job of another database or user is exported with a note, since cron.schedule creates it
 * for the role that runs the file.
 */
export function cronJobsSql(
	jobs: readonly CronJobRow[],
	context: { system: string; takenAt: string },
): string {
	const lines = [
		`-- pg_cron jobs of system ${context.system} at ${context.takenAt}: ${jobs.length} job(s).`,
		"-- No dump carries them. Run this file on the restored database after the schema and the data, as the role",
		"-- that ran the migrations (docs/operations.md 4.10). Nothing here is a credential.",
		"SET standard_conforming_strings = on;",
	];
	for (const job of jobs) {
		if (job.database !== null || job.username !== null) {
			lines.push(
				`-- database ${job.database ?? "(default)"}, user ${job.username ?? "(default)"}`,
			);
		}
		if (job.jobname === null) {
			lines.push(
				`select cron.schedule(${sqlLiteral(job.schedule)}, ${sqlLiteral(job.command)});`,
			);
			if (!job.active) {
				lines.push(
					"-- the job above was switched off; it has no name to switch it off by",
				);
			}
			continue;
		}
		lines.push(
			`select cron.schedule(${sqlLiteral(job.jobname)}, ${sqlLiteral(job.schedule)}, ${sqlLiteral(job.command)});`,
		);
		if (!job.active) {
			lines.push(
				`select cron.alter_job((select jobid from cron.job where jobname = ${sqlLiteral(job.jobname)}), active := false);`,
			);
		}
	}
	return `${lines.join("\n")}\n`;
}

/** The rights the database answered, checked: a role name to four counts and a digest; anything else is null. */
export function readPrivileges(
	value: unknown,
): Record<string, RolePrivileges> | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const privileges: Record<string, RolePrivileges> = {};
	for (const role of Object.keys(value).sort()) {
		const facts = (value as Record<string, unknown>)[role];
		if (typeof facts !== "object" || facts === null) return null;
		const { functions, relations, sequences, schemas, digest } =
			facts as Record<string, unknown>;
		const counts = [functions, relations, sequences, schemas];
		if (
			!/^[a-z_][a-z0-9_]*$/.test(role) ||
			!counts.every((count) => Number.isSafeInteger(count)) ||
			typeof digest !== "string" ||
			!/^[0-9a-f]{32}$/.test(digest)
		) {
			return null;
		}
		privileges[role] = {
			functions: functions as number,
			relations: relations as number,
			sequences: sequences as number,
			schemas: schemas as number,
			digest,
		};
	}
	return privileges;
}

/** Splits the counts the database answered into counted tables and those its role may not read (null). */
export function splitCounts(value: unknown): {
	counts: Record<string, number>;
	uncounted: string[];
} {
	const counts: Record<string, number> = {};
	const uncounted: string[] = [];
	const record =
		typeof value === "object" && value !== null
			? (value as Record<string, unknown>)
			: {};
	for (const name of Object.keys(record).sort()) {
		const count = record[name];
		if (typeof count === "number" && Number.isSafeInteger(count)) {
			counts[name] = count;
		} else if (typeof count === "string" && /^\d+$/.test(count)) {
			counts[name] = Number(count);
		} else {
			uncounted.push(name);
		}
	}
	return { counts, uncounted };
}

async function snapshot(
	context: CommandContext,
	values: OptionValues,
): Promise<number> {
	const system = requiredString(values, "system");
	if (!SYSTEM_ID.test(system)) {
		throw new UsageError("--system must be a system id such as p1");
	}
	const out = requiredString(values, "out");
	const cronOut = stringOption(values, "cron-jobs");
	const capabilities = await readCapabilities(context);
	if (capabilities === null || capabilities.systemId === null) {
		context.output.error(
			"this database cannot say which system it is (no id, or no app_capabilities()): nothing was written",
		);
		return 1;
	}
	if (capabilities.systemId !== system) {
		context.output.error(
			`the database answers system ${capabilities.systemId}, but this leg is system ${system}: nothing was written`,
		);
		return 1;
	}
	const { sql } = context.services.db();
	const [server] = await sql<{ server_version: string }[]>`
		select current_setting('server_version') as server_version
	`;
	// One statement, so every count comes from the same snapshot. A table the role may not read is answered as null
	// rather than failing the backup for it.
	const [counted] = await sql<{ counts: unknown }[]>`
		select coalesce(json_object_agg(n.nspname || '.' || c.relname,
			case when has_table_privilege(c.oid, 'select') then
				(xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint
			end order by n.nspname, c.relname), '{}'::json) as counts
		from pg_class c
		join pg_namespace n on n.oid = c.relnamespace
		where c.relkind = 'r' and n.nspname = any(${[...SNAPSHOT_SCHEMAS]}::text[])
	`;
	const { counts, uncounted } = splitCounts(counted?.counts);
	const [policies] = await sql<{ policies: number }[]>`
		select count(*)::integer as policies from pg_policies where schemaname = 'storage'
	`;
	// The rights of the API's roles on the application's objects. scripts/restore-drill/verify.sql runs this statement
	// word for word on the restored copy (a test compares the two texts), so both sides answer the same digest for
	// the same rights. Every name is built from the catalog, so the answer does not depend on the search path.
	const [rights] = await sql<{ privileges: unknown }[]>`
		with r as (select oid, rolname from pg_roles where rolname in ('anon', 'authenticated', 'service_role')),
		     n as (select oid, nspname from pg_namespace where nspname in ('public', 'app')),
		     held as (
		       select r.rolname, 'function' as kind,
		              n.nspname || '.' || p.proname || '(' || coalesce((
		                select string_agg(tn.nspname || '.' || t.typname, ',' order by a.ord)
		                from unnest(p.proargtypes::oid[]) with ordinality as a(type_oid, ord)
		                join pg_type t on t.oid = a.type_oid join pg_namespace tn on tn.oid = t.typnamespace), '') || ')' as name,
		              case when has_function_privilege(r.oid, p.oid, 'EXECUTE') then 'X' else '' end as rights
		       from r cross join pg_proc p join n on n.oid = p.pronamespace
		       union all
		       select r.rolname, case when c.relkind = 'S' then 'sequence' else 'relation' end, n.nspname || '.' || c.relname,
		              case when c.relkind = 'S' then
		                case when has_sequence_privilege(r.oid, c.oid, 'USAGE') then 'U' else '' end
		                || case when has_sequence_privilege(r.oid, c.oid, 'SELECT') then 'r' else '' end
		                || case when has_sequence_privilege(r.oid, c.oid, 'UPDATE') then 'w' else '' end
		              else
		                case when has_any_column_privilege(r.oid, c.oid, 'SELECT') then 'r' else '' end
		                || case when has_any_column_privilege(r.oid, c.oid, 'INSERT') then 'a' else '' end
		                || case when has_any_column_privilege(r.oid, c.oid, 'UPDATE') then 'w' else '' end
		                || case when has_table_privilege(r.oid, c.oid, 'DELETE') then 'd' else '' end
		                || case when has_table_privilege(r.oid, c.oid, 'TRUNCATE') then 'D' else '' end
		                || case when has_any_column_privilege(r.oid, c.oid, 'REFERENCES') then 'x' else '' end
		                || case when has_table_privilege(r.oid, c.oid, 'TRIGGER') then 't' else '' end
		              end
		       from r cross join pg_class c join n on n.oid = c.relnamespace
		       where c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
		       union all
		       select r.rolname, 'schema', n.nspname,
		              case when has_schema_privilege(r.oid, n.oid, 'USAGE') then 'U' else '' end
		              || case when has_schema_privilege(r.oid, n.oid, 'CREATE') then 'C' else '' end
		       from r cross join n
		     )
		select coalesce(json_object_agg(rolname, facts order by rolname), '{}'::json) as privileges
		from (
		  select r.rolname, json_build_object(
		           'functions', count(*) filter (where h.kind = 'function' and h.rights <> ''),
		           'relations', count(*) filter (where h.kind = 'relation' and h.rights <> ''),
		           'sequences', count(*) filter (where h.kind = 'sequence' and h.rights <> ''),
		           'schemas', count(*) filter (where h.kind = 'schema' and h.rights <> ''),
		           'digest', md5(coalesce(string_agg(h.kind || ' ' || h.name || ' ' || h.rights, chr(10) order by h.kind collate "C", h.name collate "C") filter (where h.rights <> ''), ''))
		         ) as facts
		  from r left join held h on h.rolname = r.rolname
		  group by r.rolname
		) per_role
	`;
	const privileges = readPrivileges(rights?.privileges);
	const [cron] = await sql<{ readable: boolean }[]>`
		select case when to_regclass('cron.job') is null then false
			else has_table_privilege(to_regclass('cron.job'), 'select') end as readable
	`;
	const takenAt = context.now().toISOString();
	let cronJobs: number | null = null;
	if (cron?.readable === true) {
		const jobs = await sql<CronJobRow[]>`
			select jobname::text as jobname, schedule::text as schedule, command::text as command, active,
				nullif(database, current_database())::text as database,
				nullif(username, current_user)::text as username
			from cron.job
			order by jobid
		`;
		cronJobs = jobs.length;
		if (cronOut !== undefined) {
			writeFileSync(cronOut, cronJobsSql(jobs, { system, takenAt }), {
				mode: 0o600,
			});
		}
	}
	const facts: SystemSnapshot = {
		system_id: system,
		schema_version: capabilities.schemaVersion,
		server_version: server?.server_version ?? null,
		taken_at: takenAt,
		counts,
		uncounted,
		storage_policies: policies?.policies ?? null,
		cron_jobs: cronJobs,
		privileges,
	};
	writeFileSync(out, `${JSON.stringify(facts, null, "\t")}\n`, { mode: 0o600 });
	const parts = [
		`system ${system}: schema ${capabilities.schemaVersion ?? "unknown"}`,
		`${Object.keys(counts).length} table(s) counted`,
	];
	if (uncounted.length > 0) {
		parts.push(`${uncounted.length} not readable`);
	}
	parts.push(
		cronJobs === null
			? "pg_cron jobs not readable"
			: `${cronJobs} pg_cron job(s)${cronOut === undefined ? "" : " exported"}`,
	);
	context.output.line(parts.join(", "));
	if (privileges === null) {
		context.output.line(
			"warning: the rights of the API's roles could not be read, so a drill cannot compare them",
		);
	}
	if (cronJobs === null) {
		context.output.line(
			"warning: cron.job is absent or this role may not read it, so the scheduled jobs are not in the backup",
		);
	}
	return 0;
}

export const systemSnapshotCommand: CommandSpec = {
	path: ["system", "snapshot"],
	summary:
		"Write what a backup records about this system: its id, schema version, row counts per table and pg_cron jobs",
	usage:
		"fnb system snapshot --system <id> --out <facts.json> [--cron-jobs <jobs.sql>]",
	options: {
		...HELP_OPTION,
		system: { type: "string" },
		out: { type: "string" },
		"cron-jobs": { type: "string" },
	},
	details: [
		"Needs DATABASE_URL (or SUPABASE_DB_URL). The backup leg runs it before the first dump and after the last: two different schema versions mean a migration landed in between, and the dumps are taken again.",
		"Fails (exit 1) and writes nothing when the database has no id or answers another system than --system.",
		"--out receives JSON: system_id, schema_version, server_version, taken_at, counts (rows per ordinary table of public, app, auth, storage, supabase_functions and supabase_migrations, all in one statement), uncounted (tables the role may not read), storage_policies, cron_jobs and privileges (for anon, authenticated and service_role: how many functions, relations, sequences and schemas of public and app each holds a right on, and a digest of those rights). --cron-jobs receives one cron.schedule call per pg_cron job, which no dump carries.",
		"It prints the id, the schema version and how many tables and jobs it saw, never a row count, a job's command or a row.",
	],
	run: snapshot,
};
