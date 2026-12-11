# Database API

This page is the reference for anyone who builds a client of the FNB Manager database. It covers how to call the database, how sign-in and roles decide what a caller sees, every function in the `public` schema that a signed-in user may execute, the tables and views that PostgREST serves, and the Edge Function endpoints. It is written for a developer taking the work over, for reviewers and testers, and for whoever runs the platform after go-live. The owner needs only [Authentication and roles](#2-authentication-and-roles). Column meanings and computation rules stay in [`schema.md`](schema.md), metric definitions in [`metrics.md`](metrics.md) and the numbered requirements in [`requirements.md`](requirements.md); this page says how to call them.

Last updated 2026-11-19

**Status on 2026-11-12.** The 25 functions on this page and the tables of phases 2, 7, 8 and 9 are verified locally on the Supabase stack (pgTAP, the parity suite and the end-to-end tests). The notification tables of phase 12 are verified locally for step 12a and in build for step 12b. The functions for the Settings → Cảnh báo screen and the Bản tin panel are planned for step 12c. Those of phases 10 and 11 are designed at roadmap level; their detailed design is pending. No cloud project exists yet, so every cloud endpoint below waits for owner ([`go-live.md`](go-live.md)). `pnpm docs:check-api` compares every signature on this page with the database ([section 7](#7-keeping-this-page-current)).

## Contents

1. [How clients call the database](#1-how-clients-call-the-database)
2. [Authentication and roles](#2-authentication-and-roles)
3. [Functions in `public`](#3-functions-in-public)
4. [Tables and views](#4-tables-and-views)
5. [Edge Function endpoints](#5-edge-function-endpoints)
6. [Command line](#6-command-line)
7. [Keeping this page current](#7-keeping-this-page-current)
8. [OpenAPI (Swagger) description](#8-openapi-swagger-description)

## 1. How clients call the database

```mermaid
flowchart LR
  W["Web app<br/>supabase-js"] -- "publishable key<br/>and session token" --> P["PostgREST<br/>/rest/v1"]
  P -- "role authenticated" --> D[("Postgres<br/>schema public with RLS")]
  J["fnb CLI and<br/>GitHub Actions jobs"] -- "DATABASE_URL or<br/>SUPABASE_DB_URL as postgres" --> D
  S["pg_cron and pg_net"] -- "POST ticket" --> E["Edge Function<br/>sync-incremental"]
  E -- "SUPABASE_DB_URL<br/>as postgres" --> D
  M["Mini Apps<br/>(phase 13)"] -- "Zalo access token" --> Z["Edge Functions<br/>zalo-session, zalo-phone"]
  Z -- "secret key: two RPCs<br/>and the Auth admin API" --> P
  O["Zalo OA and Bot"] -- "signed events" --> W2["Edge Functions<br/>oa-webhook, bot-webhook"]
  W2 -- "SUPABASE_DB_URL<br/>as postgres" --> D
```

| Endpoint | Path | Local stack (`supabase/config.toml`) |
|---|---|---|
| PostgREST: tables, views, functions | `<SUPABASE_URL>/rest/v1/` | `http://127.0.0.1:54321/rest/v1/` |
| Supabase Auth: sign-in, sessions, password reset | `<SUPABASE_URL>/auth/v1/` | `http://127.0.0.1:54321/auth/v1/` |
| Edge Functions | `<SUPABASE_URL>/functions/v1/<name>` | `http://127.0.0.1:54321/functions/v1/<name>` |
| Postgres, direct | `DATABASE_URL` or `SUPABASE_DB_URL` | `postgresql://postgres:postgres@127.0.0.1:54322/postgres` (the value in `.env.example`) |

On the cloud project `<SUPABASE_URL>` is `https://<ref>.supabase.co`, and the jobs use the session-pooler string that [`secrets.md`](secrets.md) describes. PostgREST serves the schemas `public` and `graphql_public` only (`[api] schemas`). The schema `app` is not served, so none of its functions can be called through the API, even those that `authenticated` may execute. No client in this repository uses the GraphQL endpoint.

### Calling a function from the browser

The web app creates one client (`apps/web/src/lib/supabase.ts`):

```ts
createClient(url, publishableKey, {
	auth: {
		flowType: "pkce",
		persistSession: true,
		autoRefreshToken: true,
		detectSessionInUrl: true,
	},
});
```

`supabase.rpc(name, args)` sends `POST /rest/v1/rpc/<name>` with the arguments as one JSON object.

- Pass arguments by their exact names (`store_ids`, `from_date`, …). Leave an argument out to get its default. PostgREST picks the function by its name and the set of argument names; when none matches it answers `PGRST202`.
- Send dates as `"YYYY-MM-DD"`, a `uuid[]` as a JSON array of strings, and an enum as its label (`"month"` for `period_kind`).
- A function that returns `TABLE(…)` gives `data` as an array of row objects. A scalar function gives the bare value: `metric_value` returns a number or `null`.
- Money is `numeric(14,2)` in the tenant's currency. Shares and rates are fractions: `0.25` is 25 %. PostgREST sends `numeric` and `bigint` as JSON numbers; postgres.js returns them as strings. The shared contract accepts both (`numberLike` in `packages/reports/src/contract/values.ts`).

```ts
const { data, error } = await supabase.rpc("period_compare_by_store", {
	store_ids: ["11111111-1111-4111-8111-111111111111"],
	grain: "week",
	anchor: "2026-11-11",
});
```

Tables and views are read with `supabase.from(table).select(columns)` and filters, which sends `GET /rest/v1/<table>?select=…`. Page through them ([the 1,000-row cap](#the-1000-row-cap)).

### The typed client in `@fnb/reports`

`createRpcAnalyticsSource(client, kind)` (`packages/reports/src/source/rpc-source.ts`) wraps any object that has an `rpc(fn, args)` method. For the 16 report functions it:

1. validates the arguments against the zod schemas of `analyticsFunctions` (at most 50 store ids, ISO dates, known grains) and drops `undefined` ones, so defaults apply;
2. calls the function and parses every row;
3. throws `AnalyticsCallError`, whose `code` is the SQLSTATE or PostgREST code, or `invalid_arguments`, `invalid_rows` or `possible_truncation`.

`isArgumentLimitError(error)` is true for `22023`. The web app wraps the supabase-js client (`apps/web/src/data/supabase-analytics-source.ts`). The notification code wraps a Postgres transaction (`packages/notify/src/digest/json-source.ts`). Demo mode uses `createDemoAnalyticsSource` from `@fnb/demo-analytics`, which answers the same calls in the browser with no network call.

### Calling a function as a member from a server

The `fnb` CLI, the GitHub Actions jobs and the Edge Function connect to Postgres as `postgres`, which owns every table and bypasses RLS. When server code needs a member's numbers, as for the daily digest, which is built as its recipient, it switches to that member inside a read-only transaction (`packages/notify/src/postgres/member-snapshot.ts`):

```sql
set local role authenticated;
set local time zone 'UTC';
select set_config('request.jwt.claims', '{"sub": "<member user id>", "role": "authenticated"}', true);
select * from public.hourly_profile('{11111111-1111-4111-8111-111111111111}', '2026-11-11');
```

Inside that transaction `auth.uid()` returns the member, and every policy applies as it does in the browser.

To call report functions in such a transaction, `@fnb/reports` exports `createJsonRpcClient(queryable)` (`packages/reports/src/source/json-rpc-client.ts`), an `rpc(fn, args)` client for any object with an `unsafe(query, params)` method, such as a postgres.js transaction. It accepts every function of `analyticsFunctions` and `themeFunctions`, binds each argument by name with its type from `ARGUMENT_SQL_TYPES` (arrays as quoted array literals), and runs one statement that returns the rows as JSON produced by Postgres, in the function's order: `select coalesce(jsonb_agg(to_jsonb(r) - 'ordinality' order by r.ordinality), '[]'::jsonb) as rows from public.<fn>(<arg> => $1::<type>, …) with ordinality as r`. An unknown function or argument answers `invalid_call` without touching the database; a database error keeps its SQLSTATE, and its message only for `22023`. `createRpcReportSource(createJsonRpcClient(transaction), "postgres")` then gives the same `ReportSource` the browser uses. `fnb datapack` (#137) reads the whole data pack that way: `withReportSnapshot(sql, memberUserId, run)` in `apps/jobs/src/datapack/snapshot.ts` opens one `repeatable read read only` transaction, switches to the member as above (the claims from `memberClaims` of `@fnb/notify/postgres`) and hands `run` that source, so every report call of the pack sees one snapshot and the same rows the member's browser would ([strategy.md, section 8](strategy.md#8-building-and-checking-a-pack-from-the-command-line)). Phase 12's digest keeps its own client for the report registry.

### The 1,000-row cap

`supabase/config.toml` sets `max_rows = 1000` under `[api]`. PostgREST then returns at most 1,000 rows for one request to a table, a view or a function that returns rows, and it cuts without an error. The cloud project has its own "Max rows" setting; keep it at 1,000, because the guard below assumes at least 900.

- **Tables and views:** page through them. The web app reads pages of `PAGE_SIZE = 1000` (`apps/web/src/data/paginate.ts`). It pages the sales tables by keys that survive a re-sync: `id` for `invoices`, (`invoice_id`, `external_id`) for `invoice_lines` and (`invoice_id`, `sequence_no`) for `invoice_payments`. Other tables are paged with `.range()` over a stable order. A short page ends the read.
- **Report functions (phase 9):** those whose result can grow (`period_series`, `item_summary`, `payment_summary`, `promotion_summary`, `shift_review`, `item_lifecycle`) refuse with `22023` a call that would return more than 900 rows (`app.require_report_rows`) and say how many rows it needs, so a result is never cut silently. The others stay far below 900 through their own limits.
- **Phase 8 functions** have no such guard. `hour_weekday_heatmap` returns at most 168 rows (7 weekdays × 24 hours) and the summaries one to four rows, but `cash_variance_flags` over a long range, and `item_velocity` or `menu_matrix` for a large menu, can pass 1,000. Treat 1,000 rows as possibly cut, as `createRpcAnalyticsSource` does (`TRUNCATION_ROW_LIMIT = 1000`, code `possible_truncation`).

### Errors

supabase-js returns `{ data: null, error }`, where `error` has `code`, `message`, `details` and `hint`. A database error carries its SQLSTATE in `code`; PostgREST's own errors carry a `PGRST…` code. PostgREST sets the HTTP status from the code: `22023` and `P0001` give 400; `42501` gives 401 without a session and 403 with one; `23505` and `23503` give 409; `PGRST202` gives 404 ([PostgREST error reference](https://docs.postgrest.org/en/stable/references/errors.html)).

| Code | Meaning | Raised by | What the client does |
|---|---|---|---|
| `22023` | invalid parameter value: an argument breaks a limit; the message names the limit, and the 900-row case adds a hint | the checks of every report function (store count, date range, grain, `weeks`, metric ids, compare range, rows); the phase 8 functions `period_compare` (0 to 50 stores, a null anchor, an unknown grain), `month_pace` (0 to 50 stores, a null `month_start`), `item_velocity` (0 to 50 stores, a null `as_of_date`) and `forecast_accuracy` (0 to 50 stores, a null `as_of_date`, `days` outside 1 to 366); `refresh_my_analytics` (a missing or reversed range, more than 92 days); `metric_value` (unknown metric id, reversed range); `metric_compare` (1 to 25 ids); the validation trigger of `alert_rules` | do not retry; ask for fewer stores or a shorter period, as the web app does with `report.card.overLimit` |
| `P0001` | raise exception: a check written without its own code | the update trigger of `consent_records` (only `revoked_at` may change, once) | correct the call |
| `42501` | insufficient privilege | any call without a session; `refresh_my_analytics` by someone who is not an owner or manager; an insert or update whose new row fails a policy ("new row violates row-level security policy") | sign in, or check the member's role and store scope |
| `23505`, `23503`, `23514`, `23502` | unique, foreign-key, check or not-null violation | writes to the tables under [Writes through tables](#writes-through-tables) | correct the row |
| `PGRST202` | no function has that name and those argument names | PostgREST | compare the call with the signatures below |

An update or a delete that matches no row the caller may see changes nothing and returns no error. Ask for the changed rows (`.select()` after `.update()`) when the client must know. The `outbound_messages` guard raises `55000`, but only server code writes that table.

## 2. Authentication and roles

### Sign-in

- Supabase Auth with e-mail and password. Sign-up is off (`enable_signup = false`). A login exists only after `fnb tenant add-member --tenant <slug> --email <address> --role <role> [--password <p> | --invite]` creates it, which needs `SUPABASE_URL` and `SUPABASE_SECRET_KEY` on the owner's machine.
- The browser uses the PKCE flow, keeps the session in browser storage and refreshes it. A password reset (`#/quen-mat-khau`) sends an e-mail link that returns to `#/mat-khau-moi`.
- The browser holds only the publishable key (`sb_publishable_…`), which is public by design and grants nothing by itself. The secret key (`sb_secret_…`) bypasses RLS and never reaches a client ([`secrets.md`](secrets.md)).
- A login without a membership reads nothing. The web app then says "Tài khoản này chưa thuộc chủ sở hữu nào. Liên hệ người quản trị để được cấp quyền." (`shell.noMembership`).
- **The `memberships` claim.** Every access token Supabase Auth issues, in the browser or a Mini App, carries a claim `memberships` added by the access-token hook `app.custom_access_token_claims` (migration `zalo_sign_in`, registered under `[auth.hook.custom_access_token]` in `supabase/config.toml`, #205): one entry `{"tenant_id", "role", "store_ids"}` per tenant the login belongs to, in tenant order, `store_ids` null for every store of the tenant, and an empty list for a login without a membership. The hook keeps every other claim and replaces a `memberships` claim the request already carried. The claim is for clients to read their role without a query; row-level security never trusts it and still reads `tenant_members`, so a membership changed after the token was issued applies to the next query, and the claim follows when the token is refreshed. The local stack picks the hook up at its next start; the cloud project registers it at go-live (#210, [`go-live.md`](go-live.md)).
- **Mini App sessions.** A Mini App has no password: it posts the Zalo access token to `zalo-session` (section 5), which answers with a session of the member's existing login once that Zalo identity is bound to it, minted through the Auth admin API (ADR-037). The session is a normal Supabase session with the same claims and policies as the web app's.

### Database roles

| Role | Who uses it | What it reaches |
|---|---|---|
| `anon` | a request without a session | nothing: no privilege on any table or view, and no `EXECUTE` on any function in `public` or `app` |
| `authenticated` | a signed-in login: the web app, a Mini App, or server code acting as a member | `SELECT` on every table and view in `public` except `pos_account_tokens`, `zalo_tokens`, `oa_events` and `sale_payloads`, and on 20 columns of `notification_channels` only; the writes under [Writes through tables](#writes-through-tables); `EXECUTE` on the 52 functions of section 3; always filtered by RLS |
| `service_role` | the secret key | bypasses RLS; no client holds it. `fnb tenant add-member` uses it to create logins through the Auth admin API, and the Edge Functions `zalo-session` and `zalo-phone` (#205) use it for exactly three RPCs that only `service_role` may execute, `zalo_session_app`, `zalo_session_sign_in` and `zalo_session_pair` (section 3.10), for the Auth admin API (a bound member's e-mail, the magic-link token that mints the session, ADR-037, and at a roster person's first pairing the login it creates, #213) and to check a caller's session |
| `postgres` | `DATABASE_URL` or `SUPABASE_DB_URL`: the `fnb` CLI, the GitHub Actions jobs, the Edge Functions `sync-incremental`, `oa-webhook` and `bot-webhook`, and `pg_cron` | owns every table and function and bypasses RLS; the only role that may run the schedule, notification and webhook functions in `app` |
| `supabase_auth_admin` | Supabase Auth itself | executes the access-token hook `app.custom_access_token_claims` (with `USAGE` on schema `app`), nothing else of this project; no API role may execute the hook |

### Tenant roles

A login holds one role per tenant in `tenant_members`, with an optional store scope. `owner`, `manager`, `staff` and `viewer` are the data roles (`app.data_roles()`). `publisher` stays outside them, so a leaked publisher credential reads no sale (ADR-013).

| Role | Reads | Writes from a client |
|---|---|---|
| `owner` | everything of its tenant within its store scope: sales, aggregates, catalogue, sync state, manual inputs, plans and consent records; data-subject requests when its scope is unlimited; alert rules, policies, alert events, digests, destinations and messages ([section 4](#4-tables-and-views)) | manual inputs and plans within its scope; consent records; data-subject requests, `alert_rules` and `channel_policies` when its scope is unlimited; `refresh_my_analytics` |
| `manager` | the same as `owner` | the same as `owner`, except `alert_rules` and `channel_policies`, which it only reads |
| `staff` | sales, aggregates, catalogue, sync state, manual inputs, plans and consent records within its scope; its own destinations and the messages sent to them | nothing |
| `viewer` | the same as `staff` | nothing |
| `publisher` | `tenants`, the `stores` in its scope, `strategy_reports`, `holidays`, `dim_calendar`, `alert_rule_catalog` and the global `channel_policies`; no sale, aggregate, refresh log or live view, and not `tenant_members` | inserts into `strategy_reports` within its scope |

### Store scope

`tenant_members.store_ids` null means every store of the tenant; otherwise the member sees and manages only the listed stores. Store-scoped tables filter on `store_id` and tenant-wide tables on `tenant_id`. A row with a null `store_id` in `item_costs`, `payment_fee_rates`, `strategy_reports` or `alert_rules` applies to the whole tenant: every member who may read the table sees it, and only a member with an unlimited scope may write it. `item_type_roles` and tenant `holidays` also need an unlimited scope. `created_by` defaults to `auth.uid()`, must equal the caller on insert, and is frozen afterwards.

### How RLS shapes function results

- 48 of the 52 functions are `security invoker`: every table they read applies the caller's policies. The `store_ids` a caller passes are a request, not a grant. A store the caller may not read adds nothing, and no error says so.
- The report functions return per-store rows only for stores that the caller sees in `stores`, once each, in the order of their first position in `store_ids`. A publisher, who sees stores but no sale, gets those rows with null totals and no item, payment, promotion or shift row.
- A total is null, not 0, when its range holds no data that the caller may read.
- `refresh_my_analytics`, `publish_legal_document`, `retire_legal_document` and `oa_event_counts` are `security definer`. Each checks the caller's role itself.

## 3. Functions in `public`

The schema `public` holds 66 functions. `authenticated` may execute 63 of them, all but the three RPCs of the Zalo sign-in (`zalo_session_app`, `zalo_session_sign_in`, `zalo_session_pair`), which only `service_role` may execute (section 3.10); `service_role` may execute every one but the two legal-text functions, `oa_event_counts` and the eleven functions of sections 3.11 and 3.12, which act only for a signed-in member; `anon` may execute none. Of the 63, 50 are `security invoker` and `stable` (`today_store_totals` and `my_staff_notice` among them); the five roster and staff-revenue writers of section 3.11 and the four writers of section 3.12 are `security invoker` and `volatile` wrappers of `security definer` functions in `app`; `refresh_my_analytics`, `publish_legal_document` and `retire_legal_document` are `security definer` and `volatile`, and `oa_event_counts` is `security definer` and `stable`. All of them set an empty `search_path`. No name is overloaded.

Each entry gives the signature exactly as Postgres prints it (`pg_get_function_arguments` and `pg_get_function_result`), then what calls it today, its status and notes. Column meanings and computation rules are in [`schema.md`](schema.md), sections "Query functions" and "Report functions (phase 9)"; report rules are in [`metrics.md`](metrics.md#report-conventions).

**Who may call.** Any signed-in member may call the 49 stable invoker functions. The numbers cover only the stores that the caller's data role reads, so a publisher gets nulls or no rows (see [How RLS shapes function results](#how-rls-shapes-function-results)); staff read revenue only as their tenant's `staff_revenue_visibility` allows (section 3.11). `refresh_my_analytics`, the two legal-text functions, `oa_event_counts` and the functions of sections 3.11 and 3.12 have their own rules.

**Callers named below.**

- **Web reports:** the Ngày, Tuần, Tháng and Năm pages in live mode, through `supabase.rpc()` and `createRpcAnalyticsSource`.
- **Web themes:** the thematic pages under `#/chu-de` in live mode, through `createRpcReportSource`, which serves both the report and the theme registries.
- **Digest:** the daily digest, which `fnb digest` and `fnb notify tick` build by running the Ngày report as the member (`@fnb/notify`; step 12b, in build). It therefore makes every call that Ngày makes.
- **Demo port:** the TypeScript copy in `@fnb/demo-analytics` that demo mode runs in the browser. The parity suite holds it to the SQL.

| Function | Group | Security | Returns | Called today by | Status |
|---|---|---|---|---|---|
| [`same_weekday_baseline`](#publicsame_weekday_baseline) | analytics | invoker, stable | 1 row | SQL: `period_compare`, `period_compare_by_store` | verified locally (phase 8) |
| [`period_summary`](#publicperiod_summary) | analytics | invoker, stable | 1 row | SQL: `metric_value` | verified locally (phase 8) |
| [`weekday_profile_forecast`](#publicweekday_profile_forecast) | analytics | invoker, stable | `numeric` | no caller yet | verified locally (phase 8) |
| [`seasonal_naive_forecast`](#publicseasonal_naive_forecast) | analytics | invoker, stable | `numeric` | no caller yet | verified locally (phase 8) |
| [`hour_weekday_heatmap`](#publichour_weekday_heatmap) | analytics | invoker, stable | up to 168 rows | web theme Giờ & ngày | verified locally (phase 8) |
| [`menu_matrix`](#publicmenu_matrix) | analytics | invoker, stable | rows per item | no caller yet (designed for 10a) | verified locally (phase 8) |
| [`cash_variance_flags`](#publiccash_variance_flags) | analytics | invoker, stable | flagged shifts | no caller yet (designed for 10a, 10b) | verified locally (phase 8) |
| [`store_coverage`](#publicstore_coverage) | reports | invoker, stable | rows per store | web reports and themes, digest | verified locally (phase 9) |
| [`period_compare`](#publicperiod_compare) | reports | invoker, stable | 3 or 4 rows | web reports, digest | verified locally (phase 8) |
| [`period_compare_by_store`](#publicperiod_compare_by_store) | reports | invoker, stable | rows per store and period | web reports, digest | verified locally (phase 9) |
| [`period_series`](#publicperiod_series) | reports | invoker, stable | rows per bucket | web reports, digest, web themes Doanh thu, Thanh toán, Khuyến mãi and Chất lượng dữ liệu | verified locally (phase 9) |
| [`daily_baselines`](#publicdaily_baselines) | reports | invoker, stable | rows per date | web reports | verified locally (phase 9) |
| [`hourly_profile`](#publichourly_profile) | reports | invoker, stable | 24 rows | web reports, digest | verified locally (phase 9) |
| [`item_summary`](#publicitem_summary) | reports | invoker, stable | rows per item | web reports, digest | verified locally (phase 9) |
| [`payment_summary`](#publicpayment_summary) | reports | invoker, stable | rows per payment method | web reports, digest, web theme Thanh toán | verified locally (phase 9) |
| [`promotion_summary`](#publicpromotion_summary) | reports | invoker, stable | rows per promotion | web reports, digest, web theme Khuyến mãi | verified locally (phase 9) |
| [`shift_review`](#publicshift_review) | reports | invoker, stable | rows per shift | web reports, digest, web themes Thanh toán and Ca & két tiền | verified locally (phase 9) |
| [`store_targets`](#publicstore_targets) | reports | invoker, stable | rows per store | web reports | verified locally (phase 9) |
| [`item_velocity`](#publicitem_velocity) | reports | invoker, stable | rows per item | web reports | verified locally (phase 8) |
| [`month_pace`](#publicmonth_pace) | reports | invoker, stable | 1 row | web reports | verified locally (phase 8) |
| [`forecast_accuracy`](#publicforecast_accuracy) | reports | invoker, stable | 2 rows | web reports | verified locally (phase 8) |
| [`item_lifecycle`](#publicitem_lifecycle) | reports | invoker, stable | rows per item | web reports | verified locally (phase 9) |
| [`metric_value`](#publicmetric_value) | metric_value | invoker, stable | `numeric` | SQL: `metric_compare`; `fnb digest --check-ngay` | verified locally (phase 8) |
| [`metric_compare`](#publicmetric_compare) | metric_value | invoker, stable | rows per metric and period | web reports, digest | verified locally (phase 9) |
| [`refresh_my_analytics`](#publicrefresh_my_analytics) | settings and writes | definer, volatile | `bigint` | the web catch-up runner through the settings source (`refreshChunk`, the newest 92 pending days at a time) | verified locally (phase 8) |
| [`publish_legal_document`](#publicpublish_legal_document) | settings and writes | definer, volatile | `uuid` | the Pháp lý settings page (#164) | built (phase 10b) |
| [`retire_legal_document`](#publicretire_legal_document) | settings and writes | definer, volatile | `uuid` | the Pháp lý settings page (#164) | built (phase 10b) |
| [`publish_strategy_plan`](#publicpublish_strategy_plan) | settings and writes | definer, volatile | 1 row | the paste box of Kế hoạch; `fnb publish-plan` as the publisher member | verified locally (phase 11b) |
| [`analytics_catch_up_status`](#publicanalytics_catch_up_status) | settings and writes | invoker, stable | 0 or 1 row | the web catch-up banner and runner through the settings source (`catchUpStatus`), on every theme and settings page | verified locally (phase 10a) |
| [`report_settings_of`](#publicreport_settings_of) | themes | invoker, stable | rows per store | web themes Giờ & ngày, Thực đơn, Thanh toán, Khuyến mãi and Ca & két tiền | verified locally (phase 10a) |
| [`range_totals`](#publicrange_totals) | themes | invoker, stable | rows per range and store | web themes Doanh thu, Thanh toán and Khuyến mãi | verified locally (phase 10a) |
| [`opening_productivity`](#publicopening_productivity) | themes | invoker, stable | rows per store | web theme Giờ & ngày | verified locally (phase 10a) |
| [`hour_profile`](#publichour_profile) | themes | invoker, stable | up to 82 rows | web theme Giờ & ngày | verified locally (phase 10a) |
| [`menu_engineering`](#publicmenu_engineering) | themes | invoker, stable | rows per item | web theme Thực đơn | verified locally (phase 10a) |
| [`item_margins`](#publicitem_margins) | themes | invoker, stable | rows per item | web themes Thực đơn and Chất lượng dữ liệu | verified locally (phase 10a) |
| [`item_attach`](#publicitem_attach) | themes | invoker, stable | 1 row, then rows per drink | Thực đơn (attach rates, last 92 days and the 92 before) | verified locally (phase 10a) |
| [`basket_pairs`](#publicbasket_pairs) | themes | invoker, stable | up to 900 pairs | Thực đơn (items sold together, last 92 days, 3 invoices, top 50) | verified locally (phase 10a) |
| [`modifier_summary`](#publicmodifier_summary) | themes | invoker, stable | rows per modifier name | Thực đơn (sugar and ice, with the previous range) | verified locally (phase 10a) |
| [`promotion_days`](#publicpromotion_days) | themes | invoker, stable | rows per store, date and promotion | no caller yet; the demo port (#190) | built (phase 10b) |
| [`promotion_catalogue`](#publicpromotion_catalogue) | themes | invoker, stable | rows per promotion | no caller yet (Khuyến mãi, #153) | built (phase 10b) |
| [`promotion_lift`](#publicpromotion_lift) | themes | invoker, stable | a row per day, then a summary | web theme Khuyến mãi (its lift card) | built (phase 10b) |
| [`promotion_compliance`](#publicpromotion_compliance) | themes | invoker, stable | rows per promotion, then the invoice total | no caller yet (Khuyến mãi, #153) | built (phase 10b) |
| [`item_discount_days`](#publicitem_discount_days) | themes | invoker, stable | rows per item | no caller yet (Khuyến mãi, #153) | built (phase 10b) |
| [`shift_adjustments`](#publicshift_adjustments) | themes | invoker, stable | rows per shift | web theme Ca & két tiền | built (phase 10b) |
| [`data_quality_items`](#publicdata_quality_items) | themes | invoker, stable | rows per item | web theme Chất lượng dữ liệu (#158), Cài đặt → Phân loại → Nhóm của món (#160) | built (phase 10b) |
| [`data_quality_summary`](#publicdata_quality_summary) | themes | invoker, stable | a row for all stores, then one per store | web theme Chất lượng dữ liệu (#158), Cài đặt → Cửa hàng's receipt suggestion (#159) | built (phase 10b) |
| [`data_quality_payments`](#publicdata_quality_payments) | themes | invoker, stable | rows per payment method | web theme Chất lượng dữ liệu (#158) | built (phase 10b) |
| [`store_profiles`](#publicstore_profiles) | data pack | invoker, stable | rows per store | the data pack builder's first call (`packCalls`, #134), in the pack tab (#142) and `fnb datapack` (#137); the exports' store labels (#139) | built (phase 11a) |
| [`metric_windows`](#publicmetric_windows) | data pack | invoker, stable | up to 300 rows | the data pack's KPI table (`packCalls`, #134), in the pack tab and `fnb datapack` | built (phase 11a) |
| [`holiday_calendar`](#publicholiday_calendar) | data pack | invoker, stable | rows per date and name | the data pack's calendar of the horizon (`packCalls`, #134), in the pack tab and `fnb datapack` | built (phase 11a) |
| [`pack_fence`](#publicpack_fence) | data pack | invoker, stable | `text` | the pack tab's build in the browser, before and after its report calls (#142) | built (phase 11a) |
| [`export_control_totals`](#publicexport_control_totals) | exports | invoker, stable | rows per store | the export proof of Xuất dữ liệu (#139 to #141) | built (phase 11a) |
| [`oa_event_counts`](#publicoa_event_counts) | Zalo | definer, stable | rows per OA, day and signature outcome | no caller yet (the OA webhook's health for owners) | built (phase 13, #207) |

### 3.1 Analytics

Phase 8 query functions. The theme Giờ & ngày trong tuần reads `hour_weekday_heatmap`; the later thematic reports are planned to read `menu_matrix` and `cash_variance_flags` ([`web-app.md`](web-app.md), "Data access"). They take any number of store ids and have no row guard. Tests: pgTAP `15_analytics_queries.sql`, `16_analytics_menu_and_cash.sql`, `17_analytics_access.sql`.

#### `public.same_weekday_baseline`

```sql
public.same_weekday_baseline(
  store_ids uuid[],
  target_date date,
  weeks integer DEFAULT 8
)
returns TABLE(
  weekday smallint, sample_days integer, baseline_net_amount numeric,
  baseline_invoices numeric, baseline_avg_ticket numeric
)
```

- **Called by:** SQL only. The `baseline` row of `period_compare` and `period_compare_by_store` is this function over 8 weeks.
- **Notes:** one row for the weekday of `target_date`: the medians of the daily net, the daily invoice count and the daily average ticket over the same weekday of the previous `weeks` weeks. Days in `holidays` (public holidays, Tết and the tenant's own days off) are left out, and days without data are skipped. Hôm nay computes its own baseline from fact rows ([`web-app.md`](web-app.md), "Phase 6 decisions").

#### `public.period_summary`

```sql
public.period_summary(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  days_with_data integer, invoices bigint, net_amount numeric,
  gross_amount numeric, discount_amount numeric, paid_amount numeric,
  cash_amount numeric, items_sold numeric, avg_ticket numeric,
  items_per_ticket numeric, avg_item_price numeric, cash_share numeric,
  voucher_share numeric, member_share numeric, identified_share numeric
)
```

- **Called by:** SQL only: `metric_value` reads its sales, ticket, share and capture metrics from it.
- **Notes:** one row of sums and ratios over the stores and dates. Sums are 0 and ratios null when the range has no data.

#### `public.weekday_profile_forecast`

```sql
public.weekday_profile_forecast(
  store_ids uuid[],
  target_date date,
  origin date DEFAULT NULL::date
)
returns numeric
```

- **Called by:** no caller yet. `month_pace` and `forecast_accuracy` compute the same forecast from the same building blocks in `app`.
- **Notes:** the forecast net for `target_date`: the mean daily net of the 28 days ending at the origin, times the weekday index of the 84 days ending there. The origin is `origin`, else `app.analytics_as_of(store_ids)`, and never later than the day before `target_date`. Excluded days (holidays and Tết) are left out; null when none of the 28 days is left.

#### `public.seasonal_naive_forecast`

```sql
public.seasonal_naive_forecast(
  store_ids uuid[],
  target_date date,
  origin date DEFAULT NULL::date
)
returns numeric
```

- **Called by:** no caller yet; `month_pace` and `forecast_accuracy` compute the same values.
- **Notes:** the net of the most recent day with sales on the target's weekday within the 56 days ending at the origin (the same origin rule). Holidays are not left out. Null when there is no such day.

#### `public.hour_weekday_heatmap`

```sql
public.hour_weekday_heatmap(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  weekday smallint, hour_local smallint, days_with_data integer,
  invoices bigint, net_amount numeric, avg_net_amount numeric,
  avg_invoices numeric
)
```

- **Called by:** the web theme Giờ & ngày trong tuần (its heat tables).
- **Notes:** one row per ISO weekday and local hour that has sales in the range. `days_with_data` counts the dates of that weekday with sales, and the averages divide by it, so a weekday without sales does not lower them.

#### `public.menu_matrix`

```sql
public.menu_matrix(
  store_ids uuid[],
  as_of_date date,
  popularity_factor numeric DEFAULT 0.7
)
returns TABLE(
  role item_type_role, item_external_id text, item_name text,
  quantity numeric, net_amount numeric, menu_mix_pct numeric,
  popularity_threshold_pct numeric, avg_unit_price numeric, unit_cost numeric,
  margin_axis numeric, margin_threshold numeric, provisional boolean,
  low_sample boolean, menu_class text
)
```

- **Called by:** no screen; Thực đơn reads `menu_engineering`, which keeps this method and adds the tenant's settings, overrides and costs by date. It is the source of the metric `menu_class`.
- **Notes:** the Kasavana–Smith menu matrix per item-type role over the 28 days ending `as_of_date`. When any item of a role lacks a cost, the whole role is `provisional` and its margin axis is the average price. `low_sample` is true for a role with fewer than 10 items. `menu_class` is star, plowhorse, puzzle or dog ([`metrics.md`](metrics.md)).

#### `public.cash_variance_flags`

```sql
public.cash_variance_flags(
  store_ids uuid[],
  from_date date,
  to_date date,
  abs_threshold numeric DEFAULT NULL::numeric,
  rel_threshold numeric DEFAULT NULL::numeric
)
returns TABLE(
  store_id uuid, shift_id uuid, shift_external_id text, business_date date,
  cashier_name text, cash_sales_amount numeric, variance_amount numeric,
  trailing_shifts integer, trailing_mean_variance numeric,
  trailing_stddev_variance numeric, z_score numeric,
  over_abs_threshold boolean, over_rel_threshold boolean,
  over_z_threshold boolean, reasons text[]
)
```

- **Called by:** no screen; the registry source of `cash_variance_zscore`. Thanh toán & tiền mặt and Ca & két tiền read `shift_review`, which returns the same flagged shifts together with the others.
- **Notes:** the shifts whose drawer variance passes one of three rules: more than `abs_threshold` (in the tenant's currency), more than `rel_threshold` × the shift's cash sales (both read from the tenant's report settings when null, 50,000 and 0.005 by default, since phase 10a), or more than 2 standard deviations from the mean of the store's shifts of the trailing 56 days (at least 3 such shifts). The range has no limit, so a long one can pass 1,000 rows.

### 3.2 Reports

The functions behind Ngày, Tuần, Tháng and Năm (ADR-029), called through `supabase.rpc()`; `analyticsFunctionNames` in `@fnb/reports` lists all 16, which include `metric_compare` (section 3.3). The phase 9 functions take 0 to 50 store ids (an empty array returns no rows); those whose result can grow refuse a call that would return more than 900 rows, and the others stay far below it by their own limits. The phase 8 ones among them (`period_compare`, `item_velocity`, `month_pace`, `forecast_accuracy`) have neither check in SQL; the client contract still caps store ids at 50. Report rules: [`metrics.md`, Report conventions](metrics.md#report-conventions) and [`reports/`](reports/ngay.md). Tests: pgTAP `22_report_functions.sql` and `23_report_access.sql`, the parity suite in `packages/demo-analytics/test/parity/`, and the live and demo end-to-end specs.

#### `public.store_coverage`

```sql
public.store_coverage(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  store_id uuid, opened_on date, first_sales_on date, last_sales_on date,
  history_start date, store_as_of_date date, sales_days integer,
  checked_days integer, matched_days integer, unmatched_days integer,
  unchecked_sales_days integer, stale_days integer,
  last_refreshed_at timestamp with time zone
)
```

- **Called by:** web reports (the first call of every report), digest.
- **Notes:** one row per visible store: opening date, first and last sales days, `history_start` (the later of `opened_on` and the first sales day), the store's as-of day, and counts of sales, checked, matched, unmatched, unchecked and stale days, with the tenant's last finished refresh. The reports take the like-for-like rule and the "chưa đối soát" and "đang cập nhật" markers from it. At most 400 days.

#### `public.period_compare`

```sql
public.period_compare(store_ids uuid[], grain text, anchor date)
returns TABLE(
  period text, from_date date, to_date date, days_with_data integer,
  invoices bigint, net_amount numeric, gross_amount numeric,
  discount_amount numeric, avg_ticket numeric, items_per_ticket numeric,
  avg_item_price numeric, cash_share numeric, voucher_share numeric,
  member_share numeric, identified_share numeric
)
```

- **Called by:** web reports, for like-for-like comparisons over the covered stores only (`likeForLikeCalls` in `packages/reports/src/definition.ts`); digest.
- **Notes:** the rows `current`, `previous` and `last_year`, plus `baseline` for `day`. The grain is `day`, `week`, `month` or `year`; another, a null anchor or more than 50 store ids raises `22023`. Period boundaries: [`metrics.md`, Period comparison](metrics.md#period-comparison). Values are null for a period without data.

#### `public.period_compare_by_store`

```sql
public.period_compare_by_store(store_ids uuid[], grain text, anchor date)
returns TABLE(
  store_id uuid, period text, from_date date, to_date date,
  days_with_data integer, invoices bigint, net_amount numeric,
  gross_amount numeric, item_discount_amount numeric,
  bill_discount_amount numeric, voucher_amount numeric,
  discount_amount numeric, paid_amount numeric, cash_amount numeric,
  items_sold numeric, voucher_invoices bigint, member_invoices bigint,
  identified_invoices bigint, voided_invoices bigint, voided_amount numeric,
  edited_invoices bigint, avg_ticket numeric, items_per_ticket numeric,
  avg_item_price numeric, cash_share numeric, voucher_share numeric,
  member_share numeric, identified_share numeric, discount_rate numeric
)
```

- **Called by:** web reports (all four), digest.
- **Notes:** one block for all stores (`store_id` null), then one block per visible store, each with the rows of `period_compare`. The totals are the 25 columns of `app.period_totals()`. The all-stores block equals `period_compare` on every shared column. Grain as `period_compare`, but another grain raises `22023`.

#### `public.period_series`

```sql
public.period_series(
  store_ids uuid[],
  grain text,
  from_date date,
  to_date date,
  include_stores boolean DEFAULT true
)
returns TABLE(
  store_id uuid, bucket_start date, bucket_end date, iso_year integer,
  iso_week smallint, weekday smallint, calendar_days integer,
  excluded_days integer, tet_days integer, holiday_kind text,
  checked_days integer, matched_days integer, days_with_data integer,
  invoices bigint, net_amount numeric, gross_amount numeric,
  item_discount_amount numeric, bill_discount_amount numeric,
  voucher_amount numeric, discount_amount numeric, paid_amount numeric,
  cash_amount numeric, items_sold numeric, voucher_invoices bigint,
  member_invoices bigint, identified_invoices bigint, voided_invoices bigint,
  voided_amount numeric, edited_invoices bigint, avg_ticket numeric,
  items_per_ticket numeric, avg_item_price numeric, cash_share numeric,
  voucher_share numeric, member_share numeric, identified_share numeric,
  discount_rate numeric
)
```

- **Called by:** web reports (Tuần, Tháng, Năm), digest.
- **Notes:** one row per bucket for all stores (`store_id` null) and, unless `include_stores` is false, per visible store. Grains: `day`, `week` (ISO weeks), `month`, `year`, or `weekday` (seven rows over the whole range). `excluded_days`, `tet_days` and `holiday_kind` describe the calendar; `checked_days` and `matched_days` come from `sync_checks`. At most 1,100 days and 900 rows (buckets × (visible stores + 1)).

#### `public.daily_baselines`

```sql
public.daily_baselines(
  store_ids uuid[],
  from_date date,
  to_date date,
  weeks integer DEFAULT 8
)
returns TABLE(
  business_date date, weekday smallint, sample_days integer,
  baseline_net_amount numeric, baseline_invoices numeric,
  baseline_avg_ticket numeric
)
```

- **Called by:** web reports (Tuần, Tháng).
- **Notes:** the same-weekday baseline of each date in the range, as `same_weekday_baseline` computes it. At most 62 dates; `weeks` from 1 to 26.

#### `public.hourly_profile`

```sql
public.hourly_profile(store_ids uuid[], target_date date, weeks integer DEFAULT 8)
returns TABLE(
  hour_local smallint, current_invoices integer, current_net_amount numeric,
  current_items_sold numeric, sample_days integer, baseline_invoices numeric,
  baseline_net_amount numeric
)
```

- **Called by:** web reports (Ngày), digest.
- **Notes:** 24 rows, one per local hour. Current values are null on every hour when no selected store has sales on the date, and 0 for an hour without sales. The baseline is the median of each hour over the eligible same-weekday days. `weeks` from 1 to 26.

#### `public.item_summary`

```sql
public.item_summary(
  store_ids uuid[],
  from_date date,
  to_date date,
  compare_from date DEFAULT NULL::date,
  compare_to date DEFAULT NULL::date
)
returns TABLE(
  item_external_id text, item_name text, base_name text, size_label text,
  item_type_external_id text, item_type_name text, role item_type_role,
  quantity numeric, net_amount numeric, invoices bigint, days_sold integer,
  net_share numeric, compare_quantity numeric, compare_net_amount numeric,
  compare_net_share numeric, first_sold_on date, last_sold_on date
)
```

- **Called by:** web reports (Ngày top items, Tuần category mix, Tháng Pareto and new items), digest.
- **Notes:** one row per item sold in either range, from `agg_item_daily`, so never a modifier. Since phase 10a `item_type_external_id`, `item_type_name` and `role` are the effective ones: an override in `item_category_overrides` on the POS account of the first requested store that sold the item replaces its POS type from the next statement on. Shares are of the range's item net. The compare columns are null without a compare range and 0 for an item not sold in it; `compare_from` and `compare_to` go together. At most 400 days per range. Ordered by net, then quantity.

#### `public.payment_summary`

```sql
public.payment_summary(
  store_ids uuid[],
  from_date date,
  to_date date,
  compare_from date DEFAULT NULL::date,
  compare_to date DEFAULT NULL::date
)
returns TABLE(
  method_key text, kind payment_kind, payment_method_name text,
  invoices bigint, amount numeric, share numeric, fee_amount numeric,
  fee_estimate_amount numeric, compare_amount numeric, compare_share numeric
)
```

- **Called by:** web reports (Ngày payments, Tháng payment mix), digest.
- **Notes:** one row per payment kind and name; `method_key` joins the two with `|`, so the same method on two POS accounts merges. `fee_amount` is what the POS reported and `fee_estimate_amount` comes from `payment_fee_rates`. Limits as `item_summary`.

#### `public.promotion_summary`

```sql
public.promotion_summary(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  promotion_kind text, promotion_key text, promotion_name text,
  invoices bigint, lines bigint, discount_amount numeric, first_used_on date,
  last_used_on date, days_used integer
)
```

- **Called by:** web reports (Ngày discounts, Tuần promotions, Tháng discount cost), digest, the web theme Khuyến mãi (the range for its discount and voucher cards, and the last 92 days of the range for the lift card's promotion picker, one call when they are the same days).
- **Notes:** one row per promotion; `promotion_kind` is `item`, `bill` or `voucher`, and `lines` is null for bills and vouchers. At most 400 days (92 until migration `promotion_and_shift_functions` of phase 10b).

#### `public.shift_review`

```sql
public.shift_review(
  store_ids uuid[],
  from_date date,
  to_date date,
  abs_threshold numeric DEFAULT NULL::numeric,
  rel_threshold numeric DEFAULT NULL::numeric
)
returns TABLE(
  store_id uuid, shift_id uuid, shift_external_id text, shift_name text,
  business_date date, cashier_name text, opened_at timestamp with time zone,
  closed_at timestamp with time zone, orders integer, sales_amount numeric,
  cash_sales_amount numeric, opening_float_amount numeric,
  expected_cash_amount numeric, drawer_amount numeric,
  variance_amount numeric, trailing_shifts integer, z_score numeric,
  over_abs_threshold boolean, over_rel_threshold boolean,
  over_z_threshold boolean, flagged boolean, reasons text[]
)
```

- **Called by:** web reports (Ngày shifts, Tháng shift statistics), digest, Thanh toán's drawer card (the last 92 days of the range, thresholds left to the tenant's settings), Ca & két tiền's sales and drawer cards (the range, at most 92 days, thresholds left to the tenant's settings). The demo port reads the same settings for thresholds a call leaves out, held by `demo-analytics:parity/shift-review` with the default and a tenant's thresholds.
- **Notes:** every shift of `agg_shift_cash` in the range, with the cash columns, the trailing z-score, the three threshold flags, `flagged` and `reasons`. Null thresholds read the tenant's report settings of the first visible store (50,000 and 0.005 without a settings row), so Ngày, Tháng and the digest flag what the settings say without passing them; explicit thresholds win, each on its own. A call with stores of two tenants applies the first visible store's thresholds to all of them; the web app never mixes tenants. The flagged rows equal `cash_variance_flags`. At most 92 days.

#### `public.store_targets`

```sql
public.store_targets(store_ids uuid[], period_kind period_kind, period_start date)
returns TABLE(
  store_id uuid, net_target_amount numeric
)
```

- **Called by:** web reports (Tháng).
- **Notes:** the `targets` rows of the visible stores for one period: `period_kind` `month` or `week`, `period_start` its first day.

#### `public.item_velocity`

```sql
public.item_velocity(store_ids uuid[], as_of_date date)
returns TABLE(
  item_external_id text, item_name text, item_type_external_id text,
  item_type_name text, recent_quantity numeric, prior_quantity numeric,
  recent_net_amount numeric, prior_net_amount numeric,
  quantity_change_pct numeric, net_change_pct numeric
)
```

- **Called by:** web reports (Tuần movers, Năm item lifecycle).
- **Notes:** per item, the 28 days ending `as_of_date` against the 28 days before, from `agg_item_daily`. More than 50 store ids or a null `as_of_date` gives `22023`.

#### `public.month_pace`

```sql
public.month_pace(store_ids uuid[], month_start date, as_of date DEFAULT NULL::date)
returns TABLE(
  period_start date, as_of_date date, elapsed_days integer,
  remaining_days integer, month_to_date_net_amount numeric,
  month_to_date_invoices bigint, forecast_weekday_profile_net_amount numeric,
  forecast_seasonal_naive_net_amount numeric, target_net_amount numeric
)
```

- **Called by:** web reports (Tháng).
- **Notes:** one row: month to date from `period_start` to `as_of_date`, the two month forecasts (weekday profile and seasonal naïve) and the monthly target. `as_of` defaults to `app.analytics_as_of(store_ids)`, capped at the month end. More than 50 store ids or a null `month_start` gives `22023`.

#### `public.forecast_accuracy`

```sql
public.forecast_accuracy(store_ids uuid[], as_of_date date, days integer DEFAULT 28)
returns TABLE(
  forecast_id text, sample_days integer, mae numeric, mape numeric
)
```

- **Called by:** web reports (Tháng, to rank the two forecasts).
- **Notes:** two rows, `forecast_seasonal_naive` and `forecast_weekday_profile`, with `sample_days`, `mae` (in the tenant's currency) and `mape`, over the `days` days ending `as_of_date`. More than 50 store ids, a null `as_of_date` or `days` outside 1 to 366 gives `22023`.

#### `public.item_lifecycle`

```sql
public.item_lifecycle(store_ids uuid[], as_of_date date)
returns TABLE(
  item_external_id text, item_name text, item_type_external_id text,
  item_type_name text, role item_type_role, first_sold_on date,
  last_sold_on date, months_sold integer, quantity_28d numeric,
  quantity_prior_28d numeric, quantity_ytd numeric, quantity_last_ytd numeric,
  net_ytd numeric, net_last_ytd numeric, quantity_lifetime numeric,
  net_lifetime numeric
)
```

- **Called by:** web reports (Năm).
- **Notes:** per item sold up to `as_of_date`: first and last sold, months sold, the 28-day windows, year to date against last year to date, and lifetime totals. A window without sales is null.

### 3.3 metric_value

Values of the metric registry ([`metrics.md`](metrics.md), `packages/metrics`). Tests: pgTAP `18_metric_value.sql` and `22_report_functions.sql`, and the parity suite.

#### `public.metric_value`

```sql
public.metric_value(store_ids uuid[], metric_id text, from_date date, to_date date)
returns numeric
```

- **Called by:** SQL: `metric_compare`, once per metric id and period. `fnb digest --check-ngay` calls it as the member to compare the digest's net revenue with the registry.
- **Notes:** one value of a registry metric over the stores and business dates. Stores and days are summed before any ratio. It computes the 21 metrics of `metricValueIds()`, and a test keeps that list equal to the SQL: `net_revenue`, `gross_revenue`, `invoices`, `avg_ticket`, `items_per_ticket`, `avg_item_price`, `cash_share`, `voucher_invoice_share`, `member_invoice_share`, `discount_rate`, `attach_rate_topping`, `attach_rate_snack`, `size_l_share`, `sales_per_opening_hour`, `invoices_per_opening_hour`, `peak_share_20_21`, `dead_hour_share_17_18`, `void_rate`, `edit_rate`, `removed_line_rate`, `customer_capture_rate`. Another id, or a range that starts after it ends, raises `22023`. Null when the range has no sales or a ratio has no denominator.

#### `public.metric_compare`

```sql
public.metric_compare(store_ids uuid[], metric_ids text[], grain text, anchor date)
returns TABLE(
  metric_id text, period text, from_date date, to_date date, value numeric
)
```

- **Called by:** web reports (Ngày, Tuần, Tháng), digest.
- **Notes:** for each of 1 to 25 metric ids, `metric_value` over the `current`, `previous` and `last_year` periods of `period_compare`, ordered by the position of the id.

### 3.4 Settings and writes

#### `public.refresh_my_analytics`

```sql
public.refresh_my_analytics(p_from date, p_to date, p_tenant uuid DEFAULT NULL::uuid)
returns bigint
```

- **Who may call:** an owner or manager of the tenant, whatever its store scope. Anyone else gets `42501`.
- **Called by:** the web settings source's `refreshChunk` (`apps/web/src/settings/supabase-settings-source.ts`), one call per chunk of the pending catch-up, newest days first (`[max(pending_from, pending_to − 91), pending_to]`), driven by the catch-up runner (`apps/web/src/settings/catch-up/`); the sync jobs refresh through `app.refresh_analytics` as `postgres`.
- **Status:** verified locally (phase 8; pgTAP `17_analytics_access.sql`).
- **Notes:** rebuilds the aggregate tables of the tenant for at most 92 days and returns the number of rows written. With `p_tenant` null it refreshes every tenant where the caller is an owner or manager, in tenant id order. Refreshes of one tenant queue behind each other. A missing or reversed range, or one longer than 92 days, gives `22023` before any role is checked.

#### `public.analytics_catch_up_status`

```sql
public.analytics_catch_up_status(p_tenant_id uuid)
returns TABLE(
  tenant_id uuid, inputs_changed_at timestamp with time zone,
  history_from date, history_to date, pending_from date, pending_to date,
  pending_days integer, can_refresh boolean
)
```

- **Who may call:** any data member of the tenant; anyone else, the publisher included, gets no row.
- **Called by:** the web settings source's `catchUpStatus` (`apps/web/src/settings/supabase-settings-source.ts`), for the catch-up banner and runner on every theme and settings page: when the page mounts, after each settings save and once a minute while a day up to today is pending.
- **Status:** verified locally (phase 10a; pgTAP `34_theme_access.sql`, `35_mappings_and_catch_up.sql`).
- **Notes:** the days whose refresh-time aggregates may still use mappings or fee rates from before the last change. Every write to `item_type_roles`, `item_category_overrides` or `payment_fee_rates` moves `tenants.analytics_inputs_version` and marks the whole history pending; `pending_from` starts at the tenant's first aggregate date. `pending_days` is 0 and both ends are null when nothing is pending, and also for a tenant without any aggregate yet, whose first refresh empties the range. Every refresh shrinks the range by the days it covers (`app.shrink_analytics_pending`, [`schema.md`](schema.md), "Refresh"). `can_refresh` follows the rule of `refresh_my_analytics`. It reads no refresh history.

#### `public.publish_legal_document`

```sql
public.publish_legal_document(p_document_id uuid)
returns uuid
```

- **Who may call:** an owner with an unlimited scope of the document's tenant. Anyone else, and an id the caller cannot see, gets `42501`, so ids cannot be probed; a document that is not a draft gives `22023`.
- **Called by:** the Pháp lý settings page (#164), through "Công bố" after a confirmation; a `22023` answer there says the version was already published or withdrawn elsewhere.
- **Status:** built (phase 10b; pgTAP `38_settings_writes.sql`).
- **Notes:** checks the caller before taking any lock, then serialises publications of the same kind and language with a transaction lock, retires the version that is published, publishes this draft and returns its id, all in one call, with dates from the database's clock. A published or retired text never changes again (`55000`).

#### `public.retire_legal_document`

```sql
public.retire_legal_document(p_document_id uuid)
returns uuid
```

- **Who may call:** as `publish_legal_document`; a document that is not published gives `22023`.
- **Called by:** the Pháp lý settings page (#164), through "Ngừng áp dụng" after a confirmation; a `22023` answer there says the version was already published or withdrawn elsewhere.
- **Status:** built (phase 10b; pgTAP `38_settings_writes.sql`).
- **Notes:** retires the published version with the database's clock and returns its id; the kind and language then have no published version until another is published.

#### `public.publish_strategy_plan`

```sql
public.publish_strategy_plan(
  p_store_ids uuid[], p_title text, p_content_markdown text, p_kpis jsonb,
  p_horizon text, p_language text, p_as_of_date date, p_pack_id text,
  p_prompt_version text, p_data_pack jsonb, p_lint jsonb,
  p_generated_via public.strategy_source
)
returns table (plan_id uuid, already_published boolean)
```

- **Who may call:** an owner, a manager or the publisher whose scope covers every store of the plan. Without a session, or without that scope, `42501` with the message `plan_scope_denied`.
- **Called by:** the paste box of Kế hoạch (`#/ke-hoach/dan`, source `pasted`, through `apps/web/src/plans/source.ts`) and `fnb publish-plan` signed in as the publisher member (`skill` or `routine`); the arguments are `planRecord(plan, pack, lint, via)` of `@fnb/datapack`.
- **Status:** verified locally (phase 11b; pgTAP `195_strategy_plans.sql`; `apps/jobs/test/integration/datapack.test.ts` scenarios 2 and 4; `apps/web/e2e/live/plans.spec.ts`).
- **Errors:** `22023` with the message `plan_rejected` and the codes, comma-separated, in `details`: `plan_stores_invalid` (an unknown store, stores of two tenants, more than ten or a repeat), `content_not_normalized`, `front_matter_missing`, `section_missing:<n>`, `section_extra:<n>`, `section_order`, `initiatives_count:<k>`, `kpis_count:<k>`, `kpi_unknown:<id>`, `kpi_entry_invalid:<id>`, `kpi_target_equals_baseline:<id>`, `kpi_scope_outside_plan:<id>`, `front_matter_mismatch:<field>`, `plan_pack_mismatch:<field>`, `lint_invalid`, `title_invalid`, `content_too_large` and `plan_rate_limited` (more than 20 plans of the tenant in 24 hours). No row is written on an error.
- **Notes:** the only way a plan is stored (`authenticated` holds no `INSERT` on `strategy_reports`). It stores the full pack beside the plan, `created_by` is the caller, and the text's sha256 makes it idempotent: the same text again returns the stored id with `already_published` true, even at the rate limit. Plans are then immutable apart from `title` and `archived_at` (`schema.md`, "Strategy plans (phase 11)").

#### Writes through tables

Settings are written as rows, not through functions. RLS decides each write. The web app writes `item_type_roles` and `report_settings` through its settings source, one upsert per save on the table's unique key (`(pos_account_id, item_type_external_id)` and `tenant_id`). Cài đặt → Ngưỡng báo cáo saves `report_settings` this way, sending only the columns the owner changed and asking for the row back (`Prefer: return=representation`), so a value another device saved meanwhile, or a column this page does not show, is never overwritten from a stale screen. When the returned row then holds the default in every column, the source deletes it (`delete … where tenant_id = …` and every column still equals its default, so a value saved in between is kept), and the tenant reads the column defaults again; a failure of that delete alone leaves a row of default values and does not fail the save. Cài đặt → Phân loại writes `item_type_roles`: one upsert of the assigned rows, then for a role set back to "Chưa gán" a delete per POS account (`delete … where tenant_id, pos_account_id and item_type_external_id in (…)` with the deleted rows returned); when fewer rows came back than were asked for, a re-read tells a row that was already gone from one that row-level security kept, which is reported as refused.

| Table | Insert | Update | Delete |
|---|---|---|---|
| `item_costs`, `payment_fee_rates`, `targets` | owner or manager whose scope covers the row's store | same | same |
| `item_type_roles` | owner or manager with an unlimited scope | same | same |
| `item_category_overrides` | owner or manager with an unlimited scope | same | same |
| `report_settings` | owner with an unlimited scope | same | same |
| `holidays` | owner or manager with an unlimited scope, naming themselves as `created_by`; tenant rows only, global rows are read-only | same | same |
| `stores` | never | the seven profile columns only (`code`, `opening_hours`, `seat_count`, `opened_on`, `e_invoice_status`, `tran_no_reset_period`, `member_capture_status`): owner or manager whose scope covers the store; `opening_hours` an owner of that store only (`42501`); a code another store of the tenant holds, compared trimmed and upper-cased, gives `23505` naming `stores_code_unique_in_tenant`; any other column gives `42501` | never |
| `tenants` | never | `legal_form` and `default_language` only: owner with an unlimited scope; any other column gives `42501` | never |
| `payment_kind_overrides` | owner or manager with an unlimited scope; `payment_methods.kind` follows at once and `pos_kind` keeps the POS value | same | same; deleting restores the POS kind |
| `legal_documents` | owner with an unlimited scope, drafts only (a row marked published or carrying a date gives `42501`) | `title`, `body_markdown` and `version` only, of drafts (`55000` once published) | drafts only |
| `strategy_reports` | owner, manager or publisher whose scope covers the row's store | owner or manager whose scope covers the row's store | same as update |
| `consent_records` | owner or manager of the tenant, any scope; never purpose `notifications` or `staff_ops`, which only the person's own path records ([section 3.12](#312-staff-notice-consent-and-pairing-phase-14a)) | the same; a trigger lets an update set `revoked_at` once and nothing else | never |
| `data_subject_requests` | owner or manager with an unlimited scope; a trigger fills the deadlines | the same | never |
| `alert_rules` | owner with an unlimited scope; a trigger validates the rule and its parameters (`22023`) | the same | the same |
| `channel_policies` | owner with an unlimited scope, tenant rows only; CHECK constraints keep the legal floors | the same | the same |
| `brands`, `zalo_apps`, `oas`, `mini_apps`, `zbs_templates`, `gmf_groups` | owner with an unlimited scope, naming themselves as `created_by`; a secret column takes only a `ZALO_` name with its column's prefix and a Mini App title must follow Zalo's naming rules (`23514`); a store of another tenant in `store_ids` gives `23503` | the same | the same; deleting a brand removes everything under it |
| `checklist_runs` (phase 14b) | `tenant_id`, `store_id` and `template_id` only, as the caller, with the store in their operations scope; a trigger fills the rest (`22023` for another store's checklist, `55000` for a retired one) | `status` only, from `open` to `finished`, by the run's actor (`42501` for anyone else, `55000` backwards) | never |
| `checklist_answers` (phase 14b) | never (created with the run) | `done`, `number_value` and `photo_path` only: the run's actor while it is open, a manager of the store at any time; the rules of `save_checklist_answer` | never |
| `shift_handovers` (phase 14b) | `tenant_id`, `store_id`, `from_shift`, `to_shift`, `note`, as the caller, with the store in scope | `from_shift`, `to_shift` and `note`, by the writer until acknowledged | never |
| `incidents` (phase 14b) | `tenant_id`, `store_id`, `occurred_at`, `kind`, `category_key`, `description`, `item_label`, as the caller, with the store in scope | `occurred_at`, `category_key`, `description`, `item_label` and `photo_paths`, by the reporter while the report is open | never |
| `cash_counts` (phase 14b) | `tenant_id`, `store_id`, `counted_amount`, `denominations`, `note` and `replaces_id`, as the caller, with the store in scope; matching and evaluation follow at once | never | never |
| `incident_categories` (phase 14b) | owner with an unlimited scope, tenant rows only, naming themselves as `created_by`; the global defaults are read-only | `label`, `sort_order` and `active` only; a key never changes | the same as insert |
| `approval_requests` (phase 15) | `tenant_id`, `store_id`, `kind_key` and `details` only, as the caller, with the store in their operations scope; a trigger makes it pending (`22023` for a kind that is not active for the tenant) | never; a decision goes through [`decide_request`](#publicdecide_request) | never |
| `approval_request_kinds` (phase 15) | owner with an unlimited scope, tenant rows only, naming themselves as `created_by`; the global defaults are read-only | `label`, `sort_order` and `active` only; a key never changes | the same as insert |

Status: the tables, policies and triggers are verified locally (pgTAP `05_write_policies.sql`, `07_write_scope_and_attribution.sql`, `10_payment_fee_rates.sql`, `11_item_type_roles_and_holidays.sql`, `12_consent_and_legal.sql`, `31_notify_access.sql`, `35_mappings_and_catch_up.sql`). Inserts must name the caller as `created_by`, and a trigger sets `updated_by` to the caller on every insert and update of the manual-input tables, `item_category_overrides`, `report_settings`, `payment_kind_overrides`, `legal_documents` and `holidays`; a member's change of a store or tenant profile column stamps `profile_updated_at` and `profile_updated_by`. The 10b rows are verified by pgTAP `38_settings_writes.sql`. Cài đặt → Ngưỡng báo cáo writes `report_settings` (phase 10a); the other Settings screens are designed for phase 10b, Kế hoạch and `fnb publish-plan` (which will insert plans as the publisher) for 11b, and Settings → Cảnh báo after step 12c. The 10b Settings pages that write the store and tenant profiles (Cửa hàng, #159), the payment-kind overrides (Phân loại, #160) and the legal texts (Pháp lý, #164) are built on these rules. Destinations in `notification_channels` are written only by server code ([section 3.5](#35-notifications)). The Zalo configuration rows are built and tested by pgTAP `42_zalo_config.sql` (#203); no client writes them yet: the brand settings screen belongs to phase 20a, and the `fnb zalo config` command is still to be built.

### 3.5 Notifications

Phase 12 put the dispatcher, digest and linking functions in `app`, where only `postgres` may run them; `authenticated` executes only the check helpers that policies and constraints call (`alert_rule_params_valid`, `channel_kind_available`, `notify_secret_name_valid`, `facts_are_count_only`, `current_user_channel_ids`). Owners link and remove destinations with `fnb notify link` (from the owner's machine; refused in CI) and `fnb notify unlink`; `fnb digest` queues the digests and `fnb notify tick` sends.

Migration `member_notification_settings` (#229) adds five functions with which a member manages their own notifications from the staff app's "Nhận thông báo" screen (Cá nhân). Each is `security definer` with an empty `search_path`, has one signature, is executable by `authenticated` only (not `anon`, not `service_role`), checks the caller with `auth.uid()` and touches the caller's own rows only: no owner or manager links, mutes or stops another member's notifications through them. None returns an address, a chat id, a secret name or a configuration value. The linking rule of phase 12 holds: the app shows the notice `ops-notifications-v1` before it asks for a code, a code becomes a pending destination, and the destination turns active, with the member's `notifications` consent recorded (`method = 'bot_reply'`), only when the member answers the Bot's notice with "ĐỒNG Ý" in the Bot chat (`bot-webhook`, section 5); until then only the link messages reach the member. The functions for Settings → Cảnh báo on the web follow below. Callers: the staff app's live client (`apps/zalo-staff/src/team/client.ts`). Tests: pgTAP `100_member_notifications_read.sql` to `104_follow_oa_and_access.sql` and `47_operations_rls.sql`.

#### `public.my_notifications`

```sql
public.my_notifications(p_tenant_id uuid)
returns jsonb
```

- **Status:** built (phase 15, #229).
- **Who may call:** any member of the tenant, for themselves; anyone else, or a caller without a session, gets `42501`. A publisher gets empty lists.
- **Notes:** returns `{"consent", "destinations", "rules", "notice", "bot_name"}`. `consent` is the caller's `notifications` consent: `{"state", "granted_at", "revoked_at", "channel"}` with `state` `active`, `withdrawn` (the latest row was revoked) or `none`. `destinations` are the caller's own destinations, oldest first, each `{"id", "kind", "provider", "label", "address_hint", "status", "enabled", "muted_rules", "linked_at", "last_ok_at", "disabled_reason", "link_stage", "link_expires_at"}`; a pending destination with a live code has `link_stage` `code` (waiting for the code in the Bot chat) or `acceptance` (waiting for "ĐỒNG Ý") and the expiry. `rules` are the catalogue rules `{"rule_key", "category", "delivery"}`, in catalogue order, that the caller's role receives (the tenant row's roles, else the catalogue's, or a store row naming the role) or that one of their destinations already mutes. `notice` is `{"version": "ops-notifications-v1", "text"}`, the phase 12 notice word for word with the tenant's name, Zalo and Zalo Bot. `bot_name` is the display name of the Bot the caller would link (null until a dispatcher read it).

#### `public.start_bot_link`

```sql
public.start_bot_link(p_tenant_id uuid, p_notice_version text)
returns jsonb
```

- **Status:** built (phase 15, #229).
- **Who may call:** a member of the tenant other than a publisher, for themselves; anyone else gets `42501`, as does a member whose Zalo Bot destination the owner removed (`owner_request`). A `p_notice_version` other than `ops-notifications-v1` (the notice the app showed first) gives `22023`; a member whose Zalo Bot is already active or failing gets `23505`; more than 5 starts in an hour give `55000`.
- **Notes:** returns `{"channel_id", "notice_version", "code", "expires_at", "bot_name"}`. Reuses the caller's pending Zalo Bot destination, re-opens one they stopped themselves (as pending, without its old chat id or consent link) or creates one labelled "Zalo Bot" on the Bot the tenant's linked members use (`NOTIFY_ZALO_BOT_TOKEN` when none). The code is `FNB-` plus 8 characters, valid 15 minutes, single use, returned once and stored only as `sha256(secret_name:code)`; a new start replaces the earlier code. The function records no consent; it wakes the dispatcher (`app.kick_notify`), which does nothing while the schedule is off.

#### `public.set_my_muted_rules`

```sql
public.set_my_muted_rules(p_channel_id uuid, p_muted_rules text[])
returns text[]
```

- **Status:** built (phase 15, #229).
- **Who may call:** the member the destination belongs to; anyone else, an unknown destination or a caller without a session gets `42501`. A missing list, a null key, a key outside `alert_rule_catalog` or more than 100 keys give `22023`.
- **Notes:** replaces the destination's `muted_rules` (an empty list unmutes every rule) and returns the list without duplicates in catalogue order. The send decision then cancels a waiting message of a muted rule as `unsubscribed`.

#### `public.stop_my_notifications`

```sql
public.stop_my_notifications(p_tenant_id uuid)
returns integer
```

- **Status:** built (phase 15, #229).
- **Who may call:** any member of the tenant, for themselves; anyone else gets `42501`.
- **Notes:** "Dừng nhận thông báo": in one transaction, `app.withdraw_notifications` revokes the caller's `notifications` consent, cancels the `queued` and `held` messages of every destination of theirs (`decision = 'no_consent'`), deletes destinations still pending a link with their codes, and disables the others as `consent_withdrawn`; a message queued later is cancelled at the next dispatch. Returns the number of messages cancelled (0 when nothing was active). The `staff_ops` consent, the membership, the roster row and the Zalo pairing stay as they were, so the staff app keeps working. To receive messages again the member links again and answers "ĐỒNG Ý".

#### `public.my_follow_oa`

```sql
public.my_follow_oa(p_tenant_id uuid)
returns text
```

- **Status:** built (phase 15, #229).
- **Who may call:** any member of the tenant; anyone else gets `42501`.
- **Notes:** the OA id the staff app passes to the SDK's `followOA`, after its one-line purpose: the OA of the brand whose Zalo App the caller last signed in through (`zalo_identities.updated_at`), else the one OA of the brands meeting the caller's store scope, else null (no OA, or several and no sign-in to choose). Nothing else of `oas` is exposed; the table stays readable by owners and managers only.

Migrations `notification_resend`, `notification_web_api` and `notification_rule_views` (#61, #62, #63) add the functions behind Settings → Cảnh báo and Bản tin on the web. Each has one signature, an empty `search_path`, is executable by `authenticated` only and returns no address, chat id, destination secret name or configuration value. Tests: pgTAP `182_notify_web_api.sql`. Callers: `apps/web/src/settings/notify/supabase-notify-source.ts`.

#### `public.notify_overview`

```sql
public.notify_overview(p_tenant_id uuid)
returns jsonb
```

- **Status:** built (#61).
- **Who may call:** any member of the tenant except a publisher; anyone else, or a caller without a session, gets `42501`; a null tenant gives `22023`.
- **Notes:** returns `{"role", "store_limited", "schedule_enabled", "last_tick_at", "last_dispatch_at", "dispatcher_secrets", "destinations", "held_24h", "uncertain_24h", "failed_24h", "pending_links", "zalo_bot_month", "zalo_bot_quota"}`. Owners and managers with every store get the tenant's destinations, every other member their own. Each destination is `{"id", "kind", "provider", "label", "status", "enabled", "disabled_reason", "address_hint", "mine", "has_member", "member_role", "member_email", "store_ids", "muted_rules", "timezone", "linked_at", "last_ok_at", "last_error_code", "last_error_at", "consecutive_failures", "secret_reported"}`; `member_email` (the member's login) and `dispatcher_secrets` (the `NOTIFY_` names the last dispatcher reported, names only) are filled for owners with every store only. The counts cover the destinations the caller sees; `zalo_bot_quota` is the Basic plan's 3,000 a month.

#### `public.start_channel_link`

```sql
public.start_channel_link(p_tenant_id uuid, p_kind channel_kind, p_label text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (#61).
- **Who may call:** a member other than a publisher, for themselves (`42501` otherwise, or for a destination the owner removed). `22023` for `webhook` or another kind, a label over 60 characters, or more than 5 links an hour (hint `rate_limited`); `23505` when that chat is already linked.
- **Notes:** returns `{"channel_id", "status", "link_code", "expires_at", "bot_name"}`. For `zalo_bot` and `telegram` it behaves as `start_bot_link`: a pending destination and a code returned once, kept as a hash, valid 15 minutes; the destination turns active and the consent is recorded only at the member's own "ĐỒNG Ý". For `email` it activates the member's login address at once (`address_hint` only) and records the `notifications` consent with `method = 'web_session'`; `link_code` is then null. It wakes the dispatcher.

#### `public.update_destination`

```sql
public.update_destination(p_channel_id uuid, p_enabled boolean DEFAULT NULL::boolean, p_label text DEFAULT NULL::text, p_store_ids uuid[] DEFAULT NULL::uuid[], p_clear_store_ids boolean DEFAULT false, p_muted_rules text[] DEFAULT NULL::text[], p_timezone text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (#61).
- **Who may call:** the destination's member (not a publisher), or an owner with every store for any destination of the tenant; anyone else gets `42501`.
- **Notes:** a null argument keeps the value. `22023` for a label that is empty or over 60 characters, store ids that are not 1 to 50 stores of the tenant or leave the member's own scope, store ids together with `p_clear_store_ids`, a muted key outside `alert_rule_catalog`, or a zone that is not an IANA name. Returns `{"id", "label", "enabled", "status", "store_ids", "muted_rules", "timezone"}`.

#### `public.remove_destination`

```sql
public.remove_destination(p_channel_id uuid)
returns integer
```

- **Status:** built (#61).
- **Who may call:** as `update_destination`.
- **Notes:** deletes the destination; its `queued` and `held` messages become `cancelled` with `decision = 'destination_removed'`; the member's `notifications` consent stays. Returns the number cancelled.

#### `public.send_test_message`

```sql
public.send_test_message(p_channel_id uuid)
returns uuid
```

- **Status:** built (#61).
- **Who may call:** the destination's member, or an owner or manager with every store; anyone else gets `42501`.
- **Notes:** queues one `test` message (ignores the window and the caps, never the consent or the destination's state) and wakes the dispatcher; returns its id. `22023` for a webhook, a destination that is not active or failing and enabled, or past one test a minute or 5 an hour per destination (hint `rate_limited`).

#### `public.notify_message_status`

```sql
public.notify_message_status(p_message_id uuid)
returns jsonb
```

- **Status:** built (#110).
- **Who may call:** any signed-in user; `security invoker`, so the row is returned only when the caller's RLS on `outbound_messages` lets them read it (null otherwise).
- **Notes:** `{"id", "status", "decision", "hold_reason", "not_before", "sent_at", "last_error_code"}`, never the text. The test button polls it.

#### `public.resend_message`

```sql
public.resend_message(p_message_id uuid)
returns uuid
```

- **Status:** built (#63).
- **Who may call:** owners and managers with every store of the message's tenant; anyone else, or a message they cannot see, gets `42501`.
- **Notes:** only an `uncertain` or `failed` digest, correction or alert (`22023` otherwise, also when the destination was removed or a digest's text was purged). Inserts a new queued row with `resend_of` set and the dedupe key `<key>:resend:<n>`, numbered by `app.next_resend_number` under an advisory lock (the numbering `fnb digest --resend` uses too); the original row stays as evidence. Wakes the dispatcher.

#### `public.effective_alert_rules`

```sql
public.effective_alert_rules(p_tenant_id uuid, p_store_id uuid DEFAULT NULL::uuid)
returns TABLE(rule_key text, category text, delivery text, enabled boolean, severity alert_severity, roles tenant_role[], params jsonb, cooldown interval, source text, override_id uuid, tenant_override_id uuid, store_scoped boolean, sort_order integer)
```

- **Status:** built (#62).
- **Who may call:** `authenticated`; `security invoker` and `language sql` over `alert_rule_catalog` and `alert_rules`, so RLS decides which overrides count: owners and managers read the tenant's rows and their stores' rows, other roles see the catalogue defaults.
- **Notes:** one row per catalogue rule, in catalogue order; columns from the store row over the tenant row over the catalogue, `params` merged key by key; `source` is `catalogue`, `tenant` or `store`. Equals `app.effective_alert_rule` for an owner.

#### `public.effective_channel_policies`

```sql
public.effective_channel_policies(p_tenant_id uuid)
returns TABLE(channel_kind channel_kind, message_class message_class, allowed boolean, window_start time without time zone, window_end time without time zone, max_per_day smallint, cap_window text, max_per_month smallint, critical_bypass boolean, label text, label_position text, requires_consent boolean, api_send_allowed boolean, source text, policy_id uuid, note text)
```

- **Status:** built (#62).
- **Who may call:** `authenticated`; `security invoker` over `channel_policies`: global rows for everyone, tenant overrides for its owners and managers.
- **Notes:** per channel kind and message class the tenant override when readable, else the global row, with `source` (`global` or `tenant`), its id and its note. Equals `app.effective_channel_policy` for an owner.

### 3.6 Consent and legal

No function in `public`. A client writes `consent_records` and `data_subject_requests` as tables ([Writes through tables](#writes-through-tables)). The helpers `app.has_active_consent(tenant, subject_type, subject, purpose)` and `app.dsr_deadlines(received, country_code, time_zone, uses_processor)` are `security invoker` and executable by `authenticated`, but they sit in `app`, which the API does not serve; policies, triggers and server code use them. A member's `notifications` consent is recorded in SQL when the member accepts a destination linked with `fnb notify link`, and withdrawn by `fnb notify unlink --tenant <slug> --member <login e-mail> --all`, by the member's "DỪNG" in the Bot chat or by `stop_my_notifications` (section 3.5), which also lets the member read it (`my_notifications`). The browser can never insert or update it (two restrictive policies).

### 3.7 Others

None. `authenticated` may execute 47 functions in `app`, because policies and invoker functions call them as the caller: membership helpers, analytics building blocks, argument checks and calendar checks. The API does not serve `app`, so no client can call them directly. [`schema.md`](schema.md) describes them under "Helpers in schema `app`".

### 3.8 Thematic reports (phase 10)

The functions behind the thematic reports under `#/chu-de/…`, called over a date range rather than a period. Each takes the thresholds of the tenant's `report_settings` row when the caller passes none, so every report and the digest flag the same hours and shifts. Tests: pgTAP `33_theme_functions.sql` and `34_theme_access.sql`, and the parity suite (`theme-revenue-hours.parity.test.ts`).

#### `public.report_settings_of`

```sql
public.report_settings_of(store_ids uuid[])
returns TABLE(
  store_id uuid, tenant_id uuid, has_tenant_row boolean, menu_window_days integer,
  menu_popularity_factor numeric, menu_low_sample_items integer,
  cash_abs_threshold numeric, cash_rel_threshold numeric, z_threshold numeric,
  peak_hours integer, dead_hour_ratio numeric, busy_hour_ratio numeric,
  promo_pre_weeks integer, seat_count integer, opening_hours_known boolean,
  fee_rates_configured boolean, costs_configured boolean, roles_configured boolean
)
```

- **Called by:** the web theme Giờ & ngày trong tuần (its productivity card); the other theme pages as they arrive.
- **Notes:** one row per visible store in the order asked: the tenant's report settings (or the column defaults when the tenant has no row), the fixed z-score threshold 2, the store's seats, and whether opening hours, fee rates, item costs and item-type roles are set. Cards read it to show their thresholds and their "not configured" states. A publisher gets the defaults and false flags.

#### `public.range_totals`

```sql
public.range_totals(store_ids uuid[], from_dates date[], to_dates date[])
returns TABLE(
  range_index smallint, store_id uuid, from_date date, to_date date,
  days_with_data integer, invoices bigint, net_amount numeric, gross_amount numeric,
  item_discount_amount numeric, bill_discount_amount numeric, voucher_amount numeric,
  discount_amount numeric, paid_amount numeric, cash_amount numeric, items_sold numeric,
  voucher_invoices bigint, member_invoices bigint, identified_invoices bigint,
  voided_invoices bigint, voided_amount numeric, edited_invoices bigint,
  avg_ticket numeric, items_per_ticket numeric, avg_item_price numeric,
  cash_share numeric, voucher_share numeric, member_share numeric,
  identified_share numeric, discount_rate numeric
)
```

- **Called by:** the web theme Doanh thu & xu hướng (its totals, comparisons and store shares).
- **Notes:** for each of 1 to 6 ranges (each at most 1,100 days; the lists must have equal lengths), a row for all requested stores (`store_id` null) and one per visible store, with the totals of `period_compare_by_store`. With the ranges of a period it equals that function's non-baseline rows.

#### `public.opening_productivity`

```sql
public.opening_productivity(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  store_id uuid, days_with_sales integer, invoices bigint, net_amount numeric,
  opening_minutes bigint, seat_count integer, seat_minutes bigint,
  sales_per_opening_hour numeric, invoices_per_opening_hour numeric, revpash numeric
)
```

- **Called by:** the web theme Giờ & ngày trong tuần; So sánh cửa hàng later.
- **Notes:** a row for all stores, then one per visible store, over the days with sales (at most 1,100 days). Opening minutes follow `app.opening_minutes`, split and overnight spans included; they are null when any store with sales has no opening hours. RevPASH is net revenue per seat-hour and needs seats on every such store. The two per-hour values equal `metric_value`.

#### `public.hour_profile`

```sql
public.hour_profile(
  store_ids uuid[], from_date date, to_date date,
  peak_hours integer DEFAULT NULL::integer, dead_hour_ratio numeric DEFAULT NULL::numeric,
  busy_hour_ratio numeric DEFAULT NULL::numeric
)
returns TABLE(
  scope text, weekday smallint, hour_local smallint, hour_position smallint,
  days_with_data integer, invoices bigint, net_amount numeric, avg_net_amount numeric,
  avg_invoices numeric, net_share numeric, level text, peak_share numeric,
  dead_share numeric, peak_hours_used integer, dead_hour_ratio_used numeric,
  busy_hour_ratio_used numeric
)
```

- **Called by:** the web theme Giờ & ngày trong tuần.
- **Notes:** hours of the open span (first to last hour with sales, empty hours inside it as zeros) for the scopes `all`, `weekdays` and `weekend`, each followed by a summary row, then one row per ISO weekday. In `all`, the `peak_hours` largest hours are `peak` and hours below `dead_hour_ratio` times the span's mean are `dead`; the weekday groups are `busy` or `quiet` by invoices per day against `busy_hour_ratio` and `dead_hour_ratio`. The `all` summary carries `peak_share` and `dead_share`. Hours are placed from the first store's business-day start. At most 400 days; thresholds outside the table's checks raise `22023`.

#### `public.menu_engineering`

```sql
public.menu_engineering(
  store_ids uuid[], as_of_date date, window_days integer DEFAULT NULL::integer,
  popularity_factor numeric DEFAULT NULL::numeric, low_sample_items integer DEFAULT NULL::integer
)
returns TABLE(
  role item_type_role, role_mapped boolean, item_external_id text, item_name text,
  item_type_external_id text, item_type_name text, category_source text,
  quantity numeric, net_amount numeric, menu_mix_pct numeric, popularity_threshold_pct numeric,
  avg_unit_price numeric, unit_cost numeric, margin_axis numeric, margin_threshold numeric,
  provisional boolean, low_sample boolean, menu_class text, window_from date,
  window_days_used integer, popularity_factor_used numeric, low_sample_items_used integer
)
```

- **Called by:** the web theme Thực đơn; the demo port in `@fnb/demo-analytics`, held to it by `demo-analytics:parity/menu`.
- **Notes:** phase 8's `menu_matrix` method over a trailing window ending on `as_of_date` (7 to 91 days), per effective item-type role. Each store's sales take the type and role of its POS account, an override in `item_category_overrides` winning over the POS type (`category_source` is `override`, `pos` or `none`), so an item whose type two accounts map differently appears once per role, as in `menu_matrix`; an item whose type has no role is in `other` with `role_mapped` false. `unit_cost` is the quantity-weighted cost of the item's store-days, each costed with the row in force on its business date (a store row before a tenant-wide row); one store-day without a cost leaves the item without one and its role `provisional`. `low_sample` when the role has fewer items than `low_sample_items_used`. Null arguments take the tenant's report settings; out-of-range arguments raise `22023`. With the default settings, no override and no cost change in the window it equals `menu_matrix` on their shared columns.

#### `public.item_margins`

```sql
public.item_margins(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  item_external_id text, item_name text, base_name text, size_label text,
  item_type_external_id text, item_type_name text, role item_type_role,
  quantity numeric, net_amount numeric, costed_quantity numeric, costed_net_amount numeric,
  cost_amount numeric, unit_cost_latest numeric, margin_amount numeric, margin_rate numeric,
  cost_coverage numeric
)
```

- **Called by:** the web theme Thực đơn; the demo port in `@fnb/demo-analytics`, held to it by `demo-analytics:parity/menu`.
- **Notes:** one row per item key of `agg_item_daily`, so never a modifier, with the effective type and role. The cost, margin and margin rate cover the costed store-days only (the cost-by-date rule of `menu_engineering`) and are null for an item without any cost; the type and role are those of the first requested store that sold the item; `cost_coverage` is the costed share of net revenue. `unit_cost_latest` is the cost in force on `to_date` at the first requested store that has one. At most 400 days and 900 rows. Ordered by net.

#### `public.item_attach`

```sql
public.item_attach(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  item_external_id text, item_name text, drink_invoices bigint,
  topping_base_invoices bigint, topping_invoices bigint,
  snack_base_invoices bigint, snack_invoices bigint,
  topping_rate numeric, snack_rate numeric
)
```

- **Called by:** Thực đơn's attach card (`attach`, `attachPrevious`, and the covered stores' `attachCovered` and `attachPreviousCovered`); the demo port in `@fnb/demo-analytics`, held to it by `demo-analytics:parity/menu`.
- **Notes:** non-voided invoices of the range, each item line with the role of its effective type on the invoice's POS account. First a summary row (`item_external_id` null) over the invoices with a drink, then one row per drink item over the invoices holding it. Topping and snack rates count only the stores whose POS account maps that role, as `agg_attach_daily` and `metric_value` do; a role no requested account maps gives a null rate. At most 92 days.

#### `public.basket_pairs`

```sql
public.basket_pairs(
  store_ids uuid[], from_date date, to_date date,
  min_pair_invoices integer DEFAULT 3, max_pairs integer DEFAULT 50
)
returns TABLE(
  item_a_external_id text, item_a_name text, item_b_external_id text, item_b_name text,
  pair_invoices integer, invoices_a integer, invoices_b integer, window_invoices integer,
  support_a numeric, support_b numeric, confidence_a_to_b numeric, confidence_b_to_a numeric,
  lift numeric
)
```

- **Called by:** Thực đơn's pairs card; the demo port in `@fnb/demo-analytics`, held to it by `demo-analytics:parity/basket-modifiers`.
- **Notes:** the definitions of `agg_basket_pairs_28d` over any range and over the requested stores together: non-voided invoices with an item line (`window_invoices`), the distinct item keys of each invoice (so never a modifier), unordered pairs with `item_a < item_b` in `collate "C"`, kept from `min_pair_invoices` (1 to 50). Supports and confidences to 6 digits, lift to 4 on unrounded supports; names are `max(item_name)` in the range. Ordered by pair invoices, lift and the two keys; the first `max_pairs` (1 to 900). At most 92 days. Over 28 days of one store ending on a refreshed date it equals `agg_basket_pairs_28d` as unordered pairs.

#### `public.modifier_summary`

```sql
public.modifier_summary(
  store_ids uuid[], from_date date, to_date date,
  compare_from date DEFAULT NULL::date, compare_to date DEFAULT NULL::date
)
returns TABLE(modifier_name text, lines bigint, share numeric, compare_lines bigint, compare_share numeric)
```

- **Called by:** Thực đơn's sugar and ice card; the demo port in `@fnb/demo-analytics`, held to it by `demo-analytics:parity/basket-modifiers`.
- **Notes:** per modifier name of `agg_modifier_prefs_daily`, the lines and their share of all modifier lines in the range (6 digits), for names seen in either range. The compare columns are null without a compare range and 0 for a name the compare range lacks; `compare_from` and `compare_to` go together. Each range at most 400 days. Ordered by lines, then name. The sugar and ice families are a classification of the names in TypeScript.


#### `public.promotion_days`

```sql
public.promotion_days(
  store_ids uuid[], from_date date, to_date date,
  kind_filter text DEFAULT NULL::text, key_filter text DEFAULT NULL::text
)
returns TABLE(
  store_id uuid, business_date date, promotion_kind text, promotion_key text,
  promotion_name text, invoices bigint, lines bigint, discount_amount numeric
)
```

- **Called by:** nothing on a screen yet; the demo port (#190). Khuyến mãi's lift card (#191) reads `promotion_lift`, which finds the promotion days itself.
- **Status:** built (phase 10b; pgTAP `36_promotion_functions.sql`).
- **Notes:** per store, date and promotion, optionally one kind or one kind and key (a key without a kind gives `22023`). `promotion_name` is the POS name, else the key; `lines` is null for bills and vouchers. Summed over dates and stores it equals `promotion_summary`. At most 400 days and 900 rows; ordered by date, store position, kind and key.

#### `public.promotion_catalogue`

```sql
public.promotion_catalogue(store_ids uuid[], as_of_date date)
returns TABLE(
  promotion_kind text, promotion_key text, promotion_name text,
  in_catalogue boolean, catalogue_active boolean,
  starts_at timestamp with time zone, ends_at timestamp with time zone,
  first_used_on date, last_used_on date, days_used_365 integer,
  invoices_365 bigint, discount_365 numeric
)
```

- **Called by:** nothing yet; Khuyến mãi's catalogue card (#153).
- **Status:** built (phase 10b; pgTAP `36_promotion_functions.sql`).
- **Notes:** the `promotions` rows of the stores' POS accounts (kind `item`) together with every key used at the stores up to the as-of day, of any kind. First and last use are all-time; the `_365` columns cover the 365 days ending on the as-of day and are 0 for a promotion not used in them. Ordered by last use, newest first, the never-used last. At most 900 rows.

#### `public.promotion_lift`

```sql
public.promotion_lift(
  store_ids uuid[], promotion_kind text, promotion_key text,
  from_date date, to_date date, comparator text,
  pre_weeks integer DEFAULT NULL::integer
)
returns TABLE(
  business_date date, promo_day boolean, control_day boolean,
  test_gross_amount numeric, test_net_amount numeric, test_invoices bigint,
  discount_amount numeric, reference_gross_amount numeric, reference_days integer,
  counterfactual_gross_amount numeric, gross_lift_amount numeric,
  test_store_count integer, control_store_count integer, promo_days integer,
  measured_days integer, control_days integer, trend_adjustment_amount numeric,
  net_lift_amount numeric, lift_rate numeric, flags text[]
)
```

- **Called by:** the web theme Khuyến mãi's lift card (#191), once its 92-day promotions and `report_settings_of` have answered, for the chosen promotion and comparator over the last 92 days of the range, with `pre_weeks` set to the tenant's `promo_pre_weeks` from `report_settings_of`, so a saved change gives a new call; the demo port in `@fnb/demo-analytics`, held to it by `demo-analytics:parity/promotion-lift`.
- **Status:** built (phase 10b; pgTAP `36_promotion_functions.sql`).
- **Notes:** difference-in-differences on gross revenue for one promotion over at most 92 days, against `baseline` (the median of the same weekday in the 8 weeks before, at least 3 dates), `prior_weeks` (the mean of the weekday in the `pre_weeks` before the first promotion day, the tenant's 4 when null) or `sister_store` (the requested stores that did not run it). Baseline and prior weeks subtract the mean trend of at least 7 control days. One row per day of the window, then a summary row (`business_date` null) with the counts, `gross_lift_amount`, the discount and `net_lift_amount` of the measured days, `lift_rate` and the `flags` (`no_test_store`, `few_promo_days`, `few_control_days`, `few_reference_days`, `unmeasured_days`, `no_control_store`, `control_differs_in_size`, `excluded_days_in_window`, `other_promotions`). A wrong kind, comparator or `pre_weeks` outside 2 to 8 gives `22023`. Definitions in [`schema.md`](schema.md), "Thematic report functions (phase 10)".

#### `public.promotion_compliance`

```sql
public.promotion_compliance(
  store_ids uuid[], from_date date, to_date date, cap_rate numeric DEFAULT 0.5
)
returns TABLE(
  promotion_kind text, promotion_key text, promotion_name text,
  checked_rows bigint, max_partial_rate numeric, over_cap_rows bigint,
  over_cap_discount_amount numeric, first_over_cap_on date, last_over_cap_on date,
  full_discount_rows bigint, full_discount_amount numeric,
  first_full_discount_on date, last_full_discount_on date
)
```

- **Called by:** nothing yet; Khuyến mãi's cap card (#153), with the cap of `@fnb/core`'s promotion rules.
- **Status:** built (phase 10b; pgTAP `36_promotion_functions.sql`).
- **Notes:** per promotion, the discounted lines (items) or invoices (bills, vouchers): a row whose discount covers its whole base is full (a gift, a free invoice) and never over the cap; a partial row is over the cap when its rate exceeds `cap_rate` (above 0, at most 1). The last row, kind `invoice_total`, checks each invoice's partial discounts over its base without its free lines. Ordered by rows over the cap, then kind and key. At most 400 days.

#### `public.item_discount_days`

```sql
public.item_discount_days(
  store_ids uuid[], calendar_year integer, as_of_date date DEFAULT NULL::date
)
returns TABLE(
  item_external_id text, item_name text, price_discount_days integer,
  line_price_discount_days integer, bill_discount_days integer,
  gift_days integer, voucher_days integer,
  first_price_discount_on date, last_price_discount_on date
)
```

- **Called by:** nothing yet; Khuyến mãi's discount-days card (#153).
- **Status:** built (phase 10b; pgTAP `36_promotion_functions.sql`).
- **Notes:** per item discounted in the calendar year up to the as-of day (the stores' as-of day when null): the days its price was discounted on the line or by a partial bill discount, those two apart, and the gift and voucher days apart, counted over the stores together. `calendar_year` from 2023 to the current year. At most 900 rows.

#### `public.shift_adjustments`

```sql
public.shift_adjustments(
  store_ids uuid[], from_date date, to_date date, z_threshold numeric DEFAULT NULL::numeric
)
returns TABLE(
  store_id uuid, shift_id uuid, shift_external_id text, shift_name text,
  business_date date, cashier_name text, opened_at timestamp with time zone,
  closed_at timestamp with time zone, orders bigint, item_lines bigint,
  voids integer, void_amount numeric, edits integer, removed_lines integer,
  removed_amount numeric, edits_after_close integer, changed_after_close boolean,
  void_rate numeric, removed_line_rate numeric, trailing_shifts integer,
  void_z_score numeric, removed_z_score numeric, flagged boolean, reasons text[]
)
```

- **Called by:** Ca & két tiền's adjustments card (the range, at most 92 days, the z threshold left to the tenant's settings).
- **Status:** built (phase 10b; pgTAP `37_shift_and_quality_functions.sql`).
- **Notes:** per shift of `agg_shift_cash` in the range: its orders and item lines, its voids, edits and removed lines (an event goes to the shift of its invoice, else to the shift whose window holds its time), edits after the shift closed, and the void and removed-line rates scored one-sided against the store's shifts of the 56 days before (at least 3). `flagged` when a score is above the threshold (the tenant's 2 when null) or an edit came after the close; `reasons` lists `voids`, `removed_lines`, `after_close`. At most 92 days.

#### `public.member_share_by_shift`

```sql
public.member_share_by_shift(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  store_id uuid, business_date date, shift_ordinal integer,
  opened_at timestamp with time zone, closed_at timestamp with time zone,
  invoices integer, member_invoices integer, identified_invoices integer,
  member_share numeric, identified_share numeric
)
```

- **Called by:** Ca & két tiền's member share card (#237), over the range and the range before it, at most 92 days each; the demo answers with its port in `@fnb/demo-analytics`.
- **Status:** built (phase 16a, #236; migration `20261119800000_member_share_by_shift`; pgTAP `98_member_share_by_shift.sql`; parity `member-share-by-shift.parity.test.ts`).
- **Who may call:** `authenticated` and `service_role`; `security invoker`, so the policies of `invoices` and `shifts` keep a caller to the stores of their revenue scope (`app.current_user_revenue_store_ids`): a store-limited member gets their stores only, staff only while the tenant's `staff_revenue_visibility` is `all`, the publisher nothing. `anon` cannot execute it.
- **Notes:** the phone-capture KPI (FR-LOY-01). Per store and shift of the range: the non-voided invoices, `member_invoices` (with a `customer_phone`), `identified_invoices` (with a `customer_phone` or a `customer_id`) and both shares to six decimals (null without an invoice). A shift belongs to the business date of its opening under the store's day-start rule, and `shift_ordinal` is the `n` of "Ca n": its place by opening time, then external id, among the store's shifts of that date, as `app.shift_number` numbers it; a shift without invoices comes back with zeros. An invoice counts in the shift its `shift_external_id` names, even when it was sold after midnight; an invoice naming no shift of its store counts in one row per store and business date whose `shift_ordinal`, `opened_at` and `closed_at` are null (Không rõ ca). Rows come by date, then the order of `store_ids`, then `shift_ordinal` with that row last. No column carries a phone, a customer id, a cashier name or the POS shift label. The counts read the stored flags `invoices.has_customer_phone` and `invoices.has_customer_identity`, never the customer columns, so the function keeps working when those columns lose their grant. 0 to 50 stores, at most 92 days; `22023` otherwise, and with the hint to ask for less above 900 rows.

#### `public.data_quality_items`

```sql
public.data_quality_items(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  item_external_id text, item_name text, pos_account_id uuid,
  pos_type_external_id text, pos_type_name text, override_type_external_id text,
  item_type_external_id text, item_type_name text, type_known boolean,
  role item_type_role, cost_known boolean, catalogue_modifier boolean,
  quantity numeric, net_amount numeric, net_share numeric
)
```

- **Called by:** nothing yet; Chất lượng dữ liệu (#157, #158).
- **Status:** built (phase 10b; pgTAP `37_shift_and_quality_functions.sql`, `39_theme_access_b.sql`).
- **Notes:** per item key sold in the range (`agg_item_daily`): the POS type, the override, the effective type and whether it exists in the account's catalogue, the role (null when unmapped), whether a cost is in force on the last day, whether the catalogue marks the item as a modifier although it sold as an item line, and its share of net sales. Ordered by net sales. At most 400 days and 900 rows.

#### `public.data_quality_summary`

```sql
public.data_quality_summary(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  store_id uuid, invoices bigint, item_lines bigint, modifier_lines bigint,
  modifier_line_share numeric, catalogue_modifier_lines bigint,
  identified_invoices bigint, capture_rate numeric, identified_customers bigint,
  loyalty_consents bigint, marketing_consents bigint, consent_coverage numeric,
  unattributed_events bigint, e_invoice_status e_invoice_status,
  tran_no_reset_period tran_no_reset_period, member_capture_status pos_feature_status,
  opening_hours_known boolean, seat_count integer, opened_on date,
  receipt_days integer, receipt_restarts_daily boolean
)
```

- **Called by:** nothing yet; Chất lượng dữ liệu (#157, #158).
- **Status:** built (phase 10b; pgTAP `37_shift_and_quality_functions.sql`, `39_theme_access_b.sql`).
- **Notes:** a row for all stores (`store_id` null, the store columns null), then one per visible store in the order asked. Lines of the non-voided invoices (items, modifiers, items the catalogue calls modifiers), identified invoices and the capture rate, identified customers with their active loyalty and marketing consents, adjustment events no shift claims, the store's e-invoicing, receipt numbering, member feature, opening hours, seats and opening date, and over the 120 days up to the last day the days with numeric receipts and whether 90 % of them start at 3 or below (null with fewer than 20 such days). At most 400 days.

#### `public.data_quality_payments`

```sql
public.data_quality_payments(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  pos_account_id uuid, payment_method_external_id text, payment_method_name text,
  kind payment_kind, pos_kind payment_kind, override_kind payment_kind,
  in_catalogue boolean, invoices bigint, amount numeric
)
```

- **Called by:** nothing yet; Chất lượng dữ liệu (#157, #158).
- **Status:** built (phase 10b; pgTAP `37_shift_and_quality_functions.sql`, `39_theme_access_b.sql`).
- **Notes:** every payment method of the stores' POS accounts and every method id paid in the range (`agg_payment_daily`, `unknown` included): the effective kind, the POS kind, the tenant's override, whether the catalogue knows the id, and the invoices and amount paid (null for a method not paid). Ordered by amount, unpaid last. At most 400 days.

### 3.9 Data pack and exports (phase 11)

Migration `pack_and_export_functions` adds the functions behind the AI data pack and the proof of an export. The first three join the theme registry of `@fnb/reports` (`themeFunctions`) and have demo ports; `pack_fence` and `export_control_totals` are called with `supabase.rpc()` directly. Tests: pgTAP `40_pack_functions.sql` and `41_export_totals.sql`, and the parity suite (`store-profiles`, `metric-windows` and `holiday-calendar.parity.test.ts`).

#### `public.store_profiles`

```sql
public.store_profiles(store_ids uuid[])
returns TABLE(
  store_id uuid, tenant_id uuid, label text, name text, timezone text,
  business_day_start_minutes integer, opened_on date, opening_hours jsonb,
  seat_count integer, e_invoice_status e_invoice_status, currency_code text,
  country_code text
)
```

- **Called by:** the data pack builder of `@fnb/datapack` (#134), as its first call: labels, currency, country and the default as-of day; it runs in the pack tab (#142) and in `fnb datapack` (#137). The browser export reads its store labels from it too (#139).
- **Status:** built (phase 11a; pgTAP `40_pack_functions.sql`; parity `store-profiles.parity.test.ts`).
- **Notes:** one row per visible store in the order asked. `label` is `S<n>`, the store's rank among the tenant's stores the caller can see, by `first_seen_at` then `id`; an inactive store keeps its place, so for an owner a label means the same store in every pack. No address, store code or POS id. A publisher reads the profiles, as it reads `stores`.

#### `public.metric_windows`

```sql
public.metric_windows(store_ids uuid[], metric_ids text[], from_dates date[], to_dates date[])
returns TABLE(range_index smallint, from_date date, to_date date, metric_id text, value numeric)
```

- **Called by:** the data pack's KPI table (#134: one call per scope, the 18 trackable ids over the eleven KPI windows); the KPI follow-up of plans comes in phase 11b.
- **Status:** built (phase 11a; pgTAP `40_pack_functions.sql`; parity `metric-windows.parity.test.ts`).
- **Notes:** `metric_value` of the stores together for 1 to 25 ids over 1 to 12 ranges of at most 400 days each, ordered by range (1-based `range_index`), then id in the order asked. `22023` names the limit for too many ids or ranges, lists of different lengths, a reversed or too long range; an id that `metric_value` does not compute raises its own `22023`. An empty store list returns no row, before any id is checked.

#### `public.holiday_calendar`

```sql
public.holiday_calendar(store_ids uuid[], from_date date, to_date date)
returns TABLE(holiday_date date, name text, kind holiday_kind)
```

- **Called by:** the data pack's calendar of the horizon (#134).
- **Status:** built (phase 11a; pgTAP `40_pack_functions.sql`; parity `holiday-calendar.parity.test.ts`).
- **Notes:** the global holidays of the visible stores' tenant countries and those tenants' own holidays of the same country, once per date, name and kind, ordered by date, then name in byte order (`collate "C"`), then kind. At most 400 days. Nothing for stores the caller cannot see.

#### `public.pack_fence`

```sql
public.pack_fence(store_ids uuid[])
returns text
```

- **Called by:** the pack tab of Xuất dữ liệu (#142, `packFence` in `apps/web/src/datapack/browser-pack.ts`, through `supabase.rpc()`): `buildDataPack` (#134) reads the fence before and after its report calls and builds again when the two differ, up to three times, then fails with `pack_data_changed`. `fnb datapack` needs no fence, since it reads inside one read-only snapshot, and the demo passes none.
- **Status:** built (phase 11a; pgTAP `40_pack_functions.sql`).
- **Notes:** a lowercase hex SHA-256 over what moves the pack's numbers for the visible stores: the refresh log, `synced_at` of invoices of the last live days, sync checks, the tenants' analytics-input version and stamp, item costs, targets, tenant holidays, report settings and the store profiles. It is not part of the pack.

#### `public.export_control_totals`

```sql
public.export_control_totals(store_ids uuid[], from_date date, to_date date)
returns TABLE(
  store_id uuid, invoices bigint, voided_invoices bigint, refund_invoices bigint,
  sales_net_amount numeric, invoice_fingerprint text, lines bigint, line_net_amount numeric,
  line_fingerprint text, payments bigint, payment_amount numeric, payment_fingerprint text,
  shifts bigint, shift_sales_amount numeric, shift_fingerprint text
)
```

- **Called by:** the browser export of Xuất dữ liệu (#139 to #141), which proves each file against it.
- **Status:** built (phase 11a; pgTAP `41_export_totals.sql`).
- **Notes:** per visible store over at most 92 days: counts, sums and SHA-256 fingerprints of invoices, lines (by their invoice's business date), payments (by their own business date) and shifts (by the business date of `opened_at` in the store's zone after the day start). `refund_invoices` (since migration `refund_business_day`, ADR-071) counts the refund documents of native refunds handed back on a later business day: in `invoices` and `sales_net_amount`, not counted by the daily summary, so its invoices equal `invoices - voided_invoices - refund_invoices`. [`schema.md`](schema.md#data-pack-and-export-functions-phase-11) gives the canonical lines. A publisher gets zero counts, zero sums and the fingerprint of the empty text.

### 3.10 Zalo (phase 13)

Migration `zalo_inbound_events` (#207) adds one function a client may call. Migration `zalo_sign_in` (#205) adds two more to `public`, `zalo_session_app(p_brand_key text, p_tenant_id uuid default null)` and `zalo_session_sign_in(p_zalo_app_id uuid, p_zalo_user_id text, p_display_name text default null, p_binding_code text default null)`, and migration `staff_pairing` (#213) a third, `zalo_session_pair(p_zalo_app_id uuid, p_zalo_user_id text, p_display_name text default null, p_code text default null, p_notice_version text default null, p_notice_shown_at timestamp with time zone default null, p_new_user_id uuid default null)`. Migration `staff_app_texts_and_contact` adds a fourth, `zalo_session_texts(p_zalo_app_id uuid)`, the texts request of `zalo-session`. They are the database half of `zalo-session` and `zalo-phone` (section 5): `security invoker` wrappers of `app.zalo_resolve_app`, `app.zalo_sign_in`, `app.zalo_pair` and `app.zalo_texts` that only `service_role` may execute, so `authenticated` and `anon` get `42501` and no client calls them; they are not part of this page's check. Since #213 `zalo_session_sign_in` answers `notice_required` for a bound person on the staff roster whose `staff_ops` consent is missing or outdated, and every `unpaired` answer carries the tenant's published staff notice. Since `staff_app_texts_and_contact`, the `unpaired` and `notice_required` answers also carry the tenant's staff contact instructions as `contact` when it has some, and a bound answer carries `brand_store_ids`, the ids of the brand's stores in the member's scope in the order of `stores`. `zalo_session_texts` answers the published `privacy_notice` and `mini_app_terms` of the app's tenant in every published language, Vietnamese first, and the contact instructions (`null` when none); past 120 requests per Zalo App within a minute it answers `{"status": "wait", "retry_after": <seconds>}` instead, counted in `app.zalo_texts_requests` (app, window start, count, nothing about the caller). Tests: pgTAP `44_zalo_identity.sql`, `45_zalo_events.sql`, `48_staff_consent.sql`, `49_staff_pairing.sql` and `54_staff_app_texts.sql`. Migration `zalo_relay` (ADR-057) adds two more that only `service_role` may execute, `zalo_relay_announce(p_url text, p_at timestamp with time zone)` (stores a relay address unless a newer one is kept or `p_at` lies more than two minutes ahead; answers whether it stored it) and `zalo_relay_current()` (the address announced in the last 15 minutes, or `null`); test: pgTAP `99_zalo_relay.sql`.

#### `public.oa_event_counts`

```sql
public.oa_event_counts(p_tenant_id uuid, p_from date, p_to date)
returns TABLE(oa_id uuid, day date, signature text, events integer)
```

- **Called by:** no caller yet; a view of the OA webhook's health for owners is planned with the Zalo settings.
- **Status:** built (phase 13, #207; pgTAP `45_zalo_events.sql`).
- **Who may call:** an owner of the tenant, whatever the store scope; anyone else, a manager included, gets `42501`. It is `security definer` because the counts sit in `app.oa_event_days`, which no API role reads.
- **Notes:** the count-only facts of the tenant's OA webhook from `p_from` to `p_to`, at most 400 days (`22023` beyond, or for a reversed or missing bound): per OA, tenant-local day and signature outcome (`raw`, `compact`, `mismatch`, `missing`, or `refused` for a call refused in enforce mode), the number of events, ordered by day, OA and outcome. Never an event, a user id or a text. The counts outlive the 90 days for which `oa_events` keeps the events.

### 3.11 Staff roster and staff revenue (phase 14a)

Migrations `staff_roster` (#211) and `operations_rls` (#216) add six functions a client may call. Each is a `security invoker` wrapper of the `app` function of the same name, which is `security definer` with an empty `search_path` and checks the caller's role itself; the roster functions write `staff_roster` and the matching `tenant_members` row, which no client writes directly. No client calls them yet: Settings → Nhân viên (#214) and the staff app (#215, #217) will. Tests: pgTAP `46_staff_roster.sql` and `47_operations_rls.sql`.

#### `public.add_staff`

```sql
public.add_staff(p_tenant_id uuid, p_display_name text, p_role tenant_role, p_store_ids uuid[])
returns uuid
```

- **Status:** built (phase 14a, #211).
- **Who may call:** an owner or a manager of the tenant, for stores within their scope; a store-limited caller who asks for another store or for every store (`null`) gets `42501`, as does any store outside the caller's scope; nobody grants `owner` through it (`22023`); a store of another tenant gives `23503`. Only an owner adds a `manager`: anyone else asking for the role gets `42501` with the hint `owner_only` (#351, migration `roster_owner_only_managers`, pgTAP `356_roster_owner_only_managers`).
- **Notes:** adds a person as `invited` with role `staff` or `manager` and their stores (`null` means every store) and returns the roster id; pairing with the staff app (#213) makes the row `active` and creates the membership.

#### `public.update_staff`

```sql
public.update_staff(p_roster_id uuid, p_display_name text, p_role tenant_role, p_store_ids uuid[])
returns void
```

- **Status:** built (phase 14a, #211).
- **Who may call:** as `add_staff`, for a row whose every store is in the caller's scope.
- **Notes:** changes the name, role and stores; on an active row the membership follows at once. Nobody changes the role or the stores of their own entry (`42501` with the hint `own_entry`; the name may change) or of the tenant's only owner (`42501`, hint `last_owner`); the same stores in another order are no change (migration `staff_lock_guards`, pgTAP `275_staff_lock_guards`). A row whose role is or becomes `manager` is an owner's alone: anyone else gets `42501`, hint `owner_only`, after the lock guard (a manager may still rename their own entry; #351).

#### `public.deactivate_staff`

```sql
public.deactivate_staff(p_roster_id uuid)
returns void
```

- **Status:** built (phase 14a, #211).
- **Who may call:** as `update_staff`.
- **Notes:** marks the row `inactive` and removes the membership, the person's notification destinations and binding codes, their Zalo identities in the tenant and their Auth sessions and refresh tokens; the phone is cleared. Calling it twice does nothing more. Removing a membership by any other path also deactivates the roster row. Nobody locks their own entry (`42501` with the hint `own_entry`), and the entry of the tenant's only owner is never locked (`42501`, hint `last_owner`); the scope checks come first (migration `staff_lock_guards`, M02). Only an owner locks or unlocks (`reactivate_staff`) a `manager` row, a replay included (`42501`, hint `owner_only`, #351).

#### `public.reactivate_staff`

```sql
public.reactivate_staff(p_roster_id uuid)
returns void
```

- **Status:** built (phase 14a, #211).
- **Who may call:** as `update_staff`.
- **Notes:** returns an inactive row to `invited`, so access needs a new pairing. Calling it twice does nothing more.

#### `public.set_staff_revenue_visibility`

```sql
public.set_staff_revenue_visibility(p_tenant_id uuid, p_visibility text)
returns text
```

- **Status:** built (phase 14a, #216).
- **Who may call:** an owner of the tenant with every store; anyone else gets `42501`. An unknown or missing level gives `22023`.
- **Notes:** sets `tenants.staff_revenue_visibility` and returns it: `all` (the default: staff read every revenue row of their stores, as a manager of those stores does), `store_totals` (staff read no revenue row, only today's totals through `today_store_totals`) or `none` (staff read no revenue at all; report functions and `metric_value` return nothing for them). Owners, managers and viewers are not affected. The tenant's profile stamps record who changed it.

#### `public.today_store_totals`

```sql
public.today_store_totals()
returns TABLE(store_id uuid, business_date date, net_amount numeric, invoices bigint)
```

- **Status:** built (phase 14a, #216).
- **Who may call:** any member; data roles get the stores in their scope, staff only when their tenant's level is `store_totals` or `all`, a publisher or a login without membership nothing.
- **Notes:** today's net revenue and invoice count of each store, voided invoices left out as Hôm nay counts them, by each store's own business date.

### 3.12 Staff notice, consent and pairing (phase 14a)

Migrations `staff_notice_consent` (#212) and `staff_pairing` (#213) add five functions a client may call. Each is a `security invoker` wrapper of the `app` function of the same name, which is `security definer` with an empty `search_path` and acts for the caller only: no owner or manager records, changes or revokes a person's `staff_ops` consent, and restrictive policies refuse a `staff_ops` row written to `consent_records` from the browser by any role, as for `notifications`. The staff notice is the tenant's published Vietnamese `legal_documents` row of kind `staff_notice`; a consent names its `version` as `policy_version` and is outdated once another version is published. The pairing itself is the `zalo-session` request of section 5. No client calls these functions yet: Settings → Nhân viên (#214) will issue codes and the staff app (#215) the rest. Migration `staff_app_texts_and_contact` adds a sixth, `set_staff_contact_instructions`, the contact text every staff app of the tenant shows before pairing, and `my_staff_notice` now names a linked phone's hint. Tests: pgTAP `48_staff_consent.sql`, `49_staff_pairing.sql` and `54_staff_app_texts.sql`.

#### `public.issue_pairing_code`

```sql
public.issue_pairing_code(p_roster_id uuid)
returns text
```

- **Status:** built (phase 14a, #213).
- **Who may call:** an owner or a manager of the tenant whose scope holds every store of the roster row, as for `update_staff`; anyone else, or an unknown row, gets `42501`. An `inactive` row gives `22023` (reactivate it first), and so does a row bound to a login that is an owner, viewer or publisher of the tenant. A code for a `manager` row is an owner's alone: anyone else gets `42501`, hint `owner_only`, since whoever types it pairs as that manager (#351, pgTAP `356`); the counter's Nhân viên page and Cài đặt → Nhân viên show no action on a manager row to a non-owner.
- **Notes:** returns a 6-digit pairing code once, valid 10 minutes in every brand app of the tenant. Only `sha256(tenant_id:code)` is stored, in `app.staff_pairing_codes`, which no API role reads; a new code replaces the row's previous one, and deactivating the row deletes it. A wrong code sent to `zalo-session` counts against every live code of the tenant (five tolerated, the sixth burns them) and against the Zalo identity, which waits 15 minutes after its fifth wrong code in a row.

#### `public.accept_staff_notice`

```sql
public.accept_staff_notice(p_tenant_id uuid, p_notice_version text, p_notice_shown_at timestamp with time zone)
returns uuid
```

- **Status:** built (phase 14a, #212).
- **Who may call:** a paired person on the tenant's roster (an `active` row and its membership), for themselves; anyone else gets `42501`. A version that is not the published one, or a showing time before its publication or after the call (five minutes of clock skew allowed), gives `22023`.
- **Notes:** records the caller's `staff_ops` consent and returns its id: channel `mini_app`, `policy_version` the notice version, evidence `method` (`accept_button`), `notice_version`, `notice_channel` (`mini_app`), `notice_shown_at` and `accepted_at`, and nothing that identifies the person or the phone. The same version already active is kept; an outdated one is closed at this acceptance. For a new notice version while the staff app holds a session; the first consent is recorded by the pairing step of `zalo-session`.

#### `public.withdraw_staff_ops_consent`

```sql
public.withdraw_staff_ops_consent(p_tenant_id uuid)
returns boolean
```

- **Status:** built (phase 14a, #212).
- **Who may call:** a person on the tenant's roster, for themselves; anyone else gets `42501`.
- **Notes:** revokes the caller's `staff_ops` consent, unpairs their Zalo identities in the tenant and ends every Auth session of their login, so the next `zalo-session` call answers `unpaired` and a new pairing code is needed. The `notifications` consent, the membership and the roster row stay as they were, and withdrawing `notifications` leaves `staff_ops` as it was. Returns whether a consent was active; calling it again changes nothing more. An access token minted before stays valid until it expires (at most an hour).

#### `public.my_staff_notice`

```sql
public.my_staff_notice(p_tenant_id uuid)
returns jsonb
```

- **Status:** built (phase 14a, #212).
- **Who may call:** any member of the tenant; anyone else gets `42501`.
- **Notes:** `{"consent": "current" | "outdated" | "missing" | "not_required", "notice": {"version", "title", "body_markdown", "published_at"} | null, "phone_hint"?: "…789"}` for the caller: `not_required` for a member who is not on the staff roster, `outdated` once a newer notice is published. `phone_hint` (`…` and the last three digits) is there only while the caller's roster row holds a phone they linked, so Cá nhân shows it when it opens; never the number. The staff app calls it at each open, since a stored session skips `zalo-session`.

#### `public.link_my_phone`

```sql
public.link_my_phone(p_tenant_id uuid, p_phone text)
returns text
```

- **Status:** built (phase 14a, #213).
- **Who may call:** a paired person on the tenant's roster (an `active` row), for their own row only; anyone else, an owner or manager included, gets `42501`. A number not in international form (`+` and 8 to 15 digits) gives `22023`.
- **Notes:** stores the number that `zalo-phone` decoded for the caller, with `phone_linked_at`, and returns its hint (`…` and the last three digits); `null` removes it. Optional and separate from pairing: nothing else depends on it. `authenticated` never selects `staff_roster.phone`, only `phone_hint`.

#### `public.set_staff_contact_instructions`

```sql
public.set_staff_contact_instructions(p_tenant_id uuid, p_text text)
returns text
```

- **Called by:** no caller yet; the contact field of Cài đặt → Nhân viên is being built.
- **Status:** built (migration `staff_app_texts_and_contact`; pgTAP `54_staff_app_texts.sql`).
- **Who may call:** an owner of the tenant with every store; anyone else, a store-limited owner and managers included, gets `42501`. More than 500 characters (`the staff contact instructions hold at most 500 characters`), a control character other than a line break or a tab (`… are plain text without control characters`) or a link (`… hold no link`) gives `22023` with that message.
- **Notes:** sets `tenants.staff_contact_instructions`, the plain text every brand's staff app shows on the refusal screen and with the texts before pairing, and returns what was stored: line breaks made `\n`, the ends trimmed, and a blank text or `null` stored as `null`, which clears it so the app shows its own fallback. A link is a URL scheme with `//`, a `www.` host, a host name with a path (`zalo.me/…`) or a host name ending in a common top-level domain (`example.vn`); phone numbers, e-mail addresses, times and abbreviations such as `TP.HCM` are accepted, and no other personal-data check is made. A check constraint on the column repeats the rules, and `authenticated` cannot update the column directly. Members read it with the rest of `tenants`. The tenant's profile stamps record who changed it. `zalo-session` answers it as `contact` (section 5).

### 3.13 Checklists and operations photos (phase 14b)

Migration `checklists` (#219) adds eight functions a client may call. The checklist editor (`save_checklist_template`, `set_checklist_template_active`) and `set_ops_photo_retention_days` are `security invoker` wrappers of the `app` function of the same name, which is `security definer` with an empty `search_path` and checks the caller's role itself; no client writes `checklist_templates` or `checklist_items` directly. The run functions run as the caller, so the operations policies of [section 4](#operations-phase-14b) and the triggers of the tables apply to them as to a direct write. Photos go to the Storage API, not through a function: a run's photos are uploaded into its `photo_bucket` under its `photo_prefix` (`<tenant>/<store>/run/<run id>/`) with a name of 1 to 64 of `a-z`, `0-9`, `_` and `-` ending in `.jpg`; the bucket is `ops-<brand key>` of the brand that covers the store, private, at most 1 MiB per object and `image/jpeg` only. Only the run's actor uploads, only while the run is open; the store's owners and managers and the actor read; nobody updates or deletes through the API. A store that no brand covers has no bucket, so its photo items cannot be completed. The housekeeping job removes photos older than the tenant's `ops_photo_retention_days` through the Storage API (`app.expired_ops_photos`, then `app.mark_removed_ops_photos`, both for the service role) and the answers keep `photo_path` with `photo_removed_at`. No client calls these functions yet: the checklist editor (#220) and the staff app (#221) will. Tests: pgTAP `51_checklists.sql` and `47_operations_rls.sql`.

#### `public.save_checklist_template`

```sql
public.save_checklist_template(p_tenant_id uuid, p_store_id uuid, p_shift_phase text, p_title text, p_items jsonb, p_template_id uuid DEFAULT NULL::uuid)
returns jsonb
```

- **Status:** built (phase 14b, #219).
- **Who may call:** an owner or a manager of the store, or, for a tenant-wide checklist (`p_store_id` null), an owner or manager with every store; anyone else gets `42501`. A shift phase other than `opening`, `midshift` or `closing`, a title outside 1 to 120 characters, an item list that is not an array of 1 to 60 objects `{"label", "requires_photo", "number_unit"}` (a label of 1 to 200 characters, a boolean, a unit of 1 to 16 characters or null) gives `22023`, and so does a `p_template_id` that is not a checklist of that tenant, store and phase.
- **Notes:** without `p_template_id` it creates a checklist at version 1; with it, it saves the next version: the title and a new set of items in the given order. Every save is a new version, so a run already started keeps its wording and the next run reads the new one without a redeploy. Returns `{"template_id", "version", "active"}`. The store and phase of a checklist never change: copy it to another store by saving it there without `p_template_id`.

#### `public.set_checklist_template_active`

```sql
public.set_checklist_template_active(p_template_id uuid, p_active boolean)
returns boolean
```

- **Status:** built (phase 14b, #219).
- **Who may call:** as `save_checklist_template`, for the checklist's store; anyone else, or an unknown id, gets `42501`; a null `p_active` gives `22023`.
- **Notes:** retires (`false`) or reactivates (`true`) a checklist without a new version and returns the state. A retired checklist starts no run and is not due; a run already open still finishes.

#### `public.due_checklists`

```sql
public.due_checklists(p_store_id uuid, p_shift_phase text DEFAULT NULL::text)
returns TABLE(template_id uuid, title text, shift_phase text, template_version integer, every_store boolean, items integer, photo_items integer, business_date date, run_id uuid, run_status text, run_started_by uuid, run_started_at timestamp with time zone, run_finished_at timestamp with time zone)
```

- **Status:** built (phase 14b, #219).
- **Who may call:** any member; the rows are those of a store in the caller's operations scope (owners, managers and staff), none otherwise.
- **Notes:** the active checklists of the store, its own and the tenant-wide ones, for one phase or all (opening, midshift, closing order), with the current version's item and photo-item counts, the store's business date (its time zone and day start) and today's run at the store: an open one first, else the latest. The app chooses the phase from the store's opening hours.

#### `public.start_checklist_run`

```sql
public.start_checklist_run(p_template_id uuid, p_store_id uuid)
returns jsonb
```

- **Status:** built (phase 14b, #219).
- **Who may call:** an owner, manager or staff member with the store in scope, for an active checklist of that store or a tenant-wide one; otherwise `42501`. A retired checklist gives `55000`; another member's open run of the same checklist at the store today gives `23505`.
- **Notes:** starts a run as the caller, or returns the caller's open run of that checklist for today. The run takes the template's current version, title and phase, the store's business date and its photo bucket, and starts with one open answer per item. Returns the run as `checklist_run_detail` does.

#### `public.checklist_run_detail`

```sql
public.checklist_run_detail(p_run_id uuid)
returns jsonb
```

- **Status:** built (phase 14b, #219).
- **Who may call:** any member; `null` for a run the caller cannot read.
- **Notes:** `{"run_id", "tenant_id", "store_id", "template_id", "template_version", "title", "shift_phase", "business_date", "status", "started_by", "started_at", "finished_at", "photo_bucket", "photo_prefix", "items_total", "items_done", "items": [{"answer_id", "item_id", "position", "label", "requires_photo", "number_unit", "done", "number_value", "photo_path", "photo_removed", "answered_by", "answered_at"}]}`, the items in order with the wording of the run's version.

#### `public.save_checklist_answer`

```sql
public.save_checklist_answer(p_answer_id uuid, p_done boolean, p_number_value numeric DEFAULT NULL::numeric, p_photo_path text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (phase 14b, #219).
- **Who may call:** the run's actor while the run is open, or an owner or manager of the store at any time; anyone else gets `42501`, and staff get `55000` once the run is finished. A photo path outside `<tenant>/<store>/run/<run id>/<name>.jpg` of this run, not uploaded yet, or at a store without a bucket gives `22023`; `done` without the photo or the number the item asks for, or a number for an item without a unit, gives `23514`.
- **Notes:** replaces done, number and photo path together and stamps `answered_by` and `answered_at`; send the current values of the fields that do not change. A manager's change to a finished run is logged in `checklist_corrections`. Returns `{"answer_id", "run_id", "item_id", "done", "number_value", "photo_path", "photo_removed", "answered_by", "answered_at"}`.

#### `public.finish_checklist_run`

```sql
public.finish_checklist_run(p_run_id uuid)
returns jsonb
```

- **Status:** built (phase 14b, #219).
- **Who may call:** the run's actor; another member, a manager included, or a run outside the caller's scope gives `42501`.
- **Notes:** finishes the run and stamps `finished_at`; items left undone stay undone and show in `items_done`. A finished run is returned as it is and is read-only for staff from then on. Returns the run as `checklist_run_detail` does.

#### `public.set_ops_photo_retention_days`

```sql
public.set_ops_photo_retention_days(p_tenant_id uuid, p_days integer)
returns integer
```

- **Status:** built (phase 14b, #219).
- **Who may call:** an owner of the tenant with every store; anyone else gets `42501`. A value outside 7 to 730 gives `22023`.
- **Notes:** sets `tenants.ops_photo_retention_days` (90 by default) and returns it: how long checklist and report photos stay in the brand bucket before the housekeeping job removes them.

### 3.14 Handovers, incidents and stock-outs (phase 14b)

Migration `handovers_and_incidents` (#223) adds eight functions a client may call. `acknowledge_handover`, `acknowledge_incident` and `resolve_incident` are `security invoker` wrappers of the `app` function of the same name, which is `security definer` with an empty `search_path`, checks the caller's role and is the only way to change an acknowledgement or a status; the others run as the caller under the operations policies. Shifts are labelled Ca {n}; a handover stores `n` of its from-shift and to-shift. A report's photos follow the rules of section 3.13 under `<tenant>/<store>/incident/<report id>/`: up to three, uploaded by the reporter while the report is open, after `report_incident` returned its id and prefix. Descriptions, items and notes are free text written by staff; the screens remind them not to write personal details, and no message, alert or log line carries them. No client calls these functions yet: the staff app (#224) and the web log (#225) will. Tests: pgTAP `52_incidents_handover.sql` and `47_operations_rls.sql`.

#### `public.write_handover`

```sql
public.write_handover(p_store_id uuid, p_from_shift integer, p_to_shift integer, p_note text)
returns jsonb
```

- **Status:** built (phase 14b, #223).
- **Who may call:** an owner, manager or staff member with the store in scope; anyone else gets `42501`. A shift outside 1 to 12, or a note outside 1 to 2,000 characters or with control characters other than line breaks and tabs, gives `23514`.
- **Notes:** writes a handover note from Ca `p_from_shift` to Ca `p_to_shift` on the store's business date and returns `{"handover_id", "business_date"}`.

#### `public.update_handover`

```sql
public.update_handover(p_handover_id uuid, p_from_shift integer, p_to_shift integer, p_note text)
returns jsonb
```

- **Status:** built (phase 14b, #223).
- **Who may call:** the writer, while the handover is unacknowledged (`55000` after); anyone else, a manager included, gets `42501`.
- **Notes:** replaces the labels and the note; checks as `write_handover`.

#### `public.acknowledge_handover`

```sql
public.acknowledge_handover(p_handover_id uuid)
returns jsonb
```

- **Status:** built (phase 14b, #223).
- **Who may call:** an owner or a manager of the store who did not write the handover; the writer, staff, anyone outside the store or an unknown id gets `42501`.
- **Notes:** returns `{"handover_id", "acknowledged_by", "acknowledged_at"}`; a second call keeps the first acknowledgement.

#### `public.report_incident`

```sql
public.report_incident(p_store_id uuid, p_kind text, p_category_key text, p_description text, p_item_label text DEFAULT NULL::text, p_occurred_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
returns jsonb
```

- **Status:** built (phase 14b, #223).
- **Who may call:** an owner, manager or staff member with the store in scope; anyone else gets `42501`. A kind other than `incident` or `stock_out`, an item for an incident or none for a stock-out (1 to 120 characters), or a description outside 1 to 1,000 characters gives `23514`; a category key that is not an active category of the tenant, or a time more than 7 days back or in the future, gives `22023`.
- **Notes:** reports an incident or a stock-out at `p_occurred_at` (now by default) on that time's business date and returns `{"incident_id", "business_date", "status", "photo_bucket", "photo_prefix"}`; the report starts `open`.

#### `public.update_incident`

```sql
public.update_incident(p_incident_id uuid, p_category_key text, p_description text, p_item_label text, p_photo_paths text[])
returns jsonb
```

- **Status:** built (phase 14b, #223).
- **Who may call:** the reporter, while the report is `open` (`55000` once acknowledged); anyone else, a manager included, gets `42501`.
- **Notes:** replaces the category, description, item and photo list, with the checks of `report_incident`; every photo must be an uploaded object of the report's path, at most three and none twice (`22023`). Returns `{"incident_id", "status", "photo_paths"}`. The kind and time stay.

#### `public.acknowledge_incident`

```sql
public.acknowledge_incident(p_incident_id uuid)
returns jsonb
```

- **Status:** built (phase 14b, #223).
- **Who may call:** an owner or a manager of the store who is not the reporter; the reporter, staff, anyone outside the store or an unknown id gets `42501`.
- **Notes:** marks an open report `seen` with `acknowledged_by` and `acknowledged_at`; a seen or resolved report is returned as it is. Returns `{"incident_id", "status", "acknowledged_by", "acknowledged_at", "resolved_by", "resolved_at"}`.

#### `public.resolve_incident`

```sql
public.resolve_incident(p_incident_id uuid)
returns jsonb
```

- **Status:** built (phase 14b, #223).
- **Who may call:** an owner or a manager of the store; anyone else gets `42501`. An open report is acknowledged in the same step, which its reporter may not do (`42501`): another manager marks it seen first, and then the reporter may resolve it.
- **Notes:** marks the report `resolved` with `resolved_by` and `resolved_at`; a resolved report is returned as it is. Returns the same object as `acknowledge_incident`.

#### `public.incident_categories_of`

```sql
public.incident_categories_of(p_tenant_id uuid)
returns TABLE(key text, label text, sort_order smallint, active boolean, tenant_row boolean)
```

- **Status:** built (phase 14b, #223).
- **Who may call:** any member; a caller outside the tenant gets the defaults only.
- **Notes:** the tenant's effective categories in order: the Vietnamese defaults (`thiet_bi` Thiết bị, `ve_sinh` Vệ sinh, `khach_hang` Khách hàng, `nhan_su` Nhân sự, `khac` Khác) and the tenant's own rows, which override a default of the same key or add one (`tenant_row`); retired ones come with `active` false for the labels of older reports. Owners with every store write their rows in `incident_categories` directly (section 4).

### 3.15 Cash count at shift close (phase 14b)

Migration `cash_counts` (#222) adds three functions a client may call and the immediate rule `cash_count_variance` (warning, to the store's managers and the owner). `reopen_cash_count` is a `security invoker` wrapper of the `app` function of the same name, which is `security definer` with an empty `search_path` and checks the caller's role itself; the other two run as the caller. A count is matched to the synced shift of its store whose close is nearest to the count, within the rule's `match_window_minutes` (60 by default), and takes that shift's business date; a count saved before the close is synced waits unmatched (chưa khớp ca) and is matched by the refresh of the sync that brings the close. A matched count is compared with the shift's expected cash (opening float plus cash payments) under the tenant's report settings with the rule of Ca & két tiền (`app.cash_variance_test`): absolute and relative tests strictly greater than their thresholds, and the z-score over the store's drawer variances of the 56 business days before. Over a threshold it opens or repeats the shift's episode, with count-only facts (`shift_number`, `over_abs`, `over_rel`, `over_z`, `shortfall`, `recounts`); within, it clears it. No POS shift name or cashier field is stored, returned or sent. No client calls these functions yet: the staff app (#224) and the web page (#225) will. Tests: pgTAP `53_cash_counts.sql`, `26_notify_schema.sql` and `47_operations_rls.sql`.

#### `public.record_cash_count`

```sql
public.record_cash_count(p_store_id uuid, p_counted_amount numeric, p_denominations jsonb DEFAULT NULL::jsonb, p_note text DEFAULT NULL::text, p_replaces_id uuid DEFAULT NULL::uuid)
returns jsonb
```

- **Status:** built (phase 14b, #222).
- **Who may call:** an owner, manager or staff member with the store in scope; anyone else gets `42501`. A negative amount, a breakdown that is not `{"<face value>": <whole count>, …}` with 1 to 30 entries or does not add up to the amount, or a note outside 1 to 500 characters gives `23514`. `p_replaces_id` names the reopened count a recount replaces: anything else gives `22023`, and a second recount of it `23505`.
- **Notes:** records the cash counted at a shift close as the caller, matches and evaluates it at once, and returns `{"cash_count_id", "business_date", "counted_at", "status", "matched"}`, never the expected cash or the difference. A recount keeps the shift of the count it replaces. A fresh count whose nearest shift already has a count stays unmatched: one count per shift unless a manager reopens it.

#### `public.reopen_cash_count`

```sql
public.reopen_cash_count(p_cash_count_id uuid)
returns jsonb
```

- **Status:** built (phase 14b, #222).
- **Who may call:** an owner or a manager of the store; anyone else, or an unknown id, gets `42501`.
- **Notes:** reopens an active count, logged on the row (`reopened_by`, `reopened_at`), so one recount may replace it; the shift's open episode stays until the recount is evaluated. Returns `{"cash_count_id", "status", "shift_id", "reopened_by", "reopened_at"}`; a reopened count is returned as it is.

#### `public.cash_count_review`

```sql
public.cash_count_review(store_ids uuid[], from_date date, to_date date)
returns TABLE(store_id uuid, business_date date, shift_id uuid, shift_number integer, opened_at timestamp with time zone, closed_at timestamp with time zone, cash_count_id uuid, counted_amount numeric, counted_by uuid, counted_at timestamp with time zone, recounts integer, expected_cash_amount numeric, drawer_amount numeric, cash_sales_amount numeric, variance_amount numeric, drawer_variance_amount numeric, trailing_shifts integer, z_score numeric, over_abs_threshold boolean, over_rel_threshold boolean, over_z_threshold boolean, reasons text[], state text)
```

- **Status:** built (phase 14b, #222).
- **Who may call:** any member, with the rules of the report functions: at most 50 stores and 92 days (`22023`), at most 900 rows. RLS shapes the result: the shifts come from `agg_shift_cash`, so staff see them only when their tenant's `staff_revenue_visibility` is `all`; the counts come from `cash_counts`, so staff without it see only their own counts, and viewers see the shifts without counts.
- **Notes:** one row per synced shift of the stores and dates (`shift_number` is Ca {n} by opening order within the business day) with its active count, plus every count not matched yet; `variance_amount` is counted minus expected, `drawer_variance_amount` the POS drawer's own variance as in Ca & két tiền, `recounts` the reopenings before the active count. `state` is `no_count` (a shift without a count; Chất lượng dữ liệu flags a closed one), `unmatched` (chưa khớp ca), `recorded` (matched, but the caller may not read the shift's figures or they are not refreshed yet: the staff app shows Đã ghi nhận), `no_reference` (the POS gave no expected cash), `over` or `within`.

### 3.16 Announcements and Đã đọc (phase 15)

Migration `announcements_and_requests` (#227) adds six functions a client may call. `publish_announcement`, `set_announcement_pin` and `mark_announcement_read` are `security invoker` wrappers of the `app` function of the same name, which is `security definer` with an empty `search_path` and checks the caller's role itself; no client writes `announcements`, `announcement_recipients` or `announcement_receipts` directly. The three readers run as the caller under the operations policies of [section 4](#notices-and-requests-phase-15). An announcement names its stores (`null` for every store of the tenant) and its audience among `owner`, `manager` and `staff`; it is read by the members of an audience role whose operations scope meets its stores, and by every owner and manager of those stores whatever the audience. Its recipients are fixed when it is published (every member of an audience role whose scope meets the stores, the author left out), so the read rate keeps its denominator when people join or leave. Publishing queues one `announcement` message per destination of each recipient who holds the `notifications` consent, through `app.enqueue_message`: template `announcement.v1`, count-only parameters (`announcement_id`, `pinned`, `all_stores`, `store_count`) and no title or body, so the message only says that something new waits in the app; the dispatcher of step 12c sends it, and #231 will choose one route per person instead of every destination. Titles and bodies are plain text, never copied into a message, an alert or a log. No client calls these functions yet: the staff app and the web page (#228) will. Tests: pgTAP `55_announcements_requests.sql` and `47_operations_rls.sql`.

#### `public.publish_announcement`

```sql
public.publish_announcement(p_tenant_id uuid, p_title text, p_body text, p_store_ids uuid[] DEFAULT NULL::uuid[], p_audience tenant_role[] DEFAULT ARRAY['manager'::tenant_role, 'staff'::tenant_role], p_pinned_until timestamp with time zone DEFAULT NULL::timestamp with time zone, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
returns jsonb
```

- **Status:** built (phase 15, #227).
- **Who may call:** an owner or a manager whose scope holds every store of `p_store_ids`; for every store (`null`), an owner or manager with an unlimited scope. Anyone else, a store of another tenant included, gets `42501`. A store list that is empty, longer than 50 or names a store twice, a title outside 1 to 120 characters, a body outside 1 to 4,000 characters or with control characters other than line breaks and tabs, an audience outside `owner`, `manager` and `staff`, a pin that does not end within the next 365 days, an expiry not within the next 730 days, or a pin past the expiry gives `22023`.
- **Notes:** publishes now and returns `{"announcement_id", "published_at", "recipients", "messages"}`: the number of fixed recipients and of messages queued. The audience defaults to managers and staff. A link-like text in the body is stored as text; the screens show it as text.

#### `public.set_announcement_pin`

```sql
public.set_announcement_pin(p_announcement_id uuid, p_pinned_until timestamp with time zone)
returns jsonb
```

- **Status:** built (phase 15, #227).
- **Who may call:** an owner or a manager whose scope holds every store of the announcement (an unlimited scope for an every-store one); anyone else, or an unknown id, gets `42501`. A pin that does not end within the next 365 days, or ends after the announcement expires, gives `22023`.
- **Notes:** pins the announcement until `p_pinned_until`, or unpins it with `null`; nothing else of a published announcement changes, and no message is sent. Returns `{"announcement_id", "pinned_until", "pinned"}`.

#### `public.announcement_feed`

```sql
public.announcement_feed(p_store_id uuid DEFAULT NULL::uuid, p_include_expired boolean DEFAULT false)
returns TABLE(announcement_id uuid, tenant_id uuid, store_ids uuid[], audience tenant_role[], title text, body text, pinned boolean, pinned_until timestamp with time zone, published_by uuid, published_at timestamp with time zone, expires_at timestamp with time zone, recipient boolean, read_at timestamp with time zone)
```

- **Status:** built (phase 15, #227).
- **Who may call:** any member; the rows are the announcements the caller may read, none for a viewer, the publisher or `anon`.
- **Notes:** the Thông báo list: for one store (its own and the every-store announcements) or all, pinned ones first while their pin lasts, then the newest; expired ones only with `p_include_expired`. `recipient` says whether the caller was among the fixed recipients and `read_at` is the caller's own Đã đọc time (`null` while unread). At most 200 rows. The staff home shows the rows with `pinned`.

#### `public.mark_announcement_read`

```sql
public.mark_announcement_read(p_announcement_id uuid)
returns jsonb
```

- **Status:** built (phase 15, #227).
- **Who may call:** a member who may read the announcement, for themselves only; anyone else, or an unknown id, gets `42501`.
- **Notes:** Đã đọc: records the caller's receipt once; a second tap keeps the first time. Returns `{"announcement_id", "read_at", "recipient"}`; `recipient` is `false` for a member who joined after publication, whose receipt is kept but not counted in the read rate.

#### `public.announcement_read_rate`

```sql
public.announcement_read_rate(p_announcement_id uuid)
returns TABLE(announcement_id uuid, published_at timestamp with time zone, recipients integer, readers integer, readers_within_24h integer, read_rate numeric, read_rate_24h numeric)
```

- **Status:** built (phase 15, #227).
- **Who may call:** an owner or a manager who may read the announcement; staff, members of another tenant and an unknown id get `42501`.
- **Notes:** one row: the fixed recipients the caller may read, how many of them tapped Đã đọc, how many within 24 hours of publication, and both shares (4 decimals, `null` without recipients). An owner or manager reads the recipients whose stores meet their scope, so a store-limited manager gets the rate of their own staff; the owner with every store gets the rate of the 80 % acceptance.

#### `public.announcement_readers`

```sql
public.announcement_readers(p_announcement_id uuid)
returns TABLE(user_id uuid, display_name text, role tenant_role, store_ids uuid[], member boolean, read_at timestamp with time zone)
```

- **Status:** built (phase 15, #227).
- **Who may call:** as `announcement_read_rate`.
- **Notes:** the recipients the caller may read, the unread first: the name from the staff roster or the Zalo identity where the caller may read one, the role and stores at publication, whether the person is still a member, and the read time. A store-limited manager sees only the recipients of their own stores.

Migration `announcement_feed_pages` adds two readers for the web page, which no longer asks for every tenant at once or one read rate per announcement. Both run as the caller under the same policies. `announcement_feed`, `announcement_read_rate` and `announcement_readers` keep their signatures for the staff app. Tests: pgTAP `117_announcement_feed_pages.sql`.

#### `public.announcement_feed_page`

```sql
public.announcement_feed_page(p_tenant_id uuid, p_store_id uuid DEFAULT NULL::uuid, p_include_expired boolean DEFAULT false, p_after_pinned boolean DEFAULT NULL::boolean, p_after_published_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50)
returns TABLE(announcement_id uuid, tenant_id uuid, store_ids uuid[], audience tenant_role[], title text, body text, pinned boolean, pinned_until timestamp with time zone, published_by uuid, published_at timestamp with time zone, expires_at timestamp with time zone, recipient boolean, read_at timestamp with time zone)
```

- **Status:** built (migration `announcement_feed_pages`); called by the web Thông báo page (`apps/web/src/operations/supabase-announcements-source.ts`).
- **Who may call:** any member; the rows are those of `announcement_feed`, of `p_tenant_id` only, so a member of two tenants gets the asked one. A caller outside the tenant gets none. A missing tenant, a page size outside 1 to 200, or a cursor that does not name all three keys gives `22023`.
- **Notes:** the rows and order of `announcement_feed`: pinned ones first while their pin lasts, then the newest, then by `announcement_id`. Keyset paging: the next page passes the `pinned`, `published_at` and `announcement_id` of the last row as `p_after_pinned`, `p_after_published_at` and `p_after_id`. A page shorter than `p_limit` is the last. The pin is read at each call, so a pin that ends between two calls can move a row across the cursor. The web reads pages of 200, up to 2,000 rows a tenant, with the expired ones, and filters the stores of the page itself.

#### `public.announcement_read_counts`

```sql
public.announcement_read_counts(p_announcement_ids uuid[])
returns TABLE(announcement_id uuid, published_at timestamp with time zone, recipients integer, readers integer, readers_within_24h integer, read_rate numeric, read_rate_24h numeric)
```

- **Status:** built (migration `announcement_feed_pages`); called by the web Thông báo page.
- **Who may call:** any member. A list missing or longer than 200 ids gives `22023`.
- **Notes:** `announcement_read_rate` for up to 200 announcements in one call. It gives one row per listed announcement the caller may read as an owner or manager of its tenant, with the same counts over the recipients the caller may read. An id the caller may not have the rate of (staff, another tenant, an unknown id) is left out, not refused. The web collects the rates its list asks for in the same tick into one call.

### 3.17 Staff requests and the approval queue (phase 15)

Migration `announcements_and_requests` (#227) adds five functions a client may call. `decide_request` is a `security invoker` wrapper of `app.decide_request`, which is `security definer` with an empty `search_path`, checks the caller's role and is the only way to change a request's status; the others run as the caller under the operations policies. A request belongs to a store, has a kind and plain-text details, and stays `pending` until an owner or manager of the store who is not the requester approves or refuses it (with a reason); a decided request never changes. Staff read their own requests only; owners and managers read those of the stores in their scope. Kinds are the Vietnamese defaults `mua_hang` Mua hàng cho cửa hàng, `chenh_lech_tien` Giải trình chênh lệch tiền, `ngoai_le_checklist` Ngoại lệ checklist and `khac` Khác, overridable per tenant; leave and shift swaps stay with the POS vendor's HR product. Submitting sends no message: managers see the request in their queue. A decision queues one `request_decided` message per destination of the requester who holds the `notifications` consent: template `request_decided.v1`, parameters `request_id`, `decision` and `kind_key`, never the details or the reason. No client calls these functions yet: the staff app (#229) will. Tests: pgTAP `55_announcements_requests.sql` and `47_operations_rls.sql`.

#### `public.submit_request`

```sql
public.submit_request(p_store_id uuid, p_kind_key text, p_details text)
returns jsonb
```

- **Status:** built (phase 15, #227).
- **Who may call:** an owner, manager or staff member with the store in scope; anyone else gets `42501`. A kind that is not an active kind of the tenant gives `22023`; details outside 1 to 1,000 characters, or with control characters other than line breaks and tabs, give `23514`.
- **Notes:** Gửi yêu cầu: returns `{"request_id", "status", "created_at"}` with the status `pending`.

#### `public.approval_request_kinds_of`

```sql
public.approval_request_kinds_of(p_tenant_id uuid)
returns TABLE(key text, label text, sort_order smallint, active boolean, tenant_row boolean)
```

- **Status:** built (phase 15, #227).
- **Who may call:** any member; a caller outside the tenant gets the defaults only.
- **Notes:** the tenant's effective kinds in order: the defaults and the tenant's own rows, which override a default of the same key or add one (`tenant_row`); retired ones come with `active` false for the labels of older requests. Owners with every store write their rows in `approval_request_kinds` directly (section 4).

#### `public.approval_queue`

```sql
public.approval_queue(p_store_id uuid DEFAULT NULL::uuid)
returns TABLE(request_id uuid, tenant_id uuid, store_id uuid, kind_key text, kind_label text, details text, requested_by uuid, requester_name text, requested_at timestamp with time zone)
```

- **Status:** built (phase 15, #227).
- **Who may call:** any member; rows only for the stores the caller manages (owners and managers), none for staff.
- **Notes:** the manager's queue: the pending requests of one store or of every store the caller manages, oldest first, without the caller's own requests, which another manager decides. `requester_name` comes from the roster or the Zalo identity where the caller may read one. The home card counts the rows. At most 500.

#### `public.decide_request`

```sql
public.decide_request(p_request_id uuid, p_decision text, p_reason text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (phase 15, #227).
- **Who may call:** an owner or a manager of the request's store who is not its requester; the requester, staff, anyone outside the store or an unknown id gets `42501`. A decision other than `approved` or `refused`, a refusal without a reason of 1 to 500 characters, or an approval with a reason gives `22023`; a request already decided gives `55000`.
- **Notes:** returns `{"request_id", "status", "decided_by", "decided_at", "refusal_reason", "messages"}`, `messages` being the number of messages queued to the requester.

#### `public.my_requests`

```sql
public.my_requests()
returns TABLE(request_id uuid, tenant_id uuid, store_id uuid, kind_key text, kind_label text, details text, status text, requested_at timestamp with time zone, decided_by uuid, decided_at timestamp with time zone, refusal_reason text)
```

- **Status:** built (phase 15, #227).
- **Who may call:** any member; the caller's own requests only.
- **Notes:** Yêu cầu của tôi: newest first, with the status, the decision time and the reason of a refusal. At most 200.

### 3.18 Staff alert rules and activity monitors (phase 15)

Migration `staff_alert_rules` (#230) adds no function for members. It adds seven catalogue rules (26 in all): `staff_sync_stale` (staff and managers of the store, 6-hour cool-down; it opens while an owner-facing `sync_stale` or `sync_failed` episode of the store, or an `auth_failed` episode of its POS account, is open, and carries no fact at all), `abnormal_voids` (owners and managers; a closed shift of today or yesterday whose void or removed-line rate scores above `z_threshold`, 2 by default, against the store's shifts of the 56 days before, as `shift_adjustments` computes it, with at least `min_events` voids or removed lines), `voucher_spike` (owners and managers; the invoices with a voucher on a day at or above `min_vouchers` and above `ratio` times the same weekday's mean count or share over `weeks` weeks), `checklist_unfinished` (staff and managers of the store; a checklist with no finished run `grace_minutes` after its shift phase ends: opening at the store's first opening, midshift halfway through the day, closing at its last close, so a store without opening hours is not checked), `staff_daily_digest` (staff only; the daily digest in the staff form), `oa_inactive` (owners; from `warn_after_days`, 150 by default, without an OA message to a follower, with a reminder every 7 days) and `mini_app_visits_low` (owners; fewer than `min_visits`, 10 by default, projected over the month from `min_days` into it). Facts are count-only and never hold an amount, a title, a name or a voucher code. `app.evaluate_staff_rules(p_at, p_tenant_id, p_source)` evaluates them all for the postgres connection of the incremental sync (`p_source` `incremental`) and of the nightly job (`nightly`); neither calls it yet. `app.due_staff_digests` and `app.enqueue_staff_digest_message` give the digest builder the staff scopes, built as a staff member so that RLS keeps the figures to the tenant's `staff_revenue_visibility`; the daily digest can never take staff among its roles (`22023`). Visits are counted per Mini App and month in `mini_app_visits` by `public.zalo_session_visit(p_zalo_app_id, p_kind)`, which only the service role may execute, for `zalo-session`; it is not listed above because no member may call it. Migration `job_event_and_package_brand` lets `app.record_job_event` take the workflow key `zalo_tokens` and adds the brand key (`brand`, such as `brand-1`) to the facts of `oa_package_expiring`. Tests: pgTAP `56_staff_rules.sql`, `26_notify_schema.sql` and `31_notify_access.sql`.

### 3.19 Loyalty (phases 16 and 17)

Migrations `loyalty_programmes` (#239), `coupon_rails` (#242, schema only), `loyalty_ledger` (#247), `loyalty_earn` (#248), `loyalty_matching` (#249) and `loyalty_jobs` (#250) add three functions a client may call. Everything else in the loyalty engine is an `app` function for the service role and the jobs ([schema.md](schema.md#loyalty-functions-phase-17), "Loyalty functions"): the earn, confirm, clawback and expiry functions, the reconciliation `app.reconcile_loyalty`, the customer-facing helpers `app.loyalty_join`, `app.loyalty_issue_checkin_code` and `app.loyalty_submit_claim` that a later customer function will wrap, the staff helper `app.loyalty_record_checkin`, the fast-lane requests and the nightly step. Owners and managers with an unlimited scope write `loyalty_programmes`, `coupon_rails`, `coupon_rail_rewards` and `coupons` directly, and owners and managers write `loyalty_staff_phones` ([section 4](#loyalty-phases-16-and-17)). A customer session (a JWT whose `app_metadata` holds `kind` `customer`, `tenant_id` and `customer_id`, the customer belonging to that tenant, signed in as that customer's own login of an active Zalo App and with no `tenant_members` row, since migration `customer_claims_bound_to_login`) reads only its own loyalty rows. No client calls these functions yet. Tests: pgTAP `60_loyalty_programmes.sql` to `65_loyalty_jobs.sql`.

#### `public.loyalty_balance`

```sql
public.loyalty_balance(p_membership_id uuid)
returns TABLE(membership_id uuid, programme_id uuid, stamps integer, points integer, pending_stamps integer, pending_points integer, stamps_per_card smallint, cards_completed integer, stamps_on_card integer, next_stamp_expiry timestamp with time zone, points_value_amount numeric)
```

- **Status:** built (phase 17a, #247).
- **Who may call:** anyone signed in; `security invoker`, so the row comes back only for a membership the caller reads: a customer session its own memberships, owners, managers and viewers every membership of their tenants. Staff, the publisher and anyone else get no row.
- **Notes:** the balance is computed from `loyalty_ledger`, never stored. `stamps` and `points` are spendable: confirmed earns, adjustments (the welcome stamps), redemption holds and redemptions, clawbacks and expiries; they may be negative after a clawback of a redeemed earn. `pending_stamps` and `pending_points` are earns waiting for their confirm row. `cards_completed` and `stamps_on_card` divide the spendable stamps by the programme's `stamps_per_card`; `next_stamp_expiry` is the earliest expiry of an active stamp; `points_value_amount` is the points times the programme's `point_value_amount`. Pending check-ins and receipt claims (paths B and C, shown as waiting for confirmation) are rows of `pending_checkins` and `receipt_claims` the session reads directly.

#### `public.loyalty_rail_flags`

```sql
public.loyalty_rail_flags(p_store_ids uuid[])
returns TABLE(store_id uuid, rail coupon_rail, active_from timestamp with time zone, e_invoice_status e_invoice_status, flagged boolean)
```

- **Status:** built (phase 16b, #242); the data-quality page does not show it yet.
- **Who may call:** anyone signed in; `security invoker`, so only the stores whose rails the caller reads (data roles, stores in scope).
- **Notes:** the active rail of each given store that has one, with the store's `e_invoice_status`; `flagged` is true when the store does not issue cash-register e-invoices (`e_invoice_status` other than `configured`), the FR-CMP-10 flag for Chất lượng dữ liệu.

#### `public.resolve_loyalty_queue_item`

```sql
public.resolve_loyalty_queue_item(p_item_id uuid, p_choice uuid, p_reason text)
returns jsonb
```

- **Status:** built (phase 17a, #249); the queue page is #253.
- **Who may call:** an owner or a manager whose scope holds the item's store; anyone else, or an unknown item, gets `42501`. A closed item, a reason outside 1 to 200 characters or with a control character, or a `p_choice` that is not one of the item's `candidate_invoice_ids` gives `22023`.
- **Notes:** `p_choice` earns the chosen invoice for the member on the item's path (`B` or `C`) with the caller as `approved_by`, the anti-fraud rules applied as for any earn, and closes the check-in or claim as `matched` (or `rejected` with the refusal reason); `null` dismisses the item and rejects the check-in or claim with reason `dismissed`. Returns `{"state", "entry_id", "refusal"}`.

### 3.20 Customer Mini App: session, join, wallet and claims (phase 18a)

Migrations `customer_session` (#261) and `customer_wallet` (#264) add the functions of the customer Mini App; `customer_app_answers` refuses a join without an open programme as an answer, names the programme's status on the home and reads a released reward hold as reversed in the wallet; `customer_deletion_request_state` adds the deletion request to the wallet and the deadlines to its answer, and `store_receipt_numbers_reset` gives each store of the home its receipt numbering. The wire shapes are those of `packages/zalo-mini/src/loyalty/contract.ts` and [apps/zalo-customer/README.md](../apps/zalo-customer/README.md#the-loyalty-contract).

**The customer session.** The customer branch of `zalo-session` (section 5) calls two RPCs that only `service_role` may execute, so they are not part of this page's check:
- `zalo_customer_sign_in(p_zalo_app_id uuid, p_zalo_user_id text, p_display_name text default null, p_new_user_id uuid default null)` answers the customer login of a Zalo user of an active Zalo App. With no login it answers `{"status": "login_needed"}`. The function then creates a login with `app_metadata` `{"kind": "customer", "tenant_id", "customer_id": null}` and calls again with its id. That login must have no `tenant_members` row, no staff Zalo identity and no other customer login (`22023` otherwise), and the first binding wins a race. The answer is `{"status": "customer", "user_id", "tenant_id", "customer_id", "display_name"}`: `customer_id` is null until the customer has joined, and `display_name` is the customer's name, else the Zalo name.
- `customer_join(p_user_id uuid, p_zalo_app_id uuid, p_zalo_user_id text, p_display_name text, p_phone text, p_loyalty_consent boolean, p_marketing_consent boolean, p_policy_version text, p_screen_version text, p_shown_at timestamp with time zone, p_store_code text, p_channel text)` takes the phone that `zalo-phone`'s exchange decoded.
  - **Refusals:** `{"status": "refused", "reason"}` with `consent_required` (no loyalty consent), `policy_outdated` (not a published `privacy_notice` version of the tenant), `unknown_store` (not a link key of the app's brand), `no_programme` (no active programme covers the tenant's today: none, paused, ended, or a period not started or over) or `phone_in_use` (another Zalo user of the brand joined with that phone). A refusal writes nothing; `zalo-session` answers `no_programme` with 409.
  - **On success:**
    - It finds or creates the customer by its E.164 phone (`loyalty_normalize_phone`), keeping the Zalo name only when the customer has none.
    - It enrols the customer in the active programme through `app.loyalty_join`, with the welcome stamps; a staff phone gets none.
    - It records the `loyalty` consent and, only when its toggle was ticked, the `marketing` consent. Each record has the channel `mini_app` and the evidence `{"screen_version", "shown_at", "accepted_at", "channel", "zalo_app_id", "store_id", "toggle", "ticked"}`, and the loyalty record also holds `"marketing_ticked"`.
    - It answers `{"status": "joined", "customer_id", "membership_id", "welcome_stamps", "already_member"}`.
  - **Bad input:** a malformed phone, version or time, a login of another Zalo user, or a channel other than `mini_app` gives `22023`.
- The login rows live in `app.customer_logins` ([schema.md](schema.md)), which no API role reads. `zalo-session` then sets `app_metadata` `{"kind": "customer", "tenant_id", "customer_id"}`: exactly the claims `app.current_customer_id()` reads for RLS.

**Who may call the six RPCs below.**
- They are `security definer` functions that take no time argument, executable by `authenticated` only.
- Each checks for a customer session itself: a JWT whose `app_metadata.kind` is `customer` and whose `tenant_id` is the tenant of a login of `app.customer_logins` of an active Zalo App, with no `tenant_members` row.
- Every other caller gets `42501`, staff and owners included.
- `customer_home` also answers a visitor, whose `customer_id` is null. The other five need a joined customer whose `app_metadata.customer_id` is the login's customer, and answer a visitor with `42501`, which the app reads as "not a member".
- A store is named by its link key: `stores.code`, else `external_id`, 1 to 64 of `A-Z a-z 0-9 . _ -`, compared exactly, among the active stores of the app's brand.

#### `public.customer_home`

```sql
public.customer_home()
returns jsonb
```

- **Status:** built (phase 18a, #261, #262); called by `apps/zalo-customer`.
- **Who may call:** any customer session, joined or not (browse first, FR-LOY-17).
- **Notes:**
  - `{"programme", "oa_id", "legal", "stores", "menu"}`.
  - The programme is the tenant's active one, else the latest that is not a draft, or null when the tenant has none. It gives the facts of `loyalty_programmes`: `name`, `status` (`active`, `paused` or `ended` as stored, so a paused programme does not look open; the app also checks the period), `starts_on`, `ends_on`, `stamps_per_card`, `welcome_stamps`, `stamp_validity_months`, `points_enabled`, `points_expiry_months`, `receipt_claims_per_day` and `receipt_claim_window_hours`.
  - `reward_summary` lists the active rewards, else it is null. `summary`, `stamp_rule`, `points_rule` and `retention_months` are null, so the app words them, and `tiers` is empty: the programme holds none of these yet.
  - `oa_id` is the brand's OA id.
  - `legal` is `{"entity_name"`: the tenant's name, `"policy_version"`: the published Vietnamese privacy notice version, `"documents"}`: the published `privacy_notice` and `mini_app_terms` in every language.
  - `stores` are the brand's active stores with their link key, name, address and opening hours; the address and hours are null when unknown. The name is the shown one: the owner's display name, else the iPOS name (section 3.38).
  - `brand_name` is the brand's display name (since ADR-081).
  - Each store also has `receipt_numbers_reset`: `daily`, `yearly`, `never` or `unknown`. It is the owner's `stores.tran_no_reset_period` when set, else what the POS reports in `stores.receipt_numbers_reset`. For `daily` the claim form warns, without blocking, when a receipt number does not start with the chosen date's day of month.
  - Since migration `store_customer_info` (C08, ADR-076), a store also carries, only when set, so a store without them answers as before: `contact_phone` (E.164), `wifi` `{name, password}` (the password null for an open network), `seller` `{name, registration_no, address}` (Thông tin người bán; any of them may be null) and `booking` `{answer_minutes}` (a store with ordering settings that takes bookings: the minutes it promises to answer one in). They are written by the store's owners and managers ([`manager_set_store_info`](#publicmanager_set_store_info)); this is the only way a customer reads them, for the stores of their app's brand (section 3.34).
  - `menu` is empty until the highlights have a source. No amount or price is ever returned.

#### `public.customer_wallet`

```sql
public.customer_wallet()
returns jsonb
```

- **Status:** built (phase 18a, #264); called by `apps/zalo-customer`.
- **Who may call:** a joined customer session.
- **Notes:** the wallet from the ledger, as of the call.
  - `card`: the FR-CMP-19 content: `programme_name`, `display_name`, `phone_masked` (`•••• ••• ` and the last three digits), `member_since` and `purchases`, the confirmed earns not reversed.
  - `stamp_cards`: one card from `loyalty_balance`: `stamps_on_card`, `stamps_per_card`, `pending_stamps` and the day of `next_stamp_expiry`.
  - `points`: the spendable `balance`, `pending` and `expiring`, the points that expire on the next expiry day, oldest first.
  - `tier` is null.
  - `marketing_consent`: whether the active `marketing` consent exists.
  - `history`: the latest 100 ledger rows other than confirm rows.
    - `kind` is `welcome`, `earn`, `redeem`, `adjust`, `expire` or `reversal`.
    - `state` is `pending` (an earn or a reward hold without its confirm), `confirmed` (a reward hold once the synced invoice confirmed it: Đã dùng), or `reversed` (an earn a clawback points at, or a reward hold that the `redemption_released` adjustment gave back: Đã hoàn lại).
    - Each row also has the ledger `reason`, `store_name`, the invoice's `receipt_no` and `matched_path`: `phone`, `member_code`, `receipt_claim`, `voucher`, `welcome` or `manual`, and null for a redeem row and for the `redemption_released` adjustment, which the app words "Hoàn lại quà chưa dùng".
  - `claims`: the latest 50 receipt claims with `state` and `reason` as `receipt_claims` stores them.
  - `claims_today` (every submission of the business day, refused ones included) and `claims_per_day`.
  - `bills_to_confirm`: the staff-recorded bills waiting for the customer's blind total, as [`customer_pending_bills`](#publiccustomer_pending_bills) answers them.
  - `counter_claims` (G-92): the bills the customer claimed with the counter QR that still wait (`awaiting_staff` or `queued`, however old) or were sent in the 7 days before the call, newest first, at most 20: `id`, `store_name`, `bill_no`, `submitted_at`, `state` (`awaiting_staff`, `queued`, `confirmed`, `rejected`, `expired` or `reversed`), `waiting_until` (until when a staff member can answer it, only while `awaiting_staff`) and `decided_at`. Never a total.
  - `deletion_request`: the customer's deletion request as `customer_request_deletion` answers it. It is the open one (`received` or `in_progress`), else the latest whatever its status (a `rejected` one, so the app can offer a new request), else null. The app reads it after a restart.

#### `public.customer_member_code`

```sql
public.customer_member_code(p_store text)
returns jsonb
```

- **Status:** built (phase 18a, #264, with the issuer of #255); called by `apps/zalo-customer`.
- **Who may call:** a joined customer session whose membership is active (`42501` otherwise). A link key the app does not offer, or a programme that is not active, gives `22023`.
- **Notes:**
  - It returns `{"code", "qr_payload", "store_code", "store_name", "issued_at", "refresh_at", "expires_at"}`.
  - `code` is a 6-digit check-in code from `app.loyalty_issue_checkin_code`, bound to the store and valid for the programme's `checkin_code_ttl_seconds` (120 by default). `refresh_at` is 60 seconds after issue, and `qr_payload` is `fnb-member:1:<link key>:<code>`.
  - A new code replaces the member's previous live code at the store; a call within 30 seconds of the last code answers that code again.
  - The code is a random server-side token checked at the till against `pending_checkins`, not a signed token.

#### `public.customer_submit_claim`

```sql
public.customer_submit_claim(p_store text, p_receipt_no text, p_amount numeric, p_business_date date DEFAULT NULL::date)
returns jsonb
```

- **Status:** built (phase 18a, #264); called by `apps/zalo-customer`.
- **Who may call:** a joined customer session.
- **Bad input:** a link key the app does not offer, a receipt number outside 1 to 40 characters or with a space or control character, or an amount not above 0 or above 100,000,000 gives `22023`.
- **Notes:**
  - "Nhận điểm từ hóa đơn" through `app.loyalty_submit_claim`; the business date defaults to the store's today.
  - It returns `{"claim_id", "state", "reason", "claims_left_today"}`, with `state` `pending`, `matched`, `queued`, `rejected` or `expired` as stored.
  - A synced receipt is matched at once. Otherwise the claim waits and a fast-lane run is requested; that is a row in `app.loyalty_fast_lane_runs` only, never a POS call, which only `fnb loyalty fast-lane` with `LOYALTY_FAST_LANE=on` runs.
  - Refusals are answers, not errors, with the ledger's reason. Among them is `daily_cap`: the programme's `receipt_claims_per_phone_per_day` (3) submissions in a business day, refused ones counted.

#### `public.customer_stop_marketing`

```sql
public.customer_stop_marketing()
returns jsonb
```

- **Status:** built (phase 18a, #261); called by `apps/zalo-customer`.
- **Who may call:** a joined customer session.
- **Notes:** "Dừng nhận tin": sets `revoked_at` on the customer's active `marketing` consent at once (none to revoke is not an error) and answers `{"marketing_consent": false, "stopped_at"}`. The loyalty consent stays. No promotional message passes the consent check afterwards. C12's switch turns it off with this function and on with [`customer_start_marketing`](#publiccustomer_start_marketing).

#### `public.customer_request_deletion`

```sql
public.customer_request_deletion()
returns jsonb
```

- **Status:** built (phase 18a, #263); called by `apps/zalo-customer`.
- **Who may call:** a joined customer session.
- **Notes:** records a `data_subject_requests` row: subject `customer`, type `deletion`, contact `mini_app`, deadlines filled by the ledger's trigger. It answers `{"request_id", "status", "requested_at", "first_response_due_at", "completion_due_at"}`, the two deadlines as the trigger filled them (2 working days; 20 days, 30 with a processor). An open (`received` or `in_progress`) deletion request of the customer is answered again instead of a second one. An owner carries the deletion out with [`dsr_delete`](#publicdsr_delete).

Tests: pgTAP `66_customer_join.sql`, `67_customer_wallet.sql`, `93_customer_app_answers.sql`, `115_customer_deletion_state.sql` and `116_store_receipt_numbers.sql`.

### 3.21 Staff loyalty tools (phase 17b)

Migration `staff_loyalty` (#255) adds the functions behind "Ghi nhận khách", the member lookup, loyalty requests and the manager queue, with the names and shapes of `apps/zalo-staff/src/loyalty/contract.ts`.
- They are `security definer` functions without a time argument, executable by `authenticated` only.
- Each checks the caller's store itself: an owner, manager or staff member whose scope holds the store, through `app.has_store_scope`. Everyone else, a customer session included, gets `42501`, and nothing outside the caller's store is answered.
- A staff phone never earns. That is a phone on `loyalty_staff_phones`, or the linked phone of an active `staff_roster` row.
- The adjustment threshold is `tenants.loyalty_adjust_max_stamps` (1 by default) and `loyalty_adjust_max_points` (0 by default).
- The redemption check (`staff_verify_redemption`) is in section 3.22.

#### `public.staff_record_checkin`

```sql
public.staff_record_checkin(p_store_id uuid, p_phone text DEFAULT NULL::text, p_code text DEFAULT NULL::text, p_amount numeric DEFAULT NULL::numeric)
returns jsonb
```

- **Status:** built (phase 17b, #255); the screen is #256.
- **Who may call:** an owner, manager or staff member with the store in scope (`42501` otherwise).
- **Bad input:** both or neither of phone and code, a code that is neither 6 digits nor such a payload, or an amount not above 0 or above 100,000,000 gives `22023`.
- **Notes:**
  - "Ghi nhận khách" (path B) takes either a phone or a code.
    - A phone means the member of the tenant's active programme with that phone; a fresh check-in code is issued for it.
    - A code is the customer's live member code, or its QR payload `fnb-member:1:<link key>:<code>`.
  - It records the check-in through `app.loyalty_record_checkin`, with the caller as recorder and the optional bill amount. A synced invoice matches at once; otherwise a fast-lane run is requested (a row only).
  - A recording answers `{"state", "refusal": null, "checkin_id", "recorded_at", "confirm_by", "member", "stamps_earned", "points_earned"}`:
    - `state` is `pending`, `matched` or `queued`.
    - `confirm_by` is 10 minutes after a recording that waits.
    - `member` is `{"membership_id", "phone_masked", "display_name", "stamps", "stamps_per_card", "points"}`, with the spendable balance.
  - A refusal answers `{"state": "refused", "refusal", "text_key": "checkin.refusal.<refusal>", "checkin_id"}`. The refusals are:
    - `invalid_phone`, `not_member` and `staff_phone`;
    - `code_unknown`, `code_expired`, `code_used` and `wrong_store` (the code or the payload belongs to another store);
    - `no_programme`, `membership_inactive` and `already_recorded` (the member was recorded at the store within the programme's check-in window);
    - for a check-in matched at once but refused by the ledger, the earn refusal, with `daily_cap` as `daily_limit`.

#### `public.staff_member_lookup`

- **Rate limit (#317):** a phone that finds no member counts against the caller (10) and the store (30) within 15 minutes; once either is locked a phone lookup answers `{"found": false, "locked": true, "retry_at"}` for 15 minutes without reading. A lookup by `p_membership_id` is neither counted nor locked. The function is now volatile (POST only through PostgREST).

```sql
public.staff_member_lookup(p_store_id uuid, p_phone text DEFAULT NULL::text, p_membership_id uuid DEFAULT NULL::uuid)
returns jsonb
```

- **Status:** built (phase 17b, #255); the screen is #257.
- **Who may call:** an owner, manager or staff member with the store in scope (`42501` otherwise). Both or neither of phone and membership give `22023`.
- **Notes:**
  - It answers `{"found": true, "store_name", "business_date", "card", "today", "adjust_limit_stamps", "adjust_limit_points"}`.
  - `card` is `{"membership_id", "phone_masked", "display_name", "member_since", "status", "tier_name"}`, with `tier_name` null, plus the balance from `loyalty_balance`: `stamps` (spendable), `stamps_per_card`, `stamps_on_card`, `cards_completed`, `stamps_pending`, `points` and `points_pending`.
  - `today` lists the check-ins, earns, open receipt claims and manual adjustments of the member at this store on its business day. Each is `{"at", "path", "state", "stamps", "points", "receipt_no"}`, with `path` `phone`, `member_code`, `receipt_claim`, `voucher` or `manual` and `state` `pending`, `confirmed`, `queued` or `rejected`.
  - A phone that does not read, a staff phone, no membership in the active programme or a membership of another tenant answer `{"found": false}`. The lookup never says whether a non-member is a customer and never shows the full phone.

#### `public.staff_request`

```sql
public.staff_request(p_store_id uuid, p_kind text, p_membership_id uuid, p_reason text, p_stamps integer DEFAULT 0, p_points integer DEFAULT 0)
returns jsonb
```

- **Status:** built (phase 17b, #255); the screens are #257 and #258.
- **Who may call:** an owner, manager or staff member with the store in scope (`42501` otherwise).
- **Bad input:** another kind, a membership outside the store's tenant, a reason outside 1 to 200 characters, more than 20 stamps or 100,000 points, an adjustment that moves nothing, or a dispute that takes stamps or points gives `22023`.
- **Notes:**
  - `p_kind` is `adjustment` or `dispute`. It returns `{"request_id", "kind", "state", "entry_id", "requested_at"}`.
  - An adjustment within both thresholds is applied at once: state `applied`, a ledger `adjust` row with the reason and the caller as `approved_by`.
    - Added stamps get `stamps` rows with the programme's validity.
    - Removed stamps close the oldest active ones as `clawed_back`.
    - Added points expire after `points_expiry_months`.
  - A larger adjustment and every dispute stay `pending` for an owner or manager of the store.

#### `public.staff_decide_loyalty_request`

```sql
public.staff_decide_loyalty_request(p_request_id uuid, p_decision text, p_reason text DEFAULT NULL::text, p_stamps integer DEFAULT NULL::integer, p_points integer DEFAULT NULL::integer)
returns jsonb
```

- **Status:** built (phase 17b, #255); the manager queue is #258.
- **Who may call:** an owner or manager of the request's store who is not the requester. Anyone else, or an unknown request, gets `42501`.
- **Bad input:** a decision other than `approved` or `refused`, a refusal without a reason, a reason over 500 characters, amounts beyond 20 stamps or 100,000 points, or an approved dispute that takes gives `22023`. A decided request gives `55000`.
- **Notes:** an approval writes the ledger `adjust` row with the request's reason and the caller as `approved_by`, using `p_stamps` and `p_points` when given (the requested amounts otherwise). It returns `{"state", "refusal": null, "request_id", "entry_id", "decided_at"}`.

#### `public.staff_loyalty_queue`

```sql
public.staff_loyalty_queue(p_store_id uuid DEFAULT NULL::uuid)
returns jsonb
```

- **Status:** built (phase 17b, #255); the manager queue is #258.
- **Who may call:** any signed-in member; only an owner or manager with the store in scope gets items, everyone else an empty list.
- **Notes:**
  - It lists, for one store or all, oldest first and at most 200:
    - the pending disputes and adjustments the caller may decide (never the caller's own);
    - the open match items of `loyalty_queue`.
  - Each item is `{"id", "kind", "store_id", "created_at", "phone_masked", "requested_by_name", "reason", "stamps", "points", "match"}`, with `kind` `adjustment`, `dispute` or `match`; the requester's name comes from the roster, else the Zalo display name.
  - `match` is `{"path", "recorded_at", "amount", "receipt_no", "candidates"}`, where `path` is `member_code` or `receipt_claim` and each candidate is `{"invoice_id", "receipt_no", "sold_at", "amount"}`.
  - A match is resolved with `resolve_loyalty_queue_item` (section 3.19), a request with `staff_decide_loyalty_request`.

#### `public.staff_my_loyalty_requests`

```sql
public.staff_my_loyalty_requests()
returns jsonb
```

- **Status:** built (phase 17b, #255); the screen is #257.
- **Who may call:** any signed-in member; it lists the caller's own requests at stores still in scope.
- **Notes:** newest first, at most 200, each `{"id", "kind", "created_at", "phone_masked", "reason", "stamps", "points", "state", "decided_at", "decision_reason", "store_name"}`.

#### `public.set_loyalty_adjust_limits`

```sql
public.set_loyalty_adjust_limits(p_tenant_id uuid, p_max_stamps integer, p_max_points integer)
returns jsonb
```

- **Status:** built (phase 17b, #255); no screen yet.
- **Who may call:** an owner with every store (`42501` otherwise). Limits outside 0 to 20 stamps or 0 to 100,000 points give `22023`.
- **Notes:** sets `tenants.loyalty_adjust_max_stamps` and `loyalty_adjust_max_points` and answers `{"max_stamps", "max_points"}`.

Tests: pgTAP `68_staff_loyalty.sql`.

### 3.22 Rewards and redemptions (phase 18b)

Migrations `coupon_catalogue` (#269), `redemption_flow` (#271) and `redemption_reconciliation` (#273) complete the reward catalogue and add the redemption lifecycle: a member redeems a reward in the customer Mini App, staff verify the code at the till, the cashier applies it at the POS, and the synced invoice confirms it.
- The customer and staff RPCs are `security definer` functions without a time argument, executable by `authenticated` only, like those of 3.20 and 3.21. The customer ones take the session from `app.customer_session()` (`42501` for a visitor, an unjoined customer and every other caller) and name a store by its customer store code (`22023` for a store the app does not offer).
- The rail of the store decides the code. `pos_payment_discount` (the fallback, without CRM) generates an 8-character code without look-alike characters, and staff are told the POS payment discount entry to apply (Chiết khấu thanh toán). `crm_code_pool` hands out the store's oldest available pool code; `crm_callback` generates a code for the voucher callback (#243) to validate.
- A hold is a pending `redeem` row of the ledger: the stamps and points are held at once. A synced invoice confirms it after every sync (`app.reconcile_loyalty`): the code as the invoice's voucher code on the code rails; on the fallback rail, the discount entry name (or the 0-price line of the free item) on an invoice of the store sold within the programme's check-in window around the staff verification. The nightly step releases a hold unused after `hold_hours` (24 by default) with a reversing ledger row that gives everything back, and quarantines its pool code.
- Rewards are described by kind, percentage and item names; the customer functions never return an amount (FR-LOY-17).
- Refusals are answered, not raised, with a reason key. Customer reasons: `membership_inactive`, `store_unavailable`, `programme_inactive`, `coupon_unavailable`, `rail_not_ready`, `already_held`, `member_limit_reached`, `insufficient_stamps`, `insufficient_points`, `no_code_available`. Staff refusals use the staff app's names and come with `text_key` `redeem.refusal.<refusal>`: `unknown`, `wrong_store`, `used`, `expired`, `released`.
- The redemption mismatches (a code verified at the till without an invoice after `grace_hours`, an invoice carrying a reward discount without a redemption, an invoice discount that differs from the reward) are listed in `loyalty_queue` on path `D` for [`resolve_loyalty_queue_item`](#publicresolve_loyalty_queue_item) to dismiss, and open the store-scoped alert rule `redemption_mismatch` with count-only facts.

Tests: pgTAP `70_coupons.sql`, `71_redemptions.sql`, `72_redemption_reconciliation.sql`, `93_customer_app_answers.sql` (the wallet's reading of a released or confirmed hold) and `94_coupon_guard_cascades.sql` (migration `coupon_guard_cascades`: deleting an approving Auth user sets `coupons.approved_by` null, and deleting a tenant or store cascades past an active reward's mapping, while a direct delete of that mapping is still refused).

#### `public.customer_coupons`

```sql
public.customer_coupons(p_store text DEFAULT NULL::text)
returns TABLE(coupon_id uuid, reward_key text, name text, description text, reward_kind coupon_reward_kind, reward_percent numeric, reward_item_names text[], cost_stamps smallint, cost_points integer, store_codes text[], valid_from date, valid_until date, hold_hours smallint, per_member_limit smallint, redeemed integer, live_redemption_id uuid, affordable boolean, stamps_short integer, points_short integer, available boolean, unavailable_reason text)
```

- **Status:** built (phase 18b, #271); the wallet screens are #272.
- **Who may call:** a joined customer session (`42501` otherwise). A store the app does not offer gives `22023`.
- **Notes:** Đổi quà: the active rewards of the member's programme valid today, at one store (`p_store`) or at every store of the app (`null`). `store_codes` is null for a reward of every store. `affordable` compares the costs with the spendable stamps and points (confirmed, not held, not expired), with `stamps_short` and `points_short` missing. `available` is true when the reward can be redeemed now; otherwise `unavailable_reason` says why: `membership_inactive`, `already_held` (`live_redemption_id` is that hold), `member_limit_reached` (`redeemed` holds and confirmed redemptions against `per_member_limit`), `rail_not_ready` (the store's rail cannot carry it), `insufficient_stamps` or `insufficient_points`. Cheapest first.

#### `public.customer_redeem`

- **Rate limit (#317):** every call counts against the customer and the store (10 and 100 within 15 minutes); beyond that the answer is `{"redemption_id": null, "state": null, "refusal": "rate_limited", "retry_at", "stamps", "points", "store_code", "store_name"}` for 15 minutes and nothing is held.

```sql
public.customer_redeem(p_coupon uuid, p_store text)
returns jsonb
```

- **Status:** built (phase 18b, #271); the wallet screens are #272.
- **Who may call:** a joined customer session (`42501` otherwise). A store the app does not offer gives `22023`; a reward that does not exist is refused as `coupon_unavailable` and changes nothing.
- **Notes:** Đổi quà: holds the reward for the member at the store. A hold answers `{"redemption_id", "state": "held", "refusal": null, "code", "qr_payload", "rail", "coupon_id", "store_id", "store_code", "store_name", "held_at", "hold_expires_at", "seconds_left", "stamps_spent", "points_spent", "stamps", "points"}`, `stamps` and `points` being the spendable balance after the hold and `qr_payload` `fnb-redeem:1:<code>` for the staff app to scan. A refusal answers `{"redemption_id": null, "state": null, "refusal", "store_code", "store_name", "stamps", "points"}` with one of the customer reasons above, and changes nothing.

#### `public.customer_vouchers`

```sql
public.customer_vouchers()
returns TABLE(redemption_id uuid, coupon_id uuid, coupon_name text, reward_kind coupon_reward_kind, reward_percent numeric, store_code text, store_name text, code text, qr_payload text, state redemption_state, display_state text, held_at timestamp with time zone, hold_expires_at timestamp with time zone, seconds_left integer, verified boolean, confirmed_at timestamp with time zone, released_at timestamp with time zone, stamps_spent integer, points_spent integer)
```

- **Status:** built (phase 18b, #271); the wallet screens are #272.
- **Who may call:** a joined customer session (`42501` otherwise); the customer's own redemptions only.
- **Notes:** Ví voucher: the held redemptions first, then the others of the last 90 days, newest first, at most 100. `display_state` is `held` (the code and `qr_payload` are given and `seconds_left` counts down), `expired` (the hold ended and the nightly release is pending; no code), `used` (Đã dùng: confirmed by the synced invoice), `returned` (Đã hoàn lại: released with the stamps and points given back) or `cancelled`. `verified` is true once staff checked the code at the till.

#### `public.staff_verify_redemption`

```sql
public.staff_verify_redemption(p_store_id uuid, p_code text)
returns jsonb
```

- **Status:** built (phase 18b, #271); the staff app's Kiểm tra ưu đãi screen (#257) calls it.
- **Who may call:** an owner, manager or staff member whose scope holds `p_store_id`, the store the app has selected; anyone else, a customer session, a viewer and the publisher included, gets `42501`. A code that is not 1 to 64 characters without spaces, or its QR payload `fnb-redeem:1:<code>`, gives `22023`.
- **Notes:** checks a reward code typed or scanned at the till. A held, unexpired redemption of that store is marked verified (the first time) and stays held until the synced invoice confirms it. The answer is `{"state": "verified", "refusal": null, "text_key": "redeem.valid", "first_verification", "redemption_id", "reward_name", "reward_kind", "reward_percent", "rail", "pos_discount_name", "pos_free_item_external_id", "voucher_code", "min_bill_amount", "hold_until", "confirm_by", "verified_at", "phone_masked"}`. On `pos_payment_discount`, `pos_discount_name` is the POS payment discount entry to apply (or the 0-price item's name when the mapping uses a free line) and `confirm_by` the end of the programme's check-in window after the verification, by which the sale should be rung; on the CRM rails, `voucher_code` is the code to type. `min_bill_amount` is null without a minimum. The phone shows its last three digits only.
- **Refusals** are answered, never raised: `{"state": "refused", "refusal", "reason", "text_key", "used_at", "used_store_name", "expired_at"}`.
  - `unknown`: no such code in the tenant.
  - `wrong_store`: the code belongs to another store; nothing more is said.
  - `used`: confirmed by an invoice (`used_at` the confirmation), or already verified by someone else, or by the same person longer ago than the check-in window (15 minutes by default; `reason` `already_verified`, `used_at` the verification), so a code is not applied twice on the fallback rail.
  - `expired`: the hold ended (`expired_at`).
  - `released`: the hold was given back, or cancelled.
  - `locked` (#317): the caller sent 5 unknown codes, or the store 20, within 15 minutes; for 15 minutes the code is not looked up and the answer adds `retry_at`. Only `unknown` counts (`app.code_attempt_policies`); a lock raises the alert `code_guessing_lockout` to owners and managers.

#### `public.coupon_discount_days`

```sql
public.coupon_discount_days(p_coupon_id uuid, p_calendar_year integer)
returns TABLE(item_external_id text, item_name text, price_discount_days integer, line_price_discount_days integer, bill_discount_days integer, gift_days integer, voucher_days integer, limit_days integer, over_limit boolean)
```

- **Status:** built (phase 18b, #269); the editor is #270.
- **Who may call:** anyone signed in; `security invoker`, so a reward the caller does not read gives `22023`, as does a year before 2023 or after next year (migration `coupon_discount_days_year`), and the counts follow the caller's revenue access as `item_discount_days` does.
- **Notes:** information only (FR-CMP-12): the discount days of the calendar year of the items the reward discounts (its reward items, or every item but the excluded ones), from [`item_discount_days`](#publicitem_discount_days) over the reward's stores (every active store, at most 50, for a reward of every store). `limit_days` is the dated discount-days limit in force at the year's end or today, whichever is earlier (120 to 25 June 2026, then null while Decree 239/2026 is reported to repeal it); `over_limit` is never true without a limit and never blocks a save.

#### `public.redemption_summary`

```sql
public.redemption_summary(store_ids uuid[], from_date date, to_date date)
returns TABLE(store_id uuid, coupon_id uuid, reward_key text, coupon_name text, reward_kind coupon_reward_kind, redemptions bigint, held bigint, confirmed bigint, released bigint, stamps_redeemed bigint, points_redeemed bigint, reward_cost_amount numeric, member_invoices bigint, confirmed_share numeric)
```

- **Status:** built (phase 18b, #273); the web card is #274.
- **Who may call:** anyone signed in; a report function (`security invoker`), so owners, managers and viewers get the stores in their scope and staff and the publisher no row.
- **Notes:** for Khuyến mãi & giảm giá: per store and reward, the redemptions held on the business days of the range (the store's business date of the hold) with how many are still `held`, `confirmed` and `released`, the stamps and points the confirmed ones spent, `reward_cost_amount` (the payment discount of the confirming invoice on the fallback rail, its voucher amount on the code rails), the store's `member_invoices` of the range (invoices that earned and were not clawed back) and `confirmed_share` of them (null without member invoices). 0 to 50 stores, at most 92 days and 900 rows, else `22023`.

### 3.23 Customer phones and the Khách hàng section (#253, NFR-PRV)

Migrations `customer_phone_privacy`, `loyalty_member_reads` and `loyalty_shift_anomalies` keep a customer's full phone in the database. No API role may select `customers.phone` any more (a column grant: `authenticated` selects every other column of `customers`, the policies are unchanged), so a PostgREST read of that column or an embed `customers(phone)` answers `42501` for everyone, owners included. The web section Khách hàng reads members, balances and shift counts through the functions below instead of raw rows; the phone is masked in the database as the staff and customer apps show it (`•••• ••• 234`, four and three dots and the last three digits), and only an owner's phone lookup answers with the full phone. The service role keeps the whole table. Tests: pgTAP `80_customer_phone_privacy.sql` and `81_loyalty_shift_anomalies.sql`, and the live Playwright spec `loyalty-pages.spec.ts`, which also checks that no Data API answer to a viewer holds a full phone.

**The balance of a store-limited caller.** `loyalty_members_page` and `loyalty_member_lookup` compute the balance as [`loyalty_balance`](#publicloyalty_balance) does (spendable stamps and points; pending ones are earns waiting for their confirm row), over the ledger rows at the stores in the caller's loyalty scope and the rows without a store (welcome stamps given off-store, adjustments made off-store). An owner, or a manager or viewer of every store, gets the member's whole balance. A manager or viewer limited to some stores gets what the member earned, redeemed, was adjusted, clawed back and lost to expiry at those stores, plus the store-less rows: it may be less than the whole balance, as the page's note says. `last_visit` is the latest business date of an earn among the same rows.

#### `public.loyalty_members_page`

```sql
public.loyalty_members_page(p_store_ids uuid[] DEFAULT NULL::uuid[], p_after text DEFAULT NULL::text, p_limit integer DEFAULT 100, p_search text DEFAULT NULL::text)
returns TABLE(membership_id uuid, tenant_id uuid, programme_id uuid, phone_masked text, joined_at timestamp with time zone, status membership_status, channel text, stamps integer, points integer, pending_stamps integer, pending_points integer, last_visit date, page_key text)
```

- **Status:** built (#253); the web's Khách hàng → Thành viên list and the member page call it.
- **Who may call:** owners, managers and viewers (`security definer` with an explicit check through `app.current_user_loyalty_tenant_ids()` and `app.current_user_loyalty_store_ids()`); staff, the publisher, a customer session and a login of no tenant get `42501`.
- **Notes:** the memberships of the tenants of `p_store_ids` (the web passes the tenant's stores in scope; `null` means every store in the caller's loyalty scope, so every tenant where it reads loyalty), newest first by `joined_at` then membership id. Stores outside the caller's scope are ignored, so a store of another tenant gives no row. Membership is tenant-wide: a store-limited manager lists every member of the tenant, and its balances are scoped as above. Keyset paging: pass the `page_key` of the last row as `p_after` for the next page; `p_limit` is 1 to 1,000 (the web asks for 101 to know whether a next page exists). `p_search` narrows to one membership id, or to the members whose phone ends in 1 to 3 digits, the digits the masked phone already shows. A limit outside 1 to 1,000, a `p_after` that is not a `page_key`, or any other search text gives `22023`. No column holds a full phone.

#### `public.loyalty_member_lookup`

- **Rate limit (#317):** a readable phone that finds no member counts against the caller (10) and the tenant (30) within 15 minutes; once either is locked the call is refused with `PT429` (HTTP 429) for 15 minutes before anything is read.

```sql
public.loyalty_member_lookup(p_phone text)
returns TABLE(membership_id uuid, tenant_id uuid, programme_id uuid, phone_full text, phone_masked text, joined_at timestamp with time zone, status membership_status, channel text, stamps integer, points integer, pending_stamps integer, pending_points integer, last_visit date)
```

- **Status:** built (#253); the lookup of Khách hàng → Thành viên calls it.
- **Who may call:** owners, managers and viewers; everyone else gets `42501`. Through PostgREST only by POST, so the phone travels in the request body: a GET, which would put the phone in the URL, is refused with `PT405` (HTTP 405) before anything is read.
- **Notes:** the memberships, in every tenant where the caller reads loyalty, of the customer whose phone reads as `p_phone` in E.164 form whatever form the till stored (spaces, dots, a leading 0 or 84 are accepted), newest first, at most 100; nothing for a text that is not a phone or a phone no member has. `phone_full` is the E.164 phone for an owner of the membership's tenant and null for everyone else, so an owner who is a viewer elsewhere gets the other tenant's row masked; `phone_masked` is always given. The web keeps the rows of the selected tenant and never puts the phone in the address, the title or the console. The balance is scoped as above.

#### `public.loyalty_shift_anomalies`

```sql
public.loyalty_shift_anomalies(p_store_ids uuid[], p_from date, p_to date)
returns TABLE(store_id uuid, business_date date, shift_number integer, earns integer, refusals jsonb, refusals_total integer, adjustments integer, checkins_without_invoice integer)
```

- **Status:** built (#253); Khách hàng → Bất thường theo ca calls it.
- **Who may call:** anyone signed in; a report function (`security invoker`), so owners, managers and viewers get the stores in their loyalty scope and staff and the publisher no row.
- **Notes:** per store, business date and shift: `shift_number` is the n of Ca {n}, the shift's place by opening time (then external id) among the store's shifts of that business date, as `app.shift_number` numbers it, null for events outside every shift. `earns` counts the earn rows, `refusals` the refusals by reason (`{"daily_cap": 1}`, only the reasons that occurred) with `refusals_total`, `adjustments` the manual adjustments (adjust rows whose reason is not `welcome`) and `checkins_without_invoice` the check-ins recorded without a matched invoice and not queued. An earn or a refusal belongs to the shift its invoice names, else to the shift open when the invoice was sold; an adjustment or a check-in to the shift open at that moment; a row takes the business date of its shift, else its own. Only shifts with an event come back. Never a cashier name, the POS shift label or its external id. 0 to 50 stores and at most 92 days, else `22023`; the web asks in groups of 50 stores.

#### `public.phone_masked`

```sql
public.phone_masked(p_membership memberships)
returns text
```

- **Status:** built (#253); the reconciliation queue embeds it as `membership:memberships(phone_masked)`.
- **Who may call:** anyone signed in; `security definer`, it answers only for a membership the caller reads (owners, managers and viewers of its tenant, a customer session its own) and null otherwise.
- **Notes:** a computed column of `memberships` for PostgREST (`select=id,phone_masked`): the member's phone masked as above, null without a phone. It looks the membership up again by id, so a row passed through `/rpc/phone_masked` reveals nothing the caller could not read.

### 3.24 Data-subject requests (phase 17a)

Migration `data_subject_deletion` (#252) carries out a customer's deletion request; migrations `data_subject_tooling` and `data_subject_deletion_preview` add the look-up, export, correction, deletion preview and the due-soon queue, which the pages of Khách hàng → Tra cứu dữ liệu and Yêu cầu về dữ liệu (#254) call. Their callers are owners and managers with every store; no customer session reaches them. Rules and the log are in [schema.md](schema.md#data-subject-deletion).

#### `public.dsr_delete`

```sql
public.dsr_delete(p_request_id uuid)
returns jsonb
```

- **Status:** built (phase 17a, #252); no caller yet (the owner runs it in the SQL editor, operations 4.15; the web page is #254).
- **Who may call:** an owner with an unlimited scope of the request's tenant; everyone else, managers included, gets `42501`. `anon` and `service_role` may not execute it.
- **Notes:** takes a `deletion` request of subject `customer` that names the customer, as [`customer_request_deletion`](#publiccustomer_request_deletion) records it (`22023` for any other type, a staff subject, a request without a subject and a rejected request). In one transaction it removes the customer's memberships with their ledger rows, stamps, claims, check-ins, redemptions (a held pool code is quarantined), queue items, refusals and loyalty requests, the consent records, the Mini App logins with their Auth users and the `customers` row, and redacts the customer's message rows; it blanks the POS phone and name on the customer's invoices and scrubs the raw POS payloads in `sale_payloads` (the customer and e-invoice buyer fields of those sales, and the phone wherever the tenant's payloads write it, counted as `sale_records_scrubbed`); it is the only way past the append-only rules of `loyalty_ledger` and `consent_records`. It completes the request and answers `{"request_id", "action": "deletion", "status": "completed", "already_done", "acted_at", "counts", "first_response_due_at", "completion_due_at", "responded_on_time", "completed_on_time"}`, where `counts` gives the rows per table; the same object is logged in `data_subject_request_actions`. A second call answers the logged action with `already_done` true and deletes nothing. Invoices keep the customer fields the POS sent until the POS is corrected and the days are synced again.

Tests: pgTAP `91_data_subject_deletion.sql`, `151_erasure_foreign_keys_and_rejoin.sql`, `247_erasure_scrubs_sale_payloads.sql`.

#### `public.dsr_lookup`

```sql
public.dsr_lookup(p_phone text)
returns TABLE(customer_id uuid, tenant_id uuid, name text, phone_masked text, first_seen_at timestamp with time zone, memberships integer, ledger_entries integer, stamp_total integer, point_total integer, consents jsonb, messages integer, open_requests integer)
```

- **Status:** built (#252); the lookup of Khách hàng → Tra cứu dữ liệu calls it.
- **Who may call:** owners and managers with every store; a store-limited manager, staff, viewers, the publisher and every customer session get `42501`. Through PostgREST only by POST, so the phone travels in the request body: a GET is refused with `PT405`. `anon` and `service_role` may not execute it.
- **Notes:** the customers of the caller's tenants whose phone reads as `p_phone` in any written form, newest first, at most 20, nothing for a text that is not a phone. Each row is a summary: the masked phone (never the full one, even for an owner), the memberships, the ledger entry count and the stamp and point totals, the consent rows per purpose (`id`, `purpose`, `channel`, `policy_version`, `granted_at`, `revoked_at`, `active`), the message count and the open requests. `customer_id` is what a request is attached to.

Tests: pgTAP `161_data_subject_tooling.sql`, `120_security_function_matrix.sql`; Playwright `e2e/live/privacy-requests.spec.ts`.

#### `public.dsr_export`

```sql
public.dsr_export(p_request_id uuid)
returns jsonb
```

- **Status:** built (#252); the export action of Yêu cầu về dữ liệu calls it and hands the JSON over as a private download.
- **Who may call:** owners and managers with every store of the request's tenant; everyone else, and an unknown or foreign request id, gets `42501` (so ids cannot be probed). `22023` for a request about staff, naming no customer, rejected, or whose customer is gone.
- **Notes:** every row of the request's customer and of nothing else: `request`, `customer`, `invoices` (the customer fields only), `memberships`, `loyalty_ledger`, `stamps`, `receipt_claims`, `redemptions`, `consent_records`, `messages` (the log row, not the text), `inbox` (the items of the customer's Zalo logins, C12), `offer_vouchers` (the vouchers of those logins, C13), `favourites` and `feedback` (the starred items and the feedback with the store's answer of those logins, C08, section 3.34) and `counts` equal to the array lengths. The full phone is in the file for an owner and masked for a manager, in the customer and the invoices. A received request moves to `in_progress`, which stamps the first response. Every answer records one `export` action in `data_subject_request_actions` with the caller, the moment, the `counts` and both deadlines (ADR-054); a refused caller or request records nothing. The file is made in the browser and stored nowhere else.

Tests: pgTAP `161_data_subject_tooling.sql`, `250_dsr_export_recorded.sql`; vitest `privacy/export-shape.test.ts`; Playwright `e2e/live/privacy-requests.spec.ts`.

#### `public.dsr_correct`

```sql
public.dsr_correct(p_request_id uuid, p_field text, p_value text)
returns jsonb
```

- **Status:** built (#252).
- **Who may call:** owners and managers with every store of the request's tenant; `42501` for everyone else.
- **Notes:** corrects the customer's `name` in our copy on a `correction` request and answers `{request_id, field, changed, status}` without the value. `22023` for another request type, a completed or rejected request, any field but `name` (the phone and the sales data are corrected in the POS first and the days synced again), and a name that is empty, over 120 characters or holds control characters. A received request moves to `in_progress`.

Tests: pgTAP `161_data_subject_tooling.sql`.

#### `public.dsr_deletion_preview`

```sql
public.dsr_deletion_preview(p_request_id uuid)
returns jsonb
```

- **Status:** built (#252); the confirmation of the delete action lists these counts.
- **Who may call:** owners and managers with every store of the request's tenant (a manager sees the counts but cannot delete); `42501` for everyone else; `22023` as for `dsr_export`.
- **Notes:** the counts `dsr_delete` would remove or redact (`memberships`, `loyalty_ledger`, `stamps`, `redemptions`, `receipt_claims`, `consent_records`, `outbound_messages`, `invoices_unlinked`). It changes nothing, not even the request's status.

Tests: pgTAP `162_data_subject_deletion_preview.sql`.

#### `public.dsr_due_soon`

```sql
public.dsr_due_soon(p_days integer DEFAULT 3)
returns TABLE(request_id uuid, tenant_id uuid, request_type dsr_type, status dsr_status, received_at timestamp with time zone, first_response_due_at timestamp with time zone, completion_due_at timestamp with time zone, responded_at timestamp with time zone, first_response_state text, completion_state text)
```

- **Status:** built (#252); the banner of Yêu cầu về dữ liệu calls it.
- **Who may call:** owners and managers with every store; `42501` for everyone else; `22023` for `p_days` outside 0 to 30 or null.
- **Notes:** the open (`received` or `in_progress`) requests of the caller's tenants whose first response (until `responded_at` is set) or completion deadline is overdue or within `p_days` days, soonest first. Each deadline has a state: `done` (a first response already given), `overdue`, `due_soon` or `on_track`. No contact and no subject in the rows. The alert rule `dsr_due_soon` (owners and managers, `days` 1 to 10, default 3, one tenant-level episode with the overdue and due-soon counts, cool-down 24 hours) is evaluated by `app.evaluate_dsr_due_soon(tenant, at)`, which the runner does not call yet (docs/test-gaps.md).

Tests: pgTAP `161_data_subject_tooling.sql`; vitest `privacy/request-deadline.test.ts`.

### 3.25 Customer metrics (phase 17a)

Migration `customer_metrics` (#251). The three functions are reports (`security invoker`) that return aggregates only: no phone, name or customer id. They are for owners, managers and viewers (`42501` for staff, the publisher and customer sessions), take 1 to 50 stores (`22023` otherwise) and read the stores in the caller's loyalty scope. Metric definitions are in [metrics.md](metrics.md#customers-and-loyalty).

#### `public.customer_metrics`

```sql
public.customer_metrics(p_store_ids uuid[], p_from date, p_to date)
returns TABLE(invoices integer, identified_invoices integer, customer_capture_rate numeric, customers integer, repeat_customers integer, repeat_rate numeric, active_customers_30d integer, visit_frequency_30d numeric, active_customers_90d integer, visit_frequency_90d numeric, outstanding_points integer, loyalty_liability numeric, breakage_rate numeric, member_revenue numeric, rewards_redeemed_value numeric, reward_cost_rate numeric, member_customers integer, comparison_customers integer, member_visit_frequency numeric, comparison_visit_frequency numeric, member_frequency_uplift numeric, uplift_comparison text)
```

- **Status:** built (#251); the cards of Khách hàng → Thành viên call it for the last 30 days.
- **Notes:** one row over 1 to 366 business dates (`22023` otherwise). `customer_capture_rate` (non-voided invoices with a phone or a customer id over all non-voided invoices) comes with every customer figure. A visit is a customer-day, so two invoices on one day are one visit. `repeat_rate` is the customers with at least two visit days over the customers with one; `visit_frequency_30d` and `_90d` are visit days per active customer over the 30 and 90 days ending on `p_to`. `loyalty_liability` is the spendable outstanding points (pending earns without their confirm row left out) times the programme's point value times one minus its expected breakage; `breakage_rate` the expired points over the points of cohorts already past their expiry; `reward_cost_rate` the confirmed redeem value of the range over the net revenue of member invoices. These three read the ledger rows of the requested stores and the rows without a store. `member_frequency_uplift` is the visit frequency of members (joined before the range) over that of identified non-members of the same stores, minus one, with `member_customers`, `comparison_customers` and the comparison group named in `uplift_comparison` (`identified_non_members`: not matched on tenure and not a hold-out); null below 10 customers in a group. A figure whose input is not measured is null, never 0. `customer_ltv` needs costs and is not computed here.

Tests: pgTAP `163_customer_metrics.sql` (hand calculations), `120_security_function_matrix.sql`; Playwright `e2e/live/customer-metrics.spec.ts`.

#### `public.cohort_retention`

```sql
public.cohort_retention(p_store_ids uuid[], p_first_month date, p_months integer, p_as_of date)
returns TABLE(cohort_month date, month_offset integer, cohort_size integer, retained integer, retention numeric)
```

- **Status:** built (#251).
- **Notes:** 1 to 12 cohort months from the month of `p_first_month` (`22023` otherwise). A cohort is the identified customers first seen in that month who have a non-voided invoice at the requested stores. Per cohort and month offset 0 to 12, never past the month of `p_as_of`: the cohort size, the customers who bought in cohort month plus offset and their share, null for an empty cohort.

Tests: pgTAP `163_customer_metrics.sql`.

#### `public.rfm_quintiles`

```sql
public.rfm_quintiles(p_store_ids uuid[], p_as_of date)
returns TABLE(segment text, customers integer, share numeric)
```

- **Status:** built (#251).
- **Notes:** the identified customers of the 365 days ending on `p_as_of`, scored by quintile on recency (reversed), frequency (visit days) and ranked with the customer id as tie-break, grouped into `champions` (R and F at least 4), `loyal` (at least 3), `new` (R at least 4, F 1), `promising` (R at least 3), `at_risk` (F at least 3), `hibernating` (F 2) and `lost`; the number of customers and their share per segment, none for an empty segment.

Tests: pgTAP `163_customer_metrics.sql`.

### 3.26 Staff-confirmed loyalty without the POS (staff mode)

Migrations `loyalty_staff_confirmation`, `bill_captures` and `bill_anomalies` give each store a loyalty confirmation source: `pos_sync` (the default: the synced invoice confirms) or staff mode, where the bill is read from paper without the POS, as `deep-dives/bill-verification-plan.md` plans. The functions below are `security definer` RPCs executable by `authenticated` only (`bill_anomaly_report` is a report). Each is a thin wrapper that runs its `app.*` core at `now()`; the core checks the caller's session kind and store scope itself.
- Refusals are answered, not raised, with a reason key; `42501` is the refusal of a caller outside the store or the role, and `22023` the one of malformed input.
- A customer function never shows the total a staff member typed, and a staff function never shows the customer's total (blind readings: agreeing readings give evidence level 2). Phones are masked.
- Every call is audited in `loyalty_audit`; an unusual pattern of a staff member raises `loyalty_staff_anomaly` (counts only).
- The deadline job `app.bill_expire_pending` runs every 10 minutes (service role only).

#### `public.set_loyalty_store_settings`

```sql
public.set_loyalty_store_settings(p_store_id uuid, p_settings jsonb)
returns jsonb
```

- **Status:** built (staff mode, migration `loyalty_staff_confirmation`).
- **Who may call:** an owner of the store: of the whole tenant or of that store (`42501` for everyone else).
- **Notes:** changes the store's `loyalty_store_settings` with a JSON object holding only the keys to change: the confirmation source, the bill evidence and approval knobs, the caps, `self_claim`, the counter QR life, auto-approval, the audit share and `shadow_reconcile`. An unknown key, a null value or an out-of-range value is `22023`. A change is audited with the names of the changed keys. Returns the row without the tenant and the author.

#### `public.staff_submit_bill`

```sql
public.staff_submit_bill(p_store_id uuid, p_code text, p_bill_no text, p_total numeric)
returns jsonb
```

- **Status:** built (staff mode, plan phase 1 of `deep-dives/bill-verification-plan.md`).
- **Who may call:** an owner, manager or staff member whose scope holds the store (`42501` outside it, for a customer session, a viewer and the publisher).
- **Notes:** scans the member's dynamic QR (six digits or `fnb-member:1:<store code>:<code>`) and types the bill number and total. After `app.bill_precheck` the bill is recorded (evidence level 0, the staff reading) and its earn (path E) is written pending; the evidence ladder then decides: `confirmed` at once when `bill_evidence_required_level` is 0, `queued` above `bill_manager_approval_above`, otherwise `awaiting_customer` until the customer's blind total or `bill_unconfirmed_hours`. The answer carries the state, the bill id, the level, the stamps and points, the deadlines and the masked member summary, or `state` `refused` with a `refusal`: `not_staff_mode`, `locked` (code-guessing limit), `wrong_store`, `code_unknown`, `code_expired`, `code_used` or a precheck refusal (dedupe, conflict alert, caps). The member code is single use. A malformed code, number or total is `22023`. Audited.

#### `public.staff_recent_bills`

```sql
public.staff_recent_bills(p_store_id uuid)
returns jsonb
```

- **Status:** built (staff mode).
- **Who may call:** an owner, manager or staff member whose scope holds the store (`42501` outside it, for a customer session, a viewer and the publisher).
- **Notes:** the bills of the last 24 hours at the store, newest first, at most 100: every bill for an owner or manager, only their own for a staff member. The phone is masked; each bill carries its state, its evidence level and whether the caller may still reverse it. The answer also says the store's mode and whether self claims are on.

#### `public.staff_bill_queue`

```sql
public.staff_bill_queue(p_store_id uuid)
returns jsonb
```

- **Status:** built (staff mode).
- **Who may call:** an owner or manager whose scope holds the store (`42501` otherwise).
- **Notes:** the manager queue: the queued bills (`over_approval`, `disagreement`) with both readings and who recorded them, and the open random audits.

#### `public.staff_decide_bill`

```sql
public.staff_decide_bill(p_bill_id uuid, p_decision text, p_reason text)
returns jsonb
```

- **Status:** built (staff mode).
- **Who may call:** an owner or manager whose scope holds the store of the bill (`42501` for staff, a viewer, the publisher, a customer session and any other store).
- **Notes:** approves (the bill is confirmed and its earn credited) or rejects (the earn is clawed back, or a bill without one is rejected) a queued bill, with a reason. A manager may not approve a bill they recorded (`own_bill`); an owner may. Refusal `not_queued`. Another decision or no reason is `22023`. Audited.

#### `public.staff_reverse_bill`

```sql
public.staff_reverse_bill(p_bill_id uuid, p_reason text)
returns jsonb
```

- **Status:** built (staff mode).
- **Who may call:** an owner or manager whose scope holds the store of the bill (`42501` for staff, a viewer, the publisher, a customer session and any other store).
- **Notes:** reverses a confirmed or waiting bill within `reverse_window_minutes` of its confirmation (or recording), with a reason: a clawback row, its active stamps clawed back, an alert. Refusals `not_reversible` and `window_passed` (later corrections use an adjustment). No reason is `22023`.

#### `public.staff_close_bill_audit`

```sql
public.staff_close_bill_audit(p_audit_id uuid, p_result text, p_note text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (staff mode).
- **Who may call:** an owner or manager whose scope holds the store of the audit (`42501` for anyone else).
- **Notes:** closes a random bill audit as `passed` or `failed`, with an optional note. A failed audit reverses the bill (`audit_failed`, no time window), raises an alert and counts against the staff member who recorded it. A manager may not pass an audit of their own bill (`own_bill`). Refusal `closed`.

#### `public.staff_counter_code`

```sql
public.staff_counter_code(p_store_id uuid)
returns jsonb
```

- **Status:** built (staff mode, self claims).
- **Who may call:** an owner, manager or staff member whose scope holds the store (`42501` outside it, for a customer session, a viewer and the publisher).
- **Notes:** the live counter QR of a store in staff mode with self claims (`fnb-counter:1:<store code>:<12-character token>`), reused while more than half of `counter_code_ttl_seconds` is left, otherwise a new one. Refusals `not_available` outside that mode and `no_store_code` without a customer store code.

#### `public.staff_counter_claims`

```sql
public.staff_counter_claims(p_store_id uuid)
returns jsonb
```

- **Status:** built (staff mode, self claims).
- **Who may call:** an owner, manager or staff member whose scope holds the store (`42501` outside it, for a customer session, a viewer and the publisher).
- **Notes:** the counter claims of the store waiting for a staff member, oldest first: masked phone, display name and bill number, never the customer's total (the staff member types the total from the bill, blind).

#### `public.staff_answer_counter_claim`

```sql
public.staff_answer_counter_claim(p_bill_id uuid, p_total numeric, p_reject_reason text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (staff mode, self claims).
- **Who may call:** an owner, manager or staff member whose scope holds the store (`42501` outside it, for a customer session, a viewer and the publisher).
- **Notes:** answers a waiting counter claim with exactly one of the total read from the bill (blind) or a rejection reason (`22023` for anything else). Agreeing totals give level 2 and confirm the bill (an earn of path E credited to that staff member) unless it needs a manager; disagreeing ones queue it. The staff member's amount cap applies. Refusals `already_answered`, `expired` and the precheck refusals. Audited.

#### `public.customer_submit_counter_claim`

```sql
public.customer_submit_counter_claim(p_qr text, p_bill_no text, p_total numeric)
returns jsonb
```

- **Status:** built (staff mode, self claims).
- **Who may call:** a joined customer session (`42501` otherwise).
- **Notes:** claims a bill with the counter QR of a store in staff mode with self claims, the bill number and the total the customer paid. Refusals `locked`, `code_unknown`, `wrong_store` (a QR of a store outside the customer's app), `not_available`, `code_expired` (issued later than now, or more than 120 seconds past its expiry: no remote claims), `code_used` (one claim per member and QR), `daily_limit` (`receipt_claims_per_phone_per_day`) or a refusal of `app.bill_precheck`. Otherwise the bill waits 6 hours for a staff member's blind total (`awaiting_staff`), or is confirmed at once at level 0 when the total is within `auto_approve_max_amount` and the store's `auto_approve_per_day` is not used up. Every answer carries `replayed`: the same bill number (read by its key) sent again with the same QR, as after a lost answer, returns the first outcome again (`bill_id`, `expires_at` or `stamps_earned` and `points_earned`) with `replayed` true, even after the QR has expired, and records nothing (G-92); another bill number with that QR is still `code_used`. A malformed QR, number or total is `22023`. Audited.

#### `public.customer_pending_bills`

```sql
public.customer_pending_bills()
returns jsonb
```

- **Status:** built (staff mode, plan phase 2).
- **Who may call:** a joined customer session (`42501` otherwise).
- **Notes:** the bills of the customer's membership waiting for their blind total: store name, bill number, when it was recorded and the deadline. It never returns the total the staff member typed.

#### `public.customer_confirm_bill`

```sql
public.customer_confirm_bill(p_bill_id uuid, p_total numeric)
returns jsonb
```

- **Status:** built (staff mode, plan phase 2).
- **Who may call:** a joined customer session (`42501` otherwise).
- **Notes:** the customer types the total they paid for one of their waiting bills, without seeing the staff total; one answer per bill. A total within `bill_amount_tolerance` gives level 2 (confirmed at once unless the bill needs a manager); a different one queues the bill (`disagreement`). The answer is `{"state", "refusal", "evidence_level", "replayed"}`: the same customer answering the bill again (a lost answer, or a second screen) gets the first outcome back with `replayed` true, whatever total they type the second time, and nothing is written (G-92). Refusals `unknown_bill` (not a bill of this member: no existence oracle), `already_answered` (the bill was disputed, is no longer waiting, or was answered before the outcome was kept) and `too_late`. A total out of range is `22023`. Audited.

#### `public.customer_dispute_bill`

```sql
public.customer_dispute_bill(p_bill_id uuid)
returns jsonb
```

- **Status:** built (staff mode).
- **Who may call:** a joined customer session (`42501` otherwise).
- **Notes:** "Không đúng" on a bill waiting for the customer: the bill is reversed (`disputed`), the earn clawed back, and `loyalty_staff_anomaly` raised for the staff member who recorded it. The same dispute sent again answers `reversed` with `replayed` true (G-92). Refusals `unknown_bill` and `already_answered` (the bill was answered with a total, or is no longer waiting).

#### `public.staff_confirm_redemption`

```sql
public.staff_confirm_redemption(p_redemption_id uuid)
returns jsonb
```

- **Status:** built (staff mode).
- **Who may call:** an owner, manager or staff member whose scope holds the store (`42501` outside it, for a customer session, a viewer and the publisher).
- **Notes:** after [`staff_verify_redemption`](#publicstaff_verify_redemption), confirms the held reward at once (held to confirmed, `confirmed_by`, a confirm row with reason `staff_confirmed` and no invoice, a pool code marked used); the cashier then applies the named manual discount on any POS. Refusals `not_staff_mode`, `used`, `released`, `expired`, `not_verified`, `same_staff` (the confirming staff member recorded a bill for this member today: earn by one, redeem by another) and `staff_daily_cap` (`staff_redemptions_per_day`, which raises `loyalty_staff_anomaly`). Audited.

#### `public.staff_void_redemption`

```sql
public.staff_void_redemption(p_redemption_id uuid, p_reason text)
returns jsonb
```

- **Status:** built (staff mode).
- **Who may call:** an owner or manager of the store of the redemption (`42501` for everyone else).
- **Notes:** voids a staff-confirmed reward within `reverse_window_minutes`, with a reason (confirmed to cancelled): an `adjust` row with reason `redemption_released` gives the stamps and points back, the stamps it closed are active again, and a pool code is quarantined. Refusals `already_voided`, `not_staff_confirmed` and `window_passed`. No reason is `22023`. Audited.

#### `public.bill_anomaly_report`

```sql
public.bill_anomaly_report(p_store_ids uuid[], p_from date, p_to date)
returns TABLE(store_id uuid, business_date date, staff_user_id uuid, staff_name text, bills integer, bills_total numeric, level0 integer, level2 integer, confirmed integer, queued integer, disagreements integer, disputes integer, timed_out integer, reversals integer, audits_failed integer, redemptions_confirmed integer, top_member_share numeric, amount_outliers integer, max_bills_in_hour integer, peer_median_bills numeric, flags text[])
```

- **Status:** built (staff mode, plan phase 3).
- **Who may call:** an owner or manager; a report function that lists only the stores the caller owns or manages, other stores silently left out.
- **Notes:** per store, business day and staff member (null: auto-approved counter claims), at most 92 days: the bills recorded and their total, by evidence level and state (`level0`, `level2`, `confirmed`, `queued`), `disagreements`, `disputes`, `timed_out`, `reversals`, `audits_failed`, `redemptions_confirmed`, `top_member_share` (the share of the staff member's bills that went to one member), `amount_outliers` (above the store's median plus 5 MAD over the range, MAD at least 1,000), `max_bills_in_hour` against `peer_median_bills` that day, and `flags`: `peer_outlier`, `disagreements`, `disputes`, `timeouts`, `one_member`, `amount_outliers`, `audit_failed`, `burst`. Staff names only, never a phone.

Tests: pgTAP `120_security_function_matrix.sql`, `121_security_table_matrix.sql` and `222_bill_state_transitions.sql`.

### 3.27 The native till (ADR-060 to ADR-065)

A store whose till mode is `native` sells from a menu its brand owns and takes orders in this platform ([deep-dives/native-till.md](deep-dives/native-till.md)). The functions below are `security definer` RPCs for `authenticated` only, thin wrappers over an `app.*` core run at `now()` that checks the caller itself. `customer_*` functions need a customer session (visitor or member) of the store's brand: a store of another brand or a malformed code is `22023`, as for the other customer functions. `counter_*` functions are for owners, managers and staff whose scope holds the store (`42501` otherwise, the same for a store that does not exist), the server side of the counter web app (ADR-064). Prices in answers are whole đồng as integers.

Owners and managers whose scope holds every store of a brand write the menu tables directly under RLS (section 4); the price log is written by triggers.

#### `public.customer_menu`

```sql
public.customer_menu(p_store_code text, p_order_type text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (step 1, migration `native_catalogue`).
- **Who may call:** a customer session of the store's brand.
- **Notes:** `{store: {code, name, address, opening_hours}, order_type, ordering, menu_version, currency, categories: [{id, name, items: [{id, name, description, photo_path, labels, order_types, counts_for_stamps, sizes: [{id, label, price, is_default}], option_group_ids}]}], option_groups: [{id, name, min_select, max_select, options: [{id, name, price_delta, is_default}]}], unavailable_items: [item id]}`. Only items on sale in a visible category, not restricted, with an active size, offered at the store, not sold out and offered for `p_order_type` (`table` or `takeaway`; null for both) are listed; `unavailable_items` names the items on sale that are not, so a basket can warn. `ordering` is the store's ordering state: `{accepting, reason, till_mode, order_types, payment_methods, opens_at, closes_at, last_order_at, paused_until, closure_reason, closure_ends_on}` with `reason` one of `ordering_off`, `hours_unknown`, `closed_today`, `paused`, `closed_now`, `last_orders_passed`, `no_staff_online`, `busy`. An `ipos` store answers no item.

#### `public.customer_menu_version`

```sql
public.customer_menu_version(p_store_code text)
returns jsonb
```

- **Status:** built (step 1).
- **Who may call:** a customer session of the store's brand.
- **Notes:** `{menu_version, ordering, unavailable_items}`, about 200 bytes, for a poll every 3 seconds while the menu or the basket is open: a new version means "read the menu again"; an item switched sold out at the counter is in `unavailable_items` from the next poll (acceptance criterion 2, within 5 seconds).

#### `public.counter_menu`

```sql
public.counter_menu(p_store uuid)
returns jsonb
```

- **Status:** built (step 1).
- **Who may call:** an owner, manager or staff member whose scope holds the store.
- **Notes:** `{store_id, business_date, day_ends_at, ordering, items: [{id, brand_id, category, name, order_types, available, sold_out_until, sizes, option_group_ids, counts_for_stamps}], option_groups, stamp_cards: [{brand_id, enabled, stamps_per_reward}]}`: every item on sale of the brands covering the store, for the counter's order form, its ticket and its sold-out switches. `counts_for_stamps` (migration `counter_menu_stamp_flag`, 2026-11-28) is the item's flag that its order lines copy: an order of the app or one the counter attached a member to (`counter_attach_member`) earns one stamp per unit of the lines whose item counts when it completes, less the free drink of a used reward, so the ticket shows the sum of the quantities of the flagged lines ("Đơn xong thì 3 dấu vào thẻ"), and nothing when the brand's card is off (`stamp_cards`: on with 9 stamps to a reward when the brand has no stamp settings). The answer only gained fields.

#### `public.counter_brand`

```sql
public.counter_brand(p_store uuid)
returns jsonb
```

- **Status:** built (migration `counter_brand`, 2026-11-30).
- **Who may call:** an owner, manager or staff member whose scope holds the store (`42501` for anyone else, for another tenant's store and for a store that does not exist, the same code for all three). Anon and `service_role` may not call it.
- **Notes:** `{display_name}` of the brand that holds the store, for the counter's top bar: a build of the counter with no brand file (the public deploy never has one) has no name built in and asks after the sign-in. The table `brands` is readable by managers only, so this is the one way a staff member learns the name; nothing else of the brand is answered (no key, no stores, no Zalo rows). A store of no brand answers `null` (the top bar shows no name); a store that two brands hold answers the first by brand key, as `manager_offers` does. The owner edits the name in the web app's Cài đặt → Thương hiệu (an update of `brands.display_name` under `brands_update_for_owners`, [settings.md](settings.md#the-thương-hiệu-page)) and the next call answers the new one. Writes nothing.

Tests: pgTAP `322_counter_brand.sql` and `120_security_function_matrix.sql`; the counter's integration suite `test/integration/counter-brand.test.ts`; the web app's `e2e/live/settings-thuong-hieu.spec.ts` (the owner's rename on the page, then this call answers the new name).

#### `public.counter_set_sold_out`

```sql
public.counter_set_sold_out(p_store uuid, p_item uuid, p_sold_out boolean, p_until timestamp with time zone DEFAULT NULL::timestamp with time zone)
returns jsonb
```

- **Status:** built (step 1).
- **Who may call:** an owner, manager or staff member whose scope holds the store.
- **Notes:** switches an item sold out until `p_until` (within 7 days; by default the end of the business day) or available again (`p_sold_out` false, no time). Answers `{item_id, sold_out, sold_out_until, menu_version}`; the change moves the menu version and records who set it. `22023` for an item that is not on the store's menu or a time out of bounds.

#### `public.counter_set_pause`

```sql
public.counter_set_pause(p_store uuid, p_minutes integer, p_reason text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (step 1).
- **Who may call:** an owner, manager or staff member whose scope holds the store; staff up to 60 minutes (`42501` beyond), owners and managers up to 1,440.
- **Notes:** holds new orders for `p_minutes` (0 resumes) with an optional reason of at most 80 characters on one line; orders already in the queue are not affected. Answers `{paused_until, paused_reason, ordering}`. `22023` for a store without ordering settings, a negative or too long pause, or a bad reason.

#### `public.set_store_till_mode`

```sql
public.set_store_till_mode(p_store uuid, p_mode text)
returns jsonb
```

- **Status:** built (step 1).
- **Who may call:** an owner with every store of the tenant.
- **Notes:** `ipos` or `native`; creates the store's `store_ordering_settings` row when it has none (ordering still off). Answers `{store_id, till_mode, ordering_enabled}`. The column is not writable by any other path.

#### `public.import_menu_from_pos`

```sql
public.import_menu_from_pos(p_brand uuid, p_store uuid)
returns jsonb
```

- **Status:** built (step 1).
- **Who may call:** an owner whose scope holds every store of the brand.
- **Notes:** the one-time import of the brand's empty menu from the POS catalogue of one of its stores (ADR-060): a category per POS item type, an item per POS base name with a size per POS size at the store's list price (else the item's), the POS option groups targeting those items with their option items' prices, alcohol and beer restricted and hidden. Answers `{state: "imported", counts: {categories, items, sizes, restricted, option_groups, options}, menu_version}`, or `{state: "refused", refusal: "already_imported" | "menu_not_empty"}`. `22023` for a store that is not the brand's. Two screens call it: the counter's Món (the store of the device; [deep-dives/counter-app.md](deep-dives/counter-app.md)) and the web app's Cài đặt → Thương hiệu (a store of the brand the owner chooses, after the page counted what its POS catalogue would bring and with nothing to bring held back, since an import of nothing still uses the one import; [settings.md](settings.md#the-thương-hiệu-page)); an owner cannot sign in to the counter yet, so the web page is the owner's way to it. Both read the answer strictly: an unknown shape is an error, not numbers.

Tests: pgTAP `260_native_catalogue.sql`, `261_ordering_state.sql`, `293_counter_menu_stamps.sql`, `120_security_function_matrix.sql` and `121_security_table_matrix.sql`; the counter's `test/integration/menu-import.test.ts`; the web app's `e2e/live/settings-thuong-hieu.spec.ts`.

Tables and staff calls (step 2, migration `tables_and_calls`): a table QR carries `https://zalo.me/s/<customer Mini App id>/?store=<store link key>&src=table&t=<token>`, where the token is the first 16 bytes of HMAC-SHA-256(tenant key, `table:<id>:<version>`) in base64url (22 characters); only its SHA-256 is stored and no API role reads the key.

#### `public.customer_table`

```sql
public.customer_table(p_store_code text, p_table_token text)
returns jsonb
```

- **Status:** built (step 2).
- **Who may call:** a customer session of the store's brand.
- **Notes:** `{state: "ok", table: {label, area}}` for the active table whose current token it is, else `{state: "refused", refusal: "table_unknown"}` for every miss alike (unknown, rotated, inactive, another store's or tenant's token) or `{state: "refused", refusal: "rate_limited", retry_at}` once the caller made 10 misses, or the store 50, in 15 minutes (a 15-minute lock and the `code_guessing_lockout` alert). `22023` for a malformed token (1 to 64 URL-safe characters) or a store not of the brand. The app keeps the token for the session and sends it again with the order.

#### `public.customer_call_staff`

```sql
public.customer_call_staff(p_store_code text, p_table_token text, p_reason text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (step 2); the reason added in migration `web_table_tab` (20261206200000, phase 2D′; pgTAP `381_web_table_tab.sql`).
- **Who may call:** a customer session of the store's brand (a Mini App customer, or a web guest with a fresh table gate at that table: `gate_expired` otherwise).
- **Notes:** "Gọi nhân viên": `{state: "calling", called_at, reasons, replayed}`; a table has at most one open call, so a repeat answers the open one (`replayed: true`). `p_reason` is null (a plain call, as the Mini App sends it) or one of `bill` ("Tính tiền"), `ice` ("Thêm đá"), `clear` ("Dọn bàn"), `tableware` ("Thêm chén/khăn") and `other` ("Khác"), `22023` otherwise; a reason the open call lacks joins it (`public.table_calls.reasons`, in the order asked; the call keeps its time; `replayed: false`). A new call counts against the customer and the store (6 and 120 in 15 minutes, then `rate_limited` with `retry_at`); the token is resolved as `customer_table` does, with the same refusals. The counter shows the reasons from phase 2E.

#### `public.customer_table_orders`

```sql
public.customer_table_orders(p_store_code text, p_table_token text)
returns jsonb
```

- **Status:** built (migration `web_table_tab`, 20261206200000, phase 2D′; pgTAP `381_web_table_tab.sql`, rows in `47` and `120`); the ordering website's "Bàn 5 đã gọi" (design proposal 2.3, table screen 7).
- **Who may call:** a customer session of the store's brand holding the table's current token: a Mini App customer, or a web guest with a fresh table gate (12 hours) at that very table (`gate_expired` otherwise, and nothing is counted).
- **Notes:** answers `{state: "ok", table: {label, area}, rounds, total, unpaid, call}`: the table's open rounds (placed, not awaiting an online payment, not completed or cancelled) from every phone and from the counter, oldest first, each `{order_no, status, payment_status ("paid" or "unpaid"), placed_at, total, mine, lines: [{item_name, item_name_en, size_label, size_label_en, quantity, options: [{name, name_en}]}]}`; `total` sums the rounds and `unpaid` the unpaid ones; `call` is the open staff call `{called_at, reasons}` or null. `mine` says only whether the caller placed the round: no login, customer, name, phone or note of any round is answered, and nothing of another table. The token is resolved as `customer_table` does (`table_unknown`, `rate_limited`; a web guest's misses count under `web_table`). From phase 2E (migration `counter_table_bill`, pgTAP `382`) the rounds of a table settlement ("Tính tiền bàn", `counter_settle_table`) of the caller's party stay on the tab as completed and paid for 12 hours, so every phone sees the bill paid: a settlement holding one of the caller's own rounds, or for a web guest one made at that table after its gate (a party that sits down later sees none of them).

#### `public.table_qr_links`

```sql
public.table_qr_links(p_store uuid)
returns jsonb
```

- **Status:** built (step 2).
- **Who may call:** an owner or manager whose scope holds the store.
- **Notes:** `{store_code, mini_app_id, missing, tables: [{id, label, area, sort_order, active, qr_version, token, link}]}` for printing the cards; `token` and `link` are null for an inactive table, and `link` is null with `missing` `customer_mini_app` or `store_code` when the store cannot be linked.

#### `public.rotate_table_qr`

```sql
public.rotate_table_qr(p_table uuid)
returns jsonb
```

- **Status:** built (step 2).
- **Who may call:** an owner or manager whose scope holds the table's store (`42501` otherwise, the same for an unknown table).
- **Notes:** moves the table's QR version, which refuses the printed card at once, and answers `{id, qr_version, token, link}`. `22023` for an inactive table (reactivating a table also issues a new version).

#### `public.counter_table_map`

```sql
public.counter_table_map(p_store uuid)
returns jsonb
```

- **Status:** built (step 2; open orders from step 3; reasons, unpaid, web and the calls from phase 2E, migration `counter_web_side`, pgTAP `383`).
- **Who may call:** an owner, manager or staff member whose scope holds the store.
- **Notes:** `{store_id, tables: [{id, label, area, sort_order, call: null | {id, called_at, waiting_seconds, reasons}, open_orders, unpaid, web}], calls}`: the active tables by area with their open call and its reasons, the total of their open unpaid orders and whether a web guest ordered there (the "Web" tag); `calls` lists the store's open calls as the board does (the bill first).

#### `public.counter_ack_call`

```sql
public.counter_ack_call(p_call uuid)
returns jsonb
```

- **Status:** built (step 2).
- **Who may call:** an owner, manager or staff member whose scope holds the call's store (`42501` otherwise, the same for an unknown call).
- **Notes:** "Tới ngay": `{state: "acknowledged", acknowledged_at, acknowledged_by, replayed}`; a call already answered is a replay.

#### `public.counter_clear_call_reason`

```sql
public.counter_clear_call_reason(p_call uuid, p_reason text)
returns jsonb
```

- **Status:** built (migration `counter_web_side`, 20261206300100, phase 2E; pgTAP `383_counter_web_side.sql`, rows in `47` and `120`).
- **Who may call:** an owner, manager or staff member whose scope holds the call's store (`42501` otherwise, the same for an unknown call).
- **Notes:** clears one reason of a table's open call ("Đã mang đá"): `{state: "open" | "acknowledged", reasons, replayed}`; the last reason cleared closes the call with who and when, as `counter_ack_call` does; a reason the call does not hold, or a call already answered, is a replay; `22023` for a reason outside `bill`, `ice`, `clear`, `tableware`, `other`.

#### `public.counter_table_bill`

```sql
public.counter_table_bill(p_store uuid, p_table uuid)
returns jsonb
```

- **Status:** built (migration `counter_table_bill`, 20261206300000, phase 2E; pgTAP `382_counter_table_bill.sql`, rows in `47` and `120`); "Tính tiền bàn" (design proposal 2.4).
- **Who may call:** an owner, manager or staff member whose scope holds the store (`42501` otherwise); `22023` for a table of another store.
- **Notes:** `{table: {id, label, area}, orders, total, unpaid, paid, call, shift_open}`: every open order of the table (accepted to serving; from every phone and from the counter; oldest first) as the counter reads an order (with `channel` and its lines) plus `payable` (unpaid, not of the iPOS bill step, above 0); `total` sums them, `unpaid` the payable ones, `paid` those paid already; `call` is the open call `{id, called_at, reasons}` or null; `shift_open` says whether the caller may take cash or card (an open shift at the store).

#### `public.counter_settle_table`

```sql
public.counter_settle_table(p_store uuid, p_table uuid, p_orders uuid[], p_payments jsonb, p_request_id uuid)
returns jsonb
```

- **Status:** built (migration `counter_table_bill`, 20261206300000, phase 2E; pgTAP `382_counter_table_bill.sql`, rows in `47` and `120`).
- **Who may call:** an owner, manager or staff member whose scope holds the store, with an open shift there (`shift_required` otherwise; `42501` for anyone else).
- **Notes:** takes the money of 1 to 60 open orders of the table, all of them or the rounds staff pick: `p_payments` is one payment `[{method, amount}]` or two `[{method, amount, orders}]` whose rounds make up `p_orders`, each round in one payment; `method` is `cash` or `card` (the counter's VietQR stays per order, through `checkout-order`). Each payment must equal the total of its rounds to the đồng (`amount_differs` with `total` and each payment's `due`; no tolerance). Every order gets one `order_payments` row of its total through the payment seam, and a served one (`serving`) is completed in the same step; an order still being made stays in the queue, paid. Answers `{state: "settled", refusal: null, replayed, settlement_id, total, payments, completed, settled_at}`. A lock per table serialises two tablets: the second answers `already_paid`. The same `p_request_id` again answers the first settlement (`replayed: true`); another payload under it is `request_conflict`. Refusals: `not_at_table` (an order of another table or store, or unknown), `order_cancelled`, `settled_at_till` (an order of the iPOS bill step: its money belongs to iPOS), `already_paid`, `not_payable`, `shift_required`, `amount_differs`, `request_conflict`; `22023` for a malformed request (no order or more than 60, an order twice, no payment or three, another method or key, an amount that is not a whole positive đồng, rounds that overlap or do not add up) or a table of another store. The settlement is kept in `app.table_settlements` (no API role reads it).

#### `public.counter_forget_contact`

```sql
public.counter_forget_contact(p_order uuid)
returns jsonb
```

- **Status:** built (migration `counter_web_side`, 20261206300100, phase 2E; pgTAP `383_counter_web_side.sql`, rows in `47` and `120`); "Xoá liên hệ" (design proposal 2.6).
- **Who may call:** an owner, manager or staff member whose scope holds the order's store (`42501` otherwise, the same for an unknown order).
- **Notes:** a guest asked the shop to erase a delivery's contact: `{state: "blanked" | "waiting" | "no_contact", blanked_at, replayed}`. A closed order (completed, cancelled, failed) has its address, note, receiver and phone blanked at once; an open one keeps them for the shipper and has them blanked when it closes (`waiting`), as `customer_forget_my_contact` does; logged on the order (`contact_forgotten` with who); asking again is a replay.

#### `public.manager_set_table_qr_target`

```sql
public.manager_set_table_qr_target(p_store uuid, p_target text)
returns jsonb
```

- **Status:** built (migration `counter_web_side`, 20261206300100, phase 2E; pgTAP `383_counter_web_side.sql`, rows in `47` and `120`).
- **Who may call:** an owner or manager whose scope holds the store (`42501` otherwise).
- **Notes:** what the store's printed table cards open (O-2): `zalo` (the customer Mini App), `web` (the web ordering page, `table_qr_links`' `web_link`) or `both`; answers `{target}`; `22023` for another value or a store without ordering settings. Changing it means reprinting the cards.

#### `public.counter_set_web_pause`

```sql
public.counter_set_web_pause(p_store uuid, p_minutes integer)
returns jsonb
```

- **Status:** built (migration `counter_web_side`, 20261206300100, phase 2E; pgTAP `383_counter_web_side.sql`, rows in `47` and `120`); the one-tap pause of web ordering (design proposal 2.5, "Order flooding").
- **Who may call:** an owner, manager or staff member whose scope holds the store; staff up to 60 minutes (`42501` beyond), owners and managers up to 1,440.
- **Notes:** holds web guests' new orders for `p_minutes` (0 resumes): answers `{web_paused_until}`. While it holds, `app.ordering_state` answers a web guest `paused` with `paused_until` (its menu and `customer_place_order`); the Mini App, the counter and the orders already placed are unaffected, and `counter_board` shows `web_paused_until`. `22023` below 0, beyond 1,440 or for a store without ordering settings.

Tests: pgTAP `262_table_qr_and_calls.sql`, `170_code_guessing_limits.sql`, `120_security_function_matrix.sql` and `121_security_table_matrix.sql`.

Orders (step 3, migration `native_orders`, ADR-061). An order's lifecycle is `awaiting_payment` → `accepted` → `preparing` → `ready` (takeaway) or `serving` (table) → `completed`, with `cancelled` only from `awaiting_payment` or `accepted`; its payment status (`unpaid`, `paid`, `refund_pending`, `refunded`, `partially_refunded`) moves apart. An order answer is `{id, order_no, display_no, business_date, source, type, table: {id (counter only), label}, pickup_at, start_at, scheduled, status, payment_status, payment_method, version, subtotal, discount_amount, total, note, placed_at, payment_due_at, accepted_at, preparing_at, done_at, completed_at, paid_at, cancelled_at, cancel_reason, ready_estimate_at, late (counter only), member_attached (counter only), channel (counter only, from phase 2E: `zalo`, `web` or null for an order keyed at the counter), lines: [{line_no, item_id, size_id, item_name, size_label, quantity, unit_price, options: [{group_id, group, option_id, name, price}], options_amount, line_total, counts_for_stamps, note}]}`. `ready_estimate_at` (migration `order_ready_estimate`) is when the order should be ready: for an accepted order its acceptance plus the store's `prep_minutes` (0–120, 10 by default) and not before its `pickup_at`, for a preparing one its start plus `prep_minutes` (recomputed when staff start it), null in every other state; a changed setting applies at once. `ready_estimate_at` (migration `order_ready_estimate`) is when the order should be ready: for an accepted order its acceptance plus the store's `prep_minutes` (0–120, 10 by default) and not before its `pickup_at`, for a preparing one its start plus `prep_minutes` (recomputed when staff start it), null in every other state; a changed setting applies at once. `start_at` and `scheduled` (migration `takeaway_slots`, C17): for a takeaway with a pick-up time, when its preparation should start (the pick-up less `prep_minutes`), and whether it is accepted with that start still ahead (the counter shows it as "hẹn HH:MM" until then); null and false for every other order. Business refusals are answers (`state: "refused"` with `refusal`), never errors; malformed input is `22023` and a wrong caller `42501`. Only the server marks an order paid: the counter's payment record (step 4) and the verified provider confirmation share the internal seam `app.order_payment_succeeded`, which no client may execute.

#### `public.customer_place_order`

```sql
public.customer_place_order(p_request jsonb)
returns jsonb
```

- **Status:** built (step 3).
- **Who may call:** a customer session (visitor or member) of the store's brand.
- **Notes:** `p_request` is `{request_id (UUID), store (link key), type ("table" or "takeaway"), table_token (table orders), pickup_at (takeaway, optional ISO instant), lines: [{size (UUID), qty (1–20), options: [option UUID, at most 10, none twice], note (≤ 100)}] (1–30 lines), note (≤ 200), payment ("counter", "zalo_checkout" or "vietqr"), expected_total (whole đồng the app showed), menu_version (optional), use_reward (optional boolean, step 5), voucher (optional: the id of one of the caller's vouchers, C13; never with use_reward)}`; any other key, `__proto__` included, is `22023`. The database prices every line from the menu and writes nothing until every check passes. Answers `{state: "placed" | "awaiting_payment" | "refused", refusal, replayed, order}`: a counter order is placed at once, accepted with its number and payment `unpaid`; an online one awaits its payment until `payment_due_at` without a number. Refusals: the ordering state's reason (`ordering_off`, `hours_unknown`, `closed_today`, `paused`, `closed_now`, `last_orders_passed`, `no_staff_online`, `busy`), `blocked`, `rate_limited` (20 calls of a customer and 200 of a store in 15 minutes; with `retry_at`), `too_many_open_orders` (3), `table_unknown`, `table_not_for_takeaway`, `pickup_time_invalid` (a pick-up time on a table order, a time that is not a slot start, or a day other than the one offered), the takeaway slot refusals `slot_passed` (before now plus the preparation time), `closed` (outside the opening spans, on a closed date, or before the next opening while the store is closed) and `slot_full` (the slot's limit reached by paid orders and live holds), each with the `pickup_at` asked, `payment_not_allowed` (a method the store has not switched on; takeaway is prepaid online), `item_unavailable` (with `unavailable_items`), `option_invalid` (with the line numbers), `amount_over_limit`, `price_changed` (with the server's `total`, `discount_amount`, `lines` and `menu_version`), `request_conflict`; with `use_reward` also `no_reward` and `reward_not_applicable` (no drink in the basket). With `use_reward: true` the customer's oldest stamp reward is taken off as the cheapest drink's size price (the order's `discount_amount`) and marked used; an order it makes free is accepted and paid at once. With `voucher` (C13, migration `voucher_orders`, ADR-074) the voucher is priced by its offer on the server's clock under its row lock and held by the order (section 3.32): the refusals `voucher_unknown` (not the caller's, another brand's or tenant's, or none), `voucher_used`, `voucher_held` (with `held_by`: the open order holding it; one whose payment window passed is cancelled first, as the minute job would), `voucher_expired`, `voucher_unavailable`, `voucher_store`, `voucher_outside_window` (with `window`), `voucher_min_bill` (with `min_bill`) and `voucher_not_applicable`; the order keeps `discount_amount` and `discount_name` (the offer's name), and its JSON names the `offer` (`{kind: "voucher" | "reward", name, amount}`, null without a discount). A repeat of the same `request_id` with the same request answers the first order with `replayed: true`, also under parallel calls. A takeaway with a pick-up time (C17, migration `takeaway_slots`, ADR-072) is checked against `customer_takeaway_slots` on the server's clock under a lock per slot, so of two customers taking the last place one wins; it is taken also while the store is closed (`closed_now`, `last_orders_passed`, `closed_today`) for a slot from the next opening, never as soon as possible; it holds its place for 10 minutes (or the store's shorter payment window: `payment_due_at`) and belongs to the business date of its pick-up, whose sequence gives its number when it is paid.

#### `public.customer_check_cart`

```sql
public.customer_check_cart(p_request jsonb)
returns jsonb
```

- **Status:** built (step 3).
- **Who may call:** a customer session of the store's brand.
- **Notes:** the same request as `customer_place_order` (`request_id`, `payment` and `expected_total` optional), priced without writing anything, for the confirmation step: `{state: "ok" | "refused", refusal, unavailable_items, bad_lines, lines, subtotal, discount_amount, total, reward, menu_version, ordering}`; with `use_reward: true`, `reward` is `applied` (the discount taken off `total`), `no_reward` or `reward_not_applicable`; with `voucher` (C13), `voucher` is `applied` or a refusal of `customer_place_order` (`voucher_detail`: the `window`, the `min_bill` or the order `held_by`), and `offer` is the applied offer `{kind, voucher_id, name, amount, line_no}` (the line a gift or an upgrade went to), else null.

#### `public.customer_takeaway_slots`

```sql
public.customer_takeaway_slots(p_store_code text)
returns jsonb
```

- **Status:** built (C17, migration `takeaway_slots`, ADR-072).
- **Who may call:** a customer session of the store's brand.
- **Notes:** the pick-up slots of the one day a customer may book, on the server's clock in the store's zone: today while a slot is left (from now plus `prep_minutes`), else the next opening, closures and the business-day start included. `{state: "ok" | "refused", refusal, now, date (YYYY-MM-DD), pre_order, asap_at, opens_at, closes_at, last_pickup_at, prep_minutes, slot_minutes, slots: [{start, available, reason: null | "passed" | "full"}], ordering}`. Slots start every `takeaway_slot_minutes` on the store's clock from the opening to closing less one slot (the last pick-up); `passed` is before the earliest bookable start, `full` the slot's `takeaway_slot_limit` reached by paid orders and unpaid orders inside their 10-minute hold. `pre_order` is true while the store is closed (`closed_now`, `last_orders_passed`, `closed_today`): the slots are then from the next opening and `asap_at` ("Càng sớm có thể", now plus `prep_minutes`) is null. `refusal` is the ordering reason for any other hold (`ordering_off`, `hours_unknown`, `paused`, `no_staff_online`, `busy`) or `no_slots` when nothing opens within 8 days. The app sends no date and no clock: the server chooses both. A read: it writes nothing and holds no place.

#### `public.customer_change_pickup`

```sql
public.customer_change_pickup(p_order uuid, p_pickup_at timestamp with time zone)
returns jsonb
```

- **Status:** built (C17, migration `takeaway_slots`).
- **Who may call:** a customer session.
- **Notes:** moves the caller's own takeaway order to another slot while its payment is open ("Giờ lấy đã qua. Chọn giờ khác."): `{state: "changed" | "refused", refusal, replayed, order}`. The order is found by its id and the session together, so another customer's order answers `unknown_order` exactly as an unknown id; the same time again is a replay; `not_changeable` for a table order, a paid or cancelled one, or one whose hold passed; `rate_limited` (10 changes of a customer and 200 of a store in 15 minutes, with `retry_at`); the new slot is checked as at placement (`slot_passed`, `closed`, `pickup_time_invalid`, `slot_full`, with `pickup_at`). The hold keeps its end; the order moves to the business date of the new time and logs `pickup_changed`.

#### `public.customer_cancel_order`

```sql
public.customer_cancel_order(p_order uuid)
returns jsonb
```

- **Status:** built (step 3).
- **Who may call:** a customer session.
- **Notes:** cancels the caller's own order while it awaits its online payment, or is accepted and still unpaid: `{state: "cancelled", replayed, order}`; a paid accepted order answers `contact_store`, a started one `not_allowed`; another login's order or an unknown id answers `unknown_order`, identically.

#### `public.customer_order`

```sql
public.customer_order(p_order uuid)
returns jsonb
```

- **Status:** built (step 3).
- **Who may call:** a customer session.
- **Notes:** `{state: "ok", order}` with `order.timeline: [{kind, action, from, to, actor, reason_code, amount, at}]` (no staff identity), polled every 3 seconds while the order screen is open; another login's order answers exactly as an unknown id: `{state: "refused", refusal: "unknown_order", order: null}`.

#### `public.customer_orders`

```sql
public.customer_orders(p_before timestamp with time zone DEFAULT NULL::timestamp with time zone)
returns jsonb
```

- **Status:** built (step 3).
- **Who may call:** a customer session.
- **Notes:** the caller's orders, newest first, 20 a page: `{orders: [{id, display_no, store_name, type, table_label, status, payment_status, total, placed_at, pickup_at, ready_estimate_at, items}], next_before}`.

#### `public.counter_board`

```sql
public.counter_board(p_store uuid, p_cursor bigint DEFAULT 0)
returns jsonb
```

- **Status:** built (step 3).
- **Who may call:** an owner, manager or staff member whose scope holds the store.
- **Notes:** the counter's queue, polled every 2 seconds: `{store_id, business_date, ordering, cursor, counts: {accepted, scheduled, preparing, ready, serving, unpaid, completed_today, cancelled_today}, `orders: [order with lines, start_at, scheduled and late], calls: [{id, table_id, label, area, called_at}]}` (from phase 2E also `web_paused_until`, and each call's `reasons` and `waiting_seconds`, the calls asking for the bill first, then the oldest). `orders` holds the orders changed since `p_cursor` among the open ones and the business day's closed ones (never one still awaiting its online payment, so a takeaway enters the queue only once paid; at most 200, oldest change first); `scheduled` counts the accepted takeaway orders whose preparation start is still ahead (they are in `accepted` too), and a booking's `late` counts from its start, not from its payment; pass the answered `cursor` next time (0 for everything). Every call records the device's presence, without which the store stops taking orders after 180 seconds when presence is required.

#### `public.counter_order`

```sql
public.counter_order(p_order uuid)
returns jsonb
```

- **Status:** built (step 3).
- **Who may call:** an owner, manager or staff member whose scope holds the order's store (`42501` otherwise, the same for an unknown order).
- **Notes:** the order with its lines and `timeline` naming who did what.

#### `public.counter_order_act`

```sql
public.counter_order_act(p_order uuid, p_action text, p_expected_version integer, p_reason text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (step 3).
- **Who may call:** an owner, manager or staff member whose scope holds the order's store (`42501` otherwise, the same for an unknown order).
- **Notes:** `start` ("Bắt đầu pha": accepted → preparing; a takeaway order must be paid), `done` (preparing → `ready` for takeaway, `serving` for a table: "Xong, mang ra"), `complete` (ready or serving → completed, only when paid), `cancel` (awaiting_payment or accepted → cancelled; `p_reason` is a code, `customer_request`, `item_unavailable`, `store_busy`, `closing_soon`, `payment_not_received`, `suspected_prank`, or `other:<text>`; a paid order's refund becomes due). Answers `{state: "ok" | "conflict" | "refused", refusal, replayed, order}` (and `customer_blocked` after a third `suspected_prank` of the same customer in 7 days). The same target again is a replay without a second event; a version other than the order's is `conflict` with the current order; anything outside the lifecycle is refused as data (`not_allowed`, `already_cancelled`, `already_completed`, `payment_required`) and changes nothing.

#### `public.counter_create_order`

```sql
public.counter_create_order(p_store uuid, p_request jsonb)
returns jsonb
```

- **Status:** built (step 3).
- **Who may call:** an owner, manager or staff member whose scope holds the store.
- **Notes:** an order keyed at the counter for a customer without the app: `{request_id, type, table_id (table orders), lines, note, expected_total (optional)}`, priced from the menu, accepted at once with its number, payment `unpaid` and `source: "counter"`. Idempotent per staff member and `request_id`. Refusals: `not_native`, `table_unknown`, `table_not_for_takeaway`, `item_unavailable`, `option_invalid`, `price_changed`, `request_conflict`.

The minute job `app.ordering_tick` (pg_cron `ordering-tick`, created off; `app.enable_ordering_tick()` turns it on) cancels the orders whose online payment window passed and prunes stale presence. `set_store_till_mode` refuses to switch a store back to `ipos` while it has open orders.

Tests: pgTAP `263_orders.sql`, `265_order_pricing.sql`, `266_order_state_transitions.sql`, `267_order_idempotency.sql`, `268_order_idor.sql`, rows in `120` and `121`; `jobs:integration/ordering-concurrency`; `core:unit/order-lifecycle`.

Payments and refunds (step 4, migration `order_payments`, ADR-062). Every payment is an `order_payments` row and every refund an `order_refunds` row; both are written only by the functions below and shown in `counter_order` and `customer_order` as `money: {paid, refunded, refund_open, payments: [{id, method, amount, status, settled_at, recorded_by (counter only)}], refunds: [{id, method, amount, status, reason (counter only), requested_at, settled_at, recorded_by (counter only)}]}`. Nothing is marked paid without a payment record (the internal seam refuses).

#### `public.counter_record_payment`

```sql
public.counter_record_payment(p_order uuid, p_method text, p_amount numeric, p_expected_version integer)
returns jsonb
```

- **Status:** built (step 4).
- **Who may call:** an owner, manager or staff member whose scope holds the order's store (`42501` otherwise, the same for an unknown order).
- **Notes:** "Đã thu": `cash` or `card` for the order's full total, naming the version seen. Answers `{state: "paid" | "conflict" | "refused", refusal, replayed, payment_id, order}`: the same payment again is a replay; `already_paid`, `order_cancelled`, `not_payable`, `amount_differs` (with `total`) and `conflict` change nothing. `shift_required` (migration `counter_payment_needs_shift`, after the order's own refusals) when the caller has no open shift at the order's store that began by then: cash and card are taken only by a person on shift there, so the drawer a clock-out counts holds every cash payment; owners and managers are not exempt, and a trigger on `order_payments` refuses a staff-recorded cash or card row without such a shift (`42501`, hint `shift_required`). An order still waiting for its online payment is accepted when the customer pays at the counter instead. A counter order can be completed only once paid.

#### `public.counter_void_payment`

```sql
public.counter_void_payment(p_payment uuid, p_reason text)
returns jsonb
```

- **Status:** built (step 4).
- **Who may call:** staff of the payment's store: the member who recorded it within 10 minutes, an owner or manager of the store at any time (`manager_required` otherwise).
- **Notes:** undoes a cash or card payment recorded by mistake, with a reason (1–200 characters); the order is unpaid again and the undo is logged with who, why and the amount. Refused as data after completion (`order_completed`: refund instead), once a refund exists (`has_refunds`) and for an online payment (`not_voidable`). For an order of the iPOS bill step (section 3.36) it also undoes a transfer settled at the till; the counter's "Bỏ khoản đã thu" on the order's money line calls it, so the order may then be cancelled or its delivery reported as failed.

#### `public.counter_refund`

```sql
public.counter_refund(p_order uuid, p_amount numeric, p_reason text)
returns jsonb
```

- **Status:** built (step 4).
- **Who may call:** staff of the order's store settle the due refund of a cancelled paid order or of a failed delivery in full; every other refund (a completed order, a partial amount, an online refund the provider failed) needs an owner or manager of the store (`manager_required`).
- **Notes:** at most what was paid less earlier refunds and less the refunds still open other than the one settled (`amount_over_refundable` with `refundable`), with a reason. One call settles at most one owed refund: the first due one, else the oldest the provider failed (by `requested_at`, then id, as `money.refunds` lists them), and only when `p_amount` is exactly its amount; any other amount is a new refund by the method of the order's last succeeded payment, and the owed ones stay open. So the counter's "Hoàn tiền" offers the next owed refund for its amount, never the sum of those owed, and the rest once the order is read again; with none owed, a manager of a completed order is offered what was paid less what was refunded less what a gateway is still sending back (2026-11-30, the delivery review's third round). Cash and card are handed back at once (`state: "succeeded"`); a VietQR payment is refunded by the shop's own transfer back to the customer and succeeds at once too (never cash, never in the drawer; ADR-068 amended 2026-11-30); a Zalo Checkout payment's refund is `pending` until the provider confirms; a failed online refund settled by a manager is handed back in cash. The order's payment status follows: `refund_pending` while a refund is owed, `partially_refunded`, `refunded`. Every refund is logged with who asked, who recorded it and the amount. `shift_required` (migration `cash_refund_needs_shift`, 2026-11-28; after the order's own refusals `not_refundable`, `amount_over_refundable` and `manager_required`, nothing written) when the refund would be settled in cash (the order was paid in cash, or a manager settles a failed online refund) and the caller has no open shift at the order's store that began by then: cash is handed back only by a person on shift there, so it leaves a drawer a clock-out counts; owners and managers are not exempt, and a trigger on `order_refunds` refuses a cash refund recorded by a person without such a shift whoever writes it (`42501`, hint `shift_required`). Card refunds (on the terminal) and online refunds (through the provider) need no shift.

The online seams are executable by the service role only, for the payment Edge Functions (Checkout SDK, dynamic VietQR) after they verified the caller or the provider's signature: `checkout_payment_start(p_user, p_order, p_method, p_idempotency_key)` opens a pending attempt of the full total for the customer's own order awaiting payment (the same key answers the same attempt; one pending at a time; at most three failed), `checkout_payment_confirm(p_provider, p_provider_ref, p_payment, p_amount, p_success, p_reason)` settles it (unique on the provider's transaction id; another amount fails it; money arriving for a cancelled order is kept as a due refund), `checkout_payments_pending(p_older_than_minutes, p_limit)` lists the attempts to ask the provider about again, and `checkout_refund_confirm(p_refund, p_success, p_provider_ref, p_reason)` settles an online refund.

Tests: pgTAP `269_order_payments.sql` (and the order suites, whose payments now go through these functions), `276_counter_payment_shift.sql`, `295_cash_refund_shift.sql`, rows in `120`, `121` and `47`.

The stamp card (step 5, migration `stamp_cards`, native-till.md section 10). Stamps are earned when an order of a customer's Zalo account completes (one per drink), a reward is issued for every `stamps_per_reward` stamps (9 by default), `use_reward` spends it at placement (above), a cancellation gives it back and a succeeded refund takes the order's stamps back in proportion. No client writes a card, a reward or the ledger.

#### `public.customer_stamp_card`

```sql
public.customer_stamp_card()
returns jsonb
```

- **Status:** built (step 5).
- **Who may call:** a customer session (visitor or member); `42501` otherwise.
- **Notes:** the card at the brand of the session's app: `{enabled, stamps, stamps_per_reward, reward_name, total_earned, rewards: [{id, issued_at}], history: [{kind, delta, balance_after, at, order_no}]}` (the available rewards, oldest first; the last 20 entries, newest first); an empty card before the first stamp. Since migration `stamp_member_codes` it also lists `attached: [{order_no, store_name, status, attached_at, stamps}]`, the counter orders attached to the card in the last 7 days with the drinks that earn when they complete (C20 frame 5), so a misuse of the code shows.

Tests: pgTAP `270_stamp_cards.sql`, rows in `120`, `121`, `03` and `47`.

The stamp card's member code (C20, Q01; migration `stamp_member_codes`). A customer who never joined with a phone shows the counter a short-lived code of their Zalo account's card, and the counter attaches them to an order keyed at the counter, whose drinks then earn on that card when it completes. A code is a QR payload `fnb-stamp:1:<22 characters of a 128-bit random token>` and an 8-digit number whose 8th digit is the Luhn check digit of the first seven, both valid 10 minutes; a new code revokes the customer's earlier one; only the SHA-256 of each is kept (`app.stamp_member_codes`, read by no API role). The phone programme's `customer_member_code` is unchanged.

#### `public.customer_stamp_code`

```sql
public.customer_stamp_code()
returns jsonb
```

- **Status:** built (2026-11-28).
- **Who may call:** a customer session (visitor or member); `42501` otherwise.
- **Notes:** a new code of the brand of the session's app: `{state: "issued", code: {qr_payload, number, display_number ("1234 5678"), issued_at, refresh_at (9 minutes on), expires_at (10 minutes on)}}`; `stamps_off` when the brand's stamp card is off; `rate_limited` with `retry_at` after 30 codes in 15 minutes. The app shows the QR and the number, refreshes at `refresh_at` while online, and keeps showing a cached code offline only until `expires_at`.

#### `public.counter_member_lookup`

```sql
public.counter_member_lookup(p_store uuid, p_code text)
returns jsonb
```

- **Status:** built (2026-11-28).
- **Who may call:** an owner, manager or staff member whose scope holds the store (`42501` otherwise).
- **Notes:** "Quét mã thành viên": `p_code` is what was scanned or typed: the QR payload, the bare token, or the 8 digits with optional spaces, dots or dashes (anything else is `22023`). Answers `{state: "found", member: {name, stamps, stamps_per_reward, rewards_available, code_expires_at}}`: `name` is the last word of the name of a customer who joined with a phone (at most 20 characters), null for a Zalo account without one; never a phone, an id or a full name. Refusals: `not_native`, `code_mistyped` (a wrong check digit: not counted), `code_unknown` (unknown, expired, revoked, or of another brand or tenant: a miss of the person and of the store), `rate_limited` with `retry_at` after 5 misses of a person or 20 of a store in 15 minutes (the `code_guessing_lockout` alert follows).

#### `public.counter_attach_member`

```sql
public.counter_attach_member(p_order uuid, p_code text, p_expected_version integer)
returns jsonb
```

- **Status:** built (2026-11-28).
- **Who may call:** an owner, manager or staff member whose scope holds the order's store (`42501` otherwise, the same for an unknown order).
- **Notes:** "Gắn vào đơn": attaches the holder of a live code of the order's brand to an order keyed at the counter, with the version seen. Answers `{state: "attached", replayed, stamps, stamps_earned_now, member, order}`: `stamps` the drinks that will earn when the order completes (or earned now, `stamps_earned_now: true`, when it was completed in the last 30 minutes); the same holder again is a replay. Refusals: `has_customer` (an order of the app already belongs to its customer), `code_mistyped`, `code_unknown` and `rate_limited` (as for the lookup, the same counts), `already_attached` (another holder), `conflict` (with the order), `not_attachable` (cancelled or refunded), `too_late` (more than 30 minutes after completion), `stamps_off`. The attach is an order event (`kind: "member"`, `action: "member_attached"`, the staff member), the counter's order answers carry `member_attached`, and the holder sees the order on their card (`customer_stamp_card`'s `attached`); they cannot read, cancel or pay it. A refund of the order takes its stamps back as for an app order; deleting the holder's login removes the link.

Expired codes are purged by the hourly pg_cron job `stamp-codes-purge` (migration `member_code_purge`, 2026-11-28): `app.purge_stamp_member_codes(at, limit)`, which no API role may run, deletes the codes that expired more than a day ago (at most 20,000 a run, oldest first); the counted misses and locks are kept, and a purged code looks up as the same `code_unknown` miss as an expired one.

Tests: pgTAP `279_stamp_member_codes.sql`, `297_member_code_purge.sql`, rows in `120`, `47` and `170`.

A customer's own data (C19; migration `customer_account_deletion`; personal-data law 91/2025/QH15, docs/deep-dives/vietnam-legal-requirements.md section 1).

#### `public.customer_delete_account`

```sql
public.customer_delete_account(p_confirm boolean)
returns jsonb
```

- **Status:** built (2026-11-28).
- **Who may call:** a customer session (`42501` otherwise, also after the deletion, so a replay with the old token does nothing); `p_confirm` must be `true` (`22023` otherwise).
- **Notes:** "Xóa tài khoản" for a customer who never joined with a phone, at once. Refused while an order of theirs is open (`open_orders`, with `orders`) or a refund is owed to them (`refund_pending`); a joined customer answers `member_request` and uses `customer_request_deletion`, which an owner completes with `dsr_delete`. Otherwise it answers `{state: "deleted", deleted: true, deleted_at, counts}` after, in one transaction: the stamp card with its rewards and ledger, the member codes, the requests (they carry the contact typed), the ordering blocks, the saved companies, the inbox (C12; counted as `inbox_items`), the favourites and the feedback (C08; counted as `favourites` and `feedback`), the login and its Auth user with every session are deleted; the company invoice requests stay with their invoices for the legal period without the link; the notes the customer typed on their orders and lines are cleared; their orders, the counter orders attached to their card and their staff calls lose the link; the orders, payments, refunds, order events and the store's invoices stay as the money records the law keeps (the events keep the deleted login's id, which then names nobody). A keyed hash of the Zalo App and user id (HMAC-SHA-256 under the tenant's key) with the time and the counts is kept as the proof (`app.customer_login_erasures`, read by no API role). The same Zalo account signing in again is a new customer with no stamps.

#### `public.customer_export_data`

```sql
public.customer_export_data()
returns jsonb
```

- **Status:** built (2026-11-28).
- **Who may call:** a customer session (`42501` otherwise).
- **Notes:** "Tải bản sao dữ liệu": one JSON of everything held about the caller's login: `{generated_at, login: {zalo_user_id, brand, created_at, joined}, customer (a joined customer's name, phone and dates, else null), memberships, consents, stamp_card: {stamps, total_earned, created_at, rewards, entries}, orders (each as `customer_order` shows it, with the store's name and the money), attached_orders, requests (with the phone typed), invoice_requests (the company invoices asked for, with the company), saved_companies, staff_calls, order_blocks, inbox (C12: each item's kind, times, facts and the order's number), offers (C13: each voucher's offer, source, state, dates and the order's number), favourites (C19: each item's name and when it was starred), feedback (C18: the store's name, the text, the rating, the order's number, the state with when it was read, and the store's answer), deletion_request, not_kept, counts}`, nothing of anyone else. Each export is recorded with its counts only, never its content (`app.customer_data_exports`, ADR-054).

Tests: pgTAP `280_customer_account_deletion.sql`, rows in `120` and `47`.

The requests inbox (step 7, migration `store_requests`, native-till.md section 12). A request is `{request_id (UUID), store (store code), kind ("booking", "workshop", "hold", "application"), name (1–60), phone, party_size (a booking: 1–30), at (an ISO instant with its offset, 30 minutes to 60 days ahead; required for a booking, a workshop and a hold), subject (1–100: the workshop, item or position; required but for a booking), note (1–500, one line)}`; any other key or type is `22023`. Submissions answer `{state: "submitted" | "refused", refusal, replayed, request}` with refusals `request_conflict`, `store_unknown`, `kind_not_offered`, `rate_limited` (with `retry_at`), `too_many_open_requests` (3 new ones), `name_invalid`, `phone_invalid`, `party_size_invalid`, `time_invalid`, `time_outside_hours` (a booking or a hold outside the store's opening hours or on a day an ordering closure covers; a store without hours is not checked; migration `web_request_hours`), `subject_invalid`, `note_invalid`; a request as the customer sees it is `{id, kind, store, status, party_size, requested_for, proposed_for, subject, note, created_at, answered_at, answer_message, cancelled_at, cancelled_by, customer_accepted_at, version, contact_name}`, never the phone (`customer_accepted_at`: when the customer accepted a time proposed, migration `customer_accept_proposal`); `status` is `new`, `proposed` (another time was proposed: `proposed_for`, with the message), `confirmed`, `declined` or `cancelled`.

#### `public.customer_submit_request`

```sql
public.customer_submit_request(p_request jsonb)
returns jsonb
```

- **Status:** built (step 7).
- **Who may call:** a customer session (visitor or member) of the store's brand (`42501` without one; a store of another brand is `store_unknown`).
- **Notes:** the booking screen of the customer app (C08). The same request id again is a replay; 5 calls a day per customer, 100 per store.

#### `public.web_submit_request`

Built (step 7); called by the Edge Function `web-requests` (section 5), which the website's forms post to. The service role only may execute it, so it is not part of this page's check: `web_submit_request(p_brand uuid, p_client_key text, p_request jsonb)` returns jsonb. `p_brand` is the brand of the site (`22023` unknown); `p_client_key` an opaque key of 16–200 characters the function derives for the visitor, of which only the SHA-256 is kept; 3 calls an hour per client key, 100 per store.

#### `public.customer_requests` and `public.customer_cancel_request`

```sql
public.customer_requests()
returns jsonb
```

```sql
public.customer_cancel_request(p_request uuid)
returns jsonb
```

- **Status:** built (step 7).
- **Who may call:** a customer session.
- **Notes:** `{requests: [...]}`, the customer's own from the app, newest first (at most 50). Cancelling a new, proposed or confirmed one (declining a time proposed is cancelling) answers `{state: "cancelled" | "refused", refusal, replayed, request}`: `unknown_request` for another customer's or an unknown id, `not_allowed` once declined, a second cancel a replay.

#### `public.customer_accept_proposal`

```sql
public.customer_accept_proposal(p_request uuid, p_request_id uuid)
returns jsonb
```

- **Status:** built (2026-11-28, migration `customer_accept_proposal`).
- **Who may call:** a customer session (`42501` otherwise).
- **Notes:** "Nhận giờ này": the customer accepts the time an owner or manager proposed for their own request; `p_request_id` is the app's own UUID for this acceptance (both ids required, `22023` otherwise). Answers `{state: "accepted" | "refused", refusal, replayed, request}`. Only while the request is `proposed` (`not_allowed` for a new, confirmed, declined or cancelled one, also after an earlier acceptance) and its `proposed_for` is still ahead (`proposal_expired` at that instant and after it). The request then ends as a manager's confirmation ends it: `status` `confirmed`, `requested_for` the time proposed, `proposed_for` kept as history, the version moved on; the manager's answer (who, when, the message) stays as the proposal left it, and `customer_accepted_at` records the moment. The same `p_request_id` again answers the acceptance with `replayed: true` (the request as it is now, nothing written, also under parallel calls); the same `p_request_id` with another request is `request_conflict`. Another customer's request, another tenant's, a website request and an unknown id all answer `{state: "refused", refusal: "unknown_request", replayed: false, request: null}`. The opening hours are not checked again: the manager checked them when proposing. The manager inbox flags the acceptance (`manager_requests`).

#### `public.manager_requests`

```sql
public.manager_requests(p_store uuid, p_status text DEFAULT NULL::text, p_limit integer DEFAULT 50)
returns jsonb
```

- **Status:** built (step 7).
- **Who may call:** an owner or manager whose scope holds the store (`42501` otherwise).
- **Notes:** the inbox (S10, M01): `{requests, new, unread, accepted_unseen, overdue}`, new requests first, then the ones a customer accepted that nobody opened since, then the newest, each with `channel`, `contact_name`, `contact_phone`, `answered_by`, `read_by`, `read_at`, `accepted_unseen`, `accept_seen_at`, `accept_seen_by`, `answer_due_at` and `overdue` (new and past `request_answer_minutes`; a proposed request is answered, so it is not overdue); `unread` counts the new ones nobody opened; `accepted_unseen` (migration `customer_accept_proposal`) counts the requests confirmed by the customer's `customer_accept_proposal` that no owner or manager opened or answered since: a flag of its own rather than marking the request unread again, so the first reading of the contact (`read_by`, `read_at`) is kept. A status other than the five (`new`, `proposed`, `confirmed`, `declined`, `cancelled`) or a limit outside 1–200 is `22023`.

#### `public.manager_answer_request`

```sql
public.manager_answer_request(p_request uuid, p_status text, p_message text, p_expected_version integer, p_proposed_for timestamp with time zone DEFAULT NULL::timestamp with time zone)
returns jsonb
```

- **Status:** built (step 7).
- **Who may call:** an owner or manager of the request's store (`42501` otherwise, the same for an unknown id).
- **Notes:** `confirmed`, `declined`, `cancelled` or `proposed` for a new request; `confirmed` (the customer agreed: the request moves to the time proposed), `declined`, `cancelled` or `proposed` again for a proposed one; `cancelled` for a confirmed one. Declining, cancelling and proposing need a message (1–500); `p_proposed_for` is required for `proposed` and refused with any other status (`22023`): 30 minutes to 60 days ahead and not the time asked (`time_invalid`), inside the opening hours for a booking or a hold (`time_outside_hours`) ("Đề xuất giờ khác", M01, migration `request_proposals_and_reads`). Answers `{state: "answered" | "conflict" | "refused", refusal, replayed, request}`: the same answer again is a replay, another version a conflict, any other move `not_allowed`. Records who answered, when and the message, and counts as a reading.

#### `public.manager_request_read`

```sql
public.manager_request_read(p_request uuid)
returns jsonb
```

- **Status:** built (2026-11-28, migration `request_proposals_and_reads`).
- **Who may call:** an owner or manager of the request's store (`42501` otherwise, the same for an unknown id).
- **Notes:** opening a request in the inbox (M01): the first opening is recorded with who and when (`read_by`, `read_at`), later ones change nothing; the first opening after the customer accepted a time proposed clears the inbox's flag and records who and when (`accept_seen_by`, `accept_seen_at`). Answers `{state: "read", request}` as the manager sees it. Answering a request also counts as reading it, and as seeing an acceptance.

Tests: pgTAP `272_store_requests.sql`, `281_web_request_hours.sql`, `282_request_proposals_and_reads.sql`, `294_customer_accept_proposal.sql`, rows in `120`, `121`, `03`, `47` and `170`.

Shifts (step 8, migration `staff_shifts`, native-till.md section 12). A shift as its person sees it is `{id, store_id, business_date, clock_in_at, clock_out_at, hours, opening_cash, counted_cash, status, closed_at, close_note, difference_reason, difference_note, version}`, with `expected_cash` and `cash_difference` once counted (the count is blind); a manager also sees `user_id`, `name` (the roster's), `closed_by` and the expected cash at any time.

#### `public.staff_clock_in`, `public.staff_clock_out` and `public.staff_my_shift`

```sql
public.staff_clock_in(p_store uuid, p_counter_token text, p_opening_cash numeric DEFAULT 0)
returns jsonb
```

```sql
public.staff_clock_out(p_counted_cash numeric, p_reason text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
returns jsonb
```

```sql
public.staff_my_shift(p_month date DEFAULT NULL::date)
returns jsonb
```

- **Status:** built (step 8).
- **Who may call:** clocking in, an owner, manager or staff member whose scope holds the store; clocking out and one's own shift, any member (`42501` otherwise).
- **Notes:** "Vào ca" answers `{state: "clocked_in" | "refused", refusal, shift}` with refusals `counter_qr_invalid` (5 misses of a person and 20 of a store in 15 minutes, then `rate_limited` with `retry_at`) and `already_clocked_in` (a shift not closed, also one awaiting confirmation); a malformed code or a fraction of a dong is `22023`. "Ra ca" answers `{state: "closed" | "awaiting_confirmation" | "refused", refusal, shift}`: closed when the count equals the opening cash plus the cash the person recorded less the cash they handed back during the shift, awaiting a manager otherwise; counting again while it waits keeps the first clock-out time; `not_clocked_in` without a shift. The answer carries `reason_required`, true while a difference has no reason of the person's (Q02, migration `shift_difference_reason`): they count again with `p_reason` (`wrong_change`, `unrecorded_order`, `petty_cash` or `unknown`) and `p_note` (1–200 characters on one line; a reason without a note, a note without a reason or another reason is `22023`), which the shift then shows to them and to the manager as `difference_reason` and `difference_note`; a later reason replaces it, a recount without one keeps it, and a recount that matches closes the shift and clears it. The manager still confirms a difference with their own note and never on their own shift; the manager PIN at the counter (Q02, decision D3) is not built. `staff_my_shift` gives `{shift, recent, months}`: the shift not closed, the last 10 and the worked days of the month per store.

#### `public.manager_counter_qr`, `public.manager_confirm_shift` and `public.manager_close_shift`

```sql
public.manager_counter_qr(p_store uuid, p_rotate boolean DEFAULT false)
returns jsonb
```

```sql
public.manager_confirm_shift(p_shift uuid, p_note text)
returns jsonb
```

```sql
public.manager_close_shift(p_shift uuid, p_clock_out_at timestamp with time zone, p_counted_cash numeric, p_note text)
returns jsonb
```

- **Status:** built (step 8).
- **Who may call:** an owner or manager whose scope holds the store (`42501` otherwise, the same for an unknown shift).
- **Notes:** the counter code `{store_id, version, token, rotated}` to print (rotating retires the printed one). Confirming a difference needs a note (1–200) and closes the shift with who and when (`own_shift` for one's own, `not_awaiting_confirmation` for an open one, a replay once closed). Closing a forgotten shift takes the clock-out time (after the clock-in, not in the future: `clock_out_invalid`), the count and a note (`not_open`, `own_shift`).

#### `public.manager_shifts`, `public.manager_worked_days` and `public.manager_day_reconciliation`

```sql
public.manager_shifts(p_store uuid, p_from date, p_to date)
returns jsonb
```

```sql
public.manager_worked_days(p_store uuid, p_month date)
returns jsonb
```

```sql
public.manager_day_reconciliation(p_store uuid, p_date date)
returns jsonb
```

- **Status:** built (step 8).
- **Who may call:** an owner or manager whose scope holds the store (`42501` otherwise).
- **Notes:** the shifts between two business dates (at most 63 days, `22023` otherwise) with the counts still open and awaiting confirmation. The worked days of the month of a date (S11): `{month, standard_days, standard_day_hours, people: [{user_id, name, hours, worked_days, days: [{date, hours, days}], open_shifts}]}`, a day being its recorded hours over the hours per day, at most 1. The day's reconciliation (acceptance criterion 6): `{revenue, by_method, online_confirmed, card, cash: {invoiced, expected, counted, difference}, shifts_open, shifts_awaiting_confirmation, paid_not_completed, cash_refund_owed, cancelled_cash, difference, matched}`. Each refund counts on the business day it is handed back (ADR-071: cash on the day of the drawer's shift, card and online on the store's day at the instant it succeeded): `revenue` and `by_method` are the day's native documents, the refund documents of earlier orders included, and `online_confirmed` takes off the confirmed online refunds that count on the day, so a refund of an earlier order changes neither that day nor the match of the day it is handed back. `cash_refund_owed` (since migration `refund_business_day`) is the cash still owed back for the day's cancelled paid orders, and `cancelled_cash` the net cash of cancelled orders in the day's drawers (taken for the day's cancelled orders less handed back on the day; the difference they cause is its opposite); like `paid_not_completed` they explain a difference and never change `matched`.

#### `public.staff_shift_reconciliation`

```sql
public.staff_shift_reconciliation(p_shift uuid)
returns jsonb
```

- **Status:** built (2026-11-28, migration `shift_reconciliation`).
- **Who may call:** the shift's person once their count is recorded (whatever their role); an owner or manager whose scope holds the shift's store, for another person's shift at any time (`42501` for anyone else and for an unknown shift; `22023` without an id).
- **Notes:** "Đối chiếu" (Q02 frame 1). Answers `{state: "ok", refusal: null, shift, reconciliation: {from, until, counted, opening_cash, cash_sales: {count, total}, cash_refunds: {count, total}, paid_outs: {count, total}, expected_cash, counted_cash, cash_difference, matched, not_in_drawer: {card: {count, total}, card_refunds: {count, total}, vietqr: {count, total}, vietqr_refunds: {count, total}, zalo_checkout: {count, total}}}}`: between the clock-in and the clock-out (or now for a shift still open), the cash payments and cash refunds the person recorded (a count of orders and the total; undone payments left out), the paid-outs (none are recorded yet: always 0), the expected cash (once counted, the figure the count was compared with; for an open shift the opening cash plus the sales less the refunds so far), the count, the difference, `matched` (null while open), and what is not in the drawer: the card payments and card refunds the person recorded and the store's VietQR and Zalo wallet payments settled in the window (reconciled with the provider in `manager_day_reconciliation`). `shift` is the shift as the caller may see it (`staff_my_shift`'s shape for its person, `manager_shifts`' for a manager reading another's). The count stays blind: while the person's own shift is open the answer is `{state: "refused", refusal: "count_required", shift, reconciliation: null}` with no expected figure in it, for a manager on their own shift too.

Tests: pgTAP `273_staff_shifts.sql`, `296_shift_reconciliation.sql`, rows in `120`, `121`, `03`, `47` and `170`.

### 3.28 The counter web app's sign-in (ADR-066)

The counter web app (ADR-064) signs people in with Zalo's web login through the Edge Function `counter-session` (section 5), which maps the Zalo identity to a member with the same `zalo_session_sign_in` and `zalo_session_pair` as the staff Mini App. Migration `counter_sign_in` adds what is new: the brand's Zalo App with its public id for the function, and the people Zalo verified but the roster refused (acceptance criterion 5), which owners and managers read and answer in Quản lý → Nhân sự (screen M02). The table `app.blocked_signins` is read by no API role; the Zalo user id never leaves the database. Tests: pgTAP `274_counter_sign_in.sql`, rows in `120` and `47`.

Two functions are for the `counter-session` Edge Function only: the service role may execute them, `authenticated` and `anon` get `42501`, and like the Zalo sign-in RPCs of section 3.10 they are not part of this page's check. `counter_session_app(p_brand_key text, p_tenant_id uuid DEFAULT NULL::uuid)` answers the Zalo App of a brand key as `zalo_session_app` does, with `external_id`, the public Zalo App id the authorise address and the token exchange name (two rows when the key is shared by two tenants; the function then refuses it as ambiguous). `counter_record_blocked_signin(p_zalo_app_id uuid, p_zalo_user_id text, p_display_name text DEFAULT NULL::text, p_device text DEFAULT NULL::text)` answers `{recorded}` after Zalo verified a person the roster refused: one row per Zalo identity counting the attempts, with the Zalo name and a short device line (at most 60 characters, else dropped); a dismissed or approved row is pending again at a new attempt; nothing for an identity bound to a member of the tenant; rows older than 30 days are removed and a tenant keeps at most 200 (`recorded: false` beyond; the sign-in is refused all the same); `22023` for an unknown app or a malformed user id.

#### `public.manager_blocked_signins`

```sql
public.manager_blocked_signins(p_tenant uuid)
returns jsonb
```

- **Status:** built (migration `counter_sign_in`).
- **Who may call:** an owner or manager of the tenant, whatever their store scope (`42501` otherwise).
- **Notes:** `{requests: [{id, display_name, device, attempts, first_at, last_at, status, decided_at, roster_id, version}]}`: the pending people seen in the last 7 days, newest first; never the Zalo user id.

#### `public.manager_dismiss_blocked_signin`

```sql
public.manager_dismiss_blocked_signin(p_request uuid, p_expected_version integer)
returns jsonb
```

- **Status:** built (migration `counter_sign_in`).
- **Who may call:** an owner or manager of the request's tenant (`42501` otherwise, the same for an unknown id).
- **Notes:** "Từ chối": `{state: "dismissed" | "conflict" | "refused", refusal, replayed, request}` with who and when; a repeat is a replay, another version a conflict, an approved row `not_pending`.

#### `public.manager_approve_blocked_signin`

```sql
public.manager_approve_blocked_signin(p_request uuid, p_expected_version integer, p_display_name text, p_role tenant_role, p_store_ids uuid[])
returns jsonb
```

- **Status:** built (migration `counter_sign_in`).
- **Who may call:** an owner or manager of the request's tenant, adding within their own store scope (the rules of `add_staff`, section 3.11: `staff` or `manager`, never `owner`, `22023`; stores outside the scope `42501`).
- **Notes:** "Thêm vào danh sách": adds the person to the roster as `invited` and answers `{state: "approved", request, roster_id, pairing_code, pairing_code_minutes: 10}`, the one-time code of `issue_pairing_code` the person types at their next sign-in (with the staff notice); `conflict` for another version, `not_pending` once decided.

### 3.29 Online payment (ADR-067, ADR-068)

Migration `online_payments` adds the providers a brand (or a store, for a VietQR account of its own) switches on, the provider side of each online attempt, the one settlement of verified provider news, the manager queue for money that is never applied, and the payment job; migration `payment_exception_readers` (2026-11-28) gives the queue's reader the status `resolved`, the resolver's name and the receiving account. The Edge Functions are in section 5 (`checkout-order`, `checkout-webhook`, `bank-webhook`, `payments-job`); the provider adapters are `packages/payments`. Tests: pgTAP `290_online_payments.sql`, `302_payment_exception_readers.sql`, rows in `03`, `47`, `120`, `121`; end to end, `counter:e2e/vietqr` opens the counter's VietQR through the real `checkout-order` on the local stack.

Eight functions are for the payment Edge Functions only: the service role may execute them, `authenticated` and `anon` get `42501`, and they are not part of this page's check. Each takes or answers JSON:

- `checkout_begin(p_request jsonb)`: `{user_id, order_id, method, idempotency_key, for}` (`for` `customer` or `counter`; the counter takes `vietqr` only) → `{state: "pending", replayed, resumed, payment: {id, order_id, method, amount, reference, expires_at, mode, platform_order_id}, provider: {id, brand_id, store_id, method, adapter, mode, secret_name, settings, app_id}, order: {store_name, lines: [{id, amount}]}}` or `{state: "refused", refusal, payment: null}` with `unknown_order` (not the caller's order, or not a store the staff member works at), `order_cancelled`, `already_paid`, `provider_off`, `not_awaiting_payment`, `method_differs`, `too_many_attempts`, `attempt_pending`, `not_payable`, `not_pending`. The same key answers the same attempt; a pending attempt of the method is resumed under a new key with its reference; a new attempt expires with the order's payment window (the store's window at the counter). `22023` for a malformed request.
- `checkout_link(p_request jsonb)`: `{user_id, order_id, payment_id, platform_order_id, for}` → `{state: "linked" | "refused", refusal}` (`unknown_payment`, `not_pending`): Zalo's order id of `createOrder` or of the bank-transfer popup, kept while the attempt is pending.
- `checkout_provider(p_provider uuid)`: a provider row by its id (the last segment of the `bank-webhook` URL), off rows included, or null.
- `checkout_app_provider(p_app_id text)`: the Checkout SDK row of the brand whose customer Mini App has this id, or null (none, or two tenants with the same id).
- `checkout_settle(p_request jsonb)`: `{provider_id, provider_ref, amount, success, reason?, reference?, candidates?, platform_order_id?, payment_id?, source: "webhook" | "requery"}` → `{outcome: "confirmed" | "failed" | "exception" | "replayed" | "ignored" | "refused", reason?, refund_due?, payment_id?, order_id?, order_status?, exception_id?}`. The rules are ADR-068's: unique per provider transaction (serialised), the attempt by payment id, exact reference or exactly one candidate of the same provider; the exact amount of a pending attempt in time for an unpaid order pays and accepts it; another amount (`amount_differs`), an expired or settled attempt or a VietQR after its window or for a cancelled order (`late`), a paid order (`duplicate`), a reference nobody issued (`unknown_reference`) go to the manager queue; a transfer without a reference is ignored.
- `checkout_job_claim(p_ticket uuid)` → boolean: claims a ticket of the minute job once.
- `checkout_job_work(p_limit integer DEFAULT 20)` → `{requery: [{payment_id, reference, amount, platform_order_id, provider}], refunds: [{refund_id, amount, provider_ref, provider_refund_id, description, provider}], reports: [{payment_id, platform_order_id, provider}]}`; it first moves the due wallet refunds of cancelled orders to `pending` (an event by the system).
- `checkout_job_note(p_request jsonb)`: `{kind: "requery", payment_id}`, `{kind: "refund", refund_id, provider_refund_id?, error?}` (next try after 5 minutes times the tries, at most 2 hours, 20 tries) or `{kind: "report", payment_id, ok, error?}` (5 tries) → `{state: "noted"}`.

Refunds are settled with `checkout_refund_confirm` (section 3.27). The minute job is `app.checkout_tick` (expires attempts; while enabled, posts one ticket at a time to `payments-job`), scheduled by `app.enable_checkout_jobs(<payments-job URL or null>, <cron>)` and removed by `app.disable_checkout_jobs()`, for `postgres` only.

#### `public.checkout_set_provider`

```sql
public.checkout_set_provider(p_request jsonb)
returns jsonb
```

- **Status:** built (migration `online_payments`).
- **Who may call:** an owner whose scope holds every store of the brand (`42501` otherwise, a manager or a store-limited owner included).
- **Notes:** `{brand, store?, method: "zalo_checkout" | "vietqr", adapter?, mode: "off" | "sandbox" | "live", secret_name, settings}`; the Checkout SDK is per brand (`adapter` `zalo_checkout`, `secret_name` `ZALO_CHECKOUT_KEY_<BRAND>`, `settings` `{wallet_method?}` one of `ZALOPAY`, `MOMO`, `VNPAY`, `ATM`, `CC`, `PAYME_CC`, `PAYME_ATM`); a VietQR per brand or per store (`adapter` `sepay` or `mock`, `secret_name` `PAYMENT_BANK_<NAME>`, `settings` `{bank_bin, bank_name, account_number, account_name, reference_prefix}`, the account name in capitals without accents as banks print it, the prefix 2–4 capitals); a mock never live; any other setting `22023`. Answers `{state: "saved" | "unchanged", provider, webhook_path}` (`bank-webhook/<id>` for a VietQR). Each change is logged in `payment_provider_changes` with before and after; the stores' `payment_methods` follow at once (each online method exactly while its provider is on).

#### `public.counter_payment_methods`

```sql
public.counter_payment_methods(p_store uuid)
returns jsonb
```

- **Status:** built (migration `online_payments`).
- **Who may call:** an owner, manager or staff member of the store (`42501` otherwise).
- **Notes:** `{methods: ["zalo_checkout"?, "vietqr"?], vietqr_mode}`: the online methods whose provider is on at the store, whether or not it takes orders in the app; the counter shows its VietQR tab with it.

#### `public.manager_payment_exceptions`

```sql
public.manager_payment_exceptions(p_store uuid, p_status text DEFAULT 'open'::text, p_limit integer DEFAULT 50)
returns jsonb
```

- **Status:** built (migration `online_payments`).
- **Who may call:** an owner or manager of the store (`42501` otherwise); exceptions of a brand-wide account only for those with every store.
- **Notes:** `{open, exceptions: [{id, reason, method, amount, expected_amount, reference, order_id, order_no, source, received_at, status, resolved_at, resolved_by, resolved_by_name, resolution_note, account: {scope, bank_name, account_tail}}]}`, newest first, at most 200; `p_status` `open`, `refunded`, `dismissed`, `resolved` (both resolutions in one list under one limit) or null for all (`22023` otherwise, also for another case or an empty text); `open` counts the open ones whatever the filter. `resolved_by_name` is the roster's name of whoever resolved it, else the name of their Zalo sign-in in the tenant (so an owner, never on the roster, is named), null while open or when no name is known. `account` is the account that received the money: `scope` `store` (a store's own VietQR account) or `brand` (the brand-wide one, and every wallet), and for a VietQR its bank's name and the last 4 characters of its number as they were when the money arrived (from `payment_provider_changes`), null for a wallet. Holds no payer name or account, no account name and no full account number. Since migration `payment_exception_readers`; every earlier field and refusal is unchanged.

#### `public.manager_resolve_payment_exception`

```sql
public.manager_resolve_payment_exception(p_exception uuid, p_resolution text, p_note text)
returns jsonb
```

- **Status:** built (migration `online_payments`).
- **Who may call:** an owner or manager of the exception's store (`42501` otherwise, the same for an unknown id).
- **Notes:** `refunded` (handed back outside the app) or `dismissed`, with a note of 1–200 characters on one line (`22023`); `{state, replayed, refusal}`, the same resolution again a replay, another one `already_resolved`; logged on the order with who and the amount.

### 3.30 E-invoices and company invoices (ADR-069, ADR-070)

Migration `einvoices` adds the e-invoice provider a brand (or a store with a tax code of its own) switches on, one record per document the provider is asked to make (the sale invoice of a paid order "made from a cash register", the company invoice that replaces it, and the adjustment or cancellation a refund or an undone payment needs), the company invoice requests of C18 and Q01 with the customers' saved companies, and the e-invoice job. A paid order is queued by a trigger, never by a client; the job fixes every amount when it takes a document. The Edge Function is `einvoice-job` (section 5); the adapters are `packages/einvoice`. Migration `einvoice_pill_holding_document` (2026-11-28) makes the pill follow the document that holds the order back. Tests: pgTAP `291_einvoices.sql`, `292_company_invoices.sql`, `303_einvoice_pill_holding_document.sql`, rows in `03`, `26`, `31`, `47`, `120`, `121`, `170`, `280`.

Three functions are for `einvoice-job` only: the service role may execute them, `authenticated` and `anon` get `42501`, and they are not part of this page's check:

- `einvoice_job_claim(p_ticket uuid)` → boolean: claims a ticket of the minute job once.
- `einvoice_job_work(p_limit integer DEFAULT 10)` → `{invoices: [{invoice_id, claim, kind, action, reason, query_first, amount, currency, sold_at, order: {id, display_no, business_date, store_name}, lines: [{name, quantity, unit_price, amount}], payment_methods, buyer: {tax_code, company_name, address, email} | null, original: {invoice_id, provider_ref, invoice_no, series, issued_at, amount} | null, provider: {id, brand_id, store_id, adapter, mode, secret_name, settings}}], emails: [{request_id, to, company_name, tax_code, order_display_no, store_name, invoice}]}`: up to `p_limit` documents (at most 50) whose provider is on, each claimed for 5 minutes and counted as an attempt (`query_first` from the second), sale invoices first, a company invoice once its sale invoice is issued, a correction once nothing of its order is on its way; a document with nothing to send that never reached the provider is settled without being listed; then up to `p_limit` company invoice emails, claimed for 5 minutes.
- `einvoice_job_result(p_request jsonb)`: `{kind: "invoice", invoice_id, claim, outcome: "issued", provider_ref, action?, amount?, invoice_no?, series?, lookup_code?, lookup_url? (https), tax_authority_code?, emailed?}`, `{..., outcome: "not_found"}` (asked again, never made, nothing to send) or `{..., outcome: "failed", error_class}` (`timeout`, `unavailable`, `rate_limited`, `rejected_auth`, `not_configured`, `unknown` retried after 1, 2, 4 … minutes, at most an hour, 10 times; `rejected_data`, `rejected_duplicate`, `unsupported` given up at once; any other class is kept as `unknown`); or `{kind: "email", request_id, ok, error_class?}` (`timeout`, `unavailable`, `rejected`, `no_mailer`, `unknown`; 5 tries). Answers `{state, next_attempt_at, gave_up}`, or `{state: "stale"}` under a lapsed or another claim (nothing changes). Giving up raises `einvoice_failed`. `22023` for a malformed result or an unknown document.

The minute job is `app.einvoice_tick` (while enabled and work waits, posts one ticket at a time to `einvoice-job`), scheduled by `app.enable_einvoice_jobs(<einvoice-job URL>, <cron>)` and removed by `app.disable_einvoice_jobs()`, for `postgres` only.

#### `public.einvoice_set_provider`

```sql
public.einvoice_set_provider(p_request jsonb)
returns jsonb
```

- **Status:** built (migration `einvoices`).
- **Who may call:** an owner whose scope holds every store of the brand (`42501` otherwise, a manager or a store-limited owner included).
- **Notes:** `{brand, store?, adapter?: "mock", mode: "off" | "sandbox" | "live", secret_name, settings: {seller_tax_code, template, series, vat_rate}}`: the secret's name `EINVOICE_KEY_<NAME>` (a name shaped like a pasted value is `22023`), the seller's tax code (10 digits or 10-3), template `1` (VAT invoice, `vat_rate` `0`, `5`, `8` or `10`) or `2` (sales invoice, `vat_rate` `none`), the six-character series of a cash register (`^[CK][0-9]{2}M[A-Z0-9]{2}$`); the mock never live; any other setting `22023`. Answers `{state: "saved" | "unchanged", provider}`. Each change is logged in `einvoice_provider_changes` with before and after; a store row overrides the brand's.

#### `public.customer_invoice_status`

```sql
public.customer_invoice_status(p_order uuid)
returns jsonb
```

- **Status:** built (migration `einvoices`).
- **Who may call:** a customer session (`42501` otherwise).
- **Notes:** C18 and C14: `{order_id, display_no, paid_at, total, eligible, refusal, window_days, last_day, request, einvoice}`: whether a company invoice can be asked for now, else the first refusal of `already_requested`, `einvoice_off`, `not_paid`, `refunded`, `nothing_to_invoice`, `window_passed`; the last day of the window (`YYYY-MM-DD`, the payment's local date plus the store's `company_invoice_days`); the request already made (as `customer_request_invoice` answers it); the order's e-invoice as the counter's pill shows it. Another customer's order or an unknown id answers `{eligible: false, refusal: "unknown_order", request: null, einvoice: null}` and nothing else.

#### `public.customer_request_invoice`

```sql
public.customer_request_invoice(p_request jsonb)
returns jsonb
```

- **Status:** built (migration `einvoices`).
- **Who may call:** a customer session (`42501` otherwise).
- **Notes:** C18 "Xin hóa đơn công ty": `{request_id, order, company: {tax_code, company_name, address, email} | saved_company, save?}` (exactly one of `company` and `saved_company`; `22023` otherwise). In order: `rate_limited` with `retry_at` (10 calls an hour per customer, 1,000 per tenant, then an hour's wait); `unknown_order`; `unknown_company` (a saved company that is not the caller's); the same `request_id` again answers the first request with `replayed: true`, or `request_conflict` when its company differs; `already_requested` (with the request), `einvoice_off`, `not_paid`, `refunded`, `nothing_to_invoice`, `window_passed` (with `last_day`); `invalid` with `fields` (`tax_code`, `company_name`, `address`, `email`). The tax code is trimmed, 10 digits or 10-3 (13 bare digits gain the hyphen); the name 1–200 and the address 1–300 characters on one line, without control characters or `< > { }`; the email at most 254 characters (local part 64), no leading, trailing or double dot. Answers `{state: "received", replayed, request: {id, order_id, source, status, tax_code, company_name, address, email, requested_at, issued_at, emailed_at, invoice}, saved}`; `save: true` keeps the company (at most 10 per customer; `saved` says whether it was kept). The company invoice replaces the sale invoice once that one is issued; the request then reads `issuing`, `issued`, `emailed`, or `failed` / `cancelled`.

#### `public.customer_saved_companies`

```sql
public.customer_saved_companies()
returns jsonb
```

- **Status:** built (migration `einvoices`).
- **Who may call:** a customer session (`42501` otherwise).
- **Notes:** `{companies: [{id, tax_code, company_name, address, email, updated_at}]}`, the most recently used first; nothing of anyone else.

#### `public.customer_delete_saved_company`

```sql
public.customer_delete_saved_company(p_company uuid)
returns jsonb
```

- **Status:** built (migration `einvoices`).
- **Who may call:** a customer session (`42501` otherwise).
- **Notes:** `{state: "deleted"}`, or `{state: "refused", refusal: "unknown_company"}` for another customer's or an unknown id. A request made with the company stays.

#### `public.counter_request_invoice`

```sql
public.counter_request_invoice(p_order uuid, p_request jsonb)
returns jsonb
```

- **Status:** built (migration `einvoices`).
- **Who may call:** an owner, manager or staff member of the order's store (`42501` otherwise, the same for an unknown order).
- **Notes:** Q01's company row for a counter order: `{request_id, company: {tax_code, company_name, address, email}}` with the checks and refusals of `customer_request_invoice` (no saved companies, no rate limit), and `not_counter_order` for an order of the app (its customer asks in the app). Recorded with who keyed it.

#### `public.counter_order_einvoice`

```sql
public.counter_order_einvoice(p_order uuid)
returns jsonb
```

- **Status:** built (migration `einvoices`).
- **Who may call:** an owner, manager or staff member of the order's store (`42501` otherwise, the same for an unknown order).
- **Notes:** the pill of Q01: `{order_id, state, invoice: {id, kind, state, mode, invoice_no, series, lookup_code, lookup_url, tax_authority_code, amount, issued_at}, replacing, corrections_pending, attempts, next_attempt_at, request}`; `state` is `pending` ("Đang xuất…"), `issued` ("Đã xuất"), `retrying` ("Chưa xuất được. Hệ thống tự thử lại, đơn vẫn hoàn tất."), `failed` (given up), `cancelled`, `off` (no provider) or `none` (nothing to invoice). Until a valid invoice is issued, the state, `invoice`, `attempts` and `next_attempt_at` are those of the sale or company invoice that holds the order back: one the job gave up on first, then one it will try again, then the newest on its way; so a company invoice asked while the sale invoice fails reads `retrying` or `failed` with the sale invoice (which `manager_retry_einvoice` sends again), never `pending` (migration `einvoice_pill_holding_document`, pgTAP `303_einvoice_pill_holding_document.sql`). `customer_invoice_status` answers the same pill.

#### `public.manager_einvoices`

```sql
public.manager_einvoices(p_store uuid, p_filter text DEFAULT 'failing'::text, p_limit integer DEFAULT 50)
returns jsonb
```

- **Status:** built (migration `einvoices`).
- **Who may call:** an owner or manager of the store (`42501` otherwise).
- **Notes:** `{failing, gave_up, pending, emails_failing, invoices: [{id, kind, state, invoice_no, …, order_id, display_no, business_date, reason, attempts, last_error_class, last_attempt_at, next_attempt_at, gave_up_at, queued_at, request_status}]}`, newest attempt first, at most 200; `p_filter` `failing`, `pending` or `all` (`22023` otherwise). Error classes only, never a buyer's data. Giving up also raises the alert `einvoice_failed`.

#### `public.manager_retry_einvoice`

```sql
public.manager_retry_einvoice(p_invoice uuid)
returns jsonb
```

- **Status:** built (migration `einvoices`).
- **Who may call:** an owner or manager of the document's store (`42501` otherwise, the same for an unknown id).
- **Notes:** a failed document is queued again with a fresh round of 10 attempts (`{state: "queued"}`); the next attempt still asks the provider first. `{state, refusal: "not_failed"}` for any other state.

### 3.31 The customer's notifications inbox (C12, ADR-073)

Migration `customer_inbox` (2026-11-29) adds C12 "Thông báo": the notifications of a customer's Zalo login in `app.customer_inbox`, written only by triggers on the events that exist (the order's `order_events`: ready or brought to the table, a payment, a cancellation by the shop or the system, a refund; the stamp ledger: stamps added, a card complete; a promotion of the customer outbox once delivered) and by `app.customer_inbox_offer` for a campaign; the marketing switch "Nhận tin ưu đãi qua Zalo"; 90 days of retention (the hourly pg_cron job `customer-inbox-purge`). The same order trigger queues the paid messages of the plan through the customer outbox (migration `order_cancel_refund_messages`): `order_cancelled` for a member's paid order cancelled by the shop, five minutes on and replaced by a refund in that time, and `order_refunded` with the amount and the day, except cash handed back at the counter. Migration `weekly_promotion_cap` adds `channel_policies.max_per_week` (a rolling 7 days; 2 for Zalo promotions, held by a floor constraint). Tests: pgTAP `307_customer_inbox_writers.sql`, `308_customer_inbox_reader.sql`, `309_weekly_promotion_cap.sql`, rows in `47`, `120`, `170`.

An item as the reader answers it: `{id, cursor, kind, topic, created_at, read_at, target, order_id, order, reward_name, params, title, line}`. `kind` is `order_ready`, `order_receipt`, `order_cancelled`, `order_refunded` (topic `orders`, target `order`: C06), `stamp`, `reward` (topic `offers`, target `stamps`: C07) or `offer` (topic `offers`, target `offers`). `order` is the customer's own order as it is now (`{display_no, type, table_label, status, payment_status, total, pickup_at, cancel_reason, first_item, items}`), null for the other kinds; `reward_name` is the brand's stamp reward for `stamp` and `reward`; `params` are count-only facts: `order_type`; `amount` and `method` (a receipt or a refund); `reason`, `refund_due` and `by` (a cancellation: `staff` or `system`); `refunded_on` (`YYYY-MM-DD`, the store's day); `added`, `stamps`, `left`, `per` and `rewards` (stamps); `offer` (`birthday`, `win_back` or `campaign`) and `inactive_days`. `title` and `line` are a campaign's text (offers only). Never a phone, a name or an address.

#### `public.customer_inbox`

```sql
public.customer_inbox(p_filter text DEFAULT 'all'::text, p_before bigint DEFAULT NULL::bigint)
returns jsonb
```

- **Status:** built (C12, migration `customer_inbox`); called by `apps/zalo-customer` (ordering build).
- **Who may call:** a customer session, a visitor's included (`42501` otherwise).
- **Bad input:** a filter other than `all`, `orders` or `offers`, or a cursor below 1, is `22023`.
- **Notes:** the caller's own items of the last 90 days, newest first, 20 a page: `{filter, items, next_before, unread, unread_by_topic: {orders, offers}, marketing: {member, consent, weekly_cap}}`. `next_before` is the cursor of the next page (the 20th item's), null on the last; `unread` counts every unread item, whatever the filter. `marketing` is the switch's state: whether the login joined with a phone (only a member can consent), whether the marketing consent is active, and the weekly cap the policy in force applies (2). A read: it writes nothing.

#### `public.customer_inbox_unread`

```sql
public.customer_inbox_unread()
returns jsonb
```

- **Status:** built (C12); called by C01's bell and Tôi.
- **Who may call:** a customer session (`42501` otherwise).
- **Notes:** `{unread}`: how many of the caller's items of the last 90 days are unread.

#### `public.customer_inbox_read`

```sql
public.customer_inbox_read(p_ids uuid[] DEFAULT NULL::uuid[])
returns jsonb
```

- **Status:** built (C12); called when a row is opened.
- **Who may call:** a customer session (`42501` otherwise).
- **Bad input:** an empty list, a list holding null or more than 100 ids is `22023`.
- **Notes:** marks the caller's own unread items read now: those named, or every unread item with null. `{state: "read", refusal: null, marked, unread}`; an id of another customer, another brand's or tenant's, an unknown id or an item already read changes nothing and is not counted, so ids cannot be probed (a read item keeps its first `read_at`). `rate_limited` with `retry_at` after 120 calls of a customer (10,000 of a tenant) in 15 minutes. There is no mark-unread.

#### `public.customer_start_marketing`

```sql
public.customer_start_marketing(p_policy_version text, p_screen_version text, p_shown_at timestamp with time zone)
returns jsonb
```

- **Status:** built (C12 "Nhận tin ưu đãi qua Zalo", GA-064); called by the switch after the opt-in sheet.
- **Who may call:** a joined customer session (`42501` for a visitor and every other caller, as `customer_stop_marketing`).
- **Bad input:** versions that are not 1 to 40 of `a-z`, `0-9`, `.` and `-`, or a `p_shown_at` more than 5 minutes after the call or more than a day before it, are `22023`.
- **Notes:** records the `marketing` consent (`consent_records`, channel `mini_app`) with its evidence: `screen_version` (the opt-in text's version, `inbox-optin-1`), `shown_at`, `accepted_at`, the Zalo App, `source` `inbox_switch` and the `weekly_cap` promised. Answers `{state: "started", refusal: null, marketing_consent: true, started_at, replayed}`; an active consent of the same version is a replay (no new record), another version replaces it. Refusals: `policy_outdated` (a privacy notice version the tenant has not published) and `rate_limited` (10 calls of a customer, 1,000 of a tenant in 15 minutes, with `retry_at`), each with `marketing_consent`. Stopping is [`customer_stop_marketing`](#publiccustomer_stop_marketing). Every promotion needs this consent at enqueue and again when it is sent, and goes on Zalo at most twice in a rolling 7 days (`weekly_cap`).

The internal writers are for the server only (no API role): `app.customer_inbox_add` (one item per login and event), `app.customer_inbox_offer(tenant, login, key, title, line, at)` (a campaign's item for a login whose customer gave the marketing consent; null otherwise; `22023` for a malformed key or text) and `app.purge_customer_inbox(at, limit)`.

### 3.32 The customer's offers and promo codes (C13, ADR-074)

Migrations `native_offers`, `voucher_orders`, `voucher_data_rights`, `voucher_link_deferred` and `voucher_order_cascade` (2026-11-29) add C13 "Ưu đãi của tôi": the native offers of a brand in `coupons` (its menu items, a percent cap, a weekly window on the store's wall clock; the approval rule and the legal cap as for every reward), a customer's vouchers in `offer_vouchers` (available, held by one open order, used, void; ending at the end of their last day), the promo codes that issue them in `promo_codes` (a keyed hash, never the text; a valid window, a total and a per-login limit; the guessing lock of `app.code_attempts`), and one voucher on an order through `customer_check_cart` and `customer_place_order` (`voucher`, section 3.27). Tests: pgTAP `310_offer_codes.sql`, `311_voucher_pricing.sql`, `312_voucher_state_transitions.sql`, `313_voucher_day_reconciliation.sql`, rows in `03`, `47`, `120`, `121`, `170`; `jobs:integration/ordering-concurrency`.

A voucher as the reader answers it: `{id, coupon_id, name, description, kind, percent, amount, max_amount, min_bill, items, excluded, window, per_customer, source, state, issued_at, expires_at, last_day, starts_on, used_at, open_now, order}`. `kind` is `free_item`, `free_upgrade`, `percent_off` or `amount_off`; `items` and `excluded` are the names of the menu items it gives or discounts and of those it never discounts (none for the whole basket; an item archived by "Xóa món" is left out, except that a voucher whose every reward item is archived still names them, so its card says what it gave); `window` is `{days (ISO weekdays, 1 Monday … 7 Sunday), from, to ("HH:MM", from inclusive, to exclusive)}` or null; `per_customer` 1 reads "Áp dụng 1 lần cho mỗi khách"; `state` is `usable`, `held` (on an open order), `used`, `expired` (its last day or the offer's passed, or the offer retired) or `unavailable` (the offer switched off, before its first day, `starts_on`, or every reward item it names archived by "Xóa món", which placement refuses as `voucher_unavailable`); `last_day` is the last day it is valid (`YYYY-MM-DD`); `open_now` says whether its window is open now at the store asked for (null without a store); `order` is the order holding or that used it, `{id, display_no, status}`.

#### `public.customer_offers`

```sql
public.customer_offers(p_store text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (C13, migration `native_offers`); called by `apps/zalo-customer` (ordering build).
- **Who may call:** a customer session, a visitor's included (`42501` otherwise).
- **Bad input:** a store that is not a store of the caller's app is `22023`.
- **Notes:** the caller's offers in the app's brand: `{now, card: {enabled, reward_name, stamps_per_reward, stamps}, rewards: [{id, status: "available" | "used", issued_at, used_at, order}], vouchers}`. The stamp card's rewards are the available ones and those used in the last 90 days; the vouchers are not void, held ones always, the others until 90 days after their use or end, at most 100, usable first, then held, unavailable, used and expired. Another customer's or tenant's vouchers are never listed. A read: it writes nothing.

#### `public.customer_claim_code`

```sql
public.customer_claim_code(p_code text)
returns jsonb
```

- **Status:** built (C13 "Nhập mã ưu đãi · Áp dụng", GA-067); called by C13's code field.
- **Who may call:** a customer session (`42501` otherwise).
- **Bad input:** a code over 64 characters is `22023`.
- **Notes:** claims a promo code of the caller's app's brand. The code is read without its spaces and hyphens and in upper case (4 to 32 ASCII letters and digits; a Vietnamese mark is not a code) and found by its keyed hash under the code's row lock. Answers `{state: "claimed", refusal: null, replayed, voucher, retry_at: null, minutes: null}` or `{state: "refused", refusal, replayed: false, voucher: null, retry_at, minutes}`. Refusals: `invalid` for an unknown, malformed, foreign (another brand's or tenant's), not yet or no longer valid, used-up (its total limit) or switched-off code, or one of an offer that is off or ended, always the same answer, each one miss of the guessing lock; `locked` while the caller (10 misses in 15 minutes) or the tenant (1,000) is locked, with when it ends and the whole minutes left (the miss that locks answers `locked` too, and raises `code_guessing_lockout` for the owners and managers); `used` past the code's limit per login or the offer's per customer when no voucher the code gave is still live. A second claim of a code whose voucher is still live answers that voucher with `replayed: true`. A claim issues one voucher (`source: "code"`) and counts one claim of the code.

The internal functions are for the server only (no API role): `app.promo_code_create(coupon, code, label, starts_at, ends_at, total_limit, per_login_limit)` (a code of a native offer; `22023` for a loyalty reward or a malformed code, `23505` when the brand has it; S13 wraps it: [`manager_create_promo_code`](#publicmanager_create_promo_code)), `app.offer_voucher_issue(coupon, login, source, promo_code, at)`, `app.order_voucher_terms(voucher, login, brand, store, priced, at)` (the voucher's refusals in their order, else the discount), `app.order_voucher_discount(coupon, lines)` (the reward kinds' pricing), `app.vouchers_on_cancel` and `app.vouchers_on_completion` (from `app.order_after_cancel` and `app.order_after_completion`), `app.coupon_window_open(coupon, timezone, at)` and `app.promo_code_normalize(code)`.

### 3.33 The managers' offers (S13, ADR-075)

Migration `manager_offers` (2026-11-29) adds S13 "Ưu đãi" (`/quan-ly/uu-dai` in the counter web app; GA-134, GA-135): owners and managers with every store list a brand's native offers (section 3.32) with their state, usage and codes, save drafts, switch approved offers on and off, and make promo codes; only an owner with every store approves a draft. The approval rule is the catalogue's (`app.guard_coupon_terms`), unchanged: decision K9/D6 (a manager approving) is the owner's. Every write is rate limited through `app.code_attempts` (every call counts): `manager_offer_write` 60 a caller and 600 a tenant in 15 minutes for drafts, switches and approvals, `manager_promo_code` 20 and 200 for codes, each then locked for 15 minutes. Tests: pgTAP `314_manager_offers_access.sql`, `315_manager_offer_drafts.sql`, `316_manager_offer_states.sql`, `317_manager_promo_codes.sql`, rows in `47`, `120`, `170`; `counter:integration/manager-offers`; `counter:e2e/offers-managers`.

An offer as S13 answers it: `{id, name, description, kind, percent, amount, max_amount, min_bill, items, excluded, window, valid_from, valid_until, valid_days, per_customer, stores, status, state, started, created_at, created_by_name, approved_at, approved_by_name, usage, codes, codes_total}`. `items` and `excluded` are `[{id, name}]` of the brand's menu; `window` is `{days, from, to}` as in section 3.32, or null; `stores` is `[{id, name}]`, or null for every store of the brand; `status` is the catalogue's (`draft`, `approved`, `active`, `retired`); `state` is what the page groups by on the tenant's day: `expired` (retired, or past `valid_until`, whatever the status), `draft` (waiting for the owner), `running` (active) or `off` (approved and switched off); `started` is false while a running offer's `valid_from` is ahead. `created_by_name` and `approved_by_name` are the roster's name, else the person's Zalo sign-in's in the tenant (an owner is named too), null when none is known. `usage` is `{issued, available, held, used, used_week, holders}`: vouchers not void, live and available, held by an open order, used, used since Monday 00:00 of the tenant's week, and the customers holding a live or held one. `codes` are the newest 50: `{id, label, starts_at, ends_at, total_limit, per_login_limit, claimed, active, state, created_at}` with `state` `off`, `ended`, `used_up`, `scheduled` or `live` at the instant; never the code nor its hash; `codes_total` counts them all.

A refused write answers `{state: "refused", refusal, field, replayed: false, retry_at, …}`: `field` names the field of the body the form marks (null for a refusal about the whole offer), `retry_at` says when a rate limit ends.

#### `public.manager_offers`

```sql
public.manager_offers(p_store uuid)
returns jsonb
```

- **Status:** built (S13, migration `manager_offers`); called by `apps/counter` (Quản lý → Ưu đãi).
- **Who may call:** an owner or a manager with every store of the store's tenant (`42501` otherwise, an unknown store too: a manager of some stores, staff, a viewer, another tenant, a customer).
- **Bad input:** a store of no brand is `22023`.
- **Notes:** the native offers of the brand that holds the store: `{now, today, brand: {id, name}, may_approve, cap_percent, weekly_cap, counts: {running, draft, off, expired}, stores, menu, offers}`. `may_approve` is true for an owner with every store; `cap_percent` is the legal cap today (50); `weekly_cap` the promotional Zalo messages a customer gets at most in 7 days (2, the channel policy's); `stores` the brand's stores and `menu` its items that are neither restricted nor archived by "Xóa món" (`[{id, name, category}]`), the form's choices; `offers` running first, then drafts, off and expired, newest first, at most 200 (the counts cover them all). A loyalty programme's rewards are not listed (the web edits them). A read: it writes nothing.

#### `public.manager_create_offer`

```sql
public.manager_create_offer(p_store uuid, p_offer jsonb)
returns jsonb
```

- **Status:** built (S13 "+ Tạo ưu đãi mới", GA-135); called by the draft form.
- **Who may call:** an owner or a manager with every store (`42501` otherwise).
- **Bad input:** a body that is not a JSON object, without a `request_id` (a UUID), or a store of no brand, is `22023`.
- **Notes:** saves a draft of the store's brand: `{request_id, kind, name, description, percent, max_amount, amount, min_bill, items, excluded, valid_from, valid_until, valid_days, per_customer, window: {days, from, to}, stores}`. Always a draft, whoever saves it (the owner approves it with [`manager_approve_offer`](#publicmanager_approve_offer)). Only the kind's own fields are read: `percent` (1 to 100, at most the legal cap) and an optional `max_amount` for `percent_off`; `amount` for `amount_off`, at most the cap times `min_bill`, which must be above 0; `items` (1 to 50 of the brand's menu; required for `free_item` and `free_upgrade`, none for a discount of the whole order) and, for a discount, `excluded` (up to 100, never one of `items`). Amounts are whole đồng up to 100,000,000; `name` 1 to 120 characters on one line; `description` up to 500 (line breaks allowed); `valid_from` and `valid_until` days (`YYYY-MM-DD`; the last day today or later and not before the first); `valid_days` 1 to 365 (30 when absent); `per_customer` 1 to 100 or null; `window` 1 to 7 distinct ISO days with `from` (`HH:MM`) before `to` (`HH:MM` or `24:00`); `stores` 1 to 50 of the brand's, or null for every store. Answers `{state: "created", refusal: null, field: null, replayed, retry_at: null, offer}`; the same `request_id` again answers the first draft with `replayed: true`. Refusals, the first problem in the form's order: `invalid` (the field's value), `cap` (`percent` or `amount`), `min_bill_required`, `items_required`, `not_in_menu` (`items`, `excluded`: an item of another brand, unknown, or archived by "Xóa món"; any other writer that names an archived item in an offer gets 22023 from the coupons' trigger), `overlap` (`excluded`), `dates` (`valid_until`), `not_in_brand` (`stores`), `rate_limited` with `retry_at`.

#### `public.manager_switch_offer`

```sql
public.manager_switch_offer(p_offer uuid, p_on boolean)
returns jsonb
```

- **Status:** built (S13's switch); called by the card's switch (switching off asks first on the page).
- **Who may call:** an owner or a manager with every store of the offer's tenant (`42501` otherwise, an unknown offer too).
- **Bad input:** a loyalty programme's reward, or `p_on` null, is `22023`.
- **Notes:** turns an approved native offer on (`running`: customers see it, claim its codes and use their vouchers) or off (`off`: customers keep their vouchers, unusable until it is on again; its codes answer `invalid`). Answers `{state, refusal: null, field: null, replayed, retry_at: null, offer}`; the state it has already is a replay. Refusals: `needs_approval` (a draft), `expired` (past its last day or retired), `rate_limited` with `retry_at`. Switching never records an approval: the owner's stays.

#### `public.manager_approve_offer`

```sql
public.manager_approve_offer(p_offer uuid)
returns jsonb
```

- **Status:** built (S13 "Duyệt"); called by the owner's card of a draft.
- **Who may call:** an owner with every store of the offer's tenant (`42501` for everyone else, a manager with every store included, and for an unknown offer).
- **Bad input:** a loyalty programme's reward is `22023`.
- **Notes:** a draft becomes approved and stays off (`state: "off"`), switched on afterwards with [`manager_switch_offer`](#publicmanager_switch_offer); `app.guard_coupon_terms` records the owner and the time (`approved_by_name`, `approved_at`). An offer already approved answers its state with `replayed: true`. Refusals: `expired`, `rate_limited` with `retry_at`. A manager's later change of an approved offer's terms through the catalogue sends it back to draft, as before.

#### `public.manager_create_promo_code`

```sql
public.manager_create_promo_code(p_offer uuid, p_code jsonb)
returns jsonb
```

- **Status:** built (S13 "Tạo mã", GA-067); called by the codes dialog of a card.
- **Who may call:** an owner or a manager with every store of the offer's tenant (`42501` otherwise, an unknown offer too).
- **Bad input:** a loyalty programme's reward, or a body that is not a JSON object, is `22023`.
- **Notes:** makes a promo code of a native offer that has not expired (a draft's or an offer's that is off works once it runs): `{code, label, starts_at, ends_at, total_limit, per_login_limit}`. `code` is optional: 4 to 32 ASCII letters and digits once spaces and hyphens are taken out and the letters put in upper case, as customers type it (section 3.32); without one the server makes 8 characters drawn uniformly from 31 that cannot be mistaken for one another (A to Z without I, L, O; 2 to 9). `label` 1 to 80 characters on one line (managers only see it); `starts_at` and `ends_at` ISO instants with their offset, the end after now and after the start; `total_limit` 1 to 1,000,000 or null; `per_login_limit` 1 to 100 (1 when absent). Answers `{state: "created", refusal: null, field: null, replayed: false, retry_at: null, code, promo}`: **the only answer that ever holds the code**, kept from then on as its keyed hash (`app.promo_code_create`); `promo` is the code as the list shows it. Refusals `{…, code: null, promo: null}`: `invalid` (`code`, `label`, `starts_at`, `ends_at`, `total_limit`, `per_login_limit`), `dates` (`ends_at`), `duplicate` (`code`: the brand has it, in whatever spelling), `expired` (the offer), `rate_limited` with `retry_at`.

The internal functions are for the server only (no API role): `app.manager_offers(store, at)`, `app.manager_create_offer(store, offer, at)`, `app.manager_switch_offer(offer, on, at)`, `app.manager_approve_offer(offer, at)` and `app.manager_create_promo_code(offer, code, at)` behind the RPCs, with `app.store_offer_brand(store)`, `app.manager_offer_state(coupon, day)`, `app.manager_offer_json(coupon, at)`, `app.manager_promo_code_json(code, at)`, `app.offer_person_name(tenant, user)`, `app.promo_code_generate()`, the refusal builders `app.offer_refused` and `app.promo_code_refused`, and the readers of a body `app.offer_input_whole`, `app.offer_input_date`, `app.offer_input_instant` and `app.offer_input_uuids`.

### 3.34 The customer's Tôi: store information, favourites and feedback (C08, ADR-076)

Migrations `store_customer_info`, `customer_favourites_feedback` and `customer_me_data_rights` (2026-11-29; the owner's plan, phase 2: "Màn Tôi đầy đủ (C08)"; GA-047 to GA-056, GA-060, GA-079; issue #338) add what C08 "Tôi" (`/tai-khoan` in the customer Mini App, ordering build) needs besides the rows that exist (order history, member code, company invoices, requests, notifications, data):

- **The store's information** (`store_customer_info`, one row per store): the phone customers may call (kept as E.164; the app shows it with "Sao chép số", never a call link), the shop's Wi-Fi (name and password, at most 64 characters each; C08's Wi-Fi sheet and C16's offline card) and the seller's information of the Mini App agreement 5.5 (`/thong-tin-nguoi-ban`: legal name, registration or tax number, registered address, each falling back in the app to the tenant's name and the store's address). Owners and managers of the store read and save it on the counter (Quản lý → Cửa hàng, `/quan-ly/cua-hang`) and the web (Cài đặt → Cửa hàng, "Thông tin cho khách trong ứng dụng" per store); customers read it only in [`customer_home`](#publiccustomer_home), for the stores of their app's brand. No API role reads the table.
- **Favourites** (C19 "Món yêu thích", `/mon-yeu-thich`; the star on C03): at most 50 menu items a Zalo login, of the app's brand, the most recently starred first; prices come from the store's menu (`customer_menu`), never from here.
- **Feedback** (C18 "Góp ý cho quán", `/gop-y`): a text of 1 to 500 characters (line breaks kept), an optional rating 1 to 5 and an optional order of the customer's at the store; at most 3 a login in any 24 hours; new → read (an owner or manager opened it) → answered (with the answer the customer reads in C18; final). Owners and managers of the store read and answer it on the counter (Quản lý → Góp ý, `/quan-ly/gop-y`); no answer ever names the customer. Kept 180 days (the hourly pg_cron job `customer-feedback-purge`).
- **Booking a table** (C08 "Đặt bàn trước", `/dat-ban`) uses the requests of section 3.27 with no new table: [`customer_submit_request`](#publiccustomer_submit_request) with `kind` `booking`, listed with [`customer_requests`](#publiccustomer_requests-and-publiccustomer_cancel_request) and answered in the managers' requests inbox (M01) with its proposals and the customer's acceptance; `customer_home` names the minutes the store promises to answer in (`booking.answer_minutes`).
- **Data rights:** the favourites and the feedback are in the customer's copy (`customer_export_data`: `favourites`, `feedback`), counted by the deletion of the account (`customer_delete_account`: `favourites`, `feedback`) and in the owner's DSR export (`dsr_export`: `favourites`, `feedback`); both go with the login (foreign keys on delete cascade), so `dsr_delete` removes them too.

Every write is rate limited through `app.code_attempts` (every call counts, then 15 minutes locked): `customer_favourite` 60 a login and 10,000 a tenant, `customer_feedback` 20 a login and 2,000 a store, `manager_store_info` 30 a caller and 300 a store, `manager_feedback_answer` 60 a caller and 600 a store, each in 15 minutes. Tests: pgTAP `318_store_customer_info.sql`, `319_customer_favourites.sql`, `320_customer_feedback.sql`, `321_customer_me_data_rights.sql`, rows in `03`, `47`, `120`, `121`, `170` and the export keys of `161`, `250`, `280`.

A feedback as the customer reads it: `{id, store, status, text, rating, order_no, created_at, read_at, answer, answered_at}`: `store` is the store's link key, `status` `new`, `read` or `answered`, `order_no` the order's number (`#007`) or null, `answer` the store's answer once answered. As a manager reads it, it adds `{version, order_id, read_by_name, answered_by_name}` (the names are the roster's, else the person's Zalo sign-in in the tenant); never who the customer is. Text and answers are plain text: every screen shows them as text.

#### `public.customer_favourites`

```sql
public.customer_favourites()
returns jsonb
```

- **Status:** built (C08, migration `customer_favourites_feedback`); called by `apps/zalo-customer` (C19 and the star on C03).
- **Who may call:** a customer session, a visitor's included (`42501` otherwise).
- **Notes:** the caller's own favourites: `{items: [{item_id, name, photo_path, shown, added_at}], count, max}`, the most recently starred first; `shown` is false for an item the brand hides or restricts since it was starred (it stays until the customer removes it); `max` is 50. No price. A read: it writes nothing.

#### `public.customer_set_favourite`

```sql
public.customer_set_favourite(p_item uuid, p_on boolean)
returns jsonb
```

- **Status:** built (C08); called by the star on C03 and C19.
- **Who may call:** a customer session, a visitor's included (`42501` otherwise).
- **Bad input:** a null item or state is `22023`.
- **Notes:** stars (`p_on` true) or unstars a menu item for the caller's login. Idempotent: starring a starred item or unstarring one that is not starred changes nothing. Answers `{state: "ok", refusal: null, retry_at: null, on, changed, count, max}`. Refusals `{state: "refused", refusal, retry_at, on: false, changed: false, count, max}`: `unknown_item` for any item the app's brand does not show (another brand's or tenant's, hidden, restricted, in a hidden category, unknown: one answer), `too_many` when the login has 50 already (unstarring makes room), `rate_limited` with `retry_at`. `count` is the login's count for `too_many` and null for the two other refusals (`on` is null for `rate_limited`). A login's calls are serialised, so two taps never pass the limit.

#### `public.customer_send_feedback`

```sql
public.customer_send_feedback(p_feedback jsonb)
returns jsonb
```

- **Status:** built (C18 "Gửi góp ý", GA-054); called by C18.
- **Who may call:** a customer session, a visitor's included (`42501` otherwise).
- **Bad input:** a body that is not `{request_id, store, text, rating, order}` (a UUID request id, a store and a text as strings, a rating as a number or null, an order as a UUID or null, nothing else), or a text over 2,000 characters, is `22023`.
- **Notes:** sends a store of the app's brand a feedback. In order: the same `request_id` again answers the first feedback with `replayed: true`, or `request_conflict` when its content differs (a login's calls are serialised); `store_unknown` (not a store of the app's brand); `rate_limited` with `retry_at`; `daily_limit` with `retry_at` (3 sent in the last 24 hours: the oldest of them plus 24 hours); `text_invalid` (the text, with CR LF read as LF, the spaces and line breaks around it dropped and composed as NFC, is not 1 to 500 characters or holds a control character other than the line break); `rating_invalid` (not a whole number from 1 to 5); `unknown_order` (another customer's, another store's or an unknown order alike). Answers `{state: "sent", refusal: null, retry_at: null, replayed, feedback}` with the feedback `new`, or `{state: "refused", refusal, retry_at, replayed: false, feedback: null}`.

#### `public.customer_my_feedback`

```sql
public.customer_my_feedback()
returns jsonb
```

- **Status:** built (C18); called by C18.
- **Who may call:** a customer session, a visitor's included (`42501` otherwise).
- **Notes:** the caller's own feedback, newest first, at most 20, each with its state and the store's answer: `{feedback, left_today, next_at, max_length}`. `left_today` is how many more may be sent now (of 3 in 24 hours); `next_at` when the next may, once none is left, else null; `max_length` is 500. A read: it writes nothing.

#### `public.manager_store_info`

```sql
public.manager_store_info(p_store uuid)
returns jsonb
```

- **Status:** built (C08); called by `apps/counter` (Quản lý → Cửa hàng) and `apps/web` (Cài đặt → Cửa hàng).
- **Who may call:** an owner or a manager whose scope holds the store (`42501` otherwise, an unknown store too: staff, viewers, another store's or tenant's members, customers).
- **Notes:** `{store: {id, code, name, pos_name, display_name, address}, brand, can_name_store, can_name_brand, entity_name, info: {contact_phone, wifi_name, wifi_password, seller_name, seller_registration_no, seller_address, updated_at}}`: every field, null when unset (`updated_at` null before the first save); `entity_name` is the tenant's name and `store.address` the store's, which the app shows when the seller's name or address is empty. `store.name` is the shown name, `pos_name` the iPOS one and `display_name` the owner's; `brand` and the two `can_name_*` flags feed the display names (section 3.38). A read: it writes nothing.

#### `public.manager_set_store_info`

```sql
public.manager_set_store_info(p_store uuid, p_info jsonb)
returns jsonb
```

- **Status:** built (C08 "Lưu"); called by the counter's and the web's store information forms.
- **Who may call:** an owner or a manager whose scope holds the store (`42501` otherwise, an unknown store too).
- **Bad input:** a body that is not an object, a key other than the six below, or a value that is not a text or null, is `22023`.
- **Notes:** saves `{contact_phone, wifi_name, wifi_password, seller_name, seller_registration_no, seller_address}`: a missing key keeps the saved value, an empty text or null clears it; the texts but the password are trimmed (spaces are kept in a password as typed). Answers `{state: "saved", refusal: null, field: null, retry_at: null, info}` (the phone as E.164), or `{state: "refused", refusal, field, retry_at, info: null}`: `invalid` with the field (a phone `app.loyalty_normalize_phone` cannot read or over 30 characters; a Wi-Fi name or password over 64 characters or with a control character; a password without a network name; a seller's name over 120 or an address over 200 characters or on several lines; a registration number that is not 1 to 30 letters, digits, spaces, dots, slashes and hyphens with a digit), `rate_limited` with `retry_at`. The last writer and the time are kept (`updated_by`, `updated_at`).

#### `public.manager_feedback`

```sql
public.manager_feedback(p_store uuid, p_status text DEFAULT NULL::text, p_limit integer DEFAULT 50)
returns jsonb
```

- **Status:** built (C08, GA-054); called by `apps/counter` (Quản lý → Góp ý, and its count on Quản lý).
- **Who may call:** an owner or a manager whose scope holds the store (`42501` otherwise, an unknown store too).
- **Bad input:** a status other than `open` or `answered`, or a limit outside 1 to 200, is `22023`.
- **Notes:** the store's feedback of the last 180 days as managers read it: the new first, then the read, then the answered, each newest first (`open`: new and read; `answered`; null: all), with `{feedback, new, open}` counting the new and the open ones. A read: it writes nothing.

#### `public.manager_read_feedback`

```sql
public.manager_read_feedback(p_feedback uuid)
returns jsonb
```

- **Status:** built (C08); called when a manager opens a feedback.
- **Who may call:** an owner or a manager whose scope holds the feedback's store (`42501` otherwise, an unknown id alike, so ids cannot be probed).
- **Notes:** a new feedback becomes `read` with who and when (`{state: "read", changed: true, feedback}`); a read or answered one is left as it is (`changed: false`), its first reader kept.

#### `public.manager_answer_feedback`

```sql
public.manager_answer_feedback(p_feedback uuid, p_answer text, p_expected_version integer)
returns jsonb
```

- **Status:** built (C08 "Gửi trả lời"); called by the counter's answer box.
- **Who may call:** an owner or a manager whose scope holds the feedback's store (`42501` otherwise, an unknown id alike).
- **Bad input:** a null version is `22023`.
- **Notes:** answers a new or read feedback with a text the customer reads in C18 (the feedback's rules: 1 to 500 characters, line breaks kept): it becomes `answered` (final) with who and when, read too when it was not. Answers `{state: "answered", refusal: null, retry_at: null, feedback}`; `{state: "conflict", feedback}` when `p_expected_version` is not the current one (someone read or answered it since; the page reads it again); refusals `{state: "refused", refusal, retry_at, feedback}`: `already_answered`, `answer_invalid`, `rate_limited` with `retry_at`.

The internal functions are for the server only (no API role): `app.manager_store_info(store)`, `app.manager_set_store_info(store, info, at)`, `app.customer_favourites()`, `app.customer_set_favourite(item, on, at)`, `app.customer_send_feedback(feedback, at)`, `app.customer_my_feedback(at)`, `app.manager_feedback(store, status, limit, at)`, `app.manager_read_feedback(feedback, at)` and `app.manager_answer_feedback(feedback, answer, version, at)` behind the RPCs, with `app.store_customer_info_json(store)`, `app.store_info_refused`, the checks `app.store_info_text_valid`, `app.store_wifi_password_valid`, `app.store_registration_no_valid` and `app.feedback_text`, `app.customer_login_brand(login)`, `app.customer_favourites_json(login)`, `app.customer_favourites_max()`, `app.customer_feedback_daily_max()`, `app.customer_feedback_retention()`, `app.feedback_json(feedback, for)`, `app.feedback_refused`, `app.manager_feedback_store(store)` and the purge `app.purge_customer_feedback(at, limit)`.

### 3.35 Delivery (ADR-078)

Customers order for delivery to an address in one of the store's zones; the store's own staff deliver and the customer pays the shipper, which the counter records ([deep-dives/online-ordering.md](deep-dives/online-ordering.md#8-delivery-as-built-2026-11-30), [deep-dives/native-till.md](deep-dives/native-till.md#23-delivery-built-2026-11-30)). Built in migrations `delivery_states`, `delivery_zones`, `delivery_orders` and `delivery_privacy` (20261130200000 to 20261130230000); pgTAP `323` to `326`. Delivery adds two functions and extends the answers of section 3.27:

- **`customer_menu`** answers `delivery: {offered, ordering, zones: [{id, name, area_names, fee, free_from, min_order, eta_minutes}]}`: `offered` when the store is native, takes orders, has `delivery` among its order types and `counter` among its payment methods (a delivery is paid at the door), and at least one active zone; `ordering` is the ordering state for delivery now (the rules of every type; no delivery booked for later); `zones` are the store's active zones in the owner's order (none when not offered). `p_order_type` may be `delivery`; items' `order_types` may hold it.
- **`customer_check_cart`** takes `type: "delivery"` with `delivery: {zone}` and answers `delivery_fee`, `total` (subtotal − discount + fee) and `delivery: {state: "no_zone" | "zone_not_served" | "below_minimum" | "ok", zone, fee, min_order, offered}` (null for another type).
- **`customer_place_order`** takes `type: "delivery"`, `payment: "counter"` (paid to the shipper), no `pickup_at` and no `table_token`, and `delivery: {zone, address, receiver_name, receiver_phone, note, policy_version}` (strings or null; another key, a non-UUID zone or a value over 1,000 characters is `22023`; a delivery object on another type is `22023`). The fee is the zone's, 0 from `free_from` on (the subtotal before discounts), never sent by the app; `expected_total` includes it. Refusals besides those of section 3.27: `payment_not_allowed` (another method), `pickup_time_invalid`, `table_not_for_takeaway`, `privacy_notice_missing` (the tenant has no published privacy notice), `policy_outdated` (`policy_version` is not the published one), `zone_not_served` (no zone, an unknown, inactive or another store's zone), `delivery_address_invalid` (1 to 200 characters on one line), `receiver_name_invalid` (1 to 60), `receiver_phone_invalid` (a Vietnamese mobile: `0xxxxxxxxx`, `84…`, `+84…` or `0084…` with spaces, dots, dashes or brackets; prefixes 3, 5, 7, 8, 9; kept in E.164), `delivery_note_invalid` (at most 100), `below_minimum` (with `min_order` and `subtotal`), and `price_changed` with `delivery_fee`. A delivery is accepted at once, numbered and `unpaid`.
- **The order JSON** (every answer) carries `delivery_fee` (0 for another type) and `delivery: {zone_id, zone_name, fee, eta_minutes, eta_at, out_for_delivery_at, failed_at, failed_reason, shipper}` (`shipper` `{id, name}` for the counter only; null for another type). The customer's own order (`customer_order`, the placement answer, `customer_export_data`) also carries `delivery_contact`: `{state: "visible", address, note, receiver_name, receiver_phone, visible_until}` until it is blanked, then `{state: "blanked"}`. `customer_orders` rows gain `delivery_zone` and `delivery_fee`. `status` may be `out_for_delivery` (open) or `delivery_failed` (terminal).
- **`counter_board`** counts `out_for_delivery` and `delivery_failed_today`, its `unpaid` and open orders include orders out for delivery, and its orders carry the zone, never an address or a phone.
- **`counter_order`** adds `delivery_contact`: null for another type; `{state: "visible", address, note, receiver_name, receiver_phone, visible_until}` while the order is open (`visible_until` null) and until 24 hours after it ended; `{state: "masked", receiver_name_hint, receiver_phone_hint}` (the initial, the last three digits) afterwards; `{state: "blanked"}` once purged (30 days after the end) or the customer's login was deleted.
- **`counter_order_act`**: `done` takes a delivery to `ready`; `complete` never ends a delivery (`not_allowed`); `cancel` takes `outside_delivery_area` for a delivery only (`22023` otherwise); `already_failed` for a failed delivery.
- **`counter_record_payment`** records a delivery's money while it is out for delivery and refuses a failed delivery (`delivery_failed`); the counter's VietQR (`checkout-order` for the counter) takes an order out for delivery.
- **`customer_inbox`** gains the kinds `order_out_for_delivery` (`eta_minutes`), `order_delivered` and `order_delivery_failed` (`reason`), topic `orders`, never with the address; a delivery writes no `order_ready`.

#### `public.counter_delivery_act`

```sql
public.counter_delivery_act(p_order uuid, p_action text, p_expected_version integer, p_reason text DEFAULT NULL::text, p_shipper uuid DEFAULT NULL::uuid)
returns jsonb
```

- **Status:** built (migration `delivery_orders`); called by the counter's delivery actions.
- **Who may call:** an owner, manager or staff member whose scope holds the order's store (`42501` otherwise, the same for an unknown order).
- **Bad input:** an unknown action, a missing or zero version, a reason on another step than `delivery_failed`, a shipper on another step than `out_for_delivery`, or a malformed reason is `22023`.
- **Notes:** `out_for_delivery` ("Bắt đầu giao": ready → out_for_delivery; `p_shipper` an active roster entry working at the store, else `shipper_unknown`; null names the caller's own roster entry, so the person who presses it is the shipper), `delivered` ("Đã giao": out_for_delivery → completed, once paid or partly refunded: `payment_required` otherwise; a refund made while it was out takes back its share of the stamps at completion; stamps, the voucher's use and the sale with its fee follow as for any completion), `delivery_failed` ("Giao không thành công": out_for_delivery → delivery_failed; `p_reason` `not_reachable`, `refused`, `address_wrong` or `other:<text>` of at most 100 characters on one line without a phone number; money taken at the door is owed back: a due refund of what is still held (reason "delivery failed: <code>", payment `refund_pending`), settled with `counter_refund` as a paid cancellation's; refused `payment_pending` while a transfer is still open; the reward or voucher the order used is given back; nothing is earned). Answers `{state: "ok" | "conflict" | "refused", refusal, replayed, order}`; the same target again is a replay; another version `conflict`; another order type `not_delivery`; anything else `not_allowed`, `already_cancelled`, `already_completed` or `already_failed`, changing nothing.

#### `public.counter_delivery_shippers`

```sql
public.counter_delivery_shippers(p_store uuid)
returns jsonb
```

- **Status:** built (migration `delivery_orders`); the counter's shipper picker.
- **Who may call:** an owner, manager or staff member whose scope holds the store (`42501` otherwise).
- **Notes:** `{store_id, me, shippers: [{id, name}]}`: the active roster entries working at the store by display name (no phone) and the caller's own entry (`me`, null for an owner without one), the default shipper.

Owners and managers whose scope holds the store write `delivery_zones` directly under RLS (section 4) and switch delivery on or off with `store_ordering_settings.order_types`. The internal functions are for the server only (no API role): `app.counter_delivery_act` and `app.counter_delivery_shippers` behind the RPCs, `app.delivery_zone_json`, `app.delivery_offered(store)`, `app.customer_delivery_json(store, at)`, `app.delivery_phone(text)`, `app.order_ended_at(order)`, `app.delivery_fee_for(zone, subtotal)`, `app.delivery_contact_json(order, for, at)`, `app.order_delivery_json(order, for, at)`, `app.delivery_failure_reasons()`, the purge `app.purge_delivery_contacts(at, limit)` (pg_cron `delivery-contacts-purge`, hourly) and the trigger `app.blank_delivery_contacts_of_login()`; `app.delivery_area_names_valid(names)` is the zones' CHECK.

### 3.36 The iPOS bill step (ADR-079)

At a store whose till is iPOS, the Mini App's orders are made at the counter and rung up on iPOS: staff close the bill there at once (a method such as "Thu khi giao", so the nightly sync receives it), type its number here with an optional photo, and only then may the order leave ([decisions.md ADR-079](decisions.md#adr-079--the-ipos-bill-step-app-orders-of-an-ipos-store-are-rung-up-on-ipos-leave-with-a-saved-bill-and-earn-on-the-phone-programme-once), [deep-dives/online-ordering.md](deep-dives/online-ordering.md#8a-the-ipos-bill-step-as-built-2026-12-01)). Built in migrations `till_bill_step`, `till_money` and `till_bill_reconcile` (20261201100000 to 20261201120000), with the review's fixes in `till_bill_review_fixes` (20261201130000); pgTAP `330` to `336`. The step changes these answers of sections 3.27 to 3.35:

- **`customer_menu`, `customer_menu_version`, `customer_check_cart`**: a store whose `till_mode` is `ipos` with `store_ordering_settings.till_bill = 'required'` takes orders like a native one. The ordering state answers `till_bill` (`off` | `required`) and, for such a store, `payment_methods` holds `counter` only.
- **`customer_place_order`**: at a store of the step every type is paid at the counter or the door (`payment: "counter"`, takeaway included, paid at the till when picked up); `zalo_checkout` and `vietqr` are `payment_not_allowed`. The order answers `till_bill_required: true`; the customer never reads the bill. The order is written under the store's rule at the moment of the insert: should an owner switch the step off (or the till to native) while it is being placed, an app order at a store whose till is iPOS without the step, or a takeaway paid at the counter at a native store, is refused at the insert (`55000`; placing again then answers the ordering state's refusal), never written as a native order.
- **`customer_order`** answers `stamps` for an order of the step: `{card: "phone", member, state, stamps}`, `state` `not_member`, `waiting` (until the order completes with its bill), `pending` (the bill's total differs: a manager decides), `held` (the nightly match flagged the bill), `credited`, `reversed` or `none`; null for any other order. The customer's timeline never shows the bill's steps (kind `till`).
- **The counter's order JSON** (`counter_board`, `counter_order`, every counter answer) carries `till_bill_required` and `till_bill`: null without the step, else `{required, state: "missing" | "saved" | "later", id, version (0 before the first save), bill_no, bill_total, order_total, difference, difference_reason, difference_note, photo (attached: true or false, never the path), captured_by, captured_by_name, captured_at, edited_by, edited_by_name, edited_at, later: {by, by_name, at, reason} | null, editable_until (the end of the business day), staff_may_edit, match_state, stamps}`. `counter_board` counts `till_bill_missing` (open orders of the step without a saved number, released ones included). Every write of a bill (a save or an edit, "Nhập sau", a manager's fix or check, a match that changes its state or invoice) moves the order's change cursor, so `counter_board` sends the order again, with its bill, to every counter polling the store; the order's `version` is kept. The counter's timeline shows the bill's steps as events of kind `till` (`till_bill_saved`, `till_bill_edited`, `till_bill_later`, `till_bill_fixed`, `till_bill_checked`, `till_bill_matched`, `till_bill_flagged`, `till_bill_stamps_confirmed`, `till_bill_stamps_reversed`; from the old number to the new, the bill's total, the reason or the match state).
- **`counter_order_act`**: `complete` of an order of the step is refused `till_bill_required` until its bill is saved or released; `start` takes an unpaid takeaway of the step; `cancel` is refused `till_payment_recorded` while money is recorded for iPOS. "Xong" (`done`) is never blocked.
- **`counter_delivery_act`**: `out_for_delivery` of an order of the step is refused `till_bill_required` until its bill is saved or released; `delivery_failed` is refused `till_payment_recorded` while money is recorded for iPOS (undo it with `counter_void_payment` first; the bill is voided on iPOS).
- **`counter_record_payment`**: for an order of the step, "Đã thu" takes `cash`, `card` or `transfer` (to the shop's own account), the order's full total, with no shift; it is recorded with `settled_in: "till"` and is never in a drawer. `transfer` for any other order is `22023`. `counter_void_payment` undoes a transfer settled at the till like cash.
- **`counter_refund`** refuses an order of the step `settled_at_till` (its money is refunded on iPOS); the counter's VietQR and the customer's online payment (`checkout-order`, `checkout_begin`) refuse it `settled_at_till`.
- **`staff_shift_reconciliation`** counts only the app's money in the drawer and lists the money the person recorded for iPOS bills as `not_in_drawer.till {count, total}`; the clock-out's expected cash leaves it out.
- **`manager_day_reconciliation`** never counts an order of the step as revenue and answers `till_bill {completed, waiting_ipos {count, total}, linked {count, net}, collected_for_ipos}`: the completed orders whose iPOS invoice the sync has not linked yet ("chờ iPOS"), those it linked with the iPOS net, and the money recorded for iPOS.
- **E-invoices**: an order of the step gets none from the app (iPOS issues it): `counter_order_einvoice` answers `state: "till"`, a company invoice (`customer_request_invoice`, `counter_request_invoice`, `customer_invoice_status`) is `invoice_by_till`.
- **Loyalty**: `app.reconcile_loyalty`, run after every sync, first runs `app.reconcile_order_bills` for the dates of its range that hold a bill (and adds `till_bills_matched`, `till_bills_flagged`, `till_bills_pending`, `till_bills_checked` to its counts then, also for a tenant without a running programme); an invoice linked to an app order's bill answers `already_earned` on paths A to D.

#### `public.set_store_till_bill`

```sql
public.set_store_till_bill(p_store uuid, p_mode text, p_source text DEFAULT NULL::text)
returns jsonb
```

- **Status:** built (migration `till_bill_step`); no screen yet.
- **Who may call:** an owner with every store (`42501` otherwise, the same for an unknown store).
- **Bad input:** a mode other than `off` or `required`, a source over 60 characters or on several lines, or `required` for a native store is `22023`.
- **Notes:** switches the bill step of a store whose till is iPOS; `p_source` names the iPOS order source staff choose for app orders (null for any). Creates the settings row when there is none. Orders already placed keep the step they were placed under. Answers `{store_id, till_mode, till_bill, till_source, ordering_enabled}`. `set_store_till_mode` to `native` turns the step off.

#### `public.counter_save_till_bill`

```sql
public.counter_save_till_bill(p_order uuid, p_bill_no text, p_total numeric, p_reason text DEFAULT NULL::text, p_note text DEFAULT NULL::text, p_photo jsonb DEFAULT NULL::jsonb, p_expected_version integer DEFAULT 0)
returns jsonb
```

- **Status:** built (migration `till_bill_step`); "Lưu hóa đơn" and "Sửa" on the counter's bill card.
- **Who may call:** an owner, manager or staff member whose scope holds the order's store (`42501` otherwise, the same for an unknown order). Staff save and edit until the end of the order's business day (`editable_until`), then only owners and managers (`manager_required`).
- **Bad input (`22023`):** a number that is not 1 to 20 digits or is zeros only; a total that is not a whole number of đồng from 0 to 100,000,000; a reason other than `ipos_price_stale`, `wrong_items`, `other`; a negative version; a photo that is not `{path, hash}` (the hash a lower-case hex SHA-256, the path at most 300 characters) or `{remove: true}`.
- **Notes:** the number as printed (leading zeros kept; matched without them). Within 1.000đ of the order's total no reason is needed and any reason or note sent is dropped; above it `reason_required`, then `note_required` (1 to 120 characters on one line without a phone number, else `note_invalid`), both answered with `difference`. `p_photo` null keeps the current photo; `{path, hash}` names an object uploaded to the place `counter_till_bill_photo_path` gave (`photo_missing` for another path or no object); `{remove: true}` detaches it. Idempotent: the same values again answer `saved` with `replayed: true`; otherwise `p_expected_version` must be the bill's version (0 before the first save) or the answer is `conflict` with the current bill. Other refusals: `not_till_bill`, `order_closed` (cancelled, failed), `bill_no_taken` (another order of the store's business day holds the number; with `taken_by {order_id, display_no, type}`), `bill_earned_elsewhere` (the order's stamps stand and another earn already holds the corrected number: a capture of the phone programme on its key or invoice, or a phone path's earn of its invoice; one sale earns once). Every save and edit is logged with the values before and after. A bill saved after the order completed (released with "Nhập sau") earns the order's stamps then; the match runs against the data already synced. Answers `{state: "saved" | "refused" | "conflict", refusal, replayed, bill, order}`.

#### `public.counter_till_bill_photo_path`

```sql
public.counter_till_bill_photo_path(p_order uuid)
returns jsonb
```

- **Status:** built (migration `till_bill_step`); "Chụp bill".
- **Who may call:** an owner, manager or staff member whose scope holds the order's store (`42501` otherwise, the same for an unknown order).
- **Notes:** `{state: "ok", photo: {bucket: "ops-<brand key>", path: "<tenant>/<store>/till-bill/<order>/<32 hex>.jpg", content_type: "image/jpeg", max_bytes: 1048576}}`, a fresh name each time; the counter uploads the JPEG there (`storage.from(bucket).upload(path, file)`), whose policy lets staff of the store write while the order is not cancelled, failed or awaiting an online payment, and sends `{path, hash}` with the save. Refusals `not_till_bill`, `order_closed`. Owners and managers of the store read the photo through a short signed link (`manager_till_bill_photo`); staff never read it back. The retention job deletes it after 30 days.

#### `public.counter_till_bill_later`

```sql
public.counter_till_bill_later(p_order uuid, p_reason text)
returns jsonb
```

- **Status:** built (migration `till_bill_step`); "Nhập sau".
- **Who may call:** members of the order's store (`42501` otherwise, the same for an unknown order); staff are refused `manager_required`: only an owner or manager of the store releases.
- **Bad input:** a reason that is not 1 to 200 characters on one line without a phone number is `22023`.
- **Notes:** lets an order of the step leave without its bill (iPOS down, a queue at the till), before it left (accepted, preparing, ready or serving; `order_closed` otherwise). The order keeps the chip "Chưa nhập iPOS" until a number is saved; the nightly match lists it `missing` if none ever is. A second call is a replay; `bill_saved` when a number is saved; `not_till_bill`. Logged. Answers `{state: "released" | "refused", refusal, replayed, bill, order}`.

#### `public.manager_till_bill_queue`

```sql
public.manager_till_bill_queue(p_store uuid, p_state text DEFAULT 'open'::text)
returns jsonb
```

- **Status:** built (migration `till_bill_reconcile`); Quản lý → "Hóa đơn cần đối chiếu".
- **Who may call:** an owner or manager whose scope holds the store (`42501` otherwise).
- **Bad input:** a state other than `open`, `checked`, `matched`, `pending`, `all` is `22023`.
- **Notes:** `{store_id, state, counts: {open, checked, matched, pending}, last_sync_at, items}`: `open` ("Cần xem", the badge) holds `not_found`, `amount_differs`, `voided`, `missing`, `not_voided` and `earned_elsewhere` (the order's stamps stand and another earn holds the same bill); `checked` ("Đã kiểm tra"); `matched` ("Khớp"). At most 200 items, newest business day first, each `{id, version, business_date, order: {id, display_no, type, status, placed_at, out_for_delivery_at, completed_at, total}, bill_no, bill_total, order_total, difference_reason, difference_note, photo, photo_removed, captured: {by, name, at} | null, edited, later (with reason), match_state, checked_state, matched_at, checked: {by, name, at, note} | null, invoice: {id, receipt_no, net_amount, status, sold_at, difference} | null, stamps}`. `last_sync_at` is the store's own last successful sync (`app.last_successful_sync`: a succeeded sales run that covered the store and reached its current business days; a run of another store of the account or a master-data run is not it), null before any.

#### `public.manager_till_bill_candidates`

```sql
public.manager_till_bill_candidates(p_bill uuid)
returns jsonb
```

- **Status:** built (migration `till_bill_reconcile`); "Gợi ý từ dữ liệu iPOS" in "Sửa số hóa đơn".
- **Who may call:** an owner or manager of the bill's store (`42501` otherwise, the same for an unknown bill).
- **Notes:** `{bill, window: {from, to}, source, candidates: [{invoice_id, receipt_no, sold_at, net_amount, source_name, linked_here, earned_elsewhere}]}` (`earned_elsewhere`: another earn already holds that invoice or its number, which the fix refuses while the order's stamps stand): the synced invoices of the store sold from 5 minutes before the order was placed to 40 minutes after it left (or was made), completed or edited, with a receipt number, a net within 1.000đ of the order's total, of the store's iPOS source for app orders when one is set, not linked to another bill; nearest in time first, at most 10. Read from data already synced, never from iPOS.

#### `public.manager_fix_till_bill`

```sql
public.manager_fix_till_bill(p_bill uuid, p_bill_no text, p_expected_version integer)
returns jsonb
```

- **Status:** built (migration `till_bill_reconcile`); "Lưu số mới".
- **Who may call:** an owner or manager of the bill's store (`42501` otherwise, the same for an unknown bill).
- **Bad input:** a malformed number (as for the save) or a missing or zero version is `22023`.
- **Notes:** gives the bill its right number, also a bill released with "Nhập sau" (its total then the order's); the match runs again at once against the data already synced; a completed order without stamps yet earns them. Logged with the old and the new number. The same number again is a replay; another version `conflict`; `bill_no_taken` (with `taken_by`); `bill_earned_elsewhere` (as for the save: "Đã kiểm tra" may take the order's stamps back first). Answers `{state: "fixed" | "refused" | "conflict", refusal, replayed, bill}` (`bill` as in the queue).

#### `public.manager_check_till_bill`

```sql
public.manager_check_till_bill(p_bill uuid, p_note text, p_stamps text DEFAULT NULL::text, p_expected_version integer DEFAULT NULL::integer)
returns jsonb
```

- **Status:** built (migration `till_bill_reconcile`); "Đã kiểm tra".
- **Who may call:** an owner or manager of the bill's store (`42501` otherwise, the same for an unknown bill).
- **Bad input (`22023`):** a note that is not 1 to 200 characters on one line without a phone number; `p_stamps` other than `confirm`, `reverse` or null; a missing or zero version.
- **Notes:** marks a flagged bill (`not_found`, `amount_differs`, `voided`, `missing`, `not_voided`, `earned_elsewhere`) checked with the note; it stays checked while the nightly match finds the same problem, another outcome reopens it. `p_stamps`: `confirm` credits stamps held or pending (`own_bill` for a manager who typed the bill, an owner may; `stamps_reversed` when they were reversed); `reverse` claws back what was earned (or rejects the capture); null leaves them. The same note again is a replay; another version `conflict`; `already_checked`, `nothing_to_check` (pending or matched), `no_stamps`. Logged. Answers `{state: "checked" | "refused" | "conflict", refusal, replayed, bill}`.

#### `public.manager_till_bill_photo`

```sql
public.manager_till_bill_photo(p_bill uuid)
returns jsonb
```

- **Status:** built (migration `till_bill_reconcile`); the photo in "Sửa số hóa đơn".
- **Who may call:** an owner or manager of the bill's store (`42501` otherwise, the same for an unknown bill).
- **Notes:** `{state: "ok", photo: {bucket, path, hash, signed_seconds: 60}}`; the counter asks Storage for a signed link of 60 seconds (the bucket's policy lets only the owners and managers of the order's store read it). Refusals `no_photo`, `photo_removed` (deleted after 30 days). The path is never in a log, an alert, a report or an export.

The internal functions are for the server only (no API role): `app.ordering_live(settings)`, `app.store_till_bill_required(store)`, `app.store_runs_orders(store)`, the trigger `app.orders_till_bill_flag()`, `app.till_bill_tolerance()`, `app.till_bill_no_valid(text)` and `app.till_bill_text_ok(text, max)` (also the table's CHECK helpers), `app.till_bill_day_end(store, date)`, `app.till_bill_released(order)`, `app.till_bill_values(bill)`, `app.till_bill_log(...)`, `app.till_bill_json(order, at)`, `app.till_bill_stamps_json(order)`, `app.till_bill_credit(order, actor, at)`, `app.till_bill_day_synced(store, date)`, `app.till_bill_match(bill, at)`, `app.till_bill_photo_name(order)`, `app.till_bill_bucket(order)`, `app.till_bill_problem_states()`, `app.till_bill_for_manager(bill, lock)`, `app.till_bill_item_json(bill, at)`, `app.reconcile_order_bills_range(tenant, from, to, at)` and the append-only triggers `app.keep_till_bill_events()` and `app.refuse_till_bill_events_truncate()`; `app.reconcile_order_bills(tenant, date, at)` is the service role's.

### 3.37 The bilingual menu and the menu editor (ADR-080)

The menu lives in this platform and only here: no sync or import ever writes over what a manager edits (the one-time import refuses a menu that has items), and the iPOS price is changed by hand on iPOS (the editor reminds, Design 2 screen 22). Every customer-facing menu text has a Vietnamese and an English field; the customer app shows the customer's language and falls back to Vietnamese field by field; the counter and the staff app always show Vietnamese ([decisions.md ADR-080](decisions.md#adr-080--the-menu-editor-and-the-bilingual-menu-one-call-per-save-with-a-version-english-beside-every-customer-text-archive-never-delete), [deep-dives/online-ordering.md](deep-dives/online-ordering.md#8b-the-bilingual-menu-and-the-menu-editor-as-built-2026-12-01)). Built in migrations `bilingual_menu`, `menu_editor` and `customer_language` (20261201200000 to 20261201220000); pgTAP `338` to `342`. Since `menu_editor` the six menu tables (`menu_categories`, `menu_items`, `menu_item_sizes`, `menu_option_groups`, `menu_options`, `menu_item_option_groups`) have no write policy and no write grant: the functions below are the only write path (the import and the trigger-written price log aside). The change touches these answers of sections 3.20, 3.27 and 3.34:

- **`customer_menu`**: each category answers `name_en`, `subtitle_vi`, `subtitle_en`, `tagline_vi`, `tagline_en`; each item `name_en` and `description_en`; each size `label_en`; each option group and option `name_en`; an English field is null when the menu has none. `labels` holds `best_seller`, `must_try` (new) and `new`. Items and groups hidden from the app (`in_app` false) and archived items never appear, not even in `unavailable_items`, which lists only items shown in the app that are sold out, not offered at the store or not offered for the type. `customer_menu_version` follows the same rule.
- **`counter_menu`** (and the Món tab) leaves archived items out; an item hidden from the app is still sold at the counter.
- **Placement** (`customer_place_order`, `customer_check_cart`, `counter_create_order`): `item_unavailable` also answers `removed_items`, the items gone from the menu: archived ("Xóa món"), for a customer an item or group hidden from the app, or a size that no longer exists (named by the size's id); `option_invalid` also answers `removed_options`, the options asked for that no longer exist. The cart check answers both lists always (empty when none).
- **Order lines** (every order answer, `order_lines_json`): `item_name_en` and `size_label_en` beside `item_name` and `size_label`, and `group_en` and `name_en` on each option, snapshotted at placement; null when the menu had no English text or the order is older than ADR-080 (the app then reads the Vietnamese field).
- **`customer_favourites`**: each item answers `name_en`; `shown` is false for an archived item or one hidden from the app; `customer_set_favourite` refuses such an item `unknown_item`.
- **`customer_wallet`** (the member read) and **`customer_home`** answer `language` (`follow_zalo`, `vi` or `en`); `customer_export_data` holds it under `login`.

Every save is one call in one transaction, under a lock per brand, idempotent and guarded by the version the editor read: the same request again answers its success state with `replayed: true` and writes nothing; any other request must name the current version (0 for a new row, whose id the editor makes) or the answer is `conflict` with the row as it stands. Texts are trimmed of spaces at both ends, an empty optional text is null, and every text is one line without a control or bidirectional character (`app.menu_text_valid`); markup is kept as text. Malformed input is `22023` before anything is looked up; a caller who may not act is `42501` (the same for an id of another tenant); business refusals are answered as data.

#### `public.manager_menu`

```sql
public.manager_menu(p_store uuid)
returns jsonb
```

- **Status:** built (migration `menu_editor`); Quản lý → "Thực đơn và giá" (the current page reads it; the Design 2 editor follows).
- **Who may call:** an owner or manager whose scope holds the store (`42501` otherwise, the same for an unknown store). Staff and viewers are refused.
- **Notes:** the whole menu of the brand of the store (`app.store_offer_brand`), in the order customers see: `{store_id, brand_id, can_edit, menu_version, groups, items, option_groups, archived_items, counts: {items, toppings}}`. `can_edit` is whether the caller may save (an owner or manager with every store of the brand). A group is `{id, brand_id, name, name_en, subtitle_vi, subtitle_en, tagline_vi, tagline_en, in_app, visible, sort_order, version, item_count}`; an item (not archived) `{id, brand_id, category_id, name, name_en, description, description_en, labels, photo_path, visible, in_app, counts_for_stamps, order_types, sizes: [{id, label, label_en, price, is_default, active}], option_group_ids, restricted, sort_order, version, archived_at, updated_at}`; a topping group `{id, brand_id, name, name_en, min_select, max_select, options: [{id, name, name_en, price, active, is_default}], item_ids, sort_order, version}`; an archived item `{id, category_id, name, name_en, archived_at, archived_by, archived_by_name}`. A store of no brand answers an empty menu with `brand_id` null. Writes nothing.

#### `public.manager_menu_price_log`

```sql
public.manager_menu_price_log(p_store uuid, p_before bigint DEFAULT NULL::bigint, p_limit integer DEFAULT 50)
returns jsonb
```

- **Status:** built (migration `menu_editor`); "Nhật ký giá" (screen 23).
- **Who may call:** an owner or manager whose scope holds the store (`42501` otherwise).
- **Bad input:** a limit outside 1 to 200 or a cursor below 1 is `22023`.
- **Notes:** `{store_id, brand_id, entries, next_before}`, newest first, before the id `p_before`; `next_before` is null at the end. An entry is `{id, kind, item_id, size_id, option_id, name, size_label, subject_name, old_price, new_price, changed_by, changed_by_name, changed_at}`: `kind` is `price` (old → new), `new_item` (an item's first prices, "món mới"), `new_size` ("thêm cỡ") or `new_option`; `name` and `size_label` are the item's name and the size's label as they were (`subject_name` for older rows and toppings).

#### `public.manager_save_menu_item`

```sql
public.manager_save_menu_item(p_item jsonb, p_expected_version integer)
returns jsonb
```

- **Status:** built (migration `menu_editor`); "Lưu" of the item editor, "Thêm món", "Đang bán", "Hiện trên ứng dụng", "Tính dấu", "Có topping" (screens 19 to 22).
- **Who may call:** an owner or manager whose scope holds every store of the brand (`42501` otherwise, staff and viewers included).
- **Bad input (`22023`):** anything but an object with exactly the keys `id`, `brand_id`, `category_id`, `name`, `name_en`, `description`, `description_en`, `labels`, `photo_path`, `visible`, `in_app`, `counts_for_stamps`, `order_types`, `sizes`, `option_group_ids`; a name that is empty or over 60 characters, an English name over 60; a description in either language over 200 characters or with a link or a phone number; a mark other than `best_seller`, `must_try`, `new` or one twice; a photo path that is not `<tenant>/<brand>/<uuid>.webp|jpg|png`; a switch that is not a boolean; no order type or an unknown one; no size or more than 10; a size that is not `{id, label, label_en, price, is_default}`; a label missing when there are several sizes, over 20 characters, or twice in any case; an English label without a label; a price that is not a whole number from 1 to 100,000,000; two default sizes; a topping group twice or more than 10; a version that is null or negative.
- **Notes:** writes the whole item. Sizes left out are deleted (old orders keep their names, the price log its rows), new ones added, changed ones updated; without a default the first size is the default. The price log's trigger writes one row per real price change with who and when (`price_changes` in the answer) and none for an unchanged price. A new item goes to the end of its group, an item moved to another group to the end of that group. A change of `option_group_ids` moves the version of each topping group whose link changed. Refusals: `item_unknown` (an id of another brand, or a version for an item that does not exist), `archived`, `group_unknown`, `option_group_unknown`, `size_unknown` (a size of another item), `restricted` (an alcohol item cannot be put on sale), `photo_missing` (a photo of another brand or never uploaded to `menu-photos`). Answers `{state: "saved" | "refused" | "conflict", refusal, replayed, item, price_changes, menu_version}`.

#### `public.manager_archive_menu_item`

```sql
public.manager_archive_menu_item(p_item uuid, p_expected_version integer)
returns jsonb
```

- **Status:** built (migration `menu_editor`); "Xóa món" (screen 26).
- **Who may call:** an owner or manager whose scope holds every store of the brand (`42501` otherwise, the same for an unknown item).
- **Bad input:** no item, or a version below 1, is `22023`.
- **Notes:** archives the item, never deletes it: it leaves the counter's order taking and Món tab, the customer menu, favourites and the editor's list (it is listed in `archived_items`), can no longer be ordered or saved; old orders, reports and the price log keep its names. It cannot be undone here. A second call is a replay; another version is `conflict`. Answers `{state: "archived" | "conflict", refusal, replayed, item, menu_version}`.

#### `public.manager_save_menu_group`

```sql
public.manager_save_menu_group(p_group jsonb, p_expected_version integer)
returns jsonb
```

- **Status:** built (migration `menu_editor`); "Lưu nhóm" and "Thêm nhóm" (screen 18).
- **Who may call:** an owner or manager whose scope holds every store of the brand (`42501` otherwise).
- **Bad input (`22023`):** anything but an object with exactly the keys `id`, `brand_id`, `name`, `name_en`, `subtitle_vi`, `subtitle_en`, `tagline_vi`, `tagline_en`, `in_app`, `visible`; an empty name, a name or English name over 40 characters, a subtitle over 60, a tagline over 120, a switch that is not a boolean, a negative or null version.
- **Notes:** `in_app` false hides the whole group from the customer app only; `visible` false hides it everywhere. A new group goes last. Refusal `group_unknown`. Answers `{state: "saved" | "refused" | "conflict", refusal, replayed, group, menu_version}`.

#### `public.manager_reorder_menu`

```sql
public.manager_reorder_menu(p_brand uuid, p_kind text, p_parent uuid, p_seen uuid[], p_order uuid[])
returns jsonb
```

- **Status:** built (migration `menu_editor`); drag and drop, the keyboard path and "Lên" / "Xuống" (screens 16 to 18, 24).
- **Who may call:** an owner or manager whose scope holds every store of the brand (`42501` otherwise).
- **Bad input (`22023`):** a kind other than `groups`, `items` or `options`; a parent given for groups or missing for items and options; lists that are not the same 1 to 500 ids, each once.
- **Notes:** puts the groups of the brand, the items of a group that are not archived, or the toppings of a topping group in `p_order`. `p_seen` is the order the editor read: it must still be the current one (`conflict` with the current order otherwise: an item added, archived or moved meanwhile), and the current order already being `p_order` is a replay. The order is its own version: no row's version moves. Refusal `parent_unknown`. Answers `{state: "reordered" | "refused" | "conflict", refusal, replayed, order, menu_version}`.

#### `public.manager_save_toppings`

```sql
public.manager_save_toppings(p_group jsonb, p_expected_version integer)
returns jsonb
```

- **Status:** built (migration `menu_editor`); the Topping tab and "Món có topping" (screens 24 and 25).
- **Who may call:** an owner or manager whose scope holds every store of the brand (`42501` otherwise).
- **Bad input (`22023`):** anything but an object with exactly the keys `id`, `brand_id`, `name`, `name_en`, `min_select`, `max_select`, `options`, `item_ids`; a name that is empty or over 40 characters; `min_select` outside 0 to 20, `max_select` ("Mỗi ly chọn tối đa") outside 1 to 20 or below `min_select`; more than 50 toppings, a topping that is not `{id, name, name_en, price, active}`, a topping name empty, over 40 or twice in any case, an amount that is not a whole number from 0 to 1,000,000; an item twice or more than 1,000 items; a negative or null version.
- **Notes:** toppings left out are deleted (old orders keep their names), new ones added, changed ones updated with one price log row per real change (`price_changes`); `active` is the topping's "Đang bán". `item_ids` is exactly the set of items (not archived) that offer the group; each item whose link changes moves its version. Refusals `group_unknown`, `option_unknown` (a topping of another group), `item_unknown` (not an item of the brand, or archived). Answers `{state: "saved" | "refused" | "conflict", refusal, replayed, toppings, price_changes, menu_version}`.

#### `public.customer_set_language`

```sql
public.customer_set_language(p_language text)
returns jsonb
```

- **Status:** built (migration `customer_language`); Tôi → Cài đặt → "Ngôn ngữ" (screen 28) when the customer app's screen follows.
- **Who may call:** a customer session, joined or not (`42501` otherwise).
- **Bad input:** anything but `follow_zalo`, `vi` or `en` is `22023`, before the session is read.
- **Notes:** keeps the language on the customer's own login of the brand's app; the same language again answers `changed: false` and writes nothing. Answers `{language, changed}`. Nothing is sent in English yet; the choice is kept for the messages that will read it.

The internal functions are for the server only (no API role): the text rules `app.menu_text_valid(text, max)` and `app.menu_description_valid(text)` (also the tables' CHECK helpers), the input helpers `app.menu_input_keys`, `app.menu_input_uuid`, `app.menu_input_text`, `app.menu_input_description`, `app.menu_input_bool`, `app.menu_input_whole`, `app.menu_input_uuids`, the reads `app.menu_labels_sorted`, `app.menu_item_state`, `app.menu_editor_item_json`, `app.menu_group_state`, `app.menu_editor_group_json`, `app.menu_toppings_state`, `app.menu_editor_toppings_json`, `app.menu_price_change_json`, `app.menu_price_changes_since`, the guard `app.menu_editor_brand(brand)` (the role rule and the brand's lock), `app.menu_save_answer(...)`, and `app.order_price_lines(store, brand, type, lines, at, for)`, whose last argument (`app` or `counter`) decides whether an item hidden from the app may be sold.

### 3.38 The owner's display names (ADR-081)

The owner names the brand and each store; every app, receipt and Zalo message shows those names, and the iPOS sync never overwrites them ([decisions.md ADR-081](decisions.md#adr-081--the-owners-display-names-of-the-brand-and-its-stores-kept-apart-from-the-ipos-names), [sync.md](sync.md#what-the-sync-owns-of-a-store)). Built in migration `display_names` (20261201250000). A store's name on iPOS stays in `stores.name`, which the sync writes on every run; the owner's name is `stores.display_name`, null until set, which no API role may write directly (section 4). The brand has one name, `brands.display_name`, which no sync or import writes; it is set, never cleared. The e-invoice seller and legal names are separate and unchanged (the provider's seller, `store_customer_info`'s seller, `tenants.name` as the legal entity).

Every read that shows a store's name to a customer, a member of staff or on paper answers the shown name, `app.store_name(store)`: the owner's display name, else the iPOS one. That covers `customer_home` and `customer_menu` (the stores of `app.customer_app_stores`), the customer's orders, wallet, stamp card, pending bills, counter claims, vouchers, redemptions and member code, the data export, the checkout answer and its refund description, the customer Zalo messages' `store_name`, the e-invoice job's store name and mail, the staff and counter sign-in's `stores` (`zalo_member_profile`, ordered by the shown name), the staff member lookup, the staff's loyalty requests and voucher checks, the managers' offers, `manager_store_info`, the owner alerts (`claim_next_message`'s `store_name`) and the daily digest. REST readers select the computed field `shown_name` (below). The web app's reports (`store_profiles`, `pack_fence`, the order of `loyalty_rail_flags`) and the sync keep the iPOS name.

- **`customer_home`** answers `brand_name`, the brand's display name.
- **`manager_store_info`** answers `store.pos_name` (the iPOS name), `store.display_name` (the owner's, null when unset), `brand` `{id, display_name}` (null for a store of no brand), `can_name_store` (the caller is an owner of the store) and `can_name_brand` (an owner with every store of the brand); `store.name` is the shown name.

Every change of either name, by any path (the two functions below, Cài đặt → Thương hiệu's table update), is one row of `display_name_changes` (section 4), written by a trigger.

#### `public.owner_set_store_name`

```sql
public.owner_set_store_name(p_store uuid, p_name text)
returns jsonb
```

- **Status:** built (migration `display_names`); called by `apps/counter` (Quản lý → Cửa hàng → Tên hiển thị).
- **Who may call:** an owner whose scope holds the store (`42501` otherwise, an unknown store too: managers, staff, viewers, customers, another tenant's owners).
- **Bad input:** a name that is not 1 to 80 characters on one line after trimming, or that holds a control, bidirectional or line-separator character, `<` or `>` (`app.display_name_valid`), is `22023`, before any lookup.
- **Notes:** sets the store's display name, trimmed and NFC; null or an empty text clears it, and the apps show the iPOS name again. The same name again answers `unchanged` and writes nothing. Answers `{state: "saved" | "unchanged", store: {id, name, pos_name, display_name}}`, `name` being the shown name.

#### `public.owner_set_brand_name`

```sql
public.owner_set_brand_name(p_brand uuid, p_name text)
returns jsonb
```

- **Status:** built (migration `display_names`); called by `apps/counter` (Quản lý → Cửa hàng → Tên hiển thị).
- **Who may call:** an owner whose scope holds every store of the brand (`42501` otherwise, an unknown brand too).
- **Bad input:** the same rule as the store's name, and an empty name: a brand keeps one (`22023`, before any lookup).
- **Notes:** sets `brands.display_name`, trimmed and NFC; the same name again answers `unchanged` and writes nothing. Answers `{state: "saved" | "unchanged", brand: {id, display_name}}`. Cài đặt → Thương hiệu in the web app still renames through the table (`brands_update_for_owners`); since ADR-081 that update is held to the same rule by the constraint `brands_display_name_plain` and logged the same way.

#### `public.shown_name`

```sql
public.shown_name(p_store stores)
returns text
```

- **Status:** built (migration `display_names`); a computed field of `stores` for REST readers: `select=id,name:shown_name&order=shown_name.asc` (the counter's store list for an owner with every store, the staff app's home and shift).
- **Who may call:** `authenticated`; it reads only the row it is given, which the `stores` policies already let the caller read.
- **Notes:** `app.store_name`: the owner's display name, else the iPOS name.

#### `public.tenant_brand_names`

```sql
public.tenant_brand_names()
returns TABLE(tenant_id uuid, brand_key text, display_name text)
```

- **Status:** built (migration `tenant_brand_names`, 20261201700000, pgTAP `353`). Called by `apps/web` (`src/data/supabase-row-source.ts`, the tenant's shown name), which reads the table `brands` as before on a database without the function (`PGRST202`).
- **Who may call:** `authenticated` only (`anon` and `service_role` are refused 42501). `security definer`, `stable`, empty `search_path`. Any member of a tenant, whatever the role (owner, manager, staff, viewer, publisher) and the store scope, reads the tenant's brands; a user with no membership, a customer and a call with no user get no row.
- **Notes:** the display names of the brands of every tenant the caller belongs to, ordered by tenant and brand key, and nothing else of a brand: the table keeps its one select policy (`brands_select_for_managers`), so its other columns (the stores a brand covers, who wrote it) stay with the owners and managers. Takes no argument, so no caller can name another tenant. Before it a viewer read no brand and the web named the tenant by `tenants.name`, the legal entity (follow-up E1 of the 2026-12-01 triage). Writes nothing.

#### `public.report_cashier_numbers`

```sql
public.report_cashier_numbers(p_tenant_id uuid)
returns TABLE(cashier_number integer, cashier_name text)
```

- **Status:** built (migration `report_cashier_numbers`, 20261201510000, pgTAP `351`; applied with `report_cashier_logins`, 20261201500000, whose function it drops, at the integration of 2026-12-01). Called by `apps/web` (`src/data/names.ts`), which numbers the logins itself over the shifts the member reads on a database without the function (`PGRST202`, remembered for the browser tab's session).
- **Who may call:** `authenticated` only (`anon` and `service_role` are refused 42501). `security definer`, `volatile`, empty `search_path`: it numbers over every shift of the tenant but answers only the logins used at the tenant's stores whose revenue the caller reads (`app.current_user_revenue_store_ids`: a data role in scope, staff only while the tenant shows them revenue); another tenant's members, publishers, customers and users with no membership get no row and number nothing.
- **Notes:** the web app's cashier labels "Thu ngân n" (the amendment of ADR-081 and its second review): each login of the tenant gets one number, once, in the order of its first shift (`opened_at`, then `id`) over every store of the tenant, after the highest number already given, and keeps it in `app.cashier_numbers` (append-only, the digest of the login folded to NFC, trimmed and lower case, never the login), so the owner and a member limited to some stores see one login under one number, and a backfilled store's older logins are numbered after the others instead of renumbering them. Answers each spelling of a login used at the caller's stores with its number, by number, at most 1,000 rows. Volatile, so PostgREST takes it by POST only: the tenant id travels in the body and the logins (e-mails today) only in the answer, never in a URL. A null tenant answers no row.

The internal functions are for the server only: `app.display_name_valid(text)` (also the CHECK of `stores.display_name` and `brands_display_name_plain`, executable by `authenticated` and `service_role` for that), `app.store_name(stores)` (the helper every read uses, executable by `authenticated` and `service_role` for `shown_name`), `app.store_names_json(stores)`, `app.owner_set_store_name(store, name)` and `app.owner_set_brand_name(brand, name)` behind the RPCs, the triggers `app.display_name_log()` and `app.display_name_changes_append_only()`, and, for the cashier numbers, `app.cashier_login_digest(text)` (executable by no API role) and the trigger `app.cashier_numbers_append_only()`.

### 3.39 Store connections (Cài đặt → Cửa hàng & kết nối, #296)

Built in migration `store_connections` (20261201751000, pgTAP `357`). The owner reads each store's connection and sync state, pauses or resumes its incremental schedule and asks for a finished business day to be synced again by the next nightly run. Every answer row is `app.store_connection_json(store)`: `{store_id, name (shown name), code, active, connector, account_position, account_status, incremental_sync, opening_hours_set, last_success: {kind: finished_at}, business_today, verified_days_14, resync_dates}`. The account is named only by its position among the tenant's accounts (by `created_at`, then `id`), never by its key or name; `last_success` holds the newest successful run per kind of the store itself or of its whole account; `business_today` is the store's open business day now, from its time zone and day start (`app.store_business_date`, ADR-007, as the sync assigns `business_date`), so a store whose day starts at 04:00 is still on yesterday at 02:00; `verified_days_14` counts matched `sync_checks` days among the 14 finished business days before it.

#### `public.owner_store_connections`

```sql
public.owner_store_connections(p_tenant_id uuid)
returns jsonb
```

- **Status:** built (migration `store_connections`); for the web's Cài đặt → Cửa hàng & kết nối.
- **Who may call:** an owner of the tenant (`42501` otherwise: managers, staff, viewers, another tenant's owners, a null tenant).
- **Notes:** an array of connection rows for the stores in the caller's owner scope, ordered by the shown name; an owner limited to some stores reads only those.

#### `public.owner_set_store_incremental_sync`

```sql
public.owner_set_store_incremental_sync(p_store_id uuid, p_enabled boolean)
returns jsonb
```

- **Status:** built (migration `store_connections`).
- **Who may call:** an owner whose scope holds the store (`42501` otherwise, an unknown store too).
- **Bad input:** a null `p_enabled` is `22004`.
- **Notes:** `false` writes `stores.settings` `incremental_sync: false`, `true` removes the key; `app.store_watched_for_sync` reads it, so the next scheduler tick follows. Answers the store's connection row.

#### `public.owner_request_store_resync`

```sql
public.owner_request_store_resync(p_store_id uuid, p_business_date date)
returns jsonb
```

- **Status:** built (migration `store_connections`); the nightly runner does not read the requests yet, so a request waits in `store_resync_requests` until it does.
- **Who may call:** an owner whose scope holds the store (`42501` otherwise).
- **Bad input:** a day that is not finished (the store's `business_today` or later, so before its day start the calendar's yesterday too) or older than 62 days is `22023`.
- **Notes:** one open request per store and day; asking again is a no-op. Answers the store's connection row with the open `resync_dates`.

The internal functions are for the server only (no API role): `app.store_connection_json(stores)`, `app.owner_store_connections(uuid)`, `app.owner_store_or_refuse(uuid)` (the owner-scope guard), `app.owner_set_store_incremental_sync(uuid, boolean)` and `app.owner_request_store_resync(uuid, date)`. The table `public.store_resync_requests` (RLS: the store's owners read; no API role writes) holds the requests.

### 3.40 Web ordering: guests of an ordering website (ADR-086)

Built in migrations `web_guest_ordering`, `web_guest_sign_in` and `web_guest_privacy_and_cleanup` (20261204100000 to 20261204100200; pgTAP `376_web_guest_schema.sql`, `377_web_guest_sign_in.sql`, `378_web_guest_ordering.sql`, `379_web_guest_abuse_and_privacy.sql`, rows in `47`, `120`, `170`, `344`). A brand's ordering website signs a guest in through the Edge Function `web-order-session` (section 5): a table guest after a valid table token (the table gate), a delivery or takeaway guest on a page of the brand while the store takes orders (the delivery gate). The guest is a customer login of channel `web` (`app.customer_logins.channel`), bound to the brand's web origin (`app.web_order_origins`) and to a device key, never joined (no member, no wallet, no phone kept on the login).

- **What a web guest may call:** the ordering functions only, the same as a Mini App customer: `customer_menu`, `customer_menu_version`, `customer_table`, `customer_call_staff`, `customer_check_cart`, `customer_place_order`, `customer_cancel_order`, `customer_order`, `customer_orders`, `customer_takeaway_slots`, `customer_set_language`, `customer_forget_my_contact`, `customer_ordering_legal` (the privacy notice and its version, 2D) and `customer_table_orders` (the table's tab, 2D′). They read `app.customer_ordering_session()`. Every member-only function (the wallet, stamps, rewards, offers, claims, feedback, the data export and the account deletion) keeps reading `app.customer_session()`, which admits only a Mini App login, so a web guest gets `42501` there (section 3.20). It reads no table directly: the row-level security of `orders` and the other tables does not name customers.
- **Gates at every write:** `customer_place_order` refuses a web guest's order when its type is no longer among the origin's modes (`mode_not_offered`), when the matching gate is missing, 12 hours old or (a table order) of another table (`gate_expired`), when a delivery guest already has an open delivery (`too_many_open_orders`), and when its device or (a delivery) the receiver's phone is blocked (`blocked`). `customer_call_staff` answers `{state: "refused", refusal: "gate_expired"}` for a web guest without a fresh table gate.
- **Table-token guesses:** `customer_table`, `customer_call_staff` and a table order try a web guest's token only when it holds a fresh table gate at a table of that store (`gate_expired` otherwise, and nothing is counted), and count its misses under the policy `web_table` (10 per guest and 50 per store in 15 minutes, then a 15-minute lock answered `rate_limited`), apart from the Mini App's `customer_table`. A guest costs nothing to mint, so a flood of web guesses can lock the store's web table entry for 15 minutes but never the Mini App's table QR, staff calls or table orders.
- **Per-table cap:** a web guest's table order paid at the counter is not held to the 3 open orders of one login; instead the table holds at most `store_ordering_settings.table_open_orders_max` (15 by default, 1 to 40) unpaid open orders from web guests at a time, counted under a lock per table; over it the refusal is `too_many_open_orders` with `table_open_orders_max`. A Mini App order is unchanged.
- **Channel:** `orders.channel` is `zalo` or `web` for a customer order (`source` stays `app`), null for a counter order; it stays when a guest is purged.
- **`customer_menu`** answers the store's `phone` (`store_customer_info.contact_phone`, null when unset) in `store`, for the web page's call button.
- **`table_qr_links`** answers, besides the Mini App link of each table, `web_link` (`<the brand's active table origin><its base_path>#/s/<store code>?t=<token>`, the base path `/` unless the site is served from a folder (migration `web_order_base_path`), the token in the fragment so it never reaches a server log or a Referer; null without such an origin), the store's `target` (`store_ordering_settings.table_qr_target`: `zalo`, `web` or `both`; `zalo` by default) and `web_missing` (`web_origin` when the brand has no active origin serving tables, else null).
- **Pranks across sessions:** when the counter cancels a web guest's order as `suspected_prank`, the order marks the guest's device and, for a delivery, the receiver's phone (as an HMAC under the tenant's key, never the number). The phone is marked even when the guest asked to forget its contact: such a cancellation blanks the contact only after the mark is written. Three marks of one key within 7 days block it for 30 days (`app.web_blocks`), whatever session or device comes next. The per-login block of section 3.27 stays as it was for the Mini App.
- **Housekeeping:** the pg_cron job `web-guests-expire` (hourly, minute 7) ends the sessions of guests whose newest gate is 24 hours old; `web-guests-purge` (daily, 03:23) deletes guests idle 30 days, Auth user and login (their orders stay as anonymous sales, their delivery contacts are blanked first), and minting rows, marks and ended blocks past their 30 or 31 days. Both are plain SQL, with no network request.
- **`app_capabilities`** lists `web_ordering` in `features`.

#### `public.customer_forget_my_contact`

```sql
public.customer_forget_my_contact()
returns jsonb
```

- **Status:** built (migration `web_guest_privacy_and_cleanup`); for the ordering website's "Quên thông tin giao hàng" and the Mini App alike.
- **Who may call:** a customer with an ordering session, a web guest or a Mini App login (`42501` otherwise).
- **Notes:** blanks the address, the receiver's name and phone and the note of the caller's own delivery orders that are closed (completed, cancelled, failed) at once, and marks those of its open orders (`order_deliveries.forget_on_close`) so they are blanked when the order closes; the shipper keeps the contact until then. A cancellation as `suspected_prank` first marks the phone (section 3.40, pranks) and then blanks the contact, so forgetting never dodges a phone block. Answers `{blanked, waiting}`. Another login's orders are never touched.

#### `public.customer_ordering_legal`

```sql
public.customer_ordering_legal()
returns jsonb
```

- **Status:** built (migration `web_guest_legal`, 20261206100000; pgTAP `380_web_guest_legal.sql`, a row in `47` and `120`); for the ordering website's privacy line and delivery form (design proposal 2.3, 2.6).
- **Who may call:** a customer with an ordering session, a web guest or a Mini App login (`42501` otherwise: a tenant member, a guest of an inactive origin, no session).
- **Notes:** answers `{entity_name, policy_version, documents}`: the tenant's legal entity, the version of its published privacy notice (Vietnamese first; null when none is published), which a delivery sends as `delivery.policy_version`, and the published privacy notice in each language (`kind`, `language`, `version`, `title`, `body_markdown`, `published_at`). Nothing else of `customer_home`: no store, no Wi-Fi, no programme, no Mini App terms.

#### `public.manager_lift_web_block`

```sql
public.manager_lift_web_block(p_order_id uuid)
returns jsonb
```

- **Status:** built (migration `web_guest_privacy_and_cleanup`); the counter's button is not built yet.
- **Who may call:** an owner, or a manager of the order's store (`42501` otherwise: staff, another store's manager, a customer).
- **Notes:** lifts the open blocks of the keys (device, phone) the order was marked with and answers `{lifted}`, never the keys. A lifted key counts its marks afresh from the lift.

`public.web_guest_sign_in(p_brand uuid, p_origin text, p_mode text, p_store_code text, p_table_token text, p_device_hash text, p_network_hash text, p_verified_user uuid, p_new_user_id uuid)` returns jsonb and is for the Edge Function only: the service role may execute it, so it is not part of this page's check. It checks the origin and its modes, the store and its order types (and, for a delivery, that the store takes orders now), the table token, the device block and the limits of `app.web_order_limits` (sessions per device an hour, new devices per network an hour, the store's soft ceiling an hour, which alerts once an hour and then tightens to a few new devices per busy network, and the project's new guests a day, kept under the Auth quota with alerts at 50% and 80%), and records the gate. It answers `{state: "create", app_metadata}` when a new guest is needed (the function creates the Auth user and calls again with `p_new_user_id`), `{state: "created" | "reused", user_id, tenant_id, brand_id, mode, table: {label, area}, gate_expires_at}`, or `{state: "refused", refusal}` with `mode_not_offered`, `store_unknown`, `not_accepting` (with `ordering`), `table_unknown`, `blocked`, `rate_limited` (with `retry_at`), `busy_try_later` or `over_capacity`. The two keys are 64 hexadecimal characters (`22023` otherwise); a table token comes with the table mode only. Misses of table tokens count per device and per store under `web_table` (10 and 50 in 15 minutes, apart from the Mini App's `customer_table`) and per network under `web_order_session_table` (40 in 15 minutes), in `app.code_attempts`.

The internal functions are for the server only (no API role): `app.customer_ordering_session()`, `app.customer_brand_stores(uuid)`, `app.customer_brand_store(uuid, text)`, `app.web_gate_hours()`, `app.web_guest_refusal(...)`, `app.table_from_token(uuid, uuid, text, uuid, timestamptz, text)` (now with the endpoint that counts a miss), `app.customer_table_from_token(...)`, `app.order_blank_forgotten_contact(uuid, timestamptz)`, `app.web_phone_hash(uuid, text)`, `app.web_blocked(...)`, `app.web_key_uuid(bytea)`, `app.web_hash_arg(text)`, `app.web_guest_sign_in(..., timestamptz)`, `app.manager_lift_web_block(uuid, timestamptz)`, `app.customer_forget_my_contact(timestamptz)`, `app.customer_ordering_legal()`, `app.customer_table_orders(text, text, timestamptz)`, `app.customer_call_staff(text, text, text, timestamptz)` (with a reason; the three-argument form without one stays for the Mini App), `app.table_call_reasons()`, `app.table_web_link(uuid, text)`, `app.web_guests_expire(timestamptz, integer)` and `app.web_guests_purge(timestamptz, integer)`. The owner's screens for origins and limits are not built: an operator edits `app.web_order_origins` and `app.web_order_limits` as `postgres`.

### 3.41 Counter sign-in with an email and a PIN (ADR-087)

Built in migration `counter_pin_sign_in` (20261207100000; pgTAP `385_counter_pin_sign_in.sql`, rows in `46`, `47`, `120`, `170` and `344`). A manager sets a sign-in email and a PIN of 4 to 6 digits per person on the web app's staff page; an owner or manager sets their own; the counter signs in with them through the Edge Function `counter-session` (section 5, action `pin`). The database keeps only a bcrypt hash in `app.counter_pins`, which no API role reads; no function answers the hash. A PIN's entry is `{roster_id, own, email, set_at}` (`roster_id` null and `own` true for an owner's or manager's own PIN on their login).

Refusals: `22023` with a hint, `invalid_email` (not one address, longer than 254 characters), `invalid_pin` (not 4 to 6 digits), `pin_too_simple` (one digit repeated or a run up or down, 1111, 1234, 6543, 7890), `email_taken` (another person of the tenant signs in with it), `inactive` (a deactivated roster row); `42501` for a caller outside the rules below.

#### `public.manager_counter_pins`

```sql
public.manager_counter_pins(p_tenant uuid)
returns jsonb
```

- **Status:** built; the staff page's PIN line of each row.
- **Who may call:** an owner or a manager of the tenant (`42501` otherwise).
- **Notes:** the entries of the roster rows whose stores the caller manages and the caller's own, ordered by email; `[]` when none.

#### `public.manager_set_counter_pin`

```sql
public.manager_set_counter_pin(p_roster_id uuid, p_email text, p_pin text)
returns jsonb
```

- **Status:** built; "Đặt email và mã PIN" and "Đặt lại mã PIN".
- **Who may call:** an owner or manager who may manage the row's stores; a manager row only by an owner or by that manager themselves (`42501`); never on an inactive row (`22023` `inactive`).
- **Notes:** sets or replaces the email and the PIN (lower-cased email; the old PIN stops working at once) and clears the email's misses; answers the entry.

#### `public.manager_remove_counter_pin`

```sql
public.manager_remove_counter_pin(p_roster_id uuid)
returns jsonb
```

- **Status:** built; "Bỏ đăng nhập bằng mã PIN".
- **Who may call:** as `manager_set_counter_pin`.
- **Notes:** answers `{removed}`. Sessions already open stay until they end; deactivating the person (`deactivate_staff`) ends them and deletes the PIN.

#### `public.counter_my_pin`

```sql
public.counter_my_pin(p_tenant uuid)
returns jsonb
```

- **Status:** built; "Đăng nhập quầy của bạn".
- **Who may call:** a member of the tenant (`42501` otherwise).
- **Notes:** the caller's own entry (on their roster row or their login), or null.

#### `public.counter_set_my_pin`

```sql
public.counter_set_my_pin(p_tenant uuid, p_email text, p_pin text)
returns jsonb
```

- **Status:** built; the bootstrap of a shop without a Zalo App.
- **Who may call:** an owner or a manager of the tenant (`42501` otherwise, and for a manager whose roster row is inactive).
- **Notes:** sets the caller's own email and PIN, on their roster row when they have one, else on their login; answers the entry.

#### `public.counter_remove_my_pin`

```sql
public.counter_remove_my_pin(p_tenant uuid)
returns jsonb
```

- **Status:** built.
- **Who may call:** a member of the tenant.
- **Notes:** answers `{removed}`.

`public.counter_pin_sign_in(p_brand_key text, p_tenant_id uuid, p_email text, p_pin text, p_network_hash text, p_notice_version text, p_notice_shown_at timestamptz, p_new_user_id uuid)` returns jsonb and is for the Edge Function `counter-session` only: the service role may execute it, so it is not part of this page's check. It checks the locks first (`{status: "locked", retry_after}`), then the PIN against the hash (a dummy hash for an unknown email, so the time is the same), then that the person may still sign in at the brand; a miss counts per email (`counter_pin`: 5 in 15 minutes, then a 15-minute lock, the email kept as an HMAC under the tenant's key so an unknown email locks the same) and per network (`counter_pin_network`: 20 in 15 minutes) and answers `refused`, or `locked` when it set the lock. A right PIN answers `{status: "bound", user_id, tenant_id, role, store_ids, stores, brand_store_ids, display_name}`, `{status: "notice_required", notice, contact}` for an invited person who has not accepted the staff notice, `{status: "login_needed"}` when an invited person needs a login (the function creates one and calls again with `p_new_user_id`), `not_in_brand`, `unknown_brand` or `ambiguous_brand`.

The internal functions are for the server only (no API role): `app.counter_pin_email`, `app.counter_pin_check`, `app.counter_pin_check_shape`, `app.counter_pin_hash`, `app.counter_pin_json`, `app.counter_pin_email_key`, `app.counter_pin_store`, `app.counter_pin_roster_row`, the `app.` forms of the six functions above, `app.counter_pin_sign_in(..., timestamptz)` and the triggers `app.counter_pins_follow_roster()` and `app.counter_pins_follow_membership()`.

## 4. Tables and views

Every table in `public` has RLS enabled, and `anon` holds no privilege on any table or view. `authenticated` reads through the policies below, which [`schema.md`](schema.md#row-level-security) defines exactly. A future table created by a migration starts read-only for `authenticated` and invisible to `anon` (default privileges), but it still needs RLS and its policies: `supabase/tests/03_rls_enabled.sql` fails on a `public` table without RLS and pins the table count and the tables that carry write policies. "Data roles" are `owner`, `manager`, `staff` and `viewer`. "In scope" means a store within the member's store scope.

### Tenancy and access

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `tenants` | one row per owner organisation: name, country, currency, time zone, legal form | every member of the tenant, all five roles | none | web app, through `tenant_members` |
| `tenant_members` | role and store scope of each login in a tenant | data roles: every row of their tenants | none (`fnb tenant add-member`) | web app (the tenant list) |

### POS connectivity

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `pos_accounts` | one row per POS login: connector, account key, label, status (`active`, `paused`, `error`, `auth_failed`), last successful sync | data roles of the tenant | none | none |
| `pos_account_tokens` | cached POS session tokens | nobody (no grant) | none | none |

### Stores and catalogue

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `stores` | store profile: the iPOS name (`name`, the sync's) and the owner's display name (`display_name`, ADR-081), time zone, business-day start, opening hours, seats, opening date, e-invoice status, receipt-number reset, settings | every member, stores in scope | none (store settings designed for 10b); `display_name` only through `owner_set_store_name` (no column grant) | web app (store picker), the counter's store list and the staff app through the computed field `shown_name` |
| `display_name_changes` | the append-only log of every change of a brand's or store's display name (ADR-081): who, when, before and after, written by a trigger | owners of the store, or with every store of the brand | none | none |
| `items`, `item_types`, `item_classes`, `units`, `packages`, `customizations`, `sources`, `payment_methods`, `promotions`, `devices` | the POS catalogue, synced per POS account | data roles of the tenant | none | web app reads `payment_methods` |
| `store_items` | per-store price overrides | data roles, stores in scope | none | none |
| `customers` | customers attached to invoices and loyalty members | data roles of the tenant, every column but `phone` (column grant); no API role selects `phone`, which reaches screens masked or through an owner's [`loyalty_member_lookup`](#publicloyalty_member_lookup) | none | none |

### Sales facts

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `invoices` | one row per POS sale, and one per completed native order under the tenant's `native` POS account (external id `native-<order id>`, no receipt number; native-till.md section 11): business date, sale time, status (`completed`, `edited`, `voided`), amounts, discounts, customer | data roles, stores in scope | none | web app (Hôm nay) |
| `invoice_lines` | lines of each invoice: `item`, `modifier`, `service`, `package` or `other` | data roles, stores in scope | none | web app (Hôm nay) |
| `invoice_payments` | tenders of each invoice | data roles, stores in scope | none | web app (Hôm nay) |
| `invoice_events` | voids, edits, removed lines and reissues | data roles, stores in scope | none | none |
| `shifts` | POS shifts: opening float, expected cash, counted drawer, variance | data roles, stores in scope | none | none |
| `sale_payloads` | compressed vendor payloads of one store-day | nobody (no grant) | none | none |

### Sync bookkeeping

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `sync_runs` | one row per sync run: kind, status, range, counts | data roles of the tenant; a run tied to stores only when one of them is in scope | none | web app (freshness badge) |
| `sync_checks` | per store-day reconciliation against the POS control totals (`is_matched`) | data roles, stores in scope | none | web app ("đã đối soát" badge) |

### Manual inputs and plans

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `item_costs` | cost per item, tenant-wide or per store, from a date | data roles; tenant-wide rows and stores in scope | [yes](#writes-through-tables) | none |
| `payment_fee_rates` | fee % and fixed fee per payment method, from a date | data roles; tenant-wide rows and stores in scope | [yes](#writes-through-tables) | none |
| `targets` | net-sales target per store and month or week | data roles, stores in scope | [yes](#writes-through-tables) | none (`store_targets` reads it) |
| `item_type_roles` | the role of each POS item type: `drink`, `topping`, `food`, `snack`, `other` | data roles of the tenant | [yes](#writes-through-tables) | none |
| `item_category_overrides` | an item moved to another POS item type of its account, for reports only | data roles of the tenant | [yes](#writes-through-tables) | none |
| `report_settings` | the tenant's report thresholds (menu window, cash tolerances, peak and quiet hours, promotion pre-period) | data roles of the tenant | [yes](#writes-through-tables) | none (the functions read it) |
| `holidays` | public holidays and Tết days (61 global rows for 2024 to 2028) and the tenant's own days off | global rows: every signed-in user; tenant rows: every member of the tenant | [yes](#writes-through-tables) | web app (Hôm nay's baseline) |
| `strategy_reports` | immutable strategy plans with their data pack and KPIs | data roles whose scope covers every store of the plan; the publisher reads none | rename, archive and delete by an owner or manager with the plan's full scope; insert only through [`publish_strategy_plan`](#publicpublish_strategy_plan) | web app (Kế hoạch: list, detail, comparison) |

### Consent and legal

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `consent_records` | append-only consent ledger per subject and purpose | data roles of the tenant | [yes](#writes-through-tables), except `notifications` and `staff_ops` | none |
| `data_subject_requests` | requests of data subjects, with statutory deadlines | owners and managers with an unlimited scope | [yes](#writes-through-tables) | none |
| `data_subject_request_actions` | what was done for a request (a deletion's counts per table, each export's counts), logged against both deadlines | owners and managers with an unlimited scope | none ([`dsr_delete`](#publicdsr_delete), [`dsr_export`](#publicdsr_export)) | none |

### Analytics

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `agg_daily_sales`, `agg_hourly_sales`, `agg_item_daily`, `agg_category_daily`, `agg_payment_daily`, `agg_shift_cash`, `agg_size_mix_daily`, `agg_modifier_prefs_daily`, `agg_basket_pairs_28d`, `agg_attach_daily` | aggregates per store-day (per shift for `agg_shift_cash`, per 28-day window for `agg_basket_pairs_28d`), rebuilt by `app.refresh_analytics` | data roles, stores in scope | none | none; the functions read them |
| `analytics_refreshes` | one row per refresh | data roles of the tenant | none | none |
| `dim_calendar` | one row per day from 2023-01-01 to 2030-12-31: ISO week, weekday, month, quarter, weekend | every signed-in user | none | none |
| `v_recent_daily_sales`, `v_recent_hourly_sales` | `security_invoker` views of the recent days, computed live from the fact tables for every store the caller sees | data roles, through the fact tables | none | none (withdrawn from Hôm nay, [`web-app.md`](web-app.md) "Phase 9 decisions") |

### Notifications (phase 12)

Step 12a verified locally; step 12b in build. No screen reads them yet; the Cảnh báo screen and the Bản tin panel are designed for after step 12c.

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `alert_rule_catalog` | the 26 alert and digest rules with defaults and the parameter schema, `zalo_webhook_unverified` (#207), `zalo_token_failed` and `oa_package_expiring` (#206), `cash_count_variance` (#222) and the seven staff rules and monitors of phase 15 (#230) included | every signed-in user | none | none |
| `alert_rules` | tenant and store overrides of the catalogue | owners and managers; store rows in scope | [owners](#writes-through-tables) | none |
| `channel_policies` | send rules per channel kind and message class: 27 global defaults and tenant overrides | global rows: every signed-in user; tenant rows: owners and managers | [owners](#writes-through-tables) | none |
| `notification_channels` | destinations: member, kind, provider, label, status and health | owners and managers with an unlimited scope read every destination; every member reads their own; 20 columns only, never the address, secret name or configuration | none directly: server code, and the member's own Zalo Bot link, muted rules and stop through the functions of section 3.5 (#229) | none (the staff app reads its own through `my_notifications`) |
| `alert_events` | alert episodes with count-only facts | owners and managers whose scope covers the event's store | none | none |
| `digests` | one daily digest per tenant, business date and store scope, built from the Ngày report | owners and managers whose data stores include every store of the digest | none | none |
| `outbound_messages` | the outbox and the one-year log of every message sent | owners and managers with an unlimited scope or covering the message's store; the recipient of a message to their own destination | none | none |

### Zalo configuration (phase 13)

Built (migration `zalo_configuration`, pgTAP `42_zalo_config.sql`, #203); every table is empty until the owner's Zalo accounts exist (#8). Owners and managers of the tenant read the configuration whatever their store scope; staff, viewers, the publisher and `anon` read none of it. Columns and checks: [`schema.md`](schema.md), "Zalo configuration".

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `brands` | one row per brand: the neutral key (`brand-1`), the display name (the owner's, shown everywhere; ADR-081), the stores it covers | owners and managers of the tenant; every member reads the key and display name through `tenant_brand_names` | [owners with an unlimited scope](#writes-through-tables); the name also through `owner_set_brand_name` | none |
| `zalo_apps` | the brand's Zalo App: its id, the name of its secret (`ZALO_APP_SECRET_<BRAND>`), `active` or `disabled` | the same | the same | none |
| `oas` | the brand's Official Account: its id, package tier and expiry, verification, the name of its secret (`ZALO_OA_SECRET_<BRAND>`), the webhook mode (`observe` or `enforce`) | the same | the same | none |
| `mini_apps` | the brand's staff and customer Mini Apps: id, `browsable`, title, header titles and colours, the inputs of `app-config.json` | the same | the same | none |
| `zbs_templates` | ZBS templates of an OA: id, tag, purpose, approval state | the same | the same | none |
| `gmf_groups` | the OA's staff groups and the stores each serves | the same | the same | none |
| `zalo_identities` | a Zalo user id per Zalo App bound to an Auth user, with the display name only | the same | none (`zalo-session` writes it through `zalo_session_sign_in` when a binding code is used, #205, and through `zalo_session_pair` at a pairing, #213; `withdraw_staff_ops_consent` and `deactivate_staff` delete the person's rows) | none |
| `zalo_tokens` | the OA and Mini App developer token pairs of a brand | nobody (no grant, no policy) | none (written as `postgres` by `zalo-oauth` and `fnb zalo oa` and `zmp`, #206) | none |
| `oa_menus` | a brand's OA chat menu: 1 to 5 buttons (join, points, vouchers, open the Mini App; a Mini App deep link or the join keyword), the welcome, the join replies and the texts of the `request_user_info` form, and the state the last `fnb zalo oa-menu apply` pushed (#276) | owners and managers of the tenant | [owners with an unlimited scope](#writes-through-tables), the configured columns only; the applied state is written by the CLI as `postgres` | none |
| `oa_users` | an OA user of a brand's OA: the follow state, the welcome and form sends, the customer they enrolled as through the form; the OA user id only (#277) | nobody (no grant, no policy) | none (`oa-webhook` writes it as `postgres`) | none |
| `oa_events` | the OA webhook's event log: event id, OA, event name, OA user id, times, signature outcome and customer step outcome, never a text; kept 90 days | nobody (no grant, no policy); owners read the day counts through [`oa_event_counts`](#publicoa_event_counts) | none (`oa-webhook` writes it as `postgres`, #207) | none |
| `mini_app_visits` | visits per Mini App and month in the tenant's zone, a count only: no person, device or location (#230) | owners and managers of the tenant | none (`zalo-session` counts through `zalo_session_visit` as the service role) | none |

### Operations (phase 14b)

Built (migrations `checklists`, `handovers_and_incidents` and `cash_counts`; pgTAP `51_checklists.sql`, `52_incidents_handover.sql`, `53_cash_counts.sql` and `47_operations_rls.sql`; #219, #223, #222). Every table but `incident_categories` carries the operations template: read by owners, managers and staff with the store in scope (a tenant-wide checklist by every owner, manager and staff member of the tenant), insert of the caller's own rows, update of their own rows or of any row of a store they manage, delete by managers; viewers, the publisher and `anon` read none of them. Table privileges narrow the writes to the columns of [Writes through tables](#writes-through-tables), and no client deletes an operations row. Photos live in the private Storage buckets `ops-<brand key>`, not in a table ([section 3.13](#313-checklists-and-operations-photos-phase-14b)).

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `checklist_templates` | a checklist of a store, or of every store of the tenant (`store_id` null), and shift phase: title, `active`, current `version` | the operations scope | none ([`save_checklist_template`](#publicsave_checklist_template), [`set_checklist_template_active`](#publicset_checklist_template_active)) | none |
| `checklist_items` | the items of one version in order: label, `requires_photo`, `number_unit`; immutable | the same | none | none |
| `checklist_runs` | one run by its actor (`created_by`): version, title and phase as started, business date, photo bucket, start and finish | the operations scope | [the actor](#writes-through-tables) | none |
| `checklist_answers` | one row per item of a run: done, number, photo path, photo-removed marker, last actor and time | the same | [the actor, managers](#writes-through-tables) | none |
| `checklist_corrections` | the log of answers changed after a run finished: values before and after, who, when | the same | none (trigger) | none |
| `shift_handovers` | a note from Ca {n} to Ca {m} on a business date, its writer and acknowledgement | the same | [the writer](#writes-through-tables) | none |
| `incidents` | incident and stock-out reports: time, business date, kind, category key, description, item, up to three photo paths, status (`open`, `seen`, `resolved`) with who and when | the same | [the reporter](#writes-through-tables) | none |
| `incident_categories` | the five Vietnamese default categories (global rows) and a tenant's overrides and additions | global rows: every signed-in user; tenant rows: owners, managers and staff of the tenant | [owners with an unlimited scope](#writes-through-tables) | none |
| `cash_counts` | the cash counted at a shift close: amount, breakdown, note, counter, time, matched shift (`shift_id`), business date, `active` or `reopened` with who and when, the count it replaces | owners and managers of the store; staff their own counts, and every count of their stores when the tenant's `staff_revenue_visibility` is `all` | [the counter](#writes-through-tables) | none |

### Notices and requests (phase 15)

Built (migration `announcements_and_requests`; pgTAP `55_announcements_requests.sql` and `47_operations_rls.sql`; #227). Every table but `approval_request_kinds` carries the four operations policies; a row naming several stores (`store_ids`, `null` for every store) is in scope when one of them is, and is written or managed only by a member whose scope holds all of them (`app.ops_can_write_own_stores`, `app.ops_can_manage_stores`). No client inserts, updates or deletes an announcement, a recipient or a receipt: the functions of [section 3.16](#316-announcements-and-đã-đọc-phase-15) do.

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `announcements` | a title and body in plain text, its stores (`store_ids`), audience roles, `pinned_until`, `published_at`, `expires_at` and author | members of an audience role whose scope meets its stores; owners and managers of those stores whatever the audience | none ([`publish_announcement`](#publicpublish_announcement), [`set_announcement_pin`](#publicset_announcement_pin)) | none |
| `announcement_recipients` | the members it was published to, fixed at publication, with their role and the stores they received it at | each recipient their own rows; owners and managers whose scope meets the recipient's stores | none | none |
| `announcement_receipts` | Đã đọc: one receipt per reader (`created_by`) and announcement, with `read_at` | each reader their own; owners and managers whose scope meets the reader's stores | none ([`mark_announcement_read`](#publicmark_announcement_read)) | none |
| `approval_request_kinds` | the four Vietnamese default kinds (global rows) and a tenant's overrides and additions | global rows: every signed-in user; tenant rows: owners, managers and staff of the tenant | [owners with an unlimited scope](#writes-through-tables) | none |
| `approval_requests` | a request to the managers of a store: kind key, details, requester, status (`pending`, `approved`, `refused`), who decided and when, the reason of a refusal | the requester; owners and managers of the store | [the requester](#writes-through-tables) | none |

### Loyalty (phases 16 and 17)

Built locally (migrations `loyalty_programmes` to `loyalty_jobs`, pgTAP `60` to `65`; #239, #242, #247 to #250); empty until a programme is configured. Customer data is read by owners, managers and viewers only: staff reach loyalty rows through the functions of phase 17b, the publisher and `anon` read nothing. A customer session reads its own rows where the table says so. Columns and rules are in [schema.md](schema.md#loyalty-configuration-phase-16).

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `loyalty_programmes` | a programme: period, reward budget, status, the mechanic and anti-fraud parameters, the notification decision | data roles of the tenant; a customer session its tenant's programmes that are not drafts | owners and managers with an unlimited scope; `active` is refused while the decision is `pending` | none |
| `loyalty_staff_phones` | the staff phones that never earn, in E.164 form | owners and managers of the tenant | owners and managers of the tenant | none |
| `coupon_rails` | the rail of each store (`crm_code_pool`, `crm_callback`, `pos_payment_discount`) with its history; on `crm_callback` also the POS store reference and the switch of the [voucher callback](#voucher-callback) | data roles, stores in scope | owners and managers with an unlimited scope; switching inserts a row | none |
| `coupon_rail_rewards` | the POS side of each reward per store and its e-invoice display | data roles, stores in scope | owners and managers with an unlimited scope | none |
| `coupon_codes` | single-use POS codes of a reward per store and their state | owners and managers, stores in scope | none | none |
| `memberships` | a customer's membership of a programme, with the per-brand Zalo user id only; the computed column [`phone_masked`](#publicphone_masked) gives the masked phone | owners, managers and viewers of the tenant; a customer session its own | none (`app.loyalty_join`) | web app (the queue embeds `phone_masked`; the list goes through [`loyalty_members_page`](#publicloyalty_members_page)) |
| `loyalty_ledger` | the append-only ledger: earn, confirm, clawback, redeem, adjust, expire, with the value at issue and the matched path | owners, managers and viewers, stores in scope (rows without a store: the tenant); a customer session its own | none | none |
| `stamps` | one row per stamp with its expiry and state | owners, managers and viewers of the tenant; a customer session its own | none | none |
| `pending_checkins` | path B check-in codes, their recording by staff and their match | owners, managers and viewers, stores in scope; a customer session its own | none | none |
| `receipt_claims` | path C receipt claims and their outcome with its reason | owners, managers and viewers, stores in scope; a customer session its own | none | none |
| `coupons` | the reward catalogue (completed in 18b): a loyalty programme's rewards, active only when every store in scope maps it, and the native offers of a brand (C13: its menu items, a percent cap, a weekly window; no rail) | data roles of the tenant; a customer session its tenant's active loyalty rewards (a native offer only as a voucher) | owners and managers with an unlimited scope | none |
| `redemptions` | holds and confirmations of rewards | owners, managers and viewers, stores in scope; a customer session its own | none | none |
| `loyalty_refusals` | why an invoice did not earn, for the shift anomaly report | owners, managers and viewers, stores in scope | none | none |
| `loyalty_queue` | check-ins and claims with two candidate invoices, waiting for a manager | owners and managers, stores in scope | none ([`resolve_loyalty_queue_item`](#publicresolve_loyalty_queue_item)) | none |
| `loyalty_liability_daily` | the nightly points liability, breakage and deferred revenue per programme and day | owners, managers and viewers of the tenant | none | none |

### The native till (ADR-060)

Built locally (migration `native_catalogue`, pgTAP `260` and `261`); empty until a store switches to `native` and its brand's menu is made or imported.

| Relation | Purpose | Who reads | Client writes | Read by a client today |
|---|---|---|---|---|
| `store_ordering_settings` | a store's till mode and ordering settings (with `table_open_orders_max`, the web guests' unpaid open orders per table, 1–40, 15 by default, and `table_qr_target`, `zalo`, `web` or `both`, ADR-086; `company_invoice_days`, the company invoice window, 1–30, 7 by default; the takeaway slots of C17: `takeaway_slot_minutes`, 5/10/15/20/30/60, 15 by default, and `takeaway_slot_limit`, 1–100, 6 by default, beside `prep_minutes`) | owners, managers and viewers, stores in scope | owners and managers in scope, every column but `till_mode`, `payment_methods` and the pause | none |
| `ordering_closures` | business dates without orders | owners, managers and viewers, stores in scope | owners and managers in scope | none |
| `menu_categories`, `menu_items`, `menu_item_sizes`, `menu_option_groups`, `menu_options`, `menu_item_option_groups` | a brand's menu with its prices, names and descriptions in Vietnamese and English, marks, `in_app` and `archived_at` (ADR-080) | owners, managers and viewers of the tenant | none since ADR-080: the editor functions of section 3.37 (`manager_save_menu_item`, `manager_save_menu_group`, `manager_reorder_menu`, `manager_archive_menu_item`, `manager_save_toppings`) and the one-time import | the counter's editor through `manager_menu` |
| `menu_store_items` | per-store offered switch and sold-out time | owners, managers and viewers, stores in scope | owners and managers in scope (`offered`, `sold_out_until`); staff through `counter_set_sold_out` | none |
| `menu_price_changes` | the append-only price log | owners, managers and viewers of the tenant | none (triggers) | none |
| `menu_imports` | the one-time import of a brand's menu | owners, managers and viewers of the tenant | none | none |
| `item_option_groups`, `item_option_group_options`, `item_option_group_targets` | the POS option groups, written by the master-data run | data roles of the tenant | none | none |
| `store_tables` | a store's tables: label, area, order, active, QR version and issue time | owners, managers and viewers, stores in scope; the token hash `qr_token_sha256` by nobody | owners and managers in scope (`label`, `area`, `sort_order`, `active`) | none |
| `table_calls` | "Gọi nhân viên" calls, their reasons and who answered them | owners, managers and viewers, stores in scope | none (`customer_call_staff`, `counter_ack_call`) | none |
| `orders`, `order_lines`, `order_events` | native orders (a customer order with its `channel`, `zalo` or `web`, ADR-086), their lines with the prices they were sold at, and the append-only log of every step with its actor and amount | owners, managers and viewers, stores in scope | none (the customer and counter functions) | none |
| `customer_order_blocks` | customers blocked from ordering after three suspected pranks | owners and managers, stores in scope | owners and managers in scope delete a block to lift it | none |
| `order_payments`, `order_refunds` | every payment of an order (counter cash and card, online attempts) and every refund, with who recorded it | owners, managers and viewers, stores in scope | none (the counter and checkout functions) | none |
| `stamp_card_settings` | a brand's stamp card: on or off, stamps per reward (2–30, 9 by default), the reward's name | owners, managers and viewers of the tenant | owners and managers of the whole brand (`enabled`, `stamps_per_reward`, `reward_name`) | none |
| `stamp_cards`, `stamp_rewards`, `stamp_entries` | the stamp card of a customer's Zalo account at a brand, its rewards and its append-only ledger | owners, managers and viewers of the tenant | none (the ledger functions) | none |
| `store_requests` | the requests inbox: bookings, workshop sign-ups, holds and job applications from the website and the app, with the contact typed and the answer | owners and managers, stores in scope | none (the request functions) | none |
| `staff_shifts` | the shifts worked at a native store's counter: clock-in and clock-out, opening, expected and counted cash, the difference and who confirmed it | owners and managers, stores in scope; each person their own | none (the shift functions) | none |
| `payment_providers` | the online payment providers of a brand or store: method, adapter, mode, the name of the secret with the key, public settings (ADR-067) | owners and managers, stores in scope (a brand-wide row: those with every store) | none (`checkout_set_provider`) | none |
| `payment_provider_changes` | the append-only log of every provider change with who, when, before and after | owners and managers who read the provider | none | none |
| `payment_exceptions` | money a verified provider reported that was not applied (partial, late, duplicate, unknown reference) and its resolution (ADR-068) | owners and managers, stores in scope | none (the manager queue functions) | none |
| `einvoice_providers` | the e-invoice provider of a brand or store: adapter, mode, the name of the secret with the credentials, the seller's settings (ADR-069) | owners and managers, stores in scope (a brand-wide row: those with every store) | none (`einvoice_set_provider`) | none |
| `einvoice_provider_changes` | the append-only log of every e-invoice provider change with who, when, before and after | owners and managers who read the provider | none | none |
| `e_invoices` | one record per document the provider is asked to make (sale invoice, company replacement, adjustment, cancellation): state, attempts, error class, the provider's reference, number, lookup code and address; no buyer data | owners, managers and viewers, stores in scope | none (the trigger, the request functions and the job) | none |
| `invoice_requests` | the company invoices asked for (C18, Q01): the buyer's tax code, name, address and email, the status and the email's attempts (ADR-070) | owners and managers, stores in scope | none (`customer_request_invoice`, `counter_request_invoice`) | none |
| `saved_companies` | the companies a customer saved for their next company invoice | the customer who saved them, nobody else | none (`customer_request_invoice`, `customer_delete_saved_company`) | none |
| `promo_codes` | the promo codes of a brand's native offers (C13, ADR-074): the code's keyed hash (never the text), label, valid window, total and per-login limits, claims | owners and managers with every store | none (`app.promo_code_create` behind S13's `manager_create_promo_code`, `customer_claim_code`) | none |
| `offer_vouchers` | a native offer issued to a customer's Zalo login: available, held by one open order, used or void, with its dates and the order (C13) | owners, managers and viewers of the tenant; customers through `customer_offers` | none (the claim and the order functions) | none |
| `store_customer_info` | what a store tells its customers in the app (C08, ADR-076): the phone (E.164), the Wi-Fi name and password, the seller's name, registration number and address | nobody (no grant): owners and managers of the store through `manager_store_info`, the brand's customers through `customer_home` | none (`manager_set_store_info`) | none |
| `customer_favourites` | the menu items a customer's Zalo login starred, at most 50 (C19) | nobody (no grant): the customer through `customer_favourites` | none (`customer_set_favourite`) | none |
| `customer_feedback` | what a customer's Zalo login told a store (C18): the text, an optional rating and order, the state, the store's answer | nobody (no grant): owners and managers of the store through `manager_feedback`, the customer through `customer_my_feedback` | none (`customer_send_feedback`, `manager_read_feedback`, `manager_answer_feedback`) | none |
| `delivery_zones` | a store's delivery zones (ADR-078): name, the areas the owner typed, fee (0 for free delivery), `free_from`, `min_order`, `eta_minutes`, active and order; never deleted, switched off | owners, managers, staff and viewers, stores in scope; customers through `customer_menu` (active zones only) | owners and managers in scope (every column but the keys and the authors) | the counter's Quản lý → Giao hàng |
| `order_till_bills` | the iPOS bill of an order of the bill step (ADR-079): the number as printed and its key, the bill's and the order's totals, the reason and note of a difference, the photo's path and hash, who saved, edited or released it, the synced invoice it matched, the match state and the manager's check | owners and managers, stores in scope | none (`counter_save_till_bill`, `counter_till_bill_later`, the managers' functions, the nightly match) | none |
| `order_till_bill_events` | the append-only audit of every bill: each save, edit, release, fix, check, match and stamps decision with who, when and the values before and after (never the photo's path) | owners and managers, stores in scope | none | none |

## 5. Edge Function endpoints

### Shared rules of the Zalo functions

Built in `supabase/functions/_shared` (`cors.ts`, `http.ts`; 30 Deno tests in `cors.test.ts` and `http.test.ts`, #204). The five Zalo functions below are built on `serveFunction` and enabled in `supabase/config.toml`: `zalo-session` with `verify_jwt = false`, `zalo-phone` with `verify_jwt = true`, `oa-webhook`, `bot-webhook` and `zalo-oauth` (#206) with `verify_jwt = false`. None is deployed yet; they run on the local stack and against a mock of Zalo (`@fnb/zalo/testing`). Each follows these rules, and its own section gives its body and codes.

- **CORS.** The answer names exactly one origin, and only a Mini App origin: when the request's `Origin` is `https://h5.zdn.vn` or `zbrowser://h5.zdn.vn`, the response carries `Access-Control-Allow-Origin` with that origin; any other origin, or none, gets no `Access-Control-*` header at all. Every response carries `Vary: Origin`, added to any `Vary` the handler set. Any CORS header a handler set itself is replaced, and no `Access-Control-Allow-Credentials` is sent.
- **Preflight.** `OPTIONS` never reaches the handler: it answers 204 with no body; for a Mini App origin it adds `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: authorization, apikey, content-type, x-client-info` and `Access-Control-Max-Age: 600`. The recipe to check it locally is in [`development.md`](development.md), section 6.
- **Request id.** Every other response carries `x-request-id`, a fresh UUID per request, which also starts each of the function's log lines (`<name> <request id>: …`). Quote it when reporting a failure.
- **Responses.** JSON with `content-type: application/json; charset=utf-8` and `cache-control: no-store`.
- **Errors.** The body is `{"error": "<code>", "request_id": "<id>"}`; a code is a lowercase word (`^[a-z][a-z0-9_]{0,40}$`, otherwise sent as `request_refused`). The shared codes:

| Status | `error` | When |
|---|---|---|
| 400 | `invalid_body` | the body is not valid UTF-8 |
| 400 | `invalid_json` | the body is not a JSON object |
| 405 | `method_not_allowed` | the function does not take this method |
| 413 | `body_too_large` | the body is over the function's limit, 16,384 bytes by default, by its `Content-Length` or while it is read |
| 500 | `not_configured` | a function secret is missing or empty; the answer does not name it, the log names the secret but never a value |
| 500 | `internal_error` | anything unexpected; the log line carries the redacted error |

- **Secrets and logs.** A function reads a secret only by its name through the request context. Every log line passes the redactor, which knows the values of the `ZALO_` secret variables (all but `ZALO_INTEGRATION`, `ZALO_TENANT_ID` and the `_BASE_URL` overrides), the Supabase keys and JWT secret, the database URLs with their user and password, and every secret the function read; line breaks become spaces. `zalo-session` and `zalo-phone` also add every token, code, Zalo user id, display name, e-mail and phone number of the request to the redactor before they log, and the log lines of all four hold outcomes and counts only.

**Open until #210.** These functions are built against a mock of Zalo, because the owner's Zalo accounts do not exist yet (#8). The device check #210 confirms on a real phone and the real accounts: the Graph's real error codes (only 119, a phone token already used, is assumed by number), the exact bytes and header form Zalo signs for `X-ZEvent-Signature`, the event names of menu and button taps, the body shape and token format of the Zalo Bot's webhook, and the domain verification of the function URLs in the Zalo console. Until then the sections below describe what the code accepts, not what Zalo has been seen to send.

### `zalo-session`

Built against the mock (#205, with the staff notice and pairing of #212 and #213, and the texts and contact instructions of #215; Deno 32 tests in `handler.test.ts`, `pairing.test.ts` and `texts.test.ts`, and the gated integration suite of `@fnb/zalo`). The Mini Apps' session client (`@fnb/zalo-mini`, #208) reads every answer below; the answers of #205 are unchanged except that `member` gained `tenant_id` and `store_ids`, `unpaired` may carry `notice`, `reason`, `retry_after` and `contact`, and `notice_required` may carry `contact`.

- **URL:** `<SUPABASE_URL>/functions/v1/zalo-session`. **Method:** `POST`; `OPTIONS` answers the preflight of a Mini App origin.
- **Authorization:** none at the gateway (`verify_jwt = false`); the Zalo access token in the body is the credential.
- **Body:** `{"access_token": "<the Mini App's Zalo access token>", "brand": "brand-1"}` plus at most one of these steps:
  - `"binding_code": "123456"`: a member binds the Zalo account once with a code of `fnb zalo bind` (#205);
  - `"pairing_code": "123456", "notice": {"version": "<the staff notice version shown>", "shown_at": "<ISO time it was shown>"}`: a person on the staff roster, after reading and accepting the staff notice, pairs with the code a manager issued (`issue_pairing_code`, section 3.12); a binding code is accepted here too;
  - `"notice": {…}` alone: a paired person accepts a newly published notice.

  `binding_code` and `pairing_code` together are refused.

  The texts request is `{"brand": "brand-1", "texts": true}` and nothing else: no access token, no code, no notice. The staff app sends it before pairing, for Privacy and Terms (`texts()` of `@fnb/zalo-mini`).
- **What it does:** finds the brand's Zalo App through `zalo_session_app` (one app, `active`), reads the App secret named by `zalo_apps.secret_name`, and asks the Zalo Graph `GET /v2.0/me?fields=id,name` with the access token and its app-secret proof (HMAC-SHA256 of the access token keyed with the App secret), 10 seconds at most; when Zalo refuses that answer it asks once more for `fields=id` alone, because a Mini App token obtained without the user's `scope.userInfo` consent (the default since SDK 2.35.0) gives the id only, and the person then signs in without a name. `zalo_session_sign_in` then answers `bound` for a Zalo user id already bound to a current member of the app's tenant, binds it first when a valid binding code comes with it, and answers `unpaired` otherwise; a request with `pairing_code` or `notice` goes to `zalo_session_pair` instead. Before any session for a person on the staff roster, the `staff_ops` consent must be current: otherwise the answer is `notice_required`, unless the acceptance sent along records it. A valid pairing code, with the published notice accepted, records the consent, creates or updates the membership with exactly the roster role and stores, binds the Zalo identity of this app and makes the roster row `active`. At a person's first pairing the roster row has no login yet: the database answers `login_needed`, the function creates a login without password through the Auth admin API (`staff-<uuid>@zalo-staff.invalid`, an address that can never receive mail) and pairs again with it; a login it then does not need is deleted. A person paired in one brand's app pairs again in another brand's app of the tenant with a new code and keeps the same login and roster row. For `bound` the function reads the member's login e-mail through the Auth admin API and mints a session for that login (ADR-037). A texts request reads no App secret and calls no Graph: it finds the app as above and answers `zalo_session_texts`, the published `privacy_notice` and `mini_app_terms` of the app's tenant in every published language and the tenant's contact instructions (`set_staff_contact_instructions`, section 3.12), and nothing else; past 120 texts requests per Zalo App within a minute it answers 429 until the minute is over. The texts request carries no identity to count against, so the limit counts per app, as the code limits count per app and per tenant, and a burst only holds back the texts. With the secret `ZALO_RELAY_KEY` set (ADR-057), the Graph calls of the sign-in and of the customer phone exchange go through the relay in Vietnam that `zalo_relay_current` names, sealed with that key, because the Graph answers `-501` to servers outside Vietnam; with no fresh announcement they go straight to the Graph. A relay announcing itself sends `{"relay": "<sealed envelope>"}` and nothing else: the answer is `{"status": "relay_announced"}`, `400 invalid_relay` for another shape, `401 relay_refused` for an envelope that does not open under the key, is more than two minutes off or names anything but an https origin on a DNS name (refused before the database is asked), and `404 relay_not_configured` without the key.

| Status | Body | When |
|---|---|---|
| 200 | `{"status": "bound", "access_token", "refresh_token", "expires_at", "member": {"display_name", "role", "stores", "store_ids", "tenant_id"}}` | the Zalo identity is bound to a member, now or before; `stores` are the names of the brand's stores within the member's scope, by name, and `store_ids` their ids in the same order; `display_name` the Zalo name or "Thành viên", `tenant_id` the tenant that the functions of section 3.12 take |
| 200 | `{"status": "unpaired", "reason"?, "retry_after"?, "notice"?, "contact"?}` | no binding and no code; a wrong, expired, used or burnt code; or a bound login that no longer exists. `notice` is the tenant's published staff notice, `{"version", "title", "body_markdown", "published_at"}`, when there is one; `contact` the tenant's contact instructions, plain text of at most 500 characters, when the owner set some. A pairing request adds `reason`: `code_refused` for any refused code, never saying whether it was wrong, expired, used, burnt or a code of a roster row that cannot pair; `wait` with `retry_after` in seconds when the identity must wait after five wrong codes; `notice_outdated` when the notice accepted is not the published one, and the code was then not checked |
| 200 | `{"status": "notice_required", "notice"?, "contact"?}` | a bound person on the staff roster whose `staff_ops` consent is missing or names an older notice; no session until the notice is accepted. Without `notice`, no staff notice is published; `contact` as for `unpaired` |
| 200 | `{"status": "texts", "documents": [{"kind", "language", "version", "title", "body_markdown", "published_at"}], "contact"}` | a texts request: `kind` is `privacy_notice` or `mini_app_terms`, `language` `vi` or `en`, privacy first and Vietnamese first; `documents` is empty and `contact` is `null` when the tenant has published or set none |
| 400 | `invalid_access_token` | the token is missing, empty or over 4,096 characters |
| 400 | `invalid_brand` | `brand` is not a brand key (`brand-<n>`, `n` from 1 to 999) |
| 400 | `invalid_binding_code` | `binding_code` is present but not six digits |
| 400 | `invalid_pairing_code` | `pairing_code` is present but not six digits, or comes with `binding_code` |
| 400 | `invalid_notice` | `notice` is not `{"version", "shown_at"}` with a legal-document version and a readable time |
| 400 | `invalid_texts` | `texts` is present but not `true`, or comes with anything but `brand` |
| 400 | `invalid_json`, `invalid_body` | the shared body errors |
| 401 | `zalo_token_refused` | the Graph answered an error for the token or its proof |
| 403 | `app_disabled` | the brand's Zalo App is `disabled` |
| 404 | `unknown_brand` | no Zalo App is configured for the brand key |
| 429 | `too_many_requests` | a texts request past 120 within a minute for the brand's Zalo App; `Retry-After` gives the seconds until the minute is over |
| 500 | `not_configured` | the App secret is not set; `SUPABASE_URL` or the service key is missing; the brand key names Zalo Apps of two tenants and `ZALO_TENANT_ID` does not choose; an invalid `ZALO_INTEGRATION`, `ZALO_TENANT_ID` or `ZALO_GRAPH_BASE_URL`; or, with `ZALO_INTEGRATION=1`, a tenant that is not a `zalo-it-` fixture |
| 500 | `session_unavailable` | the bound login has no e-mail to mint a session for |
| 502 | `zalo_unavailable` | the Graph did not answer in time, or answered something unreadable; or the relay named by `zalo_relay_current` could not be reached |
| 503 | `zalo_unavailable` | the token went unchecked (deep dive B16): the Graph answered `-501`, its refusal of a server outside Vietnam, or, with `ZALO_RELAY_KEY` set and no relay current (none announced in the last 15 minutes), the Graph asked directly answered any error. The apps keep the stored session on it and word it as a short outage, where a 401 would drop the session; the customer sign-in answers the same |
| 503 | `backend_unavailable` | PostgREST or Supabase Auth did not answer, refused, or answered something unreadable; also when creating a staff login failed, and nothing was paired then |

Pairing codes come from `issue_pairing_code` (section 3.12): six digits, valid 10 minutes, stored only as a hash salted by the tenant. A wrong code counts against every live pairing code of the tenant and every live binding code of the app (five tolerated, the sixth burns them) and against the Zalo identity, which waits 15 minutes after its fifth wrong code; the identity is kept only as a hash. Log lines name the outcome only (`unpaired: the pairing code was refused`, `notice required: …`, `session minted: staff, 1 stores, identity bound, login created`, `texts: 3 documents, contact set`), never the code, a token, the Zalo id, the login, its e-mail or the contact text.

Binding codes come from `fnb zalo bind` (section 6): six digits, valid 10 minutes, stored only as a hash. A wrong code counts against every live code of the brand's Zalo App; five wrong attempts are tolerated and the sixth burns them all, so guessing gains nothing ([`security.md`](security.md), section 4.3).

### `zalo-phone`

Built against the mock (#205; Deno 9 tests in `handler.test.ts`, and the gated integration suite). `pnpm zalo:dev` runs it unmodified under Deno with `ZALO_LOCAL_DEV=1` on loopback, next to `zalo-session`, and the staff app reaches it at `/supabase/functions/v1/zalo-phone` through the dev server's proxy in every mode, behind the access guard with `--lan` and `--tunnel`; the mock Zalo graph there answers the mock SDK's phone token with a synthetic number, every time.

- **URL:** `<SUPABASE_URL>/functions/v1/zalo-phone`. **Method:** `POST`.
- **Authorization:** `Authorization: Bearer <the caller's Supabase session>`; the gateway verifies it (`verify_jwt = true`) and the function checks it again with Supabase Auth.
- **Body:** `{"brand": "brand-1", "access_token": "<Zalo access token>", "phone_token": "<the token of the phone-number consent>", "mode": "number"}`. `mode` is `number` (the default) or `probe`; in `probe` mode `phone_token` may be null, when the member declined, and `consent_error_code` may carry the SDK's error number.
- **What it does:** exchanges the phone token once, within its two-minute life, at the Graph `GET /v2.0/me/info` with the access token and the App secret, and answers the number in international form (`+84…`). It stores nothing; the number goes only to the caller. The probe mode (the phone-consent probe screen of a Development build, #208 and #210) answers whether the consent and the exchange succeeded and the error number, never the number, and logs counts only.

| Status | Body | When |
|---|---|---|
| 200 | `{"phone_number": "+84…"}` | `number` mode, the token exchanged |
| 200 | `{"probe": {"consent": true or false, "exchange": "ok", "refused", "unavailable" or "skipped", "error_code": <number or null>}}` | `probe` mode |
| 400 | `invalid_brand`, `invalid_access_token`, `invalid_phone_token`, `invalid_mode`, `invalid_consent_error_code` | a malformed field; `consent_error_code` only in `probe` mode |
| 401 | `session_required` | no bearer session, or one Supabase Auth does not accept |
| 403, 404 | `app_disabled`, `unknown_brand` | as for `zalo-session` |
| 409 | `phone_token_used` | the Graph says the token was already used (error 119) |
| 422 | `phone_token_refused` | any other Graph error: expired, invalid, or a proof that fails |
| 500 | `not_configured` | as for `zalo-session` |
| 502 | `zalo_unavailable` | the Graph did not answer; the token may be spent |
| 503 | `backend_unavailable` | Supabase did not answer |

### `oa-webhook`

Built against fake Zalo events and a mock of the OA Open API (#207, #276, #277; Deno 33 tests in `handler.test.ts`, `customer.test.ts` and `signature.test.ts`, and the gated integration suite `integration.test.ts`, which also runs a follow, the join keyword, a form answer and its replay against the local database and the mock OA). It connects to Postgres as `postgres` with `FNB_DB_URL` or the injected `SUPABASE_DB_URL`, like `sync-incremental`, and sends no CORS header to any origin.

- **URL:** `<SUPABASE_URL>/functions/v1/oa-webhook`, set as the webhook URL in the Zalo developer console (#210). **Method:** `POST`.
- **Authorization:** none at the gateway (`verify_jwt = false`); the event is signed. `X-ZEvent-Signature` (64 hex digits, optionally after `mac=`) must equal SHA-256 of the app id, the body, the event's `timestamp` and the OA secret key (`ZALO_OA_SECRET_<BRAND>`, named by `oas.secret_name`), concatenated. The body is tried as received and re-serialised without spaces, and the outcome is `raw`, `compact`, `mismatch` or `missing`.
- **Body:** a Zalo OA event of at most 65,536 bytes. The function reads `app_id`, `event_name`, the OA id (`oa_id`, else the sender or the recipient by the event's direction), the OA user id (the follower, sender or recipient), `timestamp` in milliseconds and `message.msg_id`; it never keeps the message text or any other field. The event id, the key that drops a second delivery, is SHA-256 of the app id, OA id, event name, user id, timestamp and message id. For the customer step it also reads, in memory only, the exact keyword of a `user_send_text` (`#join`, nothing else) and, of a `user_submit_info`, `info.phone` (read in E.164 form) and `info.name`; the form's birth date, gender and address are dropped, and none of it is logged.
- **What it does:** finds the OA by the app id and the OA id (`app.oa_webhook_target`), checks the signature, and lets `app.receive_oa_event` decide against the OA's current `webhook_mode`: a matching signature is stored; a mismatch or a missing signature is stored with its outcome in `observe` mode (the default) and refused in `enforce` mode, where only the day's `refused` count moves. It answers within 1.5 seconds: when the database is slower it answers 200 and stores after the answer. The follow-up runs after the answer: a follow, a message or a menu tap that sends a message moves `last_interaction_at` of that OA user's `zalo_oa` destinations forward, an unfollow disables them (`blocked_by_user`), and the day's unverified calls above `max_per_day` raise `zalo_webhook_unverified`. Then the customer step (`app.oa_customer_step`, phase 19a; [schema.md](schema.md#oa-menus-oa-users-and-the-no-app-enrolment-phase-19a)) runs once per stored event and only for a verified signature:
  - **Follow:** one welcome per follow, at most one a day, while the event is under 48 hours old, as a consultation message (Tin Tư vấn) with the brand's `oa_menus.welcome_text` and menu buttons.
  - **The join keyword** (a tap on the menu's join button, which Zalo delivers as the user's message and which opens the 48-hour window): Zalo's `request_user_info` form, at most one every two minutes, or `member_text` for an OA user already enrolled as a member.
  - **A form answer:** the no-app enrolment (`app.oa_form_enrol`): the customer found or created by its E.164 phone, a membership with channel `oa_form`, the `loyalty` consent with the form as evidence, the OA user tied to the customer. Never a `marketing` consent. Inside the window it answers `joined_text`, which says how to opt in to promotions from the Mini App; outside it, nothing.
  - **Sending:** each reply goes to `POST https://openapi.zalo.me/v3.0/oa/message/cs` with the brand's OA access token (`app.oa_access_token`: the stored `oa` pair, a `tang_truong` or `toan_dien` package), and is logged in `outbound_messages` as `oa_<kind>.v1` without its text (`app.record_oa_reply`). The function sends only with `ZALO_OA_MESSAGES=1`; otherwise every due reply is logged `cancelled` (`messages_off`), as is a reply without a token (`no_token`). A refusal by Zalo is logged `failed` with `zalo_m<code>` (for example `zalo_m230` outside the API's 7-day window), and a lost answer `uncertain`; nothing is retried. With `ZALO_INTEGRATION=1` or `ZALO_LOCAL_DEV=1` the OA API must be a loopback mock (`ZALO_OA_API_BASE_URL`), and only the tenant of `ZALO_TENANT_ID` is answered. No promotional message is ever sent from here.

| Status | Body | When |
|---|---|---|
| 200 | `{"ok": true}` | stored, a duplicate, a body without an app id, OA id or event name, an OA that no row (or more than one tenant's rows) matches, which stores nothing, or an answer sent before the store finished |
| 401 | `invalid_signature` | `enforce` mode and the signature is missing or wrong |
| 400 | `invalid_json`, `invalid_body` | the body is not a JSON object in UTF-8 |
| 405 | `method_not_allowed` | not `POST` |
| 413 | `body_too_large` | over 65,536 bytes |
| 500 | `not_configured` | the OA secret is not set, or the database URL is missing or would allow plaintext |

Zalo retries only failed connections and disables a webhook that keeps failing, so the function answers 200 to everything it cannot use and keeps its work after the answer ([`operations.md`](operations.md), "Zalo disabled the webhook, or signatures do not match").

### `bot-webhook`

Built against fake Bot updates (#207; Deno 12 tests in `handler.test.ts`, and the gated integration suite). It connects to Postgres as `postgres` like `oa-webhook`.

- **URL:** `<SUPABASE_URL>/functions/v1/bot-webhook`. **Method:** `POST`.
- **Authorization:** none at the gateway (`verify_jwt = false`). `X-Bot-Api-Secret-Token` (8 to 256 letters, digits, `_` or `-`) must hash, by SHA-256, to the secret of a Zalo Bot in webhook mode (`app.bot_poll_state.webhook_secret_sha256`); the token itself is never stored. The header is checked before the body is read.
- **Body:** the Bot's update, or a `result` holding updates, at most 65,536 bytes; at most 20 updates are read per call.
- **What it does:** answers 200 at once and handles the text updates after the answer, as the phase 12 poller does: a link code completes a pending link (`app.complete_channel_link`); "ĐỒNG Ý" accepts it and records the member's consent (`app.accept_channel_link`); "DỪNG" or "DUNG" (any case, surrounding punctuation ignored) from a linked chat withdraws the member's `notifications` consent, cancels their waiting messages and disables all their destinations of the tenant, e-mail included (`app.stop_bot_chat`), and sends one confirmation, logged in `outbound_messages` as `stop_confirmation.v1` without its text. Anything else is dropped and never stored.

| Status | Body | When |
|---|---|---|
| 200 | `{"ok": true}` | updates accepted, or none to handle |
| 401 | `invalid_secret_token` | the header is missing, malformed, or matches no bot in webhook mode |
| 400, 405, 413 | the shared codes | as for `oa-webhook` |
| 500 | `not_configured` | no database URL, or one that would allow plaintext |

A bot is in webhook mode once `app.set_bot_webhook(<secret name>, <SHA-256 of the secret token>, now())` has stored the token's hash; from then on the poller's lease (`app.take_poll_lease`) is refused for it, because Zalo treats polling and a webhook as exclusive. Only `postgres` may run that function, and no `fnb` command calls the Bot's `setWebhook` yet, so every bot is still polled by `fnb notify tick` until an operator sets both. A missing Bot token secret leaves a stop recorded without its confirmation.

### `zalo-oauth`

Built against a mock of Zalo's OAuth server (#206; Deno 11 tests in `handler.test.ts`, and the gated integration suite `packages/zalo/test/integration/token-jobs.test.ts`, which runs the handler and its Postgres adapter against the local stack). It connects to Postgres as `postgres` with `FNB_DB_URL` or the injected `SUPABASE_DB_URL`, like `oa-webhook`, sends no CORS header to any origin, and adds `referrer-policy: no-referrer` to the callback's answers, because the callback URL carries the code.

- **URL:** `<SUPABASE_URL>/functions/v1/zalo-oauth`, registered as the callback URL of each brand's Zalo App (#210). **Methods:** `GET` (the OA permission callback) and `POST` (a scheduled ticket).
- **Authorization:** none at the gateway (`verify_jwt = false`). A callback is accepted only with the `state` of a pending authorisation started by `fnb zalo oa authorize`; a ticket only when it is live in `app.zalo_token_tickets` (ADR-028).
- **Callback (`GET`):** `?code=<code>&state=<state>&oa_id=<OA id>`, each given at most once. The function claims the pending row by the state's SHA-256 (`app.claim_oa_authorization`; single use, 10 minutes), checks that `oa_id`, when present, is the brand's OA, reads the App secret named by `zalo_apps.secret_name` (`ZALO_APP_SECRET_<BRAND>`), exchanges the code once with the PKCE verifier at `POST https://oauth.zaloapp.com/v4/oa/access_token` (`secret_key` header; `app_id`, `code`, `grant_type=authorization_code`, `code_verifier`) and stores the pair in `zalo_tokens` (`app.save_zalo_tokens`), which also resolves an open `zalo_token_failed` episode of the brand's OA pair.
- **Ticket (`POST`):** `{"ticket": "<uuid>"}`, at most 1,024 bytes. Once `select app.enable_zalo_token_jobs('<function URL>');` has run, `pg_cron` runs `app.dispatch_zalo_tokens()` hourly at minute 41: it checks the OA package expiries and issues one ticket per stored pair past its refresh age (11 hours for the OA pair, 20 hours for the developer pair) that has none waiting. The function claims the ticket (`app.claim_zalo_token_ticket`) before anything else and refreshes that pair as `fnb zalo oa refresh` does, under the same lock, raising alerts with the source `scheduler`. An operator issues a manual ticket as `postgres` with `select app.issue_zalo_token_ticket('<brand id>', 'oa');`.

| Status | Body | When |
|---|---|---|
| 200 | `{"ok": true, "brand": "brand-1"}` | callback: the pair is stored |
| 400 | `invalid_state`, `expired_state` | callback: no pending authorisation has this state (wrong, used or purged), or its 10 minutes are over; the row is deleted either way |
| 400 | `invalid_code`, `wrong_oa`, `invalid_callback`, `declined` | callback: no usable code, an `oa_id` of another OA, a parameter given twice, or `error` without a code |
| 502 | `refused` with `zalo_error`, `unanswered` | callback: Zalo refused the code, or did not answer in 10 seconds |
| 200 | `{"outcome": "refreshed", "version": n}`, `{"outcome": "fresh", "version": n, "age_seconds": s}`, `{"outcome": "missing"}` | ticket: refreshed, younger than its refresh age, or no pair stored (or the brand left the jobs) |
| 502 | `{"outcome": "refused", "zalo_error": n, "alert": "opened"}`, `{"outcome": "uncertain", "failure": "timeout", "alert": "none"}` | ticket: Zalo refused the refresh, or its answer was lost; a lost answer is never retried with the same refresh token |
| 500 | `{"outcome": "not_configured", "alert": "opened"}` | ticket: the App secret is not set |
| 400 | `invalid_ticket`, `invalid_json` | the ticket is not a UUID, or the body is not a JSON object |
| 401 | `invalid_ticket` | the claim found no live ticket, or (with `ZALO_INTEGRATION=1`) the ticket's tenant is not the fixture named by `ZALO_TENANT_ID` |
| 405 | `method_not_allowed` | neither `GET` nor `POST` |
| 500 | `not_configured` | the database URL is missing or would allow plaintext, or `ZALO_OAUTH_BASE_URL` is set outside an integration run |

Its log lines hold outcomes and Zalo error codes only; the code, the state, the tokens and the App secret are added to the redactor before anything is logged. **Open until #210:** the exact answer and error shapes of Zalo's OAuth endpoints and the path, credentials and answer of the developer-token refresh (built against `POST https://oauth.zaloapp.com/v4/access_token` with the brand's App secret) are confirmed on the real accounts.

### `sync-incremental`

Verified locally (phase 7); the deploy to the cloud project waits for owner. Engine, schedule and runbook: [`sync.md`](sync.md#edge-function-sync-incremental).

- **URL:** `<SUPABASE_URL>/functions/v1/sync-incremental`; locally `http://127.0.0.1:54321/functions/v1/sync-incremental` while `pnpm exec supabase functions serve --env-file <file>` runs.
- **Method:** `POST`.
- **Authorization:** no API key and no JWT (`verify_jwt = false` under `[functions.sync-incremental]`). The body carries a single-use ticket instead (ADR-028). Once `select app.enable_incremental_sync('<function URL>');` has run, `pg_cron` runs `app.dispatch_incremental_sync()` every 30 minutes by default; it issues one ticket per due store in `app.incremental_sync_tickets` and posts only its id through `pg_net`. An operator issues a manual ticket as `postgres` with `select app.issue_incremental_sync_ticket('<store id>');`. A ticket lives 10 minutes by default (`ticket_lifetime`, 1 minute to 1 hour) and is deleted when it is claimed.
- **Body:** `{"ticket": "<uuid>"}`; add `"wait": true` to wait for the run and get its report.

| Status | Body | When |
|---|---|---|
| 202 | `{"accepted": true}` | the ticket was claimed; the run goes on in the background (`EdgeRuntime.waitUntil`) |
| 200 | the run report | `"wait": true` and the run did not fail |
| 500 | the run report, `"outcome": "failed"` | `"wait": true` and the run failed |
| 400 | `{"error": "the body must be JSON with a ticket id"}` | the body is not JSON, or `ticket` is not a UUID |
| 401 | `{"error": "unknown, used or expired ticket"}` | the claim found no live ticket |
| 405 | `{"error": "send a POST request with a dispatch ticket"}` | any other method |
| 429 | `{"error": "too many tickets are being claimed, retry"}` | 32 claims already wait on this worker (`CLAIM_QUEUE_LIMIT`) |
| 500 | `{"error": "the function is not configured"}` | no database URL, a database URL that would allow plaintext to a remote host, an unreadable `POS_ACCOUNTS_JSON`, or invalid budget variables |
| 503 | `{"error": "the database is unavailable"}` | the claim could not reach the database |

The function checks in this order: method, body, configuration, claim queue, claim. The run report (`outcomeReport` in `packages/runner/src/report.ts`) holds `outcome` (`ran`, `failed` or `skipped`) and a `label` that names the account and store by position, never by name. A skipped run adds `reason` (`store_unknown`, `store_inactive`, `account_paused` or `account_auth_failed`). Any other run adds `minutes_without_sync` and `http_requests`; a failed one adds `stage` (`config`, `connect`, `auth` or `run`) and `error`. A run with a summary adds `status`, `stopped`, `days` (`checked`, `changed`, `synced`, `handed_off`), `connector_calls`, `retries`, `pulled_sales`, `inserted`, `updated`, `voided`, `checks_unmatched`, `refresh`, `stale_days_refreshed`, `duration_ms`, `cpu_estimate_ms` and `flags_warn`. When the run aborts before it reports, the body is `{"outcome": "failed", "stage": "runner", "error": "…"}`. Environment and secrets: [`sync.md`](sync.md#edge-function-sync-incremental) and [`secrets.md`](secrets.md).

### `voucher-callback`

Built locally against synthetic payloads (#243; Deno 12 tests in `handler.test.ts`, the gated integration suite `integration.test.ts` with `VOUCHER_CALLBACK_INTEGRATION=1` and `DATABASE_URL` of the local stack, and pgTAP `95_voucher_callback.sql`). It is the restaurant-hosted validation callback of an iPOS CRM multi-use e-voucher programme (rail 2, `crm_callback`): the POS posts the code a cashier typed and the bill lines, and the function answers the discount. It connects to Postgres as `postgres` like `oa-webhook` and sends no CORS header. **It is shipped switched off:** every store answers `disabled` (0 ₫) until its `coupon_rails` row has `callback_enabled = true`, which the plan leaves until the iPOS hotline has answered questions 6 to 8 of [the integration design](deep-dives/ipos-loyalty-integration-design.md#questions-for-the-ipos-hotline).

- **URL:** `<SUPABASE_URL>/functions/v1/voucher-callback/<path segment>`. The segment is 43 base64url characters drawn by `fnb loyalty callback-path issue --tenant <slug>` (`app.issue_voucher_callback_path`), shown once and kept only as its SHA-256 in `app.voucher_callback_paths`; it names the tenant. **Method:** `POST`.
- **Authorization:** none at the gateway (`verify_jwt = false`); iPOS documents no authentication, so the secret path is the credential. A path that is not exactly one well-formed segment after the function name gets 404 before the body is read and without a database call; a well-formed segment of no tenant gets 404 after one read-only lookup. The optional source allow-list is `coupon_rails.callback_ip_allowlist` of the store (of every `crm_callback` rail of the tenant while the store is unknown), checked against the trusted source address, never a header the caller sets alone: by default the address of the connection that reached the function; with the function setting `VOUCHER_CALLBACK_PROXY_HOPS` = N (1 to 5, for N proxies the platform puts in front of the function) the N-th `x-forwarded-for` entry from the right, the one the outermost trusted proxy appended, so entries the caller wrote to its left are ignored. Fewer entries than N, an invalid value of the setting, or an entry that is no address give no address, which a non-empty allow-list refuses (403).
- **Body (vendor payload, field names verified on huongdan.ipos.vn, 2024-06-10; everything else assumed):** a JSON object of at most 65,536 bytes with `Pos_Parent`, `Pos_Id`, `Coupon_Code`, `Membership_Id`, `Sale_Tran_Id`, `Created_At`, `Code`, `Date_Start`, `Date_End` and `Voucher_Order_Line[]` (`Item_Type_Id`, `Item_Id`, `Description`, `Quantity`, `Amount`, `Pr_Key`, `Price_Sale`, `Discount`, `Detail_State`, `Package_Id`). The adapter `@fnb/connector-ipos/voucher-callback` (version `ipos-crm-callback.fields-2024-06-10.semantics-assumed.1`) reads it into canonical values; no vendor field name reaches the handler or the database (ADR-004). **Assumptions, to be confirmed by the hotline:** the method is `POST` with a JSON body; `Pos_Id` is the store's `fb_store_id`, which equals the `pos_id` of its synced invoices, and is configured as `coupon_rails.callback_store_ref`; `Sale_Tran_Id` is the sale's `tran_id`, so the synced invoice whose external id it is confirms the redemption; `Coupon_Code` is the code the cashier typed, which only works if the POS forwards a customer-specific code at all; `Membership_Id` is a phone when it reads as one; a line's net value is `Amount` − `Discount`, `Amount` being at most `Price_Sale` × `Quantity`; `Code`, `Created_At`, `Date_Start` and `Date_End` are not used.
- **Checks before the database:** `Coupon_Code` 1 to 64 characters without spaces, `Pos_Id` and `Sale_Tran_Id` 1 to 100 characters, at most 300 lines, each with an item, a quantity above 0 and at most 10,000, a non-negative amount at most `Price_Sale` × `Quantity` + 1 ₫, a line discount at most its amount, a unit price at most 100,000,000 ₫ and a bill at most 1,000,000,000 ₫.
- **Decision:** one call of `app.answer_voucher_callback` (service role only) within a 2,500 ms budget, documented in [schema.md](schema.md#voucher-callback-phase-16b). An accepted answer is kept per store, sale and redemption, so the same `Sale_Tran_Id` always gets the first discount back; the code then answers 0 ₫ with "Mã đã được sử dụng" to any other sale. A refusal binds nothing: the cashier may correct the bill and type the code again under the same sale.
- **Answer (assumed shape):** the posted object echoed with `Discount_Amount` (whole dong) and `Discount_Description` added. The vendor's sample also shows a result `Code`, whose accept and refuse values are undocumented; the function echoes the posted `Code` unchanged until the hotline names them.

| Status | `Discount_Amount`, `Discount_Description` | When |
|---|---|---|
| 200 | the discount, the reward's name | accepted, or a replay of the same sale |
| 200 | 0, a Vietnamese reason | `disabled`, `unknown_store` (no active callback rail carries the store reference), `wrong_programme`, `unknown_code`, `wrong_store`, `used` ("Mã đã được sử dụng"), `expired`, `released`, `wrong_member`, `below_minimum`, `not_applicable`, or `busy` when the database did not answer within the budget (a retry of the same sale then gets the answer the database stored) |
| 400 | 0, "Yêu cầu không hợp lệ" | not JSON, or a field missing or of the wrong type |
| 403 | 0, "Địa chỉ gọi không được phép" | the source address is outside a non-empty allow-list |
| 404 | `{"error": "not_found"}` | a wrong path |
| 405 | `method_not_allowed` | any method but `POST` on a valid path |
| 413 | `body_too_large` | more than 65,536 bytes |
| 422 | 0, "Số tiền trên hóa đơn không hợp lệ" | an amount out of the ranges above |
| 500 | `internal_error`, `not_configured` | the database failed, or no database URL |

The wrong path, a malformed body, an amount out of range and a refused address write nothing; every other decision writes one `app.voucher_callback_log` row (time, store, outcome, discount, latency). Log lines carry the outcome, whether a discount was given and the duration; the path segment, the code, the sale reference and a member phone are added to the redactor first.

### `counter-session`

Built against the mock (ADR-066; Deno 11 tests in `handler.test.ts` and, for the email and PIN sign-in of ADR-087, 14 in `pin.test.ts`; the counter app's Playwright suite signs in through it on the local stack). The counter web app (`apps/counter`) reads every answer below.

- **URL:** `<SUPABASE_URL>/functions/v1/counter-session`. **Method:** `POST`; `OPTIONS` answers the preflight of an allowed origin: the origins of `COUNTER_REDIRECT_URIS`, and a loopback origin only with `ZALO_LOCAL_DEV=1`.
- **Authorization:** none at the gateway (`verify_jwt = false`); the sealed state, Zalo's authorisation code with the PKCE verifier, the sealed ticket, or the email and PIN is the credential.
- **Configuration:** `COUNTER_REDIRECT_URIS`, the exact https addresses the counter app comes back to after Zalo (comma separated, registered as the Zalo App's callback): the app's own address with its base path and the slash at the end (`https://<host>/` or, in a folder of a shared host such as the Pages site, `https://<host>/<repository>/counter/`; letters, digits, `-`, `_` and `/` after the host, at most 200 characters, no query or file name); the brand's App secret as for `zalo-session`; `ZALO_RELAY_KEY` for the relay; `ZALO_OAUTH_BASE_URL` (a loopback mock) only with `ZALO_LOCAL_DEV=1` or `ZALO_INTEGRATION=1`.
- **Bodies:**
  - `{"action": "start", "brand", "redirect_uri", "code_challenge"}` (the S256 challenge of a verifier the browser keeps) → `{"status": "authorize", "authorize_url", "state"}`: Zalo's `/v4/permission` page with the app id, the address, the challenge and a state sealed with AES-GCM under a key derived from the App secret, binding the challenge, the address and ten minutes.
  - `{"action": "callback", "brand", "redirect_uri", "code", "state", "code_verifier"}`: the state must open, not be expired, name the same address and the verifier's challenge; then the code is exchanged at `oauth.zaloapp.com/v4/access_token` with the App secret and the verifier and the person read from `GET /v2.0/me` (both through the relay of ADR-057 when a relay is set: the relay carries this one POST with exactly four form fields), and `zalo_session_sign_in` decides.
  - `{"action": "pair", "brand", "ticket", "pairing_code"?, "notice"?}`: the ticket of an `unpaired` or `notice_required` answer with a pairing code and/or the staff notice acceptance, through `zalo_session_pair` as `zalo-session` does (a fresh login when the database asks for one).
  - `{"action": "pin", "brand", "email", "pin", "notice"?}` (ADR-087, section 3.41): a sign-in email (one address, at most 254 characters, lower-cased) and a PIN of 4 to 6 digits; `notice` `{version, shown_at}` when the answer before was `notice_required`. The function keys the caller's /24 or /64 (taken `WEB_ORDER_PROXY_HOPS` trusted hops from the end of `x-forwarded-for`, as `web-order-session`) under a key derived from the service key and hands it with the email and PIN to `counter_pin_sign_in`; it creates the first login of an invited person as the pairing does and mints the session as above.
  - `{"action": "methods", "brand"}` → `{"status": "methods", "zalo", "pin": true}`: `zalo` is true when the brand has one active Zalo App; the counter then offers both sign-ins, else the PIN alone.

| Status | Body | When |
|---|---|---|
| 200 | `{"status": "authorize", "authorize_url", "state"}` | start |
| 200 | `{"status": "bound", "access_token", "refresh_token", "expires_at", "member": {"display_name", "role", "stores", "store_ids", "tenant_id"}}` | an owner, manager or staff member of the brand's tenant; `store_ids` the brand's stores in their scope |
| 200 | `{"status": "unpaired", "ticket", "ticket_expires_at", "reason"?, "retry_after"?, "notice"?, "contact"?}` | the roster does not know the person: no session; the person is recorded for the managers (`counter_record_blocked_signin`); the ticket (ten minutes) lets them type a pairing code |
| 200 | `{"status": "notice_required", "ticket", "ticket_expires_at", "notice"?, "contact"?}` | a person on the roster whose staff notice consent is missing or outdated |
| 200 | `{"status": "notice_required", "notice"?, "contact"?}` | `pin`: the PIN is right and the person must accept the staff notice first (no ticket: the form sends the email and PIN again with `notice`) |
| 200 | `{"status": "methods", "zalo", "pin"}` | methods |
| 400 | `invalid_action`, `invalid_request`, `invalid_brand`, `invalid_redirect`, `invalid_challenge`, `invalid_code`, `invalid_state`, `invalid_verifier`, `invalid_ticket`, `invalid_pairing_code`, `invalid_notice` | a malformed body (an unknown field included) |
| 401 | `state_refused` | a forged, expired or swapped state, another address or another verifier; Zalo is not asked |
| 401 | `zalo_code_refused`, `zalo_token_refused` | Zalo refused the code (used, expired, wrong verifier) or the token |
| 401 | `ticket_refused` | a forged or expired ticket, or one of another app |
| 400 | `invalid_email`, `invalid_pin` | `pin`: not one address, or not 4 to 6 digits |
| 401 | `pin_refused` | `pin`: a wrong PIN, an unknown email, or a person who may no longer sign in, all alike |
| 403 | `not_in_brand` | `pin`: none of the brand's stores is in the person's scope |
| 429 | `{"error": "locked", "retry_after"}` | `pin`: 5 misses of the email or 20 of the network within 15 minutes; the seconds left of the 15-minute lock; the same whether the email exists or not |
| 403 | `redirect_not_allowed`, `role_not_allowed`, `app_disabled` | an address not on the list; a viewer or publisher; a disabled app |
| 404 | `unknown_brand` | no Zalo App for the brand key |
| 500 | `not_configured`, `session_unavailable` | as for `zalo-session`; an OAuth override outside the local stack |
| 502 / 503 | `zalo_unavailable` / `backend_unavailable` | Zalo or the database did not answer |

Log lines name the outcome only (`authorise address issued`, `refused the state (expired)`, `unpaired; recorded for the managers`, `session minted: staff, 1 stores`), never a code, a verifier, a token, a ticket, the Zalo id or the name.

### `checkout-order`

Built against fakes (ADR-067; Deno 8 tests). The customer app's payment step and the counter's VietQR tab call it.

- **URL:** `<SUPABASE_URL>/functions/v1/checkout-order`. **Method:** `POST`; `OPTIONS` answers the preflight of the Mini App's origins, the origins of `COUNTER_REDIRECT_URIS`, and a loopback origin only with `ZALO_LOCAL_DEV=1`.
- **Authorization:** the caller's Supabase session (`verify_jwt = true`, and the function asks Supabase Auth again); the user comes from the session, never from the body.
- **Configuration:** the secrets the provider rows name (`ZALO_CHECKOUT_KEY_<BRAND>`, `PAYMENT_BANK_<NAME>`); `PAYMENTS_MOCK=on` lets the mock bank run (local and tests only).
- **Bodies** (at most 4 KB, no other field):
  - `{"action": "start", "order_id", "method": "zalo_checkout" | "vietqr", "idempotency_key", "for"?: "customer" | "counter"}` → `{"state": "pending", "refusal": null, "replayed", "payment": {"id", "order_id", "method", "amount", "reference", "expires_at", "mode", "checkout", "qr"}}`: `checkout` `{amount, desc, item, extradata, method, mac}` for a wallet (passed to `CheckoutSDK.createOrder` as received; the MAC is made here with the brand's private key), `qr` `{payload, bank_bin, bank_name, account_number, account_name, amount, reference, popup_method}` for a VietQR; or `{"state": "refused", "refusal", "replayed": false, "payment": null}` with the refusals of `checkout_begin`.
  - `{"action": "link", "order_id", "payment_id", "platform_order_id"}` → `{"state": "linked" | "refused", "refusal"}`.

| Status | Body | When |
|---|---|---|
| 200 | as above | started, resumed, refused or linked |
| 400 | `invalid_request`, `invalid_json` | a malformed body, an unknown field, a wallet for the counter |
| 401 | `unauthorized` | no session, or one Supabase does not know |
| 405, 413 | `method_not_allowed`, `body_too_large` | |
| 500 | `not_configured` | a provider row naming an unset secret, a mock where mocks are off, a row out of shape |
| 503 | `backend_unavailable` | the database did not answer |

Log lines name the action, the method and the outcome only, never a key, a session or a MAC.

### `checkout-webhook`

Built against fakes (ADR-068; Deno 7 tests). Zalo's Checkout SDK posts its callback and notify here.

- **URL:** `<SUPABASE_URL>/functions/v1/checkout-webhook/callback` (the Callback URL of the Mini App's Checkout settings) and `/checkout-webhook/notify` (the Notify URL). **Method:** `POST`; any other path is 404.
- **Authorization:** none at the gateway (`verify_jwt = false`); `mac` and `overallMac` under the brand's private key (both required for a callback), the brand found by `data.appId`.
- **Configuration:** `ZALO_CHECKOUT_KEY_<BRAND>`; `CHECKOUT_WEBHOOK_IPS` (comma separated; default Zalo's `118.102.2.29` and `49.213.78.2`), `CHECKOUT_WEBHOOK_IP_MODE` (`observe` by default: an unlisted address is logged and the MACs decide; `enforce`: refused), `CHECKOUT_WEBHOOK_PROXY_HOPS` (0 to 5).
- **Answers** (Zalo's format, `{returnCode, returnMessage}`): `1` handled (applied, failed, kept for a manager or ignored), `2` a transaction already handled, `-1` refused (an unverified or malformed body, an unknown app, an unlisted address in enforce mode, any notify: cash and bank transfer are not offered in the sheet), `0` with HTTP 500 when the database could not be reached (the job asks Zalo again).

### `bank-webhook`

Built against fakes (ADR-068; Deno 6 tests). The service that watches a store's account posts each transfer here.

- **URL:** `<SUPABASE_URL>/functions/v1/bank-webhook/<provider id>` (the `webhook_path` of `checkout_set_provider`). **Method:** `POST`.
- **Authorization:** none at the gateway (`verify_jwt = false`); the row's adapter proves the post with the row's secret: `sepay` an `Authorization: Apikey <key>` header, `mock` `x-mock-signature: t=<ms>,v1=<hex HMAC-SHA256 of "<t>.<body>">` within five minutes (with `PAYMENTS_MOCK=on` only).
- **Answers** (the service's format): 2xx when handled (`{"success": true}` for SePay, `{"ok": true}` for the mock), 401 when unverified, 404 for an unknown provider, 500 when the database could not be reached (so the service sends it again). Each incoming transfer goes to `checkout_settle` with the reference-shaped words of its text; money out is ignored.

### `payments-job`

Built against fakes (ADR-068; Deno 6 tests). The minute job `checkout-tick` posts here.

- **URL:** `<SUPABASE_URL>/functions/v1/payments-job`. **Method:** `POST` `{"ticket": "<uuid>"}`.
- **Authorization:** none at the gateway (`verify_jwt = false`); the single-use ticket, claimed with `checkout_job_claim` (401 `ticket_refused` otherwise).
- **Configuration:** the Checkout keys; `ZALO_RELAY_KEY` for the relay of ADR-057, which carries exactly Zalo's four payment calls; `ZALO_PAYMENT_BASE_URL` (a loopback mock) only with `ZALO_LOCAL_DEV=1`, `ZALO_INTEGRATION=1` or `PAYMENTS_MOCK=on`.
- **Work:** re-queries (`getOrderStatus`; an answer naming another reference is not applied), wallet refunds (`createRefund`, then `getRefundStatus`, settled with `checkout_refund_confirm`), reports of paid bank-transfer popups (`purchase-payment`), within 25 seconds; answers the counts `{requeried, settled, refunds_sent, refunds_settled, reported, errors}`.

### `einvoice-job`

Built against fakes and the mock provider (ADR-069; Deno 8 tests). The minute job `einvoice-tick` posts here.

- **URL:** `<SUPABASE_URL>/functions/v1/einvoice-job`. **Method:** `POST` `{"ticket": "<uuid>"}`.
- **Authorization:** none at the gateway (`verify_jwt = false`); the single-use ticket, claimed with `einvoice_job_claim` (401 `ticket_refused` otherwise).
- **Configuration:** the provider's credentials in the `EINVOICE_KEY_` secret its row names; `EINVOICE_MOCK=on` lets the mock provider run (local and e2e only; never live); `EINVOICE_MAILER=mock` sends the company invoice emails through the mock mailer (no real email provider yet; without it an email is reported `no_mailer`).
- **Work:** `einvoice_job_work`, then for each document: asks the provider first when an attempt was already made, then issues, replaces, adjusts or cancels (a refused cancellation becomes an adjustment to zero), and reports `einvoice_job_result` under the document's claim with the provider's numbers, `not_found` or an error class; then the emails; within 25 seconds. Answers the counts `{issued, not_found, failed, emailed, email_failed, errors}`. The log holds counts and classes only, never a buyer's data.

### `web-requests`

Built (native-till.md section 12; Deno 12 tests in `handler.test.ts` against a fake database; pgTAP `281_web_request_hours.sql` for the database's side). The café website's forms post here without a login: a booking now, a workshop sign-up, a hold of an item and a job application through the same contract, each taken only where the store switched the kind on (`store_ordering_settings.request_kinds`). No third-party service is called.

- **URL:** `<SUPABASE_URL>/functions/v1/web-requests`. **Method:** `POST` with `Content-Type: application/json` (so the browser sends a preflight); `OPTIONS` answers the preflight of an allowed origin only.
- **Authorization:** none at the gateway (`verify_jwt = false`) and none from the site: no `apikey` or `Authorization` header is needed. The origin decides the brand.
- **Configuration:** `WEB_REQUEST_ORIGINS`, the website's exact https origins, each with the brand its requests belong to, comma separated: `https://www.example.com=<brand uuid>,https://example.com=<brand uuid>` (an http origin, an origin without a brand id or anything else is ignored; a loopback origin only with `ZALO_LOCAL_DEV=1`); `WEB_REQUEST_KEY`, a random secret (at least 32 characters) under which the function derives the client key; the service key as for every function.
- **Body** (at most 4,096 bytes; exactly these fields, any other one, `__proto__` included, is `invalid_request`):

| Field | Kind | Rule |
|---|---|---|
| `kind` | all | `booking`, `workshop`, `hold` or `application` |
| `store` | all | the store's customer code (as in the customer app's links), 1–40 of `A-Z a-z 0-9 _ -` |
| `request_id` | all | a UUID the page makes once per form; sending it again is a replay, never a second request |
| `name` | all | 1–60 characters, no control character |
| `phone` | all | a Vietnamese number: `0`, `84` or `+84`, then 9 or 10 digits starting 2, 3, 5, 7, 8 or 9; spaces, dots, dashes and brackets are ignored |
| `date`, `time` | booking, workshop, hold (an application may leave both out) | a real `YYYY-MM-DD` and `HH:MM` (00:00–23:59), read in Vietnam time; the database wants 30 minutes to 60 days ahead and, for a booking or a hold, inside the store's opening hours on a day it is open |
| `guests` | booking only | a whole number 1–20 |
| `subject` | workshop, hold, application (optional for a booking) | 1–100: which workshop, which item, which position |
| `note` | optional | up to 500 characters on one line |
| `website` | all | the honeypot: a hidden field the page leaves empty |
| `elapsed_ms` | all | whole milliseconds since the form was shown, 0 to 86,400,000 |

- **Abuse defences:** a filled honeypot or `elapsed_ms` under 3,000 answers exactly like a success and stores nothing; the client key is HMAC-SHA-256 under `WEB_REQUEST_KEY` of the caller's address (`x-forwarded-for`) and user agent, so neither reaches the database, which keeps the SHA-256 of the key for its limits (3 requests an hour per client, 100 an hour per store, 3 new requests per client) and the replay; no answer repeats what was sent.

| Status | Body | When |
|---|---|---|
| 200 | `{"state": "submitted", "replayed": false}` | the request is in the store's inbox (also the answer to a honeypot or a form sent too fast) |
| 200 | `{"state": "submitted", "replayed": true}` | the same `request_id` with the same fields again |
| 400 | `{"error": "invalid_field", "field": "<name>"}` | the first field that fails its rule, named, never echoed |
| 400 | `invalid_request`, `invalid_json`, `invalid_body` (as `{"error": …}`) | an unknown field, a body that is not a JSON object, or not UTF-8 |
| 403 | `{"error": "origin_not_allowed"}` | an origin not in `WEB_REQUEST_ORIGINS`, or none; no CORS header |
| 405 | `method_not_allowed` | any method but `POST` and `OPTIONS` |
| 413 | `body_too_large` | more than 4,096 bytes |
| 415 | `unsupported_media_type` | not `application/json` |
| 422 | `{"state": "refused", "refusal": "<code>"}` | `store_unknown`, `kind_not_offered`, `too_many_open_requests`, `name_invalid`, `phone_invalid`, `party_size_invalid`, `time_invalid`, `time_outside_hours`, `subject_invalid`, `note_invalid`, `request_conflict` (the `request_id` was used with other fields) |
| 429 | `{"state": "refused", "refusal": "rate_limited"}` with `Retry-After` (seconds) | the client's or the store's hourly limit |
| 500 | `not_configured` | `WEB_REQUEST_KEY` or the service key missing |
| 502 / 503 | `unexpected_answer` / `backend_unavailable` | the database answered something unknown, or did not answer |

Every answer carries `x-request-id`; an error body also `request_id`. Log lines name the outcome only (`submitted booking`, `refused: time_outside_hours`, `refused: invalid_field phone`, `dropped: honeypot or too fast`), never a name, a phone, an address or the key.

### `web-order-session`

Built (ADR-086; Deno 25 tests in `handler.test.ts` against a fake database and a fake Auth; pgTAP `377_web_guest_sign_in.sql` for the database's side). The ordering website signs a guest in here, without a login of its own, and gets a Supabase session of a web guest of the brand (section 3.40).

- **URL:** `<SUPABASE_URL>/functions/v1/web-order-session`. **Method:** `POST` with `Content-Type: application/json`; `OPTIONS` answers the preflight of an allowed origin only.
- **Authorization:** none at the gateway (`verify_jwt = false`). The origin decides the brand. A page that already holds a guest session sends its access token as `Authorization: Bearer <token>` with its device id, so the same guest is re-used; the function verifies the token with Auth, and the database re-uses the guest only when it is a guest of this brand on this device. Any other token (the project key, a Mini App customer's, an expired one) is ignored.
- **Configuration:** `WEB_ORDER_ORIGINS`, the exact https origins of the ordering pages with their brands, `https://order.example.com=<brand uuid>,…` (a loopback origin only with `ZALO_LOCAL_DEV=1`), which must agree with `app.web_order_origins`; `WEB_ORDER_KEY`, a random secret (at least 32 characters) for the device id and the two keys; `WEB_ORDER_PROXY_HOPS`, the number of trusted proxies in front of the function (0 to 5; 0 or unset reads the connection's address), from whose end of `x-forwarded-for` the address is taken; the service key as for every function.
- **Body** (at most 1,024 bytes; exactly these fields, any other one is `invalid_request`):

| Field | Rule |
|---|---|
| `mode` | `table`, `delivery` or `takeaway` |
| `store` | the store's customer code, 1–40 of `A-Z a-z 0-9 _ -` |
| `table_token` | with `table` only, and required there: the token of the table card, 16–64 of `A-Z a-z 0-9 _ -` |
| `device` | optional: the device id this function gave the page earlier (kept in local storage), at most 100 characters; an id that does not verify for this brand is replaced by a new one |
| `elapsed_ms` | optional: whole milliseconds since the page opened, 0 to 86,400,000 |

- **Keys:** the device id is `<uuid>.<HMAC-SHA-256 under WEB_ORDER_KEY of the uuid and the brand>`; the database gets HMACs of the device uuid and of the caller's /24 (IPv4) or /64 (IPv6) network, never the address, the user agent or the device id.

| Status | Body | When |
|---|---|---|
| 200 | `{"state": "created" \| "reused", "session": {"access_token", "refresh_token", "expires_at"}, "device", "mode", "table": {"label", "area"} \| null, "gate_expires_at"}` | a new guest, or the guest of the token on this device; the page keeps `device` and sets the session in supabase-js |
| 400 | `invalid_request`, `invalid_json`, `invalid_body` | an unknown field, a field out of its rule, a body that is not a JSON object |
| 403 | `origin_not_allowed` | an origin not in `WEB_ORDER_ORIGINS`, or none; no CORS header |
| 405 / 413 / 415 | `method_not_allowed` / `body_too_large` / `unsupported_media_type` | |
| 422 | `{"state": "refused", "refusal": "<code>"}` | `mode_not_offered`, `store_unknown`, `table_unknown`, `blocked`, `not_accepting` (with `ordering`, the store's ordering state; the ordering page reads its `opens_at`, `closes_at`, `reason` and `closure_ends_on` for the line of hours it shows with the shop's contact, and asks again once `opens_at` has passed, [apps/order-web](../apps/order-web/README.md#the-shops-contact)) |
| 429 | `{"state": "refused", "refusal": "rate_limited" \| "busy_try_later" \| "over_capacity"}` with `Retry-After` (seconds) | a limit of the device, the network, the store or the project |
| 500 | `not_configured` | `WEB_ORDER_KEY` or the service key missing, or `WEB_ORDER_PROXY_HOPS` not 0 to 5 |
| 502 / 503 | `unexpected_answer` / `backend_unavailable` | the database answered something unknown, or Auth or the database did not answer |

When the database asks for a new guest, the function creates an Auth user `guest-<uuid>@guest.invalid` (a reserved domain that can receive nothing) with `app_metadata` `{kind: "customer", channel: "web", tenant_id, brand_id, customer_id: null}` and binds it; if the binding is refused or fails, the user is deleted again. Every answer carries `x-request-id`. Log lines name the outcome only (`created table`, `reused delivery`, `refused: rate_limited`, `device id not verified: a new one is issued`), never a token, an address, a device id, a store code or a table token.

### `notify`

Planned for step 12c; the function does not exist yet. Its database side is in place since step 12a (verified locally): `app.notify_tickets` holds single-use tickets on the ADR-028 pattern; `app.post_notify_ticket(p_reason)` posts only `{"ticket": id}` to the function through `pg_net`; `app.claim_notify_ticket(p_ticket)` claims a ticket once; `app.issue_notify_ticket(p_reason)` issues one for a manual run. Only `postgres` may execute them, and no schedule posts tickets yet. Today `fnb notify tick` on GitHub Actions (`notify.yml`, `sync.yml`) does the dispatcher's work. This section will give the route, the body and the responses once the function exists.

## 6. Command line

The `fnb` CLI talks to Postgres directly as `postgres`, not through this API. Its reference is in [`sync.md`, CLI reference](sync.md#cli-reference) and in [the README](../README.md#the-fnb-cli). Both still lack the commands of phase 12 (`digest`, `notify tick`, `notify status`, `notify test`, `notify link`, `notify unlink`, `notify job-failed`). Until they catch up, `pnpm --filter @fnb/jobs fnb -- <command> --help` gives the authoritative usage. The Zalo commands of phase 13 (#205) are `fnb zalo config set --tenant <slug> (--file <brand.json> | --brand <key> …)`, which writes a brand's Zalo App, OA and Mini App rows from flags or from a JSON file kept outside the repository (secret columns take a `ZALO_` name, never a value; a re-run with the same values changes nothing, different values for a stored row are refused), `fnb zalo config show --tenant <slug>` (with `CI` set, brands are numbered and only their states printed), and `fnb zalo bind --tenant <slug> --member <login e-mail> --brand <key>`, which prints a member's one-time binding code (refused in CI; a publisher login cannot be bound). The token jobs of #206 add five: `fnb zalo oa authorize --tenant <slug> --brand <key> [--redirect-uri <zalo-oauth URL>]` keeps a PKCE verifier and the state's hash for 10 minutes and prints the OA permission URL (refused in CI; the callback is `zalo-oauth`, by default `<SUPABASE_URL>/functions/v1/zalo-oauth`); `fnb zalo oa refresh [--tenant <slug>] [--brand <key>]` refreshes every OA pair older than 11 hours under its single-row lock, so a concurrent run reports the pair fresh and exits 0, and raises `oa_package_expiring` 30 and 7 days before a package ends; `fnb zalo zmp rotate [--tenant <slug>] [--brand <key>] [--force]` rotates every Mini App developer pair older than 20 hours; `ZALO_ZMP_REFRESH_TOKEN=<token> fnb zalo zmp seed --tenant <slug> --brand <key>` stores a brand's first developer pair by rotating that token once; `fnb zalo status [--tenant <slug>]` prints per brand the token ages, refreshes since stored, next refresh, package expiry, webhook mode and open `zalo_token_failed` episodes (numbered with `CI` set). The OA menu of #276 adds two: `fnb zalo oa-menu set --tenant <slug> --brand <key> [--file <menu.json>] [--form-image-url <https URL>]` writes the brand's menu, welcome and join texts (defaults for anything the file leaves out; the file kept outside the repository), and `fnb zalo oa-menu apply --tenant <slug> [--brand <key>] [--dry-run]` prints per brand the buttons and the diff against the menu applied last, and without `--dry-run` pushes a changed menu through the OA Open API with the brand's OA token and records it once Zalo accepts it (numbered, without labels or links, with `CI` set). Each reads the brand's App secret from `ZALO_APP_SECRET_<BRAND>`, registers every `ZALO_` secret value with `::add-mask::` first on GitHub Actions, never prints a token, and exits 1 when a brand's refresh failed, which also raises `zalo_token_failed`. `fnb datapack`, which reads the report functions as a member inside one snapshot, is described in [strategy.md, section 8](strategy.md#8-building-and-checking-a-pack-from-the-command-line). The rail commands of phase 16b (#243, #244) are `fnb loyalty codes import|status|export` and `fnb loyalty callback-path issue|revoke`, listed in [sync.md, CLI reference](sync.md#cli-reference).

## 7. Keeping this page current

Run the check after every migration that adds, drops or changes a function in `public`, or changes its grants:

```sh
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres pnpm docs:check-api
```

- **What it compares:** every function in `public` that `authenticated` may execute, leaving out extension members and trigger functions. Each needs one fenced `sql` block on this page that starts with `public.<name>(`, and whose arguments with their defaults and whose result equal `pg_get_function_arguments` and `pg_get_function_result`. Whitespace, line breaks and a `public.` prefix on a type do not count. The check also fails on a documented function that no longer exists, that `authenticated` may not execute, or that appears twice.
- **How it reads the catalogue:** with `DATABASE_URL` set, through the workspace's postgres client in a read-only transaction. For a host that is not local it asks for TLS (`sslmode=require`) unless the URL names a stricter mode, and it refuses a URL whose `sslmode` allows plaintext (`disable`, `allow`, `prefer`), as the Edge Function does. Without `DATABASE_URL` it falls back, for local use only, to `docker exec supabase_db_FNB_Managment psql` (the container is named after `project_id` in `supabase/config.toml`), also read-only.
- **Result:** exit 0 when in step; 1 when out of step, with each problem listed and a missing function printed as a block ready to paste; 2 on a usage or connection error. `--list` prints the functions found, and `--doc <file>` checks another file. Pass the database URL only in `DATABASE_URL`: an argument that is not an option is refused without being printed, and credentials inside a printed option, path or error are replaced by `<redacted>`.
- **Other code blocks:** a `sql` block on this page that does not document a signature must not start with `public.`; examples start with `select` or `set`.

CI does not run the check yet.

## 8. OpenAPI (Swagger) description

`docs/api/openapi.json` is PostgREST's own OpenAPI 2.0 (Swagger) description of `/rest/v1` as the role `authenticated` sees it: the functions of section 3 as `/rpc/<name>` and the tables and views of section 4, with their parameters, columns and types (164 functions and 101 tables and views on 2026-11-20). It holds the schema only, never data. It does not describe the Edge Function endpoints (section 5), the auth endpoints (`/auth/v1`) or the row-level security, which this page explains.

| What | Command |
|---|---|
| Browse it in Swagger UI | `pnpm docs:api`, then open `http://127.0.0.1:5290`. "Try it out" is switched off, so the page never calls the database |
| Regenerate it after a migration | `pnpm docs:openapi`, and commit the file in the same change as the migration |
| Check that it matches the database | `pnpm docs:check-openapi`; `pnpm verify` and CI's `database` job run it |

The export runs only against the local stack. It reads the API address, the publishable key and the local signing secret from `supabase status` and nothing else, refuses an address that is not local, signs a five-minute token that carries only the role `authenticated`, and refuses when the migrations applied to the local database differ from `supabase/migrations`, so the description always matches the repository. Keys are sorted and Biome formats the file, so a diff shows real changes only. Swagger UI is loaded from cdnjs at a pinned version.
