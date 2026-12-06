-- Web ordering, phase 2E (migration counter_web_side): the counter's side of web orders besides the table bill: the
-- "Web" tag (an order's channel for the counter), call reasons on the board and the map with the bill first,
-- clearing one reason, "Xoá liên hệ" (counter_forget_contact), the QR target of table cards and the one-tap pause of
-- web ordering.
-- Techniques: equivalence partitions of the channel (web, zalo, a counter order) and of the caller (staff, manager,
-- staff of another store, viewer, web guest); state transitions of a call (open with reasons → one reason cleared →
-- last reason cleared → closed → a new call) and of a contact (open → waiting → blanked when the order closes; closed →
-- blanked at once; replayed); boundary values of a pause (0 resumes, 60 for staff, 61 refused for staff, 1,440 for a
-- manager, -1 and 1,441 refused) and of its end (a minute before: paused; at the end: accepting); decision table of the
-- web pause {caller web guest, Mini App customer, counter} × {paused, not} → paused or accepting; security: the
-- counter's tag never reaches a customer's answer, staff of another store are refused, the RPCs are closed to anon.
begin;
select plan(53);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000038301'::uuid as tenant_a,
  'cccccccc-cccc-4ccc-8ccc-000000038301'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000038301'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000038302'::uuid as store_a2,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000038301'::uuid as brand_a,
  '99999999-9999-4999-8999-000000038301'::uuid as app_a,
  '55555555-5555-4555-8555-000000038301'::uuid as origin_a,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038351'::uuid as t5,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038352'::uuid as t6,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038361'::uuid as cat,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038362'::uuid as item,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038363'::uuid as size,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038364'::uuid as zone_a1,
  'eeeeeeee-eeee-4eee-8eee-000000038301'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000038302'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000038303'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000038304'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000038311'::uuid as zalo_u,
  'eeeeeeee-eeee-4eee-8eee-000000038312'::uuid as g_t,
  'eeeeeeee-eeee-4eee-8eee-000000038313'::uuid as g_t6,
  'eeeeeeee-eeee-4eee-8eee-000000038314'::uuid as g_d,
  timestamptz '2026-12-05 19:00+07' as t0;
grant select on fx to authenticated, anon;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'web-383-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.staff_u, '{}'::jsonb), (fx.manager_u, '{}'), (fx.staff_a2_u, '{}'), (fx.viewer_u, '{}'),
  (fx.zalo_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)),
  (fx.g_t, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null)),
  (fx.g_t6, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null)),
  (fx.g_d, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null))
) as u (id, meta);
insert into public.tenants (id, slug, name) select tenant_a, 'web-383-a', 'Web 383 A' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name) select account_a, tenant_a, 'mock', 'web-383-a', 'Synthetic account A' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, fx.tenant_a, fx.account_a, s.ext, s.code, s.name,
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx cross join lateral (values (fx.store_a1, 'w383-a1', 'ws-1', 'Synthetic store A1'), (fx.store_a2, 'w383-a2', 'ws-2', 'Synthetic store A2')) as s (id, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, staff_u, 'staff'::public.tenant_role, array[store_a1] from fx union all
select tenant_a, manager_u, 'manager', array[store_a1] from fx union all
select tenant_a, staff_a2_u, 'staff', array[store_a2] from fx union all
select tenant_a, viewer_u, 'viewer', null from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids) select brand_a, tenant_a, 'brand-3', 'Synthetic brand A', array[store_a1, store_a2] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-383-app-a', 'ZALO_APP_SECRET_BRAND_3', 'active' from fx;
insert into app.web_order_origins (id, tenant_id, brand_id, origin, modes)
select origin_a, tenant_a, brand_a, 'https://order.brand-a-383.test', array['table', 'delivery'] from fx;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
select store_a1, tenant_a, 'native', true, array['table', 'delivery'], array['counter'], false, 200 from fx union all
select store_a2, tenant_a, 'native', true, array['table'], array['counter'], false, 200 from fx;
insert into public.store_tables (id, tenant_id, store_id, label, area, sort_order)
select t5, tenant_a, store_a1, 'Bàn 5', null, 10 from fx union all
select t6, tenant_a, store_a1, 'Bàn 6', null, 20 from fx;
create temp table tok as select t.id, app.table_qr_token(t.tenant_id, t.id, t.qr_version) as token from public.store_tables t where t.tenant_id = (select tenant_a from fx);
grant select on tok to authenticated;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) select cat, tenant_a, brand_a, 'Ốc', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select item, tenant_a, brand_a, cat, 'Ốc hương', false, array['table', 'delivery'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select size, tenant_a, brand_a, item, null, 100000, 10, true from fx;
insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes, active, sort_order)
select zone_a1, tenant_a, store_a1, 'Khu 1', array['Phường Một'], 0, null::numeric, 0, 30, true, 10 from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
select tenant_a, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-383', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id) select tenant_a, app_a, 'syn-zalo-383-1', zalo_u from fx;
insert into app.customer_logins (tenant_id, channel, web_origin_id, user_id, device_key_hash, gate_table_at, gate_table_id, gate_delivery_at)
select fx.tenant_a, 'web', fx.origin_a, g.u, sha256(convert_to(g.u::text, 'UTF8')), fx.t0 - interval '1 hour', g.tbl, g.del
from fx cross join lateral (values (fx.g_t, fx.t5, null::timestamptz), (fx.g_t6, fx.t6, null), (fx.g_d, null, fx.t0 - interval '1 hour')) as g (u, tbl, del);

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
create function pg_temp.place(p_user uuid, p_table uuid, p_offset interval default interval '0') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_place_order(%L::jsonb, %s)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', 'ws-1', 'type', 'table', 'payment', 'counter',
      'table_token', pg_temp.tok(p_table), 'expected_total', 100000,
      'lines', jsonb_build_array(jsonb_build_object('size', (select size from fx), 'qty', 1))),
    pg_temp.at(p_offset)));
$$;
create function pg_temp.deliver(p_offset interval default interval '0') returns jsonb language sql as $$
  select pg_temp.call((select g_d from fx), format('select app.customer_place_order(%L::jsonb, %s)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', 'ws-1', 'type', 'delivery', 'payment', 'counter', 'expected_total', 100000,
      'lines', jsonb_build_array(jsonb_build_object('size', (select size from fx), 'qty', 1)),
      'delivery', jsonb_build_object('zone', (select zone_a1 from fx), 'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử',
        'receiver_phone', '0912345678', 'note', null, 'policy_version', 'pn-383')),
    pg_temp.at(p_offset)));
$$;
create function pg_temp.board(p_user uuid, p_offset interval default interval '5 minutes') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_board(%L, 0, %s)', (select store_a1 from fx), pg_temp.at(p_offset)));
$$;
create function pg_temp.calls(p_user uuid, p_table uuid, p_reason text, p_offset interval) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_call_staff(''ws-1'', %L, %L, %s)', pg_temp.tok(p_table), p_reason, pg_temp.at(p_offset)));
$$;
create temp table r (name text primary key, id uuid);
grant select on r to authenticated;
create function pg_temp.r(p_name text) returns uuid language sql stable as $$ select id from r where name = p_name $$;

-- 1. The "Web" tag ----------------------------------------------------------------------------------------------------------

insert into r select 'web', (pg_temp.place((select g_t from fx), (select t5 from fx)) -> 'order' ->> 'id')::uuid;
insert into r select 'zalo', (pg_temp.place((select zalo_u from fx), (select t6 from fx), '1 minute') -> 'order' ->> 'id')::uuid;
insert into r select 'counter', (pg_temp.call((select staff_u from fx), format('select app.counter_create_order(%L, %L::jsonb, %s)', (select store_a1 from fx),
  jsonb_build_object('request_id', gen_random_uuid(), 'type', 'table', 'table_id', (select t6 from fx),
    'lines', jsonb_build_array(jsonb_build_object('size', (select size from fx), 'qty', 1))), pg_temp.at('2 minutes'))) -> 'order' ->> 'id')::uuid;
create temp table b1 as select pg_temp.board((select staff_u from fx)) as a;
select is((select o ->> 'channel' from b1, jsonb_array_elements(a -> 'orders') o where (o ->> 'id')::uuid = pg_temp.r('web')), 'web', 'a web guest''s order carries channel web on the board');
select is((select o ->> 'channel' from b1, jsonb_array_elements(a -> 'orders') o where (o ->> 'id')::uuid = pg_temp.r('zalo')), 'zalo', 'a Mini App order carries zalo');
select is((select o -> 'channel' from b1, jsonb_array_elements(a -> 'orders') o where (o ->> 'id')::uuid = pg_temp.r('counter')), 'null'::jsonb, 'an order keyed at the counter carries none');
select is((pg_temp.call((select staff_u from fx), format('select app.counter_order(%L, %s)', pg_temp.r('web'), pg_temp.at('5 minutes'))) ->> 'channel'), 'web',
  'the order''s detail carries it too (the ticket)');
select is((pg_temp.call((select g_t from fx), format('select app.customer_order(%L, %s)', pg_temp.r('web'), pg_temp.at('5 minutes'))) -> 'order') ? 'channel', false,
  'the guest''s own answer has no channel (the tag is the counter''s)');

-- 2. Calls with reasons on the board and the map, the bill first ------------------------------------------------------------

select is(pg_temp.calls((select g_t from fx), (select t5 from fx), 'ice', '1 minute') ->> 'state', 'calling', 'table 5 asks for ice first');
select is(pg_temp.calls((select g_t6 from fx), (select t6 from fx), 'bill', '3 minutes') ->> 'state', 'calling', 'table 6 asks for the bill later');
select is(pg_temp.calls((select g_t from fx), (select t5 from fx), 'clear', '4 minutes') -> 'reasons', '["ice", "clear"]'::jsonb, 'table 5 adds "Dọn bàn"');
create temp table b2 as select pg_temp.board((select staff_u from fx)) as a;
select is((select string_agg(c ->> 'label', ',' order by ord) from b2, jsonb_array_elements(a -> 'calls') with ordinality e (c, ord)), 'Bàn 6,Bàn 5',
  'the board lists the call asking for the bill first ("Bàn 6 · Tính tiền"), then the older one');
select is((select a -> 'calls' -> 1 -> 'reasons' from b2), '["ice", "clear"]'::jsonb, 'each call with its reasons in the order asked');
select is((select (a -> 'calls' -> 0 ->> 'waiting_seconds')::integer from b2), 120, 'and how long it waits');
create temp table m1 as select pg_temp.call((select staff_u from fx), format('select app.counter_table_map(%L, %s)', (select store_a1 from fx), pg_temp.at('5 minutes'))) as a;
select is((select t -> 'call' -> 'reasons' from m1, jsonb_array_elements(a -> 'tables') t where t ->> 'label' = 'Bàn 5'), '["ice", "clear"]'::jsonb, 'the map shows the reasons on the table');
select is((select string_agg(c ->> 'label', ',' order by ord) from m1, jsonb_array_elements(a -> 'calls') with ordinality e (c, ord)), 'Bàn 6,Bàn 5', 'and the same calls, the bill first');
select is((select string_agg((t ->> 'label') || ':' || (t ->> 'web') || ':' || (t ->> 'unpaid') || ':' || (t ->> 'open_orders'), ',' order by t ->> 'label') from m1, jsonb_array_elements(a -> 'tables') t),
  'Bàn 5:true:100000:1,Bàn 6:false:200000:2', 'each table: whether a web guest ordered there ("Web"), what is unpaid and its open orders');

-- clearing one reason, then the last
create temp table call5 as select (select c.id from public.table_calls c where c.table_id = (select t5 from fx) and c.acknowledged_at is null) as id;
create function pg_temp.clear(p_user uuid, p_reason text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_clear_call_reason(%L, %L, %s)', (select id from call5), p_reason, pg_temp.at('6 minutes')));
$$;
select is(pg_temp.clear((select staff_u from fx), 'ice'), '{"state": "open", "reasons": ["clear"], "replayed": false}'::jsonb, '"Đã mang đá": the ice is cleared, the call stays open for "Dọn bàn"');
select is(pg_temp.clear((select staff_u from fx), 'ice') ->> 'replayed', 'true', 'clearing it again is a replay');
select is(pg_temp.clear((select staff_u from fx), 'beer') ->> 'error', '22023', 'an unknown reason is refused');
select is(pg_temp.clear((select staff_a2_u from fx), 'clear') ->> 'error', '42501', 'staff of another store cannot clear it');
select is(pg_temp.clear((select viewer_u from fx), 'clear') ->> 'error', '42501', 'a viewer cannot clear it');
select is(pg_temp.clear((select g_t from fx), 'clear') ->> 'error', '42501', 'nor can the guest');
select is(pg_temp.clear((select staff_u from fx), 'clear'), '{"state": "acknowledged", "reasons": [], "replayed": false}'::jsonb, 'the last reason cleared closes the call');
select is((select c.acknowledged_by from public.table_calls c where c.id = (select id from call5)), (select staff_u from fx), 'with who cleared it');
select is(pg_temp.calls((select g_t from fx), (select t5 from fx), 'tableware', '7 minutes') ->> 'replayed', 'false', 'the table can call again, a new call');

-- 3. "Xoá liên hệ" ----------------------------------------------------------------------------------------------------------

insert into r select 'd1', (pg_temp.deliver() -> 'order' ->> 'id')::uuid;
create function pg_temp.forget(p_user uuid, p_order uuid, p_offset interval default interval '10 minutes') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_forget_contact(%L, %s)', p_order, pg_temp.at(p_offset)));
$$;
select is((select d.receiver_phone from app.order_deliveries d where d.order_id = pg_temp.r('d1')), ('+84' || '912345678'), 'fixture: a web delivery with its contact');
select is(pg_temp.forget((select staff_a2_u from fx), pg_temp.r('d1')) ->> 'error', '42501', 'staff of another store cannot erase it');
select is(pg_temp.forget((select viewer_u from fx), pg_temp.r('d1')) ->> 'error', '42501', 'nor a viewer');
select is(pg_temp.forget((select staff_u from fx), pg_temp.r('d1')) - 'blanked_at', '{"state": "waiting", "replayed": false}'::jsonb,
  'an open delivery: its contact is kept for the shipper and marked to go when the order closes');
select is(pg_temp.forget((select staff_u from fx), pg_temp.r('d1')) ->> 'replayed', 'true', 'asking again is a replay');
select is((select e.action || ':' || e.reason_code || ':' || (e.actor_user_id = (select staff_u from fx))::text from public.order_events e where e.order_id = pg_temp.r('d1') and e.action = 'contact_forgotten'),
  'contact_forgotten:on_close:true', 'logged on the order with who asked');
select is(pg_temp.call((select staff_u from fx), format('select app.counter_order_act(%L, ''cancel'', %s, ''customer_request'', %s)', pg_temp.r('d1'),
  (select o.version from public.orders o where o.id = pg_temp.r('d1')), pg_temp.at('11 minutes'))) ->> 'state', 'ok', 'the delivery is cancelled');
select is((select coalesce(d.receiver_phone, '') || coalesce(d.address, '') || (d.blanked_at is not null)::text from app.order_deliveries d where d.order_id = pg_temp.r('d1')), 'true',
  'closing it blanked the contact');
select is(pg_temp.forget((select staff_u from fx), pg_temp.r('d1')) ->> 'state', 'blanked', 'a blanked contact answers blanked (a replay)');
insert into r select 'd2', (pg_temp.deliver('20 minutes') -> 'order' ->> 'id')::uuid;
select is(pg_temp.call((select staff_u from fx), format('select app.counter_order_act(%L, ''cancel'', %s, ''store_busy'', %s)', pg_temp.r('d2'),
  (select o.version from public.orders o where o.id = pg_temp.r('d2')), pg_temp.at('21 minutes'))) ->> 'state', 'ok', 'a second delivery, cancelled before anyone asked');
select is(pg_temp.forget((select manager_u from fx), pg_temp.r('d2'), '30 minutes') ->> 'state', 'blanked', 'a closed order''s contact is blanked at once');
select is((select d.receiver_phone is null and d.address is null and d.receiver_name is null from app.order_deliveries d where d.order_id = pg_temp.r('d2')), true, 'address, receiver and phone gone');
select is(pg_temp.forget((select staff_u from fx), pg_temp.r('web')) ->> 'state', 'no_contact', 'a table order has no contact to erase');

-- 4. The QR target ---------------------------------------------------------------------------------------------------------

select is(pg_temp.call((select manager_u from fx), format('select app.manager_set_table_qr_target(%L, ''web'')', (select store_a1 from fx))), '{"target": "web"}'::jsonb, 'a manager sets the cards to open the web page');
select is(pg_temp.call((select manager_u from fx), format('select app.table_qr_links(%L)', (select store_a1 from fx))) ->> 'target', 'web', 'the links say so');
select is(pg_temp.call((select staff_u from fx), format('select app.manager_set_table_qr_target(%L, ''both'')', (select store_a1 from fx))) ->> 'error', '42501', 'staff cannot change it');
select is(pg_temp.call((select manager_u from fx), format('select app.manager_set_table_qr_target(%L, ''sms'')', (select store_a1 from fx))) ->> 'error', '22023', 'only zalo, web or both');

-- 5. The one-tap pause of web ordering --------------------------------------------------------------------------------------

create function pg_temp.pause(p_user uuid, p_minutes integer, p_offset interval default interval '40 minutes') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_set_web_pause(%L, %s, %s)', (select store_a1 from fx), p_minutes, pg_temp.at(p_offset)));
$$;
select is(pg_temp.pause((select staff_u from fx), -1) ->> 'error', '22023', '-1 minute is refused');
select is(pg_temp.pause((select staff_u from fx), 61) ->> 'error', '42501', 'staff pause at most 60 minutes');
select is(pg_temp.pause((select manager_u from fx), 1441) ->> 'error', '22023', '1,441 minutes is refused, even for a manager');
select is(pg_temp.pause((select staff_a2_u from fx), 30) ->> 'error', '42501', 'staff of another store cannot pause it');
select is((pg_temp.pause((select staff_u from fx), 60) ->> 'web_paused_until')::timestamptz, (select t0 + interval '100 minutes' from fx), 'one tap: web ordering paused for 60 minutes');
select is(pg_temp.place((select g_t from fx), (select t5 from fx), '99 minutes') ->> 'refusal', 'paused', 'a web guest''s new order a minute before the end: paused');
select is((pg_temp.call((select g_t from fx), format('select app.customer_menu(''ws-1'', ''table'', %s)', pg_temp.at('50 minutes'))) -> 'ordering' ->> 'paused_until')::timestamptz,
  (select t0 + interval '100 minutes' from fx), 'the web guest''s menu says paused until when');
select is(pg_temp.place((select zalo_u from fx), (select t6 from fx), '50 minutes') ->> 'state', 'placed', 'the Mini App keeps ordering meanwhile');
select is((pg_temp.board((select staff_u from fx), '50 minutes') ->> 'web_paused_until')::timestamptz, (select t0 + interval '100 minutes' from fx), 'the board shows the web pause');
select is(pg_temp.board((select staff_u from fx), '50 minutes') -> 'ordering' ->> 'accepting', 'true', 'and the counter''s own ordering state is unchanged');
select is(pg_temp.place((select g_t from fx), (select t5 from fx), '100 minutes') ->> 'state', 'placed', 'at the end of the pause the web guest orders again');
select is(pg_temp.pause((select manager_u from fx), 1440) ->> 'web_paused_until' is not null, true, 'a manager pauses up to 1,440 minutes');
select is(pg_temp.pause((select staff_u from fx), 0), '{"web_paused_until": null}'::jsonb, '0 resumes');

select * from finish();
rollback;
