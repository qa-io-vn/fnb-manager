-- The web app's cashier labels numbered on the server (migration report_cashier_numbers, ADR-081's amendment, the
-- second review of the branch web-display-names): public.report_cashier_numbers gives each login of a tenant one number,
-- once, by its first shift over every store of the tenant, keeps it in app.cashier_numbers, and answers each spelling of
-- a login used at the caller's stores with that number, so the owner and a member limited to some stores see one login
-- under one number.
-- Techniques: a decision table of who asks for tenant A (an owner with every store and limited to A1, a manager limited
-- to A1, a viewer, staff of A1 with the tenant's revenue visibility all and none, a publisher, a user with no
-- membership, a customer, another tenant's owner, an authenticated role with no user, anon and service_role refused
-- 42501); equivalence partitions of cashier_name (a login, the same login in other case, the same login at two stores,
-- an empty and a blank value, null); boundary values of the order (two first shifts at the same instant, ordered by id;
-- a login whose first shift is at a store the caller does not read); state transitions of the kept numbers (numbered by
-- a store-limited member first, then read by the owner; a backfilled older shift and a new login numbered after the
-- others, nobody renumbered; a second call numbering nothing); another tenant's logins never numbered or answered; the
-- kept numbers holding no login, append-only but for the tenant's deletion, closed to every API role; and the
-- definition (security definer, an empty search_path, volatile, grants).
-- The third review of 2026-12-01 (#2): a refused caller numbers nothing, checked with calls that are kept, not rolled
-- back, before any member numbers the tenant (the owner of A asking for tenant B, a user with no membership, a
-- customer, another tenant's owner, a publisher, an authenticated role with no user: each would number the tenant if
-- the store filter's tenant test or the early return went), and takes no lock; a member's call holds the tenant's
-- advisory lock until its transaction ends, taken before the highest number is read.
begin;
select plan(43);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000035101'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000035102'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000035101'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000035102'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000035101'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000035102'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000035103'::uuid as store_b1,
  'eeeeeeee-eeee-4eee-8eee-000000035101'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000035102'::uuid as owner_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000035103'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000035104'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000035105'::uuid as staff_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000035106'::uuid as publisher_u,
  'eeeeeeee-eeee-4eee-8eee-000000035107'::uuid as outsider_u,
  'eeeeeeee-eeee-4eee-8eee-000000035108'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000035109'::uuid as customer_u,
  'eeeeeeee-eeee-4eee-8eee-000000035110'::uuid as manager_a2_u;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'cashiers-351-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.owner_u, '{}'::jsonb), (fx.owner_a1_u, '{}'::jsonb), (fx.manager_a1_u, '{}'::jsonb), (fx.viewer_u, '{}'::jsonb),
  (fx.staff_a1_u, '{}'::jsonb), (fx.publisher_u, '{}'::jsonb), (fx.outsider_u, '{}'::jsonb), (fx.owner_b_u, '{}'::jsonb),
  (fx.customer_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)), (fx.manager_a2_u, '{}'::jsonb)
) as u (id, meta);
insert into public.tenants (id, slug, name, country_code)
select tenant_a, 'cashiers-351-a', 'Synthetic tenant 351 A', 'VN' from fx union all
select tenant_b, 'cashiers-351-b', 'Synthetic tenant 351 B', 'VN' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'cashiers-351-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'cashiers-351-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_a1, tenant_a, account_a, 't351-a1', 'cn-1', 'Synthetic store A1' from fx union all
select store_a2, tenant_a, account_a, 't351-a2', 'cn-2', 'Synthetic store A2' from fx union all
select store_b1, tenant_b, account_b, 't351-b1', 'cn-3', 'Synthetic store B1' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, owner_a1_u, 'owner', array[store_a1] from fx union all
select tenant_a, manager_a1_u, 'manager', array[store_a1] from fx union all
select tenant_a, manager_a2_u, 'manager', array[store_a2] from fx union all
select tenant_a, viewer_u, 'viewer', null from fx union all
select tenant_a, staff_a1_u, 'staff', array[store_a1] from fx union all
select tenant_a, publisher_u, 'publisher', null from fx union all
select tenant_b, owner_b_u, 'owner', null from fx;

-- A1: lan (10-01), Lan in other case (10-03), minh (10-04), an empty and a blank name, no name
-- A2: minh (10-02, its first shift), an (10-02, the same instant, a larger id)
-- B1: another tenant's login, older than all of A's
-- So tenant A numbers lan 1 (10-01), minh 2 (10-02, at A2), an 3 (10-02, larger id).
insert into public.shifts (id, tenant_id, store_id, external_id, cashier_name, opened_at)
select v.id::uuid, v.tenant_id, v.store_id, v.external_id, v.cashier_name, v.opened_at::timestamptz
from fx cross join lateral (values
  ('aaaaaaaa-0000-4000-8000-000000035101', fx.tenant_a, fx.store_a1, 's351-1', 'lan@example.com', '2026-10-01 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035102', fx.tenant_a, fx.store_a1, 's351-2', 'Lan@Example.com', '2026-10-03 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035103', fx.tenant_a, fx.store_a1, 's351-3', 'minh@example.com', '2026-10-04 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035104', fx.tenant_a, fx.store_a1, 's351-4', '', '2026-09-20 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035105', fx.tenant_a, fx.store_a1, 's351-5', '   ', '2026-09-21 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035106', fx.tenant_a, fx.store_a1, 's351-6', null, '2026-09-22 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035108', fx.tenant_a, fx.store_a2, 's351-8', 'an@example.com', '2026-10-02 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035107', fx.tenant_a, fx.store_a2, 's351-7', 'minh@example.com', '2026-10-02 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035109', fx.tenant_b, fx.store_b1, 's351-9', 'other@example.com', '2026-09-01 01:00+00')
) as v (id, tenant_id, store_id, external_id, cashier_name, opened_at);

-- The outcome of one statement as one caller: ok:<first column> or error:<SQLSTATE>; always rolled back, the numbers it
-- gave too. The statement holds literals only (the caller runs it under its role, which cannot read the temp tables).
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
-- the numbers a caller is told for a tenant, as number=login by number then login, or the refusal
create function pg_temp.numbers_statement(p_tenant uuid) returns text language sql immutable as $$
  select format(
    $q$select coalesce(string_agg(n.cashier_number || '=' || n.cashier_name, ',' order by n.cashier_number, n.cashier_name collate "C"), '') from public.report_cashier_numbers(%L::uuid) as n$q$,
    p_tenant);
$$;
create function pg_temp.numbers_as(p_claims jsonb, p_role text, p_tenant uuid) returns text language sql as $$
  select pg_temp.as_caller(p_claims, p_role, pg_temp.numbers_statement(p_tenant));
$$;
create function pg_temp.numbers_of(p_user uuid, p_tenant uuid) returns text language sql as $$
  select pg_temp.numbers_as(pg_temp.session(p_user), 'authenticated', p_tenant);
$$;
-- the same, kept: the numbers given stay for the next tests
create function pg_temp.numbers_kept_as(p_claims jsonb, p_tenant uuid) returns text language plpgsql as $$
declare
  v_statement text := pg_temp.numbers_statement(p_tenant);
  v_value text;
begin
  perform set_config('request.jwt.claims', p_claims::text, true);
  perform set_config('role', 'authenticated', true);
  execute v_statement into v_value;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return v_value;
end;
$$;
create function pg_temp.numbers_kept(p_user uuid, p_tenant uuid) returns text language sql as $$
  select pg_temp.numbers_kept_as(pg_temp.session(p_user), p_tenant);
$$;
-- whether this session holds the tenant's numbering lock (pg_advisory_xact_lock on the function's bigint key)
create function pg_temp.holds_numbering_lock(p_tenant uuid) returns boolean language sql as $$
  select exists (
    select 1 from pg_catalog.pg_locks l
    where l.locktype = 'advisory'
      and l.pid = pg_backend_pid()
      and l.granted
      and l.objsubid = 1
      and ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended('app.cashier_numbers:' || p_tenant::text, 0)
  );
$$;

-- 1. Who asks, for tenant A (each call rolled back, so each numbers the tenant afresh) ----------------------------------

select is(pg_temp.numbers_of((select owner_u from fx), (select tenant_a from fx)),
  'ok:1=Lan@Example.com,1=lan@example.com,2=minh@example.com,3=an@example.com',
  'an owner with every store is told every spelling of every login, numbered by its first shift over both stores');
select is(pg_temp.numbers_of((select owner_a1_u from fx), (select tenant_a from fx)),
  'ok:1=Lan@Example.com,1=lan@example.com,2=minh@example.com',
  'an owner limited to A1 is told A1''s logins only, with the tenant''s numbers (minh 2, by its first shift at A2)');
select is(pg_temp.numbers_of((select manager_a1_u from fx), (select tenant_a from fx)),
  'ok:1=Lan@Example.com,1=lan@example.com,2=minh@example.com',
  'a manager limited to A1 is told the same, with the same numbers');
select is(pg_temp.numbers_of((select manager_a2_u from fx), (select tenant_a from fx)),
  'ok:2=minh@example.com,3=an@example.com',
  'a manager limited to A2 is told A2''s logins with the owner''s numbers, never 1 and 2');
select is(pg_temp.numbers_of((select viewer_u from fx), (select tenant_a from fx)),
  'ok:1=Lan@Example.com,1=lan@example.com,2=minh@example.com,3=an@example.com',
  'a viewer with every store is told every login');
select is(pg_temp.numbers_of((select staff_a1_u from fx), (select tenant_a from fx)),
  'ok:1=Lan@Example.com,1=lan@example.com,2=minh@example.com',
  'staff of A1 are told A1''s logins while the tenant shows staff all revenue (the default)');
select is(pg_temp.numbers_of((select publisher_u from fx), (select tenant_a from fx)), 'ok:',
  'a publisher reads no revenue, so no login');
select is(pg_temp.numbers_of((select outsider_u from fx), (select tenant_a from fx)), 'ok:',
  'a user with no membership is told nothing');
select is(pg_temp.numbers_of((select customer_u from fx), (select tenant_a from fx)), 'ok:',
  'a customer session is told nothing');
select is(pg_temp.numbers_of((select owner_b_u from fx), (select tenant_a from fx)), 'ok:',
  'another tenant''s owner is told nothing of tenant A');
select is(pg_temp.numbers_as('{"role": "authenticated"}'::jsonb, 'authenticated', (select tenant_a from fx)), 'ok:',
  'an authenticated role with no user is told nothing');
select is(pg_temp.numbers_as('{"role": "anon"}'::jsonb, 'anon', (select tenant_a from fx)), 'error:42501',
  'anon may not call it');
select is(pg_temp.numbers_as('{"role": "service_role"}'::jsonb, 'service_role', (select tenant_a from fx)), 'error:42501',
  'service_role may not call it');

update public.tenants set staff_revenue_visibility = 'none' where id = (select tenant_a from fx);
select is(pg_temp.numbers_of((select staff_a1_u from fx), (select tenant_a from fx)), 'ok:',
  'staff are told nothing once the tenant shows them no revenue');
update public.tenants set staff_revenue_visibility = 'all' where id = (select tenant_a from fx);

-- 2. What the answer holds ----------------------------------------------------------------------------------------------

select is(pg_temp.numbers_of((select owner_u from fx), (select tenant_b from fx)), 'ok:',
  'an owner of A asking for tenant B is told nothing');
select is(pg_temp.numbers_of((select owner_b_u from fx), (select tenant_b from fx)), 'ok:1=other@example.com',
  'tenant B''s owner is told B''s login, numbered in B from 1');
select is(pg_temp.numbers_of((select owner_u from fx), null), 'ok:', 'a null tenant answers no row');
select is(
  pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated', format(
    $q$select count(*)::text from public.report_cashier_numbers(%L::uuid) where btrim(cashier_name) = '' or cashier_name is null$q$,
    (select tenant_a from fx))),
  'ok:0', 'an empty, a blank and a missing cashier name are never answered');
select is((select count(*)::int from app.cashier_numbers where tenant_id in (select tenant_a from fx union all select tenant_b from fx)), 0,
  'a call rolled back keeps no number');

-- 2b. A refused caller numbers nothing (the third review, #2): kept calls, before any member numbers either tenant ------

select is(
  array[
    pg_temp.numbers_kept((select owner_u from fx), (select tenant_b from fx)),
    pg_temp.numbers_kept((select outsider_u from fx), (select tenant_a from fx)),
    pg_temp.numbers_kept((select customer_u from fx), (select tenant_a from fx)),
    pg_temp.numbers_kept((select owner_b_u from fx), (select tenant_a from fx)),
    pg_temp.numbers_kept((select publisher_u from fx), (select tenant_a from fx)),
    pg_temp.numbers_kept_as('{"role": "authenticated"}'::jsonb, (select tenant_a from fx))
  ],
  array['', '', '', '', '', ''],
  'kept calls of the owner of A for tenant B, an outsider, a customer, B''s owner, a publisher and no user are told nothing');
select is((select count(*)::int from app.cashier_numbers where tenant_id = (select tenant_b from fx)), 0,
  'the owner of A asking for tenant B numbers none of B''s logins (the stores read are A''s, never B''s)');
select is((select count(*)::int from app.cashier_numbers where tenant_id = (select tenant_a from fx)), 0,
  'a user with no membership, a customer, another tenant''s owner, a publisher and no user number none of A''s logins');
select ok(
  not pg_temp.holds_numbering_lock((select tenant_a from fx)) and not pg_temp.holds_numbering_lock((select tenant_b from fx)),
  'a refused caller takes no tenant''s numbering lock, so it cannot hold up a member''s numbering');

-- 3. The numbers kept -----------------------------------------------------------------------------------------------

select is(pg_temp.numbers_kept((select manager_a2_u from fx), (select tenant_a from fx)),
  '2=minh@example.com,3=an@example.com',
  'a manager limited to A2 asking first numbers the whole tenant, and is told A2''s logins');
select ok(
  pg_temp.holds_numbering_lock((select tenant_a from fx)) and not pg_temp.holds_numbering_lock((select tenant_b from fx)),
  'the call holds tenant A''s numbering lock, and only A''s, until its transaction ends: one caller numbers a tenant at a time');
select is(
  (select string_agg(cashier_number::text, ',' order by cashier_number) from app.cashier_numbers where tenant_id = (select tenant_a from fx)),
  '1,2,3',
  'the tenant''s three logins are kept, numbered 1 to 3, the case of one login folded into one number');
select is(pg_temp.numbers_of((select owner_u from fx), (select tenant_a from fx)),
  'ok:1=Lan@Example.com,1=lan@example.com,2=minh@example.com,3=an@example.com',
  'the owner then reads the numbers the manager''s call gave');
select is((select count(*)::int from app.cashier_numbers where tenant_id = (select tenant_b from fx)), 0,
  'tenant A''s call numbers no login of tenant B');

-- a backfill brings an older shift of a new login at A2 and an older shift of minh at A1; a new login opens a shift
insert into public.shifts (id, tenant_id, store_id, external_id, cashier_name, opened_at)
select v.id::uuid, v.tenant_id, v.store_id, v.external_id, v.cashier_name, v.opened_at::timestamptz
from fx cross join lateral (values
  ('aaaaaaaa-0000-4000-8000-000000035110', fx.tenant_a, fx.store_a2, 's351-10', 'cu@example.com', '2026-08-01 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035111', fx.tenant_a, fx.store_a1, 's351-11', 'MINH@example.com ', '2026-08-02 01:00+00'),
  ('aaaaaaaa-0000-4000-8000-000000035112', fx.tenant_a, fx.store_a1, 's351-12', 'moi@example.com', '2026-11-01 01:00+00')
) as v (id, tenant_id, store_id, external_id, cashier_name, opened_at);

select is(pg_temp.numbers_kept((select owner_a1_u from fx), (select tenant_a from fx)),
  '1=Lan@Example.com,1=lan@example.com,2=MINH@example.com ,2=minh@example.com,5=moi@example.com',
  'a backfilled login and a new one are numbered after the others by first shift (cu 4 at A2, moi 5), and an owner limited to A1 is told moi''s 5, not cu');
select is(pg_temp.numbers_of((select owner_u from fx), (select tenant_a from fx)),
  'ok:1=Lan@Example.com,1=lan@example.com,2=MINH@example.com ,2=minh@example.com,3=an@example.com,4=cu@example.com,5=moi@example.com',
  'nobody is renumbered: lan keeps 1 and minh 2 though older shifts came, a spelling of minh with capitals and a space takes minh''s');
select is(
  (select string_agg(cashier_number::text, ',' order by cashier_number) from app.cashier_numbers where tenant_id = (select tenant_a from fx)),
  '1,2,3,4,5',
  'a second call numbers nothing again: five logins, five numbers');

-- 4. The kept numbers ---------------------------------------------------------------------------------------------------

select is((select count(*)::int from app.cashier_numbers where login_digest !~ '^[0-9a-f]{64}$' or login_digest like '%@%'), 0,
  'the kept numbers hold a digest, never a login');
select is(
  (select n.cashier_number from app.cashier_numbers n
   where n.tenant_id = (select tenant_a from fx) and n.login_digest = app.cashier_login_digest(' LAN@example.com')),
  1, 'the digest folds case and spaces as the web does');
select is(app.cashier_login_digest('   '), null, 'a blank login has no digest');
select throws_ok(
  format('update app.cashier_numbers set cashier_number = 9 where tenant_id = %L and cashier_number = 1', (select tenant_a from fx)),
  '42501', 'a cashier keeps the number it was given', 'a number is never changed');
select throws_ok(
  format('delete from app.cashier_numbers where tenant_id = %L', (select tenant_a from fx)),
  '42501', 'a cashier keeps the number it was given', 'a number is never deleted while its tenant exists');
insert into public.tenants (id, slug, name, country_code)
values ('dddddddd-dddd-4ddd-8ddd-000000035103', 'cashiers-351-c', 'Synthetic tenant 351 C', 'VN');
insert into app.cashier_numbers (tenant_id, login_digest, cashier_number)
values ('dddddddd-dddd-4ddd-8ddd-000000035103', app.cashier_login_digest('c@example.com'), 1);
delete from public.tenants where id = 'dddddddd-dddd-4ddd-8ddd-000000035103';
select is((select count(*)::int from app.cashier_numbers where tenant_id = 'dddddddd-dddd-4ddd-8ddd-000000035103'), 0,
  'the deletion of the tenant removes its numbers');
select ok(
  not has_table_privilege('authenticated', 'app.cashier_numbers', 'select')
  and not has_table_privilege('anon', 'app.cashier_numbers', 'select')
  and not has_table_privilege('service_role', 'app.cashier_numbers', 'select')
  and not has_table_privilege('authenticated', 'app.cashier_numbers', 'insert'),
  'no API role reads or writes the kept numbers');

-- 5. The definition -----------------------------------------------------------------------------------------------------

select is((select prosecdef from pg_proc where oid = 'public.report_cashier_numbers(uuid)'::regprocedure), true,
  'security definer: it numbers over every shift of the tenant and answers the caller''s stores only');
select is((select proconfig from pg_proc where oid = 'public.report_cashier_numbers(uuid)'::regprocedure), array['search_path=""'],
  'an empty search_path');
select is((select provolatile::text from pg_proc where oid = 'public.report_cashier_numbers(uuid)'::regprocedure), 'v',
  'volatile: it keeps the numbers it gives, so PostgREST calls it by POST only');
select ok(
  (select position('pg_advisory_xact_lock' in p.prosrc) > 0
      and position('pg_advisory_xact_lock' in p.prosrc) < position('max(n.cashier_number)' in p.prosrc)
      and position('max(n.cashier_number)' in p.prosrc) < position('insert into app.cashier_numbers' in p.prosrc)
   from pg_proc p where p.oid = 'public.report_cashier_numbers(uuid)'::regprocedure),
  'the lock is taken before the highest number is read and the new numbers inserted, so two calls never give one number');
select ok(
  not has_function_privilege('anon', 'public.report_cashier_numbers(uuid)', 'execute')
  and not has_function_privilege('service_role', 'public.report_cashier_numbers(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.report_cashier_numbers(uuid)', 'execute')
  and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.report_cashier_numbers(uuid)'::regprocedure and a.grantee = 0)
  and to_regprocedure('public.report_cashier_logins(uuid)') is null,
  'authenticated alone may execute it, and report_cashier_logins is gone');

select * from finish();
rollback;
