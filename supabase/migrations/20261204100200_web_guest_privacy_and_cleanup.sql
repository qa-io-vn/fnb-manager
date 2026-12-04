-- Web ordering, phase 2A, part 3 (design proposal Part 2, sections 2.2, 2.5 and 2.6; ADR-086):
--
-- * the counter's suspected_prank cancellation of a web order marks the guest's device and, for a delivery, the
--   phone's keyed hash; three marks on one key within 7 days block it from web ordering for 30 days, across sessions
--   (app.order_block_if_pranks, read by counter_order_act); a manager lifts the block of an order's keys;
-- * customer_forget_my_contact: a customer (web guest or Mini App) blanks the delivery contact of its own closed
--   orders at once and of its open ones when they close;
-- * table_qr_links answers web_link (the brand's table origin) beside link, and the store's table_qr_target;
-- * two pg_cron jobs, both plain SQL (no pg_net request, no Edge Function): web-guests-expire (hourly) ends the
--   sessions of web guests whose newest gate is 24 hours old, web-guests-purge (daily) deletes guests idle 30 days
--   (their orders stay as anonymous sales, their delivery contacts blanked first) and old minting rows and marks;
-- * public.app_capabilities() names the feature web_ordering.

-- 1. Prank marks and blocks -----------------------------------------------------------------------------------------

-- latest body in native_orders; a web login also marks its keys and may be blocked across sessions. The phone is read
-- before a contact the customer asked to forget is blanked: orders_blank_forgotten_contact leaves a suspected_prank
-- cancellation alone and this function blanks the contact once the phone is marked (else forgetting the contact would
-- dodge the phone mark and the phone block)
create or replace function app.order_block_if_pranks(p_order public.orders, p_at timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins;
  v_phone text;
  v_key record;
  v_web_blocked boolean := false;
  v_login_blocked boolean := false;
begin
  select l.* into v_login from app.customer_logins l where l.id = p_order.customer_login_id;
  if v_login.channel = 'web' then
    insert into app.web_abuse_marks (tenant_id, kind, key_hash, order_id, created_at)
    values (p_order.tenant_id, 'device', v_login.device_key_hash, p_order.id, p_at)
    on conflict (kind, key_hash, order_id) do nothing;
    if p_order.order_type = 'delivery' then
      select d.receiver_phone into v_phone from app.order_deliveries d where d.order_id = p_order.id;
      if v_phone is not null then
        insert into app.web_abuse_marks (tenant_id, kind, key_hash, order_id, created_at)
        values (p_order.tenant_id, 'phone', app.web_phone_hash(p_order.tenant_id, v_phone), p_order.id, p_at)
        on conflict (kind, key_hash, order_id) do nothing;
      end if;
    end if;
    for v_key in
      select m.kind, m.key_hash from app.web_abuse_marks m where m.order_id = p_order.id
    loop
      -- marks after a manager lifted the key's block count afresh
      if (select count(*) from app.web_abuse_marks m
          where m.tenant_id = p_order.tenant_id and m.kind = v_key.kind and m.key_hash = v_key.key_hash
            and m.created_at > greatest(p_at - interval '7 days', coalesce((
              select b.lifted_at from app.web_blocks b
              where b.tenant_id = p_order.tenant_id and b.kind = v_key.kind and b.key_hash = v_key.key_hash), '-infinity'::timestamptz))) >= 3 then
        insert into app.web_blocks (tenant_id, kind, key_hash, blocked_until, created_at)
        values (p_order.tenant_id, v_key.kind, v_key.key_hash, p_at + interval '30 days', p_at)
        on conflict (tenant_id, kind, key_hash) do update
        set blocked_until = greatest(app.web_blocks.blocked_until, excluded.blocked_until), created_at = excluded.created_at,
            lifted_at = null, lifted_by = null;
        v_web_blocked := true;
      end if;
    end loop;
  end if;
  if p_order.customer_login_id is not null
     and (select count(*) from public.orders o
          where o.tenant_id = p_order.tenant_id and o.customer_login_id = p_order.customer_login_id
            and o.cancel_reason = 'suspected_prank' and o.cancelled_at > p_at - interval '7 days') >= 3
     and not exists (select 1 from public.customer_order_blocks b where b.customer_login_id = p_order.customer_login_id and b.blocked_until > p_at)
  then
    insert into public.customer_order_blocks (tenant_id, store_id, customer_login_id, blocked_until, reason, created_at)
    values (p_order.tenant_id, p_order.store_id, p_order.customer_login_id, p_at + interval '7 days', 'suspected_prank', p_at);
    v_login_blocked := true;
  end if;
  -- the phone is marked: a contact the customer asked to forget goes now
  perform app.order_blank_forgotten_contact(p_order.id, p_at);
  return v_web_blocked or v_login_blocked;
end;
$$;

comment on function app.order_block_if_pranks(public.orders, timestamptz) is 'after the counter cancels an order as suspected_prank: blocks the customer login for 7 days on its third such cancellation in 7 days; for a web guest also marks its device and, for a delivery, the phone''s keyed hash (app.web_abuse_marks), and blocks a key with three marks in 7 days for 30 days (app.web_blocks), across sessions and surviving the guest purge; then blanks the delivery contact if the customer asked to forget it (the phone is marked first); answers whether anything was blocked; internal';

create function app.manager_lift_web_block(p_order_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_lifted integer;
begin
  select o.* into v_order from public.orders o where o.id = p_order_id;
  if v_order.id is null then
    raise exception 'an order of a store you manage is required' using errcode = '42501';
  end if;
  perform app.counter_store(v_order.store_id, array['owner', 'manager']::public.tenant_role[]);
  update app.web_blocks b
  set lifted_at = p_at, lifted_by = (select auth.uid())
  where b.tenant_id = v_order.tenant_id and b.lifted_at is null and b.blocked_until > p_at
    and (b.kind, b.key_hash) in (select m.kind, m.key_hash from app.web_abuse_marks m where m.order_id = v_order.id);
  get diagnostics v_lifted = row_count;
  return jsonb_build_object('lifted', v_lifted);
end;
$$;

comment on function app.manager_lift_web_block(uuid, timestamptz) is 'an owner or a manager of the order''s store lifts the web blocks of the keys (device, phone) the order was marked with; answers how many were lifted; the keys themselves are never shown';

create function public.manager_lift_web_block(p_order_id uuid)
returns jsonb
language sql
security definer
set search_path = ''
as $$ select app.manager_lift_web_block(p_order_id, now()); $$;

comment on function public.manager_lift_web_block(uuid) is 'RPC: app.manager_lift_web_block at the current time';

revoke all on function app.manager_lift_web_block(uuid, timestamptz), public.manager_lift_web_block(uuid) from public, anon, authenticated;
grant execute on function public.manager_lift_web_block(uuid) to authenticated;

-- 2. Forgetting a delivery contact ----------------------------------------------------------------------------------

alter table app.order_deliveries add column forget_on_close boolean not null default false;

comment on column app.order_deliveries.forget_on_close is 'the customer asked (customer_forget_my_contact) while the order was open: its contact is blanked when the order completes, fails or is cancelled';

create function app.order_closed_statuses()
returns public.order_status[]
language sql
immutable
set search_path = ''
as $$ select array['completed', 'cancelled', 'delivery_failed']::public.order_status[] $$;

comment on function app.order_closed_statuses() is 'the statuses of a closed order: completed, cancelled, delivery_failed; internal';

create function app.customer_forget_my_contact(p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_ordering_session();
  v_blanked integer;
  v_waiting integer;
begin
  update app.order_deliveries d
  set address = null, note = null, receiver_name = null, receiver_phone = null, blanked_at = p_at, forget_on_close = false
  from public.orders o
  where o.id = d.order_id and o.customer_login_id = v_login.id and d.blanked_at is null
    and o.status = any (app.order_closed_statuses());
  get diagnostics v_blanked = row_count;
  update app.order_deliveries d
  set forget_on_close = true
  from public.orders o
  where o.id = d.order_id and o.customer_login_id = v_login.id and d.blanked_at is null
    and not (o.status = any (app.order_closed_statuses()));
  get diagnostics v_waiting = row_count;
  return jsonb_build_object('blanked', v_blanked, 'waiting', v_waiting);
end;
$$;

comment on function app.customer_forget_my_contact(timestamptz) is 'the caller (a web guest or a Mini App customer) erases the delivery contacts of its own orders: those of closed orders (completed, failed, cancelled) are blanked at once, those of open orders marked to be blanked when they close; another login''s orders are untouched; answers {blanked, waiting}';

create function public.customer_forget_my_contact()
returns jsonb
language sql
security definer
set search_path = ''
as $$ select app.customer_forget_my_contact(now()); $$;

comment on function public.customer_forget_my_contact() is 'RPC for the customer apps (web guest or Mini App): app.customer_forget_my_contact at the current time';

revoke all on function app.customer_forget_my_contact(timestamptz), public.customer_forget_my_contact() from public, anon, authenticated;
grant execute on function public.customer_forget_my_contact() to authenticated;

create function app.order_blank_forgotten_contact(p_order_id uuid, p_at timestamptz)
returns void
language sql
security definer
set search_path = ''
as $$
  update app.order_deliveries d
  set address = null, note = null, receiver_name = null, receiver_phone = null, blanked_at = p_at, forget_on_close = false
  where d.order_id = p_order_id and d.forget_on_close and d.blanked_at is null;
$$;

comment on function app.order_blank_forgotten_contact(uuid, timestamptz) is 'blanks an order''s delivery contact if the customer asked to forget it while the order was open (forget_on_close); internal';

create function app.blank_forgotten_contact_on_close()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.order_blank_forgotten_contact(new.id, now());
  return null;
end;
$$;

comment on function app.blank_forgotten_contact_on_close() is 'trigger: when an order closes (completed, cancelled, delivery_failed), blanks its delivery contact if the customer asked to forget it while it was open; a suspected_prank cancellation is left to app.order_block_if_pranks, which marks the phone first';

revoke all on function app.order_blank_forgotten_contact(uuid, timestamptz), app.blank_forgotten_contact_on_close() from public, anon, authenticated, service_role;

-- a suspected_prank cancellation is skipped: counter_order_act runs app.order_block_if_pranks after the move, which
-- must still read the phone to mark it and then blanks the contact itself
create trigger orders_blank_forgotten_contact after update of status on public.orders
for each row when (new.status in ('completed', 'cancelled', 'delivery_failed') and old.status is distinct from new.status and new.order_type = 'delivery'
  and new.cancel_reason is distinct from 'suspected_prank')
execute function app.blank_forgotten_contact_on_close();

-- 3. The web link of a table card -----------------------------------------------------------------------------------

create function app.table_web_link(p_store_id uuid, p_token text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select o.origin || '/#/s/' || app.customer_store_code(s.code, s.external_id) || '?t=' || p_token
  from public.stores s
  join lateral (
    select w.origin
    from public.brands b
    join app.web_order_origins w on w.brand_id = b.id and w.tenant_id = b.tenant_id and w.active and 'table' = any (w.modes)
    where b.tenant_id = s.tenant_id and s.id = any (b.store_ids)
    order by char_length(b.brand_key), b.brand_key, w.created_at, w.origin
    limit 1
  ) o on true
  where s.id = p_store_id
    and app.customer_store_code(s.code, s.external_id) is not null
    and p_token is not null;
$$;

comment on function app.table_web_link(uuid, text) is 'the web ordering link a table card prints: <the brand''s active table origin>/#/s/<store code>?t=<token>; the token sits in the fragment, so it never reaches the static host''s logs or a Referer; null without such an origin; internal';

revoke all on function app.table_web_link(uuid, text) from public, anon, authenticated;

-- latest body in native_orders: gains web_link, web_missing and the store's target
create or replace function app.table_qr_links(p_store_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager']::public.tenant_role[]);
  v_app text;
  v_web boolean;
begin
  select ma.external_id into v_app
  from public.brands b join public.mini_apps ma on ma.brand_id = b.id and ma.kind = 'customer'
  where b.tenant_id = v_store.tenant_id and v_store.id = any (b.store_ids)
  order by char_length(b.brand_key), b.brand_key limit 1;
  v_web := exists (
    select 1 from public.brands b join app.web_order_origins w on w.brand_id = b.id and w.active and 'table' = any (w.modes)
    where b.tenant_id = v_store.tenant_id and v_store.id = any (b.store_ids));
  return jsonb_build_object(
    'store_code', app.customer_store_code(v_store.code, v_store.external_id),
    'mini_app_id', v_app,
    'missing', case when v_app is null then 'customer_mini_app' when app.customer_store_code(v_store.code, v_store.external_id) is null then 'store_code' end,
    'web_missing', case when not v_web then 'web_origin' when app.customer_store_code(v_store.code, v_store.external_id) is null then 'store_code' end,
    'target', coalesce((select o.table_qr_target from public.store_ordering_settings o where o.store_id = v_store.id), 'zalo'),
    'tables', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'label', t.label, 'area', t.area, 'sort_order', t.sort_order, 'active', t.active, 'qr_version', t.qr_version,
        'token', case when t.active then x.token end,
        'link', case when t.active then app.table_link(v_store.id, x.token) end,
        'web_link', case when t.active then app.table_web_link(v_store.id, x.token) end
      ) order by t.sort_order, t.label, t.id)
      from public.store_tables t
      cross join lateral (select app.table_qr_token(t.tenant_id, t.id, t.qr_version) as token) x
      where t.store_id = v_store.id
    ), '[]'::jsonb)
  );
end;
$$;

-- 4. Expiry and purge -----------------------------------------------------------------------------------------------

create function app.web_guests_expire(p_at timestamptz default now(), p_limit integer default 5000)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_users uuid[];
begin
  if p_at is null or p_limit is null or p_limit not between 1 and 100000 then
    raise exception 'an expiry needs an instant and a limit of 1 to 100000' using errcode = '22023';
  end if;
  select coalesce(array_agg(x.user_id), '{}'::uuid[]) into v_users
  from (
    select l.user_id
    from app.customer_logins l
    where l.channel = 'web'
      and coalesce(greatest(l.gate_table_at, l.gate_delivery_at), l.created_at) <= p_at - interval '24 hours'
      and exists (select 1 from auth.sessions s where s.user_id = l.user_id)
    limit p_limit
  ) x;
  -- refresh tokens go with their sessions; an access token already issued lives out its hour
  delete from auth.refresh_tokens r where r.user_id::text = any (select u::text from unnest(v_users) u);
  delete from auth.sessions s where s.user_id = any (v_users);
  return cardinality(v_users);
end;
$$;

comment on function app.web_guests_expire(timestamptz, integer) is 'the body of the pg_cron job web-guests-expire (hourly): ends the sessions (and their refresh tokens) of up to p_limit web guests whose newest gate is 24 hours old or more, so a stale guest must pass a gate again; answers how many guests it signed out; no API role may run it';

create function app.web_guests_purge(p_at timestamptz default now(), p_limit integer default 5000)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_users uuid[];
  v_mints integer;
  v_marks integer;
  v_blocks integer;
begin
  if p_at is null or p_limit is null or p_limit not between 1 and 100000 then
    raise exception 'a purge needs an instant and a limit of 1 to 100000' using errcode = '22023';
  end if;
  select coalesce(array_agg(x.user_id), '{}'::uuid[]) into v_users
  from (
    select l.user_id
    from app.customer_logins l
    where l.channel = 'web'
      and greatest(l.created_at, l.gate_table_at, l.gate_delivery_at,
        (select max(o.placed_at) from public.orders o where o.customer_login_id = l.id)) <= p_at - interval '30 days'
    limit p_limit
  ) x;
  -- the login's delivery contacts are blanked by its deletion trigger (blank_delivery_contacts_of_login) before its
  -- orders lose the link; the orders stay as anonymous sales with their channel
  delete from auth.users u where u.id = any (v_users);
  delete from app.web_guest_mints m where m.at <= p_at - interval '31 days';
  get diagnostics v_mints = row_count;
  delete from app.web_abuse_marks m where m.created_at <= p_at - interval '30 days';
  get diagnostics v_marks = row_count;
  delete from app.web_blocks b where coalesce(b.lifted_at, b.blocked_until) <= p_at - interval '30 days';
  get diagnostics v_blocks = row_count;
  return jsonb_build_object('guests', cardinality(v_users), 'mints', v_mints, 'marks', v_marks, 'blocks', v_blocks);
end;
$$;

comment on function app.web_guests_purge(timestamptz, integer) is 'the body of the pg_cron job web-guests-purge (daily): deletes up to p_limit web guests (Auth user and login) idle 30 days (no gate and no order since), whose orders stay as anonymous sales and whose delivery contacts are blanked first; deletes minting rows older than 31 days, prank marks older than 30 days and blocks ended 30 days ago; answers the counts; no API role may run it';

revoke all on function app.web_guests_expire(timestamptz, integer), app.web_guests_purge(timestamptz, integer) from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('web-guests-expire', '7 * * * *', 'select app.web_guests_expire(now())');
    perform cron.schedule('web-guests-purge', '23 3 * * *', 'select app.web_guests_purge(now())');
  end if;
end;
$$;

-- 5. The capabilities -----------------------------------------------------------------------------------------------

-- latest body in system_identity
create or replace function public.app_capabilities()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_version text;
  v_system text;
begin
  begin
    select max(m.version) into v_version from supabase_migrations.schema_migrations m;
  exception
    when undefined_table or invalid_schema_name then
      v_version := null;
  end;
  select s.system_id into v_system from app.system_info s where s.singleton;
  return jsonb_build_object(
    'schema_version', v_version,
    'features', jsonb_build_array('system_identity', 'web_ordering'),
    'system', jsonb_build_object('id', v_system)
  );
end;
$$;
