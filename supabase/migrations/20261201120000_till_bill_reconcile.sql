-- The iPOS bill step, after the nightly sync (ADR-079): the bills staff typed are matched against the invoices the sync
-- already brought, with no extra iPOS call, and what does not match goes to the managers' list "Hóa đơn cần đối chiếu".
--
-- 1. app.reconcile_order_bills(tenant, date) runs app.till_bill_match for every bill of a business date: the invoice of
--    the store, date and bill key (leading zeros ignored) is linked; its net is compared with the order's total (1.000đ);
--    not found, amount differs, voided, missing (released with "Nhập sau" and never given a number) and not voided (the
--    order was cancelled or failed but iPOS kept the sale) are flagged. It runs first in app.reconcile_loyalty, the step
--    the runner calls after every sync (incremental and nightly): before the phone paths A to D, so the invoice of an app
--    order is already linked when they look, and even for a tenant without a running programme.
-- 2. The phone paths never earn an invoice an app order's bill holds (app.loyalty_invoice_billed), and the staff-mode
--    shadow check leaves the bills of online orders and their invoices to this match.
-- 3. The managers' functions: the list per state with its counts and the last sync, the candidates for a wrong number
--    (synced invoices of the store around the order's time with its total and the app's order source, not linked), the
--    fix (re-runs the match against the data already synced), "Đã kiểm tra" with a note (and, for the stamps, confirm or
--    reverse), and the photo's place for a short signed link.

-- 1. The match of a business date ----------------------------------------------------------------------------------

create function app.reconcile_order_bills(p_tenant_id uuid, p_date date, p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_bill record;
  v_state text;
  v_matched integer := 0;
  v_flagged integer := 0;
  v_pending integer := 0;
  v_checked integer := 0;
begin
  if p_tenant_id is null or p_date is null then
    raise exception 'reconcile_order_bills takes a tenant and a business date' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('reconcile_order_bills:' || p_tenant_id::text || ':' || p_date::text, 0));
  for v_bill in
    select b.id from public.order_till_bills b
    where b.tenant_id = p_tenant_id and b.business_date = p_date
    order by b.created_at, b.id
  loop
    v_state := app.till_bill_match(v_bill.id, p_at);
    if v_state = 'matched' then
      v_matched := v_matched + 1;
    elsif v_state = 'pending' then
      v_pending := v_pending + 1;
    elsif v_state = 'checked' then
      v_checked := v_checked + 1;
    else
      v_flagged := v_flagged + 1;
    end if;
  end loop;
  return jsonb_build_object('till_bills_matched', v_matched, 'till_bills_flagged', v_flagged, 'till_bills_pending', v_pending,
    'till_bills_checked', v_checked);
end;
$$;

comment on function app.reconcile_order_bills(uuid, date, timestamptz) is 'the nightly match of the iPOS bills of a tenant''s business date against the invoices already synced (ADR-079; app.till_bill_match for each bill): links each invoice, flags not_found, amount_differs, voided, missing and not_voided, confirms the stamps of agreeing bills and holds those of flagged ones; never calls iPOS; idempotent; returns counts (till_bills_matched, till_bills_flagged, till_bills_pending, till_bills_checked); service role and the jobs';

create function app.reconcile_order_bills_range(p_tenant_id uuid, p_from date, p_to date, p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_date date;
  v_day jsonb;
  v_counts jsonb := jsonb_build_object('till_bills_matched', 0, 'till_bills_flagged', 0, 'till_bills_pending', 0, 'till_bills_checked', 0);
  v_seen boolean := false;
begin
  if p_tenant_id is null or p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    raise exception 'reconcile_loyalty takes a tenant and a range of at most 63 business days' using errcode = '22023';
  end if;
  for v_date in
    select distinct b.business_date from public.order_till_bills b
    where b.tenant_id = p_tenant_id and b.business_date between p_from and p_to
    order by b.business_date
  loop
    v_day := app.reconcile_order_bills(p_tenant_id, v_date, p_at);
    select jsonb_object_agg(k, coalesce((v_counts ->> k)::integer, 0) + coalesce((v_day ->> k)::integer, 0)) into v_counts
    from jsonb_object_keys(v_counts) k;
    v_seen := true;
  end loop;
  -- a tenant without a bill in the range answers nothing, so the loyalty step's counts stay as they were
  return case when v_seen then v_counts else '{}'::jsonb end;
end;
$$;

comment on function app.reconcile_order_bills_range(uuid, date, date, timestamptz) is 'app.reconcile_order_bills for every business date of a range (at most 63 days, 22023 otherwise) that holds an iPOS bill of the tenant, with the counts summed (an empty object when the range holds none); called first by app.reconcile_loyalty after every sync; internal';

-- 2. The managers' list "Hóa đơn cần đối chiếu" ---------------------------------------------------------------------

create function app.till_bill_problem_states()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['not_found', 'amount_differs', 'voided', 'missing', 'not_voided']::text[];
$$;

comment on function app.till_bill_problem_states() is 'the match states a manager must look at ("Cần xem"): not_found, amount_differs, voided, missing, not_voided';

create function app.till_bill_for_manager(p_bill_id uuid, p_lock boolean)
returns public.order_till_bills
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_bill public.order_till_bills;
begin
  if p_lock then
    select b.* into v_bill from public.order_till_bills b where b.id = p_bill_id for update;
  else
    select b.* into v_bill from public.order_till_bills b where b.id = p_bill_id;
  end if;
  if v_bill.id is null or (select auth.uid()) is null
     or not app.has_store_scope(v_bill.tenant_id, v_bill.store_id, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only an owner or manager of the bill''s store acts on it' using errcode = '42501';
  end if;
  return v_bill;
end;
$$;

comment on function app.till_bill_for_manager(uuid, boolean) is 'a bill for its store''s owners and managers (42501 for anyone else, the same for an unknown bill), locked when asked; internal';

create function app.till_bill_item_json(p_bill public.order_till_bills, p_at timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_bill.id,
    'version', p_bill.version,
    'business_date', to_char(p_bill.business_date, 'YYYY-MM-DD'),
    'order', jsonb_build_object('id', o.id, 'display_no', app.order_display_no(o.order_no), 'type', o.order_type, 'status', o.status,
      'placed_at', o.placed_at, 'out_for_delivery_at', o.out_for_delivery_at, 'completed_at', o.completed_at, 'total', o.total::bigint),
    'bill_no', p_bill.bill_no,
    'bill_total', p_bill.bill_total::bigint,
    'order_total', p_bill.order_total::bigint,
    'difference_reason', p_bill.difference_reason,
    'difference_note', p_bill.difference_note,
    'photo', p_bill.photo_path is not null and p_bill.photo_removed_at is null,
    'photo_removed', p_bill.photo_removed_at is not null,
    'captured', case when p_bill.captured_at is not null then jsonb_build_object('by', p_bill.captured_by,
      'name', app.offer_person_name(p_bill.tenant_id, p_bill.captured_by), 'at', p_bill.captured_at) end,
    'edited', case when p_bill.edited_at is not null then jsonb_build_object('by', p_bill.edited_by,
      'name', app.offer_person_name(p_bill.tenant_id, p_bill.edited_by), 'at', p_bill.edited_at) end,
    'later', case when p_bill.later_at is not null then jsonb_build_object('by', p_bill.later_by,
      'name', app.offer_person_name(p_bill.tenant_id, p_bill.later_by), 'at', p_bill.later_at, 'reason', p_bill.later_reason) end,
    'match_state', p_bill.match_state,
    'checked_state', p_bill.checked_state,
    'matched_at', p_bill.matched_at,
    'checked', case when p_bill.checked_at is not null then jsonb_build_object('by', p_bill.checked_by,
      'name', app.offer_person_name(p_bill.tenant_id, p_bill.checked_by), 'at', p_bill.checked_at, 'note', p_bill.check_note) end,
    'invoice', case when i.id is not null then jsonb_build_object('id', i.id, 'receipt_no', i.receipt_no, 'net_amount', i.net_amount::bigint,
      'status', i.status, 'sold_at', i.sold_at, 'difference', (i.net_amount - o.total)::bigint) end,
    'stamps', app.till_bill_stamps_json(o)
  )
  from public.orders o
  left join public.invoices i on i.id = p_bill.invoice_id
  where o.id = p_bill.order_id;
$$;

comment on function app.till_bill_item_json(public.order_till_bills, timestamptz) is 'a bill as the managers'' list shows it: the order (number, type, state, times, total), the number, totals, reason and note, whether a photo is attached or was removed (never its path), who saved, edited or released it and checked it (names from the roster or the sign-in), the match state (and the state it was checked in), the linked invoice (number, net, status, time, the difference with the order) and the stamps; internal';

create function app.manager_till_bill_queue(p_store_id uuid, p_state text default 'open', p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager']::public.tenant_role[]);
  v_state text := coalesce(p_state, 'open');
begin
  if v_state not in ('open', 'checked', 'matched', 'pending', 'all') then
    raise exception 'a state is open, checked, matched, pending or all' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'store_id', v_store.id,
    'state', v_state,
    'counts', (
      select jsonb_build_object(
        'open', count(*) filter (where b.match_state = any (app.till_bill_problem_states())),
        'checked', count(*) filter (where b.match_state = 'checked'),
        'matched', count(*) filter (where b.match_state = 'matched'),
        'pending', count(*) filter (where b.match_state = 'pending'))
      from public.order_till_bills b where b.store_id = v_store.id
    ),
    'last_sync_at', (
      select max(r.finished_at) from public.sync_runs r
      where r.pos_account_id = v_store.pos_account_id and r.status = 'succeeded'
    ),
    'items', coalesce((
      select jsonb_agg(app.till_bill_item_json(x, p_at) order by x.business_date desc, x.created_at desc, x.id)
      from (
        select b.* from public.order_till_bills b
        where b.store_id = v_store.id
          and (v_state = 'all'
            or (v_state = 'open' and b.match_state = any (app.till_bill_problem_states()))
            or b.match_state = v_state)
        order by b.business_date desc, b.created_at desc, b.id
        limit 200
      ) x
    ), '[]'::jsonb)
  );
end;
$$;

comment on function app.manager_till_bill_queue(uuid, text, timestamptz) is '"Hóa đơn cần đối chiếu" (ADR-079): the iPOS bills of a store for its owners and managers (42501 otherwise): open ("Cần xem": not_found, amount_differs, voided, missing, not_voided; the default), checked ("Đã kiểm tra"), matched ("Khớp"), pending or all, newest business day first, at most 200, each as app.till_bill_item_json; with the counts of open, checked, matched and pending (the badge of Quản lý is open) and the last successful sync of the store''s POS account; 22023 for another state';

create function app.manager_till_bill_candidates(p_bill_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_bill public.order_till_bills := app.till_bill_for_manager(p_bill_id, false);
  v_order public.orders;
  v_source text;
  v_from timestamptz;
  v_to timestamptz;
begin
  select o.* into v_order from public.orders o where o.id = v_bill.order_id;
  select s.till_source into v_source from public.store_ordering_settings s where s.store_id = v_bill.store_id;
  v_from := v_order.placed_at - interval '5 minutes';
  v_to := greatest(v_order.placed_at, coalesce(v_order.out_for_delivery_at, v_order.done_at, v_order.placed_at)) + interval '40 minutes';
  return jsonb_build_object(
    'bill', app.till_bill_item_json(v_bill, p_at),
    'window', jsonb_build_object('from', v_from, 'to', v_to),
    'source', v_source,
    'candidates', coalesce((
      select jsonb_agg(jsonb_build_object('invoice_id', x.id, 'receipt_no', x.receipt_no, 'sold_at', x.sold_at, 'net_amount', x.net_amount::bigint,
        'source_name', x.source_name, 'linked_here', x.id = v_bill.invoice_id) order by x.distance, x.sold_at, x.id)
      from (
        select i.*, abs(extract(epoch from i.sold_at - v_order.placed_at)) as distance
        from public.invoices i join public.pos_accounts a on a.id = i.pos_account_id and a.connector <> 'native'
        where i.store_id = v_bill.store_id
          and i.sold_at between v_from and v_to
          and i.status in ('completed', 'edited')
          and i.receipt_no is not null
          and abs(i.net_amount - v_order.total) <= app.till_bill_tolerance()
          and (v_source is null or lower(btrim(coalesce(i.source_name, ''))) = lower(v_source) or lower(btrim(coalesce(i.source_external_id, ''))) = lower(v_source))
          and not exists (select 1 from public.order_till_bills o where o.invoice_id = i.id and o.id <> v_bill.id)
        order by abs(extract(epoch from i.sold_at - v_order.placed_at)), i.sold_at, i.id
        limit 10
      ) x
    ), '[]'::jsonb)
  );
end;
$$;

comment on function app.manager_till_bill_candidates(uuid, timestamptz) is '"Gợi ý từ dữ liệu iPOS" (ADR-079): for a bill''s owners and managers (42501 otherwise, the same for an unknown bill), the synced invoices of its store that could be its bill: sold from 5 minutes before the order was placed to 40 minutes after it left (or was made), completed or edited, with a receipt number, a net within 1.000đ of the order''s total, of the store''s iPOS order source for app orders when one is set (store_ordering_settings.till_source), and not linked to another bill; nearest in time first, at most 10, with the window and the source; read from data already synced, never from iPOS';

create function app.manager_fix_till_bill(p_bill_id uuid, p_bill_no text, p_expected_version integer, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_bill public.order_till_bills;
  v_order public.orders;
  v_old jsonb;
  v_other public.orders;
  v_new boolean;
begin
  if p_bill_no is null or not app.till_bill_no_valid(p_bill_no) then
    raise exception 'a bill number is 1 to 20 digits as printed, not zeros only' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'a fix names the version of the bill it saw' using errcode = '22023';
  end if;
  v_bill := app.till_bill_for_manager(p_bill_id, true);
  select o.* into v_order from public.orders o where o.id = v_bill.order_id;
  if v_bill.bill_no is not distinct from p_bill_no then
    return jsonb_build_object('state', 'fixed', 'refusal', null, 'replayed', true, 'bill', app.till_bill_item_json(v_bill, p_at));
  end if;
  if v_bill.version <> p_expected_version then
    return jsonb_build_object('state', 'conflict', 'refusal', 'conflict', 'replayed', false, 'bill', app.till_bill_item_json(v_bill, p_at));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fnb-till-bill-key:' || v_bill.store_id::text || ':' || v_bill.business_date::text || ':' || app.bill_key(p_bill_no), 0));
  select o.* into v_other from public.order_till_bills b join public.orders o on o.id = b.order_id
  where b.store_id = v_bill.store_id and b.business_date = v_bill.business_date and b.bill_key = app.bill_key(p_bill_no) and b.id <> v_bill.id;
  if v_other.id is not null then
    return jsonb_build_object('state', 'refused', 'refusal', 'bill_no_taken', 'replayed', false,
      'taken_by', jsonb_build_object('order_id', v_other.id, 'display_no', app.order_display_no(v_other.order_no), 'type', v_other.order_type),
      'bill', app.till_bill_item_json(v_bill, p_at));
  end if;
  v_old := app.till_bill_values(v_bill);
  v_new := v_bill.bill_no is null;
  update public.order_till_bills b
  set bill_no = p_bill_no,
      bill_key = app.bill_key(p_bill_no),
      bill_total = coalesce(b.bill_total, b.order_total),
      captured_by = case when v_new then v_uid else b.captured_by end,
      captured_at = case when v_new then p_at else b.captured_at end,
      edited_by = case when v_new then b.edited_by else v_uid end,
      edited_at = case when v_new then b.edited_at else p_at end,
      invoice_id = null,
      match_state = 'pending',
      checked_state = null,
      matched_at = null,
      version = b.version + 1,
      updated_at = p_at
  where b.id = v_bill.id
  returning b.* into v_bill;
  -- a bill_total still null (released with "Nhập sau") takes the order's total, as the counter prefills it; a zero total
  -- (an order made free) has no bill to type
  perform app.till_bill_log(v_bill, 'fixed', v_uid, v_old, null, p_at);
  update public.bill_captures c
  set invoice_id = null, shadow_state = null, shadow_checked_at = null, bill_no = v_bill.bill_no, bill_key = v_bill.bill_key
  where c.order_id = v_order.id and c.state not in ('reversed', 'rejected', 'expired')
    and not exists (select 1 from public.bill_captures o
                    where o.id <> c.id and o.store_id = c.store_id and o.business_date = c.business_date and o.bill_key = v_bill.bill_key
                      and o.state not in ('rejected', 'expired'));
  perform app.till_bill_match(v_bill.id, p_at);
  perform app.till_bill_credit(v_order.id, v_uid, p_at);
  select b.* into v_bill from public.order_till_bills b where b.id = v_bill.id;
  return jsonb_build_object('state', 'fixed', 'refusal', null, 'replayed', false, 'bill', app.till_bill_item_json(v_bill, p_at));
end;
$$;

comment on function app.manager_fix_till_bill(uuid, text, integer, timestamptz) is '"Sửa số hóa đơn" (ADR-079): an owner or manager of the bill''s store (42501 otherwise, the same for an unknown bill) gives a bill its right number (1 to 20 digits as printed; 22023 otherwise), also a bill released with "Nhập sau" (its total then the order''s); the match runs again at once against the data already synced (no iPOS call), and a completed order without stamps yet earns them; logged with the old and new number. The same number again is a replay; another version conflict; a number another order of the store''s day holds bill_no_taken (with that order). Answers {state fixed | refused | conflict, refusal, replayed, bill}';

create function app.manager_check_till_bill(p_bill_id uuid, p_note text, p_stamps text, p_expected_version integer, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_note text := nullif(btrim(p_note), '');
  v_bill public.order_till_bills;
  v_capture public.bill_captures;
  v_old jsonb;
  v_earned boolean;
begin
  if v_note is null or not app.till_bill_text_ok(v_note, 200) then
    raise exception '"Đã kiểm tra" needs a note of 1 to 200 characters on one line without a phone number' using errcode = '22023';
  end if;
  if p_stamps is not null and p_stamps not in ('confirm', 'reverse') then
    raise exception 'the stamps are confirmed or reversed, or left as they are (null)' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'a check names the version of the bill it saw' using errcode = '22023';
  end if;
  v_bill := app.till_bill_for_manager(p_bill_id, true);
  select c.* into v_capture from public.bill_captures c where c.order_id = v_bill.order_id for update;
  if v_bill.match_state = 'checked' and v_bill.check_note = v_note
     and (p_stamps is null
          or (p_stamps = 'confirm' and v_capture.state = 'confirmed')
          or (p_stamps = 'reverse' and v_capture.state in ('reversed', 'rejected'))) then
    return jsonb_build_object('state', 'checked', 'refusal', null, 'replayed', true, 'bill', app.till_bill_item_json(v_bill, p_at));
  end if;
  if v_bill.version <> p_expected_version then
    return jsonb_build_object('state', 'conflict', 'refusal', 'conflict', 'replayed', false, 'bill', app.till_bill_item_json(v_bill, p_at));
  end if;
  if v_bill.match_state = 'checked' then
    return jsonb_build_object('state', 'refused', 'refusal', 'already_checked', 'replayed', false, 'bill', app.till_bill_item_json(v_bill, p_at));
  end if;
  if not (v_bill.match_state = any (app.till_bill_problem_states())) then
    return jsonb_build_object('state', 'refused', 'refusal', 'nothing_to_check', 'replayed', false, 'bill', app.till_bill_item_json(v_bill, p_at));
  end if;
  if p_stamps is not null and v_capture.id is null then
    return jsonb_build_object('state', 'refused', 'refusal', 'no_stamps', 'replayed', false, 'bill', app.till_bill_item_json(v_bill, p_at));
  end if;
  if p_stamps = 'confirm' and v_capture.state in ('reversed', 'rejected', 'expired') then
    return jsonb_build_object('state', 'refused', 'refusal', 'stamps_reversed', 'replayed', false, 'bill', app.till_bill_item_json(v_bill, p_at));
  end if;
  -- a manager never confirms the stamps of a bill they typed themselves; an owner may
  if p_stamps = 'confirm' and v_capture.state <> 'confirmed' and v_capture.captured_by = v_uid
     and not app.has_store_scope(v_bill.tenant_id, v_bill.store_id, array['owner']::public.tenant_role[]) then
    return jsonb_build_object('state', 'refused', 'refusal', 'own_bill', 'replayed', false, 'bill', app.till_bill_item_json(v_bill, p_at));
  end if;
  if p_stamps = 'confirm' and v_capture.state <> 'confirmed' then
    perform app.bill_confirm(v_capture.id, v_uid, p_at);
    perform app.till_bill_log(v_bill, 'stamps_confirmed', v_uid, app.till_bill_values(v_bill), v_note, p_at);
  elsif p_stamps = 'reverse' and v_capture.state not in ('reversed', 'rejected', 'expired') then
    v_earned := exists (select 1 from public.loyalty_ledger l where l.bill_id = v_capture.id and l.entry_kind = 'earn');
    perform app.bill_reverse(v_capture.id, case when v_earned then 'manager_reversed' else 'manager_rejected' end, v_uid, p_at);
    perform app.till_bill_log(v_bill, 'stamps_reversed', v_uid, app.till_bill_values(v_bill), v_note, p_at);
  end if;
  v_old := app.till_bill_values(v_bill);
  update public.order_till_bills b
  set checked_state = b.match_state, match_state = 'checked', checked_by = v_uid, checked_at = p_at, check_note = v_note,
      version = b.version + 1, updated_at = p_at
  where b.id = v_bill.id
  returning b.* into v_bill;
  perform app.till_bill_log(v_bill, 'checked', v_uid, v_old, v_note, p_at);
  return jsonb_build_object('state', 'checked', 'refusal', null, 'replayed', false, 'bill', app.till_bill_item_json(v_bill, p_at));
end;
$$;

comment on function app.manager_check_till_bill(uuid, text, text, integer, timestamptz) is '"Đã kiểm tra" (ADR-079): an owner or manager of the bill''s store (42501 otherwise, the same for an unknown bill) marks a flagged bill (not_found, amount_differs, voided, missing, not_voided) checked with a note of 1 to 200 characters on one line without a phone number, and may decide the order''s stamps: confirm (stamps held or pending are credited; refused own_bill for a manager who typed the bill, an owner may; stamps_reversed when they were reversed) or reverse (a clawback of what was earned, or the capture rejected); null leaves them. The bill stays checked while the nightly match finds the same problem, another outcome reopens it. The same note again is a replay; another version conflict; refusals already_checked, nothing_to_check (pending or matched), no_stamps. Logged with the note; answers {state checked | refused | conflict, refusal, replayed, bill}; 22023 for a malformed note, stamps decision or version';

create function app.manager_till_bill_photo(p_bill_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_bill public.order_till_bills := app.till_bill_for_manager(p_bill_id, false);
begin
  if v_bill.photo_path is null then
    return jsonb_build_object('state', 'refused', 'refusal', 'no_photo', 'photo', null);
  end if;
  if v_bill.photo_removed_at is not null then
    return jsonb_build_object('state', 'refused', 'refusal', 'photo_removed', 'photo', null);
  end if;
  return jsonb_build_object('state', 'ok', 'refusal', null,
    'photo', jsonb_build_object('bucket', v_bill.photo_bucket, 'path', v_bill.photo_path, 'hash', v_bill.photo_hash, 'signed_seconds', 60));
end;
$$;

comment on function app.manager_till_bill_photo(uuid, timestamptz) is 'where a bill''s photo is, for its store''s owners and managers only (42501 otherwise, the same for an unknown bill): {bucket, path, hash, signed_seconds 60}; the counter asks Storage for a signed link of 60 seconds (the bucket''s policy lets only the owners and managers of the order''s store read it); refusals no_photo, photo_removed (deleted after 30 days)';

-- 3. The phone paths and the staff-mode shadow check leave the app orders' invoices alone -------------------------

-- loyalty_invoice_billed

CREATE OR REPLACE FUNCTION app.loyalty_invoice_billed(p_invoice_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.bill_captures b
    where b.invoice_id = p_invoice_id and b.state not in ('rejected', 'expired', 'reversed')
  )
  -- the iPOS bill of an app order (ADR-079): its stamps come from the order, never from a phone path
  or exists (
    select 1 from public.order_till_bills t where t.invoice_id = p_invoice_id
  );
$function$

;

-- loyalty_shadow_reconcile

CREATE OR REPLACE FUNCTION app.loyalty_shadow_reconcile(p_tenant_id uuid, p_from date, p_to date, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_bill record;
  v_invoice public.invoices;
  v_state text;
  v_matched integer := 0;
  v_flagged integer := 0;
  v_redemptions integer := 0;
  v_store record;
  v_new_flags jsonb := '{}'::jsonb;
begin
  if not exists (
    select 1 from public.loyalty_store_settings s
    where s.tenant_id = p_tenant_id and s.confirmation = 'staff' and s.shadow_reconcile
  ) then
    return '{}'::jsonb;
  end if;
  for v_bill in
    select b.*, s.bill_amount_tolerance as tolerance
    from public.bill_captures b
    join public.loyalty_store_settings s on s.store_id = b.store_id
    where b.tenant_id = p_tenant_id
      and s.confirmation = 'staff'
      and s.shadow_reconcile
      and b.state in ('confirmed', 'awaiting_customer', 'queued')
      and b.shadow_state is null
      and b.source <> 'online_order'
      and b.business_date between p_from and p_to
      and b.created_at <= p_at - interval '30 minutes'
      and exists (select 1 from public.invoices i where i.store_id = b.store_id and i.business_date = b.business_date)
    order by b.created_at, b.id
  loop
    v_invoice := null;
    select i.* into v_invoice
    from public.invoices i
    where i.store_id = v_bill.store_id
      and i.business_date = v_bill.business_date
      and app.bill_key(i.receipt_no) = v_bill.bill_key
      and not exists (select 1 from public.bill_captures o where o.invoice_id = i.id)
      and not exists (select 1 from public.order_till_bills t where t.invoice_id = i.id)
    order by i.sold_at, i.id
    limit 1;
    if v_invoice.id is not null then
      v_state := case when v_invoice.status = 'completed' and abs(v_invoice.net_amount - v_bill.total) <= v_bill.tolerance then 'matched' else 'mismatch' end;
    elsif v_bill.created_at <= p_at - interval '2 hours' then
      v_state := 'no_invoice';
    else
      continue;
    end if;
    update public.bill_captures b
    set shadow_state = v_state, invoice_id = v_invoice.id, shadow_checked_at = p_at
    where b.id = v_bill.id;
    if v_state = 'matched' then
      v_matched := v_matched + 1;
    else
      v_flagged := v_flagged + 1;
      v_new_flags := jsonb_set(v_new_flags, array[v_bill.store_id::text], to_jsonb(coalesce((v_new_flags ->> v_bill.store_id::text)::integer, 0) + 1));
      perform app.loyalty_audit(v_bill.tenant_id, v_bill.store_id, null, 'shadow_flagged', v_bill.id, v_bill.membership_id, v_bill.total,
        jsonb_build_object('shadow_state', v_state), p_at);
    end if;
  end loop;

  with candidates as (
    select r.id as redemption_id, (
      select i.id
      from public.invoices i
      where i.tenant_id = r.tenant_id
        and i.store_id = r.store_id
        and i.status = 'completed'
        and i.sold_at between r.confirmed_at - interval '30 minutes' and r.confirmed_at + interval '30 minutes'
        and (
          (r.pos_discount_name is not null and lower(btrim(i.bill_discount_name)) = lower(btrim(r.pos_discount_name)))
          or (i.voucher_code is not null and upper(btrim(i.voucher_code)) = upper(r.code))
        )
        and not exists (select 1 from public.redemptions o where o.confirmed_invoice_id = i.id)
      order by abs(extract(epoch from i.sold_at - r.confirmed_at)), i.id
      limit 1
    ) as invoice_id
    from public.redemptions r
    join public.loyalty_store_settings s on s.store_id = r.store_id
    where r.tenant_id = p_tenant_id
      and s.confirmation = 'staff'
      and s.shadow_reconcile
      and r.state = 'confirmed'
      and r.confirmed_by is not null
      and r.confirmed_invoice_id is null
      and app.store_business_date(r.store_id, r.confirmed_at) between p_from and p_to
  ),
  linked as (
    update public.redemptions r
    set confirmed_invoice_id = c.invoice_id
    from candidates c
    where r.id = c.redemption_id and c.invoice_id is not null
    returning r.id
  )
  select count(*) into v_redemptions from linked;

  for v_store in select key::uuid as store_id, value::integer as flags from jsonb_each_text(v_new_flags) loop
    perform app.loyalty_staff_alert(p_tenant_id, v_store.store_id, 'shadow_mismatch', v_store.store_id::text,
      jsonb_build_object('new_flags', v_store.flags), p_at);
  end loop;

  return jsonb_build_object('shadow_matched', v_matched, 'shadow_flagged', v_flagged, 'shadow_redemptions_linked', v_redemptions);
end;
$function$

;

-- reconcile_loyalty: the app orders' bills first

CREATE OR REPLACE FUNCTION app.reconcile_loyalty(p_tenant_id uuid, p_from date, p_to date, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_counts jsonb;
  v_bills jsonb;
begin
  -- the iPOS bills of app orders first (ADR-079): their invoices are linked before the phone paths look at them, and
  -- they are matched even for a tenant without a running programme
  v_bills := app.reconcile_order_bills_range(p_tenant_id, p_from, p_to, p_at);
  v_counts := app.reconcile_loyalty_paths(p_tenant_id, p_from, p_to, p_at);
  if v_counts ? 'skipped' then
    return v_counts || v_bills;
  end if;
  v_counts := v_counts || app.loyalty_shadow_reconcile(p_tenant_id, p_from, p_to, p_at);
  v_counts := v_counts || app.reconcile_redemptions(p_tenant_id, p_from, p_to, p_at);
  return v_counts || app.reconcile_rails(p_tenant_id, p_from, p_to, p_at) || v_bills;
end;
$function$

;

-- 4. Comments, the public wrappers and the grants ------------------------------------------------------------------

comment on function app.loyalty_invoice_billed(uuid) is 'whether a live bill of path E is linked to the invoice by the shadow check, or the invoice is the iPOS bill of an app order (ADR-079: its stamps come from the order), so the POS paths never earn the same purchase twice; internal';
comment on function app.loyalty_shadow_reconcile(uuid, date, date, timestamptz) is 'plan phase 8, optional: at stores in staff mode with shadow_reconcile and synced invoices that day, each unchecked live bill at least 30 minutes old is linked to the synced invoice with its bill number (bill_captures.invoice_id) and marked matched (completed, total within bill_amount_tolerance) or mismatch, or no_invoice after two hours; the bills of online orders and the invoices their orders hold are left to app.reconcile_order_bills (ADR-079); an empty object for a tenant without such a store; nothing is blocked or reversed, a flag is audited and raises loyalty_staff_anomaly shadow_mismatch (count-only); a staff-confirmed reward is linked to the invoice carrying its discount or code within 30 minutes (confirmed_invoice_id) so the redemption checks cover it; returns counts; service role only';
comment on function app.reconcile_loyalty(uuid, date, date, timestamptz) is 'the loyalty step after every sync: first the match of the app orders'' iPOS bills (app.reconcile_order_bills_range, ADR-079, even without a running programme), then the matching of paths A to D, the shadow check of staff-mode stores (app.loyalty_shadow_reconcile), the redemption checks and the rail checks; returns their counts (skipped with the bills'' counts when no programme runs)';

create function public.manager_till_bill_queue(p_store uuid, p_state text default 'open')
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.manager_till_bill_queue(p_store, p_state, now()); $$;
comment on function public.manager_till_bill_queue(uuid, text) is 'RPC for the counter web app: app.manager_till_bill_queue';

create function public.manager_till_bill_candidates(p_bill uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.manager_till_bill_candidates(p_bill, now()); $$;
comment on function public.manager_till_bill_candidates(uuid) is 'RPC for the counter web app: app.manager_till_bill_candidates';

create function public.manager_fix_till_bill(p_bill uuid, p_bill_no text, p_expected_version integer)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_fix_till_bill(p_bill, p_bill_no, p_expected_version, now()); $$;
comment on function public.manager_fix_till_bill(uuid, text, integer) is 'RPC for the counter web app: app.manager_fix_till_bill at the current time';

create function public.manager_check_till_bill(p_bill uuid, p_note text, p_stamps text default null, p_expected_version integer default null)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_check_till_bill(p_bill, p_note, p_stamps, p_expected_version, now()); $$;
comment on function public.manager_check_till_bill(uuid, text, text, integer) is 'RPC for the counter web app: app.manager_check_till_bill at the current time';

create function public.manager_till_bill_photo(p_bill uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.manager_till_bill_photo(p_bill, now()); $$;
comment on function public.manager_till_bill_photo(uuid) is 'RPC for the counter web app: app.manager_till_bill_photo';

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in ('reconcile_order_bills', 'reconcile_order_bills_range', 'till_bill_problem_states', 'till_bill_for_manager', 'till_bill_item_json',
        'manager_till_bill_queue', 'manager_till_bill_candidates', 'manager_fix_till_bill', 'manager_check_till_bill', 'manager_till_bill_photo',
        'loyalty_invoice_billed', 'loyalty_shadow_reconcile', 'reconcile_loyalty')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;

-- the jobs run the loyalty step and the match as the service role, as before
grant execute on function app.reconcile_loyalty(uuid, date, date, timestamptz), app.loyalty_shadow_reconcile(uuid, date, date, timestamptz),
  app.loyalty_invoice_billed(uuid), app.reconcile_order_bills(uuid, date, timestamptz) to service_role;

revoke all on function public.manager_till_bill_queue(uuid, text), public.manager_till_bill_candidates(uuid),
  public.manager_fix_till_bill(uuid, text, integer), public.manager_check_till_bill(uuid, text, text, integer),
  public.manager_till_bill_photo(uuid) from public, anon, service_role;
grant execute on function public.manager_till_bill_queue(uuid, text), public.manager_till_bill_candidates(uuid),
  public.manager_fix_till_bill(uuid, text, integer), public.manager_check_till_bill(uuid, text, text, integer),
  public.manager_till_bill_photo(uuid) to authenticated;
