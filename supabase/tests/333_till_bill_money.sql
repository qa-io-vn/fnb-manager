-- 333: the money of the iPOS bill step outside the app: drawer, day, invoices, e-invoices, refunds (ADR-079).
begin;
select plan(29);

-- Fixture (synthetic): tenant A with store A1 (till iPOS, the bill step required, delivery zone free) and store A2
-- (native till), brand A over both; tenant B with store B1 (iPOS, the bill step) and brand B. Staff, a second staff
-- member and a manager of A1, staff and a manager of A2, an owner, a viewer, tenant B's owner and staff. Customers 1 to 10
-- of tenant A joined the phone programme (members), 11 to 20 are visitors; customer 21 belongs to tenant B.
create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000333001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000333002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000333001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000333002'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000333001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000333002'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000333009'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000333001'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000333002'::uuid as brand_b,
  '99999999-9999-4999-8999-000000333001'::uuid as app_a,
  '99999999-9999-4999-8999-000000333002'::uuid as app_b,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000333001'::uuid as programme_a,
  'eeeeeeee-eeee-4eee-8eee-000000333001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000333002'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000333003'::uuid as staff2_u,
  'eeeeeeee-eeee-4eee-8eee-000000333004'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000333005'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000333006'::uuid as manager_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000333007'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000333008'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000333009'::uuid as staff_b_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333051'), ('item', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333052'), ('s30', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333053'),
  ('cat_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333054'), ('item_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333055'), ('s30_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333056'),
  ('zone_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333061'), ('zone_a2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333062'), ('zone_b1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333063'),
  ('r_staff', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333071'), ('r_staff2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333072'), ('r_manager', 'aaaaaaaa-aaaa-4aaa-8aaa-000000333073');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000003331' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 21) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'till-bill-333-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all select staff_u, null from fx union all select staff2_u, null from fx union all
  select manager_u, null from fx union all select staff_a2_u, null from fx union all select manager_a2_u, null from fx union all
  select viewer_u, null from fx union all select owner_b_u, null from fx union all select staff_b_u, null from fx union all
  select c.u, case when c.n = 21 then fx.tenant_b else fx.tenant_a end from custs c, fx
) u;
insert into public.tenants (id, slug, name)
select tenant_a, 'till-bill-333-a', 'Till bill 333 A' from fx union all
select tenant_b, 'till-bill-333-b', 'Till bill 333 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'till-bill-333-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'till-bill-333-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 't333-a1', 'tb-333-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 't333-a2', 'tb-333-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 't333-b1', 'tb-333-9', 'Synthetic store B1')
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
select app_a, tenant_a, brand_a, 'synthetic-333-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-333-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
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
select t.id, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-333', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07'
from (select tenant_a as id from fx union all select tenant_b from fx) t;
insert into public.loyalty_programmes (id, tenant_id, name, starts_on, notification_decision, status, welcome_stamps, stamp_min_bill_amount, point_unit_amount, points_per_unit)
select programme_a, tenant_a, 'Thẻ tích dấu', date '2026-11-01', 'below_threshold'::public.loyalty_notification_decision, 'active'::public.loyalty_programme_status, 0, 30000, 10000, 1 from fx;
insert into ids
select 'customer_' || n, app.loyalty_customer_for_phone(fx.tenant_a, '0900333' || lpad(n::text, 3, '0'), timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into ids
select 'member_' || n, app.loyalty_join(fx.tenant_a, pg_temp.id('customer_' || n), 'mini_app', fx.store_a1, fx.brand_a, 'syn-zalo-333-' || n, timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select case when c.n = 21 then fx.tenant_b else fx.tenant_a end, case when c.n = 21 then fx.app_b else fx.app_a end, 'syn-zalo-333-' || c.n, c.u,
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
create function pg_temp.place(p_n integer, p_type text default 'delivery', p_qty integer default 2, p_store text default 'tb-333-1',
  p_at text default '2026-12-01 10:00') returns jsonb language sql as $$
  select pg_temp.call(pg_temp.c(p_n), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', p_store, 'type', p_type, 'payment', 'counter',
      'lines', jsonb_build_array(jsonb_build_object('size', case when p_store = 'tb-333-9' then pg_temp.id('s30_b') else pg_temp.id('s30') end, 'qty', p_qty)),
      'expected_total', 30000 * p_qty + case when p_store = 'tb-333-2' and p_type = 'delivery' then 15000 else 0 end)
      || case when p_type = 'delivery' then jsonb_build_object('delivery', jsonb_build_object(
        'zone', case p_store when 'tb-333-2' then pg_temp.id('zone_a2') when 'tb-333-9' then pg_temp.id('zone_b1') else pg_temp.id('zone_a1') end,
        'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử', 'receiver_phone', '0912345678', 'policy_version', 'pn-333')) else '{}'::jsonb end,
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
create function pg_temp.ready(p_n integer, p_type text default 'delivery', p_store text default 'tb-333-1') returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.oid(pg_temp.place(p_n, p_type, 2, p_store));
  v_staff uuid := case p_store when 'tb-333-2' then (select staff_a2_u from fx) when 'tb-333-9' then (select staff_b_u from fx) else (select staff_u from fx) end;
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
  select s.tenant_id, s.id, s.pos_account_id, 'syn-333-' || p_no || '-' || p_status || '-' || p_date, p_no, pg_temp.at(p_at), p_date, p_source,
    p_net, p_net, p_net, p_status::public.invoice_status
  from public.stores s where s.id = coalesce(p_store, (select store_a1 from fx))
  returning id;
$$;

-- the brand's e-invoice provider is on (the mock, sandbox): a native order paid gets a sale e-invoice, an order of the
-- step never does; staff of A1 work a shift with 200,000 in the drawer
insert into public.einvoice_providers (tenant_id, brand_id, store_id, adapter, mode, secret_name, settings)
select tenant_a, brand_a, null, 'mock', 'sandbox', 'EINVOICE_KEY_BRAND_1',
  '{"seller_tax_code": "0312345678", "template": "2", "series": "C26MAA", "vat_rate": "none"}'::jsonb from fx;
insert into public.staff_shifts (tenant_id, store_id, user_id, business_date, clock_in_at, opening_cash)
select tenant_a, store_a1, staff_u, date '2026-12-01', timestamptz '2026-12-01 07:00+07', 200000 from fx;

-- 1. An order of the step completes: no native invoice, no e-invoice, no native stamps ---------------------------

create temp table c1 as select pg_temp.completed(1, '002001') as id;
select is(pg_temp.st((select id from c1)), 'completed', 'a delivery of the step is delivered, its bill saved and its money taken for iPOS');
select is((select count(*)::integer from public.invoices where external_id = 'native-' || (select id from c1)), 0, 'it writes no native invoice: its sale is the iPOS invoice');
select is((select count(*)::integer from app.native_analytics_pending p where p.tenant_id = (select tenant_a from fx)), 0, 'and marks no day of native sales facts');
select is((select count(*)::integer from public.e_invoices where order_id = (select id from c1)), 0, 'nor an e-invoice: iPOS issues it');
select is(pg_temp.call((select staff_u from fx), format($q$select app.counter_order_einvoice(%L)$q$, (select id from c1))) ->> 'state', 'till',
  'the counter''s pill reads till');
select is(app.einvoice_request_refusal((select o from public.orders o where o.id = (select id from c1)), pg_temp.at('2026-12-01 11:00')), 'invoice_by_till',
  'a company invoice is asked of iPOS, never of the app');
select is((select count(*)::integer from public.stamp_entries where order_id = (select id from c1)), 0, 'the Zalo-account card earns nothing on it (one card: the phone programme)');
select is((select count(*)::integer from public.stamp_cards c join app.customer_logins l on l.id = c.customer_login_id where l.user_id = pg_temp.c(1)), 0,
  'not even a card is opened for it');

create temp table n1 as select pg_temp.oid(pg_temp.place(14, 'delivery', 2, 'tb-333-2')) as id;
select pg_temp.act((select staff_a2_u from fx), (select id from n1), 'start', null, '2026-12-01 10:05');
select pg_temp.act((select staff_a2_u from fx), (select id from n1), 'done', null, '2026-12-01 10:15');
select pg_temp.dact((select staff_a2_u from fx), (select id from n1), 'out_for_delivery', null, '2026-12-01 10:20');
select pg_temp.pay((select staff_a2_u from fx), (select id from n1), 'cash', '2026-12-01 10:40');
select pg_temp.dact((select staff_a2_u from fx), (select id from n1), 'delivered', null, '2026-12-01 10:45');
select is((select count(*)::integer from public.invoices where external_id = 'native-' || (select id from n1)), 1, 'regression: a native delivery writes its invoice');
select is((select count(*)::integer from public.e_invoices where order_id = (select id from n1) and kind = 'sale'), 1, 'regression: and queues its sale e-invoice');
select is((select count(*)::integer from public.stamp_entries where order_id = (select id from n1) and kind = 'order_earned'), 1, 'regression: and earns on the Zalo-account card');

-- 2. The drawer ----------------------------------------------------------------------------------------------------

create temp table c2 as select pg_temp.completed(2, '002002', 60000, 'takeaway') as id;
select is((select settled_in || ':' || method || ':' || amount::bigint from public.order_payments where order_id = (select id from c2)), 'till:cash:60000',
  'the takeaway''s cash was taken for iPOS by staff on shift');
select is(app.shift_cash_flow((select s from public.staff_shifts s where s.store_id = (select store_a1 from fx) and s.user_id = (select staff_u from fx)), pg_temp.at('2026-12-01 23:00')),
  0::numeric, 'none of it is in the drawer: the expected cash is the opening cash');
create temp table rec as select pg_temp.call((select manager_u from fx), format($q$select app.staff_shift_reconciliation(%L, %L)$q$,
  (select id from public.staff_shifts where store_id = (select store_a1 from fx) and user_id = (select staff_u from fx)), pg_temp.at('2026-12-01 23:00'))) as r;
select is((select r #> '{reconciliation,cash_sales}' from rec), '{"count": 0, "total": 0}'::jsonb, 'the shift''s reconciliation counts no cash sale');
select is((select r #>> '{reconciliation,expected_cash}' from rec), '200000', 'expects the opening cash');
select is((select r #> '{reconciliation,not_in_drawer,till}' from rec), '{"count": 2, "total": 120000}'::jsonb,
  'and lists the money the person took for iPOS bills, not in the drawer');
select is(pg_temp.call((select staff_u from fx), format($q$select app.staff_clock_out(200000, %L)$q$, pg_temp.at('2026-12-01 23:00'))) ->> 'state', 'closed',
  'a blind count of the opening cash closes the shift: the iPOS money never entered it');

-- 3. The day -------------------------------------------------------------------------------------------------------

create temp table open1 as select pg_temp.ready(3) as id;
select pg_temp.pay((select staff_u from fx), (select id from open1), 'transfer', '2026-12-01 11:00');
create temp table day1 as select pg_temp.call((select manager_u from fx), format($q$select app.manager_day_reconciliation(%L, '2026-12-01', %L)$q$,
  (select store_a1 from fx), pg_temp.at('2026-12-01 23:30'))) as r;
select is((select r ->> 'revenue' from day1), '0', 'the day''s app revenue at a store of the step is 0: its sales are iPOS''s');
select is((select r ->> 'paid_not_completed' from day1), '0', 'money taken for iPOS on an open order is not the app''s either');
select is((select r -> 'till_bill' from day1),
  '{"linked": {"net": 0, "count": 0}, "completed": 2, "waiting_ipos": {"count": 2, "total": 120000}, "collected_for_ipos": 180000}'::jsonb,
  'the day shows the completed orders waiting for iPOS (chờ iPOS) and the money collected for it');
select is((select r ->> 'matched' from day1), 'true', 'and still matches: nothing of the app''s is missing');
select pg_temp.invoice('2001', 60000);
select app.reconcile_order_bills((select tenant_a from fx), date '2026-12-01', pg_temp.at('2026-12-02 02:10'));
select is(pg_temp.call((select manager_u from fx), format($q$select app.manager_day_reconciliation(%L, '2026-12-01', %L)$q$,
    (select store_a1 from fx), pg_temp.at('2026-12-02 02:30'))) -> 'till_bill',
  '{"linked": {"net": 60000, "count": 1}, "completed": 2, "waiting_ipos": {"count": 1, "total": 60000}, "collected_for_ipos": 180000}'::jsonb,
  'once the nightly sync links its invoice, the order is iPOS''s sale (linked), the other still waits');
select is(pg_temp.call((select manager_a2_u from fx), format($q$select app.manager_day_reconciliation(%L, '2026-12-01', %L)$q$,
    (select store_a2 from fx), pg_temp.at('2026-12-01 23:30'))) ->> 'revenue', '75000', 'regression: a native store''s revenue is its native invoices');
select is(pg_temp.call((select manager_a2_u from fx), format($q$select app.manager_day_reconciliation(%L, '2026-12-01', %L)$q$,
    (select store_a2 from fx), pg_temp.at('2026-12-01 23:30'))) #> '{till_bill,completed}', '0'::jsonb, 'with no order of the step');

-- 4. No refund and no online payment of iPOS money ----------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.call((select manager_u from fx), format($q$select app.counter_refund(%L, 60000, 'Khách trả lại', %L)$q$,
    (select id from c1), pg_temp.at('2026-12-01 12:00')))), 'settled_at_till', 'a refund of an order of the step is refused: it is refunded on iPOS');
select is((select count(*)::integer from public.order_refunds r join public.orders o on o.id = r.order_id where o.till_bill), 0, 'nothing was written');
select is(app.checkout_begin(jsonb_build_object('user_id', (select staff_u from fx), 'order_id', (select id from open1), 'method', 'vietqr', 'for', 'counter',
    'idempotency_key', 'till-bill-333-a'), pg_temp.at('2026-12-01 11:01')) ->> 'refusal', 'settled_at_till',
  'the counter''s VietQR is refused for an order of the step: a transfer at the door goes to the shop''s own account');
select is(app.checkout_begin(jsonb_build_object('user_id', pg_temp.c(3), 'order_id', (select id from open1), 'method', 'zalo_checkout', 'for', 'customer',
    'idempotency_key', 'till-bill-333-b'), pg_temp.at('2026-12-01 11:01')) ->> 'refusal', 'settled_at_till', 'and so is an online payment by its customer');
select is((select count(*)::integer from public.order_payments where order_id = (select id from open1) and status = 'pending'), 0, 'no attempt was opened');

select * from finish();
rollback;
