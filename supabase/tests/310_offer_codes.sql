-- C13 "Ưu đãi của tôi": native offers in the catalogue, promo codes and their claims, the guessing lock and the reader
-- (migration native_offers, ADR-074; GA-067 to GA-069; the design's F32 tests).
-- Techniques: equivalence partitioning of the code's normalisation (case, spaces and hyphens, Vietnamese marks, other
-- characters, 3/4/32/33 characters) and of the claim's outcomes (valid, unknown, expired, not yet, ended, used up,
-- switched off, another brand's, another tenant's: the invalid ones answer exactly alike, F32-S enumeration);
-- boundary values of a code's window (starts_at -1 s / at, ends_at -1 s / at), of the total limit (the last place) and of
-- the per-login and per-offer limits; state transitions of the guessing lock (9 misses, the 10th locks for 15 minutes,
-- a valid code refused while locked, open again at +15 min; pgtap:170's policy row); use cases of the reader (C13's
-- order: usable, unavailable, used, expired; the window in words' data; open now at a store); error guessing of a
-- double tap (the second claim answers the same voucher); a decision table of the catalogue's guards for a native offer
-- (its brand's items and stores, a gift without items, the window's shape, the legal cap, the percent cap, no POS
-- rail, a manager's edit back to draft); security: the code never stored as text (keyed hash, distinct per brand),
-- object-level authorisation (another customer's or tenant's vouchers, codes and offers), no API role on the internal
-- functions, the tables' row-level security.
begin;
select plan(83);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000031001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000031002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000031001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000031002'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000031001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000031002'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000031003'::uuid as store_c1,
  'ffffffff-ffff-4fff-8fff-000000031009'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031001'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031003'::uuid as brand_c,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031002'::uuid as brand_b,
  '99999999-9999-4999-8999-000000031001'::uuid as app_a,
  '99999999-9999-4999-8999-000000031003'::uuid as app_c,
  '99999999-9999-4999-8999-000000031002'::uuid as app_b,
  'eeeeeeee-eeee-4eee-8eee-000000031001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000031002'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000031003'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000031011'::uuid as cust1_u,
  'eeeeeeee-eeee-4eee-8eee-000000031012'::uuid as cust2_u,
  'eeeeeeee-eeee-4eee-8eee-000000031013'::uuid as cust3_u,
  'eeeeeeee-eeee-4eee-8eee-000000031014'::uuid as cust4_u,
  'eeeeeeee-eeee-4eee-8eee-000000031015'::uuid as cust5_u,
  'eeeeeeee-eeee-4eee-8eee-000000031016'::uuid as cust6_u,
  'eeeeeeee-eeee-4eee-8eee-000000031017'::uuid as cust7_u,
  'eeeeeeee-eeee-4eee-8eee-000000031018'::uuid as custc_u,
  'eeeeeeee-eeee-4eee-8eee-000000031019'::uuid as custb_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031051'), ('cat_c', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031052'),
  ('coffee', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031001'), ('cake', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031002'), ('tea_c', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031003'),
  ('coffee_m', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031011'), ('cake_1', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031012'), ('tea_c1', 'bbbbbbbb-bbbb-4bbb-8bbb-000000031013'),
  ('welcome', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031101'), ('morning', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031102'), ('off10', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031103'),
  ('old', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031104'), ('paused', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031105'), ('short', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031106'),
  ('offer_c', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031107'), ('offer_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031108');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'offers-310-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from fx cross join lateral (values
  (fx.owner_u, null::uuid), (fx.manager_u, null), (fx.owner_b_u, null), (fx.cust1_u, fx.tenant_a), (fx.cust2_u, fx.tenant_a), (fx.cust3_u, fx.tenant_a),
  (fx.cust4_u, fx.tenant_a), (fx.cust5_u, fx.tenant_a), (fx.cust6_u, fx.tenant_a), (fx.cust7_u, fx.tenant_a), (fx.custc_u, fx.tenant_a), (fx.custb_u, fx.tenant_b)
) as u (id, tenant);
insert into public.tenants (id, slug, name)
select tenant_a, 'offers-310-a', 'Offers 310 A' from fx union all
select tenant_b, 'offers-310-b', 'Offers 310 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'offers-310-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'offers-310-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, business_day_start_minutes)
select s.id, s.tenant, s.account, s.ext, s.code, s.name, 240
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 'o310-a1', 'of-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 'o310-a2', 'of-2', 'Synthetic store A2'),
  (fx.store_c1, fx.tenant_a, fx.account_a, 'o310-c1', 'of-3', 'Synthetic store C1'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 'o310-b1', 'of-9', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, manager_u, 'manager'::public.tenant_role, null::uuid[] from fx union all
select tenant_b, owner_b_u, 'owner'::public.tenant_role, null::uuid[] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_c, tenant_a, 'brand-2', 'Synthetic brand C', array[store_c1] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-310-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_c, tenant_a, brand_c, 'synthetic-310-app-c', 'ZALO_APP_SECRET_BRAND_2', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-310-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-310-' || right(u::text, 2), u from fx, unnest(array[cust1_u, cust2_u, cust3_u, cust4_u, cust5_u, cust6_u, cust7_u]) u union all
select tenant_a, app_c, 'syn-zalo-310-c', custc_u from fx union all
select tenant_b, app_b, 'syn-zalo-310-b', custb_u from fx;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required)
select s, tenant_a, 'native', true, array['table', 'takeaway'], array['counter', 'vietqr'], false from fx, unnest(array[store_a1, store_a2, store_c1]) s;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx union all
select pg_temp.id('cat_c'), tenant_a, brand_c, 'Trà', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select pg_temp.id('coffee'), tenant_a, brand_a, pg_temp.id('cat'), 'Cà phê', true, array['table', 'takeaway'] from fx union all
select pg_temp.id('cake'), tenant_a, brand_a, pg_temp.id('cat'), 'Bánh', false, array['table', 'takeaway'] from fx union all
select pg_temp.id('tea_c'), tenant_a, brand_c, pg_temp.id('cat_c'), 'Trà C', true, array['table', 'takeaway'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id('coffee_m'), tenant_a, brand_a, pg_temp.id('coffee'), 'M', 30000, 10, true from fx union all
select pg_temp.id('cake_1'), tenant_a, brand_a, pg_temp.id('cake'), null, 25000, 10, true from fx union all
select pg_temp.id('tea_c1'), tenant_a, brand_c, pg_temp.id('tea_c'), null, 35000, 10, true from fx;

-- The native offers of brand A (approved by the database owner: no session), C and B.
insert into public.coupons (id, tenant_id, brand_id, reward_key, name, reward_kind, reward_percent, reward_amount, reward_max_amount,
  reward_menu_item_ids, min_bill_amount, valid_days, valid_from, valid_until, per_member_limit, window_days, window_from, window_to, status)
select c.id, c.tenant, c.brand, c.key, c.name, c.kind::public.coupon_reward_kind, c.pct, c.amt, c.cap, c.items, c.min_bill, c.days, c.from_d, c.until_d,
  c.per_member, c.wdays, c.wfrom, c.wto, c.status::public.coupon_status
from fx cross join lateral (values
  (pg_temp.id('welcome'), fx.tenant_a, fx.brand_a, 'welcome', 'Mừng tên mới', 'free_item', null::numeric, null::numeric, null::numeric,
    array[pg_temp.id('cake')], 0::numeric, 30, null::date, null::date, 1::smallint, null::smallint[], null::time, null::time, 'active'),
  (pg_temp.id('morning'), fx.tenant_a, fx.brand_a, 'morning', 'Cà phê sáng sớm', 'percent_off', 20, null, 15000, null, 0, 30, null, null, null,
    array[1, 2, 3, 4, 5]::smallint[], '07:00'::time, '10:00'::time, 'active'),
  (pg_temp.id('off10'), fx.tenant_a, fx.brand_a, 'off10', 'Giảm 10.000đ', 'amount_off', null, 10000, null, null, 30000, 30, null, null, null, null, null, null, 'active'),
  (pg_temp.id('old'), fx.tenant_a, fx.brand_a, 'old', 'Ưu đãi cũ', 'free_item', null, null, null, array[pg_temp.id('cake')], 0, 30, null, date '2026-11-01',
    null, null, null, null, 'active'),
  (pg_temp.id('paused'), fx.tenant_a, fx.brand_a, 'paused', 'Đang tắt', 'free_item', null, null, null, array[pg_temp.id('cake')], 0, 30, null, null, null,
    null, null, null, 'approved'),
  (pg_temp.id('short'), fx.tenant_a, fx.brand_a, 'short', 'Một ngày', 'free_item', null, null, null, array[pg_temp.id('cake')], 0, 1, null, null, null,
    null, null, null, 'active'),
  (pg_temp.id('offer_c'), fx.tenant_a, fx.brand_c, 'offer-c', 'Ưu đãi C', 'free_item', null, null, null, array[pg_temp.id('tea_c')], 0, 30, null, null, null,
    null, null, null, 'active'),
  (pg_temp.id('offer_b'), fx.tenant_b, fx.brand_b, 'offer-b', 'Ưu đãi B', 'amount_off', null, 5000, null, null, 20000, 30, null, null, null, null, null, null, 'active')
) as c (id, tenant, brand, key, name, kind, pct, amt, cap, items, min_bill, days, from_d, until_d, per_member, wdays, wfrom, wto, status);

create temp table codes (name text primary key, id uuid);
insert into codes
select 'chaoban', app.promo_code_create(pg_temp.id('welcome'), 'CHAOBAN', 'Mừng tên mới', null, null, 100, 1::smallint) union all
select 'welcome2', app.promo_code_create(pg_temp.id('welcome'), 'WELCOME2', 'Mừng tên mới 2', null, null, null, 1::smallint) union all
select 'sangsom', app.promo_code_create(pg_temp.id('morning'), 'SANG-SOM', 'Sáng sớm', null, null, null, 2::smallint) union all
select 'lastone', app.promo_code_create(pg_temp.id('off10'), 'LASTONE', 'Chỉ một', null, null, 1, 1::smallint) union all
select 'window', app.promo_code_create(pg_temp.id('off10'), 'KHUNGGIO', 'Có hạn', '2026-11-30 08:00+07', '2026-12-01 08:00+07', null, 1::smallint) union all
select 'oldcode', app.promo_code_create(pg_temp.id('old'), 'OLDCODE', 'Cũ', null, null, null, 1::smallint) union all
select 'pausedcode', app.promo_code_create(pg_temp.id('paused'), 'PAUSED1', 'Tắt', null, null, null, 1::smallint) union all
select 'offcode', app.promo_code_create(pg_temp.id('off10'), 'OFFCODE', 'Mã tắt', null, null, null, 1::smallint) union all
select 'shortcode', app.promo_code_create(pg_temp.id('short'), 'MOTNGAY', 'Một ngày', null, null, null, 1::smallint) union all
select 'code_c', app.promo_code_create(pg_temp.id('offer_c'), 'CHAOBAN', 'Brand C', null, null, null, 1::smallint) union all
select 'code_c_only', app.promo_code_create(pg_temp.id('offer_c'), 'CHICOC', 'Brand C only', null, null, null, 1::smallint) union all
select 'code_b', app.promo_code_create(pg_temp.id('offer_b'), 'BCODE1', 'Brand B', null, null, null, 1::smallint);
update public.promo_codes set active = false where id = (select id from codes where name = 'offcode');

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
create function pg_temp.claim(p_user uuid, p_code text, p_at text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_claim_code(%L, %L::timestamptz)', p_code, pg_temp.at(p_at)));
$$;
create function pg_temp.offers(p_user uuid, p_store text, p_at text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_offers(%L, %L::timestamptz)', p_store, pg_temp.at(p_at)));
$$;
create function pg_temp.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;

-- 1. Normalisation (equivalence classes and boundaries) ------------------------------------------------------------------

select is(app.promo_code_normalize(' chao-ban '), 'CHAOBAN', 'a code is read without its case, spaces and hyphens');
select is(app.promo_code_normalize('chào bạn'), null, 'a code with Vietnamese marks is refused');
select is(app.promo_code_normalize('CHAO_BAN'), null, 'a code with another character is refused');
select is(array[app.promo_code_normalize('ABC'), app.promo_code_normalize('ABCD')], array[null, 'ABCD'], 'a code holds 4 characters at least (3 refused, 4 taken)');
select is(array[app.promo_code_normalize(repeat('A', 32)), app.promo_code_normalize(repeat('A', 33))], array[repeat('A', 32), null],
  'a code holds 32 characters at most (32 taken, 33 refused)');

-- 2. Storage: a keyed hash, never the text --------------------------------------------------------------------------------

select is((select count(*)::integer from public.promo_codes p cross join fx where p.tenant_id = fx.tenant_a
  and (p.code_hash ~* 'CHAOBAN' or p.code_hash = encode(extensions.digest('CHAOBAN', 'sha256'), 'hex'))), 0,
  'no row holds a code or its plain SHA-256: only the HMAC under the tenant''s key');
select isnt((select code_hash from public.promo_codes where id = (select id from codes where name = 'chaoban')),
  (select code_hash from public.promo_codes where id = (select id from codes where name = 'code_c')),
  'the same code in two brands is two different hashes');
select is(pg_temp.err(format('select app.promo_code_create(%L, %L, %L)', (select id from ids where name = 'welcome'), 'chao ban', 'Again')), '23505',
  'a brand cannot have the same code twice (whatever its spelling)');
select is(pg_temp.err(format('select app.promo_code_create(%L, %L, %L)', (select id from ids where name = 'welcome'), 'ab', 'Short')), '22023',
  'a malformed code is refused');

-- 3. Claims -----------------------------------------------------------------------------------------------------------------

create temp table answers (name text primary key, a jsonb);
insert into answers select 'c1', pg_temp.claim(cust1_u, ' chao ban ', '2026-11-30 09:00:00') from fx;
select is((select a ->> 'state' from answers where name = 'c1'), 'claimed', 'a valid code typed in lower case with spaces is claimed');
select is((select array[a -> 'voucher' ->> 'kind', a -> 'voucher' ->> 'name', a -> 'voucher' -> 'items' ->> 0, a -> 'voucher' ->> 'state', a -> 'voucher' ->> 'last_day']
  from answers where name = 'c1'), array['free_item', 'Mừng tên mới', 'Bánh', 'usable', '2026-12-30'],
  'the voucher names the offer, its item, usable, valid through the 30th day after the issue day');
insert into answers select 'c1again', pg_temp.claim(cust1_u, 'CHAOBAN', '2026-11-30 09:00:05') from fx;
select is((select array[a ->> 'state', a ->> 'replayed', a -> 'voucher' ->> 'id'] from answers where name = 'c1again'),
  array['claimed', 'true', (select a -> 'voucher' ->> 'id' from answers where name = 'c1')],
  'a second tap answers the voucher the first gave (no second voucher)');
select is((select array[count(*)::integer, (select claimed from public.promo_codes where id = (select id from codes where name = 'chaoban'))]
  from public.offer_vouchers v where v.customer_login_id = (select l.id from app.customer_logins l join fx on l.user_id = fx.cust1_u)), array[1, 1],
  'one voucher issued and one claim counted');
select is((select a ->> 'refusal' from (select pg_temp.claim(cust1_u, 'WELCOME2', '2026-11-30 09:01') as a from fx) x), 'used',
  'another code of an offer limited to one per customer answers used');

-- the last place of a code limited to one claim in all
select is((select pg_temp.claim(cust1_u, 'LASTONE', '2026-11-30 09:02') ->> 'state' from fx), 'claimed', 'the last place of a code is claimed');
insert into answers select 'last2', pg_temp.claim(cust2_u, 'LASTONE', '2026-11-30 09:03') from fx;
insert into answers select 'unknown', pg_temp.claim(cust2_u, 'NOPE1234', '2026-11-30 09:03') from fx;
select is((select a from answers where name = 'last2'), (select a from answers where name = 'unknown'), 'a used-up code answers as an unknown one');
select is((select a ->> 'refusal' from answers where name = 'unknown'), 'invalid', 'an unknown code is invalid');

-- every invalid class answers exactly as an unknown code
select is(pg_temp.claim(cust3_u, 'OLDCODE', '2026-11-30 09:04'), (select a from answers where name = 'unknown'), 'a code of an ended offer answers as an unknown one') from fx;
select is(pg_temp.claim(cust3_u, 'PAUSED1', '2026-11-30 09:04'), (select a from answers where name = 'unknown'), 'a code of an offer switched off answers as an unknown one') from fx;
select is(pg_temp.claim(cust3_u, 'OFFCODE', '2026-11-30 09:04'), (select a from answers where name = 'unknown'), 'a code switched off answers as an unknown one') from fx;
select is(pg_temp.claim(cust3_u, 'CHICOC', '2026-11-30 09:04'), (select a from answers where name = 'unknown'), 'another brand''s code answers as an unknown one') from fx;
select is(pg_temp.claim(cust3_u, 'BCODE1', '2026-11-30 09:04'), (select a from answers where name = 'unknown'), 'another tenant''s code answers as an unknown one') from fx;
select is(pg_temp.claim(cust3_u, 'chào bạn', '2026-11-30 09:04'), (select a from answers where name = 'unknown'), 'a malformed code answers as an unknown one') from fx;
select is((select pg_temp.claim(custc_u, 'CHAOBAN', '2026-11-30 09:04') -> 'voucher' ->> 'name' from fx), 'Ưu đãi C',
  'the same text claimed in brand C gives brand C''s offer');

-- the code's window: from starts_at (inclusive) to ends_at (exclusive)
select is(pg_temp.claim(cust4_u, 'KHUNGGIO', '2026-11-30 07:59:59') ->> 'refusal', 'invalid', 'a code is not valid a second before its start')
from fx;
select is(pg_temp.claim(cust4_u, 'KHUNGGIO', '2026-11-30 08:00:00') ->> 'state', 'claimed', 'a code is valid from its start') from fx;
select is(pg_temp.claim(cust5_u, 'KHUNGGIO', '2026-12-01 07:59:59') ->> 'state', 'claimed', 'a code is valid a second before its end') from fx;
select is(pg_temp.claim(cust6_u, 'KHUNGGIO', '2026-12-01 08:00:00') ->> 'refusal', 'invalid', 'a code is not valid at its end') from fx;

-- a login's limit of two claims of one code
select is((select array[pg_temp.claim(cust3_u, 'SANGSOM', '2026-11-30 10:00') ->> 'replayed', pg_temp.claim(cust3_u, 'SANGSOM', '2026-11-30 10:01') ->> 'replayed',
  pg_temp.claim(cust3_u, 'SANGSOM', '2026-11-30 10:02') ->> 'replayed'] from fx), array['false', 'false', 'true'],
  'a code allowed twice per login gives two vouchers, then answers the live one');
-- a voucher of one day, expired, is not a live one: the code answers used
select is(pg_temp.claim(cust4_u, 'MOTNGAY', '2026-11-30 10:00') -> 'voucher' ->> 'last_day', '2026-12-01', 'a one-day offer is valid through the day after the issue day')
from fx;
select is(pg_temp.claim(cust4_u, 'MOTNGAY', '2026-12-02 00:00:00') ->> 'refusal', 'used', 'once its voucher ended, the code answers used') from fx;

-- 4. The guessing lock ---------------------------------------------------------------------------------------------------

select is((select array_agg(pg_temp.claim(cust7_u, 'MISS000' || n, '2026-11-30 11:00:0' || n) ->> 'refusal' order by n) from fx, generate_series(1, 9) n),
  array_fill('invalid'::text, array[9]), 'nine misses are each invalid');
select is((select pg_temp.claim(cust7_u, 'MISS0010', '2026-11-30 11:00:10') - 'retry_at' from fx),
  '{"state": "refused", "refusal": "locked", "replayed": false, "voucher": null, "minutes": 15}'::jsonb,
  'the tenth miss locks the login for 15 minutes');
select is((select pg_temp.claim(cust7_u, 'CHAOBAN', '2026-11-30 11:05') ->> 'refusal' from fx), 'locked', 'a valid code is refused while locked');
select is((select pg_temp.claim(cust7_u, 'CHAOBAN', '2026-11-30 11:05') ->> 'minutes' from fx), '11', 'the lock says the whole minutes left');
select is((select pg_temp.claim(cust7_u, 'CHAOBAN', '2026-11-30 11:15:10') ->> 'state' from fx), 'claimed', 'the code is claimed once the 15 minutes passed');
select is((select count(*)::integer from public.alert_events e cross join fx where e.tenant_id = fx.tenant_a and e.rule_key = 'code_guessing_lockout') >= 1, true,
  'the lock raised the code_guessing_lockout alert for the owner');
select is((select pg_temp.claim(cust2_u, 'CHAOBAN', '2026-11-30 11:00:20') ->> 'state' from fx), 'claimed', 'another login is not locked by the first one''s misses');

-- 5. The reader -----------------------------------------------------------------------------------------------------------

insert into answers select 'list3', pg_temp.offers(cust3_u, 'of-1', '2026-11-30 07:00:00') from fx;
select is((select jsonb_array_length(a -> 'vouchers') from answers where name = 'list3'), 2, 'a customer reads their own vouchers only');
select is((select a -> 'vouchers' -> 0 -> 'window' from answers where name = 'list3'), '{"days": [1, 2, 3, 4, 5], "from": "07:00", "to": "10:00"}'::jsonb,
  'a window is read as its ISO days and its hours');
select is((select a -> 'vouchers' -> 0 ->> 'open_now' from answers where name = 'list3'), 'true', 'the window is open on Monday at 07:00:00 at the store');
select is((select pg_temp.offers(cust3_u, 'of-1', '2026-11-30 06:59:59') -> 'vouchers' -> 0 ->> 'open_now' from fx), 'false',
  'the window is closed on Monday at 06:59:59');
select is((select pg_temp.offers(cust3_u, null, '2026-11-30 07:00:00') -> 'vouchers' -> 0 ->> 'open_now' from fx), null, 'without a store nothing is said about now');
select is((select array[a -> 'vouchers' -> 0 ->> 'percent', a -> 'vouchers' -> 0 ->> 'max_amount', a -> 'vouchers' -> 0 ->> 'kind'] from answers where name = 'list3'),
  array['20.00', '15000', 'percent_off'], 'a percent offer reads its percent and its cap');
select is((select pg_temp.offers(cust4_u, 'of-1', '2026-12-02 09:00') -> 'vouchers' from fx) @> '[{"state": "expired"}]', true,
  'an ended voucher reads expired');
select is((select array(select v ->> 'state' from jsonb_array_elements(pg_temp.offers(cust4_u, 'of-1', '2026-12-02 09:00') -> 'vouchers') v) from fx),
  array['usable', 'expired'], 'usable vouchers come before the expired ones');
select is((select pg_temp.offers(cust3_u, 'of-3', '2026-11-30 09:00') from fx), '{"error": "22023"}'::jsonb, 'a store of another app is 22023');
select is((select pg_temp.offers(custb_u, null, '2026-11-30 09:00') -> 'vouchers' from fx), '[]'::jsonb, 'another tenant''s customer reads none of A''s vouchers');
select is((select a -> 'card' from answers where name = 'list3'), '{"enabled": true, "reward_name": "Ly miễn phí", "stamps_per_reward": 9, "stamps": 0}'::jsonb,
  'the stamp card''s defaults come with the offers');
-- an offer switched off after the claim reads unavailable
update public.coupons set status = 'approved' where id = pg_temp.id('morning');
select is((select pg_temp.offers(cust3_u, null, '2026-11-30 09:00') -> 'vouchers' -> 0 ->> 'state' from fx), 'unavailable', 'a voucher of an offer switched off reads unavailable');
update public.coupons set status = 'active' where id = pg_temp.id('morning');
select is((select array[pg_temp.call(null, 'select app.customer_offers(null, now())') ->> 'error', pg_temp.call(fx.owner_u, 'select app.customer_claim_code(''CHAOBAN'', now())') ->> 'error'] from fx),
  array['42501', '42501'], 'both need a customer session (an owner has none)');
select is((select pg_temp.call(cust1_u, format('select app.customer_claim_code(%L, now())', repeat('A', 65))) from fx), '{"error": "22023"}'::jsonb,
  'a code over 64 characters is 22023');

-- 6. The catalogue's guards for a native offer ----------------------------------------------------------------------------

select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_menu_item_ids)
  values (%L, %L, 'x1', 'X', 'free_item', array[%L]::uuid[])$$, (select tenant_a from fx), (select brand_a from fx), pg_temp.id('tea_c'))), '22023',
  'a native offer cannot give another brand''s item');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, store_ids)
  values (%L, %L, 'x2', 'X', 'amount_off', 5000, 20000, array[%L]::uuid[])$$, (select tenant_a from fx), (select brand_a from fx), (select store_c1 from fx))), '22023',
  'a native offer is valid only at stores of its brand');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind) values (%L, %L, 'x3', 'X', 'free_item')$$,
  (select tenant_a from fx), (select brand_a from fx))), '23514', 'a native gift names its items');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, window_days, window_from, window_to)
  values (%L, %L, 'x4', 'X', 'amount_off', 5000, 20000, array[1]::smallint[], '10:00', '10:00')$$, (select tenant_a from fx), (select brand_a from fx))), '23514',
  'a window ends after it starts');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, window_days, window_from, window_to)
  values (%L, %L, 'x5', 'X', 'amount_off', 5000, 20000, array[0, 1]::smallint[], '07:00', '10:00')$$, (select tenant_a from fx), (select brand_a from fx))), '23514',
  'a window''s days are ISO weekdays 1 to 7');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, window_days, window_from, window_to)
  values (%L, %L, 'x6', 'X', 'amount_off', 5000, 20000, array[1, 1]::smallint[], '07:00', '10:00')$$, (select tenant_a from fx), (select brand_a from fx))), '23514',
  'a window names each day once');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, window_days)
  values (%L, %L, 'x7', 'X', 'amount_off', 5000, 20000, array[1]::smallint[])$$, (select tenant_a from fx), (select brand_a from fx))), '23514',
  'a window has its days and both its hours');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_percent) values (%L, %L, 'x8', 'X', 'percent_off', 51)$$,
  (select tenant_a from fx), (select brand_a from fx))), '22023', 'a native percent above the legal cap of 50 %% is refused');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, reward_max_amount)
  values (%L, %L, 'x9', 'X', 'amount_off', 5000, 20000, 3000)$$, (select tenant_a from fx), (select brand_a from fx))), '23514', 'only a percent offer has a cap');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_percent, cost_stamps)
  values (%L, %L, 'x10', 'X', 'percent_off', 10, 9)$$, (select tenant_a from fx), (select brand_a from fx))), '23514', 'a native offer costs no stamps');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, reward_key, name, reward_kind, reward_percent) values (%L, 'x11', 'X', 'percent_off', 10)$$,
  (select tenant_a from fx))), '23514', 'a reward belongs to a programme or a brand');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount)
  values (%L, %L, 'x12', 'X', 'amount_off', 5000.5, 20000)$$, (select tenant_a from fx), (select brand_a from fx))), '23514', 'a native amount is whole đồng');
select is(pg_temp.err(format($$insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_percent, status)
  values (%L, %L, 'x13', 'X', 'percent_off', 10, 'active')$$, (select tenant_a from fx), (select brand_a from fx))), 'ok',
  'a native offer is active without a POS rail');
-- a manager's change of an active offer's window goes back to draft; the owner's does not
select pg_temp.claims(manager_u) from fx;
set local role authenticated;
update public.coupons set window_to = '11:00' where id = pg_temp.id('morning');
reset role;
select is((select status::text from public.coupons where id = pg_temp.id('morning')), 'draft', 'a manager''s change of the window sends the offer back to draft');
select pg_temp.claims(owner_u) from fx;
set local role authenticated;
update public.coupons set status = 'active' where id = pg_temp.id('morning');
reset role;
select is((select array[status::text, (approved_by = (select owner_u from fx))::text] from public.coupons where id = pg_temp.id('morning')), array['active', 'true'],
  'the owner switches it on again and is recorded as approving it');
select set_config('request.jwt.claims', '', true);

-- 7. Security -------------------------------------------------------------------------------------------------------------

select is((select array_agg(f order by f) from (
  select p.oid::regprocedure::text as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'app'
    and p.proname in ('promo_code_normalize', 'promo_code_hash', 'promo_code_create', 'coupon_window_open', 'offer_voucher_expiry', 'offer_voucher_issue',
      'offer_voucher_state', 'offer_voucher_json', 'claim_refused', 'customer_claim_code', 'customer_offers', 'order_voucher_discount', 'order_voucher_terms',
      'vouchers_on_cancel', 'vouchers_on_completion')
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
      or has_function_privilege('service_role', p.oid, 'execute'))) x), null,
  'no API role may run the internal offer functions');
select is((select array[has_function_privilege('authenticated', 'public.customer_offers(text)', 'execute'), has_function_privilege('anon', 'public.customer_offers(text)', 'execute'),
  has_function_privilege('authenticated', 'public.customer_claim_code(text)', 'execute'), has_function_privilege('anon', 'public.customer_claim_code(text)', 'execute')]),
  array[true, false, true, false], 'the two customer functions are for a session, not for anon');

create function pg_temp.count_as(p_user uuid, p_table text) returns text language plpgsql as $$
declare
  v integer;
begin
  perform pg_temp.claims(p_user);
  set local role authenticated;
  begin
    execute format('select count(*) from public.%I t where t.tenant_id in (select tenant_a from fx union all select tenant_b from fx)', p_table) into v;
  exception when others then
    reset role;
    perform set_config('request.jwt.claims', '', true);
    return sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v::text;
end;
$$;
select is((select array[pg_temp.count_as(cust1_u, 'promo_codes'), pg_temp.count_as(cust1_u, 'offer_vouchers'), pg_temp.count_as(cust1_u, 'coupons')] from fx),
  array['0', '0', '0'], 'a customer reads no code, no voucher and no native offer directly');
select is((select array[pg_temp.count_as(owner_u, 'promo_codes'), pg_temp.count_as(owner_u, 'offer_vouchers')] from fx),
  array[(select count(*)::text from public.promo_codes p join fx on p.tenant_id = fx.tenant_a), (select count(*)::text from public.offer_vouchers v join fx on v.tenant_id = fx.tenant_a)],
  'an owner reads the codes and vouchers of their tenant');
select is((select array[pg_temp.count_as(owner_b_u, 'promo_codes'), pg_temp.count_as(owner_b_u, 'offer_vouchers')] from fx), array['1', '0'],
  'another tenant''s owner reads only their own');
select is((select array(select v ->> 'name' from jsonb_array_elements(pg_temp.offers(custc_u, null, '2026-11-30 12:00') -> 'vouchers') v) from fx),
  array['Ưu đãi C'], 'a customer of brand C reads only brand C''s voucher, none of brand A''s');
create function pg_temp.write_as(p_user uuid, p_sql text) returns text language plpgsql as $$
begin
  perform pg_temp.claims(p_user);
  set local role authenticated;
  begin
    execute p_sql;
  exception when others then
    reset role;
    perform set_config('request.jwt.claims', '', true);
    return sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return 'ok';
end;
$$;
select is((select pg_temp.write_as(owner_u, format($$update public.promo_codes set claimed = 0 where tenant_id = %L$$, tenant_a)) from fx), '42501',
  'nobody writes a code directly, an owner included');
select is((select pg_temp.write_as(cust1_u, format($$update public.offer_vouchers set status = 'available' where tenant_id = %L$$, tenant_a)) from fx), '42501',
  'a customer cannot write a voucher');
select is((select pg_temp.write_as(owner_u, format($$insert into public.offer_vouchers (tenant_id, brand_id, coupon_id, customer_login_id, source, issued_at, expires_at)
  select %L, %L, %L, l.id, 'campaign', now(), now() + interval '1 day' from app.customer_logins l where l.user_id = %L$$, tenant_a, brand_a, pg_temp.id('off10'), cust2_u)) from fx),
  '42501', 'an owner cannot issue a voucher by hand');
select is((select count(*)::integer from public.offer_vouchers v join app.customer_logins l on l.id = v.customer_login_id join fx on l.user_id = fx.custb_u), 0,
  'tenant B''s customer holds no voucher of A');
select is((select relrowsecurity from pg_class where oid = 'public.promo_codes'::regclass) and (select relrowsecurity from pg_class where oid = 'public.offer_vouchers'::regclass),
  true, 'both tables have row-level security');
select is((select array[has_table_privilege('anon', 'public.promo_codes', 'select'), has_table_privilege('anon', 'public.offer_vouchers', 'select')]),
  array[false, false], 'anon reads neither table');
select is((select count(*)::integer from public.offer_vouchers v join app.customer_logins l on l.id = v.customer_login_id join fx on l.user_id = fx.cust1_u), 2,
  'customer 1 holds the welcome and the last-place vouchers');
select is((select count(*)::integer from public.promo_codes p cross join fx where p.tenant_id = fx.tenant_a and p.claimed > 0), 6,
  'six of A''s codes were claimed (welcome, last place, its window, morning, one day, and brand C''s welcome)');
select is((select pg_temp.claim(cust2_u, 'CHAOBAN', '2026-11-30 12:00') ->> 'replayed' from fx), 'true', 'customer 2''s later claim of the welcome code answers the voucher they hold');
select is((select count(*)::integer from public.promo_codes p where p.claimed > coalesce(p.total_limit, p.claimed)), 0, 'no code was claimed beyond its total limit');

select * from finish();
rollback;
