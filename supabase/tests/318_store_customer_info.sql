-- C08's store information (migration store_customer_info, ADR-076; GA-051 to GA-053, GA-056): the store's phone, Wi-Fi
-- and seller as owners and managers write them and customers receive them. Techniques: a decision table of who reads and
-- writes (owner with every store, owner and manager limited to A1, manager with every store, staff, viewer, another
-- tenant's owner, a customer, no session) at A1 and A2; equivalence partitions of the phone (a mobile with spaces, a
-- landline, +84, too short, letters, empty, over 30 characters); boundary values of the Wi-Fi name and password (0, 64,
-- 65 characters), the seller's name (120, 121), address (200, 201) and number (30, 31); a decision table of a missing,
-- null and empty field; the rate limit (the 30th save allowed, the 31st refused); and the security of customer_home:
-- the password only to the brand's own customers (another brand of the tenant, another tenant, staff and anon get none),
-- the keys added only when set (a store without them answers as before).
begin;
select plan(73);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000031801'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000031802'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000031801'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000031802'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000031801'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000031802'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000031803'::uuid as store_c1,
  'ffffffff-ffff-4fff-8fff-000000031804'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031801'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031803'::uuid as brand_c,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031802'::uuid as brand_b,
  '99999999-9999-4999-8999-000000031801'::uuid as app_a,
  '99999999-9999-4999-8999-000000031803'::uuid as app_c,
  '99999999-9999-4999-8999-000000031802'::uuid as app_b,
  'eeeeeeee-eeee-4eee-8eee-000000031801'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000031802'::uuid as owner_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000031803'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000031804'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000031805'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000031806'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000031807'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000031811'::uuid as cust_a_u,
  'eeeeeeee-eeee-4eee-8eee-000000031812'::uuid as cust_c_u,
  'eeeeeeee-eeee-4eee-8eee-000000031813'::uuid as cust_b_u,
  timestamptz '2026-11-29 10:00+07' as t0;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'info-318-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.owner_u, '{}'::jsonb), (fx.owner_a1_u, '{}'::jsonb), (fx.manager_u, '{}'::jsonb), (fx.manager_a1_u, '{}'::jsonb), (fx.staff_u, '{}'::jsonb),
  (fx.viewer_u, '{}'::jsonb), (fx.owner_b_u, '{}'::jsonb),
  (fx.cust_a_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)), (fx.cust_c_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)),
  (fx.cust_b_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_b))
) as u (id, meta);
insert into public.tenants (id, slug, name, country_code)
select tenant_a, 'info-318-a', 'Hộ kinh doanh mẫu 318', 'VN' from fx union all select tenant_b, 'info-318-b', 'Info 318 B', 'VN' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'info-318-a', 'Synthetic account A' from fx union all select account_b, tenant_b, 'mock', 'info-318-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, address)
select store_a1, tenant_a, account_a, 't318-a1', 'si-1', 'Synthetic store A1', '1 Đường Mẫu' from fx union all
select store_a2, tenant_a, account_a, 't318-a2', 'si-2', 'Synthetic store A2', null from fx union all
select store_c1, tenant_a, account_a, 't318-c1', 'si-3', 'Synthetic store C1', null from fx union all
select store_b1, tenant_b, account_b, 't318-b1', 'si-4', 'Synthetic store B1', null from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, owner_a1_u, 'owner', array[store_a1] from fx union all
select tenant_a, manager_u, 'manager', null from fx union all
select tenant_a, manager_a1_u, 'manager', array[store_a1] from fx union all
select tenant_a, staff_u, 'staff', array[store_a1] from fx union all
select tenant_a, viewer_u, 'viewer', null from fx union all
select tenant_b, owner_b_u, 'owner', null from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_c, tenant_a, 'brand-3', 'Synthetic brand C', array[store_c1] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-318-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_c, tenant_a, brand_c, 'synthetic-318-app-c', 'ZALO_APP_SECRET_BRAND_3', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-318-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select tenant_a, app_a, 'syn-zalo-318-a', cust_a_u, null::uuid from fx union all
select tenant_a, app_c, 'syn-zalo-318-c', cust_c_u, null from fx union all
select tenant_b, app_b, 'syn-zalo-318-b', cust_b_u, null from fx;
-- A1 takes bookings (ordering settings with the default kinds); A2 has no ordering settings
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled)
select store_a1, tenant_a, 'native', true from fx;

create function pg_temp.call(p_user uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce((select jsonb_build_object('kind', 'customer', 'tenant_id', l.tenant_id, 'customer_id', l.customer_id) from app.customer_logins l where l.user_id = p_user), '{}'::jsonb))::text, true);
  begin
    execute p_sql into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
create function pg_temp.save(p_user uuid, p_store uuid, p_info jsonb, p_at timestamptz default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_set_store_info(%L, %L::jsonb, %L)$q$, p_store, p_info, coalesce(p_at, (select t0 from fx))));
$$;
create function pg_temp.read(p_user uuid, p_store uuid) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_store_info(%L)$q$, p_store));
$$;
create function pg_temp.outcome(p_answer jsonb) returns text language sql immutable as $$
  select coalesce(p_answer ->> 'error', p_answer ->> 'state', 'null') || coalesce(':' || (p_answer ->> 'field'), '');
$$;
create function pg_temp.home(p_user uuid) returns jsonb language sql as $$
  select pg_temp.call(p_user, 'select app.customer_home()');
$$;
create function pg_temp.home_store(p_user uuid, p_code text) returns jsonb language sql as $$
  select s from jsonb_array_elements(pg_temp.home(p_user) -> 'stores') s where s ->> 'code' = p_code;
$$;
-- every save in its own minute, so the rate limit of one caller is not what a case tests
create temp table clock (n integer);
insert into clock values (0);
create function pg_temp.tick() returns timestamptz language sql as $$
  update clock set n = n + 1 returning (select t0 from fx) + make_interval(mins => n * 20);
$$;
create function pg_temp.field(p_info jsonb) returns text language sql as $$
  select pg_temp.outcome(pg_temp.save((select owner_u from fx), (select store_a1 from fx), p_info, pg_temp.tick()));
$$;

-- 1. Who reads and writes (decision table) ---------------------------------------------------------------------------
select is(
  (select string_agg(c.name || '=' || pg_temp.outcome(pg_temp.save(c.id, (select store_a1 from fx), '{"wifi_name": "Mau-318"}'::jsonb, pg_temp.tick())), ' ' order by c.name)
   from fx cross join lateral (values ('owner', fx.owner_u), ('owner_a1', fx.owner_a1_u), ('manager', fx.manager_u), ('manager_a1', fx.manager_a1_u),
     ('staff', fx.staff_u), ('viewer', fx.viewer_u), ('owner_b', fx.owner_b_u), ('customer', fx.cust_a_u), ('nobody', null::uuid)) as c (name, id)),
  'customer=42501 manager=saved manager_a1=saved nobody=42501 owner=saved owner_a1=saved owner_b=42501 staff=42501 viewer=42501',
  'decision table: at A1 owners and managers in scope save; staff, viewers, another tenant''s owner, a customer and no session get 42501');
select is(
  (select string_agg(c.name || '=' || pg_temp.outcome(pg_temp.save(c.id, (select store_a2 from fx), '{"contact_phone": ""}'::jsonb, pg_temp.tick())), ' ' order by c.name)
   from fx cross join lateral (values ('owner', fx.owner_u), ('owner_a1', fx.owner_a1_u), ('manager', fx.manager_u), ('manager_a1', fx.manager_a1_u),
     ('staff', fx.staff_u), ('owner_b', fx.owner_b_u)) as c (name, id)),
  'manager=saved manager_a1=42501 owner=saved owner_a1=42501 owner_b=42501 staff=42501',
  'decision table: at A2 only the owner and manager with every store save (IDOR: A1''s owner and manager are refused)');
select is(
  (select string_agg(c.name || '=' || coalesce(pg_temp.read(c.id, (select store_a1 from fx)) ->> 'error', 'ok'), ' ' order by c.name)
   from fx cross join lateral (values ('owner', fx.owner_u), ('owner_a1', fx.owner_a1_u), ('manager', fx.manager_u), ('manager_a1', fx.manager_a1_u),
     ('staff', fx.staff_u), ('viewer', fx.viewer_u), ('owner_b', fx.owner_b_u), ('customer', fx.cust_a_u), ('nobody', null::uuid)) as c (name, id)),
  'customer=42501 manager=ok manager_a1=ok nobody=42501 owner=ok owner_a1=ok owner_b=42501 staff=42501 viewer=42501',
  'decision table: the Wi-Fi password and the rest are read at A1 by owners and managers in scope only');
select is(
  (select string_agg(c.name || '=' || coalesce(pg_temp.read(c.id, (select store_a2 from fx)) ->> 'error', 'ok'), ' ' order by c.name)
   from fx cross join lateral (values ('owner_a1', fx.owner_a1_u), ('manager_a1', fx.manager_a1_u), ('manager', fx.manager_u)) as c (name, id)),
  'manager=ok manager_a1=42501 owner_a1=42501',
  'IDOR: a manager of A1 cannot read A2''s password');
select is(pg_temp.read((select owner_u from fx), '00000000-0000-4000-8000-000000031899') ->> 'error', '42501', 'an unknown store answers 42501 like a foreign one');
select is(pg_temp.read((select owner_b_u from fx), (select store_a1 from fx)) ->> 'error', '42501', 'IDOR: another tenant''s owner cannot read A1');
select is(
  (select r -> 'store' ->> 'code' || '|' || (r ->> 'entity_name') || '|' || (r -> 'store' ->> 'address') from (select pg_temp.read((select manager_a1_u from fx), (select store_a1 from fx)) r) x),
  'si-1|Hộ kinh doanh mẫu 318|1 Đường Mẫu',
  'the reader names the store and the tenant the app falls back to');

-- 2. The phone (equivalence partitions) ----------------------------------------------------------------------------
select is(pg_temp.field('{"contact_phone": "0900 031 801"}'), 'saved', 'a mobile with spaces is accepted');
select is((select contact_phone from public.store_customer_info where store_id = (select store_a1 from fx)), ('+84' || '900031801'), 'and kept as E.164');
select is(pg_temp.field('{"contact_phone": "028 3800 0318"}'), 'saved', 'a landline of 11 digits is accepted');
select is((select contact_phone from public.store_customer_info where store_id = (select store_a1 from fx)), ('+84' || '2838000318'), 'and kept as E.164');
select is(pg_temp.field('{"contact_phone": "+84 900 031 802"}'), 'saved', 'an international form is accepted');
select is(pg_temp.field('{"contact_phone": "12345"}'), 'refused:contact_phone', 'too short is refused with the field');
select is(pg_temp.field('{"contact_phone": "không có"}'), 'refused:contact_phone', 'letters are refused');
select is(pg_temp.field(jsonb_build_object('contact_phone', repeat('0', 31))), 'refused:contact_phone', 'over 30 characters is refused');
select is((select contact_phone from public.store_customer_info where store_id = (select store_a1 from fx)), ('+84' || '900031802'), 'a refused save changes nothing');
select is(pg_temp.field('{"contact_phone": ""}'), 'saved', 'an empty phone clears it');
select is((select contact_phone from public.store_customer_info where store_id = (select store_a1 from fx)), null, 'the phone is gone');

-- 3. The Wi-Fi (boundary values) -----------------------------------------------------------------------------------
select is(pg_temp.field(jsonb_build_object('wifi_name', repeat('w', 64), 'wifi_password', repeat('p', 64))), 'saved', 'boundary: a name and a password of 64 characters');
select is(pg_temp.field(jsonb_build_object('wifi_name', repeat('w', 65))), 'refused:wifi_name', 'boundary: a name of 65 characters is refused');
select is(pg_temp.field(jsonb_build_object('wifi_password', repeat('p', 65))), 'refused:wifi_password', 'boundary: a password of 65 characters is refused');
select is(pg_temp.field(jsonb_build_object('wifi_password', 'mat' || chr(9) || 'khau')), 'refused:wifi_password', 'a control character in the password is refused');
select is(pg_temp.field(jsonb_build_object('wifi_name', 'Mau' || chr(10) || 'WiFi')), 'refused:wifi_name', 'a line break in the name is refused');
select is(pg_temp.field('{"wifi_name": " Mau-318 ", "wifi_password": " mat khau "}'), 'saved', 'the name is trimmed, the password kept as typed');
select is((select wifi_name || '|' || wifi_password || '|' from public.store_customer_info where store_id = (select store_a1 from fx)), 'Mau-318| mat khau |',
  'spaces around the password are kept');
select is(pg_temp.field('{"wifi_name": ""}'), 'refused:wifi_name', 'a password without a name is refused');
select is(pg_temp.field('{"wifi_name": "", "wifi_password": ""}'), 'saved', 'boundary: 0 characters clears both');
select is((select coalesce(wifi_name, '-') || '|' || coalesce(wifi_password, '-') from public.store_customer_info where store_id = (select store_a1 from fx)), '-|-', 'the Wi-Fi is gone');
select is(pg_temp.field('{"wifi_name": "Mau-318", "wifi_password": null}'), 'saved', 'an open network: a name without a password');

-- 4. The seller (boundary values) ----------------------------------------------------------------------------------
select is(pg_temp.field(jsonb_build_object('seller_name', repeat('n', 120))), 'saved', 'boundary: a seller name of 120 characters');
select is(pg_temp.field(jsonb_build_object('seller_name', repeat('n', 121))), 'refused:seller_name', 'boundary: 121 characters is refused');
select is(pg_temp.field(jsonb_build_object('seller_address', repeat('a', 200))), 'saved', 'boundary: an address of 200 characters');
select is(pg_temp.field(jsonb_build_object('seller_address', repeat('a', 201))), 'refused:seller_address', 'boundary: 201 characters is refused');
select is(pg_temp.field(jsonb_build_object('seller_address', 'Dòng 1' || chr(10) || 'Dòng 2')), 'refused:seller_address', 'an address on two lines is refused');
select is(pg_temp.field('{"seller_registration_no": "0312345678-001"}'), 'saved', 'a tax number of a branch is accepted');
select is(pg_temp.field(jsonb_build_object('seller_registration_no', '1' || repeat('2', 29))), 'saved', 'boundary: a number of 30 characters');
select is(pg_temp.field(jsonb_build_object('seller_registration_no', '1' || repeat('2', 30))), 'refused:seller_registration_no', 'boundary: 31 characters is refused');
select is(pg_temp.field('{"seller_registration_no": "ABC"}'), 'refused:seller_registration_no', 'a number without a digit is refused');
select is(pg_temp.field('{"seller_registration_no": "<b>12</b>"}'), 'refused:seller_registration_no', 'markup is refused');

-- 5. Missing, null and empty (decision table) and the shape --------------------------------------------------------
select is(pg_temp.field('{"contact_phone": "0900031803", "seller_name": "Tên mẫu"}'), 'saved', 'a save of two fields');
select is(pg_temp.field('{"seller_address": "2 Đường Mẫu"}'), 'saved', 'a save of a third field');
select is((select contact_phone || '|' || seller_name || '|' || seller_address || '|' || wifi_name from public.store_customer_info where store_id = (select store_a1 from fx)),
  '+84' || '900031803|Tên mẫu|2 Đường Mẫu|Mau-318', 'a missing key keeps the saved value');
select is(pg_temp.field('{"seller_name": null}'), 'saved', 'null clears a field');
select is((select coalesce(seller_name, '-') || '|' || seller_address from public.store_customer_info where store_id = (select store_a1 from fx)), '-|2 Đường Mẫu', 'only that field');
select is(pg_temp.save((select owner_u from fx), (select store_a1 from fx), '[]'::jsonb) ->> 'error', '22023', 'a body that is not an object is 22023');
select is(pg_temp.save((select owner_u from fx), (select store_a1 from fx), '{"address": "x"}'::jsonb) ->> 'error', '22023', 'an unknown field is 22023');
select is(pg_temp.save((select owner_u from fx), (select store_a1 from fx), '{"contact_phone": 900031803}'::jsonb) ->> 'error', '22023', 'a number where a text belongs is 22023');
select is((select updated_by from public.store_customer_info where store_id = (select store_a1 from fx)), (select owner_u from fx), 'the last writer is recorded');
select is(
  (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.read((select manager_u from fx), (select store_a1 from fx)) -> 'info') k),
  'contact_phone,seller_address,seller_name,seller_registration_no,updated_at,wifi_name,wifi_password',
  'the reader answers every field');

-- 6. customer_home: only to the brand's own customers, only when set ------------------------------------------------
select is(pg_temp.field('{"wifi_name": "Mau-318", "wifi_password": "pw-318", "seller_name": "Tên mẫu"}'), 'saved', 'A1 has a phone, a Wi-Fi with a password and a seller');
select is(pg_temp.home_store((select cust_a_u from fx), 'si-1') -> 'wifi', '{"name": "Mau-318", "password": "pw-318"}'::jsonb, 'the brand''s customer receives A1''s Wi-Fi');
select is(pg_temp.home_store((select cust_a_u from fx), 'si-1') ->> 'contact_phone', ('+84' || '900031803'), 'and its phone');
select is(pg_temp.home_store((select cust_a_u from fx), 'si-1') -> 'seller', jsonb_build_object('name', 'Tên mẫu', 'address', '2 Đường Mẫu', 'registration_no', '1' || repeat('2', 29)),
  'and its seller');
select is(pg_temp.home_store((select cust_a_u from fx), 'si-1') -> 'booking', '{"answer_minutes": 30}'::jsonb, 'and the minutes it promises to answer a booking in');
select is(
  (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.home_store((select cust_a_u from fx), 'si-2')) k),
  'address,code,confirmation,counter_claims,name,opening_hours,receipt_numbers_reset',
  'regression: a store without them answers the keys it answered before');
select is(pg_temp.home((select cust_c_u from fx))::text ~ 'pw-318', false, 'another brand of the same tenant never receives A1''s password');
select is((select string_agg(s ->> 'code', ',') from jsonb_array_elements(pg_temp.home((select cust_c_u from fx)) -> 'stores') s), 'si-3', 'its customers see only their brand''s store');
select is(pg_temp.home((select cust_b_u from fx))::text ~ 'pw-318', false, 'another tenant''s customer never receives it');
select is(pg_temp.home((select staff_u from fx)) ->> 'error', '42501', 'staff of the store cannot read the customer home');
select is(pg_temp.home((select owner_u from fx)) ->> 'error', '42501', 'nor can the owner (they read it through manager_store_info)');
select is(pg_temp.home(null) ->> 'error', '42501', 'nor can a caller without a session');
update public.store_ordering_settings set request_kinds = array['workshop'] where store_id = (select store_a1 from fx);
select is(pg_temp.home_store((select cust_a_u from fx), 'si-1') ? 'booking', false, 'a store that takes no booking answers no booking key');
select is(pg_temp.field('{"contact_phone": "", "wifi_name": "", "wifi_password": "", "seller_name": "", "seller_address": "", "seller_registration_no": ""}'), 'saved',
  'everything cleared');
select is(
  (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.home_store((select cust_a_u from fx), 'si-1')) k),
  'address,code,confirmation,counter_claims,name,opening_hours,receipt_numbers_reset',
  'cleared fields leave the home as it was before');

-- 7. Grants and the rate limit -------------------------------------------------------------------------------------
select ok(
  not has_table_privilege('anon', 'public.store_customer_info', 'select') and not has_table_privilege('authenticated', 'public.store_customer_info', 'select')
  and not has_table_privilege('authenticated', 'public.store_customer_info', 'insert') and not has_table_privilege('authenticated', 'public.store_customer_info', 'update'),
  'no API role reads or writes the table: the password leaves it only through the functions');
select ok(
  has_function_privilege('authenticated', 'public.manager_store_info(uuid)', 'execute') and has_function_privilege('authenticated', 'public.manager_set_store_info(uuid, jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.manager_store_info(uuid)', 'execute') and not has_function_privilege('anon', 'public.manager_set_store_info(uuid, jsonb)', 'execute')
  and not has_function_privilege('service_role', 'public.manager_set_store_info(uuid, jsonb)', 'execute'),
  'the wrappers are for signed-in members only');
select is(
  (select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'app' and p.proname in ('manager_store_info', 'manager_set_store_info', 'store_customer_info_json', 'store_info_refused')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))),
  0, 'no API role runs the internal functions');
select is(
  (select count(*)::integer from generate_series(1, 29) g
   where pg_temp.save((select manager_a1_u from fx), (select store_a1 from fx), jsonb_build_object('wifi_name', 'Mau-' || g), (select t0 from fx) + interval '1 day' + make_interval(secs => g)) ->> 'state' = 'saved'),
  29, 'boundary: 29 saves of one caller in 15 minutes');
select is(pg_temp.save((select manager_a1_u from fx), (select store_a1 from fx), '{"wifi_name": "Mau-30"}', (select t0 from fx) + interval '1 day' + interval '40 seconds') ->> 'state',
  'saved', 'boundary: the 30th is allowed');
select is(
  (select r ->> 'refusal' || '|' || (r ->> 'retry_at')::timestamptz::text from (select pg_temp.save((select manager_a1_u from fx), (select store_a1 from fx), '{"wifi_name": "Mau-31"}',
    (select t0 from fx) + interval '1 day' + interval '41 seconds') r) x),
  'rate_limited|' || ((select t0 from fx) + interval '1 day' + interval '40 seconds' + interval '15 minutes')::text, 'boundary: the 31st is refused until the lock ends');
select is((select wifi_name from public.store_customer_info where store_id = (select store_a1 from fx)), 'Mau-30', 'the refused save changed nothing');
select is(pg_temp.save((select manager_u from fx), (select store_a1 from fx), '{"wifi_name": "Mau-32"}', (select t0 from fx) + interval '1 day' + interval '42 seconds') ->> 'state',
  'saved', 'another caller still saves');
select is(pg_temp.save((select manager_a1_u from fx), (select store_a1 from fx), '{"wifi_name": "Mau-33"}', (select t0 from fx) + interval '1 day' + interval '16 minutes') ->> 'state',
  'saved', 'after the lock the caller saves again');

select * from finish();
rollback;
