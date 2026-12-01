-- The bilingual menu (ADR-080, docs/deep-dives/online-ordering.md section 8b): an English field beside every
-- customer-facing menu text (item name and description, group name, subtitle and tagline, size label, option group and
-- option names), the group's subtitle and tagline, "Hiện trên ứng dụng" (in_app) on items and groups, "Xóa món"
-- (archived_at) on items, the third mark must_try, a version on the rows the editor saves, the item and size names on
-- the price log, and the English names on order lines. The customer menu answers the English fields and leaves out
-- hidden and archived items; the counter's order taking leaves out archived items; placement refuses an archived item,
-- an item hidden from the app (for a customer) and a size or option that no longer exists, naming them; order lines
-- snapshot the English names beside the Vietnamese ones. No existing value is converted.

-- 1. Text rules -------------------------------------------------------------------------------------------------------

create function app.menu_text_valid(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(app.native_text_valid(p_text, p_max) and p_text !~ '[‎‏‪-‮⁦-⁩]', false);
$$;

comment on function app.menu_text_valid(text, integer) is 'a menu text the editor writes (ADR-080): 1 to p_max characters, no leading or trailing space, no control character (so one line) and no bidirectional control (U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069); markup is kept as text';

create function app.menu_description_valid(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text is null or (app.native_description_valid(p_text) and app.menu_text_valid(p_text, 200));
$$;

comment on function app.menu_description_valid(text) is 'a menu description in either language: null, or app.native_description_valid (1 to 200 characters on one line, no link, no phone number) without a bidirectional control';

-- 2. Columns ----------------------------------------------------------------------------------------------------------

alter table public.menu_items
  add column name_en text constraint menu_items_name_en_check check (name_en is null or app.menu_text_valid(name_en, 60)),
  add column description_en text constraint menu_items_description_en_check check (app.menu_description_valid(description_en)),
  add column in_app boolean not null default true,
  add column archived_at timestamptz,
  add column archived_by uuid references auth.users (id) on delete set null,
  add column version integer not null default 1 constraint menu_items_version_check check (version >= 1);

alter table public.menu_items drop constraint menu_items_labels_check;
alter table public.menu_items add constraint menu_items_labels_check check (app.native_set_valid(labels, array['best_seller', 'must_try', 'new'], 0));

comment on column public.menu_items.name_en is 'the item''s English name (ADR-080); null shows the Vietnamese name to a customer reading English';
comment on column public.menu_items.description_en is 'the item''s English description; null shows the Vietnamese one';
comment on column public.menu_items.in_app is '"Hiện trên ứng dụng": false hides the item from the customer app only (the counter still sells it); visible ("Đang bán") hides it everywhere';
comment on column public.menu_items.archived_at is '"Xóa món": when the item was archived; an archived item is gone from the counter, the customer app and the editor''s list, can no longer be ordered or priced, and keeps its names on old orders, reports and the price log; never deleted';
comment on column public.menu_items.labels is 'the item''s marks: best_seller (★), must_try (✦) and new (MỚI); the apps name them through catalogue keys a brand''s copy pack may override; the editor sets at most one';
comment on column public.menu_items.version is 'moves by one at every save or archive through the editor functions; a save names the version it read (ADR-080)';

alter table public.menu_categories
  add column name_en text constraint menu_categories_name_en_check check (name_en is null or app.menu_text_valid(name_en, 40)),
  add column subtitle_vi text constraint menu_categories_subtitle_vi_check check (subtitle_vi is null or app.menu_text_valid(subtitle_vi, 60)),
  add column subtitle_en text constraint menu_categories_subtitle_en_check check (subtitle_en is null or app.menu_text_valid(subtitle_en, 60)),
  add column tagline_vi text constraint menu_categories_tagline_vi_check check (tagline_vi is null or app.menu_text_valid(tagline_vi, 120)),
  add column tagline_en text constraint menu_categories_tagline_en_check check (tagline_en is null or app.menu_text_valid(tagline_en, 120)),
  add column in_app boolean not null default true,
  add column version integer not null default 1 constraint menu_categories_version_check check (version >= 1);

comment on column public.menu_categories.name_en is 'the group''s English name; null shows the Vietnamese one';
comment on column public.menu_categories.subtitle_vi is '"Dòng phụ": the line in small capitals under the group''s name (Vietnamese), optional';
comment on column public.menu_categories.subtitle_en is 'the subtitle in English, optional';
comment on column public.menu_categories.tagline_vi is '"Câu chào": the line at the end of the group, as on the printed menu (Vietnamese), optional';
comment on column public.menu_categories.tagline_en is 'the tagline in English, optional';
comment on column public.menu_categories.in_app is '"Hiện trên ứng dụng" of a group: false hides the whole group from the customer app only; visible hides it everywhere';
comment on column public.menu_categories.version is 'moves by one at every save through manager_save_menu_group';

alter table public.menu_item_sizes
  add column label_en text constraint menu_item_sizes_label_en_check check (label_en is null or app.menu_text_valid(label_en, 20));

comment on column public.menu_item_sizes.label_en is 'the size''s English label ("Hot" for "Nóng"; M and L stay); null shows the Vietnamese label';

alter table public.menu_option_groups
  add column name_en text constraint menu_option_groups_name_en_check check (name_en is null or app.menu_text_valid(name_en, 40)),
  add column version integer not null default 1 constraint menu_option_groups_version_check check (version >= 1);

comment on column public.menu_option_groups.name_en is 'the option (topping) group''s English name; null shows the Vietnamese one';
comment on column public.menu_option_groups.max_select is 'how many options of the group a customer picks at most: for toppings "Mỗi ly chọn tối đa", set by the manager (1 to 20)';
comment on column public.menu_option_groups.version is 'moves by one at every save through manager_save_toppings and when a save of an item adds or removes the item''s link to the group';

alter table public.menu_options
  add column name_en text constraint menu_options_name_en_check check (name_en is null or app.menu_text_valid(name_en, 40));

comment on column public.menu_options.name_en is 'the option''s (topping''s) English name; null shows the Vietnamese one';

alter table public.menu_price_changes
  add column item_name text,
  add column size_label text,
  add column change_kind text constraint menu_price_changes_change_kind_check check (change_kind in ('new_item', 'new_size', 'new_option', 'price'));

comment on column public.menu_price_changes.item_name is 'the item''s Vietnamese name when the size''s price was set or changed (null for an option, and for rows before ADR-080: subject_name then)';
comment on column public.menu_price_changes.size_label is 'the size''s Vietnamese label at the time (null for a single size, an option, and rows before ADR-080)';
comment on column public.menu_price_changes.change_kind is 'what the row records (ADR-080): price (a price or amount changed), new_item (the first prices of an item the editor created in that save), new_size (a size added to an existing item), new_option (a topping added); null for a size price set outside an editor save (the import, rows before ADR-080), which the editor''s read derives';

alter table public.order_lines
  add column item_name_en text,
  add column size_label_en text;

comment on column public.order_lines.item_name_en is 'the item''s English name when the order was placed (ADR-080), for the customer''s own order view; null when it had none (the customer then reads item_name); staff always read item_name';
comment on column public.order_lines.size_label_en is 'the size''s English label when the order was placed; null when it had none';
comment on column public.order_lines.options is 'the options chosen with the names and amounts they were sold at: [{group_id, group, group_en, option_id, name, name_en, price}] (group_en and name_en since ADR-080, null when the menu had none)';

-- 3. The price log names the item and the size apart ----------------------------------------------------------------------

create or replace function app.log_menu_price()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item text;
  v_name text;
  v_kind text;
begin
  if tg_table_name = 'menu_item_sizes' then
    if tg_op = 'UPDATE' and new.price = old.price then
      return null;
    end if;
    -- an editor save says whether it creates the item (app.manager_save_menu_item sets new:<item> or edit:<item> for
    -- its own writes only); a size price set outside an editor save (the import) leaves the kind to the editor's read
    v_kind := case
      when tg_op = 'UPDATE' then 'price'
      when coalesce(current_setting('fnb.menu_new_item', true), '') = '' then null
      when current_setting('fnb.menu_new_item', true) = 'new:' || new.item_id::text then 'new_item'
      else 'new_size'
    end;
    select i.name into v_item from public.menu_items i where i.id = new.item_id;
    insert into public.menu_price_changes (tenant_id, brand_id, item_id, size_id, subject_name, item_name, size_label, change_kind, old_price, new_price, changed_by)
    values (new.tenant_id, new.brand_id, new.item_id, new.id, coalesce(v_item || coalesce(' (' || new.label || ')', ''), '?'), v_item, new.label, v_kind,
      case when tg_op = 'UPDATE' then old.price end, new.price, (select auth.uid()));
  else
    if tg_op = 'UPDATE' and new.price_delta = old.price_delta then
      return null;
    end if;
    select g.name || ': ' || new.name into v_name from public.menu_option_groups g where g.id = new.group_id;
    insert into public.menu_price_changes (tenant_id, brand_id, option_id, subject_name, change_kind, old_price, new_price, changed_by)
    values (new.tenant_id, new.brand_id, new.id, coalesce(v_name, new.name), case when tg_op = 'UPDATE' then 'price' else 'new_option' end,
      case when tg_op = 'UPDATE' then old.price_delta end, new.price_delta, (select auth.uid()));
  end if;
  return null;
end;
$$;

comment on function app.log_menu_price() is 'trigger after a size price or an option amount is inserted or changed: writes the price log row with the old and new amount, who (auth.uid()) and when, for a size the item''s name and the size''s label apart, and the kind of change (ADR-080); an update that keeps the price writes nothing';

-- 4. The menu rows: archived and in_app, and the English fields -------------------------------------------------------

drop function app.menu_rows(uuid, uuid, timestamptz);

create function app.menu_rows(p_store_id uuid, p_brand_id uuid, p_at timestamptz)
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
  sold_out_until timestamptz,
  archived boolean,
  in_app boolean,
  item_name_en text,
  description_en text,
  category_name_en text,
  category_subtitle_vi text,
  category_subtitle_en text,
  category_tagline_vi text,
  category_tagline_en text,
  size_label_en text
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
    i.visible and c.visible and not i.restricted and z.active and i.archived_at is null,
    i.visible and c.visible and not i.restricted and z.active and i.archived_at is null
      and coalesce(si.offered, true)
      and not coalesce(si.sold_out_until > p_at, false),
    case when si.sold_out_until > p_at then si.sold_out_until end,
    i.archived_at is not null,
    i.in_app and c.in_app,
    i.name_en, i.description_en, c.name_en, c.subtitle_vi, c.subtitle_en, c.tagline_vi, c.tagline_en, z.label_en
  from public.menu_items i
  join public.menu_categories c on c.id = i.category_id and c.brand_id = i.brand_id
  join public.menu_item_sizes z on z.item_id = i.id and z.brand_id = i.brand_id
  join public.brands b on b.id = i.brand_id
  left join public.menu_store_items si on si.store_id = p_store_id and si.item_id = i.id
  where i.brand_id = p_brand_id
    and p_store_id = any (b.store_ids);
$$;

comment on function app.menu_rows(uuid, uuid, timestamptz) is 'one row per size of every item of a brand at one of its stores: shown when the item is on sale in a visible category, not restricted, not archived and the size active; available when it is shown, offered at the store and not sold out at the instant; archived (Xóa món); in_app when neither the item nor its group is hidden from the customer app; with the item''s order types within the store''s and the English fields (ADR-080). customer_menu, counter_menu, the cart check and placement read the same rows';

-- 5. The option groups with their English names ----------------------------------------------------------------------

create or replace function app.menu_option_groups_json(p_brand_id uuid, p_item_ids uuid[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', g.id,
      'name', g.name,
      'name_en', g.name_en,
      'min_select', g.min_select,
      'max_select', g.max_select,
      'options', coalesce((
        select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'name_en', o.name_en, 'price_delta', o.price_delta::bigint, 'is_default', o.is_default)
          order by o.sort_order, o.name, o.id)
        from public.menu_options o
        where o.group_id = g.id and o.active
      ), '[]'::jsonb)
    )
    order by g.sort_order, g.name, g.id
  ), '[]'::jsonb)
  from public.menu_option_groups g
  where g.brand_id = p_brand_id
    and exists (select 1 from public.menu_item_option_groups l where l.group_id = g.id and l.item_id = any (p_item_ids));
$$;

comment on function app.menu_option_groups_json(uuid, uuid[]) is 'the option groups linked to any of the items, with their active options and amounts and the English names (name_en, null when none), as the menus answer them';

-- 6. The customer menu and its poll -------------------------------------------------------------------------------------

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
  v_native := app.store_runs_orders(v_ctx.store_id);
  select coalesce(array_agg(distinct r.item_id), '{}'::uuid[]) into v_items
  from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
  where v_native and r.available and r.in_app and (p_order_type is null or p_order_type = any (r.order_types)) and cardinality(r.order_types) > 0;
  return jsonb_build_object(
    'store', jsonb_build_object('code', v_store.code, 'name', v_store.name, 'address', nullif(btrim(v_store.address), ''), 'opening_hours', v_store.opening_hours),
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

comment on function app.customer_menu(text, text, timestamptz) is 'the menu of a store of the customer session''s brand that runs orders (native-till.md 3.4, ADR-080): the store, its ordering state for the type (any when null), delivery, the menu version, the categories (name and name_en, subtitle_vi and subtitle_en, tagline_vi and tagline_en) with their available items shown in the app (name, name_en, description, description_en, sizes with label, label_en and price, labels best_seller, must_try and new, photo, option group ids), the option groups with name_en on groups and options, and unavailable_items (items shown in the app but sold out, not offered at the store or not offered for the type, left out so a basket can warn); an English field is null when the menu has none (the app shows the Vietnamese one field by field); archived items and items or groups hidden from the app never appear; a store that runs no orders answers no items. 22023 for a malformed type or a store not of the brand; 42501 without a customer session';

create or replace function app.customer_menu_version(p_store_code text, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_ctx record;
begin
  select c.* into v_ctx from app.customer_menu_store(p_store_code) c;
  return jsonb_build_object(
    'menu_version', app.menu_version(v_ctx.brand_id),
    'ordering', app.ordering_state(v_ctx.store_id, null, p_at),
    'unavailable_items', coalesce((
      select jsonb_agg(distinct r.item_id) from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
      where r.shown and r.in_app and not r.available
        and app.store_runs_orders(v_ctx.store_id)
    ), '[]'::jsonb)
  );
end;
$$;

comment on function app.customer_menu_version(text, timestamptz) is 'the cheap poll of the customer app (every 3 seconds while the menu or the basket is open): the menu version (every editor save moves it), the ordering state and the items shown in the app that are sold out or not offered at the store, so an item switched off at the counter disappears within 5 seconds; an item archived or hidden from the app leaves the menu at the next read the version change triggers';

-- 7. Pricing: for the app or the counter, the removed items and options named, the English names carried --------------

drop function app.order_price_lines(uuid, uuid, text, jsonb, timestamptz);

create function app.order_price_lines(p_store_id uuid, p_brand_id uuid, p_order_type text, p_lines jsonb, p_at timestamptz, p_for text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_line jsonb;
  v_no integer := 0;
  v_row record;
  v_unavailable uuid[] := '{}'::uuid[];
  v_removed uuid[] := '{}'::uuid[];
  v_bad_lines integer[] := '{}'::integer[];
  v_removed_options uuid[] := '{}'::uuid[];
  v_out jsonb := '[]'::jsonb;
  v_subtotal numeric := 0;
  v_options jsonb;
  v_options_amount numeric;
  v_qty integer;
begin
  if p_for is null or p_for not in ('app', 'counter') then
    raise exception 'order lines are priced for the app or the counter' using errcode = '22023';
  end if;
  for v_line in select l.line from jsonb_array_elements(p_lines) with ordinality as l (line, n) order by l.n loop
    v_no := v_no + 1;
    select r.* into v_row
    from app.menu_rows(p_store_id, p_brand_id, p_at) r
    where r.size_id = (v_line ->> 'size')::uuid;
    -- gone: the size no longer exists (or is not this brand's), the item is archived, or it is hidden from the app
    if v_row.size_id is null or v_row.archived or (p_for = 'app' and not v_row.in_app) then
      v_removed := v_removed || coalesce(v_row.item_id, (v_line ->> 'size')::uuid);
      v_unavailable := v_unavailable || coalesce(v_row.item_id, (v_line ->> 'size')::uuid);
      continue;
    end if;
    if not v_row.available or not (p_order_type = any (v_row.order_types)) then
      v_unavailable := v_unavailable || v_row.item_id;
      continue;
    end if;
    with chosen as (
      select o.id as option_id, o.name, o.name_en, o.price_delta, o.sort_order, g.id as group_id, g.name as group_name, g.name_en as group_name_en,
        g.sort_order as group_sort
      from jsonb_array_elements_text(coalesce(nullif(v_line -> 'options', 'null'::jsonb), '[]'::jsonb)) as x (id)
      left join public.menu_options o on o.id = x.id::uuid and o.active and o.brand_id = p_brand_id
      left join public.menu_option_groups g on g.id = o.group_id
      left join public.menu_item_option_groups l on l.group_id = g.id and l.item_id = v_row.item_id
      where true
    )
    select
      case
        when exists (select 1 from chosen c where c.option_id is null)
          or exists (
            select 1 from jsonb_array_elements_text(coalesce(nullif(v_line -> 'options', 'null'::jsonb), '[]'::jsonb)) as x (id)
            where not exists (
              select 1 from public.menu_options o
              join public.menu_item_option_groups l on l.group_id = o.group_id and l.item_id = v_row.item_id
              where o.id = x.id::uuid and o.active
            )
          )
          or exists (
            select 1 from public.menu_item_option_groups l
            join public.menu_option_groups g on g.id = l.group_id
            where l.item_id = v_row.item_id
              and (select count(*) from chosen c where c.group_id = g.id) not between g.min_select and g.max_select
          )
        then null
        else coalesce((
          select jsonb_agg(jsonb_build_object('group_id', c.group_id, 'group', c.group_name, 'group_en', c.group_name_en, 'option_id', c.option_id,
              'name', c.name, 'name_en', c.name_en, 'price', c.price_delta::bigint)
            order by c.group_sort, c.group_name, c.sort_order, c.name, c.option_id)
          from chosen c
        ), '[]'::jsonb)
      end,
      coalesce((select sum(c.price_delta) from chosen c), 0)
    into v_options, v_options_amount;
    if v_options is null then
      v_bad_lines := v_bad_lines || v_no;
      v_removed_options := v_removed_options || array(
        select x.id::uuid
        from jsonb_array_elements_text(coalesce(nullif(v_line -> 'options', 'null'::jsonb), '[]'::jsonb)) as x (id)
        where not exists (select 1 from public.menu_options o where o.id = x.id::uuid and o.brand_id = p_brand_id)
      );
      continue;
    end if;
    v_qty := (v_line ->> 'qty')::integer;
    v_subtotal := v_subtotal + v_qty * (v_row.price + v_options_amount);
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'line_no', v_no,
      'item_id', v_row.item_id,
      'size_id', v_row.size_id,
      'item_name', v_row.item_name,
      'item_name_en', v_row.item_name_en,
      'size_label', v_row.size_label,
      'size_label_en', v_row.size_label_en,
      'quantity', v_qty,
      'unit_price', v_row.price::bigint,
      'options', v_options,
      'options_amount', v_options_amount::bigint,
      'line_total', (v_qty * (v_row.price + v_options_amount))::bigint,
      'counts_for_stamps', v_row.counts_for_stamps,
      'note', app.order_note(v_line -> 'note')
    ));
  end loop;
  if cardinality(v_unavailable) > 0 then
    return jsonb_build_object('ok', false, 'refusal', 'item_unavailable', 'unavailable_items', to_jsonb(v_unavailable),
      'removed_items', to_jsonb(array(select distinct x from unnest(v_removed) as x order by x)));
  end if;
  if cardinality(v_bad_lines) > 0 then
    return jsonb_build_object('ok', false, 'refusal', 'option_invalid', 'lines', to_jsonb(v_bad_lines),
      'removed_options', to_jsonb(array(select distinct x from unnest(v_removed_options) as x order by x)));
  end if;
  return jsonb_build_object('ok', true, 'lines', v_out, 'subtotal', v_subtotal::bigint);
end;
$$;

comment on function app.order_price_lines(uuid, uuid, text, jsonb, timestamptz, text) is 'prices the lines of an order from the menu as it is at the store now (app.menu_rows), for the customer app (p_for app) or the counter (counter): each size available and offered for the type, each option active in a group the item offers, every group''s count within its limits; answers the priced lines (the size price, the options with their amounts, the line total, the Vietnamese names and the English ones: item_name_en, size_label_en, and group_en and name_en on each option) and the subtotal, or item_unavailable with the items and removed_items (an archived item, a size that no longer exists, or for the app an item or group hidden from it: the app words them as gone from the menu, not sold out), or option_invalid with the line numbers and removed_options (options that no longer exist). The only place an order is priced; no price is ever taken from a client; 22023 for another p_for';

-- 8. Placement, the cart check and the counter's order price for their channel and snapshot the English names; the
--    favourites leave out archived and hidden items (redefinitions of the functions as they stand, changed only there)

-- customer_place_order: as before, with the changes this migration names

CREATE OR REPLACE FUNCTION app.customer_place_order(p_request jsonb, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
begin
  perform app.order_request_shape(p_request, false);
  v_login := app.customer_session();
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
  v_locked := app.code_attempt_gate('customer_place_order', v_store.tenant_id, v_store.id, v_login.user_id, p_at);
  if v_locked is not null then
    return app.order_refused('rate_limited', jsonb_build_object('retry_at', v_locked));
  end if;
  perform app.code_attempt_record('customer_place_order', v_store.tenant_id, v_store.id, v_login.user_id, p_at);
  if (select count(*) from public.orders o
      where o.customer_login_id = v_login.id and o.status = any (app.order_open_statuses())
        and not (o.status = 'awaiting_payment' and o.payment_due_at <= p_at)) >= 3 then
    return app.order_refused('too_many_open_orders');
  end if;

  if v_type = 'table' then
    if jsonb_typeof(p_request -> 'table_token') is distinct from 'string' then
      return app.order_refused('table_unknown');
    end if;
    v_table := app.table_from_token(v_store.tenant_id, v_store.id, p_request ->> 'table_token', v_login.user_id, p_at);
    if v_table ->> 'state' <> 'ok' then
      return app.order_refused(v_table ->> 'refusal', case when v_table ? 'retry_at' then jsonb_build_object('retry_at', v_table -> 'retry_at') else '{}'::jsonb end);
    end if;
    if jsonb_typeof(p_request -> 'pickup_at') = 'string' then
      return app.order_refused('pickup_time_invalid');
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
  insert into public.orders (tenant_id, brand_id, store_id, source, customer_login_id, order_type, table_id, table_label, pickup_at, business_date,
    order_no, status, payment_status, payment_method, subtotal, delivery_fee, discount_amount, total, note, request_id, request_hash, menu_version,
    placed_at, payment_due_at, accepted_at, paid_at, voucher_id, discount_name, delivery_zone_id, delivery_zone_name, delivery_eta_minutes)
  values (v_store.tenant_id, v_ctx.brand_id, v_store.id, 'app', v_login.id, v_type, (v_table ->> 'table_id')::uuid, v_table ->> 'label', v_pickup,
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
$function$
;

-- customer_check_cart: as before, with the changes this migration names

CREATE OR REPLACE FUNCTION app.customer_check_cart(p_request jsonb, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ctx record;
  v_store public.stores;
  v_priced jsonb;
  v_login app.customer_logins;
  v_discount numeric := 0;
  v_reward text;
  v_voucher public.offer_vouchers;
  v_terms jsonb;
  v_voucher_state text;
  v_offer jsonb;
  v_reward_name text;
  v_type text := p_request ->> 'type';
  v_zone public.delivery_zones;
  v_fee numeric := 0;
  v_delivery jsonb;
begin
  perform app.order_request_shape(p_request || jsonb_build_object('request_id', '00000000-0000-0000-0000-000000000000', 'payment', coalesce(p_request ->> 'payment', 'counter'), 'expected_total', coalesce(p_request -> 'expected_total', '0'::jsonb))
    || case when v_type = 'delivery' and jsonb_typeof(p_request -> 'delivery') is distinct from 'object' then jsonb_build_object('delivery', '{}'::jsonb) else '{}'::jsonb end, false);
  select c.* into v_ctx from app.customer_menu_store(p_request ->> 'store') c;
  select s.* into v_store from public.stores s where s.id = v_ctx.store_id;
  v_priced := app.order_price_lines(v_store.id, v_ctx.brand_id, v_type, p_request -> 'lines', p_at, 'app');
  if (v_priced ->> 'ok')::boolean and (
       (jsonb_typeof(p_request -> 'use_reward') = 'boolean' and (p_request ->> 'use_reward')::boolean)
       or jsonb_typeof(p_request -> 'voucher') = 'string') then
    begin
      v_login := app.customer_session();
    exception when insufficient_privilege then
      v_login := null;
    end;
  end if;
  if (v_priced ->> 'ok')::boolean and jsonb_typeof(p_request -> 'use_reward') = 'boolean' and (p_request ->> 'use_reward')::boolean then
    if not exists (select 1 from public.stamp_rewards r join public.stamp_cards c on c.id = r.card_id
                   where c.brand_id = v_ctx.brand_id and c.customer_login_id = v_login.id and r.status = 'available') then
      v_reward := 'no_reward';
    else
      select min((l ->> 'unit_price')::numeric) into v_discount
      from jsonb_array_elements(v_priced -> 'lines') as x (l)
      where (l ->> 'counts_for_stamps')::boolean;
      v_reward := case when v_discount is null then 'reward_not_applicable' else 'applied' end;
      v_discount := coalesce(v_discount, 0);
      if v_reward = 'applied' then
        select s.reward_name into v_reward_name from app.stamp_settings(v_ctx.brand_id) s;
        v_offer := jsonb_build_object('kind', 'reward', 'voucher_id', null, 'name', v_reward_name, 'amount', v_discount::bigint, 'line_no', null);
      end if;
    end if;
  end if;
  if (v_priced ->> 'ok')::boolean and jsonb_typeof(p_request -> 'voucher') = 'string' then
    select v.* into v_voucher from public.offer_vouchers v where v.id = (p_request ->> 'voucher')::uuid and v.customer_login_id = v_login.id;
    v_terms := app.order_voucher_terms(v_voucher, v_login.id, v_ctx.brand_id, v_store, v_priced, p_at);
    if (v_terms ->> 'ok')::boolean then
      v_discount := (v_terms ->> 'discount')::numeric;
      v_voucher_state := 'applied';
      v_offer := jsonb_build_object('kind', 'voucher', 'voucher_id', v_voucher.id, 'name', v_terms ->> 'name', 'amount', v_discount::bigint,
        'line_no', v_terms -> 'line_no', 'reward_kind', v_terms ->> 'reward_kind');
    else
      v_voucher_state := v_terms ->> 'refusal';
    end if;
  end if;
  if v_type = 'delivery' then
    if jsonb_typeof(p_request -> 'delivery' -> 'zone') = 'string' then
      select z.* into v_zone from public.delivery_zones z
      where z.id = (p_request -> 'delivery' ->> 'zone')::uuid and z.store_id = v_store.id and z.active;
    end if;
    if v_zone.id is not null and (v_priced ->> 'ok')::boolean then
      v_fee := app.delivery_fee_for(v_zone, (v_priced ->> 'subtotal')::numeric);
    end if;
    v_delivery := jsonb_build_object(
      'state', case
        when jsonb_typeof(p_request -> 'delivery' -> 'zone') is distinct from 'string' then 'no_zone'
        when v_zone.id is null then 'zone_not_served'
        when (v_priced ->> 'ok')::boolean and (v_priced ->> 'subtotal')::numeric < v_zone.min_order then 'below_minimum'
        else 'ok'
      end,
      'zone', case when v_zone.id is not null then app.delivery_zone_json(v_zone) end,
      'fee', v_fee::bigint,
      'min_order', v_zone.min_order::bigint,
      'offered', app.delivery_offered(v_store.id)
    );
  end if;
  return jsonb_build_object(
    'state', case when (v_priced ->> 'ok')::boolean then 'ok' else 'refused' end,
    'refusal', v_priced ->> 'refusal',
    'unavailable_items', coalesce(v_priced -> 'unavailable_items', '[]'::jsonb),
    'removed_items', coalesce(v_priced -> 'removed_items', '[]'::jsonb),
    'removed_options', coalesce(v_priced -> 'removed_options', '[]'::jsonb),
    'bad_lines', case when v_priced ->> 'refusal' = 'option_invalid' then v_priced -> 'lines' else '[]'::jsonb end,
    'lines', case when (v_priced ->> 'ok')::boolean then v_priced -> 'lines' else '[]'::jsonb end,
    'subtotal', (v_priced ->> 'subtotal')::bigint,
    'discount_amount', v_discount::bigint,
    'delivery_fee', v_fee::bigint,
    'total', ((v_priced ->> 'subtotal')::numeric - v_discount + v_fee)::bigint,
    'reward', v_reward,
    'voucher', v_voucher_state,
    'voucher_detail', case when v_voucher_state is not null and v_voucher_state <> 'applied' then v_terms - 'ok' - 'refusal' end,
    'offer', v_offer,
    'delivery', v_delivery,
    'menu_version', app.menu_version(v_ctx.brand_id),
    'ordering', app.ordering_state(v_store.id, v_type, p_at)
  );
end;
$function$
;

-- counter_create_order: as before, with the changes this migration names

CREATE OR REPLACE FUNCTION app.counter_create_order(p_store_id uuid, p_request jsonb, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_uid uuid := (select auth.uid());
  v_request_id uuid;
  v_hash text;
  v_existing public.orders;
  v_type text := p_request ->> 'type';
  v_table public.store_tables;
  v_brand uuid;
  v_priced jsonb;
  v_total numeric;
  v_order public.orders;
begin
  perform app.order_request_shape(p_request, true);
  if not exists (select 1 from public.store_ordering_settings o where o.store_id = v_store.id and o.till_mode = 'native') then
    return app.order_refused('not_native');
  end if;
  v_request_id := (p_request ->> 'request_id')::uuid;
  v_hash := app.sha256_hex(p_request::text);
  perform pg_advisory_xact_lock(hashtextextended('fnb-order-request:' || v_uid::text || ':' || v_request_id::text, 0));
  select o.* into v_existing from public.orders o where o.created_by = v_uid and o.request_id = v_request_id and o.source = 'counter';
  if v_existing.id is not null then
    if v_existing.request_hash <> v_hash or v_existing.store_id <> v_store.id then
      return app.order_refused('request_conflict');
    end if;
    return jsonb_build_object('state', 'placed', 'refusal', null, 'replayed', true, 'order', app.order_json(v_existing, 'counter', p_at));
  end if;
  if v_type = 'table' then
    select t.* into v_table from public.store_tables t
    where t.id = (p_request ->> 'table_id')::uuid and t.store_id = v_store.id and t.active;
    if v_table.id is null then
      return app.order_refused('table_unknown');
    end if;
  elsif jsonb_typeof(p_request -> 'table_id') = 'string' then
    return app.order_refused('table_not_for_takeaway');
  end if;
  select i.brand_id into v_brand
  from public.menu_item_sizes z join public.menu_items i on i.id = z.item_id
  where z.id = ((p_request -> 'lines' -> 0) ->> 'size')::uuid;
  if v_brand is null or not (v_brand = any (app.menu_brand_ids_of_store(v_store.id))) then
    return app.order_refused('item_unavailable', jsonb_build_object('unavailable_items', jsonb_build_array((p_request -> 'lines' -> 0) ->> 'size')));
  end if;
  v_priced := app.order_price_lines(v_store.id, v_brand, v_type, p_request -> 'lines', p_at, 'counter');
  if not (v_priced ->> 'ok')::boolean then
    return app.order_refused(v_priced ->> 'refusal', v_priced - 'ok' - 'refusal');
  end if;
  v_total := (v_priced ->> 'subtotal')::numeric;
  if p_request ? 'expected_total' and jsonb_typeof(p_request -> 'expected_total') = 'number' and v_total <> (p_request ->> 'expected_total')::numeric then
    return app.order_refused('price_changed', jsonb_build_object('total', v_total::bigint, 'lines', v_priced -> 'lines'));
  end if;
  insert into public.orders (tenant_id, brand_id, store_id, source, order_type, table_id, table_label, business_date, order_no, status, payment_status,
    payment_method, subtotal, discount_amount, total, note, request_id, request_hash, menu_version, placed_at, accepted_at, created_by)
  values (v_store.tenant_id, v_brand, v_store.id, 'counter', v_type, v_table.id, v_table.label, app.store_business_date(v_store.id, p_at),
    app.next_order_no(v_store.id, app.store_business_date(v_store.id, p_at)), 'accepted', 'unpaid', 'counter', v_total, 0, v_total,
    app.order_note(p_request -> 'note'), v_request_id, v_hash, app.menu_version(v_brand), p_at, p_at, v_uid)
  returning * into v_order;
  insert into public.order_lines (tenant_id, store_id, order_id, line_no, item_id, size_id, item_name, size_label, item_name_en, size_label_en, quantity, unit_price, options,
    options_amount, line_total, counts_for_stamps, note)
  select v_order.tenant_id, v_order.store_id, v_order.id, (l ->> 'line_no')::smallint, (l ->> 'item_id')::uuid, (l ->> 'size_id')::uuid, l ->> 'item_name',
    l ->> 'size_label', l ->> 'item_name_en', l ->> 'size_label_en', (l ->> 'quantity')::integer, (l ->> 'unit_price')::numeric, l -> 'options', (l ->> 'options_amount')::numeric,
    (l ->> 'line_total')::numeric, (l ->> 'counts_for_stamps')::boolean, l ->> 'note'
  from jsonb_array_elements(v_priced -> 'lines') as x (l);
  perform app.order_event(v_order, 'status', 'placed', null, 'accepted', 'staff', v_uid, null, null, v_order.total, p_at);
  return jsonb_build_object('state', 'placed', 'refusal', null, 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
end;
$function$
;

-- customer_favourites_json: as before, with the changes this migration names

CREATE OR REPLACE FUNCTION app.customer_favourites_json(p_login app.customer_logins)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
          'item_id', i.id,
          'name', i.name,
          'name_en', i.name_en,
          'photo_path', i.photo_path,
          'shown', i.visible and c.visible and not i.restricted and i.archived_at is null and i.in_app and c.in_app,
          'added_at', f.created_at
        ) order by f.created_at desc, i.id)
      from public.customer_favourites f
      join public.menu_items i on i.id = f.menu_item_id and i.brand_id = f.brand_id
      join public.menu_categories c on c.id = i.category_id and c.brand_id = i.brand_id
      where f.customer_login_id = p_login.id
    ), '[]'::jsonb),
    'count', (select count(*) from public.customer_favourites f where f.customer_login_id = p_login.id),
    'max', app.customer_favourites_max()
  );
$function$
;

-- customer_set_favourite: as before, with the changes this migration names

CREATE OR REPLACE FUNCTION app.customer_set_favourite(p_item_id uuid, p_on boolean, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_login app.customer_logins := app.customer_session();
  v_brand uuid;
  v_locked timestamptz;
  v_rows integer;
  v_count integer;
begin
  if p_item_id is null or p_on is null then
    raise exception 'a favourite names an item and whether it is on' using errcode = '22023';
  end if;
  v_brand := app.customer_login_brand(v_login);
  v_locked := app.code_attempt_gate('customer_favourite', v_login.tenant_id, null, v_login.user_id, p_at);
  if v_locked is not null then
    return jsonb_build_object('state', 'refused', 'refusal', 'rate_limited', 'retry_at', v_locked, 'on', null, 'changed', false,
      'count', null, 'max', app.customer_favourites_max());
  end if;
  perform app.code_attempt_record('customer_favourite', v_login.tenant_id, null, v_login.user_id, p_at);
  perform pg_advisory_xact_lock(hashtextextended('fnb-customer-favourites:' || v_login.id::text, 0));

  if not p_on then
    delete from public.customer_favourites f where f.customer_login_id = v_login.id and f.menu_item_id = p_item_id;
    get diagnostics v_rows = row_count;
    select count(*) into v_count from public.customer_favourites f where f.customer_login_id = v_login.id;
    return jsonb_build_object('state', 'ok', 'refusal', null, 'retry_at', null, 'on', false, 'changed', v_rows > 0, 'count', v_count,
      'max', app.customer_favourites_max());
  end if;

  if exists (select 1 from public.customer_favourites f where f.customer_login_id = v_login.id and f.menu_item_id = p_item_id) then
    select count(*) into v_count from public.customer_favourites f where f.customer_login_id = v_login.id;
    return jsonb_build_object('state', 'ok', 'refusal', null, 'retry_at', null, 'on', true, 'changed', false, 'count', v_count,
      'max', app.customer_favourites_max());
  end if;
  if v_brand is null or not exists (
    select 1
    from public.menu_items i
    join public.menu_categories c on c.id = i.category_id and c.brand_id = i.brand_id
    where i.id = p_item_id and i.brand_id = v_brand and i.visible and c.visible and not i.restricted
      and i.archived_at is null and i.in_app and c.in_app
  ) then
    return jsonb_build_object('state', 'refused', 'refusal', 'unknown_item', 'retry_at', null, 'on', false, 'changed', false, 'count', null,
      'max', app.customer_favourites_max());
  end if;
  select count(*) into v_count from public.customer_favourites f where f.customer_login_id = v_login.id;
  if v_count >= app.customer_favourites_max() then
    return jsonb_build_object('state', 'refused', 'refusal', 'too_many', 'retry_at', null, 'on', false, 'changed', false, 'count', v_count,
      'max', app.customer_favourites_max());
  end if;
  insert into public.customer_favourites (customer_login_id, menu_item_id, tenant_id, brand_id, created_at)
  values (v_login.id, p_item_id, v_login.tenant_id, v_brand, p_at);
  return jsonb_build_object('state', 'ok', 'refusal', null, 'retry_at', null, 'on', true, 'changed', true, 'count', v_count + 1,
    'max', app.customer_favourites_max());
end;
$function$
;

-- 9. Order lines answer the English names they were sold with --------------------------------------------------------

create or replace function app.order_lines_json(p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'line_no', l.line_no, 'item_id', l.item_id, 'size_id', l.size_id, 'item_name', l.item_name, 'item_name_en', l.item_name_en,
    'size_label', l.size_label, 'size_label_en', l.size_label_en,
    'quantity', l.quantity, 'unit_price', l.unit_price::bigint, 'options', l.options, 'options_amount', l.options_amount::bigint,
    'line_total', l.line_total::bigint, 'counts_for_stamps', l.counts_for_stamps, 'note', l.note
  ) order by l.line_no), '[]'::jsonb)
  from public.order_lines l
  where l.order_id = p_order_id;
$$;

comment on function app.order_lines_json(uuid) is 'the lines of an order as the answers show them: the Vietnamese names staff read (item_name, size_label, and group and name on each option) and the English names snapshotted at placement for the customer''s own view (item_name_en, size_label_en, group_en and name_en; null when the menu had none or the order is older than ADR-080, so the app falls back to the Vietnamese field by field)';

comment on function app.customer_place_order(jsonb, timestamptz) is 'places a customer''s order (native-till.md 5, ADR-061 to ADR-080): the request''s shape, the store''s ordering state, the limits and the table or pick-up time, priced from the menu for the app (app.order_price_lines with p_for app: an archived item, an item or group hidden from the app or a size that no longer exists is item_unavailable with removed_items; an option that no longer exists is option_invalid with removed_options), the reward or voucher, delivery, the expected total, then the order with its lines (the Vietnamese and the English names snapshotted) and its first event; idempotent per login and request_id';
comment on function app.customer_check_cart(jsonb, timestamptz) is 'prices a basket without writing (the customer app''s check before placing): the lines priced for the app as placement prices them, with unavailable_items, removed_items (gone from the app''s menu: archived, hidden or a size removed), removed_options and bad_lines, the discount of a reward or a voucher, delivery and the total, the menu version and the ordering state';
comment on function app.counter_create_order(uuid, jsonb, timestamptz) is 'an order keyed at the counter for a customer without the app (native-till.md 5.3): {request_id, type, table_id for a table order, lines, note, expected_total optional}; priced from the menu for the counter (an item hidden from the app is sold; an archived item or a size that no longer exists is item_unavailable with removed_items), accepted at once with its number, payment unpaid, paid at the counter; the lines snapshot the Vietnamese and English names; idempotent per staff member and request_id; owners, managers and staff of a native store';
comment on function app.customer_favourites_json(app.customer_logins) is 'a login''s favourites: each item with its name and name_en, photo, whether the menu still shows it in the app (on sale, group visible, not restricted, not archived, neither the item nor its group hidden from the app) and when it was added; the count and the maximum';
comment on function app.customer_set_favourite(uuid, boolean, timestamptz) is 'stars or unstars an item of the login''s brand (C19): only an item the app shows (on sale, not restricted, not archived, not hidden from the app) can be starred (unknown_item otherwise); at most app.customer_favourites_max(); rate limited (customer_favourite); idempotent';

-- 10. Grants ---------------------------------------------------------------------------------------------------------------

revoke all on function app.menu_text_valid(text, integer), app.menu_description_valid(text) from public, anon;
grant execute on function app.menu_text_valid(text, integer), app.menu_description_valid(text) to authenticated, service_role;
revoke all on function app.menu_rows(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.order_price_lines(uuid, uuid, text, jsonb, timestamptz, text) from public, anon, authenticated, service_role;
