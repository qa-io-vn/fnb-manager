begin;
select plan(17);

-- Repo split step 7: the system id is written once and never changed; app_capabilities answers it with the newest
-- migration. Equivalence classes of ids (valid, malformed, boundary p0/p1/p99/p100), the first write, the same id
-- again, another id, a direct update or delete, and the client roles.

select has_table('app', 'system_info', 'app.system_info exists');
select ok(
  (select c.relrowsecurity from pg_catalog.pg_class c where c.oid = 'app.system_info'::regclass),
  'row level security is on for app.system_info'
);
select ok(
  not has_table_privilege('authenticated', 'app.system_info', 'select')
  and not has_table_privilege('anon', 'app.system_info', 'select'),
  'authenticated and anon have no table privilege on app.system_info'
);
select ok(
  not has_function_privilege('authenticated', 'public.app_capabilities()', 'execute')
  and not has_function_privilege('anon', 'public.app_capabilities()', 'execute')
  and not has_function_privilege('authenticated', 'app.set_system_id(text)', 'execute')
  and not has_function_privilege('anon', 'app.set_system_id(text)', 'execute'),
  'no client role may read the capabilities or set the id'
);
select ok(
  has_function_privilege('service_role', 'public.app_capabilities()', 'execute')
  and has_function_privilege('service_role', 'app.set_system_id(text)', 'execute'),
  'the service role may read the capabilities and set the id'
);

-- a fresh system answers no id, and its newest migration (a local stack that was identified is emptied for this
-- transaction only)
alter table app.system_info disable trigger system_info_keep_id;
delete from app.system_info;
alter table app.system_info enable trigger system_info_keep_id;
select is(
  (public.app_capabilities() -> 'system' ->> 'id'),
  null,
  'a system without an id answers a null id'
);
select is(
  public.app_capabilities() ->> 'schema_version',
  (select max(version) from supabase_migrations.schema_migrations),
  'the schema version is the newest applied migration'
);
select ok(
  public.app_capabilities() -> 'features' ? 'system_identity',
  'the features name system_identity'
);

select throws_ok($$select app.set_system_id('p0')$$, '22023', null, 'p0 is not a system id');
select throws_ok($$select app.set_system_id('p100')$$, '22023', null, 'p100 is not a system id');
select throws_ok($$select app.set_system_id('P1')$$, '22023', null, 'an upper-case id is refused');
select throws_ok($$select app.set_system_id(null)$$, '22023', null, 'a null id is refused');

select is(app.set_system_id('p99'), 'p99', 'p99 is the largest system id and is written on a fresh system');
select is(app.set_system_id('p99'), 'p99', 'the same id again is a no-op');
select throws_ok(
  $$select app.set_system_id('p1')$$,
  'P0001',
  'this system is p99 already and cannot become p1',
  'another id is refused once the system has one'
);
select throws_ok(
  $$update app.system_info set system_id = 'p1'$$,
  'P0001',
  null,
  'a direct update of the id is refused'
);
select throws_ok($$delete from app.system_info$$, 'P0001', null, 'the id cannot be removed');

select * from finish();
rollback;
