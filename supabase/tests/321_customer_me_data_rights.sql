-- C08's favourites and feedback in the customer's rights (migration customer_me_data_rights, ADR-076; GA-049, GA-054):
-- the customer's copy (C19 "Tải bản sao dữ liệu"), the deletion of the account (C19 "Xóa tài khoản"), the owner's DSR
-- export and deletion. Techniques: equivalence partitions of the data held (a visitor with favourites and feedback, a
-- joined customer with both, a login with none) and a decision table of who sees what (the login itself, another login,
-- the owner through a request naming the customer); each deletion leaves the other customers' rows.
begin;
select plan(18);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000032101'::uuid as tenant_a,
  'cccccccc-cccc-4ccc-8ccc-000000032101'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000032101'::uuid as store_a1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000032101'::uuid as brand_a,
  '99999999-9999-4999-8999-000000032101'::uuid as app_a,
  '77777777-7777-4777-8777-000000032101'::uuid as customer_j,
  'eeeeeeee-eeee-4eee-8eee-000000032101'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000032111'::uuid as visitor_u,
  'eeeeeeee-eeee-4eee-8eee-000000032112'::uuid as joined_u,
  'eeeeeeee-eeee-4eee-8eee-000000032113'::uuid as bystander_u,
  timestamptz '2026-11-29 10:00+07' as t0;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'rights-321-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.owner_u, '{}'::jsonb),
  (fx.visitor_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)), (fx.joined_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)),
  (fx.bystander_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a))
) as u (id, meta);
insert into public.tenants (id, slug, name, country_code) select tenant_a, 'rights-321-a', 'Rights 321 A', 'VN' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name) select account_a, tenant_a, 'mock', 'rights-321-a', 'Synthetic account A' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name) select store_a1, tenant_a, account_a, 't321-a1', 'dr-1', 'Synthetic store A1' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids) select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids) select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-321-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into public.customers (id, tenant_id, phone, name) select customer_j, tenant_a, '0900032' || '101', 'Synthetic joined' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id, customer_id)
select tenant_a, app_a, 'syn-zalo-321-v', visitor_u, null::uuid from fx union all
select tenant_a, app_a, 'syn-zalo-321-j', joined_u, customer_j from fx union all
select tenant_a, app_a, 'syn-zalo-321-b', bystander_u, null from fx;
insert into public.menu_categories (tenant_id, brand_id, name) select tenant_a, brand_a, 'Cà phê' from fx;
insert into public.menu_items (tenant_id, brand_id, category_id, name)
select fx.tenant_a, fx.brand_a, c.id, v.name from fx join public.menu_categories c on c.brand_id = fx.brand_a cross join (values ('Cà phê sữa'), ('Bạc xỉu')) as v (name);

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
create function pg_temp.login(p_user uuid) returns uuid language sql stable as $$ select l.id from app.customer_logins l where l.user_id = p_user $$;
create function pg_temp.item(p_name text) returns uuid language sql stable as $$ select id from public.menu_items where name = p_name and brand_id = (select brand_a from fx) $$;
create function pg_temp.rows(p_user uuid) returns text language sql stable as $$
  select (select count(*) from public.customer_favourites where customer_login_id = pg_temp.login(p_user)) || '/'
    || (select count(*) from public.customer_feedback where customer_login_id = pg_temp.login(p_user));
$$;

-- Each of the three logins stars both items and sends one feedback; the store answers the visitor's.
create temp table sink (v jsonb);
insert into sink
select pg_temp.call(u.id, format($q$select app.customer_set_favourite(%L, true, %L)$q$, pg_temp.item(i.name), (select t0 from fx)))
from fx cross join lateral (values (fx.visitor_u), (fx.joined_u), (fx.bystander_u)) as u (id) cross join (values ('Cà phê sữa'), ('Bạc xỉu')) as i (name);
insert into sink
select pg_temp.call(u.id, format($q$select app.customer_send_feedback(%L::jsonb, %L)$q$,
  jsonb_build_object('request_id', gen_random_uuid(), 'store', 'dr-1', 'text', 'Góp ý của ' || u.name, 'rating', 4), (select t0 from fx)))
from fx cross join lateral (values (fx.visitor_u, 'khách vãng lai'), (fx.joined_u, 'thành viên'), (fx.bystander_u, 'người khác')) as u (id, name);
insert into sink
select pg_temp.call((select owner_u from fx), format($q$select app.manager_answer_feedback(%L, 'Cảm ơn bạn', 1, %L)$q$, f.id, (select t0 from fx) + interval '1 hour'))
from public.customer_feedback f where f.customer_login_id = pg_temp.login((select visitor_u from fx));

-- 1. The customer's copy ----------------------------------------------------------------------------------------------
create temp table ex as select pg_temp.call((select visitor_u from fx), format($q$select app.customer_export_data(%L)$q$, (select t0 from fx) + interval '2 hours')) as j;
select is((select (j -> 'counts' ->> 'favourites') || '/' || (j -> 'counts' ->> 'feedback') from ex), '2/1', 'the copy counts the favourites and the feedback');
select is((select string_agg(f ->> 'item', ',' order by f ->> 'item') from ex, jsonb_array_elements(j -> 'favourites') f), 'Bạc xỉu,Cà phê sữa', 'each favourite by its item''s name');
select is(
  (select (f ->> 'store_name') || '|' || (f ->> 'text') || '|' || (f ->> 'rating') || '|' || (f ->> 'status') || '|' || (f ->> 'answer') from ex, jsonb_array_elements(j -> 'feedback') f),
  'Synthetic store A1|Góp ý của khách vãng lai|4|answered|Cảm ơn bạn', 'the feedback with its store, text, rating, state and the store''s answer');
select is((select j::text ~ 'người khác' or j::text ~ 'thành viên' from ex), false, 'nothing of another login');
select is((select count(*)::integer from app.customer_data_exports e where e.customer_login_id = pg_temp.login((select visitor_u from fx)) and e.counts ? 'feedback'), 1,
  'the export is recorded with its counts');

-- 2. Deleting the account ---------------------------------------------------------------------------------------------
create temp table del as select pg_temp.call((select visitor_u from fx), format($q$select app.customer_delete_account(true, %L)$q$, (select t0 from fx) + interval '3 hours')) as j;
select is((select j ->> 'state' from del), 'deleted', 'the visitor deletes the account');
select is((select (j -> 'counts' ->> 'favourites') || '/' || (j -> 'counts' ->> 'feedback') from del), '2/1', 'the deletion counts the favourites and the feedback');
select is((select count(*)::integer from public.customer_feedback f where f.body = 'Góp ý của khách vãng lai'), 0, 'the feedback went with the login');
select is((select count(*)::integer from public.customer_favourites f join app.customer_logins l on l.id = f.customer_login_id where l.zalo_user_id = 'syn-zalo-321-v'), 0,
  'and the favourites');
select is(pg_temp.rows((select bystander_u from fx)), '2/1', 'another login keeps its own');
select is((select counts ? 'favourites' and counts ? 'feedback' from app.customer_login_erasures where tenant_id = (select tenant_a from fx)), true,
  'the erasure record names the counts, never the content');

-- 3. The owner's DSR export and deletion ------------------------------------------------------------------------------
insert into public.data_subject_requests (tenant_id, subject_type, subject_id, contact, request_type, received_at)
select tenant_a, 'customer', customer_j, 'mini_app', 'deletion', t0 from fx;
create temp table dsr as select id from public.data_subject_requests where subject_id = (select customer_j from fx);
create temp table dx as select pg_temp.call((select owner_u from fx), format($q$select public.dsr_export(%L)$q$, (select id from dsr))) as j;
select is((select (j -> 'counts' ->> 'favourites') || '/' || (j -> 'counts' ->> 'feedback') from dx), '2/1', 'the owner''s DSR export counts the joined customer''s favourites and feedback');
select is((select string_agg(f ->> 'text', ',') from dx, jsonb_array_elements(j -> 'feedback') f), 'Góp ý của thành viên', 'with the feedback''s text');
select is((select j::text ~ 'người khác' from dx), false, 'and nothing of another customer');
select is((select (counts ->> 'favourites') || '/' || (counts ->> 'feedback') from public.data_subject_request_actions where request_id = (select id from dsr) and action = 'export'),
  '2/1', 'the logged action holds the counts only');
select is((app.dsr_erase_customer((select id from dsr), (select owner_u from fx), (select t0 from fx) + interval '4 hours') ->> 'already_done') is distinct from 'true', true,
  'the owner carries out the deletion');
select is((select count(*)::integer from public.customer_feedback f where f.body = 'Góp ý của thành viên'), 0, 'the erased customer''s feedback is gone with their login');
select is(pg_temp.rows((select bystander_u from fx)), '2/1', 'another login still keeps its own');

select * from finish();
rollback;
