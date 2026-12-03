-- The analytics clock (#43, migration analytics_clock): app.analytics_now() reads the session setting app.analytics_now
-- only in a session that logged in as postgres, so an API session (logged in as authenticator) always gets now().
-- Techniques: a decision table of the setting (absent, empty, blank, a timestamp) × the session user (postgres,
-- authenticator, authenticated, anon, service_role, supabase_admin, null); equivalence classes of the setting's text
-- (an instant with a zone, a date, garbage); the functions and views that read the clock (analytics_live_from, the
-- default of analytics_as_of, both v_recent views) followed through a moved clock and back; privileges and hardening;
-- and error guessing of a member moving the clock by setting the value after switching to the authenticated role.
begin;
select plan(33);

select is(app.analytics_clock(null, 'postgres'), now(), 'no setting: now()');
select is(app.analytics_clock('', 'postgres'), now(), 'an empty setting: now()');
select is(app.analytics_clock('   ', 'postgres'), now(), 'a blank setting: now()');
select is(app.analytics_clock('2030-01-02 03:04:05+00', 'postgres'), '2030-01-02 03:04:05+00'::timestamptz, 'postgres with a setting: the setting');
select is(app.analytics_clock(' 2030-01-02 03:04:05+07 ', 'postgres'), '2030-01-01 20:04:05+00'::timestamptz, 'the setting is trimmed and its zone kept');
select is(app.analytics_clock('2030-01-02', 'postgres'), '2030-01-02 00:00:00'::timestamptz, 'a date alone is the start of that day');
select is(app.analytics_clock('2030-01-02 03:04:05+00', 'authenticator'), now(), 'an API session (authenticator) ignores the setting');
select is(app.analytics_clock('2030-01-02 03:04:05+00', 'authenticated'), now(), 'authenticated ignores the setting');
select is(app.analytics_clock('2030-01-02 03:04:05+00', 'anon'), now(), 'anon ignores the setting');
select is(app.analytics_clock('2030-01-02 03:04:05+00', 'service_role'), now(), 'service_role ignores the setting');
select is(app.analytics_clock('2030-01-02 03:04:05+00', 'supabase_admin'), now(), 'supabase_admin ignores the setting');
select is(app.analytics_clock('2030-01-02 03:04:05+00', null), now(), 'an unknown session user ignores the setting');
select is(app.analytics_clock('2030-01-02 03:04:05+00', 'Postgres'), now(), 'the session user is matched exactly');
select throws_ok($$ select app.analytics_clock('not a time', 'postgres') $$, '22007', null, 'garbage in a postgres session is an error, never a silent now()');
select is(app.analytics_clock('not a time', 'authenticator'), now(), 'garbage in an API session is never read');

select is(app.analytics_now(), now(), 'without the setting analytics_now is now()');
select is(app.analytics_live_from(), current_date - 1, 'without the setting the live half starts yesterday, as before');
select is(
  app.analytics_as_of(array['22222222-2222-4222-8222-000000000001']::uuid[]),
  app.analytics_as_of(array['22222222-2222-4222-8222-000000000001']::uuid[], now()),
  'without the setting the as-of default is now()'
);

select set_config(
  'app.analytics_now',
  ((select max(i.business_date) + 1 from public.invoices i where i.tenant_id = '11111111-1111-4111-8111-111111111111') + time '12:00')::text || '+00',
  true
);
create temp table window_seed as
select (select count(*) from public.v_recent_daily_sales) as daily_rows;

select set_config('app.analytics_now', '2001-06-15 12:00:00+00', true);
select is(app.analytics_now(), '2001-06-15 12:00:00+00'::timestamptz, 'postgres moves the clock');
select is(app.analytics_live_from(), '2001-06-14'::date, 'the live half follows the moved clock');
select is(
  app.analytics_as_of(array['22222222-2222-4222-8222-000000000001']::uuid[]),
  app.analytics_as_of(array['22222222-2222-4222-8222-000000000001']::uuid[], '2001-06-15 12:00:00+00'::timestamptz),
  'the as-of default follows the moved clock'
);
select is((select count(*) from public.v_recent_daily_sales), (select count(*) from app.daily_sales_facts(null::uuid, '2001-05-01'::date, '2001-06-16'::date)), 'the live daily view covers 45 days before the moved clock');
select is((select count(*) from public.v_recent_hourly_sales), (select count(*) from app.hourly_sales_facts(null::uuid, '2001-05-01'::date, '2001-06-16'::date)), 'the live hourly view covers 45 days before the moved clock');
select ok((select daily_rows from window_seed) > 0, 'the seed has live daily rows on its own day, so the moved window is a real change');
select isnt((select count(*) from public.v_recent_daily_sales), (select daily_rows from window_seed), 'the moved clock changes what the live daily view shows');

select set_config('app.analytics_now', '', true);
select is(app.analytics_now(), now(), 'clearing the setting gives now() back');
select is((select count(*) from public.v_recent_daily_sales), (select count(*) from app.daily_sales_facts(null::uuid, current_date - 45, current_date + 1)), 'and the live view its real window');

set local role authenticated;
select set_config('app.analytics_now', '2001-06-15 12:00:00+00', true);
select is(app.analytics_now(), '2001-06-15 12:00:00+00'::timestamptz, 'a role switch inside a postgres session keeps the session user, as pgTAP needs');
reset role;
select set_config('app.analytics_now', '', true);

select ok(not has_function_privilege('anon', 'app.analytics_now()', 'execute'), 'anon cannot execute analytics_now');
select ok(not has_function_privilege('anon', 'app.analytics_clock(text, name)', 'execute'), 'anon cannot execute analytics_clock');
select ok(
  (select bool_and(not p.prosecdef) from pg_proc p where p.oid in ('app.analytics_now()'::regprocedure, 'app.analytics_clock(text, name)'::regprocedure)),
  'both run as the caller, never as their owner'
);
select ok(
  (select bool_and(p.proconfig @> array['search_path=""']) from pg_proc p where p.oid in ('app.analytics_now()'::regprocedure, 'app.analytics_clock(text, name)'::regprocedure, 'app.analytics_live_from()'::regprocedure)),
  'the clock functions run with an empty search_path'
);
select ok(
  (select p.prosrc like '%session_user%' from pg_proc p where p.oid = 'app.analytics_now()'::regprocedure),
  'analytics_now passes the session user, which an API session cannot change'
);

select * from finish();
rollback;
