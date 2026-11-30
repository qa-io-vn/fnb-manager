-- Delivery, part 2 (ADR-078, online-ordering.md section 8 as built): a customer orders for delivery to an address in
-- one of the store's zones, the store's own staff deliver it, and the customer pays the shipper (cash, or a transfer
-- shown at the door) which the counter records when the shipper is back.
--
-- Placement (customer_place_order, type delivery) refuses, writing nothing: a store that does not take delivery now
-- (the ordering state of every type: open, last orders, staff present; no booking for later), a pick-up time or a
-- table token, a payment other than counter (no online prepayment in v1), no published privacy notice
-- (privacy_notice_missing) or another version than the published one (policy_outdated), a zone that is not an active
-- zone of the store (zone_not_served), an address, receiver name, phone or note out of shape (delivery_address_invalid,
-- receiver_name_invalid, receiver_phone_invalid, delivery_note_invalid), an item not offered for delivery
-- (item_unavailable), a subtotal under the zone's minimum (below_minimum). The fee is computed here (0 from the zone's
-- free_from on), never taken from the app; the total is subtotal + fee - discount and expected_total covers the fee.
--
-- The address, the note, the receiver's name and phone (Vietnamese mobile, kept in E.164) and the privacy notice's
-- version the customer was shown live apart in app.order_deliveries, which no API role reads: the customer reads their
-- own through their order, staff of the store through counter_order while the order is open and 24 hours after it
-- ended (masked afterwards), and they are blanked 30 days after the end (migration delivery_privacy). No other answer,
-- event, inbox item, message, invoice, report or report export carries them (the customer's own copy of their data, C19,
-- holds their own); the board and the ticket show the zone only.
--
-- The lifecycle gains two states after ready: counter_delivery_act moves ready -> out_for_delivery ("Bắt đầu giao",
-- the shipper from the roster, the caller by default), out_for_delivery -> completed ("Đã giao", once paid, which earns
-- the stamps and writes the sale with its fee) or -> delivery_failed (not_reachable, refused, address_wrong, other with
-- a text; nothing earned, the reward or voucher given back; refused while money is recorded). A delivery order may be
-- cancelled before it is started like any other, with outside_delivery_area among the reasons.

-- 1. The order's delivery -------------------------------------------------------------------------------------------

alter table public.orders drop constraint orders_order_type_check;
alter table public.orders add constraint orders_order_type_check check (order_type in ('table', 'takeaway', 'delivery'));

alter table public.orders
  add column delivery_zone_id uuid,
  add column delivery_zone_name text check (delivery_zone_name is null or app.native_text_valid(delivery_zone_name, 60)),
  add column delivery_fee numeric(14, 2) not null default 0 check (app.native_price_valid(delivery_fee, 0, 1000000)),
  add column delivery_eta_minutes integer check (delivery_eta_minutes is null or delivery_eta_minutes between 5 and 240),
  add column out_for_delivery_at timestamptz,
  add column delivery_failed_at timestamptz,
  add column delivery_failed_reason text check (delivery_failed_reason is null or delivery_failed_reason in ('not_reachable', 'refused', 'address_wrong', 'other')),
  add column delivery_shipper_id uuid references public.staff_roster (id) on delete set null,
  add constraint orders_delivery_zone_fkey foreign key (store_id, delivery_zone_id) references public.delivery_zones (store_id, id) on delete set null (delivery_zone_id);

alter table public.orders drop constraint orders_totals_check;
alter table public.orders add constraint orders_totals_check check (total = subtotal + delivery_fee - discount_amount);
alter table public.orders add constraint orders_delivery_check check (
  (order_type = 'delivery') = (delivery_zone_name is not null and delivery_eta_minutes is not null)
  and (order_type = 'delivery' or (delivery_fee = 0 and delivery_zone_id is null and out_for_delivery_at is null and delivery_shipper_id is null))
);
alter table public.orders add constraint orders_delivery_failed_check check (
  (status = 'delivery_failed') = (delivery_failed_at is not null and delivery_failed_reason is not null)
);

create index orders_delivery_zone_idx on public.orders (delivery_zone_id) where delivery_zone_id is not null;
create index orders_delivery_shipper_idx on public.orders (delivery_shipper_id) where delivery_shipper_id is not null;

comment on column public.orders.delivery_zone_id is 'the delivery zone the customer chose (null after a zone is deleted with its store); delivery orders only';
comment on column public.orders.delivery_zone_name is 'the zone''s name at placement, shown on the board, the ticket and the customer''s history; delivery orders only';
comment on column public.orders.delivery_fee is 'the delivery fee the database computed at placement (0 from the zone''s free_from on); part of the total: total = subtotal + delivery_fee - discount_amount';
comment on column public.orders.delivery_eta_minutes is 'the zone''s delivery minutes at placement, for the customer''s estimate';
comment on column public.orders.delivery_shipper_id is 'the roster entry who took the order out ("Bắt đầu giao"): the one chosen, else the staff member who pressed it';

create table app.order_deliveries (
  order_id uuid primary key,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  store_id uuid not null,
  address text check (address is null or (char_length(address) between 1 and 200 and address = btrim(address) and address !~ '[[:cntrl:]]')),
  note text check (note is null or (char_length(note) between 1 and 100 and note = btrim(note) and note !~ '[[:cntrl:]]')),
  receiver_name text check (receiver_name is null or (char_length(receiver_name) between 1 and 60 and receiver_name = btrim(receiver_name) and receiver_name !~ '[[:cntrl:]]')),
  receiver_phone text check (receiver_phone is null or receiver_phone ~ '^\+84[35789][0-9]{8}$'),
  privacy_notice_version text not null check (privacy_notice_version ~ '^[a-z0-9][a-z0-9.-]{0,39}$'),
  created_at timestamptz not null,
  blanked_at timestamptz,
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete cascade,
  constraint order_deliveries_blanked_check check (
    (blanked_at is null and address is not null and receiver_name is not null and receiver_phone is not null)
    or (blanked_at is not null and address is null and note is null and receiver_name is null and receiver_phone is null)
  )
);

create index order_deliveries_unblanked_idx on app.order_deliveries (created_at) where blanked_at is null;
create index order_deliveries_tenant_idx on app.order_deliveries (tenant_id);

comment on table app.order_deliveries is 'the personal data of a delivery order (ADR-078): the address (one line, at most 200 characters), the note for the shipper (100), the receiver''s name (60) and phone (a Vietnamese mobile in E.164), and the privacy notice version the customer was shown; written only by customer_place_order, read only through functions: the customer''s own order, and counter_order for staff of the store while the order is open and 24 hours after it ended (masked afterwards); blanked 30 days after the order ended and when the customer''s login is deleted; no API role reads the table';

alter table app.order_deliveries enable row level security;
revoke all on table app.order_deliveries from public, anon, authenticated, service_role;

-- 2. Helpers ---------------------------------------------------------------------------------------------------------

create function app.delivery_phone(p_phone text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when n ~ '^\+84[35789][0-9]{8}$' then n end
  from (select app.loyalty_normalize_phone(p_phone) as n) x;
$$;

comment on function app.delivery_phone(text) is 'a receiver''s phone as a Vietnamese mobile in E.164 (+84 then 3, 5, 7, 8 or 9 and eight digits), from 0xxxxxxxxx, 84xxxxxxxxx, +84xxxxxxxxx or 0084xxxxxxxxx with spaces, dots, dashes or brackets; null for a landline, a foreign number, letters or anything else';

create function app.order_ended_at(p_order public.orders)
returns timestamptz
language sql
immutable
set search_path = ''
as $$
  select case p_order.status::text
    when 'completed' then p_order.completed_at
    when 'cancelled' then p_order.cancelled_at
    when 'delivery_failed' then p_order.delivery_failed_at
  end;
$$;

comment on function app.order_ended_at(public.orders) is 'when an order ended: its completion, cancellation or failed delivery; null while it is open';

create function app.delivery_fee_for(p_zone public.delivery_zones, p_subtotal numeric)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case when p_zone.free_from is not null and p_subtotal >= p_zone.free_from then 0 else p_zone.fee end;
$$;

comment on function app.delivery_fee_for(public.delivery_zones, numeric) is 'the delivery fee of a zone for a subtotal (before discounts): 0 at or above free_from, else the zone''s fee';

create function app.delivery_contact_json(p_order public.orders, p_for text, p_at timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row app.order_deliveries;
  v_ended timestamptz := app.order_ended_at(p_order);
begin
  if p_order.order_type <> 'delivery' then
    return null;
  end if;
  select d.* into v_row from app.order_deliveries d where d.order_id = p_order.id;
  if v_row.order_id is null or v_row.blanked_at is not null then
    return jsonb_build_object('state', 'blanked');
  end if;
  if p_for = 'customer' or v_ended is null or v_ended > p_at - interval '24 hours' then
    return jsonb_build_object(
      'state', 'visible',
      'address', v_row.address,
      'note', v_row.note,
      'receiver_name', v_row.receiver_name,
      'receiver_phone', v_row.receiver_phone,
      'visible_until', case when p_for = 'counter' and v_ended is not null then v_ended + interval '24 hours' end
    );
  end if;
  return jsonb_build_object(
    'state', 'masked',
    'receiver_name_hint', left(v_row.receiver_name, 1) || '…',
    'receiver_phone_hint', '…' || right(v_row.receiver_phone, 3)
  );
end;
$$;

comment on function app.delivery_contact_json(public.orders, text, timestamptz) is 'the address, note, receiver and phone of a delivery order: for its customer while kept (visible), for the counter while the order is open and 24 hours after it ended (visible, with visible_until once ended), then masked (the receiver''s initial and the phone''s last three digits); blanked once purged; null for another order type. Called only by customer and counter functions that checked the caller';

create function app.order_delivery_json(p_order public.orders, p_for text, p_at timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_order.order_type = 'delivery' then jsonb_build_object(
    'zone_id', p_order.delivery_zone_id,
    'zone_name', p_order.delivery_zone_name,
    'fee', p_order.delivery_fee::bigint,
    'eta_minutes', p_order.delivery_eta_minutes,
    'eta_at', case p_order.status::text
      when 'out_for_delivery' then p_order.out_for_delivery_at + make_interval(mins => p_order.delivery_eta_minutes)
      when 'ready' then p_order.done_at + make_interval(mins => p_order.delivery_eta_minutes)
      when 'accepted' then app.order_ready_estimate(p_order) + make_interval(mins => p_order.delivery_eta_minutes)
      when 'preparing' then app.order_ready_estimate(p_order) + make_interval(mins => p_order.delivery_eta_minutes)
    end,
    'out_for_delivery_at', p_order.out_for_delivery_at,
    'failed_at', p_order.delivery_failed_at,
    'failed_reason', p_order.delivery_failed_reason,
    'shipper', case when p_for = 'counter' and p_order.delivery_shipper_id is not null then (
      select jsonb_build_object('id', r.id, 'name', r.display_name) from public.staff_roster r where r.id = p_order.delivery_shipper_id) end
  ) end;
$$;

comment on function app.order_delivery_json(public.orders, text, timestamptz) is 'the delivery of an order without personal data, as every answer shows it: the zone''s id and name, the fee, the minutes, when it should arrive (eta_at, from the ready estimate, the ready time or the departure), when it left, when and why it failed, and for the counter the shipper''s roster entry; null for another order type';

-- 3. Statuses, reasons and the request's shape ----------------------------------------------------------------------

create or replace function app.order_open_statuses()
returns public.order_status[]
language sql
immutable
set search_path = ''
as $$
  select array['awaiting_payment', 'accepted', 'preparing', 'ready', 'serving', 'out_for_delivery']::public.order_status[];
$$;

comment on function app.order_open_statuses() is 'the states of an open order: awaiting_payment, accepted, preparing, ready, serving, out_for_delivery';

create or replace function app.order_cancel_reasons()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['customer_request', 'item_unavailable', 'store_busy', 'closing_soon', 'payment_not_received', 'suspected_prank', 'outside_delivery_area', 'other']::text[];
$$;

comment on function app.order_cancel_reasons() is 'the reason codes of a staff cancellation; other needs a text; outside_delivery_area only for a delivery order';

create function app.delivery_failure_reasons()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['not_reachable', 'refused', 'address_wrong', 'other']::text[];
$$;

comment on function app.delivery_failure_reasons() is 'why a delivery failed: the receiver not reachable, the order refused, the address wrong, or other with a text';

create or replace function app.order_request_shape(p_request jsonb, p_counter boolean)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_allowed text[] := case when p_counter
    then array['request_id', 'type', 'table_id', 'lines', 'note', 'expected_total']
    else array['request_id', 'store', 'type', 'table_token', 'pickup_at', 'lines', 'note', 'payment', 'expected_total', 'menu_version', 'use_reward', 'voucher', 'delivery'] end;
  v_delivery jsonb := p_request -> 'delivery';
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
  if (p_request ->> 'type') is null
     or (p_request ->> 'type') not in ('table', 'takeaway', 'delivery')
     or (p_counter and (p_request ->> 'type') = 'delivery') then
    raise exception 'type is table, takeaway or (from the customer app) delivery' using errcode = '22023';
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
  -- the delivery: an object of known keys, strings or nulls, a UUID zone; its content is checked at placement and
  -- refused as data there (an address too long is delivery_address_invalid, not malformed)
  if (p_request ->> 'type') = 'delivery' and jsonb_typeof(v_delivery) is distinct from 'object' then
    raise exception 'a delivery order names its delivery: zone, address, receiver_name, receiver_phone, note, policy_version' using errcode = '22023';
  end if;
  if (p_request ->> 'type') <> 'delivery' and v_delivery is not null and jsonb_typeof(v_delivery) <> 'null' then
    raise exception 'only a delivery order names a delivery' using errcode = '22023';
  end if;
  if jsonb_typeof(v_delivery) = 'object' then
    if exists (select 1 from jsonb_object_keys(v_delivery) as k where k not in ('zone', 'address', 'receiver_name', 'receiver_phone', 'note', 'policy_version'))
       or exists (select 1 from jsonb_each(v_delivery) as e where jsonb_typeof(e.value) not in ('string', 'null') or char_length(e.value #>> '{}') > 1000)
    then
      raise exception 'a delivery holds only zone, address, receiver_name, receiver_phone, note and policy_version, each a string of at most 1000 characters or null' using errcode = '22023';
    end if;
    if jsonb_typeof(v_delivery -> 'zone') = 'string' and (v_delivery ->> 'zone') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'a delivery zone is a UUID' using errcode = '22023';
    end if;
  end if;
end;
$$;

comment on function app.order_request_shape(jsonb, boolean) is 'refuses with 22023 an order request of the wrong shape: the customer''s (store, type table, takeaway or delivery, table_token or pickup_at, lines, note, payment, expected_total, menu_version, use_reward or one voucher id, never both, and for delivery only a delivery object of zone (a UUID), address, receiver_name, receiver_phone, note and policy_version, strings or nulls of at most 1000 characters) or the counter''s (type table or takeaway, table_id, lines, note, expected_total)';

-- 4. The one writer of the lifecycle --------------------------------------------------------------------------------

create or replace function app.order_move(p_order public.orders, p_to public.order_status, p_action text, p_actor_kind text, p_actor uuid,
  p_reason_code text, p_reason_text text, p_at timestamptz)
returns public.orders
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_no integer := p_order.order_no;
  v_payment public.order_payments;
  v_money record;
begin
  if p_to = 'accepted' and v_no is null then
    v_no := app.next_order_no(p_order.store_id, p_order.business_date);
  end if;
  update public.orders o
  set status = p_to,
      order_no = v_no,
      version = o.version + 1,
      change_seq = nextval('app.order_change_seq'),
      accepted_at = case when p_to = 'accepted' then p_at else o.accepted_at end,
      preparing_at = case when p_to = 'preparing' then p_at else o.preparing_at end,
      done_at = case when p_to in ('ready', 'serving') then p_at else o.done_at end,
      out_for_delivery_at = case when p_to = 'out_for_delivery' then p_at else o.out_for_delivery_at end,
      completed_at = case when p_to = 'completed' then p_at else o.completed_at end,
      delivery_failed_at = case when p_to = 'delivery_failed' then p_at end,
      delivery_failed_reason = case when p_to = 'delivery_failed' then p_reason_code end,
      payment_due_at = case when p_to = 'awaiting_payment' then o.payment_due_at end,
      cancelled_at = case when p_to = 'cancelled' then p_at end,
      cancelled_by = case when p_to = 'cancelled' then p_actor end,
      cancel_actor = case when p_to = 'cancelled' then p_actor_kind end,
      cancel_reason = case when p_to = 'cancelled' then p_reason_code end,
      cancel_note = case when p_to = 'cancelled' then p_reason_text end
  where o.id = p_order.id
  returning o.* into v_order;
  perform app.order_event(v_order, 'status', p_action, p_order.status::text, p_to::text, p_actor_kind, p_actor, p_reason_code, p_reason_text,
    case when p_to = 'cancelled' and p_order.payment_status = 'paid' and p_order.total > 0 then p_order.total end, p_at);
  if p_to in ('cancelled', 'delivery_failed') and p_order.payment_status = 'paid' and p_order.total = 0 then
    v_order := app.order_settle_payment_status(v_order.id, p_at);
  elsif p_to = 'cancelled' and p_order.payment_status = 'paid' then
    select m.* into v_money from app.order_money(v_order.id) m;
    select p.* into v_payment from public.order_payments p where p.order_id = v_order.id and p.status = 'succeeded' order by p.settled_at desc, p.id limit 1;
    if v_money.paid - v_money.refunded - v_money.refund_open > 0 then
      insert into public.order_refunds (tenant_id, store_id, order_id, payment_id, method, amount, status, reason, requested_by, requested_at)
      values (v_order.tenant_id, v_order.store_id, v_order.id, v_payment.id, coalesce(v_payment.method, 'cash'),
        v_money.paid - v_money.refunded - v_money.refund_open, 'due', 'order cancelled: ' || coalesce(p_reason_code, 'cancelled'), p_actor, p_at);
    end if;
    v_order := app.order_settle_payment_status(v_order.id, p_at);
    perform app.order_event(v_order, 'payment', 'refund_due', 'paid', v_order.payment_status::text, p_actor_kind, p_actor, p_reason_code, null,
      v_money.paid - v_money.refunded - v_money.refund_open, p_at);
  end if;
  if p_to in ('cancelled', 'delivery_failed') then
    perform app.order_after_cancel(v_order, p_at);
  end if;
  if p_to = 'completed' then
    perform app.order_after_completion(v_order, p_at);
  end if;
  return v_order;
end;
$$;

comment on function app.order_move(public.orders, public.order_status, text, text, uuid, text, text, timestamptz) is 'the one writer of an order''s lifecycle: moves it, gives it its number when it is accepted, moves its version and change cursor, stamps the step''s time (a delivery''s departure and failure with its reason too); a cancellation records who and why, gives back a stamp reward or voucher the order used and, for a paid order, opens a due refund of what was paid (with its event and amount; a free order has nothing to hand back and becomes unpaid); a failed delivery gives back the reward or voucher the same way (its callers refuse it while money is recorded); a completion runs the completion hook (stamps, voucher used, sales facts); callers check that the transition is in the lifecycle';

-- 5. Money: a failed delivery takes no payment ----------------------------------------------------------------------

create or replace function app.order_payment_succeeded(p_order_id uuid, p_amount numeric, p_actor_kind text, p_actor uuid, p_at timestamptz)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_method text;
begin
  if p_actor_kind is null or p_actor_kind not in ('staff', 'provider') then
    raise exception 'a payment is recorded by staff or confirmed by a provider' using errcode = '22023';
  end if;
  select o.* into v_order from public.orders o where o.id = p_order_id for update;
  if v_order.id is null then
    raise exception 'unknown order' using errcode = '22023';
  end if;
  if v_order.payment_status <> 'unpaid' then
    return jsonb_build_object('state', case when v_order.payment_status = 'paid' then 'paid' else 'refused' end,
      'refusal', case when v_order.payment_status <> 'paid' then 'not_payable' end, 'replayed', v_order.payment_status = 'paid',
      'order_id', v_order.id, 'status', v_order.status);
  end if;
  if v_order.status in ('cancelled', 'delivery_failed') then
    return jsonb_build_object('state', 'refused', 'refusal', 'order_cancelled', 'order_id', v_order.id, 'status', v_order.status);
  end if;
  if p_amount is null or p_amount <> v_order.total then
    return jsonb_build_object('state', 'refused', 'refusal', 'amount_differs', 'order_id', v_order.id, 'status', v_order.status);
  end if;
  select p.method into v_method from public.order_payments p
  where p.order_id = v_order.id and p.status = 'succeeded' and p.amount = p_amount
  order by p.settled_at desc, p.id limit 1;
  if v_method is null then
    raise exception 'no succeeded payment of the order backs this amount' using errcode = '22023';
  end if;
  update public.orders o
  set payment_status = 'paid', paid_at = p_at, version = o.version + 1, change_seq = nextval('app.order_change_seq')
  where o.id = v_order.id
  returning o.* into v_order;
  perform app.order_event(v_order, 'payment', 'paid', 'unpaid', 'paid', p_actor_kind, p_actor, v_method, null, p_amount, p_at);
  if v_order.status = 'awaiting_payment' then
    v_order := app.order_move(v_order, 'accepted', 'payment_confirmed', p_actor_kind, p_actor, null, null, p_at);
  end if;
  return jsonb_build_object('state', 'paid', 'replayed', false, 'order_id', v_order.id, 'status', v_order.status, 'order_no', v_order.order_no);
end;
$$;

comment on function app.order_payment_succeeded(uuid, numeric, text, uuid, timestamptz) is 'the payment seam (ADR-061, ADR-062): marks an unpaid order paid when the amount equals its total and a succeeded payment record of that amount backs it (22023 otherwise: nothing is ever paid without a record), writes the payment event with the method and, for an order awaiting an online payment, accepts it with its number (T3); a paid order answers paid again (replayed), a cancelled order or a failed delivery order_cancelled, another amount amount_differs; called only by counter_record_payment and checkout_payment_confirm, never by a client';

create or replace function app.counter_record_payment(p_order_id uuid, p_method text, p_amount numeric, p_expected_version integer, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_order public.orders := app.order_for_counter(p_order_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_uid uuid := (select auth.uid());
  v_payment public.order_payments;
  v_answer jsonb;
begin
  if p_method is null or p_method not in ('cash', 'card') then
    raise exception 'the counter records cash or card' using errcode = '22023';
  end if;
  if p_amount is null or not app.native_price_valid(p_amount, 1, 100000000) then
    raise exception 'an amount is a whole number of dong' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'a payment names the version of the order it saw' using errcode = '22023';
  end if;
  if v_order.payment_status = 'paid' then
    select p.* into v_payment from public.order_payments p
    where p.order_id = v_order.id and p.status = 'succeeded' and p.method = p_method and p.amount = p_amount;
    return jsonb_build_object('state', case when v_payment.id is null then 'refused' else 'paid' end,
      'refusal', case when v_payment.id is null then 'already_paid' end, 'replayed', v_payment.id is not null,
      'payment_id', v_payment.id, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.status = 'cancelled' then
    return jsonb_build_object('state', 'refused', 'refusal', 'order_cancelled', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.status = 'delivery_failed' then
    return jsonb_build_object('state', 'refused', 'refusal', 'delivery_failed', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.payment_status <> 'unpaid' then
    return jsonb_build_object('state', 'refused', 'refusal', 'not_payable', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.version <> p_expected_version then
    return jsonb_build_object('state', 'conflict', 'refusal', 'conflict', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if p_amount <> v_order.total then
    return jsonb_build_object('state', 'refused', 'refusal', 'amount_differs', 'replayed', false, 'total', v_order.total::bigint,
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if not app.counter_shift_open(v_order.store_id, v_uid, p_at) then
    return jsonb_build_object('state', 'refused', 'refusal', 'shift_required', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  insert into public.order_payments (tenant_id, store_id, order_id, method, amount, status, recorded_by, requested_at, settled_at)
  values (v_order.tenant_id, v_order.store_id, v_order.id, p_method, p_amount, 'succeeded', v_uid, p_at, p_at)
  returning * into v_payment;
  v_answer := app.order_payment_succeeded(v_order.id, p_amount, 'staff', v_uid, p_at);
  select o.* into v_order from public.orders o where o.id = v_order.id;
  return jsonb_build_object('state', 'paid', 'refusal', null, 'replayed', false, 'payment_id', v_payment.id, 'order', app.order_json(v_order, 'counter', p_at));
end;
$$;

comment on function app.counter_record_payment(uuid, text, numeric, integer, timestamptz) is '"Đã thu": staff record a cash or card payment of an order''s full total (ADR-061: a counter order is completed only after it; a delivery''s money once the shipper is back), with the version they saw; an order paid the same way again is a replay, another payment already_paid, a cancelled order order_cancelled, a failed delivery delivery_failed, another amount amount_differs, a moved order conflict, and a caller without an open shift at the order''s store shift_required (nothing written: the cash would land in no drawer); accepts an order still waiting for its online payment when the customer pays at the counter instead; owners, managers and staff of the store';

-- 6. What the apps read ---------------------------------------------------------------------------------------------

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
    'lines', app.order_lines_json(p_order.id)
  );
$$;

comment on function app.order_json(public.orders, text, timestamptz) is 'an order as the customer app (p_for customer) or the counter (counter: with the table id, member_attached and late) reads it: its numbers, type, table, pick-up, states, money (subtotal, delivery_fee, discount_amount and the offer that made it: {kind voucher or reward, name, amount}, total), times, cancel reason, ready estimate, the delivery without personal data (app.order_delivery_json; the counter''s with the shipper) and lines; the customer''s own order also carries its delivery contact (app.delivery_contact_json); the counter reads a contact only through counter_order';

create or replace function app.counter_order(p_order_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
begin
  select o.* into v_order from public.orders o where o.id = p_order_id;
  if v_order.id is null or (select auth.uid()) is null
     or not app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only staff of the order''s store read it' using errcode = '42501';
  end if;
  return app.order_json(v_order, 'counter', p_at) || jsonb_build_object(
    'timeline', app.order_timeline(v_order.id, 'counter'),
    'money', app.order_money_json(v_order.id, 'counter'),
    'delivery_contact', app.delivery_contact_json(v_order, 'counter', p_at));
end;
$$;

comment on function app.counter_order(uuid, timestamptz) is 'an order''s detail for the counter: lines, options, notes, the three states, the timeline with who did what, the money, and for a delivery the address, note, receiver and phone while the order is open and 24 hours after it ended (masked afterwards, blanked once purged); owners, managers and staff of its store (42501 otherwise, the same for an unknown order)';

create or replace function app.counter_board(p_store_id uuid, p_cursor bigint default 0, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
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
        'delivery_failed_today', count(*) filter (where o.status = 'delivery_failed' and o.business_date = v_today)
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
    'calls', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'table_id', c.table_id, 'label', t.label, 'area', t.area, 'called_at', c.created_at) order by c.created_at)
      from public.table_calls c join public.store_tables t on t.id = c.table_id
      where c.store_id = v_store.id and c.acknowledged_at is null
    ), '[]'::jsonb)
  );
end;
$$;

comment on function app.counter_board(uuid, bigint, timestamptz) is 'the counter''s queue (native-till.md 5.4), polled every 2 seconds: the ordering state, the counts per state (scheduled: accepted takeaway orders whose preparation start is still ahead, counted in accepted too; out_for_delivery; unpaid among the open ones; the business day''s completed, cancelled and failed deliveries), the orders changed since the cursor among the open ones (out for delivery included) and the business day''s closed ones (never one still awaiting its online payment; at most 200, oldest change first) with their lines, start_at, scheduled, the late flag and a delivery''s zone (never its address or phone), the open table calls, and the new cursor; records the caller''s presence; owners, managers and staff of the store only';

create or replace function app.customer_orders(p_before timestamptz default null, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_session();
  v_rows jsonb;
begin
  select coalesce(jsonb_agg(x.j order by x.placed_at desc, x.id desc), '[]'::jsonb) into v_rows
  from (
    select o.id, o.placed_at, jsonb_build_object(
      'id', o.id, 'display_no', app.order_display_no(o.order_no), 'store_name', s.name, 'type', o.order_type, 'table_label', o.table_label,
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

comment on function app.customer_orders(timestamptz, timestamptz) is 'the customer''s own orders, newest first, 20 a page (next_before for the next page), each with its pick-up time, ready_estimate_at and, for a delivery, the zone''s name and the fee (never the address)';

-- 7. Placing a delivery ---------------------------------------------------------------------------------------------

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
  -- counter, so it takes the counter method only (a store setting delivery_requires_prepay would refuse it here)
  if not (v_payment = any (v_settings.payment_methods)) or (v_type = 'takeaway' and v_payment = 'counter')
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

  v_priced := app.order_price_lines(v_store.id, v_ctx.brand_id, v_type, p_request -> 'lines', p_at);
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
  insert into public.order_lines (tenant_id, store_id, order_id, line_no, item_id, size_id, item_name, size_label, quantity, unit_price, options,
    options_amount, line_total, counts_for_stamps, note)
  select v_order.tenant_id, v_order.store_id, v_order.id, (l ->> 'line_no')::smallint, (l ->> 'item_id')::uuid, (l ->> 'size_id')::uuid, l ->> 'item_name',
    l ->> 'size_label', (l ->> 'quantity')::integer, (l ->> 'unit_price')::numeric, l -> 'options', (l ->> 'options_amount')::numeric,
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

comment on function app.customer_place_order(jsonb, timestamptz) is 'places a customer''s order (native-till.md 5.3) after every check, writing nothing on a refusal; with use_reward the oldest stamp reward takes off the cheapest drink''s size price, with voucher one of the caller''s vouchers is priced by app.order_voucher_terms on the server''s clock under its row lock (a voucher held by an order whose payment window passed is given back first) and held by the order; a delivery (ADR-078) is taken only while the store takes delivery now, paid at the door (payment counter only: payment_not_allowed), with the published privacy notice''s version (privacy_notice_missing, policy_outdated), an active zone of the store (zone_not_served), an address of 1 to 200 characters, a receiver of 1 to 60, a Vietnamese mobile (receiver_phone_invalid) and a note of at most 100 (delivery_address_invalid, receiver_name_invalid, delivery_note_invalid), no pick-up time (pickup_time_invalid), a subtotal from the zone''s minimum (below_minimum) and the fee computed here (0 from free_from), the contact kept apart in app.order_deliveries; an order made free is accepted and paid at once; price_changed when expected_total differs from the server''s total (fee included)';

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
  v_type text := p_request ->> 'type';
  v_zone public.delivery_zones;
  v_fee numeric := 0;
  v_delivery jsonb;
begin
  perform app.order_request_shape(p_request || jsonb_build_object('request_id', '00000000-0000-0000-0000-000000000000', 'payment', coalesce(p_request ->> 'payment', 'counter'), 'expected_total', coalesce(p_request -> 'expected_total', '0'::jsonb))
    || case when v_type = 'delivery' and jsonb_typeof(p_request -> 'delivery') is distinct from 'object' then jsonb_build_object('delivery', '{}'::jsonb) else '{}'::jsonb end, false);
  select c.* into v_ctx from app.customer_menu_store(p_request ->> 'store') c;
  select s.* into v_store from public.stores s where s.id = v_ctx.store_id;
  v_priced := app.order_price_lines(v_store.id, v_ctx.brand_id, v_type, p_request -> 'lines', p_at);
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
$$;

comment on function app.customer_check_cart(jsonb, timestamptz) is 'prices a basket as customer_place_order would, without writing anything: the lines, subtotal, the discount of the stamp reward (use_reward: reward applied, no_reward, reward_not_applicable) or of one voucher (voucher: applied or the refusal of app.order_voucher_terms, with voucher_detail: the window, the minimum bill or the order holding it), the applied offer {kind, voucher_id, name, amount, line_no}, for a delivery the zone''s fee for this subtotal and its state (no_zone, zone_not_served, below_minimum with min_order, ok), the total (subtotal - discount + delivery_fee), the menu version and the ordering state; the address and receiver are not needed and not checked here';

-- 8. The counter's actions ------------------------------------------------------------------------------------------

create or replace function app.counter_order_act(p_order_id uuid, p_action text, p_expected_version integer, p_reason text default null, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_uid uuid := (select auth.uid());
  v_target public.order_status;
  v_code text;
  v_text text;
  v_blocked boolean := false;
begin
  if p_action is null or p_action not in ('start', 'done', 'complete', 'cancel') then
    raise exception 'an action is start, done, complete or cancel' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'an action names the version of the order it saw' using errcode = '22023';
  end if;
  select o.* into v_order from public.orders o where o.id = p_order_id for update;
  if v_order.id is null or v_uid is null
     or not app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only staff of the order''s store act on it' using errcode = '42501';
  end if;
  if p_action = 'cancel' then
    v_code := split_part(coalesce(p_reason, ''), ':', 1);
    v_text := nullif(btrim(substring(coalesce(p_reason, '') from position(':' in coalesce(p_reason, '')) + 1)), '');
    if position(':' in coalesce(p_reason, '')) = 0 then
      v_text := null;
    end if;
    if not (v_code = any (app.order_cancel_reasons())) or (v_code = 'other' and v_text is null)
       or (v_text is not null and (char_length(v_text) > 200 or v_text ~ '[[:cntrl:]]'))
       or (v_code = 'outside_delivery_area' and v_order.order_type <> 'delivery') then
      raise exception 'a cancellation names its reason (%; outside_delivery_area for a delivery), other with a text: other:<text>', array_to_string(app.order_cancel_reasons(), ', ') using errcode = '22023';
    end if;
  end if;
  v_target := case p_action
    when 'start' then 'preparing'
    when 'done' then case v_order.order_type when 'table' then 'serving' else 'ready' end
    when 'complete' then 'completed'
    when 'cancel' then 'cancelled'
  end;
  if v_order.status = v_target then
    return jsonb_build_object('state', 'ok', 'refusal', null, 'replayed', true, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.version <> p_expected_version then
    return jsonb_build_object('state', 'conflict', 'refusal', 'conflict', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if not (
    (p_action = 'start' and v_order.status = 'accepted')
    or (p_action = 'done' and v_order.status = 'preparing')
    or (p_action = 'complete' and v_order.status in ('ready', 'serving') and v_order.order_type <> 'delivery')
    or (p_action = 'cancel' and v_order.status in ('awaiting_payment', 'accepted'))
  ) then
    return jsonb_build_object('state', 'refused', 'refusal', case v_order.status
        when 'cancelled' then 'already_cancelled' when 'completed' then 'already_completed' when 'delivery_failed' then 'already_failed' else 'not_allowed' end,
      'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if (p_action = 'complete' and v_order.payment_status <> 'paid')
     or (p_action = 'start' and v_order.order_type = 'takeaway' and v_order.payment_status <> 'paid') then
    return jsonb_build_object('state', 'refused', 'refusal', 'payment_required', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  v_order := app.order_move(v_order, v_target, p_action, 'staff', v_uid, v_code, v_text, p_at);
  if p_action = 'cancel' and v_code = 'suspected_prank' then
    v_blocked := app.order_block_if_pranks(v_order, p_at);
  end if;
  return jsonb_build_object('state', 'ok', 'refusal', null, 'replayed', false, 'customer_blocked', v_blocked, 'order', app.order_json(v_order, 'counter', p_at));
end;
$$;

comment on function app.counter_order_act(uuid, text, integer, text, timestamptz) is 'the counter''s lifecycle actions (ADR-061): start (accepted -> preparing; a takeaway order must be paid; a delivery is paid at the door), done (preparing -> ready for takeaway and delivery, serving for a table), complete (ready or serving -> completed, only when paid; never a delivery, which counter_delivery_act completes), cancel (awaiting_payment or accepted -> cancelled with a reason code, other:<text> for other, outside_delivery_area for a delivery only; a paid order''s refund becomes due). The same target again is a replay; a version other than the one the order has is conflict with the current order; anything else is refused as data (not_allowed, already_cancelled, already_completed, already_failed, payment_required) and changes nothing. Three suspected_prank cancellations of a customer in 7 days block it for 7 days. Owners, managers and staff of the store (42501 otherwise, the same for an unknown order)';

create function app.counter_delivery_act(p_order_id uuid, p_action text, p_expected_version integer, p_reason text default null,
  p_shipper uuid default null, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_uid uuid := (select auth.uid());
  v_target public.order_status;
  v_code text;
  v_text text;
  v_shipper public.staff_roster;
  v_money record;
begin
  if p_action is null or p_action not in ('out_for_delivery', 'delivered', 'delivery_failed') then
    raise exception 'a delivery action is out_for_delivery, delivered or delivery_failed' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'an action names the version of the order it saw' using errcode = '22023';
  end if;
  if p_action = 'delivery_failed' then
    v_code := split_part(coalesce(p_reason, ''), ':', 1);
    v_text := case when position(':' in coalesce(p_reason, '')) > 0
      then nullif(btrim(substring(p_reason from position(':' in p_reason) + 1)), '') end;
    -- the text is the shipper's words for the counter: one short line, never the address or a phone number
    if not (v_code = any (app.delivery_failure_reasons())) or (v_code = 'other' and v_text is null)
       or (v_text is not null and (char_length(v_text) > 100 or v_text ~ '[[:cntrl:]]' or v_text ~ '([0-9][^0-9]?){9,}')) then
      raise exception 'a failed delivery names its reason (%), other with a text of at most 100 characters without a phone number: other:<text>',
        array_to_string(app.delivery_failure_reasons(), ', ') using errcode = '22023';
    end if;
  elsif p_reason is not null then
    raise exception 'only a failed delivery takes a reason' using errcode = '22023';
  end if;
  if p_shipper is not null and p_action <> 'out_for_delivery' then
    raise exception 'only out_for_delivery names a shipper' using errcode = '22023';
  end if;
  select o.* into v_order from public.orders o where o.id = p_order_id for update;
  if v_order.id is null or v_uid is null
     or not app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only staff of the order''s store act on it' using errcode = '42501';
  end if;
  if v_order.order_type <> 'delivery' then
    return jsonb_build_object('state', 'refused', 'refusal', 'not_delivery', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  v_target := case p_action when 'out_for_delivery' then 'out_for_delivery' when 'delivered' then 'completed' else 'delivery_failed' end;
  if v_order.status = v_target then
    return jsonb_build_object('state', 'ok', 'refusal', null, 'replayed', true, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.version <> p_expected_version then
    return jsonb_build_object('state', 'conflict', 'refusal', 'conflict', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if not (
    (p_action = 'out_for_delivery' and v_order.status = 'ready')
    or (p_action in ('delivered', 'delivery_failed') and v_order.status = 'out_for_delivery')
  ) then
    return jsonb_build_object('state', 'refused', 'refusal', case v_order.status
        when 'cancelled' then 'already_cancelled' when 'completed' then 'already_completed' when 'delivery_failed' then 'already_failed' else 'not_allowed' end,
      'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if p_action = 'delivered' and v_order.payment_status <> 'paid' then
    return jsonb_build_object('state', 'refused', 'refusal', 'payment_required', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if p_action = 'delivery_failed' then
    select m.* into v_money from app.order_money(v_order.id) m;
    if v_money.paid > 0 then
      return jsonb_build_object('state', 'refused', 'refusal', 'payment_recorded', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
    end if;
    if exists (select 1 from public.order_payments p where p.order_id = v_order.id and p.status = 'pending') then
      return jsonb_build_object('state', 'refused', 'refusal', 'payment_pending', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
    end if;
  end if;
  if p_action = 'out_for_delivery' then
    if p_shipper is not null then
      select r.* into v_shipper from public.staff_roster r
      where r.id = p_shipper and r.tenant_id = v_order.tenant_id and r.status = 'active'
        and (r.store_ids is null or v_order.store_id = any (r.store_ids));
      if v_shipper.id is null then
        return jsonb_build_object('state', 'refused', 'refusal', 'shipper_unknown', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
      end if;
    else
      select r.* into v_shipper from public.staff_roster r
      where r.tenant_id = v_order.tenant_id and r.user_id = v_uid and r.status = 'active';
    end if;
  end if;
  v_order := app.order_move(v_order, v_target, p_action, 'staff', v_uid, v_code, v_text, p_at);
  if p_action = 'out_for_delivery' and v_shipper.id is not null then
    update public.orders o set delivery_shipper_id = v_shipper.id where o.id = v_order.id returning o.* into v_order;
  end if;
  return jsonb_build_object('state', 'ok', 'refusal', null, 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
end;
$$;

comment on function app.counter_delivery_act(uuid, text, integer, text, uuid, timestamptz) is 'the counter''s delivery steps (ADR-078): out_for_delivery ("Bắt đầu giao", ready -> out_for_delivery; the shipper an active roster entry of the store, by default the caller''s own entry; shipper_unknown otherwise), delivered ("Đã giao", out_for_delivery -> completed, only once paid: payment_required; stamps and the sale follow), delivery_failed ("Giao không thành công", out_for_delivery -> delivery_failed with not_reachable, refused, address_wrong or other:<text> of at most 100 characters without a phone number; refused payment_recorded while money is recorded and payment_pending while a transfer is open; the reward or voucher it used is given back, nothing is earned). The same target again is a replay; another version conflict; another order type not_delivery; anything else refused as data (not_allowed, already_cancelled, already_completed, already_failed). Owners, managers and staff of the store (42501 otherwise, the same for an unknown order); 22023 for a malformed action, reason or shipper';

create function app.counter_delivery_shippers(p_store_id uuid)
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
    'me', (select r.id from public.staff_roster r where r.tenant_id = v_store.tenant_id and r.user_id = (select auth.uid()) and r.status = 'active'),
    'shippers', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.display_name) order by r.display_name, r.id)
      from public.staff_roster r
      where r.tenant_id = v_store.tenant_id and r.status = 'active' and (r.store_ids is null or v_store.id = any (r.store_ids))
    ), '[]'::jsonb)
  );
end;
$$;

comment on function app.counter_delivery_shippers(uuid) is 'who may take a delivery out of a store ("Bắt đầu giao"): the active roster entries working there (their display names only) and the caller''s own entry (me), the default shipper; owners, managers and staff of the store (42501 otherwise)';

-- 9. The sale, its e-invoice lines and the customer's inbox ---------------------------------------------------------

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
    shipping_fee_amount, net_amount, paid_amount, primary_payment_method_external_id, primary_payment_method_name, status, raw, synced_at)
  values (v_order.tenant_id, v_order.store_id, v_account, 'native-' || v_order.id, null, coalesce(v_order.completed_at, p_at), v_order.business_date,
    v_order.placed_at, v_order.completed_at, v_order.table_label, (select t.area from public.store_tables t where t.id = v_order.table_id),
    v_order.order_type, 'native-' || v_order.source, case v_order.source when 'app' then 'Ứng dụng' else 'Quầy' end,
    v_order.subtotal, v_order.discount_amount, case when v_order.discount_amount > 0 then coalesce(v_order.discount_name, 'Phần thưởng tích điểm') end,
    v_order.delivery_fee,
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

comment on function app.native_order_invoice(uuid, timestamptz) is 'writes the invoice of a completed native order through the sync''s columns: external id native-<order id>, the tenant''s native POS account, no receipt number and no phone (the phone loyalty paths cannot match it), the order''s business date, sold at completion, sale_type the order type (table, takeaway, delivery), gross the subtotal, the order''s discount as a bill discount named after the offer whose voucher made it (or "Phần thưởng tích điểm" for the stamp reward), a delivery''s fee as shipping_fee_amount (net = gross - discount + fee, the sync''s rule), net and paid less the succeeded refunds that count on the order''s own business day (a full refund of that day voids it, keeping the amounts), item lines per order line keyed by size with the menu category as item type and options as modifier lines, payments as the net of each method of that day; never the delivery address or the receiver; marks the date for the analytics refresh; then writes the document of each refund of a later business day (app.native_refund_documents, ADR-071); nothing for an order that is not completed';

create or replace function app.einvoice_lines_json(p_order public.orders, p_amount numeric)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select jsonb_agg(x.line order by x.n) from (
    select l.line_no as n, jsonb_build_object(
      'name', left(l.item_name || coalesce(' ' || l.size_label, '') || coalesce(' (' || (
        select string_agg(o ->> 'name', ', ' order by ord) from jsonb_array_elements(l.options) with ordinality as t (o, ord)) || ')', ''), 200),
      'quantity', l.quantity, 'unit_price', (l.unit_price + l.options_amount)::bigint, 'amount', l.line_total::bigint) as line
    from public.order_lines l where l.order_id = p_order.id
    union all
    select 999, jsonb_build_object('name', 'Phí giao hàng', 'quantity', 1, 'unit_price', p_order.delivery_fee::bigint, 'amount', p_order.delivery_fee::bigint)
    where p_order.delivery_fee > 0
    union all
    select 1000, jsonb_build_object('name', 'Chiết khấu', 'quantity', 1, 'unit_price', -p_order.discount_amount::bigint, 'amount', -p_order.discount_amount::bigint)
    where p_order.discount_amount > 0
    union all
    select 1001, jsonb_build_object('name', 'Giảm trừ đã hoàn tiền', 'quantity', 1, 'unit_price', (p_amount - p_order.total)::bigint, 'amount', (p_amount - p_order.total)::bigint)
    where p_amount < p_order.total
  ) x), '[]'::jsonb);
$$;

comment on function app.einvoice_lines_json(public.orders, numeric) is 'the lines of an order''s sale or company invoice: one per order line (the item, size and options it was sold with, the unit price with the options), a delivery fee line ("Phí giao hàng"), a discount line for a reward or voucher, and a line for what was already refunded, so the lines add up to the amount; never the delivery address or the receiver';

alter table app.customer_inbox drop constraint customer_inbox_kind_check;
alter table app.customer_inbox add constraint customer_inbox_kind_check check (kind in (
  'order_ready', 'order_receipt', 'order_cancelled', 'order_refunded', 'order_out_for_delivery', 'order_delivered', 'order_delivery_failed',
  'stamp', 'reward', 'offer'
));
alter table app.customer_inbox alter column topic set expression as (
  case when kind like 'order\_%' then 'orders' else 'offers' end
);

create or replace function app.customer_order_notices()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_member uuid;
  v_message uuid;
  v_due numeric;
  v_day date;
begin
  if new.kind not in ('status', 'payment') then
    return null;
  end if;
  select o.* into v_order from public.orders o where o.id = new.order_id;
  if v_order.id is null or v_order.customer_login_id is null then
    return null;
  end if;
  begin
    if new.kind = 'status' and new.to_state in ('ready', 'serving') and new.from_state is distinct from new.to_state and v_order.order_type <> 'delivery' then
      perform app.customer_inbox_add(v_order.tenant_id, v_order.customer_login_id, 'order_ready', 'order:' || v_order.id::text || ':ready',
        jsonb_build_object('order_type', v_order.order_type), v_order.id, null, null, new.occurred_at);
    elsif new.kind = 'status' and new.to_state = 'out_for_delivery' and new.from_state is distinct from new.to_state then
      perform app.customer_inbox_add(v_order.tenant_id, v_order.customer_login_id, 'order_out_for_delivery', 'order:' || v_order.id::text || ':out',
        jsonb_build_object('order_type', v_order.order_type, 'eta_minutes', v_order.delivery_eta_minutes), v_order.id, null, null, new.occurred_at);
    elsif new.kind = 'status' and new.to_state = 'completed' and new.from_state = 'out_for_delivery' then
      perform app.customer_inbox_add(v_order.tenant_id, v_order.customer_login_id, 'order_delivered', 'order:' || v_order.id::text || ':delivered',
        jsonb_build_object('order_type', v_order.order_type), v_order.id, null, null, new.occurred_at);
    elsif new.kind = 'status' and new.to_state = 'delivery_failed' then
      perform app.customer_inbox_add(v_order.tenant_id, v_order.customer_login_id, 'order_delivery_failed', 'order:' || v_order.id::text || ':failed',
        jsonb_build_object('order_type', v_order.order_type, 'reason', v_order.delivery_failed_reason), v_order.id, null, null, new.occurred_at);
    elsif new.kind = 'status' and new.to_state = 'cancelled' and new.actor_kind <> 'customer' then
      v_due := case when coalesce(new.amount, 0) > 0 then new.amount end;
      perform app.customer_inbox_add(v_order.tenant_id, v_order.customer_login_id, 'order_cancelled', 'order:' || v_order.id::text || ':cancelled',
        jsonb_build_object('reason', v_order.cancel_reason, 'refund_due', v_due::bigint, 'by', new.actor_kind), v_order.id, null, null, new.occurred_at);
      if v_due is not null then
        v_member := app.customer_order_membership(v_order);
        if v_member is not null then
          v_message := app.enqueue_customer_message(v_order.tenant_id, v_member, 'order_cancelled', 'order:' || v_order.id::text,
            jsonb_build_object('order_id', v_order.id::text, 'amount', v_due::bigint), v_order.store_id, null, new.occurred_at);
          update public.outbound_messages o
          set not_before = new.occurred_at + interval '5 minutes'
          where o.id = v_message and o.status = 'queued' and o.not_before is null;
        end if;
      end if;
    elsif new.kind = 'payment' and new.action = 'paid' and coalesce(new.amount, 0) > 0 then
      perform app.customer_inbox_add(v_order.tenant_id, v_order.customer_login_id, 'order_receipt', 'order:' || v_order.id::text || ':paid',
        jsonb_build_object('amount', new.amount::bigint, 'method', new.reason_code), v_order.id, null, null, new.occurred_at);
    elsif new.kind = 'payment' and new.action = 'payment_voided' then
      delete from app.customer_inbox i
      where i.customer_login_id = v_order.customer_login_id and i.dedupe_key = 'order:' || v_order.id::text || ':paid';
    elsif new.kind = 'payment' and new.action = 'refunded' and coalesce(new.amount, 0) > 0 then
      v_day := (new.occurred_at at time zone coalesce((select s.timezone from public.stores s where s.id = v_order.store_id), 'Asia/Ho_Chi_Minh'))::date;
      perform app.customer_inbox_add(v_order.tenant_id, v_order.customer_login_id, 'order_refunded', 'order:' || v_order.id::text || ':refund:' || new.id::text,
        jsonb_build_object('amount', new.amount::bigint, 'method', new.reason_code, 'refunded_on', to_char(v_day, 'YYYY-MM-DD')),
        v_order.id, null, null, new.occurred_at);
      update public.outbound_messages o
      set status = 'cancelled', decision = 'superseded', hold_reason = null
      where o.tenant_id = v_order.tenant_id
        and o.dedupe_key = 'customer:order_cancelled:order:' || v_order.id::text
        and o.status in ('queued', 'held');
      if new.reason_code is distinct from 'cash' then
        v_member := app.customer_order_membership(v_order);
        if v_member is not null then
          perform app.enqueue_customer_message(v_order.tenant_id, v_member, 'order_refunded', 'order:' || v_order.id::text || ':' || new.id::text,
            jsonb_build_object('order_id', v_order.id::text, 'amount', new.amount::bigint, 'refunded_on', to_char(v_day, 'YYYY-MM-DD')),
            v_order.store_id, null, new.occurred_at);
        end if;
      end if;
    end if;
  exception when others then
    raise warning 'the customer''s notice of an order event was not written (%)', sqlstate;
  end;
  return null;
end;
$$;

comment on function app.customer_order_notices() is 'trigger after an order event of a customer''s Zalo order, the decision table of the owner''s plan: ready (takeaway) or serving (table) writes order_ready in the app only; a delivery writes order_out_for_delivery when it leaves (with the minutes), order_delivered when it is delivered and order_delivery_failed with the reason code when it fails, in the app only and never with the address; a payment above 0 writes order_receipt (withdrawn when the payment is voided); a cancellation by the shop or the system writes order_cancelled with the reason and, for a paid order, the refund due, and queues the paid message order_cancelled for a member five minutes on; a refund writes order_refunded with the amount, the method and the day, replaces an order_cancelled message not sent yet (superseded), and queues order_refunded for a member unless it was cash handed back at the counter; the customer''s own cancellation writes nothing; a failure never fails the order''s move';

-- 10. The counter's transfer at the door: a VietQR for an order out for delivery -------------------------------------
-- (app.checkout_begin of migration online_payments, with out_for_delivery among the states the counter's VietQR takes)

create or replace function app.checkout_begin(p_request jsonb, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := app.checkout_uuid(p_request ->> 'user_id');
  v_order_id uuid := app.checkout_uuid(p_request ->> 'order_id');
  v_method text := p_request ->> 'method';
  v_key text := p_request ->> 'idempotency_key';
  v_for text := coalesce(p_request ->> 'for', 'customer');
  v_order public.orders;
  v_provider public.payment_providers;
  v_payment public.order_payments;
  v_start jsonb;
  v_expires timestamptz;
  v_window integer;
begin
  if p_request is null or jsonb_typeof(p_request) <> 'object' or v_user is null or v_order_id is null
     or v_method is null or v_method not in ('zalo_checkout', 'vietqr') or v_for not in ('customer', 'counter')
     or (v_for = 'counter' and v_method <> 'vietqr') or v_key is null or v_key !~ '^[A-Za-z0-9_-]{8,100}$' then
    raise exception 'an attempt names the user, the order, zalo_checkout or vietqr (vietqr at the counter), for customer or counter, and an idempotency key of 8 to 100 URL-safe characters' using errcode = '22023';
  end if;
  if v_for = 'customer' then
    select o.* into v_order from public.orders o join app.customer_logins l on l.id = o.customer_login_id
    where o.id = v_order_id and l.user_id = v_user for update of o;
  else
    select o.* into v_order from public.orders o where o.id = v_order_id for update;
    if v_order.id is not null and not app.user_has_store_scope(v_user, v_order.tenant_id, v_order.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
      v_order := null;
    end if;
  end if;
  if v_order.id is null then
    return jsonb_build_object('state', 'refused', 'refusal', 'unknown_order', 'replayed', false, 'payment', null);
  end if;
  select p.* into v_payment from public.order_payments p
  join app.payment_attempts a on a.payment_id = p.id
  where p.order_id = v_order.id and p.idempotency_key = v_key;
  if v_payment.id is not null then
    if v_payment.status <> 'pending' then
      return jsonb_build_object('state', 'refused', 'refusal', case v_payment.status when 'succeeded' then 'already_paid' else 'not_pending' end,
        'replayed', true, 'payment', null);
    end if;
    return app.checkout_attempt_json(v_payment.id, true, false);
  end if;
  if v_order.status = 'cancelled' then
    return jsonb_build_object('state', 'refused', 'refusal', 'order_cancelled', 'replayed', false, 'payment', null);
  end if;
  if v_order.payment_status = 'paid' then
    return jsonb_build_object('state', 'refused', 'refusal', 'already_paid', 'replayed', false, 'payment', null);
  end if;
  if v_for = 'counter' and (v_order.status not in ('accepted', 'preparing', 'ready', 'serving', 'out_for_delivery') or v_order.payment_status <> 'unpaid') then
    return jsonb_build_object('state', 'refused', 'refusal', 'not_payable', 'replayed', false, 'payment', null);
  end if;
  v_provider := app.payment_provider_for(v_order.brand_id, v_order.store_id, v_method);
  if v_provider.id is null then
    return jsonb_build_object('state', 'refused', 'refusal', 'provider_off', 'replayed', false, 'payment', null);
  end if;
  select p.* into v_payment from public.order_payments p
  join app.payment_attempts a on a.payment_id = p.id
  where p.order_id = v_order.id and p.status = 'pending' and p.method = v_method and a.expires_at > p_at
  order by p.requested_at desc, p.id
  limit 1;
  if v_payment.id is not null then
    return app.checkout_attempt_json(v_payment.id, true, true);
  end if;
  if v_for = 'customer' then
    v_start := app.checkout_payment_start(v_user, v_order.id, v_method, v_key, p_at);
    if v_start ->> 'state' is distinct from 'pending' then
      return jsonb_build_object('state', 'refused', 'refusal', coalesce(v_start ->> 'refusal', 'not_payable'), 'replayed', false, 'payment', null);
    end if;
    select p.* into v_payment from public.order_payments p where p.id = (v_start ->> 'payment_id')::uuid;
    v_expires := v_order.payment_due_at;
  else
    if v_order.status not in ('accepted', 'preparing', 'ready', 'serving', 'out_for_delivery') or v_order.payment_status <> 'unpaid' then
      return jsonb_build_object('state', 'refused', 'refusal', 'not_payable', 'replayed', false, 'payment', null);
    end if;
    if (select count(*) from public.order_payments p where p.order_id = v_order.id and p.status = 'failed') >= 3 then
      return jsonb_build_object('state', 'refused', 'refusal', 'too_many_attempts', 'replayed', false, 'payment', null);
    end if;
    -- an attempt past its expiry that the minute job has not failed yet does not hold the next one up
    if exists (select 1 from public.order_payments p join app.payment_attempts a on a.payment_id = p.id
               where p.order_id = v_order.id and p.status = 'pending' and a.expires_at > p_at) then
      return jsonb_build_object('state', 'refused', 'refusal', 'attempt_pending', 'replayed', false, 'payment', null);
    end if;
    insert into public.order_payments (tenant_id, store_id, order_id, method, amount, status, provider, idempotency_key, recorded_by, requested_at)
    values (v_order.tenant_id, v_order.store_id, v_order.id, 'vietqr', v_order.total, 'pending', 'vietqr', v_key, v_user, p_at)
    returning * into v_payment;
    perform app.order_event(v_order, 'payment', 'payment_started', 'unpaid', 'unpaid', 'staff', v_user, 'vietqr', null, v_order.total, p_at);
    select s.payment_window_minutes into v_window from public.store_ordering_settings s where s.store_id = v_order.store_id;
    v_expires := p_at + make_interval(mins => coalesce(v_window, 15));
  end if;
  insert into app.payment_attempts (payment_id, tenant_id, store_id, order_id, provider_id, adapter, mode, reference, actor, started_by, expires_at, created_at)
  values (v_payment.id, v_order.tenant_id, v_order.store_id, v_order.id, v_provider.id, v_provider.adapter, v_provider.mode,
    app.checkout_new_reference(case when v_method = 'zalo_checkout' then 'ZC' else v_provider.settings ->> 'reference_prefix' end),
    case when v_for = 'customer' then 'customer' else 'staff' end, v_user, coalesce(v_expires, p_at + interval '15 minutes'), p_at);
  return app.checkout_attempt_json(v_payment.id, false, false);
end;
$$;

comment on function app.checkout_begin(jsonb, timestamptz) is 'the server-only start of an online attempt, for checkout-order after it verified the session (ADR-067): a customer''s own order awaiting its online payment, or (for counter) a VietQR for an accepted unpaid order of a store the staff member works at, a delivery out for delivery included (the transfer at the door, ADR-078); the same idempotency key answers the same attempt (replayed), a pending attempt of the method is resumed under a new key (the same reference), a new one gets a fresh reference and expires with the order''s payment window (the store''s window at the counter); refusals unknown_order, order_cancelled, already_paid, provider_off, not_awaiting_payment, method_differs, too_many_attempts, attempt_pending, not_payable, not_pending; answers the payment, the provider row and the order''s lines, never a secret';

-- 11. Public wrappers and grants -------------------------------------------------------------------------------------

create function public.counter_delivery_act(p_order uuid, p_action text, p_expected_version integer, p_reason text default null, p_shipper uuid default null)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.counter_delivery_act(p_order, p_action, p_expected_version, p_reason, p_shipper, now()); $$;
comment on function public.counter_delivery_act(uuid, text, integer, text, uuid) is 'RPC for the counter web app: app.counter_delivery_act at the current time';

create function public.counter_delivery_shippers(p_store uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.counter_delivery_shippers(p_store); $$;
comment on function public.counter_delivery_shippers(uuid) is 'RPC for the counter web app: app.counter_delivery_shippers';

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in ('delivery_contact_json', 'order_delivery_json', 'order_open_statuses', 'order_cancel_reasons', 'delivery_failure_reasons',
        'order_request_shape', 'order_move', 'order_payment_succeeded', 'counter_record_payment', 'order_json', 'counter_order', 'counter_board',
        'customer_orders', 'customer_place_order', 'customer_check_cart', 'counter_order_act', 'counter_delivery_act', 'counter_delivery_shippers',
        'native_order_invoice', 'einvoice_lines_json', 'customer_order_notices', 'checkout_begin', 'delivery_phone', 'order_ended_at', 'delivery_fee_for')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.counter_delivery_act(uuid, text, integer, text, uuid), public.counter_delivery_shippers(uuid) from public, anon, service_role;
grant execute on function public.counter_delivery_act(uuid, text, integer, text, uuid), public.counter_delivery_shippers(uuid) to authenticated;
