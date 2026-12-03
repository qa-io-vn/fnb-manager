-- Repo split step 7: each deployed system (a Supabase project: p1, p2 …) knows its own id, so a workflow leg or
-- `fnb shop up` can refuse to act when its environment points at another system. The id is written once with
-- app.set_system_id (fnb system identify), never changed; public.app_capabilities() answers the id, the newest
-- applied migration and the features of this schema. Only the service role and the owner reach them.

create table app.system_info (
  singleton boolean primary key default true check (singleton),
  system_id text not null check (system_id ~ '^p[1-9][0-9]?$'),
  identified_at timestamptz not null default now()
);

comment on table app.system_info is 'the id of this deployed system (p1, p2 …): one row at most, written once by app.set_system_id and never changed';

alter table app.system_info enable row level security;
revoke all on table app.system_info from public, anon, authenticated;

-- The id never changes and the row never goes: a different id means another system, which a restore or a
-- mistyped command must not turn this one into.
create function app.system_info_keep_id()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'the system id cannot be removed' using errcode = 'P0001';
  end if;
  if new.system_id is distinct from old.system_id then
    raise exception 'this system is % and stays %', old.system_id, old.system_id using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger system_info_keep_id
before update or delete on app.system_info
for each row execute function app.system_info_keep_id();

create function app.set_system_id(p_system_id text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_current text;
begin
  if p_system_id is null or p_system_id !~ '^p[1-9][0-9]?$' then
    raise exception 'a system id is p1, p2 … p99' using errcode = '22023';
  end if;
  select s.system_id into v_current from app.system_info s where s.singleton for update;
  if v_current is null then
    insert into app.system_info (singleton, system_id) values (true, p_system_id);
    return p_system_id;
  end if;
  if v_current <> p_system_id then
    raise exception 'this system is % already and cannot become %', v_current, p_system_id using errcode = 'P0001';
  end if;
  return v_current;
end;
$$;

comment on function app.set_system_id(text) is 'writes the system id once (fnb system identify); the same id again is a no-op, another id is refused';

create function public.app_capabilities()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_version text;
  v_system text;
begin
  begin
    select max(m.version) into v_version from supabase_migrations.schema_migrations m;
  exception
    when undefined_table or invalid_schema_name then
      v_version := null;
  end;
  select s.system_id into v_system from app.system_info s where s.singleton;
  return jsonb_build_object(
    'schema_version', v_version,
    'features', jsonb_build_array('system_identity'),
    'system', jsonb_build_object('id', v_system)
  );
end;
$$;

comment on function public.app_capabilities() is 'this system''s id, its newest applied migration and its schema features, for the skew check of a workflow leg (fnb system capabilities)';

revoke all on function app.system_info_keep_id() from public, anon, authenticated;
revoke all on function app.set_system_id(text) from public, anon, authenticated;
revoke all on function public.app_capabilities() from public, anon, authenticated;

grant execute on function app.set_system_id(text) to service_role;
grant execute on function public.app_capabilities() to service_role;
