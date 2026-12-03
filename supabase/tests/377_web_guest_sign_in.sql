-- Web ordering, phase 2A (ADR-086, migration web_guest_sign_in): minting a web guest through a gate.
-- Techniques: a decision table of minting (origin known, of the brand, active x mode in the origin's modes x store of
-- the brand x app.ordering_live: native, iPOS with the bill step, iPOS without x ordering on or off x mode in the
-- store's order types x table: token valid, of another store, of another brand, rotated, inactive, locked | delivery:
-- offered and accepting or not x existing guest: verified, other device, other brand, a Mini App login, none x device
-- blocked, lifted, expired) with each outcome (refused with one code, create, created, reused); state transitions of
-- a guest (none -> create -> created with its gate -> reused with the gate renewed); boundary values of every limit
-- (sessions per device an hour: table 10th and 11th, delivery 3rd and 4th; new devices per network: table 120th and
-- 121st, delivery 30th and 31st; the store ceiling 300th and 301st, tightened not refused; the busy network 4 and 5;
-- the project cap at the cap and one under, the 24-hour window's edge, the 50 % alert); equivalence partitions of the
-- arguments (22023 for each malformed one); security cases W1 (no token, a rotated token, an unknown origin: nothing
-- created), W2 (a token of another brand in the same tenant is a miss), W11/W12 (the same answer for every miss, the lock
-- after ten misses per device and the store's alert after fifty, counted under web_table: fifty web misses from two
-- networks never lock a Mini App login's table QR), W17 (a verified guest of another brand or device is
-- never re-used), W19 (forty devices behind one network all get sessions; a block on one device never refuses another),
-- W23 (past the store ceiling a verified guest and a known device still pass).
begin;
select plan(80);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000037701'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000037702'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000037701'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000037702'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000037701'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000037702'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000037703'::uuid as store_a3,
  'ffffffff-ffff-4fff-8fff-000000037704'::uuid as store_a4,
  'ffffffff-ffff-4fff-8fff-000000037705'::uuid as store_a5,
  'ffffffff-ffff-4fff-8fff-000000037706'::uuid as store_c1,
  'ffffffff-ffff-4fff-8fff-000000037709'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000037701'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000037703'::uuid as brand_c,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000037702'::uuid as brand_b,
  '99999999-9999-4999-8999-000000037701'::uuid as app_a,
  '55555555-5555-4555-8555-000000037701'::uuid as origin_a,
  '55555555-5555-4555-8555-000000037702'::uuid as origin_a_table,
  '55555555-5555-4555-8555-000000037703'::uuid as origin_c,
  '55555555-5555-4555-8555-000000037704'::uuid as origin_off,
  '55555555-5555-4555-8555-000000037709'::uuid as origin_b,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037751'::uuid as table_a1,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037752'::uuid as table_a1_off,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037753'::uuid as table_a1_rot,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037754'::uuid as table_c1,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000037759'::uuid as table_b1,
  'eeeeeeee-eeee-4eee-8eee-000000037701'::uuid as zalo_u,
  'eeeeeeee-eeee-4eee-8eee-000000037702'::uuid as member_u,
  'eeeeeeee-eeee-4eee-8eee-000000037703'::uuid as guest_c_u,
  timestamptz '2026-12-01 10:00+07' as t0;

insert into public.tenants (id, slug, name)
select tenant_a, 'web-377-a', 'Web 377 A' from fx union all
select tenant_b, 'web-377-b', 'Web 377 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'web-377-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'web-377-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 'w377-a1', 'wa-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 'w377-a2', 'wa-2', 'Synthetic store A2'),
  (fx.store_a3, fx.tenant_a, fx.account_a, 'w377-a3', 'wa-3', 'Synthetic store A3'),
  (fx.store_a4, fx.tenant_a, fx.account_a, 'w377-a4', 'wa-4', 'Synthetic store A4'),
  (fx.store_a5, fx.tenant_a, fx.account_a, 'w377-a5', 'wa-5', 'Synthetic store A5'),
  (fx.store_c1, fx.tenant_a, fx.account_a, 'w377-c1', 'wc-1', 'Synthetic store C1'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 'w377-b1', 'wb-1', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2, store_a3, store_a4, store_a5] from fx union all
select brand_c, tenant_a, 'brand-3', 'Synthetic brand C', array[store_c1] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-377-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.web_order_origins (id, tenant_id, brand_id, origin, modes, active)
select origin_a, tenant_a, brand_a, 'https://order.brand-a.test', array['table', 'delivery'], true from fx union all
select origin_a_table, tenant_a, brand_a, 'https://table.brand-a.test', array['table'], true from fx union all
select origin_c, tenant_a, brand_c, 'https://order.brand-c.test', array['table'], true from fx union all
select origin_off, tenant_a, brand_a, 'https://old.brand-a.test', array['table', 'delivery'], false from fx union all
select origin_b, tenant_b, brand_b, 'https://order.brand-b.test', array['table'], true from fx;
-- A1 native, table and delivery; A2 iPOS with the bill step, delivery; A3 iPOS without the step; A4 native, ordering
-- off; A5 native, delivery, paused; C1 brand C's native table store; B1 another tenant's
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, till_bill, ordering_enabled, order_types, payment_methods, staff_presence_required, paused_until)
select store_a1, tenant_a, 'native', 'off', true, array['table', 'delivery'], array['counter'], false, null::timestamptz from fx union all
select store_a2, tenant_a, 'ipos', 'required', true, array['delivery'], array['counter'], false, null from fx union all
select store_a3, tenant_a, 'ipos', 'off', true, array['table', 'delivery'], array['counter'], false, null from fx union all
select store_a4, tenant_a, 'native', 'off', false, array['table', 'delivery'], array['counter'], false, null from fx union all
select store_a5, tenant_a, 'native', 'off', true, array['table', 'delivery'], array['counter'], false, timestamptz '2027-01-01 00:00+07' from fx union all
select store_c1, tenant_a, 'native', 'off', true, array['table'], array['counter'], false, null from fx union all
select store_b1, tenant_b, 'native', 'off', true, array['table'], array['counter'], false, null from fx;
insert into public.delivery_zones (tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes, active, sort_order)
select tenant_a, s, 'Khu 1', array['Phường Một'], 10000, null, 0, 30, true, 10 from fx, unnest(array[store_a1, store_a2, store_a3, store_a4, store_a5]) s;
insert into public.store_tables (id, tenant_id, store_id, label, area, sort_order, active)
select table_a1, tenant_a, store_a1, 'Bàn 5', 'Trong nhà', 10, true from fx union all
select table_a1_off, tenant_a, store_a1, 'Bàn 6', null, 20, false from fx union all
select table_a1_rot, tenant_a, store_a1, 'Bàn 7', null, 30, true from fx union all
select table_c1, tenant_a, store_c1, 'Bàn 1', null, 10, true from fx union all
select table_b1, tenant_b, store_b1, 'Bàn 1', null, 10, true from fx;
create temp table tok as
select t.id, app.table_qr_token(t.tenant_id, t.id, t.qr_version) as token from public.store_tables t
where t.tenant_id in (select tenant_a from fx union all select tenant_b from fx);
-- table A1-7's card is rotated: its printed token (version 1) no longer opens it
update public.store_tables set qr_version = 2 where id = (select table_a1_rot from fx);

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'web-377-' || right(u.id::text, 4) || '@guest.invalid', u.meta
from fx cross join lateral (values
  (fx.zalo_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)),
  (fx.member_u, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null)),
  (fx.guest_c_u, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_c, 'customer_id', null))
) as u (id, meta);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, member_u, 'staff'::public.tenant_role, array[store_a1] from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-377-1', zalo_u from fx;
insert into app.customer_logins (tenant_id, channel, web_origin_id, user_id, device_key_hash)
select tenant_a, 'web', origin_c, guest_c_u, sha256(convert_to('dev-c', 'UTF8')) from fx;

-- Helpers. hx(label): a 64-hex key of a label (a device or a network). mint(...): one call as the minting function at
-- t0 + p_hours. full(...): the function's two calls with the Auth user it creates in between.
create function pg_temp.hx(p_label text) returns text language sql immutable as $$ select encode(sha256(convert_to(p_label, 'UTF8')), 'hex') $$;
create function pg_temp.tok(p_table uuid) returns text language sql stable as $$ select token from tok where id = p_table $$;
create function pg_temp.mint(p_mode text, p_store text, p_token text, p_device text, p_network text, p_hours numeric default 0,
  p_verified uuid default null, p_new uuid default null, p_origin text default 'https://order.brand-a.test', p_brand uuid default null)
returns jsonb language plpgsql as $$
begin
  return app.web_guest_sign_in(coalesce(p_brand, (select brand_a from fx)), p_origin, p_mode, p_store, p_token,
    pg_temp.hx(p_device), pg_temp.hx(p_network), p_verified, p_new, (select t0 from fx) + make_interval(secs => p_hours * 3600));
exception when others then
  return jsonb_build_object('error', sqlstate);
end;
$$;
create function pg_temp.outcome(p jsonb) returns text language sql immutable as $$ select coalesce(p ->> 'refusal', p ->> 'state', p ->> 'error') $$;
create function pg_temp.full(p_mode text, p_store text, p_token text, p_device text, p_network text, p_hours numeric default 0, p_verified uuid default null)
returns jsonb language plpgsql as $$
declare
  v_first jsonb := pg_temp.mint(p_mode, p_store, p_token, p_device, p_network, p_hours, p_verified);
  v_user uuid := gen_random_uuid();
begin
  if v_first ->> 'state' is distinct from 'create' then
    return v_first;
  end if;
  insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
  values (v_user, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'guest-' || v_user || '@guest.invalid', v_first -> 'app_metadata');
  return pg_temp.mint(p_mode, p_store, p_token, p_device, p_network, p_hours, p_verified, v_user);
end;
$$;
-- n earlier sessions of a device (or new devices of a network) at a store, written as the minting log would
create function pg_temp.seed(p_n integer, p_store uuid, p_mode text, p_device text, p_network text, p_hours numeric, p_new_device boolean, p_created boolean default false)
returns void language sql as $$
  insert into app.web_guest_mints (tenant_id, brand_id, store_id, mode, device_hash, network_hash, new_device, created_login, at)
  select (select tenant_a from fx), (select brand_a from fx), p_store, p_mode,
    sha256(convert_to(case when p_device is null then 'seed-' || p_network || '-' || g else p_device end, 'UTF8')),
    sha256(convert_to(p_network, 'UTF8')), p_new_device, p_created,
    (select t0 from fx) + make_interval(secs => p_hours * 3600) - make_interval(secs => g)
  from generate_series(1, p_n) g;
$$;
create function pg_temp.users() returns integer language sql stable as $$ select count(*)::integer from auth.users $$;
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;

create temp table u0 as select pg_temp.users() as n;

-- 1. The decision table of the gate ------------------------------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'd-1', 'n-1', 0, null, null, 'https://unknown.example.test')), 'mode_not_offered', 'an unknown origin mints nothing');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'd-1', 'n-1', 0, null, null, 'https://order.brand-c.test')), 'mode_not_offered', 'another brand''s origin mints nothing for this brand');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'd-1', 'n-1', 0, null, null, 'https://old.brand-a.test')), 'mode_not_offered', 'a switched-off origin mints nothing');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'd-1', 'n-1', 0, null, null, 'https://table.brand-a.test')), 'mode_not_offered', 'a table-only origin takes no delivery');
select is(pg_temp.outcome(pg_temp.mint('table', 'wc-1', pg_temp.tok((select table_c1 from fx)), 'd-1', 'n-1')), 'store_unknown', 'a store of another brand of the tenant is unknown here');
select is(pg_temp.outcome(pg_temp.mint('table', 'wb-1', pg_temp.tok((select table_b1 from fx)), 'd-1', 'n-1')), 'store_unknown', 'a store of another tenant is unknown here');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-3', null, 'd-1', 'n-1')), 'mode_not_offered', 'an iPOS store without the bill step takes no web order');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-4', null, 'd-1', 'n-1')), 'mode_not_offered', 'a store with ordering off takes none');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-2', 'AAAAAAAAAAAAAAAAAAAAAA', 'd-1', 'n-1')), 'mode_not_offered', 'a mode the store does not take (table at A2) is refused');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-5', null, 'd-1', 'n-1')), 'not_accepting', 'a delivery gate is shut while the store does not take orders (paused)');
select is((pg_temp.mint('delivery', 'wa-5', null, 'd-1', 'n-1') -> 'ordering' ->> 'reason'), 'paused', 'and says why');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'd-1', 'n-1')), 'create', 'a delivery at a native store that delivers passes the gate');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-2', null, 'd-1', 'n-1')), 'create', 'a delivery at an iPOS store with the bill step passes too (ordering_live)');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'd-1', 'n-1')), 'create', 'a valid table token passes the table gate');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_b1 from fx)), 'd-2', 'n-2')), 'table_unknown', 'another tenant''s token at this store is a miss');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_c1 from fx)), 'd-2', 'n-2')), 'table_unknown', 'W2: another brand''s token at this brand''s store is a miss');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1_rot from fx)), 'd-2', 'n-2')), 'table_unknown', 'W1: a rotated card is a miss');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1_off from fx)), 'd-2', 'n-2')), 'table_unknown', 'an inactive table is a miss');
select is(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1_off from fx)), 'd-2', 'n-2'), '{"state": "refused", "refusal": "table_unknown"}'::jsonb,
  'W11: a miss answers one shape, naming nothing');

-- 2. Malformed arguments ---------------------------------------------------------------------------------------------

select is(pg_temp.err(format('select app.web_guest_sign_in(%L, %L, %L, %L, null, %L, %L, null, null)', (select brand_a from fx), 'https://order.brand-a.test', 'delivery', 'wa-1', upper(pg_temp.hx('d')), pg_temp.hx('n'))), '22023', 'a device key in upper-case hex is refused');
select is(pg_temp.err(format('select app.web_guest_sign_in(%L, %L, %L, %L, null, %L, %L, null, null)', (select brand_a from fx), 'https://order.brand-a.test', 'delivery', 'wa-1', pg_temp.hx('d'), left(pg_temp.hx('n'), 63))), '22023', 'a network key of 63 hex digits is refused');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', 'AAAAAAAAAAAAAAAAAAAAAA', 'd-1', 'n-1')), '22023', 'a token with the delivery mode is refused');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', null, 'd-1', 'n-1')), '22023', 'the table mode without a token is refused');
select is(pg_temp.outcome(pg_temp.mint('pickup', 'wa-1', null, 'd-1', 'n-1')), '22023', 'an unknown mode is refused');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', 'not a token!', 'd-1', 'n-1')), '22023', 'a token of another shape is refused');

-- 3. Creating a guest and its gate -------------------------------------------------------------------------------------

select is(pg_temp.users(), (select n from u0), 'W1: the refusals above created no Auth user (the function creates one only after create)');
create temp table g1 as select pg_temp.full('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-g1', 'net-g1', 1) as r;
select is((select r ->> 'state' from g1), 'created', 'the second call, with the Auth user the function created, creates the guest');
select is((select r -> 'table' from g1), '{"area": "Trong nhà", "label": "Bàn 5"}'::jsonb, 'and names the table');
select is((select (r ->> 'gate_expires_at')::timestamptz from g1), (select t0 + interval '13 hours' from fx), 'the gate lasts 12 hours');
select is((select l.channel || ' ' || (l.zalo_app_id is null) || ' ' || (l.web_origin_id = (select origin_a from fx)) || ' ' || (l.device_key_hash = sha256(convert_to('dev-g1', 'UTF8')))
             || ' ' || (l.gate_table_at = (select t0 + interval '1 hour' from fx)) || ' ' || (l.gate_table_id = (select table_a1 from fx)) || ' ' || (l.gate_delivery_at is null)
           from app.customer_logins l where l.user_id = (select (r ->> 'user_id')::uuid from g1)),
  'web true true true true true true', 'the login: channel web, no Zalo App, its origin, its device''s hash, the table gate at this table');
select is((select u.raw_app_meta_data from auth.users u where u.id = (select (r ->> 'user_id')::uuid from g1)),
  (select jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', tenant_a, 'brand_id', brand_a, 'customer_id', null) from fx),
  'the Auth user carries kind customer, channel web, its tenant and brand, and no customer');
select is((select count(*)::integer from app.web_guest_mints m where m.device_hash = sha256(convert_to('dev-g1', 'UTF8')) and m.created_login and m.new_device), 1,
  'the minting log keeps one row: a new device, a new login');

create temp table nu as select gen_random_uuid() as u;
insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'guest-' || u || '@guest.invalid', '{"kind": "customer"}'::jsonb from nu;
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-x', 'net-x', 1, null, (select u from nu))), '22023', 'a new user without channel web is refused');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-x', 'net-x', 1, null, (select (r ->> 'user_id')::uuid from g1))), '22023', 'a user that already has a login is refused');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-x', 'net-x', 1, null, (select member_u from fx))), '22023', 'a tenant member is never made a guest');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-x', 'net-x', 1, null, (select guest_c_u from fx))), '22023', 'a user of another brand is refused');

-- 4. Re-use of a verified guest (W17) -----------------------------------------------------------------------------------

create temp table g1r as select pg_temp.mint('delivery', 'wa-1', null, 'dev-g1', 'net-other', 3, (select (r ->> 'user_id')::uuid from g1)) as r;
select is((select r ->> 'state' from g1r), 'reused', 'a verified guest of the brand on the same device is re-used, from another network too');
select is((select (r ->> 'user_id') from g1r), (select r ->> 'user_id' from g1), 'the same login');
select is((select (l.gate_delivery_at = (select t0 + interval '3 hours' from fx)) and (l.gate_table_at = (select t0 + interval '1 hour' from fx))
           from app.customer_logins l where l.user_id = (select (r ->> 'user_id')::uuid from g1)), true, 'the delivery gate is recorded and the table gate kept');
select is((select count(*)::integer from app.web_guest_mints m where m.device_hash = sha256(convert_to('dev-g1', 'UTF8'))), 2, 'the re-use is counted as a session (not a silent re-mint)');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-other', 'net-g1', 3, (select (r ->> 'user_id')::uuid from g1))), 'create', 'the same guest from another device is not re-used: a new guest');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-c', 'net-g1', 3, (select guest_c_u from fx))), 'create', 'a guest of another brand is not re-used here');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-z', 'net-g1', 3, (select zalo_u from fx))), 'create', 'a Mini App login is never re-used as a web guest');
update app.web_order_origins set active = false where id = (select origin_a from fx);
update app.web_order_origins set active = true, origin = 'https://order2.brand-a.test' where id = (select origin_off from fx);
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-g1', 'net-g1', 3.5, (select (r ->> 'user_id')::uuid from g1), null, 'https://order2.brand-a.test')), 'create',
  'a guest of a switched-off origin is not re-used, even by the brand''s other origin');
update app.web_order_origins set active = true where id = (select origin_a from fx);
update app.web_order_origins set active = false where id = (select origin_off from fx);

-- 5. The miss counters and their locks (W12) ---------------------------------------------------------------------------

select is((select string_agg(pg_temp.outcome(pg_temp.mint('table', 'wa-1', 'AAAAAAAAAAAAAAAAAAAAA' || g, 'dev-guess', 'net-guess', 5)), ',' order by g) from generate_series(0, 9) g),
  'table_unknown,table_unknown,table_unknown,table_unknown,table_unknown,table_unknown,table_unknown,table_unknown,table_unknown,table_unknown', 'ten misses from one device');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-guess', 'net-guess', 5)), 'rate_limited', 'lock that device, even with a valid token');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-honest', 'net-guess', 5)), 'create', 'a colleague''s device on the same network still passes');
select is((select string_agg(distinct pg_temp.outcome(pg_temp.mint('table', 'wa-1', 'BBBBBBBBBBBBBBBBBBBB' || lpad(g::text, 2, '0'), 'dev-scan-' || g, 'net-scan', 5.1)), ',') from generate_series(0, 39) g),
  'table_unknown', 'forty misses from forty devices on one network');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', 'CCCCCCCCCCCCCCCCCCCCCC', 'dev-scan-x', 'net-scan', 5.1)), 'rate_limited', 'lock that network''s token guesses (web_order_session_table)');
select is((select count(*)::integer from public.alert_events e where e.tenant_id = (select tenant_a from fx) and e.rule_key = 'code_guessing_lockout'
           and e.dedupe_key like 'code_guessing_lockout:web_table:store:%'), 1, 'fifty misses at the store raise the owner''s alert once (web_table)');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-late', 'net-late', 5.1)), 'rate_limited',
  'the fifty web misses from two networks lock the store''s web table entry, even for a fresh device with a valid token');
-- a Mini App customer at the same store, at the same instant
create function pg_temp.mini_app(p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', (select zalo_u from fx), 'role', 'authenticated',
    'app_metadata', (select u.raw_app_meta_data from auth.users u where u.id = (select zalo_u from fx)))::text, true);
  begin
    execute p_sql into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
select is(pg_temp.mini_app(format('select app.customer_table(''wa-1'', %L, %L::timestamptz)', pg_temp.tok((select table_a1 from fx)), (select t0 + interval '5.1 hours' from fx))) ->> 'state', 'ok',
  'but a Mini App login''s valid customer_table call still answers ok: web misses never lock the Mini App''s table QR');
select is((select count(*)::integer from app.code_attempts a where a.endpoint = 'customer_table'), 0, 'no web miss is counted under customer_table');

-- 6. The per-device and per-network limits ------------------------------------------------------------------------------

select pg_temp.seed(9, (select store_a1 from fx), 'table', 'dev-lim-t', 'net-lim-t', 30, false);
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-lim-t', 'net-lim-t', 30)), 'create', 'a device''s 10th table session in an hour passes');
select pg_temp.seed(1, (select store_a1 from fx), 'table', 'dev-lim-t', 'net-lim-t', 30, false);
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-lim-t', 'net-lim-t', 30)), 'rate_limited', 'its 11th is refused');
select is((pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-lim-t', 'net-lim-t', 30) ->> 'retry_at')::timestamptz,
  (select t0 + interval '30 hours' - interval '9 seconds' + interval '1 hour' from fx), 'with the time its oldest session leaves the hour');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-lim-t', 'net-lim-t', 31.01)), 'create', 'an hour later it passes again');
select pg_temp.seed(2, (select store_a1 from fx), 'delivery', 'dev-lim-d', 'net-lim-d', 30, false);
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-lim-d', 'net-lim-d', 30)), 'create', 'a device''s 3rd delivery session in an hour passes');
select pg_temp.seed(1, (select store_a1 from fx), 'delivery', 'dev-lim-d', 'net-lim-d', 30, false);
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-lim-d', 'net-lim-d', 30)), 'rate_limited', 'its 4th is refused');
select pg_temp.seed(119, (select store_a1 from fx), 'table', null, 'net-wifi', 40, true);
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-new-120', 'net-wifi', 40)), 'create', 'the 120th new device of a network in an hour passes (table)');
select pg_temp.seed(1, (select store_a1 from fx), 'table', 'seed-extra', 'net-wifi', 40, true);
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-new-121', 'net-wifi', 40)), 'rate_limited', 'the 121st is refused');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-g1', 'net-wifi', 40)), 'create', 'a device seen before passes the network ceiling');
select pg_temp.seed(29, (select store_a1 from fx), 'delivery', null, 'net-4g', 40, true);
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-new-30', 'net-4g', 40)), 'create', 'the 30th new device of a network in an hour passes (delivery)');
select pg_temp.seed(1, (select store_a1 from fx), 'delivery', 'seed-extra-d', 'net-4g', 40, true);
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-new-31', 'net-4g', 40)), 'rate_limited', 'the 31st is refused');
select is((select string_agg(distinct pg_temp.outcome(pg_temp.full('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-shop-' || g, 'net-shop', 45)), ',') from generate_series(1, 40) g),
  'created', 'W19: forty devices behind one Wi-Fi all get sessions');

-- 7. The soft store ceiling (W23) ---------------------------------------------------------------------------------------

select pg_temp.seed(299, (select store_a1 from fx), 'table', null, 'net-flood', 50, false);
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-c-299', 'net-busy', 50)), 'create', 'under the store ceiling (299 sessions) a new device from a busy network passes');
select is((select count(*)::integer from public.alert_events e where e.dedupe_key like 'code_guessing_lockout:web_order_session_table:store:%'), 0, 'and no alert is raised');
select pg_temp.seed(1, (select store_a1 from fx), 'table', 'seed-300', 'net-flood', 50, false);
select pg_temp.seed(5, (select store_a1 from fx), 'table', null, 'net-busy5', 50, false);
select pg_temp.seed(4, (select store_a1 from fx), 'table', null, 'net-busy4', 50, false);
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-c-busy', 'net-busy5', 50)), 'busy_try_later', 'past the ceiling a new device from a network with 5 sessions this hour waits');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-c-four', 'net-busy4', 50)), 'create', 'from a network with 4 it passes: ordering is tightened, not shut');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-g1', 'net-busy5', 50)), 'create', 'a device seen before passes');
select is(pg_temp.outcome(pg_temp.mint('table', 'wa-1', pg_temp.tok((select table_a1 from fx)), 'dev-g1', 'net-busy5', 50, (select (r ->> 'user_id')::uuid from g1))), 'reused', 'a verified guest passes');
select is((select count(*)::integer from public.alert_events e where e.dedupe_key like 'code_guessing_lockout:web_order_session_table:store:%'), 1,
  'the owner is alerted once in the hour, however many guests the tightened state turns away');

-- 8. The project's daily cap and blocks ---------------------------------------------------------------------------------

update app.web_order_limits set web_guest_daily_cap = 10;
select pg_temp.seed(4, (select store_a1 from fx), 'delivery', null, 'net-cap', 80, true, true);
select is(pg_temp.outcome(pg_temp.full('delivery', 'wa-1', null, 'dev-cap-5', 'net-cap-5', 80)), 'created', 'the 5th new guest of the day is created');
select is((select count(*)::integer from public.alert_events e where e.dedupe_key = 'code_guessing_lockout:web_order_new_device:project:50'), 1, 'and alerts the owner at half the cap');
select pg_temp.seed(5, (select store_a1 from fx), 'delivery', null, 'net-cap2', 80, true, true);
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-cap-11', 'net-cap-11', 80)), 'over_capacity', 'at the cap a new guest is refused');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-g1', 'net-cap-11', 80, (select (r ->> 'user_id')::uuid from g1))), 'reused', 'a verified guest still passes');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-cap-11', 'net-cap-11', 104)), 'create', 'the sessions created 24 hours before no longer count');

insert into app.web_blocks (tenant_id, kind, key_hash, blocked_until, created_at)
select tenant_a, 'device', sha256(convert_to('dev-blocked', 'UTF8')), t0 + interval '200 hours', t0 from fx;
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-blocked', 'net-b', 120)), 'blocked', 'a blocked device gets no session');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-neighbour', 'net-b', 120)), 'create', 'W19: its neighbour on the same network does');
select is(pg_temp.outcome(pg_temp.mint('delivery', 'wa-1', null, 'dev-blocked', 'net-b', 201)), 'create', 'the block ends at its time');

select * from finish();
rollback;
