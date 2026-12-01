-- The owner's display names (ADR-081), setting them: owner_set_store_name and owner_set_brand_name, the rule of a
-- name, the log of every change and who reads it, manager_store_info's two names and its can_name_* switches, and the
-- direct table writes (the CHECKs for every writer, the closed column of stores, the web's brand policy).
-- Techniques: decision tables of the caller (owner of every store, owner of the brand's stores only, owner of one
-- store, manager, store manager, staff, viewer, publisher, a login with no membership, another tenant's owner, a
-- customer session, no session, anon, service_role) for each setter; tenant and store isolation (an unknown or foreign
-- store or brand refused with the one code); equivalence partitions and boundary values of a name (0, 1, 80 and 81
-- characters, spaces around 80, one line, C0 and C1 control characters, line and paragraph separators, bidirectional
-- controls, < and >, quotes, an ampersand and SQL-like text kept as data, NFD made NFC); 22023 before any lookup; state
-- transitions of a store's name (none -> set -> same (unchanged) -> renamed -> cleared -> cleared again -> set) and of
-- a brand's (set -> same -> refused clear -> renamed); the log written once per real change by any path (the setters,
-- the web's table write, a write without a session) and never for a refusal, a replay or an iPOS rename; error guessing
-- on the log (update, delete, truncate, writes through the API, a deleted login, a deleted store or tenant) and on who
-- reads it.
begin;
select plan(158);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-0000000343a1'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-0000000343b1'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-0000000343a1'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-0000000343b1'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-0000000343a1'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-0000000343a2'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-0000000343a3'::uuid as store_a3,
  'ffffffff-ffff-4fff-8fff-0000000343b1'::uuid as store_b1,
  'ffffffff-ffff-4fff-8fff-0000000343ff'::uuid as store_absent,
  'bbbbbbbb-bbbb-4bbb-8bbb-0000000343a1'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-0000000343b1'::uuid as brand_b,
  'bbbbbbbb-bbbb-4bbb-8bbb-0000000343ff'::uuid as brand_absent,
  '99999999-9999-4999-8999-0000000343a1'::uuid as app_a,
  'eeeeeeee-eeee-4eee-8eee-000000034301'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000034302'::uuid as owner_a12_u,
  'eeeeeeee-eeee-4eee-8eee-000000034303'::uuid as owner_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000034304'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000034305'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000034306'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000034307'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000034308'::uuid as publisher_u,
  'eeeeeeee-eeee-4eee-8eee-000000034309'::uuid as outsider_u,
  'eeeeeeee-eeee-4eee-8eee-000000034310'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000034311'::uuid as cust_u;

-- Tenant A: brand A over stores A1 and A2, store A3 of no brand (A2 already carries an owner's name); tenant B: brand B
-- over store B1. The iPOS names start "Synthetic till", the owner's names "Quán" or "Thương hiệu".
insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'names-343-' || right(u.id::text, 4) || '@example.com',
  case when u.id = fx.cust_u then jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a) else '{}'::jsonb end
from fx cross join lateral unnest(array[fx.owner_u, fx.owner_a12_u, fx.owner_a1_u, fx.manager_u, fx.manager_a1_u, fx.staff_u, fx.viewer_u,
  fx.publisher_u, fx.outsider_u, fx.owner_b_u, fx.cust_u]) as u (id);
insert into public.tenants (id, slug, name)
select tenant_a, 'names-343-a', 'Hộ kinh doanh mẫu 343' from fx union all
select tenant_b, 'names-343-b', 'Hộ kinh doanh khác 343' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'names-343-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'names-343-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, display_name)
select s.id, s.tenant, s.account, s.ext, s.code, s.name, s.display_name
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 'n343-a1', 'na-1', 'Synthetic till A1', null::text),
  (fx.store_a2, fx.tenant_a, fx.account_a, 'n343-a2', 'na-2', 'Synthetic till A2', 'Quán A2 cũ'),
  (fx.store_a3, fx.tenant_a, fx.account_a, 'n343-a3', 'na-3', 'Synthetic till A3', null),
  (fx.store_b1, fx.tenant_b, fx.account_b, 'n343-b1', 'nb-1', 'Synthetic till B1', null)
) as s (id, tenant, account, ext, code, name, display_name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select fx.tenant_a, m.user_id, m.role::public.tenant_role, m.store_ids
from fx cross join lateral (values
  (fx.owner_u, 'owner', null::uuid[]), (fx.owner_a12_u, 'owner', array[fx.store_a1, fx.store_a2]), (fx.owner_a1_u, 'owner', array[fx.store_a1]),
  (fx.manager_u, 'manager', null), (fx.manager_a1_u, 'manager', array[fx.store_a1]), (fx.staff_u, 'staff', array[fx.store_a1]),
  (fx.viewer_u, 'viewer', null), (fx.publisher_u, 'publisher', null)
) as m (user_id, role, store_ids)
union all
select tenant_b, owner_b_u, 'owner', null from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-343-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-343-1', cust_u from fx;

-- Helpers. The outcome of one statement as one caller: ok:<first column> or error:<SQLSTATE>; as_caller always rolls
-- back (each row of a decision table starts from the same state), run keeps what the statement did. A statement holds
-- literals only: the API roles cannot read the temp tables.
create function pg_temp.session(p_user uuid) returns jsonb language sql stable as $$
  select jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce((select jsonb_build_object('kind', 'customer', 'tenant_id', l.tenant_id) from app.customer_logins l where l.user_id = p_user), '{}'::jsonb));
$$;
create function pg_temp.as_caller(p_claims jsonb, p_role text, p_statement text) returns text language plpgsql as $$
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
create function pg_temp.run(p_user uuid, p_statement text) returns text language plpgsql as $$
declare
  v_value text;
begin
  perform set_config('request.jwt.claims', pg_temp.session(p_user)::text, true);
  begin
    execute 'set local role authenticated';
    execute p_statement into v_value;
    v_value := 'ok:' || coalesce(v_value, 'null');
  exception when others then
    v_value := 'error:' || sqlstate;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return v_value;
end;
$$;
-- the setters as SQL: the state and the owner's name the answer holds
create function pg_temp.store_sql(p_store uuid, p_name text) returns text language sql immutable as $$
  select format($q$select (r ->> 'state') || ':' || coalesce(r -> 'store' ->> 'display_name', 'null') from public.owner_set_store_name(%L::uuid, %L::text) r$q$, p_store, p_name);
$$;
create function pg_temp.brand_sql(p_brand uuid, p_name text) returns text language sql immutable as $$
  select format($q$select (r ->> 'state') || ':' || (r -> 'brand' ->> 'display_name') from public.owner_set_brand_name(%L::uuid, %L::text) r$q$, p_brand, p_name);
$$;
create function pg_temp.try_store(p_user uuid, p_store uuid, p_name text) returns text language sql as $$
  select pg_temp.as_caller(pg_temp.session(p_user), 'authenticated', pg_temp.store_sql(p_store, p_name));
$$;
create function pg_temp.try_brand(p_user uuid, p_brand uuid, p_name text) returns text language sql as $$
  select pg_temp.as_caller(pg_temp.session(p_user), 'authenticated', pg_temp.brand_sql(p_brand, p_name));
$$;
create function pg_temp.log_count() returns integer language sql stable as $$
  select count(*)::integer from public.display_name_changes c where c.tenant_id in (select tenant_a from fx union all select tenant_b from fx);
$$;
create function pg_temp.who(p_user uuid) returns text language sql stable as $$
  select case p_user when fx.owner_u then 'owner' when fx.owner_a12_u then 'owner_a12' when fx.owner_a1_u then 'owner_a1' when fx.owner_b_u then 'owner_b' end
  from fx;
$$;
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;

-- 1. Who names a store (a decision table of the caller at store A1; every call rolled back) ---------------------------

select is(pg_temp.try_store((select owner_u from fx), (select store_a1 from fx), 'Quán A1'), 'ok:saved:Quán A1', 'an owner of every store names a store');
select is(pg_temp.try_store((select owner_a12_u from fx), (select store_a1 from fx), 'Quán A1'), 'ok:saved:Quán A1', 'an owner of the brand''s two stores names A1');
select is(pg_temp.try_store((select owner_a1_u from fx), (select store_a1 from fx), 'Quán A1'), 'ok:saved:Quán A1', 'an owner of A1 only names A1');
select is(pg_temp.try_store((select manager_u from fx), (select store_a1 from fx), 'Quán A1'), 'error:42501', 'a manager of every store is refused');
select is(pg_temp.try_store((select manager_a1_u from fx), (select store_a1 from fx), 'Quán A1'), 'error:42501', 'the store''s own manager is refused');
select is(pg_temp.try_store((select staff_u from fx), (select store_a1 from fx), 'Quán A1'), 'error:42501', 'a staff member of the store is refused');
select is(pg_temp.try_store((select viewer_u from fx), (select store_a1 from fx), 'Quán A1'), 'error:42501', 'a viewer is refused');
select is(pg_temp.try_store((select publisher_u from fx), (select store_a1 from fx), 'Quán A1'), 'error:42501', 'a publisher is refused');
select is(pg_temp.try_store((select outsider_u from fx), (select store_a1 from fx), 'Quán A1'), 'error:42501', 'a login with no membership is refused');
select is(pg_temp.try_store((select owner_b_u from fx), (select store_a1 from fx), 'Quán A1'), 'error:42501', 'another tenant''s owner is refused');
select is(pg_temp.try_store((select cust_u from fx), (select store_a1 from fx), 'Quán A1'), 'error:42501', 'a customer session of the brand is refused');
select is(pg_temp.as_caller('{"role": "authenticated"}'::jsonb, 'authenticated', pg_temp.store_sql((select store_a1 from fx), 'Quán A1')), 'error:42501',
  'an authenticated role without a user (signed out) is refused');
select is(pg_temp.as_caller('{"role": "anon"}'::jsonb, 'anon', pg_temp.store_sql((select store_a1 from fx), 'Quán A1')), 'error:42501', 'anon may not call it');
select is(pg_temp.as_caller('{"role": "service_role"}'::jsonb, 'service_role', pg_temp.store_sql((select store_a1 from fx), 'Quán A1')), 'error:42501',
  'service_role may not call it either');

-- the store scope and the tenant
select is(pg_temp.try_store((select owner_a1_u from fx), (select store_a2 from fx), 'Quán A2'), 'error:42501', 'an owner of A1 only is refused at A2');
select is(pg_temp.try_store((select owner_u from fx), (select store_b1 from fx), 'Quán B1'), 'error:42501', 'tenant A''s owner is refused at tenant B''s store');
select is(pg_temp.try_store((select owner_b_u from fx), (select store_b1 from fx), 'Quán B1'), 'ok:saved:Quán B1', 'tenant B''s owner names their own store');
select is(pg_temp.try_store((select owner_u from fx), (select store_absent from fx), 'Quán'), 'error:42501', 'a store that does not exist is refused with the code of a foreign one');
select is(pg_temp.try_store((select owner_u from fx), null, 'Quán'), 'error:22023', 'no store is malformed');
select is(pg_temp.try_store((select owner_u from fx), (select store_a3 from fx), 'Quán A3'), 'ok:saved:Quán A3', 'a store of no brand is named by an owner too');
select is(pg_temp.try_store((select staff_u from fx), (select store_a1 from fx), repeat('a', 81)), 'error:22023',
  'a malformed name is refused 22023 before anything is looked up, even for a caller who may not name the store');
select is(pg_temp.try_store((select outsider_u from fx), (select store_absent from fx), 'a<b'), 'error:22023', 'and for a store that does not exist');

-- 2. Who names the brand (a decision table at brand A, over A1 and A2) ---------------------------------------------------

select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), 'Thương hiệu A'), 'ok:saved:Thương hiệu A', 'an owner of every store names the brand');
select is(pg_temp.try_brand((select owner_a12_u from fx), (select brand_a from fx), 'Thương hiệu A'), 'ok:saved:Thương hiệu A', 'an owner of every store of the brand names it');
select is(pg_temp.try_brand((select owner_a1_u from fx), (select brand_a from fx), 'Thương hiệu A'), 'error:42501', 'an owner of one of its two stores is refused');
select is(pg_temp.try_brand((select manager_u from fx), (select brand_a from fx), 'Thương hiệu A'), 'error:42501', 'a manager of every store is refused');
select is(pg_temp.try_brand((select staff_u from fx), (select brand_a from fx), 'Thương hiệu A'), 'error:42501', 'staff are refused');
select is(pg_temp.try_brand((select viewer_u from fx), (select brand_a from fx), 'Thương hiệu A'), 'error:42501', 'a viewer is refused');
select is(pg_temp.try_brand((select cust_u from fx), (select brand_a from fx), 'Thương hiệu A'), 'error:42501', 'a customer session is refused');
select is(pg_temp.try_brand((select owner_b_u from fx), (select brand_a from fx), 'Thương hiệu A'), 'error:42501', 'another tenant''s owner is refused');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_b from fx), 'Thương hiệu B'), 'error:42501', 'tenant A''s owner is refused at tenant B''s brand of the same key');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_absent from fx), 'Thương hiệu'), 'error:42501', 'a brand that does not exist is refused like a foreign one');
select is(pg_temp.try_brand((select owner_u from fx), null, 'Thương hiệu'), 'error:22023', 'no brand is malformed');
select is(pg_temp.as_caller('{"role": "authenticated"}'::jsonb, 'authenticated', pg_temp.brand_sql((select brand_a from fx), 'Thương hiệu A')), 'error:42501',
  'a call without a user is refused');
select is(pg_temp.as_caller('{"role": "anon"}'::jsonb, 'anon', pg_temp.brand_sql((select brand_a from fx), 'Thương hiệu A')), 'error:42501', 'anon may not call it');
select is(pg_temp.as_caller('{"role": "service_role"}'::jsonb, 'service_role', pg_temp.brand_sql((select brand_a from fx), 'Thương hiệu A')), 'error:42501',
  'nor service_role');

-- 3. The rule of a name (equivalence partitions and boundaries; the owner at A2, which holds "Quán A2 cũ"; rolled back) --

create temp table cases (n serial, name text, expected text, label text);
insert into cases (name, expected, label) values
  ('A', 'ok:saved:A', 'one character is a name'),
  (repeat('Đ', 80), 'ok:saved:' || repeat('Đ', 80), 'eighty characters of two bytes each are a name (characters, not bytes)'),
  (repeat('Đ', 81), 'error:22023', 'eighty-one characters are refused'),
  ('  ' || repeat('a', 80) || '  ', 'ok:saved:' || repeat('a', 80), 'spaces around eighty characters are trimmed first, so the name is kept'),
  ('', 'ok:saved:null', 'an empty name clears the owner''s name'),
  ('   ', 'ok:saved:null', 'a name of spaces only clears it too'),
  (null, 'ok:saved:null', 'null clears it'),
  ('Quán' || chr(10) || 'A2', 'error:22023', 'a line feed is refused (one line)'),
  ('Quán' || chr(13) || 'A2', 'error:22023', 'a carriage return is refused'),
  ('Quán' || chr(9) || 'A2', 'error:22023', 'a tab is refused'),
  ('Quán' || U&'\2028' || 'A2', 'error:22023', 'a line separator is refused'),
  ('Quán' || U&'\2029' || 'A2', 'error:22023', 'a paragraph separator is refused'),
  ('Quán' || U&'\0085' || 'A2', 'error:22023', 'a next-line control (C1) is refused'),
  ('Quán' || chr(27) || '[31mA2', 'error:22023', 'an escape sequence is refused'),
  ('Quán' || chr(127) || 'A2', 'error:22023', 'a delete character is refused'),
  ('Quán ' || U&'\202E' || '2A', 'error:22023', 'a right-to-left override is refused'),
  ('Quán ' || U&'\200F' || 'A2', 'error:22023', 'a right-to-left mark is refused'),
  ('Quán ' || U&'\2066' || 'A2' || U&'\2069', 'error:22023', 'a left-to-right isolate is refused'),
  ('Quán ' || U&'\061C' || 'A2', 'error:22023', 'an Arabic letter mark, the bidirectional mark that was missing from the rule, is refused'),
  ('Quán' || U&'\200B' || 'A2', 'error:22023', 'a zero-width space is refused (two names would look the same)'),
  ('Quán' || U&'\2060' || 'A2', 'error:22023', 'a word joiner is refused'),
  (U&'\FEFF' || 'Quán A2', 'error:22023', 'a zero-width no-break space (a byte order mark) is refused, also where a trim does not see it'),
  ('Quán A2 ' || U&'\+01F468\200D\+01F373', 'ok:saved:Quán A2 ' || U&'\+01F468\200D\+01F373', 'an emoji joined by a zero-width joiner is kept'),
  ('<b>Quán A2</b>', 'error:22023', 'markup is refused (the Zalo templates use <store_name>)'),
  ('Quán > A2', 'error:22023', 'a lone > is refused'),
  ('Trà & ''Cà phê'' "A2"', 'ok:saved:Trà & ''Cà phê'' "A2"', 'quotes and an ampersand are kept as typed, as data'),
  ('x''); drop table public.stores; --', 'ok:saved:x''); drop table public.stores; --', 'text that looks like SQL is stored as data and runs nothing'),
  ('Quán A2 ☕ 2', 'ok:saved:Quán A2 ☕ 2', 'symbols are kept');
select is(pg_temp.try_store((select owner_u from fx), (select store_a2 from fx), c.name), c.expected, c.label) from cases c order by c.n;
select is(pg_temp.try_store((select owner_u from fx), (select store_a2 from fx), normalize('Quán Ánh Dương', nfd)), 'ok:saved:' || normalize('Quán Ánh Dương', nfc),
  'a name typed in decomposed form (NFD) is stored composed (NFC)');
select ok(normalize('Quán Ánh Dương', nfd) <> normalize('Quán Ánh Dương', nfc), 'the decomposed and composed forms differ, so the case above tests something');
select is((select pg_temp.log_count()) || '/' || (select display_name from public.stores where id = (select store_a2 from fx)), '0/Quán A2 cũ',
  'none of the calls above stayed: no log row, the name unchanged');

-- the brand: the same rule, but a brand keeps one name
select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), ''), 'error:22023', 'a brand''s name cannot be cleared with an empty text');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), '   '), 'error:22023', 'nor with spaces');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), null), 'error:22023', 'nor with null');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), 'B'), 'ok:saved:B', 'one character is a brand name');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), repeat('Ư', 80)), 'ok:saved:' || repeat('Ư', 80), 'eighty characters are a brand name');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), repeat('Ư', 81)), 'error:22023', 'eighty-one are refused');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), 'Thương hiệu' || chr(10) || 'A'), 'error:22023', 'a brand name on two lines is refused');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), '<script>x</script>'), 'error:22023', 'markup in a brand name is refused');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), 'A ' || U&'\202E'), 'error:22023', 'a bidirectional control in a brand name is refused');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), 'A' || U&'\061C' || 'B'), 'error:22023', 'and an Arabic letter mark');
select is(pg_temp.try(format($q$update public.stores set display_name = 'Quán' || U&'\061C' || 'A1' where id = %L$q$, (select store_a1 from fx))), '23514',
  'the table refuses the letter mark in a store''s name whoever writes it');
select is(pg_temp.try_brand((select owner_u from fx), (select brand_a from fx), '  Thương hiệu A  '), 'ok:saved:Thương hiệu A', 'a brand name is trimmed');

-- the same rule holds for every writer: the table CHECKs (as the database owner, as the sync or an import would write)
select is(pg_temp.try(format($q$update public.stores set display_name = repeat('a', 81) where id = %L$q$, (select store_a1 from fx))), '23514',
  'the table refuses an owner''s store name of 81 characters, whoever writes it');
select is(pg_temp.try(format($q$update public.stores set display_name = '' where id = %L$q$, (select store_a1 from fx))), '23514',
  'and an empty one (null is "none")');
select is(pg_temp.try(format($q$update public.stores set display_name = 'a<b' where id = %L$q$, (select store_a1 from fx))), '23514', 'and markup');
select is(pg_temp.try(format($q$update public.stores set display_name = 'a' || chr(10) || 'b' where id = %L$q$, (select store_a1 from fx))), '23514', 'and two lines');
select is(pg_temp.try(format($q$update public.brands set display_name = 'a>b' where id = %L$q$, (select brand_a from fx))), '23514',
  'the brand''s new check refuses markup on the next write of the row');
select is(pg_temp.try(format($q$update public.brands set display_name = ' Thương hiệu A' where id = %L$q$, (select brand_a from fx))), '23514',
  'and a name that is not trimmed');

-- 4. The API's direct writes: the store's column is closed, the brand keeps the web's owner-only policy ------------------

select is(pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated',
  format($q$update public.stores set display_name = 'Quán' where id = %L returning 1$q$, (select store_a1 from fx))), 'error:42501',
  'an owner cannot write a store''s display_name directly (no column grant: the function is the one path)');
select is(pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated',
  format($q$update public.stores set name = 'Quán' where id = %L returning 1$q$, (select store_a1 from fx))), 'error:42501',
  'nor the iPOS name, which is the sync''s');
select is(pg_temp.as_caller(pg_temp.session((select manager_u from fx)), 'authenticated',
  format($q$update public.stores set display_name = 'Quán' where id = %L returning 1$q$, (select store_a1 from fx))), 'error:42501',
  'nor can a manager');
select is(pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated',
  format($q$insert into public.stores (tenant_id, pos_account_id, external_id, name, display_name) values (%L, %L, 'n343-x', 'X', 'Quán X') returning 1$q$,
    (select tenant_a from fx), (select account_a from fx))), 'error:42501',
  'nor insert a store carrying one');
select is(pg_temp.as_caller(pg_temp.session((select owner_a1_u from fx)), 'authenticated',
  format($q$with u as (update public.brands set display_name = 'Thương hiệu web' where id = %L returning 1) select count(*)::text from u$q$, (select brand_a from fx))), 'ok:0',
  'the web''s brand policy lets no store-limited owner rename the brand');
select is(pg_temp.as_caller(pg_temp.session((select manager_u from fx)), 'authenticated',
  format($q$with u as (update public.brands set display_name = 'Thương hiệu web' where id = %L returning 1) select count(*)::text from u$q$, (select brand_a from fx))), 'ok:0',
  'nor a manager');
select is(pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated',
  format($q$update public.brands set display_name = 'Thương <hiệu>' where id = %L returning 1$q$, (select brand_a from fx))), 'error:23514',
  'and the owner''s web write meets the same rule');

-- 5. A store's name over time (state transitions; each step kept) ------------------------------------------------------

create temp table steps (n integer primary key, outcome text);
insert into steps values (1, pg_temp.run((select owner_u from fx), pg_temp.store_sql((select store_a1 from fx), 'Quán A1')));
insert into steps values (2, pg_temp.run((select owner_u from fx), pg_temp.store_sql((select store_a1 from fx), 'Quán A1')));
insert into steps values (3, pg_temp.run((select owner_u from fx), pg_temp.store_sql((select store_a1 from fx), '  Quán A1 ')));
insert into steps values (4, pg_temp.run((select owner_u from fx), pg_temp.store_sql((select store_a1 from fx), normalize('Quán A1', nfd))));
insert into steps values (5, pg_temp.run((select owner_u from fx), pg_temp.store_sql((select store_a1 from fx), 'Quán A1 mới')));
insert into steps values (6, pg_temp.run((select manager_u from fx), pg_temp.store_sql((select store_a1 from fx), 'Quán của quản lý')));
insert into steps values (7, pg_temp.run((select owner_u from fx), pg_temp.store_sql((select store_a1 from fx), '')));
insert into steps values (8, pg_temp.run((select owner_u from fx), pg_temp.store_sql((select store_a1 from fx), null)));
insert into steps values (9, pg_temp.run((select owner_a1_u from fx), pg_temp.store_sql((select store_a1 from fx), 'Quán A1')));
select is((select outcome from steps where n = 1), 'ok:saved:Quán A1', 'none -> set: the owner names A1');
select is((select outcome from steps where n = 2), 'ok:unchanged:Quán A1', 'the same name again answers unchanged (a replay)');
select is((select outcome from steps where n = 3), 'ok:unchanged:Quán A1', 'the same name with spaces around it is the same name');
select is((select outcome from steps where n = 4), 'ok:unchanged:Quán A1', 'and so is its decomposed form');
select is((select outcome from steps where n = 5), 'ok:saved:Quán A1 mới', 'set -> renamed');
select is((select outcome from steps where n = 6), 'error:42501', 'a manager''s rename in between is refused');
select is((select outcome from steps where n = 7), 'ok:saved:null', 'renamed -> cleared with an empty text');
select is((select outcome from steps where n = 8), 'ok:unchanged:null', 'cleared -> cleared again answers unchanged');
select is((select outcome from steps where n = 9), 'ok:saved:Quán A1', 'cleared -> set again, by the owner of A1 only');
select is(pg_temp.run((select owner_u from fx), format($q$select public.owner_set_store_name(%L, 'Quán A1')$q$, (select store_a1 from fx))),
  'ok:' || jsonb_build_object('state', 'unchanged', 'store', jsonb_build_object('id', (select store_a1 from fx), 'name', 'Quán A1', 'pos_name', 'Synthetic till A1',
    'display_name', 'Quán A1'))::text,
  'the answer holds the store''s id, the name shown, the iPOS name and the owner''s name, and nothing else');
select is(pg_temp.run((select owner_u from fx), format($q$select public.owner_set_store_name(%L, '') -> 'store'$q$, (select store_a2 from fx))),
  'ok:' || jsonb_build_object('id', (select store_a2 from fx), 'name', 'Synthetic till A2', 'pos_name', 'Synthetic till A2', 'display_name', null)::text,
  'clearing A2''s name answers the iPOS name as the name shown');
select is((select display_name from public.stores where id = (select store_a2 from fx)), null, 'and stores null, not an empty text');

-- the brand over time
create temp table brand_steps (n integer primary key, outcome text);
insert into brand_steps values (1, pg_temp.run((select owner_u from fx), pg_temp.brand_sql((select brand_a from fx), 'Thương hiệu A')));
insert into brand_steps values (2, pg_temp.run((select owner_u from fx), pg_temp.brand_sql((select brand_a from fx), 'Thương hiệu A')));
insert into brand_steps values (3, pg_temp.run((select owner_u from fx), pg_temp.brand_sql((select brand_a from fx), '')));
insert into brand_steps values (4, pg_temp.run((select owner_a12_u from fx), pg_temp.brand_sql((select brand_a from fx), 'Thương hiệu A mới')));
select is((select string_agg(outcome, ' | ' order by n) from brand_steps), 'ok:saved:Thương hiệu A | ok:unchanged:Thương hiệu A | error:22023 | ok:saved:Thương hiệu A mới',
  'a brand: set -> same (unchanged) -> a clear refused -> renamed by the owner of its two stores');
select is((select display_name from public.brands where id = (select brand_a from fx)), 'Thương hiệu A mới', 'the brand keeps one name throughout');
select is((select display_name from public.brands where id = (select brand_b from fx)), 'Synthetic brand B', 'tenant B''s brand of the same key is untouched');
select is((select display_name from public.stores where id = (select store_b1 from fx)), null, 'and tenant B''s store too');

-- 6. The log: one row per real change, by any path ---------------------------------------------------------------------

select is(
  (select string_agg(coalesce(c.before, '-') || ' > ' || coalesce(c.after, '-') || ' by ' || coalesce(pg_temp.who(c.changed_by), '?'), ' | ' order by c.id)
   from public.display_name_changes c where c.store_id = (select store_a1 from fx)),
  '- > Quán A1 by owner | Quán A1 > Quán A1 mới by owner | Quán A1 mới > - by owner | - > Quán A1 by owner_a1',
  'A1''s log holds the four real changes with who, the name before and after (none for the iPOS name); no row for a replay or a refusal');
select is(
  (select string_agg(c.before || ' > ' || c.after || ' by ' || pg_temp.who(c.changed_by), ' | ' order by c.id) from public.display_name_changes c where c.brand_id = (select brand_a from fx)),
  'Synthetic brand A > Thương hiệu A by owner | Thương hiệu A > Thương hiệu A mới by owner_a12',
  'the brand''s log holds its two changes');
select is((select count(*)::integer from public.display_name_changes c where c.brand_id = (select brand_a from fx) and c.store_id is null and c.tenant_id = (select tenant_a from fx)), 2,
  'a brand''s rows name the brand, not a store, and the tenant');
select is((select count(*)::integer from public.display_name_changes c where c.store_id = (select store_a1 from fx) and c.brand_id is null and c.tenant_id = (select tenant_a from fx)), 4,
  'a store''s rows name the store, not a brand');
select ok((select bool_and(c.changed_at = now()) from public.display_name_changes c where c.tenant_id = (select tenant_a from fx)), 'every row says when');
select is(pg_temp.log_count(), 7, 'seven rows in all (A1''s four, A2''s clear, the brand''s two): the rolled-back calls of the decision tables left none');

-- the web's table write and a write without a session are logged too; an iPOS rename is not
select is(pg_temp.run((select owner_u from fx), format($q$with u as (update public.brands set display_name = 'Thương hiệu web' where id = %L returning 1) select count(*)::text from u$q$,
  (select brand_a from fx))), 'ok:1', 'the owner renames the brand in the web''s Cài đặt → Thương hiệu (the table policy)');
select is((select c.before || ' > ' || c.after || ' by ' || pg_temp.who(c.changed_by) from public.display_name_changes c where c.brand_id = (select brand_a from fx) order by c.id desc limit 1),
  'Thương hiệu A mới > Thương hiệu web by owner', 'and the change is logged with who made it');
update public.stores set display_name = 'Quán A3 do hệ thống' where id = (select store_a3 from fx);
select is((select coalesce(c.before, '-') || ' > ' || c.after || ' by ' || coalesce(c.changed_by::text, 'nobody') from public.display_name_changes c where c.store_id = (select store_a3 from fx)),
  '- > Quán A3 do hệ thống by nobody', 'a write without a session (an admin or a script) is logged too, with no author');
update public.stores set name = 'Synthetic till A1 renamed on iPOS' where id = (select store_a1 from fx);
update public.stores set address = 'Địa chỉ mẫu' where id = (select store_a1 from fx);
select is((select count(*)::integer from public.display_name_changes c where c.store_id = (select store_a1 from fx)), 4, 'an iPOS rename or another column''s change writes no row');
update public.stores set display_name = 'Quán A1' where id = (select store_a1 from fx);
select is((select count(*)::integer from public.display_name_changes c where c.store_id = (select store_a1 from fx)), 4, 'nor does a write of the same name');

-- the log is append-only
select is(pg_temp.try(format($q$update public.display_name_changes set after = 'Quán giả' where store_id = %L$q$, (select store_a1 from fx))), '42501', 'no row is changed, even by the database owner');
select is(pg_temp.try(format($q$delete from public.display_name_changes where store_id = %L$q$, (select store_a1 from fx))), '42501', 'no row is deleted');
select is(pg_temp.try('truncate public.display_name_changes'), '42501', 'the log is never truncated (a truncate fires no row trigger)');
select is(pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated',
  format($q$insert into public.display_name_changes (tenant_id, store_id, before, after) values (%L, %L, null, 'Quán giả') returning 1$q$, (select tenant_a from fx), (select store_a1 from fx))),
  'error:42501', 'an owner cannot forge a row through the API');
select is(pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated',
  format($q$update public.display_name_changes set after = 'Quán giả' where store_id = %L returning 1$q$, (select store_a1 from fx))), 'error:42501', 'nor change one');
select is(pg_temp.as_caller(pg_temp.session((select owner_u from fx)), 'authenticated',
  format($q$delete from public.display_name_changes where store_id = %L returning 1$q$, (select store_a1 from fx))), 'error:42501', 'nor delete one');
select is(pg_temp.as_caller('{"role": "service_role"}'::jsonb, 'service_role',
  format($q$delete from public.display_name_changes where store_id = %L returning 1$q$, (select store_a1 from fx))), 'error:42501', 'nor can service_role delete one');
select is(pg_temp.log_count(), 9, 'the log holds every row still');

-- who reads the log (RLS): the owners of the store, or of every store of the brand
create function pg_temp.reads(p_claims jsonb, p_role text) returns text language sql as $$
  select pg_temp.as_caller(p_claims, p_role, 'select count(*)::text from public.display_name_changes');
$$;
select is(pg_temp.reads(pg_temp.session((select owner_u from fx)), 'authenticated'), 'ok:9', 'an owner of every store reads all of the tenant''s rows');
select is(pg_temp.reads(pg_temp.session((select owner_a12_u from fx)), 'authenticated'), 'ok:8', 'the owner of A1 and A2 reads theirs and the brand''s, not A3''s');
select is(pg_temp.reads(pg_temp.session((select owner_a1_u from fx)), 'authenticated'), 'ok:4', 'the owner of A1 only reads A1''s rows: not A2''s, and not the brand''s');
select is(pg_temp.reads(pg_temp.session((select manager_u from fx)), 'authenticated'), 'ok:0', 'a manager reads none');
select is(pg_temp.reads(pg_temp.session((select staff_u from fx)), 'authenticated'), 'ok:0', 'staff read none');
select is(pg_temp.reads(pg_temp.session((select viewer_u from fx)), 'authenticated'), 'ok:0', 'a viewer reads none');
select is(pg_temp.reads(pg_temp.session((select owner_b_u from fx)), 'authenticated'), 'ok:0', 'another tenant''s owner reads none of tenant A''s');
select is(pg_temp.reads(pg_temp.session((select cust_u from fx)), 'authenticated'), 'ok:0', 'a customer reads none');
select is(pg_temp.reads('{"role": "anon"}'::jsonb, 'anon'), 'error:42501', 'anon may not read the table');

-- 7. Quản lý → Cửa hàng reads both names and who may set them ------------------------------------------------------------

create function pg_temp.info(p_user uuid, p_store uuid) returns jsonb language plpgsql as $$
declare
  v text := pg_temp.as_caller(pg_temp.session(p_user), 'authenticated', format('select public.manager_store_info(%L)::text', p_store));
begin
  return case when v like 'ok:%' then substr(v, 4)::jsonb else jsonb_build_object('error', substr(v, 7)) end;
end;
$$;
create function pg_temp.switches(p_user uuid, p_store uuid) returns text language sql as $$
  select coalesce(i ->> 'error', (i ->> 'can_name_store') || '/' || (i ->> 'can_name_brand')) from (select pg_temp.info(p_user, p_store) as i) x;
$$;
select is((select i -> 'store' from (select pg_temp.info((select owner_u from fx), (select store_a1 from fx)) as i) x) - 'code' - 'address',
  jsonb_build_object('id', (select store_a1 from fx), 'name', 'Quán A1', 'pos_name', 'Synthetic till A1 renamed on iPOS', 'display_name', 'Quán A1'),
  'the card reads the name shown, the iPOS name as the sync last wrote it and the owner''s name');
select is((select i -> 'brand' from (select pg_temp.info((select manager_a1_u from fx), (select store_a1 from fx)) as i) x),
  jsonb_build_object('id', (select brand_a from fx), 'display_name', 'Thương hiệu web'), 'and the brand that holds the store with its name');
select is(pg_temp.switches((select owner_u from fx), (select store_a1 from fx)), 'true/true', 'an owner of every store may name the store and the brand');
select is(pg_temp.switches((select owner_a12_u from fx), (select store_a1 from fx)), 'true/true', 'so may the owner of the brand''s two stores');
select is(pg_temp.switches((select owner_a1_u from fx), (select store_a1 from fx)), 'true/false', 'the owner of A1 only may name the store, not the brand');
select is(pg_temp.switches((select manager_u from fx), (select store_a1 from fx)), 'false/false', 'a manager reads the names but may set neither');
select is(pg_temp.switches((select manager_a1_u from fx), (select store_a1 from fx)), 'false/false', 'nor may the store''s own manager');
select is(pg_temp.switches((select staff_u from fx), (select store_a1 from fx)), '42501', 'staff do not read the card');
select is(pg_temp.switches((select owner_b_u from fx), (select store_a1 from fx)), '42501', 'another tenant''s owner does not read it');
select is((select coalesce(i ->> 'brand', 'null') || '/' || (i ->> 'can_name_brand') || '/' || (i -> 'store' ->> 'name') from (select pg_temp.info((select owner_u from fx), (select store_a3 from fx)) as i) x),
  'null/false/Quán A3 do hệ thống', 'a store of no brand has no brand to name');

-- 8. The definitions -----------------------------------------------------------------------------------------------

select ok((select bool_and(p.prosecdef and p.proconfig = array['search_path=""']) from pg_proc p
  where p.oid in ('public.owner_set_store_name(uuid, text)'::regprocedure, 'public.owner_set_brand_name(uuid, text)'::regprocedure,
    'app.owner_set_store_name(uuid, text)'::regprocedure, 'app.owner_set_brand_name(uuid, text)'::regprocedure)),
  'the setters are security definer with an empty search_path');
select ok(
  has_function_privilege('authenticated', 'public.owner_set_store_name(uuid, text)', 'execute')
  and has_function_privilege('authenticated', 'public.owner_set_brand_name(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.owner_set_store_name(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.owner_set_brand_name(uuid, text)', 'execute')
  and not has_function_privilege('service_role', 'public.owner_set_store_name(uuid, text)', 'execute')
  and not has_function_privilege('service_role', 'public.owner_set_brand_name(uuid, text)', 'execute'),
  'the public setters run for authenticated only');
select ok(
  not has_function_privilege('authenticated', 'app.owner_set_store_name(uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'app.owner_set_brand_name(uuid, text)', 'execute')
  and not has_function_privilege('service_role', 'app.owner_set_store_name(uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'app.display_name_log()', 'execute')
  and not has_function_privilege('authenticated', 'app.store_names_json(public.stores)', 'execute'),
  'the app halves and the triggers run for no API role');
select ok(
  not has_column_privilege('authenticated', 'public.stores', 'display_name', 'update')
  and not has_column_privilege('authenticated', 'public.stores', 'display_name', 'insert')
  and not has_column_privilege('anon', 'public.stores', 'display_name', 'update')
  and has_column_privilege('authenticated', 'public.stores', 'display_name', 'select'),
  'the API roles read stores.display_name and write it nowhere');
select ok(
  has_table_privilege('authenticated', 'public.display_name_changes', 'select')
  and not has_table_privilege('authenticated', 'public.display_name_changes', 'insert, update, delete, truncate')
  and not has_table_privilege('anon', 'public.display_name_changes', 'select, insert, update, delete, truncate'),
  'the API roles may only read the log, under its policy');
select is((select provolatile::text from pg_proc where oid = 'app.display_name_valid(text)'::regprocedure), 'i', 'the rule is immutable (it serves the table checks)');

-- 9. What removes rows of the log: a deleted login empties the author, a deleted store or tenant takes its rows --------

delete from auth.users where id = (select owner_a1_u from fx);
select is((select count(*)::integer || '/' || count(*) filter (where c.changed_by is null) from public.display_name_changes c where c.store_id = (select store_a1 from fx)),
  '4/1', 'a deleted login leaves its change, without its author');
select is(pg_temp.try(format('delete from public.stores where id = %L', (select store_a3 from fx))), 'ok', 'a store with a logged name can still be deleted');
select is((select count(*)::integer from public.display_name_changes c where c.store_id = (select store_a3 from fx)), 0, 'and its rows go with it');
select is(pg_temp.run((select owner_b_u from fx), pg_temp.store_sql((select store_b1 from fx), 'Quán B1')), 'ok:saved:Quán B1', 'tenant B''s owner names B1');
select is(pg_temp.try(format('delete from public.tenants where id = %L', (select tenant_b from fx))), 'ok', 'a tenant whose names were logged can still be deleted');
select is((select count(*)::integer from public.display_name_changes c where c.tenant_id = (select tenant_b from fx)), 0, 'and its rows go with it');

select * from finish();
rollback;
