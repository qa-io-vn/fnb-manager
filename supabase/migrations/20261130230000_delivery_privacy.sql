-- Delivery, part 3 (ADR-078, online-ordering.md 10.4 as built): how long a delivery's address, note, receiver and phone
-- are kept. Staff of the store read them while the order is open and for 24 hours after it ended (counter_order masks
-- them afterwards); the customer reads their own until they are blanked. The hourly pg_cron job delivery-contacts-purge
-- blanks them 30 days after the order ended (or 30 days after it was placed when it never ended, so a forgotten order
-- does not keep an address for ever), and the deletion of a customer's login (C19's own deletion, the owner's dsr_delete,
-- a tenant's removal) blanks those of its orders at once, before the order loses its link to the login. The order, its
-- zone, fee and lines stay for the reports; only the personal data goes, with the time it went.

create function app.purge_delivery_contacts(p_at timestamptz default now(), p_limit integer default 20000)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_blanked integer;
begin
  if p_at is null or p_limit is null or p_limit not between 1 and 100000 then
    raise exception 'a purge needs an instant and a limit of 1 to 100000' using errcode = '22023';
  end if;
  update app.order_deliveries d
  set address = null, note = null, receiver_name = null, receiver_phone = null, blanked_at = p_at
  where d.order_id in (
    select x.order_id
    from app.order_deliveries x
    join public.orders o on o.id = x.order_id
    where x.blanked_at is null
      and coalesce(app.order_ended_at(o), o.placed_at) <= p_at - interval '30 days'
    order by coalesce(app.order_ended_at(o), o.placed_at)
    limit p_limit
  );
  get diagnostics v_blanked = row_count;
  return v_blanked;
end;
$$;

comment on function app.purge_delivery_contacts(timestamptz, integer) is 'the body of the pg_cron job delivery-contacts-purge (hourly): blanks the address, note, receiver name and phone of up to p_limit delivery orders that ended 30 days or more before p_at (an order that never ended: 30 days after it was placed), oldest first, recording blanked_at; the order, its zone, fee and lines stay; answers how many it blanked; no API role may run it';

create function app.blank_delivery_contacts_of_login()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update app.order_deliveries d
  set address = null, note = null, receiver_name = null, receiver_phone = null, blanked_at = now()
  where d.blanked_at is null
    and d.order_id in (select o.id from public.orders o where o.customer_login_id = old.id);
  return old;
end;
$$;

comment on function app.blank_delivery_contacts_of_login() is 'trigger before a customer login is deleted (the customer''s own deletion, dsr_delete, the tenant''s removal): blanks the delivery address, note, receiver and phone of its orders, which then stay as anonymous sales';

create trigger customer_logins_blank_delivery_contacts
before delete on app.customer_logins
for each row execute function app.blank_delivery_contacts_of_login();

revoke all on function app.purge_delivery_contacts(timestamptz, integer) from public, anon, authenticated, service_role;
revoke all on function app.blank_delivery_contacts_of_login() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('delivery-contacts-purge', '41 * * * *', 'select app.purge_delivery_contacts(now())');
  end if;
end;
$$;
