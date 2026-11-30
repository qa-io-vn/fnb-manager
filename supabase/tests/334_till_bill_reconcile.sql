-- 334: the nightly match of the iPOS bills and the managers' list (ADR-079).
begin;
select plan(77);

-- Fixture (synthetic): tenant A with store A1 (till iPOS, the bill step required, delivery zone free) and store A2
-- (native till), brand A over both; tenant B with store B1 (iPOS, the bill step) and brand B. Staff, a second staff
-- member and a manager of A1, staff and a manager of A2, an owner, a viewer, tenant B's owner and staff. Customers 1 to 10
-- of tenant A joined the phone programme (members), 11 to 20 are visitors; customer 21 belongs to tenant B.
create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000334001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000334002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000334001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000334002'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000334001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000334002'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000334009'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000334001'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000334002'::uuid as brand_b,
  '99999999-9999-4999-8999-000000334001'::uuid as app_a,
  '99999999-9999-4999-8999-000000334002'::uuid as app_b,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000334001'::uuid as programme_a,
  'eeeeeeee-eeee-4eee-8eee-000000334001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000334002'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000334003'::uuid as staff2_u,
  'eeeeeeee-eeee-4eee-8eee-000000334004'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000334005'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000334006'::uuid as manager_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000334007'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000334008'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000334009'::uuid as staff_b_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334051'), ('item', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334052'), ('s30', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334053'),
  ('cat_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334054'), ('item_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334055'), ('s30_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334056'),
  ('zone_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334061'), ('zone_a2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334062'), ('zone_b1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334063'),
  ('r_staff', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334071'), ('r_staff2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334072'), ('r_manager', 'aaaaaaaa-aaaa-4aaa-8aaa-000000334073');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000003341' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 21) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'till-bill-334-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all select staff_u, null from fx union all select staff2_u, null from fx union all
  select manager_u, null from fx union all select staff_a2_u, null from fx union all select manager_a2_u, null from fx union all
  select viewer_u, null from fx union all select owner_b_u, null from fx union all select staff_b_u, null from fx union all
  select c.u, case when c.n = 21 then fx.tenant_b else fx.tenant_a end from custs c, fx
) u;
insert into public.tenants (id, slug, name)
select tenant_a, 'till-bill-334-a', 'Till bill 334 A' from fx union all
select tenant_b, 'till-bill-334-b', 'Till bill 334 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'till-bill-334-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'till-bill-334-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 't334-a1', 'tb-334-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 't334-a2', 'tb-334-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 't334-b1', 'tb-334-9', 'Synthetic store B1')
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
select app_a, tenant_a, brand_a, 'synthetic-334-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-334-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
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
select t.id, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-334', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07'
from (select tenant_a as id from fx union all select tenant_b from fx) t;
insert into public.loyalty_programmes (id, tenant_id, name, starts_on, notification_decision, status, welcome_stamps, stamp_min_bill_amount, point_unit_amount, points_per_unit)
select programme_a, tenant_a, 'Thẻ tích dấu', date '2026-11-01', 'below_threshold'::public.loyalty_notification_decision, 'active'::public.loyalty_programme_status, 0, 30000, 10000, 1 from fx;
insert into ids
select 'customer_' || n, app.loyalty_customer_for_phone(fx.tenant_a, '0900334' || lpad(n::text, 3, '0'), timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into ids
select 'member_' || n, app.loyalty_join(fx.tenant_a, pg_temp.id('customer_' || n), 'mini_app', fx.store_a1, fx.brand_a, 'syn-zalo-334-' || n, timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select case when c.n = 21 then fx.tenant_b else fx.tenant_a end, case when c.n = 21 then fx.app_b else fx.app_a end, 'syn-zalo-334-' || c.n, c.u,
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
create function pg_temp.place(p_n integer, p_type text default 'delivery', p_qty integer default 2, p_store text default 'tb-334-1',
  p_at text default '2026-12-01 10:00') returns jsonb language sql as $$
  select pg_temp.call(pg_temp.c(p_n), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', p_store, 'type', p_type, 'payment', 'counter',
      'lines', jsonb_build_array(jsonb_build_object('size', case when p_store = 'tb-334-9' then pg_temp.id('s30_b') else pg_temp.id('s30') end, 'qty', p_qty)),
      'expected_total', 30000 * p_qty + case when p_store = 'tb-334-2' and p_type = 'delivery' then 15000 else 0 end)
      || case when p_type = 'delivery' then jsonb_build_object('delivery', jsonb_build_object(
        'zone', case p_store when 'tb-334-2' then pg_temp.id('zone_a2') when 'tb-334-9' then pg_temp.id('zone_b1') else pg_temp.id('zone_a1') end,
        'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử', 'receiver_phone', '0912345678', 'policy_version', 'pn-334')) else '{}'::jsonb end,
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
create function pg_temp.ready(p_n integer, p_type text default 'delivery', p_store text default 'tb-334-1') returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.oid(pg_temp.place(p_n, p_type, 2, p_store));
  v_staff uuid := case p_store when 'tb-334-2' then (select staff_a2_u from fx) when 'tb-334-9' then (select staff_b_u from fx) else (select staff_u from fx) end;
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
  select s.tenant_id, s.id, s.pos_account_id, 'syn-334-' || p_no || '-' || p_status || '-' || p_date, p_no, pg_temp.at(p_at), p_date, p_source,
    p_net, p_net, p_net, p_status::public.invoice_status
  from public.stores s where s.id = coalesce(p_store, (select store_a1 from fx))
  returning id;
$$;

-- Visitors' orders (customers 11 to 20) keep the stamps out of this file (335 covers them); every order is 60,000.
create temp table m (k text primary key, id uuid);
insert into m values
  ('matched', pg_temp.completed(11, '003001')),
  ('plus1000', pg_temp.completed(12, '003002')),
  ('plus1001', pg_temp.completed(13, '003003')),
  ('minus1001', pg_temp.completed(14, '003004')),
  ('not_found', pg_temp.completed(15, '003005')),
  ('voided', pg_temp.completed(16, '003006'));
create function pg_temp.m(p_k text) returns uuid language sql stable as $$ select id from m where k = p_k $$;
create function pg_temp.ms(p_k text) returns text language sql stable as $$ select match_state from public.order_till_bills where order_id = pg_temp.m(p_k) $$;
create function pg_temp.bid(p_k text) returns uuid language sql stable as $$ select id from public.order_till_bills where order_id = pg_temp.m(p_k) $$;
-- a delivery released with "Nhập sau" and delivered without a number
create function pg_temp.released(p_n integer) returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.ready(p_n);
begin
  perform pg_temp.call((select manager_u from fx), format($q$select app.counter_till_bill_later(%L, 'iPOS mất mạng', %L)$q$, v, pg_temp.at('2026-12-01 10:20')));
  perform pg_temp.dact((select staff_u from fx), v, 'out_for_delivery', null, '2026-12-01 10:25');
  perform pg_temp.pay((select staff_u from fx), v, 'cash', '2026-12-01 10:45');
  perform pg_temp.dact((select staff_u from fx), v, 'delivered', null, '2026-12-01 10:50');
  return v;
end;
$$;
insert into m values ('missing', pg_temp.released(17));
-- a delivery that failed after its bill was rung: iPOS should have voided it
create function pg_temp.failed(p_n integer, p_no text) returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.ready(p_n);
begin
  perform pg_temp.save((select staff_u from fx), v, p_no, 60000);
  perform pg_temp.dact((select staff_u from fx), v, 'out_for_delivery', null, '2026-12-01 10:25');
  perform pg_temp.dact((select staff_u from fx), v, 'delivery_failed', 'not_reachable', '2026-12-01 10:40');
  return v;
end;
$$;
insert into m values ('not_voided', pg_temp.failed(18, '003008')), ('failed_voided', pg_temp.failed(19, '003009'));

select pg_temp.invoice('3001', 60000);
select pg_temp.invoice('003002', 61000);
select pg_temp.invoice('3003', 61001);
select pg_temp.invoice('3004', 58999);
select pg_temp.invoice('3006', 60000, 'voided');
select pg_temp.invoice('3008', 60000);
select pg_temp.invoice('3009', 60000, 'voided');

-- 1. The match during the day: what is there links, nothing is called missing before the day is over ----------------

create temp table r1 as select app.reconcile_order_bills((select tenant_a from fx), date '2026-12-01', pg_temp.at('2026-12-01 15:00')) as r;
select is((select r from r1), '{"till_bills_checked": 0, "till_bills_flagged": 4, "till_bills_matched": 3, "till_bills_pending": 2}'::jsonb,
  'an incremental sync during the day: the found bills are decided, the missing ones wait for the day''s end');
select is(pg_temp.ms('matched'), 'matched', 'the invoice of the number (leading zeros ignored) with the order''s total: matched');
select is((select invoice_id is not null from public.order_till_bills where order_id = pg_temp.m('matched')), true, 'and linked');
select is(pg_temp.ms('plus1000'), 'matched', 'a net 1.000đ over the order''s total: matched (the boundary)');
select is(pg_temp.ms('plus1001'), 'amount_differs', '1.001đ over: amount_differs');
select is(pg_temp.ms('minus1001'), 'amount_differs', '1.001đ under: amount_differs');
select is(pg_temp.ms('voided'), 'voided', 'a bill voided on iPOS: voided');
select is(pg_temp.ms('not_voided'), 'not_voided', 'a failed delivery whose iPOS bill is still a sale: not_voided');
select is(pg_temp.ms('failed_voided'), 'matched', 'a failed delivery whose bill was voided on iPOS: matched (nothing was sold)');
select is(pg_temp.ms('not_found'), 'pending', 'no invoice yet during the day: pending');
select is(pg_temp.ms('missing'), 'pending', 'no number yet during the day: pending');

-- 2. After the nightly sync ------------------------------------------------------------------------------------------

-- the nightly run of A's account (an older row without stores: every store of the account), started after the day end;
-- a store's day counts as synced only through such a run of the store, never through its invoices (337)
insert into public.sync_runs (tenant_id, pos_account_id, kind, range_start, range_end, started_at, finished_at, status)
select tenant_a, account_a, 'nightly', date '2026-12-01', date '2026-12-01', pg_temp.at('2026-12-02 02:00'), pg_temp.at('2026-12-02 02:10'), 'succeeded' from fx;
create temp table r2 as select app.reconcile_order_bills((select tenant_a from fx), date '2026-12-01', pg_temp.at('2026-12-02 02:10')) as r;
select is(pg_temp.ms('not_found'), 'not_found', 'after the day''s end, with the day synced, a number iPOS does not have: not_found');
select is(pg_temp.ms('missing'), 'missing', 'and an order released with "Nhập sau" and never given a number: missing');
select is((select r from r2), '{"till_bills_checked": 0, "till_bills_flagged": 6, "till_bills_matched": 3, "till_bills_pending": 0}'::jsonb,
  'the nightly run counts them');
select is((select count(*)::integer from public.order_till_bill_events where action in ('matched', 'flagged')), 9, 'each decision is logged once');
select is(app.reconcile_order_bills((select tenant_a from fx), date '2026-12-01', pg_temp.at('2026-12-02 03:00')) ->> 'till_bills_flagged', '6',
  'running it again changes nothing ...');
select is((select count(*)::integer from public.order_till_bill_events where action in ('matched', 'flagged')), 9, '... and logs nothing again');
select is((select version from public.order_till_bills where order_id = pg_temp.m('matched')), 2, 'nor moves a version');
select is(pg_temp.call((select staff_u from fx), format($q$select app.counter_order(%L, %L)$q$, pg_temp.m('matched'), pg_temp.at('2026-12-02 08:00'))) #>> '{till_bill,match_state}',
  'matched', 'the counter''s order reads the match');

-- a store with no sync of its own of the day: decided only once a sync of that day has run after it
create temp table b1 as select pg_temp.oid(pg_temp.place(21, 'delivery', 2, 'tb-334-9')) as id;
select pg_temp.call((select staff_b_u from fx), format($q$select app.counter_save_till_bill(%L, '9001', 60000, null, null, null, 0, %L)$q$, (select id from b1), pg_temp.at('2026-12-01 10:20')));
select app.reconcile_order_bills((select tenant_b from fx), date '2026-12-01', pg_temp.at('2026-12-02 02:10'));
select is((select match_state from public.order_till_bills where order_id = (select id from b1)), 'pending', 'no invoice and no sync of the day: pending');
insert into public.sync_runs (tenant_id, pos_account_id, kind, range_start, range_end, started_at, finished_at, status)
select tenant_b, account_b, 'nightly', date '2026-12-01', date '2026-12-01', pg_temp.at('2026-12-02 02:00'), pg_temp.at('2026-12-02 02:05'), 'succeeded' from fx;
select app.reconcile_order_bills((select tenant_b from fx), date '2026-12-01', pg_temp.at('2026-12-02 02:10'));
select is((select match_state from public.order_till_bills where order_id = (select id from b1)), 'not_found', 'a finished sync of the day decides not_found');
select is((select count(*)::integer from public.order_till_bills b where b.tenant_id = (select tenant_b from fx) and b.invoice_id in
  (select i.id from public.invoices i where i.tenant_id = (select tenant_a from fx))), 0, 'a tenant''s bill never links another tenant''s invoice');

-- 3. The managers' list -----------------------------------------------------------------------------------------------

create function pg_temp.queue(p_user uuid, p_state text default 'open') returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_till_bill_queue(%L, %L, %L)$q$, (select store_a1 from fx), p_state, pg_temp.at('2026-12-02 08:00')));
$$;
create temp table q1 as select pg_temp.queue((select manager_u from fx)) as r;
select is((select r -> 'counts' from q1), '{"open": 6, "checked": 0, "matched": 3, "pending": 0}'::jsonb, '"Cần xem · 6", "Khớp · 3"');
select is((select r ->> 'last_sync_at' from q1), to_jsonb(pg_temp.at('2026-12-02 02:10')) #>> '{}', 'with the store''s last sync (the nightly run of its account, which covered it)');
select is((select jsonb_array_length(r -> 'items') from q1), 6, 'the open list holds the six to look at');
select is((select x #>> '{invoice,difference}' from q1, jsonb_array_elements(r -> 'items') x where x ->> 'id' = pg_temp.bid('plus1001')::text), '1001',
  'an item says the iPOS net''s difference with the order');
select is((select x #>> '{later,reason}' from q1, jsonb_array_elements(r -> 'items') x where x ->> 'id' = pg_temp.bid('missing')::text), 'iPOS mất mạng',
  'and why a missing one was released');
select is((select x #>> '{captured,name}' from q1, jsonb_array_elements(r -> 'items') x where x ->> 'id' = pg_temp.bid('not_found')::text), 'Nhân viên Một',
  'and who typed it');
select is(jsonb_array_length(pg_temp.queue((select owner_u from fx), 'matched') -> 'items'), 3, 'the owner reads "Khớp"');
select is(jsonb_array_length(pg_temp.queue((select manager_u from fx), 'all') -> 'items'), 9, 'and "all" reads every bill');
select is(
  (select array_agg(coalesce(pg_temp.queue(u) ->> 'error', 'ok') order by i)
   from (values (1, (select staff_u from fx)), (2, (select manager_a2_u from fx)), (3, (select viewer_u from fx)), (4, (select owner_b_u from fx)),
                (5, pg_temp.c(11)), (6, null::uuid)) as x (i, u)),
  array['42501', '42501', '42501', '42501', '42501', '42501'],
  'staff, another store''s manager, a viewer, another tenant''s owner, a customer and anon are refused 42501');
select is(pg_temp.queue((select manager_u from fx), 'bogus') ->> 'error', '22023', 'another state is 22023');
set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', (select owner_b_u from fx), 'role', 'authenticated')::text, true);
select is((select count(*)::integer from public.order_till_bills where tenant_id = (select tenant_a from fx)), 0, 'RLS: another tenant''s owner reads none of A''s bills');
select set_config('request.jwt.claims', jsonb_build_object('sub', (select staff_u from fx), 'role', 'authenticated')::text, true);
select is((select count(*)::integer from public.order_till_bills), 0, 'staff read no bill row directly');
select set_config('request.jwt.claims', jsonb_build_object('sub', (select manager_u from fx), 'role', 'authenticated')::text, true);
select is((select count(*)::integer from public.order_till_bills where store_id = (select store_a1 from fx)), 9, 'the store''s manager reads its bills');
select set_config('request.jwt.claims', jsonb_build_object('sub', (select manager_a2_u from fx), 'role', 'authenticated')::text, true);
select is((select count(*)::integer from public.order_till_bills), 0, 'another store''s manager reads none');
select is((select count(*)::integer from public.order_till_bill_events), 0, 'nor their audit');
reset role;
select set_config('request.jwt.claims', '', true);

-- 4. Candidates for a wrong number ---------------------------------------------------------------------------------

select pg_temp.invoice('3999', 60000, 'completed', date '2026-12-01', '2026-12-01 10:21');
select pg_temp.invoice('3998', 60000, 'completed', date '2026-12-01', '2026-12-01 10:22', 'Tại quầy');
select pg_temp.invoice('3997', 60000, 'completed', date '2026-12-01', '2026-12-01 12:00');
select pg_temp.invoice('3996', 75000, 'completed', date '2026-12-01', '2026-12-01 10:23');
select pg_temp.invoice('3995', 60000, 'voided', date '2026-12-01', '2026-12-01 10:24');
create function pg_temp.cand(p_user uuid, p_k text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_till_bill_candidates(%L, %L)$q$, pg_temp.bid(p_k), pg_temp.at('2026-12-02 08:00')));
$$;
create temp table cand as select pg_temp.cand((select manager_u from fx), 'not_found') as r;
select is((select array_agg(x ->> 'receipt_no' order by ord) from cand, jsonb_array_elements(r -> 'candidates') with ordinality as t (x, ord)),
  array['3999'], 'candidates: the store''s invoices around the order''s time with its total and the Mini App source, not linked to another bill (another source, another total, a voided bill and one sold too late are left out)');
select is((select r #>> '{window,from}' from cand), to_jsonb(pg_temp.at('2026-12-01 09:55')) #>> '{}', 'the window starts 5 minutes before the order');
select is((select r ->> 'source' from cand), 'Mini App', 'with the store''s iPOS order source');
select is(pg_temp.cand((select staff_u from fx), 'not_found') ->> 'error', '42501', 'staff get no candidates');
select is(pg_temp.cand((select manager_a2_u from fx), 'not_found') ->> 'error', '42501', 'nor another store''s manager');

-- 5. Fix the number: the match runs again on the data already synced ------------------------------------------------

create function pg_temp.fix(p_user uuid, p_k text, p_no text, p_version integer default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_fix_till_bill(%L, %L, %s, %L)$q$, pg_temp.bid(p_k), p_no,
    coalesce(p_version, (select version from public.order_till_bills where id = pg_temp.bid(p_k))), pg_temp.at('2026-12-02 08:10')));
$$;
select is(pg_temp.fix((select manager_u from fx), 'not_found', 'A3999') ->> 'error', '22023', 'a malformed number is 22023');
select is(pg_temp.fix((select staff_u from fx), 'not_found', '3999') ->> 'error', '42501', 'staff cannot fix from the list');
select is(pg_temp.fix((select manager_a2_u from fx), 'not_found', '3999') ->> 'error', '42501', 'nor another store''s manager');
select is(pg_temp.outcome(pg_temp.fix((select manager_u from fx), 'not_found', '003001')), 'bill_no_taken', 'a number another order holds is bill_no_taken');
select is(pg_temp.outcome(pg_temp.fix((select manager_u from fx), 'not_found', '3999', 1)), 'conflict', 'a stale version is conflict');
create temp table fixed as select pg_temp.fix((select manager_u from fx), 'not_found', '3999') as r;
select is((select r ->> 'state' from fixed) || '|' || (select r #>> '{bill,match_state}' from fixed), 'fixed|matched', '"Lưu số mới": the bill matches at once, no iPOS call');
select is((select old_values ->> 'bill_no' || '>' || (new_values ->> 'bill_no') from public.order_till_bill_events where bill_id = pg_temp.bid('not_found') and action = 'fixed'),
  '003005>3999', 'the audit keeps the old and the new number');
select is(pg_temp.outcome(pg_temp.fix((select manager_u from fx), 'not_found', '3999')), 'replayed', 'the same number again is a replay');
select is(pg_temp.fix((select owner_u from fx), 'missing', '3997') #>> '{bill,match_state}', 'matched',
  'the owner gives the released order its number: its total becomes the order''s, and it matches');
select is((select bill_total::bigint from public.order_till_bills where order_id = pg_temp.m('missing')), 60000::bigint, 'with the order''s total');

-- 6. "Đã kiểm tra" ----------------------------------------------------------------------------------------------------

create function pg_temp.check(p_user uuid, p_k text, p_note text, p_stamps text default null, p_version integer default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_check_till_bill(%L, %L, %L, %s, %L)$q$, pg_temp.bid(p_k), p_note, p_stamps,
    coalesce(p_version, (select version from public.order_till_bills where id = pg_temp.bid(p_k))), pg_temp.at('2026-12-02 08:20')));
$$;
select is(
  (select array_agg(coalesce(pg_temp.check((select manager_u from fx), 'voided', n) ->> 'error', 'ok') order by i)
   from (values (1, ''), (2, repeat('a', 201)), (3, 'gọi 0912345678'), (4, null)) as x (i, n)),
  array['22023', '22023', '22023', '22023'], 'a note is 1 to 200 characters on one line without a phone number');
select is(pg_temp.check((select manager_u from fx), 'voided', 'Đã xem', 'maybe') ->> 'error', '22023', 'the stamps are confirm, reverse or null');
select is(pg_temp.check((select staff_u from fx), 'voided', 'Đã xem') ->> 'error', '42501', 'staff cannot check');
select is(pg_temp.outcome(pg_temp.check((select manager_u from fx), 'matched', 'Đã xem')), 'nothing_to_check', 'a matched bill has nothing to check');
select is(pg_temp.outcome(pg_temp.check((select manager_u from fx), 'voided', 'Đã xem', null, 1)), 'conflict', 'a stale version is conflict');
select is(pg_temp.outcome(pg_temp.check((select manager_u from fx), 'voided', 'Đã xem', 'confirm')), 'no_stamps', 'a visitor''s order has no stamps to decide');
create temp table chk as select pg_temp.check((select manager_u from fx), 'voided', repeat('a', 200)) as r;
select is((select r ->> 'state' from chk) || '|' || (select r #>> '{bill,match_state}' from chk) || '|' || (select r #>> '{bill,checked_state}' from chk),
  'checked|checked|voided', '"Đã kiểm tra" with a note of 200 characters: checked, from voided');
select is(pg_temp.outcome(pg_temp.check((select manager_u from fx), 'voided', repeat('a', 200))), 'replayed', 'the same note again is a replay');
select is(pg_temp.outcome(pg_temp.check((select manager_u from fx), 'voided', 'Khác')), 'already_checked', 'another note is already_checked');
select app.reconcile_order_bills((select tenant_a from fx), date '2026-12-01', pg_temp.at('2026-12-03 02:10'));
select is(pg_temp.ms('voided'), 'checked', 'the next nightly run finding the same problem leaves it checked');
update public.invoices set status = 'completed' where store_id = (select store_a1 from fx) and receipt_no = '3006';
select app.reconcile_order_bills((select tenant_a from fx), date '2026-12-01', pg_temp.at('2026-12-04 02:10'));
select is(pg_temp.ms('voided'), 'matched', 'an outcome that changed (the bill reopened on iPOS with the total) takes over');
select is(pg_temp.queue((select manager_u from fx)) -> 'counts', '{"open": 3, "checked": 0, "matched": 6, "pending": 0}'::jsonb, 'the counts follow');

-- 7. The photo, for a short signed link ------------------------------------------------------------------------------

select is(pg_temp.call((select manager_u from fx), format($q$select app.manager_till_bill_photo(%L)$q$, pg_temp.bid('plus1001'))) ->> 'refusal', 'no_photo',
  'a bill without a photo says so');
update public.order_till_bills set photo_bucket = 'ops-brand-1', photo_path = tenant_id || '/' || store_id || '/till-bill/' || order_id || '/abc.jpg', photo_hash = repeat('b', 64)
where id = pg_temp.bid('plus1001');
select is(pg_temp.call((select owner_u from fx), format($q$select app.manager_till_bill_photo(%L)$q$, pg_temp.bid('plus1001'))) #>> '{photo,signed_seconds}', '60',
  'the owner gets the place for a 60-second signed link');
select is(pg_temp.call((select staff_u from fx), format($q$select app.manager_till_bill_photo(%L)$q$, pg_temp.bid('plus1001'))) ->> 'error', '42501', 'staff do not');
select is(pg_temp.call((select manager_a2_u from fx), format($q$select app.manager_till_bill_photo(%L)$q$, pg_temp.bid('plus1001'))) ->> 'error', '42501',
  'nor another store''s manager');
update public.order_till_bills set photo_removed_at = now() where id = pg_temp.bid('plus1001');
select is(pg_temp.call((select manager_u from fx), format($q$select app.manager_till_bill_photo(%L)$q$, pg_temp.bid('plus1001'))) ->> 'refusal', 'photo_removed',
  'a photo deleted after 30 days says so');

-- 8. After every sync: first in the loyalty step, before the phone paths --------------------------------------------

create temp table c20 as select pg_temp.completed(20, '003020') as id;
create temp table i20 as select pg_temp.invoice('3020', 60000) as id;
update public.invoices set customer_phone = '0900334001' where id = (select id from i20);
create temp table rl as select app.reconcile_loyalty((select tenant_a from fx), date '2026-12-01', date '2026-12-01', pg_temp.at('2026-12-04 03:00')) as r;
select is((select match_state from public.order_till_bills where order_id = (select id from c20)), 'matched', 'the loyalty step after a sync matches the app orders'' bills first');
select is((select count(*)::integer from public.loyalty_ledger where invoice_id = (select id from i20) and entry_kind = 'earn'), 0,
  'so the phone on the invoice of an app order earns nothing on path A: the order''s bill holds it');
select is(app.loyalty_invoice_billed((select id from i20)), true, 'the invoice reads as already earned for every phone path');
select ok((select r ? 'till_bills_matched' from rl) and (select r ? 'a_earned' from rl), 'the step returns the bills'' counts beside the paths''');
select is(app.reconcile_loyalty((select tenant_b from fx), date '2026-12-01', date '2026-12-01', pg_temp.at('2026-12-04 03:00')) ->> 'skipped', 'no_active_programme',
  'a tenant without a programme is still skipped for loyalty ...');
select ok(app.reconcile_loyalty((select tenant_b from fx), date '2026-12-01', date '2026-12-01', pg_temp.at('2026-12-04 03:00')) ? 'till_bills_flagged',
  '... but its bills are matched');
select throws_ok($$select app.reconcile_loyalty((select tenant_a from fx), date '2026-10-01', date '2026-12-31', now())$$, '22023', null,
  'a range over 63 days is still 22023');
select ok(not has_function_privilege('authenticated', 'app.reconcile_order_bills(uuid, date, timestamptz)', 'execute')
  and has_function_privilege('service_role', 'app.reconcile_order_bills(uuid, date, timestamptz)', 'execute'),
  'the match is the jobs'' (service role), never a member''s');

select * from finish();
rollback;
