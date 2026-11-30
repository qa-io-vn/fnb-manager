-- A store's delivery zones and delivery as an order type (ADR-078, migration delivery_zones): the table's bounds, who
-- reads and writes it, and what the customer menu says about delivery.
-- Techniques: boundary values of every field (the name 60, 61 and empty; 0, 1, 50 and 51 areas, an area of 60 and 61,
-- the same area twice in another case; the fee -1, 0, 1,000,000, 1,000,001 and 1.5; free_from null and 0; the minimum
-- -1 and 0; the minutes 4, 5, 240 and 241); a uniqueness case (two active zones of one name, an inactive one beside
-- them); a decision table of readers and writers by role and scope (an owner, a manager of the store, a manager of
-- another store, staff, a viewer, another tenant's owner, a customer, anon) for select, insert, update and delete;
-- the keys that never move; equivalence partitions of the customer menu's delivery (no delivery type, delivery without
-- an active zone, delivery with zones, closed now) and of the items offered for delivery; the menu version moving with
-- a zone; the default order types of a new item.
begin;
select plan(54);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000032301'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000032302'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000032301'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000032302'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000032301'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000032302'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000032303'::uuid as store_a3,
  'ffffffff-ffff-4fff-8fff-000000032309'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032301'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032302'::uuid as brand_b,
  '99999999-9999-4999-8999-000000032301'::uuid as app_a,
  'eeeeeeee-eeee-4eee-8eee-000000032301'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000032302'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000032303'::uuid as manager_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000032304'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000032305'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000032306'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000032311'::uuid as cust_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032351'), ('item_all', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032301'), ('s1', 'bbbbbbbb-bbbb-4bbb-8bbb-000000032311'),
  ('item_ta', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032302'), ('s2', 'bbbbbbbb-bbbb-4bbb-8bbb-000000032312'),
  ('z1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032361'), ('z2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032362'), ('z_off', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032363'),
  ('z_a2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032364'), ('z_a3_off', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032365'), ('z_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032366');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'delivery-323-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.owner_u, '{}'::jsonb), (fx.manager_a1_u, '{}'::jsonb), (fx.manager_a2_u, '{}'::jsonb), (fx.staff_u, '{}'::jsonb), (fx.viewer_u, '{}'::jsonb),
  (fx.owner_b_u, '{}'::jsonb), (fx.cust_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a))
) as u (id, meta);
insert into public.tenants (id, slug, name)
select tenant_a, 'delivery-323-a', 'Delivery 323 A' from fx union all
select tenant_b, 'delivery-323-b', 'Delivery 323 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'delivery-323-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'delivery-323-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 't323-a1', 'dz-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 't323-a2', 'dz-2', 'Synthetic store A2'),
  (fx.store_a3, fx.tenant_a, fx.account_a, 't323-a3', 'dz-3', 'Synthetic store A3'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 't323-b1', 'dz-9', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, manager_a1_u, 'manager'::public.tenant_role, array[store_a1] from fx union all
select tenant_a, manager_a2_u, 'manager'::public.tenant_role, array[store_a2] from fx union all
select tenant_a, staff_u, 'staff'::public.tenant_role, array[store_a1] from fx union all
select tenant_a, viewer_u, 'viewer'::public.tenant_role, null::uuid[] from fx union all
select tenant_b, owner_b_u, 'owner'::public.tenant_role, null::uuid[] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2, store_a3] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-323-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id) select tenant_a, app_a, 'syn-zalo-323', cust_u from fx;
-- A1 delivers with zones; A2 takes table and takeaway only; A3 has delivery on but its only zone off
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required)
select store_a1, tenant_a, 'native', true, array['table', 'takeaway', 'delivery'], array['counter'], false from fx union all
select store_a2, tenant_a, 'native', true, array['table', 'takeaway'], array['counter'], false from fx union all
select store_a3, tenant_a, 'native', true, array['takeaway', 'delivery'], array['counter'], false from fx;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select pg_temp.id('item_all'), tenant_a, brand_a, pg_temp.id('cat'), 'Cà phê sữa', true, array['table', 'takeaway', 'delivery'] from fx union all
select pg_temp.id('item_ta'), tenant_a, brand_a, pg_temp.id('cat'), 'Bánh mì', false, array['table', 'takeaway'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id('s1'), tenant_a, brand_a, pg_temp.id('item_all'), null, 30000, 10, true from fx union all
select pg_temp.id('s2'), tenant_a, brand_a, pg_temp.id('item_ta'), null, 20000, 10, true from fx;
insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes, active, sort_order)
select pg_temp.id('z1'), tenant_a, store_a1, 'Khu gần', array['Phường Một', 'Đường Số Hai'], 15000, 200000, 50000, 25, true, 20 from fx union all
select pg_temp.id('z2'), tenant_a, store_a1, 'Cả khu', array['Khu dân cư'], 0, null, 0, 20, true, 10 from fx union all
select pg_temp.id('z_off'), tenant_a, store_a1, 'Đã tắt', array['Khu Năm'], 15000, null, 0, 30, false, 5 from fx union all
select pg_temp.id('z_a2'), tenant_a, store_a2, 'Khu A2', array['Khu Sáu'], 15000, null, 0, 30, true, 10 from fx union all
select pg_temp.id('z_a3_off'), tenant_a, store_a3, 'Khu A3', array['Khu Bảy'], 15000, null, 0, 30, false, 10 from fx union all
select pg_temp.id('z_b'), tenant_b, store_b1, 'Khu B', array['Khu Tám'], 15000, null, 0, 30, true, 10 from fx;

create function pg_temp.at(p_text text) returns timestamptz language sql immutable as $$ select (p_text || '+07')::timestamptz $$;
-- a statement as the database owner: ok or the SQLSTATE
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
-- an insert of a zone at A1 with one column replaced
create function pg_temp.zone_sql(p_column text, p_value text) returns text language sql stable as $$
  select format('insert into public.delivery_zones (tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes, active) values (%L, %L, %s, %s, %s, %s, %s, %s, false)',
    (select tenant_a from fx), (select store_a1 from fx),
    case when p_column = 'name' then p_value else quote_literal('Khu thử ' || gen_random_uuid()) end,
    case when p_column = 'area_names' then p_value else 'array[''Khu thử'']' end,
    case when p_column = 'fee' then p_value else '0' end,
    case when p_column = 'free_from' then p_value else 'null' end,
    case when p_column = 'min_order' then p_value else '0' end,
    case when p_column = 'eta_minutes' then p_value else '30' end);
$$;
-- one statement as a member (role authenticated with their claims): ok:<rows> or the SQLSTATE
create function pg_temp.as_user(p_user uuid, p_sql text) returns text language plpgsql as $$
declare
  v text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce((select jsonb_build_object('kind', 'customer', 'tenant_id', l.tenant_id) from app.customer_logins l where l.user_id = p_user), '{}'::jsonb))::text, true);
  set local role authenticated;
  begin
    execute p_sql into v;
    v := 'ok:' || coalesce(v, 'null');
  exception when others then
    v := sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
grant execute on function pg_temp.id(text) to authenticated, anon;
create function pg_temp.menu(p_code text, p_type text, p_at text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', (select cust_u from fx), 'role', 'authenticated',
    'app_metadata', jsonb_build_object('kind', 'customer', 'tenant_id', (select tenant_a from fx)))::text, true);
  begin
    v := app.customer_menu(p_code, p_type, pg_temp.at(p_at));
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;

-- 1. Bounds -----------------------------------------------------------------------------------------------------------

select is(pg_temp.try(pg_temp.zone_sql('name', quote_literal(repeat('n', 60)))), 'ok', 'a name of 60 characters is taken');
select is(pg_temp.try(pg_temp.zone_sql('name', quote_literal(repeat('n', 61)))), '23514', 'a name of 61 is refused');
select is(pg_temp.try(pg_temp.zone_sql('name', '''''')), '23514', 'an empty name is refused');
select is(pg_temp.try(pg_temp.zone_sql('name', ''' Khu'' ')), '23514', 'a name with a leading space is refused');
select is(pg_temp.try(pg_temp.zone_sql('area_names', '''{}''::text[]')), '23514', 'no area is refused');
select is(pg_temp.try(pg_temp.zone_sql('area_names', 'array(select ''Khu '' || g from generate_series(1, 50) g)')), 'ok', '50 areas are taken');
select is(pg_temp.try(pg_temp.zone_sql('area_names', 'array(select ''Khu '' || g from generate_series(1, 51) g)')), '23514', '51 areas are refused');
select is(pg_temp.try(pg_temp.zone_sql('area_names', format('array[%L]', repeat('a', 60)))), 'ok', 'an area of 60 characters is taken');
select is(pg_temp.try(pg_temp.zone_sql('area_names', format('array[%L]', repeat('a', 61)))), '23514', 'an area of 61 is refused');
select is(pg_temp.try(pg_temp.zone_sql('area_names', 'array[''Phường Một'', ''phường một'']')), '23514', 'the same area twice in another case is refused');
select is(pg_temp.try(pg_temp.zone_sql('area_names', format('array[%L]', E'Khu\nHai'))), '23514', 'an area on two lines is refused');
select is(pg_temp.try(pg_temp.zone_sql('fee', '-1')), '23514', 'a fee of -1 is refused');
select is(pg_temp.try(pg_temp.zone_sql('fee', '0')), 'ok', 'a fee of 0 (free delivery) is taken');
select is(pg_temp.try(pg_temp.zone_sql('fee', '1000000')), 'ok', 'a fee of 1,000,000 is taken');
select is(pg_temp.try(pg_temp.zone_sql('fee', '1000001')), '23514', 'a fee of 1,000,001 is refused');
select is(pg_temp.try(pg_temp.zone_sql('fee', '1500.5')), '23514', 'a fee with a fraction of a đồng is refused');
select is(pg_temp.try(pg_temp.zone_sql('free_from', '0')), 'ok', 'free_from 0 is taken (always free)');
select is(pg_temp.try(pg_temp.zone_sql('min_order', '-1')), '23514', 'a minimum of -1 is refused');
select is(pg_temp.try(pg_temp.zone_sql('eta_minutes', '4')), '23514', '4 minutes are refused');
select is(pg_temp.try(pg_temp.zone_sql('eta_minutes', '5')), 'ok', '5 minutes are taken');
select is(pg_temp.try(pg_temp.zone_sql('eta_minutes', '240')), 'ok', '240 minutes are taken');
select is(pg_temp.try(pg_temp.zone_sql('eta_minutes', '241')), '23514', '241 minutes are refused');
select is(pg_temp.try(format('insert into public.delivery_zones (tenant_id, store_id, name, area_names) values (%L, %L, ''khu gần'', array[''Khu Chín''])',
  (select tenant_a from fx), (select store_a1 from fx))), '23505', 'two active zones of one store cannot share a name, whatever the case');
select is(pg_temp.try(format('insert into public.delivery_zones (tenant_id, store_id, name, area_names, active) values (%L, %L, ''Đã tắt'', array[''Khu Chín''], true)',
  (select tenant_a from fx), (select store_a1 from fx))), 'ok', 'an inactive zone''s name may be taken by an active one');
select is(pg_temp.try(format('insert into public.delivery_zones (tenant_id, store_id, name, area_names) values (%L, %L, ''Khu lạ'', array[''Khu Chín''])',
  (select tenant_b from fx), (select store_a1 from fx))), '23503', 'a zone of another tenant''s store is refused by the keys');
select is(pg_temp.try(format('update public.delivery_zones set store_id = %L where id = %L', (select store_a2 from fx), pg_temp.id('z1'))), '22023',
  'a zone never moves to another store');

-- 2. Who reads and writes -------------------------------------------------------------------------------------------

create function pg_temp.reads(p_user uuid) returns text language sql as $$
  select pg_temp.as_user(p_user, format('select count(*) filter (where store_id = %L) || ''/'' || count(*) filter (where store_id = %L) || ''/'' || count(*) filter (where store_id = %L) from public.delivery_zones where id = any (%L::uuid[])',
    (select store_a1 from fx), (select store_a2 from fx), (select store_b1 from fx),
    array[pg_temp.id('z1'), pg_temp.id('z2'), pg_temp.id('z_off'), pg_temp.id('z_a2'), pg_temp.id('z_b')]));
$$;
select is(pg_temp.reads((select owner_u from fx)), 'ok:3/1/0', 'the owner reads every zone of the tenant');
select is(pg_temp.reads((select manager_a1_u from fx)), 'ok:3/0/0', 'a manager of A1 reads A1''s zones');
select is(pg_temp.reads((select staff_u from fx)), 'ok:3/0/0', 'staff of A1 read A1''s zones');
select is(pg_temp.reads((select viewer_u from fx)), 'ok:3/1/0', 'a viewer reads them');
select is(pg_temp.reads((select owner_b_u from fx)), 'ok:0/0/1', 'another tenant''s owner reads only theirs');
select is(pg_temp.reads((select cust_u from fx)), 'ok:0/0/0', 'a customer reads no zone directly');
select is(pg_temp.as_user((select manager_a1_u from fx), format('with x as (insert into public.delivery_zones (tenant_id, store_id, name, area_names) values (%L, %L, ''Khu mới'', array[''Khu Mười'']) returning 1) select count(*) from x',
  (select tenant_a from fx), (select store_a1 from fx))), 'ok:1', 'a manager of A1 adds a zone at A1');
select is(pg_temp.as_user((select manager_a1_u from fx), format('with x as (insert into public.delivery_zones (tenant_id, store_id, name, area_names) values (%L, %L, ''Khu mới'', array[''Khu Mười'']) returning 1) select count(*) from x',
  (select tenant_a from fx), (select store_a2 from fx))), '42501', 'but not at A2');
select is(pg_temp.as_user((select staff_u from fx), format('with x as (insert into public.delivery_zones (tenant_id, store_id, name, area_names) values (%L, %L, ''Khu nhân viên'', array[''Khu Mười'']) returning 1) select count(*) from x',
  (select tenant_a from fx), (select store_a1 from fx))), '42501', 'staff add no zone');
select is(pg_temp.as_user((select viewer_u from fx), format('with x as (insert into public.delivery_zones (tenant_id, store_id, name, area_names) values (%L, %L, ''Khu xem'', array[''Khu Mười'']) returning 1) select count(*) from x',
  (select tenant_a from fx), (select store_a1 from fx))), '42501', 'a viewer adds no zone');
select is(pg_temp.as_user((select owner_u from fx), format('with x as (update public.delivery_zones set fee = 12000, min_order = 0 where id = %L returning 1) select count(*) from x', pg_temp.id('z1'))),
  'ok:1', 'the owner changes a zone''s fee and minimum');
select is(pg_temp.as_user((select manager_a2_u from fx), format('with x as (update public.delivery_zones set active = false where id = %L returning 1) select count(*) from x', pg_temp.id('z1'))),
  'ok:0', 'a manager of A2 changes nothing at A1');
select is(pg_temp.as_user((select staff_u from fx), format('with x as (update public.delivery_zones set active = false where id = %L returning 1) select count(*) from x', pg_temp.id('z1'))),
  'ok:0', 'staff switch no zone off');
select is(pg_temp.as_user((select owner_b_u from fx), format('with x as (update public.delivery_zones set active = false where id = %L returning 1) select count(*) from x', pg_temp.id('z1'))),
  'ok:0', 'another tenant''s owner changes nothing');
select is(pg_temp.as_user((select owner_u from fx), format('with x as (delete from public.delivery_zones where id = %L returning 1) select count(*) from x', pg_temp.id('z_off'))),
  '42501', 'nobody deletes a zone: it is switched off');
select is(pg_temp.as_user((select owner_u from fx), format('with x as (update public.delivery_zones set tenant_id = tenant_id where id = %L returning 1) select count(*) from x', pg_temp.id('z1'))),
  '42501', 'the keys are not writable');
select ok(not has_table_privilege('anon', 'public.delivery_zones', 'select'), 'anon reads no zone');

-- 3. The customer menu -----------------------------------------------------------------------------------------------

-- the zones the tests above added are switched off, so A1 keeps its two fixture zones active
update public.delivery_zones set active = false where store_id = (select store_a1 from fx) and id not in (pg_temp.id('z1'), pg_temp.id('z2'));

select is(pg_temp.menu('dz-1', 'delivery', '2026-12-01 10:00') -> 'delivery' -> 'offered', 'true'::jsonb, 'A1 offers delivery');
select is(pg_temp.menu('dz-1', 'delivery', '2026-12-01 10:00') -> 'delivery' -> 'zones',
  jsonb_build_array(
    jsonb_build_object('id', pg_temp.id('z2'), 'name', 'Cả khu', 'area_names', jsonb_build_array('Khu dân cư'), 'fee', 0, 'free_from', null, 'min_order', 0, 'eta_minutes', 20),
    jsonb_build_object('id', pg_temp.id('z1'), 'name', 'Khu gần', 'area_names', jsonb_build_array('Phường Một', 'Đường Số Hai'), 'fee', 12000, 'free_from', 200000, 'min_order', 0, 'eta_minutes', 25)),
  'the customer reads A1''s active zones in the owner''s order, with their fee, free_from, minimum and minutes, never the one switched off');
select is(pg_temp.menu('dz-1', 'delivery', '2026-12-01 10:00') -> 'delivery' -> 'ordering' ->> 'accepting', 'true', 'and that it takes deliveries now');
select is(pg_temp.menu('dz-1', 'delivery', '2026-12-01 23:00') -> 'delivery' -> 'ordering' ->> 'reason', 'closed_now', 'after closing: closed_now');
select is(
  (select string_agg(i ->> 'name', ',' order by i ->> 'name') from jsonb_array_elements(pg_temp.menu('dz-1', 'delivery', '2026-12-01 10:00') -> 'categories' -> 0 -> 'items') i),
  'Cà phê sữa', 'the delivery menu lists the items offered for delivery');
select is(pg_temp.menu('dz-1', 'delivery', '2026-12-01 10:00') -> 'unavailable_items', jsonb_build_array(pg_temp.id('item_ta')), 'an item not offered for delivery is unavailable');
select is(pg_temp.menu('dz-2', null, '2026-12-01 10:00') -> 'delivery', jsonb_build_object('offered', false, 'zones', '[]'::jsonb) || jsonb_build_object('ordering', pg_temp.menu('dz-2', 'delivery', '2026-12-01 10:00') -> 'ordering'),
  'A2 without delivery offers none and shows no zone');
select is(pg_temp.menu('dz-3', null, '2026-12-01 10:00') -> 'delivery' -> 'offered', 'false'::jsonb, 'A3 with delivery on but no active zone offers none');
select is(pg_temp.menu('dz-9', 'delivery', '2026-12-01 10:00') ->> 'error', '22023', 'another tenant''s store from this app: 22023');
insert into public.menu_items (tenant_id, brand_id, category_id, name) select tenant_a, brand_a, pg_temp.id('cat'), 'Món mới' from fx;
select is((select order_types from public.menu_items where name = 'Món mới' and brand_id = (select brand_a from fx)), array['table', 'takeaway', 'delivery'],
  'a new item is offered for the three order types, delivery at its size price');
create temp table v_before as select app.menu_version((select brand_a from fx)) as v;
update public.delivery_zones set eta_minutes = 40 where id = pg_temp.id('z2');
select ok(app.menu_version((select brand_a from fx)) > (select v from v_before), 'changing a zone moves the brand''s menu version, so the app reads the new zones');

select * from finish();
rollback;
