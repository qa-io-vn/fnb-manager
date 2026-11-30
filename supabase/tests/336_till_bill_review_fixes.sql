-- 336: the fixes of the iPOS bill step's review (ADR-079, review of 2026-12-01): every counter sees a bill's change (the
-- order's change cursor), one sale earns once (a corrected number never lands on a bill another earn holds; the match
-- flags one that did), and an app order is written only under the store's rule of that moment.
-- ISTQB: state transitions of a bill and the board's cursor (save, refused save, replay, "Nhập sau", match, fix, check),
-- equivalence partitions of the order being corrected (its stamps stand, it has none, its first save), decision tables
-- (another earn by a scan's capture, by a phone path's earn of the invoice; the till × step × type × payment of an app
-- order), error guessing (a match that changes nothing, a refused save, a counter order at a store without the step),
-- and security (another store's counter, the API roles and the new internal functions).
begin;
select plan(63);


-- Fixture (synthetic): tenant A with store A1 (till iPOS, the bill step required, delivery zone free) and store A2
-- (native till), brand A over both; tenant B with store B1 (iPOS, the bill step) and brand B. Staff, a second staff
-- member and a manager of A1, staff and a manager of A2, an owner, a viewer, tenant B's owner and staff. Customers 1 to 10
-- of tenant A joined the phone programme (members), 11 to 20 are visitors; customer 21 belongs to tenant B.
create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000336001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000336002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000336001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000336002'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000336001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000336002'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000336009'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000336001'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000336002'::uuid as brand_b,
  '99999999-9999-4999-8999-000000336001'::uuid as app_a,
  '99999999-9999-4999-8999-000000336002'::uuid as app_b,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000336001'::uuid as programme_a,
  'eeeeeeee-eeee-4eee-8eee-000000336001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000336002'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000336003'::uuid as staff2_u,
  'eeeeeeee-eeee-4eee-8eee-000000336004'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000336005'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000336006'::uuid as manager_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000336007'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000336008'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000336009'::uuid as staff_b_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336051'), ('item', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336052'), ('s30', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336053'),
  ('cat_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336054'), ('item_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336055'), ('s30_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336056'),
  ('zone_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336061'), ('zone_a2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336062'), ('zone_b1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336063'),
  ('r_staff', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336071'), ('r_staff2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336072'), ('r_manager', 'aaaaaaaa-aaaa-4aaa-8aaa-000000336073');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000003361' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 21) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'till-bill-336-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all select staff_u, null from fx union all select staff2_u, null from fx union all
  select manager_u, null from fx union all select staff_a2_u, null from fx union all select manager_a2_u, null from fx union all
  select viewer_u, null from fx union all select owner_b_u, null from fx union all select staff_b_u, null from fx union all
  select c.u, case when c.n = 21 then fx.tenant_b else fx.tenant_a end from custs c, fx
) u;
insert into public.tenants (id, slug, name)
select tenant_a, 'till-bill-336-a', 'Till bill 336 A' from fx union all
select tenant_b, 'till-bill-336-b', 'Till bill 336 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'till-bill-336-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'till-bill-336-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 't336-a1', 'tb-336-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 't336-a2', 'tb-336-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 't336-b1', 'tb-336-9', 'Synthetic store B1')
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
select app_a, tenant_a, brand_a, 'synthetic-336-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-336-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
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
select t.id, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-336', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07'
from (select tenant_a as id from fx union all select tenant_b from fx) t;
insert into public.loyalty_programmes (id, tenant_id, name, starts_on, notification_decision, status, welcome_stamps, stamp_min_bill_amount, point_unit_amount, points_per_unit)
select programme_a, tenant_a, 'Thẻ tích dấu', date '2026-11-01', 'below_threshold'::public.loyalty_notification_decision, 'active'::public.loyalty_programme_status, 0, 30000, 10000, 1 from fx;
insert into ids
select 'customer_' || n, app.loyalty_customer_for_phone(fx.tenant_a, '0900336' || lpad(n::text, 3, '0'), timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into ids
select 'member_' || n, app.loyalty_join(fx.tenant_a, pg_temp.id('customer_' || n), 'mini_app', fx.store_a1, fx.brand_a, 'syn-zalo-336-' || n, timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 10) n;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select case when c.n = 21 then fx.tenant_b else fx.tenant_a end, case when c.n = 21 then fx.app_b else fx.app_a end, 'syn-zalo-336-' || c.n, c.u,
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
create function pg_temp.place(p_n integer, p_type text default 'delivery', p_qty integer default 2, p_store text default 'tb-336-1',
  p_at text default '2026-12-01 10:00') returns jsonb language sql as $$
  select pg_temp.call(pg_temp.c(p_n), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', p_store, 'type', p_type, 'payment', 'counter',
      'lines', jsonb_build_array(jsonb_build_object('size', case when p_store = 'tb-336-9' then pg_temp.id('s30_b') else pg_temp.id('s30') end, 'qty', p_qty)),
      'expected_total', 30000 * p_qty + case when p_store = 'tb-336-2' and p_type = 'delivery' then 15000 else 0 end)
      || case when p_type = 'delivery' then jsonb_build_object('delivery', jsonb_build_object(
        'zone', case p_store when 'tb-336-2' then pg_temp.id('zone_a2') when 'tb-336-9' then pg_temp.id('zone_b1') else pg_temp.id('zone_a1') end,
        'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử', 'receiver_phone', '0912345678', 'policy_version', 'pn-336')) else '{}'::jsonb end,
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
create function pg_temp.ready(p_n integer, p_type text default 'delivery', p_store text default 'tb-336-1') returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.oid(pg_temp.place(p_n, p_type, 2, p_store));
  v_staff uuid := case p_store when 'tb-336-2' then (select staff_a2_u from fx) when 'tb-336-9' then (select staff_b_u from fx) else (select staff_u from fx) end;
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
  select s.tenant_id, s.id, s.pos_account_id, 'syn-336-' || p_no || '-' || p_status || '-' || p_date, p_no, pg_temp.at(p_at), p_date, p_source,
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


create function pg_temp.seq(p_order uuid) returns bigint language sql stable as $$ select change_seq from public.orders where id = p_order $$;
create function pg_temp.cursor() returns bigint language sql stable as $$ select max(change_seq) from public.orders where store_id = (select store_a1 from fx) $$;
create function pg_temp.board(p_user uuid, p_cursor bigint, p_store uuid default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_board(%L, %s, %L::timestamptz)', coalesce(p_store, (select store_a1 from fx)), p_cursor,
    pg_temp.at('2026-12-01 10:21')));
$$;
create function pg_temp.on_board(p_answer jsonb, p_order uuid) returns jsonb language sql immutable as $$
  select o from jsonb_array_elements(coalesce(p_answer -> 'orders', '[]'::jsonb)) o where (o ->> 'id')::uuid = p_order
$$;
create function pg_temp.bill_id(p_order uuid) returns uuid language sql stable as $$ select id from public.order_till_bills where order_id = p_order $$;
create function pg_temp.fix(p_user uuid, p_order uuid, p_no text, p_at text default '2026-12-02 08:00') returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_fix_till_bill(%L, %L, %s, %L)$q$, pg_temp.bill_id(p_order), p_no, pg_temp.bv(p_order), pg_temp.at(p_at)));
$$;
create function pg_temp.check(p_user uuid, p_order uuid, p_note text, p_stamps text, p_at text default '2026-12-02 08:30') returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_check_till_bill(%L, %L, %L, %s, %L)$q$, pg_temp.bill_id(p_order), p_note, p_stamps,
    pg_temp.bv(p_order), pg_temp.at(p_at)));
$$;
-- a member's bill recorded by a staff scan of the member's code (path E), confirmed: another earn of the store's day
create function pg_temp.scan(p_member integer, p_no text) returns uuid language plpgsql as $$
declare
  v uuid;
begin
  insert into public.bill_captures (tenant_id, store_id, membership_id, source, captured_by, business_date, bill_no, bill_key, total, evidence_level, state,
    confirm_by, confirmed_at, created_at)
  select tenant_a, store_a1, pg_temp.id('member_' || p_member), 'staff_scan', staff2_u, date '2026-12-01', p_no, app.bill_key(p_no), 60000, 2, 'confirmed',
    pg_temp.at('2026-12-31 10:00'), pg_temp.at('2026-12-01 10:30'), pg_temp.at('2026-12-01 10:30')
  from fx
  returning id into v;
  -- its earn, as the scan's confirmation writes it
  perform app.bill_earn(v, false, pg_temp.at('2026-12-01 10:30'));
  return v;
end;
$$;
-- the earns still standing (not taken back) of the store's day on any of the given keys or their invoices
create function pg_temp.earns(p_keys text[]) returns integer language sql stable as $$
  select count(*)::integer from public.loyalty_ledger l
  where l.entry_kind = 'earn'
    and not exists (select 1 from public.loyalty_ledger r where r.entry_kind = 'clawback' and r.source_entry_id = l.id)
    and (l.bill_id in (select c.id from public.bill_captures c where c.store_id = (select store_a1 from fx) and c.bill_key = any (p_keys))
         or l.invoice_id in (select i.id from public.invoices i where i.store_id = (select store_a1 from fx) and app.bill_key(i.receipt_no) = any (p_keys)))
$$;

-- 1. Every counter sees a bill's change ------------------------------------------------------------------------------

create temp table b1 as select pg_temp.ready(1) as id, pg_temp.ready(2) as later_id, pg_temp.ready(11) as visitor_id;
-- a second device of the store has polled up to here and holds the order at this version
create temp table c0 as select pg_temp.cursor() as cur, pg_temp.v((select id from b1)) as ver;
select is(pg_temp.on_board(pg_temp.board((select staff2_u from fx), (select cur from c0)), (select id from b1)), null::jsonb,
  'before the save, the second device''s next poll brings nothing for the order');
select is(pg_temp.save((select staff_u from fx), (select id from b1), '006001', 60000) ->> 'state', 'saved', 'staff save the bill on the first device');
select cmp_ok(pg_temp.seq((select id from b1)), '>', (select cur from c0), 'the save moves the order''s change cursor');
select is(pg_temp.on_board(pg_temp.board((select staff2_u from fx), (select cur from c0)), (select id from b1)) #>> '{till_bill,state}', 'saved',
  'the second device''s next poll brings the order with its saved bill: the chip clears and the gate opens there too');
select is(pg_temp.v((select id from b1)), (select ver from c0), 'the order''s version is kept');
select is(pg_temp.outcome(pg_temp.call((select staff2_u from fx), format($q$select app.counter_delivery_act(%L, 'out_for_delivery', %s, null, null, %L)$q$,
    (select id from b1), (select ver from c0), pg_temp.at('2026-12-01 10:25')))), 'ok',
  '"Bắt đầu giao" from the second device with the version it held goes through: no conflict because the bill changed');
create temp table c1 as select pg_temp.cursor() as cur;
select is(pg_temp.call((select manager_u from fx), format($q$select app.counter_till_bill_later(%L, 'iPOS mất mạng', %L)$q$, (select later_id from b1),
    pg_temp.at('2026-12-01 10:20'))) ->> 'state', 'released', 'a manager lets another order go with "Nhập sau"');
select is(pg_temp.on_board(pg_temp.board((select staff_u from fx), (select cur from c1)), (select later_id from b1)) #>> '{till_bill,state}', 'later',
  'every counter''s next poll brings the release, so the held button opens everywhere');
create temp table c2 as select pg_temp.seq((select visitor_id from b1)) as seq, pg_temp.seq((select id from b1)) as saved_seq;
select is(pg_temp.outcome(pg_temp.save((select staff_u from fx), (select visitor_id from b1), '006001', 60000)), 'bill_no_taken',
  'a number another order of the day holds is refused');
select is(pg_temp.seq((select visitor_id from b1)), (select seq from c2), 'a refused save moves nothing');
select is(pg_temp.outcome(pg_temp.save((select staff_u from fx), (select id from b1), '006001', 60000)), 'replayed', 'the same save again is a replay');
select is(pg_temp.seq((select id from b1)), (select saved_seq from c2), 'a replay moves nothing');
select pg_temp.invoice('6001', 60000);
select app.reconcile_order_bills((select tenant_a from fx), date '2026-12-01', pg_temp.at('2026-12-01 10:40'));
select is((select match_state from public.order_till_bills where order_id = (select id from b1)), 'matched', 'the match links the synced invoice');
select cmp_ok(pg_temp.seq((select id from b1)), '>', (select saved_seq from c2), 'a match that changes the bill moves the order''s cursor');
create temp table c3 as select pg_temp.seq((select id from b1)) as seq;
select app.reconcile_order_bills((select tenant_a from fx), date '2026-12-01', pg_temp.at('2026-12-01 10:41'));
select is(pg_temp.seq((select id from b1)), (select seq from c3), 'a match that changes nothing moves nothing');
create temp table c4 as select pg_temp.seq((select later_id from b1)) as seq;
select is(pg_temp.fix((select manager_u from fx), (select later_id from b1), '006002', '2026-12-01 10:45') ->> 'state', 'fixed',
  'a manager gives the released order its number from the list');
select cmp_ok(pg_temp.seq((select later_id from b1)), '>', (select seq from c4), 'the manager''s fix moves the order''s cursor');
select is(pg_temp.board((select staff_a2_u from fx), 0) ->> 'error', '42501', 'a counter of another store never reads A1''s board');
select is(pg_temp.board((select staff_b_u from fx), 0) ->> 'error', '42501', 'nor does another tenant''s');

-- 2. One sale, one earn ----------------------------------------------------------------------------------------------

select is(app.till_bill_problem_states(), array['not_found', 'amount_differs', 'voided', 'missing', 'not_voided', 'earned_elsewhere'],
  'earned_elsewhere is a state a manager must look at');

-- 2a. The order's stamps stand on a typed number (a typo); a member's scan already earned the right one
create temp table e1 as select pg_temp.completed(3, '006243') as id;
select is((select state || ':' || bill_key from pg_temp.cap((select id from e1)) x), 'confirmed:6243', 'the order earned on the number staff typed (a typo)');
create temp table p1 as select pg_temp.scan(9, '006234') as id;
create temp table e1v as select pg_temp.bv((select id from e1)) as v, pg_temp.seq((select id from e1)) as seq;
select is(pg_temp.outcome(pg_temp.save((select staff_u from fx), (select id from e1), '006234', 60000, null, null, null, null, '2026-12-01 11:00')),
  'bill_earned_elsewhere', 'staff correcting the number to a bill a member''s scan already earned is refused');
select is((select bill_no || ':' || version from public.order_till_bills where order_id = (select id from e1)), '006243:' || (select v from e1v),
  'the bill keeps its number and version');
select is(pg_temp.seq((select id from e1)), (select seq from e1v), 'and nothing moved');
select pg_temp.invoice('6234', 60000, 'completed', date '2026-12-01', '2026-12-01 10:40');
-- the nightly run of A's account (an older row without stores: every store of the account), started after the day end:
-- only a run of the store decides its day synced, so the typed number can be not_found from here on (337)
insert into public.sync_runs (tenant_id, pos_account_id, kind, range_start, range_end, started_at, finished_at, status)
select tenant_a, account_a, 'nightly', date '2026-12-01', date '2026-12-01', pg_temp.at('2026-12-02 02:00'), pg_temp.at('2026-12-02 02:05'), 'succeeded' from fx;
select app.reconcile_order_bills((select tenant_a from fx), date '2026-12-01', pg_temp.at('2026-12-02 02:10'));
select is((select match_state from public.order_till_bills where order_id = (select id from e1)), 'not_found',
  'the typed number is not on iPOS: the bill stays on the managers'' list');
select is((select x ->> 'earned_elsewhere' from jsonb_array_elements(pg_temp.call((select manager_u from fx),
    format($q$select app.manager_till_bill_candidates(%L, %L)$q$, pg_temp.bill_id((select id from e1)), pg_temp.at('2026-12-02 08:00'))) -> 'candidates') x
    where x ->> 'receipt_no' = '6234'), 'true', 'the candidates say the right invoice already earned elsewhere');
select is(pg_temp.outcome(pg_temp.fix((select manager_u from fx), (select id from e1), '006234')), 'bill_earned_elsewhere',
  'a manager''s fix to that number is refused while the order''s stamps stand');
select is(pg_temp.earns(array['6234', '6243']), 2, 'two earns stand for one sale until the manager decides');
select is(pg_temp.check((select manager_u from fx), (select id from e1), 'Trùng với lần quét mã thành viên', 'reverse') ->> 'state', 'checked',
  '"Đã kiểm tra" reverses the order''s stamps');
select is(pg_temp.fix((select manager_u from fx), (select id from e1), '006234', '2026-12-02 08:40') ->> 'state', 'fixed',
  'then the right number is taken');
select is((select match_state from public.order_till_bills where order_id = (select id from e1)), 'matched', 'and the bill matches its invoice');
select is(pg_temp.earns(array['6234', '6243']), 1, 'exactly one earn stands for the sale: the scan''s');

-- 2b. An order without stamps of its own (a visitor's): the right number is taken, nothing doubles
create temp table e2 as select pg_temp.completed(12, '006245') as id;
select pg_temp.scan(9, '006235');
select is(pg_temp.fix((select manager_u from fx), (select id from e2), '006235') ->> 'state', 'fixed',
  'an order that earned nothing takes a number a scan earned: one earn stays');
select is(pg_temp.earns(array['6235', '6245']), 1, 'the scan''s earn only');

-- 2c. A first save on a number a scan earned, before the order completes: the gate is never held by this rule
create temp table e3 as select pg_temp.ready(4) as id;
select pg_temp.scan(10, '006236');
select is(pg_temp.save((select staff_u from fx), (select id from e3), '006236', 60000) ->> 'state', 'saved',
  'a first save on a number a scan holds is taken');
select pg_temp.dact((select staff_u from fx), (select id from e3), 'out_for_delivery', null, '2026-12-01 10:25');
select pg_temp.pay((select staff_u from fx), (select id from e3), 'cash', '2026-12-01 10:45');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from e3), 'delivered', null, '2026-12-01 10:50')), 'ok', 'the order is delivered');
select is(pg_temp.cap((select id from e3)), null::public.bill_captures, 'at completion the order earns nothing: the scan already earned its bill');
select is(pg_temp.stamps(4, (select id from e3)) ->> 'state', 'none', 'the customer reads none');

-- 2d. A phone path's earn of the invoice (path A): the same refusal
create temp table e4 as select pg_temp.completed(5, '006247') as id;
create temp table i4 as select pg_temp.invoice('6237', 60000, 'completed', date '2026-12-01', '2026-12-01 10:40') as id;
insert into public.loyalty_ledger (tenant_id, programme_id, membership_id, store_id, entry_kind, stamp_delta, point_delta, invoice_id, business_date,
  matched_path, occurred_at)
select tenant_a, programme_a, pg_temp.id('member_8'), store_a1, 'earn', 1, 6, (select id from i4), date '2026-12-01', 'A', pg_temp.at('2026-12-01 23:00') from fx;
select is(pg_temp.outcome(pg_temp.fix((select manager_u from fx), (select id from e4), '006237')), 'bill_earned_elsewhere',
  'a number whose invoice a phone path already earned is refused while the order''s stamps stand');
select is(pg_temp.outcome(pg_temp.save((select manager_u from fx), (select id from e4), '006237', 60000, null, null, null, null, '2026-12-02 08:00')),
  'bill_earned_elsewhere', 'from the counter as well');
select is(pg_temp.outcome(pg_temp.save((select manager_u from fx), (select id from e4), '006247', 61000, null, null, null, null, '2026-12-02 08:05')),
  'saved', 'an edit that keeps the number (the total within 1.000đ) is not that correction');

-- 2e. A double that slipped in (a bill written before this rule): the match flags it and a manager decides
create temp table e5 as select pg_temp.completed(6, '006248') as id;
update public.order_till_bills set bill_no = '006238', bill_key = '6238', match_state = 'pending' where order_id = (select id from e5);
select pg_temp.scan(10, '006238');
select is(app.till_bill_match(pg_temp.bill_id((select id from e5)), pg_temp.at('2026-12-01 13:00')), 'earned_elsewhere',
  'the match finds the order''s stamps and another earn on the same bill: earned_elsewhere');
select is((select count(*)::integer from jsonb_array_elements(pg_temp.call((select manager_u from fx),
    format($q$select app.manager_till_bill_queue(%L, 'open', %L)$q$, (select store_a1 from fx), pg_temp.at('2026-12-01 13:05'))) -> 'items') x
    where x #>> '{order,id}' = (select id from e5)::text and x ->> 'match_state' = 'earned_elsewhere'), 1,
  'the bill is on the managers'' list "Cần xem"');
select is((select action from public.order_till_bill_events where order_id = (select id from e5) order by id desc limit 1), 'flagged', 'the flag is in the audit');
select is((select state from pg_temp.cap((select id from e5)) x), 'confirmed', 'credited stamps stay until a manager decides');
select is(pg_temp.check((select manager_u from fx), (select id from e5), 'Khách đã được quét mã', 'reverse', '2026-12-01 13:10') ->> 'state', 'checked',
  'the manager reverses the order''s stamps');
select is(pg_temp.earns(array['6238', '6248']), 1, 'one earn stands');
select isnt(app.till_bill_match(pg_temp.bill_id((select id from e5)), pg_temp.at('2026-12-01 13:20')), 'earned_elsewhere',
  'with the order''s stamps reversed the match no longer finds two earns');

-- 2f. Stamps still waiting for a manager are held
create temp table e6 as select pg_temp.completed(7, '006249', 50000, 'delivery', 'ipos_price_stale', 'Giá cũ trên iPOS') as id;
select is((select state || ':' || queue_reason from pg_temp.cap((select id from e6)) x), 'queued:disagreement', 'a bill 10.000đ under: the stamps wait');
update public.order_till_bills set bill_no = '006239', bill_key = '6239', match_state = 'pending' where order_id = (select id from e6);
select pg_temp.scan(9, '006239');
select is(app.till_bill_match(pg_temp.bill_id((select id from e6)), pg_temp.at('2026-12-01 13:00')), 'earned_elsewhere', 'the match flags the double');
select is((select state || ':' || queue_reason from pg_temp.cap((select id from e6)) x), 'queued:till_bill', 'and holds the waiting stamps');
select is(pg_temp.stamps(7, (select id from e6)) ->> 'state', 'held', 'the customer reads held');

-- 3. An app order is written under the store's rule of that moment ----------------------------------------------------

create function pg_temp.insert_order(p_store uuid, p_source text, p_type text, p_payment text) returns jsonb language plpgsql as $$
declare
  v public.orders;
begin
  insert into public.orders (tenant_id, brand_id, store_id, source, customer_login_id, order_type, table_label, business_date, order_no, status,
    payment_status, payment_method, subtotal, total, request_id, request_hash, placed_at, accepted_at, created_by)
  select s.tenant_id, (select brand_a from fx), s.id, p_source,
    case when p_source = 'app' then (select l.id from app.customer_logins l where l.user_id = pg_temp.c(13)) end,
    p_type, case when p_type = 'table' then 'Bàn 1' end, date '2026-12-01',
    (select coalesce(max(o.order_no), 800) + 1 from public.orders o where o.store_id = s.id and o.business_date = date '2026-12-01'),
    'accepted', 'unpaid', p_payment, 30000, 30000, gen_random_uuid(), repeat('a', 64), pg_temp.at('2026-12-01 14:00'), pg_temp.at('2026-12-01 14:00'),
    case when p_source = 'counter' then (select staff_u from fx) end
  from public.stores s where s.id = p_store
  returning * into v;
  return jsonb_build_object('till_bill', v.till_bill);
exception when others then
  return jsonb_build_object('error', sqlstate);
end;
$$;

select is(pg_temp.insert_order((select store_a1 from fx), 'app', 'takeaway', 'counter'), '{"till_bill": true}'::jsonb,
  'iPOS with the step: an app takeaway paid at the counter is written with the step');
select is(pg_temp.call((select owner_u from fx), format($q$select app.set_store_till_bill(%L, 'off')$q$, (select store_a1 from fx))) ->> 'till_bill', 'off',
  'the owner switches the step off (as while an order is being placed)');
select is(pg_temp.insert_order((select store_a1 from fx), 'app', 'takeaway', 'counter'), '{"error": "55000"}'::jsonb,
  'iPOS without the step: an app takeaway is refused at the insert, never written as a native order');
select is(pg_temp.insert_order((select store_a1 from fx), 'app', 'table', 'counter'), '{"error": "55000"}'::jsonb, 'and so is an app table order');
select is(pg_temp.place(13, 'takeaway', 1) ->> 'state', 'refused', 'customer_place_order answers a refusal there');
select is(pg_temp.insert_order((select store_a1 from fx), 'counter', 'takeaway', 'counter'), '{"till_bill": false}'::jsonb,
  'an order the counter writes is not an app order: the rule is not about it');
select is(pg_temp.call((select owner_u from fx), format($q$select app.set_store_till_bill(%L, 'required', 'Mini App')$q$, (select store_a1 from fx))) ->> 'till_bill',
  'required', 'the owner switches the step on again');
select is(pg_temp.insert_order((select store_a2 from fx), 'app', 'takeaway', 'counter'), '{"error": "55000"}'::jsonb,
  'native: an app takeaway paid at the counter is refused (the till switched while it was placed)');
select is(pg_temp.insert_order((select store_a2 from fx), 'app', 'takeaway', 'vietqr'), '{"till_bill": false}'::jsonb,
  'native: an app takeaway paid online is a native order');
select is(pg_temp.insert_order((select store_a2 from fx), 'app', 'table', 'counter'), '{"till_bill": false}'::jsonb,
  'native: an app table order paid at the counter is a native order');

-- 4. The new internal functions are no API ------------------------------------------------------------------------

select is((select bool_or(has_function_privilege(r, f, 'execute'))
           from unnest(array['anon', 'authenticated', 'service_role']) r,
                unnest(array['app.till_bill_earned_elsewhere(uuid, date, text, uuid)', 'app.till_bill_touch_order()']) f), false,
  'neither anon, authenticated nor the service role executes the new internal functions');

select * from finish();
rollback;
