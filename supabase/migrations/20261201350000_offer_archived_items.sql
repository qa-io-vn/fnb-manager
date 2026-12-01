-- An archived item ("Xóa món", ADR-080) is never an offer's item (security review of the menu editor, 2026-12-01).
-- Before, Quản lý → Ưu đãi listed archived items among the form's choices, manager_create_offer and the coupon guard
-- took their ids, and the voucher of an offer whose gift had been archived still read usable and named the item,
-- though the customer menu, the cart check and placement refuse it as removed, so the voucher could never be used.
--
-- 1. No new offer names an archived item: manager_offers' menu leaves archived items out, manager_create_offer answers
--    not_in_menu for one in items or excluded, and a new trigger on coupons refuses (22023) an archived item that any
--    writer adds to an offer's reward or excluded items. An item an offer named before its archive is left as it is:
--    the offer is never rewritten, writing its lists again passes, and it can still be approved or switched.
-- 2. The archive is not refused (the owner's "Xóa món" goes through whatever offer names the item; S13 cannot end an
--    offer, so a refusal could block it for good). A voucher whose offer names reward items and has none left on the
--    menu reads unavailable in C13 (app.offer_voucher_state, so it is listed after the usable ones and "Dùng ngay" is
--    gone) and the cart check and placement answer voucher_unavailable for it (app.order_voucher_terms) instead of
--    voucher_not_applicable. A voucher with a reward item left stays usable for it. A voucher lists only the items
--    still on the menu, or, when none is left, those it gave, so its card still says what it was; its excluded items
--    leave out archived ones. The managers' offer (app.manager_offer_json) still names every item, archived included.
-- Only the archive counts: "Đang bán" off, "Hiện trên ứng dụng" off and sold out are temporary, as before.

-- 1. The helper ----------------------------------------------------------------------------------------------------------

create function app.offer_items_archived(p_coupon public.coupons)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_coupon.reward_menu_item_ids is not null
    and not exists (
      select 1 from public.menu_items i
      where i.id = any (p_coupon.reward_menu_item_ids) and i.archived_at is null
    );
$$;

comment on function app.offer_items_archived(public.coupons) is 'whether a native offer names reward items and every one of them is archived ("Xóa món", ADR-080), so none can be ordered again and its vouchers can never be used; false for an offer of the whole order (no reward items)';

-- 2. No writer names an archived item ------------------------------------------------------------------------------------

create function app.guard_coupon_archived_items()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reward_before uuid[] := '{}';
  v_excluded_before uuid[] := '{}';
begin
  if new.brand_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    v_reward_before := coalesce(old.reward_menu_item_ids, '{}'::uuid[]);
    v_excluded_before := coalesce(old.excluded_menu_item_ids, '{}'::uuid[]);
  end if;
  if exists (
    select 1
    from (
      select u.id from unnest(coalesce(new.reward_menu_item_ids, '{}'::uuid[])) as u (id) where not (u.id = any (v_reward_before))
      union all
      select u.id from unnest(coalesce(new.excluded_menu_item_ids, '{}'::uuid[])) as u (id) where not (u.id = any (v_excluded_before))
    ) added
    join public.menu_items i on i.id = added.id
    where i.archived_at is not null
  ) then
    raise exception 'an archived menu item ("Xóa món") is never named by an offer' using errcode = '22023';
  end if;
  return new;
end;
$$;

comment on function app.guard_coupon_archived_items() is 'trigger on coupons, for every writer: a native offer never names an archived menu item ("Xóa món", ADR-080) it did not name before, as a reward or as an excluded item (22023); an item named before its archive stays, so the offer is never rewritten and can still be approved or switched';

create trigger coupons_check_archived_items
before insert or update of reward_menu_item_ids, excluded_menu_item_ids on public.coupons
for each row execute function app.guard_coupon_archived_items();

-- app.manager_offers: as before (20261201250000_display_names), with the form's menu leaving archived items out
CREATE OR REPLACE FUNCTION app.manager_offers(p_store_id uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_store public.stores;
  v_brand public.brands;
  v_tenant public.tenants;
  v_today date;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  if v_store.id is null or (select auth.uid()) is null
     or not app.has_store_scope(v_store.tenant_id, null, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only owners and managers with every store manage the brand''s offers' using errcode = '42501';
  end if;
  v_brand := app.store_offer_brand(v_store.id);
  if v_brand.id is null then
    raise exception 'the store belongs to no brand' using errcode = '22023';
  end if;
  select t.* into v_tenant from public.tenants t where t.id = v_store.tenant_id;
  v_today := (p_at at time zone v_tenant.timezone)::date;
  return jsonb_build_object(
    'now', p_at,
    'today', to_char(v_today, 'YYYY-MM-DD'),
    'brand', jsonb_build_object('id', v_brand.id, 'name', v_brand.display_name),
    'may_approve', app.has_store_scope(v_store.tenant_id, null, array['owner']::public.tenant_role[]),
    'cap_percent', round(coalesce(app.promotion_discount_cap(v_tenant.country_code, v_today, null), 1) * 100)::integer,
    'weekly_cap', coalesce((app.effective_channel_policy(v_store.tenant_id, 'zalo_zbs', 'advertising')).max_per_week, 2),
    'counts', (
      select jsonb_build_object(
        'running', count(*) filter (where app.manager_offer_state(c, v_today) = 'running'),
        'draft', count(*) filter (where app.manager_offer_state(c, v_today) = 'draft'),
        'off', count(*) filter (where app.manager_offer_state(c, v_today) = 'off'),
        'expired', count(*) filter (where app.manager_offer_state(c, v_today) = 'expired'))
      from public.coupons c
      where c.brand_id = v_brand.id
    ),
    'stores', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', app.store_name(s)) order by u.n)
      from unnest(v_brand.store_ids) with ordinality as u (id, n)
      join public.stores s on s.id = u.id
    ), '[]'::jsonb),
    'menu', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'category', k.name) order by k.sort_order, k.id, i.sort_order, i.id)
      from public.menu_items i
      join public.menu_categories k on k.id = i.category_id
      where i.brand_id = v_brand.id and not i.restricted and i.archived_at is null
    ), '[]'::jsonb),
    'offers', coalesce((
      select jsonb_agg(app.manager_offer_json(x.offer, p_at) order by x.rank, x.created_at desc, x.id)
      from (
        select c as offer, c.created_at, c.id,
          case app.manager_offer_state(c, v_today) when 'running' then 0 when 'draft' then 1 when 'off' then 2 else 3 end as rank
        from public.coupons c
        where c.brand_id = v_brand.id
        order by rank, c.created_at desc, c.id
        limit 200
      ) x
    ), '[]'::jsonb)
  );
end;
$function$;

comment on function app.manager_offers(uuid, timestamptz) is 'S13 "Ưu đãi" (GA-134): the native offers of the store''s brand for owners and managers with every store (42501 otherwise, an unknown store too): {now, today, brand, may_approve (an owner with every store), cap_percent (the legal cap today), weekly_cap (promotional Zalo messages a customer gets in 7 days), counts {running, draft, off, expired} of every offer, stores and menu (the form''s choices; an item archived by "Xóa món" or restricted is not one), offers (app.manager_offer_json; running, then drafts, off and expired, newest first, at most 200)}; 22023 for a store of no brand; writes nothing';

-- app.manager_create_offer: as before (20261129200000_manager_offers), with an archived item not on the menu
CREATE OR REPLACE FUNCTION app.manager_create_offer(p_store_id uuid, p_offer jsonb, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := (select auth.uid());
  v_store public.stores;
  v_brand public.brands;
  v_tenant public.tenants;
  v_today date;
  v_locked timestamptz;
  v_request uuid;
  v_key text;
  v_coupon public.coupons;
  v_cap numeric;
  v_name text;
  v_description text;
  v_kind text;
  v_percent bigint;
  v_amount bigint;
  v_max bigint;
  v_min bigint := 0;
  v_items uuid[];
  v_excluded uuid[] := '{}';
  v_from date;
  v_until date;
  v_days bigint := 30;
  v_per bigint;
  v_window jsonb;
  v_wdays smallint[];
  v_wfrom time;
  v_wto time;
  v_stores uuid[];
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  if v_store.id is null or v_uid is null
     or not app.has_store_scope(v_store.tenant_id, null, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only owners and managers with every store draft the brand''s offers' using errcode = '42501';
  end if;
  if p_offer is null or jsonb_typeof(p_offer) <> 'object' then
    raise exception 'an offer is a JSON object' using errcode = '22023';
  end if;
  v_request := app.checkout_uuid(p_offer ->> 'request_id');
  if v_request is null then
    raise exception 'an offer names its request_id (a UUID), so a second tap answers the first draft' using errcode = '22023';
  end if;
  v_brand := app.store_offer_brand(v_store.id);
  if v_brand.id is null then
    raise exception 'the store belongs to no brand' using errcode = '22023';
  end if;
  select t.* into v_tenant from public.tenants t where t.id = v_store.tenant_id;
  v_today := (p_at at time zone v_tenant.timezone)::date;

  v_locked := app.code_attempt_gate('manager_offer_write', v_store.tenant_id, null, v_uid, p_at);
  if v_locked is not null then
    return app.offer_refused('rate_limited', null, v_locked);
  end if;
  -- one request id, one draft: a second tap answers the draft the first made (not counted again)
  v_key := 'offer-' || replace(v_request::text, '-', '');
  select c.* into v_coupon from public.coupons c where c.brand_id = v_brand.id and c.reward_key = v_key;
  if v_coupon.id is not null then
    return jsonb_build_object('state', 'created', 'refusal', null, 'field', null, 'replayed', true, 'retry_at', null,
      'offer', app.manager_offer_json(v_coupon, p_at));
  end if;
  v_locked := app.code_attempt_record('manager_offer_write', v_store.tenant_id, null, v_uid, p_at);

  -- the fields, in the form's order; the first problem is answered with its field
  v_kind := case when jsonb_typeof(p_offer -> 'kind') = 'string' then p_offer ->> 'kind' end;
  if v_kind is null or v_kind not in ('free_item', 'free_upgrade', 'percent_off', 'amount_off') then
    return app.offer_refused('invalid', 'kind');
  end if;
  v_name := case when jsonb_typeof(p_offer -> 'name') = 'string' then btrim(p_offer ->> 'name') end;
  if v_name is null or char_length(v_name) not between 1 and 120 or v_name ~ '[[:cntrl:]]' then
    return app.offer_refused('invalid', 'name');
  end if;
  if p_offer ? 'description' and jsonb_typeof(p_offer -> 'description') <> 'null' then
    if jsonb_typeof(p_offer -> 'description') <> 'string' then
      return app.offer_refused('invalid', 'description');
    end if;
    v_description := nullif(btrim(p_offer ->> 'description'), '');
    if v_description is not null and (char_length(v_description) > 500 or translate(v_description, E'\n', '') ~ '[[:cntrl:]]') then
      return app.offer_refused('invalid', 'description');
    end if;
  end if;

  v_cap := app.promotion_discount_cap(v_tenant.country_code, v_today, null);
  if p_offer ? 'min_bill' and jsonb_typeof(p_offer -> 'min_bill') <> 'null' then
    v_min := app.offer_input_whole(p_offer -> 'min_bill', 0, 100000000);
    if v_min is null then
      return app.offer_refused('invalid', 'min_bill');
    end if;
  end if;
  if v_kind = 'percent_off' then
    v_percent := app.offer_input_whole(p_offer -> 'percent', 1, 100);
    if v_percent is null then
      return app.offer_refused('invalid', 'percent');
    end if;
    if v_cap is not null and v_percent > v_cap * 100 then
      return app.offer_refused('cap', 'percent');
    end if;
    if p_offer ? 'max_amount' and jsonb_typeof(p_offer -> 'max_amount') <> 'null' then
      v_max := app.offer_input_whole(p_offer -> 'max_amount', 1, 100000000);
      if v_max is null then
        return app.offer_refused('invalid', 'max_amount');
      end if;
    end if;
  elsif v_kind = 'amount_off' then
    v_amount := app.offer_input_whole(p_offer -> 'amount', 1, 100000000);
    if v_amount is null then
      return app.offer_refused('invalid', 'amount');
    end if;
    if v_cap is not null and v_min <= 0 then
      return app.offer_refused('min_bill_required', 'min_bill');
    end if;
    if v_cap is not null and v_amount > v_cap * v_min then
      return app.offer_refused('cap', 'amount');
    end if;
  end if;

  if p_offer ? 'items' and jsonb_typeof(p_offer -> 'items') <> 'null' then
    v_items := app.offer_input_uuids(p_offer -> 'items', 50);
    if v_items is null then
      return app.offer_refused('invalid', 'items');
    end if;
    if cardinality(v_items) = 0 then
      v_items := null;
    end if;
  end if;
  if v_items is null and v_kind in ('free_item', 'free_upgrade') then
    return app.offer_refused('items_required', 'items');
  end if;
  if exists (select 1 from unnest(coalesce(v_items, '{}'::uuid[])) as u (id)
             where not exists (select 1 from public.menu_items i where i.id = u.id and i.brand_id = v_brand.id and i.archived_at is null)) then
    return app.offer_refused('not_in_menu', 'items');
  end if;
  if v_kind in ('percent_off', 'amount_off') and p_offer ? 'excluded' and jsonb_typeof(p_offer -> 'excluded') <> 'null' then
    v_excluded := app.offer_input_uuids(p_offer -> 'excluded', 100);
    if v_excluded is null then
      return app.offer_refused('invalid', 'excluded');
    end if;
    if exists (select 1 from unnest(v_excluded) as u (id)
               where not exists (select 1 from public.menu_items i where i.id = u.id and i.brand_id = v_brand.id and i.archived_at is null)) then
      return app.offer_refused('not_in_menu', 'excluded');
    end if;
    if v_items is not null and v_items && v_excluded then
      return app.offer_refused('overlap', 'excluded');
    end if;
  end if;

  if p_offer ? 'valid_from' and jsonb_typeof(p_offer -> 'valid_from') <> 'null' then
    v_from := app.offer_input_date(p_offer -> 'valid_from');
    if v_from is null then
      return app.offer_refused('invalid', 'valid_from');
    end if;
  end if;
  if p_offer ? 'valid_until' and jsonb_typeof(p_offer -> 'valid_until') <> 'null' then
    v_until := app.offer_input_date(p_offer -> 'valid_until');
    if v_until is null then
      return app.offer_refused('invalid', 'valid_until');
    end if;
    if v_until < v_today or (v_from is not null and v_until < v_from) then
      return app.offer_refused('dates', 'valid_until');
    end if;
  end if;
  if p_offer ? 'valid_days' and jsonb_typeof(p_offer -> 'valid_days') <> 'null' then
    v_days := app.offer_input_whole(p_offer -> 'valid_days', 1, 365);
    if v_days is null then
      return app.offer_refused('invalid', 'valid_days');
    end if;
  end if;
  if p_offer ? 'per_customer' and jsonb_typeof(p_offer -> 'per_customer') <> 'null' then
    v_per := app.offer_input_whole(p_offer -> 'per_customer', 1, 100);
    if v_per is null then
      return app.offer_refused('invalid', 'per_customer');
    end if;
  end if;

  v_window := p_offer -> 'window';
  if v_window is not null and jsonb_typeof(v_window) <> 'null' then
    if jsonb_typeof(v_window) <> 'object' or jsonb_typeof(v_window -> 'days') <> 'array'
       or jsonb_typeof(v_window -> 'from') <> 'string' or jsonb_typeof(v_window -> 'to') <> 'string'
       or (v_window ->> 'from') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
       or (v_window ->> 'to') !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'
       or exists (select 1 from jsonb_array_elements(v_window -> 'days') e (v) where app.offer_input_whole(e.v, 1, 7) is null) then
      return app.offer_refused('invalid', 'window');
    end if;
    v_wdays := (select array_agg(app.offer_input_whole(e.v, 1, 7)::smallint order by app.offer_input_whole(e.v, 1, 7))
                from jsonb_array_elements(v_window -> 'days') e (v));
    v_wfrom := (v_window ->> 'from')::time;
    v_wto := (v_window ->> 'to')::time;
    if v_wdays is null or not app.coupon_window_days_valid(v_wdays) or v_wfrom >= v_wto then
      return app.offer_refused('invalid', 'window');
    end if;
  end if;

  if p_offer ? 'stores' and jsonb_typeof(p_offer -> 'stores') <> 'null' then
    v_stores := app.offer_input_uuids(p_offer -> 'stores', 50);
    if v_stores is null or cardinality(v_stores) = 0 then
      return app.offer_refused('invalid', 'stores');
    end if;
    if not v_stores <@ v_brand.store_ids then
      return app.offer_refused('not_in_brand', 'stores');
    end if;
  end if;

  insert into public.coupons (tenant_id, brand_id, reward_key, name, description, reward_kind, reward_percent, reward_amount, reward_max_amount,
    reward_menu_item_ids, excluded_menu_item_ids, min_bill_amount, valid_days, valid_from, valid_until, per_member_limit,
    window_days, window_from, window_to, store_ids, status, active, created_by, updated_by)
  values (v_store.tenant_id, v_brand.id, v_key, v_name, v_description, v_kind::public.coupon_reward_kind, v_percent, v_amount, v_max,
    v_items, v_excluded, v_min, v_days, v_from, v_until, v_per,
    v_wdays, v_wfrom, v_wto, v_stores, 'draft', false, v_uid, v_uid)
  returning * into v_coupon;
  return jsonb_build_object('state', 'created', 'refusal', null, 'field', null, 'replayed', false, 'retry_at', null,
    'offer', app.manager_offer_json(v_coupon, p_at));
end;
$function$;

comment on function app.manager_create_offer(uuid, jsonb, timestamptz) is 'S13 "+ Tạo ưu đãi mới" (GA-135): an owner or manager with every store saves a draft native offer of the store''s brand ({request_id, kind, name, description, percent, max_amount, amount, min_bill, items, excluded, valid_from, valid_until, valid_days, per_customer, window {days, from, to}, stores}); a draft whoever asks, waiting for the owner''s approval; one request id makes one draft (a second call answers it, replayed). Refusals {state: refused, refusal, field}: invalid (the field''s value), cap (a percent above the legal cap, an amount above the cap times the minimum bill), min_bill_required, items_required (a gift or an upgrade names its items), not_in_menu (items or excluded: an item of another brand, unknown, or archived by "Xóa món"), overlap, dates (valid_until before today or valid_from), not_in_brand (stores), rate_limited with retry_at (60 writes of a caller, 600 of a tenant in 15 minutes); 42501 for anyone else or an unknown store; 22023 for a body that is not an object, without a request id, or a store of no brand';

-- 3. A voucher whose every gift was archived ---------------------------------------------------------------------------

create or replace function app.offer_voucher_state(p_voucher public.offer_vouchers, p_coupon public.coupons, p_at timestamptz)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p_voucher.status = 'used' then 'used'
    when p_voucher.status = 'void' then 'void'
    when p_voucher.status = 'held' then 'held'
    when p_voucher.expires_at <= p_at or p_coupon.status = 'retired'
      or (p_coupon.valid_until is not null and (p_at at time zone t.timezone)::date > p_coupon.valid_until) then 'expired'
    when not p_coupon.active or (p_coupon.valid_from is not null and (p_at at time zone t.timezone)::date < p_coupon.valid_from)
      or app.offer_items_archived(p_coupon) then 'unavailable'
    else 'usable'
  end
  from public.tenants t
  where t.id = p_coupon.tenant_id;
$$;

comment on function app.offer_voucher_state(public.offer_vouchers, public.coupons, timestamptz) is 'how C13 shows a voucher at an instant: used, void, held (on an open order), expired (its last day or the offer''s ended, or the offer retired), unavailable (the offer switched off, before its first day, or every reward item it names archived by "Xóa món"), else usable';

create or replace function app.offer_voucher_json(p_voucher public.offer_vouchers, p_store_id uuid, p_at timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_voucher.id,
    'coupon_id', c.id,
    'name', c.name,
    'description', c.description,
    'kind', c.reward_kind,
    'percent', c.reward_percent,
    'amount', c.reward_amount::bigint,
    'max_amount', c.reward_max_amount::bigint,
    'min_bill', c.min_bill_amount::bigint,
    'items', coalesce((
      select jsonb_agg(i.name order by u.n)
      from unnest(c.reward_menu_item_ids) with ordinality as u (id, n)
      join public.menu_items i on i.id = u.id
      where i.archived_at is null
    ), (
      select jsonb_agg(i.name order by u.n)
      from unnest(c.reward_menu_item_ids) with ordinality as u (id, n)
      join public.menu_items i on i.id = u.id
    ), '[]'::jsonb),
    'excluded', coalesce((
      select jsonb_agg(i.name order by u.n)
      from unnest(c.excluded_menu_item_ids) with ordinality as u (id, n)
      join public.menu_items i on i.id = u.id
      where i.archived_at is null
    ), '[]'::jsonb),
    'window', case when c.window_days is not null then jsonb_build_object(
      'days', (select jsonb_agg(d order by d) from unnest(c.window_days) as u (d)),
      'from', to_char(c.window_from, 'HH24:MI'),
      'to', to_char(c.window_to, 'HH24:MI')) end,
    'per_customer', c.per_member_limit,
    'source', p_voucher.source,
    'state', app.offer_voucher_state(p_voucher, c, p_at),
    'issued_at', p_voucher.issued_at,
    'expires_at', p_voucher.expires_at,
    'last_day', to_char(((p_voucher.expires_at at time zone t.timezone) - interval '1 second')::date, 'YYYY-MM-DD'),
    'starts_on', to_char(c.valid_from, 'YYYY-MM-DD'),
    'used_at', p_voucher.used_at,
    'open_now', case when s.id is not null then app.coupon_window_open(c, s.timezone, p_at) end,
    'order', (
      select jsonb_build_object('id', o.id, 'display_no', app.order_display_no(o.order_no), 'status', o.status)
      from public.orders o where o.id = p_voucher.order_id
    )
  )
  from public.coupons c
  join public.tenants t on t.id = c.tenant_id
  left join public.stores s on s.id = p_store_id
  where c.id = p_voucher.coupon_id;
$$;

comment on function app.offer_voucher_json(public.offer_vouchers, uuid, timestamptz) is 'a voucher as C13 shows it: its offer''s name, description, kind, percent, amount, cap, minimum bill, the names of the items it gives or discounts (those still on the menu; when every one was archived by "Xóa món", all of them, so the card still says what it gave) and of those it excludes (archived ones left out), the weekly window (ISO days, from, to), the per-customer limit, its state at the instant, its dates (last_day is the last day it is valid), whether the window is open now at a store, and the order holding or that used it';

-- app.order_voucher_terms: as before (20261129120000_voucher_data_rights), unavailable when every reward item is archived
CREATE OR REPLACE FUNCTION app.order_voucher_terms(p_voucher public.offer_vouchers, p_login_id uuid, p_brand_id uuid, p_store public.stores, p_priced jsonb, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_coupon public.coupons;
  v_holder public.orders;
  v_date date;
  v_priced jsonb;
begin
  -- another customer's voucher, another brand's, or an unknown id: one answer
  if p_voucher.id is null or p_voucher.customer_login_id is distinct from p_login_id or p_voucher.brand_id is distinct from p_brand_id then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_unknown');
  end if;
  select c.* into v_coupon from public.coupons c where c.id = p_voucher.coupon_id;
  if p_voucher.status in ('used', 'void') then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_used');
  end if;
  if p_voucher.status = 'held' then
    select o.* into v_holder from public.orders o where o.id = p_voucher.order_id;
    -- an order whose payment window passed gives the voucher back at the next placement (or the minute job)
    if not (v_holder.status = 'awaiting_payment' and v_holder.payment_due_at <= p_at) then
      return jsonb_build_object('ok', false, 'refusal', 'voucher_held',
        'held_by', jsonb_build_object('id', v_holder.id, 'display_no', app.order_display_no(v_holder.order_no), 'status', v_holder.status));
    end if;
  end if;
  v_date := app.store_business_date(p_store.id, p_at);
  if p_voucher.expires_at <= p_at or v_coupon.status = 'retired' or (v_coupon.valid_until is not null and v_date > v_coupon.valid_until) then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_expired');
  end if;
  if not v_coupon.active or (v_coupon.valid_from is not null and v_date < v_coupon.valid_from) or app.offer_items_archived(v_coupon) then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_unavailable');
  end if;
  if v_coupon.store_ids is not null and not (p_store.id = any (v_coupon.store_ids)) then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_store');
  end if;
  if not app.coupon_window_open(v_coupon, p_store.timezone, p_at) then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_outside_window', 'window', jsonb_build_object(
      'days', (select jsonb_agg(d order by d) from unnest(v_coupon.window_days) as u (d)),
      'from', to_char(v_coupon.window_from, 'HH24:MI'), 'to', to_char(v_coupon.window_to, 'HH24:MI')));
  end if;
  if (p_priced ->> 'subtotal')::numeric < v_coupon.min_bill_amount then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_min_bill', 'min_bill', v_coupon.min_bill_amount::bigint);
  end if;
  v_priced := app.order_voucher_discount(v_coupon, p_priced -> 'lines');
  if v_priced is null then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_not_applicable');
  end if;
  return jsonb_build_object('ok', true, 'kind', 'voucher', 'voucher_id', p_voucher.id, 'name', v_coupon.name, 'reward_kind', v_coupon.reward_kind,
    'discount', (v_priced ->> 'discount')::numeric::bigint, 'line_no', (v_priced ->> 'line_no')::integer);
end;
$function$;

comment on function app.order_voucher_terms(public.offer_vouchers, uuid, uuid, public.stores, jsonb, timestamptz) is 'whether a voucher applies to priced lines at a store at an instant (the server''s clock), first refusal that holds: voucher_unknown (not the login''s, another brand''s, or none), voucher_used (used or void), voucher_held (on another order that is still open; one whose payment window passed counts as given back) with held_by (the order holding it), voucher_expired (its last day or the offer''s passed, or the offer retired), voucher_unavailable (the offer off, before its first day, or every reward item it names archived by "Xóa món"), voucher_store, voucher_outside_window with the window, voucher_min_bill with the minimum, voucher_not_applicable (nothing covered or nothing off); else {ok, kind, voucher_id, name, reward_kind, discount, line_no}';

revoke all on function app.offer_items_archived(public.coupons) from public, anon, authenticated, service_role;
revoke all on function app.guard_coupon_archived_items() from public, anon, authenticated, service_role;
