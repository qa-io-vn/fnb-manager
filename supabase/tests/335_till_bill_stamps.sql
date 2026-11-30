-- 335: the stamps of an order of the iPOS bill step on the one card, the phone programme (ADR-079).
begin;
select plan(47);

-- Fixture (synthetic): tenant A with store A1 (till iPOS, the bill step required, delivery zone free) and store A2
-- (native till), brand A over both; tenant B with store B1 (iPOS, the bill step) and brand B. Staff, a second staff
-- member and a manager of A1, staff and a manager of A2, an owner, a viewer, tenant B's owner and staff. Customers 1 to 10
-- of tenant A joined the phone programme (members), 11 to 20 are visitors; customer 21 belongs to tenant B.
create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000335001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000335002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000335001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000335002'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000335001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000335002'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000335009'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000335001'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000335002'::uuid as brand_b,
  '99999999-9999-4999-8999-000000335001'::uuid as app_a,
  '99999999-9999-4999-8999-000000335002'::uuid as app_b,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000335001'::uuid as programme_a,
  'eeeeeeee-eeee-4eee-8eee-000000335001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000335002'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000335003'::uuid as staff2_u,
  'eeeeeeee-eeee-4eee-8eee-000000335004'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000335005'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000335006'::uuid as manager_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000335007'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000335008'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000335009'::uuid as staff_b_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335051'), ('item', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335052'), ('s30', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335053'),
  ('cat_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335054'), ('item_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335055'), ('s30_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335056'),
  ('zone_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335061'), ('zone_a2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335062'), ('zone_b1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335063'),
  ('r_staff', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335071'), ('r_staff2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335072'), ('r_manager', 'aaaaaaaa-aaaa-4aaa-8aaa-000000335073');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000003351' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 21) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'till-bill-335-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all select staff_u, null from fx union all select staff2_u, null from fx union all
  select manager_u, null from fx union all select staff_a2_u, null from fx union all select manager_a2_u, null from fx union all
  select viewer_u, null from fx union all select owner_b_u, null from fx union all select staff_b_u, null from fx union all
  select c.u, case when c.n = 21 then fx.tenant_b else fx.tenant_a end from custs c, fx
) u;
insert into public.tenants (id, slug, name)
select tenant_a, 'till-bill-335-a', 'Till bill 335 A' from fx union all
select tenant_b, 'till-bill-335-b', 'Till bill 335 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'till-bill-335-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'till-bill-335-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 't335-a1', 'tb-335-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 't335-a2', 'tb-335-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 't335-b1', 'tb-335-9', 'Synthetic store B1')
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
select app_a, tenant_a, brand_a, 'synthetic-335-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-335-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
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
select t.id, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-335', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07'
from (select tenant_a as id from fx union all select tenant_b from fx) t;
insert into public.loyalty_programmes (id, tenant_id, name, starts_on, notification_decision, status, welcome_stamps, stamp_min_bill_amount, point_unit_amount, points_per_unit)
select programme_a, tenant_a, 'Thẻ tích dấu', date '2026-11-01', 'below_threshold'::public.loyalty_notification_decision, 'active'::public.loyalty_programme_status, 0, 30000, 10000, 1 from fx;
insert into ids
select 'customer_' || n, app.loyalty_customer_for_phone(fx.tenant_a, '0900335' || lpad(n::text, 3, '0'), timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into ids
select 'member_' || n, app.loyalty_join(fx.tenant_a, pg_temp.id('customer_' || n), 'mini_app', fx.store_a1, fx.brand_a, 'syn-zalo-335-' || n, timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select case when c.n = 21 then fx.tenant_b else fx.tenant_a end, case when c.n = 21 then fx.app_b else fx.app_a end, 'syn-zalo-335-' || c.n, c.u,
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
create function pg_temp.place(p_n integer, p_type text default 'delivery', p_qty integer default 2, p_store text default 'tb-335-1',
  p_at text default '2026-12-01 10:00') returns jsonb language sql as $$
  select pg_temp.call(pg_temp.c(p_n), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', p_store, 'type', p_type, 'payment', 'counter',
      'lines', jsonb_build_array(jsonb_build_object('size', case when p_store = 'tb-335-9' then pg_temp.id('s30_b') else pg_temp.id('s30') end, 'qty', p_qty)),
      'expected_total', 30000 * p_qty + case when p_store = 'tb-335-2' and p_type = 'delivery' then 15000 else 0 end)
      || case when p_type = 'delivery' then jsonb_build_object('delivery', jsonb_build_object(
        'zone', case p_store when 'tb-335-2' then pg_temp.id('zone_a2') when 'tb-335-9' then pg_temp.id('zone_b1') else pg_temp.id('zone_a1') end,
        'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử', 'receiver_phone', '0912345678', 'policy_version', 'pn-335')) else '{}'::jsonb end,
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
create function pg_temp.ready(p_n integer, p_type text default 'delivery', p_store text default 'tb-335-1') returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.oid(pg_temp.place(p_n, p_type, 2, p_store));
  v_staff uuid := case p_store when 'tb-335-2' then (select staff_a2_u from fx) when 'tb-335-9' then (select staff_b_u from fx) else (select staff_u from fx) end;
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
  select s.tenant_id, s.id, s.pos_account_id, 'syn-335-' || p_no || '-' || p_status || '-' || p_date, p_no, pg_temp.at(p_at), p_date, p_source,
    p_net, p_net, p_net, p_status::public.invoice_status
  from public.stores s where s.id = coalesce(p_store, (select store_a1 from fx))
  returning id;
$$;

create function pg_temp.cap(p_order uuid) returns public.bill_captures language sql stable as $$ select * from public.bill_captures where order_id = p_order $$;
create function pg_temp.earn(p_order uuid) returns public.loyalty_ledger language sql stable as $$
  select l.* from public.loyalty_ledger l join public.bill_captures c on c.id = l.bill_id where c.order_id = p_order and l.entry_kind = 'earn'
$$;
create function pg_temp.stamps(p_n integer, p_order uuid) returns jsonb language sql as $$
  select pg_temp.call(pg_temp.c(p_n), format($q$select app.customer_order(%L, %L)$q$, p_order, pg_temp.at('2026-12-01 12:00'))) #> '{order,stamps}';
$$;

-- 1. Equal totals: credited once, at completion ----------------------------------------------------------------------

create temp table e1 as select pg_temp.ready(1) as id;
select pg_temp.save((select staff_u from fx), (select id from e1), '004001', 60000);
select is(pg_temp.cap((select id from e1)), null::public.bill_captures, 'no stamp before the order completes');
select is(pg_temp.stamps(1, (select id from e1)) ->> 'state', 'waiting', 'the customer reads "after delivery and the bill"');
select pg_temp.dact((select staff_u from fx), (select id from e1), 'out_for_delivery', null, '2026-12-01 10:25');
select pg_temp.pay((select staff_u from fx), (select id from e1), 'cash', '2026-12-01 10:45');
select pg_temp.dact((select staff_u from fx), (select id from e1), 'delivered', null, '2026-12-01 10:50');
select is((select source || ':' || state || ':' || evidence_level from pg_temp.cap((select id from e1)) x), 'online_order:confirmed:2',
  'the completion credits the phone programme through a bill capture of the order, confirmed (two agreeing readings)');
select is((select membership_id from pg_temp.cap((select id from e1)) x), pg_temp.id('member_1'), 'to the order''s membership: nobody typed a phone');
select is((select total::bigint from pg_temp.cap((select id from e1)) x), 60000::bigint, 'for the total the customer paid');
select is((select matched_path || ':' || pending::text || ':' || stamp_delta || ':' || point_delta from pg_temp.earn((select id from e1)) x), 'E:false:1:6',
  'a confirmed earn of path E: one stamp and six points');
select is((select array_agg(source || ':' || agrees order by source) from public.bill_confirmations where bill_id = (select id from pg_temp.cap((select id from e1)) x)),
  array['order:true', 'staff:true'], 'the two readings: the bill staff typed and the order the database priced');
select is(pg_temp.stamps(1, (select id from e1)), '{"card": "phone", "state": "credited", "member": true, "stamps": 1}'::jsonb, 'the customer reads one stamp credited');
select is(app.till_bill_credit((select id from e1), null, pg_temp.at('2026-12-01 11:00')), 'already_credited', 'crediting again answers already_credited');
select is(pg_temp.save((select staff_u from fx), (select id from e1), '004001', 60000) ->> 'replayed', 'true', 'the same save after completion is a replay');
select is((select count(*)::integer from public.bill_captures where order_id = (select id from e1)), 1, 'one capture, whatever is called again');
select is((select count(*)::integer from public.stamp_entries where order_id = (select id from e1)), 0, 'and nothing on the Zalo-account card, enabled or not');

-- 2. A difference above 1.000đ waits for a manager ------------------------------------------------------------------

create temp table e2 as select pg_temp.completed(2, '004002', 50000, 'delivery', 'ipos_price_stale', 'Giá cũ trên iPOS') as id;
select is((select state || ':' || queue_reason from pg_temp.cap((select id from e2)) x), 'queued:disagreement', 'a bill 10.000đ under the order: the capture waits for a manager');
select is((select pending from pg_temp.earn((select id from e2)) x), true, 'its earn is pending');
select is(pg_temp.stamps(2, (select id from e2)) ->> 'state', 'pending', 'the customer reads pending');
create temp table e3 as select pg_temp.completed(3, '004003', 61000) as id;
select is((select state from pg_temp.cap((select id from e3)) x), 'confirmed', 'a bill 1.000đ over the order: credited at once (the tolerance)');
create temp table e4 as select pg_temp.completed(4, '004004', 61001, 'delivery', 'wrong_items', 'Thêm món') as id;
select is((select state from pg_temp.cap((select id from e4)) x), 'queued', 'a bill 1.001đ over: waits');

-- 3. Who does not earn --------------------------------------------------------------------------------------------------

create temp table v1 as select pg_temp.completed(11, '004011') as id;
select is(pg_temp.cap((select id from v1)), null::public.bill_captures, 'a visitor earns nothing');
select is(pg_temp.stamps(11, (select id from v1)) ->> 'state', 'not_member', 'and reads not_member');
-- the daily limit of the programme (3 earns a member a day): the member's fourth order of the day earns nothing
create temp table cap5 as select pg_temp.completed(5, '004051') as a, pg_temp.completed(5, '004052') as b, pg_temp.completed(5, '004053') as c, pg_temp.completed(5, '004054') as d;
select is((select array_agg(coalesce(x.state, 'none') order by k) from cap5,
  lateral (values (1, a), (2, b), (3, c), (4, d)) as o (k, id) left join public.bill_captures x on x.order_id = o.id),
  array['confirmed', 'confirmed', 'confirmed', 'none'], 'the member''s fourth order of the day is past the programme''s daily limit');
select is(pg_temp.stamps(5, (select d from cap5)) ->> 'state', 'none', 'and reads none');
-- a staff phone earns nothing
insert into public.loyalty_staff_phones (tenant_id, phone, label) select tenant_a, '+84900' || '335' || '006', 'Nhân viên' from fx;
create temp table s6 as select pg_temp.completed(6, '004006') as id;
select is(app.till_bill_credit((select id from s6), null, pg_temp.at('2026-12-01 11:00')), 'excluded_phone', 'a staff member''s phone earns nothing');
-- a released order completed without its number earns only once it has one
create temp table r7 as select pg_temp.ready(7) as id;
select pg_temp.call((select manager_u from fx), format($q$select app.counter_till_bill_later(%L, 'iPOS mất mạng', %L)$q$, (select id from r7), pg_temp.at('2026-12-01 10:20')));
select pg_temp.dact((select staff_u from fx), (select id from r7), 'out_for_delivery', null, '2026-12-01 10:25');
select pg_temp.pay((select staff_u from fx), (select id from r7), 'cash', '2026-12-01 10:45');
select pg_temp.dact((select staff_u from fx), (select id from r7), 'delivered', null, '2026-12-01 10:50');
select is(pg_temp.cap((select id from r7)), null::public.bill_captures, 'a released order completes without stamps');
select is(pg_temp.stamps(7, (select id from r7)) ->> 'state', 'waiting', 'the customer reads waiting');
select pg_temp.save((select staff_u from fx), (select id from r7), '004007', 60000, null, null, null, 1, '2026-12-01 11:30');
select is((select state from pg_temp.cap((select id from r7)) x), 'confirmed', 'the number saved later credits the stamps then');

-- 4. The nightly match and the stamps ------------------------------------------------------------------------------

-- the nightly run of A's account (an older row without stores: every store of the account), started after the day end:
-- only a run of the store decides its day synced, so a bill without an invoice is not_found from here on (337)
insert into public.sync_runs (tenant_id, pos_account_id, kind, range_start, range_end, started_at, finished_at, status)
select tenant_a, account_a, 'nightly', date '2026-12-01', date '2026-12-01', pg_temp.at('2026-12-02 02:00'), pg_temp.at('2026-12-02 02:05'), 'succeeded' from fx;
create temp table i1 as select pg_temp.invoice('4001', 60000) as id;
select pg_temp.invoice('4002', 60000);
select pg_temp.invoice('4004', 50000, 'voided');
select pg_temp.invoice('4003', 61000, 'voided');
select app.reconcile_order_bills((select tenant_a from fx), date '2026-12-01', pg_temp.at('2026-12-02 02:10'));
select is((select invoice_id from pg_temp.cap((select id from e1)) x), (select id from i1), 'the capture is linked to the synced invoice');
select is((select shadow_state from pg_temp.cap((select id from e1)) x), 'matched', 'as matched');
select is(app.loyalty_invoice_billed((select id from i1)), true, 'so no phone path earns that invoice again');
select is((select state from pg_temp.cap((select id from e2)) x), 'confirmed',
  'a pending capture whose invoice agrees with the order (iPOS 60.000đ, typed 50.000đ) is confirmed by the match');
select is((select count(*)::integer from public.loyalty_ledger l join public.bill_captures c on c.id = l.bill_id where c.order_id = (select id from e2) and l.entry_kind = 'confirm'), 1,
  'with its confirm row');
select is((select state || ':' || queue_reason from pg_temp.cap((select id from e4)) x), 'queued:till_bill', 'a pending capture whose bill was voided on iPOS is held');
select is(pg_temp.stamps(4, (select id from e4)) ->> 'state', 'held', 'the customer reads held');
select is((select state from pg_temp.cap((select id from e3)) x), 'confirmed', 'a credited capture whose bill was voided stays credited ...');
select is((select match_state from public.order_till_bills where order_id = (select id from e3)), 'voided', '... and is on the managers'' list');

-- 5. The manager decides from the list ---------------------------------------------------------------------------------

create function pg_temp.check(p_user uuid, p_order uuid, p_note text, p_stamps text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_check_till_bill(%L, %L, %L, %s, %L)$q$,
    (select id from public.order_till_bills where order_id = p_order), p_note, p_stamps,
    (select version from public.order_till_bills where order_id = p_order), pg_temp.at('2026-12-02 08:00')));
$$;
create temp table rev as select pg_temp.check((select manager_u from fx), (select id from e3), 'Bill hủy trên iPOS, thu hồi dấu', 'reverse') as r;
select is((select r ->> 'state' from rev), 'checked', '"Đã kiểm tra" with the stamps reversed');
select is((select state || ':' || reversal_reason from pg_temp.cap((select id from e3)) x), 'reversed:manager_reversed', 'the capture is reversed');
select is((select count(*)::integer from public.loyalty_ledger l join public.bill_captures c on c.id = l.bill_id where c.order_id = (select id from e3) and l.entry_kind = 'clawback'), 1,
  'with a clawback row');
select is((select count(*)::integer from public.stamps s where s.earn_entry_id = (select id from pg_temp.earn((select id from e3)) x) and s.state = 'clawed_back'), 1,
  'its stamp is clawed back');
select is(pg_temp.stamps(3, (select id from e3)) ->> 'state', 'reversed', 'the customer reads reversed');
select is((select array_agg(action order by id) from public.order_till_bill_events where order_id = (select id from e3) and action in ('stamps_reversed', 'checked')),
  array['stamps_reversed', 'checked'], 'both the stamps'' decision and the check are in the audit');
-- a bill a manager typed: their own check cannot release its stamps, the owner can
create temp table own as select pg_temp.ready(8) as id;
select pg_temp.save((select manager_u from fx), (select id from own), '004008', 60000);
select pg_temp.dact((select staff_u from fx), (select id from own), 'out_for_delivery', null, '2026-12-01 10:25');
select pg_temp.pay((select staff_u from fx), (select id from own), 'cash', '2026-12-01 10:45');
select pg_temp.dact((select staff_u from fx), (select id from own), 'delivered', null, '2026-12-01 10:50');
select app.reconcile_order_bills((select tenant_a from fx), date '2026-12-01', pg_temp.at('2026-12-02 02:10'));
update public.bill_captures set state = 'queued', queue_reason = 'till_bill', confirmed_at = null where order_id = (select id from own);
select is((select match_state from public.order_till_bills where order_id = (select id from own)), 'not_found', 'the manager''s own bill is not found on iPOS');
select is(pg_temp.outcome(pg_temp.check((select manager_u from fx), (select id from own), 'Đã xem', 'confirm')), 'own_bill',
  'the manager who typed it cannot confirm its stamps');
select is(pg_temp.check((select owner_u from fx), (select id from own), 'Chủ quán đã xem', 'confirm') ->> 'state', 'checked', 'the owner can');
select is((select state from pg_temp.cap((select id from own)) x), 'confirmed', 'and the stamps are credited');
select is(pg_temp.outcome(pg_temp.check((select owner_u from fx), (select id from e4), 'Đã xem', 'confirm')), 'checked',
  'a held capture of a voided bill may be confirmed by a manager who did not type it');

-- 6. The staff-mode shadow check leaves online orders alone -----------------------------------------------------------

update public.loyalty_store_settings set confirmation = 'staff', shadow_reconcile = true where store_id = (select store_a1 from fx);
select app.loyalty_shadow_reconcile((select tenant_a from fx), date '2026-12-01', date '2026-12-01', pg_temp.at('2026-12-02 05:00'));
select is((select count(*)::integer from public.loyalty_audit_events where action = 'shadow_flagged' and subject_id in (select id from public.bill_captures where source = 'online_order')), 0,
  'the shadow check never flags a capture of an online order');
select is((select invoice_id from pg_temp.cap((select id from e1)) x), (select id from i1), 'nor relinks its invoice');

select * from finish();
rollback;
