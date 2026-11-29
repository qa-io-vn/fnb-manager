-- S13 "+ Tạo ưu đãi mới": the draft a manager saves, field by field (migration manager_offers, ADR-075; GA-135).
-- Techniques: boundary value analysis of every number and text of the form (percent 0, 1, 50, 51, 100, 101 against
-- the legal cap of 50 %; an amount at and one đồng above half its minimum bill; the percent cap, the minimum bill,
-- the voucher's days and the per-customer limit at their ends; the name at 0, 1, 120, 121 characters and the
-- description at 500 and 501; the window's one minute, its equal ends, 24:00 and malformed times; the last day before
-- today, today, before the first day); equivalence partitioning of the kinds, of the items (a gift needs them, another
-- brand's, more than 50, repeated, excluded and given at once) and of malformed values (text for a number, a fraction,
-- an impossible date); use cases of the saved draft (what is stored, its JSON, never approved whoever saves it) and of
-- the request id (a second tap answers the first draft, from another manager too); error guessing of the refusal's
-- field (each refusal names the field the form marks).
begin;
select plan(88);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000031501'::uuid as tenant_a,
  'cccccccc-cccc-4ccc-8ccc-000000031501'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-000000031501'::uuid as store_a1,
  'ffffffff-ffff-4fff-8fff-000000031502'::uuid as store_a2,
  'ffffffff-ffff-4fff-8fff-000000031503'::uuid as store_c1,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031501'::uuid as brand_a,
  'bbbbbbbb-bbbb-4bbb-8bbb-000000031503'::uuid as brand_c,
  'eeeeeeee-eeee-4eee-8eee-000000031501'::uuid as owner_u,
  'eeeeeeee-eeee-4eee-8eee-000000031502'::uuid as manager_u;

create temp table ids (name text primary key, id uuid not null);
insert into ids values
  ('cat', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031551'), ('cat_c', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031552'),
  ('coffee', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031501'), ('cake', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031502'), ('tea_c', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031503');
create function pg_temp.id(p_name text) returns uuid language sql stable as $$ select id from ids where name = p_name $$;

insert into auth.users (id, instance_id, aud, role, email)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'offers-315-' || right(u.id::text, 4) || '@example.com'
from fx cross join lateral (values (fx.owner_u), (fx.manager_u)) as u (id);
insert into public.tenants (id, slug, name) select tenant_a, 'offers-315-a', 'Offers 315 A' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_a, tenant_a, 'mock', 'offers-315-a', 'Synthetic account A' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name)
select s.id, fx.tenant_a, fx.account_a, s.ext, s.code, s.name
from fx cross join lateral (values
  (fx.store_a1, 'o315-a1', 'of15-1', 'Synthetic store A1'), (fx.store_a2, 'o315-a2', 'of15-2', 'Synthetic store A2'),
  (fx.store_c1, 'o315-c1', 'of15-3', 'Synthetic store C1')
) as s (id, ext, code, name);
insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select tenant_a, owner_u, 'owner'::public.tenant_role, null::uuid[] from fx union all
select tenant_a, manager_u, 'manager', null from fx;
insert into public.staff_roster (tenant_id, display_name, role, store_ids, status, user_id, paired_at)
select tenant_a, 'Quản lý mẫu', 'manager'::public.tenant_role, null::uuid[], 'active', manager_u, now() from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids)
select brand_a, tenant_a, 'brand-1', 'Synthetic brand A', array[store_a1, store_a2] from fx union all
select brand_c, tenant_a, 'brand-2', 'Synthetic brand C', array[store_c1] from fx;
insert into public.menu_categories (id, tenant_id, brand_id, name, sort_order)
select pg_temp.id('cat'), tenant_a, brand_a, 'Đồ uống', 10 from fx union all
select pg_temp.id('cat_c'), tenant_a, brand_c, 'Trà', 10 from fx;
insert into public.menu_items (id, tenant_id, brand_id, category_id, name)
select pg_temp.id('coffee'), tenant_a, brand_a, pg_temp.id('cat'), 'Cà phê' from fx union all
select pg_temp.id('cake'), tenant_a, brand_a, pg_temp.id('cat'), 'Bánh' from fx union all
select pg_temp.id('tea_c'), tenant_a, brand_c, pg_temp.id('cat_c'), 'Trà C' from fx;

-- the write limit is not what this file tests (pgtap:314 does): lifted in this transaction
update app.code_attempt_policies set caller_max = 1000, scope_max = 10000 where endpoint = 'manager_offer_write';

-- A draft saved by a caller on 2026-12-01 09:00 (+07) with a fresh request id unless one is given; JSON or {"error": SQLSTATE}.
create function pg_temp.draft(p_body jsonb, p_user text default 'owner') returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', case p_user when 'owner' then (select owner_u from fx) else (select manager_u from fx) end,
    'role', 'authenticated')::text, true);
  begin
    select app.manager_create_offer((select store_a1 from fx), jsonb_build_object('request_id', gen_random_uuid()) || p_body,
      '2026-12-01 09:00+07') into v;
  exception when others then
    v := jsonb_build_object('error', sqlstate);
  end;
  perform set_config('request.jwt.claims', '', true);
  return v;
end;
$$;
-- the outcome in short: created, or the refusal and its field
create function pg_temp.outcome(p_body jsonb) returns text language sql as $$
  select case when a ? 'error' then 'error:' || (a ->> 'error') when a ->> 'state' = 'created' then 'created'
    else (a ->> 'refusal') || ':' || coalesce(a ->> 'field', '-') end
  from (select pg_temp.draft(p_body) as a) x;
$$;
create function pg_temp.base(p_kind text) returns jsonb language sql stable as $$
  select case p_kind
    when 'percent_off' then '{"kind": "percent_off", "name": "Giảm phần trăm", "percent": 20}'::jsonb
    when 'amount_off' then '{"kind": "amount_off", "name": "Giảm tiền", "amount": 5000, "min_bill": 20000}'::jsonb
    when 'free_item' then jsonb_build_object('kind', 'free_item', 'name', 'Tặng bánh', 'items', jsonb_build_array(pg_temp.id('cake')))
    else jsonb_build_object('kind', 'free_upgrade', 'name', 'Lên cỡ', 'items', jsonb_build_array(pg_temp.id('coffee')))
  end;
$$;

-- 1. The kinds (equivalence classes) ------------------------------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.base(k)), 'created', format('a %s draft with its required fields is saved', k))
from unnest(array['free_item', 'free_upgrade', 'percent_off', 'amount_off']) k;
select is(pg_temp.outcome(pg_temp.base('amount_off') || '{"kind": "cash_back"}'), 'invalid:kind', 'an unknown kind is refused on kind');
select is(pg_temp.outcome(pg_temp.base('amount_off') - 'kind'), 'invalid:kind', 'a draft without a kind is refused on kind');

-- 2. The percent against the legal cap (boundaries) ---------------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.base('percent_off') || jsonb_build_object('percent', p)), r, format('percent %s: %s', p, r))
from (values (0, 'invalid:percent'), (1, 'created'), (50, 'created'), (51, 'cap:percent'), (100, 'cap:percent'), (101, 'invalid:percent')) v (p, r);
select is(pg_temp.outcome(pg_temp.base('percent_off') || '{"percent": 12.5}'), 'invalid:percent', 'a percent is a whole number');
select is(pg_temp.outcome(pg_temp.base('percent_off') || '{"percent": "20"}'), 'invalid:percent', 'a percent is a number, not a text');
select is(pg_temp.outcome(pg_temp.base('percent_off') - 'percent'), 'invalid:percent', 'a percent-off names its percent');
select is(pg_temp.outcome(pg_temp.base('percent_off') || jsonb_build_object('max_amount', m)), r, format('the percent''s cap %s: %s', m, r))
from (values (0, 'invalid:max_amount'), (1, 'created'), (100000000, 'created'), (100000001, 'invalid:max_amount')) v (m, r);

-- 3. An amount against half its minimum bill (boundaries) -----------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.base('amount_off') || jsonb_build_object('amount', a, 'min_bill', b)), r, format('amount %s on a bill of %s: %s', a, b, r))
from (values (10000, 20000, 'created'), (10001, 20000, 'cap:amount'), (5000, 0, 'min_bill_required:min_bill'), (0, 20000, 'invalid:amount'),
  (50000000, 100000000, 'created'), (100000001, 100000000, 'invalid:amount'), (5000, 100000001, 'invalid:min_bill'), (5000, -1, 'invalid:min_bill')) v (a, b, r);
select is(pg_temp.outcome(pg_temp.base('amount_off') - 'min_bill'), 'min_bill_required:min_bill', 'an amount off without a minimum bill is refused on it');
select is(pg_temp.outcome(pg_temp.base('amount_off') || '{"min_bill": 20000.5}'), 'invalid:min_bill', 'a minimum bill is whole đồng');

-- 4. The name and the description (boundaries) --------------------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.base('amount_off') || jsonb_build_object('name', n)), r, format('a name of %s characters: %s', char_length(n), r))
from (values ('', 'invalid:name'), ('   ', 'invalid:name'), ('A', 'created'), (repeat('ư', 120), 'created'), (repeat('ư', 121), 'invalid:name')) v (n, r);
select is(pg_temp.outcome(pg_temp.base('amount_off') || jsonb_build_object('name', E'Giảm\tgiá')), 'invalid:name', 'a name with a control character is refused');
select is(pg_temp.draft(pg_temp.base('amount_off') || '{"name": "  Giảm 5.000đ  "}') -> 'offer' ->> 'name', 'Giảm 5.000đ', 'the name is kept trimmed');
select is(pg_temp.outcome(pg_temp.base('amount_off') || jsonb_build_object('description', d)), r, format('a description of %s characters: %s', char_length(d), r))
from (values (repeat('a', 500), 'created'), (repeat('a', 501), 'invalid:description'), (E'Dòng một\nDòng hai', 'created'), (E'Một\tHai', 'invalid:description')) v (d, r);
select is(pg_temp.draft(pg_temp.base('amount_off') || '{"description": "   "}') -> 'offer' -> 'description', 'null'::jsonb, 'a blank description is none');

-- 5. The items (equivalence classes and the 50 limit) -------------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.base('free_item') - 'items'), 'items_required:items', 'a gift names its items');
select is(pg_temp.outcome(pg_temp.base('free_upgrade') || '{"items": []}'), 'items_required:items', 'an upgrade with an empty list names none');
select is(pg_temp.outcome(pg_temp.base('free_item') || jsonb_build_object('items', jsonb_build_array(pg_temp.id('tea_c')))), 'not_in_menu:items',
  'an item of another brand''s menu is refused');
select is(pg_temp.outcome(pg_temp.base('free_item') || jsonb_build_object('items', jsonb_build_array(pg_temp.id('cake'), pg_temp.id('cake')))), 'invalid:items',
  'an item named twice is refused');
select is(pg_temp.outcome(pg_temp.base('free_item') || '{"items": ["cake"]}'), 'invalid:items', 'an item that is not an id is refused');
select is(pg_temp.outcome(pg_temp.base('percent_off') || jsonb_build_object('items', (select jsonb_agg(gen_random_uuid()) from generate_series(1, 50)))),
  'not_in_menu:items', '50 items are read (and unknown ones refused)');
select is(pg_temp.outcome(pg_temp.base('percent_off') || jsonb_build_object('items', (select jsonb_agg(gen_random_uuid()) from generate_series(1, 51)))),
  'invalid:items', '51 items are too many');
select is(pg_temp.outcome(pg_temp.base('percent_off') || jsonb_build_object('items', jsonb_build_array(pg_temp.id('coffee')), 'excluded', jsonb_build_array(pg_temp.id('coffee')))),
  'overlap:excluded', 'an item both discounted and excluded is refused on the excluded list');
select is(pg_temp.outcome(pg_temp.base('percent_off') || jsonb_build_object('excluded', jsonb_build_array(pg_temp.id('tea_c')))), 'not_in_menu:excluded',
  'an excluded item of another brand is refused');
select is(pg_temp.draft(pg_temp.base('percent_off') || jsonb_build_object('excluded', jsonb_build_array(pg_temp.id('cake')))) -> 'offer' -> 'excluded',
  jsonb_build_array(jsonb_build_object('id', pg_temp.id('cake'), 'name', 'Bánh')), 'a discount of the whole order may exclude an item');
select is(pg_temp.draft(pg_temp.base('free_item') || jsonb_build_object('excluded', jsonb_build_array(pg_temp.id('coffee')))) -> 'offer' -> 'excluded', '[]'::jsonb,
  'a gift excludes nothing (the list is ignored)');

-- 6. The dates and the voucher's days (boundaries) ----------------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.base('amount_off') || jsonb_build_object('valid_from', f, 'valid_until', u)), r, format('from %s until %s: %s', f, u, r))
from (values (null::text, '2026-11-30', 'dates:valid_until'), (null, '2026-12-01', 'created'), ('2026-12-10', '2026-12-09', 'dates:valid_until'),
  ('2026-12-10', '2026-12-10', 'created'), ('2026-02-30', null, 'invalid:valid_from'), (null, 'tomorrow', 'invalid:valid_until')) v (f, u, r);
select is(pg_temp.outcome(pg_temp.base('amount_off') || jsonb_build_object('valid_days', d)), r, format('a voucher of %s days: %s', d, r))
from (values (0, 'invalid:valid_days'), (1, 'created'), (365, 'created'), (366, 'invalid:valid_days')) v (d, r);
select is(pg_temp.outcome(pg_temp.base('amount_off') || jsonb_build_object('per_customer', p)), r, format('%s per customer: %s', p, r))
from (values (0, 'invalid:per_customer'), (1, 'created'), (100, 'created'), (101, 'invalid:per_customer')) v (p, r);

-- 7. The weekly window (boundaries and malformed times) -----------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.base('percent_off') || jsonb_build_object('window', w::jsonb)), r, format('the window %s: %s', w, r))
from (values
  ('{"days": [1, 2, 3, 4, 5], "from": "07:00", "to": "10:00"}', 'created'),
  ('{"days": [1, 2, 3, 4, 5, 6, 7], "from": "09:59", "to": "10:00"}', 'created'),
  ('{"days": [6], "from": "22:00", "to": "24:00"}', 'created'),
  ('{"days": [1], "from": "10:00", "to": "10:00"}', 'invalid:window'),
  ('{"days": [1], "from": "11:00", "to": "10:00"}', 'invalid:window'),
  ('{"days": [], "from": "07:00", "to": "10:00"}', 'invalid:window'),
  ('{"days": [0], "from": "07:00", "to": "10:00"}', 'invalid:window'),
  ('{"days": [8], "from": "07:00", "to": "10:00"}', 'invalid:window'),
  ('{"days": [1, 1], "from": "07:00", "to": "10:00"}', 'invalid:window'),
  ('{"days": [1], "from": "7:00", "to": "10:00"}', 'invalid:window'),
  ('{"days": [1], "from": "07:00", "to": "10:60"}', 'invalid:window'),
  ('{"days": [1], "from": "24:00", "to": "24:00"}', 'invalid:window')
) v (w, r);

-- 8. The stores ----------------------------------------------------------------------------------------------------------

select is(pg_temp.outcome(pg_temp.base('amount_off') || jsonb_build_object('stores', jsonb_build_array(store_c1))), 'not_in_brand:stores',
  'a store of another brand is refused') from fx;
select is(pg_temp.outcome(pg_temp.base('amount_off') || '{"stores": []}'), 'invalid:stores', 'an empty list of stores is refused (null is every store)');
select is(pg_temp.draft(pg_temp.base('amount_off') || jsonb_build_object('stores', jsonb_build_array(store_a2))) -> 'offer' -> 'stores',
  jsonb_build_array(jsonb_build_object('id', store_a2, 'name', 'Synthetic store A2')), 'one store of the brand is kept by its name') from fx;

-- 9. The saved draft and the request id ---------------------------------------------------------------------------------

create temp table saved as
select pg_temp.draft(pg_temp.base('percent_off') || jsonb_build_object(
  'request_id', 'aaaaaaaa-aaaa-4aaa-8aaa-000000031599', 'name', 'Cà phê sáng sớm', 'description', 'Trước 10 giờ', 'percent', 20, 'max_amount', 15000,
  'min_bill', 30000, 'items', jsonb_build_array(pg_temp.id('coffee')), 'valid_from', '2026-12-01', 'valid_until', '2026-12-31', 'valid_days', 7,
  'per_customer', 1, 'window', jsonb_build_object('days', jsonb_build_array(5, 1, 3), 'from', '07:00', 'to', '10:00')), 'manager') as a;
select is((select a ->> 'state' from saved), 'created', 'a manager saves a draft');
select is((select array[c.status::text, c.active::text, coalesce(c.approved_by::text, '-'), coalesce(c.approved_at::text, '-'), c.created_by::text,
    c.brand_id::text, c.reward_key, c.reward_percent::text, c.reward_max_amount::text, c.min_bill_amount::text, c.window_days::text, c.window_from::text,
    c.window_to::text, c.valid_days::text, c.per_member_limit::text]
  from public.coupons c where c.id = (select (a -> 'offer' ->> 'id')::uuid from saved)),
  (select array['draft', 'false', '-', '-', manager_u::text, brand_a::text, 'offer-' || replace('aaaaaaaa-aaaa-4aaa-8aaa-000000031599', '-', ''), '20.00', '15000.00', '30000.00',
    '{1,3,5}', '07:00:00', '10:00:00', '7', '1'] from fx),
  'it is stored as a draft of the store''s brand, unapproved, by its writer, the window''s days in order');
select is((select (a -> 'offer') - 'id' - 'created_at' from saved),
  jsonb_build_object('name', 'Cà phê sáng sớm', 'description', 'Trước 10 giờ', 'kind', 'percent_off', 'percent', 20.00, 'amount', null,
    'max_amount', 15000, 'min_bill', 30000, 'items', jsonb_build_array(jsonb_build_object('id', pg_temp.id('coffee'), 'name', 'Cà phê')),
    'excluded', '[]'::jsonb, 'window', jsonb_build_object('days', jsonb_build_array(1, 3, 5), 'from', '07:00', 'to', '10:00'),
    'valid_from', '2026-12-01', 'valid_until', '2026-12-31', 'valid_days', 7, 'per_customer', 1, 'stores', null, 'status', 'draft', 'state', 'draft',
    'started', true, 'created_by_name', 'Quản lý mẫu', 'approved_at', null, 'approved_by_name', null,
    'usage', jsonb_build_object('issued', 0, 'available', 0, 'held', 0, 'used', 0, 'used_week', 0, 'holders', 0), 'codes', '[]'::jsonb, 'codes_total', 0),
  'the answer is the draft as S13 lists it, its writer named by the roster');
select is((select pg_temp.draft(pg_temp.base('amount_off') || '{"request_id": "aaaaaaaa-aaaa-4aaa-8aaa-000000031599"}', 'owner') - 'offer'),
  jsonb_build_object('state', 'created', 'refusal', null, 'field', null, 'replayed', true, 'retry_at', null),
  'the same request id again (the owner''s second tap, or a lost answer) is a replay');
select is((select pg_temp.draft(pg_temp.base('amount_off') || '{"request_id": "aaaaaaaa-aaaa-4aaa-8aaa-000000031599"}', 'owner') -> 'offer' ->> 'id'),
  (select a -> 'offer' ->> 'id' from saved), 'answering the first draft, unchanged');
select is((select count(*)::integer from public.coupons c cross join fx where c.brand_id = fx.brand_a and c.reward_key = 'offer-' || replace('aaaaaaaa-aaaa-4aaa-8aaa-000000031599', '-', '')), 1,
  'one request id, one draft');
select is((select (pg_temp.draft(pg_temp.base('amount_off'), 'owner') -> 'offer' ->> 'status')), 'draft', 'the owner''s own offer is a draft too, until approved');

select * from finish();
rollback;
