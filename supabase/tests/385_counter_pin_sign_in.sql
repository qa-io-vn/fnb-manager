-- The counter's email and PIN sign-in (ADR-087): the manager's and one's own PIN functions and counter_pin_sign_in.
-- Techniques: equivalence partitions and boundary values of the PIN (3, 4, 6 and 7 digits, a letter, simple PINs) and
-- of the email; a decision table of who may set whose PIN (owner, manager in and out of scope, a manager row, one's
-- own entry, staff, viewer, another tenant); state transitions of the lock (4 misses, the 5th locks, the lock ends
-- after 15 minutes, a right PIN forgets the misses; per network, 20 misses); error guessing (an unknown email answers
-- exactly as a wrong PIN, a removed person, another brand's stores, another tenant's PIN, an ambiguous brand key, a
-- login offered twice); security: the hash is never answered, no API role reads the table, a removed person's
-- sessions are revoked.
begin;
select plan(86);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000038501'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000038502'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000038501'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000038502'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000038501'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000038502'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000038503'::uuid as store_b1,
  'eeeeeeee-eeee-4eee-8eee-000000038501'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000038502'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000038503'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000038504'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000038505'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000038506'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000038507'::uuid as manager_2_u,
  'eeeeeeee-eeee-4eee-8eee-000000038508'::uuid as fresh_u,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038501'::uuid as r_manager,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038502'::uuid as r_staff,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038503'::uuid as r_staff_a2,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038504'::uuid as r_invited,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038505'::uuid as r_manager_2,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000038506'::uuid as r_locked,
  repeat('a', 64) as net_1,
  repeat('b', 64) as net_2,
  '2026-12-07 09:00+07'::timestamptz as t0;

insert into auth.users (id, instance_id, aud, role, email)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'counter-pin-' || right(u.id::text, 4) || '@example.com'
from fx cross join lateral (values (fx.owner_u), (fx.manager_a1_u), (fx.staff_u), (fx.staff_a2_u), (fx.viewer_u), (fx.owner_b_u), (fx.manager_2_u), (fx.fresh_u)) as u (id);

insert into public.tenants (id, slug, name)
select tenant_a, 'counter-pin-pgtap-a', 'Counter PIN pgTAP A' from fx
union all select tenant_b, 'counter-pin-pgtap-b', 'Counter PIN pgTAP B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'counter-pin-a', 'Synthetic account A' from fx
union all select account_b, tenant_b, 'mock', 'counter-pin-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_a1, tenant_a, account_a, 'cp-a1', 'cp-a1', 'Synthetic A1' from fx
union all select store_a2, tenant_a, account_a, 'cp-a2', 'cp-a2', 'Synthetic A2' from fx
union all select store_b1, tenant_b, account_b, 'cp-b1', 'cp-b1', 'Synthetic B1' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx
union all select tenant_a, manager_a1_u, 'manager', array[store_a1] from fx
union all select tenant_a, staff_u, 'staff', array[store_a1] from fx
union all select tenant_a, staff_a2_u, 'staff', array[store_a2] from fx
union all select tenant_a, viewer_u, 'viewer', null from fx
union all select tenant_a, manager_2_u, 'manager', array[store_a1] from fx
union all select tenant_b, owner_b_u, 'owner', null from fx;
-- brand-1 covers both stores of A; brand-2 only A1; brand-1 of B its own store
insert into public.brands (tenant_id, brand_key, display_name, store_ids)
select tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx
union all select tenant_a, 'brand-2', 'Synthetic brand A2', array[store_a1] from fx
union all select tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.staff_roster (id, tenant_id, display_name, role, store_ids, status, user_id, paired_at, deactivated_at)
select r_manager, tenant_a, 'Synthetic manager', 'manager'::public.tenant_role, array[store_a1], 'active', manager_a1_u, t0, null::timestamptz from fx
union all select r_staff, tenant_a, 'Synthetic staff', 'staff', array[store_a1], 'active', staff_u, t0, null from fx
union all select r_staff_a2, tenant_a, 'Synthetic staff A2', 'staff', array[store_a2], 'active', staff_a2_u, t0, null from fx
union all select r_invited, tenant_a, 'Synthetic newcomer', 'staff', array[store_a1], 'invited', null, null, null from fx
union all select r_manager_2, tenant_a, 'Synthetic manager 2', 'manager', array[store_a1], 'active', manager_2_u, t0, null from fx
union all select r_locked, tenant_a, 'Synthetic locked', 'staff', array[store_a1], 'inactive', null, null, t0 from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at, created_by)
select tenant_a, 'staff_notice', 'vi', 'pin-notice-2026-01', 'Thông báo cho nhân viên', E'# Thông báo\n\nVăn bản thử.', 'published', now() - interval '1 day', owner_u from fx;
select app.record_staff_ops_consent(tenant_a, u, 'pin-notice-2026-01', now() - interval '1 hour', now())
from fx cross join lateral (values (fx.manager_a1_u), (fx.staff_u), (fx.staff_a2_u), (fx.manager_2_u)) as v (u);

create function pg_temp.call(p_user uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
  v_hint text;
begin
  if p_user is null then
    perform set_config('request.jwt.claims', '{"role": "service_role"}', true);
    perform set_config('role', 'service_role', true);
  else
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    v := jsonb_strip_nulls(jsonb_build_object('error', sqlstate, 'hint', nullif(v_hint, '')));
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
create function pg_temp.set_pin(p_user uuid, p_roster uuid, p_email text, p_pin text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select public.manager_set_counter_pin(%L, %L, %L)$q$, p_roster, p_email, p_pin));
$$;
-- sign-in at an instant, as the function's service role reaches it (the instant through the app function)
create function pg_temp.sign(p_email text, p_pin text, p_at timestamptz, p_net text default repeat('a', 64), p_brand text default 'brand-1',
  p_tenant uuid default 'dddddddd-dddd-4ddd-8ddd-000000038501', p_notice text default null, p_new uuid default null) returns jsonb language plpgsql as $$
declare
  v jsonb;
  v_hint text;
begin
  begin
    v := app.counter_pin_sign_in(p_brand, p_tenant, p_email, p_pin, p_net, p_notice,
      case when p_notice is null then null else p_at - interval '1 minute' end, p_new, p_at);
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    v := jsonb_strip_nulls(jsonb_build_object('error', sqlstate, 'hint', nullif(v_hint, '')));
  end;
  return v;
end;
$$;

-- 1. The table: no API role reads or writes it --------------------------------------------------------------------

select ok(
  not has_table_privilege('anon', 'app.counter_pins', 'select')
  and not has_table_privilege('authenticated', 'app.counter_pins', 'select')
  and not has_table_privilege('service_role', 'app.counter_pins', 'select')
  and not has_table_privilege('authenticated', 'app.counter_pins', 'insert'),
  'no API role selects or inserts app.counter_pins'
);
select ok((select relrowsecurity from pg_class where oid = 'app.counter_pins'::regclass), 'app.counter_pins has row-level security');

-- 2. Setting a PIN: boundaries and partitions -------------------------------------------------------------------

select is(pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '123') ->> 'hint', 'invalid_pin', 'a 3-digit PIN is refused (invalid_pin)') from fx;
select is(pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '1357924') ->> 'hint', 'invalid_pin', 'a 7-digit PIN is refused') from fx;
select is(pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '13a7') ->> 'hint', 'invalid_pin', 'a PIN with a letter is refused') from fx;
select is(pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '') ->> 'error', '22023', 'an empty PIN is refused') from fx;
select is(pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '1111') ->> 'hint', 'pin_too_simple', '1111, one digit repeated, is too simple') from fx;
select is(pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '123456') ->> 'hint', 'pin_too_simple', '123456, a run up, is too simple') from fx;
select is(pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '9876') ->> 'hint', 'pin_too_simple', '9876, a run down, is too simple') from fx;
select is(pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '7890') ->> 'hint', 'pin_too_simple', '7890, a run through zero, is too simple') from fx;
select is(pg_temp.set_pin(owner_u, r_staff, 'not-an-email', '1357') ->> 'hint', 'invalid_email', 'an address without @ is refused') from fx;
select is(pg_temp.set_pin(owner_u, r_staff, 'a b@example.com', '1357') ->> 'hint', 'invalid_email', 'an address with a space is refused') from fx;
select is(pg_temp.set_pin(owner_u, r_staff, '  Staff.One@Example.COM ', '135792') ->> 'email', 'staff.one@example.com', 'a 6-digit PIN is taken and the email is kept trimmed in lower case') from fx;
select is(pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '2468') ->> 'email', 'staff.one@example.com', 'a 4-digit PIN is taken (the PIN is replaced)') from fx;
select ok(
  (select c.pin_hash ~ '^\$2a\$10\$' and c.pin_hash <> '2468' from app.counter_pins c, fx where c.roster_id = fx.r_staff),
  'the PIN is kept only as a bcrypt hash of cost 10'
);
select ok(
  not (pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '2468') ?| array['pin_hash', 'pin']) and pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '2468')::text !~ '\$2[abxy]\$',
  'the answer of setting a PIN carries neither the PIN nor its hash'
) from fx;
select is(pg_temp.set_pin(owner_u, r_staff_a2, 'STAFF.ONE@example.com', '3579') ->> 'hint', 'email_taken', 'an email another person of the tenant uses is refused (email_taken)') from fx;

-- 3. Who may set whose PIN ----------------------------------------------------------------------------------------

select is(pg_temp.set_pin(manager_a1_u, r_staff_a2, 'a2@example.com', '3579') ->> 'error', '42501', 'a manager of A1 may not set the PIN of a person of A2') from fx;
select is(pg_temp.set_pin(manager_a1_u, r_manager_2, 'm2@example.com', '3579') ->> 'hint', 'owner_only', 'a manager may not set another manager''s PIN (owner_only)') from fx;
select is(pg_temp.set_pin(manager_a1_u, r_manager, 'manager.one@example.com', '8642') ->> 'email', 'manager.one@example.com', 'a manager sets their own roster entry''s PIN') from fx;
select is(pg_temp.set_pin(manager_a1_u, r_invited, 'newcomer@example.com', '9753') ->> 'email', 'newcomer@example.com', 'a manager sets the PIN of an invited person of their store') from fx;
select is(pg_temp.set_pin(staff_u, r_staff, 'staff.one@example.com', '3579') ->> 'error', '42501', 'staff set no PIN, not even their own') from fx;
select is(pg_temp.set_pin(viewer_u, r_staff, 'staff.one@example.com', '3579') ->> 'error', '42501', 'a viewer sets no PIN') from fx;
select is(pg_temp.set_pin(owner_b_u, r_staff, 'staff.one@example.com', '3579') ->> 'error', '42501', 'the owner of another tenant sets no PIN here') from fx;
select is(pg_temp.set_pin(owner_u, r_locked, 'locked@example.com', '3579') ->> 'hint', 'inactive', 'a locked roster entry gets no PIN') from fx;
select is(pg_temp.set_pin(null, r_staff, 'staff.one@example.com', '3579') ->> 'error', '42501', 'the service role sets no PIN') from fx;
select is(pg_temp.set_pin(owner_u, r_staff_a2, 'staff.two@example.com', '3579') ->> 'email', 'staff.two@example.com', 'the owner sets the PIN of a person of A2') from fx;

-- 4. The list and one's own ----------------------------------------------------------------------------------------

select is(
  (select array_agg(e ->> 'email' order by e ->> 'email') from jsonb_array_elements(pg_temp.call(owner_u, format('select public.manager_counter_pins(%L)', tenant_a))) e),
  array['manager.one@example.com', 'newcomer@example.com', 'staff.one@example.com', 'staff.two@example.com'],
  'the owner lists every PIN of the tenant'
) from fx;
select is(
  (select array_agg(e ->> 'email' order by e ->> 'email') from jsonb_array_elements(pg_temp.call(manager_a1_u, format('select public.manager_counter_pins(%L)', tenant_a))) e),
  array['manager.one@example.com', 'newcomer@example.com', 'staff.one@example.com'],
  'a manager of A1 lists the PINs of A1 and their own, not A2''s'
) from fx;
select ok(pg_temp.call(owner_u, format('select public.manager_counter_pins(%L)', tenant_a))::text !~ '\$2[abxy]\$', 'the list carries no hash') from fx;
select is(pg_temp.call(staff_u, format('select public.manager_counter_pins(%L)', tenant_a)) ->> 'error', '42501', 'staff list no PINs') from fx;
select is(pg_temp.call(owner_b_u, format('select public.manager_counter_pins(%L)', tenant_a)) ->> 'error', '42501', 'another tenant''s owner lists none') from fx;
select is(pg_temp.call(staff_u, format('select public.counter_my_pin(%L)', tenant_a)) ->> 'email', 'staff.one@example.com', 'staff read their own sign-in email') from fx;
select is(pg_temp.call(owner_u, format('select public.counter_my_pin(%L)', tenant_a)), null, 'the owner has no PIN yet') from fx;
select is(pg_temp.call(owner_u, format('select public.counter_set_my_pin(%L, %L, %L)', tenant_a, 'Owner@Example.com', '5813')) ->> 'own', 'true', 'the owner sets their own PIN on their login (the bootstrap)') from fx;
select is(pg_temp.call(owner_u, format('select public.counter_my_pin(%L)', tenant_a)) ->> 'email', 'owner@example.com', 'the owner reads it back without the hash') from fx;
select is(pg_temp.call(staff_u, format('select public.counter_set_my_pin(%L, %L, %L)', tenant_a, 'x@example.com', '5813')) ->> 'error', '42501', 'staff do not set their own PIN') from fx;
select is(pg_temp.call(viewer_u, format('select public.counter_set_my_pin(%L, %L, %L)', tenant_a, 'v@example.com', '5813')) ->> 'error', '42501', 'a viewer sets no own PIN') from fx;
select is(pg_temp.call(viewer_u, format('select public.counter_my_pin(%L)', tenant_a)) ->> 'error', '42501', 'a viewer reads no own PIN') from fx;

-- 5. Sign-in: the right PIN, a wrong one, an unknown email ---------------------------------------------------------

select is(pg_temp.sign('staff.one@example.com', '2468', t0) ->> 'status', 'bound', 'the right email and PIN sign the person in') from fx;
select is(
  (select jsonb_build_object('user', s ->> 'user_id' = fx.staff_u::text, 'role', s ->> 'role', 'name', s ->> 'display_name', 'stores', s -> 'brand_store_ids')
   from (select pg_temp.sign(' STAFF.ONE@example.com', '2468', t0) as s) x),
  jsonb_build_object('user', true, 'role', 'staff', 'name', 'Synthetic staff', 'stores', jsonb_build_array(store_a1)),
  'the answer is the person''s login, role, roster name and the brand''s stores in their scope, as the Zalo path answers'
) from fx;
select is(pg_temp.sign('staff.one@example.com', '2469', t0), '{"status": "refused"}'::jsonb, 'a wrong PIN is refused') from fx;
select is(pg_temp.sign('nobody@example.com', '2468', t0), pg_temp.sign('staff.one@example.com', '9999', t0), 'an unknown email gets exactly the answer of a wrong PIN') from fx;
select is(pg_temp.sign('staff.one@example.com', '246', t0) ->> 'hint', 'invalid_pin', 'a 3-digit PIN is refused at sign-in before anything is counted') from fx;
select is(pg_temp.sign('staff.one@example.com', '2468000', t0) ->> 'hint', 'invalid_pin', 'a 7-digit PIN is refused at sign-in') from fx;
select is(pg_temp.sign('staff.one', '2468', t0) ->> 'hint', 'invalid_email', 'a malformed email is refused at sign-in') from fx;
select is(pg_temp.sign('staff.one@example.com', '2468', t0, 'zz') ->> 'error', '22023', 'a network key that is not 64 hex digits is refused') from fx;
select ok(
  (select length(extensions.crypt('2468', '$2a$10$CounterPinUnknownEmailu')) = 60),
  'an unknown email is checked against a cost-10 bcrypt salt, the work of a real PIN'
);

-- 6. The lock per email -------------------------------------------------------------------------------------------

select is(
  (select array_agg(pg_temp.sign('manager.one@example.com', '0000', t0 + make_interval(secs => i)) ->> 'status' order by i) from generate_series(1, 4) i),
  array['refused', 'refused', 'refused', 'refused'],
  'four wrong PINs are refused'
) from fx;
select is(pg_temp.sign('manager.one@example.com', '0000', t0 + interval '5 seconds'), '{"status": "locked", "retry_after": 900}'::jsonb, 'the fifth wrong PIN locks the email for 15 minutes') from fx;
select is(pg_temp.sign('manager.one@example.com', '8642', t0 + interval '6 seconds') ->> 'status', 'locked', 'while locked, even the right PIN is refused') from fx;
select is(pg_temp.sign('manager.one@example.com', '8642', t0 + interval '6 seconds', net_2) ->> 'status', 'locked', 'the email''s lock holds from another network') from fx;
select is(pg_temp.sign('staff.one@example.com', '2468', t0 + interval '7 seconds') ->> 'status', 'bound', 'another email is not locked') from fx;
select is(pg_temp.sign('manager.one@example.com', '8642', t0 + interval '15 minutes 4 seconds') ->> 'status', 'locked', 'one second before the end the lock holds (boundary)') from fx;
select is(pg_temp.sign('manager.one@example.com', '8642', t0 + interval '15 minutes 5 seconds') ->> 'status', 'bound', 'when the lock ends the right PIN signs in') from fx;
select is(
  (select array_agg(pg_temp.sign('ghost@example.com', '0000', t0 + make_interval(secs => i)) ->> 'status' order by i) from generate_series(1, 5) i),
  array['refused', 'refused', 'refused', 'refused', 'locked'],
  'an unknown email locks after five misses exactly as a known one: a lock never tells whether an email exists'
) from fx;
-- a right PIN forgets the email's misses
select is(
  (select array_agg(s order by i) from (
    select i, pg_temp.sign('staff.two@example.com', case when i = 5 then '3579' else '0000' end, t0 + make_interval(secs => i), net_2) ->> 'status' as s
    from generate_series(1, 9) i) x),
  array['refused', 'refused', 'refused', 'refused', 'bound', 'refused', 'refused', 'refused', 'refused'],
  'a right PIN after four misses signs in and forgets them: four more misses do not lock'
) from fx;

-- 7. The lock per network -----------------------------------------------------------------------------------------

select is(
  (select (array_agg(pg_temp.sign('guess-' || i || '@example.com', '0000', t0 + interval '1 hour' + make_interval(secs => i), repeat('c', 64)) ->> 'status' order by i))[19:20]
   from generate_series(1, 20) i),
  array['refused', 'locked'],
  'twenty misses from one network with twenty emails lock the network'
) from fx;
select is(pg_temp.sign('staff.one@example.com', '2468', t0 + interval '1 hour 1 minute', repeat('c', 64)) ->> 'status', 'locked', 'a locked network gets no session, whatever the email') from fx;
select is(pg_temp.sign('staff.one@example.com', '2468', t0 + interval '1 hour 1 minute', repeat('d', 64)) ->> 'status', 'bound', 'another network is not locked') from fx;
select is(
  (select count(*)::integer from app.code_attempts a, fx where a.tenant_id = fx.tenant_a and a.endpoint like 'counter_pin%' and a.subject_kind = 'tenant' and a.locked_until is not null),
  0,
  'the tenant''s count never locks the shop''s till'
);

-- 8. Brand, store and tenant ----------------------------------------------------------------------------------------

select is(pg_temp.sign('staff.two@example.com', '3579', t0 + interval '2 hours', repeat('e', 64), 'brand-2') ->> 'status', 'not_in_brand', 'a person of A2 signs in at no counter of a brand without A2') from fx;
select is(pg_temp.sign('staff.one@example.com', '2468', t0 + interval '2 hours', repeat('e', 64), 'brand-2') ->> 'status', 'bound', 'a person of A1 signs in at that brand''s counter') from fx;
select is(pg_temp.sign('staff.one@example.com', '2468', t0 + interval '2 hours', repeat('e', 64), 'brand-1', tenant_b), '{"status": "refused"}'::jsonb, 'a PIN of tenant A opens nothing at tenant B''s counter') from fx;
select is(pg_temp.sign('staff.one@example.com', '2468', t0 + interval '2 hours', repeat('e', 64), 'brand-9') ->> 'status', 'unknown_brand', 'an unknown brand key') from fx;
select is(pg_temp.sign('staff.one@example.com', '2468', t0 + interval '2 hours', repeat('e', 64), 'brand-1', null) ->> 'status', 'ambiguous_brand', 'a brand key two tenants use, without the tenant, is ambiguous') from fx;

-- 9. The owner, and a first sign-in ---------------------------------------------------------------------------------

select is(
  (select jsonb_build_object('status', s ->> 'status', 'role', s ->> 'role', 'all', s -> 'store_ids') from (select pg_temp.sign('owner@example.com', '5813', fx.t0 + interval '3 hours', repeat('e', 64)) s from fx) x),
  '{"status": "bound", "role": "owner", "all": null}'::jsonb,
  'the owner signs in with their own PIN, every store in scope'
);
select is(pg_temp.sign('newcomer@example.com', '9753', t0 + interval '3 hours', repeat('e', 64)) ->> 'status', 'notice_required', 'an invited person first accepts the staff notice') from fx;
select is(pg_temp.sign('newcomer@example.com', '9753', t0 + interval '3 hours', repeat('e', 64)) -> 'notice' ->> 'version', 'pin-notice-2026-01', 'the answer carries the published notice') from fx;
select is(pg_temp.sign('newcomer@example.com', '9753', now(), repeat('e', 64), 'brand-1', tenant_a, 'pin-notice-2026-01'), '{"status": "login_needed"}'::jsonb, 'with the notice accepted, an invited person without a login: the function must make one') from fx;
select is(pg_temp.sign('newcomer@example.com', '9753', now(), repeat('e', 64), 'brand-1', tenant_a, 'pin-notice-2026-01', owner_u) ->> 'error', '22023', 'a login that belongs to someone is refused') from fx;
select is((select status || ':' || (user_id is null)::text from public.staff_roster r, fx where r.id = fx.r_invited), 'invited:true', 'nothing is bound before a fresh login comes') from fx;
select is(pg_temp.sign('newcomer@example.com', '9753', now(), repeat('e', 64), 'brand-1', tenant_a, 'pin-notice-2026-01', fresh_u) ->> 'status', 'bound', 'with the notice accepted and a fresh login the person signs in') from fx;
select is(
  (select r.status || ':' || (r.user_id = fx.fresh_u)::text || ':' || (r.paired_at is not null)::text || ':' || coalesce(m.role::text, '-')
   from public.staff_roster r left join public.tenant_members m on m.tenant_id = r.tenant_id and m.user_id = r.user_id, fx where r.id = fx.r_invited),
  'active:true:true:staff',
  'the invited row is active with its login and a staff membership of its stores'
);

-- 10. Reset, removal and revocation -------------------------------------------------------------------------------

select is(pg_temp.set_pin(owner_u, r_staff, 'staff.one@example.com', '1470') ->> 'email', 'staff.one@example.com', 'the owner resets the PIN') from fx;
select is(pg_temp.sign('staff.one@example.com', '2468', t0 + interval '4 hours', repeat('f', 64)) ->> 'status', 'refused', 'the old PIN no longer works') from fx;
select is(pg_temp.sign('staff.one@example.com', '1470', t0 + interval '4 hours', repeat('f', 64)) ->> 'status', 'bound', 'the new PIN works') from fx;
select is(pg_temp.call(owner_u, format('select public.manager_remove_counter_pin(%L)', r_staff_a2)), '{"removed": true}'::jsonb, 'the owner removes a PIN') from fx;
select is(pg_temp.sign('staff.two@example.com', '3579', t0 + interval '4 hours', repeat('f', 64)) ->> 'status', 'refused', 'a removed PIN signs in nowhere') from fx;
insert into auth.sessions (id, user_id, created_at, updated_at) select gen_random_uuid(), staff_u, now(), now() from fx;
select pg_temp.call(owner_u, format('select public.deactivate_staff(%L)::text::jsonb', r_staff)) from fx;
select is((select count(*)::integer from app.counter_pins c, fx where c.roster_id = fx.r_staff), 0, 'a person locked out of the roster loses the PIN at once') from fx;
select is((select count(*)::integer from auth.sessions s, fx where s.user_id = fx.staff_u), 0, 'and every session they held is revoked') from fx;
select is(pg_temp.sign('staff.one@example.com', '1470', t0 + interval '5 hours', repeat('f', 64)) ->> 'status', 'refused', 'the removed person''s PIN is refused like any wrong PIN') from fx;
delete from public.tenant_members m using fx where m.tenant_id = fx.tenant_a and m.user_id = fx.owner_u;
select is((select count(*)::integer from app.counter_pins c, fx where c.user_id = fx.owner_u), 0, 'a member removed from the tenant loses their own PIN') from fx;

-- 11. Grants ---------------------------------------------------------------------------------------------------------

select ok(
  has_function_privilege('service_role', 'public.counter_pin_sign_in(text, uuid, text, text, text, text, timestamptz, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.counter_pin_sign_in(text, uuid, text, text, text, text, timestamptz, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.counter_pin_sign_in(text, uuid, text, text, text, text, timestamptz, uuid)', 'execute'),
  'only the service role signs in with a PIN'
);
select ok(
  not has_function_privilege('anon', 'public.manager_set_counter_pin(uuid, text, text)', 'execute')
  and not has_function_privilege('service_role', 'public.manager_set_counter_pin(uuid, text, text)', 'execute')
  and has_function_privilege('authenticated', 'public.manager_set_counter_pin(uuid, text, text)', 'execute'),
  'members set PINs, anon and the service role do not'
);
select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', '), '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'app' and p.proname like '%counter_pin%'
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))),
  '',
  'no API role calls an app function of the PIN directly'
);

select * from finish();
rollback;
