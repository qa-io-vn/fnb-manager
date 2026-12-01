-- The customer's language (ADR-080, screen 28): Tôi → Cài đặt → "Ngôn ngữ" (follow_zalo, vi, en), kept on the
-- customer's login, set through customer_set_language and read back by customer_wallet, customer_home and the
-- customer's data export.
-- Techniques: equivalence partitions of the value (the three codes; another code, a different case, spaces, a control
-- character, empty, null), state transitions (follow_zalo -> vi -> vi (replay) -> en -> follow_zalo), a decision table
-- of the caller (a member, a customer who has not joined, staff, no session, another tenant's customer) and isolation
-- of one login's choice from another's.
begin;
select plan(27);

update app.incremental_sync_settings set enabled = false, updated_at = '2026-01-01 00:00+00';

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000034201'::uuid as tenant_d,
  'dddddddd-dddd-4ddd-8ddd-000000034202'::uuid as tenant_e,
  'cccccccc-cccc-4ccc-8ccc-000000034201'::uuid as account_d,
  'cccccccc-cccc-4ccc-8ccc-000000034202'::uuid as account_e,
  'ffffffff-ffff-4fff-8fff-000000034201'::uuid as store_d,
  'ffffffff-ffff-4fff-8fff-000000034202'::uuid as store_e,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000034201'::uuid as brand_d,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000034202'::uuid as brand_e,
  '99999999-9999-4999-8999-000000034201'::uuid as app_d,
  '99999999-9999-4999-8999-000000034202'::uuid as app_e,
  'eeeeeeee-eeee-4eee-8eee-000000034201'::uuid as staff_d,
  'eeeeeeee-eeee-4eee-8eee-000000034211'::uuid as member_1,
  'eeeeeeee-eeee-4eee-8eee-000000034212'::uuid as visitor_2,
  'eeeeeeee-eeee-4eee-8eee-000000034213'::uuid as customer_e,
  timestamptz '2026-11-25 10:00+07' as t0;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'language-342-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant, 'customer_id', null) end
from fx cross join lateral (values (fx.staff_d, null::uuid), (fx.member_1, fx.tenant_d), (fx.visitor_2, fx.tenant_d), (fx.customer_e, fx.tenant_e)) as u (id, tenant);
insert into public.tenants (id, slug, name, country_code)
select tenant_d, 'language-342-d', 'Language 342 D', 'VN' from fx union all
select tenant_e, 'language-342-e', 'Language 342 E', 'VN' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_d, tenant_d, 'mock', 'language-342-d', 'Synthetic account D' from fx union all
select account_e, tenant_e, 'mock', 'language-342-e', 'Synthetic account E' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_d, tenant_d, account_d, 'l342-d', 'ld-1', 'Synthetic store D' from fx union all
select store_e, tenant_e, account_e, 'l342-e', 'le-1', 'Synthetic store E' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids) select tenant_d, staff_d, 'staff'::public.tenant_role, array[store_d] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_d, tenant_d, 'brand-342', 'Synthetic brand D', array[store_d] from fx union all
select brand_e, tenant_e, 'brand-342', 'Synthetic brand E', array[store_e] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_d, tenant_d, brand_d, 'synthetic-342-app-d', 'ZALO_APP_SECRET_BRAND_342', 'active' from fx union all
select app_e, tenant_e, brand_e, 'synthetic-342-app-e', 'ZALO_APP_SECRET_BRAND_342', 'active' from fx;
insert into public.loyalty_programmes (tenant_id, name, starts_on, notification_decision, status, stamps_per_card, welcome_stamps)
select tenant_d, 'Synthetic programme', date '2026-11-01', 'below_threshold'::public.loyalty_notification_decision, 'active'::public.loyalty_programme_status, 4, 1 from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
select tenant_d, 'privacy_notice', 'vi', 'privacy-342-1', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published', timestamptz '2026-11-01 00:00+07' from fx;

select app.zalo_customer_sign_in((select app_d from fx), 'l342user1', null, (select member_1 from fx));
select app.zalo_customer_sign_in((select app_d from fx), 'l342user2', null, (select visitor_2 from fx));
select app.zalo_customer_sign_in((select app_e from fx), 'l342user3', null, (select customer_e from fx));
select app.customer_join((select member_1 from fx), (select app_d from fx), 'l342user1', 'Khách l342', '0900034201', true, false, 'privacy-342-1', 'join-1',
  (select t0 from fx) - interval '1 day 1 minute', 'ld-1', 'mini_app', (select t0 from fx) - interval '1 day');

grant select on fx to authenticated, anon;

-- A call as a caller: the claims of their customer login (or a member's plain claims), the answer or {"error": SQLSTATE}.
create function pg_temp.call(p_user uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', case when p_user is null then '' else jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce((select jsonb_build_object('kind', 'customer', 'tenant_id', l.tenant_id, 'customer_id', l.customer_id) from app.customer_logins l where l.user_id = p_user), '{}'::jsonb))::text end, true);
  begin
    execute p_sql into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
create function pg_temp.set(p_user uuid, p_language text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_set_language(%L, %L)', p_language, (select t0 from fx)));
$$;
create function pg_temp.stored(p_user uuid) returns text language sql stable as $$ select language from app.customer_logins where user_id = p_user $$;

-- 1. The default and the values ---------------------------------------------------------------------------------------
select is(pg_temp.stored((select member_1 from fx)) || '/' || pg_temp.stored((select visitor_2 from fx)), 'follow_zalo/follow_zalo', 'every login follows Zalo''s language until the customer chooses');
select is(pg_temp.set((select staff_d from fx), v.value) ->> 'error', '22023', 'refused 22023 before the session is read: ' || v.label)
from (values ('fr', 'another language'), ('EN', 'a code in capitals'), (' en', 'a code with a space'), ('vi' || chr(10), 'a code with a line break'), ('', 'an empty code'),
  (null, 'no code'), ('theo_zalo', 'the Vietnamese label instead of the code')) as v (value, label);
select is(pg_temp.set((select staff_d from fx), 'en') ->> 'error', '42501', 'staff have no customer session');
select is(pg_temp.set(null, 'en') ->> 'error', '42501', 'a call without a session is refused');

-- 2. State transitions of a member's choice ---------------------------------------------------------------------------
select is(pg_temp.set((select member_1 from fx), 'vi'), '{"language": "vi", "changed": true}'::jsonb, 'a member chooses Tiếng Việt');
select is((select language || '|' || language_set_at::text from app.customer_logins where user_id = (select member_1 from fx)), 'vi|' || (select t0 from fx)::text, 'the choice and its time are kept on the login');
select is(pg_temp.set((select member_1 from fx), 'vi'), '{"language": "vi", "changed": false}'::jsonb, 'the same choice again changes nothing (a double tap)');
select is(pg_temp.set((select member_1 from fx), 'en') ->> 'changed', 'true', 'English');
select is(pg_temp.stored((select member_1 from fx)), 'en', 'is kept');
select is(pg_temp.call((select member_1 from fx), format('select app.customer_wallet(%L)', (select t0 from fx))) ->> 'language', 'en', 'the member read (the wallet) answers it');
select is(pg_temp.call((select member_1 from fx), 'select app.customer_home()') ->> 'language', 'en', 'the app''s start answers it');
select is(pg_temp.call((select member_1 from fx), format('select app.customer_export_data(%L)', (select t0 from fx))) -> 'login' ->> 'language', 'en', 'the customer''s data export holds it');
select is(pg_temp.set((select member_1 from fx), 'follow_zalo') ->> 'language', 'follow_zalo', 'back to Theo Zalo');

-- 3. Who may, and isolation ---------------------------------------------------------------------------------------------
select is(pg_temp.set((select visitor_2 from fx), 'en'), '{"language": "en", "changed": true}'::jsonb, 'a customer who has not joined chooses too (orders and messages belong to the login)');
select is(pg_temp.call((select visitor_2 from fx), 'select app.customer_home()') ->> 'language', 'en', 'and reads it back at the app''s start');
select is(pg_temp.call((select visitor_2 from fx), format('select app.customer_wallet(%L)', (select t0 from fx))) ->> 'error', '42501', 'the wallet stays the member read');
select is(pg_temp.stored((select member_1 from fx)), 'follow_zalo', 'one login''s choice never changes another''s');
select is(pg_temp.set((select customer_e from fx), 'vi') ->> 'language', 'vi', 'another tenant''s customer chooses for their own login');
select is(pg_temp.stored((select visitor_2 from fx)) || '/' || pg_temp.stored((select customer_e from fx)), 'en/vi', 'each tenant''s logins keep their own choice');
select is(
  (select pg_temp.call(null, $q$select to_jsonb(has_table_privilege('authenticated', 'app.customer_logins', 'UPDATE'))$q$)),
  'false'::jsonb, 'no API role writes a login directly');
select ok(not has_function_privilege('authenticated', 'app.customer_set_language(text, timestamptz)', 'execute')
  and has_function_privilege('authenticated', 'public.customer_set_language(text)', 'execute')
  and not has_function_privilege('anon', 'public.customer_set_language(text)', 'execute'), 'customers call the public wrapper only; anon nothing');

select * from finish();
rollback;
