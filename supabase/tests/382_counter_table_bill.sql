-- Web ordering, phase 2E (migration counter_table_bill): "Tính tiền bàn" at the counter, the table bill
-- (counter_table_bill) and its settlement (counter_settle_table), and the guests' tab showing the bill paid.
-- Techniques: decision table of the settlement {all orders, a subset, two payments, already paid, another table,
-- another store, wrong role, no shift, a cancelled round, a round of the iPOS bill step} → settled or the refusal;
-- boundary values of the amount (the total, 1 đồng under and over, 1.000 đồng under: there is no tolerance for a native
-- payment, unlike the iPOS bill's 1.000đ for its reason); equivalence partitions of the request shape (orders 0, 1, 60,
-- 61, duplicates; payments 0, 1, 2, 3; methods; a part's rounds overlapping or missing; extra keys); state transitions
-- of an order (serving → paid and completed; accepted → paid, still in the queue) and of a request (new → settled →
-- replayed; another payload with its id → request_conflict); concurrency as the database serialises it (a second
-- settlement of rounds the first paid answers already_paid; one payment row per order, never two); security: staff of
-- another store or tenant, a viewer, a customer and a web guest are refused, the settlements table is closed to every
-- API role, the internal functions are closed, anon cannot call the RPCs. The iPOS bill step with a web order: a web
-- guest's table round at a store of the step is saved with its iPOS bill (counter_save_till_bill) and never settled here.
begin;
select plan(70);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000038201'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000038202'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000038201'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000038202'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000038201'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000038202'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000038203'::uuid as store_a3,
  'ffffffff-ffff-4fff-8fff-000000038209'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000038201'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000038202'::uuid as brand_b,
  '99999999-9999-4999-8999-000000038201'::uuid as app_a,
  '55555555-5555-4555-8555-000000038201'::uuid as origin_a,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038251'::uuid as t5,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038252'::uuid as t6,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038253'::uuid as t_a2,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038254'::uuid as t_a3,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038261'::uuid as cat,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038262'::uuid as item,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038263'::uuid as size,
  'eeeeeeee-eeee-4eee-8eee-000000038201'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000038202'::uuid as staff2_u,
  'eeeeeeee-eeee-4eee-8eee-000000038203'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000038204'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000038205'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000038206'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000038207'::uuid as staff_a3_u,
  'eeeeeeee-eeee-4eee-8eee-000000038211'::uuid as zalo_u,
  'eeeeeeee-eeee-4eee-8eee-000000038212'::uuid as g_t,
  'eeeeeeee-eeee-4eee-8eee-000000038213'::uuid as g_t2,
  'eeeeeeee-eeee-4eee-8eee-000000038214'::uuid as g_t6,
  'eeeeeeee-eeee-4eee-8eee-000000038215'::uuid as g_late,
  'eeeeeeee-eeee-4eee-8eee-000000038216'::uuid as g_a3,
  timestamptz '2026-12-05 19:00+07' as t0;
grant select on fx to authenticated, anon;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'bill-382-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.staff_u, '{}'::jsonb), (fx.staff2_u, '{}'), (fx.manager_u, '{}'), (fx.staff_a2_u, '{}'), (fx.viewer_u, '{}'), (fx.owner_b_u, '{}'), (fx.staff_a3_u, '{}'),
  (fx.zalo_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)),
  (fx.g_t, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null)),
  (fx.g_t2, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null)),
  (fx.g_t6, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null)),
  (fx.g_late, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null)),
  (fx.g_a3, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null))
) as u (id, meta);
insert into public.tenants (id, slug, name)
select tenant_a, 'bill-382-a', 'Bill 382 A' from fx union all
select tenant_b, 'bill-382-b', 'Bill 382 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'bill-382-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'bill-382-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 'b382-a1', 'tb-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 'b382-a2', 'tb-2', 'Synthetic store A2'),
  (fx.store_a3, fx.tenant_a, fx.account_a, 'b382-a3', 'tb-3', 'Synthetic store A3'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 'b382-b1', 'tbb-1', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
update public.loyalty_store_settings set bill_audit_sample_pct = 0 where tenant_id in (select tenant_a from fx union all select tenant_b from fx);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, staff_u, 'staff'::public.tenant_role, array[store_a1] from fx union all
select tenant_a, staff2_u, 'staff', array[store_a1] from fx union all
select tenant_a, manager_u, 'manager', array[store_a1] from fx union all
select tenant_a, staff_a2_u, 'staff', array[store_a2] from fx union all
select tenant_a, staff_a3_u, 'staff', array[store_a3] from fx union all
select tenant_a, viewer_u, 'viewer', null from fx union all
select tenant_b, owner_b_u, 'owner', null from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-3', 'Synthetic brand A', array[store_a1, store_a2, store_a3] from fx union all
select brand_b, tenant_b, 'brand-3', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-382-app-a', 'ZALO_APP_SECRET_BRAND_3', 'active' from fx;
insert into app.web_order_origins (id, tenant_id, brand_id, origin, modes)
select origin_a, tenant_a, brand_a, 'https://order.brand-a-382.test', array['table'] from fx;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
select store_a1, tenant_a, 'native', true, array['table'], array['counter', 'vietqr'], false, 200 from fx union all
select store_a2, tenant_a, 'native', true, array['table'], array['counter'], false, 200 from fx union all
select store_a3, tenant_a, 'ipos', true, array['table'], array['counter'], false, 200 from fx union all
select store_b1, tenant_b, 'native', true, array['table'], array['counter'], false, 200 from fx;
-- store A3 runs the iPOS bill step (ADR-079), switched as the owner would
update public.store_ordering_settings set till_bill = 'required', till_source = 'Web' where store_id = (select store_a3 from fx);
insert into public.store_tables (id, tenant_id, store_id, label, area, sort_order)
select t5, tenant_a, store_a1, 'Bàn 5', 'Sân trước', 10 from fx union all
select t6, tenant_a, store_a1, 'Bàn 6', null, 20 from fx union all
select t_a2, tenant_a, store_a2, 'Bàn 1', null, 10 from fx union all
select t_a3, tenant_a, store_a3, 'Bàn 9', null, 10 from fx;
create temp table tok as select t.id, app.table_qr_token(t.tenant_id, t.id, t.qr_version) as token from public.store_tables t where t.tenant_id = (select tenant_a from fx);
grant select on tok to authenticated;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) select cat, tenant_a, brand_a, 'Ốc', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, name_en, counts_for_stamps, order_types)
select item, tenant_a, brand_a, cat, 'Ốc hương', 'Sweet snails', false, array['table'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select size, tenant_a, brand_a, item, null, 120000, 10, true from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id) select tenant_a, app_a, 'syn-zalo-382-1', zalo_u from fx;
-- two phones at table 5, one at table 6, one gated at table 5 after the first bill (a party that sits down later), one at A3
insert into app.customer_logins (tenant_id, channel, web_origin_id, user_id, device_key_hash, gate_table_at, gate_table_id)
select fx.tenant_a, 'web', fx.origin_a, g.u, sha256(convert_to(g.u::text, 'UTF8')), fx.t0 + g.age, g.tbl
from fx cross join lateral (values
  (fx.g_t, interval '-1 hour', fx.t5), (fx.g_t2, interval '-30 minutes', fx.t5), (fx.g_t6, interval '-1 hour', fx.t6),
  (fx.g_late, interval '20 minutes', fx.t5), (fx.g_a3, interval '-1 hour', fx.t_a3)
) as g (u, age, tbl);
-- open shifts: staff and the manager of A1, staff of A2 and A3; staff2 of A1 has none
insert into public.staff_shifts (tenant_id, store_id, user_id, business_date, clock_in_at, opening_cash)
select tenant_a, s, u, date '2026-12-05', t0 - interval '3 hours', 0
from fx cross join lateral (values (fx.store_a1, fx.staff_u), (fx.store_a1, fx.manager_u), (fx.store_a2, fx.staff_a2_u), (fx.store_a3, fx.staff_a3_u)) as v (s, u);

create function pg_temp.call(p_user uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', case when p_user is null then '' else jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', (select u.raw_app_meta_data from auth.users u where u.id = p_user))::text end, true);
  begin
    execute p_sql into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
create function pg_temp.tok(p_table uuid) returns text language sql stable as $$ select token from tok where id = p_table $$;
create function pg_temp.at(p_offset interval default interval '0') returns text language sql stable as $$ select quote_literal((select t0 from fx) + p_offset) $$;
create function pg_temp.place(p_user uuid, p_table uuid, p_qty integer, p_store text default 'tb-1', p_offset interval default interval '0') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_place_order(%L::jsonb, %s)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', p_store, 'type', 'table', 'payment', 'counter',
      'table_token', pg_temp.tok(p_table), 'expected_total', 120000 * p_qty,
      'lines', jsonb_build_array(jsonb_build_object('size', (select size from fx), 'qty', p_qty))),
    pg_temp.at(p_offset)));
$$;
create temp table r (name text primary key, id uuid);
grant select on r to authenticated;
create function pg_temp.r(p_name text) returns uuid language sql stable as $$ select id from r where name = p_name $$;
create function pg_temp.act(p_order uuid, p_action text, p_reason text default null) returns jsonb language sql as $$
  select pg_temp.call((select staff_u from fx), format('select app.counter_order_act(%L, %L, %s, %L, %s)', p_order, p_action,
    (select o.version from public.orders o where o.id = p_order), p_reason, pg_temp.at('1 minute')));
$$;
create function pg_temp.bill(p_user uuid, p_store uuid, p_table uuid) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_table_bill(%L, %L, %s)', p_store, p_table, pg_temp.at('5 minutes')));
$$;
create function pg_temp.settle(p_user uuid, p_orders uuid[], p_payments jsonb, p_request uuid default gen_random_uuid(),
  p_store uuid default null, p_table uuid default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_settle_table(%L, %L, %L::uuid[], %L::jsonb, %L, %s)',
    coalesce(p_store, (select store_a1 from fx)), coalesce(p_table, (select t5 from fx)), p_orders, p_payments, p_request, pg_temp.at('10 minutes')));
$$;
create function pg_temp.pay(p_method text, p_amount bigint, p_orders uuid[] default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('method', p_method, 'amount', p_amount) || case when p_orders is null then '{}'::jsonb else jsonb_build_object('orders', to_jsonb(p_orders)) end;
$$;

-- Three rounds from two phones and one keyed at the counter at table 5, one at table 6
insert into r select 'r1', (pg_temp.place((select g_t from fx), (select t5 from fx), 1) -> 'order' ->> 'id')::uuid;
insert into r select 'r2', (pg_temp.place((select g_t2 from fx), (select t5 from fx), 2, 'tb-1', '1 minute') -> 'order' ->> 'id')::uuid;
insert into r select 'r3', (pg_temp.call((select staff_u from fx), format('select app.counter_create_order(%L, %L::jsonb, %s)', (select store_a1 from fx),
  jsonb_build_object('request_id', gen_random_uuid(), 'type', 'table', 'table_id', (select t5 from fx),
    'lines', jsonb_build_array(jsonb_build_object('size', (select size from fx), 'qty', 1))), pg_temp.at('2 minutes'))) -> 'order' ->> 'id')::uuid;
insert into r select 'r4', (pg_temp.place((select g_t from fx), (select t5 from fx), 1, 'tb-1', '3 minutes') -> 'order' ->> 'id')::uuid;
insert into r select 'r6', (pg_temp.place((select g_t6 from fx), (select t6 from fx), 1) -> 'order' ->> 'id')::uuid;
select is((select count(*)::integer from r where id is not null), 5, 'fixture: four rounds at table 5 (two phones, the counter) and one at table 6');
-- rounds 1 and 2 are served; 3 and 4 still in the kitchen
select pg_temp.act(pg_temp.r(n), 'start') from (values ('r1'), ('r2')) v (n);
select pg_temp.act(pg_temp.r(n), 'done') from (values ('r1'), ('r2')) v (n);
select is((select string_agg(o.status::text, ',' order by o.placed_at) from public.orders o where o.table_id = (select t5 from fx)), 'serving,serving,accepted,accepted',
  'fixture: rounds 1 and 2 served, 3 and 4 accepted');

-- 1. The table bill -----------------------------------------------------------------------------------------------------------

create temp table b1 as select pg_temp.bill((select staff_u from fx), (select store_a1 from fx), (select t5 from fx)) as a;
select is((select jsonb_array_length(a -> 'orders') from b1), 4, 'the bill lists every open order of the table, from both phones and the counter');
select is((select (a ->> 'total')::integer from b1), 600000, 'one total: 120.000 + 240.000 + 120.000 + 120.000');
select is((select (a ->> 'unpaid')::integer from b1), 600000, 'all of it still to pay');
select is((select string_agg(coalesce(o ->> 'channel', 'counter'), ',' order by ord) from b1, jsonb_array_elements(a -> 'orders') with ordinality e (o, ord)),
  'web,web,counter,web', 'each order carries its channel, oldest first (the "Web" tag)');
select is((select bool_and((o ->> 'payable')::boolean) from b1, jsonb_array_elements(a -> 'orders') o), true, 'every order is payable here');
select is((select jsonb_array_length(a -> 'orders' -> 0 -> 'lines') from b1), 1, 'with its lines');
select is((select a -> 'table' ->> 'label' from b1), 'Bàn 5', 'and the table');
select is((select (a ->> 'shift_open')::boolean from b1), true, 'the caller''s shift is open');
select is((pg_temp.bill((select staff2_u from fx), (select store_a1 from fx), (select t5 from fx)) ->> 'shift_open')::boolean, false, 'a colleague without a shift sees it is not');
select is((select a::text like '%120000%' and a::text not like '%Bàn 6%' from b1), true, 'nothing of table 6');
select is(pg_temp.bill((select staff_a2_u from fx), (select store_a1 from fx), (select t5 from fx)) ->> 'error', '42501', 'staff of another store see nothing');
select is(pg_temp.bill((select owner_b_u from fx), (select store_a1 from fx), (select t5 from fx)) ->> 'error', '42501', 'the owner of another tenant sees nothing');
select is(pg_temp.bill((select viewer_u from fx), (select store_a1 from fx), (select t5 from fx)) ->> 'error', '42501', 'a viewer is refused');
select is(pg_temp.bill((select g_t from fx), (select store_a1 from fx), (select t5 from fx)) ->> 'error', '42501', 'a web guest is refused');
select is(pg_temp.bill(null, (select store_a1 from fx), (select t5 from fx)) ->> 'error', '42501', 'no session is refused');
select is(pg_temp.bill((select staff_a2_u from fx), (select store_a2 from fx), (select t5 from fx)) ->> 'error', '22023', 'a table of another store is refused');

-- 2. The request's shape (22023, nothing written) ------------------------------------------------------------------------------

select is(pg_temp.settle((select staff_u from fx), '{}'::uuid[], jsonb_build_array(pg_temp.pay('cash', 1))) ->> 'error', '22023', 'no order: refused');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1'), pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 240000))) ->> 'error', '22023', 'an order twice: refused');
select is(pg_temp.settle((select staff_u from fx), array(select gen_random_uuid() from generate_series(1, 61)), jsonb_build_array(pg_temp.pay('cash', 1))) ->> 'error', '22023', '61 orders: refused');
select is(pg_temp.settle((select staff_u from fx), array(select gen_random_uuid() from generate_series(1, 60)), jsonb_build_array(pg_temp.pay('cash', 1))) ->> 'refusal', 'not_at_table', '60 orders pass the shape (and are not this table''s)');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], '[]'::jsonb) ->> 'error', '22023', 'no payment: refused');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 1), pg_temp.pay('cash', 1), pg_temp.pay('cash', 1))) ->> 'error', '22023', 'three payments: refused');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('vietqr', 120000))) ->> 'error', '22023', 'VietQR is not taken here (it is per order, through checkout-order)');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 0))) ->> 'error', '22023', 'an amount of 0: refused');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], '[{"method": "cash", "amount": 120000.5}]'::jsonb) ->> 'error', '22023', 'a fraction of a dong: refused');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], '[{"method": "cash", "amount": 120000, "tip": 1}]'::jsonb) ->> 'error', '22023', 'an extra key: refused');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1'), pg_temp.r('r2')], jsonb_build_array(pg_temp.pay('cash', 120000), pg_temp.pay('card', 240000))) ->> 'error', '22023',
  'two payments without their rounds: refused');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1'), pg_temp.r('r2')],
  jsonb_build_array(pg_temp.pay('cash', 120000, array[pg_temp.r('r1')]), pg_temp.pay('card', 360000, array[pg_temp.r('r1'), pg_temp.r('r2')]))) ->> 'error', '22023',
  'a round in both payments: refused');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1'), pg_temp.r('r2'), pg_temp.r('r3')],
  jsonb_build_array(pg_temp.pay('cash', 120000, array[pg_temp.r('r1')]), pg_temp.pay('card', 240000, array[pg_temp.r('r2')]))) ->> 'error', '22023',
  'a round in no payment: refused');

-- 3. The decision table of a settlement --------------------------------------------------------------------------------------

select is(pg_temp.settle((select viewer_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 120000))) ->> 'error', '42501', 'wrong role (viewer): refused');
select is(pg_temp.settle((select g_t from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 120000))) ->> 'error', '42501', 'a web guest settles nothing');
select is(pg_temp.settle((select zalo_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 120000))) ->> 'error', '42501', 'a Mini App customer settles nothing');
select is(pg_temp.settle((select owner_b_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 120000))) ->> 'error', '42501', 'another tenant''s owner: refused');
select is(pg_temp.settle((select staff_a2_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 120000)), gen_random_uuid(), (select store_a2 from fx), (select t_a2 from fx)) ->> 'refusal',
  'not_at_table', 'another store: its staff cannot reach table 5''s orders through their own table');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1'), pg_temp.r('r6')], jsonb_build_array(pg_temp.pay('cash', 240000))) ->> 'refusal', 'not_at_table',
  'an order of another table: not_at_table');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 119999))) - 'payments',
  '{"state": "refused", "refusal": "amount_differs", "replayed": false, "total": 120000}'::jsonb, '1 đồng under the total: amount_differs with the total');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 120001))) ->> 'refusal', 'amount_differs', '1 đồng over: amount_differs');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 119000))) ->> 'refusal', 'amount_differs',
  '1.000 đồng under: amount_differs (no tolerance: the 1.000đ of the iPOS bill step is for its reason, not for money)');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1'), pg_temp.r('r2')],
  jsonb_build_array(pg_temp.pay('cash', 240000, array[pg_temp.r('r1')]), pg_temp.pay('card', 120000, array[pg_temp.r('r2')]))) -> 'payments' -> 0 ->> 'due', '120000',
  'two payments whose amounts are swapped: amount_differs with what each is due');
select is(pg_temp.settle((select staff2_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 120000))) ->> 'refusal', 'shift_required', 'no open shift: shift_required');
select is((select count(*)::integer from public.order_payments p where p.order_id in (select id from r)), 0, 'no refusal wrote a payment');

-- a subset: phone 1's first round alone, in cash
insert into r values ('req1', gen_random_uuid());
create temp table s1 as select pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 120000)), pg_temp.r('req1')) as a;
select is((select a ->> 'state' from s1), 'settled', 'a subset (one picked round) is settled');
select is((select a -> 'completed' from s1), to_jsonb(array[pg_temp.r('r1')]), 'the served round is completed in the same step');
select is((select o.status::text || '/' || o.payment_status::text from public.orders o where o.id = pg_temp.r('r1')), 'completed/paid', 'round 1: completed and paid');
select is((select string_agg(p.method || ':' || p.amount::bigint || ':' || p.settled_in, ',') from public.order_payments p where p.order_id = pg_temp.r('r1')), 'cash:120000:app',
  'one cash payment of its total, in the drawer');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 120000)), pg_temp.r('req1')) ->> 'replayed', 'true',
  'the same request again is a replay (a lost answer)');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('card', 120000)), pg_temp.r('req1')) ->> 'refusal', 'request_conflict',
  'another payload under the same request id: request_conflict');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r1')], jsonb_build_array(pg_temp.pay('cash', 120000))) - 'order_no',
  jsonb_build_object('state', 'refused', 'refusal', 'already_paid', 'replayed', false, 'order_id', pg_temp.r('r1')),
  'already paid: a second tablet''s settlement of the same round loses (one wins)');
select is((select count(*)::integer from public.order_payments p where p.order_id = pg_temp.r('r1')), 1, 'concurrency: one payment row for the round, never two');

-- two payments: phone 2's served round in cash, the counter's round (still in the kitchen) by card
create temp table s2 as select pg_temp.settle((select manager_u from fx), array[pg_temp.r('r3'), pg_temp.r('r2')],
  jsonb_build_array(pg_temp.pay('cash', 240000, array[pg_temp.r('r2')]), pg_temp.pay('card', 120000, array[pg_temp.r('r3')]))) as a;
select is((select a ->> 'state' || ':' || (a ->> 'total') from s2), 'settled:360000', 'two payments of two methods settle 360.000');
select is((select string_agg(p.method || ':' || p.amount::bigint, ',' order by p.amount) from public.order_payments p where p.order_id in (pg_temp.r('r2'), pg_temp.r('r3'))),
  'card:120000,cash:240000', 'each round paid by its payment''s method, to its total');
select is((select string_agg(o.status::text || '/' || o.payment_status::text, ',' order by o.placed_at) from public.orders o where o.id in (pg_temp.r('r2'), pg_temp.r('r3'))),
  'completed/paid,accepted/paid', 'the served round completes; the one still in the kitchen stays in the queue, paid');

create temp table b2 as select pg_temp.bill((select staff_u from fx), (select store_a1 from fx), (select t5 from fx)) as a;
select is((select (a ->> 'total')::integer || '/' || (a ->> 'unpaid') || '/' || (a ->> 'paid') from b2), '240000/120000/120000',
  'the bill afterwards: round 3 paid (not payable), round 4 still to pay');

-- a cancelled round cannot be settled
select is(pg_temp.act(pg_temp.r('r6'), 'cancel', 'customer_request') ->> 'state', 'ok', 'fixture: table 6''s round is cancelled at the guest''s request');
select is(pg_temp.settle((select staff_u from fx), array[pg_temp.r('r6')], jsonb_build_array(pg_temp.pay('cash', 120000)), gen_random_uuid(), null, (select t6 from fx)) ->> 'refusal',
  'order_cancelled', 'a cancelled round: order_cancelled');

-- 4. The guests' tab shows the bill paid ------------------------------------------------------------------------------------

create temp table tab as select pg_temp.call((select g_t2 from fx), format('select app.customer_table_orders(''tb-1'', %L, %s)', pg_temp.tok((select t5 from fx)), pg_temp.at('15 minutes'))) as a;
select is((select jsonb_array_length(a -> 'rounds') from tab), 4, 'phone 2 still sees the four rounds: the two settled and completed, and the two open');
select is((select string_agg(r ->> 'status' || '/' || (r ->> 'payment_status'), ',' order by ord) from tab, jsonb_array_elements(a -> 'rounds') with ordinality e (r, ord)),
  'completed/paid,completed/paid,accepted/paid,accepted/unpaid', 'the settled rounds say paid ("Đã trả")');
select is((select (a ->> 'unpaid')::integer from tab), 120000, 'what the table still owes: round 4');
select is((select jsonb_array_length(a -> 'rounds') from (select pg_temp.call((select g_late from fx), format('select app.customer_table_orders(''tb-1'', %L, %s)', pg_temp.tok((select t5 from fx)), pg_temp.at('30 minutes'))) as a) x), 2,
  'a party gated at the table after the bill sees only the rounds still open, none of the earlier party''s bill');
select is((select jsonb_array_length(a -> 'rounds') from (select pg_temp.call((select g_t2 from fx), format('select app.customer_table_orders(''tb-1'', %L, %s)', pg_temp.tok((select t5 from fx)), pg_temp.at('11 hours'))) as a) x), 4,
  'the settled rounds stay on the tab within the 12 hours');

-- 5. The iPOS bill step with a web order ---------------------------------------------------------------------------------------

insert into r select 'ra3', (pg_temp.place((select g_a3 from fx), (select t_a3 from fx), 1, 'tb-3') -> 'order' ->> 'id')::uuid;
select is((select o.till_bill::text || '/' || o.channel from public.orders o where o.id = pg_temp.r('ra3')), 'true/web', 'a web guest''s table round at a store of the bill step: rung up on iPOS, channel web');
select is(pg_temp.call((select staff_a3_u from fx), format('select app.counter_save_till_bill(%L, ''000123'', 120000, null, null, null, 0, %s)', pg_temp.r('ra3'), pg_temp.at('2 minutes'))) ->> 'state',
  'saved', 'its iPOS bill is saved like any order of the step');
select is(pg_temp.settle((select staff_a3_u from fx), array[pg_temp.r('ra3')], jsonb_build_array(pg_temp.pay('cash', 120000)), gen_random_uuid(), (select store_a3 from fx), (select t_a3 from fx)) ->> 'refusal',
  'settled_at_till', 'and is never settled at the counter: its money belongs to iPOS');

-- 6. Closed doors ---------------------------------------------------------------------------------------------------------------

set local role authenticated;
select throws_ok('select count(*) from app.table_settlements', '42501', null, 'the settlements table is closed to a signed-in member');
reset role;
select is(has_table_privilege('authenticated', 'app.table_settlements', 'select') or has_table_privilege('service_role', 'app.table_settlements', 'select'), false,
  'and to every API role');
select is((select count(*)::integer from app.table_settlements s where s.table_id = (select t5 from fx)), 2, 'two settlements were written, one per settled request');
select is(has_function_privilege('anon', 'public.counter_settle_table(uuid, uuid, uuid[], jsonb, uuid)', 'execute')
  or has_function_privilege('anon', 'public.counter_table_bill(uuid, uuid)', 'execute'), false, 'anon calls neither RPC');
select is(has_function_privilege('authenticated', 'app.counter_settle_table(uuid, uuid, uuid[], jsonb, uuid, timestamptz)', 'execute')
  or has_function_privilege('authenticated', 'app.counter_table_bill(uuid, uuid, timestamptz)', 'execute'), false, 'the internal functions are closed');

select * from finish();
rollback;
