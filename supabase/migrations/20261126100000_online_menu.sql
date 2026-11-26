-- Online ordering, phase 1 (ADR-058, docs/deep-dives/online-ordering.md sections 3 and 13): the curated online menu
-- over the POS catalogue, the one price rule, the minimal ordering state and the customer menu read.

-- 1. Validation helpers --------------------------------------------------------------------------------------------

create function app.online_menu_text_valid(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    char_length(p_text) between 1 and p_max
      and p_text = btrim(p_text)
      and p_text !~ '[[:cntrl:]]',
    false
  );
$$;

comment on function app.online_menu_text_valid(text, integer) is 'a curated menu text: 1 to p_max characters, no leading or trailing space, no control character (so no line break)';

create function app.online_menu_description_valid(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text is null or (
    app.online_menu_text_valid(p_text, 60)
    and p_text !~* '(https?://|www\.|[a-z0-9-]+\.(com|vn|net|org|me|io)(\M|/))'
    and p_text !~ '(\+?[0-9][ .-]?){9,}'
  );
$$;

comment on function app.online_menu_description_valid(text) is 'an online item description: null, or 1 to 60 characters on one line without a link (http, www or a domain) or a phone number (nine digits or more, spaces, dots and dashes allowed between them)';

create function app.ordering_types_valid(p_types text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    cardinality(p_types) between 1 and 3
      and p_types <@ array['table', 'takeaway', 'delivery']::text[]
      and array_position(p_types, null) is null
      and cardinality(p_types) = (select count(distinct t) from unnest(p_types) as t),
    false
  );
$$;

comment on function app.ordering_types_valid(text[]) is 'a set of order types: 1 to 3 of table, takeaway and delivery, each once';

create function app.online_menu_restricted_guess(p_name text, p_type_name text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    lower(coalesce(p_name, '') || ' ' || coalesce(p_type_name, ''))
      ~ '\m(bia|beer|rượu|ruou|wine|vang đỏ|vang trắng|whisky|whiskey|vodka|soju|sake|cocktail|champagne|tequila|cider|gin|rum|brandy|cognac|alcohol|đồ uống có cồn)\M',
    false
  );
$$;

comment on function app.online_menu_restricted_guess(text, text) is 'whether a POS item looks like alcohol or beer by its name or its item type (Zalo restricts them, so an online item marked restricted can never be shown); a guess the owner corrects on the web page';

-- 2. Tables ---------------------------------------------------------------------------------------------------------

create table public.online_menu_sections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  brand_id uuid not null,
  name text not null check (app.online_menu_text_valid(name, 40)),
  sort_order integer not null default 0 check (sort_order between 0 and 100000),
  visible boolean not null default true,
  source_item_type_external_id text check (source_item_type_external_id is null or char_length(source_item_type_external_id) <= 200),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (brand_id, id),
  foreign key (tenant_id, brand_id) references public.brands (tenant_id, id) on delete cascade
);

create unique index online_menu_sections_source_key on public.online_menu_sections (brand_id, source_item_type_external_id)
  where source_item_type_external_id is not null;
create index online_menu_sections_tenant_idx on public.online_menu_sections (tenant_id);

comment on table public.online_menu_sections is 'the owner''s sections of a brand''s online menu (ADR-058): seeded one per POS item type the brand''s items use, then renamed, ordered and hidden by owners and managers with every store';
comment on column public.online_menu_sections.source_item_type_external_id is 'the POS item type the section was seeded from, so a later seed puts new items of that type into it; an empty text for the items the POS gives no type; null for a section the owner made';

create table public.online_menu_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  brand_id uuid not null,
  pos_account_id uuid not null,
  item_external_id text not null,
  section_id uuid,
  visible boolean not null default false,
  display_name text check (display_name is null or app.online_menu_text_valid(display_name, 60)),
  description text check (app.online_menu_description_valid(description)),
  sort_order integer not null default 0 check (sort_order between 0 and 100000),
  variant_group text check (variant_group is null or app.online_menu_text_valid(variant_group, 40)),
  order_types text[] not null default array['table', 'takeaway']::text[] check (app.ordering_types_valid(order_types)),
  restricted boolean not null default false,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (brand_id, pos_account_id, item_external_id),
  foreign key (tenant_id, brand_id) references public.brands (tenant_id, id) on delete cascade,
  foreign key (brand_id, section_id) references public.online_menu_sections (brand_id, id) on delete set null (section_id),
  foreign key (pos_account_id, item_external_id) references public.items (pos_account_id, external_id) on delete cascade,
  constraint online_menu_items_visible_check check (not visible or (section_id is not null and not restricted))
);

create index online_menu_items_tenant_idx on public.online_menu_items (tenant_id);
create index online_menu_items_section_idx on public.online_menu_items (section_id) where section_id is not null;
create index online_menu_items_account_idx on public.online_menu_items (pos_account_id, item_external_id);

comment on table public.online_menu_items is 'the curation of one POS item on a brand''s online menu: whether it is offered (visible, false until switched on unless seeded), its section, display name, description, order, size group, order types and the restricted flag; the price is never here but in the POS catalogue (app.online_item_price)';
comment on column public.online_menu_items.display_name is 'the name shown online, 1 to 60 characters; null shows the POS base name, else the POS name';
comment on column public.online_menu_items.description is 'at most 60 characters on one line, without a link or a phone number (app.online_menu_description_valid)';
comment on column public.online_menu_items.variant_group is 'items of a section with the same group are shown as one card with a size choice; null groups a sized POS item by its POS base name and leaves an unsized item on its own card';
comment on column public.online_menu_items.restricted is 'alcohol, beer and anything else Zalo restricts: a restricted item can never be visible';

create table public.online_menu_store_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  store_id uuid not null,
  pos_account_id uuid not null,
  item_external_id text not null,
  offered boolean not null default true,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (store_id, pos_account_id, item_external_id),
  foreign key (tenant_id, store_id) references public.stores (tenant_id, id) on delete cascade,
  foreign key (pos_account_id, item_external_id) references public.items (pos_account_id, external_id) on delete cascade
);

create index online_menu_store_items_tenant_idx on public.online_menu_store_items (tenant_id);

comment on table public.online_menu_store_items is 'per-store availability of an online item: whether the store offers it online at all; a missing row means offered';

create table public.ordering_store_settings (
  store_id uuid primary key,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  enabled boolean not null default false,
  order_types text[] not null default array['table', 'takeaway']::text[] check (app.ordering_types_valid(order_types)),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (tenant_id, store_id),
  foreign key (tenant_id, store_id) references public.stores (tenant_id, id) on delete cascade
);

create index ordering_store_settings_tenant_idx on public.ordering_store_settings (tenant_id);

comment on table public.ordering_store_settings is 'one row per store that has online ordering settings (section 5.2): written by owners and managers whose scope holds the store; a store without a row does not take online orders';

create table app.online_menu_versions (
  brand_id uuid primary key,
  tenant_id uuid not null,
  version bigint not null default 1 check (version >= 1),
  changed_at timestamptz not null default now(),
  foreign key (tenant_id, brand_id) references public.brands (tenant_id, id) on delete cascade
);

comment on table app.online_menu_versions is 'the version of each brand''s online menu, moved by triggers on every menu, availability, settings and catalogue change; customer_menu answers it as menu_version and an order records what the customer saw; no API role reads it';

revoke all on table app.online_menu_versions from public, anon, authenticated, service_role;

-- 3. Guards and the menu version ------------------------------------------------------------------------------------

create function app.online_menu_brand_ids_of_stores(p_store_ids uuid[])
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct b.id), '{}'::uuid[])
  from public.brands b
  where b.store_ids && p_store_ids;
$$;

comment on function app.online_menu_brand_ids_of_stores(uuid[]) is 'the brands that cover any of the stores';

create function app.online_menu_brand_ids_of_accounts(p_account_ids uuid[])
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct b.id), '{}'::uuid[])
  from public.brands b
  join public.stores s on s.tenant_id = b.tenant_id and s.id = any (b.store_ids)
  where s.pos_account_id = any (p_account_ids);
$$;

comment on function app.online_menu_brand_ids_of_accounts(uuid[]) is 'the brands that cover a store of any of the POS accounts';

create function app.bump_online_menu_versions(p_brand_ids uuid[], p_at timestamptz default now())
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into app.online_menu_versions as v (brand_id, tenant_id, version, changed_at)
  select b.id, b.tenant_id, 1, p_at
  from public.brands b
  where b.id = any (p_brand_ids)
  order by b.id
  on conflict (brand_id) do update
  set version = v.version + 1,
      changed_at = excluded.changed_at;
$$;

comment on function app.bump_online_menu_versions(uuid[], timestamptz) is 'moves the online menu version of each brand by one (the first change of a brand stores version 1)';

create function app.online_menu_version(p_brand_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select v.version from app.online_menu_versions v where v.brand_id = p_brand_id), 0);
$$;

comment on function app.online_menu_version(uuid) is 'the brand''s online menu version, 0 before any change';

create function app.online_menu_version_by_brand()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.bump_online_menu_versions(array[coalesce(new.brand_id, old.brand_id)]::uuid[]);
  if tg_op = 'UPDATE' and new.brand_id is distinct from old.brand_id then
    perform app.bump_online_menu_versions(array[old.brand_id]::uuid[]);
  end if;
  return null;
end;
$$;

create function app.online_menu_version_by_store()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.bump_online_menu_versions(
    app.online_menu_brand_ids_of_stores(array[new.store_id, old.store_id]::uuid[])
  );
  return null;
end;
$$;

create function app.online_menu_version_by_new_accounts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.bump_online_menu_versions(
    app.online_menu_brand_ids_of_accounts((select coalesce(array_agg(distinct n.pos_account_id), '{}'::uuid[]) from new_rows n))
  );
  return null;
end;
$$;

create function app.online_menu_version_by_new_stores()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.bump_online_menu_versions(
    app.online_menu_brand_ids_of_stores((select coalesce(array_agg(distinct n.store_id), '{}'::uuid[]) from new_rows n))
  );
  return null;
end;
$$;

comment on function app.online_menu_version_by_brand() is 'trigger after a change of a brand-level menu row: moves the brand''s menu version';
comment on function app.online_menu_version_by_store() is 'trigger after a change of a store-level ordering row: moves the menu version of every brand covering the store';
comment on function app.online_menu_version_by_new_accounts() is 'statement trigger after the sync writes items: moves the menu version of every brand covering a store of the written POS accounts';
comment on function app.online_menu_version_by_new_stores() is 'statement trigger after the sync writes store_items: moves the menu version of every brand covering a written store';

create function app.online_menu_items_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (
    new.tenant_id is distinct from old.tenant_id
    or new.brand_id is distinct from old.brand_id
    or new.pos_account_id is distinct from old.pos_account_id
    or new.item_external_id is distinct from old.item_external_id
  ) then
    raise exception 'an online item keeps its brand and POS item; add another row instead' using errcode = '22023';
  end if;
  if not exists (
    select 1
    from public.brands b
    join public.stores s on s.tenant_id = b.tenant_id and s.id = any (b.store_ids)
    where b.id = new.brand_id
      and b.tenant_id = new.tenant_id
      and s.pos_account_id = new.pos_account_id
  ) then
    raise exception 'the POS item belongs to no store of the brand' using errcode = '23503';
  end if;
  return new;
end;
$$;

comment on function app.online_menu_items_guard() is 'trigger before an online item is written: the POS account must hold a store of the brand (23503), and the brand and POS item of a row never change (22023)';

create function app.online_menu_store_items_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (
    new.tenant_id is distinct from old.tenant_id
    or new.store_id is distinct from old.store_id
    or new.pos_account_id is distinct from old.pos_account_id
    or new.item_external_id is distinct from old.item_external_id
  ) then
    raise exception 'a store availability row keeps its store and POS item' using errcode = '22023';
  end if;
  if not exists (
    select 1
    from public.stores s
    where s.id = new.store_id
      and s.tenant_id = new.tenant_id
      and s.pos_account_id = new.pos_account_id
  ) or not exists (
    select 1
    from public.online_menu_items i
    join public.brands b on b.id = i.brand_id
    where i.pos_account_id = new.pos_account_id
      and i.item_external_id = new.item_external_id
      and new.store_id = any (b.store_ids)
  ) then
    raise exception 'the item is not an online item of a brand covering the store, or the store sells from another POS account' using errcode = '23503';
  end if;
  return new;
end;
$$;

comment on function app.online_menu_store_items_guard() is 'trigger before a store availability row is written: the store sells from the item''s POS account and a brand covering the store has the item on its online menu (23503); the store and item of a row never change (22023)';

create function app.ordering_store_settings_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (new.store_id is distinct from old.store_id or new.tenant_id is distinct from old.tenant_id) then
    raise exception 'ordering settings keep their store' using errcode = '22023';
  end if;
  return new;
end;
$$;

comment on function app.ordering_store_settings_guard() is 'trigger before ordering settings are updated: the store and tenant of the row never change';

create trigger online_menu_sections_set_updated_at before update on public.online_menu_sections for each row execute function app.set_updated_at();
create trigger online_menu_sections_keep_created_by before update on public.online_menu_sections for each row execute function app.keep_created_by();
create trigger online_menu_sections_set_updated_by before insert or update on public.online_menu_sections for each row execute function app.set_updated_by();
create trigger online_menu_sections_version after insert or update or delete on public.online_menu_sections for each row execute function app.online_menu_version_by_brand();

create trigger online_menu_items_guard before insert or update on public.online_menu_items for each row execute function app.online_menu_items_guard();
create trigger online_menu_items_set_updated_at before update on public.online_menu_items for each row execute function app.set_updated_at();
create trigger online_menu_items_keep_created_by before update on public.online_menu_items for each row execute function app.keep_created_by();
create trigger online_menu_items_set_updated_by before insert or update on public.online_menu_items for each row execute function app.set_updated_by();
create trigger online_menu_items_version after insert or update or delete on public.online_menu_items for each row execute function app.online_menu_version_by_brand();

create trigger online_menu_store_items_guard before insert or update on public.online_menu_store_items for each row execute function app.online_menu_store_items_guard();
create trigger online_menu_store_items_set_updated_at before update on public.online_menu_store_items for each row execute function app.set_updated_at();
create trigger online_menu_store_items_keep_created_by before update on public.online_menu_store_items for each row execute function app.keep_created_by();
create trigger online_menu_store_items_set_updated_by before insert or update on public.online_menu_store_items for each row execute function app.set_updated_by();
create trigger online_menu_store_items_version after insert or update or delete on public.online_menu_store_items for each row execute function app.online_menu_version_by_store();

create trigger ordering_store_settings_guard before update on public.ordering_store_settings for each row execute function app.ordering_store_settings_guard();
create trigger ordering_store_settings_set_updated_at before update on public.ordering_store_settings for each row execute function app.set_updated_at();
create trigger ordering_store_settings_keep_created_by before update on public.ordering_store_settings for each row execute function app.keep_created_by();
create trigger ordering_store_settings_set_updated_by before insert or update on public.ordering_store_settings for each row execute function app.set_updated_by();
create trigger ordering_store_settings_version after insert or update or delete on public.ordering_store_settings for each row execute function app.online_menu_version_by_store();

create trigger items_online_menu_version_insert after insert on public.items
  referencing new table as new_rows for each statement execute function app.online_menu_version_by_new_accounts();
create trigger items_online_menu_version_update after update on public.items
  referencing new table as new_rows for each statement execute function app.online_menu_version_by_new_accounts();
create trigger store_items_online_menu_version_insert after insert on public.store_items
  referencing new table as new_rows for each statement execute function app.online_menu_version_by_new_stores();
create trigger store_items_online_menu_version_update after update on public.store_items
  referencing new table as new_rows for each statement execute function app.online_menu_version_by_new_stores();

-- 4. The price rule, the ordering state and the menu rows -----------------------------------------------------------

create function app.online_item_price(p_store_id uuid, p_pos_account_id uuid, p_item_external_id text, p_order_type text)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_order_type = 'table' then coalesce(si.list_price, i.list_price)
    when p_order_type in ('takeaway', 'delivery') then coalesce(si.takeaway_price, i.takeaway_price, si.list_price, i.list_price)
  end
  from public.items i
  left join public.store_items si
    on si.store_id = p_store_id
   and si.tenant_id = i.tenant_id
   and si.item_external_id = i.external_id
  where i.pos_account_id = p_pos_account_id
    and i.external_id = p_item_external_id;
$$;

comment on function app.online_item_price(uuid, uuid, text, text) is 'the one price rule of online ordering (section 3.1): for a table order the store''s list price, else the item''s; for takeaway and delivery the store''s takeaway price, else the item''s takeaway price, else the store''s list price, else the item''s; null for an unknown item or order type. The price is the POS price with VAT as the POS holds it';

create function app.online_price_valid(p_price numeric)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_price > 0 and p_price = trunc(p_price) and p_price <= 100000000, false);
$$;

comment on function app.online_price_valid(numeric) is 'whether a POS price can be charged online: positive, whole dong (VND has no fraction) and at most 100,000,000';

create function app.ordering_state(p_store_id uuid, p_order_type text, p_at timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
  v_settings public.ordering_store_settings;
  v_opens timestamptz;
  v_closes timestamptz;
  v_next timestamptz;
  v_reason text;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  select o.* into v_settings from public.ordering_store_settings o where o.store_id = p_store_id;
  if v_store.id is null or v_settings.store_id is null or not v_settings.enabled
     or (p_order_type is not null and not (p_order_type = any (v_settings.order_types)))
  then
    v_reason := 'ordering_off';
  elsif not coalesce(app.opening_hours_known(v_store.opening_hours), false) then
    v_reason := 'hours_unknown';
  else
    select o.opens_at, o.closes_at into v_opens, v_closes
    from app.opening_spans(v_store.opening_hours, v_store.timezone, v_store.business_day_start_minutes, p_at, p_at + interval '1 second') o
    where o.opens_at <= p_at and o.closes_at > p_at
    order by o.closes_at desc
    limit 1;
    if v_opens is null then
      v_reason := 'closed_now';
      select min(o.opens_at) into v_next
      from app.opening_spans(v_store.opening_hours, v_store.timezone, v_store.business_day_start_minutes, p_at, p_at + interval '8 days') o
      where o.opens_at > p_at;
    end if;
  end if;
  return jsonb_build_object(
    'accepting', v_reason is null,
    'reason', v_reason,
    'order_types', coalesce(to_jsonb(case when coalesce(v_settings.enabled, false) then v_settings.order_types end), '[]'::jsonb),
    'opens_at', v_next,
    'closes_at', v_closes,
    'last_order_at', null,
    'paused_until', null,
    'closure_reason', null
  );
end;
$$;

comment on function app.ordering_state(uuid, text, timestamptz) is 'whether a store takes online orders of a type (any type when null) at an instant, with the first reason that holds it (section 3.4, phase 1 reasons): ordering_off (no settings, not enabled or the type not offered), hours_unknown (no opening hours), closed_now (outside the opening spans, with opens_at); accepting is true when none holds; closes_at is the end of the current opening span';

create function app.online_menu_rows(p_store_id uuid, p_brand_id uuid, p_at timestamptz)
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
      null::text as photo_path,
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
      ) as eligible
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
    null::text,
    null::timestamptz
  from base b;
$$;

comment on function app.online_menu_rows(uuid, uuid, timestamptz) is 'every online item of a brand at a store (the brand''s items of the store''s POS account) with its section, name, card key, size, order types (the item''s within the store''s), the price per type (null when the type is not offered or the POS price cannot be charged) and listed: visible in a visible section, not restricted, active and not a modifier in the POS, offered at the store, and at least one chargeable price; unavailable_reason is the passing reason a listed item cannot be ordered now (none in phase 1). customer_menu and customer_place_order read the same rows, so the menu and the order apply one rule';

-- 5. Seeding and the customer menu ----------------------------------------------------------------------------------

create function app.online_menu_seed_candidates(p_brand_id uuid)
returns table (pos_account_id uuid, external_id text, name text, source text, type_name text, restricted boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct on (i.pos_account_id, i.external_id)
    i.pos_account_id,
    i.external_id,
    i.name,
    coalesce(i.item_type_external_id, ''),
    t.name,
    app.online_menu_restricted_guess(i.name, t.name)
  from public.brands b
  join public.stores s on s.tenant_id = b.tenant_id and s.id = any (b.store_ids)
  join public.items i on i.pos_account_id = s.pos_account_id and i.tenant_id = s.tenant_id
  left join public.item_types t on t.pos_account_id = i.pos_account_id and t.external_id = i.item_type_external_id
  where b.id = p_brand_id
    and i.active
    and not i.is_modifier
    and not exists (
      select 1 from public.online_menu_items m
      where m.brand_id = b.id and m.pos_account_id = i.pos_account_id and m.item_external_id = i.external_id
    )
  order by i.pos_account_id, i.external_id;
$$;

comment on function app.online_menu_seed_candidates(uuid) is 'the POS items a seed of the brand''s online menu would add: active, not modifiers, sold from a POS account of a store of the brand, and not yet on the brand''s menu, with their section source (the POS item type, an empty text without one) and the restricted guess';

create function app.seed_online_menu(p_brand_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_brand public.brands;
  v_sections integer := 0;
  v_items integer := 0;
  v_restricted integer := 0;
  v_next_sort integer;
begin
  select b.* into v_brand from public.brands b where b.id = p_brand_id;
  if v_brand.id is null or not app.has_store_scope(v_brand.tenant_id, null, array['owner']::public.tenant_role[]) then
    raise exception 'only an owner with every store seeds a brand''s online menu' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fnb-online-menu-seed:' || v_brand.id::text, 0));

  select coalesce(max(sec.sort_order), -10) + 10 into v_next_sort
  from public.online_menu_sections sec where sec.brand_id = v_brand.id;

  with needed as (
    select
      c.source,
      min(coalesce(nullif(btrim(regexp_replace(c.type_name, '[[:cntrl:]]', ' ', 'g')), ''), 'Khác')) as name
    from app.online_menu_seed_candidates(v_brand.id) c
    group by c.source
  ),
  missing as (
    select n.source, n.name, row_number() over (order by n.name, n.source) as position
    from needed n
    where not exists (
      select 1 from public.online_menu_sections sec
      where sec.brand_id = v_brand.id and sec.source_item_type_external_id = n.source
    )
  ),
  inserted as (
    insert into public.online_menu_sections (tenant_id, brand_id, name, sort_order, visible, source_item_type_external_id, created_by, updated_by)
    select v_brand.tenant_id, v_brand.id, btrim(left(m.name, 40)), v_next_sort + 10 * (m.position::integer - 1), true, m.source,
      (select auth.uid()), (select auth.uid())
    from missing m
    returning 1
  )
  select count(*) into v_sections from inserted;

  with inserted as (
    insert into public.online_menu_items (tenant_id, brand_id, pos_account_id, item_external_id, section_id, visible, sort_order, restricted, created_by, updated_by)
    select
      v_brand.tenant_id,
      v_brand.id,
      c.pos_account_id,
      c.external_id,
      sec.id,
      not c.restricted,
      least(10 * (coalesce(prior.max_sort, 0) / 10 + row_number() over (partition by sec.id order by c.name, c.external_id)), 100000)::integer,
      c.restricted,
      (select auth.uid()),
      (select auth.uid())
    from app.online_menu_seed_candidates(v_brand.id) c
    join public.online_menu_sections sec on sec.brand_id = v_brand.id and sec.source_item_type_external_id = c.source
    left join lateral (
      select max(m.sort_order) as max_sort from public.online_menu_items m where m.section_id = sec.id
    ) prior on true
    on conflict (brand_id, pos_account_id, item_external_id) do nothing
    returning restricted
  )
  select count(*), count(*) filter (where restricted) into v_items, v_restricted from inserted;

  return jsonb_build_object(
    'sections_created', v_sections,
    'items_created', v_items,
    'items_restricted', v_restricted,
    'menu_version', app.online_menu_version(v_brand.id)
  );
end;
$$;

comment on function app.seed_online_menu(uuid, timestamptz) is 'seeds a brand''s online menu for an owner with every store (42501 otherwise): one section per POS item type the brand''s active non-modifier items use (named as the POS names it, Khác for items without a type), and one online item per such POS item that has none yet, visible unless it looks restricted (alcohol or beer, app.online_menu_restricted_guess), as the owner chose on 2026-11-26; idempotent: a second run adds only items new in the POS; answers the counts';

create function app.customer_menu(p_store_code text, p_order_type text default null, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_session();
  v_app public.zalo_apps;
  v_store uuid;
  v_store_row record;
  v_state jsonb;
begin
  if p_order_type is not null and p_order_type not in ('table', 'takeaway', 'delivery') then
    raise exception 'an order type is table, takeaway or delivery' using errcode = '22023';
  end if;
  v_store := app.customer_app_store(v_login.zalo_app_id, p_store_code);
  if v_store is null then
    raise exception 'the store is not a store of this app' using errcode = '22023';
  end if;
  select a.* into v_app from public.zalo_apps a where a.id = v_login.zalo_app_id;
  select s.code, s.name, s.address, s.opening_hours into v_store_row
  from app.customer_app_stores(v_login.zalo_app_id) s where s.store_id = v_store;
  v_state := app.ordering_state(v_store, p_order_type, p_at);
  return jsonb_build_object(
    'store', jsonb_build_object(
      'code', v_store_row.code,
      'name', v_store_row.name,
      'address', nullif(btrim(v_store_row.address), ''),
      'opening_hours', v_store_row.opening_hours
    ),
    'order_type', p_order_type,
    'ordering', v_state,
    'menu_version', app.online_menu_version(v_app.brand_id),
    'currency', 'VND',
    'sections', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', sec.section_id, 'name', sec.section_name, 'cards', sec.cards)
        order by sec.section_sort, sec.section_name, sec.section_id
      )
      from (
        select c.section_id, c.section_name, c.section_sort,
          jsonb_agg(
            jsonb_build_object(
              'key', c.card_key,
              'name', c.card_name,
              'description', c.card_description,
              'photo_path', c.card_photo,
              'sizes', c.sizes
            )
            order by c.card_sort, c.card_name, c.card_key
          ) as cards
        from (
          select r.section_id, r.section_name, r.section_sort, r.card_key,
            (array_agg(r.name order by r.sort_order, r.size_label nulls first, r.item_external_id))[1] as card_name,
            (array_agg(r.description order by r.sort_order, r.size_label nulls first, r.item_external_id) filter (where r.description is not null))[1] as card_description,
            (array_agg(r.photo_path order by r.sort_order, r.size_label nulls first, r.item_external_id) filter (where r.photo_path is not null))[1] as card_photo,
            min(r.sort_order) as card_sort,
            jsonb_agg(
              jsonb_build_object(
                'item', r.item_external_id,
                'name', r.name,
                'size_label', r.size_label,
                'order_types', to_jsonb(r.order_types),
                'price', (case p_order_type when 'table' then r.table_price when 'takeaway' then r.takeaway_price when 'delivery' then r.takeaway_price end)::bigint,
                'prices', jsonb_strip_nulls(jsonb_build_object(
                  'table', r.table_price::bigint,
                  'takeaway', (case when 'takeaway' = any (r.order_types) then r.takeaway_price end)::bigint,
                  'delivery', (case when 'delivery' = any (r.order_types) then r.takeaway_price end)::bigint
                )),
                'available', r.unavailable_reason is null,
                'unavailable_reason', r.unavailable_reason,
                'sold_out_until', r.sold_out_until,
                'option_group_ids', '[]'::jsonb
              )
              order by r.sort_order, r.size_label nulls first, r.item_external_id
            ) as sizes
          from app.online_menu_rows(v_store, v_app.brand_id, p_at) r
          where r.listed
            and (
              p_order_type is null
              or (p_order_type = 'table' and r.table_price is not null)
              or (p_order_type = 'takeaway' and 'takeaway' = any (r.order_types) and r.takeaway_price is not null)
              or (p_order_type = 'delivery' and 'delivery' = any (r.order_types) and r.takeaway_price is not null)
            )
          group by r.section_id, r.section_name, r.section_sort, r.card_key
        ) c
        group by c.section_id, c.section_name, c.section_sort
      ) sec
    ), '[]'::jsonb),
    'option_groups', '{}'::jsonb
  );
end;
$$;

comment on function app.customer_menu(text, text, timestamptz) is 'the online menu of a store of the customer session''s brand (section 3.7): the store, the ordering state for the order type (any type when null), the menu version, and the listed items of app.online_menu_rows grouped into sections and cards (one card per size group), each size with its POS item id, order types, the price for the asked type, the prices per type, availability with the passing reason, and its option groups (none before phase 3); a type narrows the list to items offered and priced for it. 22023 for a malformed type and for a store that is not one of the app''s brand, as the other customer functions answer an unknown store; 42501 without a customer session';

create function public.customer_menu(p_store_code text, p_order_type text default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select app.customer_menu(p_store_code, p_order_type, now());
$$;

comment on function public.customer_menu(text, text) is 'RPC for the customer Mini App: app.customer_menu at the current time';

create function public.seed_online_menu(p_brand uuid)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$
  select app.seed_online_menu(p_brand, now());
$$;

comment on function public.seed_online_menu(uuid) is 'RPC for the web page Thực đơn trực tuyến: app.seed_online_menu at the current time';

-- 6. Row level security and grants ----------------------------------------------------------------------------------

alter table public.online_menu_sections enable row level security;
alter table public.online_menu_items enable row level security;
alter table public.online_menu_store_items enable row level security;
alter table public.ordering_store_settings enable row level security;
alter table app.online_menu_versions enable row level security;

create policy online_menu_sections_select on public.online_menu_sections
  for select to authenticated
  using (app.has_tenant_role(tenant_id, array['owner', 'manager', 'viewer']::public.tenant_role[]));
create policy online_menu_sections_insert on public.online_menu_sections
  for insert to authenticated
  with check (app.has_store_scope(tenant_id, null, array['owner', 'manager']::public.tenant_role[]) and created_by = (select auth.uid()));
create policy online_menu_sections_update on public.online_menu_sections
  for update to authenticated
  using (app.has_store_scope(tenant_id, null, array['owner', 'manager']::public.tenant_role[]))
  with check (app.has_store_scope(tenant_id, null, array['owner', 'manager']::public.tenant_role[]));
create policy online_menu_sections_delete on public.online_menu_sections
  for delete to authenticated
  using (app.has_store_scope(tenant_id, null, array['owner', 'manager']::public.tenant_role[]));

create policy online_menu_items_select on public.online_menu_items
  for select to authenticated
  using (app.has_tenant_role(tenant_id, array['owner', 'manager', 'viewer']::public.tenant_role[]));
create policy online_menu_items_insert on public.online_menu_items
  for insert to authenticated
  with check (app.has_store_scope(tenant_id, null, array['owner', 'manager']::public.tenant_role[]) and created_by = (select auth.uid()));
create policy online_menu_items_update on public.online_menu_items
  for update to authenticated
  using (app.has_store_scope(tenant_id, null, array['owner', 'manager']::public.tenant_role[]))
  with check (app.has_store_scope(tenant_id, null, array['owner', 'manager']::public.tenant_role[]));
create policy online_menu_items_delete on public.online_menu_items
  for delete to authenticated
  using (app.has_store_scope(tenant_id, null, array['owner', 'manager']::public.tenant_role[]));

create policy online_menu_store_items_select on public.online_menu_store_items
  for select to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager', 'viewer']::public.tenant_role[]));
create policy online_menu_store_items_insert on public.online_menu_store_items
  for insert to authenticated
  with check (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]) and created_by = (select auth.uid()));
create policy online_menu_store_items_update on public.online_menu_store_items
  for update to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]))
  with check (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]));
create policy online_menu_store_items_delete on public.online_menu_store_items
  for delete to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]));

create policy ordering_store_settings_select on public.ordering_store_settings
  for select to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager', 'viewer']::public.tenant_role[]));
create policy ordering_store_settings_insert on public.ordering_store_settings
  for insert to authenticated
  with check (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]) and created_by = (select auth.uid()));
create policy ordering_store_settings_update on public.ordering_store_settings
  for update to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]))
  with check (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]));

revoke all on public.online_menu_sections, public.online_menu_items, public.online_menu_store_items, public.ordering_store_settings from anon;
grant select, insert, update, delete on public.online_menu_sections, public.online_menu_items to authenticated;
grant select, delete on public.online_menu_store_items to authenticated;
grant insert (tenant_id, store_id, pos_account_id, item_external_id, offered) on public.online_menu_store_items to authenticated;
grant update (offered) on public.online_menu_store_items to authenticated;
grant select on public.ordering_store_settings to authenticated;
grant insert (store_id, tenant_id, enabled, order_types) on public.ordering_store_settings to authenticated;
grant update (enabled, order_types) on public.ordering_store_settings to authenticated;

revoke all on function app.online_menu_text_valid(text, integer) from public, anon;
revoke all on function app.online_menu_description_valid(text) from public, anon;
revoke all on function app.ordering_types_valid(text[]) from public, anon;
grant execute on function app.online_menu_text_valid(text, integer) to authenticated, service_role;
grant execute on function app.online_menu_description_valid(text) to authenticated, service_role;
grant execute on function app.ordering_types_valid(text[]) to authenticated, service_role;
revoke all on function app.online_menu_restricted_guess(text, text) from public, anon, authenticated, service_role;
revoke all on function app.online_menu_brand_ids_of_stores(uuid[]) from public, anon, authenticated, service_role;
revoke all on function app.online_menu_brand_ids_of_accounts(uuid[]) from public, anon, authenticated, service_role;
revoke all on function app.bump_online_menu_versions(uuid[], timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.online_menu_version(uuid) from public, anon, authenticated, service_role;
revoke all on function app.online_menu_version_by_brand() from public, anon, authenticated, service_role;
revoke all on function app.online_menu_version_by_store() from public, anon, authenticated, service_role;
revoke all on function app.online_menu_version_by_new_accounts() from public, anon, authenticated, service_role;
revoke all on function app.online_menu_version_by_new_stores() from public, anon, authenticated, service_role;
revoke all on function app.online_menu_items_guard() from public, anon, authenticated, service_role;
revoke all on function app.online_menu_store_items_guard() from public, anon, authenticated, service_role;
revoke all on function app.ordering_store_settings_guard() from public, anon, authenticated, service_role;
revoke all on function app.online_item_price(uuid, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function app.online_price_valid(numeric) from public, anon, authenticated, service_role;
revoke all on function app.ordering_state(uuid, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.online_menu_rows(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.online_menu_seed_candidates(uuid) from public, anon, authenticated, service_role;
revoke all on function app.seed_online_menu(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.customer_menu(text, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.customer_menu(text, text) from public, anon, service_role;
revoke all on function public.seed_online_menu(uuid) from public, anon, service_role;
grant execute on function public.customer_menu(text, text) to authenticated;
grant execute on function public.seed_online_menu(uuid) to authenticated;
