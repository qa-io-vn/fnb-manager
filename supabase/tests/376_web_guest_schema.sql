-- Web ordering, phase 2A (ADR-086, migration web_guest_ordering): the schema of a web guest and its session.
-- Techniques: a decision table of the one-kind check of app.customer_logins (channel x Zalo ids x web origin x device
-- hash x joined customer); equivalence partitions and boundary values of a web origin (https host, a port, a path, a
-- query, http outside loopback, loopback for local work, upper case) and its modes (empty, one, three, unknown, a null);
-- boundary values of table_open_orders_max (0, 1, 40, 41); the channel of an order (a customer order without a channel,
-- a counter order with one); the sessions as a decision table (caller kind x login channel x origin or app active x
-- the JWT's channel x tenant); privileges: no API role reads the new tables; the regression guard over every function
-- that reads a login's Zalo App (a new one must be reviewed for web guests and added here).
begin;
select plan(53);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000037601'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000037602'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000037601'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000037601'::uuid as store_a1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000037601'::uuid as brand_a,
  '99999999-9999-4999-8999-000000037601'::uuid as app_a,
  '55555555-5555-4555-8555-000000037601'::uuid as origin_a,
  '55555555-5555-4555-8555-000000037602'::uuid as origin_off,
  'eeeeeeee-eeee-4eee-8eee-000000037601'::uuid as zalo_u,
  'eeeeeeee-eeee-4eee-8eee-000000037602'::uuid as web_u,
  'eeeeeeee-eeee-4eee-8eee-000000037603'::uuid as web_off_u,
  'eeeeeeee-eeee-4eee-8eee-000000037604'::uuid as spare_u,
  'eeeeeeee-eeee-4eee-8eee-000000037605'::uuid as member_u;
grant select on fx to authenticated, anon;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'web-376-' || right(u.id::text, 4) || '@guest.invalid', u.meta
from fx cross join lateral (values
  (fx.zalo_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)),
  (fx.web_u, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a)),
  (fx.web_off_u, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a)),
  (fx.spare_u, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a)),
  (fx.member_u, '{}'::jsonb)
) as u (id, meta);
insert into public.tenants (id, slug, name)
select tenant_a, 'web-376-a', 'Web 376 A' from fx union all
select tenant_b, 'web-376-b', 'Web 376 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'web-376-a', 'Synthetic account A' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_a1, tenant_a, account_a, 'w376-a1', 'wa-1', 'Synthetic store A1' from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-376-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.web_order_origins (id, tenant_id, brand_id, origin, modes, active)
select origin_a, tenant_a, brand_a, 'https://order.brand-a.test', array['table', 'delivery'], true from fx union all
select origin_off, tenant_a, brand_a, 'https://old.brand-a.test', array['table'], false from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, member_u, 'staff'::public.tenant_role, array[store_a1] from fx;

-- Helpers: an insert's SQLSTATE or ok; a function's answer as the caller (claims from the user's app_metadata)
create function pg_temp.state(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
create function pg_temp.claims(p_user uuid, p_meta jsonb default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce(p_meta, (select u.raw_app_meta_data from auth.users u where u.id = p_user), '{}'::jsonb))::text, true);
$$;
create function pg_temp.session(p_fn text, p_user uuid, p_meta jsonb default null) returns text language plpgsql as $$
declare
  v_login app.customer_logins;
begin
  perform pg_temp.claims(p_user, p_meta);
  begin
    execute format('select (app.%I()).*', p_fn) into v_login;
    perform set_config('request.jwt.claims', '', true);
    return 'ok:' || v_login.channel;
  exception when others then
    perform set_config('request.jwt.claims', '', true);
    return sqlstate;
  end;
end;
$$;
create function pg_temp.login_sql(p_user text, p_channel text, p_app text, p_zuid text, p_origin text, p_device text, p_customer text default 'null')
returns text language sql immutable as $$
  select format('insert into app.customer_logins (tenant_id, channel, zalo_app_id, zalo_user_id, web_origin_id, user_id, device_key_hash, customer_id) '
    'select tenant_a, %L, %s, %s, %s, %s, %s, %s from fx', p_channel, p_app, p_zuid, p_origin, p_user, p_device, p_customer);
$$;

-- 1. The one-kind check of a login ------------------------------------------------------------------------------------

select is(pg_temp.state(pg_temp.login_sql('zalo_u', 'zalo', 'app_a', '''syn-376-1''', 'null', 'null')), 'ok',
  'a Mini App login: channel zalo, a Zalo App and a Zalo user id, no origin, no device');
select is(pg_temp.state(pg_temp.login_sql('web_u', 'web', 'null', 'null', 'origin_a', 'decode(repeat(''01'', 32), ''hex'')')), 'ok',
  'a web guest: channel web, an origin, a device hash, no Zalo ids');
select is(pg_temp.state(pg_temp.login_sql('web_off_u', 'web', 'null', 'null', 'origin_off', 'decode(repeat(''02'', 32), ''hex'')')), 'ok',
  'a web guest of a switched-off origin is still a valid row (the session refuses it)');
select is(pg_temp.state(pg_temp.login_sql('spare_u', 'zalo', 'null', '''syn-376-2''', 'null', 'null')), '23514', 'a Mini App login without its Zalo App is refused');
select is(pg_temp.state(pg_temp.login_sql('spare_u', 'zalo', 'app_a', 'null', 'null', 'null')), '23514', 'a Mini App login without its Zalo user id is refused');
select is(pg_temp.state(pg_temp.login_sql('spare_u', 'zalo', 'app_a', '''syn-376-3''', 'origin_a', 'null')), '23514', 'a Mini App login with a web origin is refused');
select is(pg_temp.state(pg_temp.login_sql('spare_u', 'zalo', 'app_a', '''syn-376-4''', 'null', 'decode(repeat(''03'', 32), ''hex'')')), '23514', 'a Mini App login with a device hash is refused');
select is(pg_temp.state(pg_temp.login_sql('spare_u', 'web', 'null', 'null', 'null', 'decode(repeat(''04'', 32), ''hex'')')), '23514', 'a web guest without an origin is refused');
select is(pg_temp.state(pg_temp.login_sql('spare_u', 'web', 'app_a', 'null', 'origin_a', 'decode(repeat(''05'', 32), ''hex'')')), '23514', 'a web guest with a Zalo App is refused');
select is(pg_temp.state(pg_temp.login_sql('spare_u', 'web', 'null', '''syn-376-5''', 'origin_a', 'decode(repeat(''06'', 32), ''hex'')')), '23514', 'a web guest with a Zalo user id is refused');
select is(pg_temp.state(pg_temp.login_sql('spare_u', 'web', 'null', 'null', 'origin_a', 'null')), '23514', 'a web guest without a device hash is refused');
select is(pg_temp.state(pg_temp.login_sql('spare_u', 'web', 'null', 'null', 'origin_a', 'decode(repeat(''07'', 31), ''hex'')')), '23514', 'a device hash of 31 bytes is refused');
select is(pg_temp.state(pg_temp.login_sql('spare_u', 'other', 'null', 'null', 'origin_a', 'decode(repeat(''08'', 32), ''hex'')')), '23514', 'a channel other than zalo and web is refused');
select is(pg_temp.state(format('update app.customer_logins set customer_id = %L where user_id = %L',
    app.loyalty_customer_for_phone((select tenant_a from fx), '0900037601', now()), (select web_u from fx))), '23514',
  'a web guest never joins (customer_id stays null)');

-- 2. The web origins ----------------------------------------------------------------------------------------------------

create function pg_temp.origin(p_origin text, p_modes text) returns text language sql as $$
  select pg_temp.state(format('insert into app.web_order_origins (tenant_id, brand_id, origin, modes) select tenant_a, brand_a, %L, %s from fx', p_origin, p_modes));
$$;
select is(pg_temp.origin('https://order.example-shop.test', 'array[''delivery'']'), 'ok', 'an https host is an origin');
select is(pg_temp.origin('https://order.example-shop.test:8443', 'array[''table'']'), 'ok', 'with a port');
select is(pg_temp.origin('http://127.0.0.1:5173', 'array[''table'']'), 'ok', 'a loopback http origin is taken for local work');
select is(pg_temp.origin('https://order.example-shop.test', 'array[''table'']'), '23505', 'an origin serves one brand only');
select is(pg_temp.origin('http://order.example-shop2.test', 'array[''table'']'), '23514', 'plain http outside loopback is refused');
select is(pg_temp.origin('https://order.example-shop3.test/', 'array[''table'']'), '23514', 'a path (even a slash) is refused');
select is(pg_temp.origin('https://order.example-shop4.test?x=1', 'array[''table'']'), '23514', 'a query is refused');
select is(pg_temp.origin('https://Order.Example-shop5.test', 'array[''table'']'), '23514', 'upper case is refused (origins compare exactly)');
select is(pg_temp.origin('https://order.example-shop6.test', 'array[]::text[]'), '23514', 'no mode is refused');
select is(pg_temp.origin('https://order.example-shop7.test', 'array[''table'', ''delivery'', ''takeaway'']'), 'ok', 'all three modes');
select is(pg_temp.origin('https://order.example-shop8.test', 'array[''table'', ''pickup'']'), '23514', 'an unknown mode is refused');
select is(pg_temp.origin('https://order.example-shop9.test', 'array[''table'', null]'), '23514', 'a null mode is refused');

-- 3. The order's channel and the table cap setting -----------------------------------------------------------------------

select is((select string_agg(c.column_name || ':' || c.is_nullable, ', ' order by c.column_name) from information_schema.columns c
           where c.table_schema = 'public' and c.table_name = 'orders' and c.column_name = 'channel'), 'channel:YES', 'orders.channel exists and is null for counter orders');
select is((select pg_get_constraintdef(c.oid) from pg_constraint c where c.conname = 'orders_channel_source'),
  'CHECK (((source = ''app''::text) = (channel IS NOT NULL)))', 'a customer order has a channel and a counter order none');
select is((select count(*)::integer from pg_trigger t where t.tgname = 'orders_default_channel' and t.tgrelid = 'public.orders'::regclass), 1,
  'a customer order written without a channel becomes a Mini App order');
select is((select string_agg(x.v || ':' || pg_temp.state(format('insert into public.store_ordering_settings (store_id, tenant_id, table_open_orders_max) select store_a1, tenant_a, %s from fx', x.v)
      || '; delete from public.store_ordering_settings where store_id = ''ffffffff-ffff-4fff-8fff-000000037601'''), ', ' order by x.n)
    from (values (1, 0), (2, 1), (3, 40), (4, 41)) as x (n, v)),
  '0:23514, 1:ok, 40:ok, 41:23514', 'table_open_orders_max takes 1 to 40');
select is((select column_default from information_schema.columns where table_schema = 'public' and table_name = 'store_ordering_settings' and column_name = 'table_open_orders_max'),
  '15', 'and is 15 by default');
select is(pg_temp.state('insert into public.store_ordering_settings (store_id, tenant_id, table_qr_target) select store_a1, tenant_a, ''paper'' from fx'), '23514',
  'a table card opens zalo, web or both only');

-- 4. The sessions ----------------------------------------------------------------------------------------------------

select is(pg_temp.session('customer_ordering_session', (select zalo_u from fx)), 'ok:zalo', 'the ordering session takes a Mini App login');
select is(pg_temp.session('customer_ordering_session', (select web_u from fx)), 'ok:web', 'and a web guest of an active origin');
select is(pg_temp.session('customer_session', (select zalo_u from fx)), 'ok:zalo', 'the Zalo session takes the Mini App login');
select is(pg_temp.session('customer_session', (select web_u from fx)), '42501', 'but never a web guest: every member-only function stays closed to it');
select is(pg_temp.session('customer_ordering_session', (select web_off_u from fx)), '42501', 'a guest of a switched-off origin has no session');
select is(pg_temp.session('customer_ordering_session', (select web_u from fx), jsonb_build_object('kind', 'customer', 'tenant_id', (select tenant_a from fx))), '42501',
  'a web guest''s token without channel web is refused');
select is(pg_temp.session('customer_ordering_session', (select web_u from fx), jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', (select tenant_b from fx))), '42501',
  'a web guest''s token of another tenant is refused');
select is(pg_temp.session('customer_ordering_session', (select spare_u from fx)), '42501', 'a token without a login is refused');
select is(pg_temp.session('customer_ordering_session', (select member_u from fx), jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', (select tenant_a from fx))), '42501',
  'a tenant member claiming to be a guest is refused');
select is((select app.customer_login_brand(l) from app.customer_logins l where l.user_id = (select web_u from fx)), (select brand_a from fx),
  'the brand of a web guest is its origin''s brand');
select is((select app.customer_login_brand(l) from app.customer_logins l where l.user_id = (select zalo_u from fx)), (select brand_a from fx),
  'the brand of a Mini App login is its Zalo App''s brand');
select is(app.customer_app_store((select app_a from fx), 'wa-1'), app.customer_brand_store((select brand_a from fx), 'wa-1'),
  'the old app-keyed helper answers what the brand-keyed one does');

-- 5. Privileges ------------------------------------------------------------------------------------------------------

select is((select string_agg(t || ':' || r, ', ' order by t, r) from (values ('app.web_order_origins'), ('app.web_guest_mints'), ('app.web_abuse_marks'), ('app.web_blocks'), ('app.web_order_limits')) as x (t)
    cross join (values ('anon'), ('authenticated')) as y (r) where has_table_privilege(r, t, 'select') or has_table_privilege(r, t, 'insert') or has_table_privilege(r, t, 'update')),
  null, 'no API role reads or writes the web ordering tables');
select is((select string_agg(t, ', ' order by t) from (values ('app.web_guest_mints'), ('app.web_abuse_marks'), ('app.web_blocks')) as x (t) where has_table_privilege('service_role', t, 'select')),
  null, 'not even the service role reads the minting log, the marks and the blocks');
select is((select string_agg(c.relname, ', ' order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'app' and c.relname in ('web_order_origins', 'web_guest_mints', 'web_abuse_marks', 'web_blocks', 'web_order_limits') and not c.relrowsecurity),
  null, 'row level security is on for every web ordering table');
select is(has_function_privilege('authenticated', 'public.web_guest_sign_in(uuid,text,text,text,text,text,text,uuid,uuid)', 'execute'), false, 'a signed-in caller cannot mint');
select is(has_function_privilege('anon', 'public.web_guest_sign_in(uuid,text,text,text,text,text,text,uuid,uuid)', 'execute'), false, 'nor can anon');
select is(has_function_privilege('service_role', 'public.web_guest_sign_in(uuid,text,text,text,text,text,text,uuid,uuid)', 'execute'), true, 'only the service role (the minting function)');
select is(app.web_key_uuid(decode(repeat('ff', 32), 'hex'))::text, 'ffffffff-ffff-4fff-bfff-ffffffffffff', 'a keyed hash maps to a uuid with the version and variant bits set');
select is(app.web_key_uuid(decode(repeat('00', 31) || '01', 'hex')) = app.web_key_uuid(decode(repeat('00', 32), 'hex')), true,
  'only the first 16 bytes count (the hash is uniform, so 122 bits stay)');

-- 6. The regression guard: every function that finds a store or a brand through a login's Zalo App -----------------------

select is(
  (select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname, p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('app', 'public') and p.prosrc ~ '(customer_app_stores?\(|login\)?\.zalo_app_id)'),
  'app.customer_claim_code, app.customer_coupons, app.customer_export_data, app.customer_home, app.customer_join, app.customer_login_brand, app.customer_login_hash, app.customer_member_code, '
  'app.customer_offers, app.customer_redeem, app.customer_send_feedback, app.customer_stamp_card, app.customer_stamp_code, app.customer_start_marketing, '
  'app.customer_submit_claim, app.customer_submit_counter_claim, app.customer_submit_request',
  'the functions still reading a login''s Zalo App are the member-only ones (the Zalo session refuses a web guest; 120 calls each as one), the Mini App''s join, the deletion hash and the brand helper (which answers both channels)');

select * from finish();
rollback;
