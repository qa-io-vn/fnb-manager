-- Web ordering, phase 2E (design proposal "multi-system and web ordering" 2.4, 2.5, 2.6, 2.9 row 2E; ADR-086 point 8):
-- the counter's side of web orders, besides the table bill (migration counter_table_bill).
--
-- 1. The "Web" tag: the counter reads an order's channel (order_json for the counter gains channel: zalo, web, or
--    null for an order keyed at the counter); the board, the map, the ticket and the table bill show it.
-- 2. Call reasons on the board and the map: each open call with its reasons, the calls that ask for the bill first
--    ("Bàn 5 · Tính tiền"), then by time; counter_clear_call_reason clears one reason ("Đã mang đá") and the call
--    itself with its last reason; counter_ack_call ("Tới ngay") still clears the whole call.
-- 3. "Xoá liên hệ" (counter_forget_contact): a guest asks the shop to erase the delivery contact of an order; the
--    order's store staff (or a manager) blank it at once when the order is closed, or mark it to be blanked when it
--    closes, as customer_forget_my_contact does; logged on the order.
-- 4. The QR target (manager_set_table_qr_target): whether a printed table card opens the Mini App, the web ordering
--    page, or both (store_ordering_settings.table_qr_target, added in web_guest_ordering).
-- 5. A one-tap pause of web ordering (counter_set_web_pause): web guests' new orders are held for some minutes while
--    the Mini App and the counter keep ordering (store_ordering_settings.web_paused_until); a web guest meets the
--    store's ordering state "paused" in the menu and at placement (app.ordering_state reads the caller's channel).

-- 1. The channel of an order for the counter -----------------------------------------------------------------------------

-- latest body in till_bill_step: the counter's orders carry their channel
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
    'delivery_fee', p_order.delivery_fee::bigint,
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
    'delivery', app.order_delivery_json(p_order, p_for, p_at),
    'delivery_contact', case when p_for = 'customer' then app.delivery_contact_json(p_order, 'customer', p_at) end,
    'member_attached', case when p_for = 'counter' then p_order.member_login_id is not null end,
    'late', p_for = 'counter' and p_order.status in ('accepted', 'preparing')
      and greatest(p_order.accepted_at, coalesce(app.order_start_at(p_order), p_order.accepted_at)) <= p_at - make_interval(mins => coalesce(
        (select s.late_order_minutes from public.store_ordering_settings s where s.store_id = p_order.store_id), 10)),
    -- the iPOS bill step (ADR-079): whether the order is rung up on iPOS, and for the counter its bill (the chip)
    'till_bill_required', p_order.till_bill,
    'till_bill', case when p_for = 'counter' then app.till_bill_json(p_order, p_at) end,
    'lines', app.order_lines_json(p_order.id)
  )
  -- the counter's "Web" tag (ADR-086 point 8): zalo, web, or null for an order keyed at the counter
  || case when p_for = 'counter' then jsonb_build_object('channel', p_order.channel) else '{}'::jsonb end;
$$;

comment on function app.order_json(public.orders, text, timestamptz) is 'an order as the customer app (p_for customer) or the counter (counter: with the table id, member_attached, late, its iPOS bill and its channel: zalo, web or null for a counter order) reads it: its numbers, type, table, pick-up, states, money (subtotal, delivery_fee, discount_amount and the offer that made it: {kind voucher or reward, name, amount}, total), times, cancel reason, ready estimate, the delivery without personal data (app.order_delivery_json; the counter''s with the shipper) and lines; the customer''s own order also carries its delivery contact (app.delivery_contact_json); the counter reads a contact only through counter_order';

-- 2. Calls with their reasons ---------------------------------------------------------------------------------------------

create function app.table_calls_json(p_store_id uuid, p_at timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'table_id', c.table_id, 'label', t.label, 'area', t.area,
      'called_at', c.created_at, 'reasons', to_jsonb(c.reasons),
      'waiting_seconds', greatest(floor(extract(epoch from p_at - c.created_at)), 0)::integer)
    order by ('bill' = any (c.reasons)) desc, c.created_at, t.label), '[]'::jsonb)
  from public.table_calls c join public.store_tables t on t.id = c.table_id
  where c.store_id = p_store_id and c.acknowledged_at is null;
$$;

comment on function app.table_calls_json(uuid, timestamptz) is 'the open staff calls of a store as the counter shows them (design proposal 2.4): the calls asking for the bill first ("Bàn 5 · Tính tiền"), then the oldest; each with its table, reasons (in the order asked) and how long it waits; internal';

revoke all on function app.table_calls_json(uuid, timestamptz) from public, anon, authenticated, service_role;

-- latest body in till_bill_step: the calls with their reasons, bill first, and the web pause
create or replace function app.counter_board(p_store_id uuid, p_cursor bigint default 0, p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_today date := app.store_business_date(p_store_id, p_at);
  v_cursor bigint := greatest(coalesce(p_cursor, 0), 0);
begin
  insert into app.ordering_presence as p (store_id, user_id, seen_at)
  values (v_store.id, (select auth.uid()), p_at)
  on conflict (store_id, user_id) do update set seen_at = greatest(p.seen_at, excluded.seen_at);
  return jsonb_build_object(
    'store_id', v_store.id,
    'business_date', to_char(v_today, 'YYYY-MM-DD'),
    'ordering', app.ordering_state(v_store.id, null, p_at),
    -- the one-tap pause of web ordering: the Mini App and the counter still order meanwhile
    'web_paused_until', (select case when o.web_paused_until > p_at then o.web_paused_until end
                         from public.store_ordering_settings o where o.store_id = v_store.id),
    'cursor', greatest(v_cursor, coalesce((select max(o.change_seq) from public.orders o where o.store_id = v_store.id), 0)),
    'counts', (
      select jsonb_build_object(
        'accepted', count(*) filter (where o.status = 'accepted'),
        'scheduled', count(*) filter (where o.status = 'accepted' and coalesce(app.order_start_at(o) > p_at, false)),
        'preparing', count(*) filter (where o.status = 'preparing'),
        'ready', count(*) filter (where o.status = 'ready'),
        'serving', count(*) filter (where o.status = 'serving'),
        'out_for_delivery', count(*) filter (where o.status = 'out_for_delivery'),
        'unpaid', count(*) filter (where o.payment_status = 'unpaid' and o.status in ('accepted', 'preparing', 'ready', 'serving', 'out_for_delivery')),
        'completed_today', count(*) filter (where o.status = 'completed' and o.business_date = v_today),
        'cancelled_today', count(*) filter (where o.status = 'cancelled' and o.business_date = v_today and o.order_no is not null),
        'delivery_failed_today', count(*) filter (where o.status = 'delivery_failed' and o.business_date = v_today),
        -- open orders of the iPOS bill step without a saved number ("Chưa nhập iPOS"), those released by "Nhập sau" too
        'till_bill_missing', count(*) filter (where o.till_bill and o.status in ('accepted', 'preparing', 'ready', 'serving', 'out_for_delivery')
          and not exists (select 1 from public.order_till_bills b where b.order_id = o.id and b.bill_no is not null))
      )
      from public.orders o
      where o.store_id = v_store.id
        and (o.status in ('accepted', 'preparing', 'ready', 'serving', 'out_for_delivery') or o.business_date = v_today)
    ),
    'orders', coalesce((
      select jsonb_agg(app.order_json(o, 'counter', p_at) order by o.change_seq)
      from (
        select o.* from public.orders o
        where o.store_id = v_store.id
          and o.change_seq > v_cursor
          and o.status <> 'awaiting_payment'
          and not (o.status = 'cancelled' and o.order_no is null)
          and (o.status in ('accepted', 'preparing', 'ready', 'serving', 'out_for_delivery') or o.business_date = v_today)
        order by o.change_seq
        limit 200
      ) o
    ), '[]'::jsonb),
    'calls', app.table_calls_json(v_store.id, p_at)
  );
end;
$$;

comment on function app.counter_board(uuid, bigint, timestamptz) is 'the counter''s queue (native-till.md 5.4), polled every 2 seconds: the ordering state, until when web ordering is paused (web_paused_until, null when it is not), the counts per state (scheduled: accepted takeaway orders whose preparation start is still ahead, counted in accepted too; out_for_delivery; unpaid among the open ones; the business day''s completed, cancelled and failed deliveries; till_bill_missing), the orders changed since the cursor among the open ones (out for delivery included) and the business day''s closed ones (never one still awaiting its online payment; at most 200, oldest change first) with their lines, channel, start_at, scheduled, the late flag and a delivery''s zone (never its address or phone), the open table calls with their reasons (the bill first, then the oldest), and the new cursor; records the caller''s presence; owners, managers and staff of the store only';

-- latest body in tables_and_calls: each table's call with its reasons, its open orders, what is unpaid and whether a
-- web guest ordered there
create or replace function app.counter_table_map(p_store_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
begin
  return jsonb_build_object(
    'store_id', v_store.id,
    'tables', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'label', t.label, 'area', t.area, 'sort_order', t.sort_order,
        'call', (select jsonb_build_object('id', c.id, 'called_at', c.created_at, 'reasons', to_jsonb(c.reasons),
                   'waiting_seconds', greatest(floor(extract(epoch from p_at - c.created_at)), 0)::integer)
                 from public.table_calls c where c.table_id = t.id and c.acknowledged_at is null),
        'open_orders', app.table_open_orders(t.id),
        'unpaid', (select coalesce(sum(o.total), 0)::bigint from public.orders o
                   where o.table_id = t.id and o.status in ('accepted', 'preparing', 'ready', 'serving') and o.payment_status = 'unpaid'),
        'web', exists (select 1 from public.orders o
                       where o.table_id = t.id and o.status in ('accepted', 'preparing', 'ready', 'serving') and o.channel = 'web')
      ) order by t.area nulls first, t.sort_order, t.label, t.id)
      from public.store_tables t
      where t.store_id = v_store.id and t.active
    ), '[]'::jsonb),
    'calls', app.table_calls_json(v_store.id, p_at)
  );
end;
$$;

comment on function app.counter_table_map(uuid, timestamptz) is 'the counter''s table map: every active table of the store with its area, its open call (when, how long it waits, its reasons), its open orders, the total still unpaid and whether a web guest ordered there ("Web"), and the store''s open calls with the bill first; owners, managers and staff of the store only';

create function app.counter_clear_call_reason(p_call_id uuid, p_reason text, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_call public.table_calls;
begin
  if p_reason is null or not (p_reason = any (app.table_call_reasons())) then
    raise exception 'a call''s reason is one of bill, ice, clear, tableware and other' using errcode = '22023';
  end if;
  select c.* into v_call from public.table_calls c where c.id = p_call_id for update;
  if v_call.id is null or (select auth.uid()) is null
     or not app.has_store_scope(v_call.tenant_id, v_call.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only staff of the call''s store answer it' using errcode = '42501';
  end if;
  if v_call.acknowledged_at is not null or not (p_reason = any (v_call.reasons)) then
    return jsonb_build_object('state', case when v_call.acknowledged_at is null then 'open' else 'acknowledged' end,
      'reasons', to_jsonb(v_call.reasons), 'replayed', true);
  end if;
  -- the last reason cleared clears the call: the table may call again, with any reason
  update public.table_calls c
  set reasons = array_remove(c.reasons, p_reason),
      acknowledged_at = case when cardinality(array_remove(c.reasons, p_reason)) = 0 then greatest(p_at, c.created_at) end,
      acknowledged_by = case when cardinality(array_remove(c.reasons, p_reason)) = 0 then (select auth.uid()) end
  where c.id = v_call.id
  returning c.* into v_call;
  return jsonb_build_object('state', case when v_call.acknowledged_at is null then 'open' else 'acknowledged' end,
    'reasons', to_jsonb(v_call.reasons), 'replayed', false);
end;
$$;

comment on function app.counter_clear_call_reason(uuid, text, timestamptz) is 'staff clear one reason of a table''s open call ("Đã mang đá"); the last reason cleared closes the call with who and when, like "Tới ngay" (counter_ack_call); a reason the call does not hold, or a call already answered, is a replay; answers {state: open or acknowledged, reasons, replayed}; 22023 for a reason outside bill, ice, clear, tableware, other; owners, managers and staff of the store (42501 otherwise, the same for an unknown call)';

-- 3. "Xoá liên hệ" --------------------------------------------------------------------------------------------------------

create function app.counter_forget_contact(p_order_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_order public.orders := app.order_for_counter(p_order_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_delivery app.order_deliveries;
  v_state text;
begin
  select d.* into v_delivery from app.order_deliveries d where d.order_id = v_order.id for update;
  if v_delivery.order_id is null then
    return jsonb_build_object('state', 'no_contact', 'replayed', false);
  end if;
  if v_delivery.blanked_at is not null then
    return jsonb_build_object('state', 'blanked', 'blanked_at', v_delivery.blanked_at, 'replayed', true);
  end if;
  if v_order.status = any (app.order_closed_statuses()) then
    update app.order_deliveries d
    set address = null, note = null, receiver_name = null, receiver_phone = null, blanked_at = p_at, forget_on_close = false
    where d.order_id = v_order.id;
    v_state := 'blanked';
  elsif v_delivery.forget_on_close then
    return jsonb_build_object('state', 'waiting', 'replayed', true);
  else
    -- an open delivery still needs its address: it is blanked when the order completes, fails or is cancelled
    update app.order_deliveries d set forget_on_close = true where d.order_id = v_order.id;
    v_state := 'waiting';
  end if;
  perform app.order_event(v_order, 'status', 'contact_forgotten', v_order.status::text, v_order.status::text, 'staff',
    (select auth.uid()), case when v_state = 'blanked' then 'blanked' else 'on_close' end, null, null, p_at);
  return jsonb_build_object('state', v_state, 'blanked_at', case when v_state = 'blanked' then p_at end, 'replayed', false);
end;
$$;

comment on function app.counter_forget_contact(uuid, timestamptz) is '"Xoá liên hệ" (design proposal 2.6): a guest asked the shop to erase the delivery contact of an order; blanks the address, note, receiver and phone at once when the order is closed (blanked), or marks them to be blanked when it closes (waiting), logged on the order as contact_forgotten with who; an order without a contact answers no_contact, one already blanked or marked a replay; owners, managers and staff of the order''s store (42501 otherwise, the same for an unknown order)';

-- 4. The QR target of a store's table cards ----------------------------------------------------------------------------------

create function app.manager_set_table_qr_target(p_store_id uuid, p_target text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager']::public.tenant_role[]);
  v_target text;
begin
  if p_target is null or p_target not in ('zalo', 'web', 'both') then
    raise exception 'a table card opens zalo, web or both' using errcode = '22023';
  end if;
  update public.store_ordering_settings o set table_qr_target = p_target where o.store_id = v_store.id
  returning o.table_qr_target into v_target;
  if v_target is null then
    raise exception 'the store has no ordering settings' using errcode = '22023';
  end if;
  return jsonb_build_object('target', v_target);
end;
$$;

comment on function app.manager_set_table_qr_target(uuid, text) is 'what a printed table card of the store opens (O-2): zalo (the customer Mini App), web (the web ordering page) or both; changing it means reprinting the cards; owners and managers of the store (42501 otherwise); 22023 for another target or a store without settings';

-- 5. A one-tap pause of web ordering ----------------------------------------------------------------------------------------

alter table public.store_ordering_settings
  add column web_paused_until timestamptz,
  add column web_paused_by uuid references auth.users (id) on delete set null;

comment on column public.store_ordering_settings.web_paused_until is 'web ordering held until then (design proposal 2.5, "Order flooding"): web guests meet the ordering state paused; the Mini App and the counter keep ordering; written only by counter_set_web_pause';

create function app.counter_set_web_pause(p_store_id uuid, p_minutes integer, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_manager boolean := app.has_store_scope(v_store.tenant_id, v_store.id, array['owner', 'manager']::public.tenant_role[]);
  v_settings public.store_ordering_settings;
begin
  if p_minutes is null or p_minutes < 0 or p_minutes > 1440 then
    raise exception 'a pause of web ordering lasts 0 to 1,440 minutes (0 resumes)' using errcode = '22023';
  end if;
  if p_minutes > 60 and not v_manager then
    raise exception 'staff pause web ordering for 60 minutes at most; a longer pause needs a manager' using errcode = '42501';
  end if;
  update public.store_ordering_settings o
  set web_paused_until = case when p_minutes = 0 then null else p_at + make_interval(mins => p_minutes) end,
      web_paused_by = case when p_minutes = 0 then null else (select auth.uid()) end
  where o.store_id = v_store.id
  returning o.* into v_settings;
  if v_settings.store_id is null then
    raise exception 'the store has no ordering settings to pause' using errcode = '22023';
  end if;
  return jsonb_build_object('web_paused_until', v_settings.web_paused_until);
end;
$$;

comment on function app.counter_set_web_pause(uuid, integer, timestamptz) is 'the one-tap pause of web ordering (design proposal 2.5): web guests'' new orders are held for p_minutes (their menu and placement answer the ordering state paused, with the time it ends), 0 resumes; staff up to 60 minutes (42501 beyond), owners and managers up to 1,440; the Mini App, the counter and orders already placed are unaffected; 22023 below 0, beyond 1,440 or for a store without settings';

create function app.caller_is_web_guest()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from app.customer_logins l where l.user_id = (select auth.uid()) and l.channel = 'web');
$$;

comment on function app.caller_is_web_guest() is 'whether the caller is a web guest (a customer login of channel web), for the web pause in app.ordering_state; internal';

revoke all on function app.caller_is_web_guest() from public, anon, authenticated, service_role;

-- latest body in till_bill_step: a web guest also meets the store's web pause as paused
create or replace function app.ordering_state(p_store_id uuid, p_order_type text, p_at timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
  v_settings public.store_ordering_settings;
  v_closure public.ordering_closures;
  v_opens timestamptz;
  v_closes timestamptz;
  v_last timestamptz;
  v_reason text;
  v_paused_until timestamptz;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  select o.* into v_settings from public.store_ordering_settings o where o.store_id = p_store_id;
  if v_store.id is not null and coalesce(app.opening_hours_known(v_store.opening_hours), false) then
    select sp.opens_at, sp.closes_at into v_opens, v_closes from app.ordering_span_at(p_store_id, p_at) sp;
    v_last := v_closes - make_interval(mins => coalesce(v_settings.last_order_minutes, 0));
  end if;
  if v_store.id is not null then
    select c.* into v_closure
    from public.ordering_closures c
    where c.store_id = p_store_id
      and app.store_business_date(p_store_id, p_at) between c.starts_on and c.ends_on
    order by c.ends_on desc, c.id
    limit 1;
  end if;
  -- the store's pause holds everyone; the web pause only web guests
  v_paused_until := case when v_settings.paused_until > p_at then v_settings.paused_until end;
  if v_settings.web_paused_until > p_at and app.caller_is_web_guest() then
    v_paused_until := greatest(v_paused_until, v_settings.web_paused_until);
  end if;

  if v_store.id is null or v_settings.store_id is null or not app.ordering_live(v_settings) or not v_settings.ordering_enabled
     or (p_order_type is not null and not (p_order_type = any (v_settings.order_types)))
  then
    v_reason := 'ordering_off';
  elsif not coalesce(app.opening_hours_known(v_store.opening_hours), false) then
    v_reason := 'hours_unknown';
  elsif v_closure.id is not null then
    v_reason := 'closed_today';
  elsif v_paused_until is not null then
    v_reason := 'paused';
  elsif v_opens is null then
    v_reason := 'closed_now';
  elsif p_at >= v_last then
    v_reason := 'last_orders_passed';
  elsif v_settings.staff_presence_required and not app.ordering_staff_present(p_store_id, p_at) then
    v_reason := 'no_staff_online';
  elsif app.ordering_waiting_orders(p_store_id, p_at) >= v_settings.max_waiting_orders then
    v_reason := 'busy';
  end if;
  return jsonb_build_object(
    'accepting', v_reason is null,
    'reason', v_reason,
    'till_mode', coalesce(v_settings.till_mode, 'ipos'),
    'till_bill', case when v_settings.till_mode = 'ipos' then coalesce(v_settings.till_bill, 'off') else 'off' end,
    'order_types', coalesce(to_jsonb(case when v_settings.ordering_enabled and app.ordering_live(v_settings) then v_settings.order_types end), '[]'::jsonb),
    -- a store of the bill step is paid at the counter or the door only: its money belongs to iPOS
    'payment_methods', coalesce(to_jsonb(case when v_settings.ordering_enabled and app.ordering_live(v_settings) then
      case when v_settings.till_mode = 'ipos' then array(select m from unnest(v_settings.payment_methods) m where m = 'counter') else v_settings.payment_methods end
    end), '[]'::jsonb),
    'opens_at', case when v_reason in ('closed_now', 'last_orders_passed', 'closed_today') then app.ordering_next_opening(p_store_id, greatest(p_at, coalesce(v_closes, p_at))) end,
    'closes_at', v_closes,
    'last_order_at', v_last,
    'paused_until', v_paused_until,
    'closure_reason', v_closure.reason,
    'closure_ends_on', v_closure.ends_on
  );
end;
$$;

comment on function app.ordering_state(uuid, text, timestamptz) is 'whether a store takes orders of a type (any type when null) at an instant, with the first reason that holds it (native-till.md section 2, ADR-079): ordering_off (no settings, a store neither native nor of the iPOS bill step (app.ordering_live), not enabled or the type not offered), hours_unknown, closed_today (a closure covers the business date; its reason), paused (the store''s pause, or for a web guest caller the web pause: paused_until the later of the two), closed_now (opens_at), last_orders_passed (from closing less last_order_minutes), no_staff_online (presence required and no counter poll in 180 seconds), busy (accepted orders not started and due, a takeaway booked for later excluded, reach max_waiting_orders); accepting when none holds; with till_mode, till_bill (off or required), the order types and the payment methods (counter only for a store of the bill step)';

-- 6. RPCs and grants ---------------------------------------------------------------------------------------------------------

create function public.counter_clear_call_reason(p_call uuid, p_reason text)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.counter_clear_call_reason(p_call, p_reason, now()); $$;
comment on function public.counter_clear_call_reason(uuid, text) is 'RPC for the counter web app: app.counter_clear_call_reason at the current time';

create function public.counter_forget_contact(p_order uuid)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.counter_forget_contact(p_order, now()); $$;
comment on function public.counter_forget_contact(uuid) is 'RPC for the counter web app: app.counter_forget_contact at the current time';

create function public.manager_set_table_qr_target(p_store uuid, p_target text)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_set_table_qr_target(p_store, p_target); $$;
comment on function public.manager_set_table_qr_target(uuid, text) is 'RPC for the counter''s QR page: app.manager_set_table_qr_target';

create function public.counter_set_web_pause(p_store uuid, p_minutes integer)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.counter_set_web_pause(p_store, p_minutes, now()); $$;
comment on function public.counter_set_web_pause(uuid, integer) is 'RPC for the counter web app: app.counter_set_web_pause at the current time';

revoke all on function app.counter_clear_call_reason(uuid, text, timestamptz), app.counter_forget_contact(uuid, timestamptz),
  app.manager_set_table_qr_target(uuid, text), app.counter_set_web_pause(uuid, integer, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.counter_clear_call_reason(uuid, text), public.counter_forget_contact(uuid),
  public.manager_set_table_qr_target(uuid, text), public.counter_set_web_pause(uuid, integer)
  from public, anon, service_role;
grant execute on function public.counter_clear_call_reason(uuid, text), public.counter_forget_contact(uuid),
  public.manager_set_table_qr_target(uuid, text), public.counter_set_web_pause(uuid, integer) to authenticated;
