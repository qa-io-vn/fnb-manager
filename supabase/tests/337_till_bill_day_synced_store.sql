-- 337: a store's business day is synced, for the match of the iPOS bills, only by a sync of that store (ADR-079,
-- amended 2026-12-01; migration till_bill_day_synced_store).
-- Techniques: equivalence partitions of the runs that must leave a bill pending (another store's run, an invoice from
-- earlier in the day, a partial, failed or master-data run, a run that ended before the day did, a run of another POS
-- account or tenant) and of those that decide it (a run listing the store, an older run without stores, a window run
-- of both stores); boundary values of the run's start and end at the store's day end (one second before, exactly, after)
-- and of its range (the day before, the day itself, the day after); a decision table of app.till_bill_day_synced over
-- store coverage × kind × status × range × start; state transitions of a bill through the match (pending kept with
-- every non-counting run together, then not_found, its stamps held and the managers' count moving once; a pending bill
-- on none of the page's three filters, listed under Cần xem only once flagged, as the runbook says); error guessing
-- (the run of store A after store B's day end that the review found, a morning run after a missed nightly); security:
-- tenant isolation (another tenant's run naming the store), store isolation of the waiting bills (another store's
-- manager, the store's staff), the store's own POS account, the grants and attributes of the function, and the
-- managers' "last sync" read from the store's own runs only.
begin;
select plan(59);

-- Fixture (synthetic): tenant 1 with stores A and B on one POS account (both till iPOS with the bill step required,
-- delivery zones free) and a second POS account without stores; tenant 2 with store C on its own account. An owner,
-- staff of A and B, a manager of B, tenant 2's owner. Customers 1 to 4 of tenant 1 joined the phone programme
-- (members), 5 to 12 are visitors. Every order is a delivery of 60,000 completed with its bill typed; no invoice is
-- synced for B's bills. D is 2026-12-01; a store's day ends at midnight (+07) after its business date.
create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000337001'::uuid as tenant_1,
  'dddddddd-dddd-4ddd-8ddd-000000337002'::uuid as tenant_2,
  'cccccccc-cccc-4ccc-8ccc-000000337001'::uuid as account_1,
  'cccccccc-cccc-4ccc-8ccc-000000337003'::uuid as account_1b,
  'cccccccc-cccc-4ccc-8ccc-000000337002'::uuid as account_2,
  'ffffffff-ffff-4fff-8fff-000000337001'::uuid as store_a,
  'ffffffff-ffff-4fff-8fff-000000337002'::uuid as store_b,
  'ffffffff-ffff-4fff-8fff-000000337009'::uuid as store_c,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000337001'::uuid as brand_1,
  '99999999-9999-4999-8999-000000337001'::uuid as app_1,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000337001'::uuid as programme_1,
  'eeeeeeee-eeee-4eee-8eee-000000337001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000337002'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000337003'::uuid as manager_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000337004'::uuid as owner_2_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000337051'), ('item', 'aaaaaaaa-aaaa-4aaa-8aaa-000000337052'), ('s30', 'aaaaaaaa-aaaa-4aaa-8aaa-000000337053'),
  ('zone_a', 'aaaaaaaa-aaaa-4aaa-8aaa-000000337061'), ('zone_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000337062'),
  ('r_staff', 'aaaaaaaa-aaaa-4aaa-8aaa-000000337071'), ('r_manager_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000337072');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000003371' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 12) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'till-bill-337-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all select staff_u, null from fx union all
  select manager_b_u, null from fx union all select owner_2_u, null from fx union all
  select c.u, fx.tenant_1 from custs c, fx
) u;
insert into public.tenants (id, slug, name)
select tenant_1, 'till-bill-337-1', 'Till bill 337 one' from fx union all
select tenant_2, 'till-bill-337-2', 'Till bill 337 two' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_1, tenant_1, 'mock', 'till-bill-337-1', 'Synthetic account 1' from fx union all
select account_1b, tenant_1, 'mock', 'till-bill-337-1b', 'Synthetic account 1b' from fx union all
select account_2, tenant_2, 'mock', 'till-bill-337-2', 'Synthetic account 2' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a, fx.tenant_1, fx.account_1, 't337-a', 'tb-337-1', 'Synthetic store A'),
  (fx.store_b, fx.tenant_1, fx.account_1, 't337-b', 'tb-337-2', 'Synthetic store B'),
  (fx.store_c, fx.tenant_2, fx.account_2, 't337-c', 'tb-337-9', 'Synthetic store C')
) as s (id, tenant, account, ext, code, name);
update public.loyalty_store_settings set bill_audit_sample_pct = 0 where tenant_id in (select tenant_1 from fx union all select tenant_2 from fx);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_1, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_1, staff_u, 'staff', array[store_a, store_b] from fx union all
select tenant_1, manager_b_u, 'manager', array[store_b] from fx union all
select tenant_2, owner_2_u, 'owner', null from fx;
insert into public.staff_roster (id, tenant_id, display_name, role, store_ids, status, user_id, paired_at)
select pg_temp.id('r_staff'), tenant_1, 'Nhân viên Một', 'staff'::public.tenant_role, array[store_a, store_b], 'active', staff_u, now() - interval '9 days' from fx union all
select pg_temp.id('r_manager_b'), tenant_1, 'Quản lý Một', 'manager', array[store_b], 'active', manager_b_u, now() - interval '9 days' from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_1, tenant_1, 'brand-1', 'Synthetic brand 1', array[store_a, store_b] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_1, tenant_1, brand_1, 'synthetic-337-app-1', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
select store_a, tenant_1, 'ipos', true, array['table', 'takeaway', 'delivery'], array['counter'], false, 100 from fx union all
select store_b, tenant_1, 'ipos', true, array['table', 'takeaway', 'delivery'], array['counter'], false, 100 from fx;
-- the step is switched as the owner would (a direct write of till_bill is not granted to anyone)
update public.store_ordering_settings set till_bill = 'required', till_source = 'Mini App' where store_id in (select store_a from fx union all select store_b from fx);
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
select pg_temp.id('cat'), tenant_1, brand_1, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select pg_temp.id('item'), tenant_1, brand_1, pg_temp.id('cat'), 'Cà phê sữa', true, array['table', 'takeaway', 'delivery'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id('s30'), tenant_1, brand_1, pg_temp.id('item'), null, 30000, 10, true from fx;
insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes)
select pg_temp.id('zone_a'), tenant_1, store_a, 'Khu chính', array['Phường Một'], 0, null::numeric, 0, 30 from fx union all
select pg_temp.id('zone_b'), tenant_1, store_b, 'Khu chính', array['Phường Một'], 0, null, 0, 30 from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
select tenant_1, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-337', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07'
from fx;
insert into public.loyalty_programmes (id, tenant_id, name, starts_on, notification_decision, status, welcome_stamps, stamp_min_bill_amount, point_unit_amount, points_per_unit)
select programme_1, tenant_1, 'Thẻ tích dấu', date '2026-11-01', 'below_threshold'::public.loyalty_notification_decision, 'active'::public.loyalty_programme_status, 0, 30000, 10000, 1 from fx;
insert into ids
select 'customer_' || n, app.loyalty_customer_for_phone(fx.tenant_1, '0900337' || lpad(n::text, 3, '0'), timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 4) n;
insert into ids
select 'member_' || n, app.loyalty_join(fx.tenant_1, pg_temp.id('customer_' || n), 'mini_app', fx.store_b, fx.brand_1, 'syn-zalo-337-' || n, timestamptz '2026-11-20 09:00+07')
from fx cross join generate_series(1, 4) n;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select fx.tenant_1, fx.app_1, 'syn-zalo-337-' || c.n, c.u, case when c.n <= 4 then pg_temp.id('customer_' || c.n) end
from fx, custs c;

-- Helpers: instants in +07; every call answers JSON or {"error": SQLSTATE}.
create function pg_temp.at(p_text text) returns timestamptz language sql immutable as $$ select (p_text || '+07')::timestamptz $$;
create function pg_temp.call(p_user uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce((select jsonb_build_object('kind', 'customer', 'tenant_id', l.tenant_id) from app.customer_logins l where l.user_id = p_user), '{}'::jsonb))::text, true);
  begin
    execute p_sql into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
create function pg_temp.v(p_order uuid) returns integer language sql stable as $$ select version from public.orders where id = p_order $$;
create function pg_temp.bv(p_order uuid) returns integer language sql stable as $$ select coalesce((select version from public.order_till_bills where order_id = p_order), 0) $$;
-- a delivery of customer n at store A (tb-337-1) or B (tb-337-2) on a day, made, its bill typed, paid at the door and
-- delivered by the staff member of both stores; a bill total other than 60,000 carries a reason and a note
create function pg_temp.completed(p_n integer, p_store text, p_day text, p_no text, p_bill_total numeric default 60000) returns uuid language plpgsql as $$
declare
  v_staff uuid := (select staff_u from fx);
  v_answer jsonb;
  v uuid;
begin
  v_answer := pg_temp.call(pg_temp.c(p_n), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', p_store, 'type', 'delivery', 'payment', 'counter',
      'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 2)), 'expected_total', 60000,
      'delivery', jsonb_build_object('zone', case p_store when 'tb-337-2' then pg_temp.id('zone_b') else pg_temp.id('zone_a') end,
        'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử', 'receiver_phone', '0912345678', 'policy_version', 'pn-337')),
    pg_temp.at(p_day || ' 10:00')));
  v := (v_answer -> 'order' ->> 'id')::uuid;
  if v is null then
    raise exception 'customer % could not order at % on %: %', p_n, p_store, p_day, v_answer;
  end if;
  perform pg_temp.call(v_staff, format('select app.counter_order_act(%L, %L, %s, null, %L::timestamptz)', v, 'start', pg_temp.v(v), pg_temp.at(p_day || ' 10:05')));
  perform pg_temp.call(v_staff, format('select app.counter_order_act(%L, %L, %s, null, %L::timestamptz)', v, 'done', pg_temp.v(v), pg_temp.at(p_day || ' 10:15')));
  perform pg_temp.call(v_staff, format('select app.counter_save_till_bill(%L, %L, %s, %L, %L, null::jsonb, %s, %L::timestamptz)',
    v, p_no, p_bill_total, case when p_bill_total <> 60000 then 'ipos_price_stale' end, case when p_bill_total <> 60000 then 'Giá cũ trên iPOS' end,
    pg_temp.bv(v), pg_temp.at(p_day || ' 10:20')));
  perform pg_temp.call(v_staff, format('select app.counter_delivery_act(%L, %L, %s, null, null, %L::timestamptz)', v, 'out_for_delivery', pg_temp.v(v), pg_temp.at(p_day || ' 10:25')));
  perform pg_temp.call(v_staff, format('select app.counter_record_payment(%L, %L, %s, %s, %L::timestamptz)', v, 'cash', 60000, pg_temp.v(v), pg_temp.at(p_day || ' 10:45')));
  perform pg_temp.call(v_staff, format('select app.counter_delivery_act(%L, %L, %s, null, null, %L::timestamptz)', v, 'delivered', pg_temp.v(v), pg_temp.at(p_day || ' 10:50')));
  return v;
end;
$$;
-- a synced iPOS invoice of a store (its own POS account)
create function pg_temp.invoice(p_store uuid, p_no text, p_day date, p_at text) returns uuid language sql as $$
  insert into public.invoices (tenant_id, store_id, pos_account_id, external_id, receipt_no, sold_at, business_date, source_name, gross_amount, net_amount, paid_amount, status)
  select s.tenant_id, s.id, s.pos_account_id, 'syn-337-' || p_no || '-' || p_day, p_no, pg_temp.at(p_at), p_day, 'Mini App', 60000, 60000, 60000, 'completed'
  from public.stores s where s.id = p_store
  returning id;
$$;
-- a sync run of a POS account (tenant 1's shared account unless named), closed with a status
create function pg_temp.run(p_stores uuid[], p_store uuid, p_kind text, p_status text, p_from date, p_to date, p_started text, p_finished text,
  p_account uuid default null) returns void language sql as $$
  insert into public.sync_runs (tenant_id, pos_account_id, store_id, store_ids, kind, range_start, range_end, started_at, finished_at, status)
  select a.tenant_id, a.id, p_store, p_stores, p_kind::public.sync_kind, p_from, p_to, pg_temp.at(p_started), pg_temp.at(p_finished), p_status::public.sync_status
  from public.pos_accounts a where a.id = coalesce(p_account, (select account_1 from fx));
$$;
create function pg_temp.no_runs() returns void language sql as $$
  delete from public.sync_runs where tenant_id in (select tenant_1 from fx union all select tenant_2 from fx);
$$;
-- the match of a business date of tenant 1 the next morning, after any sync
create function pg_temp.decide(p_day date default date '2026-12-01') returns jsonb language plpgsql as $$
begin
  return app.reconcile_order_bills((select tenant_1 from fx), p_day, pg_temp.at('2026-12-02 08:00'));
end;
$$;
-- app.till_bill_day_synced(B, D) with one run and nothing else
create function pg_temp.synced_with(p_stores uuid[], p_store uuid, p_kind text, p_status text, p_from date, p_to date, p_started text, p_finished text,
  p_account uuid default null) returns boolean language plpgsql as $$
declare
  v boolean;
begin
  perform pg_temp.no_runs();
  perform pg_temp.run(p_stores, p_store, p_kind, p_status, p_from, p_to, p_started, p_finished, p_account);
  v := app.till_bill_day_synced((select store_b from fx), date '2026-12-01');
  perform pg_temp.no_runs();
  return v;
end;
$$;
create function pg_temp.queue(p_user uuid, p_store uuid) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_till_bill_queue(%L, 'open', %L)$q$, p_store, pg_temp.at('2026-12-02 08:00')));
$$;
create function pg_temp.queue_in(p_user uuid, p_store uuid, p_state text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_till_bill_queue(%L, %L, %L)$q$, p_store, p_state, pg_temp.at('2026-12-02 08:00')));
$$;
-- the bills the page can show: those of its three filters (Cần xem, Đã kiểm tra, Khớp; TILL_BILL_FILTERS), never pending
create function pg_temp.shown(p_user uuid, p_store uuid) returns text language plpgsql as $$
declare
  v_state text;
  v jsonb;
  v_out text[] := '{}';
begin
  foreach v_state in array array['open', 'checked', 'matched'] loop
    v := pg_temp.queue_in(p_user, p_store, v_state);
    if v ? 'error' then
      return 'error ' || (v ->> 'error');
    end if;
    v_out := v_out || array(select v_state || ':' || (i ->> 'bill_no') from jsonb_array_elements(v -> 'items') i);
  end loop;
  return array_to_string(array(select x from unnest(v_out) x order by x), ',');
end;
$$;

create temp table m (k text primary key, id uuid);
insert into m values
  ('a_found', pg_temp.completed(5, 'tb-337-1', '2026-12-01', '6001')),
  ('a_lost', pg_temp.completed(6, 'tb-337-1', '2026-12-01', '6002')),
  ('b_visitor', pg_temp.completed(7, 'tb-337-2', '2026-12-01', '7001')),
  ('b_member', pg_temp.completed(1, 'tb-337-2', '2026-12-01', '7002', 50000)),
  ('b_null', pg_temp.completed(8, 'tb-337-2', '2026-11-30', '7101')),
  ('b_window', pg_temp.completed(9, 'tb-337-2', '2026-11-29', '7201')),
  ('b_edge', pg_temp.completed(10, 'tb-337-2', '2026-11-28', '7301'));
create function pg_temp.m(p_k text) returns uuid language sql stable as $$ select id from m where k = p_k $$;
create function pg_temp.ms(p_k text) returns text language sql stable as $$ select match_state from public.order_till_bills where order_id = pg_temp.m(p_k) $$;
create function pg_temp.b() returns text language sql stable as $$ select pg_temp.ms('b_visitor') || '|' || pg_temp.ms('b_member') $$;
create function pg_temp.cap() returns text language sql stable as $$
  select c.state || ':' || coalesce(c.queue_reason, '-') from public.bill_captures c where c.order_id = pg_temp.m('b_member')
$$;
create function pg_temp.flagged() returns integer language sql stable as $$
  select count(*)::integer from public.order_till_bill_events e join public.order_till_bills b on b.id = e.bill_id
  where b.store_id = (select store_b from fx) and b.business_date = date '2026-12-01' and e.action = 'flagged'
$$;
select pg_temp.invoice((select store_a from fx), '6001', date '2026-12-01', '2026-12-01 10:22');

-- 0. The fixture: every order completed with its bill; B's member order waits for a manager (10.000đ under) ---------

select is((select array_agg(o.status::text || ':' || b.bill_no || ':' || b.match_state order by m.k) from m join public.orders o on o.id = m.id
           join public.order_till_bills b on b.order_id = m.id),
  array['completed:6001:pending', 'completed:6002:pending', 'completed:7301:pending', 'completed:7002:pending', 'completed:7101:pending',
        'completed:7001:pending', 'completed:7201:pending'],
  'seven orders of the step completed with their bills typed, nothing decided yet');
select is(pg_temp.cap(), 'queued:disagreement', 'B''s member order: its stamps wait for a manager (the bill 10.000đ under the order)');

-- 1. Runs that must leave B's bills pending (each alone, the match the next morning) -----------------------------------

-- the review's case: an incremental run of store A after B's day end, its window holding D
select pg_temp.no_runs();
select pg_temp.run(array[(select store_a from fx)], (select store_a from fx), 'incremental', 'succeeded', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31');
select pg_temp.decide();
select is(pg_temp.b(), 'pending|pending', 'an incremental run of store A after the day end does not decide store B''s bills');
select is(pg_temp.ms('a_lost'), 'not_found', 'while the same run decides store A''s own bill with no invoice');
select is(pg_temp.ms('a_found'), 'matched', 'and links A''s synced invoice');
select is(pg_temp.queue((select manager_b_u from fx), (select store_b from fx)) ->> 'last_sync_at', null,
  'B''s managers read no sync of B: A''s run is not B''s data');
select is(pg_temp.queue((select owner_u from fx), (select store_a from fx)) ->> 'last_sync_at', to_jsonb(pg_temp.at('2026-12-02 00:31')) #>> '{}',
  'A''s list reads A''s run');

-- an invoice of B from earlier in the day says nothing of the rest of the day
select pg_temp.no_runs();
create temp table early as select pg_temp.invoice((select store_b from fx), '7999', date '2026-12-01', '2026-12-01 09:00') as id;
select pg_temp.decide();
select is(pg_temp.b(), 'pending|pending', 'store B with only an invoice from earlier in the day: pending');
delete from public.invoices where id = (select id from early);

select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'partial', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31');
select pg_temp.decide();
select is(pg_temp.b(), 'pending|pending', 'a partial run of B (a day handed off) does not decide');

select pg_temp.no_runs();
select pg_temp.run(null, null, 'master_data', 'succeeded', date '2026-12-01', date '2026-12-01', '2026-12-02 03:00', '2026-12-02 03:01');
select pg_temp.decide();
select is(pg_temp.b(), 'pending|pending', 'a master-data run of the account does not decide');
select is(pg_temp.queue((select manager_b_u from fx), (select store_b from fx)) ->> 'last_sync_at', null, 'nor is it read as B''s last sync');

select pg_temp.no_runs();
select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'succeeded', date '2026-11-29', date '2026-12-01', '2026-12-01 23:40', '2026-12-01 23:45');
select pg_temp.decide();
select is(pg_temp.b(), 'pending|pending', 'a run of B that finished before the day end does not decide');

select pg_temp.no_runs();
select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'succeeded', date '2026-11-29', date '2026-12-01', '2026-12-01 23:58', '2026-12-02 00:00');
select pg_temp.decide();
select is(pg_temp.b(), 'pending|pending', 'a run of B that finished exactly at the day end does not decide (the boundary)');

select pg_temp.no_runs();
select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'succeeded', date '2026-11-29', date '2026-12-01', '2026-12-01 23:58', '2026-12-02 00:05');
select pg_temp.decide();
select is(pg_temp.b(), 'pending|pending', 'nor one that started before the day end and finished after it: it may have read D before its last sales');

select pg_temp.no_runs();
select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'failed', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31');
select pg_temp.decide();
select is(pg_temp.b(), 'pending|pending', 'a failed run of B does not decide');

-- another tenant's run on its own account can name B only in store_ids (its store_id must be one of its tenant's stores)
select pg_temp.no_runs();
select pg_temp.run(array[(select store_b from fx)], null, 'incremental', 'succeeded', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31',
  (select account_2 from fx));
select pg_temp.decide();
select is(pg_temp.b(), 'pending|pending', 'tenant isolation: another tenant''s run naming store B never counts');
select is(pg_temp.queue((select manager_b_u from fx), (select store_b from fx)) ->> 'last_sync_at', null, 'nor is it read as B''s last sync');

select pg_temp.no_runs();
select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'succeeded', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31',
  (select account_1b from fx));
select pg_temp.decide();
select is(pg_temp.b(), 'pending|pending', 'a run of another POS account of the tenant naming B does not count: B''s data come from its own account');

-- every one of them at once, with A's run and B's early invoice: still pending, nothing flagged, the stamps not held
select pg_temp.no_runs();
select pg_temp.run(array[(select store_a from fx)], (select store_a from fx), 'incremental', 'succeeded', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31');
select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'partial', date '2026-11-30', date '2026-12-02', '2026-12-02 00:32', '2026-12-02 00:33');
select pg_temp.run(null, null, 'master_data', 'succeeded', date '2026-12-01', date '2026-12-01', '2026-12-02 03:00', '2026-12-02 03:01');
select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'succeeded', date '2026-11-29', date '2026-12-01', '2026-12-01 23:58', '2026-12-02 00:05');
select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'failed', date '2026-11-30', date '2026-12-02', '2026-12-02 00:40', '2026-12-02 00:41');
select pg_temp.run(array[(select store_b from fx)], null, 'incremental', 'succeeded', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31',
  (select account_2 from fx));
create temp table early2 as select pg_temp.invoice((select store_b from fx), '7998', date '2026-12-01', '2026-12-01 09:00') as id;
select is(pg_temp.decide() ->> 'till_bills_pending', '2', 'with every non-counting run and an early invoice together, the match counts B''s two bills pending');
select is(pg_temp.b(), 'pending|pending', 'B''s bills stay pending');
select is(pg_temp.flagged(), 0, 'no flagged event was ever logged for them');
select is(pg_temp.cap(), 'queued:disagreement', 'the member''s stamps are not held for the bill (queue reason unchanged)');
select is(pg_temp.queue((select manager_b_u from fx), (select store_b from fx)) #>> '{counts,open}', '0', 'and nothing counts on B''s Quản lý button');
-- what the runbook (operations.md, "after a missed night") tells a manager: the waiting bills are on none of the page's
-- three filters; the server keeps them only under pending, which the page never asks for nor counts on a chip
select is(pg_temp.shown((select manager_b_u from fx), (select store_b from fx)), '',
  'B''s page lists none of them: Cần xem, Đã kiểm tra and Khớp hold no pending bill');
select is(pg_temp.queue((select manager_b_u from fx), (select store_b from fx)) #>> '{counts,pending}', '5',
  'they count only as pending (B''s five bills of four days)');
select is((select string_agg(i ->> 'bill_no', ',' order by i ->> 'bill_no')
           from jsonb_array_elements(pg_temp.queue_in((select manager_b_u from fx), (select store_b from fx), 'pending') -> 'items') i),
  '7001,7002,7101,7201,7301', 'the server lists them under pending alone');

-- 2. Runs that decide: B's own sync after the day end ---------------------------------------------------------------

select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'succeeded', date '2026-11-30', date '2026-12-02', '2026-12-02 00:45', '2026-12-02 00:46');
select is(pg_temp.decide() ->> 'till_bills_flagged', '3', 'a succeeded run whose stores hold B, after the day end: the match flags B''s two bills beside A''s lost one');
select is(pg_temp.b(), 'not_found|not_found', 'not_found: B''s day is synced and iPOS has neither number');
select is(pg_temp.flagged(), 2, 'each flagged once');
select is(pg_temp.cap(), 'queued:till_bill', 'the member''s waiting stamps are now held for the bill');
select is(pg_temp.queue((select manager_b_u from fx), (select store_b from fx)) #>> '{counts,open}', '2', 'and B''s Quản lý button counts two');
select is(pg_temp.shown((select manager_b_u from fx), (select store_b from fx)), 'open:7001,open:7002',
  'pending → not_found moves the two bills onto Cần xem, the page''s only list of them');
select is(pg_temp.queue((select manager_b_u from fx), (select store_b from fx)) #>> '{counts,pending}', '3',
  'and out of pending (the three earlier days still wait)');
select is(pg_temp.queue((select manager_b_u from fx), (select store_b from fx)) ->> 'last_sync_at', to_jsonb(pg_temp.at('2026-12-02 00:46')) #>> '{}',
  'B''s list reads B''s own last sync');
select pg_temp.decide();
select is(pg_temp.flagged(), 2, 'a second match of the morning logs nothing again');
delete from public.invoices where id = (select id from early2);

-- an older run with neither store_id nor store_ids covers every store of the account (app.sync_run_covers_store)
select pg_temp.no_runs();
select pg_temp.decide(date '2026-11-30');
select is(pg_temp.ms('b_null'), 'pending', 'B''s bill of 2026-11-30 waits while no run holds the day');
select pg_temp.run(null, null, 'nightly', 'succeeded', date '2026-11-30', date '2026-11-30', '2026-12-01 02:00', '2026-12-01 02:05');
select pg_temp.decide(date '2026-11-30');
select is(pg_temp.ms('b_null'), 'not_found', 'an older nightly row without stores, after the day end, decides it (as the helper says: every store of the account)');

-- a window run of both stores (the nightly's shape since store_ids exist)
select pg_temp.no_runs();
select pg_temp.decide(date '2026-11-29');
select is(pg_temp.ms('b_window'), 'pending', 'B''s bill of 2026-11-29 waits while no run holds the day');
select pg_temp.run(array[(select store_a from fx), (select store_b from fx)], null, 'nightly', 'succeeded', date '2026-11-16', date '2026-11-29', '2026-11-30 02:00', '2026-11-30 02:20');
select pg_temp.decide(date '2026-11-29');
select is(pg_temp.ms('b_window'), 'not_found', 'a nightly window run of stores A and B decides it');

-- the start's boundary: one second before the day end does not count, exactly at it does
select pg_temp.no_runs();
select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'succeeded', date '2026-11-28', date '2026-11-28', '2026-11-28 23:59:59', '2026-11-29 00:01');
select pg_temp.decide(date '2026-11-28');
select is(pg_temp.ms('b_edge'), 'pending', 'a run of B started one second before the day end: pending');
select pg_temp.run(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'succeeded', date '2026-11-28', date '2026-11-28', '2026-11-29 00:00', '2026-11-29 00:01');
select pg_temp.decide(date '2026-11-28');
select is(pg_temp.ms('b_edge'), 'not_found', 'a run of B started exactly at the day end, its range the day itself: not_found');

-- 3. The decision table of app.till_bill_day_synced(B, D), one run at a time -----------------------------------------

select is(pg_temp.synced_with(array[(select store_b from fx)], (select store_b from fx), 'incremental', 'succeeded', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31'),
  true, 'B listed, incremental, succeeded, range over D, started after the end: synced');
select is(pg_temp.synced_with(array[(select store_a from fx)], (select store_a from fx), 'incremental', 'succeeded', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31'),
  false, 'A listed only: not synced');
select is(pg_temp.synced_with(array[(select store_a from fx)], (select store_b from fx), 'incremental', 'succeeded', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31'),
  false, 'store_ids win over store_id (A listed, store_id B): not synced');
select is(pg_temp.synced_with(null, (select store_b from fx), 'incremental', 'succeeded', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31'),
  true, 'no store_ids, store_id B: synced');
select is(pg_temp.synced_with(null, (select store_a from fx), 'incremental', 'succeeded', date '2026-11-30', date '2026-12-02', '2026-12-02 00:30', '2026-12-02 00:31'),
  false, 'no store_ids, store_id A: not synced');
select is(pg_temp.synced_with(array[(select store_b from fx)], null, 'backfill', 'succeeded', date '2026-11-01', date '2026-12-01', '2026-12-03 01:00', '2026-12-03 01:30'),
  true, 'a backfill of B over D, later: synced (any sales run)');
select is(pg_temp.synced_with(array[(select store_b from fx)], null, 'reconciliation', 'succeeded', date '2026-12-01', date '2026-12-01', '2026-12-02 09:00', '2026-12-02 09:01'),
  true, 'a reconciliation run of B over D: synced');
select is(pg_temp.synced_with(array[(select store_b from fx)], null, 'nightly', 'running', date '2026-11-18', date '2026-12-01', '2026-12-02 02:00', null),
  false, 'a nightly run of B still running: not synced');
select is(pg_temp.synced_with(array[(select store_b from fx)], null, 'nightly', 'succeeded', date '2026-11-17', date '2026-11-30', '2026-12-02 02:00', '2026-12-02 02:10'),
  false, 'a range ending the day before D: not synced');
select is(pg_temp.synced_with(array[(select store_b from fx)], null, 'nightly', 'succeeded', date '2026-12-02', date '2026-12-02', '2026-12-03 02:00', '2026-12-03 02:10'),
  false, 'a range starting the day after D: not synced');
select is(pg_temp.synced_with(array[(select store_b from fx)], null, 'nightly', 'succeeded', date '2026-12-01', date '2026-12-01', '2026-12-02 00:00', '2026-12-02 00:00'),
  true, 'a range of D alone, started at the day end: synced (both boundaries inclusive)');
select is(app.till_bill_day_synced((select store_b from fx), null) or app.till_bill_day_synced(null, date '2026-12-01') or app.till_bill_day_synced(gen_random_uuid(), date '2026-12-01'),
  false, 'no date, no store or an unknown store: not synced');

-- 4. Security: the function stays internal, the managers' list keeps its grants -------------------------------------

select is((select p.prosecdef::text || ':' || p.provolatile::text || ':' || array_to_string(p.proconfig, ',') from pg_proc p
           where p.oid = 'app.till_bill_day_synced(uuid, date)'::regprocedure), 'true:s:search_path=""',
  'app.till_bill_day_synced keeps security definer, stable and an empty search_path');
select ok(not has_function_privilege('anon', 'app.till_bill_day_synced(uuid, date)', 'execute')
  and not has_function_privilege('authenticated', 'app.till_bill_day_synced(uuid, date)', 'execute')
  and not has_function_privilege('service_role', 'app.till_bill_day_synced(uuid, date)', 'execute'),
  'and no API role may execute it');
select ok(not has_function_privilege('authenticated', 'app.manager_till_bill_queue(uuid, text, timestamptz)', 'execute')
  and has_function_privilege('authenticated', 'public.manager_till_bill_queue(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.manager_till_bill_queue(uuid, text)', 'execute'),
  'the managers'' list is still reached through its RPC only, by signed-in members');
select is(pg_temp.queue((select owner_2_u from fx), (select store_b from fx)) ->> 'error', '42501', 'another tenant''s owner reads nothing of B, its last sync included');
select is(pg_temp.queue_in((select manager_b_u from fx), (select store_a from fx), 'pending') ->> 'error', '42501',
  'store isolation: B''s manager reads nothing of A''s waiting bills');
select is(pg_temp.queue_in((select staff_u from fx), (select store_b from fx), 'pending') ->> 'error', '42501',
  'staff of the store read no waiting bills either (owners and managers only)');

select * from finish();
rollback;
