-- Web ordering, phase 2D (migration web_guest_legal): the privacy notice an ordering session reads.
-- Techniques: equivalence partitions of the caller (web guest of an active origin, web guest of an inactive origin,
-- Mini App customer, tenant member, no session) and of the documents (published privacy notice in two languages, a
-- draft notice, a published Mini App terms text, another tenant's notice); the grants of the function (anon refused,
-- authenticated allowed).
begin;
select plan(14);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000038001'::uuid as tenant_a,
  'dddddddd-dddd-4ddd-8ddd-000000038002'::uuid as tenant_b,
  'cccccccc-cccc-4ccc-8ccc-000000038001'::uuid as account_a,
  'cccccccc-cccc-4ccc-8ccc-000000038002'::uuid as account_b,
  'ffffffff-ffff-4fff-8fff-000000038001'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000038002'::uuid as store_b1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000038001'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000038002'::uuid as brand_b,
  '99999999-9999-4999-8999-000000038001'::uuid as app_a,
  '55555555-5555-4555-8555-000000038001'::uuid as origin_a,
  '55555555-5555-4555-8555-000000038002'::uuid as origin_a_off,
  '55555555-5555-4555-8555-000000038003'::uuid as origin_b,
  'eeeeeeee-eeee-4eee-8eee-000000038001'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000038002'::uuid as zalo_u,
  'eeeeeeee-eeee-4eee-8eee-000000038003'::uuid as guest_u,
  'eeeeeeee-eeee-4eee-8eee-000000038004'::uuid as guest_off_u,
  'eeeeeeee-eeee-4eee-8eee-000000038005'::uuid as guest_b_u;

insert into public.tenants (id, slug, name)
select tenant_a, 'web-380-a', 'Synthetic entity A' from fx union all
select tenant_b, 'web-380-b', 'Synthetic entity B' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'web-380-a', 'Synthetic account A' from fx union all
select account_b, tenant_b, 'mock', 'web-380-b', 'Synthetic account B' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_a1, tenant_a, account_a, 'w380-a1', 'wa380-1', 'Synthetic store A1' from fx union all
select store_b1, tenant_b, account_b, 'w380-b1', 'wb380-1', 'Synthetic store B1' from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1] from fx union all
select brand_b, tenant_b, 'brand-1', 'Synthetic brand B', array[store_b1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-380-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.web_order_origins (id, tenant_id, brand_id, origin, modes, active)
select origin_a, tenant_a, brand_a, 'https://order.brand-a-380.test', array['delivery'], true from fx union all
select origin_a_off, tenant_a, brand_a, 'https://old.brand-a-380.test', array['delivery'], false from fx union all
select origin_b, tenant_b, brand_b, 'https://order.brand-b-380.test', array['delivery'], true from fx;
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status, published_at)
select tenant_a, 'privacy_notice'::public.legal_document_kind, 'en', 'pn-380', 'Privacy notice', 'Placeholder text.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07' from fx union all
select tenant_a, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-380', 'Thông báo bảo mật', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07' from fx union all
select tenant_a, 'mini_app_terms'::public.legal_document_kind, 'vi', 'mt-380', 'Điều khoản', 'Văn bản giữ chỗ.', 'published'::public.legal_document_status, timestamptz '2026-11-01 00:00+07' from fx;
-- a newer draft of the notice is not shown until it is published
insert into public.legal_documents (tenant_id, kind, language, version, title, body_markdown, status)
select tenant_a, 'privacy_notice'::public.legal_document_kind, 'vi', 'pn-380-next', 'Bản nháp', 'Bản nháp.', 'draft'::public.legal_document_status from fx;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'web-380-' || right(u.id::text, 4) || '@example.com', u.meta
from fx cross join lateral (values
  (fx.owner_u, '{}'::jsonb),
  (fx.zalo_u, jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a)),
  (fx.guest_u, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null)),
  (fx.guest_off_u, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_a, 'brand_id', fx.brand_a, 'customer_id', null)),
  (fx.guest_b_u, jsonb_build_object('kind', 'customer', 'channel', 'web', 'tenant_id', fx.tenant_b, 'brand_id', fx.brand_b, 'customer_id', null))
) as u (id, meta);
insert into public.tenant_members (tenant_id, user_id, role) select tenant_a, owner_u, 'owner'::public.tenant_role from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id) select tenant_a, app_a, 'syn-zalo-380-1', zalo_u from fx;
insert into app.customer_logins (tenant_id, channel, web_origin_id, user_id, device_key_hash, gate_delivery_at)
select tenant_a, 'web', origin_a, guest_u, sha256('device-380-a'::bytea), now() from fx union all
select tenant_a, 'web', origin_a_off, guest_off_u, sha256('device-380-off'::bytea), now() from fx union all
select tenant_b, 'web', origin_b, guest_b_u, sha256('device-380-b'::bytea), now() from fx;

create function pg_temp.call(p_user uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', case when p_user is null then '' else jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', (select u.raw_app_meta_data from auth.users u where u.id = p_user))::text end, true);
  begin
    execute p_sql into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;

-- 1. A web guest of an active origin: its tenant's published notice, Vietnamese first, and nothing else
select is((pg_temp.call((select guest_u from fx), 'select app.customer_ordering_legal()')) ->> 'policy_version', 'pn-380',
  'a web guest reads the version of its tenant''s published privacy notice');
select is((select string_agg(d ->> 'kind' || ':' || (d ->> 'language') || ':' || (d ->> 'version'), ',')
  from jsonb_array_elements(pg_temp.call((select guest_u from fx), 'select app.customer_ordering_legal()') -> 'documents') d),
  'privacy_notice:vi:pn-380,privacy_notice:en:pn-380',
  'the documents are the published notice in each language, Vietnamese first: no draft, no Mini App terms');
select is((pg_temp.call((select guest_u from fx), 'select app.customer_ordering_legal()')) ->> 'entity_name', 'Synthetic entity A',
  'the legal entity is the guest''s tenant');
select is((select string_agg(k, ',' order by k)
  from jsonb_object_keys(pg_temp.call((select guest_u from fx), 'select app.customer_ordering_legal()')) k),
  'documents,entity_name,policy_version', 'the answer carries the legal texts only (no stores, no Wi-Fi, no programme)');
select is((select string_agg(k, ',' order by k)
  from jsonb_object_keys(pg_temp.call((select guest_u from fx), 'select app.customer_ordering_legal()') -> 'documents' -> 0) k),
  'body_markdown,kind,language,published_at,title,version', 'a document carries its text, title, version and publication time');

-- 2. A Mini App customer reads the same texts
select is((pg_temp.call((select zalo_u from fx), 'select app.customer_ordering_legal()')) ->> 'policy_version', 'pn-380',
  'a Mini App customer reads the same version');

-- 3. Another tenant's guest: its own tenant's (none published: no version, no documents)
select is((pg_temp.call((select guest_b_u from fx), 'select app.customer_ordering_legal()')) -> 'policy_version', 'null'::jsonb,
  'a guest of a tenant without a published notice reads no version (never another tenant''s)');
select is((pg_temp.call((select guest_b_u from fx), 'select app.customer_ordering_legal()')) -> 'documents', '[]'::jsonb,
  'and no document');
select is((pg_temp.call((select guest_b_u from fx), 'select app.customer_ordering_legal()')) ->> 'entity_name', 'Synthetic entity B',
  'its legal entity is its own tenant');

-- 4. Refused: a guest of an inactive origin, a tenant member, no session
select is((pg_temp.call((select guest_off_u from fx), 'select app.customer_ordering_legal()')) ->> 'error', '42501',
  'a web guest of an inactive origin is refused 42501');
select is((pg_temp.call((select owner_u from fx), 'select app.customer_ordering_legal()')) ->> 'error', '42501',
  'a tenant member is refused 42501');
select is((pg_temp.call(null, 'select app.customer_ordering_legal()')) ->> 'error', '42501',
  'without a session it is refused 42501');

-- 5. Grants: the RPC for authenticated only; the core for no API role
select ok(has_function_privilege('authenticated', 'public.customer_ordering_legal()', 'execute')
  and not has_function_privilege('anon', 'public.customer_ordering_legal()', 'execute'),
  'public.customer_ordering_legal is for authenticated, not anon');
select ok(not has_function_privilege('authenticated', 'app.customer_ordering_legal()', 'execute')
  and not has_function_privilege('anon', 'app.customer_ordering_legal()', 'execute'),
  'app.customer_ordering_legal is for no API role');

select * from finish();
rollback;
