-- S13 "Tạo mã": promo codes made by managers (migration manager_offers, ADR-075; GA-067, GA-135; the C13 claim
-- unchanged, ADR-074).
-- Techniques: security testing of the code's secrecy (the code answered once, by its creation; kept only as the keyed
-- hash; never in the list, a refusal, the customer's offers or any column afterwards; neither the text nor the hash in
-- S13's answers); boundary value analysis of the code (3, 4, 32, 33 characters), the label (0, 1, 80, 81), the total
-- limit (0, 1, 1,000,000, 1,000,001), the per-login limit (0, 1, 100, 101) and the window's end (now, a second later,
-- equal to or before the start); equivalence partitioning of the code's text (spaces and hyphens, a Vietnamese mark,
-- another character, a number) and of the instants (with and without an offset); a statistical check of the codes the
-- server makes (8 characters of the 31, distinct); use cases of a code's states in the list (live, scheduled, used up,
-- ended, off) and of its claims; the duplicate (the same code in other spelling); the codes' write limit; the newest
-- 50 codes listed with the total.
begin;
select plan(59);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000031701'::uuid as tenant_a,
  'cccccccc-cccc-4ccc-8ccc-000000031701'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000031701'::uuid as store_a1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031701'::uuid as brand_a,
  '99999999-9999-4999-8999-000000031701'::uuid as app_a,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000031711'::uuid as offer,
  'aaaaaaaa-aaaa-4aaa-8aaa-000000031712'::uuid as other_offer,
  'eeeeeeee-eeee-4eee-8eee-000000031701'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000031702'::uuid as manager_u,
  'eeeeeeee-eeee-4eee-8eee-000000031711'::uuid as cust1_u,
  'eeeeeeee-eeee-4eee-8eee-000000031712'::uuid as cust2_u;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'offers-317-' || right(u.id::text, 4) || '@example.com',
  case when u.customer then jsonb_build_object('kind', 'customer', 'tenant_id', fx.tenant_a) else '{}'::jsonb end
from fx cross join lateral (values (fx.owner_u, false), (fx.manager_u, false), (fx.cust1_u, true), (fx.cust2_u, true)) as u (id, customer);
insert into public.tenants (id, slug, name) select tenant_a, 'offers-317-a', 'Offers 317 A' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'offers-317-a', 'Synthetic account A' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select store_a1, tenant_a, account_a, 'o317-a1', 'of17-1', 'Synthetic store A1' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, manager_u, 'manager'::public.tenant_role, null::uuid[] from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1] from fx;
insert into public.zalo_apps (id, tenant_id, brand_id, external_id, secret_name, status)
select app_a, tenant_a, brand_a, 'synthetic-317-app-a', 'ZALO_APP_SECRET_BRAND_1', 'active' from fx;
insert into app.customer_logins (tenant_id, zalo_app_id, zalo_user_id, user_id)
select tenant_a, app_a, 'syn-zalo-317-' || right(u::text, 2), u from fx, unnest(array[cust1_u, cust2_u]) u;
insert into public.coupons (id, tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, status)
select offer, tenant_a, brand_a, 'welcome', 'Mừng bạn mới', 'amount_off'::public.coupon_reward_kind, 5000, 20000, 'active'::public.coupon_status from fx union all
select other_offer, tenant_a, brand_a, 'other', 'Ưu đãi khác', 'amount_off', 5000, 20000, 'active' from fx;

-- the codes' write limit is lifted, except in section 6 (pgtap:170 pins the real one)
update app.code_attempt_policies set caller_max = 1000, scope_max = 10000 where endpoint = 'manager_promo_code';

-- Helpers: instants in +07; a code made by the manager on 2026-12-01 09:00 unless said; JSON or {"error": SQLSTATE}.
create function pg_temp.at(p_text text) returns timestamptz language sql immutable as $$ select (p_text || '+07')::timestamptz $$;
create function pg_temp.call(p_user uuid, p_sql text) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated',
    'app_metadata', coalesce((select jsonb_build_object('kind', 'customer', 'tenant_id', l.tenant_id) from app.customer_logins l where l.user_id = p_user), '{}'::jsonb))::text, true);
  begin
    execute p_sql into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
create function pg_temp.make(p_body jsonb, p_at text default '2026-12-01 09:00', p_offer uuid default null) returns jsonb language sql as $$
  select pg_temp.call((select manager_u from fx), format('select app.manager_create_promo_code(%L, %L::jsonb, %L)',
    coalesce(p_offer, (select offer from fx)), p_body, pg_temp.at(p_at)));
$$;
create function pg_temp.outcome(p_body jsonb) returns text language sql as $$
  select case when a ? 'error' then 'error:' || (a ->> 'error') when a ->> 'state' = 'created' then 'created'
    else (a ->> 'refusal') || ':' || coalesce(a ->> 'field', '-') end
  from (select pg_temp.make(p_body) as a) x;
$$;
create function pg_temp.list(p_at text default '2026-12-01 09:30') returns jsonb language sql as $$
  select pg_temp.call((select owner_u from fx), format('select app.manager_offers(%L, %L)', (select store_a1 from fx), pg_temp.at(p_at)));
$$;
create function pg_temp.claim(p_user uuid, p_code text, p_at text) returns jsonb language sql as $$
  select pg_temp.call(p_user, format('select app.customer_claim_code(%L, %L)', p_code, pg_temp.at(p_at)));
$$;
create temp table made (name text primary key, a jsonb);

-- 1. A typed code: answered once, kept as its keyed hash -------------------------------------------------------------------

insert into made select 'typed', pg_temp.make('{"code": " chao-ban ", "label": "Mừng bạn mới", "total_limit": 2, "per_login_limit": 1}');
select is((select a ->> 'code' from made where name = 'typed'), 'CHAOBAN', 'the creation answers the code as customers type it: upper case, no spaces or hyphens');
select is((select (a -> 'promo') - 'id' - 'created_at' from made where name = 'typed'),
  jsonb_build_object('label', 'Mừng bạn mới', 'starts_at', null, 'ends_at', null, 'total_limit', 2, 'per_login_limit', 1, 'claimed', 0, 'active', true, 'state', 'live'),
  'and the code as the list shows it: its label, window, limits, claims and state');
select is((select p.code_hash from public.promo_codes p where p.id = (select (a -> 'promo' ->> 'id')::uuid from made where name = 'typed')),
  (select app.promo_code_hash(tenant_a, brand_a, 'CHAOBAN') from fx), 'the row keeps the HMAC under the tenant''s key');
select is((select count(*)::integer from public.promo_codes p where row_to_json(p)::text ~* 'chao.?ban'), 0, 'no column of the row holds the code');
select is((select p.created_by from public.promo_codes p where p.id = (select (a -> 'promo' ->> 'id')::uuid from made where name = 'typed')),
  (select manager_u from fx), 'the row names its maker');

-- 2. Codes made by the server ----------------------------------------------------------------------------------------------

insert into made select 'gen' || n, pg_temp.make(jsonb_build_object('label', 'Mã ' || n)) from generate_series(1, 20) n;
select is((select count(*)::integer from made where name like 'gen%' and a ->> 'code' ~ '^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$'), 20,
  'twenty codes made by the server are 8 characters of the 31 (no I, L, O, 0 or 1)');
select is((select count(distinct a ->> 'code')::integer from made where name like 'gen%'), 20, 'and all different');
select is(app.promo_code_normalize((select a ->> 'code' from made where name = 'gen1')), (select a ->> 'code' from made where name = 'gen1'),
  'a code the server makes is already in the form customers'' codes are read in');
select is((select pg_temp.claim(cust1_u, lower((select a ->> 'code' from made where name = 'gen1')), '2026-12-01 09:05') ->> 'state' from fx), 'claimed',
  'a customer claims a code the server made, typed in lower case');

-- 3. Never read back ------------------------------------------------------------------------------------------------------

create temp table secrets as
select a ->> 'code' as code, p.code_hash
from made m join public.promo_codes p on p.id = (m.a -> 'promo' ->> 'id')::uuid;
select is((select count(*)::integer from secrets), 21, 'twenty-one codes made');
select is((select count(*)::integer from secrets s where strpos(pg_temp.list()::text, s.code) > 0), 0, 'S13''s list holds none of the codes');
select is((select count(*)::integer from secrets s where strpos(pg_temp.list()::text, s.code_hash) > 0), 0, 'nor their hashes');
select is((select count(*)::integer from secrets s, fx where strpos(pg_temp.call(fx.cust1_u, format('select app.customer_offers(null, %L)', pg_temp.at('2026-12-01 09:06')))::text, s.code) > 0),
  0, 'the customer''s offers hold no code either, the claimed one included');
select is((select count(*)::integer from secrets s, fx where strpos(pg_temp.call(fx.manager_u, format('select app.manager_switch_offer(%L, true, %L)', fx.offer,
  pg_temp.at('2026-12-01 09:07')))::text, s.code) > 0), 0, 'nor a switch''s answer');
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'app') and p.proname ~ '^(manager_|promo_code_refused$|offer_refused$)' and p.prosrc ~ '''code_hash'''), 0,
  'no manager function names a code_hash key in what it answers');

-- 4. The fields (boundaries and classes) ---------------------------------------------------------------------------------

select is(pg_temp.outcome(jsonb_build_object('code', c, 'label', 'Mẫu')), r, format('the code %s: %s', c, r))
from (values ('ABC', 'invalid:code'), ('ABCD', 'created'), (repeat('Z', 32), 'created'), (repeat('Y', 33), 'invalid:code'),
  ('chào', 'invalid:code'), ('CHAO_BAN', 'invalid:code'), ('chao ban', 'duplicate:code'), ('Chao-Ban', 'duplicate:code')) v (c, r);
select is(pg_temp.outcome('{"code": 12345, "label": "Mẫu"}'), 'invalid:code', 'a code given as a number is refused');
select is(pg_temp.outcome(jsonb_build_object('label', l)), r, format('a label of %s characters: %s', char_length(l), r))
from (values ('', 'invalid:label'), ('  ', 'invalid:label'), ('A', 'created'), (repeat('ơ', 80), 'created'), (repeat('ơ', 81), 'invalid:label'),
  (E'Một\nhai', 'invalid:label')) v (l, r);
select is(pg_temp.outcome('{}'), 'invalid:label', 'a code without a label is refused');
select is(pg_temp.outcome(jsonb_build_object('label', 'Mẫu', 'total_limit', n)), r, format('a total of %s: %s', n, r))
from (values (0, 'invalid:total_limit'), (1, 'created'), (1000000, 'created'), (1000001, 'invalid:total_limit')) v (n, r);
select is(pg_temp.outcome(jsonb_build_object('label', 'Mẫu', 'per_login_limit', n)), r, format('%s a login: %s', n, r))
from (values (0, 'invalid:per_login_limit'), (1, 'created'), (100, 'created'), (101, 'invalid:per_login_limit')) v (n, r);
select is(pg_temp.make('{"label": "Mặc định"}') -> 'promo' ->> 'per_login_limit', '1', 'once a login unless said');
select is(pg_temp.outcome(jsonb_build_object('label', 'Mẫu', 'starts_at', s, 'ends_at', e)), r, format('from %s to %s: %s', s, e, r))
from (values (null::text, '2026-12-01T09:00:00+07:00', 'dates:ends_at'), (null, '2026-12-01T09:00:01+07:00', 'created'),
  ('2026-12-05T00:00:00+07:00', '2026-12-05T00:00:00+07:00', 'dates:ends_at'), ('2026-12-05T00:00:00+07:00', '2026-12-04T23:00:00+07:00', 'dates:ends_at'),
  ('2026-12-05 00:00', null, 'invalid:starts_at'), (null, '2026-12-31', 'invalid:ends_at'), ('2026-12-05T00:00:00Z', '2026-12-06T00:00:00Z', 'created')) v (s, e, r);

-- 5. A code's states in the list ----------------------------------------------------------------------------------------

insert into made select 'scheduled', pg_temp.make('{"label": "Sắp tới", "starts_at": "2026-12-05T00:00:00+07:00"}');
insert into made select 'short', pg_temp.make('{"label": "Hết giờ", "ends_at": "2026-12-01T10:00:00+07:00"}');
create function pg_temp.code_state(p_name text, p_at text) returns text language sql as $$
  select c ->> 'state' from jsonb_array_elements(pg_temp.list(p_at) -> 'offers') o, jsonb_array_elements(o -> 'codes') c
  where c ->> 'id' = (select a -> 'promo' ->> 'id' from made where name = p_name);
$$;
select is(pg_temp.code_state('scheduled', '2026-12-04 23:59:59'), 'scheduled', 'a code before its start is scheduled');
select is(pg_temp.code_state('scheduled', '2026-12-05 00:00:00'), 'live', 'and live from its start');
select is(pg_temp.code_state('short', '2026-12-01 09:59:59'), 'live', 'a code is live a second before its end');
select is(pg_temp.code_state('short', '2026-12-01 10:00:00'), 'ended', 'and ended at its end');
-- the typed code allows 2 claims in all: the first customer, then the second
select is((select array[pg_temp.claim(cust1_u, 'CHAOBAN', '2026-12-01 09:10') ->> 'state', pg_temp.claim(cust2_u, 'CHAOBAN', '2026-12-01 09:11') ->> 'state'] from fx),
  array['claimed', 'claimed'], 'two customers claim the typed code');
select is(pg_temp.code_state('typed', '2026-12-01 09:12'), 'used_up', 'then it is used up');
select is((select c ->> 'claimed' from jsonb_array_elements(pg_temp.list('2026-12-01 09:12') -> 'offers') o, jsonb_array_elements(o -> 'codes') c
  where c ->> 'id' = (select a -> 'promo' ->> 'id' from made where name = 'typed')), '2', 'with its claims counted');
update public.promo_codes set active = false where id = (select (a -> 'promo' ->> 'id')::uuid from made where name = 'gen2');
select is(pg_temp.code_state('gen2', '2026-12-01 09:13'), 'off', 'a code switched off reads off');

-- 6. The newest 50, the total, and the write limit -------------------------------------------------------------------------

insert into made select 'other' || n, pg_temp.make(jsonb_build_object('label', 'Khác ' || n), '2026-12-01 09:00', other_offer) from fx, generate_series(1, 51) n;
select is((select array[jsonb_array_length(o -> 'codes'), (o ->> 'codes_total')::integer] from jsonb_array_elements(pg_temp.list() -> 'offers') o, fx
  where (o ->> 'id')::uuid = fx.other_offer), array[50, 51], 'an offer lists its newest 50 codes and counts them all');
update app.code_attempt_policies set caller_max = 2, scope_max = 3 where endpoint = 'manager_promo_code';
delete from app.code_attempts where endpoint = 'manager_promo_code';
select is((select array[pg_temp.make('{"label": "Một"}', '2026-12-01 11:00:01') ->> 'state', pg_temp.make('{"label": "Hai"}', '2026-12-01 11:00:02') ->> 'state']),
  array['created', 'created'], 'two codes of a caller are made, the second reaching the limit');
select is(pg_temp.make('{"label": "Ba"}', '2026-12-01 11:00:03') - 'retry_at',
  jsonb_build_object('state', 'refused', 'refusal', 'rate_limited', 'field', null, 'replayed', false, 'code', null, 'promo', null),
  'the third is refused, without a code');
select is((pg_temp.make('{"label": "Ba"}', '2026-12-01 11:00:03') ->> 'retry_at')::timestamptz, pg_temp.at('2026-12-01 11:15:02'),
  'until 15 minutes after the code that reached the limit');

select * from finish();
rollback;
