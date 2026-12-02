-- Every member of a tenant reads the display names of the tenant's brands (ADR-081, follow-up E1 of the 2026-12-01
-- triage). The web names a tenant by its brands' display names; the table `brands` is readable by owners and managers
-- only (brands_select_for_managers), so a viewer, staff member or publisher read no brand and the web showed
-- tenants.name, the legal entity, in its place (in the cloud a retired brand name that must never be shown again).
-- The table keeps its policy: its other columns (the stores a brand covers, who wrote it, its Zalo rows hanging off it)
-- stay with the managers. public.tenant_brand_names() answers, to any member of a tenant, whatever the role and the
-- store scope, three columns of each brand of the tenants the caller belongs to: tenant_id, brand_key (the neutral
-- key, brand-1, by which the web orders the names) and display_name; nothing for a user with no membership, a customer
-- or a call with no user. It is security definer (it reads past the table's policy) with an empty search_path, stable,
-- takes no argument (so a caller cannot name another tenant) and writes nothing.

create function public.tenant_brand_names()
returns table (tenant_id uuid, brand_key text, display_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select b.tenant_id, b.brand_key, b.display_name
  from public.brands b
  where (select auth.uid()) is not null
    and b.tenant_id in (select m.tenant_id from public.tenant_members m where m.user_id = (select auth.uid()))
  order by b.tenant_id, b.brand_key;
$$;

comment on function public.tenant_brand_names() is 'RPC for the web app (the tenant''s shown name, ADR-081): tenant_id, brand_key and display_name of every brand of the tenants the caller is a member of, whatever the role (owner, manager, staff, viewer, publisher) and the store scope; nothing else of a brand; no row for a user with no membership, a customer or no user; writes nothing';

revoke all on function public.tenant_brand_names() from public, anon, authenticated, service_role;
grant execute on function public.tenant_brand_names() to authenticated;
