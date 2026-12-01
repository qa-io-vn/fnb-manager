-- The menu editor, saving an item (ADR-080, screens 19 to 22): manager_save_menu_item.
-- Techniques: a decision table of role and scope (owner, manager, store-limited manager and owner, staff, viewer, other
-- tenant, customer, no session); equivalence partitions and boundaries of every field (names 0/60/61, one line, bidi,
-- descriptions 200/201 with links and phone numbers, marks, sizes 0/1/10/11, prices 0/1/100,000,000/100,000,001 and a
-- fraction, labels and defaults); state transitions of an item (new -> saved -> changed -> moved) with replay and stale
-- versions; the price log written once per real change and never for an unchanged price; error guessing (a swap of two
-- labels, another brand's ids, an upload that never happened, markup).
begin;
select plan(101);

-- The shared fixture of the menu editor suites (338 to 341): two tenants; brand A over stores A1 and A2 (A1 native,
-- open all day, taking table and takeaway orders paid at the counter), brand B over B1; an owner and a manager of every
-- store, a manager and an owner of A1 only (not of the whole brand), staff of A1, a viewer, tenant B's owner, two
-- customers of A and one of B; brand A's menu: a coffee in one size, a milk tea M/L offering a topping group 0..2 with
-- two toppings, a bread; brand B's item.
create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-0000000338a1'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-0000000338b1'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-0000000338a1'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-0000000338b1'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-0000000338a1'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-0000000338a2'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-0000000338b1'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-0000000338a1'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-0000000338b1'::uuid as brand_b,
  '99999999-9999-4999-8999-0000000338a1'::uuid as app_a,
  '99999999-9999-4999-8999-0000000338b1'::uuid as app_b,
  'eeeeeeee-eeee-4eee-8eee-000000033801'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000033802'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000033803'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000033804'::uuid as owner_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000033805'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000033806'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000033807'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000033811'::uuid as cust1_u,
  'eeeeeeee-eeee-4eee-8eee-000000033812'::uuid as cust2_u,
  'eeeeeeee-eeee-4eee-8eee-000000033819'::uuid as custb_u,
  timestamptz '2026-11-25 10:00:00+07' as noon;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat_drink', 'aaaaaaaa-aaaa-4aaa-8aaa-000000033851'), ('cat_food', 'aaaaaaaa-aaaa-4aaa-8aaa-000000033852'), ('cat_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000033853'),
  ('item_cf', 'aaaaaaaa-aaaa-4aaa-8aaa-000000033801'), ('item_ts', 'aaaaaaaa-aaaa-4aaa-8aaa-000000033802'), ('item_bm', 'aaaaaaaa-aaaa-4aaa-8aaa-000000033803'),
  ('item_bb', 'aaaaaaaa-aaaa-4aaa-8aaa-000000033809'),
  ('cf', 'bbbbbbbb-bbbb-4bbb-8bbb-000000033811'), ('ts_m', 'bbbbbbbb-bbbb-4bbb-8bbb-000000033812'), ('ts_l', 'bbbbbbbb-bbbb-4bbb-8bbb-000000033813'),
  ('bm', 'bbbbbbbb-bbbb-4bbb-8bbb-000000033814'), ('bb', 'bbbbbbbb-bbbb-4bbb-8bbb-000000033819'),
  ('g_top', 'cccccccc-cccc-4ccc-8ccc-000000033821'), ('g_b', 'cccccccc-cccc-4ccc-8ccc-000000033829'),
  ('top_tc', 'dddddddd-dddd-4ddd-8ddd-000000033831'), ('top_th', 'dddddddd-dddd-4ddd-8ddd-000000033832'), ('top_b', 'dddddddd-dddd-4ddd-8ddd-000000033839'),
  ('table_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000033841');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'menu-338-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from fx cross join lateral (values
  (fx.owner_u, null::uuid), (fx.manager_u, null), (fx.manager_a1_u, null), (fx.owner_a1_u, null), (fx.staff_u, null), (fx.viewer_u, null),
  (fx.owner_b_u, null), (fx.cust1_u, fx.tenant_a), (fx.cust2_u, fx.tenant_a), (fx.custb_u, fx.tenant_b)
) as u (id, tenant);
insert into public.tenants (id, slug, name)
select tenant_a, 'menu-338-a', 'Menu 338 A' from fx union all
select tenant_b, 'menu-338-b', 'Menu 338 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'menu-338-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'menu-338-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 'm338-a1', 'ma-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 'm338-a2', 'ma-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 'm338-b1', 'mb-1', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select fx.tenant_a, m.user_id, m.role::public.tenant_role, m.store_ids
from fx cross join lateral (values
  (fx.owner_u, 'owner', null::uuid[]), (fx.manager_u, 'manager', null), (fx.manager_a1_u, 'manager', array[fx.store_a1]),
  (fx.owner_a1_u, 'owner', array[fx.store_a1]), (fx.staff_u, 'staff', array[fx.store_a1]), (fx.viewer_u, 'viewer', null)
) as m (user_id, role, store_ids)
union all
select tenant_b, owner_b_u, 'owner', null from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-338-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-338-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-338-1', cust1_u from fx union all
select tenant_a, app_a, 'syn-zalo-338-2', cust2_u from fx union all
select tenant_b, app_b, 'syn-zalo-338-9', custb_u from fx;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required)
select store_a1, tenant_a, 'native', true, array['table', 'takeaway'], array['counter'], false from fx union all
select store_b1, tenant_b, 'native', true, array['table'], array['counter'], false from fx;
insert into public.store_tables (id, tenant_id, store_id, label) select pg_temp.id('table_a1'), tenant_a, store_a1, 'Bàn 1' from fx;

insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
select pg_temp.id('cat_drink'), tenant_a, brand_a, 'Đồ uống', 10 from fx union all
select pg_temp.id('cat_food'), tenant_a, brand_a, 'Đồ ăn', 20 from fx union all
select pg_temp.id('cat_b'), tenant_b, brand_b, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, sort_order, counts_for_stamps, order_types)
select pg_temp.id(v.item), fx.tenant_a, fx.brand_a, pg_temp.id(v.cat), v.name, v.sort, v.stamps, array['table', 'takeaway']
from fx cross join lateral (values
  ('item_cf', 'cat_drink', 'Cà phê', 10, true), ('item_ts', 'cat_drink', 'Trà sữa', 20, true), ('item_bm', 'cat_food', 'Bánh mì', 10, false)
) as v (item, cat, name, sort, stamps)
union all
select pg_temp.id('item_bb'), tenant_b, brand_b, pg_temp.id('cat_b'), 'Món B', 10, true, array['table'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id(v.size), fx.tenant_a, fx.brand_a, pg_temp.id(v.item), v.label, v.price, v.sort, v.dflt
from fx cross join lateral (values
  ('cf', 'item_cf', null, 29000, 10, true), ('ts_m', 'item_ts', 'M', 35000, 10, true), ('ts_l', 'item_ts', 'L', 42000, 20, false),
  ('bm', 'item_bm', null, 30000, 10, true)
) as v (size, item, label, price, sort, dflt)
union all
select pg_temp.id('bb'), tenant_b, brand_b, pg_temp.id('item_bb'), null, 20000, 10, true from fx;
insert into public.menu_option_groups (id, tenant_id, brand_id, name, min_select, max_select, sort_order)
select pg_temp.id('g_top'), tenant_a, brand_a, 'Topping', 0, 2, 10 from fx union all
select pg_temp.id('g_b'), tenant_b, brand_b, 'Topping B', 0, 1, 10 from fx;
insert into public.menu_options (id, tenant_id, brand_id, group_id, name, price_delta, sort_order)
select pg_temp.id('top_tc'), tenant_a, brand_a, pg_temp.id('g_top'), 'Trân châu', 5000, 10 from fx union all
select pg_temp.id('top_th'), tenant_a, brand_a, pg_temp.id('g_top'), 'Thạch', 0, 20 from fx union all
select pg_temp.id('top_b'), tenant_b, brand_b, pg_temp.id('g_b'), 'Topping B', 1000, 10 from fx;
insert into public.menu_item_option_groups (tenant_id, brand_id, item_id, group_id, sort_order)
select tenant_a, brand_a, pg_temp.id('item_ts'), pg_temp.id('g_top'), 10 from fx;

-- Helpers. A call as a member or a customer answers its JSON or {"error": SQLSTATE}; the claims are cleared after.
create function pg_temp.claims(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', case when p_user is null then '' else jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce((select jsonb_build_object('kind', 'customer', 'tenant_id', l.tenant_id) from app.customer_logins l where l.user_id = p_user), '{}'::jsonb))::text end, true);
$$;
create function pg_temp.call(p_user uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform pg_temp.claims(p_user);
  begin
    execute p_sql into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
-- The outcome of a statement run as the API role authenticated: rows:<n> for a command, the first column for a query,
-- or the SQLSTATE.
create function pg_temp.as_user(p_user uuid, p_statement text) returns text language plpgsql as $$
declare
  v_value text;
  v_rows integer;
begin
  perform pg_temp.claims(p_user);
  perform set_config('role', 'authenticated', true);
  begin
    if p_statement ~* '^\s*select' then
      execute p_statement into v_value;
      v_value := coalesce(v_value, 'null');
    else
      execute p_statement;
      get diagnostics v_rows = row_count;
      v_value := 'rows:' || v_rows;
    end if;
  exception when others then
    v_value := sqlstate;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return v_value;
end;
$$;
-- An item as the save takes it, from the item as it stands; a size as the save takes it.
create function pg_temp.item(p_item text) returns jsonb language sql stable as $$
  select (app.menu_item_state(pg_temp.id(p_item)) - 'sizes') || jsonb_build_object(
    'id', pg_temp.id(p_item),
    'brand_id', (select i.brand_id from public.menu_items i where i.id = pg_temp.id(p_item)),
    'sizes', (select jsonb_agg(s.v - 'active' order by s.n) from jsonb_array_elements(app.menu_item_state(pg_temp.id(p_item)) -> 'sizes') with ordinality as s (v, n)));
$$;
create function pg_temp.version(p_item text) returns integer language sql stable as $$ select i.version from public.menu_items i where i.id = pg_temp.id(p_item) $$;
create function pg_temp.save_item(p_user uuid, p_item jsonb, p_version integer) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_save_menu_item(%L::jsonb, %s, %L)', p_item, coalesce(p_version::text, 'null'), (select noon from fx)));
$$;
create function pg_temp.save_group(p_user uuid, p_group jsonb, p_version integer) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_save_menu_group(%L::jsonb, %s, %L)', p_group, coalesce(p_version::text, 'null'), (select noon from fx)));
$$;
create function pg_temp.save_toppings(p_user uuid, p_group jsonb, p_version integer) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_save_toppings(%L::jsonb, %s, %L)', p_group, coalesce(p_version::text, 'null'), (select noon from fx)));
$$;
create function pg_temp.toppings(p_group text) returns jsonb language sql stable as $$
  select (app.menu_toppings_state(pg_temp.id(p_group)) - 'options') || jsonb_build_object(
    'id', pg_temp.id(p_group),
    'brand_id', (select g.brand_id from public.menu_option_groups g where g.id = pg_temp.id(p_group)),
    'options', coalesce((select jsonb_agg(o.v order by o.n) from jsonb_array_elements(app.menu_toppings_state(pg_temp.id(p_group)) -> 'options') with ordinality as o (v, n)), '[]'::jsonb));
$$;
create function pg_temp.group_version(p_group text) returns integer language sql stable as $$ select g.version from public.menu_option_groups g where g.id = pg_temp.id(p_group) $$;
create function pg_temp.log_count(p_brand uuid) returns integer language sql stable as $$ select count(*)::integer from public.menu_price_changes c where c.brand_id = p_brand $$;

-- A new item as the editor sends it.
create function pg_temp.new_item(p_id text, p_name text, p_sizes jsonb, p_extra jsonb default '{}'::jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('id', p_id, 'brand_id', (select brand_a from fx), 'category_id', pg_temp.id('cat_drink'), 'name', p_name, 'name_en', null,
    'description', null, 'description_en', null, 'labels', '[]'::jsonb, 'photo_path', null, 'visible', true, 'in_app', true, 'counts_for_stamps', true,
    'order_types', '["table", "takeaway"]'::jsonb, 'sizes', p_sizes, 'option_group_ids', '[]'::jsonb) || p_extra;
$$;
create function pg_temp.size(p_id text, p_label text, p_price numeric, p_default boolean default false, p_label_en text default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', p_id, 'label', p_label, 'label_en', p_label_en, 'price', p_price, 'is_default', p_default);
$$;
create function pg_temp.err(p_answer jsonb) returns text language sql immutable as $$ select coalesce(p_answer ->> 'error', p_answer ->> 'state') $$;

-- 1. Who may save (a decision table of role and scope; the request is the coffee as it stands, so a permitted save is a replay)
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf'), 1) ->> 'replayed', 'true', 'an owner with every store saves an item (the same item again is a replay)');
select is(pg_temp.save_item((select manager_u from fx), pg_temp.item('item_cf'), 1) ->> 'state', 'saved', 'a manager with every store of the brand saves an item');
select is(pg_temp.err(pg_temp.save_item((select manager_a1_u from fx), pg_temp.item('item_cf'), 1)), '42501', 'a manager of one of the brand''s two stores is refused');
select is(pg_temp.err(pg_temp.save_item((select owner_a1_u from fx), pg_temp.item('item_cf'), 1)), '42501', 'an owner limited to one of the two stores is refused');
select is(pg_temp.err(pg_temp.save_item((select staff_u from fx), pg_temp.item('item_cf'), 1)), '42501', 'staff never edit the menu');
select is(pg_temp.err(pg_temp.save_item((select viewer_u from fx), pg_temp.item('item_cf'), 1)), '42501', 'a viewer is refused');
select is(pg_temp.err(pg_temp.save_item((select owner_b_u from fx), pg_temp.item('item_cf'), 1)), '42501', 'another tenant''s owner is refused');
select is(pg_temp.save_item((select owner_b_u from fx), pg_temp.item('item_cf') || jsonb_build_object('brand_id', (select brand_b from fx)), 1) ->> 'refusal',
  'item_unknown', 'an item of another brand named under the caller''s own brand is unknown, and nothing of it is answered');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('brand_id', (select brand_b from fx)), 1)), '42501',
  'an owner of tenant A cannot write into tenant B''s brand');
select is(pg_temp.err(pg_temp.save_item((select cust1_u from fx), pg_temp.item('item_cf'), 1)), '42501', 'a customer session is refused');
select is(pg_temp.err(pg_temp.save_item(null, pg_temp.item('item_cf'), 1)), '42501', 'a call without a session is refused');
select is(pg_temp.err(pg_temp.save_item((select staff_u from fx), pg_temp.item('item_cf') || '{"price": 1}'::jsonb, 1)), '22023',
  'a malformed request is refused 22023 before anything is looked up, whoever calls');

-- 2. Malformed requests (equivalence partitions and boundaries; 22023, nothing written)
create temp table bad (n serial, payload jsonb, version integer, label text);
insert into bad (payload, version, label)
select pg_temp.item('item_cf') || v.patch, coalesce(v.version, 1), v.label
from (values
  ('{"price": 1}'::jsonb, null::integer, 'an unknown key'),
  ('{"__proto__": {}}', null, 'a __proto__ key'),
  ('{"name": ""}', null, 'an empty name'),
  ('{"name": "   "}', null, 'a name of spaces only'),
  (jsonb_build_object('name', repeat('a', 61)), null, 'a name of 61 characters'),
  (jsonb_build_object('name', 'Cà' || chr(10) || 'phê'), null, 'a name on two lines'),
  (jsonb_build_object('name', 'Cà phê' || U&'\202E'), null, 'a name with a right-to-left override'),
  (jsonb_build_object('name_en', repeat('a', 61)), null, 'an English name of 61 characters'),
  ('{"name": 7}', null, 'a name that is not text'),
  ('{"description_en": "see www.example.com"}', null, 'an English description with a link'),
  ('{"description": "gọi 0901 234 567"}', null, 'a description with a phone number'),
  (jsonb_build_object('description', repeat('d', 201)), null, 'a description of 201 characters'),
  ('{"labels": ["hot"]}', null, 'an unknown mark'),
  ('{"labels": ["new", "new"]}', null, 'a mark twice'),
  ('{"labels": "new"}', null, 'marks that are not a list'),
  ('{"sizes": []}', null, 'no size'),
  ('{"visible": "yes"}', null, 'a switch that is not a boolean'),
  ('{"order_types": []}', null, 'no order type'),
  ('{"order_types": ["bike"]}', null, 'an unknown order type'),
  ('{"photo_path": "https://example.com/a.jpg"}', null, 'a photo that is not a path of the bucket'),
  ('{"id": "not-a-uuid"}', null, 'an id that is not a UUID'),
  ('{"option_group_ids": ["cccccccc-cccc-4ccc-8ccc-000000033821", "cccccccc-cccc-4ccc-8ccc-000000033821"]}', null, 'a topping group twice'),
  ('{}', -1, 'a negative version')
) as v (patch, version, label);
insert into bad (payload, version, label)
select pg_temp.item('item_cf') - 'name_en', 1, 'a missing key';
insert into bad (payload, version, label)
select pg_temp.item('item_ts') || jsonb_build_object('sizes', v.sizes), 1, v.label
from (values
  (jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033812', 'M', 0)), 'a price of 0'),
  (jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033812', 'M', 100000001)), 'a price of 100,000,001'),
  (jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033812', 'M', 35000.5)), 'a price with a fraction'),
  (jsonb_build_array(jsonb_build_object('id', 'bbbbbbbb-bbbb-4bbb-8bbb-000000033812', 'label', 'M', 'label_en', null, 'price', '35000', 'is_default', true)), 'a price as text'),
  (jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033812', 'M', 35000), pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033813', null, 42000)), 'two sizes, one without a label'),
  (jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033812', 'M', 35000), pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033813', 'm', 42000)), 'two sizes with one label in two cases'),
  (jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033812', 'M', 35000, true), pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033813', 'L', 42000, true)), 'two default sizes'),
  (jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033812', 'M', 35000), pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033812', 'L', 42000)), 'one size id twice'),
  (jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033812', null, 35000, true, 'Hot')), 'an English label without a label'),
  (jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-000000033812', repeat('s', 21), 35000)), 'a size label of 21 characters'),
  (jsonb_build_array(jsonb_build_object('id', 'bbbbbbbb-bbbb-4bbb-8bbb-000000033812', 'label', 'M', 'label_en', null, 'price', 35000, 'is_default', true, 'active', true)), 'a size with an unknown key'),
  ((select jsonb_agg(pg_temp.size(gen_random_uuid()::text, 'S' || n, 1000)) from generate_series(1, 11) n), 'eleven sizes')
) as v (sizes, label);
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), b.payload, b.version)), '22023', 'refused 22023: ' || b.label) from bad b order by b.n;
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf'), null)), '22023', 'a save without a version is refused');
select is((select name || '/' || version from public.menu_items where id = pg_temp.id('item_cf')), 'Cà phê/1', 'none of the malformed requests wrote anything');

-- 3. A new item: boundaries kept, texts trimmed, the default size, the price log, the place in the group --------------
create temp table s1 as select pg_temp.save_item((select owner_u from fx), pg_temp.new_item('aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1', '  Trà đào  ',
  jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-0000000339b1', 'M', 35000, false, 'M'), pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-0000000339b2', 'L', 42000)),
  jsonb_build_object('name_en', '', 'labels', '["must_try"]'::jsonb, 'description', 'trà, đào, sả')), 0) as r;
select is((select r ->> 'state' || '/' || (r ->> 'replayed') from s1), 'saved/false', 'a new item is saved (version 0 names a new item)');
select is((select r -> 'item' ->> 'name' || '|' || coalesce(r -> 'item' ->> 'name_en', 'null') from s1), 'Trà đào|null', 'texts are trimmed and an empty English name is none');
select is((select (r -> 'item' ->> 'version')::int from s1), 1, 'a new item starts at version 1');
select is((select r -> 'item' -> 'labels' from s1), '["must_try"]'::jsonb, 'the new mark must_try is kept');
select is((select string_agg((s ->> 'label') || ':' || (s ->> 'is_default'), ',') from s1, jsonb_array_elements(r -> 'item' -> 'sizes') s), 'M:true,L:false',
  'without a default the first size is the default, in the order sent');
select is((select sort_order from public.menu_items where id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1'), 30, 'a new item goes to the end of its group');
select is((select string_agg(e ->> 'kind' || ':' || coalesce(e ->> 'size_label', '-') || ':' || (e ->> 'new_price') || ':' || (e ->> 'changed_by'), ',' order by e ->> 'id') from s1, jsonb_array_elements(r -> 'price_changes') e),
  'new_item:M:35000:' || (select owner_u from fx) || ',new_item:L:42000:' || (select owner_u from fx), 'the answer lists the price log rows written: the new item''s prices, by whom');
select is((select count(*)::int from public.menu_price_changes where item_id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1'), 2, 'one log row per price set');
select ok((select (r ->> 'menu_version')::bigint from s1) > 0 and (select (r ->> 'menu_version')::bigint from s1) = app.menu_version((select brand_a from fx)),
  'the answer carries the menu version the save moved');

-- 4. Replay, conflict and real changes (state transitions: new -> saved -> changed; replay and stale version) ----------
create function pg_temp.trada() returns jsonb language sql stable as $$
  select (app.menu_item_state('aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1') - 'sizes') || jsonb_build_object('id', 'aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1', 'brand_id', (select brand_a from fx),
    'sizes', (select jsonb_agg(s.v - 'active' order by s.n) from jsonb_array_elements(app.menu_item_state('aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1') -> 'sizes') with ordinality as s (v, n)));
$$;
create function pg_temp.trada_v() returns integer language sql stable as $$ select version from public.menu_items where id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1' $$;
create function pg_temp.trada_log() returns integer language sql stable as $$ select count(*)::int from public.menu_price_changes where item_id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1' $$;
select is(pg_temp.save_item((select owner_u from fx), pg_temp.new_item('aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1', '  Trà đào  ',
  jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-0000000339b1', 'M', 35000, false, 'M'), pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-0000000339b2', 'L', 42000)),
  jsonb_build_object('name_en', '', 'labels', '["must_try"]'::jsonb, 'description', 'trà, đào, sả')), 0) ->> 'replayed', 'true', 'the same create again (a lost answer) is a replay');
select is(pg_temp.trada_v() || '/' || pg_temp.trada_log(), '1/2', 'a replay writes nothing: no version, no log row');
create temp table stale as select pg_temp.save_item((select manager_u from fx), pg_temp.trada() || '{"name": "Trà đào cam sả"}', 0) as r;
select is((select r ->> 'state' || '/' || (r ->> 'refusal') from stale), 'conflict/conflict', 'a stale version is a conflict');
select is((select r -> 'item' ->> 'name' || '/' || (r -> 'item' ->> 'version') from stale), 'Trà đào/1', 'the conflict answers the item as it stands, unchanged');
create temp table priced as select pg_temp.save_item((select manager_u from fx),
  jsonb_set(pg_temp.trada(), '{sizes,1,price}', '45000'), 1) as r;
select is((select r ->> 'state' || '/' || (r -> 'item' ->> 'version') from priced), 'saved/2', 'a change with the version read is saved and moves the version');
select is((select string_agg(e ->> 'kind' || ':' || (e ->> 'size_label') || ':' || (e ->> 'old_price') || '>' || (e ->> 'new_price'), ',') from priced, jsonb_array_elements(r -> 'price_changes') e),
  'price:L:42000>45000', 'the changed size is logged once with old and new; the unchanged size is not');
select is((select changed_by from public.menu_price_changes where item_id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1' order by id desc limit 1), (select manager_u from fx), 'the log names who changed it');
select is(pg_temp.save_item((select manager_u from fx), pg_temp.trada(), 2) ->> 'replayed', 'true', 'saving the same item again is a replay');
select is(pg_temp.trada_v() || '/' || pg_temp.trada_log(), '2/3', 'and writes no version and no log row');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.trada() || '{"name_en": "Peach tea", "description_en": "tea, peach, lemongrass"}', 2) -> 'price_changes',
  '[]'::jsonb, 'a change of names only writes no price log row');
select is(pg_temp.trada_v() || '/' || pg_temp.trada_log(), '3/3', 'the version moves, the log does not');
-- add a size, then remove one
select is((select string_agg(e ->> 'kind' || ':' || (e ->> 'size_label'), ',') from jsonb_array_elements(pg_temp.save_item((select owner_u from fx),
  jsonb_set(pg_temp.trada(), '{sizes}', (pg_temp.trada() -> 'sizes') || pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-0000000339b3', 'XL', 50000)), 3) -> 'price_changes') e),
  'new_size:XL', 'a size added to an existing item is logged as a new size');
select is(pg_temp.save_item((select owner_u from fx), jsonb_set(pg_temp.trada(), '{sizes}', (pg_temp.trada() -> 'sizes') - 0), 4) ->> 'state', 'saved', 'a size left out of the save is removed');
select is((select count(*)::int from public.menu_item_sizes where item_id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1') || '/' || pg_temp.trada_log(), '2/4',
  'the size row goes; its price log rows stay and no row is written for the removal');
select is((select string_agg(label || ':' || is_default, ',' order by sort_order) from public.menu_item_sizes where item_id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1'), 'L:true,XL:false',
  'the remaining sizes keep their order and the first becomes the default');
-- swap two labels and the default in one save (the unique indexes are never met half way)
select is(pg_temp.save_item((select owner_u from fx), jsonb_set(jsonb_set(jsonb_set(jsonb_set(pg_temp.trada(), '{sizes,0,label}', '"XL"'), '{sizes,1,label}', '"L"'),
  '{sizes,0,is_default}', 'false'), '{sizes,1,is_default}', 'true'), 5) ->> 'state', 'saved', 'two sizes swap their labels and the default in one save');
select is((select string_agg(label || ':' || is_default || ':' || price::bigint, ',' order by sort_order) from public.menu_item_sizes where item_id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1'),
  'XL:false:45000,L:true:50000', 'the labels and the default are swapped, the prices kept');
-- move to another group
select is(pg_temp.save_item((select owner_u from fx), pg_temp.trada() || jsonb_build_object('category_id', pg_temp.id('cat_food')), 6) ->> 'state', 'saved', 'an item moves to another group');
select is((select category_id = pg_temp.id('cat_food') and sort_order = 20 from public.menu_items where id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1'), true,
  'and goes to the end of that group');
-- two editors read the same version; the second save is a conflict, not a lost update
create temp table v7 as select pg_temp.trada() as p, pg_temp.trada_v() as v;
select is(pg_temp.save_item((select owner_u from fx), (select p from v7) || '{"name": "Trà đào A"}', (select v from v7)) ->> 'state', 'saved', 'the first of two editors saves');
select is(pg_temp.save_item((select manager_u from fx), (select p from v7) || '{"name": "Trà đào B"}', (select v from v7)) ->> 'state', 'conflict', 'the second, on the same version, is a conflict');
select is((select name from public.menu_items where id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000339a1'), 'Trà đào A', 'the first save stands');

-- 5. Boundaries kept: 60 characters, prices 1 and 100,000,000, ten sizes, markup as text -----------------------------
select is(pg_temp.save_item((select owner_u from fx), pg_temp.new_item('aaaaaaaa-aaaa-4aaa-8aaa-0000000339a2', repeat('n', 60),
  (select jsonb_agg(pg_temp.size(('bbbbbbbb-bbbb-4bbb-8bbb-00000339c0' || lpad(n::text, 2, '0'))::text, 'S' || n, case n when 1 then 1 when 10 then 100000000 else 1000 * n end) order by n) from generate_series(1, 10) n)
  , jsonb_build_object('name_en', repeat('e', 60), 'description_en', repeat('d', 200))), 0) ->> 'state',
  'saved', 'a name and English name of 60, an English description of 200, ten sizes and prices of 1 and 100,000,000 are kept');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.new_item('aaaaaaaa-aaaa-4aaa-8aaa-0000000339a3', '<img src=x onerror=alert(1)>',
  jsonb_build_array(pg_temp.size('bbbbbbbb-bbbb-4bbb-8bbb-0000000339d1', null, 20000))), 0) -> 'item' ->> 'name',
  '<img src=x onerror=alert(1)>', 'markup is kept as text, never interpreted by the server (the apps write it as text)');

-- 6. Refusals as data -------------------------------------------------------------------------------------------------
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('id', pg_temp.id('item_bb')), 1) ->> 'refusal', 'item_unknown',
  'an id of another tenant''s item is unknown');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || '{"id": "aaaaaaaa-aaaa-4aaa-8aaa-0000000339ff"}', 3) ->> 'refusal', 'item_unknown',
  'a version for an item that does not exist is unknown');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('category_id', pg_temp.id('cat_b')), 1) ->> 'refusal', 'group_unknown',
  'a group of another brand is refused');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('option_group_ids', jsonb_build_array(pg_temp.id('g_b'))), 1) ->> 'refusal',
  'option_group_unknown', 'a topping group of another brand is refused');
select is(pg_temp.save_item((select owner_u from fx), jsonb_set(pg_temp.item('item_cf'), '{sizes,0,id}', to_jsonb(pg_temp.id('ts_m'))), 1) ->> 'refusal', 'size_unknown',
  'a size of another item is refused');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('photo_path',
  (select tenant_a from fx) || '/' || (select brand_a from fx) || '/ffffffff-0f0f-4f0f-8f0f-0f0f0f0f0f0f.webp'), 1) ->> 'refusal', 'photo_missing',
  'a photo that was never uploaded is refused');
insert into storage.objects (bucket_id, name) select 'menu-photos', tenant_a || '/' || brand_a || '/ffffffff-0f0f-4f0f-8f0f-0f0f0f0f0f0f.webp' from fx;
insert into storage.objects (bucket_id, name) select 'menu-photos', tenant_b || '/' || brand_b || '/eeeeeeee-0e0e-4e0e-8e0e-0e0e0e0e0e0e.webp' from fx;
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('photo_path',
  (select tenant_b from fx) || '/' || (select brand_b from fx) || '/eeeeeeee-0e0e-4e0e-8e0e-0e0e0e0e0e0e.webp'), 1) ->> 'refusal', 'photo_missing',
  'another brand''s uploaded photo is refused');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('photo_path',
  (select tenant_a from fx) || '/' || (select brand_a from fx) || '/ffffffff-0f0f-4f0f-8f0f-0f0f0f0f0f0f.webp'), 1) -> 'item' ->> 'photo_path',
  (select tenant_a from fx) || '/' || (select brand_a from fx) || '/ffffffff-0f0f-4f0f-8f0f-0f0f0f0f0f0f.webp', 'an uploaded photo of the brand is kept');
update public.menu_items set visible = false, restricted = true where id = pg_temp.id('item_bm');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_bm') || '{"visible": true}', 1) ->> 'refusal', 'restricted', 'a restricted item cannot be put on sale');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_bm') || '{"name_en": "Bread"}', 1) ->> 'state', 'saved', 'a restricted item may still be edited off sale');

-- 7. "Có topping": the link and the versions of both sides ------------------------------------------------------------
create temp table g0 as select pg_temp.group_version('g_top') as v;
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('option_group_ids', jsonb_build_array(pg_temp.id('g_top'))), pg_temp.version('item_cf')) ->> 'state',
  'saved', 'the coffee now offers the toppings');
select is((select count(*)::int from public.menu_item_option_groups where item_id = pg_temp.id('item_cf') and group_id = pg_temp.id('g_top')), 1, 'the link is written');
select is(pg_temp.group_version('g_top'), (select v from g0) + 1, 'the topping group''s version moves, so an open toppings editor is refused as a conflict');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf'), pg_temp.version('item_cf')) ->> 'replayed', 'true', 'the same links again are a replay');
select is(pg_temp.group_version('g_top'), (select v from g0) + 1, 'and move no version');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || '{"option_group_ids": []}', pg_temp.version('item_cf')) ->> 'state', 'saved', 'the coffee stops offering toppings');
select is((select count(*)::int from public.menu_item_option_groups where item_id = pg_temp.id('item_cf')) || '/' || (pg_temp.group_version('g_top') - (select v from g0)), '0/2',
  'the link goes and the group''s version moves again');

-- 8. Every save moves the menu version the customer app caches by --------------------------------------------------
create temp table mv as select app.menu_version((select brand_a from fx)) as v;
select ok((pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || '{"in_app": false}', pg_temp.version('item_cf')) ->> 'menu_version')::bigint > (select v from mv),
  'a save moves the menu version');

select * from finish();
rollback;
