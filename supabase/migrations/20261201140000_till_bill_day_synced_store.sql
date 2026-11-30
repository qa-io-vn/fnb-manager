-- The iPOS bill step: a store's day counts as synced only from a sync of that store (ADR-079, amendment of 2026-12-01).
--
-- app.till_bill_match marks a bill with no linked invoice not_found once the store's business day is over and
-- app.till_bill_day_synced(store, date) answers true. Until now that answered true when (a) the store had any invoice
-- of its POS on the date, or (b) any succeeded run of the store's POS account covered the date and finished after the
-- day's end, whatever stores the run held. Incremental runs are per store (store_ids = [that store]) and the runner
-- reconciles the whole tenant after each one, so with two stores on one account an incremental run of store A after
-- store B's day end (or a morning run after a nightly that could not log in) flagged B's app-order bills not_found
-- before B's own data had arrived: they showed on Quản lý as "Không thấy trên iPOS", counted on the Quản lý button,
-- logged a flagged event and held a pending stamp capture. Check (a) was a guess too: an invoice from earlier in the
-- day does not show that the day's sales are all in.
--
-- 1. app.till_bill_day_synced(store, date) now answers true only for a run of the store's own POS account (and tenant)
--    that
--    - succeeded: a run that hands a day off closes partial, and a failed one read nothing for sure;
--    - is a sales run, not master_data;
--    - covered the store, as app.sync_run_covers_store decides for every other sync check (listed in store_ids, else
--      its store_id, else, for the older rows without either, every store of the account);
--    - held the date in its range;
--    - started at or after the store's day end (app.till_bill_day_end). A run that started earlier and finished after
--      the end may have read the day before its last sales were rung, so it no longer counts; the next run of the
--      store does (the nightly run starts hours after the day ends). A run that finished exactly at the day end
--      therefore never counts, and one that started exactly then does.
--    The invoice check (a) is dropped.
--    Why not sync_checks: a row per store-day exists only for connectors with control totals, its checked_at moves
--    only when the day's figures change (a quiet evening's last check keeps its evening time after the nightly run
--    read the day again), and is_matched speaks of totals that may disagree for reasons a bill's number does not
--    share. The run's own status is what says that the store-day was read completely, and it is the record every
--    other freshness check uses, so the rule stays one condition on sync_runs.
-- 2. The managers' list "Hóa đơn cần đối chiếu" says "So với dữ liệu iPOS đồng bộ lúc {time}": its last_sync_at was
--    the last succeeded run of the store's POS account, any store and any kind, so a manager of B read A's run (or a
--    master-data run) as B's data. It is now app.last_successful_sync(store, at): the last succeeded sales run that
--    covered the store and reached its current business days, the time the staff home and the dead-man's switch
--    already show.
-- The functions keep their signatures, security, search_path and grants (create or replace keeps the ACL).

-- 1. The store's day is synced only by a sync of that store ----------------------------------------------------------

create or replace function app.till_bill_day_synced(p_store_id uuid, p_date date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.stores s
    join public.sync_runs r on r.pos_account_id = s.pos_account_id and r.tenant_id = s.tenant_id
    where s.id = p_store_id
      and r.status = 'succeeded'
      and r.kind <> 'master_data'
      and app.sync_run_covers_store(r.store_id, r.store_ids, s.id)
      and r.range_start <= p_date
      and r.range_end >= p_date
      and r.started_at >= app.till_bill_day_end(s.id, p_date)
  );
$$;

comment on function app.till_bill_day_synced(uuid, date) is 'whether the store''s POS sales of a business date have all arrived: a succeeded sales run (not master_data) of the store''s own POS account that covered the store (app.sync_run_covers_store: listed in store_ids, else its store_id, else an older row of every store of the account), held the date in its range and started at or after the store''s day end (app.till_bill_day_end); a run of another store of the account, a partial or failed run, or an invoice of the day never counts (ADR-079, amended 2026-12-01); internal';

-- 2. The managers' list: the last sync of the store itself -----------------------------------------------------------

create or replace function app.manager_till_bill_queue(p_store_id uuid, p_state text default 'open', p_at timestamptz default now())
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
    -- the store's own last sync: a run of another store of the account, or a master-data run, says nothing of its bills
    'last_sync_at', app.last_successful_sync(v_store.id, p_at),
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

comment on function app.manager_till_bill_queue(uuid, text, timestamptz) is '"Hóa đơn cần đối chiếu" (ADR-079): the iPOS bills of a store for its owners and managers (42501 otherwise): open ("Cần xem": not_found, amount_differs, voided, missing, not_voided, earned_elsewhere; the default), checked ("Đã kiểm tra"), matched ("Khớp"), pending or all, newest business day first, at most 200, each as app.till_bill_item_json; with the counts of open, checked, matched and pending (the badge of Quản lý is open) and the last successful sync of the store itself (app.last_successful_sync at p_at: a succeeded sales run that covered the store and reached its current business days; null before any); 22023 for another state';
