-- Web ordering, phase 2A, part 2: minting a web guest through a gate (design proposal Part 2, section 2.2, G1 step 4;
-- ADR-086). The Edge Function web-order-session checks the origin, issues and verifies the signed device id, derives
-- the network key from trusted proxy hops, verifies an existing guest's token, then calls public.web_guest_sign_in
-- (service role only), which
--
-- * checks the origin's brand and modes, the store (the brand's, app.ordering_live, ordering on, the mode among its
--   order types; for a delivery: offered and accepting now);
-- * table gate: resolves the token like customer_table (misses counted per device and per store by the web_table
--   policy, apart from the Mini App's customer_table, and per network by web_order_session_table, with their locks; one
--   table_unknown for every miss);
-- * refuses a blocked device;
-- * limits, counted on app.web_guest_mints: per device 10 (table) and 3 (delivery) sessions an hour; per network 120
--   (table) and 30 (delivery) new devices an hour; per store a soft ceiling of 300 (table) and 100 (delivery) sessions
--   an hour, which alerts the owner and tightens (re-use of a verified guest and devices seen before pass, new devices
--   from a network with 5 or more sessions that hour get busy_try_later) instead of shutting ordering; per project a
--   daily cap of new guest users (600 by default; alerts at 50 % and 80 %; past it only verified guests pass);
-- * re-uses a verified guest of the brand and the same device, or creates the login for the Auth user the function
--   created after a first call answered "create" (so an Auth user exists only once the gate and the limits passed);
-- * records the gate on the login (gate_table_at and gate_table_id, or gate_delivery_at).

-- 1. The limits (one row for the project) ---------------------------------------------------------------------------

create table app.web_order_limits (
  singleton boolean primary key default true check (singleton),
  device_table integer not null default 10 check (device_table between 1 and 100),
  device_delivery integer not null default 3 check (device_delivery between 1 and 100),
  network_new_table integer not null default 120 check (network_new_table between 1 and 10000),
  network_new_delivery integer not null default 30 check (network_new_delivery between 1 and 10000),
  store_table integer not null default 300 check (store_table between 1 and 100000),
  store_delivery integer not null default 100 check (store_delivery between 1 and 100000),
  tightened_network integer not null default 5 check (tightened_network between 1 and 1000),
  web_guest_daily_cap integer not null default 600 check (web_guest_daily_cap between 1 and 100000),
  updated_at timestamptz not null default now()
);

insert into app.web_order_limits (singleton) values (true);

comment on table app.web_order_limits is 'the web guest minting limits of this project (one row): sessions per device an hour, new devices per network an hour, the soft store ceiling an hour (per mode), the busy network threshold of the tightened state, and web_guest_daily_cap, the new guest users per 24 hours, kept under the Auth MAU quota; changed by the service role only';

alter table app.web_order_limits enable row level security;
revoke all on table app.web_order_limits from public, anon, authenticated, service_role;
grant select, update on table app.web_order_limits to service_role;

-- 2. The minting log -------------------------------------------------------------------------------------------------

create table app.web_guest_mints (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  brand_id uuid not null,
  store_id uuid not null,
  mode text not null check (mode in ('table', 'delivery', 'takeaway')),
  device_hash bytea not null check (octet_length(device_hash) = 32),
  network_hash bytea not null check (octet_length(network_hash) = 32),
  new_device boolean not null,
  created_login boolean not null,
  at timestamptz not null
);

create index web_guest_mints_device_idx on app.web_guest_mints (device_hash, mode, at);
create index web_guest_mints_network_idx on app.web_guest_mints (network_hash, mode, at);
create index web_guest_mints_store_idx on app.web_guest_mints (store_id, mode, at);
create index web_guest_mints_created_idx on app.web_guest_mints (at) where created_login;

comment on table app.web_guest_mints is 'one row per web guest session the gate let through (a new guest or a verified one re-used): the keyed hashes of the device and the network (never the address, the user agent or the device id), the store and the mode; the limits count it; kept 31 days (a device is "seen before" for 30 days)';

alter table app.web_guest_mints enable row level security;
revoke all on table app.web_guest_mints from public, anon, authenticated, service_role;

-- 3. Code-attempt policies for web table-token misses -----------------------------------------------------------------

alter table app.code_attempt_policies drop constraint code_attempt_policies_endpoint_check;
alter table app.code_attempt_policies add constraint code_attempt_policies_endpoint_check check (endpoint = any (array[
  'staff_verify_redemption', 'staff_member_lookup', 'loyalty_member_lookup', 'customer_redeem', 'staff_submit_bill',
  'customer_counter_claim', 'customer_table', 'customer_call_staff', 'customer_place_order', 'request_app', 'request_website',
  'staff_clock_in', 'counter_member_lookup', 'customer_stamp_code', 'customer_invoice_request', 'customer_change_pickup',
  'customer_inbox_read', 'customer_marketing', 'customer_claim_code', 'manager_offer_write', 'manager_promo_code',
  'manager_store_info', 'customer_favourite', 'customer_feedback', 'manager_feedback_answer',
  'web_order_session_table', 'web_order_session_delivery', 'web_order_new_device', 'web_table'
]::text[]));

-- web_table: a web guest's table-token misses (at minting per device, in customer_table, customer_call_staff and
-- customer_place_order per guest) and the store's, 10 and 50 in 15 minutes like customer_table but apart from it: a
-- guest costs nothing to mint, so a web flood may lock the store's web table entry but never the Mini App's;
-- web_order_session_table: table-token misses at minting per network (a coarse ceiling: 40 per 15 minutes, a
-- prankster's guesses do not lock a whole Wi-Fi early; the device and the store are counted by web_table);
-- web_order_session_delivery and web_order_new_device: the names the owner alerts of the delivery ceiling and of the
-- daily cap carry (the counts themselves are on app.web_guest_mints, per mode); never locking
insert into app.code_attempt_policies (endpoint, counts, caller_max, scope_max, window_length, lockout) values
  ('web_table', 'misses', 10, 50, interval '15 minutes', interval '15 minutes'),
  ('web_order_session_table', 'misses', 40, 10000, interval '15 minutes', interval '15 minutes'),
  ('web_order_session_delivery', 'calls', 1000, 10000, interval '1 hour', interval '1 minute'),
  ('web_order_new_device', 'calls', 1000, 10000, interval '1 hour', interval '1 minute');

-- 4. Helpers --------------------------------------------------------------------------------------------------------

create function app.web_key_uuid(p_hash bytea)
returns uuid
language sql
immutable
set search_path = ''
as $$
  -- the first 16 bytes of a keyed hash as a version-4 style uuid: app.code_attempts keys callers by uuid
  select encode(set_byte(set_byte(substring(p_hash from 1 for 16), 6, (get_byte(p_hash, 6) & 15) | 64), 8, (get_byte(p_hash, 8) & 63) | 128), 'hex')::uuid;
$$;

comment on function app.web_key_uuid(bytea) is 'a device or network keyed hash mapped to a uuid (its first 16 bytes, version and variant bits set) for app.code_attempts; internal';

create function app.web_hash_arg(p_hex text)
returns bytea
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_hex is null or p_hex !~ '^[0-9a-f]{64}$' then
    raise exception 'a device or network key is 64 lower-case hex digits' using errcode = '22023';
  end if;
  return decode(p_hex, 'hex');
end;
$$;

comment on function app.web_hash_arg(text) is 'a 64-hex-digit keyed hash from the minting function as bytes; 22023 for any other shape; internal';

revoke all on function app.web_key_uuid(bytea), app.web_hash_arg(text) from public, anon, authenticated;

-- 5. Minting --------------------------------------------------------------------------------------------------------

create function app.web_guest_sign_in(
  p_brand uuid,
  p_origin text,
  p_mode text,
  p_store_code text,
  p_table_token text,
  p_device_hash text,
  p_network_hash text,
  p_verified_user uuid,
  p_new_user_id uuid,
  p_at timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device bytea := app.web_hash_arg(p_device_hash);
  v_network bytea := app.web_hash_arg(p_network_hash);
  v_device_uuid uuid;
  v_network_uuid uuid;
  v_origin app.web_order_origins;
  v_store public.stores;
  v_store_id uuid;
  v_settings public.store_ordering_settings;
  v_limits app.web_order_limits;
  v_state jsonb;
  v_table jsonb;
  v_table_id uuid;
  v_locked timestamptz;
  v_login app.customer_logins;
  v_known boolean;
  v_count integer;
  v_cap_count integer;
  v_oldest timestamptz;
  v_user auth.users;
  v_created boolean := false;
begin
  if p_brand is null or p_at is null or p_mode is null or p_mode not in ('table', 'delivery', 'takeaway') then
    raise exception 'web_guest_sign_in needs a brand, a mode (table, delivery or takeaway) and an instant' using errcode = '22023';
  end if;
  if (p_mode = 'table') <> (p_table_token is not null) then
    raise exception 'a table token comes with the table mode only' using errcode = '22023';
  end if;
  v_device_uuid := app.web_key_uuid(v_device);
  v_network_uuid := app.web_key_uuid(v_network);

  -- the origin and its modes; the store of the brand, live, on, with the mode among its order types
  select o.* into v_origin from app.web_order_origins o where o.origin = p_origin and o.brand_id = p_brand and o.active;
  if v_origin.id is null or not (p_mode = any (v_origin.modes)) then
    return jsonb_build_object('state', 'refused', 'refusal', 'mode_not_offered');
  end if;
  v_store_id := app.customer_brand_store(p_brand, p_store_code);
  if v_store_id is null then
    return jsonb_build_object('state', 'refused', 'refusal', 'store_unknown');
  end if;
  select s.* into v_store from public.stores s where s.id = v_store_id;
  select o.* into v_settings from public.store_ordering_settings o where o.store_id = v_store_id;
  if v_settings.store_id is null or not app.ordering_live(v_settings) or not v_settings.ordering_enabled
     or not (p_mode = any (v_settings.order_types)) then
    return jsonb_build_object('state', 'refused', 'refusal', 'mode_not_offered');
  end if;
  if p_mode = 'delivery' then
    -- no token for a delivery: the gate is open only while the store offers delivery and takes orders now
    if not app.delivery_offered(v_store_id) then
      return jsonb_build_object('state', 'refused', 'refusal', 'mode_not_offered');
    end if;
    v_state := app.ordering_state(v_store_id, 'delivery', p_at);
    if not (v_state ->> 'accepting')::boolean then
      return jsonb_build_object('state', 'refused', 'refusal', 'not_accepting', 'ordering', v_state);
    end if;
  end if;

  -- one minting at a time per device
  perform pg_advisory_xact_lock(hashtextextended('fnb-web-mint:' || p_device_hash, 0));

  if p_mode = 'table' then
    v_locked := app.code_attempt_gate('web_order_session_table', v_store.tenant_id, v_store_id, v_network_uuid, p_at);
    if v_locked is not null then
      return jsonb_build_object('state', 'refused', 'refusal', 'rate_limited', 'retry_at', v_locked);
    end if;
    v_table := app.table_from_token(v_store.tenant_id, v_store_id, p_table_token, v_device_uuid, p_at, 'web_table');
    if v_table ->> 'state' <> 'ok' then
      if v_table ->> 'refusal' = 'table_unknown' then
        perform app.code_attempt_record('web_order_session_table', v_store.tenant_id, v_store_id, v_network_uuid, p_at);
      end if;
      return v_table - 'table_id' - 'label' - 'area';
    end if;
    v_table_id := (v_table ->> 'table_id')::uuid;
  end if;

  if app.web_blocked(v_store.tenant_id, 'device', v_device, p_at) then
    return jsonb_build_object('state', 'refused', 'refusal', 'blocked');
  end if;

  -- a verified guest: the user the function proved by its token, of this brand, on this device
  if p_verified_user is not null then
    select l.* into v_login
    from app.customer_logins l
    join app.web_order_origins o on o.id = l.web_origin_id and o.tenant_id = l.tenant_id
    join auth.users u on u.id = l.user_id
    where l.user_id = p_verified_user
      and l.channel = 'web'
      and o.brand_id = p_brand
      and o.active
      and l.device_key_hash = v_device
      and u.raw_app_meta_data ->> 'kind' = 'customer'
      and u.raw_app_meta_data ->> 'channel' = 'web'
      and u.raw_app_meta_data ->> 'brand_id' = p_brand::text;
  end if;

  select x.* into v_limits from app.web_order_limits x where x.singleton;

  -- per device: sessions an hour in this mode
  select count(*), min(m.at) into v_count, v_oldest
  from app.web_guest_mints m
  where m.device_hash = v_device and m.mode = p_mode and m.at > p_at - interval '1 hour';
  if v_count >= (case p_mode when 'table' then v_limits.device_table else v_limits.device_delivery end) then
    return jsonb_build_object('state', 'refused', 'refusal', 'rate_limited', 'retry_at', v_oldest + interval '1 hour');
  end if;

  if v_login.id is null then
    v_known := exists (
        select 1 from app.customer_logins l join app.web_order_origins o on o.id = l.web_origin_id
        where l.channel = 'web' and o.brand_id = p_brand and l.device_key_hash = v_device)
      or exists (select 1 from app.web_guest_mints m where m.device_hash = v_device and m.at > p_at - interval '30 days');
    -- per network: new devices an hour in this mode, a coarse ceiling, never a block
    if not v_known then
      select count(*), min(m.at) into v_count, v_oldest
      from app.web_guest_mints m
      where m.network_hash = v_network and m.mode = p_mode and m.new_device and m.at > p_at - interval '1 hour';
      if v_count >= (case p_mode when 'table' then v_limits.network_new_table else v_limits.network_new_delivery end) then
        return jsonb_build_object('state', 'refused', 'refusal', 'rate_limited', 'retry_at', v_oldest + interval '1 hour');
      end if;
    end if;
    -- per store: a soft ceiling; past it the owner is alerted and new devices from busy networks wait
    select count(*) into v_count
    from app.web_guest_mints m
    where m.store_id = v_store_id and m.mode = p_mode and m.at > p_at - interval '1 hour';
    if v_count >= (case p_mode when 'table' then v_limits.store_table else v_limits.store_delivery end) then
      -- the owner hears of the tightened state once an hour per store and mode, however many guests it turns away
      perform app.raise_alert(v_store.tenant_id, 'code_guessing_lockout',
        case p_mode when 'table' then 'web_order_session_table' else 'web_order_session_delivery' end || ':store:' || v_store_id::text,
        'operations', p_at, v_store_id, null, null, null,
        jsonb_build_object('endpoint', case p_mode when 'table' then 'web_order_session_table' else 'web_order_session_delivery' end,
          'subject', 'store', 'attempts', v_count + 1,
          'max_attempts', case p_mode when 'table' then v_limits.store_table else v_limits.store_delivery end,
          'window_minutes', 60, 'lockout_minutes', 0),
        null, true)
      where not exists (
        select 1 from public.alert_events e
        where e.tenant_id = v_store.tenant_id and e.rule_key = 'code_guessing_lockout'
          and e.dedupe_key = 'code_guessing_lockout:' || case p_mode when 'table' then 'web_order_session_table' else 'web_order_session_delivery' end || ':store:' || v_store_id::text
          and e.opened_at > p_at - interval '1 hour');
      if not v_known and (
        select count(*) from app.web_guest_mints m where m.network_hash = v_network and m.at > p_at - interval '1 hour'
      ) >= v_limits.tightened_network then
        return jsonb_build_object('state', 'refused', 'refusal', 'busy_try_later');
      end if;
    end if;
    -- per project: new guest users in 24 hours
    select count(*) into v_cap_count from app.web_guest_mints m where m.created_login and m.at > p_at - interval '24 hours';
    if v_cap_count >= v_limits.web_guest_daily_cap then
      return jsonb_build_object('state', 'refused', 'refusal', 'over_capacity');
    end if;

    -- the Auth user is created by the function only after this answer, and the second call creates the login
    if p_new_user_id is null then
      return jsonb_build_object('state', 'create', 'tenant_id', v_store.tenant_id, 'brand_id', p_brand,
        'app_metadata', jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', v_store.tenant_id, 'brand_id', p_brand, 'customer_id', null));
    end if;
    select u.* into v_user from auth.users u where u.id = p_new_user_id;
    if v_user.id is null
       or v_user.raw_app_meta_data ->> 'kind' is distinct from 'customer'
       or v_user.raw_app_meta_data ->> 'channel' is distinct from 'web'
       or v_user.raw_app_meta_data ->> 'brand_id' is distinct from p_brand::text
       or v_user.raw_app_meta_data ->> 'tenant_id' is distinct from v_store.tenant_id::text
       or exists (select 1 from app.customer_logins l where l.user_id = p_new_user_id)
       or exists (select 1 from public.tenant_members m where m.user_id = p_new_user_id) then
      raise exception 'the new user is not a fresh web guest of this brand' using errcode = '22023';
    end if;
    insert into app.customer_logins (tenant_id, channel, web_origin_id, user_id, device_key_hash, created_at, updated_at)
    values (v_store.tenant_id, 'web', v_origin.id, p_new_user_id, v_device, p_at, p_at)
    returning * into v_login;
    v_created := true;
    if v_cap_count + 1 in (ceil(v_limits.web_guest_daily_cap * 0.5)::integer, ceil(v_limits.web_guest_daily_cap * 0.8)::integer) then
      perform app.raise_alert(v_store.tenant_id, 'code_guessing_lockout',
        'web_order_new_device:project:' || case when v_cap_count + 1 = ceil(v_limits.web_guest_daily_cap * 0.5)::integer then '50' else '80' end,
        'operations', p_at, null, null, null, null,
        jsonb_build_object('endpoint', 'web_order_new_device', 'subject', 'tenant', 'attempts', v_cap_count + 1,
          'max_attempts', v_limits.web_guest_daily_cap, 'window_minutes', 1440, 'lockout_minutes', 0),
        null, true);
    end if;
  end if;

  insert into app.web_guest_mints (tenant_id, brand_id, store_id, mode, device_hash, network_hash, new_device, created_login, at)
  values (v_store.tenant_id, p_brand, v_store_id, p_mode, v_device, v_network,
    v_created and not coalesce(v_known, false), v_created, p_at);

  update app.customer_logins l
  set gate_table_at = case when p_mode = 'table' then p_at else l.gate_table_at end,
      gate_table_id = case when p_mode = 'table' then v_table_id else l.gate_table_id end,
      gate_delivery_at = case when p_mode in ('delivery', 'takeaway') then p_at else l.gate_delivery_at end,
      updated_at = p_at
  where l.id = v_login.id
  returning * into v_login;

  return jsonb_build_object('state', case when v_created then 'created' else 'reused' end,
    'user_id', v_login.user_id, 'tenant_id', v_login.tenant_id, 'brand_id', p_brand, 'mode', p_mode,
    'table', case when p_mode = 'table' then jsonb_build_object('label', v_table ->> 'label', 'area', v_table ->> 'area') end,
    'gate_expires_at', p_at + app.web_gate_hours());
end;
$$;

comment on function app.web_guest_sign_in(uuid, text, text, text, text, text, text, uuid, uuid, timestamptz) is 'web-order-session''s call (service role only): checks the origin''s brand and modes, the store and its mode, the table token (table) or the delivery state, the device block and the limits (per device, per network for new devices, the soft store ceiling, the project''s daily cap); re-uses the verified guest (p_verified_user, of the brand and the device) or answers create, then, given the Auth user the function created (p_new_user_id), creates the web login; records the gate; answers state created, reused, create or refused with one refusal code';

revoke all on function app.web_guest_sign_in(uuid, text, text, text, text, text, text, uuid, uuid, timestamptz) from public, anon, authenticated;

create function public.web_guest_sign_in(
  p_brand uuid,
  p_origin text,
  p_mode text,
  p_store_code text,
  p_table_token text,
  p_device_hash text,
  p_network_hash text,
  p_verified_user uuid,
  p_new_user_id uuid
)
returns jsonb
language sql
security definer
set search_path = ''
as $$ select app.web_guest_sign_in(p_brand, p_origin, p_mode, p_store_code, p_table_token, p_device_hash, p_network_hash, p_verified_user, p_new_user_id, now()); $$;

comment on function public.web_guest_sign_in(uuid, text, text, text, text, text, text, uuid, uuid) is 'RPC for the Edge Function web-order-session only (service role): app.web_guest_sign_in at the current time';

revoke all on function public.web_guest_sign_in(uuid, text, text, text, text, text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.web_guest_sign_in(uuid, text, text, text, text, text, text, uuid, uuid) to service_role;
