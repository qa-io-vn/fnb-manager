-- 330: the iPOS bill step's switch and the audit of the native checks (ADR-079).
begin;
select plan(63);

-- Fixture (synthetic): tenant A with store A1 (till iPOS, the bill step required, delivery zone free) and store A2
-- (native till), brand A over both; tenant B with store B1 (iPOS, the bill step) and brand B. Staff, a second staff
-- member and a manager of A1, staff and a manager of A2, an owner, a viewer, tenant B's owner and staff. Customers 1 to 10
-- of tenant A joined the phone programme (members), 11 to 20 are visitors; customer 21 belongs to tenant B.
create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000330001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000330002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000330001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000330002'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000330001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000330002'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000330009'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000330001'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000330002'::uuid as brand_b,
  '99999999-9999-4999-8999-000000330001'::uuid as app_a,
  '99999999-9999-4999-8999-000000330002'::uuid as app_b,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000330001'::uuid as programme_a,
  'eeeeeeee-eeee-4eee-8eee-000000330001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000330002'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000330003'::uuid as staff2_u,
  'eeeeeeee-eeee-4eee-8eee-000000330004'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000330005'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000330006'::uuid as manager_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000330007'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000330008'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000330009'::uuid as staff_b_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330051'), ('item', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330052'), ('s30', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330053'),
  ('cat_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330054'), ('item_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330055'), ('s30_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330056'),
  ('zone_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330061'), ('zone_a2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330062'), ('zone_b1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330063'),
  ('r_staff', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330071'), ('r_staff2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330072'), ('r_manager', 'aaaaaaaa-aaaa-4aaa-8aaa-000000330073');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000003301' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 21) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'till-bill-330-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all select staff_u, null from fx union all select staff2_u, null from fx union all
  select manager_u, null from fx union all select staff_a2_u, null from fx union all select manager_a2_u, null from fx union all
  select viewer_u, null from fx union all select owner_b_u, null from fx union all select staff_b_u, null from fx union all
  select c.u, case when c.n = 21 then fx.tenant_b else fx.tenant_a end from custs c, fx
) u;
insert into public.tenants (id, slug, name)
select tenant_a, 'till-bill-330-a', 'Till bill 330 A' from fx union all
select tenant_b, 'till-bill-330-b', 'Till bill 330 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'till-bill-330-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'till-bill-330-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 't330-a1', 'tb-330-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 't330-a2', 'tb-330-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 't330-b1', 'tb-330-9', 'Synthetic store B1')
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
select app_a, tenant_a, brand_a, 'synthetic-330-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-330-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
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
select t.id, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-330', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07'
from (select tenant_a as id from fx union all select tenant_b from fx) t;
insert into public.loyalty_programmes (id, tenant_id, name, starts_on, notification_decision, status, welcome_stamps, stamp_min_bill_amount, point_unit_amount, points_per_unit)
select programme_a, tenant_a, 'Thẻ tích dấu', date '2026-11-01', 'below_threshold'::public.loyalty_notification_decision, 'active'::public.loyalty_programme_status, 0, 30000, 10000, 1 from fx;
insert into ids
select 'customer_' || n, app.loyalty_customer_for_phone(fx.tenant_a, '0900330' || lpad(n::text, 3, '0'), timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into ids
select 'member_' || n, app.loyalty_join(fx.tenant_a, pg_temp.id('customer_' || n), 'mini_app', fx.store_a1, fx.brand_a, 'syn-zalo-330-' || n, timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select case when c.n = 21 then fx.tenant_b else fx.tenant_a end, case when c.n = 21 then fx.app_b else fx.app_a end, 'syn-zalo-330-' || c.n, c.u,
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
create function pg_temp.place(p_n integer, p_type text default 'delivery', p_qty integer default 2, p_store text default 'tb-330-1',
  p_at text default '2026-12-01 10:00') returns jsonb language sql as $$
  select pg_temp.call(pg_temp.c(p_n), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', p_store, 'type', p_type, 'payment', 'counter',
      'lines', jsonb_build_array(jsonb_build_object('size', case when p_store = 'tb-330-9' then pg_temp.id('s30_b') else pg_temp.id('s30') end, 'qty', p_qty)),
      'expected_total', 30000 * p_qty + case when p_store = 'tb-330-2' and p_type = 'delivery' then 15000 else 0 end)
      || case when p_type = 'delivery' then jsonb_build_object('delivery', jsonb_build_object(
        'zone', case p_store when 'tb-330-2' then pg_temp.id('zone_a2') when 'tb-330-9' then pg_temp.id('zone_b1') else pg_temp.id('zone_a1') end,
        'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử', 'receiver_phone', '0912345678', 'policy_version', 'pn-330')) else '{}'::jsonb end,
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
create function pg_temp.ready(p_n integer, p_type text default 'delivery', p_store text default 'tb-330-1') returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.oid(pg_temp.place(p_n, p_type, 2, p_store));
  v_staff uuid := case p_store when 'tb-330-2' then (select staff_a2_u from fx) when 'tb-330-9' then (select staff_b_u from fx) else (select staff_u from fx) end;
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
  select s.tenant_id, s.id, s.pos_account_id, 'syn-330-' || p_no || '-' || p_status || '-' || p_date, p_no, pg_temp.at(p_at), p_date, p_source,
    p_net, p_net, p_net, p_status::public.invoice_status
  from public.stores s where s.id = coalesce(p_store, (select store_a1 from fx))
  returning id;
$$;

-- 1. Schema ----------------------------------------------------------------------------------------------------------

select has_table('public', 'order_till_bills', 'order_till_bills exists');
select has_table('public', 'order_till_bill_events', 'order_till_bill_events exists');
select col_not_null('public', 'store_ordering_settings', 'till_bill', 'store_ordering_settings.till_bill is not null');
select col_default_is('public', 'store_ordering_settings', 'till_bill', 'off', 'the bill step is off by default');
select col_default_is('public', 'orders', 'till_bill', 'false', 'an order is not of the bill step by default');
select col_default_is('public', 'order_payments', 'settled_in', 'app', 'a payment is the app''s by default');
select ok((select relrowsecurity from pg_class where oid = 'public.order_till_bills'::regclass)
  and (select relrowsecurity from pg_class where oid = 'public.order_till_bill_events'::regclass), 'both tables have row-level security');
select ok(not has_column_privilege('authenticated', 'public.store_ordering_settings', 'till_bill', 'update')
  and not has_column_privilege('authenticated', 'public.store_ordering_settings', 'till_bill', 'insert')
  and not has_column_privilege('authenticated', 'public.store_ordering_settings', 'till_source', 'update'),
  'no member writes the step or its source directly: only set_store_till_bill');
select ok(not has_table_privilege('authenticated', 'public.order_till_bills', 'insert') and not has_table_privilege('authenticated', 'public.order_till_bills', 'update')
  and not has_table_privilege('authenticated', 'public.order_till_bills', 'delete') and not has_table_privilege('anon', 'public.order_till_bills', 'select'),
  'nobody writes a bill directly; anon reads nothing');
select throws_ok($$update public.store_ordering_settings set till_bill = 'required' where store_id = (select store_a2 from fx)$$, '23514', null,
  'the step is refused on a native store, for every writer');
select throws_ok($$update public.store_ordering_settings set till_bill = 'sometimes' where store_id = (select store_a1 from fx)$$, '23514', null,
  'the step is off or required');

-- 2. The switch: an owner with every store ------------------------------------------------------------------------

select is(pg_temp.call((select owner_u from fx), format($q$select app.set_store_till_bill(%L, 'off', null)$q$, (select store_a1 from fx))) ->> 'till_bill', 'off',
  'an owner with every store switches the step off');
select is(app.ordering_state((select store_a1 from fx), null, pg_temp.at('2026-12-01 10:00')) ->> 'reason', 'ordering_off',
  'an iPOS store without the step takes no order');
select is(pg_temp.call((select owner_u from fx), format($q$select app.set_store_till_bill(%L, 'required', 'Mini App')$q$, (select store_a1 from fx))),
  jsonb_build_object('store_id', (select store_a1 from fx), 'till_mode', 'ipos', 'till_bill', 'required', 'till_source', 'Mini App', 'ordering_enabled', true),
  'and on again, with the iPOS order source of app orders');
select is(pg_temp.call((select owner_u from fx), format($q$select app.set_store_till_bill(%L, 'required', %L)$q$, (select store_a1 from fx), repeat('x', 60))) ->> 'till_source',
  repeat('x', 60), 'a source of 60 characters is kept');
select is(pg_temp.call((select owner_u from fx), format($q$select app.set_store_till_bill(%L, 'required', %L)$q$, (select store_a1 from fx), repeat('x', 61))) ->> 'error',
  '22023', 'a source of 61 characters is 22023');
select is(pg_temp.call((select owner_u from fx), format($q$select app.set_store_till_bill(%L, 'maybe', null)$q$, (select store_a1 from fx))) ->> 'error',
  '22023', 'another mode is 22023');
select is(pg_temp.call((select owner_u from fx), format($q$select app.set_store_till_bill(%L, 'required', null)$q$, (select store_a2 from fx))) ->> 'error',
  '22023', 'a native store is 22023: the step is for a store whose till is iPOS');
select is(pg_temp.call((select owner_u from fx), format($q$select app.set_store_till_bill(%L, 'off', null)$q$, (select store_a2 from fx))) ->> 'till_bill',
  'off', 'turning it off on a native store changes nothing');
select is(
  (select array_agg(coalesce(pg_temp.call(u, format($q$select app.set_store_till_bill(%L, 'required', 'Mini App')$q$, (select store_a1 from fx))) ->> 'error', 'ok') order by o)
   from (values (1, (select manager_u from fx)), (2, (select staff_u from fx)), (3, (select viewer_u from fx)), (4, (select owner_b_u from fx)),
                (5, pg_temp.c(1)), (6, (select manager_a2_u from fx))) as x (o, u)),
  array['42501', '42501', '42501', '42501', '42501', '42501'],
  'a manager, staff, a viewer, another tenant''s owner, a customer and another store''s manager are refused 42501');
select is(pg_temp.call(null, format($q$select app.set_store_till_bill(%L, 'off', null)$q$, (select store_a1 from fx))) ->> 'error', '42501', 'anon is refused 42501');
select is((select till_bill || ':' || till_source from public.store_ordering_settings where store_id = (select store_a1 from fx)), 'required:' || repeat('x', 60),
  'the refused calls changed nothing');
savepoint native_switch;
select is(pg_temp.call((select owner_u from fx), format($q$select app.set_store_till_mode(%L, 'native')$q$, (select store_a1 from fx))) ->> 'till_mode', 'native',
  'switching the store to native ...');
select is((select till_bill from public.store_ordering_settings where store_id = (select store_a1 from fx)), 'off', '... turns its bill step off');
rollback to savepoint native_switch;

-- 3. The audit of till_mode = 'native': ordering, menu, delivery, placement ---------------------------------------

select is(
  (select jsonb_build_object('accepting', s -> 'accepting', 'till_mode', s -> 'till_mode', 'till_bill', s -> 'till_bill', 'payment_methods', s -> 'payment_methods')
   from (select app.ordering_state((select store_a1 from fx), null, pg_temp.at('2026-12-01 10:00')) as s) x),
  '{"accepting": true, "till_mode": "ipos", "till_bill": "required", "payment_methods": ["counter"]}'::jsonb,
  'ordering_state: an iPOS store with the step takes orders, paid at the counter only');
update public.store_ordering_settings set payment_methods = array['counter', 'vietqr'] where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), null, pg_temp.at('2026-12-01 10:00')) -> 'payment_methods', '["counter"]'::jsonb,
  'an online method listed on the store is never offered with the step');
select is(
  (select jsonb_build_object('accepting', s -> 'accepting', 'till_mode', s -> 'till_mode', 'till_bill', s -> 'till_bill', 'payment_methods', s -> 'payment_methods')
   from (select app.ordering_state((select store_a2 from fx), null, pg_temp.at('2026-12-01 10:00')) as s) x),
  '{"accepting": true, "till_mode": "native", "till_bill": "off", "payment_methods": ["counter", "vietqr"]}'::jsonb,
  'regression: a native store''s ordering state is as before');
select is(app.ordering_state((select store_a1 from fx), 'delivery', pg_temp.at('2026-12-01 06:00')) ->> 'reason', 'closed_now',
  'the hours still hold for a store of the step');
select ok(jsonb_array_length((pg_temp.call(pg_temp.c(1), format($q$select app.customer_menu('tb-330-1', 'delivery', %L)$q$, pg_temp.at('2026-12-01 10:00')))) -> 'categories') = 1,
  'customer_menu lists the items of a store of the step');
select is(pg_temp.call(pg_temp.c(1), format($q$select app.customer_menu('tb-330-1', null, %L)$q$, pg_temp.at('2026-12-01 10:00'))) #>> '{delivery,offered}', 'true',
  'delivery is offered at a store of the step');
select is(pg_temp.call(pg_temp.c(1), format($q$select app.customer_menu_version('tb-330-1', %L)$q$, pg_temp.at('2026-12-01 10:00'))) #>> '{ordering,accepting}', 'true',
  'customer_menu_version answers its ordering state');
savepoint step_off;
update public.store_ordering_settings set till_bill = 'off' where store_id = (select store_a1 from fx);
select is(jsonb_array_length((pg_temp.call(pg_temp.c(1), format($q$select app.customer_menu('tb-330-1', null, %L)$q$, pg_temp.at('2026-12-01 10:00')))) -> 'categories'), 0,
  'without the step an iPOS store''s menu lists no orderable item, as before');
select is(app.delivery_offered((select store_a1 from fx)), false, 'and offers no delivery');
select is(pg_temp.outcome(pg_temp.place(1)), 'ordering_off', 'and takes no order');
rollback to savepoint step_off;

create temp table p1 as select pg_temp.place(1, 'delivery') as r;
select is((select r ->> 'state' from p1), 'placed', 'a delivery is placed at a store of the step, paid at the door');
select is((select till_bill from public.orders where id = (select pg_temp.oid(r) from p1)), true, 'the order carries the step');
select is((select r #>> '{order,till_bill_required}' from p1), 'true', 'the customer''s answer says the order is rung up on iPOS');
select is((select r #>> '{order,till_bill}' from p1), null, 'the customer never reads the bill itself');
create temp table p2 as select pg_temp.place(11, 'takeaway') as r;
select is((select r #>> '{order,status}' from p2), 'accepted', 'a takeaway paid at the counter is taken at a store of the step (paid at the till)');
select is(pg_temp.outcome(pg_temp.place(12, 'takeaway', 2, 'tb-330-2')), 'payment_not_allowed', 'regression: a native takeaway still needs an online payment');
select is(
  pg_temp.outcome(pg_temp.call(pg_temp.c(13), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', 'tb-330-1', 'type', 'takeaway', 'payment', 'vietqr',
      'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 1)), 'expected_total', 30000), pg_temp.at('2026-12-01 10:00')))),
  'payment_not_allowed', 'an online payment is refused at a store of the step, even listed on the store');
create temp table p3 as select pg_temp.place(14, 'delivery', 2, 'tb-330-2') as r;
select is((select till_bill from public.orders where id = (select pg_temp.oid(r) from p3)), false, 'regression: a native delivery is not of the step');
select is((select r #>> '{order,total}' from p3), '75000', 'regression: a native delivery keeps its fee');
create temp table p4 as select pg_temp.place(21, 'delivery', 2, 'tb-330-9') as r;
select is((select till_bill from public.orders where id = (select pg_temp.oid(r) from p4)), true, 'tenant B''s store of the step flags its order too');

-- the decisions kept native-only: the counter's own orders and the Zalo-account card's member code
select is(pg_temp.outcome(pg_temp.call((select staff_u from fx), format($q$select app.counter_create_order(%L, %L::jsonb)$q$, (select store_a1 from fx),
    jsonb_build_object('request_id', gen_random_uuid(), 'type', 'takeaway', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 1)), 'expected_total', 30000)))),
  'not_native', 'counter_create_order stays native-only: a walk-in at an iPOS store is rung up on iPOS');
select is(pg_temp.outcome(pg_temp.call((select staff_u from fx), format($q$select app.counter_member_lookup(%L, '12345674')$q$, (select store_a1 from fx)))),
  'not_native', 'the Zalo-account card''s member code stays native-only: the phone programme is the one card');

-- the step is the order's own: switching the store off later leaves it on the order
update public.store_ordering_settings set till_bill = 'off' where store_id = (select store_a1 from fx);
select is((select till_bill from public.orders where id = (select pg_temp.oid(r) from p1)), true, 'an order keeps the step it was placed under');
update public.store_ordering_settings set till_bill = 'required' where store_id = (select store_a1 from fx);

-- 4. What the counter and the customer read -----------------------------------------------------------------------

create temp table board as select pg_temp.call((select staff_u from fx), format($q$select app.counter_board(%L, 0, %L)$q$, (select store_a1 from fx), pg_temp.at('2026-12-01 10:01'))) as r;
select is((select r #>> '{counts,till_bill_missing}' from board), '2', 'the board counts the open orders of the step without a bill');
select is((select x #>> '{till_bill,state}' from board, jsonb_array_elements(r -> 'orders') x where x ->> 'id' = (select pg_temp.oid(r) from p1)::text), 'missing',
  'each order of the step carries its bill: missing ("Chưa nhập iPOS")');
select is((select x #>> '{till_bill,version}' from board, jsonb_array_elements(r -> 'orders') x where x ->> 'id' = (select pg_temp.oid(r) from p1)::text), '0',
  'with version 0 before the first save');
select is((select x #>> '{till_bill,editable_until}' from board, jsonb_array_elements(r -> 'orders') x where x ->> 'id' = (select pg_temp.oid(r) from p1)::text),
  to_jsonb(pg_temp.at('2026-12-02 00:00')) #>> '{}', 'staff may edit until the end of the business day');
select is(pg_temp.call((select staff_a2_u from fx), format($q$select app.counter_board(%L, 0, %L)$q$, (select store_a2 from fx), pg_temp.at('2026-12-01 10:01'))) #>> '{counts,till_bill_missing}',
  '0', 'regression: a native store has none');
select is(
  (select x -> 'till_bill' from jsonb_array_elements(pg_temp.call((select staff_a2_u from fx), format($q$select app.counter_board(%L, 0, %L)$q$, (select store_a2 from fx), pg_temp.at('2026-12-01 10:01'))) -> 'orders') x limit 1),
  'null'::jsonb, 'regression: a native order carries no bill');
select is(pg_temp.call(pg_temp.c(1), format($q$select app.customer_order(%L, %L)$q$, (select pg_temp.oid(r) from p1), pg_temp.at('2026-12-01 10:01'))) #> '{order,stamps}',
  '{"card": "phone", "state": "waiting", "member": true, "stamps": 0}'::jsonb, 'a member''s order: its stamps come to the phone programme after delivery and the bill');
select is(pg_temp.call(pg_temp.c(11), format($q$select app.customer_order(%L, %L)$q$, (select pg_temp.oid(r) from p2), pg_temp.at('2026-12-01 10:01'))) #>> '{order,stamps,state}',
  'not_member', 'a visitor''s order says the customer is not a member');
select is(pg_temp.call(pg_temp.c(14), format($q$select app.customer_order(%L, %L)$q$, (select pg_temp.oid(r) from p3), pg_temp.at('2026-12-01 10:01'))) #> '{order,stamps}',
  'null'::jsonb, 'regression: a native order has no such stamps line');
select is(pg_temp.call(pg_temp.c(2), format($q$select app.customer_order(%L, %L)$q$, (select pg_temp.oid(r) from p1), pg_temp.at('2026-12-01 10:01'))) ->> 'refusal',
  'unknown_order', 'another customer reads the order as unknown');

-- 5. Regression: a native delivery leaves without any bill -----------------------------------------------------------

create temp table n1 as select pg_temp.ready(15, 'delivery', 'tb-330-2') as id;
select is(pg_temp.dact((select staff_a2_u from fx), (select id from n1), 'out_for_delivery', null, '2026-12-01 10:25') #>> '{order,status}', 'out_for_delivery',
  'regression: "Bắt đầu giao" of a native delivery needs no bill');
select is(pg_temp.outcome(pg_temp.call((select staff_a2_u from fx), format($q$select app.counter_save_till_bill(%L, '1', 75000, null, null, null, 0, %L)$q$,
    (select id from n1), pg_temp.at('2026-12-01 10:26')))), 'not_till_bill', 'a native order takes no bill');
select is(pg_temp.pay((select staff_a2_u from fx), (select id from n1)) #>> '{order,payment_status}', 'paid', 'regression: the native cash payment, on a shift');
select is((select settled_in from public.order_payments where order_id = (select id from n1)), 'app', 'is the app''s money');
select is(pg_temp.dact((select staff_a2_u from fx), (select id from n1), 'delivered', null, '2026-12-01 10:55') #>> '{order,status}', 'completed', 'and the native delivery completes');
select is((select count(*)::integer from public.invoices where external_id = 'native-' || (select id from n1)), 1, 'regression: a native order writes its native invoice');

select * from finish();
rollback;
