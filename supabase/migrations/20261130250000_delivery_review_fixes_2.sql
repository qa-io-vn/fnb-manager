-- Delivery, review fixes round two (ADR-078 amended again, ADR-068 amended): what a second review of the delivery
-- branch found, in a migration of its own after delivery_review_fixes.
--
-- 1. A VietQR refund settles at once. A bank transfer cannot be reversed through the provider (ADR-068 section 3): the
--    VietQR adapter answers unsupported and the payments job sends only the Zalo Checkout's refunds, so a VietQR refund
--    recorded at the counter stayed pending for ever while the counter read it as done. Now counter_refund records it
--    succeeded at once, as card: the shop has transferred the amount back to the customer from its own account. It is
--    never cash and never in the drawer; the shift's reconciliation lists it beside the card refunds as vietqr_refunds
--    (not in the drawer), and the day's reconciliation already takes VietQR refunds off the gateway's money.
-- 2. A delivery that fails while a refund is pending (a Zalo Checkout refund the provider has not answered) still owes
--    back what the order holds beyond it: order_move opens the due refund for a failed delivery that is paid, partly
--    refunded or refund_pending, and writes the refund_due event only when something is owed.
-- 3. "Đã giao" on an order partly refunded while it was out takes back the stamps that refund covers: the refund ran
--    before any stamp was earned, so counter_delivery_act runs app.stamps_on_refund after the completion (it counts what
--    earlier reversals took, so a second run changes nothing).

-- 1. counter_refund: a VietQR refund succeeds at once ---------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.counter_refund(p_order_id uuid, p_amount numeric, p_reason text, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order public.orders := app.order_for_counter(p_order_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_uid uuid := (select auth.uid());
  v_manager boolean := app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager']::public.tenant_role[]);
  v_reason text := nullif(btrim(p_reason), '');
  v_money record;
  v_due public.order_refunds;
  v_payment public.order_payments;
  v_refund public.order_refunds;
  v_refundable numeric;
  v_settles_due boolean;
  v_method text;
  v_succeeds boolean;
begin
  if p_amount is null or not app.native_price_valid(p_amount, 1, 100000000) then
    raise exception 'a refund is a whole number of dong' using errcode = '22023';
  end if;
  if v_reason is null or char_length(v_reason) > 200 or v_reason ~ '[[:cntrl:]]' then
    raise exception 'a refund needs a reason of 1 to 200 characters on one line' using errcode = '22023';
  end if;
  if v_order.payment_status not in ('paid', 'refund_pending', 'partially_refunded') then
    return jsonb_build_object('state', 'refused', 'refusal', 'not_refundable', 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  select m.* into v_money from app.order_money(v_order.id) m;
  select r.* into v_due from public.order_refunds r where r.order_id = v_order.id and r.status in ('due', 'failed') order by (r.status = 'due') desc, r.requested_at, r.id limit 1 for update;
  v_refundable := v_money.paid - v_money.refunded - (v_money.refund_open - coalesce(v_due.amount, 0));
  if p_amount > v_refundable then
    return jsonb_build_object('state', 'refused', 'refusal', 'amount_over_refundable', 'refundable', v_refundable::bigint, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if not v_manager and (v_due.id is null or p_amount <> v_due.amount or v_due.status = 'failed') then
    return jsonb_build_object('state', 'refused', 'refusal', 'manager_required', 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  select p.* into v_payment from public.order_payments p
  where p.order_id = v_order.id and p.status = 'succeeded'
  order by (p.id = v_due.payment_id) desc, p.settled_at desc, p.id
  limit 1;
  v_settles_due := v_due.id is not null and p_amount = v_due.amount;
  v_method := case when v_settles_due and v_due.status = 'failed' then 'cash' when v_settles_due then v_due.method else v_payment.method end;
  -- cash and card are handed back at the counter; a VietQR transfer is handed back by the shop's own transfer to the
  -- customer (a bank transfer cannot be reversed through the provider, ADR-068 section 3), so it succeeds at once
  v_succeeds := v_payment.method in ('cash', 'card', 'vietqr') or (v_settles_due and v_due.status = 'failed');
  if v_method = 'cash' and v_succeeds and not app.counter_shift_open(v_order.store_id, v_uid, p_at) then
    return jsonb_build_object('state', 'refused', 'refusal', 'shift_required', 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_settles_due then
    update public.order_refunds r
    set status = case when v_succeeds then 'succeeded' else 'pending' end,
        method = v_method,
        recorded_by = v_uid,
        settled_at = case when v_succeeds then p_at end,
        reason = left(r.reason || '; ' || v_reason, 200)
    where r.id = v_due.id
    returning r.* into v_refund;
  else
    insert into public.order_refunds (tenant_id, store_id, order_id, payment_id, method, amount, status, reason, requested_by, requested_at, recorded_by, settled_at)
    values (v_order.tenant_id, v_order.store_id, v_order.id, v_payment.id, v_payment.method, p_amount,
      case when v_succeeds then 'succeeded' else 'pending' end, v_reason, v_uid, p_at, v_uid,
      case when v_succeeds then p_at end)
    returning * into v_refund;
  end if;
  v_order := app.order_settle_payment_status(v_order.id, p_at);
  perform app.order_event(v_order, 'payment', case when v_refund.status = 'succeeded' then 'refunded' else 'refund_requested' end,
    null, v_order.payment_status::text, 'staff', v_uid, v_refund.method, v_reason, v_refund.amount, p_at);
  if v_refund.status = 'succeeded' then
    perform app.order_after_refund(v_order, p_at);
  end if;
  return jsonb_build_object('state', v_refund.status, 'refusal', null, 'refund_id', v_refund.id, 'amount', v_refund.amount::bigint,
    'method', v_refund.method, 'order', app.order_json(v_order, 'counter', p_at));
end;
$function$;

comment on function app.counter_refund(uuid, numeric, text, timestamptz) is 'records a refund of an order with its reason: the due refund of a cancelled paid order or a failed delivery, in full, by any staff member of the store; any other refund (a completed order, a partial amount, an online refund the provider failed, then handed back in cash) by a manager or owner (manager_required otherwise); at most what was paid less earlier refunds (amount_over_refundable). A refund settled in cash needs the caller''s open shift at the order''s store (shift_required otherwise, after the order''s own refusals, nothing written: the cash leaves a counted drawer); card, VietQR and online refunds do not. Cash and card are handed back at once (succeeded); a VietQR payment is refunded by the shop''s own transfer back to the customer and succeeds at once as well (a bank transfer cannot be reversed through the provider, ADR-068 amended; never cash, never in the drawer); a Zalo Checkout refund is pending until the provider confirms (checkout_refund_confirm). Every refund is an order_refunds row and an event with who, when and how much; a succeeded one runs the refund hook (stamps back, invoice adjusted)';

-- 2. The shift's reconciliation lists VietQR refunds outside the drawer --------------------------------------------

CREATE OR REPLACE FUNCTION app.staff_shift_reconciliation(p_shift_id uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := (select auth.uid());
  v_shift public.staff_shifts;
  v_own boolean;
  v_manager boolean;
  v_until timestamptz;
  v_sales record;
  v_refunds record;
  v_card record;
  v_card_refunds record;
  v_vietqr_refunds record;
  v_online jsonb;
begin
  if p_shift_id is null then
    raise exception 'a shift id' using errcode = '22023';
  end if;
  select s.* into v_shift from public.staff_shifts s where s.id = p_shift_id;
  v_own := v_uid is not null and v_shift.user_id = v_uid;
  v_manager := v_uid is not null and v_shift.id is not null
    and app.has_store_scope(v_shift.tenant_id, v_shift.store_id, array['owner', 'manager']::public.tenant_role[]);
  if v_shift.id is null
     or not (v_manager or (v_own and app.has_store_scope(v_shift.tenant_id, v_shift.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]))) then
    raise exception 'only the shift''s person or an owner or manager of its store reads its reconciliation' using errcode = '42501';
  end if;
  if v_own and v_shift.status = 'open' then
    return jsonb_build_object('state', 'refused', 'refusal', 'count_required', 'shift', app.shift_json(v_shift, 'staff'), 'reconciliation', null);
  end if;
  v_until := coalesce(v_shift.clock_out_at, greatest(p_at, v_shift.clock_in_at));
  select count(distinct p.order_id) as orders, coalesce(sum(p.amount), 0) as total into v_sales
  from public.order_payments p
  where p.store_id = v_shift.store_id and p.method = 'cash' and p.status = 'succeeded' and p.recorded_by = v_shift.user_id
    and p.settled_at >= v_shift.clock_in_at and p.settled_at < v_until;
  select count(distinct r.order_id) as orders, coalesce(sum(r.amount), 0) as total into v_refunds
  from public.order_refunds r
  where r.store_id = v_shift.store_id and r.method = 'cash' and r.status = 'succeeded' and r.recorded_by = v_shift.user_id
    and r.settled_at >= v_shift.clock_in_at and r.settled_at < v_until;
  select count(distinct p.order_id) as orders, coalesce(sum(p.amount), 0) as total into v_card
  from public.order_payments p
  where p.store_id = v_shift.store_id and p.method = 'card' and p.status = 'succeeded' and p.recorded_by = v_shift.user_id
    and p.settled_at >= v_shift.clock_in_at and p.settled_at < v_until;
  select count(distinct r.order_id) as orders, coalesce(sum(r.amount), 0) as total into v_card_refunds
  from public.order_refunds r
  where r.store_id = v_shift.store_id and r.method = 'card' and r.status = 'succeeded' and r.recorded_by = v_shift.user_id
    and r.settled_at >= v_shift.clock_in_at and r.settled_at < v_until;
  -- a VietQR refund is the shop's own transfer back to the customer: never in the drawer
  select count(distinct r.order_id) as orders, coalesce(sum(r.amount), 0) as total into v_vietqr_refunds
  from public.order_refunds r
  where r.store_id = v_shift.store_id and r.method = 'vietqr' and r.status = 'succeeded' and r.recorded_by = v_shift.user_id
    and r.settled_at >= v_shift.clock_in_at and r.settled_at < v_until;
  select jsonb_object_agg(m.method, jsonb_build_object('count', coalesce(x.orders, 0), 'total', coalesce(x.total, 0)::bigint)) into v_online
  from (values ('vietqr'), ('zalo_checkout')) as m (method)
  left join (
    select p.method, count(distinct p.order_id) as orders, sum(p.amount) as total
    from public.order_payments p
    where p.store_id = v_shift.store_id and p.method in ('vietqr', 'zalo_checkout') and p.status = 'succeeded'
      and p.settled_at >= v_shift.clock_in_at and p.settled_at < v_until
    group by p.method
  ) x on x.method = m.method;
  return jsonb_build_object(
    'state', 'ok',
    'refusal', null,
    'shift', app.shift_json(v_shift, case when v_manager and not v_own then 'manager' else 'staff' end),
    'reconciliation', jsonb_build_object(
      'from', v_shift.clock_in_at,
      'until', v_until,
      'counted', v_shift.status <> 'open',
      'opening_cash', v_shift.opening_cash::bigint,
      'cash_sales', jsonb_build_object('count', v_sales.orders, 'total', v_sales.total::bigint),
      'cash_refunds', jsonb_build_object('count', v_refunds.orders, 'total', v_refunds.total::bigint),
      'paid_outs', jsonb_build_object('count', 0, 'total', 0),
      'expected_cash', case when v_shift.status <> 'open' then v_shift.expected_cash
        else v_shift.opening_cash + v_sales.total - v_refunds.total end::bigint,
      'counted_cash', v_shift.counted_cash::bigint,
      'cash_difference', v_shift.cash_difference::bigint,
      'matched', case when v_shift.status <> 'open' then v_shift.cash_difference = 0 end,
      'not_in_drawer', jsonb_build_object(
        'card', jsonb_build_object('count', v_card.orders, 'total', v_card.total::bigint),
        'card_refunds', jsonb_build_object('count', v_card_refunds.orders, 'total', v_card_refunds.total::bigint),
        'vietqr', v_online -> 'vietqr',
        'vietqr_refunds', jsonb_build_object('count', v_vietqr_refunds.orders, 'total', v_vietqr_refunds.total::bigint),
        'zalo_checkout', v_online -> 'zalo_checkout'
      )
    )
  );
end;
$function$;

do $$
begin
  execute format('comment on function app.staff_shift_reconciliation(uuid, timestamptz) is %L',
    replace(obj_description('app.staff_shift_reconciliation(uuid, timestamptz)'::regprocedure, 'pg_proc'),
      'the card payments and card refunds the person recorded,',
      'the card payments and card refunds the person recorded, the VietQR refunds the person recorded (the shop''s own transfers back to customers),'));
end;
$$;

-- 3. order_move: a failed delivery owes back what it still holds, a pending refund aside --------------------------

CREATE OR REPLACE FUNCTION app.order_move(p_order orders, p_to order_status, p_action text, p_actor_kind text, p_actor uuid, p_reason_code text, p_reason_text text, p_at timestamp with time zone)
 RETURNS orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order public.orders;
  v_no integer := p_order.order_no;
  v_payment public.order_payments;
  v_money record;
  v_held numeric := 0;
  v_ends boolean := p_to in ('cancelled', 'delivery_failed');
  -- a cancellation owes back a paid order; a failed delivery owes back whatever is still held, a partial refund aside
  v_owes boolean := (p_to = 'cancelled' and p_order.payment_status = 'paid')
    or (p_to = 'delivery_failed' and p_order.payment_status in ('paid', 'partially_refunded', 'refund_pending'));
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
    if v_held > 0 then
      perform app.order_event(v_order, 'payment', 'refund_due', p_order.payment_status::text, v_order.payment_status::text, p_actor_kind, p_actor,
        p_reason_code, null, v_held, p_at);
    end if;
  end if;
  if v_ends then
    perform app.order_after_cancel(v_order, p_at);
  end if;
  if p_to = 'completed' then
    perform app.order_after_completion(v_order, p_at);
  end if;
  return v_order;
end;
$function$;

-- 4. counter_delivery_act: stamps of a partly refunded delivery -----------------------------------------------------

CREATE OR REPLACE FUNCTION app.counter_delivery_act(p_order_id uuid, p_action text, p_expected_version integer, p_reason text DEFAULT NULL::text, p_shipper uuid DEFAULT NULL::uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  -- a refund made while the order was on its way ran before any stamp was earned: take back now what it covers
  -- (app.stamps_on_refund counts what earlier reversals took, so running it again changes nothing)
  if p_action = 'delivered' and v_order.payment_status = 'partially_refunded' then
    perform app.stamps_on_refund(v_order, p_at);
  end if;
  if p_action = 'out_for_delivery' and v_shipper.id is not null then
    update public.orders o set delivery_shipper_id = v_shipper.id where o.id = v_order.id returning o.* into v_order;
  end if;
  return jsonb_build_object('state', 'ok', 'refusal', null, 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
end;
$function$;

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in ('counter_refund', 'staff_shift_reconciliation', 'order_move', 'counter_delivery_act')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;
