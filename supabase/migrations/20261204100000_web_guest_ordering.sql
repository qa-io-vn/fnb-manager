-- Web ordering, phase 2A, part 1 (design proposal "multi-system and web ordering", Part 2, guest identity G1;
-- ADR-086): a customer login of channel web, bound to a brand's web origin instead of a Zalo App, orders through the
-- same customer_* functions as the Mini App.
--
-- * app.web_order_origins: which ordering origin serves which brand in which modes (table, delivery, takeaway).
-- * app.customer_logins gains channel ('zalo' or 'web'), web_origin_id, the device's keyed hash and the gate times;
--   the Zalo ids become nullable under one check, so a login is exactly one of the two kinds.
-- * The brand of a login is found through app.customer_login_brand (its Zalo App's or its web origin's brand), and the
--   stores through app.customer_brand_store(s); the old app-keyed helpers stay as thin wrappers for one release.
-- * Default deny: app.customer_session() stays the Zalo session (every member-only function keeps refusing a web
--   guest with 42501); the ordering functions read the new app.customer_ordering_session(), which takes both.
-- * orders.channel records the channel; orders.source stays 'app' for every customer order (the replay index, the
--   iPOS bill-step trigger and the invoice tables key on it).
-- * customer_place_order re-checks a web guest's mode and gate, caps a web guest's table rounds per table and its
--   deliveries at one open; customer_call_staff needs a fresh table gate; customer_menu answers the store's phone.
-- * A web guest's table token is tried only with a fresh table gate at the store, and its misses count under web_table,
--   apart from the Mini App's customer_table (app.customer_table_from_token), so web guesses never lock the Mini App.

-- 1. The web ordering origins ---------------------------------------------------------------------------------------

create table app.web_order_origins (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  brand_id uuid not null,
  origin text not null unique check (
    origin ~ '^https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+(:[0-9]{1,5})?$'
    or origin ~ '^http://(127\.0\.0\.1|localhost):[0-9]{1,5}$'
  ),
  modes text[] not null check (
    cardinality(modes) between 1 and 3
    and array_position(modes, null) is null
    and modes <@ array['table', 'delivery', 'takeaway']::text[]
  ),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, brand_id) references public.brands (tenant_id, id) on delete cascade
);

create index web_order_origins_brand_idx on app.web_order_origins (brand_id) where active;

comment on table app.web_order_origins is 'the ordering web origins (scheme, host and port, no path) and the modes each serves for its brand: the Edge Function web-order-session reads its own copy from WEB_ORDER_ORIGINS, and the SQL checks against this table at minting and again at every placement, so the two must agree; an origin is switched off with active = false, never deleted while guest logins use it; written by the service role only';
comment on column app.web_order_origins.modes is 'the web modes of the origin: table (a table QR), delivery, takeaway; a mode must also be among the store''s order types';

create trigger web_order_origins_set_updated_at before update on app.web_order_origins for each row execute function app.set_updated_at();

alter table app.web_order_origins enable row level security;
revoke all on table app.web_order_origins from public, anon, authenticated, service_role;
grant select, insert, update on table app.web_order_origins to service_role;

-- 2. Customer logins of channel web ---------------------------------------------------------------------------------

alter table app.customer_logins
  add column channel text not null default 'zalo' check (channel in ('zalo', 'web')),
  add column web_origin_id uuid,
  add column device_key_hash bytea check (device_key_hash is null or octet_length(device_key_hash) = 32),
  add column gate_table_at timestamptz,
  add column gate_table_id uuid,
  add column gate_delivery_at timestamptz,
  alter column zalo_app_id drop not null,
  alter column zalo_user_id drop not null;

alter table app.customer_logins
  add constraint customer_logins_one_kind check (
    (channel = 'zalo' and zalo_app_id is not null and zalo_user_id is not null and web_origin_id is null
      and device_key_hash is null and gate_table_at is null and gate_table_id is null and gate_delivery_at is null)
    or (channel = 'web' and web_origin_id is not null and zalo_app_id is null and zalo_user_id is null
      and device_key_hash is not null and customer_id is null)
  ),
  add constraint customer_logins_web_origin_user_key unique (web_origin_id, user_id),
  add constraint customer_logins_web_origin_fkey foreign key (tenant_id, web_origin_id) references app.web_order_origins (tenant_id, id),
  add constraint customer_logins_gate_table_fkey foreign key (tenant_id, gate_table_id) references public.store_tables (tenant_id, id) on delete set null (gate_table_id);

create index customer_logins_web_device_idx on app.customer_logins (web_origin_id, device_key_hash) where channel = 'web';
create index customer_logins_web_gate_table_idx on app.customer_logins (gate_table_id) where gate_table_id is not null;

comment on column app.customer_logins.channel is 'zalo: a login of the customer Mini App, bound to a Zalo App and a Zalo user id; web: a guest of a web ordering origin (web_origin_id), with no Zalo ids, never joined (customer_id null)';
comment on column app.customer_logins.device_key_hash is 'web only: HMAC-SHA-256 under the function''s key of the signed device id the ordering page keeps; limits and blocks key on it, never on the address or the user agent';
comment on column app.customer_logins.gate_table_at is 'web only: when the guest last passed the table gate (a valid table token), at gate_table_id; customer_place_order and customer_call_staff refuse a table write 12 hours after it (gate_expired)';
comment on column app.customer_logins.gate_delivery_at is 'web only: when the guest last passed the delivery gate; a delivery (or a takeaway) is refused 12 hours after it (gate_expired)';

-- 3. The channel of an order ----------------------------------------------------------------------------------------

alter table public.orders add column channel text check (channel in ('zalo', 'web'));

-- every customer order so far came from the Mini App; the backfill keeps updated_at, which the board and the sales
-- facts read
alter table public.orders disable trigger orders_set_updated_at;
update public.orders set channel = 'zalo' where source = 'app' and channel is null;
alter table public.orders enable trigger orders_set_updated_at;

alter table public.orders add constraint orders_channel_source check ((source = 'app') = (channel is not null));

-- a customer order written without a channel (the Mini App's own path names it; older writers and fixtures do not)
-- is a Mini App order
create function app.orders_default_channel()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.source = 'app' and new.channel is null then
    new.channel := 'zalo';
  end if;
  return new;
end;
$$;

comment on function app.orders_default_channel() is 'trigger: a customer order (source app) inserted without a channel is a Mini App order (zalo)';

revoke all on function app.orders_default_channel() from public, anon, authenticated, service_role;

create trigger orders_default_channel before insert on public.orders for each row execute function app.orders_default_channel();

create index orders_table_open_idx on public.orders (table_id)
  where table_id is not null and status not in ('completed', 'cancelled', 'delivery_failed');

comment on column public.orders.channel is 'the channel of a customer order (source app): zalo (the Mini App) or web (a web guest); null for a counter order; kept when the guest login is purged; the counter''s "Web" tag and the report split read it';

-- 4. Store settings for web table orders -----------------------------------------------------------------------------

alter table public.store_ordering_settings
  add column table_open_orders_max integer not null default 15 check (table_open_orders_max between 1 and 40),
  add column table_qr_target text not null default 'zalo' check (table_qr_target in ('zalo', 'web', 'both'));

comment on column public.store_ordering_settings.table_open_orders_max is 'the most unpaid open orders one table may hold at a time from web guests paying at the counter (rounds of one evening, paid once at the end), whatever login placed them; 1 to 40, 15 by default';
comment on column public.store_ordering_settings.table_qr_target is 'what a printed table card opens: zalo (the customer Mini App), web (the web ordering page) or both; table_qr_links answers both links and this choice';

-- 5. The brand and the stores of a login ----------------------------------------------------------------------------

create function app.customer_brand_stores(p_brand_id uuid)
returns table (store_id uuid, code text, name text, address text, opening_hours jsonb, timezone text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, app.customer_store_code(s.code, s.external_id), app.store_name(s), s.address, s.opening_hours, s.timezone
  from public.brands b
  join public.stores s on s.tenant_id = b.tenant_id and s.id = any (b.store_ids)
  where b.id = p_brand_id
    and s.active
    and app.customer_store_code(s.code, s.external_id) is not null;
$$;

comment on function app.customer_brand_stores(uuid) is 'the active stores of a brand that have a customer store code (app.customer_store_code), each under its shown name (app.store_name, ADR-081); internal';

create function app.customer_brand_store(p_brand_id uuid, p_code text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select case when count(*) = 1 then (array_agg(s.store_id))[1] end
  from app.customer_brand_stores(p_brand_id) s
  where s.code = btrim(p_code);
$$;

comment on function app.customer_brand_store(uuid, text) is 'the store of a brand named by a customer store code, or null when no store or more than one carries it; internal';

-- the old names, kept as thin wrappers for one release
create or replace function app.customer_app_stores(p_zalo_app_id uuid)
returns table (store_id uuid, code text, name text, address text, opening_hours jsonb, timezone text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.* from public.zalo_apps a cross join lateral app.customer_brand_stores(a.brand_id) s where a.id = p_zalo_app_id;
$$;

comment on function app.customer_app_stores(uuid) is 'the active stores of the brand of a Zalo App that have a customer store code; a wrapper of app.customer_brand_stores kept for one release';

create or replace function app.customer_app_store(p_zalo_app_id uuid, p_code text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select app.customer_brand_store((select a.brand_id from public.zalo_apps a where a.id = p_zalo_app_id), p_code);
$$;

comment on function app.customer_app_store(uuid, text) is 'the store of the Zalo App''s brand named by a customer store code, or null; a wrapper of app.customer_brand_store kept for one release';

create or replace function app.customer_login_brand(p_login app.customer_logins)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select case p_login.channel
    when 'zalo' then (select a.brand_id from public.zalo_apps a where a.id = p_login.zalo_app_id and a.tenant_id = p_login.tenant_id)
    when 'web' then (select o.brand_id from app.web_order_origins o where o.id = p_login.web_origin_id and o.tenant_id = p_login.tenant_id)
  end;
$$;

comment on function app.customer_login_brand(app.customer_logins) is 'the brand of a customer login: its Zalo App''s brand (channel zalo) or its web origin''s brand (channel web); internal';

-- 6. The sessions ---------------------------------------------------------------------------------------------------

-- the Zalo session, unchanged in effect: a web login has no Zalo App and is refused, so every member-only function
-- (wallet, stamps, offers, vouchers, inbox, favourites, invoices, data rights, customer_home and the store's Wi-Fi)
-- keeps answering 42501 to a web guest
create or replace function app.customer_session()
returns app.customer_logins
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_metadata jsonb := (select auth.jwt()) -> 'app_metadata';
  v_login app.customer_logins;
begin
  if v_metadata ->> 'kind' is distinct from 'customer' then
    raise exception 'a customer session is required' using errcode = '42501';
  end if;
  select l.* into v_login
  from app.customer_logins l
  join public.zalo_apps a on a.id = l.zalo_app_id and a.tenant_id = l.tenant_id
  where l.user_id = (select auth.uid())
    and l.channel = 'zalo'
    and a.status = 'active'
    and l.tenant_id::text = lower(v_metadata ->> 'tenant_id');
  if v_login.id is null or exists (select 1 from public.tenant_members m where m.user_id = v_login.user_id) then
    raise exception 'a customer session is required' using errcode = '42501';
  end if;
  return v_login;
end;
$$;

comment on function app.customer_session() is 'the customer login of the Mini App caller: a JWT whose app_metadata.kind is customer, whose app_metadata.tenant_id is the login''s tenant, signed in as a channel zalo login of an active Zalo App and without a tenant_members row; 42501 for every other caller, a web guest included (the member-only functions read it)';

create function app.customer_ordering_session()
returns app.customer_logins
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_metadata jsonb := (select auth.jwt()) -> 'app_metadata';
  v_login app.customer_logins;
begin
  if v_metadata ->> 'kind' is distinct from 'customer' then
    raise exception 'a customer session is required' using errcode = '42501';
  end if;
  select l.* into v_login
  from app.customer_logins l
  where l.user_id = (select auth.uid())
    and l.tenant_id::text = lower(v_metadata ->> 'tenant_id')
    and (
      (l.channel = 'zalo' and exists (
        select 1 from public.zalo_apps a where a.id = l.zalo_app_id and a.tenant_id = l.tenant_id and a.status = 'active'))
      or (l.channel = 'web' and v_metadata ->> 'channel' = 'web' and exists (
        select 1 from app.web_order_origins o where o.id = l.web_origin_id and o.tenant_id = l.tenant_id and o.active))
    );
  if v_login.id is null or exists (select 1 from public.tenant_members m where m.user_id = v_login.user_id) then
    raise exception 'a customer session is required' using errcode = '42501';
  end if;
  return v_login;
end;
$$;

comment on function app.customer_ordering_session() is 'the customer login of the caller for the ordering functions: a Mini App login of an active Zalo App, or a web guest (app_metadata.channel web) of an active web origin; the tenant of the JWT must be the login''s; never a tenant member; 42501 otherwise';

revoke all on function app.customer_brand_stores(uuid), app.customer_brand_store(uuid, text), app.customer_ordering_session()
  from public, anon, authenticated;

create or replace function app.customer_menu_store(p_store_code text)
returns table (login app.customer_logins, store_id uuid, brand_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_ordering_session();
  v_brand uuid := app.customer_login_brand(v_login);
  v_store uuid;
begin
  v_store := app.customer_brand_store(v_brand, p_store_code);
  if v_store is null then
    raise exception 'the store is not a store of this app' using errcode = '22023';
  end if;
  return query select v_login, v_store, v_brand;
end;
$$;

comment on function app.customer_menu_store(text) is 'the ordering session (a Mini App login or a web guest), and the store its brand names by a store code; 42501 without a session, 22023 for a store that is not the brand''s';

-- 7. The web guest's mode and gate ----------------------------------------------------------------------------------

create function app.web_gate_hours()
returns interval
language sql
immutable
set search_path = ''
as $$ select interval '12 hours' $$;

comment on function app.web_gate_hours() is 'how long a web guest''s gate (table or delivery) lets it write: 12 hours';

create function app.web_guest_refusal(p_login app.customer_logins, p_type text, p_table_id uuid, p_at timestamptz)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_login.channel is distinct from 'web' then null
    when not exists (
      select 1 from app.web_order_origins o
      where o.id = p_login.web_origin_id and o.active and p_type = any (o.modes)
    ) then 'mode_not_offered'
    when p_type = 'table' and (
      p_login.gate_table_at is null or p_login.gate_table_at <= p_at - app.web_gate_hours()
      or p_login.gate_table_id is distinct from p_table_id
    ) then 'gate_expired'
    when p_type in ('delivery', 'takeaway') and (
      p_login.gate_delivery_at is null or p_login.gate_delivery_at <= p_at - app.web_gate_hours()
    ) then 'gate_expired'
  end;
$$;

comment on function app.web_guest_refusal(app.customer_logins, text, uuid, timestamptz) is 'null for a Mini App login; for a web guest: mode_not_offered when the type is not among the current modes of its (active) origin, gate_expired when the matching gate is missing, 12 hours old or (table) of another table; internal';

revoke all on function app.web_gate_hours(), app.web_guest_refusal(app.customer_logins, text, uuid, timestamptz) from public, anon, authenticated;

-- table-token misses of web guests are counted apart (endpoint web_table, its policy in web_guest_sign_in): a web guest
-- costs nothing to mint, so its guesses must never lock a store's table QR for the Mini App's diners (customer_table)
drop function app.table_from_token(uuid, uuid, text, uuid, timestamptz);

create function app.table_from_token(p_tenant_id uuid, p_store_id uuid, p_token text, p_caller uuid, p_at timestamptz,
  p_endpoint text default 'customer_table')
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_locked timestamptz;
  v_table public.store_tables;
begin
  if p_endpoint is null or p_endpoint not in ('customer_table', 'web_table') then
    raise exception 'a table token is counted under customer_table or web_table' using errcode = '22023';
  end if;
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'a table token is 1 to 64 of A-Z, a-z, 0-9, _ and -' using errcode = '22023';
  end if;
  v_locked := app.code_attempt_gate(p_endpoint, p_tenant_id, p_store_id, p_caller, p_at);
  if v_locked is not null then
    return jsonb_build_object('state', 'refused', 'refusal', 'rate_limited', 'retry_at', v_locked);
  end if;
  select t.* into v_table
  from public.store_tables t
  where t.qr_token_sha256 = app.table_qr_hash(p_token)
    and t.store_id = p_store_id
    and t.tenant_id = p_tenant_id
    and t.active;
  if v_table.id is null then
    perform app.code_attempt_record(p_endpoint, p_tenant_id, p_store_id, p_caller, p_at);
    return jsonb_build_object('state', 'refused', 'refusal', 'table_unknown');
  end if;
  return jsonb_build_object('state', 'ok', 'table_id', v_table.id, 'label', v_table.label, 'area', v_table.area);
end;
$$;

comment on function app.table_from_token(uuid, uuid, text, uuid, timestamptz, text) is 'resolves a table token at a store for a caller: the active table whose current token hashes to it, or the refusal table_unknown for any miss (unknown, rotated, inactive or another store''s token), which counts against the caller and the store under p_endpoint: customer_table for a Mini App customer, web_table for a web guest (each 10 and 50 in 15 minutes, then a 15-minute lock answered rate_limited with retry_at and the code_guessing_lockout alert; the two never lock each other); 22023 for a malformed token or another endpoint';

create function app.customer_table_from_token(p_login app.customer_logins, p_tenant_id uuid, p_store_id uuid, p_token text, p_at timestamptz)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if p_login.channel is distinct from 'web' then
    return app.table_from_token(p_tenant_id, p_store_id, p_token, p_login.user_id, p_at, 'customer_table');
  end if;
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'a table token is 1 to 64 of A-Z, a-z, 0-9, _ and -' using errcode = '22023';
  end if;
  -- a web guest tries a token only with a fresh table gate at a table of this store; without one nothing is counted
  if p_login.gate_table_at is null or p_login.gate_table_at <= p_at - app.web_gate_hours()
     or not exists (select 1 from public.store_tables t where t.id = p_login.gate_table_id and t.store_id = p_store_id) then
    return jsonb_build_object('state', 'refused', 'refusal', 'gate_expired');
  end if;
  return app.table_from_token(p_tenant_id, p_store_id, p_token, p_login.user_id, p_at, 'web_table');
end;
$$;

comment on function app.customer_table_from_token(app.customer_logins, uuid, uuid, text, timestamptz) is 'a customer function''s table token for its login: a Mini App login''s misses count under customer_table; a web guest needs a fresh table gate at a table of the store (else gate_expired, nothing counted) and its misses count under web_table, so web guesses never lock the Mini App''s table QR; 22023 for a malformed token; internal';

revoke all on function app.table_from_token(uuid, uuid, text, uuid, timestamptz, text),
  app.customer_table_from_token(app.customer_logins, uuid, uuid, text, timestamptz) from public, anon, authenticated, service_role;

-- customer_table (latest in tables_and_calls): the token through the login's counter
create or replace function app.customer_table(p_store_code text, p_table_token text, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_ctx record;
  v_tenant uuid;
  v_found jsonb;
begin
  select c.* into v_ctx from app.customer_menu_store(p_store_code) c;
  select s.tenant_id into v_tenant from public.stores s where s.id = v_ctx.store_id;
  v_found := app.customer_table_from_token(v_ctx.login, v_tenant, v_ctx.store_id, p_table_token, p_at);
  if v_found ->> 'state' <> 'ok' then
    return v_found;
  end if;
  return jsonb_build_object('state', 'ok', 'table', jsonb_build_object('label', v_found ->> 'label', 'area', v_found ->> 'area'));
end;
$$;

comment on function app.customer_table(text, text, timestamptz) is 'the table a scanned QR names at a store of the session''s brand (native-till.md section 4): {state: ok, table: {label, area}}, or refused with table_unknown (every miss alike), rate_limited or, for a web guest without a fresh table gate at the store, gate_expired; 22023 for a malformed token or a store not of the brand';

-- 8. The ordering functions, redefined from their latest bodies ------------------------------------------------------

-- customer_menu (latest in bilingual_menu): the stores of the login's brand; the store block gains its public phone
create or replace function app.customer_menu(p_store_code text, p_order_type text default null, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_ctx record;
  v_store record;
  v_items uuid[];
  v_native boolean;
begin
  if p_order_type is not null and p_order_type not in ('table', 'takeaway', 'delivery') then
    raise exception 'an order type is table, takeaway or delivery' using errcode = '22023';
  end if;
  select c.* into v_ctx from app.customer_menu_store(p_store_code) c;
  select s.code, s.name, s.address, s.opening_hours into v_store
  from app.customer_brand_stores(v_ctx.brand_id) s where s.store_id = v_ctx.store_id;
  v_native := app.store_runs_orders(v_ctx.store_id);
  select coalesce(array_agg(distinct r.item_id), '{}'::uuid[]) into v_items
  from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
  where v_native and r.available and r.in_app and (p_order_type is null or p_order_type = any (r.order_types)) and cardinality(r.order_types) > 0;
  return jsonb_build_object(
    'store', jsonb_build_object('code', v_store.code, 'name', v_store.name, 'address', nullif(btrim(v_store.address), ''), 'opening_hours', v_store.opening_hours,
      -- the store's public phone only (store_customer_info.contact_phone), for "Gọi quán"; never its Wi-Fi
      'phone', (select i.contact_phone from public.store_customer_info i where i.store_id = v_ctx.store_id)),
    'order_type', p_order_type,
    'ordering', app.ordering_state(v_ctx.store_id, p_order_type, p_at),
    'delivery', app.customer_delivery_json(v_ctx.store_id, p_at),
    'menu_version', app.menu_version(v_ctx.brand_id),
    'currency', 'VND',
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', c.category_id, 'name', c.category_name, 'name_en', c.category_name_en,
          'subtitle_vi', c.category_subtitle_vi, 'subtitle_en', c.category_subtitle_en,
          'tagline_vi', c.category_tagline_vi, 'tagline_en', c.category_tagline_en,
          'items', c.items)
        order by c.category_sort, c.category_name, c.category_id)
      from (
        select it.category_id, it.category_name, it.category_sort, it.category_name_en, it.category_subtitle_vi, it.category_subtitle_en,
          it.category_tagline_vi, it.category_tagline_en,
          jsonb_agg(
            jsonb_build_object(
              'id', it.item_id, 'name', it.item_name, 'name_en', it.item_name_en, 'description', it.description, 'description_en', it.description_en,
              'photo_path', it.photo_path, 'labels', to_jsonb(it.labels), 'order_types', to_jsonb(it.order_types), 'counts_for_stamps', it.counts_for_stamps,
              'sizes', it.sizes,
              'option_group_ids', coalesce((
                select jsonb_agg(l.group_id order by l.sort_order, l.group_id) from public.menu_item_option_groups l where l.item_id = it.item_id
              ), '[]'::jsonb)
            )
            order by it.item_sort, it.item_name, it.item_id
          ) as items
        from (
          select r.item_id, r.category_id, r.category_name, r.category_sort, r.category_name_en, r.category_subtitle_vi, r.category_subtitle_en,
            r.category_tagline_vi, r.category_tagline_en, r.item_name, r.item_name_en, r.description, r.description_en, r.photo_path, r.labels,
            r.item_sort, r.order_types, r.counts_for_stamps,
            jsonb_agg(jsonb_build_object('id', r.size_id, 'label', r.size_label, 'label_en', r.size_label_en, 'price', r.price::bigint, 'is_default', r.is_default)
              order by r.size_sort, r.price, r.size_id) as sizes
          from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
          where r.item_id = any (v_items) and r.available
          group by r.item_id, r.category_id, r.category_name, r.category_sort, r.category_name_en, r.category_subtitle_vi, r.category_subtitle_en,
            r.category_tagline_vi, r.category_tagline_en, r.item_name, r.item_name_en, r.description, r.description_en, r.photo_path, r.labels,
            r.item_sort, r.order_types, r.counts_for_stamps
        ) it
        group by it.category_id, it.category_name, it.category_sort, it.category_name_en, it.category_subtitle_vi, it.category_subtitle_en,
          it.category_tagline_vi, it.category_tagline_en
      ) c
    ), '[]'::jsonb),
    'option_groups', app.menu_option_groups_json(v_ctx.brand_id, v_items),
    'unavailable_items', coalesce((
      select jsonb_agg(distinct r.item_id) from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
      where v_native and r.shown and r.in_app and not (r.item_id = any (v_items))
    ), '[]'::jsonb)
  );
end;
$$;

-- customer_call_staff (latest in native_orders): a web guest needs a fresh table gate at that table
create or replace function app.customer_call_staff(p_store_code text, p_table_token text, p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ctx record;
  v_tenant uuid;
  v_found jsonb;
  v_locked timestamptz;
  v_call public.table_calls;
  v_new boolean := false;
  v_refusal text;
begin
  select c.* into v_ctx from app.customer_menu_store(p_store_code) c;
  select s.tenant_id into v_tenant from public.stores s where s.id = v_ctx.store_id;
  v_found := app.customer_table_from_token(v_ctx.login, v_tenant, v_ctx.store_id, p_table_token, p_at);
  if v_found ->> 'state' <> 'ok' then
    return v_found;
  end if;
  v_refusal := app.web_guest_refusal(v_ctx.login, 'table', (v_found ->> 'table_id')::uuid, p_at);
  if v_refusal is not null then
    return jsonb_build_object('state', 'refused', 'refusal', v_refusal);
  end if;
  select c.* into v_call from public.table_calls c where c.table_id = (v_found ->> 'table_id')::uuid and c.acknowledged_at is null;
  if v_call.id is null then
    v_locked := app.code_attempt_gate('customer_call_staff', v_tenant, v_ctx.store_id, (v_ctx.login).user_id, p_at);
    if v_locked is not null then
      return jsonb_build_object('state', 'refused', 'refusal', 'rate_limited', 'retry_at', v_locked);
    end if;
    perform app.code_attempt_record('customer_call_staff', v_tenant, v_ctx.store_id, (v_ctx.login).user_id, p_at);
    insert into public.table_calls (tenant_id, store_id, table_id, customer_login_id, created_at)
    values (v_tenant, v_ctx.store_id, (v_found ->> 'table_id')::uuid, (v_ctx.login).id, p_at)
    on conflict (table_id) where acknowledged_at is null do nothing
    returning * into v_call;
    v_new := v_call.id is not null;
    if v_call.id is null then
      select c.* into v_call from public.table_calls c where c.table_id = (v_found ->> 'table_id')::uuid and c.acknowledged_at is null;
    end if;
  end if;
  return jsonb_build_object('state', 'calling', 'called_at', v_call.created_at, 'replayed', not v_new);
end;
$$;

-- customer_order, customer_orders, customer_cancel_order (latest in till_bill_step, delivery_zones, native_orders): the
-- ordering session; an order of another login is still unknown
create or replace function app.customer_order(p_order_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_ordering_session();
  v_order public.orders;
begin
  select o.* into v_order from public.orders o where o.id = p_order_id and o.customer_login_id = v_login.id;
  if v_order.id is null then
    return jsonb_build_object('state', 'refused', 'refusal', 'unknown_order', 'order', null);
  end if;
  return jsonb_build_object('state', 'ok', 'refusal', null,
    'order', app.order_json(v_order, 'customer', p_at) || jsonb_build_object('timeline', app.order_timeline(v_order.id, 'customer'), 'money', app.order_money_json(v_order.id, 'customer'),
      -- the iPOS bill step (ADR-079): the order's stamps on the one card, the phone programme; null for another order
      'stamps', app.till_bill_stamps_json(v_order)));
end;
$$;

create or replace function app.customer_orders(p_before timestamptz default null, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_ordering_session();
  v_rows jsonb;
begin
  select coalesce(jsonb_agg(x.j order by x.placed_at desc, x.id desc), '[]'::jsonb) into v_rows
  from (
    select o.id, o.placed_at, jsonb_build_object(
      'id', o.id, 'display_no', app.order_display_no(o.order_no), 'store_name', app.store_name(s), 'type', o.order_type, 'table_label', o.table_label,
      'status', o.status, 'payment_status', o.payment_status, 'total', o.total::bigint, 'placed_at', o.placed_at, 'pickup_at', o.pickup_at,
      'ready_estimate_at', app.order_ready_estimate(o),
      'delivery_zone', o.delivery_zone_name,
      'delivery_fee', o.delivery_fee::bigint,
      'items', (select coalesce(sum(l.quantity), 0) from public.order_lines l where l.order_id = o.id)
    ) as j
    from public.orders o join public.stores s on s.id = o.store_id
    where o.customer_login_id = v_login.id
      and (p_before is null or o.placed_at < p_before)
    order by o.placed_at desc, o.id desc
    limit 20
  ) x;
  return jsonb_build_object('orders', v_rows,
    'next_before', case when jsonb_array_length(v_rows) = 20 then (v_rows -> 19 ->> 'placed_at') end);
end;
$$;

create or replace function app.customer_cancel_order(p_order_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_ordering_session();
  v_order public.orders;
begin
  select o.* into v_order from public.orders o where o.id = p_order_id and o.customer_login_id = v_login.id for update;
  if v_order.id is null then
    return jsonb_build_object('state', 'refused', 'refusal', 'unknown_order', 'order', null);
  end if;
  if v_order.status = 'cancelled' then
    return jsonb_build_object('state', 'cancelled', 'refusal', null, 'replayed', true, 'order', app.order_json(v_order, 'customer', p_at));
  end if;
  if not (v_order.status = 'awaiting_payment' or (v_order.status = 'accepted' and v_order.payment_status = 'unpaid')) then
    return jsonb_build_object('state', 'refused', 'refusal', case when v_order.status = 'accepted' then 'contact_store' else 'not_allowed' end,
      'order', app.order_json(v_order, 'customer', p_at));
  end if;
  v_order := app.order_move(v_order, 'cancelled', 'cancel', 'customer', v_login.user_id, 'customer_cancelled', null, p_at);
  return jsonb_build_object('state', 'cancelled', 'refusal', null, 'replayed', false, 'order', app.order_json(v_order, 'customer', p_at));
end;
$$;

-- customer_set_language (latest in customer_language): the ordering session
create or replace function app.customer_set_language(p_language text, p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins;
  v_changed boolean;
begin
  if p_language is null or p_language not in ('follow_zalo', 'vi', 'en') then
    raise exception 'a language is follow_zalo, vi or en' using errcode = '22023';
  end if;
  v_login := app.customer_ordering_session();
  update app.customer_logins l
  set language = p_language, language_set_at = p_at, updated_at = p_at
  where l.id = v_login.id and l.language is distinct from p_language;
  v_changed := found;
  return jsonb_build_object('language', p_language, 'changed', v_changed);
end;
$$;

-- 9. Prank marks and blocks across sessions -------------------------------------------------------------------------

-- a mark is written when the counter cancels a web order as suspected_prank: the guest's device hash and, for a
-- delivery, the phone's keyed hash; neither references the login, so the purge of guests never removes them
create table app.web_abuse_marks (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  kind text not null check (kind in ('device', 'phone')),
  key_hash bytea not null check (octet_length(key_hash) = 32),
  order_id uuid not null,
  created_at timestamptz not null,
  unique (kind, key_hash, order_id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete cascade
);

create index web_abuse_marks_key_idx on app.web_abuse_marks (tenant_id, kind, key_hash, created_at);

comment on table app.web_abuse_marks is 'one row per web order the counter cancelled as suspected_prank and per key it carried: the guest''s device hash, and for a delivery the phone''s keyed hash (HMAC under the tenant''s key, never the phone); kept 30 days; not tied to the login, so the guest purge keeps it';

create table app.web_blocks (
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  kind text not null check (kind in ('device', 'phone')),
  key_hash bytea not null check (octet_length(key_hash) = 32),
  blocked_until timestamptz not null,
  created_at timestamptz not null,
  lifted_at timestamptz,
  lifted_by uuid references auth.users (id) on delete set null,
  primary key (tenant_id, kind, key_hash)
);

comment on table app.web_blocks is 'a device or a phone (by keyed hash) refused by web ordering until blocked_until: written when three suspected_prank marks on one key fall within 7 days (30 days); checked by web_guest_sign_in (device) and customer_place_order (device; phone for a delivery); a manager lifts it (lifted_at)';

alter table app.web_abuse_marks enable row level security;
alter table app.web_blocks enable row level security;
revoke all on table app.web_abuse_marks, app.web_blocks from public, anon, authenticated, service_role;

create function app.web_phone_hash(p_tenant_id uuid, p_phone text)
returns bytea
language sql
security definer
set search_path = ''
as $$
  select case when p_phone is not null then extensions.hmac(convert_to('web-phone:' || p_phone, 'UTF8'), app.table_qr_key(p_tenant_id), 'sha256') end;
$$;

comment on function app.web_phone_hash(uuid, text) is 'the keyed hash of a normalised delivery phone (+84…) under the tenant''s key: what a phone block keeps instead of the phone; internal';

create function app.web_blocked(p_tenant_id uuid, p_kind text, p_key_hash bytea, p_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_key_hash is not null and exists (
    select 1 from app.web_blocks b
    where b.tenant_id = p_tenant_id and b.kind = p_kind and b.key_hash = p_key_hash
      and b.blocked_until > p_at and b.lifted_at is null
  );
$$;

comment on function app.web_blocked(uuid, text, bytea, timestamptz) is 'whether a device or phone key is blocked from web ordering in the tenant at an instant; internal';

revoke all on function app.web_phone_hash(uuid, text), app.web_blocked(uuid, text, bytea, timestamptz) from public, anon, authenticated;

-- 10. customer_place_order (latest in bilingual_menu) ---------------------------------------------------------------
-- unchanged for a Mini App login except that it records channel zalo; for a web guest: the type must be among the
-- current modes of its origin (mode_not_offered), the device must not be blocked (blocked), the matching gate fresh
-- (gate_expired, a table gate of the order's table), a table round paid at the counter is capped per table
-- (table_open_orders_max, whatever login placed the open rounds) instead of three per login, one open delivery per
-- guest, and a delivery to a blocked phone is refused (blocked)
create or replace function app.customer_place_order(p_request jsonb, p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ctx record;
  v_login app.customer_logins;
  v_store public.stores;
  v_settings public.store_ordering_settings;
  v_request_id uuid;
  v_hash text;
  v_existing public.orders;
  v_state jsonb;
  v_locked timestamptz;
  v_table jsonb := null;
  v_type text := p_request ->> 'type';
  v_payment text := p_request ->> 'payment';
  v_pickup timestamptz;
  v_slot_refusal text;
  v_priced jsonb;
  v_total numeric;
  v_order public.orders;
  v_status public.order_status;
  v_reward public.stamp_rewards;
  v_discount numeric := 0;
  v_voucher_id uuid;
  v_voucher public.offer_vouchers;
  v_holder public.orders;
  v_terms jsonb;
  v_discount_name text;
  v_delivery jsonb := p_request -> 'delivery';
  v_zone public.delivery_zones;
  v_policy text;
  v_address text;
  v_receiver text;
  v_phone text;
  v_dnote text;
  v_fee numeric := 0;
  v_web boolean;
  v_web_refusal text;
  v_table_cap boolean;
begin
  perform app.order_request_shape(p_request, false);
  v_login := app.customer_ordering_session();
  v_web := v_login.channel = 'web';
  v_request_id := (p_request ->> 'request_id')::uuid;
  v_hash := app.sha256_hex(p_request::text);
  perform pg_advisory_xact_lock(hashtextextended('fnb-order-request:' || v_login.id::text || ':' || v_request_id::text, 0));
  select o.* into v_existing from public.orders o where o.customer_login_id = v_login.id and o.request_id = v_request_id and o.source = 'app';
  if v_existing.id is not null then
    if v_existing.request_hash <> v_hash then
      return app.order_refused('request_conflict');
    end if;
    return app.order_place_answer(v_existing, true, p_at);
  end if;

  select c.* into v_ctx from app.customer_menu_store(p_request ->> 'store') c;
  select s.* into v_store from public.stores s where s.id = v_ctx.store_id;
  select o.* into v_settings from public.store_ordering_settings o where o.store_id = v_store.id;
  if v_web then
    -- the origin's modes now, not at minting: a mode switched off reaches the sessions already minted
    if not exists (select 1 from app.web_order_origins o where o.id = v_login.web_origin_id and o.active and v_type = any (o.modes)) then
      return app.order_refused('mode_not_offered');
    end if;
  end if;
  v_state := app.ordering_state(v_store.id, v_type, p_at);
  -- a closed store still books a takeaway for a time from its next opening (the slot check below decides the time);
  -- a delivery is taken only while the store takes orders now
  if not (v_state ->> 'accepting')::boolean
     and not (v_type = 'takeaway' and jsonb_typeof(p_request -> 'pickup_at') is not distinct from 'string'
              and coalesce(v_state ->> 'reason' in ('closed_now', 'last_orders_passed', 'closed_today'), false)) then
    return app.order_refused(v_state ->> 'reason', jsonb_build_object('ordering', v_state));
  end if;
  if exists (select 1 from public.customer_order_blocks b where b.customer_login_id = v_login.id and b.tenant_id = v_store.tenant_id and b.blocked_until > p_at) then
    return app.order_refused('blocked');
  end if;
  if v_web then
    if app.web_blocked(v_store.tenant_id, 'device', v_login.device_key_hash, p_at) then
      return app.order_refused('blocked');
    end if;
    if v_type <> 'table' then
      v_web_refusal := app.web_guest_refusal(v_login, v_type, null, p_at);
      if v_web_refusal is not null then
        return app.order_refused(v_web_refusal);
      end if;
    end if;
  end if;
  v_locked := app.code_attempt_gate('customer_place_order', v_store.tenant_id, v_store.id, v_login.user_id, p_at);
  if v_locked is not null then
    return app.order_refused('rate_limited', jsonb_build_object('retry_at', v_locked));
  end if;
  perform app.code_attempt_record('customer_place_order', v_store.tenant_id, v_store.id, v_login.user_id, p_at);
  -- a web guest's table rounds paid at the counter are capped per table below; every other order three per login
  v_table_cap := v_web and v_type = 'table' and v_payment = 'counter';
  if not v_table_cap and (select count(*) from public.orders o
      where o.customer_login_id = v_login.id and o.status = any (app.order_open_statuses())
        and not (o.status = 'awaiting_payment' and o.payment_due_at <= p_at)) >= 3 then
    return app.order_refused('too_many_open_orders');
  end if;
  if v_web and v_type = 'delivery' and exists (
      select 1 from public.orders o
      where o.customer_login_id = v_login.id and o.order_type = 'delivery' and o.status = any (app.order_open_statuses())) then
    return app.order_refused('too_many_open_orders');
  end if;

  if v_type = 'table' then
    if jsonb_typeof(p_request -> 'table_token') is distinct from 'string' then
      return app.order_refused('table_unknown');
    end if;
    v_table := app.customer_table_from_token(v_login, v_store.tenant_id, v_store.id, p_request ->> 'table_token', p_at);
    if v_table ->> 'state' <> 'ok' then
      return app.order_refused(v_table ->> 'refusal', case when v_table ? 'retry_at' then jsonb_build_object('retry_at', v_table -> 'retry_at') else '{}'::jsonb end);
    end if;
    if jsonb_typeof(p_request -> 'pickup_at') = 'string' then
      return app.order_refused('pickup_time_invalid');
    end if;
    if v_web then
      v_web_refusal := app.web_guest_refusal(v_login, 'table', (v_table ->> 'table_id')::uuid, p_at);
      if v_web_refusal is not null then
        return app.order_refused(v_web_refusal);
      end if;
    end if;
    if v_table_cap then
      -- one placement at a time per table: the second of two guests taking the last place counts the first's round
      perform pg_advisory_xact_lock(hashtextextended('fnb-table-open-orders:' || (v_table ->> 'table_id'), 0));
      if (select count(*) from public.orders o
          where o.table_id = (v_table ->> 'table_id')::uuid and o.payment_status = 'unpaid'
            and o.status = any (app.order_open_statuses())
            and not (o.status = 'awaiting_payment' and o.payment_due_at <= p_at)) >= v_settings.table_open_orders_max then
        return app.order_refused('too_many_open_orders', jsonb_build_object('table_open_orders_max', v_settings.table_open_orders_max));
      end if;
    end if;
  else
    if jsonb_typeof(p_request -> 'table_token') = 'string' then
      return app.order_refused('table_not_for_takeaway');
    end if;
    if jsonb_typeof(p_request -> 'pickup_at') = 'string' then
      if v_type = 'delivery' then
        -- no delivery booked for later in the first release
        return app.order_refused('pickup_time_invalid');
      end if;
      v_pickup := (p_request ->> 'pickup_at')::timestamptz;
    end if;
  end if;
  -- takeaway is prepaid online; a delivery is paid to the shipper (cash or a transfer at the door) and recorded at the
  -- counter, so it takes the counter method only (a store setting delivery_requires_prepay would refuse it here). A store
  -- of the iPOS bill step (ADR-079) is paid on iPOS: at the counter for takeaway and table, at the door for delivery,
  -- never online, since money the app took would be a second till
  if v_settings.till_mode = 'ipos' then
    if v_payment <> 'counter' or not ('counter' = any (v_settings.payment_methods)) then
      return app.order_refused('payment_not_allowed');
    end if;
  elsif not (v_payment = any (v_settings.payment_methods)) or (v_type = 'takeaway' and v_payment = 'counter')
     or (v_type = 'delivery' and v_payment <> 'counter') then
    return app.order_refused('payment_not_allowed');
  end if;
  if v_type = 'delivery' then
    if not exists (select 1 from public.legal_documents d where d.tenant_id = v_store.tenant_id and d.kind = 'privacy_notice' and d.status = 'published') then
      return app.order_refused('privacy_notice_missing');
    end if;
    v_policy := v_delivery ->> 'policy_version';
    if v_policy is null or not exists (
      select 1 from public.legal_documents d
      where d.tenant_id = v_store.tenant_id and d.kind = 'privacy_notice' and d.status = 'published' and d.version = v_policy
    ) then
      return app.order_refused('policy_outdated');
    end if;
    if jsonb_typeof(v_delivery -> 'zone') = 'string' then
      select z.* into v_zone from public.delivery_zones z
      where z.id = (v_delivery ->> 'zone')::uuid and z.store_id = v_store.id and z.active;
    end if;
    if v_zone.id is null then
      return app.order_refused('zone_not_served');
    end if;
    v_address := app.order_note(v_delivery -> 'address');
    if v_address is null or char_length(v_address) > 200 or not app.order_text_ok(v_delivery -> 'address', 200) then
      return app.order_refused('delivery_address_invalid');
    end if;
    v_receiver := app.order_note(v_delivery -> 'receiver_name');
    if v_receiver is null or char_length(v_receiver) > 60 or not app.order_text_ok(v_delivery -> 'receiver_name', 60) then
      return app.order_refused('receiver_name_invalid');
    end if;
    v_phone := app.delivery_phone(v_delivery ->> 'receiver_phone');
    if v_phone is null then
      return app.order_refused('receiver_phone_invalid');
    end if;
    if not app.order_text_ok(v_delivery -> 'note', 100) then
      return app.order_refused('delivery_note_invalid');
    end if;
    v_dnote := app.order_note(v_delivery -> 'note');
    if v_web and app.web_blocked(v_store.tenant_id, 'phone', app.web_phone_hash(v_store.tenant_id, v_phone), p_at) then
      return app.order_refused('blocked');
    end if;
  end if;
  if v_pickup is not null then
    -- one placement per slot at a time: the second of two customers taking the last place counts the first's order
    perform pg_advisory_xact_lock(hashtextextended('fnb-takeaway-slot:' || v_store.id::text || ':' || extract(epoch from v_pickup)::text, 0));
    v_slot_refusal := app.takeaway_slot_refusal(v_store.id, v_pickup, p_at);
    if v_slot_refusal is not null then
      return app.order_refused(v_slot_refusal, jsonb_build_object('pickup_at', v_pickup));
    end if;
  end if;

  v_priced := app.order_price_lines(v_store.id, v_ctx.brand_id, v_type, p_request -> 'lines', p_at, 'app');
  if not (v_priced ->> 'ok')::boolean then
    return app.order_refused(v_priced ->> 'refusal', v_priced - 'ok' - 'refusal' || jsonb_build_object('menu_version', app.menu_version(v_ctx.brand_id)));
  end if;
  v_total := (v_priced ->> 'subtotal')::numeric;
  if v_type = 'delivery' then
    if v_total < v_zone.min_order then
      return app.order_refused('below_minimum', jsonb_build_object('min_order', v_zone.min_order::bigint, 'subtotal', v_total::bigint));
    end if;
    v_fee := app.delivery_fee_for(v_zone, v_total);
  end if;
  if jsonb_typeof(p_request -> 'use_reward') = 'boolean' and (p_request ->> 'use_reward')::boolean then
    select r.* into v_reward
    from public.stamp_rewards r
    join public.stamp_cards c on c.id = r.card_id
    where c.brand_id = v_ctx.brand_id and c.customer_login_id = v_login.id and r.status = 'available'
    order by r.issued_at, r.id
    limit 1
    for update of r;
    if v_reward.id is null then
      return app.order_refused('no_reward');
    end if;
    select min((l ->> 'unit_price')::numeric) into v_discount
    from jsonb_array_elements(v_priced -> 'lines') as x (l)
    where (l ->> 'counts_for_stamps')::boolean;
    if v_discount is null then
      return app.order_refused('reward_not_applicable');
    end if;
    v_total := v_total - v_discount;
  end if;
  if jsonb_typeof(p_request -> 'voucher') = 'string' then
    v_voucher_id := (p_request ->> 'voucher')::uuid;
    -- the order holding the voucher is locked before the voucher, as the minute job and the counter lock an order before
    -- giving its voucher back; one whose payment window passed is cancelled here as the job would, giving it back
    select v.* into v_voucher from public.offer_vouchers v where v.id = v_voucher_id and v.customer_login_id = v_login.id;
    if v_voucher.status = 'held' then
      select o.* into v_holder from public.orders o where o.id = v_voucher.order_id for update;
      if v_holder.status = 'awaiting_payment' and v_holder.payment_due_at <= p_at then
        perform app.order_move(v_holder, 'cancelled', 'payment_timeout', 'system', null, 'payment_timeout', null, p_at);
      end if;
    end if;
    -- one placement at a time per voucher: the second of two orders taking it reads it held
    select v.* into v_voucher from public.offer_vouchers v where v.id = v_voucher_id and v.customer_login_id = v_login.id for update;
    v_terms := app.order_voucher_terms(v_voucher, v_login.id, v_ctx.brand_id, v_store, v_priced, p_at);
    if not (v_terms ->> 'ok')::boolean then
      return app.order_refused(v_terms ->> 'refusal', v_terms - 'ok' - 'refusal');
    end if;
    v_discount := (v_terms ->> 'discount')::numeric;
    v_discount_name := v_terms ->> 'name';
    v_total := v_total - v_discount;
  end if;
  -- the fee is added after the discount, which only ever covers lines
  v_total := v_total + v_fee;
  if v_total > v_settings.max_order_amount then
    return app.order_refused('amount_over_limit', jsonb_build_object('total', v_total::bigint, 'max_order_amount', v_settings.max_order_amount::bigint));
  end if;
  if v_total <> (p_request ->> 'expected_total')::numeric then
    return app.order_refused('price_changed', jsonb_build_object('total', v_total::bigint, 'discount_amount', v_discount::bigint, 'delivery_fee', v_fee::bigint,
      'menu_version', app.menu_version(v_ctx.brand_id), 'lines', v_priced -> 'lines'));
  end if;

  v_status := case when v_payment = 'counter' or v_total = 0 then 'accepted' else 'awaiting_payment' end;
  insert into public.orders (tenant_id, brand_id, store_id, source, channel, customer_login_id, order_type, table_id, table_label, pickup_at, business_date,
    order_no, status, payment_status, payment_method, subtotal, delivery_fee, discount_amount, total, note, request_id, request_hash, menu_version,
    placed_at, payment_due_at, accepted_at, paid_at, voucher_id, discount_name, delivery_zone_id, delivery_zone_name, delivery_eta_minutes)
  values (v_store.tenant_id, v_ctx.brand_id, v_store.id, 'app', v_login.channel, v_login.id, v_type, (v_table ->> 'table_id')::uuid, v_table ->> 'label', v_pickup,
    app.store_business_date(v_store.id, coalesce(v_pickup, p_at)),
    case when v_status = 'accepted' then app.next_order_no(v_store.id, app.store_business_date(v_store.id, coalesce(v_pickup, p_at))) end,
    v_status, case when v_total = 0 then 'paid' else 'unpaid' end::public.order_payment_status, v_payment, (v_priced ->> 'subtotal')::numeric, v_fee,
    v_discount, v_total, app.order_note(p_request -> 'note'), v_request_id, v_hash,
    coalesce((p_request ->> 'menu_version')::bigint, app.menu_version(v_ctx.brand_id)),
    p_at,
    case when v_status = 'awaiting_payment' then p_at + make_interval(mins => case when v_pickup is not null
      then least(v_settings.payment_window_minutes, app.takeaway_hold_minutes()) else v_settings.payment_window_minutes end) end,
    case when v_status = 'accepted' then p_at end, case when v_total = 0 then p_at end,
    v_voucher_id, v_discount_name, v_zone.id, v_zone.name, v_zone.eta_minutes)
  returning * into v_order;
  insert into public.order_lines (tenant_id, store_id, order_id, line_no, item_id, size_id, item_name, size_label, item_name_en, size_label_en, quantity, unit_price, options,
    options_amount, line_total, counts_for_stamps, note)
  select v_order.tenant_id, v_order.store_id, v_order.id, (l ->> 'line_no')::smallint, (l ->> 'item_id')::uuid, (l ->> 'size_id')::uuid, l ->> 'item_name',
    l ->> 'size_label', l ->> 'item_name_en', l ->> 'size_label_en', (l ->> 'quantity')::integer, (l ->> 'unit_price')::numeric, l -> 'options', (l ->> 'options_amount')::numeric,
    (l ->> 'line_total')::numeric, (l ->> 'counts_for_stamps')::boolean, l ->> 'note'
  from jsonb_array_elements(v_priced -> 'lines') as x (l);
  if v_type = 'delivery' then
    insert into app.order_deliveries (order_id, tenant_id, store_id, address, note, receiver_name, receiver_phone, privacy_notice_version, created_at)
    values (v_order.id, v_order.tenant_id, v_order.store_id, v_address, v_dnote, v_receiver, v_phone, v_policy, p_at);
  end if;
  perform app.order_event(v_order, 'status', 'placed', null, v_status::text, 'customer', v_login.user_id, null, null, v_order.total, p_at);
  if v_reward.id is not null then
    update public.stamp_rewards r set status = 'used', used_order_id = v_order.id, used_at = p_at where r.id = v_reward.id;
    perform app.stamp_entry(v_reward.card_id, 'reward_used', 0, v_order.id, v_reward.id, 'customer', v_login.user_id, null, p_at);
  end if;
  if v_voucher_id is not null then
    update public.offer_vouchers v set status = 'held', order_id = v_order.id, held_at = p_at where v.id = v_voucher_id;
  end if;
  if v_order.total = 0 then
    perform app.order_event(v_order, 'payment', 'paid', 'unpaid', 'paid', 'customer', v_login.user_id,
      case when v_voucher_id is not null then 'voucher' else 'reward' end, null, 0, p_at);
  end if;
  return app.order_place_answer(v_order, false, p_at);
end;
$$;
