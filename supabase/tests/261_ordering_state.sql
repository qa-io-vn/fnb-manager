-- Online ordering phase 2 (ADR-058, deep dive 3.4, 5.2, 7.4, 10.1, 12.2, 12.3): the accepting decision table with the
-- priority of its reasons, the boundaries of the last-order cut-off, staff presence, pauses, closures, sold out and
-- hours; the settings ranges; the menu-photos Storage policies; the staff availability, sold-out and pause functions.
-- Techniques: decision table (one rule per reason plus the all-true row, and the priority between two reasons),
-- boundary values (to the second), equivalence partitions (settings ranges, photo paths, callers), state transitions
-- of the sold-out switch (available -> sold out -> available) and of the pause (running -> paused -> resumed).
begin;
select plan(126);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000026101'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000026102'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000026101'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000026102'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000026101'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000026102'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000026103'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000026101'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000026102'::uuid as brand_b,
  '99999999-9999-4999-8999-000000026101'::uuid as app_a,
  'eeeeeeee-eeee-4eee-8eee-000000026101'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000026102'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000026103'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000026104'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000026105'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000026106'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000026107'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000026111'::uuid as customer_u,
  -- Wednesday 2026-11-25, 10:00 in the store's time zone.
  timestamptz '2026-11-25 10:00:00+07' as noon;
grant select on fx to authenticated, anon;

-- The outcome of a statement run as a user: rows:<n> for a command, the first column for a query, or the SQLSTATE.
-- Effects are kept unless the statement fails.
create function pg_temp.as_user(p_user uuid, p_statement text, p_customer_tenant uuid default null)
returns text
language plpgsql
as $$
declare
  v_value text;
  v_rows integer;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', case when p_customer_tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', p_customer_tenant) end)::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    if p_statement ~* '^\s*select' then
      execute p_statement into v_value;
      v_value := coalesce(v_value, 'null');
    else
      execute p_statement;
      get diagnostics v_rows = row_count;
      v_value := 'rows:' || v_rows;
    end if;
  exception when others then
    v_value := sqlstate;
  end;
  execute 'reset role';
  return v_value;
end;
$$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'ordering-261-' || right(u.id::text, 4) || '@example.com',
  case when u.id = fx.customer_u then jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a) else '{}'::jsonb end
from fx cross join lateral (values (fx.owner_u), (fx.manager_u), (fx.manager_a1_u), (fx.staff_u), (fx.viewer_u), (fx.owner_b_u), (fx.staff_a2_u), (fx.customer_u)) as u (id);
insert into public.tenants (id, slug, name)
select tenant_a, 'ordering-261-a', 'Ordering 261 A' from fx union all
select tenant_b, 'ordering-261-b', 'Ordering 261 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'ordering-261-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'ordering-261-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours, business_day_start_minutes)
select store_a1, tenant_a, account_a, 'o261-a1', 'sa-1', 'Synthetic store A1',
  jsonb_build_object('mon', '[["07:00", "22:00"]]'::jsonb, 'tue', '[["07:00", "22:00"]]'::jsonb, 'wed', '[["07:00", "22:00"]]'::jsonb,
    'thu', '[["07:00", "22:00"]]'::jsonb, 'fri', '[["07:00", "22:00"]]'::jsonb, 'sat', '[["07:00", "22:00"]]'::jsonb, 'sun', '[["07:00", "22:00"]]'::jsonb),
  240 from fx union all
select store_a2, tenant_a, account_a, 'o261-a2', 'sa-2', 'Synthetic store A2', '{"wed": [["07:00", "22:00"]]}'::jsonb, 0 from fx union all
select store_b1, tenant_b, account_b, 'o261-b1', 'sb-1', 'Synthetic store B1', '{"wed": [["07:00", "22:00"]]}'::jsonb, 0 from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select fx.tenant_a, m.user_id, m.role::public.tenant_role, m.store_ids
from fx cross join lateral (values
  (fx.owner_u, 'owner', null::uuid[]), (fx.manager_u, 'manager', null), (fx.manager_a1_u, 'manager', array[fx.store_a1]),
  (fx.staff_u, 'staff', array[fx.store_a1]), (fx.viewer_u, 'viewer', null), (fx.staff_a2_u, 'staff', array[fx.store_a2])
) as m (user_id, role, store_ids)
union all
select tenant_b, owner_b_u, 'owner', null from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-261-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-261-1', customer_u from fx;
insert into public.items (tenant_id, pos_account_id, external_id, name, item_type_external_id, list_price)
select fx.tenant_a, fx.account_a, v.ext, v.name, 'T', v.price
from fx cross join lateral (values ('CF', 'Cà phê', 29000), ('BF', 'Bánh mì sáng', 25000), ('LN', 'Cơm trưa', 45000)) as v (ext, name, price);
insert into public.online_menu_sections (id, tenant_id, brand_id, name, sort_order)
select 'aaaaaaaa-aaaa-4aaa-8aaa-000000026101'::uuid, tenant_a, brand_a, 'Đồ uống', 10 from fx union all
select 'aaaaaaaa-aaaa-4aaa-8aaa-000000026102'::uuid, tenant_a, brand_a, 'Bữa sáng', 20 from fx;
insert into public.online_menu_items (tenant_id, brand_id, pos_account_id, item_external_id, section_id, visible)
select fx.tenant_a, fx.brand_a, fx.account_a, v.ext, v.section, true
from fx cross join lateral (values ('CF', 'aaaaaaaa-aaaa-4aaa-8aaa-000000026101'::uuid), ('BF', 'aaaaaaaa-aaaa-4aaa-8aaa-000000026102'::uuid), ('LN', 'aaaaaaaa-aaaa-4aaa-8aaa-000000026101'::uuid)) as v (ext, section);
insert into public.ordering_store_settings (store_id, tenant_id, enabled, last_order_minutes)
select store_a1, tenant_a, true, 30 from fx union all
select store_a2, tenant_a, true, 30 from fx;
insert into app.ordering_presence (store_id, user_id, seen_at)
select store_a1, staff_u, noon - interval '10 seconds' from fx;
-- Presence is tested in its own rules below; the other rules run without it.
update public.ordering_store_settings set staff_presence_required = false;

-- 1. The accepting decision table: the all-true row, then one rule per reason -------------------------------------
select is((app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'accepting')::boolean, true, 'all conditions hold: accepting');
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'reason', null, 'all conditions hold: no reason');
update public.ordering_store_settings set enabled = false where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'reason', 'ordering_off', 'rule ordering_off: not enabled');
update public.ordering_store_settings set enabled = true where store_id = (select store_a1 from fx);
update public.stores set opening_hours = null where id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'reason', 'hours_unknown', 'rule hours_unknown');
update public.stores set opening_hours = '{}'::jsonb where id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'reason', 'hours_unknown', 'rule hours_unknown: hours without a pair');
update public.stores s set opening_hours = (select opening_hours from public.stores where id = (select store_a2 from fx)) || '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb where id = (select store_a1 from fx);
insert into public.ordering_closures (tenant_id, store_id, starts_on, ends_on, reason)
select tenant_a, store_a1, date '2026-11-25', date '2026-11-26', 'Sửa quán' from fx;
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'reason', 'closed_today', 'rule closed_today');
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'closure_reason', 'Sửa quán', 'closed_today carries the owner''s reason');
-- The business day starts at 04:00: 03:59 on the 25th belongs to the 24th, before the closure.
select is(app.ordering_state((select store_a1 from fx), 'takeaway', timestamptz '2026-11-25 03:59:59+07') ->> 'reason', 'closed_now', 'closure boundary: 03:59:59 belongs to the previous business date');
select is(app.ordering_state((select store_a1 from fx), 'takeaway', timestamptz '2026-11-27 03:59:59+07') ->> 'reason', 'closed_today', 'closure boundary: 03:59:59 on the 27th is still the 26th');
select is(app.ordering_state((select store_a1 from fx), 'takeaway', timestamptz '2026-11-27 10:00:00+07') ->> 'reason', null, 'closure boundary: the day after the closure accepts');
update public.ordering_store_settings set paused_until = (select noon from fx) + interval '30 minutes' where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'reason', 'closed_today', 'priority: a closure is named before a pause');
delete from public.ordering_closures where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'reason', 'paused', 'rule paused');
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx) + interval '29 minutes 59 seconds') ->> 'reason', 'paused', 'pause boundary: one second before paused_until');
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx) + interval '30 minutes') ->> 'reason', null, 'pause boundary: at paused_until ordering resumes');
select is(app.ordering_state((select store_a1 from fx), 'takeaway', timestamptz '2026-11-25 22:30:00+07') ->> 'reason', 'closed_now', 'priority: outside hours is named once the pause has ended');
update public.ordering_store_settings set paused_until = timestamptz '2026-11-25 23:00:00+07' where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', timestamptz '2026-11-25 22:30:00+07') ->> 'reason', 'paused', 'priority: a pause is named before closed_now');
update public.ordering_store_settings set paused_until = null where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', timestamptz '2026-11-25 06:59:59+07') ->> 'reason', 'closed_now', 'rule closed_now');
-- Last orders: closing 22:00 and 30 minutes.
update app.ordering_presence set seen_at = timestamptz '2026-11-25 21:29:00+07' where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', timestamptz '2026-11-25 21:29:59+07') ->> 'reason', null, 'last-order boundary: 21:29:59 accepted');
select is(app.ordering_state((select store_a1 from fx), 'takeaway', timestamptz '2026-11-25 21:30:00+07') ->> 'reason', 'last_orders_passed', 'rule last_orders_passed: at 21:30:00');
select is(
  (app.ordering_state((select store_a1 from fx), 'takeaway', timestamptz '2026-11-25 21:30:00+07') ->> 'last_order_at')::timestamptz,
  timestamptz '2026-11-25 21:30:00+07',
  'the state names the last-order time'
);
update public.ordering_store_settings set last_order_minutes = 0 where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', timestamptz '2026-11-25 21:59:59+07') ->> 'reason', null, 'last_order_minutes 0: accepting until the closing second');
update public.ordering_store_settings set last_order_minutes = 30 where store_id = (select store_a1 from fx);
-- Presence: 179 seconds fresh, 180 seconds stale.
update public.ordering_store_settings set staff_presence_required = true;
update app.ordering_presence set seen_at = (select noon from fx) - interval '179 seconds' where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'reason', null, 'presence boundary: a poll 179 s ago is fresh');
update app.ordering_presence set seen_at = (select noon from fx) - interval '180 seconds' where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'reason', 'no_staff_online', 'rule no_staff_online: a poll 180 s ago is stale');
update public.ordering_store_settings set staff_presence_required = false where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', (select noon from fx)) ->> 'reason', null, 'presence not required: accepting without a poll');
update public.ordering_store_settings set staff_presence_required = true where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a1 from fx), 'takeaway', timestamptz '2026-11-25 21:45:00+07') ->> 'reason', 'last_orders_passed', 'priority: last orders are named before missing staff');
update app.ordering_presence set seen_at = (select noon from fx) - interval '10 seconds' where store_id = (select store_a1 from fx);
select is(app.ordering_state((select store_a2 from fx), 'table', (select noon from fx)) ->> 'reason', 'no_staff_online', 'presence is per store');

-- 2. Settings ranges: each end and one past it ----------------------------------------------------------------------
create function pg_temp.setting_outcome(p_column text, p_value text)
returns text
language plpgsql
as $$
begin
  execute format('update public.ordering_store_settings set %I = %s where store_id = %L', p_column, p_value, (select store_a2 from fx));
  return 'ok';
exception when others then
  return sqlstate;
end;
$$;
select is(pg_temp.setting_outcome(v.col, v.val), v.expected, format('setting %s = %s', v.col, v.val))
from (values
  ('accept_timeout_minutes', '3', 'ok'), ('accept_timeout_minutes', '2', '23514'), ('accept_timeout_minutes', '30', 'ok'), ('accept_timeout_minutes', '31', '23514'),
  ('prep_minutes', '5', 'ok'), ('prep_minutes', '4', '23514'), ('prep_minutes', '120', 'ok'), ('prep_minutes', '121', '23514'),
  ('last_order_minutes', '0', 'ok'), ('last_order_minutes', '-1', '23514'), ('last_order_minutes', '120', 'ok'), ('last_order_minutes', '121', '23514'),
  ('pickup_slot_minutes', '5', 'ok'), ('pickup_slot_minutes', '7', '23514'), ('pickup_slot_minutes', '30', 'ok'),
  ('max_order_amount', '50000', 'ok'), ('max_order_amount', '49999', '23514'), ('max_order_amount', '20000000', 'ok'), ('max_order_amount', '20000001', '23514'), ('max_order_amount', '60000.5', '23514'),
  ('max_waiting_orders', '3', 'ok'), ('max_waiting_orders', '2', '23514'), ('max_waiting_orders', '100', 'ok'), ('max_waiting_orders', '101', '23514'),
  ('match_tolerance_amount', '0', 'ok'), ('match_tolerance_amount', '50000', 'ok'), ('match_tolerance_amount', '50001', '23514'),
  ('checkout_mode', '''direct''', 'ok'), ('checkout_mode', '''cash''', '23514'),
  ('payment_methods', 'array[''counter'', ''zalo_online'']', 'ok'), ('payment_methods', 'array[''card'']', '23514'), ('payment_methods', 'array[''counter'', ''counter'']', '23514'),
  ('paused_reason', 'repeat(''x'', 81)', '23514')
) as v (col, val, expected);
select is(
  pg_temp.as_user((select manager_u from fx), format('update public.ordering_store_settings set checkout_mode = ''zalo_checkout'' where store_id = %L', (select store_a1 from fx))),
  '42501',
  'the checkout mode is not writable from the web before phase 8'
);
select is(
  pg_temp.as_user((select manager_u from fx), format('update public.ordering_store_settings set paused_until = now() + interval ''1 day'' where store_id = %L', (select store_a1 from fx))),
  '42501',
  'a pause is not written directly, only through staff_set_ordering_pause'
);
select is(
  pg_temp.as_user((select manager_u from fx), format('update public.ordering_store_settings set prep_minutes = 20, max_waiting_orders = 10 where store_id = %L', (select store_a1 from fx))),
  'rows:1',
  'a manager writes the ranges of the settings'
);

-- 3. Closures: 62 days at most, never backwards ------------------------------------------------------------------
select lives_ok($$insert into public.ordering_closures (tenant_id, store_id, starts_on, ends_on, reason) values ('dddddddd-dddd-4ddd-8ddd-000000026101', 'ffffffff-ffff-4fff-8fff-000000026102', '2027-01-01', '2027-03-03', 'Nghỉ dài')$$, 'a closure of 62 days is kept');
select throws_ok($$insert into public.ordering_closures (tenant_id, store_id, starts_on, ends_on, reason) values ('dddddddd-dddd-4ddd-8ddd-000000026101', 'ffffffff-ffff-4fff-8fff-000000026102', '2027-01-01', '2027-03-04', 'Nghỉ dài')$$, '23514', null, 'a closure of 63 days is refused');
select throws_ok($$insert into public.ordering_closures (tenant_id, store_id, starts_on, ends_on, reason) values ('dddddddd-dddd-4ddd-8ddd-000000026101', 'ffffffff-ffff-4fff-8fff-000000026102', '2027-01-02', '2027-01-01', 'Ngược')$$, '23514', null, 'a closure ending before it starts is refused');
select throws_ok($$insert into public.ordering_closures (tenant_id, store_id, starts_on, ends_on, reason) values ('dddddddd-dddd-4ddd-8ddd-000000026101', 'ffffffff-ffff-4fff-8fff-000000026102', '2027-01-01', '2027-01-01', repeat('r', 81))$$, '23514', null, 'a closure reason of 81 characters is refused');
select is(
  pg_temp.as_user((select manager_a1_u from fx), $$insert into public.ordering_closures (tenant_id, store_id, starts_on, ends_on, reason) values ('dddddddd-dddd-4ddd-8ddd-000000026101', 'ffffffff-ffff-4fff-8fff-000000026102', '2027-05-01', '2027-05-01', 'Khác')$$),
  '42501',
  'a store-limited manager adds no closure at another store'
);
select is(
  pg_temp.as_user((select manager_a1_u from fx), $$insert into public.ordering_closures (tenant_id, store_id, starts_on, ends_on, reason) values ('dddddddd-dddd-4ddd-8ddd-000000026101', 'ffffffff-ffff-4fff-8fff-000000026101', '2027-05-01', '2027-05-01', 'Khác')$$),
  'rows:1',
  'a store-limited manager adds a closure at its own store'
);
select is(pg_temp.as_user((select staff_u from fx), 'select count(*) from public.ordering_closures'), '0', 'staff read no closure');
select is(pg_temp.as_user((select viewer_u from fx), 'select count(*) from public.ordering_closures'), '2', 'a viewer reads the closures');

-- 4. Sold out, hours and the greyed menu ---------------------------------------------------------------------------
update public.stores set opening_hours = opening_hours where id = (select store_a1 from fx);
select is(
  pg_temp.as_user((select staff_u from fx), format($$select public.staff_set_sold_out(%L, 'CF', true) ->> 'sold_out'$$, (select store_a1 from fx))),
  'true',
  'staff switch an item sold out'
);
select is(
  (select sold_out_until from public.online_menu_store_items where store_id = (select store_a1 from fx) and item_external_id = 'CF'),
  app.store_business_day_end((select store_a1 from fx), now()),
  'sold out by default until the end of the business day'
);
select is((select sold_out_by from public.online_menu_store_items where store_id = (select store_a1 from fx) and item_external_id = 'CF'), (select staff_u from fx), 'the sold-out switch records who set it');
select is(
  pg_temp.as_user((select staff_u from fx), format($$select public.staff_set_sold_out(%L, 'CF', false) ->> 'sold_out'$$, (select store_a1 from fx))),
  'false',
  'staff make the item available again'
);
select is(
  pg_temp.as_user((select staff_u from fx), format($$select public.staff_set_sold_out(%L, 'CF', true, now() + interval '7 days 1 second')$$, (select store_a1 from fx))),
  '22023',
  'sold out for more than 7 days is refused'
);
select is(
  pg_temp.as_user((select staff_u from fx), format($$select public.staff_set_sold_out(%L, 'CF', true, now() - interval '1 second')$$, (select store_a1 from fx))),
  '22023',
  'sold out until a past time is refused'
);
select is(
  pg_temp.as_user((select staff_u from fx), format($$select public.staff_set_sold_out(%L, 'NOPE', true)$$, (select store_a1 from fx))),
  '22023',
  'an item that is not on the store''s online menu is refused'
);
select is(
  pg_temp.as_user((select staff_u from fx), format($$select public.staff_set_sold_out(%L, 'CF', true)$$, (select store_a2 from fx))),
  '42501',
  'staff of another store cannot switch the item there'
);
select is(
  pg_temp.as_user((select viewer_u from fx), format($$select public.staff_set_sold_out(%L, 'CF', true)$$, (select store_a1 from fx))),
  '42501',
  'a viewer cannot switch an item sold out'
);
select is(
  pg_temp.as_user((select owner_b_u from fx), format($$select public.staff_set_sold_out(%L, 'CF', true)$$, (select store_a1 from fx))),
  '42501',
  'another tenant''s owner cannot switch an item sold out'
);
update public.online_menu_store_items set sold_out_until = (select noon from fx) + interval '1 hour' where store_id = (select store_a1 from fx) and item_external_id = 'CF';
select is(
  (select unavailable_reason from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), (select noon from fx) + interval '59 minutes 59 seconds') where item_external_id = 'CF'),
  'sold_out',
  'sold-out boundary: one second before the end it is sold out'
);
select is(
  (select unavailable_reason from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), (select noon from fx) + interval '1 hour') where item_external_id = 'CF'),
  null,
  'sold-out boundary: at the end it is available'
);
select is(
  (select listed from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), (select noon from fx)) where item_external_id = 'CF'),
  true,
  'a sold-out item stays listed (greyed)'
);
select is(
  (select unavailable_reason from app.online_menu_rows((select store_a2 from fx), (select brand_a from fx), (select noon from fx)) where item_external_id = 'CF'),
  null,
  'sold out at one store only'
);
update public.online_menu_sections set hours = '{"wed": [["06:00", "10:30"]]}'::jsonb where name = 'Bữa sáng';
select is(
  (select unavailable_reason from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), timestamptz '2026-11-25 10:29:59+07') where item_external_id = 'BF'),
  null,
  'section hours boundary: 10:29:59 inside'
);
select is(
  (select unavailable_reason from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), timestamptz '2026-11-25 10:30:00+07') where item_external_id = 'BF'),
  'outside_hours',
  'section hours boundary: 10:30:00 outside'
);
update public.online_menu_items set hours = '{"wed": [["11:00", "14:00"]]}'::jsonb where item_external_id = 'LN';
select is(
  (select unavailable_reason from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), (select noon from fx)) where item_external_id = 'LN'),
  'outside_hours',
  'item hours: outside its own hours'
);
select is(
  (select unavailable_reason from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), timestamptz '2026-11-25 11:00:00+07') where item_external_id = 'LN'),
  null,
  'item hours: at the opening second inside'
);
select is(
  (select unavailable_reason from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), timestamptz '2026-11-26 12:00:00+07') where item_external_id = 'LN'),
  'outside_hours',
  'item hours: a weekday without hours is outside'
);
update public.online_menu_items set hours = '{"wed": [["10:00", "11:00"]]}'::jsonb where item_external_id = 'CF';
select is(
  (select unavailable_reason from app.online_menu_rows((select store_a1 from fx), (select brand_a from fx), timestamptz '2026-11-25 10:30:00+07') where item_external_id = 'CF'),
  'sold_out',
  'priority: sold_out is named before outside_hours'
);
update public.online_menu_items set hours = null where item_external_id = 'CF';
create temp table menu_a1 as
select s ->> 'item' as item, (s ->> 'available')::boolean as available, s ->> 'unavailable_reason' as reason
from (select app.customer_menu('sa-1', null, (select noon from fx)) as m
      from (select set_config('request.jwt.claims', jsonb_build_object('sub', (select customer_u from fx), 'role', 'authenticated',
        'app_metadata', jsonb_build_object('kind', 'customer', 'tenant_id', (select tenant_a from fx)))::text, true)) c) x,
  jsonb_array_elements(m -> 'sections') sec, jsonb_array_elements(sec -> 'cards') c, jsonb_array_elements(c -> 'sizes') s;
select is((select reason from menu_a1 where item = 'CF'), 'sold_out', 'the customer menu greys a sold-out item with its reason');
select is((select reason from menu_a1 where item = 'LN'), 'outside_hours', 'the customer menu greys an item outside its hours');
select is((select available from menu_a1 where item = 'BF'), true, 'the customer menu shows an item inside its hours as available');

-- 5. Photo paths ---------------------------------------------------------------------------------------------------
select lives_ok(
  format($$update public.online_menu_items set photo_path = %L where item_external_id = 'CF'$$,
    (select tenant_a from fx)::text || '/' || (select brand_a from fx)::text || '/aaaaaaaa-aaaa-4aaa-8aaa-000000000001.webp'),
  'a photo path under the row''s tenant and brand is kept'
);
select throws_ok(
  format($$update public.online_menu_items set photo_path = %L where item_external_id = 'CF'$$,
    (select tenant_b from fx)::text || '/' || (select brand_b from fx)::text || '/aaaaaaaa-aaaa-4aaa-8aaa-000000000001.webp'),
  '23514', null, 'a photo path under another tenant is refused'
);
select throws_ok(
  format($$update public.online_menu_items set photo_path = %L where item_external_id = 'CF'$$,
    (select tenant_a from fx)::text || '/' || (select brand_a from fx)::text || '/../x.webp'),
  '23514', null, 'a photo path that is not a UUID file name is refused'
);
select throws_ok(
  format($$update public.online_menu_items set photo_path = %L where item_external_id = 'CF'$$,
    (select tenant_a from fx)::text || '/' || (select brand_a from fx)::text || '/aaaaaaaa-aaaa-4aaa-8aaa-000000000001.svg'),
  '23514', null, 'a photo path with another extension is refused'
);

-- 6. The menu-photos bucket and its policies -----------------------------------------------------------------------
select is(
  (select b.public::text || ':' || b.file_size_limit || ':' || array_to_string(b.allowed_mime_types, ',') from storage.buckets b where b.id = 'menu-photos'),
  'true:307200:image/webp,image/jpeg,image/png',
  'menu-photos is public-read, 300 kB a file, images only'
);
create function pg_temp.photo_name(p_tenant uuid, p_brand uuid, p_suffix text)
returns text language sql immutable as $$ select p_tenant::text || '/' || p_brand::text || '/bbbbbbbb-bbbb-4bbb-8bbb-000000000001' || p_suffix $$;
create function pg_temp.upload(p_user uuid, p_name text)
returns text language sql as $$
  select pg_temp.as_user(p_user, format('insert into storage.objects (bucket_id, name, owner_id, metadata) values (%L, %L, %L, %L)', 'menu-photos', p_name, p_user, '{"size": 2048, "mimetype": "image/webp"}'));
$$;
select is(pg_temp.upload((select owner_u from fx), pg_temp.photo_name((select tenant_a from fx), (select brand_a from fx), '.webp')), 'rows:1', 'an owner uploads a photo to the brand''s prefix');
select is(pg_temp.upload((select manager_u from fx), pg_temp.photo_name((select tenant_a from fx), (select brand_a from fx), '-thumb.webp')), 'rows:1', 'a manager with every store uploads a thumbnail');
select is(pg_temp.upload((select manager_a1_u from fx), pg_temp.photo_name((select tenant_a from fx), (select brand_a from fx), '-thumb.jpg')), '42501', 'a store-limited manager uploads no photo');
select is(pg_temp.upload((select staff_u from fx), pg_temp.photo_name((select tenant_a from fx), (select brand_a from fx), '.jpg')), '42501', 'staff upload no photo');
select is(pg_temp.upload((select viewer_u from fx), pg_temp.photo_name((select tenant_a from fx), (select brand_a from fx), '.png')), '42501', 'a viewer uploads no photo');
select is(pg_temp.upload((select owner_b_u from fx), pg_temp.photo_name((select tenant_a from fx), (select brand_a from fx), '.png')), '42501', 'another tenant''s owner cannot write into this tenant''s prefix');
select is(pg_temp.upload((select owner_u from fx), pg_temp.photo_name((select tenant_a from fx), (select brand_b from fx), '.webp')), '42501', 'a brand of another tenant under this tenant is refused');
select is(pg_temp.upload((select owner_u from fx), (select tenant_a from fx)::text || '/notes.txt'), '42501', 'a path of another shape is refused');
select is(pg_temp.upload((select customer_u from fx), pg_temp.photo_name((select tenant_a from fx), (select brand_a from fx), '.jpg')), '42501', 'a customer uploads no photo');
select is(
  (select array_agg(p.policyname::text || ':' || p.cmd || ':' || array_to_string(p.roles, ',') order by p.policyname)
   from pg_policies p where p.schemaname = 'storage' and p.tablename = 'objects' and p.policyname like 'menu_photos_%' and coalesce(p.qual, p.with_check) like '%menu_photo_writable%'),
  array['menu_photos_delete_writers:DELETE:authenticated', 'menu_photos_insert_writers:INSERT:authenticated', 'menu_photos_select_writers:SELECT:authenticated', 'menu_photos_update_writers:UPDATE:authenticated'],
  'menu-photos carries read, upload, replace and remove policies for its writers only (removal itself goes through the Storage API)'
);
select is(
  pg_temp.as_user((select manager_a1_u from fx), format('select count(*) from storage.objects where bucket_id = %L', 'menu-photos')),
  '0',
  'a store-limited manager lists no menu photo'
);

-- 7. Staff availability and pause ------------------------------------------------------------------------------------
select is(
  pg_temp.as_user((select staff_u from fx), format($$select jsonb_array_length(public.staff_menu_availability(%L) -> 'items')$$, (select store_a1 from fx))),
  '3',
  'staff read the store''s online items for the toggles'
);
select is(pg_temp.as_user((select staff_u from fx), format($$select public.staff_menu_availability(%L)::text$$, (select store_a2 from fx))), '42501', 'staff of another store read nothing');
select is(pg_temp.as_user((select viewer_u from fx), format($$select public.staff_menu_availability(%L)::text$$, (select store_a1 from fx))), '42501', 'a viewer is not staff');
select is(pg_temp.as_user((select customer_u from fx), format($$select public.staff_menu_availability(%L)::text$$, (select store_a1 from fx)), (select tenant_a from fx)), '42501', 'a customer session is not staff');
select is(pg_temp.as_user((select staff_u from fx), 'select public.staff_menu_availability(''ffffffff-ffff-4fff-8fff-000000026199'')::text'), '42501', 'an unknown store answers as a store out of scope');
select ok(
  pg_temp.as_user((select staff_u from fx), format($$select public.staff_set_ordering_pause(%L, 60, 'Đông khách') ->> 'paused_until'$$, (select store_a1 from fx))) <> '42501',
  'staff pause ordering for 60 minutes'
);
select is((select paused_by from public.ordering_store_settings where store_id = (select store_a1 from fx)), (select staff_u from fx), 'the pause records who paused');
select is(
  pg_temp.as_user((select staff_u from fx), format($$select public.staff_set_ordering_pause(%L, 61, null)::text$$, (select store_a1 from fx))),
  '42501',
  'staff cannot pause for 61 minutes'
);
select ok(
  pg_temp.as_user((select manager_a1_u from fx), format($$select public.staff_set_ordering_pause(%L, 1440, null) ->> 'paused_until'$$, (select store_a1 from fx))) ~ '^2',
  'a manager pauses for 1,440 minutes'
);
select is(
  pg_temp.as_user((select manager_u from fx), format($$select public.staff_set_ordering_pause(%L, 1441, null)::text$$, (select store_a1 from fx))),
  '22023',
  'nobody pauses for 1,441 minutes'
);
select is(
  pg_temp.as_user((select manager_u from fx), format($$select public.staff_set_ordering_pause(%L, -1, null)::text$$, (select store_a1 from fx))),
  '22023',
  'a negative pause is refused'
);
select is(
  pg_temp.as_user((select staff_u from fx), format($$select public.staff_set_ordering_pause(%L, 5, %L)::text$$, (select store_a1 from fx), 'hai' || chr(10) || 'dòng')),
  '22023',
  'a pause reason with a line break is refused'
);
select is(
  pg_temp.as_user((select staff_u from fx), format($$select coalesce(public.staff_set_ordering_pause(%L, 0, null) ->> 'paused_until', 'resumed')$$, (select store_a1 from fx))),
  'resumed',
  'a pause of 0 minutes resumes ordering'
);
select is(
  (select coalesce(paused_until::text, 'null') || '/' || coalesce(paused_by::text, 'null') from public.ordering_store_settings where store_id = (select store_a1 from fx)),
  'null/null',
  'resuming clears the pause'
);
select is(
  pg_temp.as_user((select owner_b_u from fx), format($$select public.staff_set_ordering_pause(%L, 5, null)::text$$, (select store_a1 from fx))),
  '42501',
  'another tenant''s owner cannot pause the store'
);
select is(
  pg_temp.as_user((select owner_b_u from fx), format($$select public.staff_set_ordering_pause(%L, 5, null)::text$$, (select store_b1 from fx))),
  '22023',
  'a store without ordering settings cannot be paused'
);

-- 8. The closures move the menu version --------------------------------------------------------------------------
create temp table v0 as select app.online_menu_version((select brand_a from fx)) as v;
insert into public.ordering_closures (tenant_id, store_id, starts_on, ends_on, reason) select tenant_a, store_a1, date '2027-02-01', date '2027-02-01', 'Tết' from fx;
select ok(app.online_menu_version((select brand_a from fx)) > (select v from v0), 'a closure moves the menu version');

select * from finish();
rollback;
