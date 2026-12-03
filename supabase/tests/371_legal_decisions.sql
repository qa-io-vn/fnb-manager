-- The publication gate (#282, migration legal_decisions): the tenant's legal decisions and app.loyalty_launch_check.
-- Techniques: a role matrix of who reads and writes the decisions (unlimited owner, store-limited owner, manager,
-- staff, viewer, publisher, a customer session, another tenant's owner, anon, service_role); equivalence partitions
-- and boundaries of each decision (the filing date: missing, 2023-12-31, 2024-01-01, today and tomorrow in Vietnam; the
-- officer's role: missing, 1, 40 and 41 characters, capitals, spaces, digits, a name); a decision table of the launch
-- check with one item turned red at a time from a green tenant (each decision pending, a programme pending, no open
-- programme, an ended one only, a store without a rail, a rail ended or not started yet, an inactive store, an
-- e-invoice status other than configured, the notice or the terms only drafted or retired); tenant isolation of the
-- check; and error guessing: no identifier in its answer, no execute for anyone but service_role, the tenant of a row
-- never moved, nothing deleted by an owner.
begin;
select plan(78);

create temp table fx as
select
  'ffffffff-ffff-4fff-8fff-000000037101'::uuid as tenant_a,
  'ffffffff-ffff-4fff-8fff-000000037102'::uuid as tenant_b,
  'ffffffff-ffff-4fff-8fff-000000037111'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000037112'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000037121'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000037122'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000037123'::uuid as store_a3,
  'ffffffff-ffff-4fff-8fff-000000037131'::uuid as store_b1,
  'eeeeeeee-eeee-4eee-8eee-000000037101'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000037102'::uuid as owner_a1_u,
  'eeeeeeee-eeee-4eee-8eee-000000037103'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000037104'::uuid as staff_u,
  'eeeeeeee-eeee-4eee-8eee-000000037105'::uuid as viewer_u,
  'eeeeeeee-eeee-4eee-8eee-000000037106'::uuid as publisher_u,
  'eeeeeeee-eeee-4eee-8eee-000000037107'::uuid as owner_b_u,
  'eeeeeeee-eeee-4eee-8eee-000000037108'::uuid as customer_u;
grant select on fx to authenticated, anon, service_role;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'legal-371-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.owner_u, '{}'::jsonb), (fx.owner_a1_u, '{}'::jsonb), (fx.manager_u, '{}'::jsonb), (fx.staff_u, '{}'::jsonb),
  (fx.viewer_u, '{}'::jsonb), (fx.publisher_u, '{}'::jsonb), (fx.owner_b_u, '{}'::jsonb),
  (fx.customer_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a))
) as u (id, meta);
insert into public.tenants (id, slug, name, country_code)
select tenant_a, 'legal-371-a', 'Synthetic tenant 371 A', 'VN' from fx union all
select tenant_b, 'legal-371-b', 'Synthetic tenant 371 B', 'VN' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'legal-371-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'legal-371-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, active, e_invoice_status)
select store_a1, tenant_a, account_a, 't371-a1', 'cn-1', 'Synthetic store A1', true, 'configured'::public.e_invoice_status from fx union all
select store_a2, tenant_a, account_a, 't371-a2', 'cn-2', 'Synthetic store A2', true, 'configured' from fx union all
select store_a3, tenant_a, account_a, 't371-a3', 'cn-3', 'Synthetic store A3', false, 'unknown' from fx union all
select store_b1, tenant_b, account_b, 't371-b1', 'cn-4', 'Synthetic store B1', true, 'configured' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, owner_a1_u, 'owner', array[store_a1] from fx union all
select tenant_a, manager_u, 'manager', null from fx union all
select tenant_a, staff_u, 'staff', array[store_a1] from fx union all
select tenant_a, viewer_u, 'viewer', null from fx union all
select tenant_a, publisher_u, 'publisher', null from fx union all
select tenant_b, owner_b_u, 'owner', null from fx;

-- The outcome of one statement as one caller: ok:<first column> or error:<SQLSTATE>; always rolled back.
create function pg_temp.as_caller(p_user uuid, p_role text, p_statement text)
returns text
language plpgsql
as $$
declare
  v_value text;
begin
  begin
    perform set_config('request.jwt.claims',
      case when p_user is null then jsonb_build_object('role', p_role) else jsonb_build_object('sub', p_user, 'role', p_role) end::text, true);
    perform set_config('role', p_role, true);
    execute p_statement into v_value;
    v_value := 'ok:' || coalesce(v_value, 'null');
    raise exception using errcode = 'P0099', message = v_value;
  exception when others then
    if sqlstate = 'P0099' then
      v_value := sqlerrm;
    else
      v_value := 'error:' || sqlstate;
    end if;
  end;
  return v_value;
end;
$$;
-- the same, kept
create function pg_temp.kept(p_user uuid, p_statement text)
returns text
language plpgsql
as $$
declare
  v_value text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  execute p_statement into v_value;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return 'ok:' || coalesce(v_value, 'null');
end;
$$;
create function pg_temp.a() returns uuid language sql as $$ select tenant_a from fx $$;
create function pg_temp.b() returns uuid language sql as $$ select tenant_b from fx $$;
create function pg_temp.user_of(p_name text) returns uuid language plpgsql as $$
declare v uuid;
begin
  execute format('select %I from fx', p_name) into v;
  return v;
end;
$$;
-- the launch check as one line: item=missing for each item, in order
create function pg_temp.check_line(p_tenant uuid) returns text language sql as $$
  select string_agg(c.item || '=' || c.missing, ',') from app.loyalty_launch_check(p_tenant) as c;
$$;
create function pg_temp.red(p_tenant uuid) returns text language sql as $$
  select coalesce(string_agg(c.item || '=' || c.missing, ',') filter (where not c.ready), '') from app.loyalty_launch_check(p_tenant) as c;
$$;

-- 1. Shape and privileges ----------------------------------------------------------------------------------------------

select ok((select relrowsecurity from pg_class where oid = 'public.legal_decisions'::regclass), 'legal_decisions has RLS');
select is(pg_temp.as_caller(null, 'anon', 'select count(*) from public.legal_decisions'), 'error:42501', 'anon reads nothing: no privilege');
select is(pg_temp.as_caller(null, 'anon', format('select count(*) from app.loyalty_launch_check(%L)', pg_temp.a())), 'error:42501', 'anon cannot run the launch check');
select is(pg_temp.as_caller(pg_temp.user_of('owner_u'), 'authenticated', format('select count(*) from app.loyalty_launch_check(%L)', pg_temp.a())), 'error:42501', 'an owner cannot run the launch check: it is the deploy job''s');
select is(pg_temp.as_caller(null, 'service_role', format('select count(*) from app.loyalty_launch_check(%L)', pg_temp.a())), 'ok:9', 'service_role runs it: nine items');
select ok(not has_function_privilege('authenticated', 'app.legal_decisions_guard()', 'execute') and not has_function_privilege('anon', 'app.legal_decisions_guard()', 'execute'), 'the guard is not callable by a session');

-- 2. Who writes and reads ----------------------------------------------------------------------------------------------

select is(pg_temp.as_caller(pg_temp.user_of(r.who), 'authenticated',
    format('insert into public.legal_decisions (tenant_id) values (%L) returning 1', pg_temp.a())),
  'error:42501', r.who || ' cannot record tenant A''s decisions')
from (values ('owner_a1_u'), ('manager_u'), ('staff_u'), ('viewer_u'), ('publisher_u'), ('owner_b_u'), ('customer_u')) as r (who);

select is(pg_temp.kept(pg_temp.user_of('owner_u'),
    format('insert into public.legal_decisions (tenant_id) values (%L) returning cross_border::text', pg_temp.a())),
  'ok:pending', 'the unlimited owner records them; every decision starts pending');
select is((select created_by from public.legal_decisions where tenant_id = pg_temp.a()), pg_temp.user_of('owner_u'), 'created_by is the owner');

select is(pg_temp.as_caller(pg_temp.user_of(r.who), 'authenticated', 'select count(*) from public.legal_decisions'),
  'ok:0', r.who || ' reads no decision of tenant A')
from (values ('owner_a1_u'), ('manager_u'), ('staff_u'), ('viewer_u'), ('publisher_u'), ('owner_b_u'), ('customer_u')) as r (who);
select is(pg_temp.as_caller(pg_temp.user_of('owner_u'), 'authenticated', 'select count(*) from public.legal_decisions'), 'ok:1', 'the owner reads them');

select is(pg_temp.as_caller(pg_temp.user_of(r.who), 'authenticated',
    'with u as (update public.legal_decisions set hosting_plan = ''pro'' returning 1) select count(*) from u'),
  'ok:0', r.who || ' changes nothing')
from (values ('owner_a1_u'), ('manager_u'), ('viewer_u'), ('owner_b_u')) as r (who);

select is(pg_temp.as_caller(pg_temp.user_of('owner_u'), 'authenticated',
    format('update public.legal_decisions set tenant_id = %L returning 1', pg_temp.b())), 'error:42501', 'the tenant of a row is not the owner''s to change');
select is(pg_temp.as_caller(pg_temp.user_of('owner_u'), 'authenticated',
    'update public.legal_decisions set created_by = null returning 1'), 'error:42501', 'nor is created_by');
select is(pg_temp.as_caller(pg_temp.user_of('owner_u'), 'authenticated',
    'delete from public.legal_decisions returning 1'), 'error:42501', 'an owner deletes nothing');
select is(pg_temp.as_caller(pg_temp.user_of('owner_b_u'), 'authenticated',
    format('insert into public.legal_decisions (tenant_id) values (%L) returning 1', pg_temp.b())), 'ok:1', 'tenant B''s owner records tenant B''s');

select is(pg_temp.kept(pg_temp.user_of('owner_u'),
    'update public.legal_decisions set hosting_plan = ''g4_recorded'' returning hosting_plan::text'), 'ok:g4_recorded', 'the owner records gate G4');
select is((select updated_by from public.legal_decisions where tenant_id = pg_temp.a()), pg_temp.user_of('owner_u'), 'updated_by is the owner');

-- 3. The decisions' rules ----------------------------------------------------------------------------------------------

select throws_ok(format('update public.legal_decisions set cross_border = ''dossier_filed'' where tenant_id = %L', pg_temp.a()), '23514', null, 'a filed dossier needs its date');
select throws_ok(format('update public.legal_decisions set cross_border = ''household_exemption'', cross_border_filed_on = date ''2026-01-02'' where tenant_id = %L', pg_temp.a()), '23514', null, 'an exemption has no filing date');
select throws_ok(format('update public.legal_decisions set cross_border = ''dossier_filed'', cross_border_filed_on = date ''2023-12-31'' where tenant_id = %L', pg_temp.a()), '23514', null, 'a filing before 2024 is refused');
select lives_ok(format('update public.legal_decisions set cross_border = ''dossier_filed'', cross_border_filed_on = date ''2024-01-01'' where tenant_id = %L', pg_temp.a()), 'a filing on 2024-01-01 is kept');
select lives_ok(format('update public.legal_decisions set cross_border_filed_on = (now() at time zone ''Asia/Ho_Chi_Minh'')::date where tenant_id = %L', pg_temp.a()), 'a filing today in Vietnam is kept');
select throws_ok(format('update public.legal_decisions set cross_border_filed_on = (now() at time zone ''Asia/Ho_Chi_Minh'')::date + 1 where tenant_id = %L', pg_temp.a()), '22023', null, 'a filing tomorrow is refused');
select lives_ok(format('update public.legal_decisions set cross_border = ''small_enterprise_deferral'', cross_border_filed_on = null where tenant_id = %L', pg_temp.a()), 'a deferral is kept without a date');

select throws_ok(format('update public.legal_decisions set dpo = ''appointed'' where tenant_id = %L', pg_temp.a()), '23514', null, 'an appointed officer needs a role');
select throws_ok(format('update public.legal_decisions set dpo = ''not_required'', dpo_role = ''owner'' where tenant_id = %L', pg_temp.a()), '23514', null, 'no role without an appointment');
select throws_ok(format('update public.legal_decisions set dpo = ''appointed'', dpo_role = %L where tenant_id = %L', r.role, pg_temp.a()), '23514', null, 'the role ' || r.label || ' is refused')
from (values ('Owner', 'with a capital'), ('data officer', 'with a space'), ('owner1', 'with a digit'), ('', 'empty'),
  ('nguyen_van_a@example.com', 'with an address'), (repeat('a', 41), 'of 41 characters')) as r (role, label);
select lives_ok(format('update public.legal_decisions set dpo = ''appointed'', dpo_role = %L where tenant_id = %L', r.role, pg_temp.a()), 'the role ' || r.label || ' is kept')
from (values ('o', 'of 1 character'), (repeat('a', 40), 'of 40 characters'), ('data_protection_officer', 'with underscores')) as r (role, label);

-- 4. The launch check --------------------------------------------------------------------------------------------------

-- tenant A, all pending but the decisions above: no programme, no rail, no document
update public.legal_decisions set cross_border = 'pending', dpo = 'pending', dpo_role = null, hosting_plan = 'pending' where tenant_id = pg_temp.a();
select is(pg_temp.check_line(pg_temp.a()),
  'programme_notification=1,cross_border=1,data_protection_officer=1,privacy_notice=1,programme_terms=1,active_stores=0,store_rails=2,store_einvoices=0,hosting_plan=1',
  'a new tenant: every item in order, the two active stores without a rail, the inactive one not counted');
select is(pg_temp.red(pg_temp.b()),
  'programme_notification=1,cross_border=1,data_protection_officer=1,privacy_notice=1,programme_terms=1,store_rails=1,hosting_plan=1', 'tenant B is red on its own items');

-- turn tenant A green
update public.legal_decisions set cross_border = 'household_exemption', dpo = 'not_required', hosting_plan = 'pro' where tenant_id = pg_temp.a();
insert into public.loyalty_programmes (id, tenant_id, name, starts_on, status, notification_decision, notification_basis)
values ('dddddddd-0000-4000-8000-000000037101', pg_temp.a(), 'Synthetic programme', date '2026-12-01', 'active', 'not_required', 'Synthetic basis: the owner''s confirmed legal read');
insert into public.coupon_rails (tenant_id, store_id, rail, active_from)
select tenant_a, s, 'pos_payment_discount', now() - interval '1 day' from fx, unnest(array[fx.store_a1, fx.store_a2]) as s;
insert into public.legal_documents (tenant_id, kind, version, title, body_markdown, status, published_at)
select tenant_a, k::public.legal_document_kind, 'v1', 'Synthetic', 'Synthetic text', 'published', now() from fx, unnest(array['privacy_notice', 'mini_app_terms']) as k;

select is(pg_temp.red(pg_temp.a()), '', 'tenant A is green');
select ok((select bool_and(ready) from app.loyalty_launch_check(pg_temp.a())), 'every item is ready');
select is(pg_temp.red(pg_temp.b()),
  'programme_notification=1,cross_border=1,data_protection_officer=1,privacy_notice=1,programme_terms=1,store_rails=1,hosting_plan=1', 'tenant A''s green rows make nothing of tenant B ready');
select ok((select bool_and(c.item in ('programme_notification', 'cross_border', 'data_protection_officer', 'privacy_notice', 'programme_terms', 'active_stores', 'store_rails', 'store_einvoices', 'hosting_plan'))
  from app.loyalty_launch_check(pg_temp.a()) as c), 'the answer names kinds only');
select is((select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod), ',' order by a.attnum)
  from pg_attribute a where a.attrelid = 'public.legal_decisions'::regclass and a.attnum > 0 and not a.attisdropped
    and a.attname not in ('tenant_id', 'created_by', 'updated_by')
    and format_type(a.atttypid, a.atttypmod) in ('text', 'character varying', 'jsonb')),
  'dpo_role:text', 'the only free text is the officer''s role, held to a role''s shape');

-- one item red at a time, each undone in a savepoint
create function pg_temp.red_after(p_change text) returns text language plpgsql as $$
declare
  v text;
begin
  begin
    execute p_change;
    v := pg_temp.red(pg_temp.a());
    raise exception using errcode = 'P0098', message = v;
  exception when sqlstate 'P0098' then
    v := sqlerrm;
  end;
  return v;
end;
$$;

select is(pg_temp.red_after(r.change), r.expected, r.label)
from (values
  ('update public.legal_decisions set cross_border = ''pending'', cross_border_filed_on = null where tenant_id = (select tenant_a from fx)', 'cross_border=1', 'the cross-border decision pending'),
  ('update public.legal_decisions set dpo = ''pending'' where tenant_id = (select tenant_a from fx)', 'data_protection_officer=1', 'the officer decision pending'),
  ('update public.legal_decisions set hosting_plan = ''pending'' where tenant_id = (select tenant_a from fx)', 'hosting_plan=1', 'the hosting plan pending'),
  ('delete from public.legal_decisions where tenant_id = (select tenant_a from fx)', 'cross_border=1,data_protection_officer=1,hosting_plan=1', 'no decisions recorded'),
  ('update public.loyalty_programmes set status = ''paused'' where tenant_id = (select tenant_a from fx)', '', 'a paused programme with its decision stays ready'),
  ('insert into public.loyalty_programmes (tenant_id, name, starts_on) select tenant_a, ''Second'', date ''2027-01-01'' from fx', 'programme_notification=1', 'a draft programme still pending'),
  ('update public.loyalty_programmes set status = ''ended'', ends_on = date ''2026-12-02'' where tenant_id = (select tenant_a from fx)', 'programme_notification=1', 'an ended programme only: no open programme'),
  ('update public.stores set e_invoice_status = ''not_configured'' where id = (select store_a2 from fx)', 'store_einvoices=1', 'a store whose e-invoices are not configured'),
  ('update public.stores set e_invoice_status = ''unknown'' where id in (select store_a1 from fx union all select store_a2 from fx)', 'store_einvoices=2', 'two stores whose status is unknown'),
  ('update public.stores set e_invoice_status = ''disabled'' where id = (select store_a3 from fx)', '', 'an inactive store does not count'),
  ('update public.stores set active = true where id = (select store_a3 from fx)', 'store_rails=1,store_einvoices=1', 'a store made active again counts'),
  ('update public.coupon_rails set active_until = now() - interval ''1 minute'' where store_id = (select store_a1 from fx)', 'store_rails=1', 'a store whose rail ended'),
  ('insert into public.coupon_rails (tenant_id, store_id, rail, active_from) select tenant_a, store_a2, ''crm_code_pool'', now() + interval ''1 day'' from fx', '', 'a switch tomorrow keeps today''s rail until then'),
  ('update public.coupon_rails set active_until = now() where store_id = (select store_a2 from fx); insert into public.coupon_rails (tenant_id, store_id, rail, active_from) select tenant_a, store_a2, ''crm_code_pool'', now() + interval ''1 day'' from fx', 'store_rails=1', 'a store whose only rail starts tomorrow'),
  ('update public.stores set active = false where tenant_id = (select tenant_a from fx)', 'active_stores=1', 'no active store'),
  ('update public.legal_documents set status = ''retired'', retired_at = now() where kind = ''privacy_notice'' and tenant_id = (select tenant_a from fx)', 'privacy_notice=1', 'the privacy notice retired'),
  ('delete from public.legal_documents where kind = ''mini_app_terms'' and tenant_id = (select tenant_a from fx)', 'programme_terms=1', 'the terms not published')
) as r (change, expected, label);

select is(pg_temp.red_after(
  format('insert into public.legal_documents (tenant_id, kind, version, title, body_markdown) values (%L, ''privacy_notice'', ''v2'', ''Draft'', ''Draft text''); update public.legal_documents set status = ''retired'', retired_at = now() where kind = ''privacy_notice'' and version = ''v1'' and tenant_id = %L', pg_temp.a(), pg_temp.a())),
  'privacy_notice=1', 'a notice only drafted is not published');
select is(pg_temp.red(pg_temp.a()), '', 'tenant A is green again after each change');
select is(pg_temp.check_line('00000000-0000-4000-8000-000000000371'),
  'programme_notification=1,cross_border=1,data_protection_officer=1,privacy_notice=1,programme_terms=1,active_stores=1,store_rails=0,store_einvoices=0,hosting_plan=1',
  'an unknown tenant is red, not an error');

select * from finish();
rollback;
