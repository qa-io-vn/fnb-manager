-- C13: a voucher's life on orders (migration voucher_orders, ADR-074; GA-029, GA-070).
-- Techniques: state transitions of the voucher (available -> held -> used; held -> available when the order is
-- cancelled by the customer, by staff with its refund, by the payment window's end through the minute job, or at the
-- next placement once the window passed; used stays used after a refund; a hold given back after the voucher's last day
-- reads expired); boundary values of the payment window (the next placement at due - 1 s finds it held, at due gives it
-- back); error guessing of the race (a second order taking a held voucher, the unique index as the last guard; the
-- parallel race is jobs:integration/ordering-concurrency); object-level authorisation (another customer's and another
-- tenant's voucher; nothing written); and regression: an order without a voucher, the stamp reward (its discount, its
-- name, its sales fact), a takeaway paid online (the attempt is the discounted total), the counter's view of the
-- order, and the stamps of a completed order with a free drink.
begin;
select plan(54);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000031201'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000031202'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000031201'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000031202'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000031201'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000031209'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031201'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031202'::uuid as brand_b,
  '99999999-9999-4999-8999-000000031201'::uuid as app_a,
  '99999999-9999-4999-8999-000000031202'::uuid as app_b,
  'eeeeeeee-eeee-4eee-8eee-000000031201'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000031202'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000031203'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000031211'::uuid as cust1_u,
  'eeeeeeee-eeee-4eee-8eee-000000031212'::uuid as cust2_u,
  'eeeeeeee-eeee-4eee-8eee-000000031213'::uuid as cust3_u,
  'eeeeeeee-eeee-4eee-8eee-000000031214'::uuid as cust4_u,
  'eeeeeeee-eeee-4eee-8eee-000000031219'::uuid as custb_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031251'), ('cat_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031252'),
  ('coffee', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031201'), ('cake', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031202'), ('item_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031203'),
  ('cf', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031211'), ('ck', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031212'), ('b_1', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031213'),
  ('table_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031271'), ('table_b1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031272'),
  ('amt', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031281'), ('gift_coffee', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031282'), ('short', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031283');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'voucher-312-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from fx cross join lateral (values
  (fx.owner_u, null::uuid), (fx.manager_u, null), (fx.staff_u, null), (fx.cust1_u, fx.tenant_a), (fx.cust2_u, fx.tenant_a), (fx.cust3_u, fx.tenant_a),
  (fx.cust4_u, fx.tenant_a), (fx.custb_u, fx.tenant_b)
) as u (id, tenant);
insert into public.tenants (id, slug, name)
select tenant_a, 'voucher-312-a', 'Voucher 312 A' from fx union all
select tenant_b, 'voucher-312-b', 'Voucher 312 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'voucher-312-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'voucher-312-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, business_day_start_minutes, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name, 240,
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 'v312-a1', 'vs-1', 'Synthetic store A1'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 'v312-b1', 'vs-9', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, manager_u, 'manager'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, staff_u, 'staff'::public.tenant_role, array[store_a1] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-312-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-312-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-312-' || right(u::text, 2), u from fx, unnest(array[cust1_u, cust2_u, cust3_u, cust4_u]) u union all
select tenant_b, app_b, 'syn-zalo-312-b', custb_u from fx;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required)
select s, t, 'native', true, array['table', 'takeaway'], array['counter', 'vietqr'], false
from fx, lateral (values (store_a1, tenant_a), (store_b1, tenant_b)) as v (s, t);
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx union all
select pg_temp.id('cat_b'), tenant_b, brand_b, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select pg_temp.id('coffee'), tenant_a, brand_a, pg_temp.id('cat'), 'Cà phê', true, array['table', 'takeaway'] from fx union all
select pg_temp.id('cake'), tenant_a, brand_a, pg_temp.id('cat'), 'Bánh', false, array['table', 'takeaway'] from fx union all
select pg_temp.id('item_b'), tenant_b, brand_b, pg_temp.id('cat_b'), 'Món B', true, array['table'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id('cf'), tenant_a, brand_a, pg_temp.id('coffee'), null, 30000, 10, true from fx union all
select pg_temp.id('ck'), tenant_a, brand_a, pg_temp.id('cake'), null, 20000, 10, true from fx union all
select pg_temp.id('b_1'), tenant_b, brand_b, pg_temp.id('item_b'), null, 20000, 10, true from fx;
insert into public.store_tables (id, tenant_id, store_id, label)
select pg_temp.id('table_a1'), tenant_a, store_a1, 'Bàn 1' from fx union all
select pg_temp.id('table_b1'), tenant_b, store_b1, 'Bàn B' from fx;
-- staff and the manager are on shift at A1 for the whole month (cash and card are taken and handed back on a shift)
insert into public.staff_shifts (tenant_id, store_id, user_id, business_date, clock_in_at, opening_cash)
select tenant_a, store_a1, u, date '2026-11-30', timestamptz '2026-11-30 04:00+07', 0 from fx, unnest(array[staff_u, manager_u]) u;
insert into public.coupons (id, tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, reward_menu_item_ids, min_bill_amount, valid_days, status)
select pg_temp.id('amt'), tenant_a, brand_a, 'amt', 'Giảm 10.000đ', 'amount_off'::public.coupon_reward_kind, 10000, null::uuid[], 20000, 30, 'active'::public.coupon_status from fx union all
select pg_temp.id('gift_coffee'), tenant_a, brand_a, 'gift-coffee', 'Tặng cà phê', 'free_item', null, array[pg_temp.id('coffee')], 0, 30, 'active' from fx union all
select pg_temp.id('short'), tenant_a, brand_a, 'short', 'Một ngày', 'amount_off', 10000, null, 20000, 1, 'active' from fx;

-- Vouchers: v1..v7 of the amount offer for customer 1, g1 a coffee gift for customer 4, s1 a one-day voucher for customer 1,
-- all issued on Monday 2026-11-30 at 06:00.
create temp table vouchers (name text primary key, id uuid);
insert into vouchers
select 'v' || n, (app.offer_voucher_issue(c, l, 'campaign', null, '2026-11-30 06:00+07')).id
from generate_series(1, 7) n, public.coupons c, app.customer_logins l, fx
where c.id = pg_temp.id('amt') and l.user_id = fx.cust1_u;
insert into vouchers
select 'g1', (app.offer_voucher_issue(c, l, 'campaign', null, '2026-11-30 06:00+07')).id
from public.coupons c, app.customer_logins l, fx where c.id = pg_temp.id('gift_coffee') and l.user_id = fx.cust4_u;
insert into vouchers
select 's1', (app.offer_voucher_issue(c, l, 'campaign', null, '2026-11-30 06:00+07')).id
from public.coupons c, app.customer_logins l, fx where c.id = pg_temp.id('short') and l.user_id = fx.cust1_u;
create function pg_temp.v(p_name text) returns uuid language sql stable as $$ select id from vouchers where name = p_name $$;

-- Helpers (the pattern of 299): JSON or {"error": SQLSTATE}; instants in +07; reads after a call are volatile.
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
create function pg_temp.at(p_text text) returns timestamptz language sql immutable as $$ select (p_text || '+07')::timestamptz $$;
create function pg_temp.place(p_user uuid, p_voucher uuid, p_payment text, p_lines jsonb, p_total integer, p_at text, p_extra jsonb default '{}'::jsonb)
returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.customer_place_order(%L::jsonb, %L)$q$,
    jsonb_build_object('request_id', gen_random_uuid(), 'store', 'vs-1', 'type', 'table',
      'table_token', (select app.table_qr_token(t.tenant_id, t.id, t.qr_version) from public.store_tables t where t.id = pg_temp.id('table_a1')),
      'payment', p_payment, 'lines', p_lines, 'expected_total', p_total)
      || case when p_voucher is null then '{}'::jsonb else jsonb_build_object('voucher', p_voucher) end || p_extra, pg_temp.at(p_at)));
$$;
create function pg_temp.coffee(p_qty integer default 1) returns jsonb language sql stable as $$
  select jsonb_build_array(jsonb_build_object('size', pg_temp.id('cf'), 'qty', p_qty));
$$;
create function pg_temp.vs(p_name text) returns text language sql volatile as $$
  select status || coalesce(':' || (select app.order_display_no(o.order_no) from public.orders o where o.id = v.order_id), '') from public.offer_vouchers v where v.id = pg_temp.v(p_name);
$$;
create function pg_temp.os(p_order uuid) returns text language sql volatile as $$
  select status::text || ':' || payment_status::text from public.orders where id = p_order;
$$;
create function pg_temp.act(p_user uuid, p_order uuid, p_action text, p_at text, p_reason text default null) returns text language sql as $$
  select coalesce(r ->> 'state', r ->> 'refusal', r ->> 'error') from (select pg_temp.call(p_user, format($q$select app.counter_order_act(%L, %L, %s, %L, %L)$q$, p_order, p_action,
    (select o.version from public.orders o where o.id = p_order), p_reason, pg_temp.at(p_at))) as r) x;
$$;
create function pg_temp.take(p_user uuid, p_order uuid, p_method text, p_at text) returns text language sql as $$
  select coalesce(r ->> 'state', r ->> 'refusal', r ->> 'error') from (select pg_temp.call(p_user, format($q$select app.counter_record_payment(%L, %L, %s, %s, %L)$q$, p_order, p_method,
    (select o.total from public.orders o where o.id = p_order), (select o.version from public.orders o where o.id = p_order), pg_temp.at(p_at))) as r) x;
$$;
create function pg_temp.finish(p_user uuid, p_order uuid, p_at text) returns text language plpgsql as $$
begin
  perform pg_temp.act(p_user, p_order, 'start', p_at);
  perform pg_temp.act(p_user, p_order, 'done', p_at);
  perform pg_temp.act(p_user, p_order, 'complete', p_at);
  return pg_temp.os(p_order);
end;
$$;
create function pg_temp.stamps(p_user uuid) returns text language sql volatile as $$
  select c.stamps::text from public.stamp_cards c join app.customer_logins l on l.id = c.customer_login_id where l.user_id = p_user;
$$;
create temp table orders_seen (name text primary key, id uuid);
create function pg_temp.keep(p_name text, p_answer jsonb) returns text language plpgsql as $$
begin
  insert into orders_seen values (p_name, (p_answer -> 'order' ->> 'id')::uuid);
  return coalesce(p_answer ->> 'refusal', p_answer ->> 'state', p_answer ->> 'error');
end;
$$;
create function pg_temp.o(p_name text) returns uuid language sql stable as $$ select id from orders_seen where name = p_name $$;

-- 1. available -> held -> available (the customer cancels) -> held -> used ---------------------------------------------------

select is(pg_temp.vs('v1'), 'available', 'a voucher starts available');
select is((select pg_temp.keep('o1', pg_temp.place(cust1_u, pg_temp.v('v1'), 'counter', pg_temp.coffee(), 20000, '2026-11-30 09:00')) from fx), 'placed',
  'an order pays at the counter with the voucher');
select is(pg_temp.vs('v1'), 'held:#001', 'the voucher is held by the order');
select is((select pg_temp.call(cust1_u, format('select app.customer_cancel_order(%L, %L)', pg_temp.o('o1'), pg_temp.at('2026-11-30 09:01'))) ->> 'state' from fx),
  'cancelled', 'the customer cancels the unpaid order');
select is(pg_temp.vs('v1'), 'available', 'the cancellation gives the voucher back');
select isnt((select released_at from public.offer_vouchers where id = pg_temp.v('v1')), null, 'when it was given back is recorded');
select is((select pg_temp.keep('o2', pg_temp.place(cust1_u, pg_temp.v('v1'), 'counter', pg_temp.coffee(), 20000, '2026-11-30 09:02')) from fx), 'placed',
  'the voucher given back is used for the next order');
select is((select pg_temp.take(staff_u, pg_temp.o('o2'), 'cash', '2026-11-30 09:03') from fx), 'paid', 'staff take the discounted total in cash');
select is(pg_temp.vs('v1'), 'held:#002', 'a paid order still only holds the voucher');
select is((select pg_temp.finish(staff_u, pg_temp.o('o2'), '2026-11-30 09:10') from fx), 'completed:paid', 'the order completes');
select is(pg_temp.vs('v1'), 'used:#002', 'completion uses the voucher');
select is((select pg_temp.place(cust1_u, pg_temp.v('v1'), 'counter', pg_temp.coffee(), 20000, '2026-11-30 09:20') ->> 'refusal' from fx), 'voucher_used',
  'a used voucher cannot be used again');

-- 2. A refund after completion leaves the voucher used --------------------------------------------------------------------

select is((select pg_temp.call(manager_u, format($q$select app.counter_refund(%L, 20000, 'khách trả lại', %L)$q$, pg_temp.o('o2'), pg_temp.at('2026-11-30 09:30')))
  ->> 'state' from fx), 'succeeded', 'a manager refunds the completed order in full');
select is(pg_temp.vs('v1'), 'used:#002', 'the voucher stays used: its discount was part of the sale');

-- 3. Staff cancel a paid order: refund due, voucher given back -----------------------------------------------------------

select is((select pg_temp.keep('o3', pg_temp.place(cust1_u, pg_temp.v('v2'), 'counter', pg_temp.coffee(), 20000, '2026-11-30 10:00')) from fx), 'placed',
  'another order with another voucher');
select is((select pg_temp.take(staff_u, pg_temp.o('o3'), 'cash', '2026-11-30 10:01') from fx), 'paid', 'paid in cash');
select is((select pg_temp.act(staff_u, pg_temp.o('o3'), 'cancel', '2026-11-30 10:02', 'item_unavailable') from fx), 'ok', 'staff cancel the paid order');
select is((select array[pg_temp.os(pg_temp.o('o3')), pg_temp.vs('v2'), (select r.amount::bigint::text from public.order_refunds r where r.order_id = pg_temp.o('o3'))]),
  array['cancelled:refund_pending', 'available', '20000'], 'the refund due is the discounted total paid, and the voucher is back');

-- 4. The payment window: the minute job, and the next placement -----------------------------------------------------------

select is((select pg_temp.keep('o4', pg_temp.place(cust1_u, pg_temp.v('v3'), 'vietqr', pg_temp.coffee(), 20000, '2026-11-30 11:00')) from fx), 'awaiting_payment',
  'an order paid by transfer waits for its payment');
select is(pg_temp.vs('v3'), 'held', 'its voucher is held while the payment is open (no number yet)');
select is((select (payment_due_at at time zone 'Asia/Ho_Chi_Minh')::text from public.orders where id = pg_temp.o('o4')), '2026-11-30 11:15:00',
  'its payment window ends at 11:15 (the store''s 15 minutes)');
select is((app.ordering_tick(pg_temp.at('2026-11-30 11:15:00')) ->> 'payment_timeouts')::integer >= 1, true, 'the minute job cancels it when the window ends');
select is(array[pg_temp.os(pg_temp.o('o4')), pg_temp.vs('v3')], array['cancelled:unpaid', 'available'], 'the window''s end gives the voucher back');

select is((select pg_temp.keep('o5', pg_temp.place(cust1_u, pg_temp.v('v4'), 'vietqr', pg_temp.coffee(), 20000, '2026-11-30 12:00')) from fx), 'awaiting_payment',
  'another order waits for its payment with v4');
select is((select pg_temp.place(cust1_u, pg_temp.v('v4'), 'counter', pg_temp.coffee(), 20000, '2026-11-30 12:14:59') ->> 'refusal' from fx), 'voucher_held',
  'a second before the window ends, the voucher is still held');
select is((select pg_temp.keep('o6', pg_temp.place(cust1_u, pg_temp.v('v4'), 'counter', pg_temp.coffee(), 20000, '2026-11-30 12:15:00')) from fx), 'placed',
  'when the window ends, the next order takes the voucher before any job runs');
select is((select array[pg_temp.os(pg_temp.o('o5')), cancel_actor, cancel_reason] from public.orders where id = pg_temp.o('o5')),
  array['cancelled:unpaid', 'system', 'payment_timeout'], 'the lapsed order was cancelled as the job would');
select is(pg_temp.vs('v4'), 'held:' || (select app.order_display_no(order_no) from public.orders where id = pg_temp.o('o6')), 'the new order holds it');

-- 5. The race: one voucher, two orders -----------------------------------------------------------------------------------

select is((select pg_temp.place(cust1_u, pg_temp.v('v4'), 'counter', pg_temp.coffee(), 20000, '2026-11-30 12:11') ->> 'refusal' from fx), 'voucher_held',
  'a second order cannot take a voucher held by an open order');
select is((select pg_temp.place(cust1_u, pg_temp.v('v4'), 'counter', pg_temp.coffee(), 20000, '2026-11-30 12:11') -> 'order' from fx), 'null'::jsonb,
  'and it is not placed');
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
select is(pg_temp.err(format($$insert into public.orders (tenant_id, brand_id, store_id, source, customer_login_id, order_type, table_label, business_date,
    order_no, status, payment_status, payment_method, subtotal, discount_amount, total, request_id, request_hash, placed_at, accepted_at, voucher_id)
  select o.tenant_id, o.brand_id, o.store_id, 'app', o.customer_login_id, 'table', 'Bàn 1', o.business_date, 99, 'accepted', 'unpaid', 'counter', 30000, 10000, 20000,
    gen_random_uuid(), repeat('a', 64), now(), now(), o.voucher_id from public.orders o where o.id = %L$$, pg_temp.o('o6'))), '23505',
  'the database refuses a second order with a voucher that an order still holds, whatever wrote it');

-- 6. A hold given back after the voucher's last day ----------------------------------------------------------------------

select is((select pg_temp.keep('o7', pg_temp.place(cust1_u, pg_temp.v('s1'), 'counter', pg_temp.coffee(), 20000, '2026-12-01 23:00')) from fx), 'placed',
  'a one-day voucher is used on its last day');
select is((select pg_temp.call(cust1_u, format('select app.customer_cancel_order(%L, %L)', pg_temp.o('o7'), pg_temp.at('2026-12-02 00:30'))) ->> 'state' from fx),
  'cancelled', 'the order is cancelled after the day ended');
select is((select app.offer_voucher_state(v, c, pg_temp.at('2026-12-02 00:30')) from public.offer_vouchers v join public.coupons c on c.id = v.coupon_id
  where v.id = pg_temp.v('s1')), 'expired', 'the voucher is back but reads expired');
select is((select pg_temp.place(cust1_u, pg_temp.v('s1'), 'counter', pg_temp.coffee(), 20000, '2026-12-02 00:31') ->> 'refusal' from fx), 'voucher_expired',
  'and cannot be used');

-- 7. Whose voucher ----------------------------------------------------------------------------------------------------------

select is((select pg_temp.place(cust2_u, pg_temp.v('v5'), 'counter', pg_temp.coffee(), 20000, '2026-11-30 13:00') ->> 'refusal' from fx), 'voucher_unknown',
  'another customer cannot use customer 1''s voucher');
select is((select pg_temp.call(custb_u, format($q$select app.customer_place_order(%L::jsonb, %L)$q$, jsonb_build_object('request_id', gen_random_uuid(), 'store', 'vs-9',
    'type', 'table', 'table_token', (select app.table_qr_token(t.tenant_id, t.id, t.qr_version) from public.store_tables t where t.id = pg_temp.id('table_b1')),
    'payment', 'counter', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('b_1'), 'qty', 1)), 'expected_total', 10000, 'voucher', pg_temp.v('v5')),
    pg_temp.at('2026-11-30 13:00'))) ->> 'refusal' from fx), 'voucher_unknown', 'another tenant''s customer cannot either');
select is(array[pg_temp.vs('v5'), (select count(*)::text from public.orders o join app.customer_logins l on l.id = o.customer_login_id join fx on l.user_id = fx.cust2_u)],
  array['available', '0'], 'nothing was written');

-- 8. Regression: no voucher, the stamp reward, a takeaway paid online, the counter's view, the stamps ----------------------

select is((select pg_temp.place(cust2_u, null, 'counter', pg_temp.coffee(), 30000, '2026-11-30 14:00') -> 'order' -> 'offer' from fx), 'null'::jsonb,
  'an order without a voucher is as before: no offer');
-- customer 3 completes nine coffees, which issue the stamp reward, then uses it
select is((select pg_temp.keep('o9', pg_temp.place(cust3_u, null, 'counter', pg_temp.coffee(9), 270000, '2026-11-30 14:10')) from fx), 'placed', 'nine coffees');
select is((select pg_temp.take(staff_u, pg_temp.o('o9'), 'cash', '2026-11-30 14:11') || '/' || pg_temp.finish(staff_u, pg_temp.o('o9'), '2026-11-30 14:15') from fx),
  'paid/completed:paid', 'paid and completed: a stamp reward is issued');
select is((select pg_temp.keep('o10', pg_temp.place(cust3_u, null, 'counter', pg_temp.coffee(2), 30000, '2026-11-30 14:20', '{"use_reward": true}')) from fx), 'placed',
  'the stamp reward takes off one coffee');
select is((select array[o.discount_amount::bigint::text, coalesce(o.discount_name, 'null'), (app.order_json(o, 'customer', now()) -> 'offer' ->> 'kind'),
  (app.order_json(o, 'customer', now()) -> 'offer' ->> 'name')] from public.orders o where o.id = pg_temp.o('o10')),
  array['30000', 'null', 'reward', 'Ly miễn phí'], 'the stamp reward''s discount keeps no voucher name; the order reads it as the reward');
select is((select pg_temp.take(staff_u, pg_temp.o('o10'), 'cash', '2026-11-30 14:21') || '/' || pg_temp.finish(staff_u, pg_temp.o('o10'), '2026-11-30 14:25') from fx),
  'paid/completed:paid', 'the reward order completes');
select is((select i.bill_discount_name || ':' || i.bill_discount_amount::bigint from public.invoices i where i.external_id = 'native-' || pg_temp.o('o10')),
  'Phần thưởng tích điểm:30000', 'its sales fact keeps the stamp reward''s name');
-- a takeaway paid online: the attempt asks for the discounted total
select is((select pg_temp.keep('o11', pg_temp.call(cust1_u, format($q$select app.customer_place_order(%L::jsonb, %L)$q$, jsonb_build_object('request_id', gen_random_uuid(),
    'store', 'vs-1', 'type', 'takeaway', 'payment', 'vietqr', 'lines', pg_temp.coffee(), 'expected_total', 20000, 'voucher', pg_temp.v('v6')),
    pg_temp.at('2026-11-30 15:00')))) from fx), 'awaiting_payment', 'a takeaway with a voucher waits for its online payment');
select is((select (r -> 'order' ->> 'total') || '/' || (r -> 'order' -> 'offer' ->> 'amount')
  from (select pg_temp.call(cust1_u, format('select app.customer_order(%L, %L)', pg_temp.o('o11'), pg_temp.at('2026-11-30 15:00'))) as r from fx) x),
  '20000/10000', 'the customer''s order reads the discounted total and its offer');
select is((select pg_temp.call(staff_u, format('select app.counter_order(%L, %L)', pg_temp.o('o6'), pg_temp.at('2026-11-30 15:00'))) -> 'offer' from fx),
  '{"kind": "voucher", "name": "Giảm 10.000đ", "amount": 10000}'::jsonb, 'the counter reads the voucher''s name and discount on the order');
-- a coffee given free by a voucher: the order's drinks earn their stamps as without it
select is((select pg_temp.keep('o12', pg_temp.place(cust4_u, pg_temp.v('g1'), 'counter', pg_temp.coffee(2), 30000, '2026-11-30 16:00')) from fx), 'placed',
  'two coffees, one given by a voucher');
select is((select pg_temp.take(staff_u, pg_temp.o('o12'), 'cash', '2026-11-30 16:01') || '/' || pg_temp.finish(staff_u, pg_temp.o('o12'), '2026-11-30 16:05')
  || '/' || pg_temp.stamps(cust4_u) from fx),
  'paid/completed:paid/2', 'both drinks earn a stamp: a voucher does not change the stamps (an owner question, ADR-074)');

-- 9. The customer's data: the copy lists the vouchers; deleting the login deletes them, the orders keep the discount -------

select is((select jsonb_array_length(pg_temp.call(cust1_u, format('select app.customer_export_data(%L)', pg_temp.at('2026-12-02 09:00'))) -> 'offers') from fx), 8,
  'customer 1''s copy of their data lists their eight vouchers');
select is((select pg_temp.call(cust4_u, format('select app.customer_delete_account(true, %L)', pg_temp.at('2026-12-02 09:00'))) ->> 'state' from fx), 'deleted',
  'customer 4, who never joined, deletes their account');
select is((select count(*)::integer from public.offer_vouchers where id = pg_temp.v('g1')), 0, 'their voucher went with the login');
select is((select array[coalesce(o.voucher_id::text, 'null'), o.discount_name, o.discount_amount::bigint::text] from public.orders o where o.id = pg_temp.o('o12')),
  array['null', 'Tặng cà phê', '30000'], 'their order keeps its discount and the offer''s name, without the link');

select * from finish();
rollback;
