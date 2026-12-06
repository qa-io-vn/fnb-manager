-- Web ordering (ADR-086, note of 2026-12-06; migration web_order_base_path): the base path of an ordering origin.
-- Techniques: equivalence partitions of a base path (the root, one segment, several segments; a missing leading or
-- trailing slash, an empty segment, a . or .. segment, a query, a fragment, a percent escape, a space, upper case);
-- boundary values of its length (100 accepted, 101 refused); regression: the default '/' gives the table card's link
-- byte for byte as before; the link under a path; the origin's uniqueness ignores the path; privileges: no API role
-- reads or writes the table, and the link function stays internal.
begin;
select plan(27);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000038401'::uuid as tenant_a,
  'cccccccc-cccc-4ccc-8ccc-000000038401'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000038401'::uuid as store_a1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000038401'::uuid as brand_a,
  '55555555-5555-4555-8555-000000038401'::uuid as origin_a,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038401'::uuid as table_a,
  'eeeeeeee-eeee-4eee-8eee-000000038401'::uuid as owner_u;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select owner_u, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'web-384-owner@example.com', '{}'::jsonb from fx;

insert into public.tenants (id, slug, name)
select tenant_a, 'web-384-a', 'Web 384 A' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'web-384-a', 'Synthetic account A' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_a1, tenant_a, account_a, 'w384-a1', 'wb-1', 'Synthetic store A1' from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1] from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null from fx;
insert into app.web_order_origins (id, tenant_id, brand_id, origin, modes)
select origin_a, tenant_a, brand_a, 'https://order.brand-384.test', array['table'] from fx;

-- Helper: a statement's SQLSTATE or ok
create function pg_temp.state(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
-- the owner's list of the store's table cards (what the counter prints)
create function pg_temp.cards() returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', (select owner_u from fx), 'role', 'authenticated', 'app_metadata', '{}'::jsonb)::text, true);
  v := app.table_qr_links((select store_a1 from fx));
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
-- a delivery origin of the brand with a base path (each a new origin, so only the path is on trial)
create function pg_temp.path(p_n integer, p_path text) returns text language sql as $$
  select pg_temp.state(format('insert into app.web_order_origins (tenant_id, brand_id, origin, modes, base_path) select tenant_a, brand_a, %L, array[''delivery''], %L from fx',
    'https://p' || p_n || '.brand-384.test', p_path));
$$;

-- 1. The column ----------------------------------------------------------------------------------------------------------

select is((select column_default || ':' || is_nullable from information_schema.columns
           where table_schema = 'app' and table_name = 'web_order_origins' and column_name = 'base_path'),
  '''/''::text:NO', 'base_path is not null and ''/'' by default');
select is((select base_path from app.web_order_origins where id = (select origin_a from fx)), '/', 'an origin written without a path serves from the root');

-- 2. The table card's link -----------------------------------------------------------------------------------------------

select is(app.table_web_link((select store_a1 from fx), 'tok-384'), 'https://order.brand-384.test/#/s/wb-1?t=tok-384',
  'regression: the default path gives the link exactly as before');
update app.web_order_origins set base_path = '/synthetic-order/' where id = (select origin_a from fx);
select is(app.table_web_link((select store_a1 from fx), 'tok-384'), 'https://order.brand-384.test/synthetic-order/#/s/wb-1?t=tok-384',
  'a project page''s path sits between the origin and the fragment');
update app.web_order_origins set base_path = '/sites/synthetic-order/' where id = (select origin_a from fx);
select is(app.table_web_link((select store_a1 from fx), 'tok-384'), 'https://order.brand-384.test/sites/synthetic-order/#/s/wb-1?t=tok-384',
  'and so does a path of several segments');
select is(jsonb_array_length(pg_temp.cards() -> 'tables'), 0, 'the store has no table yet (sanity of the fixture)');
insert into public.store_tables (id, tenant_id, store_id, label, sort_order)
select table_a, tenant_a, store_a1, 'Bàn 1', 10 from fx;
select is(pg_temp.cards() -> 'tables' -> 0 ->> 'web_link',
  (select 'https://order.brand-384.test/sites/synthetic-order/#/s/wb-1?t=' || app.table_qr_token(tenant_a, table_a, 1) from fx),
  'the printed card''s web link carries the path');
update app.web_order_origins set base_path = '/' where id = (select origin_a from fx);
select is(pg_temp.cards() -> 'tables' -> 0 ->> 'web_link',
  (select 'https://order.brand-384.test/#/s/wb-1?t=' || app.table_qr_token(tenant_a, table_a, 1) from fx),
  'and back at the root, the card''s link is the old one');

-- 3. The check of a base path ------------------------------------------------------------------------------------------

select is(pg_temp.path(1, '/a-b_c.d~e/'), 'ok', 'a segment of letters, digits and . _ ~ - is taken');
select is(pg_temp.path(2, '/a/b/c/'), 'ok', 'several segments are taken');
select is(pg_temp.path(3, ''), '23514', 'an empty path is refused');
select is(pg_temp.path(4, 'x/'), '23514', 'a path without its leading slash is refused');
select is(pg_temp.path(5, '/x'), '23514', 'a path without its trailing slash is refused');
select is(pg_temp.path(6, '//'), '23514', 'an empty segment is refused');
select is(pg_temp.path(7, '/../'), '23514', 'a .. segment is refused');
select is(pg_temp.path(8, '/./'), '23514', 'a . segment is refused');
select is(pg_temp.path(9, '/a?b/'), '23514', 'a query is refused');
select is(pg_temp.path(10, '/a#/'), '23514', 'a fragment is refused');
select is(pg_temp.path(11, '/a%2f/'), '23514', 'a percent escape is refused');
select is(pg_temp.path(12, '/A b/'), '23514', 'upper case and a space are refused');
select is(pg_temp.path(13, '/' || repeat('a', 98) || '/'), 'ok', 'a path of 100 characters is taken');
select is(pg_temp.path(14, '/' || repeat('a', 99) || '/'), '23514', 'a path of 101 characters is refused');
select is(pg_temp.path(15, null), '23502', 'a null path is refused');
select is(pg_temp.state(format('update app.web_order_origins set base_path = %L where id = %L', '/x', (select origin_a from fx))), '23514',
  'an update is checked too');

-- 4. The origin stays unique whatever its path -------------------------------------------------------------------------

select is(pg_temp.state('insert into app.web_order_origins (tenant_id, brand_id, origin, modes, base_path) select tenant_a, brand_a, ''https://order.brand-384.test'', array[''delivery''], ''/other/'' from fx'),
  '23505', 'one origin serves one brand, even under another path');

-- 5. Privileges ----------------------------------------------------------------------------------------------------------

select is((select string_agg(r || ':' || p, ', ' order by r, p) from (values ('anon'), ('authenticated')) as x (r)
    cross join (values ('select'), ('insert'), ('update'), ('delete')) as y (p)
    where has_table_privilege(r, 'app.web_order_origins', p)
       or case when p = 'delete' then false else has_column_privilege(r, 'app.web_order_origins', 'base_path', p) end),
  null, 'no API role reads or writes the origins or their paths');
select is((select string_agg(r, ', ' order by r) from (values ('anon'), ('authenticated')) as x (r)
    where has_function_privilege(r, 'app.table_web_link(uuid,text)', 'execute')),
  null, 'the link function stays internal');

select * from finish();
rollback;
