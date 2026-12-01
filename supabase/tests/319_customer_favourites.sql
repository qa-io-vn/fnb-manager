-- C19 "Món yêu thích" (migration customer_favourites_feedback, ADR-076; GA-049): the star on C03 and the list. Techniques:
-- boundary values of the list (49, 50 and the 51st item refused; an item removed at 50 makes room) and of the rate limit
-- (the 60th call allowed, the 61st refused, the lock's end); state transitions of an item (not starred -> starred ->
-- starred again unchanged -> not starred -> unstarred again unchanged); equivalence partitions of an item that cannot be
-- starred (another brand of the tenant, another tenant, hidden, restricted, in a hidden category, unknown: one answer);
-- a decision table of callers (the customer, a visitor, another customer of the brand, another brand's customer, staff,
-- no session) with IDOR probes; an item hidden after it was starred, an item deleted; and the grants.
begin;
select plan(40);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000031901'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000031902'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000031901'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000031902'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000031901'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000031903'::uuid as store_c1,
  'ffffffff-ffff-4fff-8fff-000000031902'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031901'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031903'::uuid as brand_c,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031902'::uuid as brand_b,
  '99999999-9999-4999-8999-000000031901'::uuid as app_a,
  '99999999-9999-4999-8999-000000031903'::uuid as app_c,
  '99999999-9999-4999-8999-000000031902'::uuid as app_b,
  'eeeeeeee-eeee-4eee-8eee-000000031901'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000031911'::uuid as cust_u,
  'eeeeeeee-eeee-4eee-8eee-000000031912'::uuid as visitor_u,
  'eeeeeeee-eeee-4eee-8eee-000000031913'::uuid as other_u,
  'eeeeeeee-eeee-4eee-8eee-000000031914'::uuid as brand_c_u,
  'eeeeeeee-eeee-4eee-8eee-000000031915'::uuid as tenant_b_u,
  timestamptz '2026-11-29 10:00+07' as t0;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'fav-319-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.staff_u, '{}'::jsonb),
  (fx.cust_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)), (fx.visitor_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)),
  (fx.other_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)), (fx.brand_c_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)),
  (fx.tenant_b_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_b))
) as u (id, meta);
insert into public.tenants (id, slug, name, country_code)
select tenant_a, 'fav-319-a', 'Favourites 319 A', 'VN' from fx union all select tenant_b, 'fav-319-b', 'Favourites 319 B', 'VN' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'fav-319-a', 'Synthetic account A' from fx union all select account_b, tenant_b, 'mock', 'fav-319-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_a1, tenant_a, account_a, 't319-a1', 'fv-1', 'Synthetic store A1' from fx union all
select store_c1, tenant_a, account_a, 't319-c1', 'fv-3', 'Synthetic store C1' from fx union all
select store_b1, tenant_b, account_b, 't319-b1', 'fv-2', 'Synthetic store B1' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, staff_u, 'staff'::public.tenant_role, array[store_a1] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1] from fx union all
select brand_c, tenant_a, 'brand-3', 'Synthetic brand C', array[store_c1] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-319-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_c, tenant_a, brand_c, 'synthetic-319-app-c', 'ZALO_APP_SECRET_BRAND_3', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-319-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select tenant_a, app_a, 'syn-zalo-319-c', cust_u, null::uuid from fx union all
select tenant_a, app_a, 'syn-zalo-319-v', visitor_u, null from fx union all
select tenant_a, app_a, 'syn-zalo-319-o', other_u, null from fx union all
select tenant_a, app_c, 'syn-zalo-319-bc', brand_c_u, null from fx union all
select tenant_b, app_b, 'syn-zalo-319-b', tenant_b_u, null from fx;

-- Brand A: a visible category of 55 items (i01 to i55), a hidden category with one item, a hidden and a restricted item;
-- brand C and brand B: one item each.
create temp table m (name text primary key, id uuid);
insert into m values ('cat_a', gen_random_uuid()), ('cat_hidden', gen_random_uuid()), ('cat_c', gen_random_uuid()), ('cat_b', gen_random_uuid());
insert into public.menu_categories (id, tenant_id, brand_id, name, visible)
select (select id from m where name = 'cat_a'), tenant_a, brand_a, 'Cà phê', true from fx union all
select (select id from m where name = 'cat_hidden'), tenant_a, brand_a, 'Ẩn', false from fx union all
select (select id from m where name = 'cat_c'), tenant_a, brand_c, 'Trà', true from fx union all
select (select id from m where name = 'cat_b'), tenant_b, brand_b, 'Trà', true from fx;
insert into m select 'i' || lpad(g::text, 2, '0'), gen_random_uuid() from generate_series(1, 55) g;
insert into m values ('hidden', gen_random_uuid()), ('restricted', gen_random_uuid()), ('in_hidden_cat', gen_random_uuid()), ('item_c', gen_random_uuid()), ('item_b', gen_random_uuid());
insert into public.menu_items (id, tenant_id, brand_id, category_id, name, visible, restricted)
select m.id, fx.tenant_a, fx.brand_a, (select id from m where name = 'cat_a'), 'Món ' || m.name, true, false from m cross join fx where m.name ~ '^i[0-9]{2}$'
union all select (select id from m where name = 'hidden'), tenant_a, brand_a, (select id from m where name = 'cat_a'), 'Món ẩn', false, false from fx
union all select (select id from m where name = 'restricted'), tenant_a, brand_a, (select id from m where name = 'cat_a'), 'Món hạn chế', false, true from fx
union all select (select id from m where name = 'in_hidden_cat'), tenant_a, brand_a, (select id from m where name = 'cat_hidden'), 'Món trong nhóm ẩn', true, false from fx
union all select (select id from m where name = 'item_c'), tenant_a, brand_c, (select id from m where name = 'cat_c'), 'Trà C', true, false from fx
union all select (select id from m where name = 'item_b'), tenant_b, brand_b, (select id from m where name = 'cat_b'), 'Trà B', true, false from fx;
create function pg_temp.m(p_name text) returns uuid language sql stable as $$ select id from m where name = p_name $$;

create function pg_temp.call(p_user uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce((select jsonb_build_object('kind', 'customer', 'tenant_id', l.tenant_id, 'customer_id', l.customer_id) from app.customer_logins l where l.user_id = p_user), '{}'::jsonb))::text, true);
  begin
    execute p_sql into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
-- each call a minute after the last, so no window holds more than 15 calls unless a case says so
create temp table clock (n integer);
insert into clock values (0);
create function pg_temp.tick() returns timestamptz language sql as $$
  update clock set n = n + 1 returning (select t0 from fx) + make_interval(mins => n);
$$;
create function pg_temp.star(p_user uuid, p_item uuid, p_on boolean, p_at timestamptz default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.customer_set_favourite(%L, %L, %L)$q$, p_item, p_on, coalesce(p_at, pg_temp.tick())));
$$;
create function pg_temp.list(p_user uuid) returns jsonb language sql as $$
  select pg_temp.call(p_user, 'select app.customer_favourites()');
$$;
create function pg_temp.brief(p_answer jsonb) returns text language sql immutable as $$
  select coalesce(p_answer ->> 'error', (p_answer ->> 'state') || ':' || coalesce(p_answer ->> 'refusal', p_answer ->> 'on') || ':' || coalesce(p_answer ->> 'changed', '-') || ':' || coalesce(p_answer ->> 'count', '-'));
$$;

-- 1. An item's life (state transitions) ----------------------------------------------------------------------------
select is(pg_temp.list((select cust_u from fx)), '{"max": 50, "count": 0, "items": []}'::jsonb, 'a login starts with none, of at most 50');
select is(pg_temp.brief(pg_temp.star((select cust_u from fx), pg_temp.m('i01'), true)), 'ok:true:true:1', 'not starred -> starred');
select is(pg_temp.brief(pg_temp.star((select cust_u from fx), pg_temp.m('i01'), true)), 'ok:true:false:1', 'starred again: idempotent, nothing changes');
select is(pg_temp.brief(pg_temp.star((select cust_u from fx), pg_temp.m('i01'), false)), 'ok:false:true:0', 'starred -> not starred');
select is(pg_temp.brief(pg_temp.star((select cust_u from fx), pg_temp.m('i01'), false)), 'ok:false:false:0', 'unstarred again: idempotent');
select is(pg_temp.brief(pg_temp.star((select cust_u from fx), pg_temp.m('i02'), false)), 'ok:false:false:0', 'unstarring an item never starred changes nothing');

-- 2. The list's boundary: 49, 50, 51 -------------------------------------------------------------------------------
select is((select count(*)::integer from generate_series(1, 49) g where pg_temp.star((select cust_u from fx), pg_temp.m('i' || lpad(g::text, 2, '0')), true) ->> 'state' = 'ok'),
  49, '49 items starred');
select is(pg_temp.list((select cust_u from fx)) ->> 'count', '49', 'boundary: 49');
select is(pg_temp.brief(pg_temp.star((select cust_u from fx), pg_temp.m('i50'), true)), 'ok:true:true:50', 'boundary: the 50th is allowed');
select is(pg_temp.brief(pg_temp.star((select cust_u from fx), pg_temp.m('i51'), true)), 'refused:too_many:false:50', 'boundary: the 51st is refused');
select is(pg_temp.brief(pg_temp.star((select cust_u from fx), pg_temp.m('i50'), true)), 'ok:true:false:50', 'at 50, starring a starred item is still idempotent, not refused');
select is(pg_temp.brief(pg_temp.star((select cust_u from fx), pg_temp.m('i01'), false)), 'ok:false:true:49', 'removing one at 50 makes room');
select is(pg_temp.brief(pg_temp.star((select cust_u from fx), pg_temp.m('i51'), true)), 'ok:true:true:50', 'and the next is allowed');
select is((select count(*)::integer from public.customer_favourites f where f.customer_login_id = (select l.id from app.customer_logins l where l.user_id = (select cust_u from fx))),
  50, 'the table holds exactly 50 rows for the login');
select is(pg_temp.list((select cust_u from fx)) -> 'items' -> 0 ->> 'item_id', pg_temp.m('i51')::text, 'the most recently starred comes first');
select is(
  (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.list((select cust_u from fx)) -> 'items' -> 0) k),
  'added_at,item_id,name,name_en,photo_path,shown', 'an item carries its id, name and English name (ADR-080), photo, whether it is shown and when it was starred; never a price');

-- 3. Items that cannot be starred (one answer for every partition) -------------------------------------------------
select is(
  (select string_agg(v.name || '=' || (pg_temp.star((select other_u from fx), pg_temp.m(v.name), true) ->> 'refusal'), ' ' order by v.name)
   from (values ('hidden'), ('in_hidden_cat'), ('item_b'), ('item_c'), ('restricted')) as v (name)),
  'hidden=unknown_item in_hidden_cat=unknown_item item_b=unknown_item item_c=unknown_item restricted=unknown_item',
  'another brand''s, another tenant''s, a hidden, a restricted item and one in a hidden category answer alike');
select is(pg_temp.star((select other_u from fx), '00000000-0000-4000-8000-000000031999', true) ->> 'refusal', 'unknown_item', 'an unknown id answers alike');
select is(pg_temp.list((select other_u from fx)) ->> 'count', '0', 'and nothing was starred');
select is(pg_temp.brief(pg_temp.star((select brand_c_u from fx), pg_temp.m('item_c'), true)), 'ok:true:true:1', 'brand C''s customer stars brand C''s item');

-- 4. Hidden after starring, deleted ---------------------------------------------------------------------------------
update public.menu_items set visible = false where id = pg_temp.m('i02');
select is(
  (select (i ->> 'shown') from jsonb_array_elements(pg_temp.list((select cust_u from fx)) -> 'items') i where i ->> 'item_id' = pg_temp.m('i02')::text),
  'false', 'an item hidden after it was starred stays, marked not shown');
select is(pg_temp.brief(pg_temp.star((select cust_u from fx), pg_temp.m('i02'), false)), 'ok:false:true:49', 'and can be removed');
select is(pg_temp.star((select cust_u from fx), pg_temp.m('i02'), true) ->> 'refusal', 'unknown_item', 'but not starred again while hidden');
delete from public.menu_items where id = pg_temp.m('i03');
select is(pg_temp.list((select cust_u from fx)) ->> 'count', '48', 'a deleted item leaves the list');

-- 5. Who (decision table) and IDOR ---------------------------------------------------------------------------------
select is(pg_temp.brief(pg_temp.star((select visitor_u from fx), pg_temp.m('i04'), true)), 'ok:true:true:1', 'a visitor (not joined) keeps favourites on their login');
select is(pg_temp.brief(pg_temp.star((select other_u from fx), pg_temp.m('i05'), false)), 'ok:false:false:0', 'IDOR: another customer unstarring an item the first starred changes nothing');
select is(
  (select count(*)::integer from jsonb_array_elements(pg_temp.list((select cust_u from fx)) -> 'items') i where i ->> 'item_id' = pg_temp.m('i05')::text),
  1, 'the first customer still has it');
select is(pg_temp.list((select other_u from fx)) ->> 'count', '0', 'IDOR: another customer of the brand reads only their own (none)');
select is(pg_temp.list((select tenant_b_u from fx)) ->> 'count', '0', 'another tenant''s customer reads only their own');
select is(pg_temp.list((select brand_c_u from fx)) -> 'items' -> 0 ->> 'name', 'Trà C', 'another brand''s customer reads only their own');
select is(pg_temp.list((select staff_u from fx)) ->> 'error', '42501', 'staff have no customer session: 42501');
select is(pg_temp.star((select staff_u from fx), pg_temp.m('i06'), true) ->> 'error', '42501', 'nor may they star');
select is(pg_temp.list(null) ->> 'error', '42501', 'no session: 42501');
select is(pg_temp.call((select cust_u from fx), format($q$select app.customer_set_favourite(null, true, %L)$q$, (select t0 from fx))) ->> 'error', '22023', 'no item: 22023');
select is(pg_temp.call((select cust_u from fx), format($q$select app.customer_set_favourite(%L, null, %L)$q$, pg_temp.m('i06'), (select t0 from fx))) ->> 'error', '22023', 'no state: 22023');

-- 6. The rate limit -------------------------------------------------------------------------------------------------
select is(
  (select count(*)::integer from generate_series(1, 60) g
   where pg_temp.star((select visitor_u from fx), pg_temp.m('i07'), g % 2 = 1, (select t0 from fx) + interval '1 day' + make_interval(secs => g)) ->> 'state' = 'ok'),
  60, 'boundary: 60 calls of a login in 15 minutes are allowed');
select is(
  (select r ->> 'refusal' || '|' || ((r ->> 'retry_at')::timestamptz = (select t0 from fx) + interval '1 day' + interval '60 seconds' + interval '15 minutes')::text
   from (select pg_temp.star((select visitor_u from fx), pg_temp.m('i07'), true, (select t0 from fx) + interval '1 day' + interval '61 seconds') r) x),
  'rate_limited|true', 'boundary: the 61st is refused until the lock ends');
select is(pg_temp.star((select visitor_u from fx), pg_temp.m('i07'), true, (select t0 from fx) + interval '1 day' + interval '16 minutes') ->> 'state', 'ok',
  'after the lock the login stars again');

-- 7. Grants ---------------------------------------------------------------------------------------------------------
select ok(
  not has_table_privilege('anon', 'public.customer_favourites', 'select') and not has_table_privilege('authenticated', 'public.customer_favourites', 'select')
  and not has_table_privilege('authenticated', 'public.customer_favourites', 'insert') and not has_table_privilege('authenticated', 'public.customer_favourites', 'delete'),
  'no API role reads or writes the table');
select is(
  (select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'app' and p.proname in ('customer_favourites', 'customer_set_favourite', 'customer_favourites_json', 'customer_login_brand', 'customer_favourites_max')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))),
  0, 'no API role runs the internal functions');

select * from finish();
rollback;
