-- Email and PIN sign-in at the counter (ADR-087). A shop without a Zalo App (its KYB pending) cannot open its till
-- with the Zalo web login of ADR-066; with this, a manager gives a person on the roster a sign-in email and a 4 to 6
-- digit PIN in the web app, and the counter-session Edge Function (action "pin") checks them here and mints a session
-- of the person's own login exactly as the Zalo path does (ADR-037), so every counter function and RLS rule works
-- unchanged.
--
-- 1. app.counter_pins: one row per person and tenant, for a roster row (staff and managers) or for a member who is not
--    on the roster (an owner): the sign-in email (lower case, unique in the tenant) and a bcrypt hash of the PIN
--    (pgcrypto, cost 10, its own salt). No API role reads the table; no function answers the hash.
-- 2. Writers, for the web app: manager_counter_pins (the list), manager_set_counter_pin (set or reset), and
--    manager_remove_counter_pin, under the roster's rules (stores in the caller's scope; a manager row is an
--    owner's alone, one's own entry excepted); counter_my_pin, counter_set_my_pin and counter_remove_my_pin, an owner's
--    or a manager's own (the bootstrap: an owner is not on the roster).
-- 3. counter_pin_sign_in, for the function (service role): the brand by its key, the limits of app.code_attempts per
--    email (counter_pin: 5 misses in 15 minutes lock that email for 15 minutes) and per network (counter_pin_network:
--    20 misses), the same answer for an unknown email as for a wrong PIN (a bcrypt check against a fixed salt runs
--    either way, and the email's misses are counted whether it exists or not), then the person's login: a roster row
--    without one answers login_needed and takes the fresh login the function creates; an invited row becomes active
--    with its membership, after the staff notice is accepted (staff_ops_gate), as a pairing does.
-- 4. A PIN goes with the person: a roster row deactivated (deactivate_staff, which also revokes every session of the
--    login) or a membership removed deletes the PIN at once, by trigger.

-- 1. Policies -----------------------------------------------------------------------------------------------------

alter table app.code_attempt_policies drop constraint code_attempt_policies_endpoint_check;
alter table app.code_attempt_policies add constraint code_attempt_policies_endpoint_check check (endpoint = any (array[
  'staff_verify_redemption', 'staff_member_lookup', 'loyalty_member_lookup', 'customer_redeem', 'staff_submit_bill',
  'customer_counter_claim', 'customer_table', 'customer_call_staff', 'customer_place_order', 'request_app', 'request_website',
  'staff_clock_in', 'counter_member_lookup', 'customer_stamp_code', 'customer_invoice_request', 'customer_change_pickup',
  'customer_inbox_read', 'customer_marketing', 'customer_claim_code', 'manager_offer_write', 'manager_promo_code',
  'manager_store_info', 'customer_favourite', 'customer_feedback', 'manager_feedback_answer',
  'web_order_session_table', 'web_order_session_delivery', 'web_order_new_device', 'web_table',
  'counter_pin', 'counter_pin_network'
]::text[]));

-- counter_pin: wrong PINs per sign-in email (the caller is a keyed hash of the email, known or not), 5 in 15 minutes
-- lock that email for 15 minutes; counter_pin_network: wrong PINs per network (a keyed hash of the caller's /24 or
-- /64), 20 in 15 minutes. The tenant's count (the scope) is a ceiling of 10000 that never closes a shop's till.
insert into app.code_attempt_policies (endpoint, counts, caller_max, scope_max, window_length, lockout) values
  ('counter_pin', 'misses', 5, 10000, interval '15 minutes', interval '15 minutes'),
  ('counter_pin_network', 'misses', 20, 10000, interval '15 minutes', interval '15 minutes');

-- 2. The table ----------------------------------------------------------------------------------------------------

create table app.counter_pins (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  roster_id uuid,
  user_id uuid references auth.users (id) on delete cascade,
  email text not null check (
    char_length(email) between 3 and 254
    and email = lower(btrim(email))
    and email ~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+\.[^@[:space:][:cntrl:]]+$'
  ),
  pin_hash text not null check (pin_hash ~ '^\$2[abxy]\$[0-9]{2}\$[./A-Za-z0-9]{53}$'),
  set_by uuid references auth.users (id) on delete set null,
  set_at timestamptz not null,
  foreign key (tenant_id, roster_id) references public.staff_roster (tenant_id, id) on delete cascade,
  unique (tenant_id, email),
  unique (tenant_id, roster_id),
  unique (tenant_id, user_id),
  check ((roster_id is null) <> (user_id is null))
);

comment on table app.counter_pins is 'the counter''s email and PIN sign-in (ADR-087): per tenant, one row for a roster row (roster_id) or for a member not on the roster, an owner (user_id); the email in lower case, unique in the tenant, and a bcrypt hash of the 4 to 6 digit PIN; written only by the manager and own-PIN functions, read only by counter_pin_sign_in; no API role reads it and no function answers the hash';
comment on column app.counter_pins.pin_hash is 'extensions.crypt(pin, gen_salt(''bf'', 10)); never answered, never logged';

alter table app.counter_pins enable row level security;
revoke all on table app.counter_pins from public, anon, authenticated, service_role;

-- 3. Shapes -------------------------------------------------------------------------------------------------------

create function app.counter_pin_email(p_email text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_email text := lower(btrim(p_email));
begin
  if v_email is null
    or char_length(v_email) not between 3 and 254
    or v_email !~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+\.[^@[:space:][:cntrl:]]+$'
  then
    raise exception 'a sign-in email is an address such as name@example.com' using errcode = '22023', hint = 'invalid_email';
  end if;
  return v_email;
end;
$$;

comment on function app.counter_pin_email(text) is 'a sign-in email trimmed and in lower case; 22023 (hint invalid_email) for anything that is not one address of 3 to 254 characters';

create function app.counter_pin_check(p_pin text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_steps integer[];
begin
  if p_pin is null or p_pin !~ '^[0-9]{4,6}$' then
    raise exception 'a PIN has 4 to 6 digits' using errcode = '22023', hint = 'invalid_pin';
  end if;
  select array_agg(((substr(p_pin, i + 1, 1)::integer - substr(p_pin, i, 1)::integer) + 10) % 10 order by i)
  into v_steps
  from generate_series(1, char_length(p_pin) - 1) as i;
  -- one digit repeated (1111), or a run up or down (1234, 6543, 7890)
  if v_steps <@ array[0] or v_steps <@ array[1] or v_steps <@ array[9] then
    raise exception 'a PIN may not be one digit repeated or a run such as 1234' using errcode = '22023', hint = 'pin_too_simple';
  end if;
end;
$$;

comment on function app.counter_pin_check(text) is 'refuses a PIN that is not 4 to 6 digits (22023, hint invalid_pin) or is one digit repeated or a run up or down (22023, hint pin_too_simple)';

create function app.counter_pin_hash(p_pin text)
returns text
language sql
volatile
set search_path = ''
as $$
  select extensions.crypt(p_pin, extensions.gen_salt('bf', 10));
$$;

comment on function app.counter_pin_hash(text) is 'the bcrypt hash of a PIN (cost 10, a fresh salt)';

create function app.counter_pin_json(p_row app.counter_pins)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'roster_id', p_row.roster_id,
    'own', p_row.user_id is not null,
    'email', p_row.email,
    'set_at', p_row.set_at
  );
$$;

comment on function app.counter_pin_json(app.counter_pins) is 'what the screens see of a PIN row: the roster row (null for an owner''s own), the email and when it was set; never the hash';

create function app.counter_pin_store(
  p_tenant_id uuid,
  p_roster_id uuid,
  p_user_id uuid,
  p_email text,
  p_pin text,
  p_at timestamptz
)
returns app.counter_pins
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_email text := app.counter_pin_email(p_email);
  v_row app.counter_pins;
begin
  perform app.counter_pin_check(p_pin);
  perform pg_advisory_xact_lock(hashtextextended('fnb-counter-pin:' || p_tenant_id::text || ':' || v_email, 0));
  if exists (
    select 1 from app.counter_pins c
    where c.tenant_id = p_tenant_id
      and c.email = v_email
      and not (c.roster_id is not distinct from p_roster_id
        and c.user_id is not distinct from p_user_id)
  ) then
    raise exception 'another person of the tenant signs in with this email' using errcode = '22023', hint = 'email_taken';
  end if;
  if p_roster_id is not null then
    insert into app.counter_pins as c (tenant_id, roster_id, email, pin_hash, set_by, set_at)
    values (p_tenant_id, p_roster_id, v_email, app.counter_pin_hash(p_pin), (select auth.uid()), p_at)
    on conflict (tenant_id, roster_id) do update
      set email = excluded.email, pin_hash = excluded.pin_hash, set_by = excluded.set_by, set_at = excluded.set_at
    returning c.* into v_row;
  else
    insert into app.counter_pins as c (tenant_id, user_id, email, pin_hash, set_by, set_at)
    values (p_tenant_id, p_user_id, v_email, app.counter_pin_hash(p_pin), (select auth.uid()), p_at)
    on conflict (tenant_id, user_id) do update
      set email = excluded.email, pin_hash = excluded.pin_hash, set_by = excluded.set_by, set_at = excluded.set_at
    returning c.* into v_row;
  end if;
  -- a new PIN starts with no misses for its email
  delete from app.code_attempts a
  where a.endpoint = 'counter_pin'
    and a.tenant_id = p_tenant_id
    and a.subject_kind = 'caller'
    and a.subject_id = app.counter_pin_email_key(p_tenant_id, v_email);
  return v_row;
end;
$$;

-- 4. The manager's functions ---------------------------------------------------------------------------------------

create function app.counter_pin_email_key(p_tenant_id uuid, p_email text)
returns uuid
language sql
volatile
security definer
set search_path = ''
as $$
  select app.web_key_uuid(extensions.hmac(convert_to('counter-pin:' || p_email, 'UTF8'), app.table_qr_key(p_tenant_id), 'sha256'));
$$;

comment on function app.counter_pin_email_key(uuid, text) is 'the subject app.code_attempts counts a sign-in email''s misses under: a keyed hash of the email under the tenant''s key, the same for an email that exists and one that does not; internal';

comment on function app.counter_pin_store(uuid, uuid, uuid, text, text, timestamptz) is 'sets or replaces the PIN of a roster row or of an owner''s own login: checks the email and the PIN, refuses an email another person of the tenant uses (22023 email_taken), stores the bcrypt hash and clears the email''s misses; internal';

create function app.counter_pin_roster_row(p_roster_id uuid)
returns public.staff_roster
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.staff_roster;
begin
  select r.* into v_row from public.staff_roster r where r.id = p_roster_id for update;
  if not found or not app.can_manage_staff(v_row.tenant_id, v_row.store_ids) then
    raise exception 'the roster entry cannot be changed by this member' using errcode = '42501';
  end if;
  if v_row.user_id is distinct from (select auth.uid()) then
    perform app.roster_manager_guard(v_row.tenant_id, v_row.role, v_row.role);
  end if;
  return v_row;
end;
$$;

comment on function app.counter_pin_roster_row(uuid) is 'the roster row a manager''s PIN function acts on, locked: its stores in the caller''s scope (42501 otherwise), and a manager row an owner''s alone unless it is the caller''s own (42501 owner_only)';

create function app.manager_set_counter_pin(p_roster_id uuid, p_email text, p_pin text, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.staff_roster := app.counter_pin_roster_row(p_roster_id);
begin
  if v_row.status = 'inactive' then
    raise exception 'a locked roster entry signs in nowhere' using errcode = '22023', hint = 'inactive';
  end if;
  return app.counter_pin_json(app.counter_pin_store(v_row.tenant_id, v_row.id, null, p_email, p_pin, p_at));
end;
$$;

comment on function app.manager_set_counter_pin(uuid, text, text, timestamptz) is 'sets or resets the sign-in email and PIN of a roster row that is not locked, by an owner or manager whose scope holds its stores (a manager row by an owner, or by that manager themselves); answers the email and when it was set, never the hash';

create function app.manager_remove_counter_pin(p_roster_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.staff_roster := app.counter_pin_roster_row(p_roster_id);
  v_count integer;
begin
  delete from app.counter_pins c where c.tenant_id = v_row.tenant_id and c.roster_id = v_row.id;
  get diagnostics v_count = row_count;
  return jsonb_build_object('removed', v_count > 0);
end;
$$;

comment on function app.manager_remove_counter_pin(uuid) is 'removes the email and PIN sign-in of a roster row, under the rules of manager_set_counter_pin; answers whether there was one';

create function app.manager_counter_pins(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not app.has_tenant_role(p_tenant_id, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only an owner or a manager of the tenant reads the sign-in PINs' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(app.counter_pin_json(c) order by c.email)
    from app.counter_pins c
    left join public.staff_roster r on r.tenant_id = c.tenant_id and r.id = c.roster_id
    where c.tenant_id = p_tenant_id
      and (
        (c.roster_id is not null and app.can_manage_staff(r.tenant_id, r.store_ids))
        or c.user_id = (select auth.uid())
        or (c.roster_id is not null and r.user_id = (select auth.uid()))
      )
  ), '[]'::jsonb);
end;
$$;

comment on function app.manager_counter_pins(uuid) is 'the sign-in emails of the roster rows the caller manages and the caller''s own, with when each PIN was set; for owners and managers of the tenant; never a hash';

-- 5. One's own PIN (the bootstrap) ----------------------------------------------------------------------------------

create function app.counter_my_pin(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null or not app.has_tenant_role(p_tenant_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only a member of the tenant reads their own sign-in' using errcode = '42501';
  end if;
  return (
    select app.counter_pin_json(c)
    from app.counter_pins c
    left join public.staff_roster r on r.tenant_id = c.tenant_id and r.id = c.roster_id
    where c.tenant_id = p_tenant_id and (c.user_id = v_uid or r.user_id = v_uid)
    limit 1
  );
end;
$$;

comment on function app.counter_my_pin(uuid) is 'the caller''s own sign-in email and when its PIN was set, or null; for owners, managers and staff of the tenant';

create function app.counter_set_my_pin(p_tenant_id uuid, p_email text, p_pin text, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_roster public.staff_roster;
begin
  if v_uid is null or not app.has_tenant_role(p_tenant_id, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only an owner or a manager sets their own sign-in PIN' using errcode = '42501';
  end if;
  select r.* into v_roster from public.staff_roster r where r.tenant_id = p_tenant_id and r.user_id = v_uid for update;
  if v_roster.id is not null then
    if v_roster.status = 'inactive' then
      raise exception 'a locked roster entry signs in nowhere' using errcode = '42501';
    end if;
    return app.counter_pin_json(app.counter_pin_store(p_tenant_id, v_roster.id, null, p_email, p_pin, p_at));
  end if;
  return app.counter_pin_json(app.counter_pin_store(p_tenant_id, null, v_uid, p_email, p_pin, p_at));
end;
$$;

comment on function app.counter_set_my_pin(uuid, text, text, timestamptz) is 'an owner or a manager sets their own sign-in email and PIN (the bootstrap of a shop without a Zalo App): on their roster row when they have one, else on their login';

create function app.counter_remove_my_pin(p_tenant_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_count integer;
begin
  if v_uid is null or not app.has_tenant_role(p_tenant_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only a member of the tenant removes their own sign-in' using errcode = '42501';
  end if;
  delete from app.counter_pins c
  where c.tenant_id = p_tenant_id
    and (c.user_id = v_uid or c.roster_id in (select r.id from public.staff_roster r where r.tenant_id = p_tenant_id and r.user_id = v_uid));
  get diagnostics v_count = row_count;
  return jsonb_build_object('removed', v_count > 0);
end;
$$;

comment on function app.counter_remove_my_pin(uuid) is 'removes the caller''s own sign-in email and PIN; answers whether there was one';

-- 6. Sign-in, for the counter-session function -----------------------------------------------------------------------

create function app.counter_pin_sign_in(
  p_brand_key text,
  p_tenant_id uuid,
  p_email text,
  p_pin text,
  p_network_hash text,
  p_notice_version text default null,
  p_notice_shown_at timestamptz default null,
  p_new_user_id uuid default null,
  p_at timestamptz default now()
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_brand_count integer;
  v_brand public.brands;
  v_email text := app.counter_pin_email(p_email);
  v_email_key uuid;
  v_network_key uuid := app.web_key_uuid(app.web_hash_arg(p_network_hash));
  v_locked timestamptz;
  v_pin app.counter_pins;
  v_roster public.staff_roster;
  v_member public.tenant_members;
  v_user uuid;
  v_ok boolean;
  v_gate jsonb;
  v_stores jsonb;
  v_ids jsonb;
begin
  perform app.counter_pin_check_shape(p_pin);
  if p_notice_version is not null and p_notice_version !~ '^[a-z0-9][a-z0-9.-]{0,39}$' then
    raise exception 'a notice version is a legal document version' using errcode = '22023';
  end if;
  select count(*)::integer into v_brand_count
  from (
    select 1 from public.brands b
    where b.brand_key = p_brand_key and (p_tenant_id is null or b.tenant_id = p_tenant_id)
    limit 2
  ) b;
  if v_brand_count = 0 then
    return jsonb_build_object('status', 'unknown_brand');
  end if;
  if v_brand_count > 1 then
    return jsonb_build_object('status', 'ambiguous_brand');
  end if;
  select b.* into v_brand from public.brands b
  where b.brand_key = p_brand_key and (p_tenant_id is null or b.tenant_id = p_tenant_id);
  v_email_key := app.counter_pin_email_key(v_brand.tenant_id, v_email);

  v_locked := greatest(
    app.code_attempt_gate('counter_pin', v_brand.tenant_id, null, v_email_key, p_at),
    app.code_attempt_gate('counter_pin_network', v_brand.tenant_id, null, v_network_key, p_at)
  );
  if v_locked is not null then
    return jsonb_build_object('status', 'locked', 'retry_after', greatest(1, ceil(extract(epoch from v_locked - p_at))::integer));
  end if;

  select c.* into v_pin from app.counter_pins c where c.tenant_id = v_brand.tenant_id and c.email = v_email;
  -- the same bcrypt work whether or not the email exists: an unknown email is checked against a fixed salt
  v_ok := extensions.crypt(p_pin, coalesce(v_pin.pin_hash, '$2a$10$CounterPinUnknownEmailu')) = v_pin.pin_hash;
  if v_ok and v_pin.roster_id is not null then
    select r.* into v_roster from public.staff_roster r where r.tenant_id = v_pin.tenant_id and r.id = v_pin.roster_id for update;
    v_ok := v_roster.id is not null and v_roster.status <> 'inactive';
  elsif v_ok then
    select m.* into v_member from public.tenant_members m where m.tenant_id = v_pin.tenant_id and m.user_id = v_pin.user_id;
    v_ok := v_member.user_id is not null and v_member.role in ('owner', 'manager', 'staff');
  end if;
  if not coalesce(v_ok, false) then
    v_locked := greatest(
      app.code_attempt_record('counter_pin', v_brand.tenant_id, null, v_email_key, p_at),
      app.code_attempt_record('counter_pin_network', v_brand.tenant_id, null, v_network_key, p_at)
    );
    if v_locked is not null then
      return jsonb_build_object('status', 'locked', 'retry_after', greatest(1, ceil(extract(epoch from v_locked - p_at))::integer));
    end if;
    return jsonb_build_object('status', 'refused');
  end if;

  -- the right PIN: the email's misses are forgotten
  delete from app.code_attempts a
  where a.endpoint = 'counter_pin' and a.tenant_id = v_brand.tenant_id and a.subject_kind = 'caller' and a.subject_id = v_email_key;

  if v_roster.id is not null then
    -- the brand's stores first, so nothing is bound for a person who would get no session here
    if not exists (
      select 1 from public.stores st
      where st.tenant_id = v_roster.tenant_id
        and st.id = any (v_brand.store_ids)
        and (v_roster.store_ids is null or st.id = any (v_roster.store_ids))
    ) then
      return jsonb_build_object('status', 'not_in_brand');
    end if;
    v_user := v_roster.user_id;
    if v_user is null then
      -- the notice comes first, so a login is made only for a person who accepted it (and is bound at once)
      if not app.staff_notice_acceptance_valid(v_roster.tenant_id, p_notice_version, p_notice_shown_at, p_at) then
        return jsonb_strip_nulls(jsonb_build_object(
          'status', 'notice_required',
          'notice', app.published_staff_notice(v_roster.tenant_id),
          'contact', app.staff_contact_instructions(v_roster.tenant_id)
        ));
      end if;
      if p_new_user_id is null then
        return jsonb_build_object('status', 'login_needed');
      end if;
      if not app.staff_login_is_fresh(p_new_user_id) then
        raise exception 'the login offered for a first sign-in already belongs to someone' using errcode = '22023';
      end if;
      v_user := p_new_user_id;
      update public.staff_roster r set user_id = v_user where r.id = v_roster.id;
    end if;
    v_gate := app.staff_ops_gate(v_roster.tenant_id, v_user, p_notice_version, p_notice_shown_at, p_at);
    if v_gate is not null then
      return v_gate;
    end if;
    if v_roster.status = 'invited' then
      insert into public.tenant_members (tenant_id, user_id, role, store_ids)
      values (v_roster.tenant_id, v_user, v_roster.role, v_roster.store_ids)
      on conflict (tenant_id, user_id) do nothing;
      update public.staff_roster r set status = 'active', paired_at = p_at where r.id = v_roster.id;
    end if;
    select m.* into v_member from public.tenant_members m where m.tenant_id = v_roster.tenant_id and m.user_id = v_user;
    if v_member.user_id is null or v_member.role not in ('owner', 'manager', 'staff') then
      return jsonb_build_object('status', 'refused');
    end if;
  else
    v_user := v_member.user_id;
    v_gate := app.staff_ops_gate(v_member.tenant_id, v_user, p_notice_version, p_notice_shown_at, p_at);
    if v_gate is not null then
      return v_gate;
    end if;
  end if;

  select
    coalesce(jsonb_agg(app.store_name(st) order by app.store_name(st), st.id), '[]'::jsonb),
    coalesce(jsonb_agg(st.id order by app.store_name(st), st.id), '[]'::jsonb)
  into v_stores, v_ids
  from public.stores st
  where st.tenant_id = v_member.tenant_id
    and st.id = any (v_brand.store_ids)
    and (v_member.store_ids is null or st.id = any (v_member.store_ids));
  if jsonb_array_length(v_ids) = 0 then
    return jsonb_build_object('status', 'not_in_brand');
  end if;
  return jsonb_build_object(
    'status', 'bound',
    'user_id', v_user,
    'tenant_id', v_member.tenant_id,
    'role', v_member.role,
    'store_ids', to_jsonb(v_member.store_ids),
    'stores', v_stores,
    'brand_store_ids', v_ids,
    'display_name', v_roster.display_name
  );
end;
$$;

comment on function app.counter_pin_sign_in(text, uuid, text, text, text, text, timestamptz, uuid, timestamptz) is 'the database half of the counter''s email and PIN sign-in (ADR-087): the brand of the key (unknown_brand, ambiguous_brand), the locks of counter_pin (per email) and counter_pin_network (locked with retry_after), the PIN against its bcrypt hash with the same work for an unknown email, a miss counted for the email and the network (refused, or locked when it set a lock), then the person: login_needed for a roster row without a login (given p_new_user_id, a fresh login is bound), notice_required while the staff notice is not accepted, an invited row made active with its membership, not_in_brand when none of the brand''s stores is in the person''s scope, else bound with the profile the Zalo path answers';

create function app.counter_pin_check_shape(p_pin text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_pin is null or p_pin !~ '^[0-9]{4,6}$' then
    raise exception 'a PIN has 4 to 6 digits' using errcode = '22023', hint = 'invalid_pin';
  end if;
end;
$$;

comment on function app.counter_pin_check_shape(text) is 'refuses a PIN that is not 4 to 6 digits (22023, hint invalid_pin); at sign-in a simple PIN set before is still a PIN';

-- 7. A PIN goes with the person ---------------------------------------------------------------------------------------

create function app.counter_pins_follow_roster()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'inactive' then
    delete from app.counter_pins c where c.tenant_id = new.tenant_id and c.roster_id = new.id;
  end if;
  return null;
end;
$$;

comment on function app.counter_pins_follow_roster() is 'a roster row locked (deactivated) loses its email and PIN sign-in at once';

create trigger staff_roster_counter_pins after update of status on public.staff_roster
for each row when (new.status = 'inactive' and old.status is distinct from new.status)
execute function app.counter_pins_follow_roster();

create function app.counter_pins_follow_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from app.counter_pins c where c.tenant_id = old.tenant_id and c.user_id = old.user_id;
  return null;
end;
$$;

comment on function app.counter_pins_follow_membership() is 'a member removed from the tenant loses the email and PIN sign-in of their own login at once';

create trigger tenant_members_counter_pins after delete on public.tenant_members
for each row execute function app.counter_pins_follow_membership();

-- 8. The API ---------------------------------------------------------------------------------------------------------

create function public.manager_counter_pins(p_tenant uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select app.manager_counter_pins(p_tenant); $$;

comment on function public.manager_counter_pins(uuid) is 'RPC: app.manager_counter_pins';

create function public.manager_set_counter_pin(p_roster_id uuid, p_email text, p_pin text)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$ select app.manager_set_counter_pin(p_roster_id, p_email, p_pin, now()); $$;

comment on function public.manager_set_counter_pin(uuid, text, text) is 'RPC: app.manager_set_counter_pin at the current time';

create function public.manager_remove_counter_pin(p_roster_id uuid)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$ select app.manager_remove_counter_pin(p_roster_id); $$;

comment on function public.manager_remove_counter_pin(uuid) is 'RPC: app.manager_remove_counter_pin';

create function public.counter_my_pin(p_tenant uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select app.counter_my_pin(p_tenant); $$;

comment on function public.counter_my_pin(uuid) is 'RPC: app.counter_my_pin';

create function public.counter_set_my_pin(p_tenant uuid, p_email text, p_pin text)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$ select app.counter_set_my_pin(p_tenant, p_email, p_pin, now()); $$;

comment on function public.counter_set_my_pin(uuid, text, text) is 'RPC: app.counter_set_my_pin at the current time';

create function public.counter_remove_my_pin(p_tenant uuid)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$ select app.counter_remove_my_pin(p_tenant); $$;

comment on function public.counter_remove_my_pin(uuid) is 'RPC: app.counter_remove_my_pin';

create function public.counter_pin_sign_in(
  p_brand_key text,
  p_tenant_id uuid,
  p_email text,
  p_pin text,
  p_network_hash text,
  p_notice_version text default null,
  p_notice_shown_at timestamptz default null,
  p_new_user_id uuid default null
)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select app.counter_pin_sign_in(p_brand_key, p_tenant_id, p_email, p_pin, p_network_hash, p_notice_version, p_notice_shown_at, p_new_user_id, now());
$$;

comment on function public.counter_pin_sign_in(text, uuid, text, text, text, text, timestamptz, uuid) is 'RPC for the counter-session Edge Function only (service_role): app.counter_pin_sign_in at the current time';

revoke all on function app.counter_pin_email(text), app.counter_pin_check(text), app.counter_pin_check_shape(text),
  app.counter_pin_hash(text), app.counter_pin_json(app.counter_pins), app.counter_pin_email_key(uuid, text),
  app.counter_pin_store(uuid, uuid, uuid, text, text, timestamptz), app.counter_pin_roster_row(uuid),
  app.manager_set_counter_pin(uuid, text, text, timestamptz), app.manager_remove_counter_pin(uuid),
  app.manager_counter_pins(uuid), app.counter_my_pin(uuid), app.counter_set_my_pin(uuid, text, text, timestamptz),
  app.counter_remove_my_pin(uuid),
  app.counter_pin_sign_in(text, uuid, text, text, text, text, timestamptz, uuid, timestamptz),
  app.counter_pins_follow_roster(), app.counter_pins_follow_membership()
  from public, anon, authenticated, service_role;

revoke all on function public.manager_counter_pins(uuid), public.manager_set_counter_pin(uuid, text, text),
  public.manager_remove_counter_pin(uuid), public.counter_my_pin(uuid), public.counter_set_my_pin(uuid, text, text),
  public.counter_remove_my_pin(uuid), public.counter_pin_sign_in(text, uuid, text, text, text, text, timestamptz, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.manager_counter_pins(uuid), public.manager_set_counter_pin(uuid, text, text),
  public.manager_remove_counter_pin(uuid), public.counter_my_pin(uuid), public.counter_set_my_pin(uuid, text, text),
  public.counter_remove_my_pin(uuid) to authenticated;
grant execute on function public.counter_pin_sign_in(text, uuid, text, text, text, text, timestamptz, uuid) to service_role;
