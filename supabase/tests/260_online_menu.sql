-- Online ordering phase 1 (ADR-058, deep dive sections 3 and 12): the curated online menu, the price decision table,
-- the orderable decision table, the phase 1 ordering state, seeding and the customer menu.
-- Test design: decision tables (price: order type x store takeaway x item takeaway x store list, 16 rules; orderable:
-- each failing condition once plus the all-true row), equivalence partitions and boundaries (description 60/61,
-- display name 60/61, opening span edges to the second), state of the menu version, and authorisation by role.
begin;
select plan(122);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000026001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000026002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000026001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000026002'::uuid as account_b,
  'cccccccc-cccc-4ccc-8ccc-000000026003'::uuid as account_x,
  'ffffffff-ffff-4fff-8fff-000000026001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000026002'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000026003'::uuid as store_b1,
  'ffffffff-ffff-4fff-8fff-000000026004'::uuid as store_x,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000026001'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000026002'::uuid as brand_b,
  '99999999-9999-4999-8999-000000026001'::uuid as app_a,
  '99999999-9999-4999-8999-000000026002'::uuid as app_b,
  'eeeeeeee-eeee-4eee-8eee-000000026001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000026002'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000026003'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000026004'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000026005'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000026006'::uuid as owner_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000026011'::uuid as customer_u,
  'eeeeeeee-eeee-4eee-8eee-000000026012'::uuid as customer_b_u,
  timestamptz '2026-11-25 10:00:00+07' as noon;
grant select on fx to authenticated, anon;

-- The number of rows a statement changes, run as the current role.
create function pg_temp.affected(p_statement text)
returns integer
language plpgsql
as $fn$
declare
  v_count integer;
begin
  execute p_statement;
  get diagnostics v_count = row_count;
  return v_count;
end;
$fn$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'ordering-260-' || right(u.id::text, 4) || '@example.com',
  case when u.customer_of is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.customer_of) end
from fx cross join lateral (values
  (fx.owner_u, null::uuid), (fx.manager_u, null), (fx.manager_a1_u, null), (fx.viewer_u, null), (fx.staff_u, null),
  (fx.owner_a1_u, null), (fx.customer_u, fx.tenant_a), (fx.customer_b_u, fx.tenant_b)
) as u (id, customer_of);

insert into public.tenants (id, slug, name)
select tenant_a, 'ordering-260-a', 'Ordering 260 A' from fx union all
select tenant_b, 'ordering-260-b', 'Ordering 260 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'ordering-260-a', 'Synthetic account A' from fx union all
select account_x, tenant_a, 'mock', 'ordering-260-x', 'Synthetic account X' from fx union all
select account_b, tenant_b, 'mock', 'ordering-260-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select store_a1, tenant_a, account_a, 'o260-a1', 'sa-1', 'Synthetic store A1',
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb from fx union all
select store_a2, tenant_a, account_a, 'o260-a2', 'sa-2', 'Synthetic store A2', null from fx union all
select store_x, tenant_a, account_x, 'o260-x', 'sx-1', 'Synthetic store X', null from fx union all
select store_b1, tenant_b, account_b, 'o260-b1', 'sb-1', 'Synthetic store B1', null from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select fx.tenant_a, m.user_id, m.role::public.tenant_role, m.store_ids
from fx cross join lateral (values
  (fx.owner_u, 'owner', null::uuid[]), (fx.manager_u, 'manager', null), (fx.manager_a1_u, 'manager', array[fx.store_a1]),
  (fx.viewer_u, 'viewer', null), (fx.staff_u, 'staff', array[fx.store_a1]), (fx.owner_a1_u, 'owner', array[fx.store_a1])
) as m (user_id, role, store_ids);
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-260-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-260-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-260-1', customer_u from fx union all
select tenant_b, app_b, 'syn-zalo-260-2', customer_b_u from fx;

insert into public.item_types (tenant_id, pos_account_id, external_id, name)
select tenant_a, account_a, 'T-DRINK', 'Đồ uống' from fx union all
select tenant_a, account_a, 'T-BEER', 'Bia' from fx union all
select tenant_a, account_a, 'T-FOOD', 'Món ăn' from fx;

-- POS items. P1..P8: the price decision table (item list price 30,000 each). O*: the orderable decision table.
insert into public.items (tenant_id, pos_account_id, external_id, name, base_name, size_label, item_type_external_id, list_price, takeaway_price, is_modifier, active)
select fx.tenant_a, fx.account_a, v.ext, v.name, v.base, v.size, v.type, v.list, v.ta, v.modifier, v.active
from fx cross join lateral (values
  ('P1', 'Giá 1', 'Giá 1', null, 'T-DRINK', 30000.00, 32000.00, false, true),
  ('P2', 'Giá 2', 'Giá 2', null, 'T-DRINK', 30000.00, 32000.00, false, true),
  ('P3', 'Giá 3', 'Giá 3', null, 'T-DRINK', 30000.00, null, false, true),
  ('P4', 'Giá 4', 'Giá 4', null, 'T-DRINK', 30000.00, null, false, true),
  ('P5', 'Giá 5', 'Giá 5', null, 'T-DRINK', 30000.00, 32000.00, false, true),
  ('P6', 'Giá 6', 'Giá 6', null, 'T-DRINK', 30000.00, 32000.00, false, true),
  ('P7', 'Giá 7', 'Giá 7', null, 'T-DRINK', 30000.00, null, false, true),
  ('P8', 'Giá 8', 'Giá 8', null, 'T-DRINK', 30000.00, null, false, true),
  ('OK', 'Món được', 'Món được', null, 'T-FOOD', 45000.00, null, false, true),
  ('HIDDEN', 'Món ẩn', 'Món ẩn', null, 'T-FOOD', 45000.00, null, false, true),
  ('SECTION_OFF', 'Món mục ẩn', 'Món mục ẩn', null, 'T-FOOD', 45000.00, null, false, true),
  ('BEER', 'Bia Lon', 'Bia Lon', null, 'T-BEER', 25000.00, null, false, true),
  ('INACTIVE', 'Món ngừng', 'Món ngừng', null, 'T-FOOD', 45000.00, null, false, false),
  ('MODIFIER', 'Ít đá', 'Ít đá', null, 'T-DRINK', 0, null, true, true),
  ('STORE_OFF', 'Món tắt ở cửa hàng', 'Món tắt ở cửa hàng', null, 'T-FOOD', 45000.00, null, false, true),
  ('NOT_OFFERED', 'Món không bán online', 'Món không bán online', null, 'T-FOOD', 45000.00, null, false, true),
  ('ZERO', 'Món giá 0', 'Món giá 0', null, 'T-FOOD', 0, null, false, true),
  ('NULLPRICE', 'Món chưa giá', 'Món chưa giá', null, 'T-FOOD', null, null, false, true),
  ('FRACTION', 'Món lẻ', 'Món lẻ', null, 'T-FOOD', 45000.50, null, false, true),
  ('TA_ONLY', 'Món mang đi', 'Món mang đi', null, 'T-FOOD', 45000.00, 47000.00, false, true),
  ('TS-M', 'Trà sữa M', 'Trà sữa', 'M', 'T-DRINK', 35000.00, null, false, true),
  ('TS-L', 'Trà sữa L', 'Trà sữa', 'L', 'T-DRINK', 42000.00, null, false, true)
) as v (ext, name, base, size, type, list, ta, modifier, active);
insert into public.items (tenant_id, pos_account_id, external_id, name, list_price)
select tenant_a, account_x, 'XITEM', 'Món tài khoản khác', 20000 from fx union all
select tenant_b, account_b, 'BITEM', 'Món B', 20000 from fx;
insert into public.store_items (tenant_id, store_id, item_external_id, list_price, takeaway_price, active)
select fx.tenant_a, fx.store_a1, v.ext, v.list, v.ta, v.active
from fx cross join lateral (values
  ('P1', 35000.00, 41000.00, true), ('P2', null, 41000.00, true), ('P3', 35000.00, 41000.00, true), ('P4', null, 41000.00, true),
  ('P5', 35000.00, null, true), ('P6', null, null, true), ('P7', 35000.00, null, true), ('P8', null, null, true),
  ('STORE_OFF', null, null, false)
) as v (ext, list, ta, active);

-- 1. Structure and privileges --------------------------------------------------------------------------------------
select has_table('public', 'online_menu_sections', 'online_menu_sections exists');
select has_table('public', 'online_menu_items', 'online_menu_items exists');
select has_table('public', 'online_menu_store_items', 'online_menu_store_items exists');
select has_table('public', 'ordering_store_settings', 'ordering_store_settings exists');
select ok(
  not has_table_privilege('authenticated', 'app.online_menu_versions', 'select')
  and not has_table_privilege('service_role', 'app.online_menu_versions', 'select'),
  'no API role reads app.online_menu_versions'
);
select ok(
  not has_function_privilege('authenticated', 'app.online_item_price(uuid, uuid, text, text)', 'execute')
  and not has_function_privilege('authenticated', 'app.ordering_state(uuid, text, timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'app.customer_menu(text, text, timestamptz)', 'execute'),
  'authenticated executes none of the app halves'
);
select ok(
  has_function_privilege('authenticated', 'public.customer_menu(text, text)', 'execute')
  and not has_function_privilege('anon', 'public.customer_menu(text, text)', 'execute')
  and has_function_privilege('authenticated', 'public.seed_online_menu(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.seed_online_menu(uuid)', 'execute'),
  'customer_menu and seed_online_menu are for signed-in callers only'
);

-- 2. Seeding: owner with every store only; one section per POS type; items visible unless restricted; idempotent ----
select set_config('request.jwt.claims', jsonb_build_object('sub', (select manager_u from fx), 'role', 'authenticated')::text, true);
set local role authenticated;
select throws_ok($$select public.seed_online_menu('bbbbbbbb-bbbb-4bbb-8bbb-000000026001')$$, '42501', null, 'a manager cannot seed the menu');
reset role;
select set_config('request.jwt.claims', jsonb_build_object('sub', (select owner_a1_u from fx), 'role', 'authenticated')::text, true);
set local role authenticated;
select throws_ok($$select public.seed_online_menu('bbbbbbbb-bbbb-4bbb-8bbb-000000026001')$$, '42501', null, 'an owner limited to one store cannot seed the menu');
reset role;
select set_config('request.jwt.claims', jsonb_build_object('sub', (select owner_u from fx), 'role', 'authenticated')::text, true);
set local role authenticated;
select throws_ok($$select public.seed_online_menu('bbbbbbbb-bbbb-4bbb-8bbb-000000026002')$$, '42501', null, 'an owner cannot seed another tenant''s brand');
create temp table seed_1 as select public.seed_online_menu((select brand_a from fx)) as r;
create temp table seed_2 as select public.seed_online_menu((select brand_a from fx)) as r;
reset role;
select is((select (r ->> 'sections_created')::int from seed_1), 3, 'the first seed makes one section per POS item type used');
select is((select (r ->> 'items_created')::int from seed_1), 20, 'the first seed adds every active non-modifier POS item of the brand''s account');
select is((select (r ->> 'items_restricted')::int from seed_1), 1, 'the beer is marked restricted');
select is((select r ->> 'items_created' from seed_2) || '/' || (select r ->> 'sections_created' from seed_2), '0/0', 'a second seed adds nothing');
select is(
  (select string_agg(s.name, ',' order by s.sort_order) from public.online_menu_sections s where s.brand_id = (select brand_a from fx)),
  'Bia,Đồ uống,Món ăn',
  'sections are named as the POS names its types, in name order'
);
select ok(
  (select bool_and(m.visible) from public.online_menu_items m where m.brand_id = (select brand_a from fx) and m.item_external_id <> 'BEER'),
  'seeded items are visible (the owner''s answer of 2026-11-26)'
);
select is(
  (select m.visible::text || '/' || m.restricted::text from public.online_menu_items m where m.item_external_id = 'BEER'),
  'false/true',
  'a seeded beer is restricted and hidden'
);
select ok(
  not exists (select 1 from public.online_menu_items m where m.item_external_id in ('MODIFIER', 'INACTIVE', 'XITEM', 'BITEM')),
  'modifiers, inactive items, other accounts and other tenants are not seeded'
);
insert into public.items (tenant_id, pos_account_id, external_id, name, item_type_external_id, list_price)
select tenant_a, account_a, 'NEW1', 'Món mới', 'T-FOOD', 50000 from fx;
select set_config('request.jwt.claims', jsonb_build_object('sub', (select owner_u from fx), 'role', 'authenticated')::text, true);
set local role authenticated;
create temp table seed_3 as select public.seed_online_menu((select brand_a from fx)) as r;
reset role;
select is((select (r ->> 'items_created')::int from seed_3), 1, 'a later seed adds only the new POS item');
select is(
  (select s.name from public.online_menu_items m join public.online_menu_sections s on s.id = m.section_id where m.item_external_id = 'NEW1'),
  'Món ăn',
  'a later seed puts the new item into its type''s section'
);

-- Curation for the decision table.
update public.online_menu_items set visible = false where item_external_id = 'HIDDEN';
insert into public.online_menu_sections (tenant_id, brand_id, name, sort_order, visible)
select tenant_a, brand_a, 'Mục ẩn', 90, false from fx;
update public.online_menu_items set section_id = (select id from public.online_menu_sections where name = 'Mục ẩn') where item_external_id = 'SECTION_OFF';
update public.online_menu_items set order_types = array['takeaway'] where item_external_id = 'TA_ONLY';
insert into public.online_menu_store_items (tenant_id, store_id, pos_account_id, item_external_id, offered)
select tenant_a, store_a1, account_a, 'NOT_OFFERED', false from fx;
insert into public.ordering_store_settings (store_id, tenant_id, enabled)
select store_a1, tenant_a, true from fx;
-- Phase 2 adds staff presence and the last-order cut-off (pgTAP 261); the phase 1 rules run without them.
update public.ordering_store_settings set staff_presence_required = false, last_order_minutes = 0 where store_id = (select store_a1 from fx);

-- 3. The price decision table (section 3.1): 16 rules, each once ---------------------------------------------------
select is(app.online_item_price((select store_a1 from fx), (select account_a from fx), v.ext, v.type), v.expected, format('price rule %s %s', v.ext, v.type))
from (values
  ('P1', 'table', 35000.00), ('P1', 'takeaway', 41000.00),
  ('P2', 'table', 30000.00), ('P2', 'takeaway', 41000.00),
  ('P3', 'table', 35000.00), ('P3', 'takeaway', 41000.00),
  ('P4', 'table', 30000.00), ('P4', 'takeaway', 41000.00),
  ('P5', 'table', 35000.00), ('P5', 'takeaway', 32000.00),
  ('P6', 'table', 30000.00), ('P6', 'takeaway', 32000.00),
  ('P7', 'table', 35000.00), ('P7', 'takeaway', 35000.00),
  ('P8', 'table', 30000.00), ('P8', 'takeaway', 30000.00)
) as v (ext, type, expected)
order by v.ext, v.type;
select is(app.online_item_price((select store_a1 from fx), (select account_a from fx), 'P1', 'delivery'), 41000.00, 'delivery takes the takeaway price');
select is(app.online_item_price((select store_a2 from fx), (select account_a from fx), 'P1', 'table'), 30000.00, 'a store without store prices takes the item''s list price');
select is(app.online_item_price((select store_a2 from fx), (select account_a from fx), 'P1', 'takeaway'), 32000.00, 'a store without store prices takes the item''s takeaway price');
select is(app.online_item_price((select store_a1 from fx), (select account_a from fx), 'P1', 'pickup'), null, 'an unknown order type has no price');
select is(app.online_item_price((select store_a1 from fx), (select account_a from fx), 'NOPE', 'table'), null, 'an unknown item has no price');

-- 4. The orderable decision table: each failing condition once plus the all-true row ------------------------------
create temp table rows_a1 as select * from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), (select noon from fx));
create temp table rows_a2 as select * from app.online_menu_rows((select store_a2 from fx), (select brand_a from fx), (select noon from fx));
select is((select listed from rows_a1 where item_external_id = v.ext), v.listed, format('orderable rule: %s', v.label))
from (values
  ('OK', true, 'all conditions hold'),
  ('HIDDEN', false, 'not visible'),
  ('SECTION_OFF', false, 'section hidden'),
  ('BEER', false, 'restricted'),
  ('STORE_OFF', false, 'the store''s POS row is inactive'),
  ('NOT_OFFERED', false, 'not offered at the store'),
  ('ZERO', false, 'a zero price'),
  ('NULLPRICE', false, 'no price'),
  ('FRACTION', false, 'a price with a fraction of a dong')
) as v (ext, listed, label);
select ok(not exists (select 1 from rows_a1 where item_external_id in ('INACTIVE', 'MODIFIER')), 'inactive POS items and modifiers have no online row at all');
select is((select listed from rows_a2 where item_external_id = 'STORE_OFF'), true, 'an item inactive at one store is listed at another');
select is((select listed from rows_a2 where item_external_id = 'NOT_OFFERED'), true, 'an item not offered at one store is listed at another');
update public.items set active = false where external_id = 'OK' and pos_account_id = (select account_a from fx);
select is((select listed from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), (select noon from fx)) where item_external_id = 'OK'), false, 'orderable rule: an item the POS dropped leaves the menu');
update public.items set active = true where external_id = 'OK' and pos_account_id = (select account_a from fx);
select is(
  (select table_price::text || '/' || takeaway_price::text from rows_a1 where item_external_id = 'TA_ONLY'),
  null,
  'a takeaway-only item has no table price'
);
select is((select takeaway_price from rows_a1 where item_external_id = 'TA_ONLY'), 47000.00, 'a takeaway-only item keeps its takeaway price');
update public.ordering_store_settings set order_types = array['table'] where store_id = (select store_a1 from fx);
select is(
  (select listed from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), (select noon from fx)) where item_external_id = 'TA_ONLY'),
  false,
  'orderable rule: an item offered only for a type the store does not take is not listed'
);
update public.ordering_store_settings set order_types = array['table', 'takeaway'] where store_id = (select store_a1 from fx);

-- 5. CHECK constraints and guards: partitions and boundaries ------------------------------------------------------
select lives_ok(
  $$update public.online_menu_items set description = repeat('a', 60) where item_external_id = 'OK'$$,
  'a description of 60 characters is kept'
);
select throws_ok($$update public.online_menu_items set description = repeat('a', 61) where item_external_id = 'OK'$$, '23514', null, 'a description of 61 characters is refused');
select throws_ok($$update public.online_menu_items set description = 'hai' || chr(10) || 'dòng' where item_external_id = 'OK'$$, '23514', null, 'a description with a line break is refused');
select throws_ok($$update public.online_menu_items set description = 'xem www.example.com' where item_external_id = 'OK'$$, '23514', null, 'a description with a link is refused');
select throws_ok($$update public.online_menu_items set description = 'gọi 0901 234 567' where item_external_id = 'OK'$$, '23514', null, 'a description with a phone number is refused');
select lives_ok($$update public.online_menu_items set description = 'Giảm 20.000đ cho đơn 100.000đ' where item_external_id = 'OK'$$, 'a description with prices is kept');
select lives_ok($$update public.online_menu_items set display_name = repeat('b', 60) where item_external_id = 'OK'$$, 'a display name of 60 characters is kept');
select throws_ok($$update public.online_menu_items set display_name = repeat('b', 61) where item_external_id = 'OK'$$, '23514', null, 'a display name of 61 characters is refused');
select throws_ok($$update public.online_menu_items set display_name = ' lead' where item_external_id = 'OK'$$, '23514', null, 'a display name with a leading space is refused');
update public.online_menu_items set display_name = null, description = null where item_external_id = 'OK';
select throws_ok($$update public.online_menu_items set order_types = array['table', 'table'] where item_external_id = 'OK'$$, '23514', null, 'an order type listed twice is refused');
select throws_ok($$update public.online_menu_items set order_types = array['pickup'] where item_external_id = 'OK'$$, '23514', null, 'an unknown order type is refused');
select throws_ok($$update public.online_menu_items set order_types = '{}' where item_external_id = 'OK'$$, '23514', null, 'an empty set of order types is refused');
select throws_ok($$update public.online_menu_items set visible = true where item_external_id = 'BEER'$$, '23514', null, 'a restricted item can never be made visible');
select throws_ok($$update public.online_menu_items set section_id = null where item_external_id = 'OK'$$, '23514', null, 'a visible item needs a section');
select throws_ok(
  $$insert into public.online_menu_items (tenant_id, brand_id, pos_account_id, item_external_id) values ('dddddddd-dddd-4ddd-8ddd-000000026001', 'bbbbbbbb-bbbb-4bbb-8bbb-000000026001', 'cccccccc-cccc-4ccc-8ccc-000000026003', 'XITEM')$$,
  '23503', null, 'an item of a POS account with no store of the brand is refused'
);
select throws_ok(
  $$update public.online_menu_items set item_external_id = 'P2' where item_external_id = 'P1'$$,
  '22023', null, 'an online item keeps its POS item'
);
select throws_ok(
  $$insert into public.online_menu_store_items (tenant_id, store_id, pos_account_id, item_external_id) values ('dddddddd-dddd-4ddd-8ddd-000000026001', 'ffffffff-ffff-4fff-8fff-000000026004', 'cccccccc-cccc-4ccc-8ccc-000000026001', 'OK')$$,
  '23503', null, 'a store availability row of a store selling from another POS account is refused'
);
select throws_ok(
  $$insert into public.online_menu_sections (tenant_id, brand_id, name) values ('dddddddd-dddd-4ddd-8ddd-000000026001', 'bbbbbbbb-bbbb-4bbb-8bbb-000000026001', repeat('c', 41))$$,
  '23514', null, 'a section name of 41 characters is refused'
);

-- 6. The ordering state (phase 1 reasons) and its boundaries ------------------------------------------------------
select is((app.ordering_state((select store_a1 from fx), 'table', (select noon from fx)) ->> 'accepting')::boolean, true, 'an enabled store inside its hours accepts');
select is(app.ordering_state((select store_a2 from fx), 'table', (select noon from fx)) ->> 'reason', 'ordering_off', 'a store without settings: ordering_off');
update public.ordering_store_settings set order_types = array['table'] where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'reason', 'ordering_off', 'a type the store does not take: ordering_off');
update public.ordering_store_settings set order_types = array['table', 'takeaway'], enabled = false where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'table', (select noon from fx)) ->> 'reason', 'ordering_off', 'a disabled store: ordering_off');
update public.ordering_store_settings set enabled = true where store_id = (select store_a1 from fx);
insert into public.ordering_store_settings (store_id, tenant_id, enabled, staff_presence_required, last_order_minutes) select store_a2, tenant_a, true, false, 0 from fx;
select is(app.ordering_state((select store_a2 from fx), 'table', (select noon from fx)) ->> 'reason', 'hours_unknown', 'a store without opening hours: hours_unknown');
select is(app.ordering_state((select store_a1 from fx), 'table', timestamptz '2026-11-25 06:59:59+07') ->> 'reason', 'closed_now', 'one second before opening: closed_now');
select is(
  (app.ordering_state((select store_a1 from fx), 'table', timestamptz '2026-11-25 06:59:59+07') ->> 'opens_at')::timestamptz,
  timestamptz '2026-11-25 07:00:00+07',
  'closed_now names the next opening'
);
select is((app.ordering_state((select store_a1 from fx), 'table', timestamptz '2026-11-25 07:00:00+07') ->> 'accepting')::boolean, true, 'at the opening second: accepting');
select is((app.ordering_state((select store_a1 from fx), 'table', timestamptz '2026-11-25 21:59:59+07') ->> 'accepting')::boolean, true, 'one second before closing: accepting');
select is(app.ordering_state((select store_a1 from fx), 'table', timestamptz '2026-11-25 22:00:00+07') ->> 'reason', 'closed_now', 'at the closing second: closed_now');
select is(
  (app.ordering_state((select store_a1 from fx), 'table', timestamptz '2026-11-25 21:00:00+07') ->> 'closes_at')::timestamptz,
  timestamptz '2026-11-25 22:00:00+07',
  'an open store names the end of its span'
);
update public.stores set opening_hours = '{"wed": [["18:00", "02:00"]], "thu": [["07:00", "24:00"]]}'::jsonb, business_day_start_minutes = 240 where id = (select store_a2 from fx);
select is((app.ordering_state((select store_a2 from fx), 'table', timestamptz '2026-11-26 01:30:00+07') ->> 'accepting')::boolean, true, 'a span past midnight still accepts at 01:30');
select is(app.ordering_state((select store_a2 from fx), 'table', timestamptz '2026-11-26 02:00:00+07') ->> 'reason', 'closed_now', 'a span past midnight closes at 02:00');
select is((app.ordering_state((select store_a2 from fx), 'table', timestamptz '2026-11-26 23:59:59+07') ->> 'accepting')::boolean, true, 'a span to 24:00 accepts at 23:59:59');
select is(app.ordering_state((select store_a2 from fx), 'table', timestamptz '2026-11-27 00:00:00+07') ->> 'reason', 'closed_now', 'a span to 24:00 closes at midnight');

-- 7. The customer menu ---------------------------------------------------------------------------------------------
select set_config('request.jwt.claims', jsonb_build_object('sub', (select customer_u from fx), 'role', 'authenticated',
  'app_metadata', jsonb_build_object('kind', 'customer', 'tenant_id', (select tenant_a from fx)))::text, true);
create temp table menu_any as select app.customer_menu('sa-1', null, (select noon from fx)) as m;
create temp table menu_table as select app.customer_menu('sa-1', 'table', (select noon from fx)) as m;
create temp table menu_takeaway as select app.customer_menu('sa-1', 'takeaway', (select noon from fx)) as m;
set local role authenticated;
select throws_ok($$select public.customer_menu('sa-1', 'pickup')$$, '22023', null, 'a malformed order type is 22023');
select throws_ok($$select public.customer_menu('sb-1')$$, '22023', null, 'a store of another brand is 22023, as an unknown store');
select throws_ok($$select public.customer_menu('nope')$$, '22023', null, 'an unknown store code is 22023');
select lives_ok($$select public.customer_menu('sa-1')$$, 'the public RPC answers a customer session');
reset role;
select set_config('request.jwt.claims', jsonb_build_object('sub', (select manager_u from fx), 'role', 'authenticated')::text, true);
set local role authenticated;
select throws_ok($$select public.customer_menu('sa-1')$$, '42501', null, 'a member of the tenant is not a customer session');
reset role;

create temp table menu_sizes as
select s ->> 'item' as item, (s ->> 'price')::numeric as price, s -> 'prices' as prices, (s ->> 'available')::boolean as available, c ->> 'name' as card, c ->> 'key' as card_key
from menu_any, jsonb_array_elements(m -> 'sections') sec, jsonb_array_elements(sec -> 'cards') c, jsonb_array_elements(c -> 'sizes') s;
create temp table table_sizes as
select s ->> 'item' as item, (s ->> 'price')::numeric as price
from menu_table, jsonb_array_elements(m -> 'sections') sec, jsonb_array_elements(sec -> 'cards') c, jsonb_array_elements(c -> 'sizes') s;
create temp table takeaway_sizes as
select s ->> 'item' as item, (s ->> 'price')::numeric as price
from menu_takeaway, jsonb_array_elements(m -> 'sections') sec, jsonb_array_elements(sec -> 'cards') c, jsonb_array_elements(c -> 'sizes') s;

select is((select m -> 'store' ->> 'code' from menu_any), 'sa-1', 'the menu names its store');
select is((select (m -> 'ordering' ->> 'accepting')::boolean from menu_table), true, 'the menu carries the ordering state');
select ok((select (m ->> 'menu_version')::bigint from menu_any) > 0, 'the menu carries the menu version');
select is(
  (select count(*)::int from table_sizes t where t.price is distinct from app.online_item_price((select store_a1 from fx), (select account_a from fx), t.item, 'table')),
  0,
  'every table price on the menu equals app.online_item_price'
);
select is(
  (select count(*)::int from takeaway_sizes t where t.price is distinct from app.online_item_price((select store_a1 from fx), (select account_a from fx), t.item, 'takeaway')),
  0,
  'every takeaway price on the menu equals app.online_item_price'
);
select is(
  (select string_agg(item, ',' order by item) from menu_sizes where item in ('HIDDEN', 'SECTION_OFF', 'BEER', 'STORE_OFF', 'NOT_OFFERED', 'ZERO', 'NULLPRICE', 'FRACTION', 'INACTIVE', 'MODIFIER')),
  null,
  'hidden, restricted, inactive, unpriced and unoffered items are absent from the menu'
);
select ok(exists (select 1 from takeaway_sizes where item = 'TA_ONLY') and not exists (select 1 from table_sizes where item = 'TA_ONLY'), 'a takeaway-only item is on the takeaway menu and not on the table menu');
select is((select count(distinct card_key)::int from menu_sizes where item in ('TS-M', 'TS-L')), 1, 'two sizes of one POS base name share one card');
select is((select card from menu_sizes where item = 'TS-M'), 'Trà sữa', 'the card is named by the POS base name');
select is((select prices ->> 'table' from menu_sizes where item = 'P1') || '/' || (select prices ->> 'takeaway' from menu_sizes where item = 'P1'), '35000/41000', 'the menu without a type shows both prices');
select is((select count(*)::int from menu_sizes where not available), 0, 'phase 1 lists no greyed item');

-- 8. The menu version moves with every change ----------------------------------------------------------------------
create temp table v0 as select app.online_menu_version((select brand_a from fx)) as v;
update public.online_menu_items set sort_order = 5 where item_external_id = 'OK';
select ok(app.online_menu_version((select brand_a from fx)) > (select v from v0), 'a curated item change moves the menu version');
create temp table v1 as select app.online_menu_version((select brand_a from fx)) as v;
update public.store_items set list_price = 36000 where item_external_id = 'P1' and store_id = (select store_a1 from fx);
select ok(app.online_menu_version((select brand_a from fx)) > (select v from v1), 'a POS price change at a store moves the menu version');
create temp table v2 as select app.online_menu_version((select brand_a from fx)) as v, app.online_menu_version((select brand_b from fx)) as vb;
update public.items set list_price = 31000 where external_id = 'P8' and pos_account_id = (select account_a from fx);
select ok(app.online_menu_version((select brand_a from fx)) > (select v from v2), 'a POS catalogue change moves the menu version');
select is(app.online_menu_version((select brand_b from fx)), (select vb from v2), 'a change of tenant A leaves the version of tenant B''s brand');

-- 9. Row level security of the curated tables ----------------------------------------------------------------------
select set_config('request.jwt.claims', jsonb_build_object('sub', (select viewer_u from fx), 'role', 'authenticated')::text, true);
set local role authenticated;
select ok((select count(*) from public.online_menu_items where tenant_id = (select tenant_a from fx)) > 0, 'a viewer reads the online menu');
select is(pg_temp.affected($$update public.online_menu_items set sort_order = 1 where tenant_id = 'dddddddd-dddd-4ddd-8ddd-000000026001'$$), 0, 'a viewer changes no online item');
reset role;
select set_config('request.jwt.claims', jsonb_build_object('sub', (select staff_u from fx), 'role', 'authenticated')::text, true);
set local role authenticated;
select is((select count(*)::int from public.online_menu_items), 0, 'a staff member reads no curated row');
select is((select count(*)::int from public.ordering_store_settings), 0, 'a staff member reads no ordering settings');
reset role;
select set_config('request.jwt.claims', jsonb_build_object('sub', (select manager_a1_u from fx), 'role', 'authenticated')::text, true);
set local role authenticated;
select is(pg_temp.affected($$update public.online_menu_items set sort_order = 1 where tenant_id = 'dddddddd-dddd-4ddd-8ddd-000000026001'$$), 0, 'a store-limited manager changes no brand-wide row');
select is(pg_temp.affected($$update public.ordering_store_settings set enabled = true where tenant_id = 'dddddddd-dddd-4ddd-8ddd-000000026001'$$), 1, 'a store-limited manager changes the settings of its own store only');
select throws_ok(
  $$insert into public.online_menu_store_items (tenant_id, store_id, pos_account_id, item_external_id, offered) values ('dddddddd-dddd-4ddd-8ddd-000000026001', 'ffffffff-ffff-4fff-8fff-000000026002', 'cccccccc-cccc-4ccc-8ccc-000000026001', 'OK', false)$$,
  '42501', null, 'a store-limited manager cannot switch an item off at another store'
);
select lives_ok(
  $$insert into public.online_menu_store_items (tenant_id, store_id, pos_account_id, item_external_id, offered) values ('dddddddd-dddd-4ddd-8ddd-000000026001', 'ffffffff-ffff-4fff-8fff-000000026001', 'cccccccc-cccc-4ccc-8ccc-000000026001', 'OK', false)$$,
  'a store-limited manager switches an item off at its own store'
);
reset role;
select set_config('request.jwt.claims', jsonb_build_object('sub', (select manager_u from fx), 'role', 'authenticated')::text, true);
set local role authenticated;
select is(pg_temp.affected($$update public.online_menu_items set sort_order = 7 where item_external_id = 'OK'$$), 1, 'a manager with every store curates an item');
select throws_ok(
  $$update public.ordering_store_settings set created_by = null where store_id = 'ffffffff-ffff-4fff-8fff-000000026001'$$,
  '42501', null, 'the attribution columns of the settings are not writable'
);
reset role;
select set_config('request.jwt.claims', jsonb_build_object('sub', (select customer_u from fx), 'role', 'authenticated',
  'app_metadata', jsonb_build_object('kind', 'customer', 'tenant_id', (select tenant_a from fx)))::text, true);
set local role authenticated;
select is((select count(*)::int from public.online_menu_items) + (select count(*)::int from public.online_menu_sections), 0, 'a customer session reads no curated row directly');
reset role;
set local role anon;
select throws_ok($$select count(*) from public.online_menu_items$$, '42501', null, 'anon reads no curated row');
reset role;

select * from finish();
rollback;
