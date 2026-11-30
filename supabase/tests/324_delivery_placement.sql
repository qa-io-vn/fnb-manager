-- Placing a delivery order (ADR-078, migrations delivery_zones and delivery_orders): the customer app's request priced
-- and checked in SQL, the fee computed by the database, the contact kept apart.
-- Techniques: a decision table of the placement (order type x the store's delivery on or off x the zone active,
-- inactive, of another store or of another tenant x the store open or closed x the privacy notice published, missing
-- or outdated); boundary values of the address (200, 201), the note (100, 101), the receiver's name (60, 61), the fee
-- at free_from - 1 and at free_from, the subtotal at min_order - 1 and at min_order, and a zone of fee 0 and minimum 0;
-- equivalence partitions of the phone (0xxxxxxxxx, +84, 84, 0084, spaces and dots, a landline, letters, 9 and 11
-- digits, a 01 prefix); error guessing of a client-trusted fee or price (an unknown key, a lower expected_total), a
-- pick-up time, a table token and an online payment on a delivery; the shape (22023); idempotency (the same request
-- replayed, the same id with another address); the rate limit still applying to delivery; the voucher's discount
-- and the fee together; the cart check; and the order and its contact as written.
begin;
select plan(85);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000032401'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000032402'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000032401'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000032402'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000032401'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000032402'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000032403'::uuid as store_a3,
  'ffffffff-ffff-4fff-8fff-000000032409'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032401'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032402'::uuid as brand_b,
  '99999999-9999-4999-8999-000000032401'::uuid as app_a,
  '99999999-9999-4999-8999-000000032402'::uuid as app_b,
  'eeeeeeee-eeee-4eee-8eee-000000032401'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000032402'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000032419'::uuid as custb_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032451'),
  ('item_all', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032401'), ('s30', 'bbbbbbbb-bbbb-4bbb-8bbb-000000032411'),
  ('item_nodel', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032402'), ('s20', 'bbbbbbbb-bbbb-4bbb-8bbb-000000032412'),
  ('item_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032403'), ('sb', 'bbbbbbbb-bbbb-4bbb-8bbb-000000032413'),
  ('z_main', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032461'), ('z_free_at', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032462'),
  ('z_free_above', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032463'), ('z_min_at', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032464'),
  ('z_min_above', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032465'), ('z_zero', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032466'),
  ('z_off', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032467'), ('z_a2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032468'),
  ('z_a3', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032470'), ('z_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032469');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

-- forty customers of tenant A, so the per-customer limits (3 open orders, 20 calls in 15 minutes) never mix tests
create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000000325' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 40) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'delivery-324-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all
  select staff_u, null from fx union all
  select custb_u, tenant_b from fx union all
  select c.u, fx.tenant_a from custs c, fx
) u;
insert into public.tenants (id, slug, name)
select tenant_a, 'delivery-324-a', 'Delivery 324 A' from fx union all
select tenant_b, 'delivery-324-b', 'Delivery 324 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'delivery-324-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'delivery-324-b', 'Synthetic account B' from fx;
-- every store opens 07:00-22:00 every day
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 't324-a1', 'dl-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 't324-a2', 'dl-2', 'Synthetic store A2'),
  (fx.store_a3, fx.tenant_a, fx.account_a, 't324-a3', 'dl-3', 'Synthetic store A3'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 't324-b1', 'dl-9', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, staff_u, 'staff'::public.tenant_role, array[store_a1] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2, store_a3] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-324-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-324-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select fx.tenant_a, fx.app_a, 'syn-zalo-324-' || c.n, c.u from fx, custs c union all
select tenant_b, app_b, 'syn-zalo-324-b', custb_u from fx;
-- A1 delivers; A2 is native without delivery; A3 delivers but closes for a holiday; B1 (another tenant) delivers
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
select store_a1, tenant_a, 'native', true, array['table', 'takeaway', 'delivery'], array['counter', 'vietqr'], false, 100 from fx union all
select store_a2, tenant_a, 'native', true, array['table', 'takeaway'], array['counter', 'vietqr'], false, 100 from fx union all
select store_a3, tenant_a, 'native', true, array['takeaway', 'delivery'], array['counter', 'vietqr'], false, 100 from fx union all
select store_b1, tenant_b, 'native', true, array['takeaway', 'delivery'], array['counter', 'vietqr'], false, 100 from fx;
insert into public.ordering_closures (tenant_id, store_id, starts_on, ends_on, reason)
select tenant_a, store_a3, date '2026-12-01', date '2026-12-02', 'Nghỉ lễ' from fx;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
select 'aaaaaaaa-aaaa-4aaa-8aaa-000000032452', tenant_b, brand_b, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select pg_temp.id('item_all'), tenant_a, brand_a, pg_temp.id('cat'), 'Cà phê sữa', true, array['table', 'takeaway', 'delivery'] from fx union all
select pg_temp.id('item_nodel'), tenant_a, brand_a, pg_temp.id('cat'), 'Bánh mì', false, array['table', 'takeaway'] from fx union all
select pg_temp.id('item_b'), tenant_b, brand_b, 'aaaaaaaa-aaaa-4aaa-8aaa-000000032452', 'Trà', true, array['takeaway', 'delivery'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id('s30'), tenant_a, brand_a, pg_temp.id('item_all'), null, 30000, 10, true from fx union all
select pg_temp.id('s20'), tenant_a, brand_a, pg_temp.id('item_nodel'), null, 20000, 10, true from fx union all
select pg_temp.id('sb'), tenant_b, brand_b, pg_temp.id('item_b'), null, 30000, 10, true from fx;
insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes, active, sort_order)
select pg_temp.id('z_main'), tenant_a, store_a1, 'Khu chính', array['Phường Một', 'Đường Số Hai'], 15000, 200000, 50000, 30, true, 10 from fx union all
select pg_temp.id('z_free_at'), tenant_a, store_a1, 'Miễn phí từ 60', array['Khu Một'], 15000, 60000, 0, 30, true, 20 from fx union all
select pg_temp.id('z_free_above'), tenant_a, store_a1, 'Miễn phí từ 60 và 1', array['Khu Hai'], 15000, 60001, 0, 30, true, 30 from fx union all
select pg_temp.id('z_min_at'), tenant_a, store_a1, 'Tối thiểu 60', array['Khu Ba'], 10000, null, 60000, 30, true, 40 from fx union all
select pg_temp.id('z_min_above'), tenant_a, store_a1, 'Tối thiểu 60 và 1', array['Khu Bốn'], 10000, null, 60001, 30, true, 50 from fx union all
select pg_temp.id('z_zero'), tenant_a, store_a1, 'Cả khu', array['Khu dân cư'], 0, null, 0, 20, true, 60 from fx union all
select pg_temp.id('z_off'), tenant_a, store_a1, 'Đã tắt', array['Khu Năm'], 15000, null, 0, 30, false, 70 from fx union all
select pg_temp.id('z_a2'), tenant_a, store_a2, 'Khu A2', array['Khu Sáu'], 15000, null, 0, 30, true, 10 from fx union all
select pg_temp.id('z_a3'), tenant_a, store_a3, 'Khu A3', array['Khu Bảy'], 15000, null, 0, 30, true, 10 from fx union all
select pg_temp.id('z_b'), tenant_b, store_b1, 'Khu B', array['Khu Tám'], 15000, null, 0, 30, true, 10 from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
select tenant_a, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-324-2', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07' from fx union all
select tenant_a, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-324-1', 'Chính sách bảo mật cũ', 'Văn bản giữ chỗ.', 'draft'::public.legal_document_status, null from fx;
insert into public.coupons (id, tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, valid_days, status)
select 'aaaaaaaa-aaaa-4aaa-8aaa-000000032481', tenant_a, brand_a, 'amt10-324', 'Giảm 10.000đ', 'amount_off', 10000, 20000, 30, 'active' from fx;

-- Helpers: instants in the store's zone (+07); every call answers JSON or {"error": SQLSTATE}.
create function pg_temp.at(p_text text) returns timestamptz language sql immutable as $$ select (p_text || '+07')::timestamptz $$;
create function pg_temp.claims(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce((select jsonb_build_object('kind', 'customer', 'tenant_id', l.tenant_id) from app.customer_logins l where l.user_id = p_user), '{}'::jsonb))::text, true);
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
-- a delivery request of qty units of the 30,000 item to a zone of A1, with the published notice; p_delivery and
-- p_extra replace keys of the delivery and of the request
create function pg_temp.req(p_qty integer, p_total integer, p_delivery jsonb default '{}'::jsonb, p_extra jsonb default '{}'::jsonb)
returns jsonb language sql volatile as $$
  select jsonb_build_object('request_id', gen_random_uuid(), 'store', 'dl-1', 'type', 'delivery', 'payment', 'counter',
    'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', p_qty)), 'expected_total', p_total,
    'delivery', jsonb_build_object('zone', pg_temp.id('z_main'), 'address', 'Tòa A, căn 1203, đường Số Hai', 'receiver_name', 'Khách Thử',
      'receiver_phone', '0912345678', 'note', null, 'policy_version', 'pn-324-2') || p_delivery) || p_extra;
$$;
create function pg_temp.place(p_user uuid, p_request jsonb, p_at text default '2026-12-01 10:00') returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform pg_temp.claims(p_user);
  begin
    v := app.customer_place_order(p_request, pg_temp.at(p_at));
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
create function pg_temp.outcome(p_answer jsonb) returns text language sql immutable as $$
  select coalesce(p_answer ->> 'refusal', p_answer ->> 'state', p_answer ->> 'error');
$$;
create function pg_temp.try(p_user uuid, p_request jsonb, p_at text default '2026-12-01 10:00') returns text language sql as $$
  select pg_temp.outcome(pg_temp.place(p_user, p_request, p_at));
$$;

-- 1. The happy path and what is written ----------------------------------------------------------------------------

create temp table placed as select pg_temp.place(pg_temp.c(1), pg_temp.req(2, 75000)) as r;
select is((select r ->> 'state' from placed), 'placed', 'a delivery of 60,000 to the main zone (fee 15,000) for 75,000 is placed');
select is((select (r -> 'order' ->> 'status') || '/' || (r -> 'order' ->> 'payment_status') from placed), 'accepted/unpaid',
  'it is accepted at once, unpaid: the shipper collects the money');
select is((select (r -> 'order' ->> 'subtotal') || '+' || (r -> 'order' ->> 'delivery_fee') || '-' || (r -> 'order' ->> 'discount_amount') || '=' || (r -> 'order' ->> 'total') from placed),
  '60000+15000-0=75000', 'the answer carries the subtotal, the fee and the total the database computed');
select is((select r -> 'order' -> 'delivery' ->> 'zone_name' from placed), 'Khu chính', 'the answer names the zone');
select is((select (r -> 'order' -> 'delivery' ->> 'eta_minutes')::integer from placed), 30, 'and its minutes');
select is((select r -> 'order' -> 'delivery_contact' ->> 'receiver_phone' from placed), '+84' || '912345678', 'the customer reads their own receiver phone in E.164');
select is((select r -> 'order' -> 'delivery_contact' ->> 'address' from placed), 'Tòa A, căn 1203, đường Số Hai', 'and their own address');
select is(
  (select o.order_type || ' ' || o.delivery_zone_name || ' ' || o.delivery_fee::bigint || ' ' || o.total::bigint || ' ' || o.payment_method || ' ' || (o.order_no is not null)
   from public.orders o where o.id = (select (r -> 'order' ->> 'id')::uuid from placed)),
  'delivery Khu chính 15000 75000 counter true', 'the order row holds the type, the zone''s name, the fee, the total, the counter method and its number');
select is(
  (select d.receiver_phone || ' ' || d.receiver_name || ' ' || d.privacy_notice_version || ' ' || (d.blanked_at is null)
   from app.order_deliveries d where d.order_id = (select (r -> 'order' ->> 'id')::uuid from placed)),
  '+84' || '912345678 Khách Thử pn-324-2 true', 'the contact is kept apart with the privacy notice''s version the customer was shown');
select is(
  (select count(*)::integer from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'orders'
     and c.column_name ~ '(address|phone|receiver)'),
  0, 'public.orders has no address, phone or receiver column');
select is((select count(*)::integer from public.order_lines l where l.order_id = (select (r -> 'order' ->> 'id')::uuid from placed)), 1,
  'its line is written with its price snapshot');

-- 2. Idempotency -----------------------------------------------------------------------------------------------------

create temp table req2 as select pg_temp.req(2, 75000) as q;
select is(pg_temp.place(pg_temp.c(2), (select q from req2)) ->> 'replayed', 'false', 'a request is placed once');
select is(pg_temp.place(pg_temp.c(2), (select q from req2)) ->> 'replayed', 'true', 'the same request again answers the same order (replayed)');
select is(pg_temp.try(pg_temp.c(2), (select q || jsonb_build_object('delivery', (q -> 'delivery') || '{"address": "Tòa B"}'::jsonb) from req2)), 'request_conflict',
  'the same request id with another address is request_conflict');
select is((select count(*)::integer from public.orders o join app.customer_logins l on l.id = o.customer_login_id where l.user_id = pg_temp.c(2)), 1,
  'one order for the three calls');

-- 3. The decision table: type x delivery on x zone x open x notice ------------------------------------------------

select is(pg_temp.try(pg_temp.c(3), pg_temp.req(2, 75000, '{}'::jsonb, '{"store": "dl-2"}'::jsonb)), 'ordering_off',
  'a store that does not offer delivery: ordering_off');
select is(pg_temp.try(pg_temp.c(3), pg_temp.req(2, 75000, '{}'::jsonb, '{"store": "dl-3"}'::jsonb)), 'closed_today',
  'a store delivering but closed today: its closure');
select is(pg_temp.try(pg_temp.c(3), pg_temp.req(2, 75000), '2026-12-01 06:59'), 'closed_now', 'before opening: closed_now (no delivery booked for later)');
select is(pg_temp.try(pg_temp.c(4), pg_temp.req(2, 75000), '2026-12-01 22:00'), 'closed_now', 'at closing: closed_now');
select is(pg_temp.try(pg_temp.c(4), pg_temp.req(2, 75000, jsonb_build_object('zone', pg_temp.id('z_off')))), 'zone_not_served',
  'an inactive zone: zone_not_served');
select is(pg_temp.try(pg_temp.c(4), pg_temp.req(2, 75000, jsonb_build_object('zone', pg_temp.id('z_a2')))), 'zone_not_served',
  'a zone of another store of the tenant: zone_not_served');
select is(pg_temp.try(pg_temp.c(4), pg_temp.req(2, 75000, jsonb_build_object('zone', pg_temp.id('z_b')))), 'zone_not_served',
  'a zone of another tenant: zone_not_served');
select is(pg_temp.try(pg_temp.c(5), pg_temp.req(2, 75000, jsonb_build_object('zone', gen_random_uuid()))), 'zone_not_served',
  'an unknown zone: zone_not_served');
select is(pg_temp.try(pg_temp.c(5), pg_temp.req(2, 75000, '{"zone": null}'::jsonb)), 'zone_not_served', 'no zone: zone_not_served');
select is(pg_temp.try(pg_temp.c(5), pg_temp.req(2, 75000, '{"policy_version": "pn-324-1"}'::jsonb)), 'policy_outdated',
  'a privacy notice version that is not the published one: policy_outdated');
select is(pg_temp.try(pg_temp.c(5), pg_temp.req(2, 75000, '{"policy_version": null}'::jsonb)), 'policy_outdated',
  'no privacy notice version: policy_outdated');
select is(pg_temp.try((select custb_u from fx), jsonb_build_object('request_id', gen_random_uuid(), 'store', 'dl-9', 'type', 'delivery', 'payment', 'counter',
    'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('sb'), 'qty', 1)), 'expected_total', 45000,
    'delivery', jsonb_build_object('zone', pg_temp.id('z_b'), 'address', 'Số 1', 'receiver_name', 'Khách', 'receiver_phone', '0912345678', 'policy_version', 'pn-324-2'))),
  'privacy_notice_missing', 'a tenant without a published privacy notice takes no delivery: privacy_notice_missing');
select is(pg_temp.try(pg_temp.c(6), pg_temp.req(2, 75000, '{}'::jsonb, '{"store": "dl-9"}'::jsonb)), '22023',
  'another brand''s store from this app: 22023');
select is(pg_temp.try(pg_temp.c(6), pg_temp.req(2, 75000, '{}'::jsonb, '{"payment": "vietqr"}'::jsonb)), 'payment_not_allowed',
  'a delivery paid online in advance is not offered: payment_not_allowed');
select is(pg_temp.try(pg_temp.c(6), pg_temp.req(2, 75000, '{}'::jsonb, jsonb_build_object('pickup_at', '2026-12-01T05:00:00Z'))), 'pickup_time_invalid',
  'a delivery booked for a time: pickup_time_invalid');
select is(pg_temp.try(pg_temp.c(6), pg_temp.req(2, 75000, '{}'::jsonb, '{"table_token": "AAAAAAAAAAAAAAAAAAAAAA"}'::jsonb)), 'table_not_for_takeaway',
  'a delivery with a table token: table_not_for_takeaway');
select is(pg_temp.try(pg_temp.c(7), pg_temp.req(1, 20000, '{}'::jsonb, jsonb_build_object('lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s20'), 'qty', 3))))),
  'item_unavailable', 'an item not offered for delivery: item_unavailable');
select is(pg_temp.try(pg_temp.c(7), pg_temp.req(2, 60000, '{}'::jsonb, '{"type": "takeaway", "payment": "vietqr", "delivery": null}'::jsonb)), 'awaiting_payment',
  'a takeaway at the same store is still placed (regression)');

-- 4. Boundaries of the contact ---------------------------------------------------------------------------------------

select is(pg_temp.try(pg_temp.c(8), pg_temp.req(2, 75000, jsonb_build_object('address', repeat('a', 200)))), 'placed', 'an address of 200 characters is placed');
select is(pg_temp.try(pg_temp.c(8), pg_temp.req(2, 75000, jsonb_build_object('address', repeat('a', 201)))), 'delivery_address_invalid', 'an address of 201: delivery_address_invalid');
select is(pg_temp.try(pg_temp.c(8), pg_temp.req(2, 75000, jsonb_build_object('address', '   '))), 'delivery_address_invalid', 'an address of spaces: delivery_address_invalid');
select is(pg_temp.try(pg_temp.c(8), pg_temp.req(2, 75000, jsonb_build_object('address', E'Tòa A\nCăn 2'))), 'delivery_address_invalid', 'an address on two lines: delivery_address_invalid');
select is(pg_temp.try(pg_temp.c(8), pg_temp.req(2, 75000, jsonb_build_object('address', E'Tòa ‮ A'))), 'delivery_address_invalid', 'an address with a bidirectional override: delivery_address_invalid');
select is(pg_temp.try(pg_temp.c(9), pg_temp.req(2, 75000, jsonb_build_object('note', repeat('n', 100)))), 'placed', 'a note of 100 characters is placed');
select is(pg_temp.try(pg_temp.c(9), pg_temp.req(2, 75000, jsonb_build_object('note', repeat('n', 101)))), 'delivery_note_invalid', 'a note of 101: delivery_note_invalid');
select is(pg_temp.try(pg_temp.c(9), pg_temp.req(2, 75000, jsonb_build_object('receiver_name', repeat('t', 60)))), 'placed', 'a receiver name of 60 characters is placed');
select is(pg_temp.try(pg_temp.c(10), pg_temp.req(2, 75000, jsonb_build_object('receiver_name', repeat('t', 61)))), 'receiver_name_invalid', 'a receiver name of 61: receiver_name_invalid');
select is(pg_temp.try(pg_temp.c(10), pg_temp.req(2, 75000, '{"receiver_name": null}'::jsonb)), 'receiver_name_invalid', 'no receiver name: receiver_name_invalid');
select is(pg_temp.try(pg_temp.c(10), pg_temp.req(2, 75000, '{"address": null}'::jsonb)), 'delivery_address_invalid', 'no address: delivery_address_invalid');
select is(pg_temp.try(pg_temp.c(10), pg_temp.req(2, 75000, '{"receiver_phone": null}'::jsonb)), 'receiver_phone_invalid', 'no phone: receiver_phone_invalid');
select is(pg_temp.try(pg_temp.c(10), pg_temp.req(2, 75000, jsonb_build_object('address', '<script>alert(1)</script> Tòa A'))), 'placed',
  'markup in an address is kept as text (the apps never render it as HTML)');

-- 5. The phone's partitions ------------------------------------------------------------------------------------------

select is(app.delivery_phone('0912345678'), '+84' || '912345678', '0912345678 reads as +84 912345678');
select is(app.delivery_phone('+84' || '912345678'), '+84' || '912345678', '+84 912345678 stays');
select is(app.delivery_phone('84912345678'), '+84' || '912345678', '84912345678 reads as +84 912345678');
select is(app.delivery_phone('0084 912 345 678'), '+84' || '912345678', '0084 with spaces reads as +84');
select is(app.delivery_phone('091.234.5678'), '+84' || '912345678', 'dots are dropped');
select is(app.delivery_phone('0312345678') || ' ' || app.delivery_phone('0512345678') || ' ' || app.delivery_phone('0712345678') || ' ' || app.delivery_phone('0812345678'),
  '+84' || '312345678 +84' || '512345678 +84' || '712345678 +84' || '812345678', 'the 03, 05, 07, 08 and 09 mobile prefixes are taken');
select is(app.delivery_phone('02431234567'), null, 'a landline (024) is not a receiver phone');
select is(app.delivery_phone('0123456789'), null, 'an old 01 prefix is not a mobile');
select is(app.delivery_phone('091234567'), null, 'nine digits are too few');
select is(app.delivery_phone('09123456789'), null, 'eleven digits are too many');
select is(app.delivery_phone('09abc45678'), null, 'letters are refused');
select is(app.delivery_phone('+14155550123'), null, 'a foreign number is refused');
select is(pg_temp.try(pg_temp.c(11), pg_temp.req(2, 75000, '{"receiver_phone": "024 3123 4567"}'::jsonb)), 'receiver_phone_invalid', 'placement refuses a landline: receiver_phone_invalid');
select is(pg_temp.try(pg_temp.c(11), pg_temp.req(2, 75000, '{"receiver_phone": "0912 345 678"}'::jsonb)), 'placed', 'placement takes a mobile typed with spaces');

-- 6. The fee and the minimum, computed by the database ---------------------------------------------------------------

select is(pg_temp.place(pg_temp.c(12), pg_temp.req(2, 60000, jsonb_build_object('zone', pg_temp.id('z_free_at')))) -> 'order' ->> 'delivery_fee', '0',
  'a subtotal of 60,000 at a zone free from 60,000: fee 0');
select is(pg_temp.place(pg_temp.c(12), pg_temp.req(2, 75000, jsonb_build_object('zone', pg_temp.id('z_free_above')))) -> 'order' ->> 'delivery_fee', '15000',
  'a subtotal of 60,000 at a zone free from 60,001: the fee is charged');
select is(pg_temp.try(pg_temp.c(12), pg_temp.req(2, 70000, jsonb_build_object('zone', pg_temp.id('z_min_at')))), 'placed',
  'a subtotal of 60,000 at a minimum of 60,000 is placed');
select is(pg_temp.place(pg_temp.c(13), pg_temp.req(2, 70000, jsonb_build_object('zone', pg_temp.id('z_min_above')))) - 'replayed' - 'order',
  '{"state": "refused", "refusal": "below_minimum", "subtotal": 60000, "min_order": 60001}'::jsonb,
  'a subtotal of 60,000 at a minimum of 60,001: below_minimum with the minimum and the subtotal');
select is(pg_temp.place(pg_temp.c(13), pg_temp.req(1, 30000, jsonb_build_object('zone', pg_temp.id('z_zero')))) -> 'order' ->> 'total', '30000',
  'a zone of fee 0 and minimum 0 takes one item at its price, no fee');
select is(pg_temp.place(pg_temp.c(13), pg_temp.req(2, 60000)) - 'replayed' - 'order' - 'lines' - 'menu_version',
  '{"state": "refused", "refusal": "price_changed", "total": 75000, "delivery_fee": 15000, "discount_amount": 0}'::jsonb,
  'an expected total without the fee is price_changed with the total and the fee: the client never sets the fee');
select is(pg_temp.try(pg_temp.c(14), pg_temp.req(2, 75000, '{"fee": 0}'::jsonb)), '22023', 'a fee sent in the delivery is malformed (22023)');
select is(pg_temp.try(pg_temp.c(14), pg_temp.req(2, 75000, '{}'::jsonb, '{"delivery_fee": 0}'::jsonb)), '22023', 'a fee sent in the request is malformed (22023)');
select is(pg_temp.try(pg_temp.c(14), pg_temp.req(2, 74999)), 'price_changed', 'a total one đồng under the server''s: price_changed');

-- 7. The shape ------------------------------------------------------------------------------------------------------

select is(pg_temp.try(pg_temp.c(15), pg_temp.req(2, 75000, '{}'::jsonb, '{"delivery": null}'::jsonb)), '22023', 'a delivery without its delivery object: 22023');
select is(pg_temp.try(pg_temp.c(15), pg_temp.req(2, 75000, '{}'::jsonb, '{"type": "takeaway", "payment": "vietqr"}'::jsonb)), '22023',
  'a takeaway with a delivery object: 22023');
select is(pg_temp.try(pg_temp.c(15), pg_temp.req(2, 75000, '{"zone": "not-a-uuid"}'::jsonb)), '22023', 'a zone that is not a UUID: 22023');
select is(pg_temp.try(pg_temp.c(15), pg_temp.req(2, 75000, '{"address": 12}'::jsonb)), '22023', 'an address that is not a string: 22023');
select is(pg_temp.try(pg_temp.c(15), pg_temp.req(2, 75000, jsonb_build_object('address', repeat('x', 1001)))), '22023', 'a value of 1,001 characters is junk: 22023');
select is(pg_temp.try(pg_temp.c(15), pg_temp.req(2, 75000, '{}'::jsonb, '{"type": "bike"}'::jsonb)), '22023', 'an unknown type: 22023');

-- 8. A voucher's discount and the fee together ----------------------------------------------------------------------

select app.offer_voucher_issue(c, l, 'campaign', null, '2026-11-30 06:00+07')
from fx, public.coupons c, app.customer_logins l where c.tenant_id = fx.tenant_a and l.user_id = pg_temp.c(16);
create temp table v_placed as
select pg_temp.place(pg_temp.c(16), pg_temp.req(2, 65000, '{}'::jsonb,
  jsonb_build_object('voucher', (select v.id from public.offer_vouchers v join app.customer_logins l on l.id = v.customer_login_id where l.user_id = pg_temp.c(16))))) as r;
select is((select (r -> 'order' ->> 'subtotal') || '+' || (r -> 'order' ->> 'delivery_fee') || '-' || (r -> 'order' ->> 'discount_amount') || '=' || (r -> 'order' ->> 'total') from v_placed),
  '60000+15000-10000=65000', 'a voucher takes off the lines, never the fee: 60,000 + 15,000 - 10,000 = 65,000');

-- 9. The cart check --------------------------------------------------------------------------------------------------

select is(
  pg_temp.call(pg_temp.c(17), format($q$select app.customer_check_cart(%L::jsonb, %L)$q$,
    jsonb_build_object('store', 'dl-1', 'type', 'delivery', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 2)),
      'delivery', jsonb_build_object('zone', pg_temp.id('z_main'))), pg_temp.at('2026-12-01 10:00'))) -> 'delivery' ->> 'state',
  'ok', 'the cart check with a zone answers ok');
select is(
  (select r ->> 'delivery_fee' || ' ' || (r ->> 'total') from (select pg_temp.call(pg_temp.c(17), format($q$select app.customer_check_cart(%L::jsonb, %L)$q$,
    jsonb_build_object('store', 'dl-1', 'type', 'delivery', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 2)),
      'delivery', jsonb_build_object('zone', pg_temp.id('z_main'))), pg_temp.at('2026-12-01 10:00'))) as r) x),
  '15000 75000', 'with the fee and the total the placement would charge');
select is(
  pg_temp.call(pg_temp.c(17), format($q$select app.customer_check_cart(%L::jsonb, %L)$q$,
    jsonb_build_object('store', 'dl-1', 'type', 'delivery', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 1))),
    pg_temp.at('2026-12-01 10:00'))) -> 'delivery' ->> 'state',
  'no_zone', 'without a zone: no_zone (and no fee)');
select is(
  pg_temp.call(pg_temp.c(17), format($q$select app.customer_check_cart(%L::jsonb, %L)$q$,
    jsonb_build_object('store', 'dl-1', 'type', 'delivery', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 1)),
      'delivery', jsonb_build_object('zone', pg_temp.id('z_main'))), pg_temp.at('2026-12-01 10:00'))) -> 'delivery' ->> 'state',
  'below_minimum', 'under the zone''s minimum: below_minimum');
select is(
  pg_temp.call(pg_temp.c(17), format($q$select app.customer_check_cart(%L::jsonb, %L)$q$,
    jsonb_build_object('store', 'dl-1', 'type', 'delivery', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 1)),
      'delivery', jsonb_build_object('zone', pg_temp.id('z_b'))), pg_temp.at('2026-12-01 10:00'))) -> 'delivery' ->> 'state',
  'zone_not_served', 'another tenant''s zone: zone_not_served');
select is(
  pg_temp.call(pg_temp.c(17), format($q$select app.customer_check_cart(%L::jsonb, %L)$q$,
    jsonb_build_object('store', 'dl-1', 'type', 'delivery', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 1)),
      'delivery', jsonb_build_object('zone', pg_temp.id('z_zero'))), pg_temp.at('2026-12-01 10:00'))) ->> 'total',
  '30000', 'a free zone adds nothing to the total');

-- 10. The rate limit still applies ------------------------------------------------------------------------------------

select is(
  (select count(*)::integer from generate_series(1, 20) g
   where pg_temp.try(pg_temp.c(20), pg_temp.req(2, 75000, jsonb_build_object('zone', pg_temp.id('z_off')))) = 'zone_not_served'),
  20, 'twenty refused delivery calls of one customer in a quarter of an hour are answered');
select is(pg_temp.try(pg_temp.c(20), pg_temp.req(2, 75000)), 'rate_limited', 'the twenty-first is rate_limited, delivery or not');
select is(pg_temp.try(pg_temp.c(20), pg_temp.req(2, 75000), '2026-12-01 10:31'), 'placed', 'after the lock it is placed');

select * from finish();
rollback;
