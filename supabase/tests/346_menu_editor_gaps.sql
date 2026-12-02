-- The menu editor's gaps against its handover (ADR-080): the cases pgTAP 338 to 342 left out, on their shared fixture.
-- Techniques: boundary values left untested there (an item's topping groups 10/11, a name of 1, a size label of 20,
-- a group's name of 40, toppings 50/51 and items 1,000/1,001 of a topping group, a minimum per cup of 20/21, an order of
-- 500 ids, a price log page of 1 and its last page); equivalence partitions of the order types (all three, one twice)
-- and of a photo's path (another extension, capitals) and of the control characters (a tab, a C1 control, a
-- bidirectional isolate, the Arabic letter mark U+061C that the rule let through until migration menu_text_letter_mark);
-- the decision table of the caller completed (no session, anon and service_role on every public function of the
-- editor, a viewer and a customer on the toppings and the order); 22023 before any lookup for a group; error guessing
-- (markup in a group's name kept as text, an archived item offered a topping group, a reorder of the toppings under
-- another brand's group, a store of no brand in the editor, a hidden or archived item that is sold out left out of
-- unavailable_items, a hidden item starred, the favourites' English names, the cart check's two lists always answered
-- and a sold-out item not counted as removed).
begin;
select plan(64);

-- The shared fixture of the menu editor suites (338 to 341): two tenants; brand A over stores A1 and A2 (A1 native,
-- open all day, taking table and takeaway orders paid at the counter), brand B over B1; an owner and a manager of every
-- store, a manager and an owner of A1 only (not of the whole brand), staff of A1, a viewer, tenant B's owner, two
-- customers of A and one of B; brand A's menu: a coffee in one size, a milk tea M/L offering a topping group 0..2 with
-- two toppings, a bread; brand B's item. Here also a store A3 of tenant A that no brand holds.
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
  (fx.store_b1, fx.tenant_b, fx.account_b, 'm338-b1', 'mb-1', 'Synthetic store B1'),
  ('ffffffff-ffff-4fff-8fff-0000000338a3'::uuid, fx.tenant_a, fx.account_a, 'm338-a3', 'ma-3', 'Synthetic store A3 of no brand')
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
create function pg_temp.err(p_answer jsonb) returns text language sql immutable as $$ select coalesce(p_answer ->> 'error', p_answer ->> 'refusal', p_answer ->> 'state') $$;
create function pg_temp.size(p_id uuid, p_label text, p_price numeric, p_default boolean default false) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', p_id, 'label', p_label, 'label_en', null, 'price', p_price, 'is_default', p_default);
$$;
create function pg_temp.new_item(p_name text, p_extra jsonb default '{}'::jsonb) returns jsonb language sql volatile as $$
  select jsonb_build_object('id', gen_random_uuid(), 'brand_id', (select brand_a from fx), 'category_id', pg_temp.id('cat_drink'), 'name', p_name, 'name_en', null,
    'description', null, 'description_en', null, 'labels', '[]'::jsonb, 'photo_path', null, 'visible', true, 'in_app', true, 'counts_for_stamps', true,
    'order_types', '["table", "takeaway"]'::jsonb, 'sizes', jsonb_build_array(pg_temp.size(gen_random_uuid(), null, 30000, true)), 'option_group_ids', '[]'::jsonb) || p_extra;
$$;
create function pg_temp.new_group(p_name text, p_extra jsonb default '{}'::jsonb) returns jsonb language sql volatile as $$
  select jsonb_build_object('id', gen_random_uuid(), 'brand_id', (select brand_a from fx), 'name', p_name, 'name_en', null, 'subtitle_vi', null, 'subtitle_en', null,
    'tagline_vi', null, 'tagline_en', null, 'in_app', true, 'visible', true) || p_extra;
$$;
create function pg_temp.grp_of_drink() returns jsonb language sql stable as $$
  select app.menu_group_state(pg_temp.id('cat_drink')) || jsonb_build_object('id', pg_temp.id('cat_drink'), 'brand_id', (select brand_a from fx));
$$;
create function pg_temp.new_toppings(p_options jsonb, p_extra jsonb default '{}'::jsonb) returns jsonb language sql volatile as $$
  select jsonb_build_object('id', gen_random_uuid(), 'brand_id', (select brand_a from fx), 'name', 'Thêm', 'name_en', null, 'min_select', 0, 'max_select', 1,
    'options', p_options, 'item_ids', '[]'::jsonb) || p_extra;
$$;
create function pg_temp.options(p_count integer) returns jsonb language sql volatile as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', gen_random_uuid(), 'name', 'Topping ' || n, 'name_en', null, 'price', 0, 'active', true) order by n), '[]'::jsonb)
  from generate_series(1, p_count) as n;
$$;
create function pg_temp.uuids(p_count integer) returns uuid[] language sql volatile as $$ select array(select gen_random_uuid() from generate_series(1, p_count)) $$;
create function pg_temp.reorder(p_user uuid, p_kind text, p_parent uuid, p_seen uuid[], p_order uuid[]) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_reorder_menu(%L, %L, %L, %L::uuid[], %L::uuid[], %L)', (select brand_a from fx), p_kind, p_parent, p_seen, p_order, (select noon from fx)));
$$;
create function pg_temp.manager_menu(p_user uuid, p_store uuid) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_menu(%L, %L)', p_store, (select noon from fx)));
$$;
create function pg_temp.price_log(p_user uuid, p_store uuid, p_before bigint, p_limit integer) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_menu_price_log(%L, %s, %s)', p_store, coalesce(p_before::text, 'null'), p_limit));
$$;
create function pg_temp.customer_menu() returns jsonb language sql as $$
  select pg_temp.call((select cust1_u from fx), format('select app.customer_menu(%L, null, %L)', 'ma-1', (select noon from fx)));
$$;
create function pg_temp.unavailable() returns text language sql as $$
  select coalesce(string_agg(i.name, ',' order by i.name), '')
  from jsonb_array_elements_text(pg_temp.customer_menu() -> 'unavailable_items') u join public.menu_items i on i.id = u::uuid;
$$;
-- A public function of the editor called as an API role with no user (anon, service_role, authenticated): the result or
-- the SQLSTATE.
create function pg_temp.as_role(p_role text, p_sql text) returns text language plpgsql as $$
declare
  v text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('role', p_role)::text, true);
  begin
    execute 'set local role ' || quote_ident(p_role);
    execute p_sql into v;
    v := 'ok';
  exception when others then
    v := sqlstate;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;

-- 1. The caller: no user, anon and service_role on every public function of the editor (42501) -----------------------

create temp table public_calls (n serial, name text, sql text);
insert into public_calls (name, sql)
select v.name, v.sql from fx cross join lateral (values
  ('manager_menu', format('select public.manager_menu(%L)', fx.store_a1)),
  ('manager_menu_price_log', format('select public.manager_menu_price_log(%L, null, 50)', fx.store_a1)),
  ('manager_save_menu_item', format('select public.manager_save_menu_item(%L::jsonb, 1)', pg_temp.item('item_cf'))),
  ('manager_archive_menu_item', format('select public.manager_archive_menu_item(%L, 1)', pg_temp.id('item_cf'))),
  ('manager_save_menu_group', format('select public.manager_save_menu_group(%L::jsonb, 0)', pg_temp.new_group('Nhóm'))),
  ('manager_reorder_menu', format('select public.manager_reorder_menu(%L, %L, null, %L::uuid[], %L::uuid[])', fx.brand_a, 'groups',
    array[pg_temp.id('cat_drink'), pg_temp.id('cat_food')], array[pg_temp.id('cat_food'), pg_temp.id('cat_drink')])),
  ('manager_save_toppings', format('select public.manager_save_toppings(%L::jsonb, 1)', pg_temp.toppings('g_top'))),
  ('customer_set_language', format('select public.customer_set_language(%L)', 'en'))
) as v (name, sql);
select is((select string_agg(c.name || ':' || pg_temp.as_role('anon', c.sql), ', ' order by c.n) from public_calls c),
  (select string_agg(c.name || ':42501', ', ' order by c.n) from public_calls c), 'anon is refused by every function of the editor and the language setting');
select is((select string_agg(c.name || ':' || pg_temp.as_role('service_role', c.sql), ', ' order by c.n) from public_calls c),
  (select string_agg(c.name || ':42501', ', ' order by c.n) from public_calls c), 'and so is service_role (the editor runs for a signed-in owner or manager only)');
select is((select string_agg(c.name || ':' || pg_temp.as_role('authenticated', c.sql), ', ' order by c.n) from public_calls c),
  (select string_agg(c.name || ':42501', ', ' order by c.n) from public_calls c), 'and so is an authenticated role without a user (signed out)');
select is((select count(*)::integer from public.menu_categories where brand_id = (select brand_a from fx)), 2, 'none of those calls wrote anything');

-- 2. The item: boundaries and partitions left untested ---------------------------------------------------------------

select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.new_item('A'), 0)), 'saved', 'a name of one character is a name');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.new_item('Trà size',
  jsonb_build_object('sizes', jsonb_build_array(pg_temp.size(gen_random_uuid(), repeat('s', 20), 30000), pg_temp.size(gen_random_uuid(), 'L', 35000)))), 0)), 'saved',
  'a size label of 20 characters is kept (21 is refused in 339)');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.new_item('Trà ba kiểu', '{"order_types": ["delivery", "table", "takeaway"]}'), 0)), 'saved',
  'all three order types are one valid set');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || '{"order_types": ["table", "table"]}', 1)), '22023', 'an order type twice is refused');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || '{"order_types": ["table", "takeaway", "delivery", "table"]}', 1)), '22023',
  'four order types are refused');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('option_group_ids', to_jsonb(pg_temp.uuids(10))), 1)),
  'option_group_unknown', 'ten topping groups pass the shape (unknown ones are then refused as data)');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('option_group_ids', to_jsonb(pg_temp.uuids(11))), 1)),
  '22023', 'eleven topping groups are malformed');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('photo_path',
  (select tenant_a from fx)::text || '/' || (select brand_a from fx)::text || '/' || gen_random_uuid()::text || '.gif'), 1)), '22023', 'a photo of another type (.gif) is refused');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('photo_path',
  (select tenant_a from fx)::text || '/' || (select brand_a from fx)::text || '/' || gen_random_uuid()::text || '.JPG'), 1)), '22023', 'and a path in capitals');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('name', 'Cà' || chr(9) || 'phê'), 1)), '22023', 'a tab in a name is refused');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('name', 'Cà phê' || U&'\0085'), 1)), '22023',
  'a C1 control in a name is refused');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('name_en', U&'\2066' || 'Coffee' || U&'\2069'), 1)), '22023',
  'a bidirectional isolate in an English name is refused');
select is(pg_temp.err(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || jsonb_build_object('name_en', 'Coffee' || U&'\061C' || ' 2'), 1)), '22023',
  'an Arabic letter mark in an English name is refused (the bidirectional mark the rule used to miss)');
select is(pg_temp.err(pg_temp.save_group((select owner_u from fx), pg_temp.grp_of_drink() || jsonb_build_object('tagline_en', 'slow' || U&'\061C' || ' brew'), 1)), '22023',
  'and in a group''s tagline');
select is((select name || '/' || version from public.menu_items where id = pg_temp.id('item_cf')), 'Cà phê/1', 'the coffee is untouched by the refusals');

-- 3. A group: boundaries, markup as text, 22023 before any lookup, no session ------------------------------------------

create temp table g40 as select pg_temp.save_group((select owner_u from fx), pg_temp.new_group(repeat('G', 40), jsonb_build_object('name_en', repeat('E', 40))), 0) as r;
select is((select pg_temp.err(r) || '/' || char_length(r -> 'group' ->> 'name') || '/' || char_length(r -> 'group' ->> 'name_en') from g40), 'saved/40/40',
  'a group''s name and English name of 40 characters are kept');
select is(pg_temp.err(pg_temp.save_group((select owner_u from fx), pg_temp.new_group('Ă'), 0)), 'saved', 'a group''s name of one character is kept');
select is((select r -> 'group' ->> 'name' from (select pg_temp.save_group((select owner_u from fx), pg_temp.new_group('<b>Trà</b> & "bánh"'), 0) as r) x),
  '<b>Trà</b> & "bánh"', 'markup in a group''s name is kept as text, never interpreted by the server');
select is(pg_temp.err(pg_temp.save_group((select staff_u from fx), pg_temp.new_group(repeat('G', 41)), 0)), '22023',
  'a malformed group is refused 22023 before anything is looked up, whoever calls');
select is(pg_temp.err(pg_temp.save_group(null, pg_temp.new_group('Nhóm'), 0)), '42501', 'a group save without a session is refused');

-- 4. Toppings: boundaries, callers --------------------------------------------------------------------------------------

select is(pg_temp.err(pg_temp.save_toppings((select owner_u from fx), pg_temp.new_toppings(pg_temp.options(50)), 0)), 'saved', 'fifty toppings in a group are kept');
select is(pg_temp.err(pg_temp.save_toppings((select owner_u from fx), pg_temp.new_toppings(pg_temp.options(51)), 0)), '22023', 'fifty-one are refused');
select is(pg_temp.err(pg_temp.save_toppings((select owner_u from fx), pg_temp.new_toppings(pg_temp.options(1), '{"min_select": 20, "max_select": 20}'), 0)), 'saved',
  'a minimum and maximum per cup of 20 are kept');
select is(pg_temp.err(pg_temp.save_toppings((select owner_u from fx), pg_temp.new_toppings(pg_temp.options(1), '{"min_select": 21, "max_select": 20}'), 0)), '22023',
  'a minimum of 21 is refused');
select is(pg_temp.err(pg_temp.save_toppings((select owner_u from fx), pg_temp.new_toppings(pg_temp.options(1), jsonb_build_object('item_ids', to_jsonb(pg_temp.uuids(1000)))), 0)),
  'item_unknown', 'a thousand items pass the shape (unknown ones are then refused as data)');
select is(pg_temp.err(pg_temp.save_toppings((select owner_u from fx), pg_temp.new_toppings(pg_temp.options(1), jsonb_build_object('item_ids', to_jsonb(pg_temp.uuids(1001)))), 0)),
  '22023', 'a thousand and one items are malformed');
select is(pg_temp.err(pg_temp.save_toppings((select owner_u from fx),
  jsonb_set(pg_temp.toppings('g_top'), '{options,0,name}', to_jsonb('Trân' || chr(9) || 'châu')), 1)), '22023', 'a tab in a topping''s name is refused');
select is(pg_temp.err(pg_temp.save_toppings((select staff_u from fx), pg_temp.toppings('g_top') || '{"max_select": 21}', 1)), '22023',
  'a malformed topping group is refused 22023 before anything is looked up');
select is(pg_temp.err(pg_temp.save_toppings((select viewer_u from fx), pg_temp.toppings('g_top'), 1)), '42501', 'a viewer cannot save toppings');
select is(pg_temp.err(pg_temp.save_toppings((select cust1_u from fx), pg_temp.toppings('g_top'), 1)), '42501', 'nor a customer');
select is(pg_temp.err(pg_temp.save_toppings(null, pg_temp.toppings('g_top'), 1)), '42501', 'nor a call without a session');

-- 5. The order: the shape at 500, callers, the toppings under another brand's group ------------------------------------

select is(pg_temp.err(pg_temp.reorder((select owner_u from fx), 'groups', null, pg_temp.uuids(500), null)), '22023', 'a missing new order is malformed');
create temp table five_hundred as select pg_temp.uuids(500) as u;
select is(pg_temp.reorder((select owner_u from fx), 'groups', null, (select u from five_hundred), (select u from five_hundred)) ->> 'state', 'conflict',
  'five hundred ids pass the shape (501 are refused in 340); ids that are not the current order are a conflict');
select is(pg_temp.err(pg_temp.reorder((select viewer_u from fx), 'groups', null, array[pg_temp.id('cat_drink'), pg_temp.id('cat_food')],
  array[pg_temp.id('cat_food'), pg_temp.id('cat_drink')])), '42501', 'a viewer cannot reorder');
select is(pg_temp.err(pg_temp.reorder(null, 'groups', null, array[pg_temp.id('cat_drink'), pg_temp.id('cat_food')], array[pg_temp.id('cat_food'), pg_temp.id('cat_drink')])),
  '42501', 'nor a call without a session');
select is(pg_temp.err(pg_temp.reorder((select owner_u from fx), 'options', pg_temp.id('g_b'), array[pg_temp.id('top_b')], array[pg_temp.id('top_b')])), 'parent_unknown',
  'the toppings under another tenant''s group are unknown, and nothing of it is answered');
select is(pg_temp.err(pg_temp.reorder((select owner_u from fx), 'options', gen_random_uuid(), array[pg_temp.id('top_tc')], array[pg_temp.id('top_tc')])), 'parent_unknown',
  'and under a group that does not exist');
select is((select string_agg(name, ',' order by sort_order) from public.menu_categories where id in (pg_temp.id('cat_drink'), pg_temp.id('cat_food'))), 'Đồ uống,Đồ ăn',
  'the refused and conflicting orders moved nothing');

-- 6. The editor's reads: a store of no brand, another tenant, the price log's pages -----------------------------------

create temp table no_brand as select pg_temp.manager_menu((select owner_u from fx), 'ffffffff-ffff-4fff-8fff-0000000338a3') as m;
select is((select coalesce(m ->> 'brand_id', 'null') || '/' || (m ->> 'can_edit') || '/' || jsonb_array_length(m -> 'groups') || '/' || jsonb_array_length(m -> 'items') from no_brand),
  'null/false/0/0', 'a store of no brand reads an empty menu it may not edit');
select is(pg_temp.err(pg_temp.manager_menu((select manager_a1_u from fx), 'ffffffff-ffff-4fff-8fff-0000000338a3')), '42501', 'a store outside the caller''s scope is refused, brand or not');
select is(pg_temp.err(pg_temp.price_log((select owner_b_u from fx), (select store_a1 from fx), null, 50)), '42501', 'another tenant''s owner does not read the price log');
create temp table log_all as select pg_temp.price_log((select owner_u from fx), (select store_a1 from fx), null, 200) as r;
create temp table page1 as select pg_temp.price_log((select owner_u from fx), (select store_a1 from fx), null, 1) as r;
select is((select jsonb_array_length(r -> 'entries') || '/' || ((r ->> 'next_before')::bigint = (r -> 'entries' -> 0 ->> 'id')::bigint) from page1), '1/true',
  'a page of one row holds the newest row and names it as the cursor');
select is((select r -> 'entries' -> 0 ->> 'id' from page1), (select r -> 'entries' -> 0 ->> 'id' from log_all), 'the newest row is the first of the whole log');
select is((select (r -> 'entries')::text || '/' || coalesce(r ->> 'next_before', 'null') from (select pg_temp.price_log((select owner_u from fx), (select store_a1 from fx),
  (select min((e ->> 'id')::bigint) from log_all, jsonb_array_elements(r -> 'entries') e), 50) as r) x), '[]/null', 'the page after the oldest row is empty and names no cursor');
select is((select coalesce(x.r ->> 'next_before', 'null') from (select pg_temp.price_log((select owner_u from fx), (select store_a1 from fx), null,
  (select jsonb_array_length(r -> 'entries') from log_all)) as r) x), 'null', 'a last page holding exactly the page size names no cursor (#350: it named one, and the next page was empty)');
select is((select (x.r ->> 'next_before')::bigint from (select pg_temp.price_log((select owner_u from fx), (select store_a1 from fx), null,
  (select jsonb_array_length(r -> 'entries') - 1 from log_all)) as r) x), (select (r -> 'entries' -> -2 ->> 'id')::bigint from log_all),
  'a page one row short of the whole log names its last row as the cursor');
select is((select jsonb_array_length(r -> 'entries') from (select pg_temp.price_log((select owner_u from fx), 'ffffffff-ffff-4fff-8fff-0000000338a3', null, 50) as r) x), 0,
  'a store of no brand reads an empty log');

-- 7. The customer: hidden and archived items that are sold out, a hidden item starred, the favourites' English names,
--    and an archived item offered toppings ----------------------------------------------------------------------------

select is(pg_temp.call((select staff_u from fx), format('select app.counter_set_sold_out(%L, %L, true, null, %L)', (select store_a1 from fx), pg_temp.id('item_ts'), (select noon from fx)))
  ->> 'error', null, 'staff mark the milk tea sold out today');
select is(pg_temp.unavailable(), 'Trà sữa', 'a sold-out item the customer sees is listed as unavailable');
update public.menu_items set in_app = false where id = pg_temp.id('item_ts');
select is(pg_temp.unavailable(), '', 'once hidden from the app it is not even listed as unavailable');
select is(pg_temp.call((select cust1_u from fx), format('select app.customer_set_favourite(%L, true, %L)', pg_temp.id('item_ts'), (select noon from fx))) ->> 'refusal', 'unknown_item',
  'a hidden item cannot be starred');
update public.menu_items set in_app = true where id = pg_temp.id('item_ts');
update public.menu_items set name_en = 'Coffee' where id = pg_temp.id('item_cf');
select is(pg_temp.call((select cust1_u from fx), format('select app.customer_set_favourite(%L, true, %L)', pg_temp.id('item_cf'), (select noon from fx))) ->> 'state', 'ok', 'the coffee is starred');
select is((select f ->> 'name' || '|' || (f ->> 'name_en') from jsonb_array_elements(pg_temp.call((select cust1_u from fx), 'select public.customer_favourites()') -> 'items') f
  where f ->> 'item_id' = pg_temp.id('item_cf')::text), 'Cà phê|Coffee', 'the favourites answer both names');
select is(pg_temp.call((select staff_u from fx), format('select app.counter_set_sold_out(%L, %L, true, null, %L)', (select store_a1 from fx), pg_temp.id('item_bm'), (select noon from fx)))
  ->> 'error', null, 'the bread is sold out too');
select is(pg_temp.unavailable(), 'Bánh mì,Trà sữa', 'and listed as unavailable while it is on the menu');
select is(pg_temp.err(pg_temp.call((select owner_u from fx), format('select app.manager_archive_menu_item(%L, 1, %L)', pg_temp.id('item_bm'), (select noon from fx)))), 'archived',
  'and then archived');
select is(pg_temp.unavailable(), 'Trà sữa', 'an archived item that was sold out is not listed as unavailable');
select is(pg_temp.err(pg_temp.save_toppings((select owner_u from fx), pg_temp.toppings('g_top') || jsonb_build_object('item_ids', jsonb_build_array(pg_temp.id('item_ts'), pg_temp.id('item_bm'))),
  pg_temp.group_version('g_top'))), 'item_unknown', 'an archived item cannot be given a topping group');

-- the cart check always answers both lists: empty for a good basket, and a sold-out item is not a removed one
create function pg_temp.check_cart(p_size text) returns jsonb language sql as $$
  select pg_temp.call((select cust1_u from fx), format('select app.customer_check_cart(%L::jsonb, %L)',
    jsonb_build_object('store', 'ma-1', 'type', 'table', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id(p_size), 'qty', 1, 'options', '[]'::jsonb))), (select noon from fx)));
$$;
select is((select coalesce(r ->> 'refusal', 'none') || '|' || (r -> 'removed_items')::text || '|' || (r -> 'removed_options')::text from (select pg_temp.check_cart('cf') as r) x),
  'none|[]|[]', 'a good basket is answered with both lists, empty');
select is((select r ->> 'refusal' || '|' || (r -> 'removed_items')::text || '|' || (r -> 'removed_options')::text from (select pg_temp.check_cart('ts_m') as r) x),
  'item_unavailable|[]|[]', 'a sold-out item is unavailable today but not removed from the menu');

select * from finish();
rollback;
