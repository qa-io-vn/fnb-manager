-- The display name log refuses a truncate (ADR-081, found by pgTAP 343). public.display_name_changes is append-only:
-- its row trigger refuses every update and delete, but a TRUNCATE fires no row trigger, so a role holding the
-- privilege (service_role, a direct connection) could empty the log of who renamed a brand or store. The price log
-- (menu_price_changes), the ledger and the order events refuse it with a statement trigger; the name log now does too.

create function app.refuse_display_name_changes_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'display_name_changes is an append-only log and is never truncated' using errcode = '42501';
end;
$$;

comment on function app.refuse_display_name_changes_truncate() is 'statement trigger refusing a truncate of the display name log (ADR-081), which no row trigger sees; the deletion of the tenant, brand or store still removes its rows';

create trigger display_name_changes_no_truncate before truncate on public.display_name_changes
  for each statement execute function app.refuse_display_name_changes_truncate();

revoke all on function app.refuse_display_name_changes_truncate() from public, anon, authenticated, service_role;
