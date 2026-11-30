-- The iPOS bill step, the fixes of its review (ADR-079, review of 2026-12-01):
-- 1. Every counter sees a bill as soon as it changes: a write of an order's bill (a save or an edit, "Nhập sau", a
--    manager's fix or check, a match that changes its state or its invoice) moves the order's change cursor
--    (orders.change_seq), so counter_board sends the order again, with its bill, to every device polling the store; the
--    chip "Chưa nhập iPOS" and the held "Bắt đầu giao" or "Hoàn thành" clear on the others too. The order's version is
--    kept, so an action a device sends with the version it holds is not a conflict because the bill changed. Every
--    writer of a bill locks the order first, then the bill (the counter's save and the gate already did; the match and
--    the managers' fix and check now do too), so two of them never wait on each other in a circle.
-- 2. One sale, one earn: a bill number corrected after the order's stamps stand is refused (bill_earned_elsewhere) when
--    another earn already holds the corrected bill (a capture of the phone programme on its key or its invoice, or a
--    phone path's earn of its invoice). The match flags such a bill earned_elsewhere (on the managers' list, where
--    "Đã kiểm tra" may reverse the order's stamps) and holds the order's stamps not yet confirmed; the candidates a
--    manager picks from say which invoices already earned.
-- 3. An app order is written only under the store's rule at the moment it is written: the insert refuses an app order
--    at a store whose till is iPOS without the bill step (the owner switched the step off while it was being placed) and
--    an app takeaway paid at the counter at a store whose till is native (the owner switched the till meanwhile). The
--    flag of the step and the refusal come from the same read, so an app order of an iPOS store is never written as a
--    native one.

-- 1. A bill's change moves its order's cursor ------------------------------------------------------------------------

create function app.till_bill_touch_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.orders o set change_seq = nextval('app.order_change_seq') where o.id = new.order_id;
  return null;
end;
$$;

comment on function app.till_bill_touch_order() is 'trigger after a bill of the iPOS bill step is written (inserted, or updated to a new version): its order takes the next change cursor (orders.change_seq), so counter_board sends the order again with its bill to every counter of the store; the order''s version is kept (ADR-079)';

create trigger order_till_bills_touch_order_on_insert after insert on public.order_till_bills
  for each row execute function app.till_bill_touch_order();
create trigger order_till_bills_touch_order_on_update after update on public.order_till_bills
  for each row when (old.version is distinct from new.version) execute function app.till_bill_touch_order();

-- till_bill_for_manager: the order before its bill

CREATE OR REPLACE FUNCTION app.till_bill_for_manager(p_bill_id uuid, p_lock boolean)
 RETURNS public.order_till_bills
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_bill public.order_till_bills;
begin
  if p_lock then
    -- the order first, then its bill, as every writer of a bill locks them
    perform 1 from public.orders o where o.id = (select b.order_id from public.order_till_bills b where b.id = p_bill_id) for update;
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
$function$

;

-- 2. One sale, one earn ------------------------------------------------------------------------------------------------

alter table public.order_till_bills drop constraint order_till_bills_match_state_check;
alter table public.order_till_bills add constraint order_till_bills_match_state_check check (
  match_state in ('pending', 'matched', 'not_found', 'amount_differs', 'voided', 'missing', 'not_voided', 'earned_elsewhere', 'checked'));
alter table public.order_till_bills drop constraint order_till_bills_checked_state_check;
alter table public.order_till_bills add constraint order_till_bills_checked_state_check check (
  checked_state is null or checked_state in ('not_found', 'amount_differs', 'voided', 'missing', 'not_voided', 'earned_elsewhere'));

comment on column public.order_till_bills.match_state is 'pending until the store''s day is over and synced; matched (the invoice is there with the order''s total within 1.000đ, or an order that ended unsold has no live sale); not_found; amount_differs (the invoice''s net differs from the order''s total by more than 1.000đ); voided (the invoice was voided on iPOS); missing (released with "Nhập sau" and never given a number); not_voided (the order was cancelled or failed but the iPOS bill is a sale); earned_elsewhere (the order''s stamps stand and another earn holds the same bill: a capture of the phone programme on its key or invoice, or a phone path''s earn of its invoice); checked (a manager looked at one of those and wrote a note; checked_state keeps which)';

CREATE OR REPLACE FUNCTION app.till_bill_problem_states()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select array['not_found', 'amount_differs', 'voided', 'missing', 'not_voided', 'earned_elsewhere']::text[];
$function$

;

create function app.till_bill_earned_elsewhere(p_store_id uuid, p_date date, p_key text, p_capture_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_key is not null and (
    exists (
      select 1 from public.bill_captures c
      where c.store_id = p_store_id and c.business_date = p_date and c.bill_key = p_key
        and c.id is distinct from p_capture_id and c.state not in ('rejected', 'expired', 'reversed')
    )
    or exists (
      select 1
      from public.invoices i join public.pos_accounts a on a.id = i.pos_account_id and a.connector <> 'native'
      where i.store_id = p_store_id and i.business_date = p_date and app.bill_key(i.receipt_no) = p_key and i.status <> 'refund'
        and (
          exists (select 1 from public.bill_captures c
                  where c.invoice_id = i.id and c.id is distinct from p_capture_id and c.state not in ('rejected', 'expired', 'reversed'))
          or exists (select 1 from public.loyalty_ledger l
                     where l.invoice_id = i.id and l.entry_kind = 'earn' and l.bill_id is distinct from p_capture_id
                       and not exists (select 1 from public.loyalty_ledger r where r.entry_kind = 'clawback' and r.source_entry_id = l.id))
        )
    )
  );
$$;

comment on function app.till_bill_earned_elsewhere(uuid, date, text, uuid) is 'whether a bill of a store''s business date (by its key, leading zeros dropped) already earned through another way than the capture named (an order''s own): a live capture of the phone programme on that key, or on an invoice of the store''s POS with that key, or a phone path''s earn of such an invoice not taken back (ADR-079: one sale, one earn); internal';

-- till_bill_match: the order before its bill, and a bill another earn holds is earned_elsewhere

CREATE OR REPLACE FUNCTION app.till_bill_match(p_bill_id uuid, p_at timestamp with time zone)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_bill public.order_till_bills;
  v_order public.orders;
  v_invoice public.invoices;
  v_capture public.bill_captures;
  v_state text;
  v_old jsonb;
  v_day_over boolean;
  v_unsold boolean;
  v_effective text;
  v_live boolean;
begin
  -- the order first, then its bill, as every writer of a bill locks them (a change of the bill moves the order's cursor)
  select o.* into v_order from public.orders o
  where o.id = (select b.order_id from public.order_till_bills b where b.id = p_bill_id) for update;
  select b.* into v_bill from public.order_till_bills b where b.id = p_bill_id for update;
  if v_bill.id is null then
    return null;
  end if;
  v_old := app.till_bill_values(v_bill);
  v_day_over := p_at >= app.till_bill_day_end(v_bill.store_id, v_bill.business_date);
  v_unsold := v_order.status in ('cancelled', 'delivery_failed');
  select c.* into v_capture from public.bill_captures c where c.order_id = v_order.id for update;
  v_live := v_capture.id is not null and v_capture.state not in ('reversed', 'rejected', 'expired');
  if v_bill.bill_no is null then
    v_state := case when v_unsold then 'matched' when v_day_over and v_order.status = 'completed' then 'missing' else 'pending' end;
  else
    select i.* into v_invoice from public.invoices i
    where i.id = v_bill.invoice_id and i.store_id = v_bill.store_id and i.business_date = v_bill.business_date
      and app.bill_key(i.receipt_no) = v_bill.bill_key;
    if v_invoice.id is null then
      select i.* into v_invoice
      from public.invoices i join public.pos_accounts a on a.id = i.pos_account_id and a.connector <> 'native'
      where i.store_id = v_bill.store_id and i.business_date = v_bill.business_date and app.bill_key(i.receipt_no) = v_bill.bill_key
        and i.status <> 'refund'
        and not exists (select 1 from public.order_till_bills o where o.invoice_id = i.id and o.id <> v_bill.id)
      order by (i.status = 'voided'), i.sold_at, i.id
      limit 1;
    end if;
    if v_invoice.id is not null then
      v_state := case
        when v_unsold then case when v_invoice.status = 'voided' then 'matched' else 'not_voided' end
        when v_invoice.status = 'voided' then 'voided'
        when abs(v_invoice.net_amount - v_order.total) > app.till_bill_tolerance() then 'amount_differs'
        else 'matched' end;
    elsif v_day_over and app.till_bill_day_synced(v_bill.store_id, v_bill.business_date) then
      v_state := case when v_unsold then 'matched' else 'not_found' end;
    else
      v_state := 'pending';
    end if;
    -- one sale, one earn: the order's stamps stand and another earn already holds this bill (a capture on its key or
    -- invoice, or a phone path's earn of its invoice); a manager decides which earn stays
    if v_live and not v_unsold and app.till_bill_earned_elsewhere(v_bill.store_id, v_bill.business_date, v_bill.bill_key, v_capture.id) then
      v_state := 'earned_elsewhere';
    end if;
  end if;
  -- a bill a manager checked stays checked while the match finds the same problem; another outcome reopens it
  v_effective := case when v_bill.match_state = 'checked' and v_state = v_bill.checked_state then 'checked' else v_state end;
  if v_effective is distinct from v_bill.match_state or v_invoice.id is distinct from v_bill.invoice_id then
    update public.order_till_bills b
    set match_state = v_effective,
        checked_state = case when v_effective = 'checked' then b.checked_state end,
        invoice_id = v_invoice.id,
        matched_at = case when v_effective = 'pending' then null else p_at end,
        version = b.version + 1,
        updated_at = p_at
    where b.id = v_bill.id
    returning b.* into v_bill;
    if v_effective is distinct from (v_old ->> 'match_state') then
      perform app.till_bill_log(v_bill, case when v_effective in ('matched', 'pending') then 'matched' else 'flagged' end, null, v_old, null, p_at);
    end if;
  end if;
  -- the order's stamps follow the match: the invoice is linked to the capture (so no phone path earns it again), an
  -- agreeing invoice releases stamps waiting for a manager, a problem holds those not yet confirmed; a bill another earn
  -- holds links no invoice to the order's capture
  if v_live then
    if v_bill.bill_no is not null then
      update public.bill_captures c
      set invoice_id = case when v_invoice.id is not null and v_state <> 'earned_elsewhere'
              and not exists (select 1 from public.bill_captures o where o.invoice_id = v_invoice.id and o.id <> c.id)
            then v_invoice.id end,
          shadow_state = case when v_state = 'pending' then null when v_state = 'matched' then 'matched' when v_invoice.id is null then 'no_invoice' else 'mismatch' end,
          shadow_checked_at = case when v_state = 'pending' then null else p_at end,
          bill_no = v_bill.bill_no,
          bill_key = v_bill.bill_key
      where c.id = v_capture.id
        and not exists (select 1 from public.bill_captures o
                        where o.id <> c.id and o.store_id = c.store_id and o.business_date = c.business_date and o.bill_key = v_bill.bill_key
                          and o.state not in ('rejected', 'expired'));
    end if;
    if v_state = 'matched' and v_capture.state in ('queued', 'awaiting_staff', 'awaiting_customer') and not v_unsold then
      perform app.bill_confirm(v_capture.id, null, p_at);
    elsif v_state in ('not_found', 'amount_differs', 'voided', 'missing', 'not_voided', 'earned_elsewhere')
          and v_capture.state in ('queued', 'awaiting_staff', 'awaiting_customer')
          and v_capture.queue_reason is distinct from 'till_bill' then
      update public.bill_captures c set state = 'queued', queue_reason = 'till_bill' where c.id = v_capture.id;
      perform app.loyalty_audit(v_capture.tenant_id, v_capture.store_id, null, 'bill_queued', v_capture.id, v_capture.membership_id, v_capture.total,
        jsonb_build_object('queue_reason', 'till_bill', 'match_state', v_state), p_at);
    end if;
  end if;
  return v_effective;
end;
$function$

;

comment on function app.till_bill_match(uuid, timestamptz) is 'matches one iPOS bill against the invoices already synced, never calling iPOS (ADR-079): the invoice of the store, business date and bill key (leading zeros ignored) of the store''s own POS account, not linked to another bill; an order completed or out: matched when its net is within 1.000đ of the order''s total, amount_differs above, voided when voided on iPOS; an order cancelled or failed: matched when its bill is voided or absent, not_voided when iPOS still holds the sale; no invoice: not_found once the store''s day is over and synced, else pending; no number ("Nhập sau"): missing once the day is over for a completed order; earned_elsewhere when the order''s stamps stand and another earn holds the same bill (app.till_bill_earned_elsewhere). A bill checked by a manager stays checked while the outcome is the same. Each change is logged and moves the order''s change cursor; the capture of the order''s stamps gets the invoice (so no phone path earns it again; none when earned elsewhere), is confirmed when the invoice agrees and held (queued, till_bill) on a problem; locks the order, then the bill; returns the state; internal';

-- counter_save_till_bill: a corrected number never lands on a bill another earn holds

CREATE OR REPLACE FUNCTION app.counter_save_till_bill(p_order_id uuid, p_bill_no text, p_total numeric, p_reason text, p_note text, p_photo jsonb,
  p_expected_version integer, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order public.orders;
  v_uid uuid := (select auth.uid());
  v_manager boolean;
  v_bill public.order_till_bills;
  v_old jsonb;
  v_reason text := nullif(btrim(p_reason), '');
  v_note text := nullif(btrim(p_note), '');
  v_path text;
  v_hash text;
  v_bucket text;
  v_other public.orders;
  v_new boolean;
  v_capture public.bill_captures;
begin
  if p_bill_no is null or not app.till_bill_no_valid(p_bill_no) then
    raise exception 'a bill number is 1 to 20 digits as printed, not zeros only' using errcode = '22023';
  end if;
  if p_total is null or not app.native_price_valid(p_total, 0, 100000000) then
    raise exception 'a bill total is a whole number of dong from 0 to 100,000,000' using errcode = '22023';
  end if;
  if v_reason is not null and v_reason not in ('ipos_price_stale', 'wrong_items', 'other') then
    raise exception 'a difference reason is ipos_price_stale, wrong_items or other' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 0 then
    raise exception 'a save names the version of the bill it saw (0 for none)' using errcode = '22023';
  end if;
  if p_photo is not null and jsonb_typeof(p_photo) <> 'null' and (
       jsonb_typeof(p_photo) <> 'object'
       or exists (select 1 from jsonb_object_keys(p_photo) k where k not in ('path', 'hash', 'remove'))
       or (p_photo ? 'remove' and (p_photo -> 'remove') <> 'true'::jsonb)
       or (not p_photo ? 'remove' and (jsonb_typeof(p_photo -> 'path') is distinct from 'string' or jsonb_typeof(p_photo -> 'hash') is distinct from 'string'
           or (p_photo ->> 'hash') !~ '^[0-9a-f]{64}$' or char_length(p_photo ->> 'path') > 300))
       or (p_photo ? 'remove' and (p_photo ? 'path' or p_photo ? 'hash'))) then
    raise exception 'a photo is {path, hash} with the SHA-256 in lower-case hex, or {remove: true}' using errcode = '22023';
  end if;
  select o.* into v_order from public.orders o where o.id = p_order_id for update;
  if v_order.id is null or v_uid is null
     or not app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only staff of the order''s store save its bill' using errcode = '42501';
  end if;
  v_manager := app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager']::public.tenant_role[]);
  if not v_order.till_bill then
    return jsonb_build_object('state', 'refused', 'refusal', 'not_till_bill', 'replayed', false, 'bill', null, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.status in ('cancelled', 'delivery_failed', 'awaiting_payment') then
    return jsonb_build_object('state', 'refused', 'refusal', 'order_closed', 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  select b.* into v_bill from public.order_till_bills b where b.order_id = v_order.id for update;
  -- the difference rule: within 1.000đ no reason (any reason or note sent is dropped), above it a reason and a note
  if abs(p_total - v_order.total) <= app.till_bill_tolerance() then
    v_reason := null;
    v_note := null;
  else
    if v_reason is null then
      return jsonb_build_object('state', 'refused', 'refusal', 'reason_required', 'replayed', false, 'difference', (p_total - v_order.total)::bigint,
        'bill', app.till_bill_json(v_order, p_at), 'order', app.order_json(v_order, 'counter', p_at));
    end if;
    if v_note is null then
      return jsonb_build_object('state', 'refused', 'refusal', 'note_required', 'replayed', false, 'difference', (p_total - v_order.total)::bigint,
        'bill', app.till_bill_json(v_order, p_at), 'order', app.order_json(v_order, 'counter', p_at));
    end if;
    if not app.till_bill_text_ok(v_note, 120) then
      return jsonb_build_object('state', 'refused', 'refusal', 'note_invalid', 'replayed', false,
        'bill', app.till_bill_json(v_order, p_at), 'order', app.order_json(v_order, 'counter', p_at));
    end if;
  end if;
  -- the photo: kept when none is sent, removed on {remove: true}, else an uploaded object of this order in its bucket
  v_bucket := app.till_bill_bucket(v_order);
  if p_photo is null or jsonb_typeof(p_photo) = 'null' then
    v_path := v_bill.photo_path;
    v_hash := v_bill.photo_hash;
  elsif p_photo ? 'remove' then
    v_path := null;
    v_hash := null;
  else
    v_path := p_photo ->> 'path';
    v_hash := p_photo ->> 'hash';
    if v_path !~ ('^' || v_order.tenant_id::text || '/' || v_order.store_id::text || '/till-bill/' || v_order.id::text || '/[a-z0-9][a-z0-9_-]{0,63}\.jpe?g$')
       or not exists (select 1 from storage.objects s where s.bucket_id = v_bucket and s.name = v_path) then
      return jsonb_build_object('state', 'refused', 'refusal', 'photo_missing', 'replayed', false,
        'bill', app.till_bill_json(v_order, p_at), 'order', app.order_json(v_order, 'counter', p_at));
    end if;
  end if;
  -- a replay: the bill already holds exactly this (a double tap, a lost answer)
  if v_bill.id is not null and v_bill.bill_no is not distinct from p_bill_no and v_bill.bill_total = p_total
     and v_bill.difference_reason is not distinct from v_reason and v_bill.difference_note is not distinct from v_note
     and v_bill.photo_path is not distinct from v_path then
    return jsonb_build_object('state', 'saved', 'refusal', null, 'replayed', true, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if coalesce(v_bill.version, 0) <> p_expected_version then
    return jsonb_build_object('state', 'conflict', 'refusal', 'conflict', 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if not v_manager and p_at >= app.till_bill_day_end(v_order.store_id, v_order.business_date) then
    return jsonb_build_object('state', 'refused', 'refusal', 'manager_required', 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  -- one number of a store's day at a time: the second of two saves of the same number reads the first
  perform pg_advisory_xact_lock(hashtextextended('fnb-till-bill-key:' || v_order.store_id::text || ':' || v_order.business_date::text || ':' || app.bill_key(p_bill_no), 0));
  select o.* into v_other from public.order_till_bills b join public.orders o on o.id = b.order_id
  where b.store_id = v_order.store_id and b.business_date = v_order.business_date and b.bill_key = app.bill_key(p_bill_no) and b.order_id <> v_order.id;
  if v_other.id is not null then
    return jsonb_build_object('state', 'refused', 'refusal', 'bill_no_taken', 'replayed', false,
      'taken_by', jsonb_build_object('order_id', v_other.id, 'display_no', app.order_display_no(v_other.order_no), 'type', v_other.order_type),
      'bill', app.till_bill_json(v_order, p_at), 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  -- one sale, one earn: once the order's stamps stand, a corrected number is refused when another earn already holds
  -- that bill (a capture on its key or invoice, or a phone path's earn of its invoice); a manager decides from the list
  select c.* into v_capture from public.bill_captures c where c.order_id = v_order.id;
  if v_bill.bill_key is distinct from app.bill_key(p_bill_no)
     and v_capture.id is not null and v_capture.state not in ('reversed', 'rejected', 'expired')
     and app.till_bill_earned_elsewhere(v_order.store_id, v_order.business_date, app.bill_key(p_bill_no), v_capture.id) then
    return jsonb_build_object('state', 'refused', 'refusal', 'bill_earned_elsewhere', 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  v_new := v_bill.id is null or v_bill.bill_no is null;
  v_old := app.till_bill_values(v_bill);
  if v_bill.id is null then
    insert into public.order_till_bills (tenant_id, store_id, order_id, business_date, bill_no, bill_key, bill_total, order_total,
      difference_reason, difference_note, photo_bucket, photo_path, photo_hash, captured_by, captured_at, created_at, updated_at)
    values (v_order.tenant_id, v_order.store_id, v_order.id, v_order.business_date, p_bill_no, app.bill_key(p_bill_no), p_total, v_order.total,
      v_reason, v_note, case when v_path is not null then v_bucket end, v_path, v_hash, v_uid, p_at, p_at, p_at)
    returning * into v_bill;
  else
    update public.order_till_bills b
    set bill_no = p_bill_no,
        bill_key = app.bill_key(p_bill_no),
        bill_total = p_total,
        difference_reason = v_reason,
        difference_note = v_note,
        photo_bucket = case when v_path is not null then v_bucket end,
        photo_path = v_path,
        photo_hash = v_hash,
        photo_removed_at = case when v_path is distinct from b.photo_path then null else b.photo_removed_at end,
        captured_by = case when v_new then v_uid else b.captured_by end,
        captured_at = case when v_new then p_at else b.captured_at end,
        edited_by = case when v_new then b.edited_by else v_uid end,
        edited_at = case when v_new then b.edited_at else p_at end,
        invoice_id = case when b.bill_key is distinct from app.bill_key(p_bill_no) then null else b.invoice_id end,
        match_state = case when b.bill_key is distinct from app.bill_key(p_bill_no) or b.bill_total is distinct from p_total then 'pending' else b.match_state end,
        checked_state = case when b.bill_key is distinct from app.bill_key(p_bill_no) or b.bill_total is distinct from p_total then null else b.checked_state end,
        version = b.version + 1,
        updated_at = p_at
    where b.id = v_bill.id
    returning b.* into v_bill;
  end if;
  perform app.till_bill_log(v_bill, case when v_new then 'saved' else 'edited' end, v_uid, v_old, null, p_at);
  -- a matching invoice already synced (a late entry) links first, so a phone path that already earned it is seen; then a
  -- bill saved after the order completed (released with "Nhập sau") earns the order's stamps
  perform app.till_bill_match(v_bill.id, p_at);
  perform app.till_bill_credit(v_order.id, v_uid, p_at);
  select o.* into v_order from public.orders o where o.id = v_order.id;
  return jsonb_build_object('state', 'saved', 'refusal', null, 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
    'order', app.order_json(v_order, 'counter', p_at));
end;
$function$

;

comment on function app.counter_save_till_bill(uuid, text, numeric, text, text, jsonb, integer, timestamptz) is '"Lưu hóa đơn" (ADR-079): the iPOS bill of an order of the bill step: its number as printed (1 to 20 digits, leading zeros kept), its total (whole đồng), and above 1.000đ of difference with the order''s total a reason (ipos_price_stale, wrong_items, other) and a short note (1 to 120 characters on one line, no phone number); within 1.000đ the reason and note are dropped; the photo {path, hash} of an object uploaded to the path counter_till_bill_photo_path gave, {remove: true}, or null to keep the current one. Idempotent: the same values again answer saved with replayed; otherwise the version must be the bill''s (0 before the first save) or the answer is conflict with the current bill. Staff of the store save and edit until the end of the business day, then owners and managers only (manager_required). Refusals: not_till_bill, order_closed (cancelled, failed), reason_required, note_required, note_invalid (with the difference), photo_missing (another path or no uploaded object), bill_no_taken (another order of the store''s day holds the number; with that order''s number), bill_earned_elsewhere (the order''s stamps stand and another earn already holds the corrected bill: app.till_bill_earned_elsewhere), manager_required, conflict. Every save and edit is logged with the values before and after and moves the order''s change cursor (every counter sees it); a bill saved after completion earns the order''s stamps; the match runs against data already synced. Answers {state saved | refused | conflict, refusal, replayed, bill, order}; owners, managers and staff of the order''s store (42501 otherwise, the same for an unknown order); 22023 for a malformed number, total, reason, photo or version';

comment on function app.counter_till_bill_later(uuid, text, timestamptz) is '"Nhập sau" (ADR-079): an owner or manager of the store lets an order of the bill step leave without its iPOS bill (iPOS down, a queue at the till), with a reason of 1 to 200 characters on one line without a phone number (22023 otherwise); the order keeps the chip "Chưa nhập iPOS" until a number is saved, and the nightly match lists it missing if none ever is; the release moves the order''s change cursor, so every counter lets it go. A second call is a replay; staff are refused manager_required; refusals not_till_bill, bill_saved (a number is already saved), order_closed (only before the order left: accepted, preparing, ready or serving). Answers {state released | refused, refusal, replayed, bill, order}; members of the order''s store (42501 otherwise, the same for an unknown order)';

-- manager_till_bill_candidates: which invoices already earned

CREATE OR REPLACE FUNCTION app.manager_till_bill_candidates(p_bill_id uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_bill public.order_till_bills := app.till_bill_for_manager(p_bill_id, false);
  v_order public.orders;
  v_source text;
  v_from timestamptz;
  v_to timestamptz;
  v_capture uuid;
begin
  select o.* into v_order from public.orders o where o.id = v_bill.order_id;
  select s.till_source into v_source from public.store_ordering_settings s where s.store_id = v_bill.store_id;
  select c.id into v_capture from public.bill_captures c where c.order_id = v_order.id;
  v_from := v_order.placed_at - interval '5 minutes';
  v_to := greatest(v_order.placed_at, coalesce(v_order.out_for_delivery_at, v_order.done_at, v_order.placed_at)) + interval '40 minutes';
  return jsonb_build_object(
    'bill', app.till_bill_item_json(v_bill, p_at),
    'window', jsonb_build_object('from', v_from, 'to', v_to),
    'source', v_source,
    'candidates', coalesce((
      select jsonb_agg(jsonb_build_object('invoice_id', x.id, 'receipt_no', x.receipt_no, 'sold_at', x.sold_at, 'net_amount', x.net_amount::bigint,
        'source_name', x.source_name, 'linked_here', x.id = v_bill.invoice_id,
        'earned_elsewhere', app.till_bill_earned_elsewhere(v_bill.store_id, x.business_date, app.bill_key(x.receipt_no), v_capture))
        order by x.distance, x.sold_at, x.id)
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
$function$

;

comment on function app.manager_till_bill_candidates(uuid, timestamptz) is '"Gợi ý từ dữ liệu iPOS" (ADR-079): for a bill''s owners and managers (42501 otherwise, the same for an unknown bill), the synced invoices of its store that could be its bill: sold from 5 minutes before the order was placed to 40 minutes after it left (or was made), completed or edited, with a receipt number, a net within 1.000đ of the order''s total, of the store''s iPOS order source for app orders when one is set (store_ordering_settings.till_source), and not linked to another bill; nearest in time first, at most 10, with the window and the source; each says whether another earn already holds it (earned_elsewhere: a capture of the phone programme other than the order''s, or a phone path''s earn; the fix refuses it while the order''s stamps stand); read from data already synced, never from iPOS';

-- manager_fix_till_bill: the order before its bill, and never onto a bill another earn holds

CREATE OR REPLACE FUNCTION app.manager_fix_till_bill(p_bill_id uuid, p_bill_no text, p_expected_version integer, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := (select auth.uid());
  v_bill public.order_till_bills;
  v_order public.orders;
  v_old jsonb;
  v_other public.orders;
  v_new boolean;
  v_capture public.bill_captures;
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
  -- one sale, one earn: once the order's stamps stand, the right number is refused while another earn holds that bill;
  -- "Đã kiểm tra" may reverse the order's stamps first
  select c.* into v_capture from public.bill_captures c where c.order_id = v_order.id;
  if v_bill.bill_key is distinct from app.bill_key(p_bill_no)
     and v_capture.id is not null and v_capture.state not in ('reversed', 'rejected', 'expired')
     and app.till_bill_earned_elsewhere(v_bill.store_id, v_bill.business_date, app.bill_key(p_bill_no), v_capture.id) then
    return jsonb_build_object('state', 'refused', 'refusal', 'bill_earned_elsewhere', 'replayed', false, 'bill', app.till_bill_item_json(v_bill, p_at));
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
$function$

;

comment on function app.manager_fix_till_bill(uuid, text, integer, timestamptz) is '"Sửa số hóa đơn" (ADR-079): an owner or manager of the bill''s store (42501 otherwise, the same for an unknown bill) gives a bill its right number (1 to 20 digits as printed; 22023 otherwise), also a bill released with "Nhập sau" (its total then the order''s); the match runs again at once against the data already synced (no iPOS call), and a completed order without stamps yet earns them; logged with the old and new number, and the order''s change cursor moves. The same number again is a replay; another version conflict; a number another order of the store''s day holds bill_no_taken (with that order); a number another earn already holds while the order''s stamps stand bill_earned_elsewhere ("Đã kiểm tra" may reverse them first). Locks the order, then the bill. Answers {state fixed | refused | conflict, refusal, replayed, bill}';

comment on function app.manager_till_bill_queue(uuid, text, timestamptz) is '"Hóa đơn cần đối chiếu" (ADR-079): the iPOS bills of a store for its owners and managers (42501 otherwise): open ("Cần xem": not_found, amount_differs, voided, missing, not_voided, earned_elsewhere; the default), checked ("Đã kiểm tra"), matched ("Khớp"), pending or all, newest business day first, at most 200, each as app.till_bill_item_json; with the counts of open, checked, matched and pending (the badge of Quản lý is open) and the last successful sync of the store''s POS account; 22023 for another state';

comment on function app.manager_check_till_bill(uuid, text, text, integer, timestamptz) is '"Đã kiểm tra" (ADR-079): an owner or manager of the bill''s store (42501 otherwise, the same for an unknown bill) marks a flagged bill (not_found, amount_differs, voided, missing, not_voided, earned_elsewhere) checked with a note of 1 to 200 characters on one line without a phone number, and may decide the order''s stamps: confirm (stamps held or pending are credited; refused own_bill for a manager who typed the bill, an owner may; stamps_reversed when they were reversed) or reverse (a clawback of what was earned, or the capture rejected; the way out of earned_elsewhere); null leaves them. The bill stays checked while the nightly match finds the same problem, another outcome reopens it. The same note again is a replay; another version conflict; refusals already_checked, nothing_to_check (pending or matched), no_stamps. Logged with the note, and the order''s change cursor moves; locks the order, then the bill; answers {state checked | refused | conflict, refusal, replayed, bill}; 22023 for a malformed note, stamps decision or version';

comment on function app.till_bill_problem_states() is 'the match states a manager must look at ("Cần xem"): not_found, amount_differs, voided, missing, not_voided, earned_elsewhere';

-- 3. An app order is written only under the store's rule of that moment ----------------------------------------------

CREATE OR REPLACE FUNCTION app.orders_till_bill_flag()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_settings public.store_ordering_settings;
begin
  if new.source = 'app' then
    -- read at the insert itself: the order is written under the store's rule of this moment, whatever placement read
    -- before (an owner may have switched the step or the till meanwhile); the flag and the refusal come from this read
    select s.* into v_settings from public.store_ordering_settings s where s.store_id = new.store_id;
    if v_settings.store_id is not null then
      if v_settings.till_mode = 'ipos' and v_settings.till_bill <> 'required' then
        raise exception 'the store''s till is iPOS without the bill step: it takes no app order now' using errcode = '55000';
      end if;
      if v_settings.till_mode = 'native' and new.order_type = 'takeaway' and new.payment_method = 'counter' then
        raise exception 'a takeaway of a store whose till is native is paid online' using errcode = '55000';
      end if;
    end if;
  end if;
  new.till_bill := coalesce(new.till_bill, false)
    or coalesce(new.source = 'app' and v_settings.till_mode = 'ipos' and v_settings.till_bill = 'required', false);
  return new;
end;
$function$

;

comment on function app.orders_till_bill_flag() is 'trigger before insert on orders: an app order of a store whose iPOS bill step is required carries the step (orders.till_bill) for the rest of its life; read at the insert itself, so an app order is refused (55000) at a store whose till is iPOS without the step and, as a takeaway paid at the counter, at a store whose till is native: an owner''s switch while the order was being placed never makes an app order of an iPOS store a native one (ADR-079)';

-- 4. Grants: the new internal functions keep no execute for the API roles ---------------------------------------------

revoke all on function app.till_bill_touch_order() from public, anon, authenticated, service_role;
revoke all on function app.till_bill_earned_elsewhere(uuid, date, text, uuid) from public, anon, authenticated, service_role;
