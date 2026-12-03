-- #296: Cài đặt → Cửa hàng & kết nối (migration store_connections).
-- Equivalence classes of the caller: owner (unlimited), owner limited to one store, manager, staff, viewer,
-- another tenant's owner, anonymous; of the day asked for: yesterday, today, the oldest allowed day, one day older.
-- Boundary of the business day (ADR-007): a store whose day starts at 04:00 is pinned just after its local midnight
-- by giving it the fixed-offset zone where it is 00:xx now; its open business day is the calendar day before, so
-- that day is refused as unfinished, counts for nothing in the 14 verified days, and is the row's business_today.
begin;
select plan(39);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000035701'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000035702'::uuid as tenant_b,
  'eeeeeeee-eeee-4eee-8eee-000000035701'::uuid as owner_a,
  'eeeeeeee-eeee-4eee-8eee-000000035702'::uuid as owner_a1,
  'eeeeeeee-eeee-4eee-8eee-000000035703'::uuid as manager_a,
  'eeeeeeee-eeee-4eee-8eee-000000035704'::uuid as staff_a,
  'eeeeeeee-eeee-4eee-8eee-000000035705'::uuid as viewer_a,
  'eeeeeeee-eeee-4eee-8eee-000000035706'::uuid as owner_b,
  'cccccccc-cccc-4ccc-8ccc-000000035701'::uuid as account_a1,
  'cccccccc-cccc-4ccc-8ccc-000000035702'::uuid as account_a2,
  'ffffffff-ffff-4fff-8fff-000000035701'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000035702'::uuid as store_a2,
  (now() at time zone 'Asia/Ho_Chi_Minh')::date as today,
  'cccccccc-cccc-4ccc-8ccc-000000035703'::uuid as account_b1,
  'ffffffff-ffff-4fff-8fff-000000035703'::uuid as store_b1,
  -- the Etc/GMT zone (POSIX sign: Etc/GMT+5 is UTC-5) where the local hour is 0 now
  case
    when extract(hour from now() at time zone 'UTC') <= 12 then 'Etc/GMT+' || extract(hour from now() at time zone 'UTC')::int
    else 'Etc/GMT-' || (24 - extract(hour from now() at time zone 'UTC')::int)
  end as late_zone;

insert into auth.users (id, instance_id, aud, role, email)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', u.email
from fx
cross join lateral (
  values
    (fx.owner_a, 'connections-owner-a@example.com'),
    (fx.owner_a1, 'connections-owner-a1@example.com'),
    (fx.manager_a, 'connections-manager-a@example.com'),
    (fx.staff_a, 'connections-staff-a@example.com'),
    (fx.viewer_a, 'connections-viewer-a@example.com'),
    (fx.owner_b, 'connections-owner-b@example.com')
) as u (id, email);

insert into public.tenants (id, slug, name)
select tenant_a, 'connections-pgtap-a', 'Connections pgTAP A' from fx
union all
select tenant_b, 'connections-pgtap-b', 'Connections pgTAP B' from fx;

insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name, created_at)
select account_a1, tenant_a, 'mock', 'connections-secret-key-one', 'Synthetic account one', now() - interval '2 days' from fx
union all
select account_a2, tenant_a, 'mock', 'connections-secret-key-two', 'Synthetic account two', now() - interval '1 day' from fx
union all
select account_b1, tenant_b, 'mock', 'connections-secret-key-three', 'Synthetic account three', now() - interval '1 day' from fx;

insert into public.stores (id, tenant_id, pos_account_id, external_id, name, opening_hours)
select store_a1, tenant_a, account_a1, 'connections-store-a1', 'Synthetic store A1', '{"mon": [["07:00", "22:00"]]}'::jsonb from fx
union all
select store_a2, tenant_a, account_a2, 'connections-store-a2', 'Synthetic store A2', null from fx;

insert into public.stores (id, tenant_id, pos_account_id, external_id, name, timezone, business_day_start_minutes)
select store_b1, tenant_b, account_b1, 'connections-store-b1', 'Synthetic store B1', late_zone, 240 from fx;

-- the late store's local calendar date and its open business day, the day before
create temp table late as
select (now() at time zone late_zone)::date as calendar_today, (now() at time zone late_zone)::date - 1 as business_today from fx;
grant select on late to authenticated;

insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select fx.tenant_a, m.user_id, m.role::public.tenant_role, m.store_ids
from fx
cross join lateral (
  values
    (fx.owner_a, 'owner', null::uuid[]),
    (fx.owner_a1, 'owner', array[fx.store_a1]),
    (fx.manager_a, 'manager', null::uuid[]),
    (fx.staff_a, 'staff', array[fx.store_a1]),
    (fx.viewer_a, 'viewer', null::uuid[])
) as m (user_id, role, store_ids)
union all
select tenant_b, owner_b, 'owner'::public.tenant_role, null::uuid[] from fx;

insert into public.sync_runs (tenant_id, pos_account_id, store_id, kind, status, started_at, finished_at)
select tenant_a, account_a1, store_a1, 'incremental'::public.sync_kind, 'succeeded'::public.sync_status, now() - interval '40 minutes', now() - interval '39 minutes' from fx
union all
select tenant_a, account_a1, null, 'nightly'::public.sync_kind, 'succeeded'::public.sync_status, now() - interval '20 hours', now() - interval '19 hours' from fx
union all
select tenant_a, account_a1, store_a1, 'incremental'::public.sync_kind, 'failed'::public.sync_status, now() - interval '5 minutes', now() - interval '4 minutes' from fx;

insert into public.sync_checks (tenant_id, store_id, business_date, is_matched)
select tenant_a, store_a1, today - d, d <> 3 from fx, generate_series(0, 20) as d;

-- the late store: its open business day and the finished one before it are both matched
insert into public.sync_checks (tenant_id, store_id, business_date, is_matched)
select fx.tenant_b, fx.store_b1, late.business_today - d, true from fx, late, generate_series(0, 1) as d;

grant select on fx to authenticated;

create function pg_temp.outcome_as(p_user uuid, p_statement text)
returns text
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  execute p_statement;
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;

create function pg_temp.json_as(p_user uuid, p_statement text)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  execute p_statement into v_result;
  return v_result;
end;
$$;

grant execute on function pg_temp.outcome_as(uuid, text) to authenticated;
grant execute on function pg_temp.json_as(uuid, text) to authenticated;

set local role authenticated;

-- reading
create temp table seen as
select pg_temp.json_as((select owner_a from fx), format('select public.owner_store_connections(%L)', (select tenant_a from fx))) as rows;

select is(jsonb_array_length((select rows from seen)), 2, 'an owner reads both stores of the tenant');
select is((select rows -> 0 ->> 'name' from seen), 'Synthetic store A1', 'rows are ordered by the shown name');
select is((select (rows -> 0 ->> 'account_position')::int from seen), 1, 'the first account is account 1');
select is((select (rows -> 1 ->> 'account_position')::int from seen), 2, 'the second account is account 2');
select ok((select rows::text from seen) !~ 'connections-secret-key', 'no account key is ever returned');
select ok((select rows::text from seen) !~ 'Synthetic account', 'nor the account''s name');
select is((select rows -> 0 ->> 'connector' from seen), 'mock', 'the connector is named');
select ok((select (rows -> 0 -> 'last_success' ? 'incremental') and (rows -> 0 -> 'last_success' ? 'nightly') from seen),
  'the newest successful incremental and nightly runs are both shown (the nightly one of the whole account)');
select ok((select (rows -> 0 -> 'last_success' ->> 'incremental')::timestamptz < now() - interval '30 minutes' from seen),
  'a failed run is not a success');
select is((select rows -> 1 -> 'last_success' from seen), '{}'::jsonb, 'a store never synced has no success');
select is((select (rows -> 0 ->> 'verified_days_14')::int from seen), 13,
  'verified days count the 14 finished days before today, without today or the unmatched day');
select is((select (rows -> 0 ->> 'opening_hours_set')::boolean from seen), true, 'opening hours are known for A1');
select is((select (rows -> 1 ->> 'opening_hours_set')::boolean from seen), false, 'and unknown for A2');
select is((select (rows -> 0 ->> 'incremental_sync')::boolean from seen), true, 'the schedule runs by default');

select is(jsonb_array_length(pg_temp.json_as((select owner_a1 from fx), format('select public.owner_store_connections(%L)', (select tenant_a from fx)))),
  1, 'an owner limited to one store reads that store only');
select is(pg_temp.outcome_as((select manager_a from fx), format('select public.owner_store_connections(%L)', (select tenant_a from fx))),
  '42501', 'a manager reads no connections');
select is(pg_temp.outcome_as((select staff_a from fx), format('select public.owner_store_connections(%L)', (select tenant_a from fx))),
  '42501', 'staff read no connections');
select is(pg_temp.outcome_as((select viewer_a from fx), format('select public.owner_store_connections(%L)', (select tenant_a from fx))),
  '42501', 'a viewer reads no connections');
select is(pg_temp.outcome_as((select owner_b from fx), format('select public.owner_store_connections(%L)', (select tenant_a from fx))),
  '42501', 'another tenant''s owner reads no connections here');

-- pausing and resuming
select is(pg_temp.outcome_as((select viewer_a from fx), format('select public.owner_set_store_incremental_sync(%L, false)', (select store_a1 from fx))),
  '42501', 'a viewer cannot pause a store');
select is(pg_temp.outcome_as((select manager_a from fx), format('select public.owner_set_store_incremental_sync(%L, false)', (select store_a1 from fx))),
  '42501', 'a manager cannot pause a store');
select is(pg_temp.outcome_as((select owner_a1 from fx), format('select public.owner_set_store_incremental_sync(%L, false)', (select store_a2 from fx))),
  '42501', 'an owner limited to A1 cannot pause A2');
select is(pg_temp.outcome_as((select owner_b from fx), format('select public.owner_set_store_incremental_sync(%L, false)', (select store_a1 from fx))),
  '42501', 'another tenant''s owner cannot pause A1');
select is((pg_temp.json_as((select owner_a from fx), format('select public.owner_set_store_incremental_sync(%L, false)', (select store_a1 from fx))) ->> 'incremental_sync')::boolean,
  false, 'an owner pauses A1');

reset role;
select ok(not app.incremental_sync_watched((select store_a1 from fx)), 'the scheduler no longer watches the paused store');
set local role authenticated;

select is((pg_temp.json_as((select owner_a1 from fx), format('select public.owner_set_store_incremental_sync(%L, true)', (select store_a1 from fx))) ->> 'incremental_sync')::boolean,
  true, 'an owner limited to A1 resumes it');
reset role;
select ok(app.incremental_sync_watched((select store_a1 from fx)), 'the scheduler watches it again');
set local role authenticated;

-- asking for a day again
select is(pg_temp.outcome_as((select staff_a from fx), format('select public.owner_request_store_resync(%L, %L)', (select store_a1 from fx), (select today - 1 from fx))),
  '42501', 'staff cannot ask for a re-sync');
select is(pg_temp.outcome_as((select owner_a from fx), format('select public.owner_request_store_resync(%L, %L)', (select store_a1 from fx), (select today from fx))),
  '22023', 'today is not finished and cannot be asked for');
select is(pg_temp.outcome_as((select owner_a from fx), format('select public.owner_request_store_resync(%L, %L)', (select store_a1 from fx), (select today - 63 from fx))),
  '22023', 'a day older than 62 days is refused');
select is(pg_temp.outcome_as((select owner_a from fx), format('select public.owner_request_store_resync(%L, %L)', (select store_a1 from fx), (select today - 62 from fx))),
  'ok', 'the oldest allowed day is accepted');
select is(pg_temp.json_as((select owner_a from fx), format('select public.owner_request_store_resync(%L, %L)', (select store_a1 from fx), (select today - 1 from fx))) -> 'resync_dates',
  jsonb_build_array((select today - 62 from fx), (select today - 1 from fx)), 'the open requests are listed oldest first');
select is(pg_temp.outcome_as((select owner_a from fx), format('select public.owner_request_store_resync(%L, %L)', (select store_a1 from fx), (select today - 1 from fx))),
  'ok', 'asking for the same day twice is a no-op');

-- a store whose business day starts at 04:00, just after its local midnight
select is((select extract(hour from now() at time zone late_zone)::int from fx), 0, 'the late store''s clock reads just after midnight');
select is(pg_temp.json_as((select owner_b from fx), format('select public.owner_store_connections(%L)', (select tenant_b from fx))) -> 0 ->> 'business_today',
  (select business_today::text from late), 'its business_today is still the calendar day before');
select is((pg_temp.json_as((select owner_b from fx), format('select public.owner_store_connections(%L)', (select tenant_b from fx))) -> 0 ->> 'verified_days_14')::int,
  1, 'its open business day is not a verified day; only the finished one before it counts');
select is(pg_temp.outcome_as((select owner_b from fx), format('select public.owner_request_store_resync(%L, %L)', (select store_b1 from fx), (select business_today from late))),
  '22023', 'its open business day, though the calendar has moved on, is refused as unfinished');
select is(pg_temp.outcome_as((select owner_b from fx), format('select public.owner_request_store_resync(%L, %L)', (select store_b1 from fx), (select business_today - 1 from late))),
  'ok', 'the business day before it is finished and accepted');

reset role;
select is((select count(*)::int from public.store_resync_requests where store_id = (select store_a1 from fx)), 2, 'one open request per day');

select * from finish();
rollback;
