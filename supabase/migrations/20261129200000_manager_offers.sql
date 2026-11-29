-- S13 "Ưu đãi" (`/quan-ly/uu-dai`; the owner's plan, phase 2: "Ưu đãi và mã giảm (C13, S13)"; GA-134, GA-135; ADR-075):
-- the managers' side of the native offers of ADR-074, on the same tables (public.coupons with a brand, offer_vouchers,
-- promo_codes), for the counter web app's Quản lý.
--
-- 1. manager_offers lists a brand's native offers with their state (running, a draft waiting for the owner, off,
--    expired), what each gives, its weekly window, minimum bill and dates, its usage (vouchers live, held, used, used this
--    week, the customers holding one) and its codes (label, window, limits, claims; never the code), and what the form
--    needs (the brand's stores and menu, the legal cap, the weekly cap of promotional messages).
-- 2. manager_create_offer saves a draft (one request id, one draft: a second tap answers the first), checked field by
--    field before the insert and refused in words ({refusal, field}); it never approves, whoever asks.
-- 3. manager_switch_offer switches an approved offer on (active) or off (approved); a draft needs the owner's approval
--    first, an expired offer stays off.
-- 4. manager_approve_offer is the owner's: a draft becomes approved (off), as app.guard_coupon_terms records it (only an
--    owner with every store approves; this migration does not change who approves: decision K9/D6 is the owner's).
-- 5. manager_create_promo_code wraps app.promo_code_create: the code typed or made by the server is answered once and
--    kept only as its keyed hash.
-- Who: owners and managers with every store, as the catalogue's write policies already require (an owner alone
-- approves). Each write is rate limited through app.code_attempts (every call counts). Nothing here changes the
-- customer's side (customer_offers, customer_claim_code, the order's voucher) or the web's loyalty reward editor.

-- 1. Rate limits of the writes ------------------------------------------------------------------------------------------

alter table app.code_attempt_policies drop constraint code_attempt_policies_endpoint_check;
alter table app.code_attempt_policies add constraint code_attempt_policies_endpoint_check check (endpoint in (
  'staff_verify_redemption', 'staff_member_lookup', 'loyalty_member_lookup', 'customer_redeem', 'staff_submit_bill', 'customer_counter_claim',
  'customer_table', 'customer_call_staff', 'customer_place_order', 'request_app', 'request_website', 'staff_clock_in', 'counter_member_lookup',
  'customer_stamp_code', 'customer_invoice_request', 'customer_change_pickup', 'customer_inbox_read', 'customer_marketing', 'customer_claim_code',
  'manager_offer_write', 'manager_promo_code'
));
insert into app.code_attempt_policies (endpoint, counts, caller_max, scope_max, window_length, lockout)
values
  ('manager_offer_write', 'calls', 60, 600, interval '15 minutes', interval '15 minutes'),
  ('manager_promo_code', 'calls', 20, 200, interval '15 minutes', interval '15 minutes');

-- 2. Reading an offer as S13 shows it -----------------------------------------------------------------------------------

create function app.store_offer_brand(p_store_id uuid)
returns public.brands
language sql
stable
security definer
set search_path = ''
as $$
  select b.*
  from public.brands b
  join public.stores s on s.id = p_store_id and s.tenant_id = b.tenant_id
  where p_store_id = any (b.store_ids)
  order by b.brand_key, b.id
  limit 1;
$$;

comment on function app.store_offer_brand(uuid) is 'S13: the brand whose offers a store''s Quản lý manages: the brand that holds the store (the first by its key when several do); null for a store of no brand';

create function app.manager_offer_state(p_coupon public.coupons, p_today date)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_coupon.status = 'retired' or (p_coupon.valid_until is not null and p_coupon.valid_until < p_today) then 'expired'
    when p_coupon.status = 'draft' then 'draft'
    when p_coupon.status = 'active' then 'running'
    else 'off'
  end;
$$;

comment on function app.manager_offer_state(public.coupons, date) is 'S13: an offer''s state on a day of the tenant: expired (retired, or past its last day valid_until, whatever its status), draft (waiting for the owner''s approval), running (active) or off (approved and switched off)';

create function app.offer_person_name(p_tenant_id uuid, p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_user_id is not null then coalesce(
    (select r.display_name from public.staff_roster r where r.tenant_id = p_tenant_id and r.user_id = p_user_id order by r.id limit 1),
    (select i.display_name from public.zalo_identities i
     where i.tenant_id = p_tenant_id and i.user_id = p_user_id and i.display_name is not null
     order by i.updated_at desc, i.id limit 1)) end;
$$;

comment on function app.offer_person_name(uuid, uuid) is 'S13: who drafted or approved an offer, by name: the roster''s, else their Zalo sign-in''s in the tenant (an owner is never on the roster); null when no name is known';

create function app.manager_promo_code_json(p_code public.promo_codes, p_at timestamptz)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_code.id,
    'label', p_code.label,
    'starts_at', p_code.starts_at,
    'ends_at', p_code.ends_at,
    'total_limit', p_code.total_limit,
    'per_login_limit', p_code.per_login_limit,
    'claimed', p_code.claimed,
    'active', p_code.active,
    'state', case
      when not p_code.active then 'off'
      when p_code.ends_at is not null and p_code.ends_at <= p_at then 'ended'
      when p_code.total_limit is not null and p_code.claimed >= p_code.total_limit then 'used_up'
      when p_code.starts_at is not null and p_code.starts_at > p_at then 'scheduled'
      else 'live'
    end,
    'created_at', p_code.created_at
  );
$$;

comment on function app.manager_promo_code_json(public.promo_codes, timestamptz) is 'S13: a promo code as managers see it: its label, valid window, total and per-login limits, claims and state at an instant (off, ended, used_up, scheduled, live); never the code nor its hash';

create function app.manager_offer_json(p_coupon public.coupons, p_at timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_coupon.id,
    'name', p_coupon.name,
    'description', p_coupon.description,
    'kind', p_coupon.reward_kind,
    'percent', p_coupon.reward_percent,
    'amount', p_coupon.reward_amount::bigint,
    'max_amount', p_coupon.reward_max_amount::bigint,
    'min_bill', p_coupon.min_bill_amount::bigint,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name) order by u.n)
      from unnest(p_coupon.reward_menu_item_ids) with ordinality as u (id, n)
      join public.menu_items i on i.id = u.id
    ), '[]'::jsonb),
    'excluded', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name) order by u.n)
      from unnest(p_coupon.excluded_menu_item_ids) with ordinality as u (id, n)
      join public.menu_items i on i.id = u.id
    ), '[]'::jsonb),
    'window', case when p_coupon.window_days is not null then jsonb_build_object(
      'days', (select jsonb_agg(d order by d) from unnest(p_coupon.window_days) as u (d)),
      'from', to_char(p_coupon.window_from, 'HH24:MI'),
      'to', to_char(p_coupon.window_to, 'HH24:MI')) end,
    'valid_from', to_char(p_coupon.valid_from, 'YYYY-MM-DD'),
    'valid_until', to_char(p_coupon.valid_until, 'YYYY-MM-DD'),
    'valid_days', p_coupon.valid_days,
    'per_customer', p_coupon.per_member_limit,
    'stores', case when p_coupon.store_ids is not null then coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by u.n)
      from unnest(p_coupon.store_ids) with ordinality as u (id, n)
      join public.stores s on s.id = u.id
    ), '[]'::jsonb) end,
    'status', p_coupon.status,
    'state', app.manager_offer_state(p_coupon, d.today),
    'started', p_coupon.valid_from is null or p_coupon.valid_from <= d.today,
    'created_at', p_coupon.created_at,
    'created_by_name', app.offer_person_name(p_coupon.tenant_id, p_coupon.created_by),
    'approved_at', p_coupon.approved_at,
    'approved_by_name', app.offer_person_name(p_coupon.tenant_id, p_coupon.approved_by),
    'usage', (
      select jsonb_build_object(
        'issued', count(*) filter (where v.status <> 'void'),
        'available', count(*) filter (where v.status = 'available' and v.expires_at > p_at),
        'held', count(*) filter (where v.status = 'held'),
        'used', count(*) filter (where v.status = 'used'),
        'used_week', count(*) filter (where v.status = 'used' and v.used_at >= d.week_start),
        'holders', count(distinct v.customer_login_id) filter (where (v.status = 'available' and v.expires_at > p_at) or v.status = 'held'))
      from public.offer_vouchers v
      where v.coupon_id = p_coupon.id
    ),
    'codes', coalesce((
      select jsonb_agg(app.manager_promo_code_json(p, p_at) order by p.created_at desc, p.id)
      from (
        select p.* from public.promo_codes p where p.coupon_id = p_coupon.id order by p.created_at desc, p.id limit 50
      ) p
    ), '[]'::jsonb),
    'codes_total', (select count(*) from public.promo_codes p where p.coupon_id = p_coupon.id)
  )
  from (
    select (p_at at time zone t.timezone)::date as today,
      (date_trunc('week', p_at at time zone t.timezone)) at time zone t.timezone as week_start
    from public.tenants t
    where t.id = p_coupon.tenant_id
  ) d;
$$;

comment on function app.manager_offer_json(public.coupons, timestamptz) is 'S13: a native offer as managers see it at an instant: its terms (kind, percent, amount, cap, minimum bill, items given or discounted and excluded with their names, the weekly window, dates, voucher days, per-customer limit, stores), status and state, who drafted and approved it, its usage (vouchers issued, live, held, used, used since Monday 00:00 of the tenant''s week, the customers holding a live or held one) and its newest 50 codes with their total count, never a code''s text or hash';

create function app.manager_offers(p_store_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by u.n)
      from unnest(v_brand.store_ids) with ordinality as u (id, n)
      join public.stores s on s.id = u.id
    ), '[]'::jsonb),
    'menu', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'category', k.name) order by k.sort_order, k.id, i.sort_order, i.id)
      from public.menu_items i
      join public.menu_categories k on k.id = i.category_id
      where i.brand_id = v_brand.id and not i.restricted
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
$$;

comment on function app.manager_offers(uuid, timestamptz) is 'S13 "Ưu đãi" (GA-134): the native offers of the store''s brand for owners and managers with every store (42501 otherwise, an unknown store too): {now, today, brand, may_approve (an owner with every store), cap_percent (the legal cap today), weekly_cap (promotional Zalo messages a customer gets in 7 days), counts {running, draft, off, expired} of every offer, stores and menu (the form''s choices), offers (app.manager_offer_json; running, then drafts, off and expired, newest first, at most 200)}; 22023 for a store of no brand; writes nothing';

-- 3. Writing: drafts, switching, approval -------------------------------------------------------------------------------

create function app.offer_refused(p_refusal text, p_field text, p_retry_at timestamptz default null)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('state', 'refused', 'refusal', p_refusal, 'field', p_field, 'replayed', false, 'retry_at', p_retry_at, 'offer', null);
$$;

comment on function app.offer_refused(text, text, timestamptz) is 'S13: a refused write, with the field it names (null when it is about the whole offer) and, when rate limited, when the caller may try again';

create function app.offer_input_whole(p_value jsonb, p_min bigint, p_max bigint)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p_value) = 'number' and (p_value #>> '{}')::numeric = trunc((p_value #>> '{}')::numeric)
      and (p_value #>> '{}')::numeric between p_min and p_max
    then (p_value #>> '{}')::numeric::bigint
  end;
$$;

comment on function app.offer_input_whole(jsonb, bigint, bigint) is 'S13: a JSON number that is a whole number from p_min to p_max, else null (absent, null, text, a fraction or out of range)';

create function app.offer_input_date(p_value jsonb)
returns date
language plpgsql
immutable
set search_path = ''
as $$
begin
  if jsonb_typeof(p_value) <> 'string' or (p_value #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return null;
  end if;
  return (p_value #>> '{}')::date;
exception when others then
  return null;
end;
$$;

comment on function app.offer_input_date(jsonb) is 'S13: a JSON text YYYY-MM-DD that is a calendar day, else null';

create function app.offer_input_instant(p_value jsonb)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  if jsonb_typeof(p_value) <> 'string' or (p_value #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:?[0-9]{2})$' then
    return null;
  end if;
  return (p_value #>> '{}')::timestamptz;
exception when others then
  return null;
end;
$$;

comment on function app.offer_input_instant(jsonb) is 'S13: a JSON text that is an ISO 8601 instant with its offset (Z or ±HH:MM), else null';

create function app.offer_input_uuids(p_value jsonb, p_max integer)
returns uuid[]
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p_value) = 'array' and jsonb_array_length(p_value) <= p_max
      and not exists (
        select 1 from jsonb_array_elements(p_value) e (v)
        where jsonb_typeof(e.v) <> 'string' or app.checkout_uuid(e.v #>> '{}') is null
      )
      and (select count(distinct e.v) = count(*) from jsonb_array_elements(p_value) e (v))
    then coalesce((select array_agg(app.checkout_uuid(e.v #>> '{}') order by n) from jsonb_array_elements(p_value) with ordinality as e (v, n)), '{}'::uuid[])
  end;
$$;

comment on function app.offer_input_uuids(jsonb, integer) is 'S13: a JSON array of at most p_max distinct UUID texts as uuid[] (empty for []), else null';

create function app.manager_create_offer(p_store_id uuid, p_offer jsonb, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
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
             where not exists (select 1 from public.menu_items i where i.id = u.id and i.brand_id = v_brand.id)) then
    return app.offer_refused('not_in_menu', 'items');
  end if;
  if v_kind in ('percent_off', 'amount_off') and p_offer ? 'excluded' and jsonb_typeof(p_offer -> 'excluded') <> 'null' then
    v_excluded := app.offer_input_uuids(p_offer -> 'excluded', 100);
    if v_excluded is null then
      return app.offer_refused('invalid', 'excluded');
    end if;
    if exists (select 1 from unnest(v_excluded) as u (id)
               where not exists (select 1 from public.menu_items i where i.id = u.id and i.brand_id = v_brand.id)) then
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
$$;

comment on function app.manager_create_offer(uuid, jsonb, timestamptz) is 'S13 "+ Tạo ưu đãi mới" (GA-135): an owner or manager with every store saves a draft native offer of the store''s brand ({request_id, kind, name, description, percent, max_amount, amount, min_bill, items, excluded, valid_from, valid_until, valid_days, per_customer, window {days, from, to}, stores}); a draft whoever asks, waiting for the owner''s approval; one request id makes one draft (a second call answers it, replayed). Refusals {state: refused, refusal, field}: invalid (the field''s value), cap (a percent above the legal cap, an amount above the cap times the minimum bill), min_bill_required, items_required (a gift or an upgrade names its items), not_in_menu (items or excluded), overlap, dates (valid_until before today or valid_from), not_in_brand (stores), rate_limited with retry_at (60 writes of a caller, 600 of a tenant in 15 minutes); 42501 for anyone else or an unknown store; 22023 for a body that is not an object, without a request id, or a store of no brand';

create function app.manager_switch_offer(p_offer_id uuid, p_on boolean, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_coupon public.coupons;
  v_today date;
  v_state text;
  v_locked timestamptz;
begin
  select c.* into v_coupon from public.coupons c where c.id = p_offer_id for update;
  if v_coupon.id is null or v_uid is null
     or not app.has_store_scope(v_coupon.tenant_id, null, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only owners and managers with every store switch the brand''s offers' using errcode = '42501';
  end if;
  if v_coupon.brand_id is null then
    raise exception 'S13 switches the native offers; a loyalty programme''s rewards are edited on the web' using errcode = '22023';
  end if;
  if p_on is null then
    raise exception 'a switch is on or off' using errcode = '22023';
  end if;
  v_locked := app.code_attempt_gate('manager_offer_write', v_coupon.tenant_id, null, v_uid, p_at);
  if v_locked is not null then
    return app.offer_refused('rate_limited', null, v_locked);
  end if;
  perform app.code_attempt_record('manager_offer_write', v_coupon.tenant_id, null, v_uid, p_at);
  v_today := (p_at at time zone (select t.timezone from public.tenants t where t.id = v_coupon.tenant_id))::date;
  v_state := app.manager_offer_state(v_coupon, v_today);
  if v_state = 'expired' then
    return app.offer_refused('expired', null);
  end if;
  if v_state = 'draft' then
    return app.offer_refused('needs_approval', null);
  end if;
  if (v_state = 'running') = p_on then
    return jsonb_build_object('state', v_state, 'refusal', null, 'field', null, 'replayed', true, 'retry_at', null,
      'offer', app.manager_offer_json(v_coupon, p_at));
  end if;
  update public.coupons c
  set status = case when p_on then 'active'::public.coupon_status else 'approved'::public.coupon_status end, updated_by = v_uid
  where c.id = v_coupon.id
  returning * into v_coupon;
  return jsonb_build_object('state', app.manager_offer_state(v_coupon, v_today), 'refusal', null, 'field', null, 'replayed', false,
    'retry_at', null, 'offer', app.manager_offer_json(v_coupon, p_at));
end;
$$;

comment on function app.manager_switch_offer(uuid, boolean, timestamptz) is 'S13''s switch: an owner or manager with every store switches an approved native offer on (running: customers see it and use their vouchers) or off (customers keep their vouchers, unusable until it is on again); switching to the state it has is a replay; refusals needs_approval (a draft), expired (past its last day or retired) and rate_limited with retry_at (the writes'' 60 a caller, 600 a tenant in 15 minutes); 42501 for anyone else or an unknown offer; 22023 for a loyalty reward or no state';

create function app.manager_approve_offer(p_offer_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_coupon public.coupons;
  v_today date;
  v_state text;
  v_locked timestamptz;
begin
  select c.* into v_coupon from public.coupons c where c.id = p_offer_id for update;
  if v_coupon.id is null or v_uid is null
     or not app.has_store_scope(v_coupon.tenant_id, null, array['owner']::public.tenant_role[]) then
    raise exception 'only an owner with every store approves an offer' using errcode = '42501';
  end if;
  if v_coupon.brand_id is null then
    raise exception 'S13 approves the native offers; a loyalty programme''s rewards are approved on the web' using errcode = '22023';
  end if;
  v_locked := app.code_attempt_gate('manager_offer_write', v_coupon.tenant_id, null, v_uid, p_at);
  if v_locked is not null then
    return app.offer_refused('rate_limited', null, v_locked);
  end if;
  perform app.code_attempt_record('manager_offer_write', v_coupon.tenant_id, null, v_uid, p_at);
  v_today := (p_at at time zone (select t.timezone from public.tenants t where t.id = v_coupon.tenant_id))::date;
  v_state := app.manager_offer_state(v_coupon, v_today);
  if v_state = 'expired' then
    return app.offer_refused('expired', null);
  end if;
  if v_state <> 'draft' then
    return jsonb_build_object('state', v_state, 'refusal', null, 'field', null, 'replayed', true, 'retry_at', null,
      'offer', app.manager_offer_json(v_coupon, p_at));
  end if;
  -- app.guard_coupon_terms records the owner as the approver
  update public.coupons c set status = 'approved', updated_by = v_uid where c.id = v_coupon.id returning * into v_coupon;
  return jsonb_build_object('state', app.manager_offer_state(v_coupon, v_today), 'refusal', null, 'field', null, 'replayed', false,
    'retry_at', null, 'offer', app.manager_offer_json(v_coupon, p_at));
end;
$$;

comment on function app.manager_approve_offer(uuid, timestamptz) is 'S13 "Duyệt": an owner with every store approves a draft native offer, which becomes approved and off (switched on afterwards with manager_switch_offer); app.guard_coupon_terms records the owner and the time; an offer already approved is a replay with its state; refusals expired and rate_limited with retry_at; 42501 for anyone else (a manager included: only the owner approves, decision K9/D6 unchanged) or an unknown offer; 22023 for a loyalty reward';

-- 4. Promo codes ----------------------------------------------------------------------------------------------------------

create function app.promo_code_generate()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code text := '';
  v_bytes bytea;
  v_byte integer;
  v_i integer;
begin
  while char_length(v_code) < 8 loop
    v_bytes := extensions.gen_random_bytes(16);
    for v_i in 0 .. 15 loop
      v_byte := get_byte(v_bytes, v_i);
      -- 248 = 31 × 8: a byte at or above it is drawn again, so every one of the 31 characters is equally likely
      if v_byte < 248 and char_length(v_code) < 8 then
        v_code := v_code || substr(v_alphabet, v_byte % 31 + 1, 1);
      end if;
    end loop;
  end loop;
  return v_code;
end;
$$;

comment on function app.promo_code_generate() is 'S13: a promo code made by the server: 8 characters drawn uniformly from 31 that cannot be mistaken for one another (A to Z without I, L and O; 2 to 9), from the database''s cryptographic random bytes';

create function app.promo_code_refused(p_refusal text, p_field text, p_retry_at timestamptz default null)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('state', 'refused', 'refusal', p_refusal, 'field', p_field, 'replayed', false, 'retry_at', p_retry_at,
    'code', null, 'promo', null);
$$;

comment on function app.promo_code_refused(text, text, timestamptz) is 'S13: a refused code creation, with the field it names and, when rate limited, when the caller may try again; never a code';

create function app.manager_create_promo_code(p_offer_id uuid, p_request jsonb, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_coupon public.coupons;
  v_today date;
  v_locked timestamptz;
  v_code text;
  v_typed boolean;
  v_label text;
  v_starts timestamptz;
  v_ends timestamptz;
  v_total bigint;
  v_per bigint := 1;
  v_try integer := 0;
  v_id uuid;
  v_promo public.promo_codes;
begin
  select c.* into v_coupon from public.coupons c where c.id = p_offer_id;
  if v_coupon.id is null or v_uid is null
     or not app.has_store_scope(v_coupon.tenant_id, null, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only owners and managers with every store create the brand''s promo codes' using errcode = '42501';
  end if;
  if v_coupon.brand_id is null then
    raise exception 'a promo code issues a native offer (a coupon with a brand)' using errcode = '22023';
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'a promo code is a JSON object' using errcode = '22023';
  end if;
  v_locked := app.code_attempt_gate('manager_promo_code', v_coupon.tenant_id, null, v_uid, p_at);
  if v_locked is not null then
    return app.promo_code_refused('rate_limited', null, v_locked);
  end if;
  perform app.code_attempt_record('manager_promo_code', v_coupon.tenant_id, null, v_uid, p_at);
  v_today := (p_at at time zone (select t.timezone from public.tenants t where t.id = v_coupon.tenant_id))::date;
  if app.manager_offer_state(v_coupon, v_today) = 'expired' then
    return app.promo_code_refused('expired', null);
  end if;

  v_typed := p_request ? 'code' and jsonb_typeof(p_request -> 'code') <> 'null';
  if v_typed then
    v_code := case when jsonb_typeof(p_request -> 'code') = 'string' then app.promo_code_normalize(p_request ->> 'code') end;
    if v_code is null then
      return app.promo_code_refused('invalid', 'code');
    end if;
  end if;
  v_label := case when jsonb_typeof(p_request -> 'label') = 'string' then btrim(p_request ->> 'label') end;
  if v_label is null or char_length(v_label) not between 1 and 80 or v_label ~ '[[:cntrl:]]' then
    return app.promo_code_refused('invalid', 'label');
  end if;
  if p_request ? 'starts_at' and jsonb_typeof(p_request -> 'starts_at') <> 'null' then
    v_starts := app.offer_input_instant(p_request -> 'starts_at');
    if v_starts is null then
      return app.promo_code_refused('invalid', 'starts_at');
    end if;
  end if;
  if p_request ? 'ends_at' and jsonb_typeof(p_request -> 'ends_at') <> 'null' then
    v_ends := app.offer_input_instant(p_request -> 'ends_at');
    if v_ends is null then
      return app.promo_code_refused('invalid', 'ends_at');
    end if;
    if v_ends <= p_at or (v_starts is not null and v_ends <= v_starts) then
      return app.promo_code_refused('dates', 'ends_at');
    end if;
  end if;
  if p_request ? 'total_limit' and jsonb_typeof(p_request -> 'total_limit') <> 'null' then
    v_total := app.offer_input_whole(p_request -> 'total_limit', 1, 1000000);
    if v_total is null then
      return app.promo_code_refused('invalid', 'total_limit');
    end if;
  end if;
  if p_request ? 'per_login_limit' and jsonb_typeof(p_request -> 'per_login_limit') <> 'null' then
    v_per := app.offer_input_whole(p_request -> 'per_login_limit', 1, 100);
    if v_per is null then
      return app.promo_code_refused('invalid', 'per_login_limit');
    end if;
  end if;

  loop
    if not v_typed then
      v_code := app.promo_code_generate();
    end if;
    if not exists (select 1 from public.promo_codes p
                   where p.brand_id = v_coupon.brand_id and p.code_hash = app.promo_code_hash(v_coupon.tenant_id, v_coupon.brand_id, v_code)) then
      exit;
    end if;
    v_try := v_try + 1;
    if v_typed or v_try >= 5 then
      return app.promo_code_refused('duplicate', 'code');
    end if;
  end loop;
  v_id := app.promo_code_create(v_coupon.id, v_code, v_label, v_starts, v_ends, v_total::integer, v_per::smallint);
  update public.promo_codes p set created_by = v_uid, created_at = p_at, updated_at = p_at where p.id = v_id returning * into v_promo;
  -- the only answer that ever holds the code: it is kept as its keyed hash and never read back
  return jsonb_build_object('state', 'created', 'refusal', null, 'field', null, 'replayed', false, 'retry_at', null,
    'code', v_code, 'promo', app.manager_promo_code_json(v_promo, p_at));
end;
$$;

comment on function app.manager_create_promo_code(uuid, jsonb, timestamptz) is 'S13 "Tạo mã": an owner or manager with every store creates a promo code of a native offer that has not expired ({code (optional: 4 to 32 letters and digits, spaces and hyphens ignored; else the server makes 8), label (1 to 80 characters), starts_at, ends_at (ISO instants, the end after the start and now), total_limit (1 to 1,000,000), per_login_limit (1 to 100, default 1)}); answers the code once ({state: created, code, promo}) and keeps only its keyed hash (app.promo_code_create), so no later answer can hold it. Refusals {state: refused, refusal, field}: invalid, dates, duplicate (the brand has the code), expired (the offer) and rate_limited with retry_at (20 codes of a caller, 200 of a tenant in 15 minutes); 42501 for anyone else or an unknown offer; 22023 for a loyalty reward or a body that is not an object';

-- 5. Public wrappers and grants -----------------------------------------------------------------------------------------

create function public.manager_offers(p_store uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.manager_offers(p_store, now()); $$;
comment on function public.manager_offers(uuid) is 'RPC for the counter''s Quản lý → Ưu đãi (S13): app.manager_offers at the current time';

create function public.manager_create_offer(p_store uuid, p_offer jsonb)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_create_offer(p_store, p_offer, now()); $$;
comment on function public.manager_create_offer(uuid, jsonb) is 'RPC for S13 "+ Tạo ưu đãi mới": app.manager_create_offer at the current time';

create function public.manager_switch_offer(p_offer uuid, p_on boolean)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_switch_offer(p_offer, p_on, now()); $$;
comment on function public.manager_switch_offer(uuid, boolean) is 'RPC for S13''s switch: app.manager_switch_offer at the current time';

create function public.manager_approve_offer(p_offer uuid)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_approve_offer(p_offer, now()); $$;
comment on function public.manager_approve_offer(uuid) is 'RPC for S13 "Duyệt" (owners): app.manager_approve_offer at the current time';

create function public.manager_create_promo_code(p_offer uuid, p_code jsonb)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_create_promo_code(p_offer, p_code, now()); $$;
comment on function public.manager_create_promo_code(uuid, jsonb) is 'RPC for S13 "Tạo mã": app.manager_create_promo_code at the current time';

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in ('store_offer_brand', 'manager_offer_state', 'offer_person_name', 'manager_promo_code_json', 'manager_offer_json',
        'manager_offers', 'offer_refused', 'promo_code_refused', 'offer_input_whole', 'offer_input_date', 'offer_input_instant', 'offer_input_uuids',
        'manager_create_offer', 'manager_switch_offer', 'manager_approve_offer', 'promo_code_generate', 'manager_create_promo_code')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.manager_offers(uuid), public.manager_create_offer(uuid, jsonb), public.manager_switch_offer(uuid, boolean),
  public.manager_approve_offer(uuid), public.manager_create_promo_code(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.manager_offers(uuid), public.manager_create_offer(uuid, jsonb), public.manager_switch_offer(uuid, boolean),
  public.manager_approve_offer(uuid), public.manager_create_promo_code(uuid, jsonb)
  to authenticated;
