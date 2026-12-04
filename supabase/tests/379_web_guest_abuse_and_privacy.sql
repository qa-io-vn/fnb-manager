-- Web ordering, phase 2A (ADR-086, migration web_guest_privacy_and_cleanup): pranks across sessions, forgetting a
-- delivery contact, the table card's web link, the expiry and the purge of guests.
-- Techniques: state transitions of a key (no mark -> 1 -> 2 -> 3 marks in 7 days: blocked 30 days -> lifted -> counted
-- afresh); boundary values of the 7-day window (a mark of 8 days ago does not count), the purge's 30 days idle (29 and
-- 31), the expiry's 24 hours (23 and 25); decision tables of forgetting (order closed or open x own or another's x
-- channel) and of lifting (owner, manager of the store, manager of another store, staff); security cases W9 (a purged
-- guest's orders stay without identity, its marks and blocks stay), W14 (a blocked phone on a fresh session, device
-- and network; only its keyed hash is kept), W21 (three suspected pranks from three sessions block the phone or the
-- device), W22 (forget my contact), W21 x W22 (forgetting the contact before a suspected prank still marks and blocks
-- the phone); and the Mini App's per-login prank block unchanged.
begin;
select plan(52);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000037901'::uuid as tenant_a,
  'cccccccc-cccc-4ccc-8ccc-000000037901'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000037901'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000037902'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000037903'::uuid as store_c1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000037901'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000037903'::uuid as brand_c,
  '99999999-9999-4999-8999-000000037901'::uuid as app_a,
  '55555555-5555-4555-8555-000000037901'::uuid as origin_a,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037951'::uuid as t5,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037952'::uuid as t_c1,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037961'::uuid as cat,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037962'::uuid as item,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037963'::uuid as size,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037964'::uuid as zone,
  'eeeeeeee-eeee-4eee-8eee-000000037901'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000037902'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000037903'::uuid as manager_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000037904'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000037905'::uuid as zalo_u,
  timestamptz '2026-12-01 10:00+07' as t0;
grant select on fx to authenticated, anon;

insert into public.tenants (id, slug, name) select tenant_a, 'web-379-a', 'Web 379 A' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name) select account_a, tenant_a, 'mock', 'web-379-a', 'Synthetic account A' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, fx.tenant_a, fx.account_a, s.ext, s.code, s.name,
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx cross join lateral (values (fx.store_a1, 'w379-a1', 'wa-1', 'Synthetic store A1'), (fx.store_a2, 'w379-a2', 'wa-2', 'Synthetic store A2'),
  (fx.store_c1, 'w379-c1', 'wc-1', 'Synthetic store C1')) as s (id, ext, code, name);
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_c, tenant_a, 'brand-3', 'Synthetic brand C', array[store_c1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-379-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.web_order_origins (id, tenant_id, brand_id, origin, modes)
select origin_a, tenant_a, brand_a, 'https://order.brand-a.test', array['table', 'delivery'] from fx;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
select store_a1, tenant_a, 'native', true, array['table', 'delivery'], array['counter'], false, 200 from fx union all
select store_c1, tenant_a, 'native', true, array['table'], array['counter'], false, 200 from fx;
insert into public.store_tables (id, tenant_id, store_id, label, sort_order)
select t5, tenant_a, store_a1, 'Bàn 5', 10 from fx union all
select t_c1, tenant_a, store_c1, 'Bàn 1', 10 from fx;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) select cat, tenant_a, brand_a, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select item, tenant_a, brand_a, cat, 'Cà phê', true, array['table', 'delivery'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select size, tenant_a, brand_a, item, null, 29000, 10, true from fx;
insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes, active, sort_order)
select zone, tenant_a, store_a1, 'Khu 1', array['Phường Một'], 0, null::numeric, 0, 30, true, 10 from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
select tenant_a, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-379', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07' from fx;
insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'web-379-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values (fx.owner_u, '{}'::jsonb), (fx.manager_u, '{}'::jsonb), (fx.manager_a2_u, '{}'::jsonb), (fx.staff_u, '{}'::jsonb),
  (fx.zalo_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a))) as u (id, meta);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select fx.tenant_a, m.u, m.r::public.tenant_role, m.s from fx cross join lateral (values
  (fx.owner_u, 'owner', null::uuid[]), (fx.manager_u, 'manager', array[fx.store_a1]), (fx.manager_a2_u, 'manager', array[fx.store_a2]), (fx.staff_u, 'staff', array[fx.store_a1])
) as m (u, r, s);
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id) select tenant_a, app_a, 'syn-zalo-379-1', zalo_u from fx;

-- Helpers. guest(name, device): a web guest of brand A with fresh gates on that device (both gates at t0 - 1 h)
create function pg_temp.guest(p_name text, p_device text, p_gate interval default interval '-1 hour') returns uuid language plpgsql as $$
declare
  v_user uuid := gen_random_uuid();
begin
  insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
  select v_user, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'guest-' || p_name || '@guest.invalid',
    jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', tenant_a, 'brand_id', brand_a, 'customer_id', null) from fx;
  insert into app.customer_logins (tenant_id, channel, web_origin_id, user_id, device_key_hash, gate_table_at, gate_table_id, gate_delivery_at, created_at)
  select tenant_a, 'web', origin_a, v_user, sha256(convert_to(p_device, 'UTF8')), t0 + p_gate, t5, t0 + p_gate, t0 + p_gate from fx;
  return v_user;
end;
$$;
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
create function pg_temp.req(p_type text, p_phone text default '0912345678') returns jsonb language sql volatile as $$
  select jsonb_build_object('request_id', gen_random_uuid(), 'store', 'wa-1', 'type', p_type, 'payment', 'counter',
    'lines', jsonb_build_array(jsonb_build_object('size', (select size from fx), 'qty', 1)), 'expected_total', 29000)
    || case when p_type = 'table' then jsonb_build_object('table_token', (select app.table_qr_token(tenant_a, t5, 1) from fx))
       else jsonb_build_object('delivery', jsonb_build_object('zone', (select zone from fx), 'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử',
         'receiver_phone', p_phone, 'note', null, 'policy_version', 'pn-379')) end;
$$;
create function pg_temp.place(p_user uuid, p_request jsonb, p_offset interval default interval '0') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_place_order(%L::jsonb, %L::timestamptz)', p_request, (select t0 from fx) + p_offset));
$$;
create function pg_temp.id(p jsonb) returns uuid language sql immutable as $$ select (p -> 'order' ->> 'id')::uuid $$;
create function pg_temp.act(p_order uuid, p_action text, p_reason text, p_offset interval default interval '1 minute', p_user uuid default null) returns jsonb language sql as $$
  select pg_temp.call(coalesce(p_user, (select staff_u from fx)), format('select app.counter_order_act(%L, %L, %s, %L, %L::timestamptz)', p_order, p_action,
    (select o.version from public.orders o where o.id = p_order), p_reason, (select t0 from fx) + p_offset));
$$;
create function pg_temp.outcome(p jsonb) returns text language sql immutable as $$ select coalesce(p ->> 'refusal', p ->> 'state', p ->> 'error') $$;

-- 1. A pranked phone, across three sessions (W21, W14) -----------------------------------------------------------------

create temp table pr as
select n, pg_temp.guest('phone-' || n, 'device-phone-' || n) as u from generate_series(1, 4) n;
create temp table po as select n, pg_temp.id(pg_temp.place(u, pg_temp.req('delivery', '0912000111'))) as o from pr where n <= 3;
select is((select count(*)::integer from po where o is not null), 3, 'three guests on three devices each order a delivery to one phone');
select is((select string_agg(pg_temp.act(o, 'cancel', 'suspected_prank') ->> 'customer_blocked', ',' order by n) from po), 'false,false,true',
  'the counter cancels each as a suspected prank: the third blocks');
select is((select count(*)::integer from app.web_abuse_marks m where m.kind = 'phone'), 3, 'three phone marks, one per order');
select is((select count(*)::integer from app.web_abuse_marks m where m.kind = 'phone' and m.key_hash = sha256(convert_to('+84' || '912000111', 'UTF8'))), 0,
  'W14: the mark is a keyed hash, not a plain hash of the phone');
select is((select (b.blocked_until = (select t0 + interval '1 minute' + interval '30 days' from fx)) from app.web_blocks b where b.kind = 'phone'), true, 'the phone is blocked for 30 days');
select is(pg_temp.outcome(pg_temp.place((select u from pr where n = 4), pg_temp.req('delivery', '0912000111'), interval '1 hour')), 'blocked',
  'W14: a fresh guest on a fresh device ordering to that phone is refused');
select is(pg_temp.outcome(pg_temp.place((select u from pr where n = 4), pg_temp.req('delivery', '+84 912 000 111'), interval '1 hour')), 'blocked', 'in any spelling of the phone');
select is(pg_temp.outcome(pg_temp.place((select u from pr where n = 4), pg_temp.req('delivery', '0912000222'), interval '1 hour')), 'placed', 'another phone is not blocked');
select is((select count(*)::integer from app.web_blocks b where b.kind = 'device'), 0, 'three devices with one prank each are not blocked');

-- 2. A pranked device, across sessions; the 7-day window; the lift ----------------------------------------------------------

create temp table dv as select n, pg_temp.guest('dev-' || n, 'device-same') as u from generate_series(1, 4) n;
insert into app.web_abuse_marks (tenant_id, kind, key_hash, order_id, created_at)
select tenant_a, 'device', sha256(convert_to('device-same', 'UTF8')), (select o from po where n = 1), t0 - interval '8 days' from fx;
create temp table dvo as select n, pg_temp.id(pg_temp.place(u, pg_temp.req('table'), make_interval(mins => n))) as o from dv where n <= 3;
select is((select pg_temp.act(o, 'cancel', 'suspected_prank', interval '10 minutes') ->> 'customer_blocked' from dvo where n = 1), 'false', 'a first prank on a device');
select is((select pg_temp.act(o, 'cancel', 'suspected_prank', interval '11 minutes') ->> 'customer_blocked' from dvo where n = 2), 'false',
  'a second (a mark of 8 days ago does not count)');
select is((select pg_temp.act(o, 'cancel', 'suspected_prank', interval '12 minutes') ->> 'customer_blocked' from dvo where n = 3), 'true', 'the third in 7 days blocks the device');
select is(pg_temp.outcome(pg_temp.place((select u from dv where n = 4), pg_temp.req('table'), interval '1 hour')), 'blocked', 'W21: another session on that device is refused at placement');
select is(pg_temp.outcome(app.web_guest_sign_in((select brand_a from fx), 'https://order.brand-a.test', 'delivery', 'wa-1', null,
    encode(sha256(convert_to('device-same', 'UTF8')), 'hex'), repeat('c', 64), null, null, (select t0 + interval '1 hour' from fx))), 'blocked',
  'and at minting');
select is(pg_temp.outcome(pg_temp.call((select manager_a2_u from fx), format('select app.manager_lift_web_block(%L, %L::timestamptz)', (select o from dvo where n = 3), (select t0 + interval '2 hours' from fx)))), '42501',
  'a manager of another store cannot lift it');
select is(pg_temp.outcome(pg_temp.call((select staff_u from fx), format('select app.manager_lift_web_block(%L, %L::timestamptz)', (select o from dvo where n = 3), (select t0 + interval '2 hours' from fx)))), '42501',
  'nor can staff');
select is(pg_temp.call((select manager_u from fx), format('select app.manager_lift_web_block(%L, %L::timestamptz)', (select o from dvo where n = 3), (select t0 + interval '2 hours' from fx))) ->> 'lifted', '1',
  'the store''s manager lifts the block of the order''s device');
select is(pg_temp.outcome(pg_temp.place((select u from dv where n = 4), pg_temp.req('table'), interval '3 hours')), 'placed', 'the device orders again');
select is((select pg_temp.act(pg_temp.id(pg_temp.place((select u from dv where n = 4), pg_temp.req('table'), interval '4 hours')), 'cancel', 'suspected_prank', interval '5 hours') ->> 'customer_blocked'), 'false',
  'after a lift the marks count afresh: one more prank does not block again');

-- 3. The Mini App's per-login block is unchanged ------------------------------------------------------------------------

create temp table zo as select n, pg_temp.id(pg_temp.place((select zalo_u from fx), pg_temp.req('table'), make_interval(mins => n))) as o from generate_series(1, 3) n;
select is((select string_agg(pg_temp.act(o, 'cancel', 'suspected_prank', interval '20 minutes') ->> 'customer_blocked', ',' order by n) from zo), 'false,false,true',
  'a Mini App customer is blocked by login on the third prank, as before');
select is((select count(*)::integer from app.web_abuse_marks m where m.order_id in (select o from zo)), 0, 'and no web mark is written for it');

-- 4. Forgetting a delivery contact (W22) ---------------------------------------------------------------------------------

create temp table fg as select pg_temp.guest('forget', 'device-forget') as u, pg_temp.guest('other', 'device-other') as other;
create temp table fgo as
select pg_temp.id(pg_temp.place(u, pg_temp.req('delivery', '0912000333'), interval '6 hours')) as closed,
  null::uuid as open, pg_temp.id(pg_temp.place(other, pg_temp.req('delivery', '0912000444'), interval '6 hours')) as others
from fg;
select is((select pg_temp.call(u, format('select app.customer_cancel_order(%L, %L::timestamptz)', closed, (select t0 + interval '6 hours 1 minute' from fx))) ->> 'state' from fg, fgo), 'cancelled',
  'the guest cancels its first delivery (now closed)');
update fgo set open = pg_temp.id(pg_temp.place((select u from fg), pg_temp.req('delivery', '0912000333'), interval '6 hours 2 minutes'));
select is((select pg_temp.call(u, format('select app.customer_forget_my_contact(%L::timestamptz)', (select t0 + interval '6 hours 3 minutes' from fx))) from fg),
  '{"blanked": 1, "waiting": 1}'::jsonb, 'forget my contact: the closed order''s contact at once, the open one waits');
select is((select (d.address is null and d.receiver_phone is null and d.blanked_at is not null) from app.order_deliveries d, fgo where d.order_id = fgo.closed), true,
  'the closed order''s address and phone are gone');
select is((select d.receiver_phone is not null and d.forget_on_close from app.order_deliveries d, fgo where d.order_id = fgo.open), true,
  'the open order keeps its contact for the shipper, marked to be forgotten');
select is((select d.receiver_phone from app.order_deliveries d, fgo where d.order_id = fgo.others), '+84' || '912000444', 'another guest''s contact is untouched');
select is((select pg_temp.outcome(pg_temp.act(open, 'cancel', 'customer_request', interval '7 hours')) from fgo), 'ok', 'the open order closes');
select is((select (d.address is null and d.receiver_phone is null and not d.forget_on_close) from app.order_deliveries d, fgo where d.order_id = fgo.open), true,
  'and its contact is blanked as it closes');
select is(pg_temp.call((select zalo_u from fx), 'select app.customer_forget_my_contact()'), '{"blanked": 0, "waiting": 0}'::jsonb, 'a Mini App customer may ask too');
select is(pg_temp.call(null, 'select app.customer_forget_my_contact()') ->> 'error', '42501', 'without a session nobody can');

-- 4b. Forgetting does not dodge the phone mark (W21 x W22): three guests on three devices each order a delivery to one
-- phone, ask to forget their contact while the order is open, and the counter cancels each as a suspected prank

create temp table fp as select n, pg_temp.guest('forget-prank-' || n, 'device-forget-prank-' || n) as u from generate_series(1, 4) n;
create temp table fpo as select n, pg_temp.id(pg_temp.place(u, pg_temp.req('delivery', '0912000555'), interval '8 hours')) as o from fp where n <= 3;
select is((select string_agg(pg_temp.call(u, format('select app.customer_forget_my_contact(%L::timestamptz)', (select t0 + interval '8 hours 1 minute' from fx))) ->> 'waiting', ',' order by n)
    from fp where n <= 3), '1,1,1', 'each guest asks to forget the contact of its open delivery');
select is((select string_agg(pg_temp.act(o, 'cancel', 'suspected_prank', interval '8 hours 2 minutes') ->> 'customer_blocked', ',' order by n) from fpo), 'false,false,true',
  'the counter cancels each as a suspected prank: the third blocks');
select is((select count(*)::integer from app.web_abuse_marks m where m.kind = 'phone' and m.order_id in (select o from fpo)), 3,
  'each cancellation marks the phone although its contact was to be forgotten');
select is((select count(*)::integer from app.order_deliveries d where d.order_id in (select o from fpo)
    and d.receiver_phone is null and d.address is null and d.blanked_at is not null and not d.forget_on_close), 3,
  'and the contacts are blanked once the phone is marked');
select is(pg_temp.outcome(pg_temp.place((select u from fp where n = 4), pg_temp.req('delivery', '0912000555'), interval '9 hours')), 'blocked',
  'a fresh guest on a fresh device ordering to that phone is refused');

-- 5. The web link of a table card --------------------------------------------------------------------------------------

create temp table qr as select pg_temp.call((select owner_u from fx), format('select app.table_qr_links(%L)', (select store_a1 from fx))) as q;
select is((select q -> 'tables' -> 0 ->> 'web_link' from qr), (select 'https://order.brand-a.test/#/s/wa-1?t=' || app.table_qr_token(tenant_a, t5, 1) from fx),
  'table_qr_links answers the web link: the brand''s table origin, the store and the token in the fragment');
select is((select (q ->> 'target') || ' ' || coalesce(q ->> 'web_missing', 'none') from qr), 'zalo none', 'with the store''s target (zalo by default) and nothing missing');
select is((select (q -> 'tables' -> 0 ->> 'link') like 'https://zalo.me/%' or (q -> 'tables' -> 0 ->> 'link') is null from qr), true, 'the Mini App link is unchanged');
select is((select pg_temp.call((select owner_u from fx), format('select app.table_qr_links(%L)', (select store_c1 from fx))) ->> 'web_missing'), 'web_origin',
  'a brand without a web origin answers what is missing');
select is((select pg_temp.call((select owner_u from fx), format('select app.table_qr_links(%L)', (select store_c1 from fx))) -> 'tables' -> 0 ->> 'web_link'), null, 'and no web link');

-- 6. Expiry and purge (W9) ----------------------------------------------------------------------------------------------

create temp table ex as select pg_temp.guest('stale', 'device-stale', interval '-25 hours') as stale, pg_temp.guest('fresh', 'device-fresh', interval '-23 hours') as fresh;
insert into auth.sessions (id, user_id, created_at, updated_at) select gen_random_uuid(), stale, now(), now() from ex union all select gen_random_uuid(), fresh, now(), now() from ex;
select is(app.web_guests_expire((select t0 from fx)), (select count(*)::integer from app.customer_logins l where l.channel = 'web'
    and greatest(l.gate_table_at, l.gate_delivery_at) <= (select t0 - interval '24 hours' from fx) and l.user_id in (select stale from ex)), 'the hourly expiry signs out the guest whose gate is 25 hours old');
select is((select count(*)::integer from auth.sessions s where s.user_id = (select stale from ex)), 0, 'its sessions are gone');
select is((select count(*)::integer from auth.sessions s where s.user_id = (select fresh from ex)), 1, 'a guest of 23 hours keeps its session');

create temp table pu as select pg_temp.guest('idle31', 'device-idle31', interval '-31 days') as idle31, pg_temp.guest('idle29', 'device-idle29', interval '-29 days') as idle29;
create temp table puo as select pg_temp.id(pg_temp.place(idle31, pg_temp.req('table'), interval '-31 days' + interval '1 minute')) as o from pu;
update app.customer_logins set gate_table_at = (select t0 - interval '31 days' from fx) where user_id = (select idle31 from pu);
select is((select o is not null from puo), true, 'a guest ordered 31 days ago');
insert into app.web_guest_mints (tenant_id, brand_id, store_id, mode, device_hash, network_hash, new_device, created_login, at)
select tenant_a, brand_a, store_a1, 'table', sha256(convert_to('m-old', 'UTF8')), sha256(convert_to('n-old', 'UTF8')), true, true, t0 - interval '32 days' from fx;
create temp table purged as select app.web_guests_purge((select t0 from fx)) as r;
select is((select (r ->> 'guests')::integer >= 1 from purged), true, 'the daily purge deletes guests idle 30 days');
select is((select count(*)::integer from app.customer_logins l where l.user_id = (select idle31 from pu)) + (select count(*)::integer from auth.users u where u.id = (select idle31 from pu)), 0,
  'W9: its login and its Auth user are gone');
select is((select count(*)::integer from app.customer_logins l where l.user_id = (select idle29 from pu)), 1, 'a guest idle 29 days stays');
select is((select (o.customer_login_id is null) || ' ' || o.channel || ' ' || o.source from public.orders o where o.id = (select o from puo)), 'true web app',
  'W9: its order stays as an anonymous sale with its channel');
select is((select count(*)::integer from app.web_blocks) > 0 and (select count(*)::integer from app.web_abuse_marks) >= 7, true, 'W9: the marks and blocks stay');
select is((select count(*)::integer from app.web_guest_mints m where m.device_hash = sha256(convert_to('m-old', 'UTF8'))), 0, 'minting rows older than 31 days go');

-- 7. The capabilities and the jobs ----------------------------------------------------------------------------------------

select is((public.app_capabilities() -> 'features') ? 'web_ordering', true, 'app_capabilities names web_ordering');
select is((select string_agg(j.jobname || ' ' || j.schedule || ' ' || (j.command ~ 'net\.|http'), ', ' order by j.jobname) from cron.job j where j.jobname like 'web-guests-%'),
  'web-guests-expire 7 * * * * false, web-guests-purge 23 3 * * * false', 'two plain SQL jobs: the hourly expiry and the daily purge (no network request)');

select * from finish();
rollback;
