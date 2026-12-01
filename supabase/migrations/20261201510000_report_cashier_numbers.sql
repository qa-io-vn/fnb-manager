-- The web app's cashier labels, numbered on the server (ADR-081's amendment, the second review of the branch
-- web-display-names). A cashier is never shown by the iPOS login (shifts.cashier_name holds login e-mails) but as
-- "Thu ngân n". Migration report_cashier_logins (20261201500000) answered the logins a member reads in the order of
-- their first shift and the browser numbered them by place, so the numbers depended on the stores the member reads: a
-- manager limited to one store numbered that store's logins 1, 2… while the owner numbered the whole tenant, and the
-- owner's "Thu ngân 3" was another person, or nobody, in the manager's view. Numbers were also places computed on the
-- fly, so backfilling an older store renumbered every later cashier.
-- Now the database gives each login of a tenant one number, once, in the order of its first shift over every store of
-- the tenant, and keeps it (app.cashier_numbers, append-only): every member sees one login under one number, whatever
-- stores they read, and a backfill numbers the logins it brings after the ones already numbered. The function is
-- security definer so it numbers over every shift of the tenant, and answers only the logins of the stores whose
-- revenue the caller reads (app.current_user_revenue_store_ids: a data role, staff only with the tenant's revenue
-- visibility); another tenant's members and users with no membership are told nothing and number nothing. The kept
-- numbers hold a digest of the folded login, never the login. The web calls it by POST (it is volatile, so PostgREST
-- takes no GET), so the tenant travels in the body and the logins only in the answer; until it exists the web numbers
-- the logins itself over the shifts the member reads.

drop function if exists public.report_cashier_logins(uuid);

-- 1. One login however it is written ------------------------------------------------------------------------------------

create function app.cashier_login_digest(p_login text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when f.login_key <> '' then encode(sha256(convert_to(f.login_key, 'UTF8')), 'hex') end
  from (select lower(btrim(normalize(p_login, nfc))) as login_key) f;
$$;

comment on function app.cashier_login_digest(text) is 'the web app''s cashier labels (ADR-081): a login folded as the web folds it (NFC, trimmed, lower case), as the hex SHA-256 of its UTF-8 text, so the kept numbers hold no login; null for a null, empty or blank login';

revoke all on function app.cashier_login_digest(text) from public, anon, authenticated, service_role;

-- 2. The numbers, kept ----------------------------------------------------------------------------------------------

create table app.cashier_numbers (
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  login_digest text not null constraint cashier_numbers_digest_check check (login_digest ~ '^[0-9a-f]{64}$'),
  cashier_number integer not null constraint cashier_numbers_number_check check (cashier_number > 0),
  numbered_at timestamptz not null default now(),
  primary key (tenant_id, login_digest),
  constraint cashier_numbers_number_key unique (tenant_id, cashier_number)
);

comment on table app.cashier_numbers is 'the web app''s cashier labels "Thu ngân n" (ADR-081): one number per tenant and login (the digest of the folded login, never the login), given once by public.report_cashier_numbers in the order of the login''s first shift over every store of the tenant, after the highest number already given, and never changed; append-only, read and written by that function only';

revoke all on table app.cashier_numbers from public, anon, authenticated, service_role;

create function app.cashier_numbers_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.tenants t where t.id = old.tenant_id) then
    return old;
  end if;
  raise exception 'a cashier keeps the number it was given' using errcode = '42501';
end;
$$;

comment on function app.cashier_numbers_append_only() is 'trigger refusing every update and delete of app.cashier_numbers; only the deletion of the tenant removes its rows';

create trigger cashier_numbers_append_only before update or delete on app.cashier_numbers
  for each row execute function app.cashier_numbers_append_only();

-- 3. The function the web calls -------------------------------------------------------------------------------------

create function public.report_cashier_numbers(p_tenant_id uuid)
returns table (cashier_number integer, cashier_name text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_stores uuid[];
  v_highest integer;
begin
  -- the tenant's stores whose revenue the caller reads: a data role in scope, staff only with the revenue visibility
  select coalesce(array_agg(s.id), '{}'::uuid[]) into v_stores
  from public.stores s
  where s.tenant_id = p_tenant_id
    and s.id = any (app.current_user_revenue_store_ids());
  if cardinality(v_stores) = 0 then
    return;
  end if;

  -- number the tenant's logins not numbered yet, in the order of their first shift over every store of the tenant,
  -- after the highest number given; one caller at a time per tenant, so two numbers are never given at once
  perform pg_advisory_xact_lock(hashtextextended('app.cashier_numbers:' || p_tenant_id::text, 0));
  select coalesce(max(n.cashier_number), 0) into v_highest
  from app.cashier_numbers n
  where n.tenant_id = p_tenant_id;
  insert into app.cashier_numbers (tenant_id, login_digest, cashier_number)
  select p_tenant_id, f.login_digest, v_highest + (row_number() over (order by f.opened_at, f.id))::integer
  from (
    select distinct on (k.login_digest) k.login_digest, k.opened_at, k.id
    from (
      select app.cashier_login_digest(s.cashier_name) as login_digest, s.opened_at, s.id
      from public.shifts s
      where s.tenant_id = p_tenant_id
        and s.cashier_name is not null
    ) k
    where k.login_digest is not null
    order by k.login_digest, k.opened_at, k.id
  ) f
  where not exists (
    select 1 from app.cashier_numbers n
    where n.tenant_id = p_tenant_id and n.login_digest = f.login_digest
  );

  -- every spelling of a login used at the caller's stores, with the login's number
  return query
  select n.cashier_number, l.cashier_name
  from (
    select distinct s.cashier_name
    from public.shifts s
    where s.tenant_id = p_tenant_id
      and s.store_id = any (v_stores)
      and s.cashier_name is not null
  ) l
  join app.cashier_numbers n
    on n.tenant_id = p_tenant_id
   and n.login_digest = app.cashier_login_digest(l.cashier_name)
  order by n.cashier_number, l.cashier_name collate "C"
  limit 1000;
end;
$$;

comment on function public.report_cashier_numbers(uuid) is 'the web app''s cashier labels "Thu ngân n" (ADR-081): each spelling of a login used at the tenant''s stores whose revenue the caller reads, with the login''s number, given once per tenant in the order of its first shift over every store and kept (app.cashier_numbers), so every member sees one login under one number; numbers the tenant''s new logins first; no row for another tenant, a user with no membership or staff without the revenue visibility; by number, at most 1000; called by POST so no login travels in a URL; the web folds case and spaces itself';

revoke all on function public.report_cashier_numbers(uuid) from public, anon, service_role;
grant execute on function public.report_cashier_numbers(uuid) to authenticated;
