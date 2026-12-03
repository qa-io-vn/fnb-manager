-- The publication gate (#282): the tenant's legal decisions, stored without identifiers, and the launch check that
-- fnb loyalty launch-check prints and the Mini App deploy job runs before a Testing build of the customer app. The
-- loyalty programme's notification decision stays on public.loyalty_programmes (#239).

create type public.cross_border_decision as enum (
  'pending',
  'dossier_filed',
  'household_exemption',
  'micro_enterprise_exemption',
  'small_enterprise_deferral'
);

create type public.dpo_decision as enum ('pending', 'not_required', 'appointed');

create type public.hosting_plan_decision as enum ('pending', 'pro', 'g4_recorded');

create table public.legal_decisions (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  cross_border public.cross_border_decision not null default 'pending',
  cross_border_filed_on date,
  dpo public.dpo_decision not null default 'pending',
  dpo_role text,
  hosting_plan public.hosting_plan_decision not null default 'pending',
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint legal_decisions_filed_on check ((cross_border = 'dossier_filed') = (cross_border_filed_on is not null)),
  constraint legal_decisions_filed_on_range check (cross_border_filed_on is null or cross_border_filed_on >= date '2024-01-01'),
  constraint legal_decisions_dpo_role check ((dpo = 'appointed') = (dpo_role is not null)),
  constraint legal_decisions_dpo_role_shape check (dpo_role is null or dpo_role ~ '^[a-z][a-z_]{0,39}$')
);

comment on table public.legal_decisions is 'the tenant''s legal decisions the publication gate reads (#282, ADR-019, ADR-021): the cross-border decision (gate G3), the data-protection-officer decision and the hosting plan (gate G4); no identifier is stored: a filing is its date, an officer is a role';
comment on column public.legal_decisions.cross_border_filed_on is 'the date the cross-border dossier was filed; set exactly when cross_border is dossier_filed';
comment on column public.legal_decisions.dpo_role is 'the role appointed as data-protection officer, such as owner (a role, never a name); set exactly when dpo is appointed';
comment on column public.legal_decisions.hosting_plan is 'pro: the database runs on the Supabase Pro plan; g4_recorded: the owner recorded gate G4 for the plan in use';

create function app.legal_decisions_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.cross_border_filed_on is not null and new.cross_border_filed_on > (now() at time zone 'Asia/Ho_Chi_Minh')::date then
    raise exception 'a cross-border dossier cannot be filed in the future' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and new.tenant_id is distinct from old.tenant_id then
    raise exception 'legal decisions stay with their tenant' using errcode = '42501';
  end if;
  return new;
end;
$$;

comment on function app.legal_decisions_guard() is 'trigger: refuses a filing date after today in Vietnam and a row moved to another tenant';

create trigger legal_decisions_guard
before insert or update on public.legal_decisions
for each row execute function app.legal_decisions_guard();

create trigger legal_decisions_set_updated_at
before update on public.legal_decisions
for each row execute function app.set_updated_at();

create trigger legal_decisions_keep_created_by
before update on public.legal_decisions
for each row execute function app.keep_created_by();

create trigger legal_decisions_set_updated_by
before insert or update on public.legal_decisions
for each row execute function app.set_updated_by();

alter table public.legal_decisions enable row level security;

create policy legal_decisions_select_for_unlimited_owners on public.legal_decisions
  for select to authenticated
  using (app.has_store_scope(tenant_id, null, array['owner']::public.tenant_role[]));

create policy legal_decisions_insert_for_unlimited_owners on public.legal_decisions
  for insert to authenticated
  with check (app.has_store_scope(tenant_id, null, array['owner']::public.tenant_role[]));

create policy legal_decisions_update_for_unlimited_owners on public.legal_decisions
  for update to authenticated
  using (app.has_store_scope(tenant_id, null, array['owner']::public.tenant_role[]))
  with check (app.has_store_scope(tenant_id, null, array['owner']::public.tenant_role[]));

revoke all on public.legal_decisions from anon, authenticated;
grant select on public.legal_decisions to authenticated;
grant insert (tenant_id, cross_border, cross_border_filed_on, dpo, dpo_role, hosting_plan) on public.legal_decisions to authenticated;
grant update (cross_border, cross_border_filed_on, dpo, dpo_role, hosting_plan) on public.legal_decisions to authenticated;
grant select, insert, update, delete on public.legal_decisions to service_role;

-- The launch check ------------------------------------------------------------------------------------------------------

create function app.loyalty_launch_check(p_tenant uuid)
returns table (item text, ready boolean, missing integer)
language sql
stable
security definer
set search_path = ''
as $$
  with decisions as (
    select d.* from public.legal_decisions d where d.tenant_id = p_tenant
  ),
  programmes as (
    select count(*)::integer as open_count,
      count(*) filter (where p.notification_decision = 'pending')::integer as pending
    from public.loyalty_programmes p
    where p.tenant_id = p_tenant and p.status in ('draft', 'active', 'paused')
  ),
  stores as (
    select count(*)::integer as active_count,
      count(*) filter (where not exists (
        select 1 from public.coupon_rails r
        where r.tenant_id = s.tenant_id and r.store_id = s.id
          and r.active_from <= now() and (r.active_until is null or r.active_until > now())
      ))::integer as without_rail,
      count(*) filter (where s.e_invoice_status <> 'configured')::integer as without_einvoice
    from public.stores s
    where s.tenant_id = p_tenant and s.active
  ),
  published as (
    select
      exists (select 1 from public.legal_documents l where l.tenant_id = p_tenant and l.kind = 'privacy_notice' and l.status = 'published') as notice,
      exists (select 1 from public.legal_documents l where l.tenant_id = p_tenant and l.kind = 'mini_app_terms' and l.status = 'published') as terms
  )
  select v.item, v.missing = 0, v.missing
  from programmes, stores, published,
  lateral (values
    (1, 'programme_notification', case when programmes.open_count = 0 then 1 else programmes.pending end),
    (2, 'cross_border', case when coalesce((select d.cross_border from decisions d), 'pending') = 'pending' then 1 else 0 end),
    (3, 'data_protection_officer', case when coalesce((select d.dpo from decisions d), 'pending') = 'pending' then 1 else 0 end),
    (4, 'privacy_notice', case when published.notice then 0 else 1 end),
    (5, 'programme_terms', case when published.terms then 0 else 1 end),
    (6, 'active_stores', case when stores.active_count = 0 then 1 else 0 end),
    (7, 'store_rails', stores.without_rail),
    (8, 'store_einvoices', stores.without_einvoice),
    (9, 'hosting_plan', case when coalesce((select d.hosting_plan from decisions d), 'pending') = 'pending' then 1 else 0 end)
  ) as v (position, item, missing)
  order by v.position;
$$;

comment on function app.loyalty_launch_check(uuid) is 'the publication gate of the customer Mini App (#282): one row per item, ready when nothing is missing; missing counts what is not done (programmes whose notification decision is pending, or 1 when there is no open programme; active stores without an active rail or without a configured e-invoice status; 1 for each decision or document missing); kinds and counts only, never an identifier';

revoke all on function app.loyalty_launch_check(uuid) from public, anon, authenticated;
grant execute on function app.loyalty_launch_check(uuid) to service_role;
revoke all on function app.legal_decisions_guard() from public, anon, authenticated;
