-- #296: Cài đặt → Cửa hàng & kết nối. An owner reads each store's connection and sync state, pauses or resumes its
-- incremental schedule (stores.settings incremental_sync, the switch app.store_watched_for_sync already reads) and asks
-- for a business day to be synced again by the next nightly run (public.store_resync_requests).

create table public.store_resync_requests (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  store_id uuid not null,
  business_date date not null,
  requested_by uuid references auth.users (id) on delete set null,
  requested_at timestamptz not null default now(),
  done_at timestamptz,
  foreign key (tenant_id, store_id) references public.stores (tenant_id, id) on delete cascade
);

create unique index store_resync_requests_open_idx on public.store_resync_requests (store_id, business_date) where done_at is null;
create index store_resync_requests_tenant_idx on public.store_resync_requests (tenant_id);

comment on table public.store_resync_requests is 'an owner''s request that the next nightly run syncs a business day of a store again (Cài đặt → Cửa hàng & kết nối); one open request per store and day; written only by owner_request_store_resync, read by the store''s owners; the nightly runner sets done_at';

alter table public.store_resync_requests enable row level security;
create policy store_resync_requests_select_for_owners on public.store_resync_requests
  for select to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner']::public.tenant_role[]));
revoke all on public.store_resync_requests from anon, authenticated;
grant select on public.store_resync_requests to authenticated;

create function app.store_connection_json(p_store public.stores)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'store_id', p_store.id,
    'name', app.store_name(p_store),
    'code', p_store.code,
    'active', p_store.active,
    'connector', a.connector,
    'account_position', (
      select count(*) from public.pos_accounts o
      where o.tenant_id = a.tenant_id and (o.created_at, o.id) <= (a.created_at, a.id)
    ),
    'account_status', a.status,
    'incremental_sync', not coalesce(p_store.settings @> '{"incremental_sync": false}'::jsonb, false),
    'opening_hours_set', p_store.opening_hours is not null,
    'last_success', coalesce((
      select jsonb_object_agg(r.kind, r.finished_at)
      from (
        select sr.kind, max(sr.finished_at) as finished_at
        from public.sync_runs sr
        where sr.status = 'succeeded'
          and sr.finished_at is not null
          and (sr.store_id = p_store.id or (sr.store_id is null and sr.pos_account_id = p_store.pos_account_id))
        group by sr.kind
      ) r
    ), '{}'::jsonb),
    'business_today', d.today,
    'verified_days_14', (
      select count(*) from public.sync_checks c
      where c.store_id = p_store.id
        and c.is_matched
        and c.business_date > d.today - 15
        and c.business_date < d.today
    ),
    'resync_dates', coalesce((
      select jsonb_agg(q.business_date order by q.business_date)
      from public.store_resync_requests q
      where q.store_id = p_store.id and q.done_at is null
    ), '[]'::jsonb)
  )
  from public.pos_accounts a
  -- the store's business date now (ADR-007: local time less the day start), as the sync assigns business_date
  cross join lateral (select app.store_business_date(p_store.id, now()) as today) d
  where a.id = p_store.pos_account_id;
$$;

comment on function app.store_connection_json(public.stores) is 'one store''s row of Cài đặt → Cửa hàng & kết nối: shown name, code, active, the connector and the account by its position in the tenant (never its key), the account status, the incremental switch, whether opening hours are set, the newest successful run per kind (a store''s own run or a run of its whole account), the store''s current business date (business_today, from its time zone and day start), matched sync_checks days among the 14 finished business days before it, and the open re-sync requests';

create function app.owner_store_connections(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_tenant_id is null or not exists (
    select 1 from public.tenant_members m
    where m.tenant_id = p_tenant_id and m.user_id = auth.uid() and m.role = 'owner'
  ) then
    raise exception 'only an owner of the tenant reads its store connections' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(app.store_connection_json(s) order by app.store_name(s), s.id)
    from public.stores s
    where s.tenant_id = p_tenant_id
      and app.has_store_scope(s.tenant_id, s.id, array['owner']::public.tenant_role[])
  ), '[]'::jsonb);
end;
$$;

comment on function app.owner_store_connections(uuid) is 'Cài đặt → Cửa hàng & kết nối: app.store_connection_json for each store of the tenant in the caller''s owner scope; 42501 for anyone who is not an owner of the tenant';

create function app.owner_store_or_refuse(p_store_id uuid)
returns public.stores
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  if v_store.id is null or not app.has_store_scope(v_store.tenant_id, v_store.id, array['owner']::public.tenant_role[]) then
    raise exception 'only an owner of the store changes its connection settings' using errcode = '42501';
  end if;
  return v_store;
end;
$$;

create function app.owner_set_store_incremental_sync(p_store_id uuid, p_enabled boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
begin
  v_store := app.owner_store_or_refuse(p_store_id);
  if p_enabled is null then
    raise exception 'say whether the schedule runs' using errcode = '22004';
  end if;
  update public.stores s
  set settings = case
    when p_enabled then s.settings - 'incremental_sync'
    else s.settings || '{"incremental_sync": false}'::jsonb
  end
  where s.id = v_store.id
  returning s.* into v_store;
  return app.store_connection_json(v_store);
end;
$$;

comment on function app.owner_set_store_incremental_sync(uuid, boolean) is 'an owner pauses (false) or resumes (true) the incremental schedule of one store: stores.settings incremental_sync false, or the key removed; the next scheduler tick follows (app.store_watched_for_sync); returns the store''s connection row; 42501 for anyone else';

create function app.owner_request_store_resync(p_store_id uuid, p_business_date date)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
  v_today date;
begin
  v_store := app.owner_store_or_refuse(p_store_id);
  -- the store's open business day (ADR-007), not the calendar date: before the day start it is still yesterday's
  v_today := app.store_business_date(v_store.id, now());
  if p_business_date is null or p_business_date >= v_today or p_business_date < v_today - 62 then
    raise exception 'a re-sync covers a finished business day of the last 62 days' using errcode = '22023';
  end if;
  insert into public.store_resync_requests (tenant_id, store_id, business_date, requested_by)
  values (v_store.tenant_id, v_store.id, p_business_date, auth.uid())
  on conflict (store_id, business_date) where done_at is null do nothing;
  return app.store_connection_json(v_store);
end;
$$;

comment on function app.owner_request_store_resync(uuid, date) is 'an owner asks the next nightly run to sync one finished business day (before the store''s current business date, from its time zone and day start, at most 62 days back) of one store again; a second request for an open day is a no-op; returns the store''s connection row; 42501 for anyone else, 22023 for a day out of range';

create function public.owner_store_connections(p_tenant_id uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.owner_store_connections(p_tenant_id); $$;
comment on function public.owner_store_connections(uuid) is 'RPC for the web''s Cài đặt → Cửa hàng & kết nối: app.owner_store_connections';

create function public.owner_set_store_incremental_sync(p_store_id uuid, p_enabled boolean)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.owner_set_store_incremental_sync(p_store_id, p_enabled); $$;
comment on function public.owner_set_store_incremental_sync(uuid, boolean) is 'RPC for the web''s Cài đặt → Cửa hàng & kết nối: app.owner_set_store_incremental_sync';

create function public.owner_request_store_resync(p_store_id uuid, p_business_date date)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.owner_request_store_resync(p_store_id, p_business_date); $$;
comment on function public.owner_request_store_resync(uuid, date) is 'RPC for the web''s Cài đặt → Cửa hàng & kết nối: app.owner_request_store_resync';

revoke all on function app.store_connection_json(public.stores) from public, anon, authenticated, service_role;
revoke all on function app.owner_store_connections(uuid) from public, anon, authenticated, service_role;
revoke all on function app.owner_store_or_refuse(uuid) from public, anon, authenticated, service_role;
revoke all on function app.owner_set_store_incremental_sync(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function app.owner_request_store_resync(uuid, date) from public, anon, authenticated, service_role;
revoke all on function public.owner_store_connections(uuid) from public, anon, authenticated, service_role;
revoke all on function public.owner_set_store_incremental_sync(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.owner_request_store_resync(uuid, date) from public, anon, authenticated, service_role;
grant execute on function public.owner_store_connections(uuid) to authenticated;
grant execute on function public.owner_set_store_incremental_sync(uuid, boolean) to authenticated;
grant execute on function public.owner_request_store_resync(uuid, date) to authenticated;
