-- The delivery steps of an order (ADR-078, migration delivery_orders): ready -> out_for_delivery -> completed or
-- delivery_failed, through counter_delivery_act and the counter's existing actions and payments.
-- Techniques: state-transition testing of the delivery lifecycle (every valid step, the invalid ones from each state,
-- replays, a stale version, terminal states); a decision table of who acts (staff, a second shipper, an owner without a
-- roster entry, staff and a manager of another store, another tenant's owner, a viewer, a customer, anon); boundary
-- values of the failure's text (100, 101) and equivalence partitions of the reasons (the four codes, an unknown one,
-- other without a text, a phone number spaced or not, two lines); the money rules (delivered only once paid, a failed
-- delivery refused while money is recorded or a transfer is open, no payment of a failed delivery); what follows
-- (stamps on delivery only, the sale with its shipping fee, the e-invoice lines, the voucher given back on a failure,
-- the customer's inbox); the shipper (the presser by default, a chosen roster entry, refused entries); the counter's
-- board, shippers list and the customer's order.
begin;
select plan(70);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000032501'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000032502'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000032501'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000032502'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000032501'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000032502'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000032509'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032501'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032502'::uuid as brand_b,
  '99999999-9999-4999-8999-000000032501'::uuid as app_a,
  'eeeeeeee-eeee-4eee-8eee-000000032501'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000032502'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000032503'::uuid as staff2_u,
  'eeeeeeee-eeee-4eee-8eee-000000032504'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000032505'::uuid as manager_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000032506'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000032507'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000032508'::uuid as gone_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032551'), ('item', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032501'), ('s30', 'bbbbbbbb-bbbb-4bbb-8bbb-000000032511'),
  ('zone', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032561'), ('coupon', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032581'),
  ('r_staff', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032571'), ('r_staff2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032572'),
  ('r_a2', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032573'), ('r_gone', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032574'), ('r_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032575');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000000326' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 30) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'delivery-325-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all select staff_u, null from fx union all select staff2_u, null from fx union all
  select staff_a2_u, null from fx union all select manager_a2_u, null from fx union all select viewer_u, null from fx union all
  select owner_b_u, null from fx union all select gone_u, null from fx union all
  select c.u, fx.tenant_a from custs c, fx
) u;
insert into public.tenants (id, slug, name)
select tenant_a, 'delivery-325-a', 'Delivery 325 A' from fx union all
select tenant_b, 'delivery-325-b', 'Delivery 325 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'delivery-325-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'delivery-325-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 't325-a1', 'ds-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 't325-a2', 'ds-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 't325-b1', 'ds-9', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, staff_u, 'staff'::public.tenant_role, array[store_a1] from fx union all
select tenant_a, staff2_u, 'staff'::public.tenant_role, array[store_a1] from fx union all
select tenant_a, staff_a2_u, 'staff'::public.tenant_role, array[store_a2] from fx union all
select tenant_a, manager_a2_u, 'manager'::public.tenant_role, array[store_a2] from fx union all
select tenant_a, viewer_u, 'viewer'::public.tenant_role, null::uuid[] from fx union all
select tenant_b, owner_b_u, 'owner'::public.tenant_role, null::uuid[] from fx;
insert into public.staff_roster (id, tenant_id, display_name, role, store_ids, status, user_id, paired_at, deactivated_at)
select pg_temp.id('r_staff'), tenant_a, 'Nhân viên Một', 'staff'::public.tenant_role, array[store_a1], 'active', staff_u, now() - interval '9 days', null::timestamptz from fx union all
select pg_temp.id('r_staff2'), tenant_a, 'Nhân viên Hai', 'staff', array[store_a1], 'active', staff2_u, now() - interval '9 days', null from fx union all
select pg_temp.id('r_a2'), tenant_a, 'Nhân viên Ba', 'staff', array[store_a2], 'active', staff_a2_u, now() - interval '9 days', null from fx union all
select pg_temp.id('r_gone'), tenant_a, 'Nhân viên Đã nghỉ', 'staff', array[store_a1], 'inactive', gone_u, now() - interval '9 days', now() - interval '1 day' from fx union all
select pg_temp.id('r_b'), tenant_b, 'Nhân viên B', 'staff', array[store_b1], 'invited', null, null, null from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-325-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select fx.tenant_a, fx.app_a, 'syn-zalo-325-' || c.n, c.u from fx, custs c;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
select store_a1, tenant_a, 'native', true, array['takeaway', 'delivery'], array['counter', 'vietqr'], false, 100 from fx union all
select store_a2, tenant_a, 'native', true, array['takeaway', 'delivery'], array['counter', 'vietqr'], false, 100 from fx;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select pg_temp.id('item'), tenant_a, brand_a, pg_temp.id('cat'), 'Cà phê sữa', true, array['table', 'takeaway', 'delivery'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id('s30'), tenant_a, brand_a, pg_temp.id('item'), null, 30000, 10, true from fx;
insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes)
select pg_temp.id('zone'), tenant_a, store_a1, 'Khu chính', array['Phường Một'], 15000, null, 0, 30 from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
select tenant_a, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-325', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07' from fx;
insert into public.staff_shifts (tenant_id, store_id, user_id, business_date, clock_in_at, opening_cash)
select tenant_a, store_a1, staff_u, date '2026-12-01', timestamptz '2026-12-01 07:00+07', 0 from fx;
insert into public.coupons (id, tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, valid_days, status)
select pg_temp.id('coupon'), tenant_a, brand_a, 'amt10-325', 'Giảm 10.000đ', 'amount_off', 10000, 20000, 30, 'active' from fx;

-- Helpers: instants in +07; customer placement; staff calls; every call answers JSON or {"error": SQLSTATE}.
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
-- a delivery of qty units for customer n at 10:00 on 2026-12-01 (fee 15,000); answers the order id
create function pg_temp.place(p_n integer, p_qty integer default 2, p_extra jsonb default '{}'::jsonb) returns uuid language sql as $$
  select (pg_temp.call(pg_temp.c(p_n), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', 'ds-1', 'type', 'delivery', 'payment', 'counter',
      'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', p_qty)), 'expected_total', 30000 * p_qty + 15000,
      'delivery', jsonb_build_object('zone', pg_temp.id('zone'), 'address', 'Tòa A, căn 1203', 'receiver_name', 'Khách Thử',
        'receiver_phone', '0912345678', 'policy_version', 'pn-325')) || p_extra,
    pg_temp.at('2026-12-01 10:00'))) -> 'order' ->> 'id')::uuid;
$$;
create function pg_temp.v(p_order uuid) returns integer language sql stable as $$ select version from public.orders where id = p_order $$;
create function pg_temp.st(p_order uuid) returns text language sql stable as $$ select status::text from public.orders where id = p_order $$;
create function pg_temp.act(p_user uuid, p_order uuid, p_action text, p_reason text default null, p_at text default '2026-12-01 10:30') returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_order_act(%L, %L, %s, %L, %L::timestamptz)', p_order, p_action, pg_temp.v(p_order), p_reason, pg_temp.at(p_at)));
$$;
create function pg_temp.dact(p_user uuid, p_order uuid, p_action text, p_reason text default null, p_shipper uuid default null, p_at text default '2026-12-01 10:40',
  p_version integer default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.counter_delivery_act(%L, %L, %s, %L, %L, %L::timestamptz)', p_order, p_action,
    coalesce(p_version, pg_temp.v(p_order)), p_reason, p_shipper, pg_temp.at(p_at)));
$$;
create function pg_temp.outcome(p_answer jsonb) returns text language sql immutable as $$
  select coalesce(p_answer ->> 'refusal', case when (p_answer ->> 'replayed')::boolean then 'replayed' end, p_answer ->> 'state', p_answer ->> 'error');
$$;
create function pg_temp.pay(p_order uuid, p_at text default '2026-12-01 10:50') returns jsonb language sql as $$
  select pg_temp.call((select staff_u from fx), format('select app.counter_record_payment(%L, ''cash'', %s, %s, %L::timestamptz)',
    p_order, (select total::bigint from public.orders where id = p_order), pg_temp.v(p_order), pg_temp.at(p_at)));
$$;
-- an order taken to ready by staff
create function pg_temp.ready(p_n integer, p_extra jsonb default '{}'::jsonb) returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.place(p_n, 2, p_extra);
begin
  perform pg_temp.act((select staff_u from fx), v, 'start', null, '2026-12-01 10:05');
  perform pg_temp.act((select staff_u from fx), v, 'done', null, '2026-12-01 10:15');
  return v;
end;
$$;
create function pg_temp.out(p_n integer, p_extra jsonb default '{}'::jsonb) returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.ready(p_n, p_extra);
begin
  perform pg_temp.dact((select staff_u from fx), v, 'out_for_delivery', null, null, '2026-12-01 10:20');
  return v;
end;
$$;

-- 1. The delivered path --------------------------------------------------------------------------------------------

create temp table o1 as select pg_temp.place(1) as id;
select is(pg_temp.st((select id from o1)), 'accepted', 'a delivery is accepted at placement, unpaid');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o1), 'out_for_delivery')), 'not_allowed', 'accepted -> out_for_delivery is not allowed');
select is(pg_temp.outcome(pg_temp.act((select staff_u from fx), (select id from o1), 'start', null, '2026-12-01 10:05')), 'ok', 'start: a delivery is started unpaid (paid at the door)');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o1), 'out_for_delivery')), 'not_allowed', 'preparing -> out_for_delivery is not allowed');
select is(pg_temp.act((select staff_u from fx), (select id from o1), 'done', null, '2026-12-01 10:15') -> 'order' ->> 'status', 'ready', 'done takes a delivery to ready, not serving');
select is(pg_temp.outcome(pg_temp.act((select staff_u from fx), (select id from o1), 'complete')), 'not_allowed', 'the counter''s complete never ends a delivery');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o1), 'delivered')), 'not_allowed', 'ready -> delivered is not allowed');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o1), 'delivery_failed', 'not_reachable')), 'not_allowed', 'ready -> delivery_failed is not allowed');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o1), 'out_for_delivery', null, null, '2026-12-01 10:40', 1)), 'conflict',
  'a stale version is conflict, nothing moves');
create temp table o1_out as select pg_temp.dact((select staff_u from fx), (select id from o1), 'out_for_delivery', null, null, '2026-12-01 10:20') as r;
select is((select r -> 'order' ->> 'status' from o1_out), 'out_for_delivery', '"Bắt đầu giao": ready -> out_for_delivery');
select is((select r -> 'order' -> 'delivery' -> 'shipper' ->> 'id' from o1_out), pg_temp.id('r_staff')::text, 'the staff member who pressed it is the shipper by default');
select is((select r -> 'order' -> 'delivery' ->> 'eta_at' from o1_out), to_jsonb(pg_temp.at('2026-12-01 10:50')) #>> '{}', 'it should arrive 30 minutes after it left');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o1), 'out_for_delivery')), 'replayed', 'pressing it again is a replay');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o1), 'delivered')), 'payment_required', 'delivered while unpaid: payment_required');
select is(pg_temp.pay((select id from o1)) ->> 'state', 'paid', 'the shipper is back: the counter records the cash while the order is out for delivery');
select is(pg_temp.dact((select staff_u from fx), (select id from o1), 'delivered', null, null, '2026-12-01 10:55') -> 'order' ->> 'status', 'completed', '"Đã giao": out_for_delivery -> completed once paid');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o1), 'delivered')), 'replayed', 'delivered again is a replay');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o1), 'delivery_failed', 'refused')), 'already_completed', 'a delivered order cannot fail');
select is(
  (select c.stamps from public.stamp_cards c join app.customer_logins l on l.id = c.customer_login_id where l.user_id = pg_temp.c(1)),
  2, 'the delivered order earned its two stamps, as any completed order');
select is(
  (select i.sale_type || ' ' || i.gross_amount::bigint || ' ' || i.shipping_fee_amount::bigint || ' ' || i.net_amount::bigint || ' ' || i.paid_amount::bigint || ' ' || i.status
   from public.invoices i where i.external_id = 'native-' || (select id from o1)),
  'delivery 60000 15000 75000 75000 completed', 'the sale is a delivery: gross 60,000, the fee as shipping 15,000, net and paid 75,000');
select is(
  (select i.gross_amount - i.item_discount_amount - i.bill_discount_amount - i.voucher_amount + i.service_charge_amount + i.shipping_fee_amount + i.vat_amount = i.net_amount
   from public.invoices i where i.external_id = 'native-' || (select id from o1)),
  true, 'the sale keeps the sync''s rule: net = gross - discounts + service + shipping + VAT');
select is(
  (select (select sum((l ->> 'amount')::bigint) from jsonb_array_elements(app.einvoice_lines_json(o, o.total)) l) || ' ' ||
     (select string_agg(l ->> 'name', ',') from jsonb_array_elements(app.einvoice_lines_json(o, o.total)) l where l ->> 'name' = 'Phí giao hàng')
   from public.orders o where o.id = (select id from o1)),
  '75000 Phí giao hàng', 'the e-invoice lines add up to the total with a "Phí giao hàng" line');
select is(
  (select string_agg(i.kind, ',' order by i.seq) from app.customer_inbox i where i.order_id = (select id from o1)),
  'order_out_for_delivery,order_receipt,order_delivered', 'the customer''s inbox: out for delivery, the receipt, delivered (no "ready" for a delivery)');
select is(pg_temp.pay((select id from o1)) ->> 'replayed', 'true', 'regression: recording the same cash again is a replay, not a second payment');

-- 2. The failed path -----------------------------------------------------------------------------------------------

create temp table o2 as select pg_temp.out(2) as id;
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'delivery_failed', 'lost')), '22023', 'an unknown reason is 22023');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'delivery_failed', null)), '22023', 'no reason is 22023');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'delivery_failed', 'other')), '22023', 'other without a text is 22023');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'delivery_failed', 'other:   ')), '22023', 'other with spaces only is 22023');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'delivery_failed', 'other:' || repeat('x', 101))), '22023', 'a text of 101 characters is 22023');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'delivery_failed', 'other:gọi 0912345678 không được')), '22023',
  'a text holding a phone number is 22023 (the log never keeps one)');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'delivery_failed', 'other:gọi 0912 345 678')), '22023', 'a spaced phone number too');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'delivery_failed', E'other:hai\ndòng')), '22023', 'a text on two lines is 22023');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'delivered', 'refused')), '22023', 'a reason on another step is 22023');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'delivered', null, pg_temp.id('r_staff'))), '22023', 'a shipper on another step is 22023');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'drive')), '22023', 'an unknown step is 22023');
select is(pg_temp.dact((select staff_u from fx), (select id from o2), 'delivery_failed', 'other:' || repeat('x', 100)) -> 'order' ->> 'status', 'delivery_failed',
  'a failure with a text of 100 characters: out_for_delivery -> delivery_failed');
select is((select delivery_failed_reason || ' ' || (delivery_failed_at is not null) from public.orders where id = (select id from o2)), 'other true',
  'the reason and the time are kept on the order');
select is((select e.reason_text from public.order_events e where e.order_id = (select id from o2) and e.to_state = 'delivery_failed'), repeat('x', 100),
  'the words are in the order''s log for the counter');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o2), 'out_for_delivery')), 'already_failed', 'a failed delivery leaves no more');
select is(pg_temp.outcome(pg_temp.act((select staff_u from fx), (select id from o2), 'cancel', 'customer_request')), 'already_failed', 'nor is it cancelled');
select is(pg_temp.pay((select id from o2)) ->> 'refusal', 'delivery_failed', 'and takes no payment');
select is((select count(*)::integer from public.stamp_entries e where e.order_id = (select id from o2)), 0, 'a failed delivery earns no stamp');
select is((select count(*)::integer from public.invoices i where i.external_id = 'native-' || (select id from o2)), 0, 'and is no sale');
select is((select i.params ->> 'reason' from app.customer_inbox i where i.order_id = (select id from o2) and i.kind = 'order_delivery_failed'), 'other',
  'the customer''s inbox says it failed, with the reason''s code only');

-- 3. Money and a failure -------------------------------------------------------------------------------------------

create temp table o3 as select pg_temp.out(3) as id;
select is(pg_temp.pay((select id from o3)) ->> 'state', 'paid', 'a delivery paid while out');
select is(pg_temp.dact((select staff_u from fx), (select id from o3), 'delivery_failed', 'refused') -> 'order' ->> 'payment_status', 'refund_pending',
  'a delivery with money recorded fails and owes it back (refund_pending; settled with counter_refund, pgTAP 327)');
create temp table o4 as select pg_temp.out(4) as id;
insert into public.order_payments (tenant_id, store_id, order_id, method, amount, status, provider, idempotency_key, requested_at)
select fx.tenant_a, fx.store_a1, o4.id, 'vietqr', 75000, 'pending', 'vietqr', 'synthetic-key-325-4', pg_temp.at('2026-12-01 10:30') from fx, o4;
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from o4), 'delivery_failed', 'refused')), 'payment_pending',
  'a delivery with a transfer open cannot fail: payment_pending');

-- 4. A voucher comes back when the delivery fails -------------------------------------------------------------------

select app.offer_voucher_issue(c, l, 'campaign', null, '2026-11-30 06:00+07')
from public.coupons c, app.customer_logins l where c.id = pg_temp.id('coupon') and l.user_id = pg_temp.c(5);
create temp table o5 as
select pg_temp.out(5, jsonb_build_object('expected_total', 65000,
  'voucher', (select v.id from public.offer_vouchers v join app.customer_logins l on l.id = v.customer_login_id where l.user_id = pg_temp.c(5)))) as id;
select is((select v.status from public.offer_vouchers v where v.order_id = (select id from o5)), 'held', 'the voucher is held by the delivery out for delivery');
select is(pg_temp.dact((select staff_u from fx), (select id from o5), 'delivery_failed', 'address_wrong') -> 'order' ->> 'status', 'delivery_failed', 'the delivery fails');
select is((select v.status from public.offer_vouchers v join app.customer_logins l on l.id = v.customer_login_id where l.user_id = pg_temp.c(5)), 'available',
  'and the voucher is the customer''s to use again');

-- 5. The shipper -------------------------------------------------------------------------------------------------------

select is(pg_temp.dact((select staff_u from fx), pg_temp.ready(6), 'out_for_delivery', null, pg_temp.id('r_staff2')) -> 'order' -> 'delivery' -> 'shipper' ->> 'name',
  'Nhân viên Hai', 'another roster entry of the store may be named the shipper');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), pg_temp.ready(7), 'out_for_delivery', null, pg_temp.id('r_a2'))), 'shipper_unknown',
  'a roster entry of another store: shipper_unknown');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), pg_temp.ready(8), 'out_for_delivery', null, pg_temp.id('r_gone'))), 'shipper_unknown',
  'a deactivated roster entry: shipper_unknown');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), pg_temp.ready(9), 'out_for_delivery', null, pg_temp.id('r_b'))), 'shipper_unknown',
  'another tenant''s roster entry: shipper_unknown');
select is(pg_temp.dact((select owner_u from fx), pg_temp.ready(10), 'out_for_delivery') -> 'order' -> 'delivery' -> 'shipper', 'null'::jsonb,
  'an owner without a roster entry takes it out with no shipper named');
select is(pg_temp.call((select staff_u from fx), format('select app.counter_delivery_shippers(%L)', (select store_a1 from fx))),
  jsonb_build_object('store_id', (select store_a1 from fx), 'me', pg_temp.id('r_staff'),
    'shippers', jsonb_build_array(jsonb_build_object('id', pg_temp.id('r_staff2'), 'name', 'Nhân viên Hai'), jsonb_build_object('id', pg_temp.id('r_staff'), 'name', 'Nhân viên Một'))),
  'the shippers of A1: its active roster entries by name, the caller''s own entry as me, nobody else''s phone');

-- 6. Who acts -------------------------------------------------------------------------------------------------------

create temp table o11 as select pg_temp.ready(11) as id;
select is(pg_temp.outcome(pg_temp.dact((select staff_a2_u from fx), (select id from o11), 'out_for_delivery')), '42501', 'staff of another store: 42501');
select is(pg_temp.outcome(pg_temp.dact((select manager_a2_u from fx), (select id from o11), 'out_for_delivery')), '42501', 'a manager of another store: 42501');
select is(pg_temp.outcome(pg_temp.dact((select owner_b_u from fx), (select id from o11), 'out_for_delivery')), '42501', 'another tenant''s owner: 42501');
select is(pg_temp.outcome(pg_temp.dact((select viewer_u from fx), (select id from o11), 'out_for_delivery')), '42501', 'a viewer: 42501');
select is(pg_temp.outcome(pg_temp.dact(pg_temp.c(11), (select id from o11), 'out_for_delivery')), '42501', 'the customer cannot move their own order: 42501');
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), gen_random_uuid(), 'out_for_delivery', null, null, '2026-12-01 10:40', 1)), '42501', 'an unknown order answers as another store''s: 42501');
select ok(
  not has_function_privilege('anon', 'public.counter_delivery_act(uuid, text, integer, text, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.counter_delivery_shippers(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'app.counter_delivery_act(uuid, text, integer, text, uuid, timestamptz)', 'execute'),
  'anon calls neither public function, and no API role calls the app functions');
select is(pg_temp.outcome(pg_temp.call((select staff_a2_u from fx), format('select app.counter_delivery_shippers(%L)', (select store_a1 from fx)))), '42501',
  'staff of another store read no shippers of A1');

-- 7. Delivery among the other order types --------------------------------------------------------------------------

create temp table t1 as
select (pg_temp.call((select staff_u from fx), format('select app.counter_create_order(%L, %L::jsonb, %L::timestamptz)', (select store_a1 from fx),
  jsonb_build_object('request_id', gen_random_uuid(), 'type', 'takeaway', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 1)))::text,
  pg_temp.at('2026-12-01 10:00'))) -> 'order' ->> 'id')::uuid as id;
select is(pg_temp.outcome(pg_temp.dact((select staff_u from fx), (select id from t1), 'out_for_delivery')), 'not_delivery', 'a takeaway takes no delivery step: not_delivery');
select is(pg_temp.outcome(pg_temp.act((select staff_u from fx), (select id from t1), 'cancel', 'outside_delivery_area')), '22023', 'outside_delivery_area is for a delivery only');
select is(pg_temp.act((select staff_u from fx), pg_temp.place(12), 'cancel', 'outside_delivery_area') -> 'order' ->> 'cancel_reason', 'outside_delivery_area',
  'a delivery outside the areas is cancelled with outside_delivery_area');
select is(pg_temp.call(pg_temp.c(13), format('select app.customer_cancel_order(%L, %L::timestamptz)', pg_temp.place(13), pg_temp.at('2026-12-01 10:01'))) ->> 'state', 'cancelled',
  'the customer cancels their own delivery before it is started');

-- 8. The board and the customer's order -----------------------------------------------------------------------------

create temp table board as select pg_temp.call((select staff_u from fx), format('select app.counter_board(%L, 0, %L::timestamptz)', (select store_a1 from fx), pg_temp.at('2026-12-01 10:45'))) as b;
select is((select (b -> 'counts' ->> 'out_for_delivery')::integer from board), 3, 'the board counts the three deliveries out (a transfer open, two taken out by a named shipper or an owner)');
select is((select count(*)::integer from board, jsonb_array_elements(b -> 'orders') o where o ->> 'type' = 'delivery' and o -> 'delivery' ->> 'zone_name' = 'Khu chính'),
  (select count(*)::integer from board, jsonb_array_elements(b -> 'orders') o where o ->> 'type' = 'delivery'), 'every delivery on the board carries its zone');

select * from finish();
rollback;
