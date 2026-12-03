-- The remaining test gaps of the staff rules (#325, test-gaps G-31): abnormal_voids and the staff daily digest.
-- Techniques: a decision table of abnormal_voids (rule enabled × closed by the evaluation instant × business day today,
-- yesterday or older × voids against min_events × z-score against z_threshold), with min_events and z_threshold at their
-- boundaries through tenant and store overrides; the people it reaches; its count-only facts. For the staff digest,
-- boundary values of the due instant (the deadline at 07:00, a store whose business day starts at 08:00, a
-- deadline_local of 09:30, each a second before and at the instant), of the earliest link (linked the morning after the
-- day, and the day after that), a decision table of the destination (consent, enabled, status, role, muted, a digest
-- already queued or cancelled), a store scheduled closed, and the negative paths of enqueue_staff_digest_message (null
-- arguments, 0, 50 and 51 stores, a null store, another tenant's store, a store outside the member's scope, a manager's
-- destination, the rule disabled or muted). Every instant is fixed in September 2026, so the file reads no clock.
begin;
select plan(54);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-000000035501'::uuid as tenant_v,
  'dddddddd-dddd-4ddd-8ddd-000000035502'::uuid as tenant_o,
  'cccccccc-cccc-4ccc-8ccc-000000035501'::uuid as account_v,
  'cccccccc-cccc-4ccc-8ccc-000000035502'::uuid as account_o,
  'ffffffff-ffff-4fff-8fff-000000035501'::uuid as s1,
  'ffffffff-ffff-4fff-8fff-000000035502'::uuid as s2,
  'ffffffff-ffff-4fff-8fff-000000035503'::uuid as s3,
  'ffffffff-ffff-4fff-8fff-000000035511'::uuid as so,
  'eeeeeeee-eeee-4eee-8eee-000000035501'::uuid as owner_v,
  'eeeeeeee-eeee-4eee-8eee-000000035502'::uuid as manager_s1,
  'eeeeeeee-eeee-4eee-8eee-000000035503'::uuid as manager_s2,
  'eeeeeeee-eeee-4eee-8eee-000000035504'::uuid as staff_a,
  'eeeeeeee-eeee-4eee-8eee-000000035505'::uuid as staff_b,
  'eeeeeeee-eeee-4eee-8eee-000000035506'::uuid as staff_c,
  'eeeeeeee-eeee-4eee-8eee-000000035507'::uuid as staff_late,
  'eeeeeeee-eeee-4eee-8eee-000000035508'::uuid as staff_noconsent,
  'eeeeeeee-eeee-4eee-8eee-000000035509'::uuid as staff_off,
  'eeeeeeee-eeee-4eee-8eee-000000035510'::uuid as staff_s2,
  'eeeeeeee-eeee-4eee-8eee-000000035511'::uuid as staff_s3,
  'eeeeeeee-eeee-4eee-8eee-000000035512'::uuid as owner_o,
  date '2026-09-10' as d;

insert into auth.users (id, instance_id, aud, role, email)
select u.id, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'staff-gaps-' || right(u.id::text, 4) || '@example.com'
from fx
cross join lateral unnest(array[fx.owner_v, fx.manager_s1, fx.manager_s2, fx.staff_a, fx.staff_b, fx.staff_c, fx.staff_late, fx.staff_noconsent,
  fx.staff_off, fx.staff_s2, fx.staff_s3, fx.owner_o]) as u (id);

insert into public.tenants (id, slug, name, staff_revenue_visibility)
select tenant_v, 'staff-gaps-pgtap-v', 'Staff gaps pgTAP V', 'all' from fx
union all
select tenant_o, 'staff-gaps-pgtap-o', 'Staff gaps pgTAP O', 'all' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name)
select account_v, tenant_v, 'mock', 'staff-gaps-v', 'Synthetic account V' from fx
union all
select account_o, tenant_o, 'mock', 'staff-gaps-o', 'Synthetic account O' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, name, timezone, business_day_start_minutes, opening_hours)
select s1, tenant_v, account_v, 'staff-gaps-s1', 'Synthetic store 1', 'Asia/Ho_Chi_Minh', 0, null::jsonb from fx
union all
select s2, tenant_v, account_v, 'staff-gaps-s2', 'Synthetic store 2', 'Asia/Ho_Chi_Minh', 480, null from fx
union all
select s3, tenant_v, account_v, 'staff-gaps-s3', 'Synthetic store 3', 'Asia/Ho_Chi_Minh', 0,
  '{"mon": [["07:00", "21:00"]], "tue": [["07:00", "21:00"]], "wed": [["07:00", "21:00"]], "thu": [], "fri": [["07:00", "21:00"]], "sat": [["07:00", "21:00"]], "sun": [["07:00", "21:00"]]}'::jsonb from fx
union all
select so, tenant_o, account_o, 'staff-gaps-o1', 'Synthetic store O', 'Asia/Ho_Chi_Minh', 0, null from fx;

insert into public.tenant_members (tenant_id, user_id, role, store_ids)
select fx.tenant_v, m.user_id, m.role::public.tenant_role, m.store_ids
from fx
cross join lateral (
  values
    (fx.owner_v, 'owner', null::uuid[]), (fx.manager_s1, 'manager', array[fx.s1]), (fx.manager_s2, 'manager', array[fx.s2]),
    (fx.staff_a, 'staff', array[fx.s1]), (fx.staff_b, 'staff', array[fx.s1]), (fx.staff_c, 'staff', array[fx.s1]),
    (fx.staff_late, 'staff', array[fx.s1]), (fx.staff_noconsent, 'staff', array[fx.s1]), (fx.staff_off, 'staff', array[fx.s1]),
    (fx.staff_s2, 'staff', array[fx.s2]), (fx.staff_s3, 'staff', array[fx.s3])
) as m (user_id, role, store_ids)
union all
select fx.tenant_o, fx.owner_o, 'owner', null from fx;

insert into public.notification_channels (tenant_id, kind, provider, label, user_id, address, secret_name, config, status, enabled, linked_at, consent_record_id)
select
  fx.tenant_v, 'zalo_bot', 'zalo_bot', 'bot ' || c.n, c.user_id, 'staff-gaps-chat-' || c.n, 'NOTIFY_ZALO_BOT_TOKEN_IT', '{}'::jsonb, 'active', c.enabled, c.linked_at,
  case when c.consent then app.ensure_notifications_consent(fx.tenant_v, c.user_id, 'zalo_bot', '{"method": "bot_reply", "notice_channel": "bot_chat"}'::jsonb, c.linked_at) end
from fx
cross join lateral (
  values
    (fx.owner_v, 1, true, true, timestamptz '2026-01-01 00:00+07'),
    (fx.manager_s1, 2, true, true, timestamptz '2026-01-01 00:00+07'),
    (fx.manager_s2, 3, true, true, timestamptz '2026-01-01 00:00+07'),
    (fx.staff_a, 4, true, true, timestamptz '2026-01-01 00:00+07'),
    (fx.staff_b, 5, true, true, timestamptz '2026-09-11 06:00+07'),
    (fx.staff_c, 6, true, true, timestamptz '2026-01-01 00:00+07'),
    (fx.staff_late, 7, true, true, timestamptz '2026-09-12 06:00+07'),
    (fx.staff_noconsent, 8, false, true, timestamptz '2026-01-01 00:00+07'),
    (fx.staff_off, 9, true, false, timestamptz '2026-01-01 00:00+07'),
    (fx.staff_s2, 10, true, true, timestamptz '2026-01-01 00:00+07'),
    (fx.staff_s3, 11, true, true, timestamptz '2026-01-01 00:00+07')
) as c (user_id, n, consent, enabled, linked_at);

create function pg_temp.person(p_id uuid)
returns text
language sql
as $$
  select case p_id
    when fx.owner_v then 'owner' when fx.manager_s1 then 'manager_s1' when fx.manager_s2 then 'manager_s2' when fx.staff_a then 'staff_a'
    when fx.staff_b then 'staff_b' when fx.staff_c then 'staff_c' when fx.staff_late then 'staff_late' when fx.staff_noconsent then 'staff_noconsent'
    when fx.staff_off then 'staff_off' when fx.staff_s2 then 'staff_s2' when fx.staff_s3 then 'staff_s3' else 'other' end
  from fx;
$$;
create function pg_temp.channel(p_user uuid) returns uuid language sql as $$
  select c.id from public.notification_channels c where c.user_id = p_user limit 1;
$$;
create function pg_temp.due(p_at timestamptz)
returns text
language sql
as $$
  select coalesce(string_agg(x.who, ';' order by x.who), '-')
  from (
    select d.business_date || ':' || (select string_agg(pg_temp.person(c.user_id), ',' order by pg_temp.person(c.user_id))
      from public.notification_channels c where c.id = any (d.channel_ids)) as who
    from fx, app.due_staff_digests(p_at, fx.tenant_v) d
  ) x;
$$;
create function pg_temp.raised(p_shift text)
returns integer
language sql
as $$
  select count(*)::integer
  from public.alert_events e
  join public.shifts s on e.dedupe_key = 'abnormal_voids:shift:' || s.id
  where e.tenant_id = (select tenant_v from fx) and s.external_id = p_shift;
$$;

-- 1. abnormal_voids --------------------------------------------------------------------------------------------------
-- Store 1: twenty quiet shifts from 17 August to 5 September (20 orders each, one void every other day), then the
-- shifts under test: OLD on the 8th (3 voids in 20 orders, two days before the 10th), X on the 9th (2 voids in 10), and
-- on the 10th Y (3 voids in 10), U (6), LATE (6, closing at 16:00) and OPEN (6, still open). Against the days before,
-- every one of them scores above the default z-threshold of 2.
insert into public.shifts (tenant_id, store_id, external_id, name, cashier_name, opened_at, closed_at)
select fx.tenant_v, fx.s1, p.ext, 'Ca POS ' || p.ext, 'cashier-name@example.com', (p.day + p.opened) at time zone 'Asia/Ho_Chi_Minh', (p.day + p.closed) at time zone 'Asia/Ho_Chi_Minh'
from fx
cross join (
  select 'Q' || g as ext, date '2026-08-16' + g as day, time '06:00' as opened, time '22:00' as closed from generate_series(1, 20) g
  union all
  values
  ('OLD', date '2026-09-08', time '06:00', time '22:00'),
  ('X', date '2026-09-09', time '06:00', time '22:00'),
  ('Y', date '2026-09-10', time '06:00', time '09:00'),
  ('U', date '2026-09-10', time '09:00', time '11:00'),
  ('LATE', date '2026-09-10', time '11:00', time '16:00'),
  ('OPEN', date '2026-09-10', time '16:00', null)
) as p (ext, day, opened, closed);
insert into public.agg_shift_cash (tenant_id, store_id, shift_id, shift_external_id, business_date, cashier_name, opened_at, closed_at, orders)
select s.tenant_id, s.store_id, s.id, s.external_id, app.store_business_date(s.store_id, s.opened_at), s.cashier_name, s.opened_at, s.closed_at, 0
from public.shifts s where s.store_id = (select s1 from fx);
insert into public.invoices (tenant_id, store_id, pos_account_id, external_id, sold_at, business_date, shift_external_id, gross_amount, net_amount, paid_amount)
select fx.tenant_v, fx.s1, fx.account_v, s.external_id || '-' || n, s.opened_at + interval '30 minutes', app.store_business_date(s.store_id, s.opened_at), s.external_id, 30000, 30000, 30000
from fx
join public.shifts s on s.store_id = fx.s1
cross join lateral generate_series(1, case when s.external_id like 'Q%' or s.external_id = 'OLD' then 20 else 10 end) n;
insert into public.invoice_events (tenant_id, store_id, invoice_id, invoice_external_id, kind, occurred_at, amount, source)
select fx.tenant_v, fx.s1, null, 'VOID-' || s.external_id || '-' || n, 'voided'::public.invoice_event_kind, s.opened_at + interval '40 minutes' + n * interval '1 minute', 30000, 'pos_report'
from fx
join public.shifts s on s.store_id = fx.s1
cross join lateral generate_series(1, case
  when s.external_id like 'Q%' then (substr(s.external_id, 2)::integer % 2)
  when s.external_id = 'OLD' then 3 when s.external_id = 'X' then 2 when s.external_id = 'Y' then 3 else 6 end) n;

select is((select app.evaluate_abnormal_voids('2026-09-10 15:00+07', tenant_v, 'incremental') from fx), 2, 'at 15:00 two shifts are raised: the closed ones of today and yesterday that stand out with enough voids');
select is(pg_temp.raised('Y'), 1, 'boundary: 3 voids, exactly min_events, are raised');
select is(pg_temp.raised('X'), 0, 'boundary: 2 voids, one under min_events, are not, however high the z-score');
select is(pg_temp.raised('OLD'), 0, 'a shift of two business days before is outside today and yesterday');
select is(pg_temp.raised('OPEN'), 0, 'a shift still open waits for its close');
select is(pg_temp.raised('LATE'), 0, 'boundary: a shift that closes after the evaluation instant is not read yet');
select is(pg_temp.raised('U'), 1, 'U stands out and is raised');
select is((select app.evaluate_abnormal_voids('2026-09-10 16:00+07', tenant_v, 'incremental') from fx), 1, 'boundary: at its closing instant the late shift is raised');
select is((select app.evaluate_abnormal_voids('2026-09-10 16:30+07', tenant_v, 'nightly') from fx), 0, 'nothing is raised twice');

insert into public.alert_rules (tenant_id, store_id, rule_key, params)
select tenant_v, null, 'abnormal_voids', '{"min_events": 2}'::jsonb from fx;
select is((select app.evaluate_abnormal_voids('2026-09-10 17:00+07', tenant_v, 'nightly') from fx), 1, 'with min_events lowered to 2 for the tenant, yesterday''s 2 voids are raised');
select is(pg_temp.raised('X'), 1, 'and it is X');

select is(
  (select string_agg(pg_temp.person(c.user_id), ',' order by pg_temp.person(c.user_id))
   from public.alert_events e
   join public.shifts s on e.dedupe_key = 'abnormal_voids:shift:' || s.id and s.external_id = 'Y'
   join public.outbound_messages o on o.alert_event_id = e.id
   join public.notification_channels c on c.id = o.channel_id),
  'manager_s1,owner',
  'it reaches the owner and the store''s manager, never staff or another store''s manager'
);
select ok(
  (select bool_and(app.facts_are_count_only(e.facts) and not (e.facts ? 'cashier_name') and not (e.facts ? 'amount') and (e.facts ->> 'shift_number') ~ '^[0-9]+$')
   from public.alert_events e where e.tenant_id = (select tenant_v from fx) and e.rule_key = 'abnormal_voids'),
  'every episode''s facts are counts: a shift number, never a cashier, a shift name or an amount'
);
select is(
  (select count(*)::integer from public.alert_events e, fx where e.tenant_id = fx.tenant_v and e.rule_key = 'abnormal_voids'
     and (e.facts::text ~ 'cashier-name' or e.facts::text ~ 'Ca POS' or e.facts::text ~ '30000')),
  0,
  'security: no cashier login, POS shift name or amount in any fact'
);

-- the switch and the threshold, at the store level
insert into public.shifts (tenant_id, store_id, external_id, name, cashier_name, opened_at, closed_at)
select fx.tenant_v, fx.s1, p.ext, 'Ca POS ' || p.ext, 'cashier-name@example.com', (date '2026-09-11' + p.opened) at time zone 'Asia/Ho_Chi_Minh', (date '2026-09-11' + p.closed) at time zone 'Asia/Ho_Chi_Minh'
from fx cross join (values ('Z1', time '06:00', time '08:00')) as p (ext, opened, closed);
insert into public.agg_shift_cash (tenant_id, store_id, shift_id, shift_external_id, business_date, cashier_name, opened_at, closed_at, orders)
select s.tenant_id, s.store_id, s.id, s.external_id, app.store_business_date(s.store_id, s.opened_at), s.cashier_name, s.opened_at, s.closed_at, 0
from public.shifts s where s.external_id = 'Z1';
insert into public.invoices (tenant_id, store_id, pos_account_id, external_id, sold_at, business_date, shift_external_id, gross_amount, net_amount, paid_amount)
select s.tenant_id, s.store_id, (select account_v from fx), 'Z1-' || n, s.opened_at + interval '10 minutes', date '2026-09-11', 'Z1', 30000, 30000, 30000
from public.shifts s cross join generate_series(1, 10) n where s.external_id = 'Z1';
insert into public.invoice_events (tenant_id, store_id, invoice_id, invoice_external_id, kind, occurred_at, amount, source)
select s.tenant_id, s.store_id, null, 'VOID-Z1-' || n, 'voided', s.opened_at + interval '20 minutes' + n * interval '1 minute', 30000, 'pos_report'
from public.shifts s cross join generate_series(1, 9) n where s.external_id = 'Z1';
insert into public.alert_rules (tenant_id, store_id, rule_key, enabled, params)
select tenant_v, s1, 'abnormal_voids', false, '{}'::jsonb from fx;
select is((select app.evaluate_abnormal_voids('2026-09-11 09:00+07', tenant_v, 'incremental') from fx), 0, 'the rule switched off for the store raises nothing');
select throws_ok(
  $$ update public.alert_rules set params = '{"z_threshold": 5.01}'::jsonb where store_id = (select s1 from fx) and rule_key = 'abnormal_voids' $$,
  '22023', null, 'boundary: a z-threshold above 5 is refused'
);
update public.alert_rules set enabled = true, params = '{"z_threshold": 5}'::jsonb where store_id = (select s1 from fx) and rule_key = 'abnormal_voids';
select ok((select a.void_z_score between 2 and 5 from fx, public.shift_adjustments(array[fx.s1], date '2026-09-11', date '2026-09-11', 2) a where a.shift_external_id = 'Z1'), 'Z1 scores between the default threshold and 5');
select is((select app.evaluate_abnormal_voids('2026-09-11 09:05+07', tenant_v, 'incremental') from fx), 0, 'boundary: with the store''s z-threshold at its maximum of 5 a shift scoring below it stays quiet');
update public.alert_rules set params = '{}'::jsonb where store_id = (select s1 from fx) and rule_key = 'abnormal_voids';
select is((select app.evaluate_abnormal_voids('2026-09-11 09:10+07', tenant_v, 'incremental') from fx), 1, 'back on with the default threshold, it is raised');
select is((select app.evaluate_abnormal_voids('2026-09-11 09:10+07', tenant_o, 'incremental') from fx), 0, 'a tenant without a destination is not evaluated');

-- 2. the staff daily digest: when it is due ---------------------------------------------------------------------------
select is(pg_temp.due('2026-09-11 06:59:59+07'), '2026-09-09:staff_s2', 'boundary: a second before 07:00 no digest of the 10th is due; store 2, whose business day starts at 08:00, is still on the 10th and owes the 9th');
select is(pg_temp.due('2026-09-11 07:00+07'), '2026-09-09:staff_s2;2026-09-10:staff_a,staff_b,staff_c', 'boundary: at 07:00 store 1''s digest of the 10th is due, for the staff of its scope only');
select is(pg_temp.due('2026-09-11 07:59:59+07'), '2026-09-09:staff_s2;2026-09-10:staff_a,staff_b,staff_c', 'boundary: a second before 08:00 store 2 still owes the 9th, not the 10th');
select is(pg_temp.due('2026-09-11 08:00+07'), '2026-09-10:staff_a,staff_b,staff_c;2026-09-10:staff_s2', 'boundary: at 08:00 store 2''s business day turns and its digest of the 10th is due');
select ok(position('staff_b' in pg_temp.due('2026-09-11 08:00+07')) > 0, 'boundary: a destination linked the morning after the day still gets that day''s digest');
select ok(position('staff_late' in pg_temp.due('2026-09-11 08:00+07')) = 0, 'boundary: one linked two days after is never sent an older day');
select ok(position('staff_noconsent' in pg_temp.due('2026-09-11 08:00+07')) = 0, 'a member without the notifications consent gets none');
select ok(position('staff_off' in pg_temp.due('2026-09-11 08:00+07')) = 0, 'a disabled destination gets none');
select ok(position('staff_s3' in pg_temp.due('2026-09-11 08:00+07')) = 0, 'a store scheduled closed on the day sends none');
select ok(position('manager' in pg_temp.due('2026-09-11 08:00+07')) = 0 and position('owner' in pg_temp.due('2026-09-11 08:00+07')) = 0, 'no owner or manager is ever in a staff digest');
select is((select string_agg(distinct d.visibility, ',') from fx, app.due_staff_digests('2026-09-11 08:00+07', fx.tenant_v) d), 'all', 'each due digest carries the tenant''s visibility');
update public.tenants set staff_revenue_visibility = 'none' where id = (select tenant_v from fx);
select is((select string_agg(distinct d.visibility, ',') from fx, app.due_staff_digests('2026-09-11 08:00+07', fx.tenant_v) d), 'none', 'and follows its change');

insert into public.alert_rules (tenant_id, store_id, rule_key, params)
select tenant_v, null, 'staff_daily_digest', '{"deadline_local": "09:30"}'::jsonb from fx;
select is(pg_temp.due('2026-09-11 09:29:59+07'), '-', 'boundary: with a deadline of 09:30 nothing is due a second before');
select is(pg_temp.due('2026-09-11 09:30+07'), '2026-09-10:staff_a,staff_b,staff_c;2026-09-10:staff_s2', 'boundary: at 09:30 both are due');
update public.alert_rules set enabled = false where tenant_id = (select tenant_v from fx) and rule_key = 'staff_daily_digest';
select is(pg_temp.due('2026-09-11 10:00+07'), '-', 'the rule switched off for the tenant makes none due');
update public.alert_rules set enabled = null where tenant_id = (select tenant_v from fx) and rule_key = 'staff_daily_digest';
update public.notification_channels set status = 'pending' where user_id = (select staff_c from fx);
select is(pg_temp.due('2026-09-11 10:00+07'), '2026-09-10:staff_a,staff_b;2026-09-10:staff_s2', 'a destination still pending gets none');
update public.notification_channels set status = 'active' where user_id = (select staff_c from fx);

-- 3. queueing it ------------------------------------------------------------------------------------------------------
create temp table queued as
select app.enqueue_staff_digest_message(pg_temp.channel(staff_a), d, array[s1], null, 'Bản tin hôm qua.', '2026-09-11 10:00+07') as id from fx;
select is(
  (select o.dedupe_key || '|' || o.kind || '|' || o.template_ref || '|' || o.severity || '|' || (o.expires_at = timestamptz '2026-09-12 10:00+07')
   from public.outbound_messages o where o.id = (select id from queued)),
  'staff_digest:' || pg_temp.channel((select staff_a from fx)) || ':2026-09-10|staff_digest|staff_digest.v1|info|true',
  'the message is keyed by destination and day, kind staff_digest, severity info, expiring 24 hours later'
);
select ok((select app.facts_are_count_only(o.params) from public.outbound_messages o where o.id = (select id from queued)), 'its parameters are counts only');
select is(pg_temp.due('2026-09-11 10:00+07'), '2026-09-10:staff_b,staff_c;2026-09-10:staff_s2', 'a destination that has the day''s digest is no longer due');
update public.outbound_messages set status = 'cancelled' where id = (select id from queued);
select is(pg_temp.due('2026-09-11 10:00+07'), '2026-09-10:staff_a,staff_b,staff_c;2026-09-10:staff_s2', 'once that message is cancelled it is due again');
update public.notification_channels set muted_rules = array['staff_daily_digest'] where user_id = (select staff_c from fx);
select is(pg_temp.due('2026-09-11 10:00+07'), '2026-09-10:staff_a,staff_b;2026-09-10:staff_s2', 'a destination that mutes the digest is not due');
select is((select app.enqueue_staff_digest_message(pg_temp.channel(staff_c), d, array[s1], null, 'Bản tin.', '2026-09-11 10:00+07') from fx), null, 'nor queued for: muted gives null');
update public.notification_channels set muted_rules = '{}' where user_id = (select staff_c from fx);
update public.alert_rules set enabled = false where tenant_id = (select tenant_v from fx) and rule_key = 'staff_daily_digest';
select is((select app.enqueue_staff_digest_message(pg_temp.channel(staff_c), d, array[s1], null, 'Bản tin.', '2026-09-11 10:00+07') from fx), null, 'the rule off for the tenant gives null');
update public.alert_rules set enabled = null where tenant_id = (select tenant_v from fx) and rule_key = 'staff_daily_digest';

select throws_ok($$ select app.enqueue_staff_digest_message(pg_temp.channel((select staff_c from fx)), null, array[(select s1 from fx)], null, 'x', '2026-09-11 10:00+07') $$, '22023', null, 'a null business date is refused');
select throws_ok($$ select app.enqueue_staff_digest_message(pg_temp.channel((select staff_c from fx)), '2026-09-10', array[(select s1 from fx)], null, null, '2026-09-11 10:00+07') $$, '22023', null, 'a null body is refused');
select throws_ok($$ select app.enqueue_staff_digest_message(pg_temp.channel((select staff_c from fx)), '2026-09-10', array[(select s1 from fx)], null, 'x', null) $$, '22023', null, 'a null instant is refused');
select throws_ok($$ select app.enqueue_staff_digest_message(pg_temp.channel((select staff_c from fx)), '2026-09-10', '{}'::uuid[], null, 'x', '2026-09-11 10:00+07') $$, '22023', null, 'boundary: no store is refused');
select throws_ok($$ select app.enqueue_staff_digest_message(pg_temp.channel((select staff_c from fx)), '2026-09-10', array[(select s1 from fx), null], null, 'x', '2026-09-11 10:00+07') $$, '22023', null, 'a null store is refused');
select throws_ok($$ select app.enqueue_staff_digest_message(pg_temp.channel((select staff_c from fx)), '2026-09-10', array(select (select s1 from fx) from generate_series(1, 51)), null, 'x', '2026-09-11 10:00+07') $$, '22023', null, 'boundary: 51 stores are refused');
select isnt((select app.enqueue_staff_digest_message(pg_temp.channel(staff_c), d, array(select fx.s1 from generate_series(1, 50)), null, 'Bản tin.', '2026-09-11 10:00+07') from fx), null, 'boundary: 50 entries are accepted');
select throws_ok($$ select app.enqueue_staff_digest_message(pg_temp.channel((select staff_s2 from fx)), '2026-09-10', array[(select s1 from fx)], null, 'x', '2026-09-11 10:00+07') $$, '22023', null, 'a store outside the member''s scope is refused');
select throws_ok($$ select app.enqueue_staff_digest_message(pg_temp.channel((select staff_a from fx)), '2026-09-10', array[(select so from fx)], null, 'x', '2026-09-11 10:00+07') $$, '22023', null, 'another tenant''s store is refused');
select throws_ok($$ select app.enqueue_staff_digest_message(pg_temp.channel((select manager_s1 from fx)), '2026-09-10', array[(select s1 from fx)], null, 'x', '2026-09-11 10:00+07') $$, '22023', null, 'a manager''s destination is refused');
select ok(
  not has_function_privilege('authenticated', 'app.enqueue_staff_digest_message(uuid, date, uuid[], text, text, timestamptz)', 'execute')
  and not has_function_privilege('anon', 'app.due_staff_digests(timestamptz, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'app.evaluate_abnormal_voids(timestamptz, uuid, text)', 'execute'),
  'security: no API role can queue a staff digest, list the due ones or evaluate the rule'
);

select * from finish();
rollback;
