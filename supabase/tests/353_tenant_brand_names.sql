-- Every member of a tenant reads its brands' display names (migration tenant_brand_names, follow-up E1 of the
-- 2026-12-01 triage): public.tenant_brand_names() answers tenant_id, brand_key and display_name of the brands of the
-- caller's tenants. Before it, a viewer read no brand (brands_select_for_managers) and the web named the tenant by
-- tenants.name, the legal entity.
-- Techniques: a decision table of the caller (owner, store-limited manager, staff of one store, viewer, publisher, a
-- member of two tenants, another tenant's owner, a user with no membership, a customer, an authenticated role with no
-- user, anon, service_role); isolation (another tenant's brand with the same key is never answered); the boundary of
-- what is answered (three columns, nothing of the table's other columns; the table's own policy unchanged, so a viewer
-- still reads no row of `brands` directly); a state transition (a rename is answered at once); error guessing (quotes
-- and an ampersand answered as data; no argument, so no tenant can be named); and the definition
-- (security definer, an empty search_path, stable, grants).
begin;
select plan(23);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000035301'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000035302'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000035301'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000035302'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000035301'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000035302'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000035303'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000035301'::uuid as brand_a1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000035302'::uuid as brand_a2,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000035303'::uuid as brand_b,
  'eeeeeeee-eeee-4eee-8eee-000000035301'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000035302'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000035303'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000035304'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000035305'::uuid as publisher_u,
  'eeeeeeee-eeee-4eee-8eee-000000035306'::uuid as both_u,
  'eeeeeeee-eeee-4eee-8eee-000000035307'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000035308'::uuid as outsider_u,
  'eeeeeeee-eeee-4eee-8eee-000000035309'::uuid as customer_u;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'brands-353-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.owner_u, '{}'::jsonb), (fx.manager_a1_u, '{}'::jsonb), (fx.staff_u, '{}'::jsonb), (fx.viewer_u, '{}'::jsonb),
  (fx.publisher_u, '{}'::jsonb), (fx.both_u, '{}'::jsonb), (fx.owner_b_u, '{}'::jsonb), (fx.outsider_u, '{}'::jsonb),
  (fx.customer_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a))
) as u (id, meta);
insert into public.tenants (id, slug, name, country_code)
select tenant_a, 'brands-353-a', 'Hộ kinh doanh mẫu 353', 'VN' from fx union all
select tenant_b, 'brands-353-b', 'Hộ kinh doanh khác 353', 'VN' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'brands-353-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'brands-353-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_a1, tenant_a, account_a, 't353-a1', 'tb-1', 'Synthetic store A1' from fx union all
select store_a2, tenant_a, account_a, 't353-a2', 'tb-2', 'Synthetic store A2' from fx union all
select store_b1, tenant_b, account_b, 't353-b1', 'tb-3', 'Synthetic store B1' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, manager_a1_u, 'manager', array[store_a1] from fx union all
select tenant_a, staff_u, 'staff', array[store_a1] from fx union all
select tenant_a, viewer_u, 'viewer', null from fx union all
select tenant_a, publisher_u, 'publisher', null from fx union all
select tenant_a, both_u, 'viewer', null from fx union all
select tenant_b, both_u, 'staff', array[store_b1] from fx union all
select tenant_b, owner_b_u, 'owner', null from fx;
-- brand-2 has the smaller id: the answer is ordered by key, not by id; tenant B reuses the key brand-1
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a2, tenant_a, 'brand-2', 'Synthetic brand A2 "quoted" &', array[store_a2] from fx union all
select brand_a1, tenant_a, 'brand-1', 'Synthetic brand A1', array[store_a1] from fx union all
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
-- what tenant_brand_names answers the caller, one 'brand_key=display_name' per row in the answer's order, tenants by
-- their slug's letter
create function pg_temp.names_as(p_claims jsonb, p_role text) returns text language sql as $$
  select pg_temp.as_caller(p_claims, p_role, $q$
    select coalesce(string_agg(case b.tenant_id when 'dddddddd-dddd-4ddd-8ddd-000000035301' then 'A:' when 'dddddddd-dddd-4ddd-8ddd-000000035302' then 'B:' else '?:' end
      || b.brand_key || '=' || b.display_name, ' | ' order by n), '')
    from public.tenant_brand_names() with ordinality as b (tenant_id, brand_key, display_name, n)$q$);
$$;
create function pg_temp.names_of(p_user uuid) returns text language sql as $$
  select pg_temp.names_as(pg_temp.session(p_user), 'authenticated');
$$;

-- 1. Who reads, and what ----------------------------------------------------------------------------------------------

select is(pg_temp.names_of((select viewer_u from fx)),
  'ok:A:brand-1=Synthetic brand A1 | A:brand-2=Synthetic brand A2 "quoted" &',
  'a viewer reads the display names of its tenant''s brands (E1: the table answers a viewer no brand)');
select is(pg_temp.names_of((select owner_u from fx)),
  'ok:A:brand-1=Synthetic brand A1 | A:brand-2=Synthetic brand A2 "quoted" &',
  'an owner reads them, ordered by key, not by id');
select is(pg_temp.names_of((select manager_a1_u from fx)),
  'ok:A:brand-1=Synthetic brand A1 | A:brand-2=Synthetic brand A2 "quoted" &',
  'a manager limited to A1 reads every brand of the tenant, the one of a store outside the scope too');
select is(pg_temp.names_of((select staff_u from fx)),
  'ok:A:brand-1=Synthetic brand A1 | A:brand-2=Synthetic brand A2 "quoted" &',
  'a staff member of A1 reads them');
select is(pg_temp.names_of((select publisher_u from fx)),
  'ok:A:brand-1=Synthetic brand A1 | A:brand-2=Synthetic brand A2 "quoted" &',
  'a publisher reads them');
select is(pg_temp.names_of((select both_u from fx)),
  'ok:A:brand-1=Synthetic brand A1 | A:brand-2=Synthetic brand A2 "quoted" & | B:brand-1=Synthetic brand B',
  'a member of two tenants reads the brands of both, by tenant');

-- 2. Isolation: nothing for a caller outside the tenant -----------------------------------------------------------------

select is(pg_temp.names_of((select owner_b_u from fx)), 'ok:B:brand-1=Synthetic brand B',
  'the other tenant''s owner reads its own brand only, never tenant A''s brand of the same key');
select is(pg_temp.names_of((select outsider_u from fx)), 'ok:', 'a user with no membership reads nothing');
select is(pg_temp.names_of((select customer_u from fx)), 'ok:', 'a customer of the tenant reads nothing');
select is(pg_temp.names_as('{"role": "authenticated"}'::jsonb, 'authenticated'), 'ok:',
  'an authenticated role with no user reads nothing');
select is(pg_temp.names_as('{"role": "anon"}'::jsonb, 'anon'), 'error:42501', 'anon may not call it');
select is(pg_temp.names_as('{"role": "service_role"}'::jsonb, 'service_role'), 'error:42501',
  'the service role, which has no membership, may not call it');

-- 3. The boundary of what is answered -----------------------------------------------------------------------------------

select is(pg_get_function_result('public.tenant_brand_names()'::regprocedure),
  'TABLE(tenant_id uuid, brand_key text, display_name text)',
  'three columns: the tenant, the neutral key and the display name, nothing else of a brand');
select is(pg_get_function_identity_arguments('public.tenant_brand_names()'::regprocedure), '',
  'no argument: a caller cannot name a tenant');
select is(pg_temp.as_caller(pg_temp.session((select viewer_u from fx)), 'authenticated',
    $q$select count(*)::text from public.brands$q$), 'ok:0',
  'the table''s policy is unchanged: a viewer still reads no row of brands directly');
select is(pg_temp.as_caller(pg_temp.session((select staff_u from fx)), 'authenticated',
    $q$select count(*)::text from public.brands$q$), 'ok:0',
  'nor does a staff member');
select is(pg_temp.as_caller(pg_temp.session((select manager_a1_u from fx)), 'authenticated',
    $q$select count(*)::text from public.brands$q$), 'ok:2',
  'a manager still reads the table, as before');
select is(pg_temp.as_caller(pg_temp.session((select viewer_u from fx)), 'authenticated',
    $q$select count(*)::text from public.tenant_brand_names() where display_name = 'Synthetic brand A2 "quoted" &'$q$), 'ok:1',
  'quotes and an ampersand are answered as stored, as data');

-- 4. A rename is answered at once ---------------------------------------------------------------------------------------

update public.brands set display_name = 'Synthetic brand A1 renamed' where id = (select brand_a1 from fx);
select is(pg_temp.names_of((select viewer_u from fx)),
  'ok:A:brand-1=Synthetic brand A1 renamed | A:brand-2=Synthetic brand A2 "quoted" &',
  'the viewer reads the owner''s new name at once');

-- 5. It writes nothing and is defined as documented ---------------------------------------------------------------------

select ok(
  (select p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""']
   from pg_proc p where p.oid = 'public.tenant_brand_names()'::regprocedure),
  'security definer, stable, with an empty search_path');
select ok(
  has_function_privilege('authenticated', 'public.tenant_brand_names()', 'execute')
  and not has_function_privilege('anon', 'public.tenant_brand_names()', 'execute')
  and not has_function_privilege('service_role', 'public.tenant_brand_names()', 'execute'),
  'executable by authenticated only');
select ok(
  not has_function_privilege('public', 'public.tenant_brand_names()', 'execute'),
  'not executable by PUBLIC');
select is(
  (select count(*)::integer from pg_policies where schemaname = 'public' and tablename = 'brands' and cmd = 'SELECT'),
  1,
  'the table keeps its one select policy (brands_select_for_managers)');

select * from finish();
rollback;
