-- C13 "Dùng ngay" and C04's "Ưu đãi … −số tiền" (GA-029, GA-070, D9; ADR-074): one voucher applied to an order of the
-- customer app, priced in SQL by its reward kind, held while the order is open, given back when the order is
-- cancelled (by the customer, the shop or the payment window's end), and used when the order completes.
--
-- customer_check_cart and customer_place_order take `voucher` (the id of one of the caller's vouchers) beside the
-- stamp reward's `use_reward`; an order uses one or the other, never both. The discount follows the offer:
-- free_item takes off the size price of the cheapest unit of a reward item (its options stay paid, as the stamp
-- reward); free_upgrade takes off what one unit of a reward item costs above the item's smallest size (the largest such
-- upgrade in the basket); percent_off takes reward_percent of the lines it covers, rounded to the whole đồng and capped
-- by reward_max_amount; amount_off takes reward_amount off the lines it covers; neither ever takes more than those lines
-- cost, so a total is never negative. The voucher is checked again at placement on the server's clock (its dates, the
-- offer being on, its stores, its weekly window, the minimum bill) under the voucher's row lock, and a unique index on
-- orders keeps one voucher on at most one order that is not cancelled. A voucher held by an order whose payment window
-- has passed is given back first, as the minute job would. A refund after completion leaves the voucher used.
--
-- The order keeps the offer's name and the discount (discount_name, discount_amount), so the counter, the ticket, the
-- sales facts (a bill discount under the offer's name), the e-invoice (its "Chiết khấu" line) and the day's
-- reconciliation all read the same discounted total that was paid.

-- 1. The order's voucher ------------------------------------------------------------------------------------------------

alter table public.orders
  add column voucher_id uuid references public.offer_vouchers (id) on delete set null,
  add column discount_name text check (discount_name is null or (char_length(discount_name) between 1 and 120 and discount_name !~ '[[:cntrl:]]'));

create unique index orders_voucher_key on public.orders (voucher_id) where voucher_id is not null and status <> 'cancelled';
create index orders_voucher_idx on public.orders (voucher_id) where voucher_id is not null;

comment on column public.orders.voucher_id is 'the voucher (C13) the order used, set at placement; at most one order that is not cancelled per voucher (orders_voucher_key); null after the customer''s login and its vouchers are deleted';
comment on column public.orders.discount_name is 'the name of the offer whose voucher made discount_amount, as it was at placement; null for the stamp reward and without a discount';

-- 2. Pricing a voucher --------------------------------------------------------------------------------------------------

create function app.order_voucher_discount(p_coupon public.coupons, p_lines jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with covered as (
    select (l ->> 'line_no')::integer as line_no, (l ->> 'item_id')::uuid as item_id, (l ->> 'unit_price')::numeric as unit_price,
      (l ->> 'line_total')::numeric as line_total
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) as x (l)
    where (p_coupon.reward_menu_item_ids is null or (l ->> 'item_id')::uuid = any (p_coupon.reward_menu_item_ids))
      and not coalesce((l ->> 'item_id')::uuid = any (p_coupon.excluded_menu_item_ids), false)
  ),
  gift as (
    select c.line_no, c.unit_price as discount from covered c order by c.unit_price, c.line_no limit 1
  ),
  upgrade as (
    select c.line_no, c.unit_price - (select min(z.price) from public.menu_item_sizes z where z.item_id = c.item_id and z.active) as discount
    from covered c
    order by 2 desc nulls last, c.line_no
    limit 1
  ),
  base as (
    select coalesce(sum(c.line_total), 0) as amount from covered c
  )
  select case p_coupon.reward_kind
    when 'free_item' then (select jsonb_build_object('discount', g.discount, 'line_no', g.line_no) from gift g where g.discount > 0)
    when 'free_upgrade' then (select jsonb_build_object('discount', u.discount, 'line_no', u.line_no) from upgrade u where u.discount > 0)
    when 'percent_off' then (
      select jsonb_build_object('discount', least(round(b.amount * p_coupon.reward_percent / 100), coalesce(p_coupon.reward_max_amount, b.amount), b.amount),
        'line_no', null)
      from base b where b.amount > 0 and least(round(b.amount * p_coupon.reward_percent / 100), coalesce(p_coupon.reward_max_amount, b.amount), b.amount) > 0)
    when 'amount_off' then (
      select jsonb_build_object('discount', least(p_coupon.reward_amount, b.amount), 'line_no', null) from base b where b.amount > 0)
  end;
$$;

comment on function app.order_voucher_discount(public.coupons, jsonb) is 'the discount of a native offer on priced order lines, in whole đồng, over the lines it covers (its reward items or every line, less its excluded items): free_item the size price of the cheapest covered unit (its options stay paid); free_upgrade the most one covered unit costs above its item''s smallest active size; percent_off reward_percent of the covered lines rounded to the đồng, at most reward_max_amount; amount_off reward_amount; never more than the covered lines cost. {discount, line_no} (the line a gift or an upgrade went to), or null when nothing is covered or nothing comes off';

create function app.order_voucher_terms(
  p_voucher public.offer_vouchers,
  p_login_id uuid,
  p_brand_id uuid,
  p_store public.stores,
  p_priced jsonb,
  p_at timestamptz
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
        'order', jsonb_build_object('id', v_holder.id, 'display_no', app.order_display_no(v_holder.order_no), 'status', v_holder.status));
    end if;
  end if;
  v_date := app.store_business_date(p_store.id, p_at);
  if p_voucher.expires_at <= p_at or v_coupon.status = 'retired' or (v_coupon.valid_until is not null and v_date > v_coupon.valid_until) then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_expired');
  end if;
  if not v_coupon.active or (v_coupon.valid_from is not null and v_date < v_coupon.valid_from) then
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
$$;

comment on function app.order_voucher_terms(public.offer_vouchers, uuid, uuid, public.stores, jsonb, timestamptz) is 'whether a voucher applies to priced lines at a store at an instant (the server''s clock), first refusal that holds: voucher_unknown (not the login''s, another brand''s, or none), voucher_used (used or void), voucher_held (on another order that is still open; one whose payment window passed counts as given back) with the order, voucher_expired (its last day or the offer''s passed, or the offer retired), voucher_unavailable (the offer off, or before its first day), voucher_store, voucher_outside_window with the window, voucher_min_bill with the minimum, voucher_not_applicable (nothing covered or nothing off); else {ok, kind, voucher_id, name, reward_kind, discount, line_no}';

-- 3. The request: `voucher` beside `use_reward` --------------------------------------------------------------------------

create or replace function app.order_request_shape(p_request jsonb, p_counter boolean)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_allowed text[] := case when p_counter
    then array['request_id', 'type', 'table_id', 'lines', 'note', 'expected_total']
    else array['request_id', 'store', 'type', 'table_token', 'pickup_at', 'lines', 'note', 'payment', 'expected_total', 'menu_version', 'use_reward', 'voucher'] end;
begin
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'an order request is a JSON object' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_object_keys(p_request) as k where k <> all (v_allowed)) then
    raise exception 'an order request holds only %', array_to_string(v_allowed, ', ') using errcode = '22023';
  end if;
  if jsonb_typeof(p_request -> 'request_id') is distinct from 'string'
     or (p_request ->> 'request_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'request_id is a UUID' using errcode = '22023';
  end if;
  if (p_request ->> 'type') is null or (p_request ->> 'type') not in ('table', 'takeaway') then
    raise exception 'type is table or takeaway' using errcode = '22023';
  end if;
  if not app.order_lines_valid(p_request -> 'lines') then
    raise exception 'lines are 1 to 30 lines of size, qty 1 to 20, at most 10 distinct options and a note of at most 100 characters' using errcode = '22023';
  end if;
  if not app.order_text_ok(p_request -> 'note', 200) then
    raise exception 'an order note has at most 200 characters without a control character' using errcode = '22023';
  end if;
  if p_request ? 'expected_total' and jsonb_typeof(p_request -> 'expected_total') <> 'null' and (
       jsonb_typeof(p_request -> 'expected_total') <> 'number'
       or (p_request ->> 'expected_total')::numeric <> trunc((p_request ->> 'expected_total')::numeric)
       or (p_request ->> 'expected_total')::numeric not between 0 and 100000000) then
    raise exception 'expected_total is a whole number of dong' using errcode = '22023';
  end if;
  if p_counter then
    if p_request ? 'table_id' and jsonb_typeof(p_request -> 'table_id') <> 'null'
       and (jsonb_typeof(p_request -> 'table_id') <> 'string' or (p_request ->> 'table_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
      raise exception 'table_id is a UUID' using errcode = '22023';
    end if;
    return;
  end if;
  if jsonb_typeof(p_request -> 'store') is distinct from 'string' then
    raise exception 'store is the store link key' using errcode = '22023';
  end if;
  if not (p_request ? 'expected_total') or jsonb_typeof(p_request -> 'expected_total') = 'null' then
    raise exception 'expected_total is the total the app showed' using errcode = '22023';
  end if;
  if (p_request ->> 'payment') is null or (p_request ->> 'payment') not in ('counter', 'zalo_checkout', 'vietqr') then
    raise exception 'payment is counter, zalo_checkout or vietqr' using errcode = '22023';
  end if;
  if p_request ? 'table_token' and jsonb_typeof(p_request -> 'table_token') not in ('string', 'null') then
    raise exception 'table_token is a string' using errcode = '22023';
  end if;
  if p_request ? 'use_reward' and jsonb_typeof(p_request -> 'use_reward') not in ('boolean', 'null') then
    raise exception 'use_reward is true or false' using errcode = '22023';
  end if;
  if p_request ? 'voucher' and jsonb_typeof(p_request -> 'voucher') <> 'null' and (
       jsonb_typeof(p_request -> 'voucher') <> 'string'
       or (p_request ->> 'voucher') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
    raise exception 'voucher is the id of one of the customer''s vouchers' using errcode = '22023';
  end if;
  if jsonb_typeof(p_request -> 'voucher') = 'string' and jsonb_typeof(p_request -> 'use_reward') = 'boolean' and (p_request ->> 'use_reward')::boolean then
    raise exception 'an order uses the stamp reward or one voucher, not both' using errcode = '22023';
  end if;
  if p_request ? 'menu_version' and jsonb_typeof(p_request -> 'menu_version') not in ('number', 'null') then
    raise exception 'menu_version is a number' using errcode = '22023';
  end if;
  if p_request ? 'pickup_at' and jsonb_typeof(p_request -> 'pickup_at') <> 'null' then
    if jsonb_typeof(p_request -> 'pickup_at') <> 'string' or (p_request ->> 'pickup_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$' then
      raise exception 'pickup_at is an ISO 8601 instant with its offset' using errcode = '22023';
    end if;
  end if;
end;
$$;

comment on function app.order_request_shape(jsonb, boolean) is 'refuses with 22023 an order request of the wrong shape: the customer''s (store, type, table_token or pickup_at, lines, note, payment, expected_total, menu_version, and use_reward or one voucher id, never both) or the counter''s (type, table_id, lines, note, expected_total)';

-- 4. Checking the basket ------------------------------------------------------------------------------------------------

create or replace function app.customer_check_cart(p_request jsonb, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
begin
  perform app.order_request_shape(p_request || jsonb_build_object('request_id', '00000000-0000-0000-0000-000000000000', 'payment', coalesce(p_request ->> 'payment', 'counter'), 'expected_total', coalesce(p_request -> 'expected_total', '0'::jsonb)), false);
  select c.* into v_ctx from app.customer_menu_store(p_request ->> 'store') c;
  select s.* into v_store from public.stores s where s.id = v_ctx.store_id;
  v_priced := app.order_price_lines(v_store.id, v_ctx.brand_id, p_request ->> 'type', p_request -> 'lines', p_at);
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
  return jsonb_build_object(
    'state', case when (v_priced ->> 'ok')::boolean then 'ok' else 'refused' end,
    'refusal', v_priced ->> 'refusal',
    'unavailable_items', coalesce(v_priced -> 'unavailable_items', '[]'::jsonb),
    'bad_lines', case when v_priced ->> 'refusal' = 'option_invalid' then v_priced -> 'lines' else '[]'::jsonb end,
    'lines', case when (v_priced ->> 'ok')::boolean then v_priced -> 'lines' else '[]'::jsonb end,
    'subtotal', (v_priced ->> 'subtotal')::bigint,
    'discount_amount', v_discount::bigint,
    'total', ((v_priced ->> 'subtotal')::numeric - v_discount)::bigint,
    'reward', v_reward,
    'voucher', v_voucher_state,
    'voucher_detail', case when v_voucher_state is not null and v_voucher_state <> 'applied' then v_terms - 'ok' - 'refusal' end,
    'offer', v_offer,
    'menu_version', app.menu_version(v_ctx.brand_id),
    'ordering', app.ordering_state(v_store.id, p_request ->> 'type', p_at)
  );
end;
$$;

comment on function app.customer_check_cart(jsonb, timestamptz) is 'prices a basket as customer_place_order would, without writing anything: the lines, subtotal, the discount of the stamp reward (use_reward: reward applied, no_reward, reward_not_applicable) or of one voucher (voucher: applied or the refusal of app.order_voucher_terms, with voucher_detail: the window, the minimum bill or the order holding it), the applied offer {kind, voucher_id, name, amount, line_no}, the total, the menu version and the ordering state';

-- 5. Placing the order --------------------------------------------------------------------------------------------------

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
  -- a closed store still books a takeaway for a time from its next opening (the slot check below decides the time)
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
      v_pickup := (p_request ->> 'pickup_at')::timestamptz;
    end if;
  end if;
  if not (v_payment = any (v_settings.payment_methods)) or (v_type = 'takeaway' and v_payment = 'counter') then
    return app.order_refused('payment_not_allowed');
  end if;
  if v_pickup is not null then
    -- one placement per slot at a time: the second of two customers taking the last place counts the first's order
    perform pg_advisory_xact_lock(hashtextextended('fnb-takeaway-slot:' || v_store.id::text || ':' || extract(epoch from v_pickup)::text, 0));
    v_slot_refusal := app.takeaway_slot_refusal(v_store.id, v_pickup, p_at);
    if v_slot_refusal is not null then
      return app.order_refused(v_slot_refusal, jsonb_build_object('pickup_at', v_pickup));
    end if;
  end if;

  v_priced := app.order_price_lines(v_store.id, v_ctx.brand_id, v_type, p_request -> 'lines', p_at);
  if not (v_priced ->> 'ok')::boolean then
    return app.order_refused(v_priced ->> 'refusal', v_priced - 'ok' - 'refusal' || jsonb_build_object('menu_version', app.menu_version(v_ctx.brand_id)));
  end if;
  v_total := (v_priced ->> 'subtotal')::numeric;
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
  if v_total > v_settings.max_order_amount then
    return app.order_refused('amount_over_limit', jsonb_build_object('total', v_total::bigint, 'max_order_amount', v_settings.max_order_amount::bigint));
  end if;
  if v_total <> (p_request ->> 'expected_total')::numeric then
    return app.order_refused('price_changed', jsonb_build_object('total', v_total::bigint, 'discount_amount', v_discount::bigint, 'menu_version', app.menu_version(v_ctx.brand_id), 'lines', v_priced -> 'lines'));
  end if;

  v_status := case when v_payment = 'counter' or v_total = 0 then 'accepted' else 'awaiting_payment' end;
  insert into public.orders (tenant_id, brand_id, store_id, source, customer_login_id, order_type, table_id, table_label, pickup_at, business_date,
    order_no, status, payment_status, payment_method, subtotal, discount_amount, total, note, request_id, request_hash, menu_version,
    placed_at, payment_due_at, accepted_at, paid_at, voucher_id, discount_name)
  values (v_store.tenant_id, v_ctx.brand_id, v_store.id, 'app', v_login.id, v_type, (v_table ->> 'table_id')::uuid, v_table ->> 'label', v_pickup,
    app.store_business_date(v_store.id, coalesce(v_pickup, p_at)),
    case when v_status = 'accepted' then app.next_order_no(v_store.id, app.store_business_date(v_store.id, coalesce(v_pickup, p_at))) end,
    v_status, case when v_total = 0 then 'paid' else 'unpaid' end::public.order_payment_status, v_payment, (v_priced ->> 'subtotal')::numeric, v_discount, v_total, app.order_note(p_request -> 'note'), v_request_id, v_hash,
    coalesce((p_request ->> 'menu_version')::bigint, app.menu_version(v_ctx.brand_id)),
    p_at,
    case when v_status = 'awaiting_payment' then p_at + make_interval(mins => case when v_pickup is not null
      then least(v_settings.payment_window_minutes, app.takeaway_hold_minutes()) else v_settings.payment_window_minutes end) end,
    case when v_status = 'accepted' then p_at end, case when v_total = 0 then p_at end,
    v_voucher_id, v_discount_name)
  returning * into v_order;
  insert into public.order_lines (tenant_id, store_id, order_id, line_no, item_id, size_id, item_name, size_label, quantity, unit_price, options,
    options_amount, line_total, counts_for_stamps, note)
  select v_order.tenant_id, v_order.store_id, v_order.id, (l ->> 'line_no')::smallint, (l ->> 'item_id')::uuid, (l ->> 'size_id')::uuid, l ->> 'item_name',
    l ->> 'size_label', (l ->> 'quantity')::integer, (l ->> 'unit_price')::numeric, l -> 'options', (l ->> 'options_amount')::numeric,
    (l ->> 'line_total')::numeric, (l ->> 'counts_for_stamps')::boolean, l ->> 'note'
  from jsonb_array_elements(v_priced -> 'lines') as x (l);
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

comment on function app.customer_place_order(jsonb, timestamptz) is 'places a customer''s order (native-till.md 5.3) after every check, writing nothing on a refusal; with use_reward the oldest stamp reward takes off the cheapest drink''s size price, with voucher one of the caller''s vouchers is priced by app.order_voucher_terms on the server''s clock under its row lock (a voucher held by an order whose payment window passed is given back first) and held by the order; an order made free by either is accepted and paid at once; price_changed when expected_total differs from the server''s total';

-- 6. Giving back and using the voucher ----------------------------------------------------------------------------------

create function app.vouchers_on_cancel(p_order public.orders, p_at timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.offer_vouchers v
  set status = 'available', order_id = null, held_at = null, released_at = p_at
  where v.order_id = p_order.id and v.status = 'held';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

comment on function app.vouchers_on_cancel(public.orders, timestamptz) is 'gives back the voucher a cancelled order held (whoever cancelled it: the customer, the shop or the payment window''s end): available again, released_at the cancellation; its own expiry still applies';

create function app.vouchers_on_completion(p_order public.orders, p_at timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  update public.offer_vouchers v
  set status = 'used', used_at = p_at
  where v.order_id = p_order.id and v.status = 'held';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

comment on function app.vouchers_on_completion(public.orders, timestamptz) is 'uses the voucher a completed order held; a later refund of the order does not give it back (the discount was part of the sale)';

create or replace function app.order_after_cancel(p_order public.orders, p_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.stamps_on_cancel(p_order, p_at);
  perform app.vouchers_on_cancel(p_order, p_at);
end;
$$;

comment on function app.order_after_cancel(public.orders, timestamptz) is 'what follows an order''s cancellation: the stamp reward it used and the voucher it held are given back';

create or replace function app.order_after_completion(p_order public.orders, p_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.stamps_on_completion(p_order, p_at);
  perform app.vouchers_on_completion(p_order, p_at);
  perform app.native_order_invoice(p_order.id, p_at);
end;
$$;

comment on function app.order_after_completion(public.orders, timestamptz) is 'what follows an order''s completion: its stamps, its voucher used, and its invoice in the sales facts';

-- 7. What the apps read: the offer on the order ------------------------------------------------------------------------

create or replace function app.order_json(p_order public.orders, p_for text, p_at timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_order.id,
    'order_no', p_order.order_no,
    'display_no', app.order_display_no(p_order.order_no),
    'business_date', to_char(p_order.business_date, 'YYYY-MM-DD'),
    'source', p_order.source,
    'type', p_order.order_type,
    'table', case when p_order.table_label is not null then jsonb_build_object('id', case when p_for = 'counter' then p_order.table_id end, 'label', p_order.table_label) end,
    'pickup_at', p_order.pickup_at,
    'start_at', app.order_start_at(p_order),
    'scheduled', p_order.status = 'accepted' and coalesce(app.order_start_at(p_order) > p_at, false),
    'status', p_order.status,
    'payment_status', p_order.payment_status,
    'payment_method', p_order.payment_method,
    'version', p_order.version,
    'subtotal', p_order.subtotal::bigint,
    'discount_amount', p_order.discount_amount::bigint,
    'offer', case when p_order.discount_amount > 0 or p_order.voucher_id is not null then jsonb_build_object(
      'kind', case when p_order.discount_name is not null or p_order.voucher_id is not null then 'voucher' else 'reward' end,
      'name', coalesce(p_order.discount_name, (select s.reward_name from app.stamp_settings(p_order.brand_id) s)),
      'amount', p_order.discount_amount::bigint) end,
    'total', p_order.total::bigint,
    'note', p_order.note,
    'placed_at', p_order.placed_at,
    'payment_due_at', p_order.payment_due_at,
    'accepted_at', p_order.accepted_at,
    'preparing_at', p_order.preparing_at,
    'done_at', p_order.done_at,
    'completed_at', p_order.completed_at,
    'paid_at', p_order.paid_at,
    'cancelled_at', p_order.cancelled_at,
    'cancel_reason', p_order.cancel_reason,
    'ready_estimate_at', app.order_ready_estimate(p_order),
    'member_attached', case when p_for = 'counter' then p_order.member_login_id is not null end,
    'late', p_for = 'counter' and p_order.status in ('accepted', 'preparing')
      and greatest(p_order.accepted_at, coalesce(app.order_start_at(p_order), p_order.accepted_at)) <= p_at - make_interval(mins => coalesce(
        (select s.late_order_minutes from public.store_ordering_settings s where s.store_id = p_order.store_id), 10)),
    'lines', app.order_lines_json(p_order.id)
  );
$$;

comment on function app.order_json(public.orders, text, timestamptz) is 'an order as the customer app (p_for customer) or the counter (counter: with the table id, member_attached and late) reads it: its numbers, type, table, pick-up, states, money (subtotal, discount_amount and the offer that made it: {kind voucher or reward, name, amount}, total), times, cancel reason, ready estimate and lines';

-- 8. The sales facts: the offer's name on the bill discount -------------------------------------------------------------

create or replace function app.native_order_invoice(p_order_id uuid, p_at timestamptz)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_paid numeric;
  v_refunded numeric;
  v_account uuid;
  v_invoice uuid;
  v_status public.invoice_status;
  v_primary text;
begin
  select o.* into v_order from public.orders o where o.id = p_order_id;
  if v_order.id is null or v_order.status <> 'completed' then
    return null;
  end if;
  select m.paid into v_paid from app.order_money(v_order.id) m;
  -- only the refunds that count on the order's own business day change its invoice; a later one is its own document
  select coalesce(sum(r.amount), 0) into v_refunded
  from public.order_refunds r
  where r.order_id = v_order.id and r.status = 'succeeded' and app.refund_business_date(r) = v_order.business_date;
  v_account := app.native_pos_account(v_order.tenant_id);
  v_status := case
    when v_paid > 0 and v_refunded >= v_paid then 'voided'
    when v_refunded > 0 then 'edited'
    else 'completed'
  end;
  select p.method into v_primary
  from public.order_payments p
  where p.order_id = v_order.id and p.status = 'succeeded'
  order by p.amount desc, p.settled_at, p.id
  limit 1;
  insert into public.invoices (tenant_id, store_id, pos_account_id, external_id, receipt_no, sold_at, business_date, opened_at, closed_at,
    table_name, area_name, sale_type, source_external_id, source_name, gross_amount, bill_discount_amount, bill_discount_name,
    net_amount, paid_amount, primary_payment_method_external_id, primary_payment_method_name, status, raw, synced_at)
  values (v_order.tenant_id, v_order.store_id, v_account, 'native-' || v_order.id, null, coalesce(v_order.completed_at, p_at), v_order.business_date,
    v_order.placed_at, v_order.completed_at, v_order.table_label, (select t.area from public.store_tables t where t.id = v_order.table_id),
    v_order.order_type, 'native-' || v_order.source, case v_order.source when 'app' then 'Ứng dụng' else 'Quầy' end,
    v_order.subtotal, v_order.discount_amount, case when v_order.discount_amount > 0 then coalesce(v_order.discount_name, 'Phần thưởng tích điểm') end,
    case when v_status = 'voided' then v_order.total else v_order.total - v_refunded end,
    case when v_status = 'voided' then v_paid else v_paid - v_refunded end,
    v_primary, app.native_payment_method_name(v_primary), v_status,
    jsonb_build_object('source', 'native', 'order_id', v_order.id, 'order_no', app.order_display_no(v_order.order_no)), p_at)
  on conflict (store_id, external_id) do update
  set net_amount = excluded.net_amount,
      paid_amount = excluded.paid_amount,
      status = excluded.status,
      primary_payment_method_external_id = excluded.primary_payment_method_external_id,
      primary_payment_method_name = excluded.primary_payment_method_name,
      synced_at = excluded.synced_at
  returning id into v_invoice;

  if not exists (select 1 from public.invoice_lines l where l.invoice_id = v_invoice) then
    insert into public.invoice_lines (tenant_id, store_id, invoice_id, external_id, parent_line_external_id, line_kind, item_external_id,
      item_name, base_name, size_label, item_type_external_id, item_type_name, quantity, list_unit_price, unit_price, gross_amount,
      discount_amount, net_amount, note)
    select l.tenant_id, l.store_id, v_invoice, l.line_no::text, null, 'item'::public.line_kind, coalesce(l.size_id, l.item_id)::text,
      l.item_name || coalesce(' ' || l.size_label, ''), l.item_name, l.size_label, c.id::text, c.name, l.quantity, l.unit_price, l.unit_price,
      l.quantity * l.unit_price, 0, l.quantity * l.unit_price, l.note
    from public.order_lines l
    left join public.menu_items i on i.id = l.item_id
    left join public.menu_categories c on c.id = i.category_id
    where l.order_id = v_order.id
    union all
    select l.tenant_id, l.store_id, v_invoice, l.line_no || '.' || x.n, l.line_no::text, 'modifier'::public.line_kind, x.option ->> 'option_id',
      x.option ->> 'name', x.option ->> 'name', null, null, x.option ->> 'group', l.quantity, (x.option ->> 'price')::numeric,
      (x.option ->> 'price')::numeric, l.quantity * (x.option ->> 'price')::numeric, 0, l.quantity * (x.option ->> 'price')::numeric, null
    from public.order_lines l
    cross join lateral jsonb_array_elements(l.options) with ordinality as x (option, n)
    where l.order_id = v_order.id;
  end if;

  delete from public.invoice_payments p where p.invoice_id = v_invoice;
  insert into public.invoice_payments (tenant_id, store_id, invoice_id, sequence_no, business_date, payment_method_external_id, payment_method_name,
    amount, reference_no)
  select v_order.tenant_id, v_order.store_id, v_invoice, (row_number() over (order by b.first_at, b.method))::smallint, v_order.business_date,
    b.method, app.native_payment_method_name(b.method), b.amount, b.ref
  from (
    select f.method, sum(f.amount) as amount, min(f.at) as first_at, max(f.ref) as ref
    from (
      select p.method, p.amount, p.settled_at as at, p.provider_ref as ref from public.order_payments p where p.order_id = v_order.id and p.status = 'succeeded'
      union all
      select r.method, -r.amount, r.settled_at, null from public.order_refunds r
      where r.order_id = v_order.id and r.status = 'succeeded' and app.refund_business_date(r) = v_order.business_date
    ) f
    group by f.method
  ) b
  where b.amount <> 0;

  insert into app.native_analytics_pending (tenant_id, business_date, marked_at)
  values (v_order.tenant_id, v_order.business_date, p_at)
  on conflict (tenant_id, business_date) do update set marked_at = excluded.marked_at;
  perform app.native_refund_documents(v_order.id, p_at);
  return v_invoice;
end;
$$;

comment on function app.native_order_invoice(uuid, timestamptz) is 'writes the invoice of a completed native order through the sync''s columns: external id native-<order id>, the tenant''s native POS account, no receipt number and no phone (the phone loyalty paths cannot match it), the order''s business date, sold at completion, gross the subtotal, the order''s discount as a bill discount named after the offer whose voucher made it (or "Phần thưởng tích điểm" for the stamp reward), net and paid less the succeeded refunds that count on the order''s own business day (a full refund of that day voids it, keeping the amounts), item lines per order line keyed by size with the menu category as item type and options as modifier lines, payments as the net of each method of that day; marks the date for the analytics refresh; then writes the document of each refund of a later business day (app.native_refund_documents, ADR-071); nothing for an order that is not completed';

-- 9. Grants -------------------------------------------------------------------------------------------------------------

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in ('order_voucher_discount', 'order_voucher_terms', 'vouchers_on_cancel', 'vouchers_on_completion')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;
