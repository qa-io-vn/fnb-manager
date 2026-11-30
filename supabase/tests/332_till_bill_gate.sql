-- 332: the gate of the iPOS bill step, Nhập sau and the money settled at the till (ADR-079).
begin;
select plan(50);

-- Fixture (synthetic): tenant A with store A1 (till iPOS, the bill step required, delivery zone free) and store A2
-- (native till), brand A over both; tenant B with store B1 (iPOS, the bill step) and brand B. Staff, a second staff
-- member and a manager of A1, staff and a manager of A2, an owner, a viewer, tenant B's owner and staff. Customers 1 to 10
-- of tenant A joined the phone programme (members), 11 to 20 are visitors; customer 21 belongs to tenant B.
create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000332001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000332002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000332001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000332002'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000332001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000332002'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000332009'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000332001'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000332002'::uuid as brand_b,
  '99999999-9999-4999-8999-000000332001'::uuid as app_a,
  '99999999-9999-4999-8999-000000332002'::uuid as app_b,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000332001'::uuid as programme_a,
  'eeeeeeee-eeee-4eee-8eee-000000332001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000332002'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000332003'::uuid as staff2_u,
  'eeeeeeee-eeee-4eee-8eee-000000332004'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000332005'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000332006'::uuid as manager_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000332007'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000332008'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000332009'::uuid as staff_b_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332051'), ('item', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332052'), ('s30', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332053'),
  ('cat_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332054'), ('item_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332055'), ('s30_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332056'),
  ('zone_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332061'), ('zone_a2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332062'), ('zone_b1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332063'),
  ('r_staff', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332071'), ('r_staff2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332072'), ('r_manager', 'aaaaaaaa-aaaa-4aaa-8aaa-000000332073');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000003321' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 21) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'till-bill-332-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all select staff_u, null from fx union all select staff2_u, null from fx union all
  select manager_u, null from fx union all select staff_a2_u, null from fx union all select manager_a2_u, null from fx union all
  select viewer_u, null from fx union all select owner_b_u, null from fx union all select staff_b_u, null from fx union all
  select c.u, case when c.n = 21 then fx.tenant_b else fx.tenant_a end from custs c, fx
) u;
insert into public.tenants (id, slug, name)
select tenant_a, 'till-bill-332-a', 'Till bill 332 A' from fx union all
select tenant_b, 'till-bill-332-b', 'Till bill 332 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'till-bill-332-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'till-bill-332-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 't332-a1', 'tb-332-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 't332-a2', 'tb-332-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 't332-b1', 'tb-332-9', 'Synthetic store B1')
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
select app_a, tenant_a, brand_a, 'synthetic-332-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-332-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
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
select t.id, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-332', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07'
from (select tenant_a as id from fx union all select tenant_b from fx) t;
insert into public.loyalty_programmes (id, tenant_id, name, starts_on, notification_decision, status, welcome_stamps, stamp_min_bill_amount, point_unit_amount, points_per_unit)
select programme_a, tenant_a, 'Thẻ tích dấu', date '2026-11-01', 'below_threshold'::public.loyalty_notification_decision, 'active'::public.loyalty_programme_status, 0, 30000, 10000, 1 from fx;
insert into ids
select 'customer_' || n, app.loyalty_customer_for_phone(fx.tenant_a, '0900332' || lpad(n::text, 3, '0'), timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into ids
select 'member_' || n, app.loyalty_join(fx.tenant_a, pg_temp.id('customer_' || n), 'mini_app', fx.store_a1, fx.brand_a, 'syn-zalo-332-' || n, timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select case when c.n = 21 then fx.tenant_b else fx.tenant_a end, case when c.n = 21 then fx.app_b else fx.app_a end, 'syn-zalo-332-' || c.n, c.u,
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
create function pg_temp.place(p_n integer, p_type text default 'delivery', p_qty integer default 2, p_store text default 'tb-332-1',
  p_at text default '2026-12-01 10:00') returns jsonb language sql as $$
  select pg_temp.call(pg_temp.c(p_n), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', p_store, 'type', p_type, 'payment', 'counter',
      'lines', jsonb_build_array(jsonb_build_object('size', case when p_store = 'tb-332-9' then pg_temp.id('s30_b') else pg_temp.id('s30') end, 'qty', p_qty)),
      'expected_total', 30000 * p_qty + case when p_store = 'tb-332-2' and p_type = 'delivery' then 15000 else 0 end)
      || case when p_type = 'delivery' then jsonb_build_object('delivery', jsonb_build_object(
        'zone', case p_store when 'tb-332-2' then pg_temp.id('zone_a2') when 'tb-332-9' then pg_temp.id('zone_b1') else pg_temp.id('zone_a1') end,
        'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử', 'receiver_phone', '0912345678', 'policy_version', 'pn-332')) else '{}'::jsonb end,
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
create function pg_temp.ready(p_n integer, p_type text default 'delivery', p_store text default 'tb-332-1') returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.oid(pg_temp.place(p_n, p_type, 2, p_store));
  v_staff uuid := case p_store when 'tb-332-2' then (select staff_a2_u from fx) when 'tb-332-9' then (select staff_b_u from fx) else (select staff_u from fx) end;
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
  select s.tenant_id, s.id, s.pos_account_id, 'syn-332-' || p_no || '-' || p_status || '-' || p_date, p_no, pg_temp.at(p_at), p_date, p_source,
    p_net, p_net, p_net, p_status::public.invoice_status
  from public.stores s where s.id = coalesce(p_store, (select store_a1 from fx))
  returning id;
$$;

-- 1. A delivery of the step: state transitions with the gate -----------------------------------------------------

create temp table d1 as select pg_temp.oid(pg_temp.place(1)) as id;
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from d1), 'out_for_delivery', null, '2026-12-01 10:01')), 'not_allowed',
  'accepted -> out_for_delivery is not allowed, bill or not');
select is(pg_temp.act((select staff_u from fx), (select id from d1), 'start', null, '2026-12-01 10:05') #>> '{order,status}', 'preparing',
  '"Bắt đầu pha" is never blocked by the bill');
select is(pg_temp.act((select staff_u from fx), (select id from d1), 'done', null, '2026-12-01 10:15') #>> '{order,status}', 'ready',
  '"Xong" is never blocked by the bill: making never waits on the till');
create temp table gate1 as select pg_temp.dact((select staff_u from fx), (select id from d1), 'out_for_delivery', null, '2026-12-01 10:20') as r;
select is((select pg_temp.outcome(r) from gate1), 'till_bill_required', '"Bắt đầu giao" without a bill is refused till_bill_required');
select is((select r #>> '{order,till_bill,state}' from gate1), 'missing', 'the answer carries the missing bill for the counter''s card');
select is(pg_temp.st((select id from d1)), 'ready', 'and nothing moved');
select is(pg_temp.outcome(pg_temp.call((select staff_u from fx), format($q$select app.counter_delivery_act(%L, 'out_for_delivery', 1, null, null, %L)$q$,
    (select id from d1), pg_temp.at('2026-12-01 10:20')))), 'conflict', 'a stale version is still conflict first');
select is(pg_temp.save((select staff_u from fx), (select id from d1), '001300', 60000) ->> 'state', 'saved', 'the bill is saved');
select is(pg_temp.dact((select staff_u from fx), (select id from d1), 'out_for_delivery', null, '2026-12-01 10:25') #>> '{order,status}', 'out_for_delivery',
  'then "Bắt đầu giao" lets the order leave');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from d1), 'out_for_delivery', null, '2026-12-01 10:26')), 'replayed',
  'pressing it again is a replay');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from d1), 'delivered', null, '2026-12-01 10:40')), 'payment_required',
  '"Đã giao" still needs the money');

-- 2. The door money belongs to iPOS ---------------------------------------------------------------------------------

select is(pg_temp.pay((select staff_u from fx), (select id from d1), 'cash', '2026-12-01 10:45') #>> '{order,payment_status}', 'paid',
  '"Đã thu tiền mặt": recorded without a shift (staff have none at A1)');
select is((select settled_in || ':' || method from public.order_payments where order_id = (select id from d1)), 'till:cash', 'as money settled at the till');
select is(pg_temp.outcome(pg_temp.pay((select staff_u from fx), (select id from d1), 'cash', '2026-12-01 10:45')), 'replayed', 'the same payment again is a replay');
select is(pg_temp.dact((select staff_u from fx), (select id from d1), 'delivered', null, '2026-12-01 10:50') #>> '{order,status}', 'completed', '"Đã giao" completes it');

create temp table d2 as select pg_temp.ready(2) as id;
select pg_temp.save((select staff_u from fx), (select id from d2), '001301', 60000);
select pg_temp.dact((select staff_u from fx), (select id from d2), 'out_for_delivery', null, '2026-12-01 10:25');
create temp table pay2 as select pg_temp.pay((select staff2_u from fx), (select id from d2), 'transfer', '2026-12-01 10:45') as r;
select is((select r #>> '{order,payment_status}' from pay2), 'paid', '"Chuyển khoản" at the door is a third method of the step');
select is((select method from public.order_payments where order_id = (select id from d2)), 'transfer', 'kept as a transfer, settled at the till');
create temp table fail2 as select pg_temp.dact((select staff_u from fx), (select id from d2), 'delivery_failed', 'refused', '2026-12-01 10:50') as r;
select is((select pg_temp.outcome(r) from fail2), 'till_payment_recorded', 'a delivery holding money for iPOS cannot fail here: the payment is undone first');
select is(pg_temp.call((select staff2_u from fx), format($q$select app.counter_void_payment(%L, 'Khách đổi ý', %L)$q$,
    (select id from public.order_payments where order_id = (select id from d2)), pg_temp.at('2026-12-01 10:52'))) ->> 'state', 'voided',
  'the person who recorded the transfer undoes it within 10 minutes');
select is(pg_temp.dact((select staff_u from fx), (select id from d2), 'delivery_failed', 'refused', '2026-12-01 10:53') #>> '{order,status}', 'delivery_failed',
  'then the delivery fails');
select is((select count(*)::integer from public.order_refunds where order_id = (select id from d2)), 0, 'and no refund is owed by the app: the money was iPOS''s');

create temp table d3 as select pg_temp.oid(pg_temp.place(3)) as id;
select is(pg_temp.pay((select staff_u from fx), (select id from d3), 'card', '2026-12-01 10:03') #>> '{order,payment_status}', 'paid', 'paid at the till before anything else');
select is(pg_temp.outcome(pg_temp.act((select staff_u from fx), (select id from d3), 'cancel', 'customer_request', '2026-12-01 10:04')), 'till_payment_recorded',
  'an order holding money for iPOS cannot be cancelled here');
select is(pg_temp.st((select id from d3)), 'accepted', 'nothing moved');

select is(pg_temp.call((select staff_a2_u from fx), format($q$select app.counter_record_payment(%L, 'transfer', 75000, %s, %L)$q$,
    (select pg_temp.oid(pg_temp.place(14, 'delivery', 2, 'tb-332-2'))), 1, pg_temp.at('2026-12-01 10:30'))) ->> 'error', '22023',
  'regression: a transfer is 22023 for a native order');
create temp table n1 as select pg_temp.oid(pg_temp.place(15, 'delivery', 2, 'tb-332-2')) as id;
select is(pg_temp.outcome(pg_temp.call((select staff_a2_u from fx), format($q$select app.counter_record_payment(%L, 'cash', 75000, 1, %L)$q$,
    (select id from n1), pg_temp.at('2026-12-01 10:30')))), 'paid', 'regression: native cash on a shift is recorded');
select is(pg_temp.outcome(pg_temp.call((select manager_a2_u from fx), format($q$select app.counter_record_payment(%L, 'cash', 75000, 1, %L)$q$,
    (select pg_temp.oid(pg_temp.place(16, 'delivery', 2, 'tb-332-2'))), pg_temp.at('2026-12-01 10:30')))), 'shift_required',
  'regression: native cash without a shift is still shift_required');
select throws_ok($$insert into public.order_payments (tenant_id, store_id, order_id, method, amount, status, recorded_by, requested_at, settled_at, settled_in)
  select tenant_a, store_a1, (select id from d3), 'transfer', 60000, 'succeeded', null, now(), now(), 'app' from fx$$, '23514', null,
  'a transfer is only ever money settled at the till');

-- 3. A takeaway of the step: paid at the till when picked up --------------------------------------------------------

create temp table t1 as select pg_temp.oid(pg_temp.place(4, 'takeaway')) as id;
select is(pg_temp.act((select staff_u from fx), (select id from t1), 'start', null, '2026-12-01 10:05') #>> '{order,status}', 'preparing',
  'a takeaway of the step starts unpaid');
select is(pg_temp.act((select staff_u from fx), (select id from t1), 'done', null, '2026-12-01 10:15') #>> '{order,status}', 'ready', 'and is made');
select is(pg_temp.outcome(pg_temp.act((select staff_u from fx), (select id from t1), 'complete', null, '2026-12-01 10:16')), 'till_bill_required',
  '"Hoàn thành" without a bill is refused till_bill_required');
select pg_temp.save((select staff_u from fx), (select id from t1), '001302', 60000);
select is(pg_temp.outcome(pg_temp.act((select staff_u from fx), (select id from t1), 'complete', null, '2026-12-01 10:17')), 'payment_required',
  'with the bill, still the money first');
select pg_temp.pay((select staff_u from fx), (select id from t1), 'cash', '2026-12-01 10:18');
select is(pg_temp.act((select staff_u from fx), (select id from t1), 'complete', null, '2026-12-01 10:19') #>> '{order,status}', 'completed', 'then it completes');
create temp table nt as select pg_temp.call((select staff_a2_u from fx), format($q$select app.counter_create_order(%L, %L::jsonb)$q$, (select store_a2 from fx),
  jsonb_build_object('request_id', gen_random_uuid(), 'type', 'takeaway', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 1)), 'expected_total', 30000))) as r;
select is(pg_temp.outcome(pg_temp.act((select staff_a2_u from fx), (select (r #>> '{order,id}')::uuid from nt), 'start')), 'payment_required',
  'regression: a native takeaway is still paid before it starts');

-- 4. "Nhập sau": a manager lets an order leave without its bill ------------------------------------------------------

create temp table l1 as select pg_temp.ready(5) as id;
create function pg_temp.later(p_user uuid, p_order uuid, p_reason text, p_at text default '2026-12-01 10:20') returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.counter_till_bill_later(%L, %L, %L)$q$, p_order, p_reason, pg_temp.at(p_at)));
$$;
select is(
  (select array_agg(coalesce(pg_temp.later((select manager_u from fx), (select id from l1), r) ->> 'error', 'ok') order by i)
   from (values (1, ''), (2, repeat('a', 201)), (3, 'Gọi 0912345678'), (4, 'hai' || chr(10) || 'dòng'), (5, null)) as x (i, r)),
  array['22023', '22023', '22023', '22023', '22023'], 'a reason is 1 to 200 characters on one line without a phone number');
select is(pg_temp.outcome(pg_temp.later((select staff_u from fx), (select id from l1), 'iPOS mất mạng')), 'manager_required', 'staff are refused manager_required');
select is(
  (select array_agg(coalesce(pg_temp.later(u, (select id from l1), 'iPOS mất mạng') ->> 'error', 'ok') order by i)
   from (values (1, (select manager_a2_u from fx)), (2, (select viewer_u from fx)), (3, (select owner_b_u from fx)), (4, pg_temp.c(5)), (5, null::uuid)) as x (i, u)),
  array['42501', '42501', '42501', '42501', '42501'], 'another store''s manager, a viewer, another tenant''s owner, the customer and anon are 42501');
select is(pg_temp.bill((select id from l1)), null::public.order_till_bills, 'nothing was released by them');
create temp table rel as select pg_temp.later((select manager_u from fx), (select id from l1), repeat('a', 200)) as r;
select is((select r ->> 'state' from rel), 'released', 'the store''s manager releases it with a reason of 200 characters');
select is((select r #>> '{bill,state}' from rel) || '|' || (select r #>> '{bill,later,by_name}' from rel), 'later|Quản lý Một', 'the bill reads later, by the manager');
select is(pg_temp.outcome(pg_temp.later((select owner_u from fx), (select id from l1), 'khác')), 'replayed', 'a second release is a replay');
select is(pg_temp.call((select staff_u from fx), format($q$select app.counter_board(%L, 0, %L)$q$, (select store_a1 from fx), pg_temp.at('2026-12-01 10:21'))) #>> '{counts,till_bill_missing}',
  '2', 'the released order keeps the chip "Chưa nhập iPOS" (with the order paid at the till and still without a number)');
select is(pg_temp.dact((select staff_u from fx), (select id from l1), 'out_for_delivery', null, '2026-12-01 10:25') #>> '{order,status}', 'out_for_delivery',
  'the released order leaves');
select is(pg_temp.outcome(pg_temp.later((select manager_u from fx), (select pg_temp.ready(6)), 'iPOS mất mạng', '2026-12-01 10:20')), 'released',
  'an owner''s manager releases a takeaway or a delivery before it leaves');
select is(pg_temp.outcome(pg_temp.later((select manager_u from fx), (select id from d1), 'muộn')), 'bill_saved', 'an order whose bill is saved has nothing to release');
create temp table l2 as select pg_temp.ready(7) as id;
select pg_temp.save((select staff_u from fx), (select id from l2), '001303', 60000);
select pg_temp.dact((select staff_u from fx), (select id from l2), 'out_for_delivery', null, '2026-12-01 10:25');
select is(pg_temp.outcome(pg_temp.later((select manager_u from fx), (select pg_temp.oid(pg_temp.place(8))), 'x')), 'released', 'an accepted order may be released');
select is(pg_temp.outcome(pg_temp.later((select manager_a2_u from fx), (select pg_temp.oid(pg_temp.place(17, 'delivery', 2, 'tb-332-2'))), 'x')), 'not_till_bill',
  'a native order takes no release');
select is(pg_temp.save((select staff_u from fx), (select id from l1), '001304', 60000, null, null, null, 1, '2026-12-01 10:40') #>> '{bill,state}', 'saved',
  'staff later save the number of a released order (version 1, the release)');
select is((select array_agg(action order by id) from public.order_till_bill_events where order_id = (select id from l1)), array['later', 'saved'],
  'the audit holds the release and the late save');
select is((select later_reason from public.order_till_bills where order_id = (select id from l1)), repeat('a', 200), 'the release''s reason stays on the bill');

select * from finish();
rollback;
