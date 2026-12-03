-- #351: only an owner adds, promotes, demotes, locks or unlocks a manager (migration roster_owner_only_managers).
-- Equivalence classes of the caller: owner (unlimited), owner limited to a store, manager, staff, other tenant's owner;
-- of the change: a staff row (the manager keeps it), a manager row, and a role crossing staff <-> manager.
begin;
select plan(28);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000035601'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000035602'::uuid as tenant_b,
  'eeeeeeee-eeee-4eee-8eee-000000035601'::uuid as owner_a,
  'eeeeeeee-eeee-4eee-8eee-000000035602'::uuid as owner_a1,
  'eeeeeeee-eeee-4eee-8eee-000000035603'::uuid as manager_a,
  'eeeeeeee-eeee-4eee-8eee-000000035604'::uuid as staff_a,
  'eeeeeeee-eeee-4eee-8eee-000000035605'::uuid as owner_b,
  'cccccccc-cccc-4ccc-8ccc-000000035601'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000035601'::uuid as store_a1;

insert into auth.users (id, instance_id, aud, role, email)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', u.email
from fx
cross join lateral (
  values
    (fx.owner_a, 'owner-only-owner-a@example.com'),
    (fx.owner_a1, 'owner-only-owner-a1@example.com'),
    (fx.manager_a, 'owner-only-manager-a@example.com'),
    (fx.staff_a, 'owner-only-staff-a@example.com'),
    (fx.owner_b, 'owner-only-owner-b@example.com')
) as u (id, email);

insert into public.tenants (id, slug, name)
select tenant_a, 'owner-only-pgtap-a', 'Owner only pgTAP A' from fx
union all
select tenant_b, 'owner-only-pgtap-b', 'Owner only pgTAP B' from fx;

insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'owner-only-account-a', 'Synthetic account A' from fx;

insert into public.stores (id, tenant_id, pos_account_id, external_id, name)
select store_a1, tenant_a, account_a, 'owner-only-store-a1', 'Synthetic store A1' from fx;

insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select fx.tenant_a, m.user_id, m.role::public.tenant_role, m.store_ids
from fx
cross join lateral (
  values
    (fx.owner_a, 'owner', null::uuid[]),
    (fx.owner_a1, 'owner', array[fx.store_a1]),
    (fx.manager_a, 'manager', null::uuid[]),
    (fx.staff_a, 'staff', array[fx.store_a1])
) as m (user_id, role, store_ids)
union all
select tenant_b, owner_b, 'owner'::public.tenant_role, null::uuid[] from fx;

-- two staff rows and two manager rows, written as the owner before the checks
insert into public.staff_roster (id, tenant_id, display_name, role, store_ids, created_by)
select r.id, fx.tenant_a, r.name, r.role::public.tenant_role, array[fx.store_a1], fx.owner_a
from fx
cross join lateral (
  values
    ('aaaaaaaa-0000-4000-8000-000000035601'::uuid, 'Synthetic staff one', 'staff'),
    ('aaaaaaaa-0000-4000-8000-000000035602'::uuid, 'Synthetic staff two', 'staff'),
    ('aaaaaaaa-0000-4000-8000-000000035603'::uuid, 'Synthetic manager one', 'manager'),
    ('aaaaaaaa-0000-4000-8000-000000035604'::uuid, 'Synthetic manager two', 'manager')
) as r (id, name, role);

grant select on fx to authenticated;

create function pg_temp.outcome_as(p_user uuid, p_statement text)
returns text
language plpgsql
as $$
declare
  v_hint text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  execute p_statement;
  return 'ok';
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return sqlstate || coalesce(' ' || nullif(v_hint, ''), '');
end;
$$;

set local role authenticated;

-- adding
select is(pg_temp.outcome_as((select manager_a from fx), format('select app.add_staff(%L, %L, %L, %L)', (select tenant_a from fx), 'New manager', 'manager', array[(select store_a1 from fx)])),
  '42501 owner_only', 'a manager does not add a manager');
select is(pg_temp.outcome_as((select manager_a from fx), format('select public.add_staff(%L, %L, %L, %L)', (select tenant_a from fx), 'New manager', 'manager', array[(select store_a1 from fx)])),
  '42501 owner_only', 'the public wrapper refuses a manager adding a manager too');
select is(pg_temp.outcome_as((select manager_a from fx), format('select app.add_staff(%L, %L, %L, %L)', (select tenant_a from fx), 'New staff', 'staff', array[(select store_a1 from fx)])),
  'ok', 'a manager still adds staff');
select is(pg_temp.outcome_as((select staff_a from fx), format('select app.add_staff(%L, %L, %L, %L)', (select tenant_a from fx), 'New manager', 'manager', array[(select store_a1 from fx)])),
  '42501', 'staff add nobody');
select is(pg_temp.outcome_as((select owner_b from fx), format('select app.add_staff(%L, %L, %L, %L)', (select tenant_a from fx), 'New manager', 'manager', array[(select store_a1 from fx)])),
  '42501', 'another tenant''s owner adds no manager here');
select is(pg_temp.outcome_as((select owner_a from fx), format('select app.add_staff(%L, %L, %L, %L)', (select tenant_a from fx), 'New manager', 'manager', array[(select store_a1 from fx)])),
  'ok', 'an owner adds a manager');
select is(pg_temp.outcome_as((select owner_a1 from fx), format('select app.add_staff(%L, %L, %L, %L)', (select tenant_a from fx), 'Store manager', 'manager', array[(select store_a1 from fx)])),
  'ok', 'an owner limited to a store adds a manager of that store');

-- promoting and demoting
select is(pg_temp.outcome_as((select manager_a from fx), format('select app.update_staff(%L, %L, %L, %L)', 'aaaaaaaa-0000-4000-8000-000000035601', 'Synthetic staff one', 'manager', array[(select store_a1 from fx)])),
  '42501 owner_only', 'a manager does not promote staff to manager');
select is(pg_temp.outcome_as((select manager_a from fx), format('select app.update_staff(%L, %L, %L, %L)', 'aaaaaaaa-0000-4000-8000-000000035603', 'Synthetic manager one', 'staff', array[(select store_a1 from fx)])),
  '42501 owner_only', 'a manager does not demote a manager');
select is(pg_temp.outcome_as((select manager_a from fx), format('select app.update_staff(%L, %L, %L, %L)', 'aaaaaaaa-0000-4000-8000-000000035603', 'Renamed manager', 'manager', array[(select store_a1 from fx)])),
  '42501 owner_only', 'a manager does not rename a manager row either');
select is(pg_temp.outcome_as((select manager_a from fx), format('select app.update_staff(%L, %L, %L, %L)', 'aaaaaaaa-0000-4000-8000-000000035601', 'Staff one renamed', 'staff', array[(select store_a1 from fx)])),
  'ok', 'a manager still changes a staff row');
select is(pg_temp.outcome_as((select staff_a from fx), format('select app.update_staff(%L, %L, %L, %L)', 'aaaaaaaa-0000-4000-8000-000000035602', 'Synthetic staff two', 'manager', array[(select store_a1 from fx)])),
  '42501', 'staff promote nobody');
select is(pg_temp.outcome_as((select owner_a from fx), format('select app.update_staff(%L, %L, %L, %L)', 'aaaaaaaa-0000-4000-8000-000000035602', 'Synthetic staff two', 'manager', array[(select store_a1 from fx)])),
  'ok', 'an owner promotes staff to manager');
select is(pg_temp.outcome_as((select owner_a from fx), format('select app.update_staff(%L, %L, %L, %L)', 'aaaaaaaa-0000-4000-8000-000000035602', 'Synthetic staff two', 'staff', array[(select store_a1 from fx)])),
  'ok', 'an owner demotes a manager to staff');

-- locking and unlocking
select is(pg_temp.outcome_as((select manager_a from fx), format('select app.deactivate_staff(%L)', 'aaaaaaaa-0000-4000-8000-000000035603')),
  '42501 owner_only', 'a manager does not lock a manager');
select is(pg_temp.outcome_as((select manager_a from fx), format('select public.deactivate_staff(%L)', 'aaaaaaaa-0000-4000-8000-000000035603')),
  '42501 owner_only', 'nor through the public wrapper');
select is(pg_temp.outcome_as((select manager_a from fx), format('select app.deactivate_staff(%L)', 'aaaaaaaa-0000-4000-8000-000000035602')),
  'ok', 'a manager still locks staff');
select is(pg_temp.outcome_as((select staff_a from fx), format('select app.deactivate_staff(%L)', 'aaaaaaaa-0000-4000-8000-000000035604')),
  '42501', 'staff lock nobody');
select is(pg_temp.outcome_as((select owner_a from fx), format('select app.deactivate_staff(%L)', 'aaaaaaaa-0000-4000-8000-000000035604')),
  'ok', 'an owner locks a manager');
select is(pg_temp.outcome_as((select manager_a from fx), format('select app.reactivate_staff(%L)', 'aaaaaaaa-0000-4000-8000-000000035604')),
  '42501 owner_only', 'a manager does not unlock a manager');
select is(pg_temp.outcome_as((select owner_a from fx), format('select app.reactivate_staff(%L)', 'aaaaaaaa-0000-4000-8000-000000035604')),
  'ok', 'an owner unlocks a manager');

-- pairing codes: a code for a manager row pairs whoever types it as that manager
select is(pg_temp.outcome_as((select manager_a from fx), format('select app.issue_pairing_code(%L)', 'aaaaaaaa-0000-4000-8000-000000035603')),
  '42501 owner_only', 'a manager gets no pairing code for a manager row');
select is(pg_temp.outcome_as((select manager_a from fx), format('select public.issue_pairing_code(%L)', 'aaaaaaaa-0000-4000-8000-000000035603')),
  '42501 owner_only', 'nor through the public wrapper');
select is(pg_temp.outcome_as((select manager_a from fx), format('select app.issue_pairing_code(%L)', 'aaaaaaaa-0000-4000-8000-000000035601')),
  'ok', 'a manager still gets a pairing code for a staff row');
select is(pg_temp.outcome_as((select owner_a from fx), format('select app.issue_pairing_code(%L)', 'aaaaaaaa-0000-4000-8000-000000035603')),
  'ok', 'an owner gets a pairing code for a manager row');

reset role;

select is((select status::text from public.staff_roster where id = 'aaaaaaaa-0000-4000-8000-000000035603'),
  'invited', 'the refused lock left the manager row as it was');
select is((select display_name from public.staff_roster where id = 'aaaaaaaa-0000-4000-8000-000000035603'),
  'Synthetic manager one', 'the refused rename left the manager row''s name');
select is((select count(*)::int from public.staff_roster where tenant_id = (select tenant_a from fx) and role = 'manager'),
  4, 'two manager rows added by owners, none by the manager: the two fixtures, New manager and Store manager');

select * from finish();
rollback;
