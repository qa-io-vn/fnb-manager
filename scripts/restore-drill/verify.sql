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
-- or gone between the two, so a restored table must hold a number within that range. A table of the application
-- that held rows at both moments and has no rows block in the dump is a difference too.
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
     or (c.tbl is null and m.both_moments and m.low > 0 and m.name ~ '^(public|app)\.');
  select format('  MANIFEST %s: %s when it was dumped, restored %s', name,
                case when low = high then low::text else low || ' to ' || high end, coalesce(restored::text, 'no rows block in the dump'))
  from drill_manifest_diff order by name;
  select count(*) as manifest_compared from drill_manifest m join drill_counts c on c.sch || '.' || c.rel = m.name \gset
  select count(*) as manifest_diffs from drill_manifest_diff \gset
\else
  \set manifest_compared -1
  \set manifest_diffs -1
\endif

-- The pg_cron jobs of the backup. Only the drill's own container applies them: it has no network, and it was started
-- with cron.launch_active_jobs=off, so nothing they schedule can run. A stack would run them.
\if :apply_cron
  \i /restore/cron-jobs.sql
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
select format('RESULT|tables=%s|dumped=%s|restored=%s|different=%s|expect_diffs=%s|official_tables=%s|official_rows=%s|manifest_compared=%s|manifest_diffs=%s|storage_policies=%s|cron_jobs=%s|migrations=%s|system=%s|schema_version=%s',
  (select count(*) from drill_counts), (select coalesce(sum(dumped), 0) from drill_counts), (select coalesce(sum(restored), 0) from drill_counts),
  (select count(*) from drill_counts where dumped <> restored), (select count(*) from drill_expect_diff),
  (select count(*) from drill_official, json_each_text(counts)), (select coalesce(sum(value::bigint), 0) from drill_official, json_each_text(counts)),
  :manifest_compared, :manifest_diffs,
  (select count(*) from pg_policies where schemaname = 'storage'),
  pg_temp.rows_of('cron.job'), pg_temp.rows_of('supabase_migrations.schema_migrations'),
  coalesce(translate(pg_temp.identity() -> 'system' ->> 'id', '|', '?'), '-'),
  coalesce(translate(pg_temp.identity() ->> 'schema_version', '|', '?'), '-'));
