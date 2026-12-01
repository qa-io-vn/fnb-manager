-- The GitHub dispatcher (ADR-082, migration github_dispatcher): pg_cron starts the nightly Sync and Regression pack
-- through GitHub's workflow-dispatch API with a token kept in Vault.
-- Techniques: equivalence partitions and boundary values of the repository slug (lengths 1, 39, 40, 100, 101; the
-- allowed characters; "..", ".", slashes, quotes, SQL meta-characters, spaces, control and non-ASCII characters, URL
-- parts); a decision table of enabled × token in Vault (none, malformed, usable) × job known; state transitions
-- off → dispatch → enable → dispatch → check → dispatch again → disable → disable again, enable twice; the pg_cron rows
-- after enable and disable; the exact request pg_net queues (URL, body, headers, timeout); every answer class from rows
-- of net._http_response with the boundaries of 2xx, of the status (99, 600), of the 200-character detail and of the
-- 10-minute wait; a decision table of the once-a-night rule over every outcome of the night's row; the night boundary
-- at midnight in Asia/Ho_Chi_Minh, on its own and through that rule; a dispatch settling earlier attempts first; the
-- token's length at 1,024 and 1,025; the 90-day retention; privileges of anon, authenticated and service_role; and
-- error guessing of the token leaking into a table, a result, a cron command, a notice or a stored error, whole or cut.
--
-- Nothing here reaches GitHub: the whole file runs in one transaction that is rolled back, and pg_net's worker sends
-- only committed rows of net.http_request_queue. The token is a fake made in this transaction with vault.create_secret.
begin;
select plan(91);

create temp table results (step text primary key, answer jsonb);
create temp table other_jobs as
select jobid, jobname, schedule, command, active from cron.job where coalesce(jobname, '') not like 'github-dispatch-%';

create function pg_temp.app_tables_holding(p_needle text)
returns text[]
language plpgsql
as $$
declare
  v_table regclass;
  v_hit boolean;
  v_found text[] := '{}';
begin
  for v_table in
    select c.oid::regclass from pg_class c where c.relnamespace = 'app'::regnamespace and c.relkind in ('r', 'p') order by 1
  loop
    execute format('select exists (select 1 from %s x where strpos(x::text, $1) > 0)', v_table) into v_hit using p_needle;
    if v_hit then
      v_found := v_found || v_table::text;
    end if;
  end loop;
  return v_found;
end;
$$;

-- 1. The starting state: off, no job, no token -------------------------------------------------------------------------

select has_table('app', 'github_dispatch_settings', 'the dispatcher has its settings row table');
select has_table('app', 'github_dispatches', 'and its log');
select results_eq(
  $$select enabled, repository from app.github_dispatch_settings$$,
  $$values (false, null::text)$$,
  'the migration leaves the dispatcher off, with no repository'
);
select is((select count(*)::int from cron.job where jobname like 'github-dispatch-%'), 0, 'the migration schedules no dispatcher job, so the local stack and CI never call GitHub');
select is((select count(*)::int from vault.secrets where name = 'github_dispatch_token'), 0, 'the stack holds no dispatch token (this file makes its own fake one)');
select results_eq(
  $$select job, workflow, inputs, cron_job, schedule from app.github_dispatch_jobs() order by job$$,
  $$values ('regression'::text, 'regression.yml'::text, '{"pack": "regression"}'::jsonb, 'github-dispatch-regression'::text, '40 19 * * *'::text),
           ('sync', 'sync.yml', '{"kind": "nightly"}'::jsonb, 'github-dispatch-sync', '23 20 * * *')$$,
  'the allow-list holds exactly the nightly Regression pack at 19:40 UTC (02:40 in Vietnam) and the nightly Sync at 20:23 UTC (03:23)'
);

-- 2. The repository slug ------------------------------------------------------------------------------------------------

select is(
  (
    select array_agg(v.slug)
    from (
      values
        ('a/b'),
        ('example-owner/example-repo'),
        ('a1/b'),
        ('O9/Repo_name.v2-x'),
        ('o-o/.github'),
        ('o/a.b'),
        ('o/a_b-c.d'),
        (repeat('a', 39) || '/r'),
        ('a' || repeat('-b', 19) || '/r'),
        ('o/' || repeat('r', 100))
    ) as v (slug)
    where not app.github_repository_valid(v.slug)
  ),
  null::text[],
  'accepted: one character each side, letters, digits, inner hyphens, a repository with dots, underscores and a leading dot, an owner of 39 and a repository of 100 characters'
);
select is(
  (
    select array_agg(coalesce(v.slug, '<null>'))
    from (
      values
        (null::text),
        (''),
        ('a'),
        ('/b'),
        ('a/'),
        ('/'),
        (repeat('a', 40) || '/r'),
        ('o/' || repeat('r', 101)),
        ('-o/r'),
        ('o-/r'),
        ('-/r'),
        ('o_o/r'),
        ('o.o/r'),
        ('o/r/x'),
        ('o//r'),
        ('o/..'),
        ('o/a..b'),
        ('o/.'),
        ('../r'),
        ('o/r/../../x'),
        ('o/r''x'),
        ('o/r"x'),
        ('o/r'';drop table app.github_dispatches;--'),
        ('o/r;select 1'),
        ('o/r%2e%2e'),
        ('o/r?ref=x'),
        ('o/r#x'),
        ('o/r x'),
        (' o/r'),
        ('o/r '),
        ('o/r' || chr(10)),
        ('o/r' || chr(13) || chr(10) || 'X: y'),
        ('o/r' || chr(9)),
        ('o/r\x'),
        ('o/r@x'),
        ('o/r:443'),
        ('https://evil.example/r'),
        ('evil.example/r'),
        ('ö/r'),
        ('o/ŕ'),
        ('o/r' || chr(8203))
    ) as v (slug)
    where app.github_repository_valid(v.slug) is distinct from false
  ),
  null::text[],
  'refused: null, empty, no or extra slash, an owner of 40 or a repository of 101 characters, hyphens at the owner''s edges, dots or underscores in the owner, "..", ".", quotes, SQL meta-characters, a percent escape, a query, a fragment, spaces, control characters, a backslash, a user or port, a URL, non-ASCII and invisible characters'
);
select results_eq(
  $$select app.github_repository_valid('o/r--x'), app.github_repository_valid('o/r..'), app.github_repository_valid('o/.r')$$,
  $$values (true, false, true)$$,
  'a double hyphen in a repository name is a valid name (it only ever goes into a URL path, never into SQL text), ".." anywhere is refused, a leading dot is allowed'
);
select throws_ok(
  $$select app.enable_github_dispatch('o/..')$$,
  '22023',
  'enable_github_dispatch needs the repository as <owner>/<repository>',
  'enabling refuses a slug with ".."'
);
select throws_ok(
  $$select app.enable_github_dispatch(null)$$,
  '22023',
  'enable_github_dispatch needs the repository as <owner>/<repository>',
  'and a missing slug'
);
select throws_ok(
  $$select app.enable_github_dispatch('o/r'';select 1;--')$$,
  '22023',
  'enable_github_dispatch needs the repository as <owner>/<repository>',
  'and a slug carrying SQL, without echoing it'
);
select results_eq(
  $$select s.enabled, s.repository, (select count(*)::int from cron.job where jobname like 'github-dispatch-%') from app.github_dispatch_settings s$$,
  $$values (false, null::text, 0)$$,
  'a refused enable changes nothing and schedules nothing'
);
select throws_ok(
  $$update app.github_dispatch_settings set repository = 'o/r x'$$,
  '23514',
  null,
  'the settings row itself refuses an invalid slug'
);
select throws_ok(
  $$update app.github_dispatch_settings set enabled = true$$,
  '23514',
  null,
  'and being on without a repository'
);

-- 3. An unknown job is refused before anything else ---------------------------------------------------------------------

select throws_ok($$select app.dispatch_github_workflow('deploy')$$, '22023', 'dispatch_github_workflow knows only the jobs regression and sync', 'an unknown job is refused');
select throws_ok($$select app.dispatch_github_workflow('SYNC')$$, '22023', 'dispatch_github_workflow knows only the jobs regression and sync', 'job names are exact: no other case');
select throws_ok($$select app.dispatch_github_workflow('sync ')$$, '22023', 'dispatch_github_workflow knows only the jobs regression and sync', 'no trailing space');
select throws_ok($$select app.dispatch_github_workflow('')$$, '22023', 'dispatch_github_workflow knows only the jobs regression and sync', 'no empty job');
select throws_ok($$select app.dispatch_github_workflow(null)$$, '22023', 'dispatch_github_workflow knows only the jobs regression and sync', 'no missing job');
select throws_ok($$select app.dispatch_github_workflow('sync.yml')$$, '22023', 'dispatch_github_workflow knows only the jobs regression and sync', 'no workflow file name');
select throws_ok($$select app.dispatch_github_workflow('sync'');select 1;--')$$, '22023', 'dispatch_github_workflow knows only the jobs regression and sync', 'no job carrying SQL');
select is((select count(*)::int from app.github_dispatches), 0, 'a refused job records nothing');

-- 4. The decision table: enabled × token × job known --------------------------------------------------------------------

-- Off, no token.
insert into results select 'off-no-token', app.dispatch_github_workflow('sync');
select results_eq(
  $$select answer ->> 'outcome', answer -> 'request_id' from results where step = 'off-no-token'$$,
  $$values ('not_configured'::text, 'null'::jsonb)$$,
  'off and without a token: not_configured, no request'
);

-- Off, with a token.
select isnt(vault.create_secret('test-token-not-real', 'github_dispatch_token', 'pgTAP 352: a fake token, rolled back'), null::uuid, 'a fake token is stored in Vault inside this transaction');
insert into results select 'off-token', app.dispatch_github_workflow('regression');
select results_eq(
  $$select answer ->> 'outcome', answer -> 'request_id' from results where step = 'off-token'$$,
  $$values ('not_configured'::text, 'null'::jsonb)$$,
  'off with a token: still not_configured and nothing sent'
);
select throws_ok($$select app.dispatch_github_workflow('nightly')$$, '22023', 'dispatch_github_workflow knows only the jobs regression and sync', 'off with a token, an unknown job is still refused');

-- On, no token.
delete from vault.secrets where name = 'github_dispatch_token';
insert into results select 'enable-1', app.enable_github_dispatch('example-owner/example-repo');
select is((select answer -> 'token_stored' from results where step = 'enable-1'), 'false'::jsonb, 'enabling says when Vault holds no token');
select results_eq(
  $$select enabled, repository from app.github_dispatch_settings$$,
  $$values (true, 'example-owner/example-repo'::text)$$,
  'enabling stores the repository and turns the dispatcher on'
);
insert into results select 'on-no-token', app.dispatch_github_workflow('sync');
select results_eq(
  $$select answer ->> 'outcome', answer -> 'request_id', d.detail
    from results r join app.github_dispatches d on d.id = (r.answer ->> 'id')::bigint where r.step = 'on-no-token'$$,
  $$values ('not_configured'::text, 'null'::jsonb, 'no github_dispatch_token in Vault'::text)$$,
  'on without a token: not_configured, and the log says why'
);

-- On, a token that is not a bearer token.
select isnt(vault.create_secret('test token not real', 'github_dispatch_token', 'pgTAP 352: malformed'), null::uuid, 'a malformed fake token is stored');
insert into results select 'on-token-space', app.dispatch_github_workflow('sync');
do $$ begin perform vault.update_secret((select id from vault.secrets where name = 'github_dispatch_token'), 'test-token' || chr(13) || chr(10) || 'X-Injected: 1'); end $$;
insert into results select 'on-token-crlf', app.dispatch_github_workflow('sync');
do $$ begin perform vault.update_secret((select id from vault.secrets where name = 'github_dispatch_token'), repeat('t', 1025)); end $$;
insert into results select 'on-token-long', app.dispatch_github_workflow('sync');
select results_eq(
  $$select r.step, r.answer ->> 'outcome', d.detail
    from results r join app.github_dispatches d on d.id = (r.answer ->> 'id')::bigint
    where r.step in ('on-token-space', 'on-token-crlf', 'on-token-long') order by r.step$$,
  $$values ('on-token-crlf'::text, 'not_configured'::text, 'the github_dispatch_token in Vault is not a bearer token'::text),
           ('on-token-long', 'not_configured', 'the github_dispatch_token in Vault is not a bearer token'),
           ('on-token-space', 'not_configured', 'the github_dispatch_token in Vault is not a bearer token')$$,
  'a token with a space, with a line break that would inject a header, or over 1,024 characters is never sent'
);

-- On, a usable token: sent.
do $$ begin perform vault.update_secret((select id from vault.secrets where name = 'github_dispatch_token'), 'test-token-not-real'); end $$;
select is(
  (select count(*)::int from net.http_request_queue where url like 'https://api.github.com/%'),
  0,
  'nothing was queued for GitHub while the dispatcher was off or the token unusable'
);
insert into results select 'sync-1', app.dispatch_github_workflow('sync');
insert into results select 'regression-1', app.dispatch_github_workflow('regression');
select results_eq(
  $$select step, answer ->> 'job', answer ->> 'outcome', (answer ->> 'request_id') is not null from results where step in ('sync-1', 'regression-1') order by step$$,
  $$values ('regression-1'::text, 'regression'::text, 'pending'::text, true), ('sync-1', 'sync', 'pending', true)$$,
  'on with a token: each job is sent and recorded pending with its pg_net request'
);
select is(
  (
    select jsonb_build_object(
      'method', q.method::text,
      'url', q.url,
      'body', convert_from(q.body, 'UTF8')::jsonb,
      'headers', q.headers,
      'timeout_milliseconds', q.timeout_milliseconds
    )
    from net.http_request_queue q where q.id = (select (answer ->> 'request_id')::bigint from results where step = 'sync-1')
  ),
  jsonb_build_object(
    'method', 'POST',
    'url', 'https://api.github.com/repos/example-owner/example-repo/actions/workflows/sync.yml/dispatches',
    'body', '{"ref": "main", "inputs": {"kind": "nightly"}}'::jsonb,
    'headers', '{"Accept": "application/vnd.github+json", "Authorization": "Bearer test-token-not-real", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "nightly-dispatcher (pg_net)", "Content-Type": "application/json"}'::jsonb,
    'timeout_milliseconds', 15000
  ),
  'the Sync request: POST to the workflow''s dispatches endpoint, ref main with kind nightly, the four GitHub headers and a 15 s timeout'
);
select is(
  (
    select jsonb_build_object('method', q.method::text, 'url', q.url, 'body', convert_from(q.body, 'UTF8')::jsonb, 'headers', q.headers)
    from net.http_request_queue q where q.id = (select (answer ->> 'request_id')::bigint from results where step = 'regression-1')
  ),
  jsonb_build_object(
    'method', 'POST',
    'url', 'https://api.github.com/repos/example-owner/example-repo/actions/workflows/regression.yml/dispatches',
    'body', '{"ref": "main", "inputs": {"pack": "regression"}}'::jsonb,
    'headers', '{"Accept": "application/vnd.github+json", "Authorization": "Bearer test-token-not-real", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "nightly-dispatcher (pg_net)", "Content-Type": "application/json"}'::jsonb
  ),
  'the Regression request: regression.yml, ref main with pack regression, the same headers'
);
select is(
  (select count(*)::int from net.http_request_queue where url like 'https://api.github.com/%'),
  2,
  'exactly the two requests are queued'
);
select throws_ok($$select app.dispatch_github_workflow('regression-smoke')$$, '22023', 'dispatch_github_workflow knows only the jobs regression and sync', 'on with a token, an unknown job is refused');
select is(
  (select count(*)::int from net.http_request_queue where url like 'https://api.github.com/%'),
  2,
  'and queues nothing'
);
select is(
  (select count(*)::int from app.github_dispatches where request_id is not null),
  2,
  'only the two sent dispatches hold a request id'
);

-- The same night again: never twice.
insert into results select 'sync-2', app.dispatch_github_workflow('sync');
select results_eq(
  $$select answer ->> 'outcome', answer -> 'request_id' from results where step = 'sync-2'$$,
  $$values ('already_dispatched'::text, 'null'::jsonb)$$,
  'a second dispatch of the Sync while the first is pending this night is refused as already_dispatched'
);
select is(
  (select count(*)::int from net.http_request_queue where url like 'https://api.github.com/%'),
  2,
  'and sends nothing'
);

-- 5. The pg_cron jobs ----------------------------------------------------------------------------------------------------

select results_eq(
  $$select jobname, schedule, command, active, username from cron.job where jobname like 'github-dispatch-%' order by jobname$$,
  $$values ('github-dispatch-check'::text, '*/10 19-21 * * *'::text, 'select app.check_github_dispatches()'::text, true, 'postgres'::text),
           ('github-dispatch-regression', '40 19 * * *', 'select app.dispatch_github_workflow(''regression'')', true, 'postgres'),
           ('github-dispatch-sync', '23 20 * * *', 'select app.dispatch_github_workflow(''sync'')', true, 'postgres')$$,
  'enabling schedules the two dispatches and the check, in UTC, as postgres'
);
select is(
  (select answer -> 'jobs' from results where step = 'enable-1'),
  '[{"job": "regression", "workflow": "regression.yml", "cron_job": "github-dispatch-regression", "schedule_utc": "40 19 * * *"}, {"job": "sync", "workflow": "sync.yml", "cron_job": "github-dispatch-sync", "schedule_utc": "23 20 * * *"}]'::jsonb,
  'and answers what it scheduled'
);
create temp table jobs_before as select jobid, jobname from cron.job where jobname like 'github-dispatch-%';
insert into results select 'enable-2', app.enable_github_dispatch('other-owner/other.repo');
select results_eq(
  $$select j.jobid, j.jobname from cron.job j where j.jobname like 'github-dispatch-%' order by j.jobname$$,
  $$select jobid, jobname from jobs_before order by jobname$$,
  'enabling twice keeps the same three jobs instead of adding more'
);
select results_eq(
  $$select repository, enabled, (select answer -> 'token_stored' from results where step = 'enable-2') from app.github_dispatch_settings$$,
  $$values ('other-owner/other.repo'::text, true, 'true'::jsonb)$$,
  'and updates the repository; with the token in Vault it says so'
);
select results_eq(
  $$select jobid, jobname, schedule, command, active from cron.job where coalesce(jobname, '') not like 'github-dispatch-%' order by jobid$$,
  $$select jobid, jobname, schedule, command, active from other_jobs order by jobid$$,
  'enabling leaves the other pg_cron jobs alone'
);
update app.github_dispatch_settings set repository = 'example-owner/example-repo';

-- 6. Reading GitHub's answers ------------------------------------------------------------------------------------------

-- The regression request answered 204; the sync request has no answer yet.
insert into net._http_response (id, status_code, content, timed_out, created)
values ((select (answer ->> 'request_id')::bigint from results where step = 'regression-1'), 204, '', false, now());
select is(app.check_github_dispatches(now() + interval '1 minute'), 1, 'the check settles the answered request only');
select results_eq(
  $$select d.job, d.outcome, d.http_status, d.detail, d.checked_at from app.github_dispatches d where d.request_id is not null order by d.job$$,
  $$values ('regression'::text, 'ok'::text, 204, null::text, now() + interval '1 minute'), ('sync', 'pending', null, null, null)$$,
  'the 204 is recorded ok; the unanswered Sync stays pending'
);
select is(app.check_github_dispatches(now() + interval '9 minutes 59 seconds'), 0, 'just under 10 minutes without an answer the Sync is still pending');
select is((select outcome from app.github_dispatches where job = 'sync' and request_id is not null), 'pending', 'pending');
select is(app.check_github_dispatches(now() + interval '10 minutes'), 1, 'at 10 minutes it is settled');
select results_eq(
  $$select outcome, http_status, detail from app.github_dispatches where job = 'sync' and request_id is not null$$,
  $$values ('not_sent'::text, null::integer, 'pg_net never sent it; removed from its queue'::text)$$,
  'as not_sent, since pg_net still held it unsent'
);
select is(
  (select count(*)::int from net.http_request_queue where id = (select (answer ->> 'request_id')::bigint from results where step = 'sync-1')),
  0,
  'and the request, with its Authorization header, is removed from pg_net''s queue'
);

-- A request that never reached GitHub does not block the night; one GitHub accepted does.
insert into results select 'sync-3', app.dispatch_github_workflow('sync');
select is((select answer ->> 'outcome' from results where step = 'sync-3'), 'pending', 'after not_sent the Sync can be sent again the same night');
insert into results select 'regression-2', app.dispatch_github_workflow('regression');
select is((select answer ->> 'outcome' from results where step = 'regression-2'), 'already_dispatched', 'after ok the Regression is not sent again the same night');

-- The night boundary is midnight in Vietnam.
select results_eq(
  $$select app.github_dispatch_night('2026-12-01 16:59:59.999+00'), app.github_dispatch_night('2026-12-01 17:00:00+00'), app.github_dispatch_night('2026-12-01 20:23:00+00')$$,
  $$values ('2026-12-01'::date, '2026-12-02'::date, '2026-12-02'::date)$$,
  'the night turns at 17:00 UTC (midnight in Vietnam): 23:59:59.999 is the earlier night, 00:00 and 03:23 the next'
);
update app.github_dispatches set requested_at = requested_at - interval '1 day' where job = 'regression' and outcome = 'ok';
insert into results select 'regression-3', app.dispatch_github_workflow('regression');
select is((select answer ->> 'outcome' from results where step = 'regression-3'), 'pending', 'an ok dispatch of the previous night does not block the next night');

-- Every answer class, on synthetic pending rows.
insert into app.github_dispatches (job, workflow, request_id, outcome, requested_at)
select 'sync', 'sync.yml', v.request_id, 'pending', now()
from (values (-352001), (-352002), (-352003), (-352004), (-352005), (-352006), (-352007), (-352008), (-352009), (-352010),
             (-352011), (-352012), (-352013), (-352014), (-352015), (-352016), (-352017), (-352019), (-352020), (-352021),
             (-352022), (-352023)) as v (request_id);
insert into app.github_dispatches (job, workflow, request_id, outcome, requested_at)
values ('sync', 'sync.yml', -352018, 'pending', now() - interval '11 minutes');
insert into net._http_response (id, status_code, content, timed_out, error_msg, created)
values
  (-352001, 200, '{"workflow_run_id": 1}', false, null, now()),
  (-352002, 299, '', false, null, now()),
  (-352003, 199, '', false, null, now()),
  (-352004, 300, '', false, null, now()),
  (-352005, 401, '{"message": "Bad credentials", "documentation_url": "https://docs.github.com/rest"}', false, null, now()),
  (-352006, 403, '{"message": "Resource not accessible by personal access token"}', false, null, now()),
  (-352007, 404, '{"message": "Not Found"}', false, null, now()),
  (-352008, 422, '{"message": "Unexpected inputs provided: [\"x\"]"}', false, null, now()),
  (-352009, 500, '<html>Unicorn!</html>', false, null, now()),
  (-352010, 429, '{"message": "rate limit"}', false, null, now()),
  (-352011, null, null, true, 'Timeout of 15000 ms reached', now()),
  (-352012, null, null, null, 'Timeout was reached', now()),
  (-352013, null, null, false, 'Couldn''t resolve host name', now()),
  (-352014, 422, '{"message": "token test-token-not-real is not allowed"}', false, null, now()),
  (-352015, null, null, false, 'proxy said Bearer test-token-not-real', now()),
  (-352016, 422, '{"message": "line one\nline two\tend"}', false, null, now()),
  (-352017, 422, '[1, 2]', false, null, now()),
  -- The token straddles the cut at 200 characters: 180 + 7 characters come before it.
  (-352019, 422, jsonb_build_object('message', repeat('x', 180) || ' token test-token-not-real')::text, false, null, now()),
  (-352020, 422, jsonb_build_object('message', repeat('m', 300))::text, false, null, now()),
  (-352021, 99, '', false, null, now()),
  (-352022, 600, '{"message": "odd"}', false, null, now()),
  (-352023, null, null, true, 'Operation aborted', now());
select is(app.check_github_dispatches(now() + interval '1 minute'), 23, 'the check settles every answered row and the old unanswered one');
select results_eq(
  $$select request_id, outcome, http_status, detail from app.github_dispatches where request_id between -352023 and -352001 order by request_id desc$$,
  $$values
    (-352001::bigint, 'ok'::text, 200, null::text),
    (-352002, 'ok', 299, null),
    (-352003, 'http_error', 199, null),
    (-352004, 'http_error', 300, null),
    (-352005, 'token_refused', 401, 'Bad credentials'),
    (-352006, 'token_refused', 403, 'Resource not accessible by personal access token'),
    (-352007, 'not_found', 404, 'Not Found'),
    (-352008, 'rejected', 422, 'Unexpected inputs provided: ["x"]'),
    (-352009, 'http_error', 500, null),
    (-352010, 'http_error', 429, 'rate limit'),
    (-352011, 'timed_out', null, 'Timeout of 15000 ms reached'),
    (-352012, 'timed_out', null, 'Timeout was reached'),
    (-352013, 'failed', null, 'Couldn''t resolve host name'),
    (-352014, 'rejected', 422, 'withheld: the answer quoted the token'),
    (-352015, 'failed', null, 'withheld: the answer quoted the token'),
    (-352016, 'rejected', 422, 'line one line two end'),
    (-352017, 'rejected', 422, null),
    (-352018, 'no_answer', null, 'pg_net kept no answer'),
    (-352019, 'rejected', 422, 'withheld: the answer quoted the token'),
    (-352020, 'rejected', 422, repeat('m', 200)),
    (-352021, 'http_error', null, null),
    (-352022, 'http_error', null, 'odd'),
    (-352023, 'timed_out', null, 'Operation aborted')$$,
  'each answer class: 2xx ok at 200 and 299, 199 and 300 http_error, 401/403 token_refused, 404 not_found, 422 rejected, 500 and 429 http_error, a timeout by flag or by message, a transport error, an answer quoting the token withheld, control characters flattened, a JSON answer without a message, an old request pg_net neither holds nor answered, a token straddling the 200-character cut withheld, a 300-character message cut to 200, statuses 99 and 600 kept as http_error without a status, and a timeout by flag alone'
);

-- Retention.
insert into app.github_dispatches (job, workflow, outcome, requested_at, checked_at)
values ('sync', 'sync.yml', 'not_configured', now() - interval '90 days 1 second', now() - interval '90 days'),
       ('sync', 'sync.yml', 'not_configured', now() - interval '90 days', now() - interval '90 days'),
       ('regression', 'regression.yml', 'not_configured', now() - interval '89 days', now() - interval '89 days');
select lives_ok($$select app.check_github_dispatches()$$, 'the check runs its retention');
select is(
  (select count(*)::int from app.github_dispatches where requested_at < now() - interval '80 days'),
  2,
  'it deletes rows older than 90 days and keeps the rows of exactly 90 and of 89 days'
);

-- 6b. The once-a-night rule, outcome by outcome ---------------------------------------------------------------------------

-- Each case leaves one row of the Sync, with the given outcome, at the given instant (none: no row), and dispatches the
-- Sync: the answer and how many requests that dispatch queued.
create temp table once_a_night (step text primary key, answer text);
create function pg_temp.dispatch_after(p_outcome text, p_requested_at timestamptz default now())
returns text
language plpgsql
as $$
declare
  v_queued integer;
  v_answer jsonb;
begin
  delete from app.github_dispatches d where d.job = 'sync';
  if p_outcome is not null then
    insert into app.github_dispatches (job, workflow, request_id, outcome, requested_at, checked_at)
    values (
      'sync',
      'sync.yml',
      case when p_outcome in ('not_configured', 'already_dispatched', 'error') then null else -352900 end,
      p_outcome,
      p_requested_at,
      case when p_outcome = 'pending' then null else p_requested_at end
    );
  end if;
  select count(*)::int into v_queued from net.http_request_queue q where q.url like 'https://api.github.com/%';
  v_answer := app.dispatch_github_workflow('sync');
  return format(
    '%s, %s queued',
    v_answer ->> 'outcome',
    (select count(*)::int from net.http_request_queue q where q.url like 'https://api.github.com/%') - v_queued
  );
end;
$$;

-- A decision table over the outcome of the night's only row: GitHub may already run the job after pending, ok,
-- timed_out (pg_net gave up, GitHub may have accepted it) and no_answer, so those block; every other outcome means
-- GitHub never accepted it (or nothing was sent), so a retry the same night, by hand after a token rotation, is sent.
insert into once_a_night
select 'outcome ' || coalesce(v.outcome, '(no row)'), pg_temp.dispatch_after(v.outcome)
from (
  values ('pending'), ('ok'), ('timed_out'), ('no_answer'), ('failed'), ('http_error'), ('token_refused'), ('not_found'),
         ('rejected'), ('error'), ('not_configured'), ('already_dispatched'), ('not_sent'), (null)
) as v (outcome);
select results_eq(
  $$select step, answer from once_a_night where step like 'outcome %' order by step$$,
  $$values
    ('outcome (no row)'::text, 'pending, 1 queued'::text),
    ('outcome already_dispatched', 'pending, 1 queued'),
    ('outcome error', 'pending, 1 queued'),
    ('outcome failed', 'pending, 1 queued'),
    ('outcome http_error', 'pending, 1 queued'),
    ('outcome no_answer', 'already_dispatched, 0 queued'),
    ('outcome not_configured', 'pending, 1 queued'),
    ('outcome not_found', 'pending, 1 queued'),
    ('outcome not_sent', 'pending, 1 queued'),
    ('outcome ok', 'already_dispatched, 0 queued'),
    ('outcome pending', 'already_dispatched, 0 queued'),
    ('outcome rejected', 'pending, 1 queued'),
    ('outcome timed_out', 'already_dispatched, 0 queued'),
    ('outcome token_refused', 'pending, 1 queued')$$,
  'the night''s only row blocks a second Sync when it is pending, ok, timed_out or no_answer, and no other outcome does'
);

-- The night is the date in Vietnam: an ok Sync a microsecond before the last midnight in Vietnam is the previous night,
-- one at that midnight is tonight's, whatever the hour the suite runs (a UTC date or a rolling window fails one of them).
insert into once_a_night
select 'ok just before midnight', pg_temp.dispatch_after('ok', date_trunc('day', now() at time zone 'Asia/Ho_Chi_Minh') at time zone 'Asia/Ho_Chi_Minh' - interval '1 microsecond');
insert into once_a_night
select 'ok at midnight', pg_temp.dispatch_after('ok', date_trunc('day', now() at time zone 'Asia/Ho_Chi_Minh') at time zone 'Asia/Ho_Chi_Minh');
select results_eq(
  $$select step, answer from once_a_night where step like 'ok %' order by step$$,
  $$values ('ok at midnight'::text, 'already_dispatched, 0 queued'::text), ('ok just before midnight', 'pending, 1 queued')$$,
  'an ok Sync at 23:59:59.999999 in Vietnam does not block tonight; one at 00:00 does'
);

-- A dispatch first settles the night's earlier attempts. A Sync that pg_net timed out (by its flag, whatever the
-- message) may have reached GitHub: the next dispatch records it timed_out and sends nothing.
delete from app.github_dispatches where job = 'sync';
insert into app.github_dispatches (job, workflow, request_id, outcome, requested_at) values ('sync', 'sync.yml', -352901, 'pending', now());
insert into net._http_response (id, status_code, content, timed_out, error_msg, created) values (-352901, null, null, true, 'Operation aborted', now());
insert into results select 'sync-after-timeout', app.dispatch_github_workflow('sync');
select results_eq(
  $$select (select answer ->> 'outcome' from results where step = 'sync-after-timeout'), (select outcome from app.github_dispatches where request_id = -352901)$$,
  $$values ('already_dispatched'::text, 'timed_out'::text)$$,
  'a Sync that timed out in pg_net is settled timed_out by the next dispatch, which sends nothing'
);

-- A Sync pg_net still holds unsent after 10 minutes (a stopped worker): the next dispatch removes it from the queue,
-- token and all, records it not_sent and sends the Sync again.
delete from app.github_dispatches where job = 'sync';
insert into results select 'sync-stuck', app.dispatch_github_workflow('sync');
update app.github_dispatches set requested_at = requested_at - interval '11 minutes'
where id = (select (answer ->> 'id')::bigint from results where step = 'sync-stuck');
insert into results select 'sync-after-stuck', app.dispatch_github_workflow('sync');
select results_eq(
  $$select d.outcome, (select count(*)::int from net.http_request_queue q where q.id = d.request_id),
           (select answer ->> 'outcome' from results where step = 'sync-after-stuck')
    from app.github_dispatches d where d.id = (select (answer ->> 'id')::bigint from results where step = 'sync-stuck')$$,
  $$values ('not_sent'::text, 0, 'pending'::text)$$,
  'a dispatch settles a Sync left unsent for 11 minutes as not_sent, empties its queue row, and sends again'
);

-- An answer the log can only keep after the clamp and the cut (status 600, a 300-character message) is settled by the
-- next dispatch, which still sends: without them the log's CHECKs would fail every later dispatch.
delete from app.github_dispatches where job = 'sync';
insert into app.github_dispatches (job, workflow, request_id, outcome, requested_at) values ('sync', 'sync.yml', -352902, 'pending', now());
insert into net._http_response (id, status_code, content, timed_out, error_msg, created)
values (-352902, 600, jsonb_build_object('message', repeat('m', 300))::text, false, null, now());
select lives_ok(
  $$insert into results select 'sync-after-odd-answer', app.dispatch_github_workflow('sync')$$,
  'a dispatch that first settles an answer with status 600 and a 300-character message does not fail'
);
select results_eq(
  $$select d.outcome, d.http_status, length(d.detail), (select answer ->> 'outcome' from results where step = 'sync-after-odd-answer')
    from app.github_dispatches d where d.request_id = -352902$$,
  $$values ('http_error'::text, null::integer, 200, 'pending'::text)$$,
  'it records http_error without a status and with the message cut to 200 characters, and sends the Sync'
);

-- The token's length at its bound: 1,024 characters are sent (1,025 were refused above).
do $$ begin perform vault.update_secret((select id from vault.secrets where name = 'github_dispatch_token'), repeat('t', 1024)); end $$;
insert into once_a_night select 'token of 1,024 characters', pg_temp.dispatch_after(null);
select results_eq(
  $$select o.answer, q.headers ->> 'Authorization' = 'Bearer ' || repeat('t', 1024)
    from once_a_night o
    cross join app.github_dispatches d
    join net.http_request_queue q on q.id = d.request_id
    where o.step = 'token of 1,024 characters' and d.job = 'sync' and d.outcome = 'pending'$$,
  $$values ('pending, 1 queued'::text, true)$$,
  'a token of exactly 1,024 characters is sent as the bearer'
);
delete from net.http_request_queue q where q.headers ->> 'Authorization' = 'Bearer ' || repeat('t', 1024);
do $$ begin perform vault.update_secret((select id from vault.secrets where name = 'github_dispatch_token'), 'test-token-not-real'); end $$;

-- 7. Disable, disable again, enable again -------------------------------------------------------------------------------

select lives_ok($$select app.disable_github_dispatch()$$, 'disabling works');
select results_eq(
  $$select s.enabled, (select count(*)::int from cron.job where jobname like 'github-dispatch-%') from app.github_dispatch_settings s$$,
  $$values (false, 0)$$,
  'disabling turns the dispatcher off and removes its three jobs'
);
select results_eq(
  $$select jobid, jobname, schedule, command, active from cron.job where coalesce(jobname, '') not like 'github-dispatch-%' order by jobid$$,
  $$select jobid, jobname, schedule, command, active from other_jobs order by jobid$$,
  'and leaves the other pg_cron jobs alone'
);
select is((select count(*)::int from vault.secrets where name = 'github_dispatch_token'), 1, 'disabling leaves the token in Vault for the owner to keep or delete');
insert into results select 'off-again', app.dispatch_github_workflow('sync');
select is((select answer ->> 'outcome' from results where step = 'off-again'), 'not_configured', 'a dispatch after disabling sends nothing');
select lives_ok($$select app.disable_github_dispatch()$$, 'disabling when off is harmless');
select results_eq(
  $$select s.enabled, (select count(*)::int from cron.job where jobname like 'github-dispatch-%') from app.github_dispatch_settings s$$,
  $$values (false, 0)$$,
  'and changes nothing'
);
insert into results select 'enable-3', app.enable_github_dispatch('example-owner/example-repo');
select is((select count(*)::int from cron.job where jobname like 'github-dispatch-%'), 3, 'enabling again schedules the three jobs again');

-- 8. The token is never anywhere but Vault and pg_net's queue ----------------------------------------------------------

select is(pg_temp.app_tables_holding('test-token-not-real'), '{}'::text[], 'no table of the app schema holds the token');
select is((select count(*)::int from results where answer::text like '%test-token%'), 0, 'no answer of enable, dispatch or check holds it');
select is((select count(*)::int from cron.job where command like '%test-token%'), 0, 'no pg_cron command holds it');
select is(
  (
    select array_agg(p.proname::text order by p.proname)
    from pg_proc p
    where p.pronamespace = 'app'::regnamespace
      and p.proname in ('github_repository_valid', 'github_dispatch_jobs', 'github_dispatch_night', 'check_github_dispatches', 'dispatch_github_workflow', 'enable_github_dispatch', 'disable_github_dispatch')
      and (p.prosrc ~* 'raise\s+(notice|warning|info|log|debug)' or p.prosrc ~* 'raise[^;]*v_token' or p.prosrc ~* 'sqlerrm' or p.prosrc ~* 'return[^;]*v_token')
  ),
  null::text[],
  'no dispatcher function raises a notice, puts the token in an error, returns it, or copies an error text that could hold it'
);
select is(
  (
    select count(*)::int
    from net.http_request_queue q
    where q.url like 'https://api.github.com/%'
      and q.headers ->> 'Authorization' = 'Bearer test-token-not-real'
      and q.url ~ '^https://api\.github\.com/repos/example-owner/example-repo/actions/workflows/(sync|regression)\.yml/dispatches$'
  ),
  (select count(*)::int from net.http_request_queue q where q.url like 'https://api.github.com/%'),
  'the token sits only in pg_net''s queue, and only on requests to the allowed workflow endpoints'
);

-- 9. Who may do what --------------------------------------------------------------------------------------------------

select is(
  (
    select array_agg(r.role_name || ' ' || f.signature)
    from (values ('anon'), ('authenticated'), ('service_role'), ('public')) as r (role_name)
    cross join (
      values
        ('app.github_repository_valid(text)'),
        ('app.github_dispatch_jobs()'),
        ('app.github_dispatch_night(timestamptz)'),
        ('app.check_github_dispatches(timestamptz)'),
        ('app.dispatch_github_workflow(text)'),
        ('app.enable_github_dispatch(text)'),
        ('app.disable_github_dispatch()')
    ) as f (signature)
    where case when r.role_name = 'public'
      then exists (select 1 from pg_proc p cross join lateral aclexplode(p.proacl) a where p.oid = f.signature::regprocedure and a.grantee = 0)
      else has_function_privilege(r.role_name, f.signature, 'execute') end
  ),
  null::text[],
  'neither anon, authenticated, service_role nor public may run any dispatcher function'
);
select is(
  (
    select array_agg(r.role_name || ' ' || p.privilege || ' ' || t.table_name)
    from (values ('anon'), ('authenticated'), ('service_role')) as r (role_name)
    cross join (values ('app.github_dispatch_settings'), ('app.github_dispatches')) as t (table_name)
    cross join (values ('select'), ('insert'), ('update'), ('delete'), ('truncate'), ('references'), ('trigger')) as p (privilege)
    where has_table_privilege(r.role_name, t.table_name, p.privilege)
  ),
  null::text[],
  'no API role may read or write the settings or the log'
);
select is(
  (
    select array_agg(r.role_name)
    from (values ('anon'), ('authenticated'), ('service_role')) as r (role_name)
    where has_sequence_privilege(r.role_name, 'app.github_dispatches_id_seq', 'usage')
       or has_sequence_privilege(r.role_name, 'app.github_dispatches_id_seq', 'select')
  ),
  null::text[],
  'nor use the log''s sequence'
);
select is(
  (
    select array_agg(c.relname::text || ':' || c.relrowsecurity || ':' || (select count(*) from pg_policy p where p.polrelid = c.oid) order by c.relname)
    from pg_class c where c.oid in ('app.github_dispatch_settings'::regclass, 'app.github_dispatches'::regclass)
  ),
  array['github_dispatch_settings:true:0', 'github_dispatches:true:0'],
  'both tables have row-level security on and no policy, so no client role reads a row even if granted'
);
select is(
  (
    select array_agg(p.proname::text || ':' || p.prosecdef || ':' || coalesce(array_to_string(p.proconfig, ','), '-') || ':' || pg_get_userbyid(p.proowner) order by p.proname)
    from pg_proc p
    where p.pronamespace = 'app'::regnamespace
      and p.proname in ('check_github_dispatches', 'dispatch_github_workflow', 'enable_github_dispatch', 'disable_github_dispatch')
  ),
  array[
    'check_github_dispatches:true:search_path="":postgres',
    'disable_github_dispatch:true:search_path="":postgres',
    'dispatch_github_workflow:true:search_path="":postgres',
    'enable_github_dispatch:true:search_path="":postgres'
  ],
  'the four functions that touch Vault, pg_net or pg_cron are security definer, owned by postgres, with an empty search_path'
);
select is(
  (
    select array_agg(r.role_name || ' ' || o.what)
    from (values ('anon'), ('authenticated')) as r (role_name)
    cross join (values ('schema vault'), ('vault.secrets'), ('vault.decrypted_secrets'), ('vault.create_secret'), ('vault.update_secret')) as o (what)
    where case o.what
      when 'schema vault' then has_schema_privilege(r.role_name, 'vault', 'usage')
      when 'vault.secrets' then has_table_privilege(r.role_name, 'vault.secrets', 'select')
      when 'vault.decrypted_secrets' then has_table_privilege(r.role_name, 'vault.decrypted_secrets', 'select')
      when 'vault.create_secret' then has_function_privilege(r.role_name, 'vault.create_secret(text, text, text, uuid)', 'execute')
      else has_function_privilege(r.role_name, 'vault.update_secret(uuid, text, text, text, uuid)', 'execute')
    end
  ),
  null::text[],
  'the client roles anon and authenticated can neither reach the vault schema nor read or write a secret'
);
select ok(
  has_table_privilege('service_role', 'vault.decrypted_secrets', 'select'),
  'the platform lets service_role, the server-side key that bypasses RLS and never reaches a client, read Vault (ADR-082 records it)'
);
select ok(
  has_table_privilege('anon', 'net.http_request_queue', 'select')
    and has_table_privilege('authenticated', 'net.http_request_queue', 'select')
    and has_table_privilege('service_role', 'net.http_request_queue', 'select')
    and pg_get_userbyid((select relowner from pg_class where oid = 'net.http_request_queue'::regclass)) = 'supabase_admin',
  'pg_net grants its queue to PUBLIC and supabase_admin owns it, beyond any migration: a role running SQL could read a queued Authorization header (ADR-082 records the guard: no API role logs in, and the Data API does not expose net)'
);
select is(
  (select array_agg(rolname::text order by rolname) from pg_roles where rolname in ('anon', 'authenticated', 'service_role') and rolcanlogin),
  null::text[],
  'no API role can log in: anon, authenticated and service_role are reached only through the Data API, never by SQL of a client''s own'
);

select * from finish();
rollback;
