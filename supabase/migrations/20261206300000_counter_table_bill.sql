-- Web ordering, phase 2E (design proposal "multi-system and web ordering" 2.4 Table, 2.9 row 2E, review row 10;
-- ADR-061, ADR-086): the table bill at the counter. A table orders round after round from several phones and from the
-- counter; staff take the money once, when the table asks for the bill ("Tính tiền bàn"):
--
-- 1. counter_table_bill: every order of the table still open (from every phone and from the counter), its lines, which
--    are still to pay, and one total.
-- 2. counter_settle_table: one payment for every unpaid order of the table, or for the rounds staff pick (a split by
--    rounds), or the same orders paid in two payments of two methods, each payment naming its rounds (an order is paid
--    by exactly one payment of its whole total: ADR-061's payment seam, app.order_payment_succeeded, is unchanged).
--    The served rounds are completed in the same step. One request id per bill makes a retry after a lost answer a
--    replay; a lock per table makes two tablets settling one table at once pay it once (the second answers
--    already_paid). Cash and card need the caller's open shift, as "Đã thu" does. Orders of the iPOS bill step are
--    refused (settled_at_till): their money belongs to iPOS (ADR-079).
-- 3. customer_table_orders also shows the rounds of a settlement the caller's party belongs to (one of its own rounds,
--    or a web guest gated at that table before the settlement), for 12 hours, so every phone at the table sees the
--    bill paid ("Đã trả") instead of an empty tab.
--
-- The counter's VietQR stays per order (checkout-order, one attempt per order): a table settled by VietQR pays round by
-- round; a single VietQR over several rounds needs a settlement-level attempt (open question for the owner, 2E report).

-- 1. Settlements ---------------------------------------------------------------------------------------------------------

create table app.table_settlements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  store_id uuid not null,
  table_id uuid not null,
  request_id uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  order_ids uuid[] not null check (cardinality(order_ids) between 1 and 60),
  payments jsonb not null check (jsonb_typeof(payments) = 'array' and jsonb_array_length(payments) between 1 and 2),
  payment_ids uuid[] not null,
  completed_ids uuid[] not null default '{}'::uuid[],
  total numeric(14, 2) not null check (app.native_price_valid(total, 1, 100000000)),
  settled_by uuid references auth.users (id) on delete set null,
  settled_at timestamptz not null,
  unique (store_id, request_id),
  foreign key (tenant_id, store_id) references public.stores (tenant_id, id) on delete cascade
);

create index table_settlements_table_idx on app.table_settlements (table_id, settled_at desc);
create index table_settlements_tenant_idx on app.table_settlements (tenant_id);
create index table_settlements_orders_idx on app.table_settlements using gin (order_ids);

comment on table app.table_settlements is '"Tính tiền bàn" (design proposal 2.4): one settlement of a table at the counter: the orders it paid, its one or two payments ([{method, amount, orders}]), the order_payments rows it wrote, the served orders it completed, its total, who and when; idempotent per store and request id (request_hash tells a replay from a conflict); written only by app.counter_settle_table, read by no API role';

alter table app.table_settlements enable row level security;
revoke all on table app.table_settlements from public, anon, authenticated, service_role;

-- 2. The table bill ------------------------------------------------------------------------------------------------------

create function app.counter_table_bill(p_store_id uuid, p_table_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_table public.store_tables;
  v_orders jsonb;
begin
  if p_table_id is null then
    raise exception 'a table bill names its table' using errcode = '22023';
  end if;
  select t.* into v_table from public.store_tables t where t.id = p_table_id and t.store_id = v_store.id;
  if v_table.id is null then
    raise exception 'the table is not one of the store''s' using errcode = '22023';
  end if;
  -- the open orders of the table, oldest first: never one still awaiting its online payment (not in the queue yet)
  select coalesce(jsonb_agg(app.order_json(o, 'counter', p_at) || jsonb_build_object(
      'payable', o.payment_status = 'unpaid' and not o.till_bill and o.total > 0)
    order by o.placed_at, o.order_no), '[]'::jsonb)
  into v_orders
  from public.orders o
  where o.table_id = v_table.id and o.store_id = v_store.id
    and o.status in ('accepted', 'preparing', 'ready', 'serving');
  return jsonb_build_object(
    'table', jsonb_build_object('id', v_table.id, 'label', v_table.label, 'area', v_table.area),
    'orders', v_orders,
    'total', coalesce((select sum((x ->> 'total')::bigint) from jsonb_array_elements(v_orders) x), 0),
    'unpaid', coalesce((select sum((x ->> 'total')::bigint) from jsonb_array_elements(v_orders) x where (x ->> 'payable')::boolean), 0),
    'paid', coalesce((select sum((x ->> 'total')::bigint) from jsonb_array_elements(v_orders) x where x ->> 'payment_status' = 'paid'), 0),
    'call', (
      select jsonb_build_object('id', c.id, 'called_at', c.created_at, 'reasons', to_jsonb(c.reasons))
      from public.table_calls c where c.table_id = v_table.id and c.acknowledged_at is null
    ),
    'shift_open', app.counter_shift_open(v_store.id, (select auth.uid()), p_at)
  );
end;
$$;

comment on function app.counter_table_bill(uuid, uuid, timestamptz) is '"Tính tiền bàn" (design proposal 2.4): the open orders of a table (accepted to serving, from every phone and from the counter, oldest first) as the counter reads an order, each with payable (unpaid, not of the iPOS bill step, above 0), the table, the total, what is still to pay (unpaid) and what is paid already, the open call with its reasons and whether the caller has an open shift (cash and card need one); owners, managers and staff of the store (42501 otherwise); 22023 for a table of another store';

-- 3. Settling a table ----------------------------------------------------------------------------------------------------

create function app.counter_settle_table(p_store_id uuid, p_table_id uuid, p_order_ids uuid[], p_payments jsonb, p_request_id uuid,
  p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_uid uuid := (select auth.uid());
  v_table public.store_tables;
  v_orders uuid[];
  v_parts jsonb := '[]'::jsonb;
  v_part jsonb;
  v_part_orders uuid[];
  v_covered uuid[] := '{}'::uuid[];
  v_hash text;
  v_existing app.table_settlements;
  v_order public.orders;
  v_count integer;
  v_total numeric := 0;
  v_part_total numeric;
  v_payment public.order_payments;
  v_payment_ids uuid[] := '{}'::uuid[];
  v_completed uuid[] := '{}'::uuid[];
  v_settlement app.table_settlements;
  v_refusal text;
begin
  -- the shape: 1 to 60 distinct orders, one or two payments of cash or card with a whole amount; with two payments
  -- each names its rounds, and the rounds of the two make up the orders exactly
  if p_table_id is null or p_request_id is null then
    raise exception 'a settlement names its table and a request id' using errcode = '22023';
  end if;
  if p_order_ids is null or cardinality(p_order_ids) not between 1 and 60 or array_position(p_order_ids, null) is not null
     or (select count(distinct x) from unnest(p_order_ids) x) <> cardinality(p_order_ids) then
    raise exception 'a settlement names 1 to 60 distinct orders' using errcode = '22023';
  end if;
  v_orders := array(select x from unnest(p_order_ids) x order by x);
  if jsonb_typeof(p_payments) is distinct from 'array' or jsonb_array_length(p_payments) not between 1 and 2 then
    raise exception 'a settlement takes one payment or two' using errcode = '22023';
  end if;
  for v_part in select value from jsonb_array_elements(p_payments) loop
    if jsonb_typeof(v_part) <> 'object'
       or exists (select 1 from jsonb_object_keys(v_part) k where k not in ('method', 'amount', 'orders'))
       or v_part ->> 'method' is null or v_part ->> 'method' not in ('cash', 'card')
       or jsonb_typeof(v_part -> 'amount') is distinct from 'number'
       or not app.native_price_valid((v_part ->> 'amount')::numeric, 1, 100000000) then
      raise exception 'a payment is {method: cash or card, amount: whole dong, orders: its rounds when there are two}' using errcode = '22023';
    end if;
    if v_part ? 'orders' then
      if jsonb_typeof(v_part -> 'orders') <> 'array' or jsonb_array_length(v_part -> 'orders') = 0
         or exists (select 1 from jsonb_array_elements(v_part -> 'orders') e where jsonb_typeof(e) <> 'string' or app.checkout_uuid(e #>> '{}') is null) then
        raise exception 'a payment''s orders are ids of the settlement''s orders' using errcode = '22023';
      end if;
      v_part_orders := array(select (e #>> '{}')::uuid from jsonb_array_elements(v_part -> 'orders') e order by 1);
    elsif jsonb_array_length(p_payments) = 2 then
      raise exception 'each of two payments names its rounds' using errcode = '22023';
    else
      v_part_orders := v_orders;
    end if;
    if not (v_part_orders <@ v_orders) or v_part_orders && v_covered
       or (select count(distinct x) from unnest(v_part_orders) x) <> cardinality(v_part_orders) then
      raise exception 'the payments'' rounds are the settlement''s orders, each in one payment' using errcode = '22023';
    end if;
    v_covered := v_covered || v_part_orders;
    v_parts := v_parts || jsonb_build_array(jsonb_build_object('method', v_part ->> 'method', 'amount', (v_part ->> 'amount')::bigint,
      'orders', to_jsonb(v_part_orders)));
  end loop;
  if cardinality(v_covered) <> cardinality(v_orders) then
    raise exception 'the payments'' rounds make up the settlement''s orders' using errcode = '22023';
  end if;

  select t.* into v_table from public.store_tables t where t.id = p_table_id and t.store_id = v_store.id;
  if v_table.id is null then
    raise exception 'the table is not one of the store''s' using errcode = '22023';
  end if;
  -- one settlement of a table at a time: the second of two tablets waits, then finds the orders paid
  perform pg_advisory_xact_lock(hashtextextended('fnb-table-settle:' || v_table.id::text, 0));
  v_hash := app.sha256_hex(jsonb_build_object('table', v_table.id, 'orders', to_jsonb(v_orders), 'payments', v_parts)::text);
  select s.* into v_existing from app.table_settlements s where s.store_id = v_store.id and s.request_id = p_request_id;
  if v_existing.id is not null then
    if v_existing.request_hash <> v_hash then
      return jsonb_build_object('state', 'refused', 'refusal', 'request_conflict', 'replayed', false);
    end if;
    return jsonb_build_object('state', 'settled', 'refusal', null, 'replayed', true, 'settlement_id', v_existing.id,
      'total', v_existing.total::bigint, 'payments', v_existing.payments, 'completed', to_jsonb(v_existing.completed_ids),
      'settled_at', v_existing.settled_at);
  end if;

  -- the orders, locked in a fixed order: each of this table and store, open, unpaid and payable here
  select count(*) into v_count from public.orders o where o.id = any (v_orders) and o.store_id = v_store.id and o.table_id = v_table.id;
  if v_count <> cardinality(v_orders) then
    return jsonb_build_object('state', 'refused', 'refusal', 'not_at_table', 'replayed', false);
  end if;
  for v_order in select o.* from public.orders o where o.id = any (v_orders) order by o.id for update loop
    v_refusal := case
      when v_order.status in ('cancelled', 'delivery_failed') then 'order_cancelled'
      when v_order.till_bill then 'settled_at_till'
      when v_order.payment_status = 'paid' then 'already_paid'
      when v_order.payment_status <> 'unpaid' or v_order.status not in ('accepted', 'preparing', 'ready', 'serving') or v_order.total <= 0 then 'not_payable'
    end;
    if v_refusal is not null then
      return jsonb_build_object('state', 'refused', 'refusal', v_refusal, 'replayed', false, 'order_id', v_order.id, 'order_no', v_order.order_no);
    end if;
    v_total := v_total + v_order.total;
  end loop;
  -- each payment is exactly the total of its rounds, to the dong
  for v_part in select value from jsonb_array_elements(v_parts) loop
    select coalesce(sum(o.total), 0) into v_part_total from public.orders o
    where o.id in (select (e #>> '{}')::uuid from jsonb_array_elements(v_part -> 'orders') e);
    if (v_part ->> 'amount')::numeric <> v_part_total then
      return jsonb_build_object('state', 'refused', 'refusal', 'amount_differs', 'replayed', false, 'total', v_total::bigint,
        'payments', (select jsonb_agg(p || jsonb_build_object('due', (select coalesce(sum(o.total), 0)::bigint from public.orders o
            where o.id in (select (e #>> '{}')::uuid from jsonb_array_elements(p -> 'orders') e)))) from jsonb_array_elements(v_parts) p));
    end if;
  end loop;
  -- cash and card land in the caller's drawer: an open shift at the store, as for "Đã thu"
  if not app.counter_shift_open(v_store.id, v_uid, p_at) then
    return jsonb_build_object('state', 'refused', 'refusal', 'shift_required', 'replayed', false);
  end if;

  for v_part in select value from jsonb_array_elements(v_parts) loop
    for v_order in select o.* from public.orders o
        where o.id in (select (e #>> '{}')::uuid from jsonb_array_elements(v_part -> 'orders') e) order by o.placed_at, o.id loop
      insert into public.order_payments (tenant_id, store_id, order_id, method, amount, status, recorded_by, requested_at, settled_at, settled_in)
      values (v_order.tenant_id, v_order.store_id, v_order.id, v_part ->> 'method', v_order.total, 'succeeded', v_uid, p_at, p_at, 'app')
      returning * into v_payment;
      v_payment_ids := v_payment_ids || v_payment.id;
      perform app.order_payment_succeeded(v_order.id, v_order.total, 'staff', v_uid, p_at);
      -- a served round leaves with its bill; one still being made stays in the queue, paid
      select o.* into v_order from public.orders o where o.id = v_order.id;
      if v_order.status = 'serving' then
        v_order := app.order_move(v_order, 'completed', 'complete', 'staff', v_uid, null, null, p_at);
        v_completed := v_completed || v_order.id;
      end if;
    end loop;
  end loop;
  insert into app.table_settlements (tenant_id, store_id, table_id, request_id, request_hash, order_ids, payments, payment_ids, completed_ids,
    total, settled_by, settled_at)
  values (v_store.tenant_id, v_store.id, v_table.id, p_request_id, v_hash, v_orders, v_parts, v_payment_ids, v_completed, v_total, v_uid, p_at)
  returning * into v_settlement;
  return jsonb_build_object('state', 'settled', 'refusal', null, 'replayed', false, 'settlement_id', v_settlement.id,
    'total', v_total::bigint, 'payments', v_parts, 'completed', to_jsonb(v_completed), 'settled_at', p_at);
end;
$$;

comment on function app.counter_settle_table(uuid, uuid, uuid[], jsonb, uuid, timestamptz) is '"Tính tiền bàn": takes the money of a table (design proposal 2.4) for 1 to 60 of its orders, all or a subset (a split by rounds), in one payment [{method, amount}] or two [{method, amount, orders}] whose rounds make up the orders; methods cash and card; each payment equals the total of its rounds to the dong (amount_differs with what is due otherwise); every order is paid by one order_payments row of its total through the payment seam and a served one is completed; a lock per table and the request id make it once: the same request again answers the first settlement (replayed), another request with the same id request_conflict; refusals not_at_table (an order of another table or store, or unknown), order_cancelled, settled_at_till (an order of the iPOS bill step), already_paid, not_payable, shift_required (the caller has no open shift at the store); 22023 for a malformed request or a table of another store; owners, managers and staff of the store (42501 otherwise)';

-- 4. The table's tab shows the bill paid ------------------------------------------------------------------------------------

-- latest body in web_table_tab: the rounds of a settlement the caller's party belongs to are shown for 12 hours
create or replace function app.customer_table_orders(p_store_code text, p_table_token text, p_at timestamptz)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_ctx record;
  v_tenant uuid;
  v_found jsonb;
  v_table uuid;
  v_refusal text;
  v_rounds jsonb;
  v_settled uuid[];
begin
  select c.* into v_ctx from app.customer_menu_store(p_store_code) c;
  select s.tenant_id into v_tenant from public.stores s where s.id = v_ctx.store_id;
  v_found := app.customer_table_from_token(v_ctx.login, v_tenant, v_ctx.store_id, p_table_token, p_at);
  if v_found ->> 'state' <> 'ok' then
    return v_found;
  end if;
  v_table := (v_found ->> 'table_id')::uuid;
  -- a web guest reads the table it passed the gate at, within the gate's 12 hours (the token alone is not enough)
  v_refusal := app.web_guest_refusal(v_ctx.login, 'table', v_table, p_at);
  if v_refusal = 'gate_expired' then
    return jsonb_build_object('state', 'refused', 'refusal', v_refusal);
  end if;
  -- the settlements of the caller's party in the last 12 hours: one holding a round of the caller's own, or (a web
  -- guest) made at this table after the guest passed its gate; a party that sits down later sees none of them
  select coalesce(array_agg(distinct x), '{}'::uuid[]) into v_settled
  from app.table_settlements s cross join unnest(s.order_ids) x
  where s.table_id = v_table and s.store_id = v_ctx.store_id and s.settled_at > p_at - interval '12 hours'
    and (
      exists (select 1 from public.orders o where o.id = any (s.order_ids) and o.customer_login_id = (v_ctx.login).id)
      or ((v_ctx.login).channel = 'web' and (v_ctx.login).gate_table_id = v_table and s.settled_at >= (v_ctx.login).gate_table_at)
    );
  -- the table's rounds still open (placed, not awaiting an online payment, not completed or cancelled), from every
  -- phone and from the counter, and those of the party's settlements, oldest first: dishes, quantities and states only
  select coalesce(jsonb_agg(jsonb_build_object(
      'order_no', o.order_no,
      'status', o.status,
      'payment_status', case when o.payment_status = 'paid' then 'paid' else 'unpaid' end,
      'placed_at', o.placed_at,
      'total', o.total::bigint,
      'mine', o.customer_login_id is not distinct from (v_ctx.login).id,
      'lines', (
        select coalesce(jsonb_agg(jsonb_build_object(
            'item_name', l.item_name,
            'item_name_en', l.item_name_en,
            'size_label', l.size_label,
            'size_label_en', l.size_label_en,
            'quantity', l.quantity,
            'options', (
              select coalesce(jsonb_agg(jsonb_build_object('name', op ->> 'name', 'name_en', op ->> 'name_en')
                order by ordinality), '[]'::jsonb)
              from jsonb_array_elements(l.options) with ordinality as e (op, ordinality)
            )
          ) order by l.line_no), '[]'::jsonb)
        from public.order_lines l
        where l.order_id = o.id
      )
    ) order by o.placed_at, o.order_no), '[]'::jsonb)
  into v_rounds
  from public.orders o
  where o.table_id = v_table
    and o.store_id = v_ctx.store_id
    and ((o.status = any (app.order_open_statuses()) and o.status <> 'awaiting_payment')
         or (o.id = any (v_settled) and o.status = 'completed'));
  return jsonb_build_object(
    'state', 'ok',
    'table', jsonb_build_object('label', v_found ->> 'label', 'area', v_found ->> 'area'),
    'rounds', v_rounds,
    'total', coalesce((select sum((r ->> 'total')::bigint) from jsonb_array_elements(v_rounds) r), 0),
    'unpaid', coalesce((select sum((r ->> 'total')::bigint) from jsonb_array_elements(v_rounds) r
                        where r ->> 'payment_status' = 'unpaid'), 0),
    'call', (
      select jsonb_build_object('called_at', c.created_at, 'reasons', to_jsonb(c.reasons))
      from public.table_calls c
      where c.table_id = v_table and c.acknowledged_at is null
    )
  );
end;
$$;

comment on function app.customer_table_orders(text, text, timestamptz) is '"Bàn 5 đã gọi" (design proposal 2.3 screen 7): the open rounds of the table a token names (every phone and the counter; placed, not completed or cancelled) and, for 12 hours, the completed rounds of a table settlement ("Tính tiền bàn") of the caller''s party (one holding a round of the caller''s own, or for a web guest one made at that table after its gate), each with its number, state, paid or unpaid, time, total, whether it is the caller''s own and its lines (names in both languages, size, quantity, option names; never a note), the running total, what is still unpaid and the open staff call with its reasons; no login, name or phone; refused with table_unknown, rate_limited or, for a web guest without a fresh table gate at that table, gate_expired; 22023 for a malformed token or a store not of the brand';

-- 5. RPCs and grants -----------------------------------------------------------------------------------------------------

create function public.counter_table_bill(p_store uuid, p_table uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select app.counter_table_bill(p_store, p_table, now()); $$;

comment on function public.counter_table_bill(uuid, uuid) is 'RPC for the counter web app: app.counter_table_bill at the current time';

create function public.counter_settle_table(p_store uuid, p_table uuid, p_orders uuid[], p_payments jsonb, p_request_id uuid)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$ select app.counter_settle_table(p_store, p_table, p_orders, p_payments, p_request_id, now()); $$;

comment on function public.counter_settle_table(uuid, uuid, uuid[], jsonb, uuid) is 'RPC for the counter web app: app.counter_settle_table at the current time';

revoke all on function app.counter_table_bill(uuid, uuid, timestamptz), app.counter_settle_table(uuid, uuid, uuid[], jsonb, uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.counter_table_bill(uuid, uuid), public.counter_settle_table(uuid, uuid, uuid[], jsonb, uuid)
  from public, anon, service_role;
grant execute on function public.counter_table_bill(uuid, uuid), public.counter_settle_table(uuid, uuid, uuid[], jsonb, uuid) to authenticated;
