create or replace function public.period_compare(store_ids uuid[], grain text, anchor date)
returns table (
  period text,
  from_date date,
  to_date date,
  days_with_data integer,
  invoices bigint,
  net_amount numeric,
  gross_amount numeric,
  discount_amount numeric,
  avg_ticket numeric,
  items_per_ticket numeric,
  avg_item_price numeric,
  cash_share numeric,
  voucher_share numeric,
  member_share numeric,
  identified_share numeric
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  baseline_weeks constant integer := 8;
  current_start date;
  previous_start date;
  previous_period_end date;
  last_year_start date;
  last_year_period_end date;
  elapsed_days integer;
begin
  perform app.require_store_ids('period_compare', store_ids);
  if anchor is null then
    raise exception using
      errcode = '22023',
      message = 'period_compare needs an anchor date';
  end if;
  case grain
    when 'day' then
      current_start := anchor;
      previous_start := anchor - 1;
      previous_period_end := previous_start;
      last_year_start := anchor - 364;
      last_year_period_end := last_year_start;
    when 'week' then
      current_start := date_trunc('week', anchor)::date;
      previous_start := current_start - 7;
      previous_period_end := previous_start + 6;
      last_year_start := current_start - 364;
      last_year_period_end := last_year_start + 6;
    when 'month' then
      current_start := date_trunc('month', anchor)::date;
      previous_start := (current_start - interval '1 month')::date;
      previous_period_end := current_start - 1;
      last_year_start := (current_start - interval '1 year')::date;
      last_year_period_end := (last_year_start + interval '1 month' - interval '1 day')::date;
    when 'year' then
      current_start := date_trunc('year', anchor)::date;
      previous_start := (current_start - interval '1 year')::date;
      previous_period_end := current_start - 1;
      last_year_start := previous_start;
      last_year_period_end := previous_period_end;
    else
      raise exception using
        errcode = '22023',
        message = format('period_compare grain must be day, week, month or year, not %s', coalesce(grain, 'null'));
  end case;
  elapsed_days := anchor - current_start;

  return query
  select 'current'::text, current_start, anchor,
    s.days_with_data, s.invoices, s.net_amount, s.gross_amount, s.discount_amount,
    s.avg_ticket, s.items_per_ticket, s.avg_item_price, s.cash_share, s.voucher_share, s.member_share, s.identified_share
  from app.summarize_daily(store_ids, current_start, anchor) s;

  return query
  select 'previous'::text, previous_start, least(previous_start + elapsed_days, previous_period_end),
    s.days_with_data, s.invoices, s.net_amount, s.gross_amount, s.discount_amount,
    s.avg_ticket, s.items_per_ticket, s.avg_item_price, s.cash_share, s.voucher_share, s.member_share, s.identified_share
  from app.summarize_daily(store_ids, previous_start, least(previous_start + elapsed_days, previous_period_end)) s;

  return query
  select 'last_year'::text, last_year_start, least(last_year_start + elapsed_days, last_year_period_end),
    s.days_with_data, s.invoices, s.net_amount, s.gross_amount, s.discount_amount,
    s.avg_ticket, s.items_per_ticket, s.avg_item_price, s.cash_share, s.voucher_share, s.member_share, s.identified_share
  from app.summarize_daily(store_ids, last_year_start, least(last_year_start + elapsed_days, last_year_period_end)) s;

  if grain = 'day' then
    return query
    select 'baseline'::text, anchor - 7 * baseline_weeks, anchor - 7,
      b.sample_days, round(b.baseline_invoices)::bigint, b.baseline_net_amount, null::numeric, null::numeric,
      b.baseline_avg_ticket, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric, null::numeric
    from public.same_weekday_baseline(store_ids, anchor, baseline_weeks) b;
  end if;
end;
$$;

create or replace function public.month_pace(store_ids uuid[], month_start date, as_of date default null)
returns table (
  period_start date,
  as_of_date date,
  elapsed_days integer,
  remaining_days integer,
  month_to_date_net_amount numeric,
  month_to_date_invoices bigint,
  forecast_weekday_profile_net_amount numeric,
  forecast_seasonal_naive_net_amount numeric,
  target_net_amount numeric
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  last_day date;
  first_forecast_day date;
  weekday_profile_total numeric;
  seasonal_naive_total numeric;
  weekday_profile_days integer;
  seasonal_naive_days integer;
begin
  perform app.require_store_ids('month_pace', store_ids);
  if month_pace.month_start is null then
    raise exception using
      errcode = '22023',
      message = 'month_pace needs a month_start date';
  end if;
  period_start := date_trunc('month', month_start)::date;
  last_day := (period_start + interval '1 month' - interval '1 day')::date;
  as_of_date := least(coalesce(month_pace.as_of, app.analytics_as_of(store_ids)), last_day);
  first_forecast_day := greatest(as_of_date + 1, period_start);
  elapsed_days := greatest(as_of_date - period_start + 1, 0);
  remaining_days := greatest(last_day - first_forecast_day + 1, 0);

  select coalesce(sum(d.net_amount), 0), coalesce(sum(d.invoices), 0)
  into month_to_date_net_amount, month_to_date_invoices
  from app.daily_sales(store_ids, period_start, as_of_date) d;

  select coalesce(sum(round(p.level_net_amount * coalesce(p.weekday_index, 1), 2)), 0), count(p.level_net_amount)
  into weekday_profile_total, weekday_profile_days
  from generate_series(first_forecast_day, last_day, interval '1 day') as g
  join app.weekday_profile(store_ids, as_of_date) p on p.weekday = extract(isodow from g);

  select coalesce(sum(s.forecast_net_amount), 0), count(s.forecast_net_amount)
  into seasonal_naive_total, seasonal_naive_days
  from app.seasonal_naive_series(store_ids, as_of_date, first_forecast_day, last_day) s;

  forecast_weekday_profile_net_amount := case when weekday_profile_days = remaining_days then month_to_date_net_amount + weekday_profile_total end;
  forecast_seasonal_naive_net_amount := case when seasonal_naive_days = remaining_days then month_to_date_net_amount + seasonal_naive_total end;

  select sum(t.net_target_amount)
  into target_net_amount
  from public.targets t
  where t.store_id = any (store_ids)
    and t.period_kind = 'month'
    and t.period_start = month_pace.period_start;

  return next;
end;
$$;

create or replace function public.forecast_accuracy(store_ids uuid[], as_of_date date, days integer default 28)
returns table (
  forecast_id text,
  sample_days integer,
  mae numeric,
  mape numeric
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform app.require_store_ids('forecast_accuracy', forecast_accuracy.store_ids);
  if forecast_accuracy.as_of_date is null then
    raise exception using
      errcode = '22023',
      message = 'forecast_accuracy needs an as_of_date';
  end if;
  if forecast_accuracy.days is null or forecast_accuracy.days < 1 or forecast_accuracy.days > 366 then
    raise exception using
      errcode = '22023',
      message = format('forecast_accuracy scores 1 to 366 days, not %s', coalesce(forecast_accuracy.days::text, 'null'));
  end if;

  return query
  with series as materialized (
    select s.business_date, s.net_amount, s.excluded
    from app.daily_net_series(
      forecast_accuracy.store_ids,
      forecast_accuracy.as_of_date - forecast_accuracy.days + 1 - 84,
      forecast_accuracy.as_of_date
    ) s
  ),
  scored_days as (
    select
      s.business_date as target_date,
      s.net_amount as actual_net_amount,
      (
        select round(
          avg(h.net_amount) filter (where h.business_date >= s.business_date - 28)
          * coalesce(
            avg(h.net_amount) filter (where extract(isodow from h.business_date) = extract(isodow from s.business_date))
              / nullif(avg(h.net_amount), 0),
            1
          ),
          2
        )
        from series h
        where not h.excluded
          and h.business_date between s.business_date - 84 and s.business_date - 1
      ) as weekday_profile_net_amount,
      (
        select round(h.net_amount, 2)
        from series h
        where h.business_date between s.business_date - 56 and s.business_date - 1
          and (s.business_date - h.business_date) % 7 = 0
        order by h.business_date desc
        limit 1
      ) as seasonal_naive_net_amount
    from series s
    where s.business_date > forecast_accuracy.as_of_date - forecast_accuracy.days
      and not s.excluded
  ),
  comparable_days as (
    select *
    from scored_days d
    where d.weekday_profile_net_amount is not null
      and d.seasonal_naive_net_amount is not null
  ),
  errors as (
    select 'forecast_weekday_profile'::text as error_forecast_id, c.actual_net_amount, c.weekday_profile_net_amount as forecast_net_amount
    from comparable_days c
    union all
    select 'forecast_seasonal_naive'::text, c.actual_net_amount, c.seasonal_naive_net_amount
    from comparable_days c
  )
  select
    ids.id,
    count(e.forecast_net_amount)::integer,
    round(avg(abs(e.actual_net_amount - e.forecast_net_amount)), 2),
    round(avg(abs(e.actual_net_amount - e.forecast_net_amount) / nullif(e.actual_net_amount, 0)), 6)
  from (values ('forecast_seasonal_naive'::text), ('forecast_weekday_profile'::text)) as ids (id)
  left join errors e on e.error_forecast_id = ids.id
  group by ids.id
  order by ids.id;
end;
$$;

create or replace function public.item_velocity(store_ids uuid[], as_of_date date)
returns table (
  item_external_id text,
  item_name text,
  item_type_external_id text,
  item_type_name text,
  recent_quantity numeric,
  prior_quantity numeric,
  recent_net_amount numeric,
  prior_net_amount numeric,
  quantity_change_pct numeric,
  net_change_pct numeric
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform app.require_store_ids('item_velocity', item_velocity.store_ids);
  if item_velocity.as_of_date is null then
    raise exception using
      errcode = '22023',
      message = 'item_velocity needs an as_of_date';
  end if;

  return query
  with per_item as (
    select
      a.item_external_id as item_id,
      max(a.item_name) as item_label,
      max(a.item_type_external_id) as item_type_id,
      max(a.item_type_name) as item_type_label,
      coalesce(sum(a.quantity) filter (where a.business_date > item_velocity.as_of_date - 28), 0) as recent_qty,
      coalesce(sum(a.quantity) filter (where a.business_date <= item_velocity.as_of_date - 28), 0) as prior_qty,
      coalesce(sum(a.net_amount) filter (where a.business_date > item_velocity.as_of_date - 28), 0) as recent_net,
      coalesce(sum(a.net_amount) filter (where a.business_date <= item_velocity.as_of_date - 28), 0) as prior_net
    from public.agg_item_daily a
    where a.store_id = any (item_velocity.store_ids)
      and a.business_date between item_velocity.as_of_date - 55 and item_velocity.as_of_date
    group by a.item_external_id
  )
  select
    p.item_id,
    p.item_label,
    p.item_type_id,
    p.item_type_label,
    p.recent_qty,
    p.prior_qty,
    p.recent_net,
    p.prior_net,
    round(100 * (p.recent_qty - p.prior_qty) / nullif(p.prior_qty, 0), 3),
    round(100 * (p.recent_net - p.prior_net) / nullif(p.prior_net, 0), 3)
  from per_item p
  order by p.recent_net desc;
end;
$$;

create or replace function public.refresh_my_analytics(p_from date, p_to date, p_tenant uuid default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_range_days constant integer := 92;
  manager_roles constant public.tenant_role[] := array['owner', 'manager']::public.tenant_role[];
  tenant uuid;
  total_rows bigint := 0;
begin
  if p_from is null or p_to is null or p_from > p_to then
    raise exception using
      errcode = '22023',
      message = 'refresh_my_analytics needs a closed date range';
  end if;
  if p_to - p_from + 1 > max_range_days then
    raise exception using
      errcode = '22023',
      message = format('refresh_my_analytics refreshes at most %s days per call', max_range_days);
  end if;

  if p_tenant is not null then
    if not app.has_tenant_role(p_tenant, manager_roles) then
      raise insufficient_privilege using message = 'refresh_my_analytics is limited to tenants where the caller is an owner or manager';
    end if;
    return app.refresh_analytics(p_tenant, p_from, p_to);
  end if;

  for tenant in
    select m.tenant_id
    from public.tenant_members m
    where m.user_id = (select auth.uid())
      and m.role = any (manager_roles)
    order by m.tenant_id
  loop
    total_rows := total_rows + app.refresh_analytics(tenant, p_from, p_to);
  end loop;

  if tenant is null then
    raise insufficient_privilege using message = 'refresh_my_analytics is limited to owners and managers';
  end if;

  return total_rows;
end;
$$;
