-- The bilingual menu's reads and placement, and "Xóa món" (ADR-080, screens 16, 23, 26 and 29): manager_menu,
-- manager_menu_price_log, manager_archive_menu_item, the customer menu in both languages, "Hiện trên ứng dụng", the
-- refusals of placement for a removed item, size or topping, and the English names snapshotted at placement.
-- Techniques: a decision table of role and scope for the reads and the archive; decision tables of channel (app,
-- counter) x in_app and x archived; state transitions of an item (on sale -> archived, replayed); boundaries of the
-- log's page (0/1/200/201, cursor 0); error guessing (a later rename, an order from before the English names, a
-- favourite of an archived item, a removed size and topping in a basket).
-- Section 8 (the security review of 2026-12-01, migration offer_archived_items): an offer and an archived item, as a
-- decision table of where the item is named (gift, discount exclusion; alone or beside an item still on the menu) x who
-- writes (Quản lý → Ưu đãi, any writer through the coupon guard; named before or after the archive), and the state
-- transition of a voucher (usable -> unavailable when its every gift is archived; a hidden item is temporary).
begin;
select plan(98);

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
create temp table tok as select app.table_qr_token(t.tenant_id, t.id, t.qr_version) as token from public.store_tables t where t.id = pg_temp.id('table_a1');
create function pg_temp.line(p_size text, p_qty integer default 1, p_options text[] default '{}') returns jsonb language sql stable as $$
  select jsonb_build_object('size', pg_temp.id(p_size), 'qty', p_qty, 'options', coalesce((select jsonb_agg(pg_temp.id(o)) from unnest(p_options) o), '[]'::jsonb));
$$;
create function pg_temp.place(p_user uuid, p_lines jsonb, p_total integer) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_place_order(%L::jsonb, %L)', jsonb_build_object('request_id', gen_random_uuid(), 'store', 'ma-1', 'type', 'table',
    'table_token', (select token from tok), 'payment', 'counter', 'lines', p_lines, 'expected_total', p_total), (select noon from fx)));
$$;
create function pg_temp.check_cart(p_user uuid, p_lines jsonb) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_check_cart(%L::jsonb, %L)', jsonb_build_object('store', 'ma-1', 'type', 'table', 'lines', p_lines), (select noon from fx)));
$$;
create function pg_temp.keyed(p_lines jsonb) returns jsonb language sql as $$
  select pg_temp.call((select staff_u from fx), format('select app.counter_create_order(%L, %L::jsonb, %L)', (select store_a1 from fx),
    jsonb_build_object('request_id', gen_random_uuid(), 'type', 'takeaway', 'lines', p_lines), (select noon from fx)));
$$;
create function pg_temp.customer_menu() returns jsonb language sql as $$
  select pg_temp.call((select cust1_u from fx), format('select app.customer_menu(%L, null, %L)', 'ma-1', (select noon from fx)));
$$;
create function pg_temp.counter_ids() returns text language sql as $$
  select string_agg(i ->> 'name', ',' order by i ->> 'name')
  from jsonb_array_elements(pg_temp.call((select staff_u from fx), format('select app.counter_menu(%L, %L)', (select store_a1 from fx), (select noon from fx))) -> 'items') i;
$$;
create function pg_temp.app_names() returns text language sql as $$
  select string_agg(i ->> 'name', ',' order by i ->> 'name') from jsonb_array_elements(pg_temp.customer_menu() -> 'categories') c, jsonb_array_elements(c -> 'items') i;
$$;
create function pg_temp.manager_menu(p_user uuid, p_store uuid) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_menu(%L, %L)', p_store, (select noon from fx)));
$$;
create function pg_temp.price_log(p_user uuid, p_before bigint default null, p_limit integer default 50) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_menu_price_log(%L, %s, %s)', (select store_a1 from fx), coalesce(p_before::text, 'null'), coalesce(p_limit::text, 'null')));
$$;
create function pg_temp.archive(p_user uuid, p_item uuid, p_version integer) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_archive_menu_item(%L, %s, %L)', p_item, coalesce(p_version::text, 'null'), (select noon from fx)));
$$;

-- The English menu the owner typed (the editor's path is pgTAP 339 and 340; the rows are set directly here).
update public.menu_items set name_en = 'Milk tea', description = 'trà, sữa', labels = array['must_try'] where id = pg_temp.id('item_ts');
update public.menu_item_sizes set label_en = 'Medium' where id = pg_temp.id('ts_m');
update public.menu_categories set name_en = 'Drinks', subtitle_vi = 'Pha mỗi sáng', subtitle_en = 'Brewed every morning', tagline_en = 'brewed slowly — worth the wait'
where id = pg_temp.id('cat_drink');
update public.menu_option_groups set name_en = 'Add-ons' where id = pg_temp.id('g_top');
update public.menu_options set name_en = 'Pearls' where id = pg_temp.id('top_tc');

-- Native offers of brand A naming its items (their own rules are pgTAP 310 to 316), each running one with a voucher of
-- customer 1 issued an hour before noon: a gift of the coffee alone, a gift of the coffee or the bread, 10 % off all but
-- the coffee; and a draft gift of the coffee. Section 8 reads them after the coffee is archived in section 5.
create temp table offers (key text primary key, id uuid not null default gen_random_uuid(), voucher uuid);
grant select on offers to authenticated, anon;
insert into offers (key) values ('gift_cf'), ('gift_cf_bm'), ('pct_no_cf'), ('draft_cf');
insert into public.coupons (id, tenant_id, brand_id, reward_key, name, reward_kind, reward_percent, reward_menu_item_ids, excluded_menu_item_ids,
  min_bill_amount, valid_days, status)
select o.id, fx.tenant_a, fx.brand_a, 'm341-' || replace(o.key, '_', '-'), c.name, c.kind::public.coupon_reward_kind, c.pct, c.items, c.excluded,
  0, 30, c.status::public.coupon_status
from fx cross join lateral (values
  ('gift_cf', 'Tặng cà phê', 'free_item', null::numeric, array[pg_temp.id('item_cf')], '{}'::uuid[], 'active'),
  ('gift_cf_bm', 'Tặng cà phê hoặc bánh mì', 'free_item', null, array[pg_temp.id('item_cf'), pg_temp.id('item_bm')], '{}', 'active'),
  ('pct_no_cf', 'Giảm 10% trừ cà phê', 'percent_off', 10, null, array[pg_temp.id('item_cf')], 'active'),
  ('draft_cf', 'Nháp tặng cà phê', 'free_item', null, array[pg_temp.id('item_cf')], '{}', 'draft')
) as c (key, name, kind, pct, items, excluded, status)
join offers o on o.key = c.key;
update offers o
set voucher = (app.offer_voucher_issue(c, l, 'campaign', null, fx.noon - interval '1 hour')).id
from public.coupons c, app.customer_logins l, fx
where c.id = o.id and l.user_id = fx.cust1_u and o.key <> 'draft_cf';
create function pg_temp.offer(p_key text) returns uuid language sql stable as $$ select id from offers where key = p_key $$;
-- a voucher of customer 1 as C13 reads it (customer_offers at noon)
create function pg_temp.voucher_of(p_key text) returns jsonb language sql as $$
  select v from jsonb_array_elements(pg_temp.call((select cust1_u from fx), format('select app.customer_offers(null, %L)', (select noon from fx))) -> 'vouchers') v
  where v ->> 'coupon_id' = pg_temp.offer(p_key)::text;
$$;
-- a statement run by the database owner: ok, or its SQLSTATE
create function pg_temp.run(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;

-- 1. The editor's read: who may, and what it answers ----------------------------------------------------------------
select is(pg_temp.manager_menu((select owner_u from fx), (select store_a1 from fx)) ->> 'can_edit', 'true', 'an owner reads the menu and may edit it');
select is(pg_temp.manager_menu((select manager_u from fx), (select store_a2 from fx)) ->> 'can_edit', 'true', 'a manager with every store reads it from either store');
select is(pg_temp.manager_menu((select manager_a1_u from fx), (select store_a1 from fx)) ->> 'can_edit', 'false', 'a manager of one store reads it but may not edit it');
select is(pg_temp.manager_menu((select manager_a1_u from fx), (select store_a2 from fx)) ->> 'error', '42501', 'nor read it from a store outside their scope');
select is(pg_temp.manager_menu((select staff_u from fx), (select store_a1 from fx)) ->> 'error', '42501', 'staff do not read the editor');
select is(pg_temp.manager_menu((select viewer_u from fx), (select store_a1 from fx)) ->> 'error', '42501', 'a viewer does not read the editor');
select is(pg_temp.manager_menu((select owner_b_u from fx), (select store_a1 from fx)) ->> 'error', '42501', 'another tenant''s owner is refused');
select is(pg_temp.manager_menu((select cust1_u from fx), (select store_a1 from fx)) ->> 'error', '42501', 'a customer is refused');
select is(pg_temp.manager_menu((select owner_u from fx), 'ffffffff-ffff-4fff-8fff-0000000338ff') ->> 'error', '42501', 'an unknown store is refused like a forbidden one');
create temp table mm as select pg_temp.manager_menu((select owner_u from fx), (select store_a1 from fx)) as m;
select is((select m ->> 'brand_id' from mm), (select brand_a::text from fx), 'the read names the brand of the store');
select is((select string_agg(g ->> 'name' || ':' || coalesce(g ->> 'name_en', '-') || ':' || (g ->> 'item_count'), ',') from mm, jsonb_array_elements(m -> 'groups') g),
  'Đồ uống:Drinks:2,Đồ ăn:-:1', 'the groups in the customers'' order, with their English names and item counts');
select is((select string_agg(i ->> 'name', ',') from mm, jsonb_array_elements(m -> 'items') i), 'Cà phê,Trà sữa,Bánh mì', 'every item in the order customers see');
select is((select jsonb_build_object('name_en', i -> 'name_en', 'labels', i -> 'labels', 'version', i -> 'version', 'option_group_ids', i -> 'option_group_ids',
    'sizes', (select jsonb_agg(s ->> 'label' || ':' || coalesce(s ->> 'label_en', '-') || ':' || (s ->> 'price')) from jsonb_array_elements(i -> 'sizes') s))
  from mm, jsonb_array_elements(m -> 'items') i where i ->> 'name' = 'Trà sữa'),
  jsonb_build_object('name_en', 'Milk tea', 'labels', '["must_try"]'::jsonb, 'version', 1, 'option_group_ids', jsonb_build_array(pg_temp.id('g_top')),
    'sizes', '["M:Medium:35000", "L:-:42000"]'::jsonb), 'an item carries both languages, its marks, version, sizes and topping groups');
select is((select jsonb_build_object('max', g -> 'max_select', 'options', (select jsonb_agg(o ->> 'name' || ':' || coalesce(o ->> 'name_en', '-') || ':' || (o ->> 'price')) from jsonb_array_elements(g -> 'options') o),
    'items', g -> 'item_ids') from mm, jsonb_array_elements(m -> 'option_groups') g),
  jsonb_build_object('max', 2, 'options', '["Trân châu:Pearls:5000", "Thạch:-:0"]'::jsonb, 'items', jsonb_build_array(pg_temp.id('item_ts'))),
  'a topping group carries its maximum per cup, toppings with both names and amounts, and the items that offer it');
select is((select m -> 'counts' from mm), '{"items": 3, "toppings": 2}'::jsonb, 'the counts of the tabs (Món · n, Topping · n)');

-- 2. The customer menu in both languages ------------------------------------------------------------------------------
create temp table cm as select pg_temp.customer_menu() as m;
select is((select jsonb_build_object('name', c ->> 'name', 'name_en', c ->> 'name_en', 'subtitle_vi', c ->> 'subtitle_vi', 'subtitle_en', c ->> 'subtitle_en',
    'tagline_vi', c -> 'tagline_vi', 'tagline_en', c ->> 'tagline_en') from cm, jsonb_array_elements(m -> 'categories') c where c ->> 'id' = pg_temp.id('cat_drink')::text),
  '{"name": "Đồ uống", "name_en": "Drinks", "subtitle_vi": "Pha mỗi sáng", "subtitle_en": "Brewed every morning", "tagline_vi": null, "tagline_en": "brewed slowly — worth the wait"}'::jsonb,
  'a group answers both languages; a field without a value is null (the app falls back field by field)');
select is((select jsonb_build_object('name', i ->> 'name', 'name_en', i ->> 'name_en', 'description', i ->> 'description', 'description_en', i -> 'description_en',
    'labels', i -> 'labels', 'sizes', (select jsonb_agg(jsonb_build_object('label', s ->> 'label', 'label_en', s -> 'label_en')) from jsonb_array_elements(i -> 'sizes') s))
  from cm, jsonb_array_elements(m -> 'categories') c, jsonb_array_elements(c -> 'items') i where i ->> 'id' = pg_temp.id('item_ts')::text),
  '{"name": "Trà sữa", "name_en": "Milk tea", "description": "trà, sữa", "description_en": null, "labels": ["must_try"], "sizes": [{"label": "M", "label_en": "Medium"}, {"label": "L", "label_en": null}]}'::jsonb,
  'an item answers both languages, its mark must_try and each size''s English label');
select is((select g ->> 'name' || '/' || (g ->> 'name_en') || '/' || (g -> 'options' -> 0 ->> 'name_en') || '/' || coalesce(g -> 'options' -> 1 ->> 'name_en', 'null')
  from cm, jsonb_array_elements(m -> 'option_groups') g), 'Topping/Add-ons/Pearls/null', 'topping groups and toppings answer their English names');
select is((select i -> 'name_en' from cm, jsonb_array_elements(m -> 'categories') c, jsonb_array_elements(c -> 'items') i where i ->> 'id' = pg_temp.id('item_cf')::text), 'null'::jsonb,
  'an item without an English name answers null');

-- 3. The snapshot at placement: the Vietnamese names for staff and the English ones for the customer ---------------------
create temp table o1 as select pg_temp.place((select cust1_u from fx), jsonb_build_array(pg_temp.line('ts_m', 1, array['top_tc']), pg_temp.line('cf')), 69000) as r;
select is((select r ->> 'state' from o1), 'placed', 'a customer''s order is placed');
create temp table o1_id as select (r -> 'order' ->> 'id')::uuid as id from o1;
select is((select l.item_name || '|' || l.item_name_en || '|' || l.size_label || '|' || l.size_label_en from public.order_lines l where l.order_id = (select id from o1_id) and l.line_no = 1),
  'Trà sữa|Milk tea|M|Medium', 'the line keeps the Vietnamese and the English item name and size label');
select is((select l.options -> 0 from public.order_lines l where l.order_id = (select id from o1_id) and l.line_no = 1),
  jsonb_build_object('group_id', pg_temp.id('g_top'), 'group', 'Topping', 'group_en', 'Add-ons', 'option_id', pg_temp.id('top_tc'), 'name', 'Trân châu', 'name_en', 'Pearls', 'price', 5000),
  'a chosen topping keeps both names and its amount');
select is((select coalesce(l.item_name_en, 'null') || '|' || coalesce(l.size_label_en, 'null') from public.order_lines l where l.order_id = (select id from o1_id) and l.line_no = 2),
  'null|null', 'an item without English keeps null, for the app to show the Vietnamese name');
select is((select r -> 'order' -> 'lines' -> 0 ->> 'item_name_en' from o1), 'Milk tea', 'the placement''s answer carries the English names');
update public.menu_items set name_en = 'Bubble milk tea' where id = pg_temp.id('item_ts');
select is(pg_temp.call((select cust1_u from fx), format('select app.customer_order(%L, %L)', (select id from o1_id), (select noon from fx))) -> 'order' -> 'lines' -> 0 ->> 'item_name_en',
  'Milk tea', 'a later English rename never changes the order the customer reads');
create temp table o2 as select pg_temp.keyed(jsonb_build_array(pg_temp.line('ts_m'))) as r;
select is((select r ->> 'state' || '|' || (r -> 'order' -> 'lines' -> 0 ->> 'item_name') || '|' || (r -> 'order' -> 'lines' -> 0 ->> 'item_name_en') from o2),
  'placed|Trà sữa|Bubble milk tea', 'an order keyed at the counter snapshots both names too (staff read item_name)');
insert into public.orders (id, tenant_id, brand_id, store_id, source, order_type, table_label, business_date, order_no, status, payment_method, subtotal, total, request_id, request_hash, placed_at, accepted_at)
select 'aaaaaaaa-aaaa-4aaa-8aaa-0000000341f1', tenant_a, brand_a, store_a1, 'counter', 'table', 'Bàn 1', date '2026-11-20', 90, 'accepted', 'counter', 29000, 29000, gen_random_uuid(), repeat('0', 64),
  timestamptz '2026-11-20 09:00+07', timestamptz '2026-11-20 09:00+07' from fx;
insert into public.order_lines (tenant_id, store_id, order_id, line_no, item_id, size_id, item_name, quantity, unit_price, line_total, counts_for_stamps)
select tenant_a, store_a1, 'aaaaaaaa-aaaa-4aaa-8aaa-0000000341f1', 1, pg_temp.id('item_cf'), pg_temp.id('cf'), 'Cà phê', 1, 29000, 29000, true from fx;
select is(app.order_lines_json('aaaaaaaa-aaaa-4aaa-8aaa-0000000341f1') -> 0 -> 'item_name_en', 'null'::jsonb, 'an order from before ADR-080 answers no English name; the app reads item_name');

-- 4. "Hiện trên ứng dụng" off: gone from the app, still sold at the counter (a decision table of channel x in_app) -------
update public.menu_items set in_app = false where id = pg_temp.id('item_ts');
select is(pg_temp.app_names(), 'Bánh mì,Cà phê', 'an item hidden from the app is not in the customer menu');
select ok(not (pg_temp.customer_menu() -> 'unavailable_items' ? pg_temp.id('item_ts')::text), 'nor listed as unavailable (it is not on the app''s menu)');
select ok(not (pg_temp.call((select cust1_u from fx), format('select app.customer_menu_version(%L, %L)', 'ma-1', (select noon from fx))) -> 'unavailable_items' ? pg_temp.id('item_ts')::text),
  'nor in the poll''s unavailable items');
select is(pg_temp.counter_ids(), 'Bánh mì,Cà phê,Trà sữa', 'the counter still sells it');
create temp table cc1 as select pg_temp.check_cart((select cust1_u from fx), jsonb_build_array(pg_temp.line('ts_m'))) as r;
select is((select r ->> 'refusal' || '|' || (r -> 'removed_items' ->> 0) from cc1), 'item_unavailable|' || pg_temp.id('item_ts'), 'the cart check names it removed from the app''s menu');
create temp table p1 as select pg_temp.place((select cust2_u from fx), jsonb_build_array(pg_temp.line('ts_m')), 35000) as r;
select is((select r ->> 'refusal' || '|' || (r -> 'removed_items' ->> 0) from p1), 'item_unavailable|' || pg_temp.id('item_ts'), 'a customer cannot order it');
select is(pg_temp.keyed(jsonb_build_array(pg_temp.line('ts_m'))) ->> 'state', 'placed', 'a counter order of it is placed');
update public.menu_items set in_app = true where id = pg_temp.id('item_ts');
select is(pg_temp.voucher_of('gift_cf') ->> 'state', 'usable', 'before "Xóa món", the voucher of a gift of the coffee is usable');

-- 5. "Xóa món": who may, then its effects everywhere -------------------------------------------------------------------
select is(pg_temp.archive((select manager_a1_u from fx), pg_temp.id('item_cf'), 1) ->> 'error', '42501', 'a store-limited manager cannot archive');
select is(pg_temp.archive((select staff_u from fx), pg_temp.id('item_cf'), 1) ->> 'error', '42501', 'staff cannot archive');
select is(pg_temp.archive((select viewer_u from fx), pg_temp.id('item_cf'), 1) ->> 'error', '42501', 'a viewer cannot archive');
select is(pg_temp.archive((select owner_b_u from fx), pg_temp.id('item_cf'), 1) ->> 'error', '42501', 'another tenant''s owner cannot archive');
select is(pg_temp.archive((select cust1_u from fx), pg_temp.id('item_cf'), 1) ->> 'error', '42501', 'a customer cannot archive');
select is(pg_temp.archive((select owner_u from fx), 'aaaaaaaa-aaaa-4aaa-8aaa-0000000341ff', 1) ->> 'error', '42501', 'an unknown item is refused like a forbidden one');
select is(pg_temp.archive((select owner_u from fx), null, 1) ->> 'error', '22023', 'no item is malformed');
select is(pg_temp.archive((select owner_u from fx), pg_temp.id('item_cf'), 0) ->> 'error', '22023', 'a version below 1 is malformed');
select is(pg_temp.archive((select owner_u from fx), pg_temp.id('item_cf'), 2) ->> 'state', 'conflict', 'a stale version is a conflict');
select is(pg_temp.call((select cust1_u from fx), format('select app.customer_set_favourite(%L, true, %L)', pg_temp.id('item_cf'), (select noon from fx))) ->> 'state', 'ok',
  'a customer stars the coffee before it goes');
create temp table log0 as select count(*)::int as n from public.menu_price_changes where item_id = pg_temp.id('item_cf');
create temp table a1 as select pg_temp.archive((select owner_u from fx), pg_temp.id('item_cf'), 1) as r;
select is((select r ->> 'state' || '|' || (r ->> 'replayed') || '|' || (r -> 'item' ->> 'version') from a1), 'archived|false|2', 'the owner archives the coffee');
select is((select archived_by::text from public.menu_items where id = pg_temp.id('item_cf')), (select owner_u::text from fx), 'who archived it is kept');
select is(pg_temp.archive((select manager_u from fx), pg_temp.id('item_cf'), 1) ->> 'replayed', 'true', '"Xóa món" again is a replay');
select is((select count(*)::int from public.menu_items where id = pg_temp.id('item_cf')), 1, 'the row stays: never a delete');
select is(pg_temp.app_names(), 'Bánh mì,Trà sữa', 'an archived item leaves the customer menu');
select is(pg_temp.counter_ids(), 'Bánh mì,Trà sữa', 'and the counter''s order taking and Món tab');
create temp table mm2 as select pg_temp.manager_menu((select owner_u from fx), (select store_a1 from fx)) as m;
select is((select string_agg(i ->> 'name', ',') from mm2, jsonb_array_elements(m -> 'items') i), 'Trà sữa,Bánh mì', 'and the editor''s list');
select is((select a ->> 'name' || '|' || (a ->> 'archived_by') from mm2, jsonb_array_elements(m -> 'archived_items') a), 'Cà phê|' || (select owner_u from fx),
  'the editor lists it apart as archived, with who');
select is((select (m -> 'counts' ->> 'items') || '/' || (select g ->> 'item_count' from jsonb_array_elements(m -> 'groups') g where g ->> 'name' = 'Đồ uống') from mm2), '2/1',
  'it is no longer counted');
select is(pg_temp.save_item((select owner_u from fx), pg_temp.item('item_cf') || '{"name": "Cà phê muối"}', 2) ->> 'refusal', 'archived', 'an archived item cannot be saved any more');
create temp table cc2 as select pg_temp.check_cart((select cust1_u from fx), jsonb_build_array(pg_temp.line('cf'))) as r;
select is((select r ->> 'refusal' || '|' || (r -> 'removed_items' ->> 0) from cc2), 'item_unavailable|' || pg_temp.id('item_cf'), 'a basket holding it is told the item was removed');
select is((select r ->> 'refusal' || '|' || (r -> 'removed_items' ->> 0) from (select pg_temp.place((select cust2_u from fx), jsonb_build_array(pg_temp.line('cf')), 29000) as r) x),
  'item_unavailable|' || pg_temp.id('item_cf'), 'a customer cannot order it');
select is((select r ->> 'refusal' || '|' || (r -> 'removed_items' ->> 0) from (select pg_temp.keyed(jsonb_build_array(pg_temp.line('cf'))) as r) x),
  'item_unavailable|' || pg_temp.id('item_cf'), 'nor can the counter key it');
select is((select l.item_name from public.order_lines l where l.order_id = (select id from o1_id) and l.line_no = 2), 'Cà phê', 'an old order keeps its name');
select is((select count(*)::int from public.menu_price_changes where item_id = pg_temp.id('item_cf')), (select n from log0), 'the price log keeps its rows and writes none for the archive');
select is((select f ->> 'shown' from jsonb_array_elements(pg_temp.call((select cust1_u from fx), 'select public.customer_favourites()') -> 'items') f
  where f ->> 'item_id' = pg_temp.id('item_cf')::text), 'false', 'the customer''s favourite stays but is no longer shown');
select is(pg_temp.call((select cust2_u from fx), format('select app.customer_set_favourite(%L, true, %L)', pg_temp.id('item_cf'), (select noon from fx))) ->> 'refusal', 'unknown_item',
  'an archived item cannot be starred');
select is(pg_temp.call((select owner_u from fx), format('select app.manager_reorder_menu(%L, %L, %L, %L::uuid[], %L::uuid[], %L)', (select brand_a from fx), 'items', pg_temp.id('cat_drink'),
  array[pg_temp.id('item_ts')], array[pg_temp.id('item_ts')], (select noon from fx))) ->> 'replayed', 'true', 'the order of a group no longer holds it');

-- 6. A size or a topping that no longer exists ------------------------------------------------------------------------
select is(pg_temp.save_item((select owner_u from fx), jsonb_set(pg_temp.item('item_ts'), '{sizes}', (pg_temp.item('item_ts') -> 'sizes') - 1), pg_temp.version('item_ts')) ->> 'state', 'saved',
  'size L of the milk tea is removed');
select is((select r ->> 'refusal' || '|' || (r -> 'removed_items' ->> 0) from (select pg_temp.check_cart((select cust1_u from fx), jsonb_build_array(pg_temp.line('ts_l'))) as r) x),
  'item_unavailable|' || pg_temp.id('ts_l'), 'a basket holding the removed size is told it was removed (by the size, the only id left)');
select is((select r ->> 'refusal' from (select pg_temp.keyed(jsonb_build_array(pg_temp.line('ts_l'))) as r) x), 'item_unavailable', 'the counter cannot key a removed size');
select is(pg_temp.save_toppings((select owner_u from fx), pg_temp.toppings('g_top') || jsonb_build_object('options', (pg_temp.toppings('g_top') -> 'options') - 1), pg_temp.group_version('g_top')) ->> 'state',
  'saved', 'the topping Thạch is removed');
create temp table cc3 as select pg_temp.check_cart((select cust1_u from fx), jsonb_build_array(pg_temp.line('ts_m', 1, array['top_th']))) as r;
select is((select r ->> 'refusal' || '|' || (r -> 'bad_lines' ->> 0) || '|' || (r -> 'removed_options' ->> 0) from cc3), 'option_invalid|1|' || pg_temp.id('top_th'),
  'a basket holding the removed topping is told which line and which topping');

-- 7. The price log read -------------------------------------------------------------------------------------------------
select is(pg_temp.price_log((select staff_u from fx)) ->> 'error', '42501', 'staff do not read the price log');
select is(pg_temp.price_log((select viewer_u from fx)) ->> 'error', '42501', 'a viewer does not read it through the editor');
select is(pg_temp.price_log((select owner_b_u from fx)) ->> 'error', '42501', 'another tenant''s owner is refused');
select is(pg_temp.price_log((select cust1_u from fx)) ->> 'error', '42501', 'a customer is refused');
select ok((pg_temp.price_log((select manager_a1_u from fx)) -> 'entries') is not null, 'a manager of the store reads it');
select is(pg_temp.price_log((select owner_u from fx), null, 0) ->> 'error', '22023', 'a page of 0 rows is malformed');
select is(pg_temp.price_log((select owner_u from fx), null, 201) ->> 'error', '22023', 'a page of 201 rows is malformed');
select is(pg_temp.price_log((select owner_u from fx), 0, 50) ->> 'error', '22023', 'a cursor of 0 is malformed');
select is(jsonb_array_length(pg_temp.price_log((select owner_u from fx), null, 200) -> 'entries'), (select count(*)::int from public.menu_price_changes where brand_id = (select brand_a from fx)),
  'a page of 200 holds the whole log of the brand, and nothing of another brand');
create temp table pl as select pg_temp.price_log((select owner_u from fx), null, 1) as r;
select ok((select (r ->> 'next_before')::bigint = (r -> 'entries' -> 0 ->> 'id')::bigint from pl), 'a full page names the cursor of the next');
select is(jsonb_array_length(pg_temp.price_log((select owner_u from fx), (select (r ->> 'next_before')::bigint from pl), 200) -> 'entries'),
  (select count(*)::int - 1 from public.menu_price_changes where brand_id = (select brand_a from fx)), 'the next page starts after it');
select is((select string_agg(distinct e ->> 'kind', ',') from jsonb_array_elements(pg_temp.price_log((select owner_u from fx), null, 200) -> 'entries') e), 'new_item,new_option',
  'the fixture''s first prices read as new items (derived for sizes set outside an editor save) and new toppings');

-- 8. An offer and an archived item (the coffee, archived in section 5): never picked or named again; a voucher whose
--    every gift was archived is unavailable, one with a gift left stays usable for it -----------------------------------
create temp table mo as select pg_temp.call((select owner_u from fx), format('select app.manager_offers(%L, %L)', (select store_a1 from fx), (select noon from fx))) as r;
select is((select string_agg(i ->> 'name', ',' order by n) from mo, jsonb_array_elements(r -> 'menu') with ordinality as x (i, n)), 'Trà sữa,Bánh mì',
  'Quản lý → Ưu đãi no longer offers the archived coffee to pick');
select is((select string_agg(i ->> 'name', ',') from mo, jsonb_array_elements(r -> 'offers') o, jsonb_array_elements(o -> 'items') i where o ->> 'id' = pg_temp.offer('gift_cf')::text),
  'Cà phê', 'the manager still reads what an older offer names, the archived item included');
create function pg_temp.create_offer(p_offer jsonb) returns jsonb language sql as $$
  select pg_temp.call((select owner_u from fx), format('select app.manager_create_offer(%L, %L::jsonb, %L)', (select store_a1 from fx),
    jsonb_build_object('request_id', gen_random_uuid(), 'name', 'Ưu đãi 341') || p_offer, (select noon from fx)));
$$;
select is((select r ->> 'state' || '|' || (r ->> 'refusal') || '|' || (r ->> 'field')
  from (select pg_temp.create_offer(jsonb_build_object('kind', 'free_item', 'items', jsonb_build_array(pg_temp.id('item_cf')))) as r) x),
  'refused|not_in_menu|items', 'a new gift of the archived coffee is refused as not on the menu');
select is((select r ->> 'refusal' || '|' || (r ->> 'field')
  from (select pg_temp.create_offer(jsonb_build_object('kind', 'free_item', 'items', jsonb_build_array(pg_temp.id('item_bm'), pg_temp.id('item_cf')))) as r) x),
  'not_in_menu|items', 'even beside an item still on the menu');
select is((select r ->> 'refusal' || '|' || (r ->> 'field')
  from (select pg_temp.create_offer(jsonb_build_object('kind', 'percent_off', 'percent', 10, 'excluded', jsonb_build_array(pg_temp.id('item_cf')))) as r) x),
  'not_in_menu|excluded', 'nor can a new discount exclude it');
create temp table bread_offer as select pg_temp.create_offer(jsonb_build_object('kind', 'free_item', 'items', jsonb_build_array(pg_temp.id('item_bm')))) as r;
select is((select r ->> 'state' from bread_offer), 'created', 'a gift of the bread, still on the menu, is drafted');
select is(pg_temp.run(format($q$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_menu_item_ids, valid_days, status)
  values (%L, %L, 'm341-new-cf', 'Tặng cà phê mới', 'free_item', array[%L]::uuid[], 30, 'draft')$q$, (select tenant_a from fx), (select brand_a from fx), pg_temp.id('item_cf'))),
  '22023', 'no writer names the archived item in a new offer (the coupon guard)');
select is(pg_temp.run(format($q$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_percent, excluded_menu_item_ids, valid_days, status)
  values (%L, %L, 'm341-new-ex', 'Giảm 10%% mới', 'percent_off', 10, array[%L]::uuid[], 30, 'draft')$q$, (select tenant_a from fx), (select brand_a from fx), pg_temp.id('item_cf'))),
  '22023', 'nor excludes it in a new one');
select is(pg_temp.run(format('update public.coupons set reward_menu_item_ids = reward_menu_item_ids || %L::uuid where id = %L', pg_temp.id('item_cf'),
  (select r -> 'offer' ->> 'id' from bread_offer))), '22023', 'nor adds it to an offer that did not name it');
select is(pg_temp.run(format('update public.coupons set reward_menu_item_ids = reward_menu_item_ids where id = %L', pg_temp.offer('gift_cf_bm'))), 'ok',
  'an offer that named it before the archive is not rewritten: writing its list again passes');
select is(pg_temp.run(format('update public.coupons set status = %L where id = %L', 'approved', pg_temp.offer('draft_cf'))), 'ok',
  'and an older draft naming it can still be approved');
select is((select v ->> 'state' || '|' || (v -> 'items')::text from (select pg_temp.voucher_of('gift_cf') as v) x), 'unavailable|["Cà phê"]',
  'the voucher of a gift whose only item was archived is unavailable, and still says what it gave');
select is((select v ->> 'state' || '|' || (v -> 'items')::text from (select pg_temp.voucher_of('gift_cf_bm') as v) x), 'usable|["Bánh mì"]',
  'a voucher with another gift left stays usable and names only the item still on the menu');
select is((select v ->> 'state' || '|' || (v -> 'excluded')::text from (select pg_temp.voucher_of('pct_no_cf') as v) x), 'usable|[]',
  'a discount no longer names the archived item it excluded');
create function pg_temp.check_voucher(p_key text, p_lines jsonb) returns jsonb language sql as $$
  select pg_temp.call((select cust1_u from fx), format('select app.customer_check_cart(%L::jsonb, %L)',
    jsonb_build_object('store', 'ma-1', 'type', 'table', 'lines', p_lines, 'voucher', (select voucher from offers where key = p_key)), (select noon from fx)));
$$;
select is(pg_temp.check_voucher('gift_cf', jsonb_build_array(pg_temp.line('bm'))) ->> 'voucher', 'voucher_unavailable',
  'the basket''s check answers that voucher unavailable, not "not for these items"');
select is((select pg_temp.call((select cust1_u from fx), format('select app.customer_place_order(%L::jsonb, %L)', jsonb_build_object('request_id', gen_random_uuid(),
    'store', 'ma-1', 'type', 'table', 'table_token', (select token from tok), 'payment', 'counter', 'lines', jsonb_build_array(pg_temp.line('bm')), 'expected_total', 30000,
    'voucher', (select voucher from offers where key = 'gift_cf')), (select noon from fx))) ->> 'refusal'), 'voucher_unavailable', 'and placement refuses it');
select is((select r ->> 'voucher' || '|' || (r ->> 'discount_amount') from (select pg_temp.check_voucher('gift_cf_bm', jsonb_build_array(pg_temp.line('bm'))) as r) x),
  'applied|30000', 'the gift left still applies');
update public.menu_items set in_app = false where id = pg_temp.id('item_bm');
select is(pg_temp.voucher_of('gift_cf_bm') ->> 'state', 'usable', 'hiding the bread from the app is temporary, like sold out: the voucher stays usable');
update public.menu_items set in_app = true where id = pg_temp.id('item_bm');

select * from finish();
rollback;
