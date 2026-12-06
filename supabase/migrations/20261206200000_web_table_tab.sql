-- Web ordering, phase 2D' (table mode of the ordering website; design proposal "multi-system and web ordering" 2.2,
-- 2.3 table screens 7 and 8, 2.5, review rows 10 and 13; ADR-086). Two things a guest at a table needs that the Mini App
-- never asked for:
--
-- 1. "Bàn 5 đã gọi": every round the table has ordered from every phone and from the counter, with its dishes,
--    quantities and state, and the running total, so friends do not order twice and know what the table owes. Read
--    by customer_table_orders, only with the table's current token and (a web guest) a fresh table gate at that table.
--    It carries no login, name, phone or note, nor any other table: a round says only whether it is the caller's own.
-- 2. Reasons on staff calls ("Gọi tính tiền", "Thêm đá", "Dọn bàn", "Thêm chén/khăn", "Khác"): a fixed set of codes on
--    the open call of the table (public.table_calls.reasons); a new reason joins the open call (its time kept), still
--    one open call per table. The two-argument call of the Mini App keeps working (no reason: "Gọi nhân viên").
--    The guest sees the open call and its reasons in customer_table_orders ("Đã gọi · Tính tiền") until staff clear it.
--
-- The counter's map and board show the reasons in phase 2E (counter_table_map, counter_board); nothing of the counter
-- changes here.

-- 1. Call reasons ------------------------------------------------------------------------------------------------------

create function app.table_call_reasons()
returns text[]
language sql
immutable
set search_path = ''
as $$ select array['bill', 'ice', 'clear', 'tableware', 'other']::text[] $$;

comment on function app.table_call_reasons() is 'the reasons a table may call staff for, in the order the counter sorts them (bill first): bill (Tính tiền), ice (Thêm đá), clear (Dọn bàn), tableware (Thêm chén/khăn), other (Khác); a brand names each in its copy pack and may hide some';

revoke all on function app.table_call_reasons() from public, anon, authenticated;

alter table public.table_calls
  add column reasons text[] not null default '{}'::text[],
  add constraint table_calls_reasons_check check (
    reasons <@ array['bill', 'ice', 'clear', 'tableware', 'other']::text[] and cardinality(reasons) <= 5
  );

comment on column public.table_calls.reasons is 'why the table called (design proposal 2.3 screen 8): codes of app.table_call_reasons(), each at most once, in the order they were asked; empty for a plain "Gọi nhân viên"';

-- customer_call_staff with a reason (latest body in web_guest_ordering): one open call per table, a new reason joins it
create function app.customer_call_staff(p_store_code text, p_table_token text, p_reason text, p_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ctx record;
  v_tenant uuid;
  v_found jsonb;
  v_locked timestamptz;
  v_call public.table_calls;
  v_new boolean := false;
  v_added boolean := false;
  v_refusal text;
begin
  if p_reason is not null and not (p_reason = any (app.table_call_reasons())) then
    raise exception 'a call''s reason is one of bill, ice, clear, tableware and other' using errcode = '22023';
  end if;
  select c.* into v_ctx from app.customer_menu_store(p_store_code) c;
  select s.tenant_id into v_tenant from public.stores s where s.id = v_ctx.store_id;
  v_found := app.customer_table_from_token(v_ctx.login, v_tenant, v_ctx.store_id, p_table_token, p_at);
  if v_found ->> 'state' <> 'ok' then
    return v_found;
  end if;
  v_refusal := app.web_guest_refusal(v_ctx.login, 'table', (v_found ->> 'table_id')::uuid, p_at);
  if v_refusal is not null then
    return jsonb_build_object('state', 'refused', 'refusal', v_refusal);
  end if;
  select c.* into v_call from public.table_calls c
  where c.table_id = (v_found ->> 'table_id')::uuid and c.acknowledged_at is null
  for update;
  if v_call.id is null then
    v_locked := app.code_attempt_gate('customer_call_staff', v_tenant, v_ctx.store_id, (v_ctx.login).user_id, p_at);
    if v_locked is not null then
      return jsonb_build_object('state', 'refused', 'refusal', 'rate_limited', 'retry_at', v_locked);
    end if;
    perform app.code_attempt_record('customer_call_staff', v_tenant, v_ctx.store_id, (v_ctx.login).user_id, p_at);
    insert into public.table_calls (tenant_id, store_id, table_id, customer_login_id, created_at, reasons)
    values (v_tenant, v_ctx.store_id, (v_found ->> 'table_id')::uuid, (v_ctx.login).id, p_at,
      case when p_reason is null then '{}'::text[] else array[p_reason] end)
    on conflict (table_id) where acknowledged_at is null do nothing
    returning * into v_call;
    v_new := v_call.id is not null;
    if v_call.id is null then
      select c.* into v_call from public.table_calls c
      where c.table_id = (v_found ->> 'table_id')::uuid and c.acknowledged_at is null
      for update;
    end if;
  end if;
  -- a reason the open call does not have yet joins it; the call keeps its time (the counter sorts by reason, then time)
  if not v_new and p_reason is not null and not (p_reason = any (v_call.reasons)) then
    update public.table_calls c set reasons = c.reasons || p_reason where c.id = v_call.id
    returning * into v_call;
    v_added := true;
  end if;
  return jsonb_build_object('state', 'calling', 'called_at', v_call.created_at, 'reasons', to_jsonb(v_call.reasons),
    'replayed', not v_new and not v_added);
end;
$$;

comment on function app.customer_call_staff(text, text, text, timestamptz) is '"Gọi nhân viên" with an optional reason (design proposal 2.3 screen 8): the table''s token (a web guest: a fresh table gate at that table, gate_expired otherwise); one open call per table: a first call opens it (rate limited per caller as customer_call_staff), a reason it lacks joins it (its time kept), anything else answers the open call (replayed); answers {state: calling, called_at, reasons, replayed}; 22023 for a reason outside bill, ice, clear, tableware, other';

-- the Mini App's call without a reason, as before
create or replace function app.customer_call_staff(p_store_code text, p_table_token text, p_at timestamptz default now())
returns jsonb
language sql
security definer
set search_path = ''
as $$ select app.customer_call_staff(p_store_code, p_table_token, null::text, p_at); $$;

comment on function app.customer_call_staff(text, text, timestamptz) is '"Gọi nhân viên" without a reason (the Mini App): app.customer_call_staff with no reason';

drop function public.customer_call_staff(text, text);

create function public.customer_call_staff(p_store_code text, p_table_token text, p_reason text default null)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$ select app.customer_call_staff(p_store_code, p_table_token, p_reason, now()); $$;

comment on function public.customer_call_staff(text, text, text) is 'RPC for the customer apps (Mini App and ordering website): app.customer_call_staff at the current time, with an optional reason';

-- 2. The table's tab: "Bàn 5 đã gọi" ---------------------------------------------------------------------------------

create function app.customer_table_orders(p_store_code text, p_table_token text, p_at timestamptz)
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
  -- the table's rounds still open (placed, not awaiting an online payment, not completed or cancelled), from every
  -- phone and from the counter, oldest first: dishes, quantities and states only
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
    and o.status = any (app.order_open_statuses())
    and o.status <> 'awaiting_payment';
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

comment on function app.customer_table_orders(text, text, timestamptz) is '"Bàn 5 đã gọi" (design proposal 2.3 screen 7): the open rounds of the table a token names (every phone and the counter; placed, not completed or cancelled), each with its number, state, paid or unpaid, time, total, whether it is the caller''s own and its lines (names in both languages, size, quantity, option names; never a note), the running total, what is still unpaid and the open staff call with its reasons; no login, name or phone; refused with table_unknown, rate_limited or, for a web guest without a fresh table gate at that table, gate_expired; 22023 for a malformed token or a store not of the brand';

create function public.customer_table_orders(p_store_code text, p_table_token text)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $$ select app.customer_table_orders(p_store_code, p_table_token, now()); $$;

comment on function public.customer_table_orders(text, text) is 'RPC for the customer apps: app.customer_table_orders at the current time';

-- 3. Grants --------------------------------------------------------------------------------------------------------------

revoke all on function app.customer_call_staff(text, text, text, timestamptz), app.customer_call_staff(text, text, timestamptz),
  app.customer_table_orders(text, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.customer_call_staff(text, text, text), public.customer_table_orders(text, text)
  from public, anon, service_role;
grant execute on function public.customer_call_staff(text, text, text), public.customer_table_orders(text, text) to authenticated;
