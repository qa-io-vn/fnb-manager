-- ADR-082: the nightly Sync and the nightly Regression pack start from the database. GitHub's scheduler skipped or
-- delayed this repository's scheduled runs for days, so pg_cron now calls GitHub's workflow-dispatch API through
-- pg_net, with a fine-grained token the owner keeps in Supabase Vault under the name github_dispatch_token.
--
-- Nothing is scheduled here: app.enable_github_dispatch('<owner>/<repository>') schedules the jobs, so the local stack
-- and CI never call GitHub. What may be dispatched is a fixed list (app.github_dispatch_jobs): sync.yml with
-- {"kind": "nightly"} and regression.yml with {"pack": "regression"}, on the branch main, to https://api.github.com
-- only. The GitHub schedules stay as a fallback that skips a night the dispatcher already started
-- (scripts/nightly-already-ran.mjs).
--
-- The token is read from vault.decrypted_secrets at the moment of the call and goes only into the pg_net request's
-- Authorization header; it is never stored in an app table, returned, raised, logged or put in a notice. pg_net keeps
-- the request in net.http_request_queue until its worker sends it (normally within a second of the commit); the check
-- removes a request of the dispatcher that is still unsent after 10 minutes, so a stopped worker cannot keep the token
-- in the queue either.

create function app.github_repository_valid(p_repository text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    p_repository ~ '^[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?/[A-Za-z0-9._-]{1,100}$'
      and position('..' in p_repository) = 0
      and split_part(p_repository, '/', 2) <> '.',
    false
  );
$$;

comment on function app.github_repository_valid(text) is 'whether a text is a GitHub repository as <owner>/<repository>: an owner of 1 to 39 letters, digits and inner hyphens, a repository of 1 to 100 letters, digits, dots, underscores and hyphens, neither "." nor holding ".."; nothing else (no spaces, quotes, slashes, query or URL), so the dispatcher''s URL can only ever be an api.github.com workflow path';

create function app.github_dispatch_jobs()
returns table (job text, workflow text, inputs jsonb, cron_job text, schedule text)
language sql
immutable
set search_path = ''
as $$
  values
    -- 19:40 UTC = 02:40 Asia/Ho_Chi_Minh: the nightly Regression pack at its usual time; its GitHub fallback is 21:40 UTC
    ('regression'::text, 'regression.yml'::text, '{"pack": "regression"}'::jsonb, 'github-dispatch-regression'::text, '40 19 * * *'::text),
    -- 20:23 UTC = 03:23 Asia/Ho_Chi_Minh: the nightly Sync at its usual time. Every store's business day starts at
    -- midnight (business_day_start_minutes 0) and the latest closing time is 23:00, so yesterday's business date has
    -- been closed for 3 h 23 min and sync.yml's "yesterday" (the calendar date in Asia/Ho_Chi_Minh) is that business
    -- date; a store whose business day started after 03:23 would need a later time. The GitHub fallback is 04:53.
    ('sync', 'sync.yml', '{"kind": "nightly"}', 'github-dispatch-sync', '23 20 * * *');
$$;

comment on function app.github_dispatch_jobs() is 'the fixed allow-list of the GitHub dispatcher (ADR-082): each job''s workflow file, the inputs it is dispatched with on main, its pg_cron job and its schedule in UTC (pg_cron runs in GMT); nothing else can be dispatched';

create function app.github_dispatch_night(p_at timestamptz)
returns date
language sql
immutable
set search_path = ''
as $$
  select (p_at at time zone 'Asia/Ho_Chi_Minh')::date;
$$;

comment on function app.github_dispatch_night(timestamptz) is 'the night an instant belongs to for the dispatcher: its calendar date in Asia/Ho_Chi_Minh, the date sync.yml''s "yesterday" is computed from, so one night''s runs all load the same yesterday';

create table app.github_dispatch_settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  repository text check (repository is null or app.github_repository_valid(repository)),
  request_timeout_ms integer not null default 15000 check (request_timeout_ms between 1000 and 60000),
  updated_at timestamptz not null default now(),
  check (not enabled or repository is not null)
);

insert into app.github_dispatch_settings default values;

comment on table app.github_dispatch_settings is 'single row of the GitHub dispatcher (ADR-082): off until the owner runs app.enable_github_dispatch(''<owner>/<repository>''); the token is not here but in Vault (github_dispatch_token)';
comment on column app.github_dispatch_settings.repository is 'the <owner>/<repository> the workflows are dispatched in, checked by app.github_repository_valid';
comment on column app.github_dispatch_settings.request_timeout_ms is 'pg_net timeout of each call to GitHub, default 15000, between 1000 and 60000';

create table app.github_dispatches (
  id bigint generated always as identity primary key,
  job text not null check (job in ('regression', 'sync')),
  workflow text not null check (workflow in ('regression.yml', 'sync.yml')),
  requested_at timestamptz not null default now(),
  request_id bigint,
  outcome text not null check (
    outcome in (
      'not_configured', 'already_dispatched', 'error', 'pending', 'ok', 'token_refused', 'not_found', 'rejected',
      'http_error', 'failed', 'timed_out', 'not_sent', 'no_answer'
    )
  ),
  http_status integer check (http_status between 100 and 599),
  detail text check (detail is null or length(detail) <= 200),
  checked_at timestamptz,
  check ((outcome = 'pending') = (checked_at is null)),
  check ((request_id is null) = (outcome in ('not_configured', 'already_dispatched', 'error')))
);

create index github_dispatches_job_requested_at_idx on app.github_dispatches (job, requested_at desc);
create index github_dispatches_pending_idx on app.github_dispatches (id) where outcome = 'pending';

comment on table app.github_dispatches is 'one row per attempt of the GitHub dispatcher (ADR-082): what was asked, the pg_net request id and, once app.check_github_dispatches has read pg_net''s answer, the outcome and HTTP status; kept 90 days; never the token';
comment on column app.github_dispatches.outcome is 'not_configured (off, no token in Vault, or a token that is not a bearer token: nothing sent), already_dispatched (this job was sent this night: nothing sent), error (pg_net refused the call), pending (sent, not checked yet), ok (2xx), token_refused (401 or 403), not_found (404: the repository, the workflow or the token''s access), rejected (422: inputs or a disabled workflow), http_error (any other status), failed (no HTTP answer), timed_out, not_sent (pg_net never sent it; removed from its queue), no_answer (sent, but pg_net kept no answer)';
comment on column app.github_dispatches.detail is 'why, in at most 200 characters: the reason nothing was sent, GitHub''s "message" or pg_net''s error; withheld if the whole answer, before the cut, ever quotes the token';

alter table app.github_dispatch_settings enable row level security;
alter table app.github_dispatches enable row level security;

revoke all on table app.github_dispatch_settings, app.github_dispatches from public, anon, authenticated, service_role;
revoke all on sequence app.github_dispatches_id_seq from public, anon, authenticated, service_role;

create function app.check_github_dispatches(p_at timestamptz default now())
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_token text;
  v_row record;
  v_outcome text;
  v_status integer;
  v_detail text;
  v_settled integer := 0;
begin
  select ds.decrypted_secret into v_token from vault.decrypted_secrets ds where ds.name = 'github_dispatch_token';
  for v_row in
    select d.id, d.request_id, d.requested_at, r.id as response_id, r.status_code, r.timed_out, r.error_msg, r.content
    from app.github_dispatches d
    left join net._http_response r on r.id = d.request_id
    where d.outcome = 'pending'
    order by d.id
    for update of d
  loop
    v_status := null;
    v_detail := null;
    if v_row.response_id is not null then
      v_status := v_row.status_code;
      v_outcome := case
        when coalesce(v_row.timed_out, false) then 'timed_out'
        when v_status between 200 and 299 then 'ok'
        when v_status in (401, 403) then 'token_refused'
        when v_status = 404 then 'not_found'
        when v_status = 422 then 'rejected'
        when v_status is not null then 'http_error'
        when v_row.error_msg ilike '%timeout%' or v_row.error_msg ilike '%timed out%' then 'timed_out'
        else 'failed'
      end;
      if v_status is null then
        v_detail := v_row.error_msg;
      elsif v_status not between 200 and 299 and coalesce(pg_input_is_valid(v_row.content, 'jsonb'), false) then
        v_detail := v_row.content::jsonb ->> 'message';
      end if;
      if v_status not between 100 and 599 then
        v_status := null;
      end if;
    elsif v_row.requested_at <= p_at - interval '10 minutes' then
      delete from net.http_request_queue q where q.id = v_row.request_id;
      if found then
        v_outcome := 'not_sent';
        v_detail := 'pg_net never sent it; removed from its queue';
      else
        v_outcome := 'no_answer';
        v_detail := 'pg_net kept no answer';
      end if;
    else
      continue;
    end if;
    -- The token is looked for in the whole answer before the cut to 200 characters, so a token that straddles the cut,
    -- or one longer than 200 characters, is never kept in part.
    v_detail := regexp_replace(v_detail, '[[:cntrl:]]+', ' ', 'g');
    if v_detail is not null and coalesce(v_token, '') <> '' and strpos(v_detail, v_token) > 0 then
      v_detail := 'withheld: the answer quoted the token';
    end if;
    v_detail := nullif(btrim(left(v_detail, 200)), '');
    update app.github_dispatches d
    set outcome = v_outcome, http_status = v_status, detail = v_detail, checked_at = p_at
    where d.id = v_row.id;
    v_settled := v_settled + 1;
  end loop;
  v_token := null;
  delete from app.github_dispatches d where d.requested_at < p_at - interval '90 days';
  return v_settled;
end;
$$;

comment on function app.check_github_dispatches(timestamptz) is 'the pg_cron job github-dispatch-check (and the start of every dispatch): records the outcome of each pending dispatch from net._http_response (2xx ok, 401/403 token_refused, 404 not_found, 422 rejected, other statuses http_error, timed_out, failed with pg_net''s error); a dispatch without an answer 10 minutes after it was asked is not_sent (its request is removed from pg_net''s queue) or no_answer; deletes rows older than 90 days; p_at simulates the time for tests; returns how many dispatches it settled';

create function app.dispatch_github_workflow(p_job text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_job record;
  v_settings app.github_dispatch_settings;
  v_token text;
  v_request bigint;
  v_outcome text;
  v_detail text;
  v_id bigint;
begin
  select j.* into v_job from app.github_dispatch_jobs() j where j.job = p_job;
  if not found then
    raise exception 'dispatch_github_workflow knows only the jobs regression and sync' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fnb-github-dispatch:' || v_job.job, 0));
  perform app.check_github_dispatches();
  select s.* into v_settings from app.github_dispatch_settings s;
  if not coalesce(v_settings.enabled, false) or not app.github_repository_valid(v_settings.repository) then
    v_outcome := 'not_configured';
    v_detail := 'the dispatcher is off (app.enable_github_dispatch was not run)';
  elsif exists (
    select 1
    from app.github_dispatches d
    where d.job = v_job.job
      and app.github_dispatch_night(d.requested_at) = app.github_dispatch_night(now())
      and d.outcome in ('pending', 'ok', 'timed_out', 'no_answer')
  ) then
    v_outcome := 'already_dispatched';
    v_detail := 'GitHub may already run this job this night';
  else
    select ds.decrypted_secret into v_token from vault.decrypted_secrets ds where ds.name = 'github_dispatch_token';
    if coalesce(v_token, '') = '' then
      v_outcome := 'not_configured';
      v_detail := 'no github_dispatch_token in Vault';
    elsif length(v_token) > 1024 or v_token !~ '^[A-Za-z0-9._~+/-]+=*$' then
      v_outcome := 'not_configured';
      v_detail := 'the github_dispatch_token in Vault is not a bearer token';
    else
      begin
        v_request := net.http_post(
          url := 'https://api.github.com/repos/' || v_settings.repository || '/actions/workflows/' || v_job.workflow || '/dispatches',
          body := jsonb_build_object('ref', 'main', 'inputs', v_job.inputs),
          headers := jsonb_build_object(
            'Accept', 'application/vnd.github+json',
            'Authorization', 'Bearer ' || v_token,
            'X-GitHub-Api-Version', '2022-11-28',
            'User-Agent', 'nightly-dispatcher (pg_net)',
            'Content-Type', 'application/json'
          ),
          timeout_milliseconds := v_settings.request_timeout_ms
        );
        v_outcome := 'pending';
      exception when others then
        v_request := null;
        v_outcome := 'error';
        v_detail := 'pg_net refused the request (SQLSTATE ' || sqlstate || ')';
      end;
    end if;
    v_token := null;
  end if;
  insert into app.github_dispatches (job, workflow, request_id, outcome, detail, checked_at)
  values (v_job.job, v_job.workflow, v_request, v_outcome, v_detail, case when v_outcome = 'pending' then null else now() end)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'job', v_job.job, 'outcome', v_outcome, 'request_id', v_request);
end;
$$;

comment on function app.dispatch_github_workflow(text) is 'the pg_cron jobs github-dispatch-regression and github-dispatch-sync: for a job of app.github_dispatch_jobs (22023 for any other), settles earlier dispatches, then records not_configured and sends nothing while the dispatcher is off or Vault holds no usable github_dispatch_token, already_dispatched when the job was sent this night (pending, ok, timed_out or no_answer), and otherwise posts {"ref": "main", "inputs": …} to the workflow''s dispatches endpoint on api.github.com through pg_net with the token as a bearer and records the request as pending; answers the row id, job, outcome and request id, never the token';

create function app.enable_github_dispatch(p_repository text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_job record;
  v_jobs jsonb := '[]'::jsonb;
begin
  if not app.github_repository_valid(p_repository) then
    raise exception 'enable_github_dispatch needs the repository as <owner>/<repository>' using errcode = '22023';
  end if;
  update app.github_dispatch_settings set enabled = true, repository = p_repository, updated_at = now();
  for v_job in select j.* from app.github_dispatch_jobs() j order by j.job loop
    perform cron.schedule(v_job.cron_job, v_job.schedule, format('select app.dispatch_github_workflow(%L)', v_job.job));
    v_jobs := v_jobs || jsonb_build_array(
      jsonb_build_object('job', v_job.job, 'workflow', v_job.workflow, 'cron_job', v_job.cron_job, 'schedule_utc', v_job.schedule)
    );
  end loop;
  perform cron.schedule('github-dispatch-check', '*/10 19-21 * * *', 'select app.check_github_dispatches()');
  return jsonb_build_object(
    'repository', p_repository,
    'jobs', v_jobs,
    'check', jsonb_build_object('cron_job', 'github-dispatch-check', 'schedule_utc', '*/10 19-21 * * *'),
    'token_stored', exists (select 1 from vault.secrets s where s.name = 'github_dispatch_token')
  );
end;
$$;

comment on function app.enable_github_dispatch(text) is 'turns the GitHub dispatcher on (ADR-082): stores the <owner>/<repository> (22023 unless app.github_repository_valid) and schedules the pg_cron jobs github-dispatch-regression (19:40 UTC), github-dispatch-sync (20:23 UTC) and github-dispatch-check (every 10 minutes from 19:00 to 21:59 UTC); running it again updates them; answers the jobs and whether Vault holds github_dispatch_token, never the token';

create function app.disable_github_dispatch()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text;
begin
  update app.github_dispatch_settings set enabled = false, updated_at = now();
  for v_name in
    select j.jobname
    from cron.job j
    where j.jobname in (select d.cron_job from app.github_dispatch_jobs() d union all select 'github-dispatch-check')
  loop
    perform cron.unschedule(v_name);
  end loop;
  perform app.check_github_dispatches();
end;
$$;

comment on function app.disable_github_dispatch() is 'turns the GitHub dispatcher off: removes its three pg_cron jobs and settles what can be settled; the token stays in Vault and the GitHub schedules run the nights again; running it when off changes nothing';

revoke all on function app.github_repository_valid(text) from public, anon, authenticated, service_role;
revoke all on function app.github_dispatch_jobs() from public, anon, authenticated, service_role;
revoke all on function app.github_dispatch_night(timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.check_github_dispatches(timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.dispatch_github_workflow(text) from public, anon, authenticated, service_role;
revoke all on function app.enable_github_dispatch(text) from public, anon, authenticated, service_role;
revoke all on function app.disable_github_dispatch() from public, anon, authenticated, service_role;
