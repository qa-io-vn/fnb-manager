-- S13 "Ưu đãi": who may list, draft, switch, approve and make codes of a brand's native offers (migration
-- manager_offers, ADR-075; GA-134, GA-135; the design's F35 tests).
-- Techniques: a decision table of the caller (an owner with every store, a manager with every store, an owner and a
-- manager of one store, staff, a viewer, another tenant's owner, a customer session, anon, the service role) by the
-- action (list, draft, switch, approve, make a code), each cell run through the public RPC as PostgREST runs it and
-- rolled back; object-level authorisation (IDOR: another tenant's offer and store, an unknown id, a loyalty reward);
-- equivalence partitioning of malformed bodies; state transitions of the write limit (the call that reaches the limit
-- is served, the next refused with retry_at, the caller's and the tenant's limits, open again after the lock); security:
-- no API role on the internal functions, the RPCs for authenticated only, every security definer function pinning an
-- empty search_path, the approval rule unchanged (only an owner approves; a manager's approval is refused by the
-- catalogue's own guard too).
begin;
select plan(74);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000031401'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000031402'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000031401'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000031402'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000031401'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000031402'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000031403'::uuid as store_x,
  'ffffffff-ffff-4fff-8fff-000000031409'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031401'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031402'::uuid as brand_b,
  '99999999-9999-4999-8999-000000031401'::uuid as app_a,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000031490'::uuid as programme_a,
  'eeeeeeee-eeee-4eee-8eee-000000031401'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000031402'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000031403'::uuid as owner_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000031404'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000031405'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000031406'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000031407'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000031408'::uuid as customer_u;
grant select on fx to authenticated, anon, service_role;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031451'), ('cake', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031401'),
  ('live', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031411'), ('paused', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031412'),
  ('draft', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031413'), ('loyalty', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031414'),
  ('offer_b', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031415'), ('unknown', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031499');
grant select on ids to authenticated, anon, service_role;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'offers-314-' || right(u.id::text, 4) || '@example.com',
  case when u.tenant is null then '{}'::jsonb else jsonb_build_object('kind', 'customer', 'tenant_id', u.tenant) end
from fx cross join lateral (values
  (fx.owner_u, null::uuid), (fx.manager_u, null), (fx.owner_a1_u, null), (fx.manager_a1_u, null), (fx.staff_u, null), (fx.viewer_u, null),
  (fx.owner_b_u, null), (fx.customer_u, fx.tenant_a)
) as u (id, tenant);
insert into public.tenants (id, slug, name)
select tenant_a, 'offers-314-a', 'Offers 314 A' from fx union all
select tenant_b, 'offers-314-b', 'Offers 314 B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'offers-314-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'offers-314-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select s.id, s.tenant, s.account, s.ext, s.code, s.name
from fx cross join lateral (values
  (fx.store_a1, fx.tenant_a, fx.account_a, 'o314-a1', 'of14-1', 'Synthetic store A1'),
  (fx.store_a2, fx.tenant_a, fx.account_a, 'o314-a2', 'of14-2', 'Synthetic store A2'),
  (fx.store_x, fx.tenant_a, fx.account_a, 'o314-x', 'of14-3', 'Synthetic store of no brand'),
  (fx.store_b1, fx.tenant_b, fx.account_b, 'o314-b1', 'of14-9', 'Synthetic store B1')
) as s (id, tenant, account, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select fx.tenant_a, m.user_id, m.role::public.tenant_role, m.store_ids
from fx cross join lateral (values
  (fx.owner_u, 'owner', null::uuid[]), (fx.manager_u, 'manager', null::uuid[]), (fx.owner_a1_u, 'owner', array[fx.store_a1]),
  (fx.manager_a1_u, 'manager', array[fx.store_a1]), (fx.staff_u, 'staff', array[fx.store_a1]), (fx.viewer_u, 'viewer', null::uuid[])
) as m (user_id, role, store_ids)
union all
select tenant_b, owner_b_u, 'owner', null from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-314-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-314-1', customer_u from fx;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
select pg_temp_id.id, tenant_a, brand_a, 'Bánh', 10 from fx, (select id from ids where name = 'cat') pg_temp_id;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name)
select (select id from ids where name = 'cake'), tenant_a, brand_a, (select id from ids where name = 'cat'), 'Bánh' from fx;
insert into public.loyalty_programmes (id, tenant_id, name, starts_on, notification_decision, status)
select programme_a, tenant_a, 'Synthetic programme A', date '2026-01-01', 'below_threshold'::public.loyalty_notification_decision,
  'active'::public.loyalty_programme_status from fx;

-- The offers (approved by the database owner: no session), and a loyalty reward still a draft.
do $$ begin perform set_config('request.jwt.claims', '', true); end $$;
insert into public.coupons (id, tenant_id, brand_id, programme_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, cost_stamps, status)
select c.id, c.tenant, c.brand, c.programme, c.key, c.name, 'amount_off', 5000, 20000, c.stamps, c.status::public.coupon_status
from fx cross join lateral (values
  ((select id from ids where name = 'live'), fx.tenant_a, fx.brand_a, null::uuid, 'live', 'Giảm 5.000đ', 0, 'active'),
  ((select id from ids where name = 'paused'), fx.tenant_a, fx.brand_a, null, 'paused', 'Đang tắt', 0, 'approved'),
  ((select id from ids where name = 'draft'), fx.tenant_a, fx.brand_a, null, 'draft', 'Bản nháp', 0, 'draft'),
  ((select id from ids where name = 'loyalty'), fx.tenant_a, null, fx.programme_a, 'loyalty', 'Quà tích điểm', 1, 'draft'),
  ((select id from ids where name = 'offer_b'), fx.tenant_b, fx.brand_b, null, 'offer-b', 'Ưu đãi B', 0, 'active')
) as c (id, tenant, brand, programme, key, name, stamps, status);

-- The callers and the cell runner (from pgtap:120): the claims and the role of the caller, the statement, its first
-- column as ok:<value> or error:<SQLSTATE>; always rolled back, so a write by one caller never feeds the next.
create temp table callers (name text primary key, role text not null, claims jsonb);
insert into callers (name, role, claims)
select 'anon', 'anon', '{"role": "anon"}'::jsonb union all
select 'service', 'service_role', '{"role": "service_role"}'::jsonb union all
select c.name, 'authenticated', jsonb_build_object('sub', c.id, 'role', 'authenticated')
from fx cross join lateral (values
  ('owner', fx.owner_u), ('manager', fx.manager_u), ('owner_a1', fx.owner_a1_u), ('manager_a1', fx.manager_a1_u),
  ('staff', fx.staff_u), ('viewer', fx.viewer_u), ('owner_b', fx.owner_b_u)
) as c (name, id)
union all
select 'customer', 'authenticated', jsonb_build_object('sub', customer_u, 'role', 'authenticated',
  'app_metadata', jsonb_build_object('kind', 'customer', 'tenant_id', tenant_a)) from fx;

create function pg_temp.fill(p_statement text) returns text language sql stable as $$
  select replace(replace(replace(replace(replace(replace(replace(replace(replace(p_statement,
    '{store_a1}', (select store_a1::text from fx)), '{store_b1}', (select store_b1::text from fx)), '{store_x}', (select store_x::text from fx)),
    '{live}', (select id::text from ids where name = 'live')), '{paused}', (select id::text from ids where name = 'paused')),
    '{draft}', (select id::text from ids where name = 'draft')), '{loyalty}', (select id::text from ids where name = 'loyalty')),
    '{offer_b}', (select id::text from ids where name = 'offer_b')), '{unknown}', (select id::text from ids where name = 'unknown'));
$$;
create function pg_temp.run_as(p_caller text, p_statement text) returns text language plpgsql as $$
declare
  v_caller callers;
  v_sql text := pg_temp.fill(p_statement);
  v_value text;
begin
  select * into strict v_caller from callers where name = p_caller;
  begin
    perform set_config('request.jwt.claims', v_caller.claims::text, true);
    perform set_config('role', v_caller.role, true);
    execute v_sql into v_value;
    v_value := 'ok:' || coalesce(v_value, 'null');
    raise exception using errcode = 'P0099', message = v_value;
  exception when others then
    v_value := case when sqlstate = 'P0099' then sqlerrm else 'error:' || sqlstate end;
  end;
  return v_value;
end;
$$;

-- 1. The decision table: caller × action ------------------------------------------------------------------------------

create temp table actions (action text primary key, statement text not null, allowed text not null);
insert into actions values
  ('list', $$select public.manager_offers('{store_a1}') -> 'counts' ->> 'running'$$, 'ok:1'),
  ('draft', $$select public.manager_create_offer('{store_a1}', '{"request_id": "aaaaaaaa-aaaa-4aaa-8aaa-000000031477", "kind": "amount_off", "name": "Mới", "amount": 5000, "min_bill": 20000}'::jsonb) ->> 'state'$$, 'ok:created'),
  ('switch', $$select public.manager_switch_offer('{live}', false) ->> 'state'$$, 'ok:off'),
  ('approve', $$select public.manager_approve_offer('{draft}') ->> 'state'$$, 'ok:off'),
  ('code', $$select public.manager_create_promo_code('{live}', '{"label": "Mẫu"}'::jsonb) ->> 'state'$$, 'ok:created');
create temp table allowed (action text, caller text, primary key (action, caller));
insert into allowed values
  ('list', 'owner'), ('list', 'manager'),
  ('draft', 'owner'), ('draft', 'manager'),
  ('switch', 'owner'), ('switch', 'manager'),
  ('approve', 'owner'),
  ('code', 'owner'), ('code', 'manager');

select is(pg_temp.run_as(c.name, a.statement),
  case when exists (select 1 from allowed w where w.action = a.action and w.caller = c.name) then a.allowed else 'error:42501' end,
  format('%s as %s', a.action, c.name))
from actions a cross join callers c
where c.name in ('owner', 'manager', 'owner_a1', 'manager_a1', 'staff', 'viewer', 'owner_b', 'customer', 'anon')
order by a.action, c.name;

-- the service role is not a member: the RPCs are not granted to it
select is((select string_agg(pg_temp.run_as('service', a.statement), ',' order by a.action) from actions a),
  'error:42501,error:42501,error:42501,error:42501,error:42501', 'the service role may call none of the RPCs');

-- 2. Object-level authorisation ------------------------------------------------------------------------------------------

select is(pg_temp.run_as('owner', $$select public.manager_offers('{store_b1}')::text$$), 'error:42501', 'an owner cannot list another tenant''s offers');
select is(pg_temp.run_as('owner', $$select public.manager_switch_offer('{offer_b}', false)::text$$), 'error:42501',
  'an owner cannot switch another tenant''s offer (IDOR)');
select is(pg_temp.run_as('owner', $$select public.manager_create_promo_code('{offer_b}', '{"label": "X"}'::jsonb)::text$$), 'error:42501',
  'an owner cannot make a code of another tenant''s offer (IDOR)');
select is(pg_temp.run_as('owner', $$select public.manager_approve_offer('{offer_b}')::text$$), 'error:42501',
  'an owner cannot approve another tenant''s offer (IDOR)');
select is(pg_temp.run_as('owner_b', $$select public.manager_create_offer('{store_a1}', '{"request_id": "aaaaaaaa-aaaa-4aaa-8aaa-000000031478", "kind": "amount_off", "name": "X", "amount": 5000, "min_bill": 20000}'::jsonb)::text$$),
  'error:42501', 'another tenant''s owner cannot draft an offer at this store');
select is(
  (select string_agg(pg_temp.run_as('owner', s), ',' order by s) from unnest(array[
    $$select public.manager_switch_offer('{unknown}', true)::text$$, $$select public.manager_approve_offer('{unknown}')::text$$,
    $$select public.manager_create_promo_code('{unknown}', '{"label": "X"}'::jsonb)::text$$,
    $$select public.manager_offers('{unknown}')::text$$]) s),
  'error:42501,error:42501,error:42501,error:42501', 'an unknown offer or store answers as one the caller may not touch');
select is(
  (select string_agg(pg_temp.run_as('owner', s), ',' order by s) from unnest(array[
    $$select public.manager_switch_offer('{loyalty}', true)::text$$, $$select public.manager_approve_offer('{loyalty}')::text$$,
    $$select public.manager_create_promo_code('{loyalty}', '{"label": "X"}'::jsonb)::text$$]) s),
  'error:22023,error:22023,error:22023', 'a loyalty programme''s reward is not S13''s: 22023 (the web edits it)');
select is(pg_temp.run_as('owner', $$select public.manager_offers('{store_x}')::text$$), 'error:22023', 'a store of no brand has no offers to manage');
select is(pg_temp.run_as('owner', $$select count(*)::text from jsonb_array_elements(public.manager_offers('{store_a1}') -> 'offers') o where o ->> 'id' in ('{loyalty}', '{offer_b}')$$), 'ok:0',
  'the list holds neither a loyalty reward nor another tenant''s offer');

-- 3. Malformed bodies (equivalence classes) ------------------------------------------------------------------------------

select is(
  (select string_agg(pg_temp.run_as('owner', s), ',' order by s) from unnest(array[
    $$select public.manager_create_offer('{store_a1}', '[]'::jsonb)::text$$,
    $$select public.manager_create_offer('{store_a1}', null)::text$$,
    $$select public.manager_create_offer('{store_a1}', '{"kind": "amount_off", "name": "X", "amount": 5000, "min_bill": 20000}'::jsonb)::text$$,
    $$select public.manager_create_offer('{store_a1}', '{"request_id": "not-a-uuid", "kind": "amount_off"}'::jsonb)::text$$,
    $$select public.manager_create_promo_code('{live}', '"CODE"'::jsonb)::text$$,
    $$select public.manager_switch_offer('{live}', null)::text$$]) s),
  'error:22023,error:22023,error:22023,error:22023,error:22023,error:22023',
  'a body that is not an object, a draft without a request id or with a malformed one, and a switch without a state are 22023');

-- 4. The approval rule is unchanged -------------------------------------------------------------------------------------

select is(pg_temp.run_as('manager', $$select public.manager_approve_offer('{draft}')::text$$), 'error:42501',
  'a manager with every store cannot approve through S13');
select is(pg_temp.run_as('manager', $$update public.coupons set status = 'approved' where id = '{draft}' returning status::text$$), 'error:42501',
  'nor by writing the catalogue directly: app.guard_coupon_terms refuses it (only an owner approves)');
select is(pg_temp.run_as('manager', $$select public.manager_switch_offer('{draft}', true) ->> 'refusal'$$), 'ok:needs_approval',
  'a manager cannot switch a draft on: it needs the owner''s approval first');
select is(pg_temp.run_as('owner', $$select (public.manager_approve_offer('{draft}') -> 'offer' ->> 'approved_by_name') is null$$), 'ok:true',
  'the owner approves (named when the tenant knows a name; this synthetic owner has none)');

-- 5. Grants -------------------------------------------------------------------------------------------------------------

create temp table internal as
select p.oid as oid, p.oid::regprocedure::text as signature
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'app'
  and p.proname in ('store_offer_brand', 'manager_offer_state', 'offer_person_name', 'manager_promo_code_json', 'manager_offer_json',
    'manager_offers', 'offer_refused', 'promo_code_refused', 'offer_input_whole', 'offer_input_date', 'offer_input_instant', 'offer_input_uuids',
    'manager_create_offer', 'manager_switch_offer', 'manager_approve_offer', 'promo_code_generate', 'manager_create_promo_code');
select is((select count(*)::integer from internal), 17, 'the seventeen internal functions of S13 exist');
select is(
  (select coalesce(string_agg(i.signature || ':' || r.role, ', '), '') from internal i cross join (values ('anon'), ('authenticated'), ('service_role')) r (role)
   where has_function_privilege(r.role, i.oid, 'execute')),
  '', 'no API role may execute the internal functions (anon, authenticated, service_role)');
select is(
  (select string_agg(p.proname || ':' || has_function_privilege('anon', p.oid, 'execute') || ':' || has_function_privilege('authenticated', p.oid, 'execute')
     || ':' || has_function_privilege('service_role', p.oid, 'execute'), ', ' order by p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('manager_offers', 'manager_create_offer', 'manager_switch_offer', 'manager_approve_offer', 'manager_create_promo_code')),
  'manager_approve_offer:false:true:false, manager_create_offer:false:true:false, manager_create_promo_code:false:true:false, manager_offers:false:true:false, manager_switch_offer:false:true:false',
  'the five RPCs are for authenticated only');
select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', '), '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where p.prosecdef and (p.oid in (select oid from internal) or (n.nspname = 'public' and p.proname in ('manager_offers', 'manager_create_offer',
     'manager_switch_offer', 'manager_approve_offer', 'manager_create_promo_code')))
     and not coalesce(array_to_string(p.proconfig, ',') ~ 'search_path=(""|)$', false)),
  '', 'every security definer function of S13 pins an empty search_path');
select is(
  (select coalesce(string_agg(p.oid::regprocedure::text, ', '), '') from pg_proc p
   where (p.oid in (select oid from internal)) and not coalesce(array_to_string(p.proconfig, ',') ~ 'search_path=(""|)$', false)),
  '', 'and so does every internal function of S13');

-- 6. The write limits ---------------------------------------------------------------------------------------------------
-- The policies are lowered in this transaction only (pgtap:170 pins the real ones: 60 and 600, 20 and 200, in 15
-- minutes): 3 writes a caller and 4 a tenant, so the boundaries are cheap to reach.

update app.code_attempt_policies set caller_max = 3, scope_max = 4 where endpoint in ('manager_offer_write', 'manager_promo_code');
create function pg_temp.call(p_user uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  begin
    execute p_sql into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
create function pg_temp.switch(p_user uuid, p_on boolean, p_at text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.manager_switch_offer(%L, %L, %L::timestamptz)', (select id from ids where name = 'paused'), p_on, p_at || '+07'));
$$;

select is((select array[pg_temp.switch(owner_u, true, '2026-12-01 09:00:01') ->> 'state', pg_temp.switch(owner_u, false, '2026-12-01 09:00:02') ->> 'state',
  pg_temp.switch(owner_u, true, '2026-12-01 09:00:03') ->> 'state'] from fx), array['running', 'off', 'running'],
  'three writes of a caller are served, the third reaching the limit included');
select is((select pg_temp.switch(owner_u, false, '2026-12-01 09:00:04') - 'offer' from fx),
  jsonb_build_object('state', 'refused', 'refusal', 'rate_limited', 'field', null, 'replayed', false, 'retry_at', '2026-12-01T09:15:03+07:00'::timestamptz),
  'the fourth is refused with the end of the lock, 15 minutes after the write that reached the limit');
select is((select status::text from public.coupons where id = (select id from ids where name = 'paused')), 'active', 'and changes nothing');
select is((select pg_temp.call(owner_u, format('select app.manager_create_offer(%L, %L::jsonb, %L::timestamptz)', store_a1,
    '{"request_id": "aaaaaaaa-aaaa-4aaa-8aaa-000000031479", "kind": "amount_off", "name": "X", "amount": 5000, "min_bill": 20000}', '2026-12-01 09:00:05+07')) ->> 'refusal' from fx),
  'rate_limited', 'the lock holds for every write of the caller (a draft too)');
select is((select pg_temp.switch(manager_u, false, '2026-12-01 09:00:06') ->> 'state' from fx), 'off',
  'another caller of the tenant is served: the fourth write of the tenant reaches its limit');
select is((select pg_temp.switch(manager_u, true, '2026-12-01 09:00:07') ->> 'refusal' from fx), 'rate_limited',
  'then the tenant is locked for everyone');
select is((select pg_temp.call(owner_u, format('select app.manager_offers(%L, %L::timestamptz)', store_a1, '2026-12-01 09:00:08+07')) -> 'counts' ->> 'off' from fx),
  '1', 'reading is never limited');
select is((select pg_temp.switch(manager_u, true, '2026-12-01 09:15:06') ->> 'state' from fx), 'running',
  'the tenant''s lock ends 15 minutes after it was set');
select is((select pg_temp.call(owner_u, format('select app.manager_create_promo_code(%L, %L::jsonb, %L::timestamptz)', (select id from ids where name = 'live'),
    '{"label": "Mẫu"}', '2026-12-01 09:00:09+07')) ->> 'state' from fx),
  'created', 'codes have their own limit: a code is still made while the writes are locked');

select * from finish();
rollback;
