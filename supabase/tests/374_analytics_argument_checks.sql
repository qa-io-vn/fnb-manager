begin;
select plan(33);

create temp table fixture as
select
  array(select gen_random_uuid() from generate_series(1, 50)) as fifty_ids,
  array(select gen_random_uuid() from generate_series(1, 51)) as fifty_one_ids,
  '2026-03-18'::date as anchor;

grant select on fixture to authenticated;

select throws_ok(
  format('select * from public.period_compare(%L::uuid[], %L, %L::date)', fifty_one_ids, 'day', anchor),
  '22023',
  'period_compare needs store_ids with 0 to 50 store ids',
  'period_compare refuses 51 store ids with 22023'
) from fixture;

select lives_ok(
  format('select * from public.period_compare(%L::uuid[], %L, %L::date)', fifty_ids, 'week', anchor),
  'period_compare takes 50 store ids'
) from fixture;

select throws_ok(
  format('select * from public.period_compare(%L::uuid[], %L, %L::date)', fifty_ids, 'quarter', anchor),
  '22023',
  'period_compare grain must be day, week, month or year, not quarter',
  'period_compare refuses an unknown grain with 22023'
) from fixture;

select throws_ok(
  format('select * from public.period_compare(%L::uuid[], null, %L::date)', fifty_ids, anchor),
  '22023',
  'period_compare grain must be day, week, month or year, not null',
  'period_compare refuses a null grain with 22023'
) from fixture;

select throws_ok(
  'select * from public.period_compare(array[]::uuid[], ''day'', null)',
  '22023',
  'period_compare needs an anchor date',
  'period_compare refuses a null anchor with 22023'
);

select throws_ok(
  'select * from public.period_compare(null, ''day'', ''2026-03-18'')',
  '22023',
  'period_compare needs store_ids with 0 to 50 store ids',
  'period_compare refuses null store_ids with 22023'
);

select throws_ok(
  format('select * from public.month_pace(%L::uuid[], %L::date)', fifty_one_ids, anchor),
  '22023',
  'month_pace needs store_ids with 0 to 50 store ids',
  'month_pace refuses 51 store ids with 22023'
) from fixture;

select lives_ok(
  format('select * from public.month_pace(%L::uuid[], %L::date, %L::date)', fifty_ids, anchor, anchor),
  'month_pace takes 50 store ids'
) from fixture;

select throws_ok(
  'select * from public.month_pace(array[]::uuid[], null)',
  '22023',
  'month_pace needs a month_start date',
  'month_pace refuses a null month_start with 22023'
);

select is(
  (select count(*)::int from public.month_pace(array[]::uuid[], '2026-03-01', '2026-03-10')),
  1,
  'month_pace still answers one row for a valid call'
);

select throws_ok(
  format('select * from public.item_velocity(%L::uuid[], %L::date)', fifty_one_ids, anchor),
  '22023',
  'item_velocity needs store_ids with 0 to 50 store ids',
  'item_velocity refuses 51 store ids with 22023'
) from fixture;

select lives_ok(
  format('select * from public.item_velocity(%L::uuid[], %L::date)', fifty_ids, anchor),
  'item_velocity takes 50 store ids'
) from fixture;

select throws_ok(
  'select * from public.item_velocity(array[]::uuid[], null)',
  '22023',
  'item_velocity needs an as_of_date',
  'item_velocity refuses a null as_of_date with 22023'
);

select throws_ok(
  format('select * from public.forecast_accuracy(%L::uuid[], %L::date)', fifty_one_ids, anchor),
  '22023',
  'forecast_accuracy needs store_ids with 0 to 50 store ids',
  'forecast_accuracy refuses 51 store ids with 22023'
) from fixture;

select throws_ok(
  'select * from public.forecast_accuracy(array[]::uuid[], null)',
  '22023',
  'forecast_accuracy needs an as_of_date',
  'forecast_accuracy refuses a null as_of_date with 22023'
);

select throws_ok(
  'select * from public.forecast_accuracy(array[]::uuid[], ''2026-03-18'', 0)',
  '22023',
  'forecast_accuracy scores 1 to 366 days, not 0',
  'forecast_accuracy refuses 0 days with 22023'
);

select throws_ok(
  'select * from public.forecast_accuracy(array[]::uuid[], ''2026-03-18'', 367)',
  '22023',
  'forecast_accuracy scores 1 to 366 days, not 367',
  'forecast_accuracy refuses 367 days with 22023'
);

select throws_ok(
  'select * from public.forecast_accuracy(array[]::uuid[], ''2026-03-18'', null)',
  '22023',
  'forecast_accuracy scores 1 to 366 days, not null',
  'forecast_accuracy refuses null days with 22023'
);

select is(
  (select array_agg(f.forecast_id || ':' || f.sample_days order by f.forecast_id) from public.forecast_accuracy(array[]::uuid[], '2026-03-18', 1) f),
  array['forecast_seasonal_naive:0', 'forecast_weekday_profile:0'],
  'forecast_accuracy takes 1 day and answers both forecasts'
);

select is(
  (select count(*)::int from public.forecast_accuracy(array[]::uuid[], '2026-03-18', 366)),
  2,
  'forecast_accuracy takes 366 days'
);

select is(
  (select count(*)::int from public.forecast_accuracy(array[]::uuid[], '2026-03-18')),
  2,
  'forecast_accuracy keeps its default of 28 days'
);

select throws_ok(
  'select public.refresh_my_analytics(''2026-03-10'', ''2026-03-01'')',
  '22023',
  'refresh_my_analytics needs a closed date range',
  'refresh_my_analytics refuses a reversed range with 22023'
);

select throws_ok(
  'select public.refresh_my_analytics(null, ''2026-03-01'')',
  '22023',
  'refresh_my_analytics needs a closed date range',
  'refresh_my_analytics refuses an open range with 22023'
);

select throws_ok(
  'select public.refresh_my_analytics(''2026-01-01'', ''2026-04-03'')',
  '22023',
  'refresh_my_analytics refreshes at most 92 days per call',
  'refresh_my_analytics refuses 93 days with 22023'
);

select throws_ok(
  'select public.refresh_my_analytics(''2026-01-01'', ''2026-04-02'')',
  '42501',
  'refresh_my_analytics is limited to owners and managers',
  'refresh_my_analytics takes 92 days and still asks for an owner or manager'
);

select is(
  (
    select count(*)::int
    from pg_proc p
    where p.oid in (
      'public.period_compare(uuid[], text, date)'::regprocedure,
      'public.month_pace(uuid[], date, date)'::regprocedure,
      'public.forecast_accuracy(uuid[], date, integer)'::regprocedure,
      'public.item_velocity(uuid[], date)'::regprocedure
    )
      and not p.prosecdef
      and p.proconfig @> array['search_path=""']
  ),
  4,
  'the four analytics functions stay security invoker with an empty search_path'
);

select is(
  (select prosecdef and proconfig @> array['search_path=""'] from pg_proc where oid = 'public.refresh_my_analytics(date, date, uuid)'::regprocedure),
  true,
  'refresh_my_analytics stays security definer with an empty search_path'
);

select ok(
  not has_function_privilege('anon', 'public.refresh_my_analytics(date, date, uuid)', 'execute'),
  'anon still cannot run refresh_my_analytics'
);

select ok(
  has_function_privilege('authenticated', 'public.period_compare(uuid[], text, date)', 'execute')
    and has_function_privilege('authenticated', 'public.month_pace(uuid[], date, date)', 'execute')
    and has_function_privilege('authenticated', 'public.forecast_accuracy(uuid[], date, integer)', 'execute')
    and has_function_privilege('authenticated', 'public.item_velocity(uuid[], date)', 'execute'),
  'authenticated keeps execute on the four analytics functions'
);

select set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
set local role authenticated;

select throws_ok(
  'select public.refresh_my_analytics(''2026-03-01'', ''2026-03-10'', gen_random_uuid())',
  '42501',
  'refresh_my_analytics is limited to tenants where the caller is an owner or manager',
  'an authenticated stranger cannot refresh a tenant'
);

select throws_ok(
  'select public.refresh_my_analytics(''2026-03-10'', ''2026-03-01'', gen_random_uuid())',
  '22023',
  'refresh_my_analytics needs a closed date range',
  'a stranger''s reversed range is refused with 22023 before any tenant is looked at'
);

select throws_ok(
  format('select * from public.item_velocity(%L::uuid[], %L::date)', fifty_one_ids, anchor),
  '22023',
  'item_velocity needs store_ids with 0 to 50 store ids',
  'an authenticated caller gets the same store-count refusal'
) from fixture;

select is(
  (select count(*)::int from public.period_compare(array[gen_random_uuid()], 'day', '2026-03-18') where invoices > 0),
  0,
  'a store id the caller cannot read gives no invoices'
);

reset role;

select * from finish();
rollback;
