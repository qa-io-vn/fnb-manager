-- The delivery review's fixes (migration delivery_review_fixes, ADR-078 amended): a voucher given back by a failed
-- delivery used again, a paid delivery that fails owing its money back and the refund settled (cash and VietQR), "Đã
-- giao" on a partly refunded order, stamps taken back in proportion to the goods, the owner's data-subject deletion
-- blanking delivery details, the day's reconciliation and delivery offered only with the counter method.
-- Techniques: state transitions of the money of a failed delivery (paid -> refund_pending -> refunded, by cash at once
-- and by VietQR through the provider's confirmation; partly refunded -> completed); boundary values of the stamps taken
-- back (a refund of 18,000 of 75,000 with a fee of 15,000: one stamp of two, where the old rule took none; the rest of
-- the money: both); a decision table of delivery offered (counter in the methods or not); error guessing of the
-- returned voucher (23505 before the fix) and of a receiver phone that is the erased customer's on another customer's
-- order; privileges of the zones' CHECK helper.
begin;
select plan(48);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000032701'::uuid as tenant_a,
  'cccccccc-cccc-4ccc-8ccc-000000032701'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000032701'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000032702'::uuid as store_a2,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032701'::uuid as brand_a,
  '99999999-9999-4999-8999-000000032701'::uuid as app_a,
  'eeeeeeee-eeee-4eee-8eee-000000032701'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000032702'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000032703'::uuid as manager_u,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000032791'::uuid as member_c;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032751'), ('item', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032701'), ('s30', 'bbbbbbbb-bbbb-4bbb-8bbb-000000032711'),
  ('zone', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032761'), ('zone_a2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032762'), ('coupon', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032781');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000000328' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 12) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'delivery-327-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all select staff_u, null from fx union all select manager_u, null from fx union all
  select c.u, fx.tenant_a from custs c, fx
) u;
insert into public.tenants (id, slug, name) select tenant_a, 'delivery-327-a', 'Delivery 327 A' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name) select account_a, tenant_a, 'mock', 'delivery-327-a', 'Synthetic account A' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, fx.tenant_a, fx.account_a, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values (fx.store_a1, 't327-a1', 'dr-1', 'Synthetic store A1'), (fx.store_a2, 't327-a2', 'dr-2', 'Synthetic store A2')) as s (id, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, staff_u, 'staff'::public.tenant_role, array[store_a1] from fx union all
select tenant_a, manager_u, 'manager'::public.tenant_role, array[store_a1] from fx;
insert into public.staff_roster (tenant_id, display_name, role, store_ids, status, user_id, paired_at)
select tenant_a, 'Nhân viên Một', 'staff'::public.tenant_role, array[store_a1], 'active', staff_u, now() - interval '9 days' from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-327-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
-- customer 12 joined: a customer row with a phone, the subject of the data-subject deletion below
insert into public.customers (id, tenant_id, phone, name) select member_c, tenant_a, '+84' || '987600012', 'Khách Thành Viên' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select fx.tenant_a, fx.app_a, 'syn-zalo-327-' || c.n, c.u, case when c.n = 12 then fx.member_c end from fx, custs c;
-- A1 takes counter and VietQR; A2 delivers but takes VietQR only
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
select store_a1, tenant_a, 'native', true, array['takeaway', 'delivery'], array['counter', 'vietqr'], false, 100 from fx union all
select store_a2, tenant_a, 'native', true, array['takeaway', 'delivery'], array['vietqr'], false, 100 from fx;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select pg_temp.id('item'), tenant_a, brand_a, pg_temp.id('cat'), 'Cà phê sữa', true, array['takeaway', 'delivery'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id('s30'), tenant_a, brand_a, pg_temp.id('item'), null, 30000, 10, true from fx;
insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, eta_minutes)
select pg_temp.id('zone'), tenant_a, store_a1, 'Khu chính', array['Phường Một'], 15000, 30 from fx union all
select pg_temp.id('zone_a2'), tenant_a, store_a2, 'Khu A2', array['Phường Hai'], 15000, 30 from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
select tenant_a, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-327', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07' from fx;
insert into public.staff_shifts (tenant_id, store_id, user_id, business_date, clock_in_at, opening_cash)
select tenant_a, store_a1, u, date '2026-12-01', timestamptz '2026-12-01 07:00+07', 0 from fx, unnest(array[staff_u, manager_u]) u;
insert into public.coupons (id, tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, valid_days, status)
select pg_temp.id('coupon'), tenant_a, brand_a, 'amt10-327', 'Giảm 10.000đ', 'amount_off', 10000, 20000, 30, 'active' from fx;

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
create function pg_temp.request(p_qty integer, p_extra jsonb default '{}'::jsonb, p_phone text default '0912345678') returns jsonb language sql volatile as $$
  select jsonb_build_object('request_id', gen_random_uuid(), 'store', 'dr-1', 'type', 'delivery', 'payment', 'counter',
    'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', p_qty)), 'expected_total', 30000 * p_qty + 15000,
    'delivery', jsonb_build_object('zone', pg_temp.id('zone'), 'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử',
      'receiver_phone', p_phone, 'policy_version', 'pn-327')) || p_extra;
$$;
create function pg_temp.place_answer(p_n integer, p_request jsonb, p_at text default '2026-12-01 10:00') returns jsonb language sql as $$
  select pg_temp.call(pg_temp.c(p_n), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)', p_request, pg_temp.at(p_at)));
$$;
create function pg_temp.place(p_n integer, p_qty integer default 2, p_extra jsonb default '{}'::jsonb, p_phone text default '0912345678') returns uuid language sql as $$
  select (pg_temp.place_answer(p_n, pg_temp.request(p_qty, p_extra, p_phone)) -> 'order' ->> 'id')::uuid;
$$;
create function pg_temp.v(p_order uuid) returns integer language sql stable as $$ select version from public.orders where id = p_order $$;
create function pg_temp.staff(p_sql text) returns jsonb language sql as $$ select pg_temp.call((select staff_u from fx), p_sql) $$;
create function pg_temp.out(p_n integer, p_qty integer default 2, p_extra jsonb default '{}'::jsonb, p_phone text default '0912345678') returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.place(p_n, p_qty, p_extra, p_phone);
begin
  perform pg_temp.staff(format('select app.counter_order_act(%L, ''start'', %s, null, %L::timestamptz)', v, pg_temp.v(v), pg_temp.at('2026-12-01 10:05')));
  perform pg_temp.staff(format('select app.counter_order_act(%L, ''done'', %s, null, %L::timestamptz)', v, pg_temp.v(v), pg_temp.at('2026-12-01 10:15')));
  perform pg_temp.staff(format('select app.counter_delivery_act(%L, ''out_for_delivery'', %s, null, null, %L::timestamptz)', v, pg_temp.v(v), pg_temp.at('2026-12-01 10:20')));
  return v;
end;
$$;
create function pg_temp.pay_cash(p_order uuid) returns jsonb language sql as $$
  select pg_temp.staff(format('select app.counter_record_payment(%L, ''cash'', %s, %s, %L::timestamptz)',
    p_order, (select total::bigint from public.orders where id = p_order), pg_temp.v(p_order), pg_temp.at('2026-12-01 10:50')));
$$;
create function pg_temp.fail(p_order uuid, p_reason text default 'refused') returns jsonb language sql as $$
  select pg_temp.staff(format('select app.counter_delivery_act(%L, ''delivery_failed'', %s, %L, null, %L::timestamptz)',
    p_order, pg_temp.v(p_order), p_reason, pg_temp.at('2026-12-01 10:55')));
$$;
create function pg_temp.pstatus(p_order uuid) returns text language sql stable as $$ select payment_status::text from public.orders where id = p_order $$;

-- 1. A voucher given back by a failed delivery is used again ------------------------------------------------------

select app.offer_voucher_issue(c, l, 'campaign', null, '2026-11-30 06:00+07')
from public.coupons c, app.customer_logins l where c.id = pg_temp.id('coupon') and l.user_id = pg_temp.c(1);
create temp table vch as select v.id from public.offer_vouchers v join app.customer_logins l on l.id = v.customer_login_id where l.user_id = pg_temp.c(1);
create temp table o1 as select pg_temp.out(1, 2, jsonb_build_object('expected_total', 65000, 'voucher', (select id from vch))) as id;
select is(pg_temp.fail((select id from o1), 'not_reachable') -> 'order' ->> 'status', 'delivery_failed', 'a delivery holding a voucher fails');
select is((select status from public.offer_vouchers where id = (select id from vch)), 'available', 'the voucher is given back');
select is(pg_temp.place_answer(1, pg_temp.request(2, jsonb_build_object('expected_total', 65000, 'voucher', (select id from vch)))) ->> 'state', 'placed',
  'the next order with the voucher given back is placed (23505 before the fix)');
select is((select count(*)::integer from public.orders o where o.voucher_id = (select id from vch)), 2, 'the voucher names both orders: the failed one and the new one');

-- 2. A paid delivery that fails owes its money back -----------------------------------------------------------------

create temp table o2 as select pg_temp.out(2) as id;
select is(pg_temp.pay_cash((select id from o2)) ->> 'state', 'paid', 'the shipper took 75,000 in cash at the door, recorded at the counter');
select is(pg_temp.fail((select id from o2)) -> 'order' ->> 'status', 'delivery_failed', 'the delivery then fails: allowed with money recorded');
select is(pg_temp.pstatus((select id from o2)), 'refund_pending', 'its payment becomes refund_pending');
select is((select r.status || ' ' || r.method || ' ' || r.amount::bigint || ' ' || r.reason from public.order_refunds r where r.order_id = (select id from o2)),
  'due cash 75000 delivery failed: refused', 'a due refund of what was paid, in cash, with the failure''s reason');
select is((select e.amount::bigint from public.order_events e where e.order_id = (select id from o2) and e.to_state = 'delivery_failed'), 75000::bigint,
  'the failure''s event carries the amount owed back');
select is((select (i.params ->> 'refund_due')::bigint from app.customer_inbox i where i.order_id = (select id from o2) and i.kind = 'order_delivery_failed'), 75000::bigint,
  'the customer''s inbox says how much is owed back');
select is(pg_temp.staff(format('select app.counter_refund(%L, 75000, %L, %L::timestamptz)', (select id from o2), 'hoàn tiền giao không thành công', pg_temp.at('2026-12-01 11:00'))) ->> 'state',
  'succeeded', 'staff on shift hand the cash back: the due refund is settled');
select is(pg_temp.pstatus((select id from o2)), 'refunded', 'the order is refunded');
select is((select count(*)::integer from public.invoices i where i.external_id = 'native-' || (select id from o2)), 0, 'a failed delivery is never a sale');
select is((select count(*)::integer from public.stamp_entries e where e.order_id = (select id from o2)), 0, 'and earns no stamp');

-- the same with a transfer at the door (VietQR): not voidable, refunded through the provider
create temp table o3 as select pg_temp.out(3) as id;
insert into public.order_payments (tenant_id, store_id, order_id, method, amount, status, provider, provider_ref, idempotency_key, requested_at, settled_at)
select fx.tenant_a, fx.store_a1, o3.id, 'vietqr', 75000, 'succeeded', 'vietqr', 'SYN-REF-327-3', 'synthetic-key-327-3', pg_temp.at('2026-12-01 10:40'), pg_temp.at('2026-12-01 10:41')
from fx, o3;
select is(app.order_payment_succeeded((select id from o3), 75000, 'provider', null, pg_temp.at('2026-12-01 10:41')) ->> 'state', 'paid', 'a VietQR at the door is confirmed by the bank');
select is(pg_temp.fail((select id from o3), 'address_wrong') -> 'order' ->> 'payment_status', 'refund_pending', 'the delivery fails: the transfer is owed back');
select is(pg_temp.staff(format('select app.counter_refund(%L, 75000, %L, %L::timestamptz)', (select id from o3), 'hoàn chuyển khoản', pg_temp.at('2026-12-01 11:00'))) ->> 'state',
  'succeeded', 'staff record the shop''s transfer back: a VietQR refund settles at once through counter_refund alone (round two)');
select is(pg_temp.pstatus((select id from o3)), 'refunded', 'the order is refunded');
select is((select r.method || '/' || r.status from public.order_refunds r where r.order_id = (select id from o3)), 'vietqr/succeeded', 'the refund stays a VietQR one, never cash');
select is(
  (pg_temp.call((select manager_u from fx), format('select app.staff_shift_reconciliation(%L, %L::timestamptz)',
    (select s.id from public.staff_shifts s where s.user_id = (select staff_u from fx)), pg_temp.at('2026-12-01 11:30'))) -> 'reconciliation' -> 'not_in_drawer' -> 'vietqr_refunds'),
  '{"count": 1, "total": 75000}'::jsonb, 'the staff member''s shift lists it outside the drawer, beside the card refunds');
select is(
  (pg_temp.call((select manager_u from fx), format('select app.staff_shift_reconciliation(%L, %L::timestamptz)',
    (select s.id from public.staff_shifts s where s.user_id = (select staff_u from fx)), pg_temp.at('2026-12-01 11:30'))) -> 'reconciliation' -> 'cash_refunds'),
  '{"count": 1, "total": 75000}'::jsonb, 'and counts as cash only the cash refund of the earlier failed delivery');

-- 3. "Đã giao" on a partly refunded order, and stamps in proportion to the goods ----------------------------------

create temp table o4 as select pg_temp.out(4) as id;
select is(pg_temp.pay_cash((select id from o4)) ->> 'state', 'paid', 'a delivery of 60,000 with a fee of 15,000 is paid 75,000');
select is(pg_temp.call((select manager_u from fx), format('select app.counter_refund(%L, 5000, %L, %L::timestamptz)', (select id from o4), 'đền món đổ', pg_temp.at('2026-12-01 10:52'))) ->> 'state',
  'succeeded', 'a manager hands back 5,000 for a spilt drink while it is out');
select is(pg_temp.staff(format('select app.counter_delivery_act(%L, ''delivered'', %s, null, null, %L::timestamptz)', (select id from o4), pg_temp.v((select id from o4)),
  pg_temp.at('2026-12-01 10:55'))) -> 'order' ->> 'status', 'completed', '"Đã giao" on a partly refunded order completes it');
select is((select c.stamps from public.stamp_cards c join app.customer_logins l on l.id = c.customer_login_id where l.user_id = pg_temp.c(4)), 2,
  'it earns its two stamps at completion');
select is(pg_temp.call((select manager_u from fx), format('select app.counter_refund(%L, 13000, %L, %L::timestamptz)', (select id from o4), 'hoàn một phần', pg_temp.at('2026-12-01 11:10'))) ->> 'state',
  'succeeded', 'a manager refunds 13,000 more: 18,000 refunded of 75,000, of which 60,000 were goods');
select is((select c.stamps from public.stamp_cards c join app.customer_logins l on l.id = c.customer_login_id where l.user_id = pg_temp.c(4)), 1,
  'one stamp of two is taken back (2 x 18,000 / 60,000 = 0.6, half up), where a total with the fee took none');
select is(pg_temp.call((select manager_u from fx), format('select app.counter_refund(%L, 57000, %L, %L::timestamptz)', (select id from o4), 'hoàn hết', pg_temp.at('2026-12-01 11:20'))) ->> 'state',
  'succeeded', 'the rest is refunded');
select is((select c.stamps from public.stamp_cards c join app.customer_logins l on l.id = c.customer_login_id where l.user_id = pg_temp.c(4)), 0,
  'a full refund takes back every stamp');

-- 3b. Round two: a partly refunded delivery's stamps, and a failure while a refund is pending -----------------------

create temp table o8 as select pg_temp.out(8, 3) as id;
select is(pg_temp.pay_cash((select id from o8)) ->> 'state', 'paid', 'a delivery of 90,000 of goods with a fee of 15,000 is paid 105,000');
select is(pg_temp.call((select manager_u from fx), format('select app.counter_refund(%L, 60000, %L, %L::timestamptz)', (select id from o8), 'hai ly đổ', pg_temp.at('2026-12-01 10:52'))) ->> 'state',
  'succeeded', 'a manager hands back 60,000 for two spilt drinks while it is out');
select is(pg_temp.staff(format('select app.counter_delivery_act(%L, ''delivered'', %s, null, null, %L::timestamptz)', (select id from o8), pg_temp.v((select id from o8)),
  pg_temp.at('2026-12-01 10:55'))) -> 'order' ->> 'status', 'completed', '"Đã giao" completes the partly refunded delivery');
select is((select c.stamps from public.stamp_cards c join app.customer_logins l on l.id = c.customer_login_id where l.user_id = pg_temp.c(8)), 1,
  'it keeps 1 stamp of 3: the refund of 60,000 of 90,000 of goods takes back 2 at the completion');
select is(app.stamps_on_refund((select o from public.orders o where o.id = (select id from o8)), pg_temp.at('2026-12-01 11:00')), 0, 'running the take-back again takes nothing more');

create temp table o9 as select pg_temp.out(9) as id;
insert into public.order_payments (tenant_id, store_id, order_id, method, amount, status, provider, provider_ref, idempotency_key, requested_at, settled_at)
select fx.tenant_a, fx.store_a1, o9.id, 'zalo_checkout', 75000, 'succeeded', 'zalo_checkout', 'SYN-REF-327-9', 'synthetic-key-327-9', pg_temp.at('2026-12-01 10:40'), pg_temp.at('2026-12-01 10:41')
from fx, o9;
select is(app.order_payment_succeeded((select id from o9), 75000, 'provider', null, pg_temp.at('2026-12-01 10:41')) ->> 'state', 'paid', 'a delivery paid 75,000 with the Zalo wallet');
select is(pg_temp.call((select manager_u from fx), format('select app.counter_refund(%L, 20000, %L, %L::timestamptz)', (select id from o9), 'đền món', pg_temp.at('2026-12-01 10:45'))) ->> 'state',
  'pending', 'a manager refunds 20,000 through the wallet: pending with the provider');
select is(pg_temp.pstatus((select id from o9)), 'refund_pending', 'the order is refund_pending');
select is(pg_temp.fail((select id from o9), 'refused') -> 'order' ->> 'status', 'delivery_failed', 'the delivery then fails');
select is((select string_agg(r.status || ':' || r.amount::bigint, ',' order by r.requested_at) from public.order_refunds r where r.order_id = (select id from o9)),
  'pending:20000,due:55000', 'the money still held beyond the pending refund (55,000) is owed back as a due refund');
select is((select count(*)::integer from public.order_events e where e.order_id = (select id from o9) and e.action = 'refund_due'), 1, 'with one refund_due event');
create temp table o10 as select pg_temp.out(10) as id;
select is(pg_temp.fail((select id from o10), 'not_reachable') -> 'order' ->> 'payment_status', 'unpaid', 'an unpaid delivery that fails owes nothing');
select is((select count(*)::integer from public.order_events e where e.order_id = (select id from o10) and e.action = 'refund_due'), 0, 'and writes no refund_due event');

-- 4. The day's reconciliation treats a failed delivery as a cancellation --------------------------------------------

create temp table o5 as select pg_temp.out(5) as id;
select pg_temp.pay_cash((select id from o5));
select pg_temp.fail((select id from o5));
select is((pg_temp.call((select manager_u from fx), format('select app.manager_day_reconciliation(%L, %L::date, %L::timestamptz)',
  (select store_a1 from fx), '2026-12-01', pg_temp.at('2026-12-01 12:00'))) ->> 'cash_refund_owed')::bigint, 75000::bigint,
  'the cash of a failed delivery still owed back is explained as cash_refund_owed');

-- 5. The owner's data-subject deletion blanks the delivery details --------------------------------------------------

create temp table o6 as select pg_temp.place(12) as id;
create temp table o7 as select pg_temp.place(6, 2, '{}'::jsonb, '0987 600 012') as id;
-- received on the test's own clock (before the 09:00 erase), never at the run's now()
insert into public.data_subject_requests (tenant_id, subject_type, subject_id, contact, request_type, received_at)
select tenant_a, 'customer', member_c, 'mini_app', 'deletion', pg_temp.at('2026-12-02 08:00')::timestamptz from fx;
create temp table dsr as
select app.dsr_erase_customer((select r.id from public.data_subject_requests r where r.tenant_id = (select tenant_a from fx)), (select owner_u from fx), pg_temp.at('2026-12-02 09:00')) as r;
select is((select (r -> 'counts' ->> 'delivery_contacts_blanked')::integer from dsr), 2,
  'the deletion counts two delivery contacts blanked: the subject''s own order and another order sent to the subject''s phone');
select is((select count(*)::integer from app.order_deliveries d where d.order_id in ((select id from o6), (select id from o7)) and d.blanked_at is not null and d.address is null),
  2, 'both are blanked');

-- 6. Delivery is offered only with the counter method ---------------------------------------------------------------

select is(app.delivery_offered((select store_a1 from fx)), true, 'A1 takes counter: delivery offered');
select is(app.delivery_offered((select store_a2 from fx)), false, 'A2 takes VietQR only: no delivery offered (every attempt would be payment_not_allowed)');

-- 7. The zones' CHECK helper -----------------------------------------------------------------------------------------

select ok(
  not has_function_privilege('anon', 'app.delivery_area_names_valid(text[])', 'execute')
  and has_function_privilege('authenticated', 'app.delivery_area_names_valid(text[])', 'execute')
  and has_function_privilege('service_role', 'app.delivery_area_names_valid(text[])', 'execute')
  and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = 'app.delivery_area_names_valid(text[])'::regprocedure and a.grantee = 0),
  'the zones'' CHECK helper: no PUBLIC or anon execute; authenticated and the service role, whose writes run the CHECK');

select * from finish();
rollback;
