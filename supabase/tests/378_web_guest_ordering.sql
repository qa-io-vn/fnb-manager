-- Web ordering, phase 2A (ADR-086, migration web_guest_ordering): a web guest orders through the customer functions.
-- Techniques: one case per redefined function called as a web guest (menu with the store's phone, menu version,
-- table, cart check, placement, order, orders, cancel, language, staff call, takeaway slots); boundary values of the
-- gate's age (11 h 59 min and 12 h 01 min, W20), of the open table rounds (15th and 16th, whatever login placed them),
-- of a web guest's open deliveries (1st and 2nd) and of the price (one dong off, W5); a decision table of mode
-- confusion (W13: gate kind x order type x the origin's modes now x the store's order types); state transitions of a
-- guest's session (gate fresh -> stale: reads only -> re-gated); security cases W3 (member-only functions refused),
-- W4 (another guest's order is unknown, its own list only), W6 (a replay answers the first order once), W16 (a fee sent
-- by the client is refused), table-token guesses (a guest without a table gate is never counted, a web guest's misses
-- count under web_table apart from the Mini App's customer_table); RLS (a web guest reads no row of the order tables
-- directly, anon nothing new); and the Mini App unchanged (channel zalo, three open orders per login).
begin;
select plan(63);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000037801'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000037802'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000037801'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000037802'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000037801'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000037802'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000037809'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000037801'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000037802'::uuid as brand_b,
  '99999999-9999-4999-8999-000000037801'::uuid as app_a,
  '55555555-5555-4555-8555-000000037801'::uuid as origin_a,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037851'::uuid as t5,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037852'::uuid as t6,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037853'::uuid as t9,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037854'::uuid as t_a2,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037861'::uuid as cat,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037862'::uuid as item,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037863'::uuid as size,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037864'::uuid as zone_a1,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037865'::uuid as zone_a2,
  'eeeeeeee-eeee-4eee-8eee-000000037801'::uuid as zalo_u,
  'eeeeeeee-eeee-4eee-8eee-000000037802'::uuid as g_t,
  'eeeeeeee-eeee-4eee-8eee-000000037803'::uuid as g_t2,
  'eeeeeeee-eeee-4eee-8eee-000000037804'::uuid as g_d,
  'eeeeeeee-eeee-4eee-8eee-000000037805'::uuid as g_stale,
  'eeeeeeee-eeee-4eee-8eee-000000037806'::uuid as g_edge,
  'eeeeeeee-eeee-4eee-8eee-000000037807'::uuid as g_cap,
  'eeeeeeee-eeee-4eee-8eee-000000037808'::uuid as g_ipos,
  timestamptz '2026-12-01 10:00+07' as t0;
grant select on fx to authenticated, anon;

insert into public.tenants (id, slug, name)
select tenant_a, 'web-378-a', 'Web 378 A' from fx union all
select tenant_b, 'web-378-b', 'Web 378 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'web-378-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'web-378-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 'w378-a1', 'wa-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 'w378-a2', 'wa-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 'w378-b1', 'wb-1', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-378-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.web_order_origins (id, tenant_id, brand_id, origin, modes)
select origin_a, tenant_a, brand_a, 'https://order.brand-a.test', array['table', 'delivery'] from fx;
-- A1 native: table, delivery, takeaway; A2 iPOS with the bill step: table and delivery at the counter
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, till_bill, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
select store_a1, tenant_a, 'native', 'off', true, array['table', 'delivery', 'takeaway'], array['counter', 'vietqr'], false, 200 from fx union all
select store_a2, tenant_a, 'ipos', 'required', true, array['table', 'delivery'], array['counter'], false, 200 from fx union all
select store_b1, tenant_b, 'native', 'off', true, array['table'], array['counter'], false, 200 from fx;
insert into public.store_tables (id, tenant_id, store_id, label, sort_order)
select t5, tenant_a, store_a1, 'Bàn 5', 10 from fx union all
select t6, tenant_a, store_a1, 'Bàn 6', 20 from fx union all
select t9, tenant_a, store_a1, 'Bàn 9', 30 from fx union all
select t_a2, tenant_a, store_a2, 'Bàn 1', 10 from fx;
create temp table tok as select t.id, app.table_qr_token(t.tenant_id, t.id, t.qr_version) as token from public.store_tables t where t.tenant_id = (select tenant_a from fx);
grant select on tok to authenticated;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) select cat, tenant_a, brand_a, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select item, tenant_a, brand_a, cat, 'Cà phê', true, array['table', 'delivery', 'takeaway'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select size, tenant_a, brand_a, item, null, 29000, 10, true from fx;
insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes, active, sort_order)
select zone_a1, tenant_a, store_a1, 'Khu 1', array['Phường Một'], 10000, null::numeric, 0, 30, true, 10 from fx union all
select zone_a2, tenant_a, store_a2, 'Khu 2', array['Phường Hai'], 10000, null, 0, 30, true, 10 from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
select tenant_a, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-378', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07' from fx;
insert into public.store_customer_info (store_id, tenant_id, contact_phone, wifi_name, wifi_password)
select store_a1, tenant_a, '+84' || '900037801', 'Mau-378', 'pw-378-a1' from fx;

-- the guests: g_t at table 5 an hour ago; g_t2 at table 5 on another phone; g_d through the delivery gate; g_stale at
-- table 5 12 h 01 min ago (both gates); g_edge at table 5 11 h 59 min ago; g_cap at table 9; g_ipos at A2's table
insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'web-378-' || right(u.id::text, 4) || '@guest.invalid',
  case when u.id = fx.zalo_u then jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)
       else jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null) end
from fx cross join lateral (values (fx.zalo_u), (fx.g_t), (fx.g_t2), (fx.g_d), (fx.g_stale), (fx.g_edge), (fx.g_cap), (fx.g_ipos)) as u (id);
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-378-1', zalo_u from fx;
insert into app.customer_logins (tenant_id, channel, web_origin_id, user_id, device_key_hash, gate_table_at, gate_table_id, gate_delivery_at)
select fx.tenant_a, 'web', fx.origin_a, g.u, sha256(convert_to(g.u::text, 'UTF8')), fx.t0 + g.table_age, g.tbl, fx.t0 + g.delivery_age
from fx cross join lateral (values
  (fx.g_t, interval '-1 hour', fx.t5, null::interval),
  (fx.g_t2, interval '-1 hour', fx.t5, null),
  (fx.g_d, null, null, interval '-1 hour'),
  (fx.g_stale, interval '-12:01:00', fx.t5, interval '-12:01:00'),
  (fx.g_edge, interval '-11:59:00', fx.t5, interval '-11:59:00'),
  (fx.g_cap, interval '-1 hour', fx.t9, null),
  (fx.g_ipos, interval '-1 hour', fx.t_a2, interval '-1 hour')
) as g (u, table_age, tbl, delivery_age);

-- Helpers: claims as the user's token carries them; call(user, sql) answers JSON or {"error": SQLSTATE}
create function pg_temp.claims(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', (select u.raw_app_meta_data from auth.users u where u.id = p_user))::text, true);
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
create function pg_temp.tok(p_table uuid) returns text language sql stable as $$ select token from tok where id = p_table $$;
create function pg_temp.req(p_type text, p_qty integer, p_total integer, p_table uuid default null, p_store text default 'wa-1', p_extra jsonb default '{}'::jsonb)
returns jsonb language sql volatile as $$
  select jsonb_build_object('request_id', gen_random_uuid(), 'store', p_store, 'type', p_type, 'payment', 'counter',
    'lines', jsonb_build_array(jsonb_build_object('size', (select size from fx), 'qty', p_qty)), 'expected_total', p_total)
    || case when p_table is not null then jsonb_build_object('table_token', pg_temp.tok(p_table)) else '{}'::jsonb end
    || case when p_type = 'delivery' then jsonb_build_object('delivery', jsonb_build_object('zone', case when p_store = 'wa-2' then (select zone_a2 from fx) else (select zone_a1 from fx) end,
         'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử', 'receiver_phone', '0912345678', 'note', null, 'policy_version', 'pn-378')) else '{}'::jsonb end
    || p_extra;
$$;
create function pg_temp.place(p_user uuid, p_request jsonb, p_offset interval default interval '0') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_place_order(%L::jsonb, %L::timestamptz)', p_request, (select t0 from fx) + p_offset));
$$;
create function pg_temp.outcome(p jsonb) returns text language sql immutable as $$ select coalesce(p ->> 'refusal', p ->> 'state', p ->> 'error') $$;
create function pg_temp.at0() returns text language sql stable as $$ select quote_literal((select t0 from fx)) $$;

-- 1. The reads as a web guest -------------------------------------------------------------------------------------------

create temp table menu as select pg_temp.call((select g_t from fx), 'select app.customer_menu(''wa-1'', ''table'', ' || pg_temp.at0() || ')') as m;
select is((select m -> 'store' ->> 'code' from menu), 'wa-1', 'customer_menu: a web guest reads its brand''s store');
select is((select m -> 'store' ->> 'phone' from menu), '+84' || '900037801', 'the store block carries the store''s public phone (for "Gọi quán")');
select is((select (m -> 'store') ? 'wifi_password' or (m -> 'store') ? 'wifi_name' from menu), false, 'and never its Wi-Fi');
select is((select jsonb_array_length(m -> 'categories') from menu), 1, 'and the menu');
select is(pg_temp.call((select g_t from fx), 'select app.customer_menu(''wb-1'', null, ' || pg_temp.at0() || ')') ->> 'error', '22023', 'another tenant''s store is not its store');
select is(pg_temp.call((select g_t from fx), 'select (app.customer_menu_version(''wa-1'', ' || pg_temp.at0() || ') ? ''menu_version'')::text::jsonb') , 'true'::jsonb, 'customer_menu_version answers');
select is(pg_temp.call((select g_t from fx), format('select app.customer_table(''wa-1'', %L, %s)', pg_temp.tok((select t5 from fx)), pg_temp.at0())) -> 'table' ->> 'label', 'Bàn 5', 'customer_table names its table');
select is(pg_temp.call((select g_t from fx), format('select app.customer_table(''wa-1'', %L, %s)', pg_temp.tok((select t_a2 from fx)), pg_temp.at0())) ->> 'refusal', 'table_unknown', 'and not another store''s');
select is((pg_temp.call((select g_t from fx), format('select app.customer_check_cart(%L::jsonb, %s)', pg_temp.req('table', 2, 0, (select t5 from fx)) - 'request_id' - 'payment' - 'expected_total', pg_temp.at0())) ->> 'total')::integer,
  58000, 'customer_check_cart prices the cart');
select is(pg_temp.call((select g_t from fx), 'select public.customer_takeaway_slots(''wa-1'')') ? 'error', false, 'customer_takeaway_slots answers');
select is(pg_temp.call((select g_t from fx), 'select app.customer_set_language(''en'', ' || pg_temp.at0() || ')') ->> 'changed', 'true', 'customer_set_language sets the guest''s language');

-- 2. A table order -------------------------------------------------------------------------------------------------------

create temp table r1 as select pg_temp.req('table', 1, 29000, (select t5 from fx)) as q;
create temp table o1 as select pg_temp.place((select g_t from fx), (select q from r1)) as a;
select is((select a ->> 'state' from o1), 'placed', 'a web guest at table 5 places a round');
select is((select o.source || ' ' || o.channel || ' ' || o.status || ' ' || o.payment_status || ' ' || o.table_label from public.orders o where o.id = (select (a -> 'order' ->> 'id')::uuid from o1)),
  'app web accepted unpaid Bàn 5', 'source stays app, the channel is web, accepted and unpaid at its table');
select is((select pg_temp.place((select g_t from fx), (select q from r1)) ->> 'replayed' from o1), 'true', 'W6: the same request again answers the first order');
select is((select count(*)::integer from public.orders o where o.customer_login_id = (select l.id from app.customer_logins l where l.user_id = (select g_t from fx))), 1, 'and writes no second order');
select is(pg_temp.outcome(pg_temp.place((select g_t from fx), pg_temp.req('table', 1, 28999, (select t5 from fx)))), 'price_changed', 'W5: an expected total one dong off is refused');
select is(pg_temp.outcome(pg_temp.place((select g_t from fx), pg_temp.req('table', 1, 29000, (select t5 from fx), 'wa-1', '{"__proto__": {}}'))), '22023', 'W5: an unknown key is refused');
select is((select pg_temp.call((select g_t from fx), format('select app.customer_order(%L, %s)', a -> 'order' ->> 'id', pg_temp.at0())) ->> 'state' from o1), 'ok', 'customer_order reads its own order');
select is((select pg_temp.call((select g_t2 from fx), format('select app.customer_order(%L, %s)', a -> 'order' ->> 'id', pg_temp.at0())) ->> 'refusal' from o1), 'unknown_order',
  'W4: another guest at the same table reads it as unknown');
select is((select pg_temp.call((select zalo_u from fx), format('select app.customer_order(%L, %s)', a -> 'order' ->> 'id', pg_temp.at0())) ->> 'refusal' from o1), 'unknown_order',
  'W4: and so does a Mini App customer');
select is(jsonb_array_length(pg_temp.call((select g_t from fx), 'select app.customer_orders(null, ' || pg_temp.at0() || ')') -> 'orders'), 1, 'customer_orders lists its own order');
select is(jsonb_array_length(pg_temp.call((select g_t2 from fx), 'select app.customer_orders(null, ' || pg_temp.at0() || ')') -> 'orders'), 0, 'W4: and nobody else''s');

-- 3. The gate in SQL (W20) and staff calls --------------------------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.place((select g_stale from fx), pg_temp.req('table', 1, 29000, (select t5 from fx)))), 'gate_expired', 'a table gate 12 h 01 min old places nothing');
select is(pg_temp.outcome(pg_temp.place((select g_edge from fx), pg_temp.req('table', 1, 29000, (select t5 from fx)))), 'placed', 'a table gate 11 h 59 min old still places');
select is(pg_temp.outcome(pg_temp.place((select g_t from fx), pg_temp.req('table', 1, 29000, (select t6 from fx)))), 'gate_expired', 'a gate of table 5 places nothing at table 6');
select is(jsonb_array_length(pg_temp.call((select g_stale from fx), 'select app.customer_orders(null, ' || pg_temp.at0() || ')') -> 'orders'), 0, 'a stale guest still reads its orders');
select is(pg_temp.call((select g_t from fx), format('select app.customer_call_staff(''wa-1'', %L, %s)', pg_temp.tok((select t5 from fx)), pg_temp.at0())) ->> 'state', 'calling', 'a fresh guest calls staff to its table');
select is(pg_temp.call((select g_stale from fx), format('select app.customer_call_staff(''wa-1'', %L, %s)', pg_temp.tok((select t5 from fx)), pg_temp.at0())) ->> 'refusal', 'gate_expired', 'a stale guest cannot');
select is(pg_temp.call((select g_t from fx), format('select app.customer_call_staff(''wa-1'', %L, %s)', pg_temp.tok((select t6 from fx)), pg_temp.at0())) ->> 'refusal', 'gate_expired', 'nor call staff to another table');
select is(pg_temp.call((select g_edge from fx), format('select app.customer_call_staff(''wa-1'', %L, %s)', pg_temp.tok((select t5 from fx)), pg_temp.at0())) ->> 'state', 'calling', 'a gate 11 h 59 min old still calls');
update app.customer_logins set gate_table_at = (select t0 from fx) - interval '5 minutes' where user_id = (select g_stale from fx);
select is(pg_temp.outcome(pg_temp.place((select g_stale from fx), pg_temp.req('table', 1, 29000, (select t5 from fx)))), 'placed', 're-gated (the minting function renewed its gate), it places again');

-- 3b. A web guest's table-token guesses never count against the Mini App's table QR (customer_table)
select is((select string_agg(distinct coalesce(pg_temp.call((select g_d from fx), format('select app.customer_%s(''wa-1'', %L, %s)', f, 'GUESSGUESSGUESS' || lpad(g::text, 2, '0'), pg_temp.at0())) ->> 'refusal', 'none'), ',')
    from generate_series(1, 12) g cross join (values ('table'), ('call_staff')) as v (f)), 'gate_expired',
  'a delivery guest (no table gate) guessing tokens in customer_table and customer_call_staff gets gate_expired every time');
select is((select count(*)::integer from app.code_attempts a where a.subject_id = (select g_d from fx)), 0, 'and none of its guesses is counted anywhere');
select is(pg_temp.call((select g_t2 from fx), format('select app.customer_table(''wa-1'', %L, %s)', 'GUESSGUESSGUESS99', pg_temp.at0())) ->> 'refusal', 'table_unknown',
  'a table guest''s miss is table_unknown');
select is((select string_agg(distinct a.endpoint, ',') from app.code_attempts a where a.subject_id = (select g_t2 from fx)), 'web_table', 'counted under web_table, not customer_table');
select is(pg_temp.call((select zalo_u from fx), format('select app.customer_table(''wa-1'', %L, %s)', 'GUESSGUESSGUESS98', pg_temp.at0())) ->> 'refusal', 'table_unknown',
  'a Mini App customer''s miss is table_unknown too');
select is((select string_agg(distinct a.endpoint, ',') from app.code_attempts a where a.subject_id = (select zalo_u from fx)), 'customer_table', 'and still counted under customer_table');

-- 4. Mode confusion (W13) ---------------------------------------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.place((select g_d from fx), pg_temp.req('table', 1, 29000, (select t5 from fx)))), 'gate_expired', 'a delivery-gated guest cannot place a table order, even with a token');
select is(pg_temp.outcome(pg_temp.place((select g_t from fx), pg_temp.req('delivery', 1, 39000))), 'gate_expired', 'a table-gated guest cannot place a delivery');
select is(pg_temp.outcome(pg_temp.place((select g_t from fx), pg_temp.req('takeaway', 1, 29000, null, 'wa-1', '{"payment": "vietqr"}'))), 'mode_not_offered',
  'a takeaway, which the store takes but the origin does not offer, is refused');
update app.web_order_origins set modes = array['table'] where id = (select origin_a from fx);
select is(pg_temp.outcome(pg_temp.place((select g_d from fx), pg_temp.req('delivery', 1, 39000))), 'mode_not_offered', 'an origin''s modes changed after minting reach the next placement');
update app.web_order_origins set modes = array['table', 'delivery'] where id = (select origin_a from fx);
update public.store_ordering_settings set order_types = array['table', 'takeaway'] where store_id = (select store_a1 from fx);
select is(pg_temp.outcome(pg_temp.place((select g_d from fx), pg_temp.req('delivery', 1, 39000))), 'ordering_off', 'a mode switched off at the store reaches it too');
update public.store_ordering_settings set order_types = array['table', 'delivery', 'takeaway'] where store_id = (select store_a1 from fx);
update app.web_order_origins set active = false where id = (select origin_a from fx);
select is(pg_temp.outcome(pg_temp.place((select g_t from fx), pg_temp.req('table', 1, 29000, (select t5 from fx)))), '42501', 'a switched-off origin ends its guests'' sessions');
update app.web_order_origins set active = true where id = (select origin_a from fx);

-- 5. Deliveries and the till-bill step ----------------------------------------------------------------------------------

create temp table d1 as select pg_temp.place((select g_d from fx), pg_temp.req('delivery', 1, 39000)) as a;
select is((select a ->> 'state' from d1), 'placed', 'a delivery-gated guest places a delivery');
select is((select o.channel || ' ' || o.order_type || ' ' || o.delivery_fee::bigint from public.orders o where o.id = (select (a -> 'order' ->> 'id')::uuid from d1)), 'web delivery 10000',
  'a web delivery with the fee the database computed');
select is(pg_temp.outcome(pg_temp.place((select g_d from fx), pg_temp.req('delivery', 1, 39000))), 'too_many_open_orders', 'a second open delivery of the same guest is refused');
select is(pg_temp.outcome(pg_temp.place((select g_d from fx), pg_temp.req('delivery', 1, 39000, null, 'wa-1', jsonb_build_object('delivery',
    jsonb_build_object('zone', (select zone_a1 from fx), 'address', 'Tòa A', 'receiver_name', 'Khách', 'receiver_phone', '0912345678', 'note', null, 'policy_version', 'pn-378', 'fee', 0))))),
  '22023', 'W16: a fee sent by the client is refused');
create temp table d2 as select pg_temp.place((select g_ipos from fx), pg_temp.req('delivery', 1, 39000, null, 'wa-2')) as a;
select is((select o.channel || ' ' || o.till_bill from public.orders o where o.id = (select (a -> 'order' ->> 'id')::uuid from d2)), 'web true',
  'a web delivery at an iPOS store with the bill step is written with the step (the trigger reads source app)');
select is((select pg_temp.outcome(pg_temp.place((select g_ipos from fx), pg_temp.req('table', 1, 29000, (select t_a2 from fx), 'wa-2')))), 'placed', 'and a web table round there too');
select is((select count(*)::integer from public.e_invoices e where e.order_id in (select (a -> 'order' ->> 'id')::uuid from d2)), 0, 'no native e-invoice for it');

-- 6. The open rounds of a table ---------------------------------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.place((select g_t2 from fx), pg_temp.req('table', 1, 29000, (select t5 from fx)))), 'placed', 'another phone at table 5 orders a round of its own');
select is((select string_agg(distinct pg_temp.outcome(pg_temp.place((select g_t from fx), pg_temp.req('table', 1, 29000, (select t5 from fx)), make_interval(secs => g))), ',')
           from generate_series(1, 11) g), 'placed', 'one guest places round after round (no cap of three per web guest at a table)');
select is((select count(*)::integer from public.orders o where o.table_id = (select t5 from fx) and o.payment_status = 'unpaid' and o.status <> 'cancelled'), 15,
  'table 5 holds fifteen unpaid rounds from three phones');
select is(pg_temp.place((select g_t2 from fx), pg_temp.req('table', 1, 29000, (select t5 from fx))) - 'replayed' - 'order',
  '{"state": "refused", "refusal": "too_many_open_orders", "table_open_orders_max": 15}'::jsonb, 'the 16th is refused, whoever orders it');
select is(pg_temp.outcome(pg_temp.place((select g_cap from fx), pg_temp.req('table', 1, 29000, (select t9 from fx)))), 'placed', 'another table is not affected');

-- 7. Member-only functions and the tables themselves (W3, RLS) ----------------------------------------------------------

select is(pg_temp.call((select g_t from fx), 'select public.customer_home()') ->> 'error', '42501', 'W3: customer_home (the store''s Wi-Fi) is refused to a web guest');
select is(pg_temp.call((select g_t from fx), 'select public.customer_wallet()') ->> 'error', '42501', 'W3: so is the wallet');
select is(pg_temp.call((select g_t from fx), 'select public.customer_stamp_card()') ->> 'error', '42501', 'W3: and the stamp card');
create function pg_temp.rows_as(p_user uuid, p_sql text) returns text language plpgsql as $$
declare
  v text;
begin
  perform pg_temp.claims(p_user);
  perform set_config('role', case when p_user is null then 'anon' else 'authenticated' end, true);
  begin
    execute p_sql into v;
  exception when others then
    v := sqlstate;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
select is(pg_temp.rows_as((select g_t from fx), 'select (select count(*) from public.orders) + (select count(*) from public.order_lines) + (select count(*) from public.customers) + (select count(*) from public.table_calls)'),
  '0', 'RLS: a web guest reads no order, line, customer or staff call directly (only through the functions)');
select is(pg_temp.rows_as((select g_t from fx), 'select count(*) from app.customer_logins'), '42501', 'nor the logins');
select is(pg_temp.rows_as(null, 'select count(*) from app.web_order_origins'), '42501', 'anon reads nothing new');

-- 8. The Mini App is unchanged ----------------------------------------------------------------------------------------

select is((select string_agg(pg_temp.outcome(pg_temp.place((select zalo_u from fx), pg_temp.req('table', 1, 29000, (select t6 from fx)), make_interval(secs => g))), ',' order by g) from generate_series(1, 4) g),
  'placed,placed,placed,too_many_open_orders', 'a Mini App customer keeps the cap of three open orders, at any table');
select is((select string_agg(distinct o.channel, ',') from public.orders o where o.customer_login_id = (select l.id from app.customer_logins l where l.user_id = (select zalo_u from fx))), 'zalo',
  'and its orders are of channel zalo');

select * from finish();
rollback;
