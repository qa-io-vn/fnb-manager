-- Runs inside the drill's database container after the restore (psql -f, as supabase_admin). It prints table names
-- and counts, never a row. psql variables given by verify.sh: has_expect, has_manifest, apply_cron.
\set ON_ERROR_STOP 1
set timezone = 'UTC';
set client_min_messages = warning;
create temp table drill_dumped (tbl text primary key, dumped bigint not null);
\copy drill_dumped from '/restore/dumped.tsv'
do $$ begin
  if exists (select 1 from drill_dumped where tbl !~ '^"[^"]+"\."[^"]+"$') then
    raise exception 'a COPY header of the dump is not "schema"."table"';
  end if;
end $$;
create temp table drill_counts as
select d.tbl, substring(d.tbl from '^"([^"]+)"') as sch, substring(d.tbl from '\."([^"]+)"$') as rel, d.dumped,
       (xpath('/row/c/text()', query_to_xml('select count(*) as c from ' || d.tbl, false, true, '')))[1]::text::bigint as restored
from drill_dumped d;
-- The counts `node scripts/restore-drill.mjs --count-query` takes in production (its COUNT_QUERY, word for word).
create temp table drill_official as
select coalesce(json_object_agg(t.table_schema || '.' || t.table_name,
  (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text::bigint
  order by t.table_schema, t.table_name), '{}'::json) as counts
from information_schema.tables t
where t.table_type = 'BASE TABLE' and (t.table_schema in ('public', 'app') or (t.table_schema = 'auth' and t.table_name = 'users'));
\o /restore/restored.json
select counts from drill_official;
\o
\echo '  rows per schema (dumped = rows in the backup''s COPY blocks, restored = rows counted in the database):'
select format('    %-20s %4s tables   dumped %9s   restored %9s   %s', sch, count(*), sum(dumped), sum(restored),
              case when count(*) filter (where dumped <> restored) = 0 then 'all equal' else count(*) filter (where dumped <> restored) || ' DIFFER' end)
from drill_counts group by sch order by sch;
\echo '  largest tables:'
select format('    %-44s %9s', sch || '.' || rel, restored) from drill_counts order by restored desc, tbl limit 10;
\echo '  logins and files:'
select format('    %-44s %9s', sch || '.' || rel, restored) from drill_counts
where (sch, rel) in (('auth', 'users'), ('auth', 'identities'), ('storage', 'buckets'), ('storage', 'objects')) order by tbl;
select format('  DIFFERENT: %s dumped %s, restored %s', tbl, dumped, restored) from drill_counts where dumped <> restored order by tbl;
select format('  note: %s.%s exists after the restore but the dump has no rows block for it', t.table_schema, t.table_name)
from information_schema.tables t
where t.table_type = 'BASE TABLE' and t.table_schema in ('public', 'app')
  and not exists (select 1 from drill_counts c where c.sch = t.table_schema and c.rel = t.table_name) order by 1;

-- Production counts given with --expect.
\if :has_expect
  \set expected `cat /restore/expected.json`
  create temp table drill_expect_diff as
  with e as (select key as tbl, value::bigint as n from json_each_text(:'expected'::json)),
       a as (select key as tbl, value::bigint as n from drill_official, json_each_text(counts))
  select coalesce(e.tbl, a.tbl) as tbl, e.n as expected, a.n as restored from e full join a using (tbl) where e.n is distinct from a.n;
  select format('  EXPECTED %s: production %s, restored %s', tbl, coalesce(expected::text, 'absent'), coalesce(restored::text, 'absent')) from drill_expect_diff order by tbl;
\else
  create temp table drill_expect_diff (tbl text);
\endif

-- The archive's manifest: the counts the database gave just before and just after it was dumped. Rows may have come
-- or gone between the two, so a restored table must hold a number within that range. A table of the application,
-- or one of the four platform tables a recovery cannot do without (the logins and the rows about files), that held
-- rows at both moments and has no rows block in the dump is a difference too.
\if :has_manifest
  \set manifest `cat /restore/manifest.json`
  create temp table drill_manifest as
  with m as (select :'manifest'::jsonb as doc),
       b as (select key as name, value::bigint as n from m, jsonb_each_text(doc -> 'counts' -> 'before')),
       a as (select key as name, value::bigint as n from m, jsonb_each_text(doc -> 'counts' -> 'after'))
  select coalesce(b.name, a.name) as name, least(b.n, a.n) as low, greatest(b.n, a.n) as high,
         (b.n is not null and a.n is not null) as both_moments
  from b full join a using (name);
  create temp table drill_manifest_diff as
  select m.name, m.low, m.high, c.restored
  from drill_manifest m left join drill_counts c on c.sch || '.' || c.rel = m.name
  where (c.tbl is not null and c.restored not between m.low and m.high)
     or (c.tbl is null and m.both_moments and m.low > 0
         and (m.name ~ '^(public|app)\.' or m.name in ('auth.users', 'auth.identities', 'storage.buckets', 'storage.objects')));
  select format('  MANIFEST %s: %s when it was dumped, restored %s', name,
                case when low = high then low::text else low || ' to ' || high end, coalesce(restored::text, 'no rows block in the dump'))
  from drill_manifest_diff order by name;
  select count(*) as manifest_compared from drill_manifest m join drill_counts c on c.sch || '.' || c.rel = m.name \gset
  select count(*) as manifest_diffs from drill_manifest_diff \gset
\else
  \set manifest_compared -1
  \set manifest_diffs -1
\endif

-- The rights of the API's roles (anon, authenticated, service_role) on the functions, relations, sequences and
-- schemas of public and app: the statement `fnb system snapshot` runs in production, word for word
-- (apps/jobs/src/commands/system-snapshot.ts; scripts/restore-drill.test.mjs compares the two texts), so the same
-- rights give the same digest on both sides. A dump restored into a database whose default privileges give these
-- roles every new object of public comes back open to them; restore.sh takes those defaults away first, and this
-- comparison is what shows that it did.
create function pg_temp.rights_of(facts jsonb) returns text language sql as $f$
  select case when facts is null then null else format('%s function(s), %s relation(s), %s sequence(s), %s schema(s)',
    coalesce(substring(facts ->> 'functions' from '^[0-9]+$'), '?'), coalesce(substring(facts ->> 'relations' from '^[0-9]+$'), '?'),
    coalesce(substring(facts ->> 'sequences' from '^[0-9]+$'), '?'), coalesce(substring(facts ->> 'schemas' from '^[0-9]+$'), '?')) end
$f$;
create temp table drill_privileges as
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
  ) per_role;
\echo '  rights of the API''s roles on public and app (objects each holds a right on):'
select format('    %-16s %5s function(s) %5s relation(s) %5s sequence(s) %5s schema(s)', key,
              value ->> 'functions', value ->> 'relations', value ->> 'sequences', value ->> 'schemas')
from drill_privileges, json_each(privileges) order by key;
\if :has_manifest
  select coalesce(jsonb_typeof(:'manifest'::jsonb -> 'privileges') = 'object', false) as has_privileges \gset
\else
  \set has_privileges false
\endif
\if :has_privileges
  create temp table drill_privilege_diff as
  with m as (select key as role, value as facts from jsonb_each(:'manifest'::jsonb -> 'privileges')),
       a as (select key as role, value::jsonb as facts from drill_privileges, json_each(privileges))
  select coalesce(m.role, a.role) as role, m.facts as recorded, a.facts as restored
  from m full join a using (role) where m.facts is distinct from a.facts;
  select format('  PRIVILEGES %s: when the backup was made %s; after the restore %s%s',
                case when role ~ '^[a-z_][a-z0-9_]*$' then role else '(unreadable)' end,
                coalesce(pg_temp.rights_of(recorded), 'no such role'), coalesce(pg_temp.rights_of(restored), 'no such role'),
                case when pg_temp.rights_of(recorded) = pg_temp.rights_of(restored) then ' (the same numbers, but not the same objects or rights)' else '' end)
  from drill_privilege_diff order by role;
  select count(*) as privilege_diffs from drill_privilege_diff \gset
\else
  \set privilege_diffs -1
\endif

-- The pg_cron jobs of the backup. Only the drill's own container applies them: it has no network, and it was started
-- with cron.launch_active_jobs=off, so nothing they schedule can run. A stack would run them. They are created as
-- role postgres, as a recovery creates them (cron.schedule gives a job to the role that calls it).
\if :apply_cron
  set role postgres;
  \i /restore/cron-jobs.sql
  reset role;
\endif

create function pg_temp.rows_of(p text) returns text language plpgsql as $f$
declare n bigint;
begin
  if to_regclass(p) is null then return 'absent'; end if;
  execute 'select count(*) from ' || p into n;
  return n::text;
end $f$;
create function pg_temp.identity() returns jsonb language plpgsql as $f$
begin
  if to_regprocedure('public.app_capabilities()') is null then return null; end if;
  return public.app_capabilities();
end $f$;
\echo '  what came back beside the tables:'
select format('    migration history: %s    policies on storage tables: %s    pg_cron jobs: %s    vault secrets: %s (never in a backup)',
  pg_temp.rows_of('supabase_migrations.schema_migrations'), (select count(*) from pg_policies where schemaname = 'storage'),
  pg_temp.rows_of('cron.job'), pg_temp.rows_of('vault.secrets'));
select format('RESULT|tables=%s|dumped=%s|restored=%s|different=%s|expect_diffs=%s|official_tables=%s|official_rows=%s|manifest_compared=%s|manifest_diffs=%s|storage_policies=%s|cron_jobs=%s|migrations=%s|system=%s|schema_version=%s|privilege_diffs=%s',
  (select count(*) from drill_counts), (select coalesce(sum(dumped), 0) from drill_counts), (select coalesce(sum(restored), 0) from drill_counts),
  (select count(*) from drill_counts where dumped <> restored), (select count(*) from drill_expect_diff),
  (select count(*) from drill_official, json_each_text(counts)), (select coalesce(sum(value::bigint), 0) from drill_official, json_each_text(counts)),
  :manifest_compared, :manifest_diffs,
  (select count(*) from pg_policies where schemaname = 'storage'),
  pg_temp.rows_of('cron.job'), pg_temp.rows_of('supabase_migrations.schema_migrations'),
  coalesce(translate(pg_temp.identity() -> 'system' ->> 'id', '|', '?'), '-'),
  coalesce(translate(pg_temp.identity() ->> 'schema_version', '|', '?'), '-'),
  :privilege_diffs);
