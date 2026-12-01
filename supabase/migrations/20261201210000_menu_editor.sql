-- The menu editor (ADR-080, docs/deep-dives/online-ordering.md section 8b): Quản lý → "Thực đơn và giá" writes the
-- brand's menu through one call per save, each in one transaction, idempotent and guarded by the version the editor
-- read: an item (names and descriptions in both languages, sizes with prices, the mark, the switches, the photo and
-- the topping groups it offers), a group, an order of groups, items or toppings, "Xóa món" (archive, never a delete)
-- and a topping group (its toppings with prices, "Mỗi ly chọn tối đa" and which items offer it). The price log is
-- written by its trigger for every real change, with who and when; every write moves the menu version the customer
-- app caches by. The editor reads the whole menu (archived items apart) and the price log through two functions.
-- Owners and managers with every store of the brand write; staff and viewers never. The functions are now the only
-- write path: the direct table writes of the menu (RLS policies and grants since ADR-060) are closed.

-- 1. Input helpers (22023 for malformed input, before any lookup) ----------------------------------------------------

create function app.menu_input_keys(p_value jsonb, p_field text, p_keys text[])
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_value is null or jsonb_typeof(p_value) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_value) as k where not (k = any (p_keys)))
     or exists (select 1 from unnest(p_keys) as k where not p_value ? k) then
    raise exception '% is an object of exactly: %', p_field, array_to_string(p_keys, ', ') using errcode = '22023';
  end if;
end;
$$;

comment on function app.menu_input_keys(jsonb, text, text[]) is 'refuses with 22023 anything but an object holding exactly the keys named (an unknown key, __proto__ included, or a missing one)';

create function app.menu_input_uuid(p_value jsonb, p_field text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_value is null or jsonb_typeof(p_value) <> 'string'
     or (p_value #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception '% is a UUID', p_field using errcode = '22023';
  end if;
  return (p_value #>> '{}')::uuid;
end;
$$;

comment on function app.menu_input_uuid(jsonb, text) is 'a UUID string of a menu request, else 22023';

create function app.menu_input_text(p_value jsonb, p_field text, p_max integer, p_required boolean)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text;
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then
    v_text := null;
  elsif jsonb_typeof(p_value) <> 'string' then
    raise exception '% is text or null', p_field using errcode = '22023';
  else
    v_text := nullif(btrim(p_value #>> '{}'), '');
  end if;
  if v_text is null then
    if p_required then
      raise exception '% is required', p_field using errcode = '22023';
    end if;
    return null;
  end if;
  if not app.menu_text_valid(v_text, p_max) then
    raise exception '% has 1 to % characters on one line, without a control character', p_field, p_max using errcode = '22023';
  end if;
  return v_text;
end;
$$;

comment on function app.menu_input_text(jsonb, text, integer, boolean) is 'a text of a menu request trimmed of spaces at both ends: null or empty is null (22023 when required), else app.menu_text_valid with the bound or 22023';

create function app.menu_input_description(p_value jsonb, p_field text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := app.menu_input_text(p_value, p_field, 200, false);
begin
  if not app.menu_description_valid(v_text) then
    raise exception '% has no link and no phone number', p_field using errcode = '22023';
  end if;
  return v_text;
end;
$$;

comment on function app.menu_input_description(jsonb, text) is 'a description of a menu request (either language): trimmed, null when empty, else 1 to 200 characters on one line without a link or a phone number (as Zalo''s review asks), else 22023';

create function app.menu_input_bool(p_value jsonb, p_field text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_value is null or jsonb_typeof(p_value) <> 'boolean' then
    raise exception '% is true or false', p_field using errcode = '22023';
  end if;
  return (p_value #>> '{}')::boolean;
end;
$$;

comment on function app.menu_input_bool(jsonb, text) is 'a boolean of a menu request, else 22023';

create function app.menu_input_whole(p_value jsonb, p_field text, p_min numeric, p_max numeric)
returns numeric
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_value is null or jsonb_typeof(p_value) <> 'number' or not app.native_price_valid((p_value #>> '{}')::numeric, p_min, p_max) then
    raise exception '% is a whole number from % to %', p_field, p_min, p_max using errcode = '22023';
  end if;
  return (p_value #>> '{}')::numeric;
end;
$$;

comment on function app.menu_input_whole(jsonb, text, numeric, numeric) is 'a whole number of a menu request (a price in đồng, a count) within the bounds, else 22023';

create function app.menu_input_uuids(p_value jsonb, p_field text, p_min integer, p_max integer)
returns uuid[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if p_value is null or jsonb_typeof(p_value) <> 'array' or jsonb_array_length(p_value) not between p_min and p_max then
    raise exception '% is a list of % to % UUIDs', p_field, p_min, p_max using errcode = '22023';
  end if;
  select coalesce(array_agg(app.menu_input_uuid(x.v, p_field) order by x.n), '{}'::uuid[]) into v_ids
  from jsonb_array_elements(p_value) with ordinality as x (v, n);
  if cardinality(v_ids) <> (select count(distinct x) from unnest(v_ids) as x) then
    raise exception '% names each UUID once', p_field using errcode = '22023';
  end if;
  return v_ids;
end;
$$;

comment on function app.menu_input_uuids(jsonb, text, integer, integer) is 'a list of distinct UUIDs of a menu request, in order, within the bounds, else 22023';

-- 2. What the editor reads ----------------------------------------------------------------------------------------------

create function app.menu_labels_sorted(p_labels text[])
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(l order by array_position(array['best_seller', 'must_try', 'new'], l), l), '[]'::jsonb) from unnest(p_labels) as l;
$$;

comment on function app.menu_labels_sorted(text[]) is 'an item''s marks in their fixed order best_seller, must_try, new (a JSON array)';

create function app.menu_item_state(p_item_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'category_id', i.category_id,
    'name', i.name,
    'name_en', i.name_en,
    'description', i.description,
    'description_en', i.description_en,
    'labels', app.menu_labels_sorted(i.labels),
    'photo_path', i.photo_path,
    'visible', i.visible,
    'in_app', i.in_app,
    'counts_for_stamps', i.counts_for_stamps,
    'order_types', to_jsonb(array(select t from unnest(i.order_types) as t order by array_position(array['table', 'takeaway', 'delivery'], t))),
    'sizes', coalesce((
      select jsonb_agg(jsonb_build_object('id', z.id, 'label', z.label, 'label_en', z.label_en, 'price', z.price::bigint, 'is_default', z.is_default, 'active', z.active)
        order by z.sort_order, z.price, z.id)
      from public.menu_item_sizes z where z.item_id = i.id
    ), '[]'::jsonb),
    'option_group_ids', coalesce((
      select jsonb_agg(l.group_id order by l.sort_order, l.group_id) from public.menu_item_option_groups l where l.item_id = i.id
    ), '[]'::jsonb)
  )
  from public.menu_items i
  where i.id = p_item_id;
$$;

comment on function app.menu_item_state(uuid) is 'the fields of an item a save writes, in the shape the save''s request takes once normalised: equal to the request means the save is a replay';

create function app.menu_editor_item_json(p_item_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select app.menu_item_state(i.id) || jsonb_build_object(
    'id', i.id,
    'brand_id', i.brand_id,
    'restricted', i.restricted,
    'sort_order', i.sort_order,
    'version', i.version,
    'archived_at', i.archived_at,
    'updated_at', i.updated_at
  )
  from public.menu_items i
  where i.id = p_item_id;
$$;

comment on function app.menu_editor_item_json(uuid) is 'an item as the editor reads it: category_id, name, name_en, description, description_en, labels, photo_path, visible ("Đang bán"), in_app ("Hiện trên ứng dụng"), counts_for_stamps ("Tính dấu"), order_types, sizes [{id, label, label_en, price, is_default, active}] in order, option_group_ids (the topping groups it offers, "Có topping"), restricted, sort_order, version, archived_at, updated_at';

create function app.menu_group_state(p_category_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('name', c.name, 'name_en', c.name_en, 'subtitle_vi', c.subtitle_vi, 'subtitle_en', c.subtitle_en,
    'tagline_vi', c.tagline_vi, 'tagline_en', c.tagline_en, 'in_app', c.in_app, 'visible', c.visible)
  from public.menu_categories c
  where c.id = p_category_id;
$$;

comment on function app.menu_group_state(uuid) is 'the fields of a group a save writes, as the normalised request: equal means a replay';

create function app.menu_editor_group_json(p_category_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select app.menu_group_state(c.id) || jsonb_build_object(
    'id', c.id,
    'brand_id', c.brand_id,
    'sort_order', c.sort_order,
    'version', c.version,
    'item_count', (select count(*) from public.menu_items i where i.category_id = c.id and i.archived_at is null)
  )
  from public.menu_categories c
  where c.id = p_category_id;
$$;

comment on function app.menu_editor_group_json(uuid) is 'a group as the editor reads it: name, name_en, subtitle_vi, subtitle_en, tagline_vi, tagline_en, in_app, visible, sort_order, version and item_count (items not archived)';

create function app.menu_toppings_state(p_group_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'name', g.name,
    'name_en', g.name_en,
    'min_select', g.min_select,
    'max_select', g.max_select,
    'options', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'name_en', o.name_en, 'price', o.price_delta::bigint, 'active', o.active)
        order by o.sort_order, o.name, o.id)
      from public.menu_options o where o.group_id = g.id
    ), '[]'::jsonb),
    'item_ids', coalesce((
      select jsonb_agg(l.item_id order by l.item_id)
      from public.menu_item_option_groups l
      join public.menu_items i on i.id = l.item_id and i.archived_at is null
      where l.group_id = g.id
    ), '[]'::jsonb)
  )
  from public.menu_option_groups g
  where g.id = p_group_id;
$$;

comment on function app.menu_toppings_state(uuid) is 'the fields of a topping group a save writes, as the normalised request (item_ids sorted, archived items left out): equal means a replay';

create function app.menu_editor_toppings_json(p_group_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select app.menu_toppings_state(g.id) || jsonb_build_object(
    'id', g.id,
    'brand_id', g.brand_id,
    'sort_order', g.sort_order,
    'version', g.version,
    'options', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'name_en', o.name_en, 'price', o.price_delta::bigint, 'active', o.active,
          'is_default', o.is_default)
        order by o.sort_order, o.name, o.id)
      from public.menu_options o where o.group_id = g.id
    ), '[]'::jsonb)
  )
  from public.menu_option_groups g
  where g.id = p_group_id;
$$;

comment on function app.menu_editor_toppings_json(uuid) is 'a topping (option) group as the editor reads it: name, name_en, min_select, max_select ("Mỗi ly chọn tối đa"), options [{id, name, name_en, price, active ("Đang bán"), is_default}] in order, item_ids (the items not archived that offer it, "Món có topping"), sort_order, version';

create function app.menu_price_change_json(p_change public.menu_price_changes)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_change.id,
    'kind', case
      when p_change.change_kind is not null then p_change.change_kind
      when p_change.old_price is not null then 'price'
      when p_change.option_id is not null then 'new_option'
      when not exists (
        select 1 from public.menu_price_changes e
        where e.item_id = p_change.item_id and e.brand_id = p_change.brand_id and e.changed_at < p_change.changed_at
      ) then 'new_item'
      else 'new_size'
    end,
    'item_id', p_change.item_id,
    'size_id', p_change.size_id,
    'option_id', p_change.option_id,
    'name', coalesce(p_change.item_name, p_change.subject_name),
    'size_label', p_change.size_label,
    'subject_name', p_change.subject_name,
    'old_price', p_change.old_price::bigint,
    'new_price', p_change.new_price::bigint,
    'changed_by', p_change.changed_by,
    'changed_by_name', app.offer_person_name(p_change.tenant_id, p_change.changed_by),
    'changed_at', p_change.changed_at
  );
$$;

comment on function app.menu_price_change_json(public.menu_price_changes) is 'a row of the price log as the editor shows it (screen 23): kind price (old → new), new_item (the item''s first prices, "món mới"), new_size ("thêm cỡ") or new_option, as the row stored it (change_kind) or, for rows written outside an editor save, derived (an item''s first prices: new_item); the item''s name and the size''s label apart (subject_name for older rows and options), old and new price, who (id and roster name) and when';

create function app.menu_price_changes_since(p_brand_id uuid, p_after_id bigint, p_item_id uuid, p_group_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(app.menu_price_change_json(c) order by c.id), '[]'::jsonb)
  from public.menu_price_changes c
  where c.brand_id = p_brand_id
    and c.id > p_after_id
    and (c.item_id = p_item_id or c.option_id in (select o.id from public.menu_options o where o.group_id = p_group_id));
$$;

comment on function app.menu_price_changes_since(uuid, bigint, uuid, uuid) is 'the price log rows a save just wrote for its item or its topping group (after the last id before the save; the brand''s editor lock keeps another save of the brand out meanwhile)';

-- 3. Who may edit, and the brand's lock ----------------------------------------------------------------------------------

create function app.menu_editor_brand(p_brand_id uuid)
returns public.brands
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_brand public.brands;
begin
  select b.* into v_brand from public.brands b where b.id = p_brand_id;
  if v_brand.id is null or (select auth.uid()) is null
     or not app.brand_in_scope(v_brand.tenant_id, v_brand.id, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only an owner or manager with every store of the brand edits its menu' using errcode = '42501';
  end if;
  -- one menu save of a brand at a time: two editors never interleave rows, versions or the price log
  perform pg_advisory_xact_lock(hashtextextended('fnb-menu-edit:' || v_brand.id::text, 0));
  return v_brand;
end;
$$;

comment on function app.menu_editor_brand(uuid) is 'the brand of a menu save when the caller is an owner or manager whose scope holds every store of the brand (app.brand_in_scope; 42501 otherwise, the same for a brand that does not exist), then the brand''s editor lock for the rest of the transaction';

create function app.menu_save_answer(p_state text, p_refusal text, p_replayed boolean, p_key text, p_value jsonb, p_brand_id uuid, p_extra jsonb default '{}'::jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('state', p_state, 'refusal', p_refusal, 'replayed', p_replayed, p_key, p_value,
    'menu_version', app.menu_version(p_brand_id)) || coalesce(p_extra, '{}'::jsonb);
$$;

comment on function app.menu_save_answer(text, text, boolean, text, jsonb, uuid, jsonb) is 'the answer of an editor save: {state, refusal, replayed, <item | group | toppings | order>, menu_version} and anything extra';

-- 4. Save an item ----------------------------------------------------------------------------------------------------------

create function app.manager_save_menu_item(p_item jsonb, p_expected_version integer, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id uuid;
  v_brand_id uuid;
  v_category uuid;
  v_name text;
  v_name_en text;
  v_description text;
  v_description_en text;
  v_labels text[];
  v_photo text;
  v_visible boolean;
  v_in_app boolean;
  v_stamps boolean;
  v_order_types text[];
  v_sizes jsonb := '[]'::jsonb;
  v_size jsonb;
  v_n integer;
  v_size_ids uuid[];
  v_label text;
  v_label_en text;
  v_defaults integer;
  v_groups uuid[];
  v_state jsonb;
  v_brand public.brands;
  v_item public.menu_items;
  v_sort integer;
  v_log_from bigint;
  v_old_groups uuid[];
  v_changed_groups uuid[];
begin
  -- the shape, before any lookup (22023)
  if p_expected_version is null or p_expected_version < 0 then
    raise exception 'a save names the version of the item it read (0 for a new item)' using errcode = '22023';
  end if;
  perform app.menu_input_keys(p_item, 'an item', array['id', 'brand_id', 'category_id', 'name', 'name_en', 'description', 'description_en', 'labels',
    'photo_path', 'visible', 'in_app', 'counts_for_stamps', 'order_types', 'sizes', 'option_group_ids']);
  v_id := app.menu_input_uuid(p_item -> 'id', 'id');
  v_brand_id := app.menu_input_uuid(p_item -> 'brand_id', 'brand_id');
  v_category := app.menu_input_uuid(p_item -> 'category_id', 'category_id');
  v_name := app.menu_input_text(p_item -> 'name', 'name', 60, true);
  v_name_en := app.menu_input_text(p_item -> 'name_en', 'name_en', 60, false);
  v_description := app.menu_input_description(p_item -> 'description', 'description');
  v_description_en := app.menu_input_description(p_item -> 'description_en', 'description_en');
  -- the editor offers one mark or none (the design); the server takes the column's rule, each of the three at most
  -- once, so an item marked twice before ADR-080 can still be saved as it is
  if jsonb_typeof(p_item -> 'labels') is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(p_item -> 'labels') as l (v) where jsonb_typeof(l.v) <> 'string')
     or not app.native_set_valid(array(select l from jsonb_array_elements_text(p_item -> 'labels') as l), array['best_seller', 'must_try', 'new'], 0) then
    raise exception 'labels holds best_seller, must_try and new, each at most once' using errcode = '22023';
  end if;
  v_labels := array(select l from jsonb_array_elements_text(p_item -> 'labels') as l);
  if jsonb_typeof(p_item -> 'photo_path') = 'null' then
    v_photo := null;
  elsif jsonb_typeof(p_item -> 'photo_path') = 'string'
        and (p_item ->> 'photo_path') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg|png)$' then
    v_photo := p_item ->> 'photo_path';
  else
    raise exception 'photo_path is null or <tenant>/<brand>/<uuid>.webp|jpg|png in lower case' using errcode = '22023';
  end if;
  v_visible := app.menu_input_bool(p_item -> 'visible', 'visible');
  v_in_app := app.menu_input_bool(p_item -> 'in_app', 'in_app');
  v_stamps := app.menu_input_bool(p_item -> 'counts_for_stamps', 'counts_for_stamps');
  if jsonb_typeof(p_item -> 'order_types') <> 'array'
     or exists (select 1 from jsonb_array_elements(p_item -> 'order_types') as t (v) where jsonb_typeof(t.v) <> 'string')
     or not app.native_set_valid(array(select t from jsonb_array_elements_text(p_item -> 'order_types') as t), array['table', 'takeaway', 'delivery'], 1) then
    raise exception 'order_types holds one to three of table, takeaway, delivery, each once' using errcode = '22023';
  end if;
  v_order_types := array(select t from jsonb_array_elements_text(p_item -> 'order_types') as t order by array_position(array['table', 'takeaway', 'delivery'], t));
  if jsonb_typeof(p_item -> 'sizes') <> 'array' or jsonb_array_length(p_item -> 'sizes') not between 1 and 10 then
    raise exception 'an item has 1 to 10 sizes' using errcode = '22023';
  end if;
  v_size_ids := '{}'::uuid[];
  v_defaults := 0;
  for v_size, v_n in select s.v, s.n from jsonb_array_elements(p_item -> 'sizes') with ordinality as s (v, n) loop
    perform app.menu_input_keys(v_size, 'a size', array['id', 'label', 'label_en', 'price', 'is_default']);
    v_size_ids := v_size_ids || app.menu_input_uuid(v_size -> 'id', 'size id');
    v_label := app.menu_input_text(v_size -> 'label', 'size label', 20, jsonb_array_length(p_item -> 'sizes') > 1);
    v_label_en := app.menu_input_text(v_size -> 'label_en', 'size label_en', 20, false);
    if v_label is null and v_label_en is not null then
      raise exception 'a size without a label has no English label' using errcode = '22023';
    end if;
    if app.menu_input_bool(v_size -> 'is_default', 'is_default') then
      v_defaults := v_defaults + 1;
    end if;
    v_sizes := v_sizes || jsonb_build_array(jsonb_build_object('id', v_size_ids[v_n], 'label', v_label, 'label_en', v_label_en,
      'price', app.menu_input_whole(v_size -> 'price', 'price', 1, 100000000)::bigint, 'is_default', (v_size ->> 'is_default')::boolean, 'active', true));
  end loop;
  if cardinality(v_size_ids) <> (select count(distinct x) from unnest(v_size_ids) as x) then
    raise exception 'each size has its own id' using errcode = '22023';
  end if;
  if (select count(distinct lower(coalesce(s.v ->> 'label', ''))) from jsonb_array_elements(v_sizes) as s (v)) <> jsonb_array_length(v_sizes) then
    raise exception 'two sizes of an item have two labels (in any case)' using errcode = '22023';
  end if;
  if v_defaults > 1 then
    raise exception 'an item has one default size' using errcode = '22023';
  end if;
  if v_defaults = 0 then
    v_sizes := jsonb_set(v_sizes, '{0,is_default}', 'true'::jsonb);
  end if;
  v_groups := app.menu_input_uuids(p_item -> 'option_group_ids', 'option_group_ids', 0, 10);
  v_state := jsonb_build_object(
    'category_id', v_category, 'name', v_name, 'name_en', v_name_en, 'description', v_description, 'description_en', v_description_en,
    'labels', app.menu_labels_sorted(v_labels), 'photo_path', v_photo, 'visible', v_visible, 'in_app', v_in_app, 'counts_for_stamps', v_stamps,
    'order_types', to_jsonb(v_order_types), 'sizes', v_sizes, 'option_group_ids', to_jsonb(v_groups));

  -- who may (42501), then the brand's lock
  v_brand := app.menu_editor_brand(v_brand_id);

  select i.* into v_item from public.menu_items i where i.id = v_id for update;
  if (v_item.id is not null and v_item.brand_id <> v_brand.id) or (v_item.id is null and p_expected_version <> 0) then
    return app.menu_save_answer('refused', 'item_unknown', false, 'item', null, v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  if v_item.archived_at is not null then
    return app.menu_save_answer('refused', 'archived', false, 'item', app.menu_editor_item_json(v_item.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  -- a replay: the item already holds exactly this (a double tap, a lost answer)
  if v_item.id is not null and app.menu_item_state(v_item.id) = v_state then
    return app.menu_save_answer('saved', null, true, 'item', app.menu_editor_item_json(v_item.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  if coalesce(v_item.version, 0) <> p_expected_version then
    return app.menu_save_answer('conflict', 'conflict', false, 'item', app.menu_editor_item_json(v_item.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  if not exists (select 1 from public.menu_categories c where c.id = v_category and c.brand_id = v_brand.id) then
    return app.menu_save_answer('refused', 'group_unknown', false, 'item', app.menu_editor_item_json(v_item.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  if exists (select 1 from unnest(v_groups) as g where not exists (select 1 from public.menu_option_groups o where o.id = g and o.brand_id = v_brand.id)) then
    return app.menu_save_answer('refused', 'option_group_unknown', false, 'item', app.menu_editor_item_json(v_item.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  if exists (select 1 from public.menu_item_sizes z where z.id = any (v_size_ids) and z.item_id <> v_id) then
    return app.menu_save_answer('refused', 'size_unknown', false, 'item', app.menu_editor_item_json(v_item.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  if coalesce(v_item.restricted, false) and v_visible then
    return app.menu_save_answer('refused', 'restricted', false, 'item', app.menu_editor_item_json(v_item.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  if v_photo is not null and v_photo is distinct from v_item.photo_path and (
       v_photo not like v_brand.tenant_id::text || '/' || v_brand.id::text || '/%'
       or not exists (select 1 from storage.objects s where s.bucket_id = 'menu-photos' and s.name = v_photo)) then
    return app.menu_save_answer('refused', 'photo_missing', false, 'item', app.menu_editor_item_json(v_item.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;

  select coalesce(max(c.id), 0) into v_log_from from public.menu_price_changes c;
  if v_item.id is null then
    select least(coalesce(max(i.sort_order), 0) + 10, 100000) into v_sort from public.menu_items i where i.category_id = v_category;
    insert into public.menu_items (id, tenant_id, brand_id, category_id, name, name_en, description, description_en, photo_path, labels, sort_order,
      visible, in_app, counts_for_stamps, order_types, created_by, updated_by)
    values (v_id, v_brand.tenant_id, v_brand.id, v_category, v_name, v_name_en, v_description, v_description_en, v_photo, v_labels, v_sort,
      v_visible, v_in_app, v_stamps, v_order_types, v_uid, v_uid)
    returning * into v_item;
  else
    if v_category <> v_item.category_id then
      -- moved to another group: it goes to the end of that group
      select least(coalesce(max(i.sort_order), 0) + 10, 100000) into v_sort from public.menu_items i where i.category_id = v_category;
    else
      v_sort := v_item.sort_order;
    end if;
    update public.menu_items i
    set category_id = v_category, name = v_name, name_en = v_name_en, description = v_description, description_en = v_description_en,
        photo_path = v_photo, labels = v_labels, sort_order = v_sort, visible = v_visible, in_app = v_in_app, counts_for_stamps = v_stamps,
        order_types = v_order_types, version = i.version + 1
    where i.id = v_id
    returning i.* into v_item;
  end if;

  -- sizes: the ones left out go; the ones whose label or default changes are parked under a unique label first, so a
  -- swap of labels or of the default never meets the unique indexes half way; then each is written in order
  -- the price log calls the first prices of an item this save creates new_item, a size added later new_size
  perform set_config('fnb.menu_new_item', case when p_expected_version = 0 then 'new:' else 'edit:' end || v_id::text, true);
  delete from public.menu_item_sizes z where z.item_id = v_id and not (z.id = any (v_size_ids));
  update public.menu_item_sizes z
  set label = 'tmp-' || left(md5(z.id::text), 16), is_default = false
  from jsonb_array_elements(v_sizes) as s (v)
  where z.item_id = v_id and z.id = (s.v ->> 'id')::uuid
    and (z.label is distinct from (s.v ->> 'label') or z.is_default is distinct from (s.v ->> 'is_default')::boolean);
  for v_size, v_n in select s.v, s.n from jsonb_array_elements(v_sizes) with ordinality as s (v, n) loop
    if exists (select 1 from public.menu_item_sizes z where z.id = (v_size ->> 'id')::uuid) then
      update public.menu_item_sizes z
      set label = v_size ->> 'label', label_en = v_size ->> 'label_en', price = (v_size ->> 'price')::numeric, sort_order = 10 * v_n,
          is_default = (v_size ->> 'is_default')::boolean, active = true
      where z.id = (v_size ->> 'id')::uuid
        and (z.label is distinct from (v_size ->> 'label') or z.label_en is distinct from (v_size ->> 'label_en')
             or z.price <> (v_size ->> 'price')::numeric or z.sort_order <> 10 * v_n
             or z.is_default <> (v_size ->> 'is_default')::boolean or not z.active);
    else
      insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, label_en, price, sort_order, is_default, active, created_by, updated_by)
      values ((v_size ->> 'id')::uuid, v_brand.tenant_id, v_brand.id, v_id, v_size ->> 'label', v_size ->> 'label_en', (v_size ->> 'price')::numeric,
        10 * v_n, (v_size ->> 'is_default')::boolean, true, v_uid, v_uid);
    end if;
  end loop;
  perform set_config('fnb.menu_new_item', '', true);

  -- the topping groups it offers ("Có topping"), in order; a group whose link changes moves its version, so an open
  -- toppings editor holding the old list is refused as a conflict
  select coalesce(array_agg(l.group_id), '{}'::uuid[]) into v_old_groups from public.menu_item_option_groups l where l.item_id = v_id;
  v_changed_groups := array(
    select g from unnest(v_old_groups) as g where not (g = any (v_groups))
    union
    select g from unnest(v_groups) as g where not (g = any (v_old_groups))
  );
  delete from public.menu_item_option_groups l where l.item_id = v_id and not (l.group_id = any (v_groups));
  insert into public.menu_item_option_groups (tenant_id, brand_id, item_id, group_id, sort_order)
  select v_brand.tenant_id, v_brand.id, v_id, g.id, 10 * g.n
  from unnest(v_groups) with ordinality as g (id, n)
  on conflict (item_id, group_id) do update set sort_order = excluded.sort_order
  where public.menu_item_option_groups.sort_order <> excluded.sort_order;
  update public.menu_option_groups g set version = g.version + 1 where g.id = any (v_changed_groups);

  return app.menu_save_answer('saved', null, false, 'item', app.menu_editor_item_json(v_id), v_brand.id,
    jsonb_build_object('price_changes', app.menu_price_changes_since(v_brand.id, v_log_from, v_id, null)));
end;
$$;

comment on function app.manager_save_menu_item(jsonb, integer, timestamptz) is '"Lưu" of the item editor (ADR-080, screens 19 to 22): one call writes the whole item: {id (the editor makes it for a new item), brand_id, category_id, name (1 to 60), name_en, description and description_en (at most 200, one line, no link or phone number), labels (best_seller, must_try, new, each at most once; the editor offers one or none), photo_path (null or an uploaded menu-photos object of the brand), visible ("Đang bán"), in_app ("Hiện trên ứng dụng"), counts_for_stamps ("Tính dấu"), order_types, sizes (1 to 10 in order: {id, label (required when there are several, 1 to 20, distinct in any case), label_en, price (1 to 100,000,000 whole đồng), is_default (at most one; the first when none)}), option_group_ids (0 to 10 topping groups the item offers, "Có topping")}; texts are trimmed and empty ones are null. Sizes left out are deleted (old orders keep their names), new ones added, prices changed: the price log''s trigger writes one row per real change with who and when (price_changes in the answer), none for an unchanged price. A new item goes to the end of its group, an item moved to another group to the end of that one. Idempotent: the same item again answers saved with replayed; otherwise p_expected_version must be the item''s version (0 for a new one) or the answer is conflict with the current item. Refusals: item_unknown (an id of another brand, or a version for an item that does not exist), archived, group_unknown, option_group_unknown, size_unknown (a size of another item), restricted (an alcohol item cannot be on sale), photo_missing. Answers {state saved | refused | conflict, refusal, replayed, item, price_changes, menu_version}; owners and managers with every store of the brand (42501 otherwise); 22023 for a malformed request';

-- 5. Archive an item ("Xóa món") ---------------------------------------------------------------------------------------

create function app.manager_archive_menu_item(p_item_id uuid, p_expected_version integer, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_item public.menu_items;
  v_brand public.brands;
begin
  if p_item_id is null or p_expected_version is null or p_expected_version < 1 then
    raise exception '"Xóa món" names an item and the version it read' using errcode = '22023';
  end if;
  select i.* into v_item from public.menu_items i where i.id = p_item_id;
  if v_item.id is null then
    raise exception 'only an owner or manager with every store of the brand edits its menu' using errcode = '42501';
  end if;
  v_brand := app.menu_editor_brand(v_item.brand_id);
  select i.* into v_item from public.menu_items i where i.id = p_item_id for update;
  if v_item.archived_at is not null then
    return app.menu_save_answer('archived', null, true, 'item', app.menu_editor_item_json(v_item.id), v_brand.id);
  end if;
  if v_item.version <> p_expected_version then
    return app.menu_save_answer('conflict', 'conflict', false, 'item', app.menu_editor_item_json(v_item.id), v_brand.id);
  end if;
  update public.menu_items i
  set archived_at = p_at, archived_by = v_uid, version = i.version + 1
  where i.id = v_item.id;
  return app.menu_save_answer('archived', null, false, 'item', app.menu_editor_item_json(v_item.id), v_brand.id);
end;
$$;

comment on function app.manager_archive_menu_item(uuid, integer, timestamptz) is '"Xóa món" (ADR-080, screen 26): archives an item, never deletes it: it leaves the counter''s order taking and Món tab, the customer menu and favourites, and the editor''s list (archived_items in manager_menu), can no longer be ordered (item_unavailable with removed_items) or saved (archived), and old orders, reports and the price log keep its names; it cannot be undone here. Records who and when. A second call is a replay; another version is conflict. Answers {state archived | conflict, refusal, replayed, item, menu_version}; owners and managers with every store of the brand (42501 otherwise, the same for an unknown item); 22023 without an item or a version of at least 1';

-- 6. Save a group ----------------------------------------------------------------------------------------------------------

create function app.manager_save_menu_group(p_group jsonb, p_expected_version integer, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id uuid;
  v_brand_id uuid;
  v_state jsonb;
  v_brand public.brands;
  v_group public.menu_categories;
  v_sort integer;
begin
  if p_expected_version is null or p_expected_version < 0 then
    raise exception 'a save names the version of the group it read (0 for a new group)' using errcode = '22023';
  end if;
  perform app.menu_input_keys(p_group, 'a group', array['id', 'brand_id', 'name', 'name_en', 'subtitle_vi', 'subtitle_en', 'tagline_vi', 'tagline_en',
    'in_app', 'visible']);
  v_id := app.menu_input_uuid(p_group -> 'id', 'id');
  v_brand_id := app.menu_input_uuid(p_group -> 'brand_id', 'brand_id');
  v_state := jsonb_build_object(
    'name', app.menu_input_text(p_group -> 'name', 'name', 40, true),
    'name_en', app.menu_input_text(p_group -> 'name_en', 'name_en', 40, false),
    'subtitle_vi', app.menu_input_text(p_group -> 'subtitle_vi', 'subtitle_vi', 60, false),
    'subtitle_en', app.menu_input_text(p_group -> 'subtitle_en', 'subtitle_en', 60, false),
    'tagline_vi', app.menu_input_text(p_group -> 'tagline_vi', 'tagline_vi', 120, false),
    'tagline_en', app.menu_input_text(p_group -> 'tagline_en', 'tagline_en', 120, false),
    'in_app', app.menu_input_bool(p_group -> 'in_app', 'in_app'),
    'visible', app.menu_input_bool(p_group -> 'visible', 'visible'));

  v_brand := app.menu_editor_brand(v_brand_id);
  select c.* into v_group from public.menu_categories c where c.id = v_id for update;
  if (v_group.id is not null and v_group.brand_id <> v_brand.id) or (v_group.id is null and p_expected_version <> 0) then
    return app.menu_save_answer('refused', 'group_unknown', false, 'group', null, v_brand.id);
  end if;
  if v_group.id is not null and app.menu_group_state(v_group.id) = v_state then
    return app.menu_save_answer('saved', null, true, 'group', app.menu_editor_group_json(v_group.id), v_brand.id);
  end if;
  if coalesce(v_group.version, 0) <> p_expected_version then
    return app.menu_save_answer('conflict', 'conflict', false, 'group', app.menu_editor_group_json(v_group.id), v_brand.id);
  end if;
  if v_group.id is null then
    select least(coalesce(max(c.sort_order), 0) + 10, 100000) into v_sort from public.menu_categories c where c.brand_id = v_brand.id;
    insert into public.menu_categories (id, tenant_id, brand_id, name, name_en, subtitle_vi, subtitle_en, tagline_vi, tagline_en, in_app, visible,
      sort_order, created_by, updated_by)
    values (v_id, v_brand.tenant_id, v_brand.id, v_state ->> 'name', v_state ->> 'name_en', v_state ->> 'subtitle_vi', v_state ->> 'subtitle_en',
      v_state ->> 'tagline_vi', v_state ->> 'tagline_en', (v_state ->> 'in_app')::boolean, (v_state ->> 'visible')::boolean, v_sort, v_uid, v_uid);
  else
    update public.menu_categories c
    set name = v_state ->> 'name', name_en = v_state ->> 'name_en', subtitle_vi = v_state ->> 'subtitle_vi', subtitle_en = v_state ->> 'subtitle_en',
        tagline_vi = v_state ->> 'tagline_vi', tagline_en = v_state ->> 'tagline_en', in_app = (v_state ->> 'in_app')::boolean,
        visible = (v_state ->> 'visible')::boolean, version = c.version + 1
    where c.id = v_id;
  end if;
  return app.menu_save_answer('saved', null, false, 'group', app.menu_editor_group_json(v_id), v_brand.id);
end;
$$;

comment on function app.manager_save_menu_group(jsonb, integer, timestamptz) is '"Lưu nhóm" (ADR-080, screen 18) and "Thêm nhóm": {id (the editor makes it for a new group), brand_id, name (1 to 40), name_en (at most 40), subtitle_vi and subtitle_en ("Dòng phụ", at most 60), tagline_vi and tagline_en ("Câu chào", at most 120), in_app ("Hiện trên ứng dụng": false hides the whole group from the customer app only), visible (false hides it everywhere)}; texts trimmed, empty ones null; a new group goes last. Idempotent: the same group again answers saved with replayed; otherwise p_expected_version must be the group''s version (0 for a new one) or the answer is conflict with the current group. Refusal group_unknown (an id of another brand, or a version for a group that does not exist). Answers {state saved | refused | conflict, refusal, replayed, group, menu_version}; owners and managers with every store of the brand (42501 otherwise); 22023 for a malformed request';

-- 7. Reorder groups, items within a group, toppings within a topping group ------------------------------------------------

create function app.manager_reorder_menu(p_brand_id uuid, p_kind text, p_parent_id uuid, p_seen uuid[], p_order uuid[], p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_brand public.brands;
  v_current uuid[];
begin
  if p_brand_id is null or p_kind is null or p_kind not in ('groups', 'items', 'options') or ((p_kind = 'groups') <> (p_parent_id is null)) then
    raise exception 'a reorder names the brand, the kind (groups, items, options) and, for items and options, their group' using errcode = '22023';
  end if;
  if p_seen is null or p_order is null or cardinality(p_order) not between 1 and 500 or cardinality(p_seen) <> cardinality(p_order)
     or array_position(p_order, null) is not null or array_position(p_seen, null) is not null
     or cardinality(p_order) <> (select count(distinct x) from unnest(p_order) as x)
     or not (p_seen @> p_order and p_order @> p_seen) then
    raise exception 'a reorder sends the order it saw and the new order: the same 1 to 500 ids, each once' using errcode = '22023';
  end if;

  v_brand := app.menu_editor_brand(p_brand_id);
  if p_kind = 'items' and not exists (select 1 from public.menu_categories c where c.id = p_parent_id and c.brand_id = v_brand.id) then
    return app.menu_save_answer('refused', 'parent_unknown', false, 'order', null, v_brand.id);
  end if;
  if p_kind = 'options' and not exists (select 1 from public.menu_option_groups g where g.id = p_parent_id and g.brand_id = v_brand.id) then
    return app.menu_save_answer('refused', 'parent_unknown', false, 'order', null, v_brand.id);
  end if;
  v_current := case p_kind
    when 'groups' then array(select c.id from public.menu_categories c where c.brand_id = v_brand.id order by c.sort_order, c.name, c.id)
    when 'items' then array(select i.id from public.menu_items i where i.category_id = p_parent_id and i.archived_at is null order by i.sort_order, i.name, i.id)
    else array(select o.id from public.menu_options o where o.group_id = p_parent_id order by o.sort_order, o.name, o.id)
  end;
  if v_current = p_order then
    return app.menu_save_answer('reordered', null, true, 'order', to_jsonb(v_current), v_brand.id);
  end if;
  -- what the editor saw must still be the order: an item added, archived or moved meanwhile is a conflict
  if v_current is distinct from p_seen then
    return app.menu_save_answer('conflict', 'conflict', false, 'order', to_jsonb(v_current), v_brand.id);
  end if;
  if p_kind = 'groups' then
    update public.menu_categories c set sort_order = 10 * x.n
    from unnest(p_order) with ordinality as x (id, n) where c.id = x.id and c.sort_order <> 10 * x.n;
  elsif p_kind = 'items' then
    update public.menu_items i set sort_order = 10 * x.n
    from unnest(p_order) with ordinality as x (id, n) where i.id = x.id and i.sort_order <> 10 * x.n;
  else
    update public.menu_options o set sort_order = 10 * x.n
    from unnest(p_order) with ordinality as x (id, n) where o.id = x.id and o.sort_order <> 10 * x.n;
  end if;
  return app.menu_save_answer('reordered', null, false, 'order', to_jsonb(p_order), v_brand.id);
end;
$$;

comment on function app.manager_reorder_menu(uuid, text, uuid, uuid[], uuid[], timestamptz) is 'drag and drop, the keyboard path and "Lên" / "Xuống" (ADR-080, screens 16 to 18, 24): puts the groups of a brand (p_kind groups, no parent), the items of a group that are not archived (items, parent the group) or the toppings of a topping group (options, parent the group) in p_order, the order the customer then sees; p_seen is the order the editor read, which must still be the current one (conflict with the current order otherwise: an item added, archived or moved meanwhile), and the current order already being p_order is a replay. The order is the version: no row''s version moves. Refusal parent_unknown. Answers {state reordered | refused | conflict, refusal, replayed, order, menu_version}; owners and managers with every store of the brand (42501 otherwise); 22023 for another kind, a parent given or missing against the kind, or lists that are not the same 1 to 500 ids each once';

-- 8. Save a topping group -----------------------------------------------------------------------------------------------

create function app.manager_save_toppings(p_group jsonb, p_expected_version integer, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id uuid;
  v_brand_id uuid;
  v_name text;
  v_name_en text;
  v_min numeric;
  v_max numeric;
  v_options jsonb := '[]'::jsonb;
  v_option jsonb;
  v_n integer;
  v_option_ids uuid[] := '{}'::uuid[];
  v_items uuid[];
  v_state jsonb;
  v_brand public.brands;
  v_group public.menu_option_groups;
  v_sort integer;
  v_log_from bigint;
  v_old_items uuid[];
  v_changed_items uuid[];
begin
  if p_expected_version is null or p_expected_version < 0 then
    raise exception 'a save names the version of the topping group it read (0 for a new one)' using errcode = '22023';
  end if;
  perform app.menu_input_keys(p_group, 'a topping group', array['id', 'brand_id', 'name', 'name_en', 'min_select', 'max_select', 'options', 'item_ids']);
  v_id := app.menu_input_uuid(p_group -> 'id', 'id');
  v_brand_id := app.menu_input_uuid(p_group -> 'brand_id', 'brand_id');
  v_name := app.menu_input_text(p_group -> 'name', 'name', 40, true);
  v_name_en := app.menu_input_text(p_group -> 'name_en', 'name_en', 40, false);
  v_min := app.menu_input_whole(p_group -> 'min_select', 'min_select', 0, 20);
  v_max := app.menu_input_whole(p_group -> 'max_select', 'max_select', 1, 20);
  if v_min > v_max then
    raise exception 'min_select is at most max_select' using errcode = '22023';
  end if;
  if jsonb_typeof(p_group -> 'options') is distinct from 'array' or jsonb_array_length(p_group -> 'options') > 50 then
    raise exception 'a topping group has 0 to 50 toppings' using errcode = '22023';
  end if;
  for v_option, v_n in select o.v, o.n from jsonb_array_elements(p_group -> 'options') with ordinality as o (v, n) loop
    perform app.menu_input_keys(v_option, 'a topping', array['id', 'name', 'name_en', 'price', 'active']);
    v_option_ids := v_option_ids || app.menu_input_uuid(v_option -> 'id', 'topping id');
    v_options := v_options || jsonb_build_array(jsonb_build_object(
      'id', v_option_ids[v_n],
      'name', app.menu_input_text(v_option -> 'name', 'topping name', 40, true),
      'name_en', app.menu_input_text(v_option -> 'name_en', 'topping name_en', 40, false),
      'price', app.menu_input_whole(v_option -> 'price', 'topping price', 0, 1000000)::bigint,
      'active', app.menu_input_bool(v_option -> 'active', 'topping active')));
  end loop;
  if cardinality(v_option_ids) <> (select count(distinct x) from unnest(v_option_ids) as x) then
    raise exception 'each topping has its own id' using errcode = '22023';
  end if;
  if (select count(distinct lower(o.v ->> 'name')) from jsonb_array_elements(v_options) as o (v)) <> jsonb_array_length(v_options) then
    raise exception 'two toppings of a group have two names (in any case)' using errcode = '22023';
  end if;
  v_items := array(select x from unnest(app.menu_input_uuids(p_group -> 'item_ids', 'item_ids', 0, 1000)) as x order by x);
  v_state := jsonb_build_object('name', v_name, 'name_en', v_name_en, 'min_select', v_min::integer, 'max_select', v_max::integer,
    'options', v_options, 'item_ids', to_jsonb(v_items));

  v_brand := app.menu_editor_brand(v_brand_id);
  select g.* into v_group from public.menu_option_groups g where g.id = v_id for update;
  if (v_group.id is not null and v_group.brand_id <> v_brand.id) or (v_group.id is null and p_expected_version <> 0) then
    return app.menu_save_answer('refused', 'group_unknown', false, 'toppings', null, v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  if v_group.id is not null and app.menu_toppings_state(v_group.id) = v_state then
    return app.menu_save_answer('saved', null, true, 'toppings', app.menu_editor_toppings_json(v_group.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  if coalesce(v_group.version, 0) <> p_expected_version then
    return app.menu_save_answer('conflict', 'conflict', false, 'toppings', app.menu_editor_toppings_json(v_group.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  if exists (select 1 from public.menu_options o where o.id = any (v_option_ids) and o.group_id <> v_id) then
    return app.menu_save_answer('refused', 'option_unknown', false, 'toppings', app.menu_editor_toppings_json(v_group.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;
  if exists (select 1 from unnest(v_items) as x where not exists (
       select 1 from public.menu_items i where i.id = x and i.brand_id = v_brand.id and i.archived_at is null)) then
    return app.menu_save_answer('refused', 'item_unknown', false, 'toppings', app.menu_editor_toppings_json(v_group.id), v_brand.id, jsonb_build_object('price_changes', '[]'::jsonb));
  end if;

  select coalesce(max(c.id), 0) into v_log_from from public.menu_price_changes c;
  if v_group.id is null then
    select least(coalesce(max(g.sort_order), 0) + 10, 100000) into v_sort from public.menu_option_groups g where g.brand_id = v_brand.id;
    insert into public.menu_option_groups (id, tenant_id, brand_id, name, name_en, min_select, max_select, sort_order, created_by, updated_by)
    values (v_id, v_brand.tenant_id, v_brand.id, v_name, v_name_en, v_min::integer, v_max::integer, v_sort, v_uid, v_uid)
    returning * into v_group;
  else
    update public.menu_option_groups g
    set name = v_name, name_en = v_name_en, min_select = v_min::integer, max_select = v_max::integer, version = g.version + 1
    where g.id = v_id
    returning g.* into v_group;
  end if;

  -- toppings: those left out go; those whose name changes are parked under a unique name first (a swap of two names
  -- never meets the unique index half way); then each is written in order; the price log's trigger logs real changes
  delete from public.menu_options o where o.group_id = v_id and not (o.id = any (v_option_ids));
  update public.menu_options o
  set name = 'tmp-' || left(md5(o.id::text), 16)
  from jsonb_array_elements(v_options) as x (v)
  where o.group_id = v_id and o.id = (x.v ->> 'id')::uuid and lower(o.name) is distinct from lower(x.v ->> 'name');
  for v_option, v_n in select o.v, o.n from jsonb_array_elements(v_options) with ordinality as o (v, n) loop
    if exists (select 1 from public.menu_options o where o.id = (v_option ->> 'id')::uuid) then
      update public.menu_options o
      set name = v_option ->> 'name', name_en = v_option ->> 'name_en', price_delta = (v_option ->> 'price')::numeric,
          active = (v_option ->> 'active')::boolean, sort_order = 10 * v_n
      where o.id = (v_option ->> 'id')::uuid
        and (o.name is distinct from (v_option ->> 'name') or o.name_en is distinct from (v_option ->> 'name_en')
             or o.price_delta <> (v_option ->> 'price')::numeric or o.active <> (v_option ->> 'active')::boolean or o.sort_order <> 10 * v_n);
    else
      insert into public.menu_options (id, tenant_id, brand_id, group_id, name, name_en, price_delta, sort_order, is_default, active, created_by, updated_by)
      values ((v_option ->> 'id')::uuid, v_brand.tenant_id, v_brand.id, v_id, v_option ->> 'name', v_option ->> 'name_en', (v_option ->> 'price')::numeric,
        10 * v_n, false, (v_option ->> 'active')::boolean, v_uid, v_uid);
    end if;
  end loop;

  -- "Món có topping": exactly these items (not archived) offer the group; an item whose link changes moves its version,
  -- so an item editor holding the old "Có topping" is refused as a conflict; links of archived items are left alone
  select coalesce(array_agg(l.item_id), '{}'::uuid[]) into v_old_items
  from public.menu_item_option_groups l join public.menu_items i on i.id = l.item_id and i.archived_at is null
  where l.group_id = v_id;
  v_changed_items := array(
    select x from unnest(v_old_items) as x where not (x = any (v_items))
    union
    select x from unnest(v_items) as x where not (x = any (v_old_items))
  );
  delete from public.menu_item_option_groups l where l.group_id = v_id and l.item_id = any (v_old_items) and not (l.item_id = any (v_items));
  insert into public.menu_item_option_groups (tenant_id, brand_id, item_id, group_id, sort_order)
  select v_brand.tenant_id, v_brand.id, x, v_id, v_group.sort_order
  from unnest(v_items) as x
  where not (x = any (v_old_items))
  on conflict (item_id, group_id) do nothing;
  update public.menu_items i set version = i.version + 1 where i.id = any (v_changed_items);

  return app.menu_save_answer('saved', null, false, 'toppings', app.menu_editor_toppings_json(v_id), v_brand.id,
    jsonb_build_object('price_changes', app.menu_price_changes_since(v_brand.id, v_log_from, null, v_id)));
end;
$$;

comment on function app.manager_save_toppings(jsonb, integer, timestamptz) is 'the Topping tab (ADR-080, screens 24 and 25): one call writes a topping (option) group: {id (the editor makes it for a new group), brand_id, name (1 to 40), name_en, min_select (0 to 20), max_select ("Mỗi ly chọn tối đa", 1 to 20, at least min_select), options (0 to 50 in order: {id, name (1 to 40, distinct in any case), name_en, price (0 to 1,000,000 whole đồng), active ("Đang bán")}), item_ids (0 to 1,000 items not archived that offer the group, "Món có topping")}. Toppings left out are deleted (old orders keep their names), new ones added, amounts changed with one price log row per real change (price_changes); an item whose link changes moves its version. Idempotent: the same group again answers saved with replayed; otherwise p_expected_version must be the group''s version (0 for a new one) or the answer is conflict with the current group. Refusals: group_unknown, option_unknown (a topping of another group), item_unknown (not an item of the brand, or archived). Answers {state saved | refused | conflict, refusal, replayed, toppings, price_changes, menu_version}; owners and managers with every store of the brand (42501 otherwise); 22023 for a malformed request';

-- 9. The editor's reads ---------------------------------------------------------------------------------------------------

create function app.manager_menu(p_store_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager']::public.tenant_role[]);
  v_brand public.brands := app.store_offer_brand(v_store.id);
begin
  if v_brand.id is null then
    return jsonb_build_object('store_id', v_store.id, 'brand_id', null, 'can_edit', false, 'menu_version', 0, 'groups', '[]'::jsonb, 'items', '[]'::jsonb,
      'option_groups', '[]'::jsonb, 'archived_items', '[]'::jsonb, 'counts', jsonb_build_object('items', 0, 'toppings', 0));
  end if;
  return jsonb_build_object(
    'store_id', v_store.id,
    'brand_id', v_brand.id,
    'can_edit', app.brand_in_scope(v_brand.tenant_id, v_brand.id, array['owner', 'manager']::public.tenant_role[]),
    'menu_version', app.menu_version(v_brand.id),
    'groups', coalesce((
      select jsonb_agg(app.menu_editor_group_json(c.id) order by c.sort_order, c.name, c.id)
      from public.menu_categories c where c.brand_id = v_brand.id
    ), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(app.menu_editor_item_json(i.id) order by c.sort_order, c.name, c.id, i.sort_order, i.name, i.id)
      from public.menu_items i join public.menu_categories c on c.id = i.category_id
      where i.brand_id = v_brand.id and i.archived_at is null
    ), '[]'::jsonb),
    'option_groups', coalesce((
      select jsonb_agg(app.menu_editor_toppings_json(g.id) order by g.sort_order, g.name, g.id)
      from public.menu_option_groups g where g.brand_id = v_brand.id
    ), '[]'::jsonb),
    'archived_items', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'category_id', i.category_id, 'name', i.name, 'name_en', i.name_en, 'archived_at', i.archived_at,
          'archived_by', i.archived_by, 'archived_by_name', app.offer_person_name(i.tenant_id, i.archived_by))
        order by i.archived_at desc, i.id)
      from public.menu_items i where i.brand_id = v_brand.id and i.archived_at is not null
    ), '[]'::jsonb),
    'counts', jsonb_build_object(
      'items', (select count(*) from public.menu_items i where i.brand_id = v_brand.id and i.archived_at is null and not i.restricted),
      'toppings', (select count(*) from public.menu_options o where o.brand_id = v_brand.id)
    )
  );
end;
$$;

comment on function app.manager_menu(uuid, timestamptz) is 'Quản lý → "Thực đơn và giá" (ADR-080, screens 16 to 26): the whole menu of the brand of the store (app.store_offer_brand) as the editor reads it, in the order customers see: groups (app.menu_editor_group_json), items not archived (app.menu_editor_item_json, restricted ones flagged), topping groups (app.menu_editor_toppings_json), archived_items (id, group, names, when and by whom: "Xóa món" history), counts {items (not archived, not restricted), toppings}, the menu version and can_edit (whether the caller may save: an owner or manager with every store of the brand); a store of no brand answers an empty menu. Owners and managers whose scope holds the store (42501 otherwise, the same for an unknown store); writes nothing';

create function app.manager_menu_price_log(p_store_id uuid, p_before bigint default null, p_limit integer default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
  v_brand public.brands;
  v_entries jsonb;
begin
  if p_limit is null or p_limit not between 1 and 200 or (p_before is not null and p_before < 1) then
    raise exception 'a page of the price log holds 1 to 200 rows, before a positive id' using errcode = '22023';
  end if;
  v_store := app.counter_store(p_store_id, array['owner', 'manager']::public.tenant_role[]);
  v_brand := app.store_offer_brand(v_store.id);
  select coalesce(jsonb_agg(app.menu_price_change_json(x) order by x.id desc), '[]'::jsonb) into v_entries
  from (
    select c.* from public.menu_price_changes c
    where c.brand_id = v_brand.id and (p_before is null or c.id < p_before)
    order by c.id desc
    limit p_limit
  ) x;
  return jsonb_build_object(
    'store_id', v_store.id,
    'brand_id', v_brand.id,
    'entries', v_entries,
    'next_before', case when jsonb_array_length(v_entries) = p_limit then (v_entries -> (p_limit - 1) ->> 'id')::bigint end
  );
end;
$$;

comment on function app.manager_menu_price_log(uuid, bigint, integer) is '"Nhật ký giá" (ADR-080, screen 23): the price log of the brand of the store, newest first, p_limit rows (1 to 200, 50 by default) before the id p_before, each as app.menu_price_change_json, and next_before for the next page (null at the end). Owners and managers whose scope holds the store (42501 otherwise); 22023 for a limit or a cursor out of bounds';

-- 10. Public wrappers ----------------------------------------------------------------------------------------------------

create function public.manager_menu(p_store uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.manager_menu(p_store, now()); $$;
comment on function public.manager_menu(uuid) is 'RPC for the counter web app (Quản lý → Thực đơn và giá): app.manager_menu';

create function public.manager_menu_price_log(p_store uuid, p_before bigint default null, p_limit integer default 50)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.manager_menu_price_log(p_store, p_before, p_limit); $$;
comment on function public.manager_menu_price_log(uuid, bigint, integer) is 'RPC for the counter web app ("Nhật ký giá"): app.manager_menu_price_log';

create function public.manager_save_menu_item(p_item jsonb, p_expected_version integer)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_save_menu_item(p_item, p_expected_version, now()); $$;
comment on function public.manager_save_menu_item(jsonb, integer) is 'RPC for the counter web app (the item editor): app.manager_save_menu_item at the current time';

create function public.manager_archive_menu_item(p_item uuid, p_expected_version integer)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_archive_menu_item(p_item, p_expected_version, now()); $$;
comment on function public.manager_archive_menu_item(uuid, integer) is 'RPC for the counter web app ("Xóa món"): app.manager_archive_menu_item at the current time';

create function public.manager_save_menu_group(p_group jsonb, p_expected_version integer)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_save_menu_group(p_group, p_expected_version, now()); $$;
comment on function public.manager_save_menu_group(jsonb, integer) is 'RPC for the counter web app (the group sheet): app.manager_save_menu_group at the current time';

create function public.manager_reorder_menu(p_brand uuid, p_kind text, p_parent uuid, p_seen uuid[], p_order uuid[])
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_reorder_menu(p_brand, p_kind, p_parent, p_seen, p_order, now()); $$;
comment on function public.manager_reorder_menu(uuid, text, uuid, uuid[], uuid[]) is 'RPC for the counter web app (drag and drop, Lên / Xuống): app.manager_reorder_menu at the current time';

create function public.manager_save_toppings(p_group jsonb, p_expected_version integer)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_save_toppings(p_group, p_expected_version, now()); $$;
comment on function public.manager_save_toppings(jsonb, integer) is 'RPC for the counter web app (the Topping tab): app.manager_save_toppings at the current time';

-- 11. The functions are the only write path: the direct writes of the menu close ------------------------------------------

do $$
declare
  v_table text;
begin
  foreach v_table in array array['menu_categories', 'menu_items', 'menu_item_sizes', 'menu_option_groups', 'menu_options', 'menu_item_option_groups'] loop
    execute format('drop policy %I on public.%I', v_table || '_insert', v_table);
    execute format('drop policy %I on public.%I', v_table || '_update', v_table);
    execute format('drop policy %I on public.%I', v_table || '_delete', v_table);
    execute format('revoke insert, update, delete on public.%I from authenticated', v_table);
  end loop;
end;
$$;

comment on table public.menu_items is 'an item of a brand''s menu (ADR-060, ADR-080): names and descriptions in Vietnamese and English, photo, marks, order, whether it is on sale (visible), shown in the customer app (in_app), archived ("Xóa món", never deleted), restricted (alcohol: never visible), whether it counts for stamps (a drink) and the order types it is offered for; its prices are its sizes; written only through the editor functions and the one-time import';
comment on table public.menu_categories is 'the groups of a brand''s menu in order, with names, subtitles and taglines in both languages; hidden ones (visible) hide their items everywhere, in_app false only from the customer app; written only through the editor functions and the one-time import';

-- 12. Grants --------------------------------------------------------------------------------------------------------------

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in (
        'menu_input_keys', 'menu_input_uuid', 'menu_input_text', 'menu_input_description', 'menu_input_bool', 'menu_input_whole', 'menu_input_uuids',
        'menu_labels_sorted', 'menu_item_state', 'menu_editor_item_json', 'menu_group_state', 'menu_editor_group_json', 'menu_toppings_state',
        'menu_editor_toppings_json', 'menu_price_change_json', 'menu_price_changes_since', 'menu_editor_brand', 'menu_save_answer',
        'manager_save_menu_item', 'manager_archive_menu_item', 'manager_save_menu_group', 'manager_reorder_menu', 'manager_save_toppings',
        'manager_menu', 'manager_menu_price_log'
      )
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.manager_menu(uuid), public.manager_menu_price_log(uuid, bigint, integer), public.manager_save_menu_item(jsonb, integer),
  public.manager_archive_menu_item(uuid, integer), public.manager_save_menu_group(jsonb, integer),
  public.manager_reorder_menu(uuid, text, uuid, uuid[], uuid[]), public.manager_save_toppings(jsonb, integer)
  from public, anon, service_role;
grant execute on function public.manager_menu(uuid), public.manager_menu_price_log(uuid, bigint, integer), public.manager_save_menu_item(jsonb, integer),
  public.manager_archive_menu_item(uuid, integer), public.manager_save_menu_group(jsonb, integer),
  public.manager_reorder_menu(uuid, text, uuid, uuid[], uuid[]), public.manager_save_toppings(jsonb, integer)
  to authenticated;
