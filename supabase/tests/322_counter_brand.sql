-- The counter's top bar names the brand of the store (migration counter_brand): public.counter_brand(p_store) answers
-- {display_name} of the brand that holds the store to an owner, manager or staff member whose scope holds it. The table
-- `brands` is readable by managers only, so this is the one way a staff member learns the name.
-- Techniques: a decision table of who may call at store A1 (owner with every store, owner and manager limited to A1,
-- staff of A1, viewer, publisher, a user with no membership, a customer, an authenticated role with no user, anon,
-- service_role); the store-scope boundary (a member of A1 at A2, a member of A2 at A1, a store shared by two brands);
-- another tenant (its owner at A1, A's owner at its store, the same brand key in both tenants, a store that does not
-- exist, a null store: all refused with the same code, so a caller cannot tell a foreign store from an absent one); a
-- store of no brand (null); boundary values of the name (1 and 80 characters, quotes and an ampersand returned as data); what
-- the answer holds (the display name and nothing else of the brand); and the definition (security definer, an empty
-- search_path, stable, grants).
begin;
select plan(43);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000032201'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000032202'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000032201'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000032202'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000032201'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000032202'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000032203'::uuid as store_shared,
  'ffffffff-ffff-4fff-8fff-000000032204'::uuid as store_none,
  'ffffffff-ffff-4fff-8fff-000000032205'::uuid as store_b1,
  'ffffffff-ffff-4fff-8fff-000000032299'::uuid as store_absent,
  -- brand X has the smaller id and the later key: the store they share answers the first by key, not by id
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032201'::uuid as brand_x,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032202'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032203'::uuid as brand_b,
  'eeeeeeee-eeee-4eee-8eee-000000032201'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000032202'::uuid as owner_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000032203'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000032204'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000032205'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000032206'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000032207'::uuid as staff_none_u,
  'eeeeeeee-eeee-4eee-8eee-000000032208'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000032209'::uuid as publisher_u,
  'eeeeeeee-eeee-4eee-8eee-000000032210'::uuid as outsider_u,
  'eeeeeeee-eeee-4eee-8eee-000000032211'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000032212'::uuid as customer_u;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'brand-322-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.owner_u, '{}'::jsonb), (fx.owner_a1_u, '{}'::jsonb), (fx.manager_u, '{}'::jsonb), (fx.manager_a1_u, '{}'::jsonb),
  (fx.staff_u, '{}'::jsonb), (fx.staff_a2_u, '{}'::jsonb), (fx.staff_none_u, '{}'::jsonb), (fx.viewer_u, '{}'::jsonb),
  (fx.publisher_u, '{}'::jsonb), (fx.outsider_u, '{}'::jsonb), (fx.owner_b_u, '{}'::jsonb),
  (fx.customer_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a))
) as u (id, meta);
insert into public.tenants (id, slug, name, country_code)
select tenant_a, 'brand-322-a', 'Hộ kinh doanh mẫu 322', 'VN' from fx union all select tenant_b, 'brand-322-b', 'Brand 322 B', 'VN' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'brand-322-a', 'Synthetic account A' from fx union all select account_b, tenant_b, 'mock', 'brand-322-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_a1, tenant_a, account_a, 't322-a1', 'cb-1', 'Synthetic store A1' from fx union all
select store_a2, tenant_a, account_a, 't322-a2', 'cb-2', 'Synthetic store A2' from fx union all
select store_shared, tenant_a, account_a, 't322-sh', 'cb-3', 'Synthetic shared store' from fx union all
select store_none, tenant_a, account_a, 't322-no', 'cb-4', 'Synthetic store of no brand' from fx union all
select store_b1, tenant_b, account_b, 't322-b1', 'cb-5', 'Synthetic store B1' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, owner_a1_u, 'owner', array[store_a1] from fx union all
select tenant_a, manager_u, 'manager', null from fx union all
select tenant_a, manager_a1_u, 'manager', array[store_a1] from fx union all
select tenant_a, staff_u, 'staff', array[store_a1] from fx union all
select tenant_a, staff_a2_u, 'staff', array[store_a2, store_shared] from fx union all
select tenant_a, staff_none_u, 'staff', array[store_none] from fx union all
select tenant_a, viewer_u, 'viewer', null from fx union all
select tenant_a, publisher_u, 'publisher', null from fx union all
select tenant_b, owner_b_u, 'owner', null from fx;
-- the same key in both tenants; brand X holds the shared store with brand A
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_x, tenant_a, 'brand-2', 'Synthetic brand X', array[store_shared] from fx union all
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2, store_shared] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;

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
-- the display name the user is told for a store, or the refusal
create function pg_temp.name_at(p_user uuid, p_store uuid) returns text language sql as $$
  select pg_temp.as_caller(pg_temp.session(p_user), 'authenticated',
    format($q$select public.counter_brand(%L) ->> 'display_name'$q$, p_store));
$$;
create function pg_temp.name_as(p_claims jsonb, p_role text, p_store uuid) returns text language sql as $$
  select pg_temp.as_caller(p_claims, p_role, format($q$select public.counter_brand(%L) ->> 'display_name'$q$, p_store));
$$;

-- 1. Who may call, at store A1 of brand A -----------------------------------------------------------------------------

select is(pg_temp.name_at((select owner_u from fx), (select store_a1 from fx)), 'ok:Synthetic brand A', 'an owner with every store is told the brand''s name');
select is(pg_temp.name_at((select owner_a1_u from fx), (select store_a1 from fx)), 'ok:Synthetic brand A', 'an owner limited to A1 is told it at A1');
select is(pg_temp.name_at((select manager_u from fx), (select store_a1 from fx)), 'ok:Synthetic brand A', 'a manager with every store is told it');
select is(pg_temp.name_at((select manager_a1_u from fx), (select store_a1 from fx)), 'ok:Synthetic brand A', 'a manager limited to A1 is told it at A1');
select is(pg_temp.name_at((select staff_u from fx), (select store_a1 from fx)), 'ok:Synthetic brand A', 'a staff member of A1 is told it, though the table brands is not theirs to read');
select is(pg_temp.name_at((select viewer_u from fx), (select store_a1 from fx)), 'error:42501', 'a viewer is refused');
select is(pg_temp.name_at((select publisher_u from fx), (select store_a1 from fx)), 'error:42501', 'a publisher is refused');
select is(pg_temp.name_at((select outsider_u from fx), (select store_a1 from fx)), 'error:42501', 'a user with no membership is refused');
select is(pg_temp.name_at((select customer_u from fx), (select store_a1 from fx)), 'error:42501', 'a customer session is refused');
select is(pg_temp.name_as('{"role": "authenticated"}'::jsonb, 'authenticated', (select store_a1 from fx)), 'error:42501', 'an authenticated role with no user (signed out) is refused');
select is(pg_temp.name_as('{"role": "anon"}'::jsonb, 'anon', (select store_a1 from fx)), 'error:42501', 'anon may not call it at all');
select is(pg_temp.name_as('{"role": "service_role"}'::jsonb, 'service_role', (select store_a1 from fx)), 'error:42501', 'service_role may not call it either');

-- 2. The store scope ---------------------------------------------------------------------------------------------------

select is(pg_temp.name_at((select manager_a1_u from fx), (select store_a2 from fx)), 'error:42501', 'a manager limited to A1 is refused at A2');
select is(pg_temp.name_at((select owner_a1_u from fx), (select store_a2 from fx)), 'error:42501', 'an owner limited to A1 is refused at A2');
select is(pg_temp.name_at((select staff_u from fx), (select store_a2 from fx)), 'error:42501', 'a staff member of A1 is refused at A2');
select is(pg_temp.name_at((select staff_a2_u from fx), (select store_a1 from fx)), 'error:42501', 'a staff member of A2 is refused at A1');
select is(pg_temp.name_at((select staff_a2_u from fx), (select store_a2 from fx)), 'ok:Synthetic brand A', 'a staff member of A2 is told it at A2');
select is(pg_temp.name_at((select owner_u from fx), (select store_a2 from fx)), 'ok:Synthetic brand A', 'an owner with every store is told it at A2 too');
select is(pg_temp.name_at((select staff_a2_u from fx), (select store_shared from fx)), 'ok:Synthetic brand A', 'a store two brands hold answers the first by key (brand-1), not the one with the smaller id');

-- 3. Another tenant, a store that does not exist ----------------------------------------------------------------------

select is(pg_temp.name_at((select owner_b_u from fx), (select store_a1 from fx)), 'error:42501', 'another tenant''s owner is refused at A1');
select is(pg_temp.name_at((select owner_u from fx), (select store_b1 from fx)), 'error:42501', 'A''s owner is refused at the other tenant''s store');
select is(pg_temp.name_at((select owner_b_u from fx), (select store_b1 from fx)), 'ok:Synthetic brand B', 'the other tenant''s owner is told its own brand''s name, though both brands have the key brand-1');
select is(pg_temp.name_at((select owner_u from fx), (select store_absent from fx)), 'error:42501', 'a store that does not exist is refused with the same code as a foreign one');
select is(pg_temp.name_as(pg_temp.session((select owner_u from fx)), 'authenticated', null), 'error:42501', 'a null store is refused with the same code');

-- 4. A store of no brand -----------------------------------------------------------------------------------------------

select is(pg_temp.name_at((select owner_u from fx), (select store_none from fx)), 'ok:null', 'a store of no brand answers null for an owner');
select is(pg_temp.name_at((select staff_none_u from fx), (select store_none from fx)), 'ok:null', 'and for the staff member of that store');
select is(
  pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated', format($q$select (public.counter_brand(%L) is null)::text$q$, (select store_none from fx))),
  'ok:true',
  'the answer is a null, not an object with an empty name');

-- 5. What the answer holds ---------------------------------------------------------------------------------------------

select is(
  pg_temp.as_caller(pg_temp.session((select staff_u from fx)), 'authenticated',
    format($q$select string_agg(k, ',' order by k) from jsonb_object_keys(public.counter_brand(%L)) k$q$, (select store_a1 from fx))),
  'ok:display_name',
  'the answer holds the display name and nothing else of the brand (no key, no stores, no Zalo rows)');
select is(
  pg_temp.as_caller(pg_temp.session((select staff_u from fx)), 'authenticated', 'select count(*)::text from public.brands'),
  'ok:0',
  'a staff member reads no row of the table brands (why the counter needs the function)');
select ok(
  (select count(*) from public.brands where tenant_id = (select tenant_a from fx)) = 2,
  'the calls above wrote nothing: tenant A still has its two brands');

update public.brands set display_name = 'Synthetic brand A, renamed' where id = (select brand_a from fx);
select is(pg_temp.name_at((select staff_u from fx), (select store_a1 from fx)), 'ok:Synthetic brand A, renamed', 'the owner''s edit shows at the next call, for a staff member');
-- since ADR-081 a brand name holds no < or > (brands_display_name_plain), so the name of quotes and an ampersand stands in
update public.brands set display_name = 'Trà & ''quote'' "x" onerror=alert(1)' where id = (select brand_a from fx);
select is(pg_temp.name_at((select staff_u from fx), (select store_a1 from fx)), 'ok:Trà & ''quote'' "x" onerror=alert(1)', 'a name with quotes, an ampersand and script-like words is answered as it is stored: data, never changed');
update public.brands set display_name = repeat('Đ', 80) where id = (select brand_a from fx);
select is(
  pg_temp.as_caller(pg_temp.session((select staff_u from fx)), 'authenticated',
    format($q$select char_length(public.counter_brand(%L) ->> 'display_name')::text$q$, (select store_a1 from fx))),
  'ok:80',
  'an 80-character name (the longest the table allows) is answered whole');
update public.brands set display_name = 'B' where id = (select brand_a from fx);
select is(pg_temp.name_at((select staff_u from fx), (select store_a1 from fx)), 'ok:B', 'a one-character name is answered');
select throws_ok(format($q$update public.brands set display_name = %L where id = %L$q$, 'Brand' || U&'\200B' || 'A', (select brand_a from fx)), '23514', null,
  'the table refuses a brand name holding a zero-width space, whoever writes it (brands_display_name_plain)');

-- 6. The definition ----------------------------------------------------------------------------------------------------

select ok(
  (select p.prosecdef and p.provolatile = 's' and coalesce(array_to_string(p.proconfig, ',') ~ 'search_path=(""|)$', false)
   from pg_proc p where p.oid = 'public.counter_brand(uuid)'::regprocedure),
  'public.counter_brand is stable, security definer and pins an empty search_path');
select ok(
  (select p.prosecdef and p.provolatile = 's' and coalesce(array_to_string(p.proconfig, ',') ~ 'search_path=(""|)$', false)
   from pg_proc p where p.oid = 'app.counter_brand(uuid)'::regprocedure),
  'app.counter_brand is stable, security definer and pins an empty search_path');
select ok(
  has_function_privilege('authenticated', 'public.counter_brand(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.counter_brand(uuid)', 'execute')
  and not has_function_privilege('service_role', 'public.counter_brand(uuid)', 'execute'),
  'only the authenticated role may execute public.counter_brand');
select ok(
  not has_function_privilege('authenticated', 'app.counter_brand(uuid)', 'execute')
  and not has_function_privilege('anon', 'app.counter_brand(uuid)', 'execute')
  and not has_function_privilege('service_role', 'app.counter_brand(uuid)', 'execute'),
  'no API role may execute app.counter_brand');
select is(
  (select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'counter_brand'),
  1,
  'there is one public.counter_brand, with one signature');
select is(
  (select pg_get_function_result('public.counter_brand(uuid)'::regprocedure)),
  'jsonb',
  'it answers jsonb');
select is(
  (select pg_get_function_arguments('public.counter_brand(uuid)'::regprocedure)),
  'p_store uuid',
  'it takes the store as p_store');
select ok(
  (select obj_description('public.counter_brand(uuid)'::regprocedure, 'pg_proc') is not null and obj_description('app.counter_brand(uuid)'::regprocedure, 'pg_proc') is not null),
  'both functions are commented');

select * from finish();
rollback;
