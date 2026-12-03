-- The customer's wallet in time for a long ledger (#324). The gated budget test timed the wallet of a member with about
-- 2,200 ledger rows at 1.18 s. The cost was in app.loyalty_balance and app.loyalty_expiring_points (the wallet calls the
-- latter twice): each credit whose expiry has passed summed its clawbacks with a subquery over every ledger row of the
-- member, so the work grew with the square of the expired credits. Both now sum the clawbacks once per source entry and
-- join them. The wallet's history also takes the newest 100 rows before it builds their details, instead of building
-- every row and cutting at 100. Same answers: a long ledger's wallet compared equal before and after, and the loyalty
-- pgTAP files pass unchanged. On the scratch stack the wallet of a member with 2,240 rows, most of them expired, went
-- from 1.18 s to 30 ms.

create or replace function app.loyalty_balance(p_membership_id uuid, p_at timestamptz default null)
returns table (membership_id uuid, programme_id uuid, stamps integer, points integer, pending_stamps integer, pending_points integer, stamps_per_card smallint, cards_completed integer, stamps_on_card integer, next_stamp_expiry timestamp with time zone, points_value_amount numeric)
language sql
stable
set search_path = ''
as $$
  with entries as (
    select l.*
    from public.loyalty_ledger l
    where l.membership_id = p_membership_id
      and (p_at is null or l.occurred_at <= p_at)
  ),
  open_pending as (
    select e.id
    from entries e
    where e.pending
      and e.entry_kind = 'earn'
      and not exists (select 1 from entries c where c.entry_kind = 'confirm' and c.source_entry_id = e.id)
  ),
  split as (
    select
      e.stamp_delta,
      e.point_delta,
      exists (select 1 from open_pending o where o.id = e.id or o.id = e.source_entry_id) as is_pending
    from entries e
  ),
  totals as (
    select
      coalesce(sum(s.stamp_delta) filter (where not s.is_pending), 0)::integer as stamps,
      coalesce(sum(s.point_delta) filter (where not s.is_pending), 0)::integer as points,
      coalesce(sum(s.stamp_delta) filter (where s.is_pending), 0)::integer as pending_stamps,
      coalesce(sum(s.point_delta) filter (where s.is_pending), 0)::integer as pending_points
    from split s
  ),
  -- ADR-047: at a moment, the stamps whose expiry has passed and that no expire row (or later close) has
  -- taken by then are no longer spendable
  dead_stamps as (
    select count(*)::integer as n
    from public.stamps st
    join entries e on e.id = st.earn_entry_id
    where p_at is not null
      and st.membership_id = p_membership_id
      and st.expires_at <= p_at
      and (st.state = 'active' or (st.state in ('expired', 'clawed_back') and st.closed_at > p_at))
      and not exists (select 1 from open_pending o where o.id = st.earn_entry_id)
  ),
  -- and neither are the points app.loyalty_expiring_points would expire at that moment
  clawbacks as (
    select r.source_entry_id, sum(r.point_delta) as total
    from entries r
    where r.entry_kind = 'clawback'
    group by r.source_entry_id
  ),
  credits as (
    select
      c.point_delta + coalesce(k.total, 0) as net,
      case when c.pending then coalesce(f.expires_at, c.expires_at) else c.expires_at end as expires_at
    from entries c
    left join entries f on c.pending and f.entry_kind = 'confirm' and f.source_entry_id = c.id
    left join clawbacks k on k.source_entry_id = c.id
    where c.point_delta > 0
      and c.entry_kind in ('earn', 'adjust')
      and c.reason is distinct from 'redemption_released'
      and (not c.pending or f.id is not null)
  ),
  dead_points as (
    select (case when p_at is null then 0 else greatest(
      coalesce((select sum(c.net) from credits c where c.expires_at <= p_at), 0)
        - coalesce((
          select -sum(r.point_delta)
          from entries r
          where r.entry_kind in ('redeem', 'expire')
             or (r.entry_kind = 'adjust' and (r.point_delta < 0 or r.reason = 'redemption_released'))
        ), 0),
      0
    ) end)::integer as n
  ),
  spendable as (
    select t.stamps - ds.n as stamps, t.points - dp.n as points, t.pending_stamps, t.pending_points
    from totals t cross join dead_stamps ds cross join dead_points dp
  )
  select
    m.id,
    m.programme_id,
    s.stamps,
    s.points,
    s.pending_stamps,
    s.pending_points,
    p.stamps_per_card,
    greatest(s.stamps, 0) / p.stamps_per_card,
    greatest(s.stamps, 0) % p.stamps_per_card,
    (
      select min(st.expires_at)
      from public.stamps st
      where st.membership_id = m.id
        and st.state = 'active'
        and (p_at is null or st.expires_at > p_at)
        and not exists (select 1 from open_pending o where o.id = st.earn_entry_id)
    ),
    round(s.points * p.point_value_amount, 2)
  from public.memberships m
  join public.loyalty_programmes p on p.id = m.programme_id
  cross join spendable s
  where m.id = p_membership_id;
$$;

create or replace function app.loyalty_expiring_points(p_membership_id uuid, p_as_of timestamptz)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  with rows as (
    select l.*
    from public.loyalty_ledger l
    where l.membership_id = p_membership_id
      and l.occurred_at <= p_as_of
  ),
  clawbacks as (
    select r.source_entry_id, sum(r.point_delta) as total
    from rows r
    where r.entry_kind = 'clawback'
    group by r.source_entry_id
  ),
  credits as (
    select
      c.point_delta + coalesce(k.total, 0) as net,
      case when c.pending then coalesce(f.expires_at, c.expires_at) else c.expires_at end as expires_at
    from rows c
    left join rows f on c.pending and f.entry_kind = 'confirm' and f.source_entry_id = c.id
    left join clawbacks k on k.source_entry_id = c.id
    where c.point_delta > 0
      and c.entry_kind in ('earn', 'adjust')
      and c.reason is distinct from 'redemption_released'
      and (not c.pending or f.id is not null)
  ),
  debits as (
    select coalesce(-sum(r.point_delta), 0) as total
    from rows r
    where r.entry_kind in ('redeem', 'expire')
       or (r.entry_kind = 'adjust' and (r.point_delta < 0 or r.reason = 'redemption_released'))
  )
  select greatest(
    coalesce((select sum(c.net) from credits c where c.expires_at is not null and c.expires_at <= p_as_of), 0)
      - (select d.total from debits d),
    0
  )::integer;
$$;

create or replace function app.customer_wallet(p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_membership public.memberships := app.customer_session_membership();
  v_programme public.loyalty_programmes;
  v_customer public.customers;
  v_timezone text;
  v_balance record;
  v_next_expiry timestamptz;
  v_expiring integer;
  v_history jsonb;
  v_claims jsonb;
begin
  select p.* into v_programme from public.loyalty_programmes p where p.id = v_membership.programme_id;
  select c.* into v_customer from public.customers c where c.id = v_membership.customer_id;
  select t.timezone into v_timezone from public.tenants t where t.id = v_membership.tenant_id;
  select b.* into v_balance from app.loyalty_balance(v_membership.id, p_at) b;

  -- ADR-047: the next instant at which credits end, a confirmed pending earn with the expiry of its confirm
  -- row (ADR-046), a credit a clawback took whole left out; the points ending then are those expiring by
  -- that instant less those already ended (out of the balance before their expire row is written)
  select min(case when l.pending then coalesce(f.expires_at, l.expires_at) else l.expires_at end) into v_next_expiry
  from public.loyalty_ledger l
  left join public.loyalty_ledger f on l.pending and f.entry_kind = 'confirm' and f.source_entry_id = l.id and f.occurred_at <= p_at
  where l.membership_id = v_membership.id
    and l.entry_kind in ('earn', 'adjust')
    and l.point_delta > 0
    and l.reason is distinct from 'redemption_released'
    and l.occurred_at <= p_at
    and (not l.pending or f.id is not null)
    and (case when l.pending then coalesce(f.expires_at, l.expires_at) else l.expires_at end) > p_at
    and l.point_delta + coalesce((
      select sum(c.point_delta) from public.loyalty_ledger c where c.entry_kind = 'clawback' and c.source_entry_id = l.id and c.occurred_at <= p_at
    ), 0) > 0;
  if v_next_expiry is not null then
    v_expiring := app.loyalty_expiring_points(v_membership.id, v_next_expiry) - app.loyalty_expiring_points(v_membership.id, p_at);
  end if;

  select coalesce(jsonb_agg(h.entry order by h.at desc, h.id), '[]'::jsonb)
  into v_history
  from (
    select
      l.occurred_at as at,
      l.id,
      jsonb_build_object(
        'id', l.id,
        'at', l.occurred_at,
        'kind', case
          when l.entry_kind = 'adjust' and l.reason = 'welcome' and l.approved_by is null and l.invoice_id is null then 'welcome'
          when l.entry_kind = 'clawback' then 'reversal'
          else l.entry_kind::text
        end,
        'state', case
          when exists (select 1 from public.loyalty_ledger c where c.entry_kind = 'clawback' and c.source_entry_id = l.id and c.occurred_at <= p_at) then 'reversed'
          when l.entry_kind = 'redeem' and exists (
            select 1 from public.loyalty_ledger c
            where c.entry_kind = 'adjust' and c.reason = 'redemption_released' and c.source_entry_id = l.id and c.occurred_at <= p_at
          ) then 'reversed'
          when l.pending and not exists (select 1 from public.loyalty_ledger c where c.entry_kind = 'confirm' and c.source_entry_id = l.id and c.occurred_at <= p_at) then 'pending'
          else 'confirmed'
        end,
        'stamps', l.stamp_delta,
        'points', l.point_delta,
        'reason', l.reason,
        'store_name', app.store_name(s),
        'receipt_no', nullif(btrim(i.receipt_no), ''),
        'matched_path', case
          when l.entry_kind = 'earn' then case l.matched_path when 'A' then 'phone' when 'B' then 'member_code' when 'C' then 'receipt_claim' when 'D' then 'voucher' when 'E' then 'bill' end
          when l.entry_kind = 'adjust' and l.reason = 'welcome' and l.approved_by is null and l.invoice_id is null then 'welcome'
          when l.entry_kind = 'adjust' and l.reason = 'redemption_released' and l.source_entry_id is not null then null
          when l.entry_kind = 'adjust' then 'manual'
        end
      ) as entry
    from (
      select r.*
      from public.loyalty_ledger r
      where r.membership_id = v_membership.id
        and r.entry_kind <> 'confirm'
        and r.occurred_at <= p_at
      order by r.occurred_at desc, r.id
      limit 100
    ) l
    left join public.stores s on s.id = l.store_id
    left join public.invoices i on i.id = l.invoice_id
  ) h;

  select coalesce(jsonb_agg(k.claim order by k.created_at desc, k.id), '[]'::jsonb)
  into v_claims
  from (
    select
      c.created_at,
      c.id,
      jsonb_build_object(
        'id', c.id,
        'store_name', app.store_name(s),
        'receipt_no', c.receipt_no,
        'business_date', to_char(c.business_date, 'YYYY-MM-DD'),
        'submitted_at', c.created_at,
        'state', c.status,
        'reason', c.reason
      ) as claim
    from public.receipt_claims c
    join public.stores s on s.id = c.store_id
    where c.membership_id = v_membership.id
      and c.created_at <= p_at
    order by c.created_at desc, c.id
    limit 50
  ) k;

  return jsonb_build_object(
    'card', jsonb_build_object(
      'programme_name', v_programme.name,
      'display_name', coalesce(nullif(btrim(v_customer.name), ''), 'Thành viên'),
      'phone_masked', '•••• ••• ' || right(coalesce(v_customer.phone, ''), 3),
      'member_since', to_char((v_membership.joined_at at time zone v_timezone)::date, 'YYYY-MM-DD'),
      'purchases', (
        select count(*)::integer
        from public.loyalty_ledger l
        where l.membership_id = v_membership.id
          and l.entry_kind = 'earn'
          and l.occurred_at <= p_at
          and not exists (select 1 from public.loyalty_ledger c where c.entry_kind = 'clawback' and c.source_entry_id = l.id and c.occurred_at <= p_at)
          and (not l.pending or exists (select 1 from public.loyalty_ledger c where c.entry_kind = 'confirm' and c.source_entry_id = l.id and c.occurred_at <= p_at))
      )
    ),
    'stamp_cards', jsonb_build_array(
      jsonb_build_object(
        'id', v_membership.id,
        'name', v_programme.name,
        'stamps', greatest(v_balance.stamps_on_card, 0),
        'stamps_per_card', v_programme.stamps_per_card,
        'pending', greatest(v_balance.pending_stamps, 0),
        -- ADR-047: the last day the next stamp to end is valid (the local date of the last moment before its
        -- expires_at), under the old key too, and the instant
        'expires_on', to_char(((v_balance.next_stamp_expiry - interval '1 microsecond') at time zone v_timezone)::date, 'YYYY-MM-DD'),
        'valid_through', to_char(((v_balance.next_stamp_expiry - interval '1 microsecond') at time zone v_timezone)::date, 'YYYY-MM-DD'),
        'expires_at', v_balance.next_stamp_expiry
      )
    ),
    'points', jsonb_build_object(
      'balance', greatest(v_balance.points, 0),
      'pending', greatest(v_balance.pending_points, 0),
      'expiring', case
        when coalesce(v_expiring, 0) > 0 then jsonb_build_object(
          'points', v_expiring,
          'on', to_char(((v_next_expiry - interval '1 microsecond') at time zone v_timezone)::date, 'YYYY-MM-DD'),
          'valid_through', to_char(((v_next_expiry - interval '1 microsecond') at time zone v_timezone)::date, 'YYYY-MM-DD'),
          'expires_at', v_next_expiry
        )
      end
    ),
    'tier', null,
    'language', (app.customer_session()).language,
    'marketing_consent', app.has_active_consent(v_membership.tenant_id, 'customer', v_membership.customer_id, 'marketing'),
    'history', v_history,
    'claims', v_claims,
    'claims_today', app.customer_claims_today(v_membership.id, p_at),
    'claims_per_day', v_programme.receipt_claims_per_phone_per_day,
    'bills_to_confirm', app.customer_pending_bills(p_at),
    'counter_claims', app.customer_counter_claims(p_at),
    'deletion_request', app.customer_deletion_request(v_membership.tenant_id, v_membership.customer_id, p_at)
  );
end;
$$;
