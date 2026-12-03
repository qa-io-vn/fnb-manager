-- An optional clock for the analytics' "today" (#43). app.analytics_as_of (the default of its time argument),
-- app.analytics_live_from and the views v_recent_daily_sales and v_recent_hourly_sales read the clock through
-- app.analytics_now(): the session setting app.analytics_now when it is set and the session logged in as postgres,
-- now() otherwise. An API session logs in as authenticator and switches role, so a member can never move the clock,
-- whatever the setting holds; the jobs and pgTAP log in as postgres. pgTAP 15 and 17 set it, only in their own
-- rolled-back transaction and only when the demo seed is older than today, to the seed's own "today", so a long-lived
-- local stack runs them as a freshly reset one does. With the setting absent the answers are exactly as before.

create or replace function app.analytics_clock(p_setting text, p_session_user name)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
declare
  v_setting text := nullif(btrim(p_setting), '');
begin
  if v_setting is null or p_session_user is distinct from 'postgres'::name then
    return now();
  end if;
  return v_setting::timestamptz;
end;
$$;

comment on function app.analytics_clock(text, name) is
  'the rule of app.analytics_now: the given setting (a timestamptz) when the session logged in as postgres and the setting is not blank, now() otherwise';

create or replace function app.analytics_now()
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select app.analytics_clock(current_setting('app.analytics_now', true), session_user);
$$;

comment on function app.analytics_now() is
  'the analytics clock: the session setting app.analytics_now (a timestamptz) in a session that logged in as postgres, now() otherwise; API sessions log in as authenticator and always get now()';

revoke all on function app.analytics_clock(text, name) from public;
revoke all on function app.analytics_now() from public;
grant execute on function app.analytics_clock(text, name) to authenticated, service_role;
grant execute on function app.analytics_now() to authenticated, service_role;

create or replace function app.analytics_live_from()
returns date
language sql
stable
set search_path = ''
as $$
  select app.analytics_now()::date - 1;
$$;

create or replace function app.analytics_as_of(p_store_ids uuid[], p_at timestamptz default app.analytics_now())
returns date
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (
      select min(((p_at at time zone s.timezone) - make_interval(mins => s.business_day_start_minutes))::date) - 1
      from public.stores s
      where s.id = any (p_store_ids)
    ),
    (p_at at time zone 'UTC')::date - 1
  );
$$;

create or replace view public.v_recent_daily_sales
with (security_invoker = true)
as
select
  tenant_id, store_id, business_date, invoices, gross_amount, item_discount_amount, bill_discount_amount, voucher_amount,
  net_amount, paid_amount, cash_amount, items_sold, modifier_lines, voucher_invoices, member_invoices, identified_invoices,
  voided_invoices, voided_amount, edited_invoices
from app.daily_sales_facts(null::uuid, app.analytics_now()::date - 45, app.analytics_now()::date + 1);

create or replace view public.v_recent_hourly_sales
with (security_invoker = true)
as
select tenant_id, store_id, business_date, hour_local, invoices, net_amount, items_sold
from app.hourly_sales_facts(null::uuid, app.analytics_now()::date - 45, app.analytics_now()::date + 1);
