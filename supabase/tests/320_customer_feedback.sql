-- C18 "Góp ý cho quán" and the managers' Quản lý → Góp ý (migration customer_favourites_feedback, ADR-076; GA-054).
-- Techniques: boundary values of the text (0, 1, 500 and 501 characters; spaces only), the rating (0, 1, 5, 6, 2.5), the
-- daily limit (the 3rd in 24 hours sent, the 4th refused, 24 hours less a second refused, exactly 24 hours later sent),
-- the call limit (the 20th allowed, the 21st refused), the answer (500, 501) and the answers' limit (60, 61) and the
-- retention (180 days less a second kept, 180 days purged); equivalence partitions of the text (line breaks kept, CR LF
-- read as LF, a tab refused, decomposed letters composed, markup kept as text) and of the order (one's own at the store,
-- one's own at another store, another customer's, unknown); state transitions of a feedback (new -> read -> read
-- unchanged -> answered -> answered final; new -> answered; a stale version -> conflict); a decision table of who reads
-- and answers (owner and manager with every store or A1 only, staff, viewer, another tenant's owner, a customer, no
-- session) at A1 and A2 with IDOR probes; the replay of a request id; and the grants.
begin;
select plan(77);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000032001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000032002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000032001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000032002'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000032001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000032002'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000032003'::uuid as store_c1,
  'ffffffff-ffff-4fff-8fff-000000032004'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032001'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032003'::uuid as brand_c,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032002'::uuid as brand_b,
  '99999999-9999-4999-8999-000000032001'::uuid as app_a,
  '99999999-9999-4999-8999-000000032003'::uuid as app_c,
  '99999999-9999-4999-8999-000000032002'::uuid as app_b,
  'eeeeeeee-eeee-4eee-8eee-000000032001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000032002'::uuid as owner_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000032003'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000032004'::uuid as manager_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000032005'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000032006'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000032007'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000032011'::uuid as cust_u,
  'eeeeeeee-eeee-4eee-8eee-000000032012'::uuid as cust2_u,
  'eeeeeeee-eeee-4eee-8eee-000000032013'::uuid as cust3_u,
  'eeeeeeee-eeee-4eee-8eee-000000032014'::uuid as brand_c_u,
  'eeeeeeee-eeee-4eee-8eee-000000032015'::uuid as tenant_b_u,
  timestamptz '2026-11-29 10:00+07' as t0;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'fb-320-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.owner_u, '{}'::jsonb), (fx.owner_a1_u, '{}'::jsonb), (fx.manager_u, '{}'::jsonb), (fx.manager_a1_u, '{}'::jsonb), (fx.staff_u, '{}'::jsonb),
  (fx.viewer_u, '{}'::jsonb), (fx.owner_b_u, '{}'::jsonb),
  (fx.cust_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)), (fx.cust2_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)),
  (fx.cust3_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)), (fx.brand_c_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)),
  (fx.tenant_b_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_b))
) as u (id, meta);
insert into public.tenants (id, slug, name, country_code)
select tenant_a, 'fb-320-a', 'Feedback 320 A', 'VN' from fx union all select tenant_b, 'fb-320-b', 'Feedback 320 B', 'VN' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'fb-320-a', 'Synthetic account A' from fx union all select account_b, tenant_b, 'mock', 'fb-320-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_a1, tenant_a, account_a, 't320-a1', 'fb-1', 'Synthetic store A1' from fx union all
select store_a2, tenant_a, account_a, 't320-a2', 'fb-2', 'Synthetic store A2' from fx union all
select store_c1, tenant_a, account_a, 't320-c1', 'fb-3', 'Synthetic store C1' from fx union all
select store_b1, tenant_b, account_b, 't320-b1', 'fb-4', 'Synthetic store B1' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, owner_a1_u, 'owner', array[store_a1] from fx union all
select tenant_a, manager_u, 'manager', null from fx union all
select tenant_a, manager_a1_u, 'manager', array[store_a1] from fx union all
select tenant_a, staff_u, 'staff', array[store_a1] from fx union all
select tenant_a, viewer_u, 'viewer', null from fx union all
select tenant_b, owner_b_u, 'owner', null from fx;
insert into public.staff_roster (tenant_id, display_name, role, store_ids, status, user_id, paired_at)
select tenant_a, 'Quản lý mẫu', 'manager'::public.tenant_role, array[store_a1], 'active', manager_a1_u, t0 - interval '1 day' from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_c, tenant_a, 'brand-3', 'Synthetic brand C', array[store_c1] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-320-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx union all
select app_c, tenant_a, brand_c, 'synthetic-320-app-c', 'ZALO_APP_SECRET_BRAND_3', 'active' from fx union all
select app_b, tenant_b, brand_b, 'synthetic-320-app-b', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select tenant_a, app_a, 'syn-zalo-320-1', cust_u, null::uuid from fx union all
select tenant_a, app_a, 'syn-zalo-320-2', cust2_u, null from fx union all
select tenant_a, app_a, 'syn-zalo-320-3', cust3_u, null from fx union all
select tenant_a, app_c, 'syn-zalo-320-c', brand_c_u, null from fx union all
select tenant_b, app_b, 'syn-zalo-320-b', tenant_b_u, null from fx;

create function pg_temp.login(p_user uuid) returns uuid language sql stable as $$ select l.id from app.customer_logins l where l.user_id = p_user $$;
create temp table o (name text primary key, id uuid);
insert into o values ('own_a1', gen_random_uuid()), ('own_a2', gen_random_uuid()), ('other_a1', gen_random_uuid());
create function pg_temp.o(p_name text) returns uuid language sql stable as $$ select id from o where name = p_name $$;
insert into public.orders (id, tenant_id, brand_id, store_id, source, customer_login_id, order_type, table_label, business_date, order_no, status, payment_status,
  payment_method, subtotal, total, request_id, request_hash, placed_at, accepted_at)
select pg_temp.o(v.name), fx.tenant_a, fx.brand_a, v.store, 'app', pg_temp.login(v.who), 'table', 'Bàn 5', date '2026-11-28', v.no, 'completed', 'paid', 'counter',
  40000, 40000, gen_random_uuid(), repeat('a', 64), fx.t0 - interval '1 day', fx.t0 - interval '1 day'
from fx cross join lateral (values ('own_a1', fx.store_a1, fx.cust_u, 7), ('own_a2', fx.store_a2, fx.cust_u, 8), ('other_a1', fx.store_a1, fx.cust2_u, 9)) as v (name, store, who, no);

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
-- each call a minute after the last unless a case gives its time
create temp table clock (n integer);
insert into clock values (0);
create function pg_temp.tick() returns timestamptz language sql as $$
  update clock set n = n + 1 returning (select t0 from fx) + make_interval(mins => n);
$$;
create function pg_temp.send(p_user uuid, p_body jsonb, p_at timestamptz default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.customer_send_feedback(%L::jsonb, %L)$q$,
    case when jsonb_typeof(p_body) = 'object' and not p_body ? 'request_id' then p_body || jsonb_build_object('request_id', gen_random_uuid()) else p_body end,
    coalesce(p_at, pg_temp.tick())));
$$;
create function pg_temp.text_case(p_text text) returns text language sql as $$
  -- a fresh login's day: the feedback of cust3 deleted first, so only the text decides
  with gone as (delete from public.customer_feedback where customer_login_id = pg_temp.login((select cust3_u from fx)) returning 1)
  select coalesce(r ->> 'refusal', r ->> 'state', r ->> 'error') from (select pg_temp.send((select cust3_u from fx), jsonb_build_object('store', 'fb-1', 'text', p_text)) r) x;
$$;
create function pg_temp.mine(p_user uuid, p_at timestamptz default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.customer_my_feedback(%L)$q$, coalesce(p_at, (select t0 from fx))));
$$;
create function pg_temp.list(p_user uuid, p_store uuid, p_status text default null, p_limit integer default 50, p_at timestamptz default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_feedback(%L, %L, %s, %L)$q$, p_store, p_status, p_limit, coalesce(p_at, (select t0 from fx) + interval '30 days')));
$$;
create function pg_temp.open(p_user uuid, p_id uuid, p_at timestamptz default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_read_feedback(%L, %L)$q$, p_id, coalesce(p_at, (select t0 from fx) + interval '30 days')));
$$;
create function pg_temp.answer(p_user uuid, p_id uuid, p_text text, p_version integer, p_at timestamptz default null) returns jsonb language sql as $$
  select pg_temp.call(p_user, format($q$select app.manager_answer_feedback(%L, %L, %s, %L)$q$, p_id, p_text, coalesce(p_version::text, 'null'),
    coalesce(p_at, (select t0 from fx) + interval '30 days')));
$$;
create temp table f (name text primary key, id uuid);
create function pg_temp.f(p_name text) returns uuid language sql stable as $$ select id from f where name = p_name $$;

-- 1. The shape (22023) and the store -------------------------------------------------------------------------------
select is(
  (select string_agg(coalesce(pg_temp.send((select cust_u from fx), v.body) ->> 'error', 'ok'), ',' order by v.n)
   from (values (1, '[]'::jsonb), (2, '{"store": "fb-1", "text": "x", "extra": 1}'), (3, '{"request_id": "nope", "store": "fb-1", "text": "x"}'),
     (4, '{"store": "fb-1", "text": 5}'), (5, '{"store": "fb-1", "text": "x", "rating": "5"}'), (6, '{"store": "fb-1", "text": "x", "order": "nope"}'),
     (7, '{"text": "x"}')) as v (n, body)),
  '22023,22023,22023,22023,22023,22023,22023',
  'not an object, an unknown key, a malformed id, a text that is not a string, a rating as text, a malformed order, no store: 22023');
select is(pg_temp.send((select cust_u from fx), '{"store": "fb-3", "text": "x"}') ->> 'refusal', 'store_unknown', 'another brand''s store of the tenant is unknown');
select is(pg_temp.send((select cust_u from fx), '{"store": "fb-4", "text": "x"}') ->> 'refusal', 'store_unknown', 'another tenant''s store is unknown');

-- 2. The text (boundary values and equivalence partitions) ----------------------------------------------------------
select is(pg_temp.text_case(''), 'text_invalid', 'boundary: 0 characters is refused');
select is(pg_temp.text_case(E'  \n \t '), 'text_invalid', 'spaces and line breaks only are refused');
select is(pg_temp.text_case('x'), 'sent', 'boundary: 1 character is sent');
select is(pg_temp.text_case(repeat('ơ', 500)), 'sent', 'boundary: 500 characters are sent');
select is(pg_temp.text_case(repeat('ơ', 501)), 'text_invalid', 'boundary: 501 characters are refused');
select is(pg_temp.text_case('  ' || repeat('a', 500) || E'\n  '), 'sent', 'spaces around 500 characters are dropped before counting');
select is(pg_temp.text_case(E'Dòng 1\tDòng 2'), 'text_invalid', 'a tab is refused');
select is(pg_temp.text_case(E'Dòng 1\r\nDòng 2'), 'sent', 'CR LF is sent');
select is((select body from public.customer_feedback where customer_login_id = pg_temp.login((select cust3_u from fx))), E'Dòng 1\nDòng 2', 'and kept as one line break');
select is(pg_temp.text_case('Cafe' || chr(769)), 'sent', 'a decomposed accent is sent');
select is((select body from public.customer_feedback where customer_login_id = pg_temp.login((select cust3_u from fx))), 'Café', 'and kept composed (NFC)');
select is(pg_temp.text_case('<img src=x onerror=alert(1)> javascript:alert(1)'), 'sent', 'markup is plain text: sent');
select is((select body from public.customer_feedback where customer_login_id = pg_temp.login((select cust3_u from fx))), '<img src=x onerror=alert(1)> javascript:alert(1)',
  'and kept as typed, for every screen to show as text');

-- 3. The rating and the order --------------------------------------------------------------------------------------
delete from public.customer_feedback where customer_login_id = pg_temp.login((select cust3_u from fx));
select is(
  (select string_agg(coalesce(r ->> 'refusal', r ->> 'state'), ',' order by v.n)
   from (values (1, '0'::jsonb), (2, '6'), (3, '2.5'), (4, '-1')) as v (n, rating)
   cross join lateral (select pg_temp.send((select cust3_u from fx), jsonb_build_object('store', 'fb-1', 'text', 'Ổn', 'rating', v.rating)) as r) x),
  'rating_invalid,rating_invalid,rating_invalid,rating_invalid', 'boundary: ratings 0 and 6, 2.5 and -1 are refused');
select is(pg_temp.send((select cust3_u from fx), '{"store": "fb-1", "text": "Ổn", "rating": 1}') -> 'feedback' ->> 'rating', '1', 'boundary: 1 is sent');
select is(pg_temp.send((select cust3_u from fx), '{"store": "fb-1", "text": "Ổn", "rating": 5}') -> 'feedback' ->> 'rating', '5', 'boundary: 5 is sent');
select is(pg_temp.send((select cust3_u from fx), '{"store": "fb-1", "text": "Ổn", "rating": null}') -> 'feedback' ->> 'rating', null, 'no rating is sent');
select is(pg_temp.send((select cust_u from fx), jsonb_build_object('store', 'fb-1', 'text', 'Ly hơi ngọt', 'order', pg_temp.o('own_a2'))) ->> 'refusal', 'unknown_order',
  'the customer''s own order at another store is unknown');
select is(pg_temp.send((select cust_u from fx), jsonb_build_object('store', 'fb-1', 'text', 'Ly hơi ngọt', 'order', pg_temp.o('other_a1'))) ->> 'refusal', 'unknown_order',
  'IDOR: another customer''s order is unknown');
select is(pg_temp.send((select cust_u from fx), jsonb_build_object('store', 'fb-1', 'text', 'Ly hơi ngọt', 'order', '00000000-0000-4000-8000-000000032099')) ->> 'refusal', 'unknown_order',
  'an unknown order is unknown');

-- 4. Replay, the daily limit (3 in 24 hours) ------------------------------------------------------------------------
insert into f values ('first', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032001');
select is(
  (select r ->> 'state' || '|' || (r -> 'feedback' ->> 'order_no') || '|' || (r -> 'feedback' ->> 'status')
   from (select pg_temp.send((select cust_u from fx), jsonb_build_object('request_id', pg_temp.f('first'), 'store', 'fb-1', 'text', 'Ly hơi ngọt', 'order', pg_temp.o('own_a1')),
     (select t0 from fx) + interval '2 days') r) x),
  'sent|#007|new', 'the customer''s own order at the store is named by its number; the feedback is new');
update f set id = (select id from public.customer_feedback where client_request_id = pg_temp.f('first')) where name = 'first';
insert into f select 'request', 'aaaaaaaa-aaaa-4aaa-8aaa-000000032001'::uuid;
select is(
  (select r ->> 'state' || '|' || (r ->> 'replayed') from (select pg_temp.send((select cust_u from fx),
    jsonb_build_object('request_id', pg_temp.f('request'), 'store', 'fb-1', 'text', 'Ly hơi ngọt', 'order', pg_temp.o('own_a1')), (select t0 from fx) + interval '2 days' + interval '1 minute') r) x),
  'sent|true', 'the same request id with the same content answers the first feedback');
select is(pg_temp.send((select cust_u from fx), jsonb_build_object('request_id', pg_temp.f('request'), 'store', 'fb-1', 'text', 'Khác'),
  (select t0 from fx) + interval '2 days' + interval '2 minutes') ->> 'refusal', 'request_conflict', 'the same request id with another content is a conflict');
select is((select count(*)::integer from public.customer_feedback where customer_login_id = pg_temp.login((select cust_u from fx))), 1, 'one feedback for the request id');
select is(pg_temp.send((select cust_u from fx), '{"store": "fb-1", "text": "Hai"}', (select t0 from fx) + interval '2 days' + interval '1 hour') ->> 'state', 'sent', 'the 2nd in 24 hours is sent');
select is(pg_temp.send((select cust_u from fx), '{"store": "fb-2", "text": "Ba"}', (select t0 from fx) + interval '2 days' + interval '2 hours') ->> 'state', 'sent', 'boundary: the 3rd is sent (any store)');
select is(
  (select r ->> 'refusal' || '|' || ((r ->> 'retry_at')::timestamptz = (select t0 from fx) + interval '3 days')::text
   from (select pg_temp.send((select cust_u from fx), '{"store": "fb-1", "text": "Bốn"}', (select t0 from fx) + interval '2 days' + interval '3 hours') r) x),
  'daily_limit|true', 'boundary: the 4th is refused until 24 hours after the first');
select is((select r ->> 'left_today' || '|' || ((r ->> 'next_at')::timestamptz = (select t0 from fx) + interval '3 days')::text
  from (select pg_temp.mine((select cust_u from fx), (select t0 from fx) + interval '2 days' + interval '3 hours') r) x), '0|true', 'C18 says none is left and when the next may go');
select is(pg_temp.send((select cust_u from fx), '{"store": "fb-1", "text": "Bốn"}', (select t0 from fx) + interval '3 days' - interval '1 second') ->> 'refusal', 'daily_limit',
  'boundary: 24 hours less a second after the first, still refused');
select is(pg_temp.send((select cust_u from fx), '{"store": "fb-1", "text": "Bốn"}', (select t0 from fx) + interval '3 days') ->> 'state', 'sent',
  'boundary: exactly 24 hours after the first, sent');
select is((select r ->> 'left_today' from (select pg_temp.mine((select cust2_u from fx)) r) x), '3', 'another login has its own 3');

-- 5. The call limit (20 calls in 15 minutes) -----------------------------------------------------------------------
select is(
  (select count(*)::integer from generate_series(1, 20) g
   where pg_temp.send((select cust2_u from fx), '{"store": "fb-1", "text": ""}', (select t0 from fx) + interval '10 days' + make_interval(secs => g)) ->> 'refusal' = 'text_invalid'),
  20, 'boundary: 20 calls in 15 minutes are answered');
select is(pg_temp.send((select cust2_u from fx), '{"store": "fb-1", "text": "Hai mốt"}', (select t0 from fx) + interval '10 days' + interval '21 seconds') ->> 'refusal', 'rate_limited',
  'boundary: the 21st is refused');
select is(pg_temp.send((select cust2_u from fx), '{"store": "fb-1", "text": "Sau khi khóa"}', (select t0 from fx) + interval '10 days' + interval '16 minutes') ->> 'state', 'sent',
  'after the lock the login sends');

-- 6. Managers: who (decision table) and IDOR -----------------------------------------------------------------------
insert into f select 'a2', id from public.customer_feedback where customer_login_id = pg_temp.login((select cust_u from fx)) and store_id = (select store_a2 from fx);
select is(
  (select string_agg(c.name || '=' || coalesce(pg_temp.list(c.id, (select store_a1 from fx)) ->> 'error', 'ok'), ' ' order by c.name)
   from fx cross join lateral (values ('owner', fx.owner_u), ('owner_a1', fx.owner_a1_u), ('manager', fx.manager_u), ('manager_a1', fx.manager_a1_u),
     ('staff', fx.staff_u), ('viewer', fx.viewer_u), ('owner_b', fx.owner_b_u), ('customer', fx.cust_u), ('nobody', null::uuid)) as c (name, id)),
  'customer=42501 manager=ok manager_a1=ok nobody=42501 owner=ok owner_a1=ok owner_b=42501 staff=42501 viewer=42501',
  'decision table: A1''s feedback is read by its owners and managers only');
select is(
  (select string_agg(c.name || '=' || coalesce(pg_temp.list(c.id, (select store_a2 from fx)) ->> 'error', 'ok'), ' ' order by c.name)
   from fx cross join lateral (values ('owner', fx.owner_u), ('owner_a1', fx.owner_a1_u), ('manager', fx.manager_u), ('manager_a1', fx.manager_a1_u)) as c (name, id)),
  'manager=ok manager_a1=42501 owner=ok owner_a1=42501', 'IDOR: A1''s owner and manager cannot list A2''s');
select is(pg_temp.open((select manager_a1_u from fx), pg_temp.f('a2')) ->> 'error', '42501', 'IDOR: nor open an A2 feedback by its id');
select is(pg_temp.answer((select manager_a1_u from fx), pg_temp.f('a2'), 'Cảm ơn', 1) ->> 'error', '42501', 'IDOR: nor answer it');
select is(pg_temp.open((select staff_u from fx), pg_temp.f('first')) ->> 'error', '42501', 'staff of the store cannot open a feedback');
select is(pg_temp.open((select owner_b_u from fx), pg_temp.f('first')) ->> 'error', '42501', 'nor can another tenant''s owner');
select is(pg_temp.open((select owner_u from fx), '00000000-0000-4000-8000-000000032098') ->> 'error', '42501', 'an unknown id answers like a foreign one');
select is(pg_temp.answer((select cust_u from fx), pg_temp.f('first'), 'Tự trả lời', 1) ->> 'error', '42501', 'a customer cannot answer');

-- 7. A feedback's life (state transitions) -------------------------------------------------------------------------
select is(
  (select r ->> 'state' || '|' || (r ->> 'changed') || '|' || (r -> 'feedback' ->> 'status') || '|' || (r -> 'feedback' ->> 'version') || '|' || (r -> 'feedback' ->> 'read_by_name')
   from (select pg_temp.open((select manager_a1_u from fx), pg_temp.f('first')) r) x),
  'read|true|read|2|Quản lý mẫu', 'new -> read, with who read it');
select is((select r ->> 'changed' || '|' || (r -> 'feedback' ->> 'version') from (select pg_temp.open((select owner_u from fx), pg_temp.f('first'), (select t0 from fx) + interval '31 days') r) x),
  'false|2', 'read again: unchanged, the first reader kept');
select is(pg_temp.answer((select owner_u from fx), pg_temp.f('first'), 'Cảm ơn bạn', 1) ->> 'state', 'conflict', 'a stale version is a conflict');
select is(pg_temp.answer((select owner_u from fx), pg_temp.f('first'), '', 2) ->> 'refusal', 'answer_invalid', 'boundary: an empty answer is refused');
select is(pg_temp.answer((select owner_u from fx), pg_temp.f('first'), repeat('a', 501), 2) ->> 'refusal', 'answer_invalid', 'boundary: 501 characters are refused');
select is(
  (select r ->> 'state' || '|' || (r -> 'feedback' ->> 'status') || '|' || (r -> 'feedback' ->> 'answer')
   from (select pg_temp.answer((select owner_u from fx), pg_temp.f('first'), E'Cảm ơn bạn.\nCác em giảm đường rồi. ' || repeat('a', 400), 2) r) x),
  E'answered|answered|Cảm ơn bạn.\nCác em giảm đường rồi. ' || repeat('a', 400), 'boundary: read -> answered with an answer under 500, its line break kept');
select is(pg_temp.answer((select manager_u from fx), pg_temp.f('first'), 'Lần hai', 3) ->> 'refusal', 'already_answered', 'answered is final');
select is((select r ->> 'changed' || '|' || (r -> 'feedback' ->> 'status') from (select pg_temp.open((select manager_u from fx), pg_temp.f('first')) r) x),
  'false|answered', 'opening an answered feedback changes nothing');
insert into f select 'direct', id from public.customer_feedback where customer_login_id = pg_temp.login((select cust2_u from fx)) and body = 'Sau khi khóa';
select is(
  (select (r -> 'feedback' ->> 'status') || '|' || ((r -> 'feedback' ->> 'read_at') is not null)::text || '|' || (r -> 'feedback' ->> 'read_by_name')
   from (select pg_temp.answer((select manager_a1_u from fx), pg_temp.f('direct'), repeat('ơ', 500), 1) r) x),
  'answered|true|Quản lý mẫu', 'boundary: new -> answered with 500 characters, read at the same time');
select is(pg_temp.answer((select manager_a1_u from fx), pg_temp.f('direct'), 'x', null) ->> 'error', '22023', 'an answer without a version is 22023');

-- 8. The managers' list and the customer's own ---------------------------------------------------------------------
select is(
  (select string_agg(i ->> 'status', ',') from jsonb_array_elements(pg_temp.list((select owner_u from fx), (select store_a1 from fx)) -> 'feedback') i),
  'new,new,new,new,new,answered,answered', 'the new first, then the answered (each newest first)');
select is((select r ->> 'new' || '|' || (r ->> 'open') from (select pg_temp.list((select owner_u from fx), (select store_a1 from fx)) r) x), '5|5', 'the new and open counts');
select is(jsonb_array_length(pg_temp.list((select owner_u from fx), (select store_a1 from fx), 'answered') -> 'feedback'), 2, 'the filter answered');
select is(jsonb_array_length(pg_temp.list((select owner_u from fx), (select store_a1 from fx), 'open', 3) -> 'feedback'), 3, 'the filter open with a limit');
select is(pg_temp.list((select owner_u from fx), (select store_a1 from fx), 'new') ->> 'error', '22023', 'another filter is 22023');
select is(pg_temp.list((select owner_u from fx), (select store_a1 from fx), null, 201) ->> 'error', '22023', 'boundary: a limit of 201 is 22023');
select is(pg_temp.list((select owner_u from fx), (select store_a1 from fx), null, 0) ->> 'error', '22023', 'boundary: a limit of 0 is 22023');
select is(
  (select string_agg(k, ',' order by k) from jsonb_object_keys(pg_temp.list((select owner_u from fx), (select store_a1 from fx)) -> 'feedback' -> 0) k),
  'answer,answered_at,answered_by_name,created_at,id,order_id,order_no,rating,read_at,read_by_name,status,store,text,version',
  'a manager never learns who the customer is');
select is(
  (select (r -> 'feedback' -> 0 ->> 'status') || '|' || coalesce(r -> 'feedback' -> 0 ->> 'answer', '-') from (select pg_temp.mine((select cust_u from fx), (select t0 from fx) + interval '40 days') r) x),
  'new|-', 'the customer reads their own, newest first');
select is(
  (select string_agg(i ->> 'status', ',') from jsonb_array_elements(pg_temp.mine((select cust_u from fx), (select t0 from fx) + interval '40 days') -> 'feedback') i
   where i ->> 'status' = 'answered'),
  'answered', 'with the store''s answer on the one answered');
select is(jsonb_array_length(pg_temp.mine((select brand_c_u from fx)) -> 'feedback'), 0, 'IDOR: another brand''s customer reads none of them');
select is(jsonb_array_length(pg_temp.mine((select tenant_b_u from fx)) -> 'feedback'), 0, 'IDOR: another tenant''s customer reads none of them');
select is(pg_temp.mine((select staff_u from fx)) ->> 'error', '42501', 'staff have no customer session');

-- 9. The answers' limit (60 calls of a caller in 15 minutes) -------------------------------------------------------
select is(
  (select count(*)::integer from generate_series(1, 60) g
   where pg_temp.answer((select manager_u from fx), pg_temp.f('first'), 'Lần nữa', 3, (select t0 from fx) + interval '50 days' + make_interval(secs => g)) ->> 'refusal' = 'already_answered'),
  60, 'boundary: 60 answers of a caller in 15 minutes are answered');
select is(pg_temp.answer((select manager_u from fx), pg_temp.f('first'), 'Lần nữa', 3, (select t0 from fx) + interval '50 days' + interval '61 seconds') ->> 'refusal', 'rate_limited',
  'boundary: the 61st is refused');

-- 10. Retention (180 days) -----------------------------------------------------------------------------------------
update public.customer_feedback set created_at = (select t0 from fx) - interval '180 days' where id = pg_temp.f('a2');
update public.customer_feedback set created_at = (select t0 from fx) - interval '180 days' + interval '1 second' where id = pg_temp.f('direct');
select is(jsonb_array_length(pg_temp.list((select owner_u from fx), (select store_a2 from fx), null, 50, (select t0 from fx)) -> 'feedback'), 0,
  'boundary: the reader leaves out a feedback of exactly 180 days');
select is(app.purge_customer_feedback((select t0 from fx)), 1, 'boundary: the purge deletes the one of 180 days');
select is((select count(*)::integer from public.customer_feedback where id = pg_temp.f('direct')), 1, 'boundary: 180 days less a second is kept');
select is((select j.schedule || ' ' || j.command from cron.job j where j.jobname = 'customer-feedback-purge'), '41 * * * * select app.purge_customer_feedback(now())',
  'the hourly job customer-feedback-purge runs the purge');

-- 11. Grants --------------------------------------------------------------------------------------------------------
select ok(
  not has_table_privilege('anon', 'public.customer_feedback', 'select') and not has_table_privilege('authenticated', 'public.customer_feedback', 'select')
  and not has_table_privilege('authenticated', 'public.customer_feedback', 'insert') and not has_table_privilege('authenticated', 'public.customer_feedback', 'update'),
  'no API role reads or writes the table');
select is(
  (select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'app' and p.proname in ('customer_send_feedback', 'customer_my_feedback', 'manager_feedback', 'manager_read_feedback', 'manager_answer_feedback',
     'manager_feedback_store', 'feedback_json', 'feedback_text', 'feedback_refused', 'purge_customer_feedback')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('service_role', p.oid, 'execute'))),
  0, 'no API role runs the internal functions, the purge included');
select ok(
  has_function_privilege('authenticated', 'public.customer_send_feedback(jsonb)', 'execute') and not has_function_privilege('anon', 'public.customer_send_feedback(jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.manager_feedback(uuid, text, integer)', 'execute') and not has_function_privilege('service_role', 'public.manager_answer_feedback(uuid, text, integer)', 'execute'),
  'the wrappers are for signed-in callers only');

select * from finish();
rollback;
