-- The owner's display names (ADR-081), the reads: every read that shows a store's name to a customer, a member of
-- staff or on paper answers the owner's name when one is set and the iPOS name otherwise (app.store_name), field by
-- field, and follows a rename and a clear at once: the customer app's stores, home, menu and member code, orders,
-- stamp card, wallet (history, claims, bills to confirm, counter claims), vouchers and data export (orders, attached
-- orders, staff calls, feedback), the customer Zalo messages' parameters (by ledger entry, reward hold, order and
-- store), the checkout answer and its refund description, the e-invoice job's order and mail, the sign-in's store
-- list, the staff lookup, loyalty requests and voucher check, the managers' offers, Quản lý → Cửa hàng, the owner
-- alerts and the REST field shown_name; the brand's name in customer_home; the legal and seller names left alone.
-- Techniques: a state-transition table per read (no owner's name -> named -> renamed -> cleared), isolation (the
-- other store of the brand and another tenant's store keep their names), error guessing (a list ordered by the name
-- shown keeps its ids aligned; markup-free quotes and an ampersand pass through as data; a later iPOS rename shows
-- only once the owner's name is cleared) and a regression guard naming every function that reads the helper.
begin;
select plan(51);

update app.incremental_sync_settings set enabled = false, updated_at = '2026-01-01 00:00+00';

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-0000000344a1'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-0000000344b1'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-0000000344a1'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-0000000344b1'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-0000000344a1'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-0000000344a2'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-0000000344b1'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-0000000344a1'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-0000000344b1'::uuid as brand_b,
  '99999999-9999-4999-8999-0000000344a1'::uuid as app_a,
  'eeeeeeee-eeee-4eee-8eee-000000034401'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000034402'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000034403'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000034404'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000034411'::uuid as login_x,
  timestamptz '2026-11-10 03:00+00' as alert_at;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'reads-344-' || right(u.id::text, 4) || '@example.com',
  case when u.id = fx.login_x then jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a) else '{}'::jsonb end
from fx cross join lateral unnest(array[fx.owner_u, fx.manager_u, fx.staff_u, fx.owner_b_u, fx.login_x]) as u (id);
insert into public.tenants (id, slug, name)
select tenant_a, 'reads-344-a', 'Hộ kinh doanh mẫu 344' from fx union all
select tenant_b, 'reads-344-b', 'Hộ kinh doanh khác 344' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'reads-344-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'reads-344-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 'r344-a1', 'rn-1', 'Synthetic till A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 'r344-a2', 'rn-2', 'Synthetic till A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 'r344-b1', 'rb-1', 'Synthetic till B1')
) as s (id, tenant, account, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, manager_u, 'manager', null from fx union all
select tenant_a, staff_u, 'staff', array[store_a1] from fx union all
select tenant_b, owner_b_u, 'owner', null from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-344-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required)
select store_a1, tenant_a, 'native', true, array['table', 'takeaway'], array['counter'], false from fx;
insert into public.store_customer_info (store_id, tenant_id, seller_name)
select store_a1, tenant_a, 'Người bán mẫu 344' from fx;
insert into public.store_tables (id, tenant_id, store_id, label)
select 'aaaaaaaa-aaaa-4aaa-8aaa-000000034441'::uuid, tenant_a, store_a1, 'Bàn 1' from fx;

-- The member X of tenant A (joined in the customer app), with a sale earned at A1, a receipt claim, a bill to confirm, a
-- counter claim, a reward held and one used at A1, a loyalty request by staff at A1.
insert into public.loyalty_programmes (tenant_id, name, starts_on, notification_decision, status)
select tenant_a, 'Synthetic programme', current_date - 60, 'below_threshold'::public.loyalty_notification_decision, 'active'::public.loyalty_programme_status from fx;
create temp table ids (name text primary key, id uuid);
insert into ids select 'customer_x', app.loyalty_customer_for_phone(tenant_a, '0900034401', now() - interval '20 days') from fx;
insert into ids select 'member_x', app.loyalty_join(fx.tenant_a, (select id from ids where name = 'customer_x'), 'mini_app', fx.store_a1, fx.brand_a, 'syn-zalo-344-x', now() - interval '10 days') from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select tenant_a, app_a, 'syn-zalo-344-x', login_x, (select id from ids where name = 'customer_x') from fx;
insert into ids select 'login_x', l.id from app.customer_logins l where l.user_id = (select login_x from fx);
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

with credits as (
  insert into public.loyalty_ledger (tenant_id, programme_id, membership_id, entry_kind, stamp_delta, point_delta, value_amount, reason, expires_at, occurred_at)
  select m.tenant_id, m.programme_id, m.id, 'adjust', 20, 100, 50000, 'synthetic credit', now() + interval '300 days', now() - interval '9 days'
  from public.memberships m where m.id = pg_temp.id('member_x')
  returning id, tenant_id, membership_id, stamp_delta
)
insert into public.stamps (tenant_id, membership_id, earn_entry_id, earned_at, expires_at)
select c.tenant_id, c.membership_id, c.id, now() - interval '9 days', now() + interval '180 days'
from credits c cross join lateral generate_series(1, c.stamp_delta);
create function pg_temp.invoice(p_name text, p_sold timestamptz, p_net numeric, p_phone text default null, p_voucher text default null) returns uuid language sql as $$
  with inserted as (
    insert into public.invoices (tenant_id, store_id, pos_account_id, external_id, sold_at, business_date, gross_amount, net_amount, paid_amount, customer_phone, voucher_code)
    select fx.tenant_a, fx.store_a1, fx.account_a, 'r344-' || p_name, p_sold, app.store_business_date(fx.store_a1, p_sold), p_net, p_net, p_net, p_phone, p_voucher
    from fx
    returning id
  )
  insert into ids (name, id) select p_name, inserted.id from inserted returning id;
$$;
select pg_temp.invoice('inv_phone', now() - interval '3 days', 60000, '0900034401');
select app.loyalty_earn(pg_temp.id('inv_phone'), pg_temp.id('member_x'), 'A', now() - interval '3 days');
insert into ids select 'entry_earn', l.id from public.loyalty_ledger l where l.invoice_id = pg_temp.id('inv_phone') and l.entry_kind = 'earn';
select app.loyalty_submit_claim(pg_temp.id('member_x'), (select store_a1 from fx), app.store_business_date((select store_a1 from fx), now() - interval '1 day'), '777', 50000, now() - interval '1 hour');

insert into public.coupon_rails (tenant_id, store_id, rail, crm_programme_external_ids, active_from)
select tenant_a, store_a1, 'crm_code_pool'::public.coupon_rail, '{pool-344}'::text[], now() - interval '30 days' from fx union all
select tenant_a, store_a2, 'crm_code_pool', '{pool-344}', now() - interval '30 days' from fx;
insert into public.coupon_rail_rewards (tenant_id, store_id, reward_key, crm_programme_external_id, einvoice_display)
select tenant_a, store_a1, 'free-drink', 'pool-344', 'discount'::public.einvoice_display from fx union all
select tenant_a, store_a2, 'free-drink', 'pool-344', 'discount' from fx;
insert into public.coupon_codes (tenant_id, store_id, reward_key, code, imported_at)
select fx.tenant_a, fx.store_a1, 'free-drink', v.code, now() - make_interval(hours => v.age)
from fx cross join (values ('SYN-344A', 5), ('SYN-344B', 4), ('SYN-344C', 3)) as v (code, age);
insert into public.coupons (tenant_id, programme_id, reward_key, name, reward_kind, cost_stamps, cost_points, status)
select fx.tenant_a, p.id, 'free-drink', 'Free drink', 'free_item'::public.coupon_reward_kind, 5, 0, 'active'::public.coupon_status
from fx join public.loyalty_programmes p on p.tenant_id = fx.tenant_a;
insert into ids select 'red_used', (app.redeem_coupon(pg_temp.id('member_x'), (select id from public.coupons where tenant_id = fx.tenant_a), fx.store_a1, now() - interval '5 days') ->> 'redemption_id')::uuid from fx;
select pg_temp.invoice('inv_redeemed', now() - interval '5 days' + interval '10 minutes', 65000, null, (select code from public.redemptions where id = pg_temp.id('red_used')));
select app.confirm_redemption(pg_temp.id('red_used'), pg_temp.id('inv_redeemed'), now() - interval '5 days' + interval '15 minutes');
insert into ids select 'red_held', (app.redeem_coupon(pg_temp.id('member_x'), (select id from public.coupons where tenant_id = fx.tenant_a), fx.store_a1, now() - interval '5 minutes') ->> 'redemption_id')::uuid from fx;
insert into app.loyalty_requests (tenant_id, store_id, membership_id, kind, reason, requested_by)
select tenant_a, store_a1, pg_temp.id('member_x'), 'dispute', 'synthetic dispute', staff_u from fx;
insert into public.bill_captures (tenant_id, store_id, membership_id, source, business_date, bill_no, bill_key, total, state, confirm_by, created_at)
select tenant_a, store_a1, pg_temp.id('member_x'), v.source, current_date, v.bill_no, app.bill_key(v.bill_no), 50000, v.state, now() + interval '1 hour', now() - interval '10 minutes'
from fx cross join (values ('staff_scan', 'RN-344-1', 'awaiting_customer'), ('counter_claim', 'RN-344-2', 'awaiting_staff')) as v (source, bill_no, state);

-- Orders of X: one placed in the app at A1, one keyed at the counter with X's card attached, one paid online, one
-- refunded to the wallet; a staff call and a feedback at A1.
insert into public.orders (id, tenant_id, brand_id, store_id, source, order_type, table_label, business_date, order_no, status, payment_method, subtotal, total, request_id, request_hash,
  placed_at, accepted_at, customer_login_id, member_login_id, member_attached_at, cancelled_at, cancel_reason, cancel_actor)
select v.id::uuid, fx.tenant_a, fx.brand_a, fx.store_a1, v.source, case when v.method = 'counter' then 'table' else 'takeaway' end,
  case when v.method = 'counter' then 'Bàn 1' end, current_date, v.no, v.status::public.order_status, v.method, 30000, 30000, gen_random_uuid(), repeat('0', 64),
  now() - v.age, case when v.status <> 'awaiting_payment' and v.status <> 'cancelled' then now() - v.age end,
  case when v.source = 'app' then pg_temp.id('login_x') end, case when v.source = 'counter' then pg_temp.id('login_x') end, case when v.source = 'counter' then now() - v.age end,
  case when v.status = 'cancelled' then now() - v.age end, case when v.status = 'cancelled' then 'customer_cancelled' end, case when v.status = 'cancelled' then 'customer' end
from fx cross join (values
  ('aaaaaaaa-aaaa-4aaa-8aaa-0000000344c1', 'app', 1, 'accepted', 'counter', interval '2 hours'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-0000000344c2', 'counter', 2, 'accepted', 'counter', interval '1 day'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-0000000344c3', 'app', null, 'awaiting_payment', 'vietqr', interval '3 minutes'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-0000000344c4', 'app', null, 'cancelled', 'zalo_checkout', interval '1 hour')
) as v (id, source, no, status, method, age);
insert into public.table_calls (tenant_id, store_id, table_id, customer_login_id, created_at)
select tenant_a, store_a1, 'aaaaaaaa-aaaa-4aaa-8aaa-000000034441'::uuid, pg_temp.id('login_x'), now() - interval '2 hours' from fx;
insert into public.customer_feedback (tenant_id, store_id, customer_login_id, client_request_id, request_hash, body, created_at)
select tenant_a, store_a1, pg_temp.id('login_x'), gen_random_uuid(), repeat('1', 64), 'Ngon', now() - interval '1 hour' from fx;

-- Payments: a VietQR attempt pending for order c3, a wallet payment of c4 being refunded.
insert into public.payment_providers (id, tenant_id, brand_id, method, adapter, mode, secret_name, settings)
select 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344d1'::uuid, tenant_a, brand_a, 'vietqr', 'mock', 'sandbox', 'PAYMENT_BANK_BRAND_1',
  '{"bank_bin": "970400", "bank_name": "Ngân hàng mẫu", "account_number": "0123456789", "account_name": "CUA HANG MAU", "reference_prefix": "FNB"}'::jsonb from fx union all
select 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344d2'::uuid, tenant_a, brand_a, 'zalo_checkout', 'zalo_checkout', 'sandbox', 'ZALO_CHECKOUT_KEY_BRAND_1', '{"wallet_method": "ZALOPAY"}'::jsonb from fx;
insert into public.order_payments (id, tenant_id, store_id, order_id, method, amount, status, provider, provider_ref, requested_at, settled_at, settled_in)
select 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344e3'::uuid, tenant_a, store_a1, 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344c3'::uuid, 'vietqr', 30000, 'pending', 'mock', null, now() - interval '3 minutes', null, 'app' from fx union all
select 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344e4'::uuid, tenant_a, store_a1, 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344c4'::uuid, 'zalo_checkout', 30000, 'succeeded', 'zalo_checkout', 'ztx-344-1', now() - interval '1 hour', now() - interval '1 hour', 'app' from fx;
insert into app.payment_attempts (payment_id, tenant_id, store_id, order_id, provider_id, adapter, mode, reference, actor, expires_at, created_at)
select 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344e3'::uuid, tenant_a, store_a1, 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344c3'::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344d1'::uuid, 'mock', 'sandbox', 'FNB3443A2B4', 'customer',
  now() + interval '12 minutes', now() - interval '3 minutes' from fx union all
select 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344e4'::uuid, tenant_a, store_a1, 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344c4'::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344d2'::uuid, 'zalo_checkout', 'sandbox', 'ZC3443A2B5', 'customer',
  now() - interval '45 minutes', now() - interval '1 hour' from fx;
insert into public.order_refunds (id, tenant_id, store_id, order_id, payment_id, method, amount, status, reason, requested_at)
select 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344f4'::uuid, tenant_a, store_a1, 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344c4'::uuid, 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344e4'::uuid, 'zalo_checkout', 30000, 'pending',
  'synthetic refund', now() - interval '30 minutes' from fx;

-- A company invoice of order c1, issued and waiting for its mail.
insert into public.invoice_requests (id, tenant_id, store_id, order_id, source, customer_login_id, client_request_id, request_hash, tax_code, company_name, address, email, status, requested_at, issued_at)
select 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344a9'::uuid, tenant_a, store_a1, 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344c1'::uuid, 'app', pg_temp.id('login_x'), gen_random_uuid(), repeat('2', 64),
  '0312345678', 'Công ty mẫu', 'Địa chỉ mẫu', 'ke-toan@example.com', 'issued', now() - interval '1 hour', now() - interval '30 minutes' from fx;

-- Messages to X: by a ledger entry, a reward hold, an order and the store alone.
insert into public.outbound_messages (id, tenant_id, channel, recipient_ref, subject_type, subject_id, purpose, template_ref, status, sent_at, title, body, params, store_id)
select v.id::uuid, fx.tenant_a, 'zalo_oa', 'synthetic-recipient-344', 'customer', pg_temp.id('customer_x'), 'loyalty', 'synthetic.v1', 'sent', now() - interval '1 hour', 'Synthetic', 'Synthetic', v.params, v.store
from fx cross join lateral (values
  ('aaaaaaaa-aaaa-4aaa-8aaa-0000000344b1', jsonb_build_object('entry_id', pg_temp.id('entry_earn')), null::uuid),
  ('aaaaaaaa-aaaa-4aaa-8aaa-0000000344b2', jsonb_build_object('redemption_id', pg_temp.id('red_held')), null),
  ('aaaaaaaa-aaaa-4aaa-8aaa-0000000344b3', jsonb_build_object('order_id', 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344c1'), null),
  ('aaaaaaaa-aaaa-4aaa-8aaa-0000000344b4', '{}'::jsonb, fx.store_a1)
) as v (id, params, store);

-- The owner's alerts for A1 on a bot channel of their own (one per state below, claimed in turn).
create temp table consent as select app.ensure_notifications_consent(tenant_a, owner_u, 'zalo_bot', '{"method": "bot_reply", "notice_channel": "bot_chat"}'::jsonb, '2026-11-01 00:00+00') as id from fx;
insert into public.notification_channels (id, tenant_id, kind, provider, label, user_id, address, secret_name, status, linked_at, consent_record_id)
select '88888888-8888-4888-8888-000000034401'::uuid, tenant_a, 'zalo_bot', 'zalo_bot', 'owner 344', owner_u, 'synthetic-chat-344', 'NOTIFY_ZALO_BOT_TOKEN_IT344', 'active', '2026-11-01 00:00+00', (select id from consent)
from fx;
select app.enqueue_message(fx.tenant_a, '88888888-8888-4888-8888-000000034401', 'alert', 'alert.v1', 'r344:alert-' || n, '{"count": 1}'::jsonb, null, null, 'warning', fx.store_a1, null, null, null, null,
  fx.alert_at + make_interval(secs => n))
from fx cross join generate_series(1, 5) as n;

-- Helpers. A read as a caller (the claims of a member or of X's customer session; the database owner's role), its text or
-- the SQLSTATE; a probe is one read of A1's name, run in every state.
create function pg_temp.claims(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', case when p_user is null then '' else jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce((select jsonb_strip_nulls(jsonb_build_object('kind', 'customer', 'tenant_id', l.tenant_id, 'customer_id', l.customer_id)) from app.customer_logins l where l.user_id = p_user), '{}'::jsonb))::text end, true);
$$;
create function pg_temp.ask(p_user uuid, p_sql text) returns text language plpgsql as $$
declare
  v text;
begin
  perform pg_temp.claims(p_user);
  begin
    execute p_sql into v;
  exception when others then
    v := 'error:' || sqlstate;
  end;
  perform set_config('request.jwt.claims', '', true);
  return coalesce(v, 'null');
end;
$$;
create function pg_temp.name_store(p_store uuid, p_name text) returns text language plpgsql as $$
declare
  v text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', (select owner_u from fx), 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  v := public.owner_set_store_name(p_store, p_name) ->> 'state';
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;

create temp table probes (n serial, label text, who text, sql text);
insert into probes (label, who, sql) values
  ('the customer app''s store list (customer_app_stores)', null,
    $q$select s.name from app.customer_app_stores('99999999-9999-4999-8999-0000000344a1') s where s.store_id = 'ffffffff-ffff-4fff-8fff-0000000344a1'$q$),
  ('the customer''s home (customer_home stores)', 'login_x',
    $q$select s ->> 'name' from jsonb_array_elements(app.customer_home() -> 'stores') s where s ->> 'code' = 'rn-1'$q$),
  ('the menu''s store (customer_menu)', 'login_x', $q$select app.customer_menu('rn-1', 'table', now()) -> 'store' ->> 'name'$q$),
  ('the member code (customer_member_code)', 'login_x', $q$select app.customer_member_code('rn-1', now()) ->> 'store_name'$q$),
  ('the customer''s orders (customer_orders)', 'login_x',
    $q$select o ->> 'store_name' from jsonb_array_elements(app.customer_orders(null, now()) -> 'orders') o where o ->> 'id' = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344c1'$q$),
  ('the stamp card''s attached orders (customer_stamp_card)', 'login_x', $q$select app.customer_stamp_card(now()) -> 'attached' -> 0 ->> 'store_name'$q$),
  ('the wallet''s history (customer_wallet)', 'login_x',
    $q$select h ->> 'store_name' from jsonb_array_elements(app.customer_wallet(now()) -> 'history') h where h ->> 'kind' = 'earn' limit 1$q$),
  ('the wallet''s receipt claims (customer_wallet)', 'login_x', $q$select app.customer_wallet(now()) -> 'claims' -> 0 ->> 'store_name'$q$),
  ('the bills to confirm (customer_pending_bills)', 'login_x', $q$select app.customer_pending_bills(now()) -> 0 ->> 'store_name'$q$),
  ('the counter claims (customer_counter_claims)', 'login_x', $q$select app.customer_counter_claims(now()) -> 0 ->> 'store_name'$q$),
  ('the vouchers (customer_vouchers)', 'login_x', $q$select v.store_name from app.customer_vouchers(now()) v where v.state = 'held'$q$),
  ('the data export''s orders (customer_export_data)', 'login_x',
    $q$select o ->> 'store_name' from jsonb_array_elements(app.customer_export_data(now()) -> 'orders') o where o ->> 'id' = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344c1'$q$),
  ('the data export''s attached orders', 'login_x', $q$select app.customer_export_data(now()) -> 'attached_orders' -> 0 ->> 'store_name'$q$),
  ('the data export''s staff calls', 'login_x', $q$select app.customer_export_data(now()) -> 'staff_calls' -> 0 ->> 'store_name'$q$),
  ('the data export''s feedback', 'login_x', $q$select app.customer_export_data(now()) -> 'feedback' -> 0 ->> 'store_name'$q$),
  ('a Zalo message about a ledger entry (customer_message_parameters)', null,
    $q$select app.customer_message_parameters('aaaaaaaa-aaaa-4aaa-8aaa-0000000344b1') ->> 'store_name'$q$),
  ('a Zalo message about a reward hold', null, $q$select app.customer_message_parameters('aaaaaaaa-aaaa-4aaa-8aaa-0000000344b2') ->> 'store_name'$q$),
  ('a Zalo message about an order', null, $q$select app.customer_message_parameters('aaaaaaaa-aaaa-4aaa-8aaa-0000000344b3') ->> 'store_name'$q$),
  ('a Zalo message naming the store alone', null, $q$select app.customer_message_parameters('aaaaaaaa-aaaa-4aaa-8aaa-0000000344b4') ->> 'store_name'$q$),
  ('the checkout answer (checkout_attempt_json)', null,
    $q$select app.checkout_attempt_json('aaaaaaaa-aaaa-4aaa-8aaa-0000000344e3', false, false) -> 'order' ->> 'store_name'$q$),
  ('the wallet refund''s description "Hoàn tiền <name>" (checkout_job_work)', null,
    $q$select substring(r ->> 'description' from '^Hoàn tiền (.*)$') from jsonb_array_elements(app.checkout_job_work(20, now()) -> 'refunds') r where r ->> 'refund_id' = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344f4'$q$),
  ('the e-invoice job''s order (einvoice_job_item)', null,
    $q$select app.einvoice_job_item(null::public.e_invoices, o, null::public.e_invoices, null::public.einvoice_providers, false) -> 'order' ->> 'store_name' from public.orders o where o.id = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344c1'$q$),
  ('the e-invoice mail (einvoice_job_work)', null,
    $q$select e ->> 'store_name' from jsonb_array_elements(app.einvoice_job_work(10, now() + make_interval(mins => 10 * {state})) -> 'emails') e where e ->> 'request_id' = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000344a9'$q$),
  ('the staff sign-in''s store list (zalo_member_profile)', null,
    $q$select p -> 'stores' ->> (select (array_position(array(select jsonb_array_elements_text(p -> 'brand_store_ids')), 'ffffffff-ffff-4fff-8fff-0000000344a1') - 1)) from (select app.zalo_member_profile('99999999-9999-4999-8999-0000000344a1', 'eeeeeeee-eeee-4eee-8eee-000000034403') as p) x$q$),
  ('the staff member lookup (staff_member_lookup)', 'staff_u',
    $q$select app.staff_member_lookup('ffffffff-ffff-4fff-8fff-0000000344a1', null, (select id from ids where name = 'member_x'), now()) ->> 'store_name'$q$),
  ('the staff''s loyalty requests (staff_my_loyalty_requests)', 'staff_u', $q$select app.staff_my_loyalty_requests() -> 0 ->> 'store_name'$q$),
  ('a used voucher''s check (staff_verify_redemption)', 'staff_u',
    $q$select app.staff_verify_redemption('ffffffff-ffff-4fff-8fff-0000000344a1', (select code from public.redemptions where id = (select id from ids where name = 'red_used')), now()) ->> 'used_store_name'$q$),
  ('the managers'' offers, the brand''s stores (manager_offers)', 'manager_u',
    $q$select s ->> 'name' from jsonb_array_elements(app.manager_offers('ffffffff-ffff-4fff-8fff-0000000344a1', now()) -> 'stores') s where s ->> 'id' = 'ffffffff-ffff-4fff-8fff-0000000344a1'$q$),
  ('an offer''s stores (manager_offer_json)', null,
    $q$select app.manager_offer_json(jsonb_populate_record(null::public.coupons, jsonb_build_object('id', gen_random_uuid(), 'tenant_id', 'dddddddd-dddd-4ddd-8ddd-0000000344a1', 'name', 'Ưu đãi', 'store_ids', array['ffffffff-ffff-4fff-8fff-0000000344a1'])), now()) -> 'stores' -> 0 ->> 'name'$q$),
  ('Quản lý → Cửa hàng (manager_store_info)', 'manager_u', $q$select app.manager_store_info('ffffffff-ffff-4fff-8fff-0000000344a1') -> 'store' ->> 'name'$q$),
  ('the owner''s alert (claim_next_message)', null,
    $q$select c.store_name from app.claim_next_message('pgtap', array['NOTIFY_ZALO_BOT_TOKEN_IT344'], interval '2 minutes', timestamptz '2026-11-10 03:00+00' + make_interval(mins => {state}), 'dddddddd-dddd-4ddd-8ddd-0000000344a1') c$q$),
  ('the REST field shown_name, read by staff under RLS', 'staff_u:rls',
    $q$select public.shown_name(s) from public.stores s where s.id = 'ffffffff-ffff-4fff-8fff-0000000344a1'$q$);

create temp table seen (state integer, n integer, value text, primary key (state, n));
create function pg_temp.look(p_state integer) returns void language plpgsql as $$
declare
  p record;
  v_user uuid;
  v_sql text;
begin
  for p in select * from probes order by n loop
    v_user := case split_part(p.who, ':', 1)
      when 'login_x' then (select login_x from fx) when 'staff_u' then (select staff_u from fx) when 'manager_u' then (select manager_u from fx) end;
    v_sql := replace(p.sql, '{state}', p_state::text);
    if p.who like '%:rls' then
      v_sql := format('select pg_temp.rls_read(%L, %L)', v_user, v_sql);
    end if;
    insert into seen values (p_state, p.n, pg_temp.ask(v_user, v_sql));
  end loop;
end;
$$;
create function pg_temp.rls_read(p_user uuid, p_sql text) returns text language plpgsql as $$
declare
  v text;
begin
  perform pg_temp.claims(p_user);
  execute 'set local role authenticated';
  execute p_sql into v;
  execute 'reset role';
  return v;
end;
$$;
grant select on ids to authenticated;

-- 1. Every read, in four states: no owner's name, named, renamed, cleared ------------------------------------------------

select pg_temp.look(1);
select is(pg_temp.name_store((select store_a1 from fx), 'Quán A1 của chủ'), 'saved', 'the owner names A1');
select pg_temp.look(2);
select is(pg_temp.name_store((select store_a1 from fx), 'Trà & ''Cà phê'' A1'), 'saved', 'the owner renames A1 with quotes and an ampersand');
select pg_temp.look(3);
select is(pg_temp.name_store((select store_a1 from fx), ''), 'saved', 'the owner clears A1''s name');
select pg_temp.look(4);

select is(
  (select string_agg(s.value, ' → ' order by s.state) from seen s where s.n = p.n),
  'Synthetic till A1 → Quán A1 của chủ → Trà & ''Cà phê'' A1 → Synthetic till A1',
  p.label || ': the iPOS name, the owner''s name, the rename as typed, the iPOS name again')
from probes p order by p.n;

-- 2. Isolation: the brand's other store and another tenant's store keep their names --------------------------------------

select is(pg_temp.name_store((select store_a1 from fx), 'Quán A1'), 'saved', 'A1 is named again');
select is(
  (select string_agg(s ->> 'name', ', ' order by s ->> 'code') from jsonb_array_elements(pg_temp.ask((select login_x from fx), 'select app.customer_home()::text')::jsonb -> 'stores') s),
  'Quán A1, Synthetic till A2', 'the customer''s home shows A1 under its new name and A2 under its iPOS name');
select is(
  (select string_agg(s ->> 'name', ', ' order by s ->> 'id') from jsonb_array_elements(pg_temp.ask((select manager_u from fx),
    format('select app.manager_offers(%L, now())::text', (select store_a1 from fx)))::jsonb -> 'stores') s),
  'Quán A1, Synthetic till A2', 'so do the managers'' offers');
select is((select app.store_name(s) from public.stores s where s.id = (select store_b1 from fx)), 'Synthetic till B1', 'another tenant''s store keeps its iPOS name');

-- 3. A list ordered by the name shown keeps each name beside its id (the staff sign-in) ---------------------------------

select is(pg_temp.name_store((select store_a1 from fx), 'Zeta quán'), 'saved', 'A1 takes a name that sorts after A2''s');
create temp table profile as select app.zalo_member_profile((select app_a from fx), (select owner_u from fx)) as p;
select is((select p -> 'stores' from profile), '["Synthetic till A2", "Zeta quán"]'::jsonb, 'the sign-in lists the stores by the names shown');
select is((select p -> 'brand_store_ids' from profile), jsonb_build_array((select store_a2 from fx), (select store_a1 from fx)), 'and their ids in the same order, so each name stays with its store');

-- 4. An iPOS rename shows only where no owner's name stands ------------------------------------------------------------

update public.stores set name = 'Synthetic till A1 v2' where id = (select store_a1 from fx);
update public.stores set name = 'Synthetic till A2 v2' where id = (select store_a2 from fx);
select is((select string_agg(app.store_name(s), ', ' order by s.code) from public.stores s where s.id in (select store_a1 from fx union all select store_a2 from fx)),
  'Zeta quán, Synthetic till A2 v2', 'a store with the owner''s name keeps it through an iPOS rename; a store without shows the new iPOS name');
select is(pg_temp.name_store((select store_a1 from fx), null), 'saved', 'the owner clears A1''s name');
select is((select app.store_name(s) from public.stores s where s.id = (select store_a1 from fx)), 'Synthetic till A1 v2', 'and A1 shows the iPOS name as the sync last wrote it');

-- 5. The brand's name in the customer app; the legal and seller names stay apart ------------------------------------------

update public.brands set display_name = 'Thương hiệu A của chủ' where id = (select brand_a from fx);
create temp table home as select pg_temp.ask((select login_x from fx), 'select app.customer_home()::text')::jsonb as h;
select is((select h ->> 'brand_name' from home), 'Thương hiệu A của chủ', 'customer_home answers the brand''s display name');
select is((select h -> 'legal' ->> 'entity_name' from home), 'Hộ kinh doanh mẫu 344', 'the legal entity stays the tenant''s name');
select is((select s -> 'seller' ->> 'name' from home, jsonb_array_elements(h -> 'stores') s where s ->> 'code' = 'rn-1'), 'Người bán mẫu 344', 'the seller''s name stays the store''s customer information');
select is((select app.manager_store_info((select store_a1 from fx)) ->> 'entity_name' from (select pg_temp.claims((select owner_u from fx))) x), 'Hộ kinh doanh mẫu 344',
  'and Quản lý → Cửa hàng names the same entity');
select pg_temp.claims(null);

-- 6. The regression guard: the functions that show a store's name are exactly the ones on the helper ----------------------

select is(
  (select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname, p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('app', 'public') and p.prosrc ~ 'app\.store_name\('),
  'app.checkout_attempt_json, app.checkout_job_work, app.claim_next_message, app.counter_pin_sign_in, app.customer_brand_stores, app.customer_counter_claims, app.customer_export_data, '
  'app.customer_message_parameters, app.customer_orders, app.customer_pending_bills, app.customer_stamp_card, app.customer_vouchers, app.customer_wallet, '
  'app.einvoice_job_item, app.einvoice_job_work, app.manager_offer_json, app.manager_offers, app.manager_store_info, app.owner_store_connections, app.staff_member_lookup, '
  'app.staff_my_loyalty_requests, app.staff_verify_redemption, app.store_connection_json, app.store_names_json, app.zalo_member_profile, public.shown_name',
  'every read that shows a store''s name goes through app.store_name (a later copy of an old definition would drop out of this list)');
select is(
  (select coalesce(string_agg(n.nspname || '.' || p.proname, ', ' order by p.proname), '')
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('app', 'public') and p.prosrc ~ '(\ms|\mst|v_store)\.name\M' and p.prosrc ~ 'public\.stores'
     and p.proname not in ('store_profiles', 'pack_fence', 'loyalty_rail_flags', 'customer_home', 'customer_member_code', 'customer_menu', 'customer_redeem',
       'zalo_member_profile', 'manager_store_info', 'counter_save_till_bill', 'manager_save_menu_item')),
  '', 'no other function reads a store''s iPOS name (the web''s reports keep it on purpose; the others read customer_brand_stores, storage objects or both names)');

select * from finish();
rollback;
