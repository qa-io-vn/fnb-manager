-- Delivery, part 1 (ADR-078, online-ordering.md section 8 as built): the areas a store delivers to, delivery as an
-- order type of the store and of the menu, and what the customer menu tells the app about delivery.
--
-- A zone is a named list of areas the owner types (wards, streets, buildings): no map, no coordinates, no location
-- permission. The customer picks the zone and types the address; the database checks the zone, computes the fee
-- (0 from free_from on) and refuses an order below the zone's minimum (migration delivery_orders). Zones are read by
-- every member of the store, written by its owners and managers under row-level security (the pattern of
-- store_ordering_settings), never deleted (a zone an order used stays; it is switched off), and reach a customer only
-- through customer_menu, as the active zones of a store that offers delivery.
--
-- Delivery becomes an order type: store_ordering_settings.order_types and menu_items.order_types may hold it. Every
-- item offered for takeaway is offered for delivery at its size price (a native size has one price for every type), and
-- a new item is offered for the three types; a store delivers only once an owner or manager adds 'delivery' to its
-- order types and keeps an active zone.

-- 1. Delivery as an order type ----------------------------------------------------------------------------------------

alter table public.store_ordering_settings drop constraint store_ordering_settings_order_types_check;
alter table public.store_ordering_settings add constraint store_ordering_settings_order_types_check
  check (app.native_set_valid(order_types, array['table', 'takeaway', 'delivery'], 1));

alter table public.menu_items drop constraint menu_items_order_types_check;
alter table public.menu_items add constraint menu_items_order_types_check
  check (app.native_set_valid(order_types, array['table', 'takeaway', 'delivery'], 1));
alter table public.menu_items alter column order_types set default array['table', 'takeaway', 'delivery']::text[];

comment on column public.store_ordering_settings.order_types is 'the order types customers may place at the store: table, takeaway, delivery (delivery also needs an active delivery zone); delivery is off until an owner or manager adds it';
comment on column public.menu_items.order_types is 'the order types the item is offered for (table, takeaway, delivery) within the store''s; a new item is offered for all three, at its size price';

-- The data: an item offered for takeaway is offered for delivery too, at the same size price. The price log and the
-- version triggers see an ordinary update; nothing else changes.
update public.menu_items i
set order_types = i.order_types || array['delivery']::text[]
where 'takeaway' = any (i.order_types) and not ('delivery' = any (i.order_types));

-- 2. The zones --------------------------------------------------------------------------------------------------------

create function app.delivery_area_names_valid(p_names text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    cardinality(p_names) between 1 and 50
      and array_position(p_names, null) is null
      and not exists (select 1 from unnest(p_names) as n where not app.native_text_valid(n, 60))
      and cardinality(p_names) = (select count(distinct lower(n)) from unnest(p_names) as n),
    false
  );
$$;

comment on function app.delivery_area_names_valid(text[]) is 'the areas of a delivery zone: 1 to 50 names (a ward, a street, a building), each 1 to 60 characters on one line without leading or trailing space, none twice whatever the case';

create table public.delivery_zones (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  store_id uuid not null,
  name text not null check (app.native_text_valid(name, 60)),
  area_names text[] not null check (app.delivery_area_names_valid(area_names)),
  fee numeric(14, 2) not null default 0 check (app.native_price_valid(fee, 0, 1000000)),
  free_from numeric(14, 2) check (free_from is null or app.native_price_valid(free_from, 0, 100000000)),
  min_order numeric(14, 2) not null default 0 check (app.native_price_valid(min_order, 0, 100000000)),
  eta_minutes integer not null default 30 check (eta_minutes between 5 and 240),
  active boolean not null default true,
  sort_order integer not null default 0 check (sort_order between 0 and 100000),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (store_id, id),
  foreign key (tenant_id, store_id) references public.stores (tenant_id, id) on delete cascade
);

create index delivery_zones_store_idx on public.delivery_zones (store_id, sort_order) where active;
create index delivery_zones_tenant_idx on public.delivery_zones (tenant_id);
create unique index delivery_zones_active_name_key on public.delivery_zones (store_id, lower(name)) where active;

comment on table public.delivery_zones is 'a store''s delivery zone (ADR-078): a name, the areas the owner typed (no map, no location), the fee in whole đồng (0 from free_from on, free_from null for never), the minimum order (the subtotal before discounts), the minutes a delivery takes, active and its place in the list; read by every member of the store, written by its owners and managers, never deleted (switched off), shown to customers only through customer_menu (the active zones of a store that offers delivery)';
comment on column public.delivery_zones.fee is 'the delivery fee of the zone in whole đồng, 0 to 1,000,000; 0 is free delivery';
comment on column public.delivery_zones.free_from is 'the subtotal (before discounts) from which delivery to the zone is free; null for never';
comment on column public.delivery_zones.min_order is 'the smallest subtotal (before discounts) the store delivers to the zone; 0 for no minimum';
comment on column public.delivery_zones.eta_minutes is 'how long a delivery to the zone takes once it leaves, 5 to 240 minutes, shown to the customer';

create trigger delivery_zones_set_updated_at before update on public.delivery_zones for each row execute function app.set_updated_at();
create trigger delivery_zones_keep_created_by before update on public.delivery_zones for each row execute function app.keep_created_by();
create trigger delivery_zones_set_updated_by before insert or update on public.delivery_zones for each row execute function app.set_updated_by();
create trigger delivery_zones_keys before update on public.delivery_zones for each row execute function app.menu_keys_fixed();
create trigger delivery_zones_version after insert or update or delete on public.delivery_zones for each row execute function app.menu_version_by_store();

alter table public.delivery_zones enable row level security;

create policy delivery_zones_select on public.delivery_zones
  for select to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager', 'staff', 'viewer']::public.tenant_role[]));
create policy delivery_zones_insert on public.delivery_zones
  for insert to authenticated
  with check (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]) and created_by = (select auth.uid()));
create policy delivery_zones_update on public.delivery_zones
  for update to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]))
  with check (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]));

revoke all on public.delivery_zones from anon, authenticated;
grant select on public.delivery_zones to authenticated;
grant insert (tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes, active, sort_order) on public.delivery_zones to authenticated;
grant update (name, area_names, fee, free_from, min_order, eta_minutes, active, sort_order) on public.delivery_zones to authenticated;

-- 3. What a customer reads about delivery ---------------------------------------------------------------------------

create function app.delivery_zone_json(p_zone public.delivery_zones)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_zone.id,
    'name', p_zone.name,
    'area_names', to_jsonb(p_zone.area_names),
    'fee', p_zone.fee::bigint,
    'free_from', p_zone.free_from::bigint,
    'min_order', p_zone.min_order::bigint,
    'eta_minutes', p_zone.eta_minutes
  );
$$;

comment on function app.delivery_zone_json(public.delivery_zones) is 'a delivery zone as the customer app reads it: id, name, areas, fee, free_from, min_order and eta_minutes, in whole đồng and minutes';

create function app.delivery_offered(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.store_ordering_settings s
    where s.store_id = p_store_id and s.till_mode = 'native' and s.ordering_enabled and 'delivery' = any (s.order_types)
  ) and exists (select 1 from public.delivery_zones z where z.store_id = p_store_id and z.active);
$$;

comment on function app.delivery_offered(uuid) is 'whether a store offers delivery at all: a native store taking orders, delivery among its order types and at least one active zone (whether it takes one now is app.ordering_state for delivery)';

create function app.customer_delivery_json(p_store_id uuid, p_at timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'offered', app.delivery_offered(p_store_id),
    'ordering', app.ordering_state(p_store_id, 'delivery', p_at),
    'zones', case when app.delivery_offered(p_store_id) then coalesce((
      select jsonb_agg(app.delivery_zone_json(z) order by z.sort_order, z.name, z.id)
      from public.delivery_zones z
      where z.store_id = p_store_id and z.active
    ), '[]'::jsonb) else '[]'::jsonb end
  );
$$;

comment on function app.customer_delivery_json(uuid, timestamptz) is 'delivery as the customer menu answers it: offered (app.delivery_offered), the ordering state for delivery now (open, last orders, staff present: the rules of every order type; no booking for later), and the active zones in the owner''s order when offered, else none';

create or replace function app.menu_rows(p_store_id uuid, p_brand_id uuid, p_at timestamptz)
returns table (
  item_id uuid,
  category_id uuid,
  category_name text,
  category_sort integer,
  item_name text,
  description text,
  photo_path text,
  labels text[],
  item_sort integer,
  order_types text[],
  counts_for_stamps boolean,
  size_id uuid,
  size_label text,
  size_sort integer,
  is_default boolean,
  price numeric,
  shown boolean,
  available boolean,
  sold_out_until timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    i.id, c.id, c.name, c.sort_order, i.name, i.description, i.photo_path, i.labels, i.sort_order,
    array(
      select t from unnest(i.order_types) as t
      where t = any (coalesce((select o.order_types from public.store_ordering_settings o where o.store_id = p_store_id), array['table']::text[]))
      order by array_position(array['table', 'takeaway', 'delivery'], t)
    ),
    i.counts_for_stamps,
    z.id, z.label, z.sort_order, z.is_default, z.price,
    i.visible and c.visible and not i.restricted and z.active,
    i.visible and c.visible and not i.restricted and z.active
      and coalesce(si.offered, true)
      and not coalesce(si.sold_out_until > p_at, false),
    case when si.sold_out_until > p_at then si.sold_out_until end
  from public.menu_items i
  join public.menu_categories c on c.id = i.category_id and c.brand_id = i.brand_id
  join public.menu_item_sizes z on z.item_id = i.id and z.brand_id = i.brand_id
  join public.brands b on b.id = i.brand_id
  left join public.menu_store_items si on si.store_id = p_store_id and si.item_id = i.id
  where i.brand_id = p_brand_id
    and p_store_id = any (b.store_ids);
$$;

comment on function app.menu_rows(uuid, uuid, timestamptz) is 'one row per size of every item of a brand at one of its stores: shown when the item is on sale in a visible category, not restricted and the size active; available when it is shown, offered at the store and not sold out at the instant; with the item''s order types within the store''s (table, takeaway, delivery, in that order). customer_menu, the cart check and customer_place_order read the same rows; a size has one price for every order type';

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
  from app.customer_app_stores((v_ctx.login).zalo_app_id) s where s.store_id = v_ctx.store_id;
  v_native := exists (select 1 from public.store_ordering_settings o where o.store_id = v_ctx.store_id and o.till_mode = 'native');
  select coalesce(array_agg(distinct r.item_id), '{}'::uuid[]) into v_items
  from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
  where v_native and r.available and (p_order_type is null or p_order_type = any (r.order_types)) and cardinality(r.order_types) > 0;
  return jsonb_build_object(
    'store', jsonb_build_object('code', v_store.code, 'name', v_store.name, 'address', nullif(btrim(v_store.address), ''), 'opening_hours', v_store.opening_hours),
    'order_type', p_order_type,
    'ordering', app.ordering_state(v_ctx.store_id, p_order_type, p_at),
    'delivery', app.customer_delivery_json(v_ctx.store_id, p_at),
    'menu_version', app.menu_version(v_ctx.brand_id),
    'currency', 'VND',
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.category_id, 'name', c.category_name, 'items', c.items) order by c.category_sort, c.category_name, c.category_id)
      from (
        select it.category_id, it.category_name, it.category_sort,
          jsonb_agg(
            jsonb_build_object(
              'id', it.item_id, 'name', it.item_name, 'description', it.description, 'photo_path', it.photo_path,
              'labels', to_jsonb(it.labels), 'order_types', to_jsonb(it.order_types), 'counts_for_stamps', it.counts_for_stamps,
              'sizes', it.sizes,
              'option_group_ids', coalesce((
                select jsonb_agg(l.group_id order by l.sort_order, l.group_id) from public.menu_item_option_groups l where l.item_id = it.item_id
              ), '[]'::jsonb)
            )
            order by it.item_sort, it.item_name, it.item_id
          ) as items
        from (
          select r.item_id, r.category_id, r.category_name, r.category_sort, r.item_name, r.description, r.photo_path, r.labels, r.item_sort,
            r.order_types, r.counts_for_stamps,
            jsonb_agg(jsonb_build_object('id', r.size_id, 'label', r.size_label, 'price', r.price::bigint, 'is_default', r.is_default)
              order by r.size_sort, r.price, r.size_id) as sizes
          from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
          where r.item_id = any (v_items) and r.available
          group by r.item_id, r.category_id, r.category_name, r.category_sort, r.item_name, r.description, r.photo_path, r.labels, r.item_sort,
            r.order_types, r.counts_for_stamps
        ) it
        group by it.category_id, it.category_name, it.category_sort
      ) c
    ), '[]'::jsonb),
    'option_groups', app.menu_option_groups_json(v_ctx.brand_id, v_items),
    'unavailable_items', coalesce((
      select jsonb_agg(distinct r.item_id) from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
      where v_native and r.shown and not (r.item_id = any (v_items))
    ), '[]'::jsonb)
  );
end;
$$;

comment on function app.customer_menu(text, text, timestamptz) is 'the menu of a native store of the customer session''s brand (native-till.md 3.4): the store, its ordering state for the type (table, takeaway or delivery; any when null), delivery (app.customer_delivery_json: offered, its ordering state now and the active zones with their fees, free_from, minimums and minutes), the menu version, the visible categories with their available items (sizes with prices, the item''s order types, labels, photo, option group ids), the option groups, and unavailable_items (items on sale but sold out, not offered at the store or not offered for the type, left out so a basket can warn); an ipos store answers no items. 22023 for a malformed type or a store not of the brand; 42501 without a customer session';

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in ('delivery_zone_json', 'delivery_offered', 'customer_delivery_json', 'menu_rows', 'customer_menu')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;
