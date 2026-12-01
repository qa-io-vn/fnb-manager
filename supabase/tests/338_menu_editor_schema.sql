-- The bilingual menu and the menu editor, schema (ADR-080): the English columns and their checks, the group's subtitle
-- and tagline, in_app and archived_at, the third mark must_try, the versions, the price log's item and size names, the
-- order lines' English names, the customer's language; the direct writes of the menu closed for every role.
-- Techniques: equivalence partitions and boundaries of every text (0, max and one past; one line; control and
-- bidirectional characters; markup kept as text), a decision table of role x direct write, regression of the price
-- log trigger.
begin;
select plan(57);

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

-- 1. The columns --------------------------------------------------------------------------------------------------------
select has_column('public', 'menu_items', 'name_en', 'menu_items has an English name');
select has_column('public', 'menu_items', 'description_en', 'menu_items has an English description');
select col_default_is('public', 'menu_items', 'in_app', 'true', 'an item is shown in the app until the manager hides it');
select col_not_null('public', 'menu_items', 'in_app', 'in_app is never null');
select col_type_is('public', 'menu_items', 'archived_at', 'timestamp with time zone', 'Xóa món is an instant, never a delete');
select col_default_is('public', 'menu_items', 'version', '1', 'an item starts at version 1');
select has_column('public', 'menu_categories', 'subtitle_vi', 'a group has a subtitle in Vietnamese');
select has_column('public', 'menu_categories', 'tagline_en', 'a group has a tagline in English');
select col_default_is('public', 'menu_categories', 'in_app', 'true', 'a group is shown in the app until hidden');
select has_column('public', 'menu_item_sizes', 'label_en', 'a size has an English label');
select has_column('public', 'menu_option_groups', 'name_en', 'a topping group has an English name');
select has_column('public', 'menu_options', 'name_en', 'a topping has an English name');
select has_column('public', 'order_lines', 'item_name_en', 'an order line keeps the English item name');
select has_column('public', 'order_lines', 'size_label_en', 'an order line keeps the English size label');
select has_column('public', 'menu_price_changes', 'item_name', 'the price log names the item apart');

-- 2. The text rules (equivalence partitions and boundaries), checked by the tables for every writer -----------------------
select is(
  (select string_agg(r, ',' order by n) from (
    select n, app.menu_text_valid(t, 10)::text as r
    from unnest(array['abc', repeat('a', 10), repeat('a', 11), '', ' abc', 'abc ', 'a' || chr(10) || 'b', 'a' || chr(9) || 'b',
      'a' || U&'\202E' || 'b', 'a' || U&'\200F' || 'b', 'a' || U&'\2066' || 'b', '<b>x</b>', 'Cà phê ♡']) with ordinality as x (t, n)) y),
  'true,true,false,false,false,false,false,false,false,false,false,true,true',
  'a menu text: 1 to the bound, trimmed, one line, no control and no bidirectional control; markup and symbols are text'
);
select is(app.menu_text_valid(null, 10), false, 'a missing text is not a valid text');
select is(
  (select string_agg(r, ',' order by n) from (
    select n, app.menu_text_valid(t, 10)::text as r
    from unnest(array['a' || U&'\061C' || 'b', 'a' || U&'\2028' || 'b', 'a' || U&'\2029' || 'b', 'a' || U&'\200B' || 'b', 'a' || U&'\2060' || 'b',
      'a' || U&'\2064' || 'b', U&'\FEFF' || 'ab', 'a' || U&'\200C' || 'b', U&'\+01F468\200D\+01F373']) with ordinality as x (t, n)) y),
  'false,false,false,false,false,false,false,true,true',
  'whatever the locale (the stacks'' ICU [[:cntrl:]] misses U+2028 and U+2029): no Arabic letter mark, line or paragraph separator, zero-width space, word joiner, invisible operator or zero-width no-break space; the joiners of an emoji or a script stay'
);

create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
select is(pg_temp.try($$update public.menu_items set name_en = repeat('a', 60) where name = 'Cà phê'$$), 'ok', 'an English name of 60 characters is kept');
select is(pg_temp.try($$update public.menu_items set name_en = repeat('a', 61) where name = 'Cà phê'$$), '23514', 'an English name of 61 characters is refused');
select is(pg_temp.try($$update public.menu_items set name_en = '' where name = 'Cà phê'$$), '23514', 'an empty English name is refused (null means none)');
select is(pg_temp.try($$update public.menu_items set name_en = 'Iced' || chr(10) || 'coffee' where name = 'Cà phê'$$), '23514', 'an English name on two lines is refused');
select is(pg_temp.try($$update public.menu_items set name_en = 'Iced ' || U&'\202E' || 'eeffoc' where name = 'Cà phê'$$), '23514', 'a right-to-left override in a name is refused');
select is(pg_temp.try($$update public.menu_items set description_en = repeat('d', 200) where name = 'Cà phê'$$), 'ok', 'an English description of 200 characters is kept');
select is(pg_temp.try($$update public.menu_items set description_en = repeat('d', 201) where name = 'Cà phê'$$), '23514', 'an English description of 201 characters is refused');
select is(pg_temp.try($$update public.menu_items set description_en = 'see www.example.com' where name = 'Cà phê'$$), '23514', 'an English description with a link is refused');
select is(pg_temp.try($$update public.menu_items set description_en = 'call 0901 234 567' where name = 'Cà phê'$$), '23514', 'an English description with a phone number is refused');
select is(pg_temp.try($$update public.menu_items set labels = array['must_try'] where name = 'Cà phê'$$), 'ok', 'must_try is a mark');
select is(pg_temp.try($$update public.menu_items set labels = array['best_seller', 'must_try', 'new'] where name = 'Cà phê'$$), 'ok', 'the three marks are the only codes the column takes');
select is(pg_temp.try($$update public.menu_items set labels = array['recommended'] where name = 'Cà phê'$$), '23514', 'an unknown mark is refused');
select is(pg_temp.try($$update public.menu_items set version = 0 where name = 'Cà phê'$$), '23514', 'a version below 1 is refused');
select is(pg_temp.try($$update public.menu_categories set name_en = repeat('g', 40) where name = 'Đồ ăn'$$), 'ok', 'a group''s English name of 40 characters is kept');
select is(pg_temp.try($$update public.menu_categories set name_en = repeat('g', 41) where name = 'Đồ ăn'$$), '23514', 'a group''s English name of 41 characters is refused');
select is(pg_temp.try($$update public.menu_categories set subtitle_vi = repeat('s', 60), subtitle_en = repeat('s', 60) where name = 'Đồ ăn'$$), 'ok', 'subtitles of 60 characters are kept');
select is(pg_temp.try($$update public.menu_categories set subtitle_en = repeat('s', 61) where name = 'Đồ ăn'$$), '23514', 'a subtitle of 61 characters is refused');
select is(pg_temp.try($$update public.menu_categories set tagline_vi = repeat('t', 120) where name = 'Đồ ăn'$$), 'ok', 'a tagline of 120 characters is kept');
select is(pg_temp.try($$update public.menu_categories set tagline_vi = repeat('t', 121) where name = 'Đồ ăn'$$), '23514', 'a tagline of 121 characters is refused');
select is(pg_temp.try($$update public.menu_item_sizes set label_en = repeat('h', 20) where label = 'M'$$), 'ok', 'an English size label of 20 characters is kept');
select is(pg_temp.try($$update public.menu_item_sizes set label_en = repeat('h', 21) where label = 'M'$$), '23514', 'an English size label of 21 characters is refused');
select is(pg_temp.try($$update public.menu_option_groups set name_en = repeat('o', 41) where name = 'Topping'$$), '23514', 'a topping group''s English name of 41 characters is refused');
select is(pg_temp.try($$update public.menu_options set name_en = repeat('o', 40) where name = 'Thạch'$$), 'ok', 'a topping''s English name of 40 characters is kept');
select is(pg_temp.try($$update public.menu_options set name_en = repeat('o', 41) where name = 'Thạch'$$), '23514', 'a topping''s English name of 41 characters is refused');
select is(pg_temp.try($$update app.customer_logins set language = 'fr' where zalo_user_id = 'syn-zalo-338-1'$$), '23514', 'a language other than follow_zalo, vi, en is refused');

-- 3. The direct writes are closed: the editor functions are the only write path (a decision table of role x write) ------
select is(pg_temp.as_user((select owner_u from fx), $$update public.menu_items set name = 'X' where name = 'Cà phê'$$), '42501', 'an owner can no longer update an item directly');
select is(pg_temp.as_user((select manager_u from fx), $$update public.menu_item_sizes set price = 1000 where label = 'M'$$), '42501', 'a manager can no longer change a price directly');
select is(pg_temp.as_user((select owner_u from fx), $$delete from public.menu_items where name = 'Bánh mì'$$), '42501', 'an owner can no longer delete an item (Xóa món archives)');
select is(pg_temp.as_user((select manager_u from fx),
  format($$insert into public.menu_categories (tenant_id, brand_id, name) values (%L, %L, 'Nhóm mới')$$, (select tenant_a from fx), (select brand_a from fx))),
  '42501', 'a manager can no longer add a group directly');
select is(pg_temp.as_user((select owner_u from fx), $$update public.menu_options set price_delta = 1 where name = 'Thạch'$$), '42501', 'an owner can no longer change a topping''s amount directly');
select is(pg_temp.as_user((select owner_u from fx), $$update public.menu_option_groups set max_select = 3 where name = 'Topping'$$), '42501', 'an owner can no longer change a topping group directly');
select is(pg_temp.as_user((select owner_u from fx), $$delete from public.menu_item_option_groups$$), '42501', 'an owner can no longer unlink toppings directly');
select is(pg_temp.as_user((select staff_u from fx), $$update public.menu_items set visible = false$$), '42501', 'staff never write the menu');
select is(
  (select count(*)::integer from pg_policies where schemaname = 'public' and cmd in ('INSERT', 'UPDATE', 'DELETE')
     and tablename in ('menu_categories', 'menu_items', 'menu_item_sizes', 'menu_option_groups', 'menu_options', 'menu_item_option_groups')),
  0, 'no write policy is left on the six menu tables');
select is(pg_temp.as_user((select viewer_u from fx), format($$select count(*) from public.menu_items where brand_id = %L$$, (select brand_a from fx))), '3',
  'owners, managers and viewers still read the menu rows');
select is(pg_temp.as_user((select manager_a1_u from fx),
  format($$insert into public.menu_store_items (tenant_id, store_id, item_id, offered) values (%L, %L, %L, false)$$, (select tenant_a from fx), (select store_a1 from fx), pg_temp.id('item_bm'))),
  'rows:1', 'a store''s availability (offered) stays a store manager''s direct write');

-- 4. The price log trigger names the item and the size apart ---------------------------------------------------------
update public.menu_item_sizes set price = 36000 where id = pg_temp.id('ts_m');
select is(
  (select c.item_name || '|' || c.size_label || '|' || c.subject_name || '|' || c.old_price::bigint || '>' || c.new_price::bigint
   from public.menu_price_changes c where c.size_id = pg_temp.id('ts_m') order by c.id desc limit 1),
  'Trà sữa|M|Trà sữa (M)|35000>36000', 'a price change logs the item''s name and the size''s label apart, beside the subject as before');
update public.menu_item_sizes set price = 36000 where id = pg_temp.id('ts_m');
select is((select count(*)::integer from public.menu_price_changes c where c.size_id = pg_temp.id('ts_m')), 2, 'an update that keeps the price logs nothing');

-- 5. The helper functions are the server's only ----------------------------------------------------------------------
select ok(
  not has_function_privilege('authenticated', 'app.manager_save_menu_item(jsonb, integer, timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'app.menu_rows(uuid, uuid, timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'app.order_price_lines(uuid, uuid, text, jsonb, timestamptz, text)', 'execute')
  and not has_function_privilege('anon', 'public.manager_save_menu_item(jsonb, integer)', 'execute')
  and has_function_privilege('authenticated', 'public.manager_save_menu_item(jsonb, integer)', 'execute')
  and not has_function_privilege('anon', 'public.customer_set_language(text)', 'execute'),
  'the app halves run for no API role; the public wrappers for authenticated only');

select * from finish();
rollback;
