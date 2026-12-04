-- A delivery's personal data (ADR-078, migrations delivery_orders and delivery_privacy): the address, note, receiver
-- and phone kept apart, read by the store's staff while the order is open and 24 hours after it ended, masked then,
-- blanked 30 days after it ended (or 30 days after it was placed when it never ended) and when the customer's login is
-- deleted; never in the order row, the board, the log, the inbox, the sale, a message or another caller's answer.
-- Techniques: boundary values of the staff window (ended + 24 h less a second, ended + 24 h) and of the purge (30 days
-- less a second, 30 days; an open order placed 30 days ago; the run's limit 1); state transitions of the contact
-- (visible -> masked -> blanked; visible -> blanked by a deletion); a decision table of readers (staff of the store,
-- staff of another store, a viewer, another tenant's owner, the customer, another customer, anon, authenticated and
-- the service role on the table); error guessing of leaks (the phone's digits or the address in every other place an
-- order reaches); the customer's own copy of their data.
begin;
select plan(43);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000032601'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000032602'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000032601'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000032602'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000032601'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000032602'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000032609'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032601'::uuid as brand_a,
  '99999999-9999-4999-8999-000000032601'::uuid as app_a,
  'eeeeeeee-eeee-4eee-8eee-000000032601'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000032602'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000032603'::uuid as staff_a2_u,
  'eeeeeeee-eeee-4eee-8eee-000000032604'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000032605'::uuid as owner_b_u;
grant select on fx to authenticated, anon;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032651'), ('item', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032601'), ('s30', 'bbbbbbbb-bbbb-4bbb-8bbb-000000032611'),
  ('zone', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032661');
grant select on ids to authenticated, anon;
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

create temp table custs as
select n, ('eeeeeeee-eeee-4eee-8eee-0000000327' || lpad(n::text, 2, '0'))::uuid as u from generate_series(1, 12) n;
grant select on custs to authenticated, anon;
create function pg_temp.c(p_n integer) returns uuid language sql stable as $$ select u from custs where n = p_n $$;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'delivery-326-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from (
  select owner_u as id, null::uuid as tenant from fx union all select staff_u, null from fx union all select staff_a2_u, null from fx union all
  select viewer_u, null from fx union all select owner_b_u, null from fx union all
  select c.u, fx.tenant_a from custs c, fx
) u;
insert into public.tenants (id, slug, name)
select tenant_a, 'delivery-326-a', 'Delivery 326 A' from fx union all
select tenant_b, 'delivery-326-b', 'Delivery 326 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'delivery-326-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'delivery-326-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, opening_hours)
select s.id, s.tenant, s.account, s.ext, s.code, s.name,
  '{"mon": [["07:00", "22:00"]], "tue": [["07:00", "22:00"]], "wed": [["07:00", "22:00"]], "thu": [["07:00", "22:00"]], "fri": [["07:00", "22:00"]], "sat": [["07:00", "22:00"]], "sun": [["07:00", "22:00"]]}'::jsonb
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 't326-a1', 'dp-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 't326-a2', 'dp-2', 'Synthetic store A2'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 't326-b1', 'dp-9', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, staff_u, 'staff'::public.tenant_role, array[store_a1] from fx union all
select tenant_a, staff_a2_u, 'staff'::public.tenant_role, array[store_a2] from fx union all
select tenant_a, viewer_u, 'viewer'::public.tenant_role, null::uuid[] from fx union all
select tenant_b, owner_b_u, 'owner'::public.tenant_role, null::uuid[] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-326-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select fx.tenant_a, fx.app_a, 'syn-zalo-326-' || c.n, c.u from fx, custs c;
insert into public.store_ordering_settings (store_id, tenant_id, till_mode, ordering_enabled, order_types, payment_methods, staff_presence_required, max_waiting_orders)
select store_a1, tenant_a, 'native', true, array['delivery'], array['counter'], false, 100 from fx;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order) select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, counts_for_stamps, order_types)
select pg_temp.id('item'), tenant_a, brand_a, pg_temp.id('cat'), 'Cà phê sữa', true, array['delivery'] from fx;
insert into public.menu_item_sizes (id, tenant_id, brand_id, item_id, label, price, sort_order, is_default)
select pg_temp.id('s30'), tenant_a, brand_a, pg_temp.id('item'), null, 30000, 10, true from fx;
insert into public.delivery_zones (id, tenant_id, store_id, name, area_names, fee, free_from, min_order, eta_minutes)
select pg_temp.id('zone'), tenant_a, store_a1, 'Cả khu', array['Khu dân cư'], 0, null, 0, 20 from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
select tenant_a, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-326', 'Chính sách bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07' from fx;
insert into public.staff_shifts (tenant_id, store_id, user_id, business_date, clock_in_at, opening_cash)
select tenant_a, store_a1, staff_u, date '2026-12-01', timestamptz '2026-12-01 07:00+07', 0 from fx;

create function pg_temp.at(p_text text) returns timestamptz language sql immutable as $$ select (p_text || '+07')::timestamptz $$;
create function pg_temp.claims(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce((select jsonb_build_object('kind', 'customer', 'tenant_id', l.tenant_id) from app.customer_logins l where l.user_id = p_user), '{}'::jsonb))::text, true);
$$;
create function pg_temp.call(p_user uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform pg_temp.claims(p_user);
  begin
    execute p_sql into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
-- a free delivery of one item for customer n, placed at p_at, with a distinctive phone and address
create function pg_temp.place(p_n integer, p_at text default '2026-12-01 10:00') returns uuid language sql as $$
  select (pg_temp.call(pg_temp.c(p_n), format('select app.customer_place_order(%L::jsonb, %L::timestamptz)',
    jsonb_build_object('request_id', gen_random_uuid(), 'store', 'dp-1', 'type', 'delivery', 'payment', 'counter',
      'lines', jsonb_build_array(jsonb_build_object('size', pg_temp.id('s30'), 'qty', 1)), 'expected_total', 30000,
      'delivery', jsonb_build_object('zone', pg_temp.id('zone'), 'address', 'Tòa Synthetic 77, căn 4401', 'receiver_name', 'Khách Riêng Tư',
        'receiver_phone', '0987654321', 'note', 'Gọi trước khi lên', 'policy_version', 'pn-326')),
    pg_temp.at(p_at))) -> 'order' ->> 'id')::uuid;
$$;
create function pg_temp.v(p_order uuid) returns integer language sql stable as $$ select version from public.orders where id = p_order $$;
create function pg_temp.staff(p_sql text) returns jsonb language sql as $$ select pg_temp.call((select staff_u from fx), p_sql) $$;
-- an order delivered at 10:55 on 2026-12-01
create function pg_temp.delivered(p_n integer) returns uuid language plpgsql as $$
declare
  v uuid := pg_temp.place(p_n);
begin
  perform pg_temp.staff(format('select app.counter_order_act(%L, ''start'', %s, null, %L::timestamptz)', v, pg_temp.v(v), pg_temp.at('2026-12-01 10:05')));
  perform pg_temp.staff(format('select app.counter_order_act(%L, ''done'', %s, null, %L::timestamptz)', v, pg_temp.v(v), pg_temp.at('2026-12-01 10:15')));
  perform pg_temp.staff(format('select app.counter_delivery_act(%L, ''out_for_delivery'', %s, null, null, %L::timestamptz)', v, pg_temp.v(v), pg_temp.at('2026-12-01 10:20')));
  perform pg_temp.staff(format('select app.counter_record_payment(%L, ''cash'', 30000, %s, %L::timestamptz)', v, pg_temp.v(v), pg_temp.at('2026-12-01 10:50')));
  perform pg_temp.staff(format('select app.counter_delivery_act(%L, ''delivered'', %s, null, null, %L::timestamptz)', v, pg_temp.v(v), pg_temp.at('2026-12-01 10:55')));
  return v;
end;
$$;
create function pg_temp.contact(p_user uuid, p_order uuid, p_at text) returns jsonb language sql as $$
  select coalesce(r -> 'delivery_contact', r) from (select pg_temp.call(p_user, format('select app.counter_order(%L, %L::timestamptz)', p_order, pg_temp.at(p_at))) as r) x;
$$;
create function pg_temp.mine(p_n integer, p_order uuid, p_at text) returns jsonb language sql as $$
  select coalesce(r -> 'order' -> 'delivery_contact', r) from (select pg_temp.call(pg_temp.c(p_n), format('select app.customer_order(%L, %L::timestamptz)', p_order, pg_temp.at(p_at))) as r) x;
$$;
create function pg_temp.as_role(p_role text, p_sql text) returns text language plpgsql as $$
declare
  v text;
begin
  execute format('set local role %I', p_role);
  begin
    execute p_sql into v;
    v := 'ok:' || coalesce(v, 'null');
  exception when others then
    v := sqlstate;
  end;
  reset role;
  return v;
end;
$$;

-- 1. The staff window ------------------------------------------------------------------------------------------------

create temp table open1 as select pg_temp.place(1) as id;
select is(pg_temp.contact((select staff_u from fx), (select id from open1), '2026-12-01 10:01') - 'visible_until',
  ('{"state": "visible", "address": "Tòa Synthetic 77, căn 4401", "note": "Gọi trước khi lên", "receiver_name": "Khách Riêng Tư", "receiver_phone": "+84' || '987654321"}')::jsonb,
  'staff of the store read the address, note, receiver and phone of an open delivery');
select is(pg_temp.contact((select staff_u from fx), (select id from open1), '2026-12-01 10:01') -> 'visible_until', 'null'::jsonb, 'with no end while it is open');
select is(pg_temp.contact((select owner_u from fx), (select id from open1), '2026-12-01 10:01') ->> 'state', 'visible', 'the owner too');
create temp table d1 as select pg_temp.delivered(2) as id;
select is(pg_temp.contact((select staff_u from fx), (select id from d1), '2026-12-02 10:54:59') ->> 'state', 'visible', 'delivered at 10:55: still visible 24 hours less a second later');
select is(pg_temp.contact((select staff_u from fx), (select id from d1), '2026-12-02 10:54:59') ->> 'visible_until', to_jsonb(pg_temp.at('2026-12-02 10:55')) #>> '{}',
  'with the instant it stops');
select is(pg_temp.contact((select staff_u from fx), (select id from d1), '2026-12-02 10:55'),
  '{"state": "masked", "receiver_name_hint": "K…", "receiver_phone_hint": "…321"}'::jsonb, 'at 24 hours it is masked: the receiver''s initial and the phone''s last three digits');
select is(pg_temp.mine(2, (select id from d1), '2026-12-05 10:00') ->> 'address', 'Tòa Synthetic 77, căn 4401', 'the customer still reads their own address after the staff window');
create temp table c1 as select pg_temp.place(3) as id;
select pg_temp.staff(format('select app.counter_order_act(%L, ''cancel'', %s, ''outside_delivery_area'', %L::timestamptz)', id, pg_temp.v(id), pg_temp.at('2026-12-01 10:10'))) from c1;
select is(pg_temp.contact((select staff_u from fx), (select id from c1), '2026-12-02 10:10') ->> 'state', 'masked', 'a cancelled delivery is masked 24 hours after the cancellation');

-- 2. Who reads it ----------------------------------------------------------------------------------------------------

select is(pg_temp.contact((select staff_a2_u from fx), (select id from open1), '2026-12-01 10:01') ->> 'error', '42501', 'staff of another store: 42501');
select is(pg_temp.contact((select viewer_u from fx), (select id from open1), '2026-12-01 10:01') ->> 'error', '42501', 'a viewer: 42501');
select is(pg_temp.contact((select owner_b_u from fx), (select id from open1), '2026-12-01 10:01') ->> 'error', '42501', 'another tenant''s owner: 42501');
select is(pg_temp.mine(4, (select id from open1), '2026-12-01 10:01') ->> 'refusal', 'unknown_order', 'another customer: unknown_order, as for an unknown id');
select is(pg_temp.mine(1, (select id from open1), '2026-12-01 10:01') ->> 'receiver_phone', '+84' || '987654321', 'the customer reads their own');
select is(pg_temp.as_role('authenticated', 'select count(*)::text from app.order_deliveries'), '42501', 'authenticated cannot read the table');
select is(pg_temp.as_role('anon', 'select count(*)::text from app.order_deliveries'), '42501', 'anon cannot');
select is(pg_temp.as_role('service_role', 'select count(*)::text from app.order_deliveries'), '42501', 'nor can the service role: only functions read it');

-- 3. Nowhere else ----------------------------------------------------------------------------------------------------

-- UUIDs are removed first: a random id (an inbox row's, its order's, its dedupe key's) holds the digits 0987 about
-- once in a hundred runs, which is no leak
create function pg_temp.leaks(p_text text) returns boolean language sql immutable as $$
  select regexp_replace(p_text, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '', 'gi')
    ~ '(987654321|0987|Synthetic 77|Riêng Tư|căn 4401|Gọi trước)';
$$;
select is((select bool_or(pg_temp.leaks(to_jsonb(o)::text)) from public.orders o where o.tenant_id = (select tenant_a from fx)), false,
  'no order row holds the phone, the address, the receiver or the note');
select is((select coalesce(bool_or(pg_temp.leaks(to_jsonb(e)::text)), false) from public.order_events e where e.tenant_id = (select tenant_a from fx)), false, 'nor does the order log');
select is((select coalesce(bool_or(pg_temp.leaks(to_jsonb(i)::text)), false) from app.customer_inbox i where i.tenant_id = (select tenant_a from fx)), false, 'nor the customer''s inbox');
select is((select count(*)::integer from app.customer_inbox i where i.tenant_id = (select tenant_a from fx) and i.kind like 'order\_%'), 4,
  'the inbox did write its items (out, receipt, delivered; the cancellation)');
select is((select coalesce(bool_or(pg_temp.leaks(to_jsonb(i)::text)), false) from public.invoices i where i.tenant_id = (select tenant_a from fx)), false, 'nor the sale');
select is((select coalesce(bool_or(pg_temp.leaks(to_jsonb(l)::text)), false) from public.invoice_lines l where l.tenant_id = (select tenant_a from fx)), false, 'nor its lines');
select is((select coalesce(bool_or(pg_temp.leaks(to_jsonb(m)::text)), false) from public.outbound_messages m where m.tenant_id = (select tenant_a from fx)), false, 'nor any message');
select is(pg_temp.leaks(pg_temp.staff(format('select app.counter_board(%L, 0, %L::timestamptz)', (select store_a1 from fx), pg_temp.at('2026-12-01 10:30')))::text), false,
  'nor the counter''s board');
select is(pg_temp.leaks(pg_temp.call(pg_temp.c(2), format('select app.customer_orders(null, %L::timestamptz)', pg_temp.at('2026-12-01 11:00')))::text), false,
  'nor the customer''s history list');
select is((select coalesce(bool_or(pg_temp.leaks(app.einvoice_lines_json(o, o.total)::text)), false) from public.orders o where o.tenant_id = (select tenant_a from fx)), false,
  'nor an e-invoice''s lines');
select ok(pg_temp.leaks(pg_temp.call(pg_temp.c(2), format('select app.customer_export_data(%L::timestamptz)', pg_temp.at('2026-12-01 11:00')))::text),
  'the customer''s own copy of their data holds their own delivery details');

-- 4. Blanked after 30 days -------------------------------------------------------------------------------------------

select is(app.purge_delivery_contacts(pg_temp.at('2026-12-31 09:59:59')), 0, 'nothing is due 30 days less a second after the first placement (10:00)');
select is(app.purge_delivery_contacts(pg_temp.at('2026-12-31 10:10'), 1), 1, 'a run with a limit of 1 blanks one: the order still open 30 days after it was placed, oldest first');
select is(app.purge_delivery_contacts(pg_temp.at('2026-12-31 10:10')), 1, 'the next blanks the delivery cancelled at 10:10, 30 days on');
select is(app.purge_delivery_contacts(pg_temp.at('2026-12-31 10:54:59')), 0, 'delivered at 10:55: kept 30 days less a second later');
select is(app.purge_delivery_contacts(pg_temp.at('2026-12-31 10:55')), 1, 'and blanked at 30 days');
select is(app.purge_delivery_contacts(pg_temp.at('2026-12-31 10:55')), 0, 'running again blanks nothing more');
select is(
  (select count(*)::integer from app.order_deliveries d where d.tenant_id = (select tenant_a from fx) and d.blanked_at is not null
     and d.address is null and d.note is null and d.receiver_name is null and d.receiver_phone is null),
  3, 'the three are blanked: address, note, receiver and phone gone, with the time');
select is(pg_temp.contact((select staff_u from fx), (select id from open1), '2026-12-31 11:00'), '{"state": "blanked"}'::jsonb, 'the counter reads blanked');
select is(pg_temp.mine(2, (select id from d1), '2026-12-31 11:00'), '{"state": "blanked"}'::jsonb, 'and so does the customer');
select is((select o.total::bigint || ' ' || o.delivery_zone_name || ' ' || o.status from public.orders o where o.id = (select id from d1)), '30000 Cả khu completed',
  'the order stays as a sale: its total, zone and state');
select is(pg_temp.call((select owner_u from fx), 'select to_jsonb(app.purge_delivery_contacts(now(), 0))') ->> 'error', '22023', 'a run needs a limit of 1 to 100,000');
select ok(not has_function_privilege('authenticated', 'app.purge_delivery_contacts(timestamptz, integer)', 'execute')
  and not has_function_privilege('service_role', 'app.purge_delivery_contacts(timestamptz, integer)', 'execute'), 'no API role runs the purge');
select is((select count(*)::integer from cron.job j where j.jobname = 'delivery-contacts-purge' and j.schedule = '41 * * * *'), 1, 'the purge runs every hour from the migration on');

-- 5. Blanked when the customer's login goes ------------------------------------------------------------------------

create temp table d2 as select pg_temp.delivered(5) as id;
select is(pg_temp.call(pg_temp.c(5), format('select app.customer_delete_account(true, %L::timestamptz)', pg_temp.at('2026-12-02 09:00'))) ->> 'deleted', 'true',
  'a customer who never joined deletes their account (C19)');
select is((select (d.blanked_at is not null)::text || ' ' || coalesce(d.address, 'null') from app.order_deliveries d where d.order_id = (select id from d2)), 'true null',
  'the delivery details of their orders are blanked at once');
select is((select (o.customer_login_id is null)::text || ' ' || o.status from public.orders o where o.id = (select id from d2)), 'true completed',
  'the order stays as an anonymous sale');

select * from finish();
rollback;
