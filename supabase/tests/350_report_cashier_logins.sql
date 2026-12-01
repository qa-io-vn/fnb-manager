-- The web app's cashier labels (migration report_cashier_logins, ADR-081's amendment): public.report_cashier_logins
-- answers a tenant's distinct shifts.cashier_name with its first shift, oldest first, as the caller, so the browser
-- numbers "Thu ngân n" per tenant without sending a login in a URL.
-- Techniques: a decision table of who calls for tenant A (owner with every store, owner and manager limited to A1,
-- viewer, staff of A1 with the tenant's revenue visibility all and none, publisher, a user with no membership, a
-- customer, another tenant's owner, anon, service_role); equivalence partitions of cashier_name (a login, the same login
-- in other case, the same login at two stores, an empty and a blank value, null); boundary values of the order (two
-- first shifts at the same instant, ordered by id; a login whose first shift is at another store); another tenant's
-- logins never answered; a null tenant; and the definition (security invoker, an empty search_path, stable, grants).
begin;
select plan(24);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000035001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000035002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000035001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000035002'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000035001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000035002'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000035003'::uuid as store_b1,
  'eeeeeeee-eeee-4eee-8eee-000000035001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000035002'::uuid as owner_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000035003'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000035004'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000035005'::uuid as staff_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000035006'::uuid as publisher_u,
  'eeeeeeee-eeee-4eee-8eee-000000035007'::uuid as outsider_u,
  'eeeeeeee-eeee-4eee-8eee-000000035008'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000035009'::uuid as customer_u;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'cashiers-350-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.owner_u, '{}'::jsonb), (fx.owner_a1_u, '{}'::jsonb), (fx.manager_a1_u, '{}'::jsonb), (fx.viewer_u, '{}'::jsonb),
  (fx.staff_a1_u, '{}'::jsonb), (fx.publisher_u, '{}'::jsonb), (fx.outsider_u, '{}'::jsonb), (fx.owner_b_u, '{}'::jsonb),
  (fx.customer_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a))
) as u (id, meta);
insert into public.tenants (id, slug, name, country_code)
select tenant_a, 'cashiers-350-a', 'Synthetic tenant 350 A', 'VN' from fx union all
select tenant_b, 'cashiers-350-b', 'Synthetic tenant 350 B', 'VN' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'cashiers-350-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'cashiers-350-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_a1, tenant_a, account_a, 't350-a1', 'cl-1', 'Synthetic store A1' from fx union all
select store_a2, tenant_a, account_a, 't350-a2', 'cl-2', 'Synthetic store A2' from fx union all
select store_b1, tenant_b, account_b, 't350-b1', 'cl-3', 'Synthetic store B1' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, owner_a1_u, 'owner', array[store_a1] from fx union all
select tenant_a, manager_a1_u, 'manager', array[store_a1] from fx union all
select tenant_a, viewer_u, 'viewer', null from fx union all
select tenant_a, staff_a1_u, 'staff', array[store_a1] from fx union all
select tenant_a, publisher_u, 'publisher', null from fx union all
select tenant_b, owner_b_u, 'owner', null from fx;

-- A1: lan (10-01), Lan in other case (10-03), minh (10-04), an empty and a blank name, no name
-- A2: minh (10-02, its first shift), an (10-02, the same instant, a larger id)
-- B1: another tenant's login, older than all of A's
insert into public.shifts (id, tenant_id, store_id, external_id, cashier_name, opened_at)
select v.id::uuid, v.tenant_id, v.store_id, v.external_id, v.cashier_name, v.opened_at::timestamptz
from fx cross join lateral (values
  ('aaaaaaaa-0000-4000-8000-000000035001', fx.tenant_a, fx.store_a1, 's350-1', 'lan@example.com', '2026-10-01 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035002', fx.tenant_a, fx.store_a1, 's350-2', 'Lan@Example.com', '2026-10-03 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035003', fx.tenant_a, fx.store_a1, 's350-3', 'minh@example.com', '2026-10-04 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035004', fx.tenant_a, fx.store_a1, 's350-4', '', '2026-09-20 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035005', fx.tenant_a, fx.store_a1, 's350-5', '   ', '2026-09-21 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035006', fx.tenant_a, fx.store_a1, 's350-6', null, '2026-09-22 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035008', fx.tenant_a, fx.store_a2, 's350-8', 'an@example.com', '2026-10-02 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035007', fx.tenant_a, fx.store_a2, 's350-7', 'minh@example.com', '2026-10-02 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035009', fx.tenant_b, fx.store_b1, 's350-9', 'other@example.com', '2026-09-01 01:00+00')
) as v (id, tenant_id, store_id, external_id, cashier_name, opened_at);

-- The outcome of one statement as one caller: ok:<first column> or error:<SQLSTATE>; always rolled back. The statement
-- holds literals only (the caller runs it under its role, which cannot read the temp tables).
create function pg_temp.as_caller(p_claims jsonb, p_role text, p_statement text)
returns text
language plpgsql
as $$
declare
  v_value text;
begin
  begin
    perform set_config('request.jwt.claims', p_claims::text, true);
    perform set_config('role', p_role, true);
    execute p_statement into v_value;
    v_value := 'ok:' || coalesce(v_value, 'null');
    raise exception using errcode = 'P0099', message = v_value;
  exception when others then
    if sqlstate = 'P0099' then
      v_value := sqlerrm;
    else
      v_value := 'error:' || sqlstate;
    end if;
  end;
  return v_value;
end;
$$;
create function pg_temp.session(p_user uuid) returns jsonb language sql immutable as $$
  select jsonb_build_object('sub', p_user, 'role', 'authenticated');
$$;
-- the logins a caller is told for a tenant, in the answer's order, or the refusal
create function pg_temp.logins_as(p_claims jsonb, p_role text, p_tenant uuid) returns text language sql as $$
  select pg_temp.as_caller(p_claims, p_role, format(
    $q$select coalesce(string_agg(l.cashier_name, ',' order by l.n), '') from public.report_cashier_logins(%L::uuid) with ordinality as l (cashier_name, first_opened_at, first_shift_id, n)$q$,
    p_tenant));
$$;
create function pg_temp.logins_of(p_user uuid, p_tenant uuid) returns text language sql as $$
  select pg_temp.logins_as(pg_temp.session(p_user), 'authenticated', p_tenant);
$$;

-- 1. Who calls, for tenant A ------------------------------------------------------------------------------------------

select is(pg_temp.logins_of((select owner_u from fx), (select tenant_a from fx)),
  'ok:lan@example.com,minh@example.com,an@example.com,Lan@Example.com',
  'an owner with every store is told every login of the tenant once, by its first shift over both stores');
select is(pg_temp.logins_of((select owner_a1_u from fx), (select tenant_a from fx)),
  'ok:lan@example.com,Lan@Example.com,minh@example.com',
  'an owner limited to A1 is told A1''s logins only, minh by its first shift at A1');
select is(pg_temp.logins_of((select manager_a1_u from fx), (select tenant_a from fx)),
  'ok:lan@example.com,Lan@Example.com,minh@example.com',
  'a manager limited to A1 is told the same');
select is(pg_temp.logins_of((select viewer_u from fx), (select tenant_a from fx)),
  'ok:lan@example.com,minh@example.com,an@example.com,Lan@Example.com',
  'a viewer with every store reads the shifts, so the logins');
select is(pg_temp.logins_of((select staff_a1_u from fx), (select tenant_a from fx)),
  'ok:lan@example.com,Lan@Example.com,minh@example.com',
  'staff of A1 read A1''s shifts while the tenant shows staff all revenue (the default)');
select is(pg_temp.logins_of((select publisher_u from fx), (select tenant_a from fx)), 'ok:',
  'a publisher reads no shift, so no login');
select is(pg_temp.logins_of((select outsider_u from fx), (select tenant_a from fx)), 'ok:',
  'a user with no membership is told nothing');
select is(pg_temp.logins_of((select customer_u from fx), (select tenant_a from fx)), 'ok:',
  'a customer session is told nothing');
select is(pg_temp.logins_of((select owner_b_u from fx), (select tenant_a from fx)), 'ok:',
  'another tenant''s owner is told nothing of tenant A');
select is(pg_temp.logins_as('{"role": "authenticated"}'::jsonb, 'authenticated', (select tenant_a from fx)), 'ok:',
  'an authenticated role with no user is told nothing');
select is(pg_temp.logins_as('{"role": "anon"}'::jsonb, 'anon', (select tenant_a from fx)), 'error:42501',
  'anon may not call it');
select is(pg_temp.logins_as('{"role": "service_role"}'::jsonb, 'service_role', (select tenant_a from fx)),
  'ok:lan@example.com,minh@example.com,an@example.com,Lan@Example.com',
  'service_role may call it and reads every shift');

update public.tenants set staff_revenue_visibility = 'none' where id = (select tenant_a from fx);
select is(pg_temp.logins_of((select staff_a1_u from fx), (select tenant_a from fx)), 'ok:',
  'staff are told nothing once the tenant shows them no revenue');
update public.tenants set staff_revenue_visibility = 'all' where id = (select tenant_a from fx);

-- 2. What the answer holds --------------------------------------------------------------------------------------------

select is(pg_temp.logins_of((select owner_u from fx), (select tenant_b from fx)), 'ok:',
  'an owner of A asking for tenant B is told nothing');
select is(pg_temp.logins_of((select owner_b_u from fx), (select tenant_b from fx)), 'ok:other@example.com',
  'tenant B''s owner is told B''s login only');
select is(pg_temp.logins_of((select owner_u from fx), null), 'ok:', 'a null tenant answers no row');
select is(
  pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated', format(
    $q$select first_opened_at::text || '|' || first_shift_id from public.report_cashier_logins(%L::uuid) where cashier_name = 'minh@example.com'$q$,
    (select tenant_a from fx))),
  'ok:2026-10-02 01:00:00+00|aaaaaaaa-0000-4000-8000-000000035007',
  'a login used at two stores is answered once, with its first shift (at A2)');
select is(
  pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated', format(
    $q$select string_agg(first_shift_id::text, ',' order by first_shift_id) from public.report_cashier_logins(%L::uuid) where first_opened_at = '2026-10-02 01:00+00'$q$,
    (select tenant_a from fx))),
  'ok:aaaaaaaa-0000-4000-8000-000000035007,aaaaaaaa-0000-4000-8000-000000035008',
  'two first shifts at the same instant are both answered, minh''s smaller id before an''s (the order of the first test)');
select is(
  pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated', format(
    $q$select count(*)::text from public.report_cashier_logins(%L::uuid) where btrim(cashier_name) = '' or cashier_name is null$q$,
    (select tenant_a from fx))),
  'ok:0', 'an empty, a blank and a missing cashier name are never answered');

-- 3. The definition ---------------------------------------------------------------------------------------------------

select is((select prosecdef from pg_proc where oid = 'public.report_cashier_logins(uuid)'::regprocedure), false,
  'security invoker: the shifts policies decide');
select is((select proconfig from pg_proc where oid = 'public.report_cashier_logins(uuid)'::regprocedure), array['search_path=""'],
  'an empty search_path');
select is((select provolatile::text from pg_proc where oid = 'public.report_cashier_logins(uuid)'::regprocedure), 's',
  'stable');
select ok(not has_function_privilege('anon', 'public.report_cashier_logins(uuid)', 'execute'), 'anon has no execute');
select ok(has_function_privilege('authenticated', 'public.report_cashier_logins(uuid)', 'execute'), 'authenticated may execute');

select * from finish();
rollback;
