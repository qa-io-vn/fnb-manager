-- C13 "Dùng ngay" and C04's discount line: a voucher priced on a basket by the database (migration voucher_orders,
-- ADR-074; GA-029, GA-069, GA-070, D9).
-- Techniques: a decision table of reward kind x basket (the reward item present or absent, one or several units, sizes,
-- options; the cheapest gift, the largest upgrade, the covered lines, the excluded items); a decision table of the
-- percent and amount caps (percent alone, percent capped, the cap reached exactly, an amount above the covered lines);
-- boundary values: the discount equal to the total (an order made free), the minimum bill (24,999 / 25,000), the
-- percent rounded to the whole đồng (832.5 -> 833, 872.46 -> 872), the weekly window at its start and end +- 1 s and
-- on the business day's start (03:59:59 on a Saturday is still Saturday on the wall clock), the last valid day
-- (23:59:59 / 00:00:00); equivalence partitioning of the refusals (unknown, another customer's, another tenant's,
-- expired, switched off, not yet, retired, another store, outside the window, below the minimum, not applicable);
-- error guessing of tampering (a discount or a price key in the request, a total ignoring the discount, a voucher and
-- the stamp reward together); and that a refused placement writes nothing.
begin;
select plan(67);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000031101'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000031102'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000031101'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000031102'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000031101'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000031102'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000031109'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031101'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031102'::uuid as brand_b,
  '99999999-9999-4999-8999-000000031101'::uuid as app_a,
  '99999999-9999-4999-8999-000000031102'::uuid as app_b,
  'eeeeeeee-eeee-4eee-8eee-000000031101'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000031111'::uuid as cust1_u,
  'eeeeeeee-eeee-4eee-8eee-000000031112'::uuid as cust2_u,
  'eeeeeeee-eeee-4eee-8eee-000000031113'::uuid as cust3_u,
  'eeeeeeee-eeee-4eee-8eee-000000031119'::uuid as custb_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031151'), ('cat_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031152'),
  ('coffee', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031101'), ('tea', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031102'), ('cake', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031103'),
  ('water', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031104'), ('item_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031105'),
  ('cf_s', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031111'), ('cf_m', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031112'), ('cf_l', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031113'),
  ('tea_1', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031114'), ('cake_1', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031115'), ('water_1', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031116'),
  ('b_1', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031117'),
  ('g_top', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031161'), ('pearl', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031162'), ('jelly', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031163'),
  ('table_a1', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031171');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'pricing-311-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from fx cross join lateral (values
  (fx.owner_u, null::uuid), (fx.cust1_u, fx.tenant_a), (fx.cust2_u, fx.tenant_a), (fx.cust3_u, fx.tenant_a), (fx.custb_u, fx.tenant_b)
) as u (id, tenant);
insert into public.tenants (id, slug, name)
select tenant_a, 'pricing-311-a', 'Pricing 311 A' from fx union all
select tenant_b, 'pricing-311-b', 'Pricing 311 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'pricing-311-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'pricing-311-b', 'Synthetic account B' from fx;
-- every store is open all day, its business day starting at 04:00
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, business_day_start_minutes, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name, 240,
  '{"mon": [["00:00", "24:00"]], "tue": [["00:00", "24:00"]], "wed": [["00:00", "24:00"]], "thu": [["00:00", "24:00"]], "fri": [["00:00", "24:00"]], "sat": [["00:00", "24:00"]], "sun": [["00:00", "24:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 'p311-a1', 'vp-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 'p311-a2', 'vp-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 'p311-b1', 'vp-9', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids) select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-311-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-311-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-311-' || right(u::text, 2), u from fx, unnest(array[cust1_u, cust2_u, cust3_u]) u union all
select tenant_b, app_b, 'syn-zalo-311-b', custb_u from fx;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required)
select s, t, 'native', true, array['table', 'takeaway'], array['counter', 'vietqr'], false
from fx, lateral (values (store_a1, tenant_a), (store_a2, tenant_a), (store_b1, tenant_b)) as v (s, t);
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx union all
select pg_temp.id('cat_b'), tenant_b, brand_b, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select pg_temp.id(v.item), fx.tenant_a, fx.brand_a, pg_temp.id('cat'), v.name, v.stamps, array['table', 'takeaway']
from fx cross join lateral (values ('coffee', 'Cà phê', true), ('tea', 'Trà', true), ('cake', 'Bánh', false), ('water', 'Nước', false)) as v (item, name, stamps)
union all
select pg_temp.id('item_b'), tenant_b, brand_b, pg_temp.id('cat_b'), 'Món B', true, array['table', 'takeaway'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id(v.size), fx.tenant_a, fx.brand_a, pg_temp.id(v.item), v.label, v.price, v.sort, v.dflt
from fx cross join lateral (values
  ('cf_s', 'coffee', 'S', 25000, 10, true), ('cf_m', 'coffee', 'M', 30000, 20, false), ('cf_l', 'coffee', 'L', 40000, 30, false),
  ('tea_1', 'tea', null, 35000, 10, true), ('cake_1', 'cake', null, 20000, 10, true), ('water_1', 'water', null, 24999, 10, true)
) as v (size, item, label, price, sort, dflt)
union all
select pg_temp.id('b_1'), tenant_b, brand_b, pg_temp.id('item_b'), null, 20000, 10, true from fx;
insert into public.menu_option_groups (id, tenant_id, brand_id, name, min_select, max_select, sort_order)
select pg_temp.id('g_top'), tenant_a, brand_a, 'Topping', 0, 2, 10 from fx;
insert into public.menu_options (id, tenant_id, brand_id, group_id, name, price_delta, sort_order)
select pg_temp.id('pearl'), tenant_a, brand_a, pg_temp.id('g_top'), 'Trân châu', 5000, 10 from fx union all
select pg_temp.id('jelly'), tenant_a, brand_a, pg_temp.id('g_top'), 'Thạch', 1200, 20 from fx;
insert into public.menu_item_option_groups (tenant_id, brand_id, item_id, group_id, sort_order)
select tenant_a, brand_a, pg_temp.id('coffee'), pg_temp.id('g_top'), 10 from fx;
insert into public.store_tables (id, tenant_id, store_id, label) select pg_temp.id('table_a1'), tenant_a, store_a1, 'Bàn 1' from fx;

-- The offers (approved by the database owner), and one voucher of each for customer 1, issued on Monday 2026-11-30.
create temp table offers (key text primary key, id uuid not null default gen_random_uuid(), voucher uuid);
insert into offers (key) values ('gift_cake'), ('gift_drink'), ('upgrade'), ('pct20'), ('pct20cap'), ('pct_odd'), ('amt10'), ('amt_cake'), ('amt_half'),
  ('pct_no_cake'), ('morning'), ('night'), ('a2_only'), ('ending'), ('later'), ('off'), ('retired'), ('gift_cake2'), ('gift_cake3');
insert into public.coupons (id, tenant_id, brand_id, reward_key, name, reward_kind, reward_percent, reward_amount, reward_max_amount,
  reward_menu_item_ids, excluded_menu_item_ids, min_bill_amount, valid_days, valid_from, valid_until, store_ids, window_days, window_from, window_to, status)
select o.id, fx.tenant_a, fx.brand_a, replace(o.key, '_', '-'), c.name, c.kind::public.coupon_reward_kind, c.pct, c.amt, c.cap, c.items, c.excluded, c.min_bill,
  30, c.from_d, c.until_d, c.stores, c.wdays, c.wfrom, c.wto, 'active'
from fx cross join lateral (values
  ('gift_cake', 'Tặng bánh', 'free_item', null::numeric, null::numeric, null::numeric, array[pg_temp.id('cake')], '{}'::uuid[], 0::numeric, null::date, null::date,
    null::uuid[], null::smallint[], null::time, null::time),
  ('gift_drink', 'Tặng một ly', 'free_item', null, null, null, array[pg_temp.id('coffee'), pg_temp.id('tea')], '{}', 0, null, null, null, null, null, null),
  ('upgrade', 'Lên cỡ miễn phí', 'free_upgrade', null, null, null, array[pg_temp.id('coffee')], '{}', 0, null, null, null, null, null, null),
  ('pct20', 'Giảm 20%', 'percent_off', 20, null, null, null, '{}', 0, null, null, null, null, null, null),
  ('pct20cap', 'Giảm 20% tối đa 7.000đ', 'percent_off', 20, null, 7000, null, '{}', 0, null, null, null, null, null, null),
  ('pct_odd', 'Giảm 3,33%', 'percent_off', 3.33, null, null, null, '{}', 0, null, null, null, null, null, null),
  ('amt10', 'Giảm 10.000đ', 'amount_off', null, 10000, null, null, '{}', 25000, null, null, null, null, null, null),
  ('amt_cake', 'Giảm 30.000đ bánh', 'amount_off', null, 30000, null, array[pg_temp.id('cake')], '{}', 60000, null, null, null, null, null, null),
  ('amt_half', 'Giảm nửa', 'amount_off', null, 25000, null, null, '{}', 50000, null, null, null, null, null, null),
  ('pct_no_cake', 'Giảm 10% trừ bánh', 'percent_off', 10, null, null, null, array[pg_temp.id('cake')], 0, null, null, null, null, null, null),
  ('morning', 'Sáng sớm', 'amount_off', null, 5000, null, null, '{}', 10000, null, null, null, array[1, 2, 3, 4, 5]::smallint[], '07:00'::time, '10:00'::time),
  ('night', 'Đêm', 'amount_off', null, 5000, null, null, '{}', 10000, null, null, null, array[1, 2, 3, 4, 5]::smallint[], '00:00'::time, '10:00'::time),
  ('a2_only', 'Chỉ A2', 'amount_off', null, 5000, null, null, '{}', 10000, null, null, array[fx.store_a2], null, null, null),
  ('ending', 'Hết ngày 1/12', 'amount_off', null, 5000, null, null, '{}', 10000, null, date '2026-12-01', null, null, null, null),
  ('later', 'Từ 10/12', 'amount_off', null, 5000, null, null, '{}', 10000, date '2026-12-10', null, null, null, null, null),
  ('off', 'Đã tắt', 'amount_off', null, 5000, null, null, '{}', 10000, null, null, null, null, null, null),
  ('retired', 'Đã thôi', 'amount_off', null, 5000, null, null, '{}', 10000, null, null, null, null, null, null),
  ('gift_cake2', 'Tặng bánh 2', 'free_item', null, null, null, array[pg_temp.id('cake')], '{}', 0, null, null, null, null, null, null),
  ('gift_cake3', 'Tặng bánh 3', 'free_item', null, null, null, array[pg_temp.id('cake')], '{}', 0, null, null, null, null, null, null)
) as c (key, name, kind, pct, amt, cap, items, excluded, min_bill, from_d, until_d, stores, wdays, wfrom, wto)
join offers o on o.key = c.key;
update offers o
set voucher = (app.offer_voucher_issue(c, l, 'campaign', null, '2026-11-30 06:00+07')).id
from public.coupons c, app.customer_logins l, fx
where c.id = o.id and l.user_id = fx.cust1_u;
update public.coupons set status = 'approved' where id = (select id from offers where key = 'off');
update public.coupons set status = 'retired' where id = (select id from offers where key = 'retired');
create function pg_temp.v(p_key text) returns uuid language sql stable as $$ select voucher from offers where key = p_key $$;

-- Helpers: instants in +07; requests by size names; every call answers JSON or {"error": SQLSTATE}.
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
-- lines from "size" or "size+option+option" names, one unit each
create function pg_temp.lines(variadic p_lines text[]) returns jsonb language sql stable as $$
  select jsonb_agg(jsonb_build_object('size', pg_temp.id(split_part(l, '+', 1)), 'qty', 1,
    'options', coalesce((select jsonb_agg(pg_temp.id(o)) from unnest((string_to_array(l, '+'))[2:]) as u (o)), '[]'::jsonb)) order by n)
  from unnest(p_lines) with ordinality as u (l, n);
$$;
create function pg_temp.check(p_user uuid, p_store text, p_voucher uuid, p_lines jsonb, p_at text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_check_cart(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('store', p_store, 'type', 'table', 'lines', p_lines) || case when p_voucher is null then '{}'::jsonb else jsonb_build_object('voucher', p_voucher) end,
    pg_temp.at(p_at)));
$$;
-- "discount/total", or the voucher's refusal
create function pg_temp.priced(p_key text, p_lines jsonb, p_at text default '2026-11-30 12:00:00', p_store text default 'vp-1') returns text language sql as $$
  select coalesce(case when r ->> 'voucher' = 'applied' then (r ->> 'discount_amount') || '/' || (r ->> 'total') else r ->> 'voucher' end, r ->> 'error', r ->> 'refusal')
  from (select pg_temp.check(fx.cust1_u, p_store, pg_temp.v(p_key), p_lines, p_at) as r from fx) x;
$$;
create function pg_temp.place(p_user uuid, p_request jsonb, p_at text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_place_order(%L::jsonb, %L::timestamptz)', p_request, pg_temp.at(p_at)));
$$;
create function pg_temp.req(p_voucher uuid, p_lines jsonb, p_total integer, p_extra jsonb default '{}'::jsonb) returns jsonb language sql volatile as $$
  select jsonb_build_object('request_id', gen_random_uuid(), 'store', 'vp-1', 'type', 'table', 'table_token',
    (select app.table_qr_token(t.tenant_id, t.id, t.qr_version) from public.store_tables t where t.id = pg_temp.id('table_a1')),
    'payment', 'counter', 'lines', p_lines, 'expected_total', p_total)
    || case when p_voucher is null then '{}'::jsonb else jsonb_build_object('voucher', p_voucher) end || p_extra;
$$;

-- 1. Reward kind x basket ---------------------------------------------------------------------------------------------------

select is(pg_temp.priced('gift_cake', pg_temp.lines('cake_1')), '20000/0', 'free_item: the reward item alone is free (the discount equals the total)');
select is(pg_temp.priced('gift_cake', pg_temp.lines('cf_s')), 'voucher_not_applicable', 'free_item: without the reward item nothing applies');
select is(pg_temp.priced('gift_cake', pg_temp.lines('cake_1', 'cake_1', 'cf_s')), '20000/45000', 'free_item: one unit only, however many are in the basket');
select is(pg_temp.priced('gift_drink', pg_temp.lines('cf_l', 'tea_1')), '35000/40000', 'free_item: the cheapest reward unit of the basket is the gift');
select is((select pg_temp.check(cust1_u, 'vp-1', pg_temp.v('gift_drink'), pg_temp.lines('cf_l', 'tea_1'), '2026-11-30 12:00') -> 'offer' ->> 'line_no' from fx), '2',
  'the answer names the line the gift went to');
select is(pg_temp.priced('gift_drink', pg_temp.lines('cf_m+pearl')), '30000/5000', 'free_item: the size is free, its options stay paid');
select is(pg_temp.priced('upgrade', pg_temp.lines('cf_l')), '15000/25000', 'free_upgrade: an L costs the price of an S');
select is(pg_temp.priced('upgrade', pg_temp.lines('cf_s')), 'voucher_not_applicable', 'free_upgrade: the smallest size has nothing to upgrade');
select is(pg_temp.priced('upgrade', pg_temp.lines('cf_m', 'cf_l')), '15000/55000', 'free_upgrade: the largest upgrade of the basket');
select is(pg_temp.priced('upgrade', pg_temp.lines('tea_1')), 'voucher_not_applicable', 'free_upgrade: without the reward item nothing applies');
select is(pg_temp.priced('upgrade', pg_temp.lines('cf_l+pearl')), '15000/30000', 'free_upgrade: options stay paid');
select is(pg_temp.priced('pct_no_cake', pg_temp.lines('cf_l', 'cake_1')), '4000/56000', 'percent_off: an excluded item is not discounted');
select is(pg_temp.priced('pct_no_cake', pg_temp.lines('cake_1')), 'voucher_not_applicable', 'percent_off: a basket of excluded items only has nothing to discount');
select is(pg_temp.priced('pct20', pg_temp.lines('cf_l+pearl', 'cake_1')), '13000/52000', 'percent_off: the whole basket, options included');

-- 2. Caps -------------------------------------------------------------------------------------------------------------------

select is(pg_temp.priced('pct20cap', pg_temp.lines('cake_1')), '4000/16000', 'a percent under its cap takes the percent');
select is(pg_temp.priced('pct20cap', pg_temp.lines('tea_1')), '7000/28000', 'a percent reaching its cap exactly (20 %% of 35,000 = 7,000)');
select is(pg_temp.priced('pct20cap', pg_temp.lines('cf_l', 'cake_1')), '7000/53000', 'a percent above its cap takes the cap');
select is(pg_temp.priced('amt_cake', pg_temp.lines('cake_1', 'cf_l')), '20000/40000', 'an amount never takes more than the lines it covers');
select is(pg_temp.priced('amt_half', pg_temp.lines('cf_s', 'cf_s')), '25000/25000', 'an amount of half the minimum bill on the minimum bill');

-- 3. Rounding to the whole đồng ---------------------------------------------------------------------------------------------

select is(pg_temp.priced('pct_odd', pg_temp.lines('cf_s')), '833/24167', '3.33 %% of 25,000 is 832.5, rounded half up to 833');
select is(pg_temp.priced('pct_odd', pg_temp.lines('cf_s+jelly')), '872/25328', '3.33 %% of 26,200 is 872.46, rounded to 872');
select is(pg_temp.priced('pct_odd', pg_temp.lines('cf_m')), '999/29001', '3.33 %% of 30,000 is exactly 999');

-- 4. The minimum bill ------------------------------------------------------------------------------------------------------

select is(pg_temp.priced('amt10', pg_temp.lines('water_1')), 'voucher_min_bill', 'a basket of 24,999 is below a minimum of 25,000');
select is((select pg_temp.check(cust1_u, 'vp-1', pg_temp.v('amt10'), pg_temp.lines('water_1'), '2026-11-30 12:00') -> 'voucher_detail' from fx), '{"min_bill": 25000}'::jsonb,
  'the refusal names the minimum');
select is(pg_temp.priced('amt10', pg_temp.lines('cf_s')), '10000/15000', 'a basket of exactly 25,000 reaches the minimum');

-- 5. The weekly window on the store's wall clock (Monday 2026-11-30; business day from 04:00) -------------------------------

select is(pg_temp.priced('morning', pg_temp.lines('cf_s'), '2026-11-30 06:59:59'), 'voucher_outside_window', 'a second before the window opens');
select is(pg_temp.priced('morning', pg_temp.lines('cf_s'), '2026-11-30 07:00:00'), '5000/20000', 'the window opens at its start');
select is(pg_temp.priced('morning', pg_temp.lines('cf_s'), '2026-11-30 09:59:59'), '5000/20000', 'a second before the window closes');
select is(pg_temp.priced('morning', pg_temp.lines('cf_s'), '2026-11-30 10:00:00'), 'voucher_outside_window', 'the window is closed at its end');
select is(pg_temp.priced('morning', pg_temp.lines('cf_s'), '2026-12-05 08:00:00'), 'voucher_outside_window', 'a Monday-to-Friday window is closed on Saturday');
select is((select pg_temp.check(cust1_u, 'vp-1', pg_temp.v('morning'), pg_temp.lines('cf_s'), '2026-11-30 10:00') -> 'voucher_detail' from fx),
  '{"window": {"days": [1, 2, 3, 4, 5], "from": "07:00", "to": "10:00"}}'::jsonb, 'the refusal names the window');
select is(pg_temp.priced('night', pg_temp.lines('cf_s'), '2026-12-05 03:59:59'), 'voucher_outside_window',
  'Saturday 03:59:59 is Saturday on the wall clock, though its business date is Friday');
select is(pg_temp.priced('night', pg_temp.lines('cf_s'), '2026-12-05 04:00:00'), 'voucher_outside_window', 'Saturday 04:00 starts Saturday''s business day: still closed');
select is(pg_temp.priced('night', pg_temp.lines('cf_s'), '2026-12-04 03:59:59'), '5000/20000',
  'Friday 03:59:59 is Friday on the wall clock, though its business date is Thursday');

-- 6. Dates, state and scope -------------------------------------------------------------------------------------------------

select is(pg_temp.priced('ending', pg_temp.lines('cf_s'), '2026-12-01 23:59:59'), '5000/20000', 'the last valid day until 23:59:59');
select is(pg_temp.priced('ending', pg_temp.lines('cf_s'), '2026-12-02 00:00:00'), 'voucher_expired', 'expired at the next midnight');
select is((select (expires_at at time zone 'Asia/Ho_Chi_Minh')::text from public.offer_vouchers where id = pg_temp.v('pct20')), '2026-12-31 00:00:00',
  'a voucher of 30 days issued on 30 November ends when 30 December does');
select is(pg_temp.priced('later', pg_temp.lines('cf_s')), 'voucher_unavailable', 'an offer before its first day is unavailable');
select is(pg_temp.priced('later', pg_temp.lines('cf_s'), '2026-12-10 04:00:00'), '5000/20000', 'it applies from its first business day');
select is(pg_temp.priced('off', pg_temp.lines('cf_s')), 'voucher_unavailable', 'an offer switched off is unavailable');
select is(pg_temp.priced('retired', pg_temp.lines('cf_s')), 'voucher_expired', 'a retired offer reads expired');
select is(pg_temp.priced('a2_only', pg_temp.lines('cf_s')), 'voucher_store', 'an offer of another store');
select is(pg_temp.priced('a2_only', pg_temp.lines('cf_s'), '2026-11-30 12:00:00', 'vp-2'), '5000/20000', 'it applies at its store');

-- 7. Whose voucher: one answer for unknown, another customer's and another tenant's ----------------------------------------

select is((select pg_temp.check(cust2_u, 'vp-1', pg_temp.v('pct20'), pg_temp.lines('cf_s'), '2026-11-30 12:00') ->> 'voucher' from fx), 'voucher_unknown',
  'another customer''s voucher is unknown');
select is((select pg_temp.check(cust1_u, 'vp-1', gen_random_uuid(), pg_temp.lines('cf_s'), '2026-11-30 12:00') ->> 'voucher' from fx), 'voucher_unknown',
  'an id of no voucher is unknown');
select is((select pg_temp.check(custb_u, 'vp-9', pg_temp.v('pct20'), jsonb_build_array(jsonb_build_object('size', pg_temp.id('b_1'), 'qty', 1)), '2026-11-30 12:00') ->> 'voucher'
  from fx), 'voucher_unknown', 'another tenant''s customer cannot use it either');
select is((select (pg_temp.check(cust2_u, 'vp-1', pg_temp.v('pct20'), pg_temp.lines('cf_s'), '2026-11-30 12:00') - 'ordering' - 'menu_version')
  from fx), (select pg_temp.check(cust1_u, 'vp-1', gen_random_uuid(), pg_temp.lines('cf_s'), '2026-11-30 12:00') - 'ordering' - 'menu_version' from fx),
  'another customer''s voucher answers exactly as an unknown id');

-- 8. The request's shape and tampering --------------------------------------------------------------------------------------

select is((select pg_temp.place(cust1_u, pg_temp.req(null, pg_temp.lines('cf_s'), 25000, '{"voucher": "free"}'), '2026-11-30 12:00') from fx), '{"error": "22023"}'::jsonb,
  'a voucher that is not an id is 22023');
select is((select pg_temp.place(cust1_u, pg_temp.req(pg_temp.v('pct20'), pg_temp.lines('cf_s'), 20000, '{"use_reward": true}'), '2026-11-30 12:00') from fx),
  '{"error": "22023"}'::jsonb, 'the stamp reward and a voucher together are 22023');
select is((select pg_temp.place(cust1_u, pg_temp.req(pg_temp.v('pct20'), pg_temp.lines('cf_s'), 0, '{"discount_amount": 25000}'), '2026-11-30 12:00') from fx),
  '{"error": "22023"}'::jsonb, 'a discount sent by the client is 22023');
select is((select pg_temp.place(cust1_u, pg_temp.req(pg_temp.v('pct20'), pg_temp.lines('cf_s'), 0, '{"discount": 25000}'), '2026-11-30 12:00') from fx),
  '{"error": "22023"}'::jsonb, 'any other discount key is 22023');
select is((select r ->> 'refusal' || ':' || (r ->> 'total') || ':' || (r ->> 'discount_amount')
  from (select pg_temp.place(cust1_u, pg_temp.req(pg_temp.v('pct20'), pg_temp.lines('cf_s'), 25000), '2026-11-30 12:00') as r from fx) x),
  'price_changed:20000:5000', 'a total ignoring the discount is price_changed with the server''s total and discount');
select is((select status from public.offer_vouchers where id = pg_temp.v('pct20')), 'available', 'a refused placement holds nothing');
select is((select pg_temp.place(cust1_u, pg_temp.req(pg_temp.v('amt10'), pg_temp.lines('water_1'), 14999), '2026-11-30 12:00') ->> 'refusal' from fx), 'voucher_min_bill',
  'placement checks the minimum again');
select is((select pg_temp.place(cust1_u, pg_temp.req(pg_temp.v('morning'), pg_temp.lines('cf_s'), 20000), '2026-11-30 10:00:00') ->> 'refusal' from fx),
  'voucher_outside_window', 'placement checks the window again on the server''s clock (a total from 09:59 is not enough)');
select is((select count(*)::integer from public.orders o join fx on o.tenant_id = fx.tenant_a), 0, 'none of the refused placements wrote an order');

-- 9. Placement --------------------------------------------------------------------------------------------------------------

create temp table placed (name text primary key, a jsonb);
insert into placed select 'pct20', pg_temp.place(cust1_u, pg_temp.req(pg_temp.v('pct20'), pg_temp.lines('cf_l+pearl', 'cake_1'), 52000), '2026-11-30 12:00') from fx;
select is((select array[a ->> 'state', a -> 'order' ->> 'subtotal', a -> 'order' ->> 'discount_amount', a -> 'order' ->> 'total'] from placed where name = 'pct20'),
  array['placed', '65000', '13000', '52000'], 'an order placed with a voucher: subtotal, discount and the discounted total');
select is((select a -> 'order' -> 'offer' from placed where name = 'pct20'), '{"kind": "voucher", "name": "Giảm 20%", "amount": 13000}'::jsonb,
  'the order names its offer and the discount');
select is((select array[o.voucher_id::text, o.discount_name] from public.orders o where o.id = (select (a -> 'order' ->> 'id')::uuid from placed where name = 'pct20')),
  array[pg_temp.v('pct20')::text, 'Giảm 20%'], 'the order keeps the voucher and the offer''s name');
select is((select array[status, order_id::text] from public.offer_vouchers where id = pg_temp.v('pct20')),
  array['held', (select a -> 'order' ->> 'id' from placed where name = 'pct20')], 'the voucher is held by the order');
insert into placed select 'free', pg_temp.place(cust2_u, pg_temp.req(null, pg_temp.lines('cf_s'), 25000), '2026-11-30 12:00') from fx;
select is((select a -> 'order' -> 'offer' from placed where name = 'free'), 'null'::jsonb, 'an order without a voucher has no offer');
insert into placed select 'gift', pg_temp.place(cust1_u, pg_temp.req(pg_temp.v('gift_cake'), pg_temp.lines('cake_1'), 0), '2026-11-30 12:01') from fx;
select is((select array[a -> 'order' ->> 'status', a -> 'order' ->> 'payment_status', a -> 'order' ->> 'total', a -> 'order' ->> 'display_no'] from placed where name = 'gift'),
  array['accepted', 'paid', '0', '#003'], 'an order a voucher makes free is accepted and paid at once, with its number');
select is((select e.reason_code from public.order_events e where e.order_id = (select (a -> 'order' ->> 'id')::uuid from placed where name = 'gift') and e.kind = 'payment'),
  'voucher', 'its payment event names the voucher');
select is((select count(*)::integer from public.order_payments p where p.order_id = (select (a -> 'order' ->> 'id')::uuid from placed where name = 'gift')), 0,
  'and no payment record');
select is((select pg_temp.place(cust1_u, pg_temp.req(pg_temp.v('gift_cake2'), pg_temp.lines('cf_s'), 25000), '2026-11-30 12:02') ->> 'refusal' from fx),
  'voucher_not_applicable', 'placement refuses a voucher that applies to nothing in the basket');
select is((select pg_temp.place(cust1_u, pg_temp.req(pg_temp.v('pct20'), pg_temp.lines('cf_s'), 20000), '2026-11-30 12:03') ->> 'refusal' from fx),
  'voucher_held', 'a voucher held by an open order cannot be used again');
select is((select o.subtotal - o.discount_amount = o.total from public.orders o where o.id = (select (a -> 'order' ->> 'id')::uuid from placed where name = 'pct20')),
  true, 'the total is the subtotal less the discount');

select * from finish();
rollback;
