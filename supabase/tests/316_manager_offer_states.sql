-- S13: an offer's life as managers drive it, and what customers see of it (migration manager_offers, ADR-075; GA-134,
-- GA-135; C13's side unchanged, ADR-074).
-- Techniques: state transitions of an offer (draft -> approved (off) -> running <-> off -> expired; the invalid moves
-- refused: a draft switched on, approved by a manager, an expired offer switched or approved or given a code; the same
-- move twice is a replay) and of a customer's voucher through them (a code of a draft or of an offer off is invalid;
-- claimed while running; unavailable while off, usable again when on; held by an order, used on completion); boundary
-- values of the tenant's week for "used this week" (Sunday 23:59:59 and Monday 00:00) and of the offer's last day
-- (running on it, expired the day after); use cases of the list (its counts, its order: running, drafts, off,
-- expired; an offer not yet started); regression: a manager's change of an approved offer's terms through the
-- catalogue sends it back to draft (app.guard_coupon_terms), and the switch never records an approval.
begin;
select plan(53);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000031601'::uuid as tenant_a,
  'cccccccc-cccc-4ccc-8ccc-000000031601'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000031601'::uuid as store_a1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031601'::uuid as brand_a,
  '99999999-9999-4999-8999-000000031601'::uuid as app_a,
  'eeeeeeee-eeee-4eee-8eee-000000031601'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000031602'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000031603'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000031611'::uuid as cust1_u,
  'eeeeeeee-eeee-4eee-8eee-000000031612'::uuid as cust2_u,
  'eeeeeeee-eeee-4eee-8eee-000000031613'::uuid as cust3_u;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031651'), ('coffee', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031601'), ('cf', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031611'),
  ('table_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031661');
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'offers-316-' || right(u.id::text, 4) || '@example.com',
  case when u.customer then jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a) else '{}'::jsonb end
from fx cross join lateral (values
  (fx.owner_u, false), (fx.manager_u, false), (fx.staff_u, false), (fx.cust1_u, true), (fx.cust2_u, true), (fx.cust3_u, true)
) as u (id, customer);
insert into public.tenants (id, slug, name) select tenant_a, 'offers-316-a', 'Offers 316 A' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'offers-316-a', 'Synthetic account A' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, business_day_start_minutes, opening_hours)
select store_a1, tenant_a, account_a, 'o316-a1', 'of16-1', 'Synthetic store A1', 240,
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, manager_u, 'manager'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, staff_u, 'staff'::public.tenant_role, array[store_a1] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-316-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-316-' || right(u::text, 2), u from fx, unnest(array[cust1_u, cust2_u, cust3_u]) u;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required)
select store_a1, tenant_a, 'native', true, array['table', 'takeaway'], array['counter'], false from fx;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, order_types)
select pg_temp.id('coffee'), tenant_a, brand_a, pg_temp.id('cat'), 'Cà phê', array['table', 'takeaway'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id('cf'), tenant_a, brand_a, pg_temp.id('coffee'), null, 30000, 10, true from fx;
insert into public.store_tables (id, tenant_id, store_id, label)
select pg_temp.id('table_a1'), tenant_a, store_a1, 'Bàn 1' from fx;
insert into public.staff_shifts (tenant_id, store_id, user_id, business_date, clock_in_at, opening_cash)
select tenant_a, store_a1, staff_u, date '2026-12-01', timestamptz '2026-12-01 04:00+07', 0 from fx;

-- Helpers: instants in +07; every call answers JSON or {"error": SQLSTATE}; reads after a call are volatile.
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
create temp table offers (name text primary key, id uuid);
create function pg_temp.o(p_name text) returns uuid language sql stable as $$ select id from offers where name = p_name $$;
create function pg_temp.draft(p_name text, p_user uuid, p_body jsonb, p_at text) returns text language plpgsql as $$
declare
  v jsonb := pg_temp.call(p_user, format('select app.manager_create_offer(%L, %L::jsonb, %L)', (select store_a1 from fx),
    jsonb_build_object('request_id', gen_random_uuid()) || p_body, pg_temp.at(p_at)));
begin
  insert into offers values (p_name, (v -> 'offer' ->> 'id')::uuid);
  return coalesce(v -> 'offer' ->> 'state', v ->> 'refusal', v ->> 'error');
end;
$$;
create function pg_temp.switch(p_user uuid, p_name text, p_on boolean, p_at text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_switch_offer(%L, %L, %L)', pg_temp.o(p_name), p_on, pg_temp.at(p_at)));
$$;
create function pg_temp.approve(p_user uuid, p_name text, p_at text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_approve_offer(%L, %L)', pg_temp.o(p_name), pg_temp.at(p_at)));
$$;
create function pg_temp.list(p_at text) returns jsonb language sql as $$
  select pg_temp.call((select owner_u from fx), format('select app.manager_offers(%L, %L)', (select store_a1 from fx), pg_temp.at(p_at)));
$$;
create function pg_temp.offer(p_name text, p_at text) returns jsonb language sql as $$
  select o from jsonb_array_elements(pg_temp.list(p_at) -> 'offers') o where (o ->> 'id')::uuid = pg_temp.o(p_name);
$$;
create function pg_temp.claim(p_user uuid, p_code text, p_at text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_claim_code(%L, %L)', p_code, pg_temp.at(p_at)));
$$;
create function pg_temp.voucher_state(p_user uuid, p_at text) returns text language sql as $$
  select string_agg(v ->> 'state', ',' order by v ->> 'issued_at')
  from jsonb_array_elements(pg_temp.call(p_user, format('select app.customer_offers(null, %L)', pg_temp.at(p_at))) -> 'vouchers') v;
$$;
create function pg_temp.status(p_name text) returns text language sql volatile as $$
  select status::text from public.coupons where id = pg_temp.o(p_name);
$$;

-- 1. draft -> approved (off) ----------------------------------------------------------------------------------------------

select is((select pg_temp.draft('monthly', manager_u, '{"kind": "amount_off", "name": "Chào tháng 12", "amount": 10000, "min_bill": 20000, "valid_until": "2026-12-10"}',
  '2026-12-01 08:00') from fx), 'draft', 'a manager drafts an offer: a draft');
select is((select pg_temp.call(manager_u, format('select app.manager_create_promo_code(%L, %L::jsonb, %L)', pg_temp.o('monthly'),
  '{"code": "chao-thang-12", "label": "Tháng 12"}', pg_temp.at('2026-12-01 08:01'))) ->> 'code' from fx), 'CHAOTHANG12',
  'a code may be made while it is a draft (answered as stored: upper case, no hyphens)');
select is((select pg_temp.claim(cust1_u, 'CHAOTHANG12', '2026-12-01 08:02') ->> 'refusal' from fx), 'invalid', 'a customer cannot claim a code of a draft');
select is((select pg_temp.switch(manager_u, 'monthly', true, '2026-12-01 08:03') ->> 'refusal' from fx), 'needs_approval', 'a draft cannot be switched on');
select is((select pg_temp.switch(owner_u, 'monthly', true, '2026-12-01 08:03') ->> 'refusal' from fx), 'needs_approval', 'not even by the owner: approval first');
select is(pg_temp.status('monthly'), 'draft', 'it stays a draft');
select is((select pg_temp.approve(manager_u, 'monthly', '2026-12-01 08:04') ->> 'error' from fx), '42501', 'a manager cannot approve it');
select is((select pg_temp.approve(owner_u, 'monthly', '2026-12-01 08:10') ->> 'state' from fx), 'off', 'the owner approves it: approved and off');
select is((select array[c.status::text, (c.approved_by = fx.owner_u)::text, (c.approved_at is not null)::text, c.active::text]
  from public.coupons c cross join fx where c.id = pg_temp.o('monthly')), array['approved', 'true', 'true', 'false'],
  'the catalogue records the owner''s approval');
select is((select pg_temp.approve(owner_u, 'monthly', '2026-12-01 08:11') - 'offer' from fx),
  jsonb_build_object('state', 'off', 'refusal', null, 'field', null, 'replayed', true, 'retry_at', null), 'approving it again is a replay');
select is((select pg_temp.claim(cust1_u, 'CHAOTHANG12', '2026-12-01 08:12') ->> 'refusal' from fx), 'invalid', 'a code of an offer that is off is still invalid');
select is((select pg_temp.switch(manager_u, 'monthly', false, '2026-12-01 08:13') ->> 'replayed' from fx), 'true', 'switching it off while off is a replay');

-- 2. off -> running ------------------------------------------------------------------------------------------------------

select is((select pg_temp.switch(manager_u, 'monthly', true, '2026-12-01 08:20') ->> 'state' from fx), 'running', 'a manager switches the approved offer on');
select is((select array[c.status::text, c.active::text, (c.approved_by = fx.owner_u)::text]
  from public.coupons c cross join fx where c.id = pg_temp.o('monthly')), array['active', 'true', 'true'],
  'active, and the approval is still the owner''s (switching never approves)');
select is((select pg_temp.switch(manager_u, 'monthly', true, '2026-12-01 08:20') ->> 'replayed' from fx), 'true', 'switching it on while on is a replay');
select is((select pg_temp.claim(cust1_u, 'chao thang 12', '2026-12-01 08:21') ->> 'state' from fx), 'claimed', 'a customer claims the code while it runs');
select is((select pg_temp.claim(cust2_u, 'CHAOTHANG12', '2026-12-01 08:22') ->> 'state' from fx), 'claimed', 'and a second customer');
select is((select pg_temp.offer('monthly', '2026-12-01 08:23') -> 'usage' from fx),
  jsonb_build_object('issued', 2, 'available', 2, 'held', 0, 'used', 0, 'used_week', 0, 'holders', 2), 'two customers hold a live voucher');
select is((select pg_temp.offer('monthly', '2026-12-01 08:23') -> 'codes' -> 0 ->> 'claimed' from fx), '2', 'the code counts its two claims');

-- 3. held and used by an order --------------------------------------------------------------------------------------------

create temp table orders_seen (name text primary key, id uuid);
insert into orders_seen
select 'o1', (pg_temp.call(cust1_u, format($q$select app.customer_place_order(%L::jsonb, %L)$q$,
  jsonb_build_object('request_id', gen_random_uuid(), 'store', 'of16-1', 'type', 'table',
    'table_token', (select app.table_qr_token(t.tenant_id, t.id, t.qr_version) from public.store_tables t where t.id = pg_temp.id('table_a1')),
    'payment', 'counter', 'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('cf'), 'qty', 1)), 'expected_total', 20000,
    'voucher', (select v.id from public.offer_vouchers v join app.customer_logins l on l.id = v.customer_login_id where l.user_id = fx.cust1_u)),
  pg_temp.at('2026-12-01 08:30'))) -> 'order' ->> 'id')::uuid from fx;
select isnt((select id from orders_seen where name = 'o1'), null, 'customer 1 orders with the voucher at 20.000đ (30.000đ less 10.000đ)');
select is((select pg_temp.offer('monthly', '2026-12-01 08:31') -> 'usage' from fx),
  jsonb_build_object('issued', 2, 'available', 1, 'held', 1, 'used', 0, 'used_week', 0, 'holders', 2), 'one voucher is held by the open order');
create function pg_temp.act(p_order uuid, p_action text, p_at text) returns text language sql as $$
  select coalesce(r ->> 'state', r ->> 'refusal', r ->> 'error') from (select pg_temp.call((select staff_u from fx), format($q$select app.counter_order_act(%L, %L, %s, %L, %L)$q$,
    p_order, p_action, (select o.version from public.orders o where o.id = p_order), null, pg_temp.at(p_at))) as r) x;
$$;
select is((select coalesce(r ->> 'state', r ->> 'error') from (select pg_temp.call(staff_u, format($q$select app.counter_record_payment(%L, 'cash', 20000, %s, %L)$q$,
  (select id from orders_seen where name = 'o1'), (select o.version from public.orders o where o.id = (select id from orders_seen where name = 'o1')),
  pg_temp.at('2026-12-01 08:35'))) as r from fx) x), 'paid', 'staff take the discounted total');
select is((select array[pg_temp.act(id, 'start', '2026-12-01 08:36'), pg_temp.act(id, 'done', '2026-12-01 08:38'), pg_temp.act(id, 'complete', '2026-12-01 08:40')]
  from orders_seen where name = 'o1'), array['ok', 'ok', 'ok'], 'and start, finish and complete the order');
select is((select status::text from public.orders where id = (select id from orders_seen where name = 'o1')), 'completed', 'the order is completed');
select is((select pg_temp.offer('monthly', '2026-12-01 08:41') -> 'usage' from fx),
  jsonb_build_object('issued', 2, 'available', 1, 'held', 0, 'used', 1, 'used_week', 1, 'holders', 1), 'the voucher is used, this week');
select is((select pg_temp.offer('monthly', '2026-12-06 23:59:59') -> 'usage' ->> 'used_week' from fx), '1', 'still this week on Sunday at 23:59:59');
select is((select pg_temp.offer('monthly', '2026-12-07 00:00:00') -> 'usage' ->> 'used_week' from fx), '0', 'not this week from Monday 00:00');
select is((select pg_temp.offer('monthly', '2026-12-07 00:00:00') -> 'usage' ->> 'used' from fx), '1', 'but used all the same');

-- 4. running -> off -> running --------------------------------------------------------------------------------------------

select is((select pg_temp.switch(manager_u, 'monthly', false, '2026-12-01 09:00') ->> 'state' from fx), 'off', 'a manager switches it off');
select is((select array[c.status::text, c.active::text] from public.coupons c where c.id = pg_temp.o('monthly')), array['approved', 'false'],
  'approved and inactive: approved_by kept');
select is((select pg_temp.voucher_state(cust2_u, '2026-12-01 09:01') from fx), 'unavailable', 'the customer keeps the voucher, unavailable while off');
select is((select pg_temp.claim(cust3_u, 'CHAOTHANG12', '2026-12-01 09:01') ->> 'refusal' from fx), 'invalid', 'nobody claims the code while it is off');
select is((select pg_temp.offer('monthly', '2026-12-01 09:02') ->> 'state' from fx), 'off', 'S13 lists it off');
select is((select pg_temp.switch(owner_u, 'monthly', true, '2026-12-01 09:10') ->> 'state' from fx), 'running', 'the owner switches it on again');
select is((select pg_temp.voucher_state(cust2_u, '2026-12-01 09:11') from fx), 'usable', 'the customer''s voucher is usable again');

-- 5. running -> expired (the last day) ------------------------------------------------------------------------------------

select is((select pg_temp.offer('monthly', '2026-12-10 23:59:59') ->> 'state' from fx), 'running', 'it runs on its last day until 23:59:59');
select is((select pg_temp.offer('monthly', '2026-12-11 00:00:00') ->> 'state' from fx), 'expired', 'and is expired from the next day');
select is((select pg_temp.list('2026-12-11 00:00:00') -> 'counts' from fx), jsonb_build_object('running', 0, 'draft', 0, 'off', 0, 'expired', 1),
  'the counts read it expired');
select is((select array[pg_temp.switch(manager_u, 'monthly', false, '2026-12-11 08:00') ->> 'refusal', pg_temp.switch(owner_u, 'monthly', true, '2026-12-11 08:00') ->> 'refusal',
  pg_temp.approve(owner_u, 'monthly', '2026-12-11 08:00') ->> 'refusal'] from fx), array['expired', 'expired', 'expired'],
  'an expired offer is neither switched nor approved');
select is((select pg_temp.call(manager_u, format('select app.manager_create_promo_code(%L, %L::jsonb, %L)', pg_temp.o('monthly'), '{"label": "Muộn"}',
  pg_temp.at('2026-12-11 08:00'))) - 'retry_at' from fx),
  jsonb_build_object('state', 'refused', 'refusal', 'expired', 'field', null, 'replayed', false, 'code', null, 'promo', null), 'nor given a new code');
select is((select pg_temp.claim(cust3_u, 'CHAOTHANG12', '2026-12-11 08:01') ->> 'refusal' from fx), 'invalid', 'its code is invalid for customers');
select is(pg_temp.status('monthly'), 'active', 'expiry is read from the date: the catalogue''s status is not touched');

-- 6. The list: its order, an offer not yet started, a draft from changed terms ------------------------------------------

select is((select pg_temp.draft('later', manager_u, '{"kind": "percent_off", "name": "Cuối tuần", "percent": 10, "valid_from": "2026-12-05"}', '2026-12-01 10:00') from fx),
  'draft', 'a draft that starts on Saturday');
select is((select pg_temp.approve(owner_u, 'later', '2026-12-01 10:01') ->> 'state' from fx), 'off', 'approved');
select is((select pg_temp.switch(manager_u, 'later', true, '2026-12-01 10:02') -> 'offer' ->> 'started' from fx), 'false',
  'switched on before its first day: running, not started');
select is((select pg_temp.offer('later', '2026-12-05 00:00') ->> 'started' from fx), 'true', 'started on its first day');
select is((select pg_temp.draft('idea', manager_u, '{"kind": "free_upgrade", "name": "Lên cỡ", "items": ["aaaaaaaa-aaaa-4aaa-8aaa-000000031601"]}', '2026-12-01 10:03') from fx),
  'draft', 'another draft');
select is((select pg_temp.draft('paused', manager_u, '{"kind": "amount_off", "name": "Tạm tắt", "amount": 5000, "min_bill": 20000}', '2026-12-01 10:04') from fx),
  'draft', 'and one more');
select is((select pg_temp.approve(owner_u, 'paused', '2026-12-01 10:05') ->> 'state' from fx), 'off', 'approved and left off');
-- one transaction stamps every row with the same time: the drafts' days are set as they were made
update public.coupons c set created_at = v.at::timestamptz from (values ('monthly', '2026-12-01 08:00+07'), ('later', '2026-12-01 10:00+07'),
  ('idea', '2026-12-01 10:03+07'), ('paused', '2026-12-01 10:04+07')) v (name, at) where c.id = pg_temp.o(v.name);
select is((select string_agg(o ->> 'name' || ':' || (o ->> 'state'), ' | ' order by n) from jsonb_array_elements(pg_temp.list('2026-12-01 10:06') -> 'offers') with ordinality as x (o, n)),
  'Cuối tuần:running | Chào tháng 12:running | Lên cỡ:draft | Tạm tắt:off', 'running first (the newest first), then drafts, then off');
select is((select pg_temp.list('2026-12-01 10:06') -> 'counts' from fx), jsonb_build_object('running', 2, 'draft', 1, 'off', 1, 'expired', 0), 'the counts');
-- a manager changes the terms of the running offer through the catalogue (the web's path): back to draft, off for customers
do $$
declare
  v_id uuid := (select id from offers where name = 'later');
  v_user uuid := (select manager_u from fx);
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  update public.coupons set reward_percent = 15 where id = v_id;
  reset role;
  perform set_config('request.jwt.claims', '', true);
end;
$$;
select is((select pg_temp.offer('later', '2026-12-01 10:07') ->> 'state' from fx), 'draft',
  'a manager''s change of an approved offer''s terms sends it back to draft, waiting for the owner (regression of the guard)');
select is((select pg_temp.switch(manager_u, 'later', true, '2026-12-01 10:08') ->> 'refusal' from fx), 'needs_approval', 'and it cannot be switched on again');

select * from finish();
rollback;
