-- The web app's cashier labels (ADR-081's amendment of 2026-12-01, the review of the branch web-display-names): a
-- cashier is never shown by the iPOS login (shifts.cashier_name holds login e-mails) but as "Thu ngân n", numbered per
-- tenant by the login's first shift over the shifts the member reads. The browser used to find each next login with a
-- GET of shifts whose filter listed every login already numbered, so the e-mails travelled in request URLs (API and
-- proxy logs, the browser's network log). This function answers the tenant's distinct logins in the order of their
-- first shift in one call: the web calls it by POST, so the tenant id travels in the body and the logins only in the
-- answer, as they already do in shift_review's. It is security invoker: the shifts policies decide, so a member limited
-- to some stores is told the logins of those stores only, staff only with the tenant's revenue visibility, another
-- tenant nothing. The web reads the shifts by (opened_at, id) pages until this migration is applied, never sending a
-- login as a filter either way.

create function public.report_cashier_logins(p_tenant_id uuid)
returns table (cashier_name text, first_opened_at timestamptz, first_shift_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select f.cashier_name, f.opened_at, f.id
  from (
    select distinct on (s.cashier_name) s.cashier_name, s.opened_at, s.id
    from public.shifts s
    where s.tenant_id = p_tenant_id
      and s.cashier_name is not null
      and btrim(s.cashier_name) <> ''
    order by s.cashier_name, s.opened_at, s.id
  ) f
  order by f.opened_at, f.id
  limit 1000;
$$;

comment on function public.report_cashier_logins(uuid) is 'the web app''s cashier labels "Thu ngân n" (ADR-081): each distinct non-empty shifts.cashier_name of the tenant with its first shift (opened_at, then id), oldest first, at most 1000; as the caller (the shifts policies decide), called by POST so no login travels in a URL; the web folds case and spaces itself';

revoke all on function public.report_cashier_logins(uuid) from public, anon;
grant execute on function public.report_cashier_logins(uuid) to authenticated, service_role;
