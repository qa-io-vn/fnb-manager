-- Online ordering, phase 2 (ADR-058, deep dive sections 3.2, 3.4, 5.2, 7.4 and 13): photos, sold-out, hours, the
-- full store settings, closures, staff presence and every reason of the ordering state but busy (phase 5), the
-- menu-photos bucket and the staff availability functions.

-- 1. Store settings, closures, hours, photos, sold out -------------------------------------------------------------

create function app.ordering_payment_methods_valid(p_methods text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    cardinality(p_methods) between 1 and 2
      and p_methods <@ array['counter', 'zalo_online']::text[]
      and array_position(p_methods, null) is null
      and cardinality(p_methods) = (select count(distinct m) from unnest(p_methods) as m),
    false
  );
$$;

comment on function app.ordering_payment_methods_valid(text[]) is 'a set of order payment methods: 1 or 2 of counter and zalo_online, each once';

alter table public.ordering_store_settings
  add column checkout_mode text not null default 'direct' check (checkout_mode in ('direct', 'zalo_checkout')),
  add column payment_methods text[] not null default array['counter']::text[] check (app.ordering_payment_methods_valid(payment_methods)),
  add column accept_timeout_minutes integer not null default 10 check (accept_timeout_minutes between 3 and 30),
  add column prep_minutes integer not null default 15 check (prep_minutes between 5 and 120),
  add column last_order_minutes integer not null default 30 check (last_order_minutes between 0 and 120),
  add column pickup_slot_minutes integer not null default 15 check (pickup_slot_minutes in (5, 10, 15, 30)),
  add column max_order_amount numeric(14, 2) not null default 2000000 check (max_order_amount between 50000 and 20000000 and max_order_amount = trunc(max_order_amount)),
  add column max_waiting_orders integer not null default 15 check (max_waiting_orders between 3 and 100),
  add column staff_presence_required boolean not null default true,
  add column till_source_external_id text check (till_source_external_id is null or char_length(till_source_external_id) between 1 and 200),
  add column match_tolerance_amount numeric(14, 2) not null default 0 check (match_tolerance_amount between 0 and 50000 and match_tolerance_amount = trunc(match_tolerance_amount)),
  add column delivery_requires_prepay boolean not null default false,
  add column paused_until timestamptz,
  add column paused_reason text check (paused_reason is null or app.online_menu_text_valid(paused_reason, 80)),
  add column paused_by uuid references auth.users (id) on delete set null;

comment on column public.ordering_store_settings.checkout_mode is 'direct: an order reaches staff at once (tester builds and the local stack); zalo_checkout: every order goes through the Checkout SDK first (phase 8, required for a public build); not writable from the web before phase 8';
comment on column public.ordering_store_settings.accept_timeout_minutes is 'minutes an unpaid placed order waits for acceptance before it expires (3 to 30)';
comment on column public.ordering_store_settings.prep_minutes is 'the default "ready in" of an accepted order (5 to 120)';
comment on column public.ordering_store_settings.last_order_minutes is 'minutes before the end of the opening span from which no online order is taken (0 to 120)';
comment on column public.ordering_store_settings.max_order_amount is 'the largest order total without prepayment, whole dong (50,000 to 20,000,000)';
comment on column public.ordering_store_settings.max_waiting_orders is 'open placed orders at which the store answers busy (3 to 100)';
comment on column public.ordering_store_settings.staff_presence_required is 'when true the store takes orders only while a staff device polled its queue in the last 180 seconds';
comment on column public.ordering_store_settings.paused_until is 'set only through staff_set_ordering_pause: staff up to 60 minutes, managers and owners up to 1,440';

create table public.ordering_closures (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  store_id uuid not null,
  starts_on date not null,
  ends_on date not null,
  reason text not null check (app.online_menu_text_valid(reason, 80)),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, store_id) references public.stores (tenant_id, id) on delete cascade,
  constraint ordering_closures_span_check check (ends_on >= starts_on and ends_on - starts_on <= 61)
);

create index ordering_closures_store_idx on public.ordering_closures (store_id, starts_on, ends_on);
create index ordering_closures_tenant_idx on public.ordering_closures (tenant_id);

comment on table public.ordering_closures is 'business dates on which a store takes no online order (a holiday, a renovation): at most 62 days a row, with the reason the customer is shown';

alter table public.online_menu_sections
  add column hours jsonb check (app.opening_hours_valid(hours));
alter table public.online_menu_items
  add column hours jsonb check (app.opening_hours_valid(hours)),
  add column photo_path text;
alter table public.online_menu_items
  add constraint online_menu_items_photo_path_check check (
    photo_path is null
    or photo_path ~ ('^' || tenant_id::text || '/' || brand_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg|png)$')
  );

comment on column public.online_menu_sections.hours is 'the hours the section is orderable, in the stores.opening_hours shape (for example breakfast only); null for all opening hours';
comment on column public.online_menu_items.hours is 'the hours the item is orderable, in the stores.opening_hours shape; null for all opening hours';
comment on column public.online_menu_items.photo_path is 'the item''s photo in the public bucket menu-photos: <tenant>/<brand>/<uuid>.webp (or .jpg, .png), the thumbnail beside it as <uuid>-thumb.<ext>';

alter table public.online_menu_store_items
  add column sold_out_until timestamptz,
  add column sold_out_by uuid references auth.users (id) on delete set null;

comment on column public.online_menu_store_items.sold_out_until is 'the item is sold out at the store until this instant (greyed on the menu, refused in an order); null or past means available';

create table app.ordering_presence (
  store_id uuid not null references public.stores (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  seen_at timestamptz not null,
  primary key (store_id, user_id)
);

create index ordering_presence_seen_idx on app.ordering_presence (store_id, seen_at desc);

comment on table app.ordering_presence is 'the last time each staff device polled a store''s order queue (staff_order_board); a store takes no order without a fresh row when staff presence is required; pruned by app.ordering_tick; no API role reads it';

alter table app.ordering_presence enable row level security;
revoke all on table app.ordering_presence from public, anon, authenticated, service_role;

create trigger ordering_closures_set_updated_at before update on public.ordering_closures for each row execute function app.set_updated_at();
create trigger ordering_closures_keep_created_by before update on public.ordering_closures for each row execute function app.keep_created_by();
create trigger ordering_closures_set_updated_by before insert or update on public.ordering_closures for each row execute function app.set_updated_by();
create trigger ordering_closures_version after insert or update or delete on public.ordering_closures for each row execute function app.online_menu_version_by_store();

create function app.ordering_closures_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.store_id is distinct from old.store_id or new.tenant_id is distinct from old.tenant_id then
    raise exception 'a closure keeps its store' using errcode = '22023';
  end if;
  return new;
end;
$$;

comment on function app.ordering_closures_guard() is 'trigger before a closure is updated: its store and tenant never change';

create trigger ordering_closures_guard before update on public.ordering_closures for each row execute function app.ordering_closures_guard();

alter table public.ordering_closures enable row level security;

create policy ordering_closures_select on public.ordering_closures
  for select to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager', 'viewer']::public.tenant_role[]));
create policy ordering_closures_insert on public.ordering_closures
  for insert to authenticated
  with check (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]) and created_by = (select auth.uid()));
create policy ordering_closures_update on public.ordering_closures
  for update to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]))
  with check (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]));
create policy ordering_closures_delete on public.ordering_closures
  for delete to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]));

revoke all on public.ordering_closures from anon;
grant select, insert, update, delete on public.ordering_closures to authenticated;
grant insert (accept_timeout_minutes, prep_minutes, last_order_minutes, max_order_amount, max_waiting_orders, staff_presence_required)
  on public.ordering_store_settings to authenticated;
grant update (accept_timeout_minutes, prep_minutes, last_order_minutes, max_order_amount, max_waiting_orders, staff_presence_required)
  on public.ordering_store_settings to authenticated;
grant insert (sold_out_until) on public.online_menu_store_items to authenticated;
grant update (sold_out_until) on public.online_menu_store_items to authenticated;

-- 2. The ordering state with every reason of section 3.4 but busy -------------------------------------------------

create function app.ordering_span_at(p_store_id uuid, p_hours jsonb, p_at timestamptz)
returns table (opens_at timestamptz, closes_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select o.opens_at, o.closes_at
  from public.stores s
  cross join lateral app.opening_spans(p_hours, s.timezone, s.business_day_start_minutes, p_at, p_at + interval '1 second') o
  where s.id = p_store_id
    and o.opens_at <= p_at
    and o.closes_at > p_at
  order by o.closes_at desc
  limit 1;
$$;

comment on function app.ordering_span_at(uuid, jsonb, timestamptz) is 'the opening span of hours in the stores.opening_hours shape that holds an instant at a store (its time zone and business-day start), or no row';

create function app.ordering_next_opening(p_store_id uuid, p_at timestamptz)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select min(o.opens_at)
  from public.stores s
  cross join lateral app.opening_spans(s.opening_hours, s.timezone, s.business_day_start_minutes, p_at, p_at + interval '8 days') o
  where s.id = p_store_id
    and o.opens_at > p_at;
$$;

comment on function app.ordering_next_opening(uuid, timestamptz) is 'the next opening of a store after an instant, within 8 days, or null';

create function app.ordering_staff_present(p_store_id uuid, p_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from app.ordering_presence p
    where p.store_id = p_store_id
      and p.seen_at <= p_at
      and p.seen_at > p_at - interval '180 seconds'
  );
$$;

comment on function app.ordering_staff_present(uuid, timestamptz) is 'whether a staff device polled the store''s queue less than 180 seconds before the instant (179 s fresh, 180 s stale)';

create or replace function app.ordering_state(p_store_id uuid, p_order_type text, p_at timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
  v_settings public.ordering_store_settings;
  v_closure public.ordering_closures;
  v_opens timestamptz;
  v_closes timestamptz;
  v_last timestamptz;
  v_next timestamptz;
  v_reason text;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  select o.* into v_settings from public.ordering_store_settings o where o.store_id = p_store_id;
  if v_store.id is not null and coalesce(app.opening_hours_known(v_store.opening_hours), false) then
    select sp.opens_at, sp.closes_at into v_opens, v_closes from app.ordering_span_at(p_store_id, v_store.opening_hours, p_at) sp;
    v_last := v_closes - make_interval(mins => coalesce(v_settings.last_order_minutes, 30));
  end if;
  if v_store.id is not null then
    select c.* into v_closure
    from public.ordering_closures c
    where c.store_id = p_store_id
      and app.store_business_date(p_store_id, p_at) between c.starts_on and c.ends_on
    order by c.ends_on desc, c.id
    limit 1;
  end if;

  if v_store.id is null or v_settings.store_id is null or not v_settings.enabled
     or (p_order_type is not null and not (p_order_type = any (v_settings.order_types)))
  then
    v_reason := 'ordering_off';
  elsif not coalesce(app.opening_hours_known(v_store.opening_hours), false) then
    v_reason := 'hours_unknown';
  elsif v_closure.id is not null then
    v_reason := 'closed_today';
  elsif v_settings.paused_until > p_at then
    v_reason := 'paused';
  elsif v_opens is null then
    v_reason := 'closed_now';
  elsif p_at >= v_last then
    v_reason := 'last_orders_passed';
  elsif v_settings.staff_presence_required and not app.ordering_staff_present(p_store_id, p_at) then
    v_reason := 'no_staff_online';
  end if;
  if v_reason in ('closed_now', 'closed_today', 'last_orders_passed', 'paused') then
    v_next := app.ordering_next_opening(p_store_id, greatest(p_at, coalesce(v_closes, p_at)));
  end if;
  return jsonb_build_object(
    'accepting', v_reason is null,
    'reason', v_reason,
    'order_types', coalesce(to_jsonb(case when coalesce(v_settings.enabled, false) then v_settings.order_types end), '[]'::jsonb),
    'opens_at', case when v_reason in ('closed_now', 'last_orders_passed', 'closed_today') then v_next end,
    'closes_at', v_closes,
    'last_order_at', v_last,
    'paused_until', case when v_settings.paused_until > p_at then v_settings.paused_until end,
    'closure_reason', v_closure.reason,
    'closure_ends_on', v_closure.ends_on,
    'prep_minutes', v_settings.prep_minutes
  );
end;
$$;

comment on function app.ordering_state(uuid, text, timestamptz) is 'whether a store takes online orders of a type (any type when null) at an instant, with the first reason that holds it, in this order (section 3.4): ordering_off (no settings, not enabled, or the type not offered), hours_unknown, closed_today (a closure covers the business date; its reason), paused (until paused_until), closed_now (outside the opening spans; opens_at), last_orders_passed (from closing less last_order_minutes; 21:29:59 accepted and 21:30:00 refused for 22:00 and 30 minutes), no_staff_online (presence required and no staff poll in 180 seconds); busy arrives with the orders (phase 5); accepting when none holds';

-- 3. The menu rows with photos, hours and sold out -----------------------------------------------------------------

create or replace function app.online_menu_rows(p_store_id uuid, p_brand_id uuid, p_at timestamptz)
returns table (
  online_item_id uuid,
  section_id uuid,
  section_name text,
  section_sort integer,
  pos_account_id uuid,
  item_external_id text,
  name text,
  card_key text,
  size_label text,
  description text,
  photo_path text,
  sort_order integer,
  order_types text[],
  table_price numeric,
  takeaway_price numeric,
  listed boolean,
  unavailable_reason text,
  sold_out_until timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with store as (
    select s.id, s.tenant_id, s.pos_account_id
    from public.stores s
    where s.id = p_store_id
  ),
  settings as (
    select coalesce((select o.order_types from public.ordering_store_settings o where o.store_id = p_store_id), array['table', 'takeaway']::text[]) as order_types
  ),
  base as (
    select
      m.id,
      m.section_id,
      sec.name as section_name,
      sec.sort_order as section_sort,
      m.pos_account_id,
      m.item_external_id,
      coalesce(m.display_name, nullif(btrim(i.base_name), ''), i.name) as name,
      case
        when m.variant_group is not null then 'group:' || m.variant_group
        when nullif(btrim(i.size_label), '') is not null then 'base:' || coalesce(nullif(btrim(i.base_name), ''), i.name)
        else 'item:' || m.item_external_id
      end as card_key,
      nullif(btrim(i.size_label), '') as size_label,
      m.description,
      m.photo_path,
      m.sort_order,
      array(select t from unnest(m.order_types) as t where t = any (st.order_types) order by array_position(array['table', 'takeaway', 'delivery'], t)) as order_types,
      app.online_item_price(p_store_id, m.pos_account_id, m.item_external_id, 'table') as table_price,
      app.online_item_price(p_store_id, m.pos_account_id, m.item_external_id, 'takeaway') as takeaway_price,
      (
        m.visible
        and sec.visible
        and not m.restricted
        and i.active
        and not i.is_modifier
        and coalesce(si.active, true)
        and coalesce(osi.offered, true)
      ) as eligible,
      case when osi.sold_out_until > p_at then osi.sold_out_until end as sold_out_until,
      (
        (sec.hours is null or exists (select 1 from app.ordering_span_at(p_store_id, sec.hours, p_at)))
        and (m.hours is null or exists (select 1 from app.ordering_span_at(p_store_id, m.hours, p_at)))
      ) as in_hours
    from store
    cross join settings st
    join public.online_menu_items m on m.brand_id = p_brand_id and m.pos_account_id = store.pos_account_id
    join public.online_menu_sections sec on sec.id = m.section_id and sec.brand_id = m.brand_id
    join public.items i on i.pos_account_id = m.pos_account_id and i.external_id = m.item_external_id
    left join public.store_items si on si.store_id = store.id and si.tenant_id = store.tenant_id and si.item_external_id = m.item_external_id
    left join public.online_menu_store_items osi on osi.store_id = store.id and osi.pos_account_id = m.pos_account_id and osi.item_external_id = m.item_external_id
  )
  select
    b.id, b.section_id, b.section_name, b.section_sort, b.pos_account_id, b.item_external_id, b.name, b.card_key,
    b.size_label, b.description, b.photo_path, b.sort_order, b.order_types,
    case when 'table' = any (b.order_types) and app.online_price_valid(b.table_price) then b.table_price end,
    case when ('takeaway' = any (b.order_types) or 'delivery' = any (b.order_types)) and app.online_price_valid(b.takeaway_price) then b.takeaway_price end,
    b.eligible
      and cardinality(b.order_types) > 0
      and (
        ('table' = any (b.order_types) and app.online_price_valid(b.table_price))
        or (('takeaway' = any (b.order_types) or 'delivery' = any (b.order_types)) and app.online_price_valid(b.takeaway_price))
      ),
    case
      when b.sold_out_until is not null then 'sold_out'
      when not b.in_hours then 'outside_hours'
    end,
    b.sold_out_until
  from base b;
$$;

comment on function app.online_menu_rows(uuid, uuid, timestamptz) is 'every online item of a brand at a store (the brand''s items of the store''s POS account) with its section, name, card key, size, photo, order types (the item''s within the store''s), the price per type (null when the type is not offered or the POS price cannot be charged) and listed: visible in a visible section, not restricted, active and not a modifier in the POS, offered at the store, and at least one chargeable price. unavailable_reason is the passing reason a listed item cannot be ordered now: sold_out (sold_out_until after the instant, until - 1 s sold out and until available) before outside_hours (the section''s or the item''s hours); customer_menu and customer_place_order read the same rows';

-- 4. The menu-photos bucket ----------------------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('menu-photos', 'menu-photos', true, 307200, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update
set public = true,
    file_size_limit = 307200,
    allowed_mime_types = array['image/webp', 'image/jpeg', 'image/png'];

create function app.menu_photo_object(p_name text)
returns table (tenant_id uuid, brand_id uuid)
language sql
immutable
set search_path = ''
as $$
  select m[1]::uuid, m[2]::uuid
  from regexp_match(
    p_name,
    '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-thumb)?\.(webp|jpg|png)$'
  ) as m
  where m is not null;
$$;

comment on function app.menu_photo_object(text) is 'parses a menu photo path <tenant>/<brand>/<uuid>[-thumb].webp|jpg|png (lower-case UUIDs); no row for any other name';

create function app.menu_photo_writable(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from app.menu_photo_object(p_name) o
    join public.brands b on b.id = o.brand_id and b.tenant_id = o.tenant_id
    where app.has_store_scope(o.tenant_id, null, array['owner', 'manager']::public.tenant_role[])
  );
$$;

comment on function app.menu_photo_writable(text) is 'storage policy helper: whether the caller may write a menu photo object: a well-formed path whose brand belongs to its tenant, for an owner or manager with every store of that tenant';

create policy menu_photos_select_writers on storage.objects
  for select to authenticated
  using (bucket_id = 'menu-photos' and app.menu_photo_writable(name));
create policy menu_photos_insert_writers on storage.objects
  for insert to authenticated
  with check (bucket_id = 'menu-photos' and app.menu_photo_writable(name));
create policy menu_photos_update_writers on storage.objects
  for update to authenticated
  using (bucket_id = 'menu-photos' and app.menu_photo_writable(name))
  with check (bucket_id = 'menu-photos' and app.menu_photo_writable(name));
create policy menu_photos_delete_writers on storage.objects
  for delete to authenticated
  using (bucket_id = 'menu-photos' and app.menu_photo_writable(name));

-- 5. Staff availability, sold out and pause ------------------------------------------------------------------------

create function app.ordering_store_for_staff(p_store_id uuid, p_roles public.tenant_role[])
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
  if v_store.id is null or (select auth.uid()) is null or not app.has_store_scope(v_store.tenant_id, v_store.id, p_roles) then
    raise exception 'only a member of the store with an allowed role acts there' using errcode = '42501';
  end if;
  return v_store;
end;
$$;

comment on function app.ordering_store_for_staff(uuid, public.tenant_role[]) is 'the store of an ordering staff function when the caller holds one of the roles with the store in scope; 42501 otherwise, the same for a store that does not exist';

create function app.ordering_store_brand_ids(p_store_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select app.online_menu_brand_ids_of_stores(array[p_store_id]);
$$;

comment on function app.ordering_store_brand_ids(uuid) is 'the brands covering a store';

create function app.store_business_day_end(p_store_id uuid, p_at timestamptz)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select ((app.store_business_date(s.id, p_at) + 1)::timestamp + make_interval(mins => s.business_day_start_minutes)) at time zone s.timezone
  from public.stores s
  where s.id = p_store_id;
$$;

comment on function app.store_business_day_end(uuid, timestamptz) is 'the instant the store''s business day holding p_at ends (the next day''s start)';

create function app.staff_menu_availability(p_store_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.ordering_store_for_staff(p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
begin
  return jsonb_build_object(
    'store_id', v_store.id,
    'store_name', v_store.name,
    'business_date', to_char(app.store_business_date(v_store.id, p_at), 'YYYY-MM-DD'),
    'day_ends_at', app.store_business_day_end(v_store.id, p_at),
    'ordering', app.ordering_state(v_store.id, null, p_at),
    'items', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'item', r.item_external_id,
          'name', r.name,
          'size_label', r.size_label,
          'section', r.section_name,
          'sold_out', r.sold_out_until is not null,
          'sold_out_until', r.sold_out_until,
          'outside_hours', r.unavailable_reason = 'outside_hours'
        )
        order by r.section_sort, r.section_name, r.sort_order, r.name, r.size_label nulls first, r.item_external_id
      )
      from (
        select distinct on (r.item_external_id) r.*
        from unnest(app.ordering_store_brand_ids(v_store.id)) as b (brand_id)
        cross join lateral app.online_menu_rows(v_store.id, b.brand_id, p_at) r
        where r.listed
        order by r.item_external_id, r.section_sort
      ) r
    ), '[]'::jsonb)
  );
end;
$$;

comment on function app.staff_menu_availability(uuid, timestamptz) is 'the staff app''s "Món tạm hết" list (section 7.4): every listed online item of the store (of every brand covering it, each POS item once) with its section, size and sold-out state, the store''s business date, when the day ends and the ordering state; owners, managers and staff of the store only (42501 otherwise)';

create function app.staff_set_sold_out(p_store_id uuid, p_item text, p_sold_out boolean, p_until timestamptz default null, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.ordering_store_for_staff(p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_until timestamptz;
  v_row public.online_menu_store_items;
begin
  if p_item is null or char_length(p_item) not between 1 and 200 or p_sold_out is null then
    raise exception 'staff_set_sold_out names an item and whether it is sold out' using errcode = '22023';
  end if;
  if not exists (
    select 1
    from public.online_menu_items m
    join public.brands b on b.id = m.brand_id
    where m.pos_account_id = v_store.pos_account_id
      and m.item_external_id = p_item
      and v_store.id = any (b.store_ids)
  ) then
    raise exception 'the item is not on the online menu of the store' using errcode = '22023';
  end if;
  if p_sold_out then
    v_until := coalesce(p_until, app.store_business_day_end(v_store.id, p_at));
    if v_until <= p_at or v_until > p_at + interval '7 days' then
      raise exception 'an item is sold out until a time within the next 7 days' using errcode = '22023';
    end if;
  elsif p_until is not null then
    raise exception 'an item made available again takes no time' using errcode = '22023';
  end if;
  insert into public.online_menu_store_items as o (tenant_id, store_id, pos_account_id, item_external_id, sold_out_until, sold_out_by, created_by, updated_by)
  values (v_store.tenant_id, v_store.id, v_store.pos_account_id, p_item, v_until, case when p_sold_out then (select auth.uid()) end, (select auth.uid()), (select auth.uid()))
  on conflict (store_id, pos_account_id, item_external_id) do update
  set sold_out_until = excluded.sold_out_until,
      sold_out_by = excluded.sold_out_by
  returning o.* into v_row;
  return jsonb_build_object(
    'item', p_item,
    'sold_out', v_row.sold_out_until is not null,
    'sold_out_until', v_row.sold_out_until
  );
end;
$$;

comment on function app.staff_set_sold_out(uuid, text, boolean, timestamptz, timestamptz) is 'the sold-out switch of an online item at a store (section 7.4): sold out until the end of the business day by default or until a chosen time within 7 days, or available again; owners, managers and staff of the store (42501 otherwise); 22023 for an item that is not on the store''s online menu or a time outside the bounds; the change moves the menu version, so an order with the item is refused item_unavailable from then on';

create function app.staff_set_ordering_pause(p_store_id uuid, p_minutes integer, p_reason text default null, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.ordering_store_for_staff(p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_manager boolean := app.has_store_scope(v_store.tenant_id, v_store.id, array['owner', 'manager']::public.tenant_role[]);
  v_reason text := nullif(btrim(p_reason), '');
  v_settings public.ordering_store_settings;
begin
  if p_minutes is null or p_minutes < 0 or p_minutes > 1440 then
    raise exception 'a pause lasts 0 to 1,440 minutes (0 resumes)' using errcode = '22023';
  end if;
  if p_minutes > 60 and not v_manager then
    raise exception 'staff pause ordering for 60 minutes at most; a longer pause needs a manager' using errcode = '42501';
  end if;
  if v_reason is not null and not app.online_menu_text_valid(v_reason, 80) then
    raise exception 'a pause reason has 1 to 80 characters on one line' using errcode = '22023';
  end if;
  update public.ordering_store_settings o
  set paused_until = case when p_minutes = 0 then null else p_at + make_interval(mins => p_minutes) end,
      paused_reason = case when p_minutes = 0 then null else v_reason end,
      paused_by = case when p_minutes = 0 then null else (select auth.uid()) end
  where o.store_id = v_store.id
  returning o.* into v_settings;
  if v_settings.store_id is null then
    raise exception 'the store has no online ordering settings to pause' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'paused_until', v_settings.paused_until,
    'paused_reason', v_settings.paused_reason,
    'ordering', app.ordering_state(v_store.id, null, p_at)
  );
end;
$$;

comment on function app.staff_set_ordering_pause(uuid, integer, text, timestamptz) is 'holds new online orders at a store for p_minutes with an optional reason (1 to 80 characters), 0 resumes: staff up to 60 minutes (42501 beyond), managers and owners up to 1,440 (22023 beyond or below 0); orders already placed are unaffected; 22023 for a store without ordering settings';

create function public.staff_menu_availability(p_store uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select app.staff_menu_availability(p_store, now());
$$;

comment on function public.staff_menu_availability(uuid) is 'RPC for the staff Mini App: app.staff_menu_availability at the current time';

create function public.staff_set_sold_out(p_store uuid, p_item text, p_sold_out boolean, p_until timestamptz default null)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select app.staff_set_sold_out(p_store, p_item, p_sold_out, p_until, now());
$$;

comment on function public.staff_set_sold_out(uuid, text, boolean, timestamptz) is 'RPC for the staff Mini App: app.staff_set_sold_out at the current time';

create function public.staff_set_ordering_pause(p_store uuid, p_minutes integer, p_reason text default null)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select app.staff_set_ordering_pause(p_store, p_minutes, p_reason, now());
$$;

comment on function public.staff_set_ordering_pause(uuid, integer, text) is 'RPC for the staff Mini App and the web page: app.staff_set_ordering_pause at the current time';

revoke all on function app.ordering_payment_methods_valid(text[]) from public, anon;
grant execute on function app.ordering_payment_methods_valid(text[]) to authenticated, service_role;
revoke all on function app.ordering_closures_guard() from public, anon, authenticated, service_role;
revoke all on function app.ordering_span_at(uuid, jsonb, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.ordering_next_opening(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.ordering_staff_present(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.menu_photo_object(text) from public, anon, authenticated, service_role;
revoke all on function app.menu_photo_writable(text) from public, anon;
grant execute on function app.menu_photo_writable(text) to authenticated;
revoke all on function app.ordering_store_for_staff(uuid, public.tenant_role[]) from public, anon, authenticated, service_role;
revoke all on function app.ordering_store_brand_ids(uuid) from public, anon, authenticated, service_role;
revoke all on function app.store_business_day_end(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.staff_menu_availability(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.staff_set_sold_out(uuid, text, boolean, timestamptz, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.staff_set_ordering_pause(uuid, integer, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.staff_menu_availability(uuid) from public, anon, service_role;
revoke all on function public.staff_set_sold_out(uuid, text, boolean, timestamptz) from public, anon, service_role;
revoke all on function public.staff_set_ordering_pause(uuid, integer, text) from public, anon, service_role;
grant execute on function public.staff_menu_availability(uuid) to authenticated;
grant execute on function public.staff_set_sold_out(uuid, text, boolean, timestamptz) to authenticated;
grant execute on function public.staff_set_ordering_pause(uuid, integer, text) to authenticated;
