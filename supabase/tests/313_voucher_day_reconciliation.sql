-- Acceptance criterion 6 with vouchers (C13; migration voucher_orders, ADR-074): "Doanh thu ngày trên ứng dụng khớp
-- tổng giao dịch của cổng thanh toán và tiền mặt cuối ca". A day at a native store whose orders carry vouchers of every
-- kind (a percent paid in cash, a free item that makes an order free, an amount paid by transfer through the gateway, an
-- amount paid by card and partly refunded) beside an order without one: the sales facts carry each discount as a bill
-- discount under the offer's name with the discounted total as net and paid, the e-invoice lines add up to what the
-- order holds (the "Chiết khấu" line), and the day's reconciliation still matches the gateway, the card slips and the
-- counted cash. The figures are computed again straight from the rows (the oracle of 299) and compared.
-- Techniques: equivalence partitions of the money of a day with discounts (cash, card, VietQR, nothing to pay, a partial
-- refund), boundary values (an order of 0; a discount equal to the subtotal), state transitions of the day (an open shift
-- does not match; the counted drawer matches), and the oracle (the reconciliation, the invoices and the e-invoice lines
-- recomputed from the orders, payments, refunds and shifts).
begin;
select plan(24);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000031301'::uuid as tenant_a,
  'cccccccc-cccc-4ccc-8ccc-000000031301'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000031301'::uuid as store_a1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031301'::uuid as brand_a,
  '99999999-9999-4999-8999-000000031301'::uuid as app_a,
  'eeeeeeee-eeee-4eee-8eee-000000031301'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000031302'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000031303'::uuid as cashier_u,
  'eeeeeeee-eeee-4eee-8eee-000000031311'::uuid as cust1_u,
  'eeeeeeee-eeee-4eee-8eee-000000031312'::uuid as cust2_u,
  'eeeeeeee-eeee-4eee-8eee-000000031313'::uuid as cust3_u,
  'eeeeeeee-eeee-4eee-8eee-000000031314'::uuid as cust4_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031351'), ('coffee', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031301'), ('cake', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031302'),
  ('cf_s', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031311'), ('cf_l', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031312'), ('ck', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031313'),
  ('table_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031371'),
  ('pct20', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031381'), ('gift_cake', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031382'), ('amt10', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031383');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'recon-313-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from fx cross join lateral (values
  (fx.owner_u, null::uuid), (fx.manager_u, null), (fx.cashier_u, null), (fx.cust1_u, fx.tenant_a), (fx.cust2_u, fx.tenant_a), (fx.cust3_u, fx.tenant_a),
  (fx.cust4_u, fx.tenant_a)
) as u (id, tenant);
insert into public.tenants (id, slug, name) select tenant_a, 'recon-313-a', 'Recon 313 A' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name) select account_a, tenant_a, 'mock', 'recon-313-a', 'Synthetic account A' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select store_a1, tenant_a, account_a, 'r313-a1', 'vr-1', 'Synthetic store A1',
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, manager_u, 'manager'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, cashier_u, 'staff'::public.tenant_role, array[store_a1] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids) select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-313-zapp-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-313-' || right(u::text, 2), u from fx, unnest(array[cust1_u, cust2_u, cust3_u, cust4_u]) u;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, staff_presence_required)
select store_a1, tenant_a, 'native', true, array['table', 'takeaway'], false from fx;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select pg_temp.id('coffee'), tenant_a, brand_a, pg_temp.id('cat'), 'Cà phê', true, array['table', 'takeaway'] from fx union all
select pg_temp.id('cake'), tenant_a, brand_a, pg_temp.id('cat'), 'Bánh', false, array['table', 'takeaway'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id('cf_s'), tenant_a, brand_a, pg_temp.id('coffee'), 'S', 25000, 10, true from fx union all
select pg_temp.id('cf_l'), tenant_a, brand_a, pg_temp.id('coffee'), 'L', 40000, 20, false from fx union all
select pg_temp.id('ck'), tenant_a, brand_a, pg_temp.id('cake'), null, 20000, 10, true from fx;
insert into public.store_tables (id, tenant_id, store_id, label, area) select pg_temp.id('table_a1'), tenant_a, store_a1, 'Bàn 1', 'Tầng 1' from fx;
insert into public.coupons (id, tenant_id, brand_id, reward_key, name, reward_kind, reward_percent, reward_amount, reward_menu_item_ids, min_bill_amount, status)
select pg_temp.id('pct20'), tenant_a, brand_a, 'pct20', 'Giảm 20%', 'percent_off'::public.coupon_reward_kind, 20::numeric, null::numeric, null::uuid[], 0::numeric, 'active'::public.coupon_status from fx union all
select pg_temp.id('gift_cake'), tenant_a, brand_a, 'gift-cake', 'Tặng bánh', 'free_item', null, null, array[pg_temp.id('cake')], 0, 'active' from fx union all
select pg_temp.id('amt10'), tenant_a, brand_a, 'amt10', 'Giảm 10.000đ', 'amount_off', null, 10000, null, 20000, 'active' from fx;
create temp table vouchers (name text primary key, id uuid);
insert into vouchers
select v.name, (app.offer_voucher_issue(c, l, 'campaign', null, '2026-12-01 06:00+07')).id
from (values ('a', 'pct20', 'cust1'), ('c', 'gift_cake', 'cust3'), ('d', 'amt10', 'cust1'), ('e', 'amt10', 'cust4')) as v (name, coupon, who)
join public.coupons c on c.id = pg_temp.id(v.coupon)
cross join fx
join app.customer_logins l on l.user_id = case v.who when 'cust1' then fx.cust1_u when 'cust3' then fx.cust3_u else fx.cust4_u end;
create function pg_temp.v(p_name text) returns uuid language sql stable as $$ select id from vouchers where name = p_name $$;
create temp table qr as
select s.id as store_id, app.counter_qr_token(s.tenant_id, s.id, 1) as token from public.stores s join fx on s.id = fx.store_a1;

-- Helpers (the pattern of 299).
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
create function pg_temp.line(p_size text) returns jsonb language sql stable as $$ select jsonb_build_object('size', pg_temp.id(p_size), 'qty', 1) $$;
create function pg_temp.place(p_user uuid, p_payment text, p_lines jsonb, p_total integer, p_voucher uuid, p_at timestamptz) returns uuid language sql as $$
  select (pg_temp.call(p_user, format($q$select app.customer_place_order(%L::jsonb, %L)$q$,
    jsonb_build_object('request_id', gen_random_uuid(), 'store', 'vr-1', 'type', 'table',
      'table_token', (select app.table_qr_token(t.tenant_id, t.id, t.qr_version) from public.store_tables t where t.id = pg_temp.id('table_a1')),
      'payment', p_payment, 'lines', p_lines, 'expected_total', p_total)
      || case when p_voucher is null then '{}'::jsonb else jsonb_build_object('voucher', p_voucher) end, p_at)) -> 'order' ->> 'id')::uuid;
$$;
create function pg_temp.take(p_user uuid, p_order uuid, p_method text, p_at timestamptz) returns text language sql as $$
  select pg_temp.call(p_user, format($q$select app.counter_record_payment(%L, %L, %s, %s, %L)$q$, p_order, p_method,
    (select o.total from public.orders o where o.id = p_order), (select o.version from public.orders o where o.id = p_order), p_at)) ->> 'state';
$$;
create function pg_temp.online(p_order uuid, p_amount numeric, p_ref text, p_at timestamptz) returns text language plpgsql as $$
declare
  v_order public.orders;
  v_attempt jsonb;
begin
  select o.* into v_order from public.orders o where o.id = p_order;
  v_attempt := app.checkout_begin(jsonb_build_object('user_id', (select l.user_id from app.customer_logins l where l.id = v_order.customer_login_id),
    'order_id', p_order, 'method', 'vietqr', 'idempotency_key', 'key-' || regexp_replace(p_ref, '[^A-Za-z0-9_-]', '-', 'g'), 'for', 'customer'), p_at);
  return (v_attempt -> 'payment' ->> 'amount') || ':' || (app.checkout_settle(jsonb_build_object('provider_id', (select p.id from public.payment_providers p
      where p.brand_id = (select brand_a from fx) and p.method = 'vietqr' and p.store_id is null), 'provider_ref', p_ref, 'amount', p_amount, 'success', true,
      'candidates', jsonb_build_array(v_attempt -> 'payment' ->> 'reference')), p_at + interval '1 minute') ->> 'outcome');
end;
$$;
create function pg_temp.act(p_user uuid, p_order uuid, p_action text, p_at timestamptz) returns text language sql as $$
  select pg_temp.call(p_user, format($q$select app.counter_order_act(%L, %L, %s, %L, %L)$q$, p_order, p_action,
    (select o.version from public.orders o where o.id = p_order), null, p_at)) ->> 'state';
$$;
create function pg_temp.finish(p_user uuid, p_order uuid, p_at timestamptz) returns text language plpgsql as $$
begin
  perform pg_temp.act(p_user, p_order, 'start', p_at);
  perform pg_temp.act(p_user, p_order, 'done', p_at + interval '1 minute');
  perform pg_temp.act(p_user, p_order, 'complete', p_at + interval '2 minutes');
  return (select status::text || '/' || payment_status::text from public.orders where id = p_order);
end;
$$;
create function pg_temp.recon(p_date date) returns jsonb language sql as $$
  select pg_temp.call((select owner_u from fx), format($q$select app.manager_day_reconciliation(%L, %L)$q$, (select store_a1 from fx), p_date));
$$;
create function pg_temp.summary(p_date date) returns text language sql as $$
  select (r ->> 'revenue') || '/' || (r ->> 'online_confirmed') || '/' || (r ->> 'card') || '/' || (r -> 'cash' ->> 'counted') || '/'
    || (r ->> 'difference') || '/' || (r ->> 'shifts_open') || '/' || (r ->> 'matched')
  from pg_temp.recon(p_date) r;
$$;
-- the oracle of 299: revenue, gateway, card and counted cash straight from the rows
create function pg_temp.oracle(p_store uuid, p_date date) returns text language sql stable as $$
  select (
      select coalesce(sum(i.net_amount), 0)::bigint from public.invoices i join public.pos_accounts a on a.id = i.pos_account_id and a.connector = 'native'
      where i.store_id = p_store and i.business_date = p_date and i.status <> 'voided')
    || '/' || (
      (select coalesce(sum(p.amount), 0) from public.order_payments p join public.orders o on o.id = p.order_id
       where o.store_id = p_store and o.business_date = p_date and o.status = 'completed' and p.method in ('vietqr', 'zalo_checkout')
         and p.status = 'succeeded' and p.provider_ref is not null))::bigint
    || '/' || (
      (select coalesce(sum(p.amount), 0) from public.order_payments p join public.orders o on o.id = p.order_id
       where o.store_id = p_store and o.business_date = p_date and o.status = 'completed' and p.method = 'card' and p.status = 'succeeded')
      - (select coalesce(sum(r.amount), 0) from public.order_refunds r join public.orders o on o.id = r.order_id
         where o.store_id = p_store and o.business_date = p_date and o.status = 'completed' and r.method = 'card' and r.status = 'succeeded'))::bigint
    || '/' || (select coalesce(sum(s.counted_cash - s.opening_cash), 0)::bigint from public.staff_shifts s
      where s.store_id = p_store and s.business_date = p_date and s.status <> 'open');
$$;
create function pg_temp.lines_sum(p_order uuid) returns bigint language sql volatile as $$
  select sum((l ->> 'amount')::bigint) from jsonb_array_elements(app.einvoice_lines_json((select o from public.orders o where o.id = p_order),
    (select m.paid - m.refunded from app.order_money(p_order) m))) as x (l);
$$;

-- 0. VietQR in the gateway's sandbox, and the cashier's shift ------------------------------------------------------------

select is(pg_temp.call((select owner_u from fx), format($q$select app.checkout_set_provider(%L::jsonb, %L)$q$,
    jsonb_build_object('brand', (select brand_a from fx), 'method', 'vietqr', 'adapter', 'mock', 'mode', 'sandbox', 'secret_name', 'PAYMENT_BANK_BRAND_1',
      'settings', jsonb_build_object('bank_bin', '970400', 'bank_name', 'Ngân hàng mẫu', 'account_number', '0123456789', 'account_name', 'CUA HANG MAU',
        'reference_prefix', 'FNB')), pg_temp.at('2026-12-01 06:00'))) ->> 'state', 'saved', 'the owner switches VietQR on in the sandbox');
select is(pg_temp.call((select cashier_u from fx), format($q$select app.staff_clock_in(%L, %L, 500000, %L)$q$, (select store_a1 from fx),
  (select token from qr), pg_temp.at('2026-12-01 07:00'))) ->> 'state', 'clocked_in', 'the cashier clocks in with 500,000');

-- 1. The day's orders --------------------------------------------------------------------------------------------------------

create temp table o (name text primary key, id uuid);
insert into o select 'a', pg_temp.place(cust1_u, 'counter', jsonb_build_array(pg_temp.line('cf_l'), pg_temp.line('ck')), 48000, pg_temp.v('a'), pg_temp.at('2026-12-01 08:00')) from fx;
insert into o select 'b', pg_temp.place(cust2_u, 'counter', jsonb_build_array(pg_temp.line('cf_s')), 25000, null, pg_temp.at('2026-12-01 08:10')) from fx;
insert into o select 'c', pg_temp.place(cust3_u, 'counter', jsonb_build_array(pg_temp.line('ck')), 0, pg_temp.v('c'), pg_temp.at('2026-12-01 08:20')) from fx;
insert into o select 'd', pg_temp.place(cust1_u, 'vietqr', jsonb_build_array(pg_temp.line('cf_l')), 30000, pg_temp.v('d'), pg_temp.at('2026-12-01 08:30')) from fx;
insert into o select 'e', pg_temp.place(cust4_u, 'counter', jsonb_build_array(pg_temp.line('cf_l'), pg_temp.line('ck')), 50000, pg_temp.v('e'), pg_temp.at('2026-12-01 08:40')) from fx;
create function pg_temp.o(p_name text) returns uuid language sql stable as $$ select id from o where name = p_name $$;
select is((select count(*)::integer from o where id is not null), 5, 'five orders are placed, four with a voucher');
select is((select string_agg(x.name || ':' || o.subtotal::bigint || '-' || o.discount_amount::bigint || '=' || o.total::bigint, ' ' order by x.name)
  from o x join public.orders o on o.id = x.id), 'a:60000-12000=48000 b:25000-0=25000 c:20000-20000=0 d:40000-10000=30000 e:60000-10000=50000',
  'each order is its subtotal less its discount');
select is(pg_temp.take(cashier_u, pg_temp.o('a'), 'cash', pg_temp.at('2026-12-01 08:01')) || '/' || pg_temp.take(cashier_u, pg_temp.o('b'), 'card', pg_temp.at('2026-12-01 08:11'))
  || '/' || pg_temp.take(cashier_u, pg_temp.o('e'), 'card', pg_temp.at('2026-12-01 08:41')), 'paid/paid/paid',
  'the cashier takes 48,000 in cash, 25,000 and 50,000 by card') from fx;
select is(pg_temp.online(pg_temp.o('d'), 30000, 'mock:tx-313-1', pg_temp.at('2026-12-01 08:31')), '30000:confirmed',
  'the transfer is asked for and confirmed at the discounted 30,000');
select is((select string_agg(pg_temp.finish(cashier_u, x.id, pg_temp.at('2026-12-01 09:00')), ',' order by x.name) from o x cross join fx),
  'completed/paid,completed/paid,completed/paid,completed/paid,completed/paid', 'every order completes; the free one was paid by its voucher');
select is((select pg_temp.call(manager_u, format($q$select app.counter_refund(%L, 5000, 'một ly bị đổ', %L)$q$, pg_temp.o('e'), pg_temp.at('2026-12-01 10:00')))
  ->> 'state' from fx), 'succeeded', 'a manager hands 5,000 back by card on order e');
select is((select count(*)::integer from public.offer_vouchers v where v.id in (select id from vouchers) and v.status = 'used'), 4, 'the four vouchers are used');

-- 2. The sales facts ----------------------------------------------------------------------------------------------------------

select is((select i.status::text || ':' || i.gross_amount::bigint || ':' || i.bill_discount_amount::bigint || ':' || i.bill_discount_name || ':' || i.net_amount::bigint
    || ':' || i.paid_amount::bigint from public.invoices i where i.external_id = 'native-' || pg_temp.o('a')),
  'completed:60000:12000:Giảm 20%:48000:48000', 'the percent order: gross at list prices, the discount under the offer''s name, net and paid the total');
select is((select sum(l.gross_amount)::bigint from public.invoice_lines l join public.invoices i on i.id = l.invoice_id where i.external_id = 'native-' || pg_temp.o('a')),
  60000::bigint, 'its lines keep the list prices (the discount is on the bill)');
select is((select string_agg(p.payment_method_external_id || ':' || p.amount::bigint, ',') from public.invoice_payments p join public.invoices i on i.id = p.invoice_id
  where i.external_id = 'native-' || pg_temp.o('a')), 'cash:48000', 'its payment is the 48,000 taken');
select is((select i.gross_amount::bigint || ':' || i.bill_discount_amount::bigint || ':' || i.net_amount::bigint || ':' || i.paid_amount::bigint
    || ':' || (select count(*) from public.invoice_payments p where p.invoice_id = i.id) from public.invoices i where i.external_id = 'native-' || pg_temp.o('c')),
  '20000:20000:0:0:0', 'the free order: its discount is its gross, nothing net, paid or in its payments');
select is((select p.payment_method_external_id || ':' || p.amount::bigint || ':' || (p.reference_no is not null) from public.invoice_payments p
  join public.invoices i on i.id = p.invoice_id where i.external_id = 'native-' || pg_temp.o('d')), 'vietqr:30000:true', 'the transfer of the discounted total, with its reference');
select is((select i.status::text || ':' || i.bill_discount_amount::bigint || ':' || i.net_amount::bigint from public.invoices i where i.external_id = 'native-' || pg_temp.o('e')),
  'edited:10000:45000', 'the partly refunded order keeps its discount and nets the refund');
select is((select i.bill_discount_name from public.invoices i where i.external_id = 'native-' || pg_temp.o('b')), null, 'the order without a voucher has no bill discount');

-- 3. The e-invoice lines add up to what each order holds ---------------------------------------------------------------------

select is(pg_temp.lines_sum(pg_temp.o('a')), 48000::bigint, 'the percent order''s e-invoice lines add up to 48,000');
select ok(app.einvoice_lines_json((select o from public.orders o where o.id = pg_temp.o('a')), 48000) @> '[{"name": "Chiết khấu", "amount": -12000}]',
  'with a "Chiết khấu" line of the discount');
select is(pg_temp.lines_sum(pg_temp.o('c')), 0::bigint, 'the free order''s lines add up to 0');
select is(pg_temp.lines_sum(pg_temp.o('e')), 45000::bigint, 'the refunded order''s lines add up to what it holds (45,000)');

-- 4. The day's reconciliation ----------------------------------------------------------------------------------------------

select is(pg_temp.summary(date '2026-12-01'), '148000/30000/70000/0/48000/1/false', 'with the shift still open the day does not match');
select is(pg_temp.call(cashier_u, format($q$select app.staff_clock_out(548000, %L)$q$, pg_temp.at('2026-12-01 18:00'))) ->> 'state', 'closed',
  'the cashier counts 548,000: the opening and the 48,000 taken in cash') from fx;
select is(pg_temp.summary(date '2026-12-01'), '148000/30000/70000/48000/0/0/true',
  'revenue 148,000 = 30,000 by transfer + 70,000 by card (75,000 less the 5,000 handed back) + 48,000 of cash: matched');
select is((select (r ->> 'revenue') || '/' || (r ->> 'online_confirmed') || '/' || (r ->> 'card') || '/' || (r -> 'cash' ->> 'counted') from pg_temp.recon(date '2026-12-01') r),
  pg_temp.oracle((select store_a1 from fx), date '2026-12-01'), 'the reconciliation equals the oracle computed from the rows');

select * from finish();
rollback;
