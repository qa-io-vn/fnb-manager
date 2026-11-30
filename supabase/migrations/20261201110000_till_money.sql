-- The iPOS bill step, its money (ADR-079): money taken for an order of the step belongs to iPOS. "Đã thu" at the counter
-- or the door records the method (cash, card, or a transfer to the shop's account) and the amount on the order as
-- settled at the till (order_payments.settled_in = 'till', migration till_bill_step): no shift is needed, it is never in
-- a drawer (the clock-out's expected cash, the shift's reconciliation), never a native payment in the sales facts, and
-- the day's reconciliation shows such orders waiting for iPOS, never as the app's revenue. Back at the shop the bill is
-- paid on iPOS with the same method. The app never refunds it (the bill is voided or refunded on iPOS), never takes it
-- online (the counter's VietQR is refused), and writes no e-invoice for such an order: iPOS issues it, so one sale never
-- gets two invoices or counts twice in revenue.

-- 1. "Đã thu" for iPOS -----------------------------------------------------------------------------------------------

-- counter_record_payment: an order of the step is settled at the till, with a transfer as a third method and no shift

CREATE OR REPLACE FUNCTION app.counter_record_payment(p_order_id uuid, p_method text, p_amount numeric, p_expected_version integer, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order public.orders := app.order_for_counter(p_order_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_uid uuid := (select auth.uid());
  v_payment public.order_payments;
  v_answer jsonb;
begin
  -- an order of the iPOS bill step (ADR-079) is paid on iPOS: cash, card or a transfer to the shop's account
  if p_method is null or p_method not in ('cash', 'card', 'transfer') or (p_method = 'transfer' and not v_order.till_bill) then
    raise exception 'the counter records cash or card, or a transfer for an order of the iPOS bill step' using errcode = '22023';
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
  -- money for iPOS lands in no drawer, so it needs no shift
  if not v_order.till_bill and not app.counter_shift_open(v_order.store_id, v_uid, p_at) then
    return jsonb_build_object('state', 'refused', 'refusal', 'shift_required', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  insert into public.order_payments (tenant_id, store_id, order_id, method, amount, status, recorded_by, requested_at, settled_at, settled_in)
  values (v_order.tenant_id, v_order.store_id, v_order.id, p_method, p_amount, 'succeeded', v_uid, p_at, p_at,
    case when v_order.till_bill then 'till' else 'app' end)
  returning * into v_payment;
  v_answer := app.order_payment_succeeded(v_order.id, p_amount, 'staff', v_uid, p_at);
  select o.* into v_order from public.orders o where o.id = v_order.id;
  return jsonb_build_object('state', 'paid', 'refusal', null, 'replayed', false, 'payment_id', v_payment.id, 'order', app.order_json(v_order, 'counter', p_at));
end;
$function$

;

-- order_payments_need_shift: money settled at the till needs no shift

CREATE OR REPLACE FUNCTION app.order_payments_need_shift()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.method in ('cash', 'card') and new.recorded_by is not null and new.settled_in = 'app'
     and not app.counter_shift_open(new.store_id, new.recorded_by, coalesce(new.settled_at, new.requested_at)) then
    raise exception 'cash and card are recorded only by a person on shift at the store' using errcode = '42501', hint = 'shift_required';
  end if;
  return new;
end;
$function$

;

-- counter_void_payment: a transfer settled at the till is undone like cash

CREATE OR REPLACE FUNCTION app.counter_void_payment(p_payment_id uuid, p_reason text, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_payment public.order_payments;
  v_order public.orders;
  v_uid uuid := (select auth.uid());
  v_reason text := nullif(btrim(p_reason), '');
  v_manager boolean;
begin
  select p.* into v_payment from public.order_payments p where p.id = p_payment_id;
  if v_payment.id is null then
    raise exception 'only a member of the payment''s store acts on it' using errcode = '42501';
  end if;
  v_order := app.order_for_counter(v_payment.order_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  select p.* into v_payment from public.order_payments p where p.id = p_payment_id for update;
  v_manager := app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager']::public.tenant_role[]);
  if v_reason is null or char_length(v_reason) > 200 or v_reason ~ '[[:cntrl:]]' then
    raise exception 'undoing a payment needs a reason of 1 to 200 characters on one line' using errcode = '22023';
  end if;
  if v_payment.status = 'voided' then
    return jsonb_build_object('state', 'voided', 'refusal', null, 'replayed', true, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_payment.status <> 'succeeded' or v_payment.method not in ('cash', 'card', 'transfer') then
    return jsonb_build_object('state', 'refused', 'refusal', 'not_voidable', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.status = 'completed' then
    return jsonb_build_object('state', 'refused', 'refusal', 'order_completed', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if exists (select 1 from public.order_refunds r where r.order_id = v_order.id and r.status <> 'failed') then
    return jsonb_build_object('state', 'refused', 'refusal', 'has_refunds', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if not v_manager and (v_payment.recorded_by is distinct from v_uid or p_at >= v_payment.settled_at + interval '10 minutes') then
    return jsonb_build_object('state', 'refused', 'refusal', 'manager_required', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  update public.order_payments p set status = 'voided', voided_by = v_uid, voided_at = p_at, void_reason = v_reason where p.id = v_payment.id;
  update public.orders o set paid_at = null where o.id = v_order.id;
  v_order := app.order_settle_payment_status(v_order.id, p_at);
  perform app.order_event(v_order, 'payment', 'payment_voided', 'paid', v_order.payment_status::text, 'staff', v_uid, v_payment.method, v_reason, v_payment.amount, p_at);
  return jsonb_build_object('state', 'voided', 'refusal', null, 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
end;
$function$

;

-- 2. The drawer and the day: money settled at the till is not the app's -----------------------------------------

-- shift_cash_flow

CREATE OR REPLACE FUNCTION app.shift_cash_flow(p_shift staff_shifts, p_until timestamp with time zone)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select
    coalesce((select sum(p.amount) from public.order_payments p
      where p.store_id = p_shift.store_id and p.method = 'cash' and p.status = 'succeeded' and p.recorded_by = p_shift.user_id
        and p.settled_in = 'app'
        and p.settled_at >= p_shift.clock_in_at and p.settled_at < p_until), 0)
    - coalesce((select sum(r.amount) from public.order_refunds r
      where r.store_id = p_shift.store_id and r.method = 'cash' and r.status = 'succeeded' and r.recorded_by = p_shift.user_id
        and r.settled_at >= p_shift.clock_in_at and r.settled_at < p_until), 0);
$function$

;

-- staff_shift_reconciliation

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
  v_till record;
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
  where p.store_id = v_shift.store_id and p.method = 'cash' and p.status = 'succeeded' and p.recorded_by = v_shift.user_id and p.settled_in = 'app'
    and p.settled_at >= v_shift.clock_in_at and p.settled_at < v_until;
  select count(distinct r.order_id) as orders, coalesce(sum(r.amount), 0) as total into v_refunds
  from public.order_refunds r
  where r.store_id = v_shift.store_id and r.method = 'cash' and r.status = 'succeeded' and r.recorded_by = v_shift.user_id
    and r.settled_at >= v_shift.clock_in_at and r.settled_at < v_until;
  select count(distinct p.order_id) as orders, coalesce(sum(p.amount), 0) as total into v_card
  from public.order_payments p
  where p.store_id = v_shift.store_id and p.method = 'card' and p.status = 'succeeded' and p.recorded_by = v_shift.user_id and p.settled_in = 'app'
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
  -- the iPOS bill step (ADR-079): the money the person recorded for iPOS bills, on iPOS's side, never in the drawer
  select count(distinct p.order_id) as orders, coalesce(sum(p.amount), 0) as total into v_till
  from public.order_payments p
  where p.store_id = v_shift.store_id and p.settled_in = 'till' and p.status = 'succeeded' and p.recorded_by = v_shift.user_id
    and p.settled_at >= v_shift.clock_in_at and p.settled_at < v_until;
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
        'zalo_checkout', v_online -> 'zalo_checkout',
        'till', jsonb_build_object('count', v_till.orders, 'total', v_till.total::bigint)
      )
    )
  );
end;
$function$

;

-- manager_day_reconciliation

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
  v_till jsonb;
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
  where o.store_id = v_store.id and o.business_date = p_date and o.status not in ('completed', 'cancelled', 'delivery_failed') and p.status = 'succeeded' and p.settled_in = 'app';
  -- cancelled paid orders: the cash still owed back, and the net cash of cancelled orders in the day's drawers
  select coalesce(sum(r.amount), 0) into v_owed
  from public.order_refunds r join public.orders o on o.id = r.order_id
  where o.store_id = v_store.id and o.business_date = p_date and o.status in ('cancelled', 'delivery_failed') and r.method = 'cash' and r.status in ('due', 'pending');
  select coalesce((select sum(p.amount) from public.order_payments p join public.orders o on o.id = p.order_id
      where o.store_id = v_store.id and o.business_date = p_date and o.status in ('cancelled', 'delivery_failed') and p.method = 'cash' and p.status = 'succeeded' and p.settled_in = 'app'), 0)
    - coalesce((select sum(r.amount) from public.order_refunds r join public.orders o on o.id = r.order_id
      where r.store_id = v_store.id and o.status in ('cancelled', 'delivery_failed') and r.method = 'cash' and r.status = 'succeeded'
        and r.settled_at >= v_from and app.refund_business_date(r) = p_date), 0)
  into v_cancelled_cash;
  -- the iPOS bill step (ADR-079): the day's completed orders rung up on iPOS are iPOS's sales, never the app's revenue;
  -- until the nightly sync links their invoice they wait for iPOS
  select jsonb_build_object(
    'completed', count(*),
    'waiting_ipos', jsonb_build_object('count', count(*) filter (where b.invoice_id is null), 'total', coalesce(sum(o.total) filter (where b.invoice_id is null), 0)::bigint),
    'linked', jsonb_build_object('count', count(*) filter (where b.invoice_id is not null), 'net', coalesce(sum(i.net_amount) filter (where b.invoice_id is not null), 0)::bigint),
    'collected_for_ipos', coalesce((select sum(p.amount) from public.order_payments p join public.orders o2 on o2.id = p.order_id
      where o2.store_id = v_store.id and o2.business_date = p_date and p.settled_in = 'till' and p.status = 'succeeded'), 0)::bigint
  ) into v_till
  from public.orders o
  left join public.order_till_bills b on b.order_id = o.id
  left join public.invoices i on i.id = b.invoice_id
  where o.store_id = v_store.id and o.business_date = p_date and o.till_bill and o.status = 'completed';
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
    'matched', v_revenue = v_online + v_card + v_counted and v_open = 0 and v_awaiting = 0,
    'till_bill', v_till
  );
end;
$function$

;

-- 3. No refund and no online payment of iPOS money -----------------------------------------------------------

-- counter_refund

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
  -- the money of an order of the iPOS bill step (ADR-079) belongs to iPOS: it is refunded there, never from the app
  if v_order.till_bill then
    return jsonb_build_object('state', 'refused', 'refusal', 'settled_at_till', 'order', app.order_json(v_order, 'counter', p_at));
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
$function$

;

-- checkout_begin

CREATE OR REPLACE FUNCTION app.checkout_begin(p_request jsonb, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  -- the money of an order of the iPOS bill step (ADR-079) belongs to iPOS: never taken online, the counter's VietQR
  -- included (a transfer at the door goes to the shop's own account and is recorded with counter_record_payment)
  if v_order.till_bill then
    return jsonb_build_object('state', 'refused', 'refusal', 'settled_at_till', 'replayed', false, 'payment', null);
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
$function$

;

-- 4. No e-invoice: iPOS issues it ----------------------------------------------------------------------------

-- einvoice_reconcile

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
  -- an order of the iPOS bill step (ADR-079): iPOS issues its e-invoice, so the app writes none (one sale, one invoice)
  if v_order.till_bill then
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
$function$

;

-- einvoice_request_refusal

CREATE OR REPLACE FUNCTION app.einvoice_request_refusal(p_order orders, p_at timestamp with time zone)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_window record;
begin
  if exists (select 1 from public.invoice_requests r where r.order_id = p_order.id) then
    return 'already_requested';
  end if;
  -- an order of the iPOS bill step (ADR-079): iPOS issues its invoices, a company invoice included
  if p_order.till_bill then
    return 'invoice_by_till';
  end if;
  if (app.einvoice_provider_for(p_order.brand_id, p_order.store_id)).id is null then
    return 'einvoice_off';
  end if;
  if p_order.payment_status = 'unpaid' or p_order.paid_at is null then
    return 'not_paid';
  end if;
  if p_order.payment_status <> 'paid' or p_order.status = 'cancelled' then
    return 'refunded';
  end if;
  if app.einvoice_order_net(p_order.id) <= 0 then
    return 'nothing_to_invoice';
  end if;
  select w.* into v_window from app.einvoice_window(p_order) w;
  if (p_at at time zone v_window.zone)::date > v_window.last_day then
    return 'window_passed';
  end if;
  return null;
end;
$function$

;

-- einvoice_pill

CREATE OR REPLACE FUNCTION app.einvoice_pill(p_order_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order public.orders;
  v_live public.e_invoices;
  v_head public.e_invoices;
  v_state text;
begin
  select o.* into v_order from public.orders o where o.id = p_order_id;
  v_live := app.einvoice_live(p_order_id);
  -- the document the order waits on: given up first, then failing, then the newest on its way
  select e.* into v_head from public.e_invoices e
  where e.order_id = p_order_id and e.kind in ('sale', 'replacement') and e.state in ('queued', 'issuing', 'failed')
  order by (e.state = 'failed' and e.next_attempt_at is null) desc, (e.state = 'failed') desc, e.queued_at desc, e.id
  limit 1;
  v_state := case
    -- an order of the iPOS bill step (ADR-079): iPOS issues its e-invoice, the app none
    when v_order.till_bill then 'till'
    when v_live.id is not null then 'issued'
    when v_head.id is not null and v_head.state = 'failed' and v_head.next_attempt_at is null then 'failed'
    when v_head.id is not null and v_head.state = 'failed' then 'retrying'
    when v_head.id is not null then 'pending'
    when exists (select 1 from public.e_invoices e where e.order_id = p_order_id and e.kind in ('sale', 'replacement')) then 'cancelled'
    when (app.einvoice_provider_for(v_order.brand_id, v_order.store_id)).id is null then 'off'
    else 'none'
  end;
  return jsonb_build_object(
    'state', v_state,
    'invoice', app.einvoice_doc_json(coalesce(v_live, v_head)),
    'replacing', v_live.id is not null and v_head.id is not null and v_head.kind = 'replacement',
    'corrections_pending', (select count(*) from public.e_invoices e
      where e.order_id = p_order_id and e.kind in ('adjustment', 'cancellation') and e.state in ('queued', 'issuing', 'failed'))::integer,
    'attempts', coalesce(v_head.attempts, 0),
    'next_attempt_at', v_head.next_attempt_at);
end;
$function$

;

-- 5. Comments and grants -------------------------------------------------------------------------------------------

comment on function app.counter_record_payment(uuid, text, numeric, integer, timestamptz) is '"Đã thu": staff record a cash or card payment of an order''s full total (ADR-061: a counter order is completed only after it; a delivery''s money once the shipper is back), with the version they saw; an order of the iPOS bill step (ADR-079) records cash, card or transfer as settled at the till (its money belongs to iPOS: no shift is needed, never in a drawer or the sales facts), and transfer is 22023 for another order; an order paid the same way again is a replay, another payment already_paid, a cancelled order order_cancelled, a failed delivery delivery_failed, another amount amount_differs, a moved order conflict, and a caller without an open shift at the order''s store shift_required (nothing written: the cash would land in no drawer); accepts an order still waiting for its online payment when the customer pays at the counter instead; owners, managers and staff of the store';
comment on function app.order_payments_need_shift() is 'trigger before insert on order_payments: a cash or card payment recorded by a person needs that person''s open shift at the store (42501, hint shift_required), so every cash payment lands in a drawer a clock-out counts; money settled at the till for an iPOS bill (ADR-079) lands in none and needs none';
comment on function app.counter_void_payment(uuid, text, timestamptz) is 'undoes a cash or card payment (or, for an order of the iPOS bill step, a transfer settled at the till) with a reason: by the person who recorded it within 10 minutes, by a manager or owner of the store later; refused not_voidable (another method or state), order_completed, has_refunds, manager_required; a second call is a replay';
comment on function app.shift_cash_flow(public.staff_shifts, timestamptz) is 'the cash a person''s drawer gained during a shift until an instant: the cash payments they recorded settled in the app (never money for an iPOS bill, ADR-079) less the cash refunds they handed back';
comment on function app.manager_day_reconciliation(uuid, date, timestamptz) is 'the day''s reconciliation of a native store''s money (acceptance criterion 6): the native revenue (the invoices of its orders and the refunds of earlier orders handed back on it), by method, the online payments the provider confirmed, the card payments and the cash the day''s shifts counted against what the counter recorded, matched when revenue = online + card + counted cash with every shift closed; paid_not_completed, cash_refund_owed and cancelled_cash explain a difference. The orders of the iPOS bill step (ADR-079) are never the app''s revenue: till_bill {completed, waiting_ipos {count, total} (no synced invoice linked yet), linked {count, net} (the iPOS invoices'' net), collected_for_ipos} shows them apart; owners and managers of the store';
comment on function app.counter_refund(uuid, numeric, text, timestamptz) is 'records a refund of an order with its reason: the due refund of a cancelled paid order or a failed delivery, in full, by any staff member of the store; any other refund (a completed order, a partial amount, an online refund the provider failed, then handed back in cash) by a manager or owner (manager_required otherwise); at most what was paid less earlier refunds (amount_over_refundable). A refund settled in cash needs the caller''s open shift at the order''s store (shift_required otherwise, after the order''s own refusals, nothing written: the cash leaves a counted drawer); card, VietQR and online refunds do not. Cash and card are handed back at once (succeeded); a VietQR payment is refunded by the shop''s own transfer back to the customer and succeeds at once as well; a Zalo Checkout refund is pending until the provider confirms (checkout_refund_confirm). An order of the iPOS bill step (ADR-079) is refused settled_at_till: its money is refunded on iPOS. Every refund is an order_refunds row and an event with who, when and how much; a succeeded one runs the refund hook (stamps back, invoice adjusted)';
comment on function app.einvoice_reconcile(uuid, text, timestamptz) is 'one e-invoice reconciliation of an order, serialised per order: a paid order of a store whose provider is on gets its sale invoice, an order holding nothing cancels what never reached the provider, a difference with what the provider holds queues one correction; an order of the iPOS bill step (ADR-079) gets none: iPOS issues its e-invoice';
comment on function app.einvoice_request_refusal(public.orders, timestamptz) is 'why a company invoice cannot be asked for an order now: already_requested, invoice_by_till (an order of the iPOS bill step: iPOS issues its invoices, ADR-079), einvoice_off, not_paid, refunded, nothing_to_invoice, window_passed; null when it can';
comment on function app.einvoice_pill(uuid) is 'the e-invoice state of an order for the counter''s pill: till (an order of the iPOS bill step: iPOS issues it, ADR-079), issued, failed (given up), retrying, pending, cancelled, off (no provider) or none, with the document that holds the order back, whether a company invoice is replacing the sale invoice, the corrections pending, the attempts and the next attempt';

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in ('counter_record_payment', 'order_payments_need_shift', 'counter_void_payment', 'shift_cash_flow', 'staff_shift_reconciliation',
        'manager_day_reconciliation', 'counter_refund', 'checkout_begin', 'einvoice_reconcile', 'einvoice_request_refusal', 'einvoice_pill')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;
