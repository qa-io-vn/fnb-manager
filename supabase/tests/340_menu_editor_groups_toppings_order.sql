-- The menu editor, groups, toppings and the order (ADR-080, screens 16 to 18, 24 and 25): manager_save_menu_group,
-- manager_save_toppings and manager_reorder_menu.
-- Techniques: a decision table of role and scope; equivalence partitions and boundaries (group name 40/41, subtitle
-- 60/61, tagline 120/121, maximum per cup 0/1/20/21, a topping's amount -1/0/1,000,000/1,000,001, 0 and 501 ids); a
-- decision table of a group's in_app x visible against the customer menu and the counter; state transitions of a
-- topping group and of an order with replay and stale versions; the price log once per real change; error guessing (a
-- swap of two names, another brand's ids, an item editor holding a version a toppings save moved).
begin;
select plan(96);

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

create function pg_temp.err(p_answer jsonb) returns text language sql immutable as $$ select coalesce(p_answer ->> 'error', p_answer ->> 'state') $$;
create function pg_temp.grp(p_id text, p_name text, p_extra jsonb default '{}'::jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('id', p_id, 'brand_id', (select brand_a from fx), 'name', p_name, 'name_en', null, 'subtitle_vi', null, 'subtitle_en', null,
    'tagline_vi', null, 'tagline_en', null, 'in_app', true, 'visible', true) || p_extra;
$$;
create function pg_temp.grp_of(p_cat text) returns jsonb language sql stable as $$
  select app.menu_group_state(pg_temp.id(p_cat)) || jsonb_build_object('id', pg_temp.id(p_cat), 'brand_id', (select c.brand_id from public.menu_categories c where c.id = pg_temp.id(p_cat)));
$$;
create function pg_temp.cat_version(p_cat text) returns integer language sql stable as $$ select c.version from public.menu_categories c where c.id = pg_temp.id(p_cat) $$;
create function pg_temp.reorder(p_user uuid, p_brand uuid, p_kind text, p_parent uuid, p_seen uuid[], p_order uuid[]) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_reorder_menu(%L, %L, %L, %L::uuid[], %L::uuid[], %L)', p_brand, p_kind, p_parent, p_seen, p_order, (select noon from fx)));
$$;

-- 1. Groups: who may, the shape, the boundaries ------------------------------------------------------------------------
select is(pg_temp.save_group((select owner_u from fx), pg_temp.grp_of('cat_drink'), 1) ->> 'replayed', 'true', 'an owner with every store saves a group (the same group is a replay)');
select is(pg_temp.save_group((select manager_u from fx), pg_temp.grp_of('cat_drink'), 1) ->> 'state', 'saved', 'a manager with every store saves a group');
select is(pg_temp.err(pg_temp.save_group((select manager_a1_u from fx), pg_temp.grp_of('cat_drink'), 1)), '42501', 'a store-limited manager is refused');
select is(pg_temp.err(pg_temp.save_group((select staff_u from fx), pg_temp.grp_of('cat_drink'), 1)), '42501', 'staff are refused');
select is(pg_temp.err(pg_temp.save_group((select viewer_u from fx), pg_temp.grp_of('cat_drink'), 1)), '42501', 'a viewer is refused');
select is(pg_temp.err(pg_temp.save_group((select owner_b_u from fx), pg_temp.grp_of('cat_drink'), 1)), '42501', 'another tenant''s owner is refused');
select is(pg_temp.err(pg_temp.save_group((select cust1_u from fx), pg_temp.grp_of('cat_drink'), 1)), '42501', 'a customer is refused');
select is(pg_temp.err(pg_temp.save_group((select owner_u from fx), v.payload, v.version)), '22023', 'refused 22023: ' || v.label)
from (values
  (pg_temp.grp_of('cat_drink') || '{"sort_order": 1}'::jsonb, 1, 'an unknown key'),
  (pg_temp.grp_of('cat_drink') - 'tagline_en', 1, 'a missing key'),
  (pg_temp.grp_of('cat_drink') || '{"name": " "}', 1, 'an empty name'),
  (pg_temp.grp_of('cat_drink') || jsonb_build_object('name', repeat('g', 41)), 1, 'a name of 41 characters'),
  (pg_temp.grp_of('cat_drink') || jsonb_build_object('name_en', repeat('g', 41)), 1, 'an English name of 41 characters'),
  (pg_temp.grp_of('cat_drink') || jsonb_build_object('subtitle_vi', repeat('s', 61)), 1, 'a subtitle of 61 characters'),
  (pg_temp.grp_of('cat_drink') || jsonb_build_object('tagline_en', repeat('t', 121)), 1, 'a tagline of 121 characters'),
  (pg_temp.grp_of('cat_drink') || jsonb_build_object('tagline_vi', 'hai' || chr(10) || 'dòng'), 1, 'a tagline on two lines'),
  (pg_temp.grp_of('cat_drink') || '{"in_app": "yes"}', 1, 'a switch that is not a boolean'),
  (pg_temp.grp_of('cat_drink'), -1, 'a negative version')
) as v (payload, version, label);
create temp table g1 as select pg_temp.save_group((select owner_u from fx), pg_temp.grp('aaaaaaaa-aaaa-4aaa-8aaa-0000000340a1', 'Cà phê', jsonb_build_object(
  'name_en', 'Coffee', 'subtitle_vi', repeat('s', 60), 'subtitle_en', 'Brewed every morning', 'tagline_vi', repeat('t', 120), 'tagline_en', 'brewed slowly — worth the wait ♡')), 0) as r;
select is((select r ->> 'state' || '/' || (r -> 'group' ->> 'version') from g1), 'saved/1', 'a new group is saved at version 1, with a subtitle of 60 and a tagline of 120');
select is((select r -> 'group' ->> 'tagline_en' from g1), 'brewed slowly — worth the wait ♡', 'symbols and dashes are kept as typed');
select is((select sort_order from public.menu_categories where id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000340a1'), 30, 'a new group goes last');
select is(pg_temp.save_group((select owner_u from fx), pg_temp.grp('aaaaaaaa-aaaa-4aaa-8aaa-0000000340a1', 'Cà phê', jsonb_build_object(
  'name_en', 'Coffee', 'subtitle_vi', repeat('s', 60), 'subtitle_en', 'Brewed every morning', 'tagline_vi', repeat('t', 120), 'tagline_en', 'brewed slowly — worth the wait ♡')), 0) ->> 'replayed',
  'true', 'the same new group again is a replay');
select is(pg_temp.save_group((select manager_u from fx), pg_temp.grp('aaaaaaaa-aaaa-4aaa-8aaa-0000000340a1', 'Cafe'), 0) ->> 'state', 'conflict', 'another change on a stale version is a conflict');
select is(pg_temp.save_group((select manager_u from fx), pg_temp.grp('aaaaaaaa-aaaa-4aaa-8aaa-0000000340a1', 'Cafe', '{"subtitle_vi": "  "}'), 1) -> 'group' ->> 'subtitle_vi',
  null, 'a change on the version read is saved; an empty subtitle is none');
select is(pg_temp.save_group((select owner_u from fx), pg_temp.grp_of('cat_b') || jsonb_build_object('brand_id', (select brand_a from fx)), 1) ->> 'refusal', 'group_unknown', 'another tenant''s group named under the caller''s brand is unknown');
select is(pg_temp.save_group((select owner_u from fx), pg_temp.grp('aaaaaaaa-aaaa-4aaa-8aaa-0000000340ff', 'Không có'), 4) ->> 'refusal', 'group_unknown',
  'a version for a group that does not exist is unknown');

-- 2. "Hiện trên ứng dụng" of a group hides it from the customer app only (a decision table of in_app x visible) -------
select is(pg_temp.save_group((select owner_u from fx), pg_temp.grp_of('cat_food') || '{"in_app": false}', pg_temp.cat_version('cat_food')) ->> 'state', 'saved', 'the food group is hidden from the app');
create temp table m1 as select pg_temp.call((select cust1_u from fx), format('select app.customer_menu(%L, null, %L)', 'ma-1', (select noon from fx))) as m;
create temp table c1 as select pg_temp.call((select staff_u from fx), format('select app.counter_menu(%L, %L)', (select store_a1 from fx), (select noon from fx))) as m;
select is((select string_agg(c ->> 'name', ',') from m1, jsonb_array_elements(m -> 'categories') c), 'Đồ uống', 'a group hidden from the app is not in the customer menu');
select ok(not ((select m -> 'unavailable_items' from m1) ? pg_temp.id('item_bm')::text), 'nor listed as unavailable: it is not on the app''s menu at all');
select ok(exists (select 1 from c1, jsonb_array_elements(m -> 'items') i where i ->> 'id' = pg_temp.id('item_bm')::text), 'the counter still sells its items');
select is(pg_temp.save_group((select owner_u from fx), pg_temp.grp_of('cat_food') || '{"in_app": true, "visible": false}', pg_temp.cat_version('cat_food')) ->> 'state', 'saved', 'the food group is shown in the app but taken off sale');
select ok(not exists (select 1 from jsonb_array_elements(pg_temp.call((select staff_u from fx), format('select app.counter_menu(%L, %L)', (select store_a1 from fx), (select noon from fx))) -> 'items') i
  where i ->> 'id' = pg_temp.id('item_bm')::text), 'a group off sale (visible false) hides its items everywhere, as before');
select is(pg_temp.save_group((select owner_u from fx), pg_temp.grp_of('cat_food') || '{"visible": true}', pg_temp.cat_version('cat_food')) ->> 'state', 'saved', 'and put back on sale');

-- 3. Toppings: who may, the shape, the boundaries of the maximum per cup and the amounts ---------------------------
select is(pg_temp.save_toppings((select owner_u from fx), pg_temp.toppings('g_top'), 1) ->> 'replayed', 'true', 'an owner saves the toppings (the same group is a replay)');
select is(pg_temp.save_toppings((select manager_u from fx), pg_temp.toppings('g_top'), 1) ->> 'state', 'saved', 'a manager with every store saves the toppings');
select is(pg_temp.err(pg_temp.save_toppings((select manager_a1_u from fx), pg_temp.toppings('g_top'), 1)), '42501', 'a store-limited manager is refused');
select is(pg_temp.err(pg_temp.save_toppings((select staff_u from fx), pg_temp.toppings('g_top'), 1)), '42501', 'staff are refused');
select is(pg_temp.err(pg_temp.save_toppings((select owner_b_u from fx), pg_temp.toppings('g_top'), 1)), '42501', 'another tenant''s owner is refused');
select is(pg_temp.err(pg_temp.save_toppings((select owner_u from fx), v.payload, 1)), '22023', 'refused 22023: ' || v.label)
from (values
  (pg_temp.toppings('g_top') || '{"max_select": 0}'::jsonb, 'a maximum per cup of 0'),
  (pg_temp.toppings('g_top') || '{"max_select": 21}', 'a maximum per cup of 21'),
  (pg_temp.toppings('g_top') || '{"min_select": 3, "max_select": 2}', 'a minimum above the maximum'),
  (pg_temp.toppings('g_top') || '{"min_select": -1}', 'a negative minimum'),
  (pg_temp.toppings('g_top') || '{"max_select": 1.5}', 'a fractional maximum'),
  (jsonb_set(pg_temp.toppings('g_top'), '{options,0,price}', '-1'), 'a negative amount'),
  (jsonb_set(pg_temp.toppings('g_top'), '{options,0,price}', '1000001'), 'an amount of 1,000,001'),
  (jsonb_set(pg_temp.toppings('g_top'), '{options,1,name}', '"trân châu"'), 'two toppings of one name in two cases'),
  (jsonb_set(pg_temp.toppings('g_top'), '{options,0,name}', to_jsonb(repeat('o', 41))), 'a topping name of 41 characters'),
  (jsonb_set(pg_temp.toppings('g_top'), '{options,0}', (pg_temp.toppings('g_top') -> 'options' -> 0) || '{"is_default": true}'), 'a topping with an unknown key'),
  (pg_temp.toppings('g_top') || jsonb_build_object('item_ids', jsonb_build_array(pg_temp.id('item_ts'), pg_temp.id('item_ts'))), 'an item twice'),
  (pg_temp.toppings('g_top') || '{"options": {}}', 'toppings that are not a list'),
  (pg_temp.toppings('g_top') - 'item_ids', 'a missing key')
) as v (payload, label);
select is(pg_temp.save_toppings((select owner_u from fx), jsonb_set(pg_temp.toppings('g_top') || '{"max_select": 20}', '{options,1,price}', '1000000'), 1) ->> 'state', 'saved',
  'a maximum per cup of 20 and an amount of 1,000,000 are kept');
select is(pg_temp.save_toppings((select owner_u from fx), jsonb_set(pg_temp.toppings('g_top') || '{"max_select": 1}', '{options,1,price}', '0'), 2) ->> 'state', 'saved',
  'a maximum per cup of 1 and an amount of 0 are kept');
select is(pg_temp.group_version('g_top'), 3, 'each real change moves the version');

-- 4. Toppings: the price log, the options and "Món có topping" ----------------------------------------------------------
create temp table t0 as select pg_temp.log_count((select brand_a from fx)) as n;
create temp table t1 as select pg_temp.save_toppings((select owner_u from fx),
  jsonb_set(jsonb_set(pg_temp.toppings('g_top'), '{options,0,price}', '6000'), '{options,0,name_en}', '"Pearls"')
  || jsonb_build_object('options', jsonb_set(jsonb_set(pg_temp.toppings('g_top'), '{options,0,price}', '6000'), '{options,0,name_en}', '"Pearls"') -> 'options'
     || jsonb_build_array(jsonb_build_object('id', 'dddddddd-dddd-4ddd-8ddd-0000000340d1', 'name', 'Thạch dừa', 'name_en', 'Coconut jelly', 'price', 15000, 'active', true)))
  || jsonb_build_object('item_ids', jsonb_build_array(pg_temp.id('item_ts'), pg_temp.id('item_cf'))), 3) as r;
select is((select string_agg(e ->> 'kind' || ':' || (e ->> 'new_price'), ',' order by (e ->> 'id')::bigint) from t1, jsonb_array_elements(r -> 'price_changes') e),
  'price:6000,new_option:15000', 'a changed amount and a new topping are each logged once; the unchanged topping is not');
select is(pg_temp.log_count((select brand_a from fx)) - (select n from t0), 2, 'two log rows, no more');
select is((select r -> 'toppings' -> 'options' -> 0 ->> 'name_en' from t1), 'Pearls', 'a topping keeps its English name');
select is((select r -> 'toppings' -> 'item_ids' from t1), (select jsonb_agg(x order by x) from unnest(array[pg_temp.id('item_ts'), pg_temp.id('item_cf')]) x),
  '"Món có topping" holds exactly the items sent');
select is(pg_temp.version('item_cf') || '/' || pg_temp.version('item_ts'), '2/1', 'the item whose link changed moves its version; the other does not');
select is(pg_temp.save_toppings((select owner_u from fx), pg_temp.toppings('g_top'), 4) ->> 'replayed', 'true', 'the same toppings again are a replay');
select is(pg_temp.log_count((select brand_a from fx)) - (select n from t0), 2, 'and write no log row');
-- swap two names and drop the third in one save
select is(pg_temp.save_toppings((select owner_u from fx), jsonb_set(jsonb_set(pg_temp.toppings('g_top'), '{options,0,name}', '"Thạch"'), '{options,1,name}', '"Trân châu"')
  || jsonb_build_object('options', (jsonb_set(jsonb_set(pg_temp.toppings('g_top'), '{options,0,name}', '"Thạch"'), '{options,1,name}', '"Trân châu"') -> 'options') - 2), 4) ->> 'state',
  'saved', 'two toppings swap names and a third is dropped in one save');
select is((select string_agg(name || ':' || price_delta::bigint, ',' order by sort_order) from public.menu_options where group_id = pg_temp.id('g_top')), 'Thạch:6000,Trân châu:0',
  'the names are swapped, the amounts kept; the dropped topping is gone');
select is((select count(*)::int from public.menu_price_changes where option_id = 'dddddddd-dddd-4ddd-8ddd-0000000340d1'), 1, 'the dropped topping''s log row stays');
select is(pg_temp.save_toppings((select owner_u from fx), pg_temp.toppings('g_top') || '{"name_en": "Add-ons"}', 4) ->> 'state', 'conflict', 'a change on a stale version is a conflict');
select is(pg_temp.save_toppings((select owner_u from fx), pg_temp.toppings('g_top') || jsonb_build_object('item_ids', jsonb_build_array(pg_temp.id('item_bb'))), 5) ->> 'refusal',
  'item_unknown', 'an item of another brand cannot offer the toppings');
select is(pg_temp.save_toppings((select owner_u from fx), jsonb_set(pg_temp.toppings('g_top'), '{options,0,id}', to_jsonb(pg_temp.id('top_b'))), 5) ->> 'refusal',
  'option_unknown', 'a topping of another group is refused');
select is(pg_temp.save_toppings((select owner_u from fx), pg_temp.toppings('g_b'), 1) ->> 'error', '42501', 'another tenant''s topping group is refused by its brand');
select is(pg_temp.save_toppings((select owner_u from fx), pg_temp.toppings('g_b') || jsonb_build_object('brand_id', (select brand_a from fx)), 1) ->> 'refusal', 'group_unknown',
  'another tenant''s topping group named under the caller''s brand is unknown');
-- an item editor on the old version is refused after the toppings save changed its link
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || '{"name": "Cà phê sữa"}', 1) ->> 'state', 'conflict',
  'an item editor holding the version before the toppings save is a conflict, not a lost link');
-- a new topping group
select is(pg_temp.save_toppings((select owner_u from fx), jsonb_build_object('id', 'cccccccc-cccc-4ccc-8ccc-0000000340c1', 'brand_id', (select brand_a from fx), 'name', 'Đá',
  'name_en', 'Ice', 'min_select', 1, 'max_select', 1, 'options', jsonb_build_array(jsonb_build_object('id', 'dddddddd-dddd-4ddd-8ddd-0000000340d2', 'name', 'Ít đá', 'name_en', 'Less ice',
  'price', 0, 'active', true)), 'item_ids', '[]'::jsonb), 0) -> 'toppings' ->> 'sort_order', '20', 'a new topping group is saved last');

-- 5. Reorder: who may, the shape, conflict and replay (state transitions of an order) ------------------------------
create temp table o0 as select array[pg_temp.id('cat_drink'), pg_temp.id('cat_food'), 'aaaaaaaa-aaaa-4aaa-8aaa-0000000340a1'::uuid] as seen;
select is(pg_temp.reorder((select manager_a1_u from fx), (select brand_a from fx), 'groups', null, (select seen from o0), (select seen from o0)) ->> 'error', '42501', 'a store-limited manager is refused');
select is(pg_temp.reorder((select staff_u from fx), (select brand_a from fx), 'groups', null, (select seen from o0), (select seen from o0)) ->> 'error', '42501', 'staff are refused');
select is(pg_temp.reorder((select owner_b_u from fx), (select brand_a from fx), 'groups', null, (select seen from o0), (select seen from o0)) ->> 'error', '42501', 'another tenant''s owner is refused');
select is(pg_temp.reorder((select cust1_u from fx), (select brand_a from fx), 'groups', null, (select seen from o0), (select seen from o0)) ->> 'error', '42501', 'a customer is refused');
select is(pg_temp.reorder((select owner_u from fx), (select brand_a from fx), v.kind, v.parent, v.seen, v.ord) ->> 'error', '22023', 'refused 22023: ' || v.label)
from (values
  ('categories', null::uuid, (select seen from o0), (select seen from o0), 'an unknown kind'),
  ('groups', pg_temp.id('cat_drink'), (select seen from o0), (select seen from o0), 'groups under a parent'),
  ('items', null, array[pg_temp.id('item_cf')], array[pg_temp.id('item_cf')], 'items without their group'),
  ('groups', null, (select seen from o0), (select seen from o0)[1:2], 'two lists of different lengths'),
  ('groups', null, (select seen from o0), array[pg_temp.id('cat_drink'), pg_temp.id('cat_drink'), pg_temp.id('cat_food')], 'an id twice'),
  ('groups', null, (select seen from o0), array[pg_temp.id('cat_drink'), pg_temp.id('cat_food'), pg_temp.id('cat_b')], 'a new order of other ids'),
  ('groups', null, '{}'::uuid[], '{}'::uuid[], 'an empty order'),
  ('groups', null, array[null::uuid], array[null::uuid], 'a null id'),
  ('groups', null, (select array_agg(gen_random_uuid()) from generate_series(1, 501)), (select array_agg(gen_random_uuid()) from generate_series(1, 501)), 'more than 500 ids')
) as v (kind, parent, seen, ord, label);
select is(pg_temp.reorder((select owner_u from fx), (select brand_a from fx), 'groups', null, (select seen from o0),
  array['aaaaaaaa-aaaa-4aaa-8aaa-0000000340a1'::uuid, pg_temp.id('cat_drink'), pg_temp.id('cat_food')]) ->> 'state', 'reordered', 'the owner moves the new group first');
select is((select string_agg(name, ',' order by sort_order) from public.menu_categories where brand_id = (select brand_a from fx)), 'Cafe,Đồ uống,Đồ ăn', 'the groups are in the new order');
select is(pg_temp.reorder((select manager_u from fx), (select brand_a from fx), 'groups', null, (select seen from o0),
  array['aaaaaaaa-aaaa-4aaa-8aaa-0000000340a1'::uuid, pg_temp.id('cat_drink'), pg_temp.id('cat_food')]) ->> 'replayed', 'true', 'the same move again is a replay');
create temp table stale_o as select pg_temp.reorder((select manager_u from fx), (select brand_a from fx), 'groups', null, (select seen from o0),
  array[pg_temp.id('cat_food'), pg_temp.id('cat_drink'), 'aaaaaaaa-aaaa-4aaa-8aaa-0000000340a1'::uuid]) as r;
select is((select r ->> 'state' from stale_o), 'conflict', 'a move from an order that is no longer the current one is a conflict');
select is((select r -> 'order' from stale_o), jsonb_build_array('aaaaaaaa-aaaa-4aaa-8aaa-0000000340a1', pg_temp.id('cat_drink'), pg_temp.id('cat_food')),
  'the conflict answers the current order');
select is(pg_temp.reorder((select owner_u from fx), (select brand_a from fx), 'items', pg_temp.id('cat_drink'), array[pg_temp.id('item_cf'), pg_temp.id('item_ts')],
  array[pg_temp.id('item_ts'), pg_temp.id('item_cf')]) ->> 'state', 'reordered', 'the items of a group are reordered (Lên / Xuống)');
select is((select string_agg(name, ',' order by sort_order) from public.menu_items where category_id = pg_temp.id('cat_drink')), 'Trà sữa,Cà phê', 'the items are in the new order');
select is(pg_temp.reorder((select owner_u from fx), (select brand_a from fx), 'items', pg_temp.id('cat_drink'), array[pg_temp.id('item_ts')], array[pg_temp.id('item_ts')]) ->> 'state',
  'conflict', 'a list without an item of the group is a conflict (the editor did not see every item)');
select is(pg_temp.reorder((select owner_u from fx), (select brand_a from fx), 'items', pg_temp.id('cat_b'), array[pg_temp.id('item_bb')], array[pg_temp.id('item_bb')]) ->> 'refusal',
  'parent_unknown', 'a group of another brand is unknown');
select is(pg_temp.reorder((select owner_u from fx), (select brand_a from fx), 'options', pg_temp.id('g_top'),
  (select array_agg(id order by sort_order) from public.menu_options where group_id = pg_temp.id('g_top')),
  (select array_agg(id order by sort_order desc) from public.menu_options where group_id = pg_temp.id('g_top'))) ->> 'state', 'reordered', 'the toppings of a group are reordered');
select is((select string_agg(name, ',' order by sort_order) from public.menu_options where group_id = pg_temp.id('g_top')), 'Trân châu,Thạch', 'the toppings are in the new order');
create temp table mv as select app.menu_version((select brand_a from fx)) as v;
select ok((pg_temp.reorder((select owner_u from fx), (select brand_a from fx), 'items', pg_temp.id('cat_drink'), array[pg_temp.id('item_ts'), pg_temp.id('item_cf')],
  array[pg_temp.id('item_cf'), pg_temp.id('item_ts')]) ->> 'menu_version')::bigint > (select v from mv), 'a reorder moves the menu version');
select is(pg_temp.version('item_cf'), 2, 'a reorder moves no item''s version (the order is its own version)');

select * from finish();
rollback;
