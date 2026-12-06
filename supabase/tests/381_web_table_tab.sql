-- Web ordering, phase 2D' (migration web_table_tab): the table's tab "Bàn 5 đã gọi" (customer_table_orders) and the
-- reasons of a staff call (customer_call_staff with p_reason).
-- Techniques: equivalence partitions of the caller (a web guest with a fresh gate at the table, another phone at the
-- same table, a guest gated at another table, a stale gate, a delivery guest, a Mini App customer, a guest of another
-- tenant, no session) and of the token (current, another table's, unknown, malformed); boundary of the gate's age
-- (11 h 59 min, 12 h 01 min); each call reason, an unknown one, null; state transitions of a call (none -> open with a
-- reason -> reason added -> replayed -> cleared -> none) and of a round (placed -> paid -> completed or cancelled: gone
-- from the tab); the aggregation (rounds of two phones and the counter, running total, unpaid); security: the answer
-- carries no login, name, phone or note and no other table (W4), a web guest's wrong token counts under web_table and
-- never under customer_table, the grants (anon refused, the internal functions closed).
begin;
select plan(46);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000038101'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000038102'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000038101'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000038102'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000038101'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000038109'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000038101'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000038102'::uuid as brand_b,
  '99999999-9999-4999-8999-000000038101'::uuid as app_a,
  '55555555-5555-4555-8555-000000038101'::uuid as origin_a,
  '55555555-5555-4555-8555-000000038102'::uuid as origin_b,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038151'::uuid as t5,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038152'::uuid as t6,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038161'::uuid as cat,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038162'::uuid as item,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038163'::uuid as size,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038164'::uuid as zone_a1,
  'eeeeeeee-eeee-4eee-8eee-000000038101'::uuid as zalo_u,
  'eeeeeeee-eeee-4eee-8eee-000000038102'::uuid as g_t,
  'eeeeeeee-eeee-4eee-8eee-000000038103'::uuid as g_t2,
  'eeeeeeee-eeee-4eee-8eee-000000038104'::uuid as g_d,
  'eeeeeeee-eeee-4eee-8eee-000000038105'::uuid as g_stale,
  'eeeeeeee-eeee-4eee-8eee-000000038106'::uuid as g_edge,
  'eeeeeeee-eeee-4eee-8eee-000000038107'::uuid as g_t6,
  'eeeeeeee-eeee-4eee-8eee-000000038108'::uuid as g_b,
  timestamptz '2026-12-01 19:00+07' as t0;
grant select on fx to authenticated, anon;

insert into public.tenants (id, slug, name)
select tenant_a, 'web-381-a', 'Web 381 A' from fx union all
select tenant_b, 'web-381-b', 'Web 381 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'web-381-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'web-381-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 'w381-a1', 'wt-1', 'Synthetic store A1'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 'w381-b1', 'wtb-1', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-3', 'Synthetic brand A', array[store_a1] from fx union all
select brand_b, tenant_b, 'brand-3', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-381-app-a', 'ZALO_APP_SECRET_BRAND_3', 'active' from fx;
insert into app.web_order_origins (id, tenant_id, brand_id, origin, modes)
select origin_a, tenant_a, brand_a, 'https://order.brand-a-381.test', array['table', 'delivery'] from fx union all
select origin_b, tenant_b, brand_b, 'https://order.brand-b-381.test', array['table'] from fx;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, till_bill, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
select store_a1, tenant_a, 'native', 'off', true, array['table', 'delivery'], array['counter', 'vietqr'], false, 200 from fx union all
select store_b1, tenant_b, 'native', 'off', true, array['table'], array['counter'], false, 200 from fx;
insert into public.store_tables (id, tenant_id, store_id, label, area, sort_order)
select t5, tenant_a, store_a1, 'Bàn 5', 'Sân trước', 10 from fx union all
select t6, tenant_a, store_a1, 'Bàn 6', null, 20 from fx;
create temp table tok as select t.id, app.table_qr_token(t.tenant_id, t.id, t.qr_version) as token from public.store_tables t where t.tenant_id = (select tenant_a from fx);
grant select on tok to authenticated;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) select cat, tenant_a, brand_a, 'Ốc', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, name_en, counts_for_stamps, order_types)
select item, tenant_a, brand_a, cat, 'Ốc hương', 'Sweet snails', false, array['table', 'delivery'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select size, tenant_a, brand_a, item, null, 120000, 10, true from fx;
insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes, active, sort_order)
select zone_a1, tenant_a, store_a1, 'Khu 1', array['Phường Một'], 10000, null::numeric, 0, 30, true, 10 from fx;

-- the guests: g_t and g_t2 at table 5 (two phones), g_d through the delivery gate, g_stale at table 5 12 h 01 min ago,
-- g_edge at table 5 11 h 59 min ago, g_t6 at table 6, g_b a guest of tenant B
insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'web-381-' || right(u.id::text, 4) || '@guest.invalid',
  case when u.id = fx.zalo_u then jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)
       when u.id = fx.g_b then jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_b, 'brand_id', fx.brand_b, 'customer_id', null)
       else jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null) end
from fx cross join lateral (values (fx.zalo_u), (fx.g_t), (fx.g_t2), (fx.g_d), (fx.g_stale), (fx.g_edge), (fx.g_t6), (fx.g_b)) as u (id);
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-381-1', zalo_u from fx;
insert into app.customer_logins (tenant_id, channel, web_origin_id, user_id, device_key_hash, gate_table_at, gate_table_id, gate_delivery_at)
select g.tenant, 'web', g.origin, g.u, sha256(convert_to(g.u::text, 'UTF8')), fx.t0 + g.table_age, g.tbl, fx.t0 + g.delivery_age
from fx cross join lateral (values
  (fx.g_t, fx.tenant_a, fx.origin_a, interval '-1 hour', fx.t5, null::interval),
  (fx.g_t2, fx.tenant_a, fx.origin_a, interval '-30 minutes', fx.t5, null),
  (fx.g_d, fx.tenant_a, fx.origin_a, null, null, interval '-1 hour'),
  (fx.g_stale, fx.tenant_a, fx.origin_a, interval '-12:01:00', fx.t5, null),
  (fx.g_edge, fx.tenant_a, fx.origin_a, interval '-11:59:00', fx.t5, null),
  (fx.g_t6, fx.tenant_a, fx.origin_a, interval '-1 hour', fx.t6, null),
  (fx.g_b, fx.tenant_b, fx.origin_b, interval '-1 hour', null, null)
) as g (u, tenant, origin, table_age, tbl, delivery_age);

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
create function pg_temp.tab(p_user uuid, p_token text, p_store text default 'wt-1') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_table_orders(%L, %L, %s)', p_store, p_token, pg_temp.at()));
$$;
create function pg_temp.calls(p_user uuid, p_reason text, p_token text default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_call_staff(''wt-1'', %L, %L, %s)', coalesce(p_token, pg_temp.tok((select t5 from fx))), p_reason, pg_temp.at()));
$$;
create function pg_temp.place(p_user uuid, p_qty integer, p_note text default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_place_order(%L::jsonb, %s)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', 'wt-1', 'type', 'table', 'payment', 'counter',
      'table_token', pg_temp.tok((select t5 from fx)), 'expected_total', 120000 * p_qty,
      'lines', jsonb_build_array(jsonb_build_object('size', (select size from fx), 'qty', p_qty)
        || case when p_note is null then '{}'::jsonb else jsonb_build_object('note', p_note) end))
    || case when p_note is null then '{}'::jsonb else jsonb_build_object('note', p_note || ' chung') end,
    pg_temp.at()));
$$;

-- 1. An empty table -------------------------------------------------------------------------------------------------------

select is(pg_temp.tab((select g_t from fx), pg_temp.tok((select t5 from fx))),
  '{"state": "ok", "table": {"label": "Bàn 5", "area": "Sân trước"}, "rounds": [], "total": 0, "unpaid": 0, "call": null}'::jsonb,
  'an empty table: its label and area, no round, nothing owed, no call');

-- 2. Rounds from two phones and the counter ----------------------------------------------------------------------------------

create temp table r1 as select pg_temp.place((select g_t from fx), 2, 'Ít cay, gọi Anh Thử 0912345678') as a;
select is((select a ->> 'state' from r1), 'placed', 'phone 1 places a round of two');
create temp table r2 as select pg_temp.place((select g_t2 from fx), 1) as a;
select is((select a ->> 'state' from r2), 'placed', 'phone 2 places a round of one');
-- a round the counter keyed for the same table (no login), and one of table 6
insert into public.orders (tenant_id, brand_id, store_id, source, order_type, table_id, table_label, business_date, status, payment_status, payment_method, subtotal, total, placed_at, accepted_at, order_no, request_id, request_hash)
select tenant_a, brand_a, store_a1, 'counter', 'table', t5, 'Bàn 5', date '2026-12-01', 'accepted'::public.order_status, 'unpaid'::public.order_payment_status, 'counter', 50000, 50000, t0 + interval '1 minute', t0 + interval '1 minute', 900, gen_random_uuid(), repeat('0', 64) from fx union all
select tenant_a, brand_a, store_a1, 'counter', 'table', t6, 'Bàn 6', date '2026-12-01', 'accepted'::public.order_status, 'unpaid'::public.order_payment_status, 'counter', 70000, 70000, t0, t0, 901, gen_random_uuid(), repeat('1', 64) from fx;
insert into public.order_lines (tenant_id, store_id, order_id, line_no, item_id, size_id, item_name, quantity, unit_price, line_total, counts_for_stamps, note, options)
select o.tenant_id, o.store_id, o.id, 1, null, null, case when o.order_no = 900 then 'Nghêu hấp' else 'Sò điệp' end, 1, o.total, o.total, false, 'ghi chú quầy',
  '[{"group_id": "aaaaaaaa-aaaa-4aaa-8aaa-000000038170", "group": "Cách làm", "option_id": "aaaaaaaa-aaaa-4aaa-8aaa-000000038171", "name": "Hấp sả", "name_en": "Lemongrass", "price": 0}]'::jsonb
from public.orders o where o.store_id = (select store_a1 from fx) and o.order_no in (900, 901);

create temp table tab1 as select pg_temp.tab((select g_t from fx), pg_temp.tok((select t5 from fx))) as a;
create temp table tab2 as select pg_temp.tab((select g_t2 from fx), pg_temp.tok((select t5 from fx))) as a;
select is((select jsonb_array_length(a -> 'rounds') from tab1), 3, 'phone 1 sees the table''s three rounds (its own, phone 2''s, the counter''s)');
select is((select jsonb_array_length(a -> 'rounds') from tab2), 3, 'and phone 2 sees the same three');
select is((select (a ->> 'total')::integer from tab1), 410000, 'one running total: 240.000 + 120.000 + 50.000');
select is((select (a ->> 'unpaid')::integer from tab1), 410000, 'all of it unpaid');
select is((select string_agg(r ->> 'mine', ',' order by ord) from tab1, jsonb_array_elements(a -> 'rounds') with ordinality as e (r, ord)), 'true,false,false',
  'phone 1''s round is marked its own, oldest first');
select is((select string_agg(r ->> 'mine', ',' order by ord) from tab2, jsonb_array_elements(a -> 'rounds') with ordinality as e (r, ord)), 'false,true,false',
  'phone 2 sees its own round as its own');
select is((select a -> 'rounds' -> 0 -> 'lines' -> 0 from tab1),
  '{"item_name": "Ốc hương", "item_name_en": "Sweet snails", "size_label": null, "size_label_en": null, "quantity": 2, "options": []}'::jsonb,
  'a line: names in both languages, size and quantity only');
select is((select a -> 'rounds' -> 2 -> 'lines' -> 0 -> 'options' from tab1), '[{"name": "Hấp sả", "name_en": "Lemongrass"}]'::jsonb, 'an option by its names only (no group, id or price)');
select is((select (select array_agg(k order by k) from jsonb_object_keys(a -> 'rounds' -> 0) k) from tab1),
  array['lines', 'mine', 'order_no', 'payment_status', 'placed_at', 'status', 'total'], 'W4: a round has exactly these fields (no login, customer, note, phone)');
select is((select a::text ~ '(0912345678|Anh Thử|Ít cay|ghi chú quầy|customer_login|user_id)' from tab1), false, 'W4: no note, name or phone of any round anywhere in the answer');
select is((select a::text like '%Sò điệp%' or a::text like '%"total": 70000%' from tab1), false, 'W4: nothing of table 6');
select is((select a -> 'rounds' -> 0 ->> 'status' from tab1), 'accepted', 'a round''s state');

-- the round of table 6 is seen by the guest gated there only
select is((select jsonb_array_length(pg_temp.tab((select g_t6 from fx), pg_temp.tok((select t6 from fx))) -> 'rounds')), 1, 'the guest at table 6 sees table 6''s round only');

-- 3. Paid, completed and cancelled rounds -------------------------------------------------------------------------------------

update public.orders set payment_status = 'paid' where order_no = 900 and store_id = (select store_a1 from fx);
select is((pg_temp.tab((select g_t from fx), pg_temp.tok((select t5 from fx))) ->> 'unpaid')::integer, 360000, 'a paid round stays on the tab but leaves what is still owed');
select is((select r ->> 'payment_status' from jsonb_array_elements(pg_temp.tab((select g_t from fx), pg_temp.tok((select t5 from fx))) -> 'rounds') r where r ->> 'order_no' = '900'), 'paid', 'and says paid');
update public.orders set status = 'completed' where order_no = 900 and store_id = (select store_a1 from fx);
select is((select jsonb_array_length(pg_temp.tab((select g_t from fx), pg_temp.tok((select t5 from fx))) -> 'rounds')), 2, 'a completed round leaves the tab');
select is((select pg_temp.call((select g_t2 from fx), format('select app.customer_cancel_order(%L, %s)', a -> 'order' ->> 'id', pg_temp.at())) ->> 'state' from r2), 'cancelled', 'phone 2 cancels its round');
select is((pg_temp.tab((select g_t from fx), pg_temp.tok((select t5 from fx))) ->> 'total')::integer, 240000, 'a cancelled round leaves the tab and the total');

-- 4. Who may read the tab -------------------------------------------------------------------------------------------------------

select is(pg_temp.tab((select g_t from fx), pg_temp.tok((select t6 from fx))) ->> 'refusal', 'gate_expired', 'a guest gated at table 5 cannot read table 6 with its token');
select is(pg_temp.tab((select g_stale from fx), pg_temp.tok((select t5 from fx))) ->> 'refusal', 'gate_expired', 'a gate 12 h 01 min old reads no tab');
select is(pg_temp.tab((select g_edge from fx), pg_temp.tok((select t5 from fx))) ->> 'state', 'ok', 'a gate 11 h 59 min old still reads it');
select is(pg_temp.tab((select g_d from fx), pg_temp.tok((select t5 from fx))) ->> 'refusal', 'gate_expired', 'a delivery guest (no table gate) reads no tab, and nothing is counted');
select is(pg_temp.tab((select zalo_u from fx), pg_temp.tok((select t5 from fx))) ->> 'state', 'ok', 'a Mini App customer at the table reads it with the token');
select is(pg_temp.tab((select g_b from fx), pg_temp.tok((select t5 from fx))) ->> 'error', '22023', 'a guest of another tenant: the store is not its brand''s');
select is(pg_temp.tab((select g_t from fx), 'bad token!') ->> 'error', '22023', 'a malformed token is refused');
select is(pg_temp.tab(null, pg_temp.tok((select t5 from fx))) ->> 'error', '42501', 'no session reads nothing');
select is(pg_temp.tab((select g_t from fx), 'GUESSGUESSGUESSGUESS01') ->> 'refusal', 'table_unknown', 'an unknown token: table_unknown');
select is((select string_agg(distinct a.endpoint, ',') from app.code_attempts a where a.subject_id = (select g_t from fx) and a.endpoint in ('web_table', 'customer_table')), 'web_table',
  'a web guest''s wrong token counts under web_table, never under the Mini App''s customer_table');

-- 5. Staff calls with a reason ---------------------------------------------------------------------------------------------------

select is(pg_temp.calls((select g_t from fx), 'beer') ->> 'error', '22023', 'an unknown reason is refused');
select is(pg_temp.calls((select g_t from fx), 'bill') - 'called_at', '{"state": "calling", "reasons": ["bill"], "replayed": false}'::jsonb, '"Gọi tính tiền" opens the table''s call with its reason');
select is(pg_temp.calls((select g_t2 from fx), 'ice') - 'called_at', '{"state": "calling", "reasons": ["bill", "ice"], "replayed": false}'::jsonb, 'another phone''s "Thêm đá" joins the open call');
select is(pg_temp.calls((select g_t from fx), 'bill') - 'called_at', '{"state": "calling", "reasons": ["bill", "ice"], "replayed": true}'::jsonb, 'asking again for the bill answers the open call');
select is(pg_temp.calls((select g_t from fx), null) ->> 'replayed', 'true', 'a call without a reason answers the open call too');
select is((select count(*)::integer from public.table_calls c where c.table_id = (select t5 from fx) and c.acknowledged_at is null), 1, 'still one open call for the table');
select is(pg_temp.tab((select g_t2 from fx), pg_temp.tok((select t5 from fx))) -> 'call' -> 'reasons', '["bill", "ice"]'::jsonb, 'the tab shows the open call and its reasons ("Đã gọi · Tính tiền")');
select is(pg_temp.calls((select g_stale from fx), 'clear') ->> 'refusal', 'gate_expired', 'a stale guest calls nobody');
update public.table_calls set acknowledged_at = (select t0 from fx) + interval '1 minute' where table_id = (select t5 from fx) and acknowledged_at is null;
select is(pg_temp.tab((select g_t from fx), pg_temp.tok((select t5 from fx))) -> 'call', 'null'::jsonb, 'once staff clear it, the tab shows no call');
select is(pg_temp.calls((select g_t from fx), 'tableware') -> 'reasons', '["tableware"]'::jsonb, 'a new call starts with its own reason');
select is(pg_temp.call((select g_t6 from fx), format('select app.customer_call_staff(''wt-1'', %L, %s)', pg_temp.tok((select t6 from fx)), pg_temp.at())) - 'called_at',
  '{"state": "calling", "reasons": [], "replayed": false}'::jsonb, 'the Mini App''s call without a reason still works (no reason: "Gọi nhân viên")');
select is((select string_agg(r, ',') from unnest(app.table_call_reasons()) r), 'bill,ice,clear,tableware,other', 'the reason codes, bill first');

-- 6. Grants -------------------------------------------------------------------------------------------------------------------------

select is(has_function_privilege('anon', 'public.customer_table_orders(text, text)', 'execute'), false, 'anon cannot read a tab');
select is(has_function_privilege('authenticated', 'public.customer_table_orders(text, text)', 'execute')
  and has_function_privilege('authenticated', 'public.customer_call_staff(text, text, text)', 'execute'), true, 'a signed-in customer may call both RPCs');
select is(has_function_privilege('authenticated', 'app.customer_table_orders(text, text, timestamptz)', 'execute')
  or has_function_privilege('authenticated', 'app.customer_call_staff(text, text, text, timestamptz)', 'execute'), false, 'the internal functions are closed');

select * from finish();
rollback;
