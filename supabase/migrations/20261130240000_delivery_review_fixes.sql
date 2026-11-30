-- Delivery, review fixes (ADR-078 amended 2026-11-30): what the independent review of migrations delivery_zones,
-- delivery_orders and delivery_privacy found, fixed in a migration of its own so the four applied ones stay as they are.
--
-- 1. A voucher given back by a failed delivery is free again: the unique index that keeps a voucher on one open order
--    left out cancelled orders only, so the next placement with the returned voucher raised 23505.
-- 2. A paid delivery can fail. Money taken at the door (cash, card or the counter's VietQR, which cannot be voided) used to
--    leave "Đã giao" as the only way out, booking a sale, stamps and the voucher for goods never delivered. Now a failed
--    delivery that was paid opens a due refund of what was paid, as a paid cancellation does (the design's section 8:
--    a failed delivery's money goes back through the existing refund), and the counter settles it with counter_refund;
--    "Đã giao" also takes an order partly refunded. The e-invoice queue, its readiness rule and the day's reconciliation
--    treat a failed delivery as they treat a cancelled order; the customer's inbox item says how much is owed back.
-- 3. A refund takes back stamps in proportion to the goods paid, not to a total that includes the delivery fee; a full
--    refund still takes every stamp.
-- 4. The owner's data-subject deletion blanks the delivery details of the subject's orders and of every delivery whose
--    receiver phone is theirs, and counts them (delivery_contacts_blanked).
-- 5. The zones' CHECK helper follows the house rule of the helpers: no PUBLIC or anon execute; authenticated and the
--    service role keep it, since their writes run the CHECK.
-- 6. A store offers delivery only while it takes the counter method (paid at the door): without it every attempt would
--    be refused payment_not_allowed.

-- 1. The voucher's unique index ------------------------------------------------------------------------------------

drop index public.orders_voucher_key;
create unique index orders_voucher_key on public.orders (voucher_id) where voucher_id is not null and status not in ('cancelled', 'delivery_failed');

comment on column public.orders.voucher_id is 'the voucher (C13) the order used, set at placement; at most one order that is neither cancelled nor a failed delivery per voucher (orders_voucher_key); null after the customer''s login and its vouchers are deleted';

-- 2. A paid delivery that fails owes its money back ----------------------------------------------------------------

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
  v_held numeric := 0;
  v_ends boolean := p_to in ('cancelled', 'delivery_failed');
  -- a cancellation owes back a paid order; a failed delivery owes back whatever is still held, a partial refund aside
  v_owes boolean := p_to in ('cancelled', 'delivery_failed') and (p_order.payment_status = 'paid'
    or (p_to = 'delivery_failed' and p_order.payment_status = 'partially_refunded'));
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
  if v_owes and p_order.total > 0 then
    select m.* into v_money from app.order_money(v_order.id) m;
    v_held := v_money.paid - v_money.refunded - v_money.refund_open;
  end if;
  perform app.order_event(v_order, 'status', p_action, p_order.status::text, p_to::text, p_actor_kind, p_actor, p_reason_code, p_reason_text,
    case when v_held > 0 then v_held end, p_at);
  if v_owes and p_order.total = 0 then
    v_order := app.order_settle_payment_status(v_order.id, p_at);
  elsif v_owes then
    select p.* into v_payment from public.order_payments p where p.order_id = v_order.id and p.status = 'succeeded' order by p.settled_at desc, p.id limit 1;
    if v_held > 0 then
      insert into public.order_refunds (tenant_id, store_id, order_id, payment_id, method, amount, status, reason, requested_by, requested_at)
      values (v_order.tenant_id, v_order.store_id, v_order.id, v_payment.id, coalesce(v_payment.method, 'cash'),
        v_held, 'due',
        case when p_to = 'delivery_failed' then 'delivery failed: ' else 'order cancelled: ' end || coalesce(p_reason_code, 'cancelled'),
        p_actor, p_at);
    end if;
    v_order := app.order_settle_payment_status(v_order.id, p_at);
    perform app.order_event(v_order, 'payment', 'refund_due', p_order.payment_status::text, v_order.payment_status::text, p_actor_kind, p_actor,
      p_reason_code, null, v_held, p_at);
  end if;
  if v_ends then
    perform app.order_after_cancel(v_order, p_at);
  end if;
  if p_to = 'completed' then
    perform app.order_after_completion(v_order, p_at);
  end if;
  return v_order;
end;
$$;

comment on function app.order_move(public.orders, public.order_status, text, text, uuid, text, text, timestamptz) is 'the one writer of an order''s lifecycle: moves it, gives it its number when it is accepted, moves its version and change cursor, stamps the step''s time (a delivery''s departure and failure with its reason too); a cancellation records who and why; a cancellation of a paid order or a failed delivery that holds money opens a due refund of what is still held (reason "order cancelled: <code>" or "delivery failed: <code>", with its event and amount; a free order has nothing to hand back and becomes unpaid) and gives back a stamp reward or voucher the order used; a completion runs the completion hook (stamps, voucher used, sales facts); callers check that the transition is in the lifecycle';

create or replace function app.counter_delivery_act(p_order_id uuid, p_action text, p_expected_version integer, p_reason text default null,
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
  if p_action = 'delivered' and v_order.payment_status not in ('paid', 'partially_refunded') then
    return jsonb_build_object('state', 'refused', 'refusal', 'payment_required', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  -- a transfer still open could land after the failure: the counter waits for it or for the code to lapse first
  if p_action = 'delivery_failed' and exists (select 1 from public.order_payments p where p.order_id = v_order.id and p.status = 'pending') then
    return jsonb_build_object('state', 'refused', 'refusal', 'payment_pending', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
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

comment on function app.counter_delivery_act(uuid, text, integer, text, uuid, timestamptz) is 'the counter''s delivery steps (ADR-078): out_for_delivery ("Bắt đầu giao", ready -> out_for_delivery; the shipper an active roster entry of the store, by default the caller''s own entry; shipper_unknown otherwise), delivered ("Đã giao", out_for_delivery -> completed, once paid or partly refunded: payment_required otherwise; stamps and the sale follow), delivery_failed ("Giao không thành công", out_for_delivery -> delivery_failed with not_reachable, refused, address_wrong or other:<text> of at most 100 characters without a phone number; money taken is owed back as a due refund the counter settles; refused payment_pending while a VietQR is still open; the reward or voucher it used is given back, nothing is earned). The same target again is a replay; another version conflict; another order type not_delivery; anything else refused as data (not_allowed, already_cancelled, already_completed, already_failed). Owners, managers and staff of the store (42501 otherwise, the same for an unknown order); 22023 for a malformed action, reason or shipper';

CREATE OR REPLACE FUNCTION app.einvoice_reconcile(p_order_id uuid, p_reason text, p_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order public.orders;
  v_net numeric;
  v_doc record;
  v_live public.e_invoices;
  v_sent public.e_invoices;
  v_in_flight boolean;
  v_correction public.e_invoices;
  v_provider public.einvoice_providers;
begin
  perform pg_advisory_xact_lock(hashtextextended('fnb-einvoice:' || p_order_id::text, 0));
  select o.* into v_order from public.orders o where o.id = p_order_id;
  if v_order.id is null then
    return;
  end if;
  v_net := app.einvoice_order_net(v_order.id);
  if v_net <= 0 then
    -- what never reached the provider is not owed any more
    for v_doc in
      select e.id, e.request_id from public.e_invoices e
      where e.order_id = v_order.id and e.kind in ('sale', 'replacement') and e.state in ('queued', 'failed') and e.attempts = 0
      for update
    loop
      update public.e_invoices e
      set state = 'cancelled', cancel_reason = 'order_unpaid', settled_at = p_at, next_attempt_at = null, gave_up_at = null
      where e.id = v_doc.id;
      if v_doc.request_id is not null then
        update public.invoice_requests r set status = 'cancelled', closed_at = p_at
        where r.id = v_doc.request_id and r.status in ('received', 'issuing', 'failed');
      end if;
    end loop;
  end if;
  -- a sale or company invoice that is, or may be, at the provider
  select e.* into v_sent from public.e_invoices e
  where e.order_id = v_order.id and e.kind in ('sale', 'replacement')
    and (e.state in ('issuing', 'issued', 'adjusted') or (e.state in ('queued', 'failed') and e.attempts > 0))
  order by e.queued_at desc, e.id
  limit 1;
  if v_sent.id is not null then
    v_live := app.einvoice_live(v_order.id);
    v_in_flight := exists (select 1 from public.e_invoices e
      where e.order_id = v_order.id and e.kind in ('sale', 'replacement')
        and (e.state = 'issuing' or (e.state in ('queued', 'failed') and e.attempts > 0)));
    if v_in_flight or v_live.id is null or app.einvoice_provider_amount(v_live) <> v_net then
      select e.* into v_correction from public.e_invoices e
      where e.order_id = v_order.id and e.kind in ('adjustment', 'cancellation') and e.state = 'queued'
      for update;
      if v_correction.id is not null then
        update public.e_invoices e set kind = case when v_net <= 0 then 'cancellation' else 'adjustment' end where e.id = v_correction.id;
      else
        insert into public.e_invoices (tenant_id, store_id, order_id, provider_id, kind, state, reason, queued_at)
        values (v_order.tenant_id, v_order.store_id, v_order.id, coalesce(v_live.provider_id, v_sent.provider_id),
          case when v_net <= 0 then 'cancellation' else 'adjustment' end, 'queued',
          case when p_reason in ('refund', 'payment_voided') then p_reason else 'refund' end, p_at);
      end if;
    end if;
    return;
  end if;
  if v_net > 0 and v_order.status not in ('cancelled', 'delivery_failed') and v_order.payment_status in ('paid', 'partially_refunded')
     and not exists (select 1 from public.e_invoices e where e.order_id = v_order.id and e.kind = 'sale' and e.state not in ('cancelled', 'replaced')) then
    v_provider := app.einvoice_provider_for(v_order.brand_id, v_order.store_id);
    if v_provider.id is not null then
      insert into public.e_invoices (tenant_id, store_id, order_id, provider_id, kind, state, reason, queued_at)
      values (v_order.tenant_id, v_order.store_id, v_order.id, v_provider.id, 'sale', 'queued', 'paid', p_at);
    end if;
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION app.einvoice_ready(p_invoice e_invoices, p_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(
    (p_invoice.state = 'queued' or (p_invoice.state = 'failed' and p_invoice.next_attempt_at <= p_at)
      or (p_invoice.state = 'issuing' and p_invoice.claimed_until <= p_at))
    and exists (select 1 from public.einvoice_providers p where p.id = p_invoice.provider_id and p.mode <> 'off')
    and case p_invoice.kind
      when 'sale' then not exists (select 1 from public.orders o, app.order_money(o.id) m
        where o.id = p_invoice.order_id and o.status in ('cancelled', 'delivery_failed') and m.refund_open > 0)
      when 'replacement' then p_invoice.attempts > 0 or exists (select 1 from public.e_invoices s
        where s.order_id = p_invoice.order_id and s.kind = 'sale' and s.state in ('issued', 'adjusted'))
      else not exists (select 1 from public.e_invoices d
        where d.order_id = p_invoice.order_id and d.id <> p_invoice.id
          and ((d.kind in ('sale', 'replacement') and (d.state in ('queued', 'issuing') or (d.state = 'failed' and d.next_attempt_at is not null)))
            or (d.kind in ('adjustment', 'cancellation') and d.state in ('issuing', 'failed') and d.queued_at <= p_invoice.queued_at)))
    end, false);
$function$;

CREATE OR REPLACE FUNCTION app.manager_day_reconciliation(p_store_id uuid, p_date date, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_store public.stores;
  v_from timestamptz;
  v_revenue numeric;
  v_methods jsonb;
  v_online numeric;
  v_card numeric;
  v_cash_invoiced numeric;
  v_expected numeric;
  v_counted numeric;
  v_open integer;
  v_awaiting integer;
  v_unfinished numeric;
  v_owed numeric;
  v_cancelled_cash numeric;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  if v_store.id is null or not app.has_store_scope(v_store.tenant_id, v_store.id, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'not an owner or manager of the store' using errcode = '42501';
  end if;
  if p_date is null then
    raise exception 'a business date' using errcode = '22023';
  end if;
  -- the day's first instant: a refund counted on the day succeeded at or after it (app.refund_business_date)
  v_from := (p_date::timestamp + make_interval(mins => v_store.business_day_start_minutes)) at time zone v_store.timezone;
  -- the native documents of the day: the invoices of its orders and the refunds of earlier orders handed back on it
  select coalesce(sum(i.net_amount), 0) into v_revenue
  from public.invoices i join public.pos_accounts a on a.id = i.pos_account_id and a.connector = 'native'
  where i.store_id = v_store.id and i.business_date = p_date and i.status <> 'voided';
  select coalesce(jsonb_object_agg(x.method, x.amount), '{}'::jsonb) into v_methods
  from (
    select p.payment_method_external_id as method, sum(p.amount)::bigint as amount
    from public.invoice_payments p
    join public.invoices i on i.id = p.invoice_id
    join public.pos_accounts a on a.id = i.pos_account_id and a.connector = 'native'
    where i.store_id = v_store.id and i.business_date = p_date and i.status <> 'voided'
    group by p.payment_method_external_id
  ) x;
  v_card := coalesce((v_methods ->> 'card')::numeric, 0);
  v_cash_invoiced := coalesce((v_methods ->> 'cash')::numeric, 0);
  -- the gateway: the online payments it confirmed for the day's completed orders, less the online refunds of completed
  -- orders it confirmed that count on this day, whichever day their order was
  select coalesce(sum(p.amount), 0)
    - coalesce((select sum(r.amount) from public.order_refunds r join public.orders o2 on o2.id = r.order_id
        where r.store_id = v_store.id and o2.status = 'completed' and r.status = 'succeeded' and r.method in ('zalo_checkout', 'vietqr')
          and r.settled_at >= v_from and app.refund_business_date(r) = p_date), 0)
  into v_online
  from public.order_payments p join public.orders o on o.id = p.order_id
  where o.store_id = v_store.id and o.business_date = p_date and o.status = 'completed'
    and p.method in ('zalo_checkout', 'vietqr') and p.status = 'succeeded' and p.provider_ref is not null;
  select coalesce(sum(s.expected_cash - s.opening_cash), 0), coalesce(sum(s.counted_cash - s.opening_cash), 0),
    count(*) filter (where s.status = 'open'), count(*) filter (where s.status = 'awaiting_confirmation')
  into v_expected, v_counted, v_open, v_awaiting
  from public.staff_shifts s where s.store_id = v_store.id and s.business_date = p_date;
  v_expected := coalesce(v_expected, 0);
  v_counted := coalesce(v_counted, 0);
  select coalesce(sum(p.amount), 0) into v_unfinished
  from public.order_payments p join public.orders o on o.id = p.order_id
  where o.store_id = v_store.id and o.business_date = p_date and o.status not in ('completed', 'cancelled', 'delivery_failed') and p.status = 'succeeded';
  -- cancelled paid orders: the cash still owed back, and the net cash of cancelled orders in the day's drawers
  select coalesce(sum(r.amount), 0) into v_owed
  from public.order_refunds r join public.orders o on o.id = r.order_id
  where o.store_id = v_store.id and o.business_date = p_date and o.status in ('cancelled', 'delivery_failed') and r.method = 'cash' and r.status in ('due', 'pending');
  select coalesce((select sum(p.amount) from public.order_payments p join public.orders o on o.id = p.order_id
      where o.store_id = v_store.id and o.business_date = p_date and o.status in ('cancelled', 'delivery_failed') and p.method = 'cash' and p.status = 'succeeded'), 0)
    - coalesce((select sum(r.amount) from public.order_refunds r join public.orders o on o.id = r.order_id
      where r.store_id = v_store.id and o.status in ('cancelled', 'delivery_failed') and r.method = 'cash' and r.status = 'succeeded'
        and r.settled_at >= v_from and app.refund_business_date(r) = p_date), 0)
  into v_cancelled_cash;
  return jsonb_build_object(
    'store_id', v_store.id,
    'business_date', p_date,
    'revenue', v_revenue::bigint,
    'by_method', v_methods,
    'online_confirmed', v_online::bigint,
    'card', v_card::bigint,
    'cash', jsonb_build_object('invoiced', v_cash_invoiced::bigint, 'expected', v_expected::bigint, 'counted', v_counted::bigint,
      'difference', (v_counted - v_expected)::bigint),
    'shifts_open', v_open,
    'shifts_awaiting_confirmation', v_awaiting,
    'paid_not_completed', v_unfinished::bigint,
    'cash_refund_owed', v_owed::bigint,
    'cancelled_cash', v_cancelled_cash::bigint,
    'difference', (v_revenue - v_online - v_card - v_counted)::bigint,
    'matched', v_revenue = v_online + v_card + v_counted and v_open = 0 and v_awaiting = 0
  );
end;
$function$;

CREATE OR REPLACE FUNCTION app.customer_order_notices()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        jsonb_build_object('order_type', v_order.order_type, 'reason', v_order.delivery_failed_reason,
          'refund_due', case when coalesce(new.amount, 0) > 0 then new.amount::bigint end), v_order.id, null, null, new.occurred_at);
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
$function$;

-- 3. Stamps taken back in proportion to the goods ------------------------------------------------------------------

create or replace function app.stamps_on_refund(p_order public.orders, p_at timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_earned integer;
  v_reversed integer;
  v_money record;
  v_goods numeric;
  v_target integer;
  v_need integer;
  v_card public.stamp_cards;
  v_reward public.stamp_rewards;
  v_take integer;
  v_card_id uuid;
begin
  select e.delta, e.card_id into v_earned, v_card_id from public.stamp_entries e where e.order_id = p_order.id and e.kind = 'order_earned';
  if v_earned is null then
    return 0;
  end if;
  select m.* into v_money from app.order_money(p_order.id) m;
  if v_money.paid <= 0 then
    return 0;
  end if;
  -- the goods paid: what was paid less the delivery fee; a full refund (or a fee as large as the payment) takes every stamp
  v_goods := v_money.paid - coalesce((select o.delivery_fee from public.orders o where o.id = p_order.id), 0);
  v_target := case
    when v_money.refunded >= v_money.paid or v_goods <= 0 then v_earned
    else least(v_earned, round(v_earned * least(v_money.refunded, v_goods) / v_goods)::integer)
  end;
  select coalesce(-sum(e.delta), 0)::integer into v_reversed from public.stamp_entries e where e.order_id = p_order.id and e.kind = 'order_reversed';
  v_need := v_target - v_reversed;
  if v_need <= 0 then
    return 0;
  end if;
  select c.* into v_card from public.stamp_cards c where c.id = v_card_id for update;
  while v_card.stamps < v_need loop
    select r.* into v_reward from public.stamp_rewards r
    where r.card_id = v_card.id and r.status = 'available'
    order by r.issued_at desc, r.id desc limit 1 for update;
    exit when v_reward.id is null;
    update public.stamp_rewards r set status = 'void', voided_at = p_at, void_reason = 'order refunded' where r.id = v_reward.id;
    perform app.stamp_entry(v_card.id, 'reward_voided', v_reward.stamps, p_order.id, v_reward.id, 'system', null, null, p_at);
    select c.* into v_card from public.stamp_cards c where c.id = v_card.id;
    v_reward := null;
  end loop;
  v_take := least(v_need, v_card.stamps);
  perform app.stamp_entry(v_card.id, 'order_reversed', -v_take, p_order.id, null, 'system', null,
    case when v_take < v_need then 'shortfall ' || (v_need - v_take) end, p_at);
  return v_take;
end;
$$;

comment on function app.stamps_on_refund(public.orders, timestamptz) is 'takes back an order''s stamps after a succeeded refund, in proportion to the goods paid (what was paid less the delivery fee): round(earned x refunded / goods), half up, all of them on a full refund, counting what earlier refunds took; voids the newest unused reward first when the card holds too few, and writes what is still missing as a shortfall';

-- 4. The owner's data-subject deletion blanks the delivery details ------------------------------------------------

CREATE OR REPLACE FUNCTION app.dsr_erase_customer(p_request_id uuid, p_actor uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_request public.data_subject_requests;
  v_action uuid;
  v_counts jsonb;
  v_erased jsonb;
  v_key text;
  v_membership uuid;
  v_users uuid[];
  v_rows integer;
  v_phone text;
  v_days jsonb;
  v_day jsonb;
  v_scrubbed integer := 0;
begin
  select r.* into v_request from public.data_subject_requests r where r.id = p_request_id for update;
  if v_request.id is null then
    raise exception 'dsr_delete needs an existing data-subject request' using errcode = '22023';
  end if;
  select a.id into v_action
  from public.data_subject_request_actions a
  where a.request_id = p_request_id and a.action = 'deletion';
  if v_action is not null then
    return app.dsr_action_result(v_action, true);
  end if;
  if v_request.request_type <> 'deletion' then
    raise exception 'dsr_delete deletes only for a deletion request' using errcode = '22023';
  end if;
  if v_request.subject_type <> 'customer' then
    raise exception 'dsr_delete deletes a customer; a member of the tenant is removed through the member functions' using errcode = '22023';
  end if;
  if v_request.subject_id is null then
    raise exception 'the deletion request names no customer yet' using errcode = '22023';
  end if;
  if v_request.status = 'rejected' then
    raise exception 'a rejected request deletes nothing' using errcode = '22023';
  end if;
  if p_at is null or p_at < v_request.received_at then
    raise exception 'the deletion happens after the request was received' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('reconcile_loyalty:' || v_request.tenant_id::text));

  v_counts := jsonb_build_object(
    'memberships', 0, 'loyalty_ledger', 0, 'stamps', 0, 'redemptions', 0, 'receipt_claims', 0, 'pending_checkins', 0,
    'loyalty_queue', 0, 'loyalty_refusals', 0, 'loyalty_requests', 0, 'coupon_codes_quarantined', 0,
    'redemption_invoices_settled', 0, 'consent_records', 0, 'outbound_messages_redacted', 0, 'invoices_unlinked', 0, 'invoices_blanked', 0,
    'sale_records_scrubbed', 0, 'customer_logins', 0, 'auth_users', 0, 'customers', 0
  );

  select count(*) into v_rows
  from app.loyalty_requests q
  join public.memberships m on m.id = q.membership_id
  where m.tenant_id = v_request.tenant_id and m.customer_id = v_request.subject_id;
  v_counts := v_counts || jsonb_build_object('loyalty_requests', v_rows);

  update public.coupon_codes k
  set state = 'quarantined', quarantined_at = p_at
  from public.redemptions r
  join public.memberships m on m.id = r.membership_id
  where m.tenant_id = v_request.tenant_id
    and m.customer_id = v_request.subject_id
    and r.state = 'held'
    and k.id = r.coupon_code_id
    and k.state = 'assigned';
  get diagnostics v_rows = row_count;
  v_counts := v_counts || jsonb_build_object('coupon_codes_quarantined', v_rows);

  with settled as (
    insert into public.loyalty_queue (
      tenant_id, store_id, invoice_id, matched_path, candidate_invoice_ids, reason, state, created_at, resolved_at, resolved_by, resolution_reason
    )
    select r.tenant_id, i.store_id, i.id, 'D', '{}'::uuid[], 'discount_without_redemption', 'dismissed', p_at, p_at, p_actor,
      'the redemption was erased with its member on a data-subject request'
    from public.redemptions r
    join public.memberships m on m.id = r.membership_id
    join public.invoices i on i.id = r.confirmed_invoice_id
    where m.tenant_id = v_request.tenant_id
      and m.customer_id = v_request.subject_id
      and r.state = 'confirmed'
    on conflict (invoice_id, reason) where invoice_id is not null and redemption_id is null do nothing
    returning 1
  )
  select count(*) into v_rows from settled;
  v_counts := v_counts || jsonb_build_object('redemption_invoices_settled', v_rows);

  for v_membership in
    select m.id
    from public.memberships m
    where m.tenant_id = v_request.tenant_id and m.customer_id = v_request.subject_id
    order by m.joined_at, m.id
  loop
    v_erased := app.erase_loyalty_membership(v_membership);
    for v_key in select jsonb_object_keys(v_erased) loop
      v_counts := v_counts || jsonb_build_object(v_key, coalesce((v_counts ->> v_key)::integer, 0) + (v_erased ->> v_key)::integer);
    end loop;
  end loop;

  perform set_config('app.dsr_erasure', 'on', true);
  delete from public.consent_records c
  where c.tenant_id = v_request.tenant_id
    and c.subject_type = 'customer'
    and c.subject_id = v_request.subject_id;
  get diagnostics v_rows = row_count;
  perform set_config('app.dsr_erasure', 'off', true);
  v_counts := v_counts || jsonb_build_object('consent_records', v_rows);

  v_counts := v_counts || jsonb_build_object(
    'outbound_messages_redacted', app.redact_outbound_for_subject(v_request.tenant_id, 'customer', v_request.subject_id)
  );

  select count(*) into v_rows
  from public.invoices i
  where i.tenant_id = v_request.tenant_id and i.customer_id = v_request.subject_id;
  v_counts := v_counts || jsonb_build_object('invoices_unlinked', v_rows);

  -- the POS fields of the customer's invoices are blanked too (owner's default, security.md section 12), and the phone is
  -- remembered as a hash so that a later sync or the nightly re-pull cannot write it back (trigger invoices_blank_erased_phone)
  select app.loyalty_normalize_phone(c.phone) into v_phone
  from public.customers c
  where c.id = v_request.subject_id and c.tenant_id = v_request.tenant_id;
  if v_phone is not null then
    insert into app.erased_phones (tenant_id, phone_hash, erased_at)
    values (v_request.tenant_id, app.phone_hash(v_phone), p_at)
    on conflict (tenant_id, phone_hash) do update set erased_at = excluded.erased_at;
  end if;
  with blanked as (
    update public.invoices i
    set customer_phone = null, customer_name = null
    where i.tenant_id = v_request.tenant_id
      and (i.customer_id = v_request.subject_id or (v_phone is not null and app.loyalty_normalize_phone(i.customer_phone) = v_phone))
    returning i.store_id, i.business_date, i.external_id
  ),
  days as (
    select b.store_id, b.business_date, array_agg(b.external_id order by b.external_id) as external_ids
    from blanked b
    group by b.store_id, b.business_date
  )
  select (select count(*) from blanked),
    (select coalesce(jsonb_agg(to_jsonb(d) order by d.store_id, d.business_date), '[]'::jsonb) from days d)
  into v_rows, v_days;
  v_counts := v_counts || jsonb_build_object('invoices_blanked', v_rows);

  -- and so are the raw POS payloads of those sales, then the phone wherever else the tenant's payloads hold it (G-47)
  for v_day in select d.value from jsonb_array_elements(v_days) as d (value) loop
    v_scrubbed := v_scrubbed + app.scrub_sale_payload_records(
      (v_day ->> 'store_id')::uuid,
      (v_day ->> 'business_date')::date,
      array(select jsonb_array_elements_text(v_day -> 'external_ids')),
      v_phone
    );
  end loop;
  v_scrubbed := v_scrubbed + app.scrub_phone_from_sale_payloads(v_request.tenant_id, v_phone);
  v_counts := v_counts || jsonb_build_object('sale_records_scrubbed', v_scrubbed);

  select coalesce(array_agg(l.user_id), '{}'::uuid[]) into v_users
  from app.customer_logins l
  where l.tenant_id = v_request.tenant_id and l.customer_id = v_request.subject_id;
  v_counts := v_counts || jsonb_build_object('customer_logins', cardinality(v_users));
  -- delivery (ADR-078): the address, note, receiver and phone of the subject's orders, and of every delivery whose
  -- receiver phone is theirs, blanked before the logins go (the login's trigger then finds nothing left)
  update app.order_deliveries d
  set address = null, note = null, receiver_name = null, receiver_phone = null, blanked_at = p_at
  where d.tenant_id = v_request.tenant_id and d.blanked_at is null
    and (d.order_id in (select o.id from public.orders o join app.customer_logins l on l.id = o.customer_login_id
                        where l.tenant_id = v_request.tenant_id and l.customer_id = v_request.subject_id)
         or (v_phone is not null and d.receiver_phone = v_phone));
  get diagnostics v_rows = row_count;
  v_counts := v_counts || jsonb_build_object('delivery_contacts_blanked', v_rows);
  delete from auth.users u
  where u.id = any (v_users)
    and not exists (select 1 from public.tenant_members t where t.user_id = u.id)
    and not exists (select 1 from public.zalo_identities z where z.user_id = u.id);
  get diagnostics v_rows = row_count;
  v_counts := v_counts || jsonb_build_object('auth_users', v_rows);
  delete from app.customer_logins l where l.user_id = any (v_users);

  delete from public.customers c where c.id = v_request.subject_id and c.tenant_id = v_request.tenant_id;
  get diagnostics v_rows = row_count;
  v_counts := v_counts || jsonb_build_object('customers', v_rows);

  update public.data_subject_requests r
  set status = 'completed',
      completed_at = coalesce(r.completed_at, p_at),
      responded_at = coalesce(r.responded_at, p_at),
      handled_by = coalesce(r.handled_by, p_actor)
  where r.id = p_request_id;

  insert into public.data_subject_request_actions (
    tenant_id, request_id, action, acted_by, acted_at, counts, first_response_due_at, completion_due_at, responded_on_time, completed_on_time
  )
  values (
    v_request.tenant_id, p_request_id, 'deletion', p_actor, p_at, v_counts, v_request.first_response_due_at, v_request.completion_due_at,
    coalesce(v_request.responded_at, p_at) <= v_request.first_response_due_at, p_at <= v_request.completion_due_at
  )
  returning id into v_action;
  return app.dsr_action_result(v_action, false);
end;
$function$;

-- 5. The zones' CHECK helper ----------------------------------------------------------------------------------------

revoke all on function app.delivery_area_names_valid(text[]) from public, anon, authenticated, service_role;
grant execute on function app.delivery_area_names_valid(text[]) to authenticated, service_role;

-- 6. Delivery is offered only with the counter method -------------------------------------------------------------

create or replace function app.delivery_offered(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.store_ordering_settings s
    where s.store_id = p_store_id and s.till_mode = 'native' and s.ordering_enabled and 'delivery' = any (s.order_types)
      and 'counter' = any (s.payment_methods)
  ) and exists (select 1 from public.delivery_zones z where z.store_id = p_store_id and z.active);
$$;

comment on function app.delivery_offered(uuid) is 'whether a store offers delivery at all: a native store taking orders, delivery among its order types, the counter method among its payment methods (a delivery is paid at the door) and at least one active zone (whether it takes one now is app.ordering_state for delivery)';

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in ('order_move', 'counter_delivery_act', 'einvoice_reconcile', 'einvoice_ready', 'manager_day_reconciliation',
        'customer_order_notices', 'stamps_on_refund', 'dsr_erase_customer', 'delivery_offered')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;
