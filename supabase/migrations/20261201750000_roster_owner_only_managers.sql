-- Only an owner adds, promotes, demotes, locks or unlocks a manager (#351). A manager keeps running the staff of the
-- stores in their scope, but a manager row is the owner's to change: app.add_staff with the role manager,
-- app.update_staff when the old or the new role is manager, and app.deactivate_staff and app.reactivate_staff on a
-- manager row refuse any caller who is not an owner of the tenant with 42501 and the hint owner_only, so a screen
-- can say why. The lock guard's refusals (own_entry, last_owner) come first, and a manager may still rename their own
-- entry. app.issue_pairing_code on a manager row is an owner's too: a code pairs whoever types it as that manager.
-- The bodies are otherwise unchanged.

create function app.roster_manager_guard(p_tenant_id uuid, p_old_role public.tenant_role, p_new_role public.tenant_role)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (p_old_role = 'manager' or p_new_role = 'manager')
     and not app.has_tenant_role(p_tenant_id, array['owner']::public.tenant_role[]) then
    raise exception 'only an owner adds, changes or locks a manager' using errcode = '42501', hint = 'owner_only';
  end if;
end;
$$;

comment on function app.roster_manager_guard(uuid, public.tenant_role, public.tenant_role) is 'refuses (42501, hint owner_only) a roster change that touches the manager role, before or after, by a caller who is not an owner of the tenant; called by add_staff, update_staff, deactivate_staff, reactivate_staff and issue_pairing_code';

create or replace function app.add_staff(p_tenant_id uuid, p_display_name text, p_role public.tenant_role, p_store_ids uuid[])
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(p_display_name);
  v_id uuid;
begin
  if not app.has_tenant_role(p_tenant_id, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only an owner or a manager of the tenant may add staff' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('staff', 'manager') then
    raise exception 'a roster role is staff or manager' using errcode = '22023';
  end if;
  perform app.roster_manager_guard(p_tenant_id, null, p_role);
  if v_name is null or char_length(v_name) not between 1 and 100 or v_name ~ '[[:cntrl:]]' then
    raise exception 'a display name has 1 to 100 characters' using errcode = '22023';
  end if;
  if not app.can_manage_staff(p_tenant_id, p_store_ids) then
    raise exception 'the stores are outside the member''s scope' using errcode = '42501';
  end if;
  insert into public.staff_roster (tenant_id, display_name, role, store_ids, created_by)
  values (p_tenant_id, v_name, p_role, p_store_ids, (select auth.uid()))
  returning id into v_id;
  return v_id;
end;
$$;

comment on function app.add_staff(uuid, text, public.tenant_role, uuid[]) is 'adds an invited roster row as the caller: an owner or manager of the tenant, with a role of staff or manager and stores within the caller''s scope; only an owner adds a manager (42501 owner_only)';

create or replace function app.update_staff(p_roster_id uuid, p_display_name text, p_role public.tenant_role, p_store_ids uuid[])
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.staff_roster;
  v_name text := btrim(p_display_name);
begin
  select r.* into v_row
  from public.staff_roster r
  where r.id = p_roster_id
  for update;
  if not found or not app.can_manage_staff(v_row.tenant_id, v_row.store_ids) then
    raise exception 'the roster entry cannot be changed by this member' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('staff', 'manager') then
    raise exception 'a roster role is staff or manager' using errcode = '22023';
  end if;
  if v_name is null or char_length(v_name) not between 1 and 100 or v_name ~ '[[:cntrl:]]' then
    raise exception 'a display name has 1 to 100 characters' using errcode = '22023';
  end if;
  if not app.can_manage_staff(v_row.tenant_id, p_store_ids) then
    raise exception 'the stores are outside the member''s scope' using errcode = '42501';
  end if;
  if p_role is distinct from v_row.role
     or coalesce((select array_agg(s order by s) from unnest(p_store_ids) s), '{}'::uuid[])
        is distinct from coalesce((select array_agg(s order by s) from unnest(v_row.store_ids) s), '{}'::uuid[])
     or (p_store_ids is null) <> (v_row.store_ids is null) then
    perform app.roster_lock_guard(v_row);
  end if;
  -- one's own entry is the lock guard's: a manager may still rename themselves, never change their role or stores
  if v_row.user_id is distinct from (select auth.uid()) then
    perform app.roster_manager_guard(v_row.tenant_id, v_row.role, p_role);
  end if;
  update public.staff_roster r
  set display_name = v_name, role = p_role, store_ids = p_store_ids
  where r.id = v_row.id;
  if v_row.status = 'active' and v_row.user_id is not null then
    update public.tenant_members m
    set role = p_role, store_ids = p_store_ids
    where m.tenant_id = v_row.tenant_id
      and m.user_id = v_row.user_id
      and m.role = any (array['staff', 'manager']::public.tenant_role[]);
  end if;
end;
$$;

comment on function app.update_staff(uuid, text, public.tenant_role, uuid[]) is 'replaces the name, role and stores of a roster row whose stores are all in the caller''s scope, with stores in that scope; an active row''s membership takes the new role and stores at once; the role and the stores of one''s own entry (42501 own_entry) and of the tenant''s last owner (42501 last_owner) never change, a name may; a manager row, or a change to the manager role, is an owner''s alone (42501 owner_only)';

create or replace function app.deactivate_staff(p_roster_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.staff_roster;
begin
  select r.* into v_row
  from public.staff_roster r
  where r.id = p_roster_id
  for update;
  if not found or not app.can_manage_staff(v_row.tenant_id, v_row.store_ids) then
    raise exception 'the roster entry cannot be changed by this member' using errcode = '42501';
  end if;
  if v_row.status = 'inactive' then
    perform app.roster_manager_guard(v_row.tenant_id, v_row.role, v_row.role);
    return;
  end if;
  perform app.roster_lock_guard(v_row);
  perform app.roster_manager_guard(v_row.tenant_id, v_row.role, v_row.role);
  update public.staff_roster r
  set status = 'inactive', deactivated_at = now(), phone = null, phone_linked_at = null
  where r.id = v_row.id;
  if v_row.user_id is not null then
    delete from public.tenant_members m
    where m.tenant_id = v_row.tenant_id
      and m.user_id = v_row.user_id
      and m.role = any (array['staff', 'manager']::public.tenant_role[]);
    if found then
      delete from public.zalo_identities i
      where i.tenant_id = v_row.tenant_id
        and i.user_id = v_row.user_id;
      delete from auth.sessions s where s.user_id = v_row.user_id;
    end if;
  end if;
end;
$$;

comment on function app.deactivate_staff(uuid) is 'deactivates a roster row whose stores are all in the caller''s scope: status inactive, the phone dropped, the staff or manager membership removed (its destinations and binding codes go by the foreign keys and its notification rows are redacted by trigger), its Zalo identities in the tenant deleted and every Auth session of the login revoked; a second call changes nothing; never one''s own entry (42501 own_entry) nor the tenant''s last owner (42501 last_owner); a manager row only by an owner (42501 owner_only)';

create or replace function app.reactivate_staff(p_roster_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.staff_roster;
begin
  select r.* into v_row
  from public.staff_roster r
  where r.id = p_roster_id
  for update;
  if not found or not app.can_manage_staff(v_row.tenant_id, v_row.store_ids) then
    raise exception 'the roster entry cannot be changed by this member' using errcode = '42501';
  end if;
  perform app.roster_manager_guard(v_row.tenant_id, v_row.role, v_row.role);
  if v_row.status <> 'inactive' then
    return;
  end if;
  update public.staff_roster r
  set status = 'invited', deactivated_at = null, paired_at = null
  where r.id = v_row.id;
end;
$$;

comment on function app.reactivate_staff(uuid) is 'puts an inactive roster row whose stores are all in the caller''s scope back to invited: the person regains access only by pairing again; a row that is not inactive is left as it is; a manager row only by an owner (42501 owner_only)';

revoke all on function app.roster_manager_guard(uuid, public.tenant_role, public.tenant_role) from public, anon, authenticated, service_role;

create or replace function app.issue_pairing_code(p_roster_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.staff_roster;
  v_at timestamptz := now();
  v_code text;
  v_tries integer := 0;
begin
  select r.* into v_row
  from public.staff_roster r
  where r.id = p_roster_id
  for update;
  if not found or not app.can_manage_staff(v_row.tenant_id, v_row.store_ids) then
    raise exception 'the roster entry cannot be changed by this member' using errcode = '42501';
  end if;
  -- a code for a manager row hands out manager access: an owner's alone
  perform app.roster_manager_guard(v_row.tenant_id, v_row.role, v_row.role);
  if v_row.status = 'inactive' then
    raise exception 'an inactive roster entry gets no pairing code; reactivate it first' using errcode = '22023';
  end if;
  if v_row.user_id is not null and exists (
    select 1
    from public.tenant_members m
    where m.tenant_id = v_row.tenant_id
      and m.user_id = v_row.user_id
      and m.role not in ('staff', 'manager')
  ) then
    raise exception 'the roster entry belongs to a login that is an owner, viewer or publisher of the tenant' using errcode = '22023';
  end if;
  delete from app.staff_pairing_codes c
  where c.roster_id = v_row.id
     or (c.tenant_id = v_row.tenant_id and c.expires_at <= v_at);
  loop
    v_code := app.notify_random_code('0123456789', 6);
    begin
      insert into app.staff_pairing_codes (tenant_id, roster_id, code_sha256, issued_by, issued_at, expires_at)
      values (v_row.tenant_id, v_row.id, app.staff_pairing_code_hash(v_row.tenant_id, v_code), (select auth.uid()), v_at, v_at + interval '10 minutes');
      return v_code;
    exception when unique_violation then
      v_tries := v_tries + 1;
      if v_tries >= 20 then
        raise;
      end if;
    end;
  end loop;
end;
$$;

comment on function app.issue_pairing_code(uuid) is 'issues the one-time 6-digit pairing code of a roster row that is not inactive, for an owner or manager whose scope holds every store of the row, and returns it once; a new code replaces the row''s previous one; a manager row''s code only for an owner (42501 owner_only)';
