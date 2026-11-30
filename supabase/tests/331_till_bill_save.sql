-- 331: saving an iPOS bill (ADR-079).
begin;
select plan(71);

-- Fixture (synthetic): tenant A with store A1 (till iPOS, the bill step required, delivery zone free) and store A2
-- (native till), brand A over both; tenant B with store B1 (iPOS, the bill step) and brand B. Staff, a second staff
-- member and a manager of A1, staff and a manager of A2, an owner, a viewer, tenant B's owner and staff. Customers 1 to 10
-- of tenant A joined the phone programme (members), 11 to 20 are visitors; customer 21 belongs to tenant B.
create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000331001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000331002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000331001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000331002'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000331001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000331002'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000331009'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000331001'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000331002'::uuid as brand_b,
  '99999999-9999-4999-8999-000000331001'::uuid as app_a,
  '99999999-9999-4999-8999-000000331002'::uuid as app_b,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000331001'::uuid as programme_a,
  'eeeeeeee-eeee-4eee-8eee-000000331001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000331002'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000331003'::uuid as staff2_u,
  'eeeeeeee-eeee-4eee-8eee-000000331004'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000331005'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000331006'::uuid as manager_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000331007'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000331008'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000331009'::uuid as staff_b_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331051'), ('item', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331052'), ('s30', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331053'),
  ('cat_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331054'), ('item_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331055'), ('s30_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331056'),
  ('zone_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331061'), ('zone_a2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331062'), ('zone_b1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331063'),
  ('r_staff', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331071'), ('r_staff2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331072'), ('r_manager', 'aaaaaaaa-aaaa-4aaa-8aaa-000000331073');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000003311' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 21) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'till-bill-331-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all select staff_u, null from fx union all select staff2_u, null from fx union all
  select manager_u, null from fx union all select staff_a2_u, null from fx union all select manager_a2_u, null from fx union all
  select viewer_u, null from fx union all select owner_b_u, null from fx union all select staff_b_u, null from fx union all
  select c.u, case when c.n = 21 then fx.tenant_b else fx.tenant_a end from custs c, fx
) u;
insert into public.tenants (id, slug, name)
select tenant_a, 'till-bill-331-a', 'Till bill 331 A' from fx union all
select tenant_b, 'till-bill-331-b', 'Till bill 331 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'till-bill-331-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'till-bill-331-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 't331-a1', 'tb-331-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 't331-a2', 'tb-331-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 't331-b1', 'tb-331-9', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
update public.loyalty_store_settings set bill_audit_sample_pct = 0 where tenant_id in (select tenant_a from fx union all select tenant_b from fx);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, staff_u, 'staff', array[store_a1] from fx union all
select tenant_a, staff2_u, 'staff', array[store_a1] from fx union all
select tenant_a, manager_u, 'manager', array[store_a1] from fx union all
select tenant_a, staff_a2_u, 'staff', array[store_a2] from fx union all
select tenant_a, manager_a2_u, 'manager', array[store_a2] from fx union all
select tenant_a, viewer_u, 'viewer', null from fx union all
select tenant_b, owner_b_u, 'owner', null from fx union all
select tenant_b, staff_b_u, 'staff', array[store_b1] from fx;
insert into public.staff_roster (id, tenant_id, display_name, role, store_ids, status, user_id, paired_at)
select pg_temp.id('r_staff'), tenant_a, 'Nhân viên Một', 'staff'::public.tenant_role, array[store_a1], 'active', staff_u, now() - interval '9 days' from fx union all
select pg_temp.id('r_staff2'), tenant_a, 'Nhân viên Hai', 'staff', array[store_a1], 'active', staff2_u, now() - interval '9 days' from fx union all
select pg_temp.id('r_manager'), tenant_a, 'Quản lý Một', 'manager', array[store_a1], 'active', manager_u, now() - interval '9 days' from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-331-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-331-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
select store_a1, tenant_a, 'ipos', true, array['table', 'takeaway', 'delivery'], array['counter'], false, 100 from fx union all
select store_a2, tenant_a, 'native', true, array['takeaway', 'delivery'], array['counter', 'vietqr'], false, 100 from fx union all
select store_b1, tenant_b, 'ipos', true, array['takeaway', 'delivery'], array['counter'], false, 100 from fx;
-- the step is switched as the owner would (a direct write of till_bill is not granted to anyone)
update public.store_ordering_settings set till_bill = 'required', till_source = 'Mini App' where store_id in (select store_a1 from fx union all select store_b1 from fx);
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx union all
select pg_temp.id('cat_b'), tenant_b, brand_b, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select pg_temp.id('item'), tenant_a, brand_a, pg_temp.id('cat'), 'Cà phê sữa', true, array['table', 'takeaway', 'delivery'] from fx union all
select pg_temp.id('item_b'), tenant_b, brand_b, pg_temp.id('cat_b'), 'Trà', true, array['table', 'takeaway', 'delivery'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id('s30'), tenant_a, brand_a, pg_temp.id('item'), null, 30000, 10, true from fx union all
select pg_temp.id('s30_b'), tenant_b, brand_b, pg_temp.id('item_b'), null, 30000, 10, true from fx;
insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes)
select pg_temp.id('zone_a1'), tenant_a, store_a1, 'Khu chính', array['Phường Một'], 0, null::numeric, 0, 30 from fx union all
select pg_temp.id('zone_a2'), tenant_a, store_a2, 'Khu chính', array['Phường Một'], 15000, null, 0, 30 from fx union all
select pg_temp.id('zone_b1'), tenant_b, store_b1, 'Khu chính', array['Phường Một'], 0, null, 0, 30 from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
select t.id, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-331', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07'
from (select tenant_a as id from fx union all select tenant_b from fx) t;
insert into public.loyalty_programmes (id, tenant_id, name, starts_on, notification_decision, status, welcome_stamps, stamp_min_bill_amount, point_unit_amount, points_per_unit)
select programme_a, tenant_a, 'Thẻ tích dấu', date '2026-11-01', 'below_threshold'::public.loyalty_notification_decision, 'active'::public.loyalty_programme_status, 0, 30000, 10000, 1 from fx;
insert into ids
select 'customer_' || n, app.loyalty_customer_for_phone(fx.tenant_a, '0900331' || lpad(n::text, 3, '0'), timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into ids
select 'member_' || n, app.loyalty_join(fx.tenant_a, pg_temp.id('customer_' || n), 'mini_app', fx.store_a1, fx.brand_a, 'syn-zalo-331-' || n, timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select case when c.n = 21 then fx.tenant_b else fx.tenant_a end, case when c.n = 21 then fx.app_b else fx.app_a end, 'syn-zalo-331-' || c.n, c.u,
  case when c.n <= 10 then pg_temp.id('customer_' || c.n) end
from fx, custs c;
insert into public.staff_shifts (tenant_id, store_id, user_id, business_date, clock_in_at, opening_cash)
select tenant_a, store_a2, staff_a2_u, date '2026-12-01', timestamptz '2026-12-01 07:00+07', 0 from fx;

-- Helpers: instants in +07; every call answers JSON or {"error": SQLSTATE}.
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
create function pg_temp.outcome(p_answer jsonb) returns text language sql immutable as $$
  select coalesce(p_answer ->> 'refusal', case when (p_answer ->> 'replayed')::boolean then 'replayed' end, p_answer ->> 'state', p_answer ->> 'error');
$$;
-- an order of customer n at a store (A1 by default), takeaway or delivery, qty units of 30,000 (no fee at A1 and B1)
create function pg_temp.place(p_n integer, p_type text default 'delivery', p_qty integer default 2, p_store text default 'tb-331-1',
  p_at text default '2026-12-01 10:00') returns jsonb language sql as $$
  select pg_temp.call(pg_temp.c(p_n), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', p_store, 'type', p_type, 'payment', 'counter',
      'lines', jsonb_build_array(jsonb_build_object('size', case when p_store = 'tb-331-9' then pg_temp.id('s30_b') else pg_temp.id('s30') end, 'qty', p_qty)),
      'expected_total', 30000 * p_qty + case when p_store = 'tb-331-2' and p_type = 'delivery' then 15000 else 0 end)
      || case when p_type = 'delivery' then jsonb_build_object('delivery', jsonb_build_object(
        'zone', case p_store when 'tb-331-2' then pg_temp.id('zone_a2') when 'tb-331-9' then pg_temp.id('zone_b1') else pg_temp.id('zone_a1') end,
        'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử', 'receiver_phone', '0912345678', 'policy_version', 'pn-331')) else '{}'::jsonb end,
    pg_temp.at(p_at)));
$$;
create function pg_temp.oid(p_answer jsonb) returns uuid language sql immutable as $$ select (p_answer -> 'order' ->> 'id')::uuid $$;
create function pg_temp.v(p_order uuid) returns integer language sql stable as $$ select version from public.orders where id = p_order $$;
create function pg_temp.st(p_order uuid) returns text language sql stable as $$ select status::text from public.orders where id = p_order $$;
create function pg_temp.bv(p_order uuid) returns integer language sql stable as $$ select coalesce((select version from public.order_till_bills where order_id = p_order), 0) $$;
create function pg_temp.bill(p_order uuid) returns public.order_till_bills language sql stable as $$ select * from public.order_till_bills where order_id = p_order $$;
create function pg_temp.act(p_user uuid, p_order uuid, p_action text, p_reason text default null, p_at text default '2026-12-01 10:30') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_order_act(%L, %L, %s, %L, %L::timestamptz)', p_order, p_action, pg_temp.v(p_order), p_reason, pg_temp.at(p_at)));
$$;
create function pg_temp.dact(p_user uuid, p_order uuid, p_action text, p_reason text default null, p_at text default '2026-12-01 10:40') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_delivery_act(%L, %L, %s, %L, null, %L::timestamptz)', p_order, p_action, pg_temp.v(p_order), p_reason, pg_temp.at(p_at)));
$$;
create function pg_temp.save(p_user uuid, p_order uuid, p_no text, p_total numeric, p_reason text default null, p_note text default null,
  p_photo jsonb default null, p_version integer default null, p_at text default '2026-12-01 10:20') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_save_till_bill(%L, %L, %s, %L, %L, %L::jsonb, %s, %L::timestamptz)',
    p_order, p_no, coalesce(p_total::text, 'null'), p_reason, p_note, p_photo, coalesce(p_version, pg_temp.bv(p_order)), pg_temp.at(p_at)));
$$;
create function pg_temp.pay(p_user uuid, p_order uuid, p_method text default 'cash', p_at text default '2026-12-01 10:50') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_record_payment(%L, %L, %s, %s, %L::timestamptz)',
    p_order, p_method, (select total::bigint from public.orders where id = p_order), pg_temp.v(p_order), pg_temp.at(p_at)));
$$;
-- a delivery of A1 taken to ready by staff
create function pg_temp.ready(p_n integer, p_type text default 'delivery', p_store text default 'tb-331-1') returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.oid(pg_temp.place(p_n, p_type, 2, p_store));
  v_staff uuid := case p_store when 'tb-331-2' then (select staff_a2_u from fx) when 'tb-331-9' then (select staff_b_u from fx) else (select staff_u from fx) end;
begin
  perform pg_temp.act(v_staff, v, 'start', null, '2026-12-01 10:05');
  perform pg_temp.act(v_staff, v, 'done', null, '2026-12-01 10:15');
  return v;
end;
$$;
-- an A1 order completed with a bill saved and paid at the till: delivered, or picked up for takeaway
create function pg_temp.completed(p_n integer, p_no text, p_bill_total numeric default 60000, p_type text default 'delivery',
  p_reason text default null, p_note text default null) returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.ready(p_n, p_type);
begin
  perform pg_temp.save((select staff_u from fx), v, p_no, p_bill_total, p_reason, p_note);
  if p_type = 'delivery' then
    perform pg_temp.dact((select staff_u from fx), v, 'out_for_delivery', null, '2026-12-01 10:25');
    perform pg_temp.pay((select staff_u from fx), v, 'cash', '2026-12-01 10:45');
    perform pg_temp.dact((select staff_u from fx), v, 'delivered', null, '2026-12-01 10:50');
  else
    perform pg_temp.pay((select staff_u from fx), v, 'cash', '2026-12-01 10:45');
    perform pg_temp.act((select staff_u from fx), v, 'complete', null, '2026-12-01 10:50');
  end if;
  return v;
end;
$$;
-- a synced iPOS invoice of store A1 (the store's own POS account) with a receipt number, net and status
create function pg_temp.invoice(p_no text, p_net numeric, p_status text default 'completed', p_date date default date '2026-12-01',
  p_at text default '2026-12-01 10:22', p_source text default 'Mini App', p_store uuid default null) returns uuid language sql as $$
  insert into public.invoices (tenant_id, store_id, pos_account_id, external_id, receipt_no, sold_at, business_date, source_name, gross_amount, net_amount, paid_amount, status)
  select s.tenant_id, s.id, s.pos_account_id, 'syn-331-' || p_no || '-' || p_status || '-' || p_date, p_no, pg_temp.at(p_at), p_date, p_source,
    p_net, p_net, p_net, p_status::public.invoice_status
  from public.stores s where s.id = coalesce(p_store, (select store_a1 from fx))
  returning id;
$$;

-- orders of store A1: o1 (customer 1, delivery 60,000) and o2 (customer 2), and others as the tests need them
create temp table o as
select 'o1'::text as k, pg_temp.ready(1) as id union all select 'o2', pg_temp.ready(2) union all select 'o3', pg_temp.ready(3);
create function pg_temp.o(p_k text) returns uuid language sql stable as $$ select id from o where k = p_k $$;

-- 1. The bill number: equivalence partitions and boundaries (22023 for a malformed one) --------------------------

select is(
  (select array_agg(coalesce(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), n, 60000) ->> 'error', 'ok') order by i)
   from (values (1, ''), (2, repeat('1', 21)), (3, '0000'), (4, 'A123'), (5, '12 34'), (6, '-12'), (7, '12.3'), (8, '१२३')) as x (i, n)),
  array['22023', '22023', '22023', '22023', '22023', '22023', '22023', '22023'],
  'a bill number is digits only: empty, 21 digits, zeros only, letters, a space, a sign, a dot and other scripts'' digits are 22023');
select is(pg_temp.call((select staff_u from fx), format($q$select app.counter_save_till_bill(%L, null, 60000, null, null, null, 0)$q$, pg_temp.o('o1'))) ->> 'error',
  '22023', 'a missing number is 22023');
select is(
  (select array_agg(coalesce(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', t) ->> 'error', 'ok') order by i)
   from (values (1, -1::numeric), (2, 60000.5), (3, 100000001)) as x (i, t)),
  array['22023', '22023', '22023'], 'a total is whole đồng from 0 to 100,000,000: -1, a fraction and 100,000,001 are 22023');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 60000, 'not_a_reason', 'Ghi chú') ->> 'error', '22023', 'an unknown reason is 22023');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 60000, null, null, null, -1) ->> 'error', '22023', 'a negative version is 22023');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 60000, null, null, '{"path": "x.jpg"}'::jsonb) ->> 'error', '22023',
  'a photo without its hash is 22023');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 60000, null, null, jsonb_build_object('remove', true, 'path', 'x.jpg')) ->> 'error', '22023',
  'a photo both removed and given is 22023');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 60000, null, null, jsonb_build_object('path', 'x.jpg', 'hash', repeat('G', 64))) ->> 'error', '22023',
  'a hash that is not lower-case hex SHA-256 is 22023');
select is(pg_temp.bill(pg_temp.o('o1')), null::public.order_till_bills, 'none of the malformed calls wrote a bill');

-- 2. The tolerance of 1.000đ and the reason and note rules (decision table) -----------------------------------------

create temp table s1 as select pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 60000) as r;
select is((select r ->> 'state' from s1), 'saved', '"Lưu hóa đơn": the number as printed and the order''s total (difference 0)');
select is((select r #>> '{bill,bill_no}' from s1) || '|' || (select r #>> '{bill,state}' from s1) || '|' || (select r #>> '{bill,version}' from s1), '001234|saved|1',
  'the number keeps its leading zeros; the bill is saved at version 1');
select is((select bill_key from public.order_till_bills where order_id = pg_temp.o('o1')), '1234', 'the key drops the leading zeros, as receipt claims match');
select is((select r #>> '{order,till_bill,state}' from s1), 'saved', 'the order''s answer carries the saved bill');
select is((select r #>> '{bill,captured_by_name}' from s1), 'Nhân viên Một', 'with the roster''s name of who saved it');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 60000, null, null, null, 0) ->> 'replayed', 'true',
  'the same save again (a double tap with version 0) is a replay');
select is((select version from public.order_till_bills where order_id = pg_temp.o('o1')), 1, 'the replay wrote nothing');
select is(pg_temp.outcome(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001235', 60000, null, null, null, 0)), 'conflict',
  'other values with the version 0 already passed are conflict');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 61000) ->> 'state', 'saved', '+1.000đ passes without a reason');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 59000, 'wrong_items', 'Bấm thiếu') #>> '{bill,difference_reason}', null,
  '-1.000đ passes, and a reason and note sent within the tolerance are dropped');
select is(pg_temp.outcome(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 61001)), 'reason_required', '+1.001đ needs a reason');
select is(pg_temp.outcome(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 58999)), 'reason_required', '-1.001đ needs a reason');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 58999) ->> 'difference', '-1001', 'the refusal says the difference');
select is(pg_temp.outcome(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 50000, 'ipos_price_stale')), 'note_required',
  'a reason without a note is note_required');
select is(pg_temp.outcome(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 50000, 'ipos_price_stale', '   ')), 'note_required',
  'a blank note is note_required');
select is(
  (select array_agg(pg_temp.outcome(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 50000, 'other', n)) order by i)
   from (values (1, repeat('a', 121)), (2, 'Khách 0912 345 678'), (3, 'Khách 0912345678'), (4, 'hai' || chr(10) || 'dòng')) as x (i, n)),
  array['note_invalid', 'note_invalid', 'note_invalid', 'note_invalid'],
  'a note of 121 characters, a phone number spaced or not, and two lines are note_invalid');
create temp table s2 as select pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 50000, 'ipos_price_stale', repeat('a', 120)) as r;
select is((select r ->> 'state' from s2), 'saved', 'a reason and a note of 120 characters save a bill 10.000đ under the order');
select is((select r #>> '{bill,difference}' from s2) || '|' || (select r #>> '{bill,difference_reason}' from s2), '-10000|ipos_price_stale',
  'with the difference and the reason');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 0, 'wrong_items', 'Bill 0đ') #>> '{bill,bill_total}', '0',
  'a total of 0 is a whole number too (60.000đ of difference, so with a reason)');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o1'), '001234', 60000) #>> '{bill,version}', '6',
  'back to the order''s total; each change moved the version');

-- the audit: every save and edit, with the values before and after
select is((select array_agg(action order by id) from public.order_till_bill_events where bill_id = (select id from public.order_till_bills where order_id = pg_temp.o('o1'))),
  array['saved', 'edited', 'edited', 'edited', 'edited', 'edited'], 'the audit holds the save and each edit');
select is((select old_values ->> 'bill_total' || '>' || (new_values ->> 'bill_total') from public.order_till_bill_events
           where bill_id = (select id from public.order_till_bills where order_id = pg_temp.o('o1')) order by id desc limit 1), '0>60000',
  'with the old and the new total');
select is((select actor_user_id from public.order_till_bill_events where bill_id = (select id from public.order_till_bills where order_id = pg_temp.o('o1')) order by id limit 1),
  (select staff_u from fx), 'and who did it');
select is((select count(*)::integer from public.order_events where order_id = pg_temp.o('o1') and kind = 'till'), 6, 'each step is in the order''s log too');
select is(jsonb_array_length(pg_temp.call((select staff_u from fx), format($q$select app.counter_order(%L, %L)$q$, pg_temp.o('o1'), pg_temp.at('2026-12-01 10:30'))) -> 'timeline')
  - jsonb_array_length(pg_temp.call(pg_temp.c(1), format($q$select app.customer_order(%L, %L)$q$, pg_temp.o('o1'), pg_temp.at('2026-12-01 10:30'))) #> '{order,timeline}'),
  6, 'the counter''s timeline shows the bill''s steps, the customer''s never does');
select throws_ok($$update public.order_till_bill_events set note = 'x'$$, '42501', null, 'the audit is append-only: no update');
select throws_ok($$delete from public.order_till_bill_events$$, '42501', null, 'and no delete');

-- 3. One number per store and business day ---------------------------------------------------------------------------

create temp table taken as select pg_temp.save((select staff2_u from fx), pg_temp.o('o2'), '1234', 60000) as r;
select is((select pg_temp.outcome(r) from taken), 'bill_no_taken', 'another order of the store''s day cannot take 1234 when 001234 is saved (leading zeros ignored)');
select is((select r #>> '{taken_by,order_id}' from taken), pg_temp.o('o1')::text, 'the refusal names the order that holds it');
select is(pg_temp.save((select staff2_u from fx), pg_temp.o('o2'), '01235', 60000) ->> 'state', 'saved', 'another number is saved by a second staff member');
create temp table b9 as select pg_temp.oid(pg_temp.place(21, 'delivery', 2, 'tb-331-9')) as id;
select is(pg_temp.call((select staff_b_u from fx), format($q$select app.counter_save_till_bill(%L, '001234', 60000, null, null, null, 0, %L)$q$,
    (select id from b9), pg_temp.at('2026-12-01 10:20'))) ->> 'state', 'saved', 'another store keeps its own numbers');
create temp table d2 as select pg_temp.oid(pg_temp.place(4, 'delivery', 2, 'tb-331-1', '2026-12-02 10:00')) as id;
select is(pg_temp.save((select staff_u from fx), (select id from d2), '1234', 60000, null, null, null, 0, '2026-12-02 10:10') ->> 'state', 'saved',
  'and another business day of the same store too');

-- 4. Who may save, and until when -----------------------------------------------------------------------------------

select is(
  (select array_agg(coalesce(pg_temp.save(u, pg_temp.o('o3'), '777', 60000) ->> 'error', 'ok') order by i)
   from (values (1, (select staff_a2_u from fx)), (2, (select manager_a2_u from fx)), (3, (select viewer_u from fx)), (4, (select owner_b_u from fx)),
                (5, (select staff_b_u from fx)), (6, pg_temp.c(3)), (7, null::uuid)) as x (i, u)),
  array['42501', '42501', '42501', '42501', '42501', '42501', '42501'],
  'staff and a manager of another store, a viewer, another tenant''s owner and staff, the order''s customer and anon are refused 42501');
select is(pg_temp.call((select staff_u from fx), $q$select app.counter_save_till_bill('aaaaaaaa-aaaa-4aaa-8aaa-000000000099', '1', 1, null, null, null, 0)$q$) ->> 'error',
  '42501', 'an unknown order is refused the same way');
select is(pg_temp.bill(pg_temp.o('o3')), null::public.order_till_bills, 'nothing was written by them');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o3'), '777', 60000, null, null, null, 0, '2026-12-01 23:59') ->> 'state', 'saved',
  'staff save at 23:59, before the business day ends');
select is(pg_temp.outcome(pg_temp.save((select staff_u from fx), pg_temp.o('o3'), '778', 60000, null, null, null, 1, '2026-12-02 00:00')), 'manager_required',
  'staff are refused manager_required from the end of the business day');
select is(pg_temp.save((select manager_u from fx), pg_temp.o('o3'), '778', 60000, null, null, null, 1, '2026-12-02 00:00') #>> '{bill,edited_by_name}', 'Quản lý Một',
  'a manager of the store edits it after, named as the editor');
select is(pg_temp.save((select owner_u from fx), pg_temp.o('o3'), '779', 60000, null, null, null, 2, '2026-12-03 09:00') ->> 'state', 'saved', 'so does an owner');
select is(pg_temp.save((select staff_u from fx), pg_temp.o('o3'), '779', 60000, null, null, null, 2, '2026-12-03 09:00') ->> 'replayed', 'true',
  'a replay is answered whoever asks and whenever');

-- 5. Orders that take no bill ---------------------------------------------------------------------------------------

create temp table cancelled as select pg_temp.oid(pg_temp.place(5)) as id;
select pg_temp.act((select staff_u from fx), (select id from cancelled), 'cancel', 'customer_request', '2026-12-01 10:02');
select is(pg_temp.outcome(pg_temp.save((select staff_u from fx), (select id from cancelled), '900', 60000)), 'order_closed', 'a cancelled order takes no bill');
create temp table failed as select pg_temp.ready(6) as id;
select pg_temp.save((select staff_u from fx), (select id from failed), '901', 60000);
select pg_temp.dact((select staff_u from fx), (select id from failed), 'out_for_delivery', null, '2026-12-01 10:25');
select pg_temp.dact((select staff_u from fx), (select id from failed), 'delivery_failed', 'not_reachable', '2026-12-01 10:35');
select is(pg_temp.outcome(pg_temp.save((select staff_u from fx), (select id from failed), '902', 60000, null, null, null, 1)), 'order_closed',
  'nor does a failed delivery');

-- 6. The photo: the private bucket ----------------------------------------------------------------------------------

create temp table ph as select pg_temp.call((select staff_u from fx), format($q$select app.counter_till_bill_photo_path(%L)$q$, pg_temp.o('o2'))) as r;
select is((select r #>> '{photo,bucket}' from ph), 'ops-brand-1', 'the photo goes to the brand''s private bucket');
select matches((select r #>> '{photo,path}' from ph), ('^' || (select tenant_a from fx) || '/' || (select store_a1 from fx) || '/till-bill/' || pg_temp.o('o2') || '/[0-9a-f]{32}\.jpg$'),
  'under the order''s folder, a fresh name');
select is((select r #>> '{photo,max_bytes}' from ph), '1048576', 'at most 1 MiB of JPEG');
select is(pg_temp.call((select staff_a2_u from fx), format($q$select app.counter_till_bill_photo_path(%L)$q$, pg_temp.o('o2'))) ->> 'error', '42501',
  'another store''s staff get no place for it');
select is(pg_temp.call((select staff_u from fx), format($q$select app.counter_till_bill_photo_path(%L)$q$, (select id from cancelled))) ->> 'refusal', 'order_closed',
  'nor does a cancelled order');
select is(pg_temp.call((select staff_u from fx), format($q$select to_jsonb(app.ops_photo_writable('ops-brand-1', %L))$q$, (select r #>> '{photo,path}' from ph))), 'true'::jsonb,
  'the Storage policy lets staff of the store upload there');
select is(pg_temp.call((select staff_a2_u from fx), format($q$select to_jsonb(app.ops_photo_writable('ops-brand-1', %L))$q$, (select r #>> '{photo,path}' from ph))), 'false'::jsonb,
  'not staff of another store');
select is(pg_temp.call((select staff_u from fx), format($q$select to_jsonb(app.ops_photo_writable('ops-brand-2', %L))$q$, (select r #>> '{photo,path}' from ph))), 'false'::jsonb,
  'nor into another brand''s bucket');
select is(pg_temp.outcome(pg_temp.save((select staff2_u from fx), pg_temp.o('o2'), '01235', 60000, null, null,
    jsonb_build_object('path', (select r #>> '{photo,path}' from ph), 'hash', repeat('a', 64)))), 'photo_missing', 'a photo never uploaded is photo_missing');
insert into storage.objects (bucket_id, name, owner, metadata)
select 'ops-brand-1', r #>> '{photo,path}', (select staff2_u from fx), '{"size": 120000, "mimetype": "image/jpeg"}'::jsonb from ph;
select is(pg_temp.outcome(pg_temp.save((select staff2_u from fx), pg_temp.o('o2'), '01235', 60000, null, null,
    jsonb_build_object('path', replace((select r #>> '{photo,path}' from ph), pg_temp.o('o2')::text, pg_temp.o('o1')::text), 'hash', repeat('a', 64)))), 'photo_missing',
  'a path in another order''s folder is photo_missing');
create temp table sp as select pg_temp.save((select staff2_u from fx), pg_temp.o('o2'), '01235', 60000, null, null,
  jsonb_build_object('path', (select r #>> '{photo,path}' from ph), 'hash', repeat('a', 64))) as r;
select is((select r #>> '{bill,photo}' from sp), 'true', 'the uploaded photo is attached with its hash');
select is((select photo_hash from public.order_till_bills where order_id = pg_temp.o('o2')), repeat('a', 64), 'its hash is kept');
select ok((select r::text from sp) !~ 'till-bill/' and (select string_agg(coalesce(old_values::text, '') || new_values::text, '') from public.order_till_bill_events) !~ 'till-bill/',
  'the path is in no answer of the counter and in no log');
select is(pg_temp.call((select staff_u from fx), format($q$select to_jsonb(app.ops_photo_readable('ops-brand-1', %L))$q$, (select r #>> '{photo,path}' from ph))), 'false'::jsonb,
  'staff do not read the photo back');
select is(pg_temp.call((select manager_u from fx), format($q$select to_jsonb(app.ops_photo_readable('ops-brand-1', %L))$q$, (select r #>> '{photo,path}' from ph))), 'true'::jsonb,
  'the store''s manager does (short signed links)');
select is(pg_temp.call((select owner_u from fx), format($q$select to_jsonb(app.ops_photo_readable('ops-brand-1', %L))$q$, (select r #>> '{photo,path}' from ph))), 'true'::jsonb,
  'and the owner');
select is(pg_temp.call((select manager_a2_u from fx), format($q$select to_jsonb(app.ops_photo_readable('ops-brand-1', %L))$q$, (select r #>> '{photo,path}' from ph))), 'false'::jsonb,
  'never another store''s manager');
select is(pg_temp.save((select staff2_u from fx), pg_temp.o('o2'), '01235', 60000, null, null, '{"remove": true}'::jsonb) #>> '{bill,photo}', 'false', '"Xóa ảnh" detaches it');
select is((select count(*)::integer from app.expired_ops_photos(now() + interval '29 days', 1000) e where e.name = (select r #>> '{photo,path}' from ph)), 0,
  'the retention job keeps a bill photo 29 days');
select is((select count(*)::integer from app.expired_ops_photos(now() + interval '31 days', 1000) e where e.name = (select r #>> '{photo,path}' from ph)), 1,
  'and deletes it after 30');

select * from finish();
rollback;
