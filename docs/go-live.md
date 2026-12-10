# Go-live checklist for the first deployment

This is the shortest path from the repository to a working dashboard on real data. It assumes the repository is forked or owned by you, GitHub Pages is enabled with "GitHub Actions" as the source, and you have the POS logins for every account you want to sync. Everything shop-specific stays in your local `.env`, in GitHub secrets and in your Supabase project; nothing is committed. The names below match `docs/secrets.md`.

## 1. Create the Supabase project (owner, about 10 minutes)

1. At supabase.com create a project on the Free plan in the Singapore region (closest to Vietnam). Write down the database password you choose.
2. Project settings → API: copy the project URL, the publishable key (`sb_publishable_…`) and the secret key (`sb_secret_…`). Use the new key scheme, not the legacy `anon` / `service_role` JWTs.
3. Project settings → Database → Connect: copy the **Session pooler** connection string (port 5432) and append `?sslmode=require`. GitHub runners and most home networks have no IPv6, and the direct host is IPv6-only on the Free plan, so the pooler string is the one the jobs use. The CLI and the Edge Function ask for TLS on their own for any host that is not local; the suffix keeps every other tool you paste the string into from connecting in plaintext.
4. Project settings → General: copy the project reference (the short id in the URL).
5. Account → Access tokens: create a personal access token for the migration workflow.
6. Authentication → Sign In / Providers → Email: turn **off** "Allow new users to sign up" (members are invited by the CLI, never self-registered).
7. Authentication → URL configuration: set the Site URL to the address of the manager page (`https://<owner>.github.io/<repository>/`, or `https://manager.<domain>/` on a custom domain) and leave the redirect allow-list empty. Auth accepts a return address on the Site URL's own host, so the page's password-reset address (`?system=<id>`, the id of the reset request `sb_flow_id=<…>` and the hash route `#/mat-khau-moi`) needs no entry, and a return address on another host, or on another scheme and port together, falls back to the Site URL (checked on a local Auth server of the local stack's version, GoTrue 2.197.0; another scheme alone and another port alone were not tried, and your first reset on the deployed page confirms the rest for the hosted project). The host is all Auth compares, so every path on it is a valid return address, the counter's folder included. On a project site that host is `<owner>.github.io`, which serves every Pages site of the account: a link can then be made to return to any of them. For a cloud project that has members, put the manager page on a domain of its own (`https://manager.<domain>/`) and keep no other site on that host. Do not put `http://localhost:5173/**` into a cloud project's list: with it, anyone who knows a member's e-mail address can have Auth mail that member a link that hands the member's session to whatever answers on port 5173 of the device that opens it. The local stack has its own list in `supabase/config.toml`; add the entry to a cloud project only while someone develops against it, and remove it afterwards. A new project starts with the Site URL `http://localhost:3000`, and a reset link then leads nowhere. Where the manager page lists several systems, each system's Site URL also names the system (section 5c).
8. Optional now, required before inviting other people: Authentication → SMTP settings with your own provider. The built-in mailer only reaches addresses of your own Supabase team and sends two messages per hour.
9. Database → Settings → SSL Configuration: turn on **Enforce SSL on incoming connections**. A new project accepts plaintext connections; with enforcement the database and the pooler refuse any client that is misconfigured instead of letting it send the POS session token and the sales unencrypted. Applying it restarts the database briefly.

## 2. Put the values where the tools read them

Local `.env` (gitignored):

```
SUPABASE_URL=https://<ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_…
SUPABASE_SECRET_KEY=sb_secret_…
SUPABASE_DB_URL=postgresql://postgres.<ref>:<password>@<pooler-host>:5432/postgres?sslmode=require
SUPABASE_PROJECT_ID=<ref>
SUPABASE_DB_PASSWORD=<password>
SUPABASE_ACCESS_TOKEN=sbp_…
POS_ACCOUNTS_JSON=[{"key":"<slug>","connector":"ipos-fabi","email":"…","password":"…"}]
IPOS_APP_KEY=<the CMS application key>
```

GitHub → Settings → Secrets and variables → Actions:

| Kind | Name | Value |
|---|---|---|
| Secret | `SUPABASE_ACCESS_TOKEN` | the personal access token (the scopes a scoped token needs are in `docs/secrets.md`) |
| Secret | `SUPABASE_DB_PASSWORD` | the database password |
| Secret | `SUPABASE_PROJECT_ID` | the project reference |
| Secret | `SUPABASE_SECRET_KEY` | the secret API key |
| Secret | `SUPABASE_DB_URL` | the session-pooler connection string with `?sslmode=require` |
| Secret | `POS_ACCOUNTS_JSON` | the same JSON array as in `.env` |
| Secret | `IPOS_APP_KEY` | the CMS application key |
| Variable | `SUPABASE_URL` | the project URL |
| Variable | `SUPABASE_PUBLISHABLE_KEY` | the publishable key |
| Variable | `WEB_SYSTEMS_JSON` | optional: the list of systems the manager page opens, only when it should open more than one (section 5c) |

The web build reads only these variables; the secrets never reach the browser. Its base path (`/<repository>/` for a project site, `/` for a custom domain) comes from the Pages configuration, so there is no variable to set for it. Without the two variables the build is the demo: sample numbers, no login.

## 3. Apply the schema

Push to `main` (or run "Migrate database" from the Actions tab). The workflow links the project and runs `supabase db push`. It skips itself with a note until `SUPABASE_PROJECT_ID` exists, so an unconfigured fork never fails here.

## 4. Create the tenant, the first login and the POS accounts

From a machine with the `.env` above (the CLI reads it), one command per step:

```sh
pnpm --filter @fnb/jobs fnb -- tenant create --name "<your company>" --slug <tenant-slug> --currency VND --locale vi-VN --timezone Asia/Ho_Chi_Minh
FNB_MEMBER_PASSWORD='<a long password>' pnpm --filter @fnb/jobs fnb -- tenant add-member --tenant <tenant-slug> --email <you@example.com> --role owner
pnpm --filter @fnb/jobs fnb -- onboard --tenant <tenant-slug> --account <key-from-POS_ACCOUNTS_JSON>
pnpm --filter @fnb/jobs fnb -- sync window --account <key> --from <YYYY-MM-01> --to <yesterday> --kind backfill
pnpm --filter @fnb/jobs fnb -- status
```

`tenant add-member` also accepts `--password '<a long password>'` (it then lands in your shell history) or `--invite` (sends Supabase's invitation e-mail through your SMTP settings; its link confirms the address but signs nobody in on the manager page, so the member then sets a password with "Quên mật khẩu?" on the sign-in screen, a second e-mail: prefer the password). `onboard` authenticates through the connector, discovers the stores of that account and writes them with their timezone and business-day start, then loads the catalogue. Repeat `onboard` and `sync window` for every account. Give every `POS_ACCOUNTS_JSON` entry a neutral key such as `account-1` before onboarding it: the key is stored in the database and typed in commands, while the Actions log of this public repository refers to accounts only by their position in the array (`account 1` is the first entry), and `status` and `doctor` call an onboarded account that is not in the array `other 1`, `other 2`, … so it is never mistaken for an entry. One month per `sync window` call keeps each run inside the POS call budget; older history is loaded month by month, and `--dry-run` shows the counts before anything is written.

Locally the CLI reads `DATABASE_URL` before `SUPABASE_DB_URL`. If your `.env` still points `DATABASE_URL` at the local stack, run the commands against the cloud with `DATABASE_URL= pnpm --filter @fnb/jobs fnb -- …` (an empty value in the environment overrides the file). The full command reference and the runbook are in `docs/sync.md`.

## 5. Deploy the web app

Any push that touches `apps/web/**`, `apps/counter/**` or `packages/**` rebuilds and deploys the app to Pages. Open the Pages URL on your phone, sign in with the e-mail and password from step 4, pick the store, and compare "Hôm nay" with the POS overview for the same day.

## 5a. Open the counter app on the tablet (owner, about 10 minutes)

The same workflow puts the counter app (`apps/counter`, the till's tablet and the managers' phones) into the same Pages site, in the folder `counter/` beside the manager app: `https://<owner>.github.io/<repository>/counter/` on a project site, `https://<your domain>/counter/` on a custom domain. The manager app keeps its address. The counter build is the neutral one (no brand file), reads the same two repository variables as the web build and holds no secret; the build fails if its bundle does. The first time, run "Deploy web app" from the Actions tab, or merge a change that touches `apps/counter/**`.

The counter signs in with Zalo's web login, which comes back to the counter's own address. Tell both sides that address, written exactly as the browser shows it, with the slash at the end:

1. Supabase → Edge Functions → Secrets: set `COUNTER_REDIRECT_URIS` to the address, for example `https://<owner>.github.io/<repository>/counter/`. Several addresses are separated by commas, so keep the old one while you move to a custom domain. The function accepts only an `https` address whose path holds letters, digits, `-`, `_` and `/` (no dot, query or file name, at most 200 characters), compares it byte for byte, and lets the address's origin call `counter-session` and `checkout-order` from the browser. It reads the value on every request, so nothing is deployed.
2. Zalo developer console → the brand's Zalo App → the Zalo Login settings: add the same address to the callback URLs. One Zalo App serves the Mini Apps and the web login, so this is the App of section 8, not a new one.
3. Open the address on the tablet and tap "Đăng nhập bằng Zalo" with an account on the store's roster. "Chưa đăng nhập được. Thử lại." at once, or "Không có mạng" although the tablet is online, means step 1: the secret is missing, or differs from the address in the browser by a character (the slash at the end, the repository's spelling). Zalo's own error page after the tap means step 2.

Install it from the browser's menu ("Add to Home Screen"); the installed app opens the same folder. A custom domain later changes only the address: build again (the base path follows the Pages configuration), then repeat steps 1 and 2 with the new address.

## 5b. Sign-in settings and notifications (owner, about 20 minutes)

These are the owner's decisions; the delivery team only describes them.

1. **Password policy.** Supabase → Authentication → the password settings: choose the minimum length and the kinds of characters a password must hold for every login of the web app (owners, managers, viewers and the publisher). The local stack keeps Supabase's defaults; whatever you choose applies to new passwords only, so ask the existing logins to change theirs. The manager page's own rule is 8 characters; a stricter policy of the project is applied by Auth, and the page then says that the system did not take the password (longer, or other kinds of characters), so tell the members your rule.
2. **Two-factor sign-in (MFA).** Decide whether owners must use an authenticator app. The web app does not ask for a second factor yet; turning it on needs a change to the app first, so record the decision in #44 rather than switching it on in the dashboard.
3. **Notifications.** Set the channel secrets of [secrets.md](secrets.md) (`NOTIFY_ZALO_BOT_TOKEN`, `NOTIFY_EMAIL_API_KEY` with `NOTIFY_EMAIL_FROM`, and `NOTIFY_TELEGRAM_BOT_TOKEN` or `NOTIFY_WEBHOOK_SECRET` if you use them) on GitHub and as Edge Function secrets; store the app's address with `fnb notify setup --app-url <address>`; link each member's chat or e-mail with `fnb notify link` (the member confirms from their own chat); send one test message per destination with `fnb notify test --tenant <tenant-slug>`; then turn the dispatcher on as [notifications.md](notifications.md) describes. `fnb notify check` must answer green.
4. **Changing a password.** Supabase → Authentication → Sign In / Providers → Email: turn on the option that requires the current password for a password change (Auth's setting `GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD`) and "Secure password change" (a session older than a day must sign in again before a change). Without them, whoever holds a member's session (a device left signed in, a copied token) can replace the password through the API without knowing it, and the member is signed out everywhere. The manager page works with both: outside a recovery link its "Mật khẩu mới" form asks for the current password, signs in with it and sends it with the change, and a session from a reset link needs neither, for 15 minutes after the link was opened. The check is a new sign-in, so the page ends the session it replaced. Checked with direct API calls on a local Auth server (GoTrue 2.197.0) with both settings on, not through the page (the local stack keeps both off); the wording of the two options in the hosted dashboard was not checked either. So after switching them on, do one password change and one reset on the deployed page: they are the owner's check OC-05 in [test-plan.md](test-plan.md).

## 5c. A second system on the manager page (owner, about 15 minutes)

One manager page can open several systems (one Supabase project each, [shops.md](shops.md#one-manager-page-for-every-system)); the shop switcher in its top bar chooses the shop, and each system keeps its own logins. Until the variable of step 1 is set, the page is the one system of sections 1 to 5. Below, the page is at `https://manager.<domain>/` (on a project site read `https://<owner>.github.io/<repository>/`), and `<id>` is a system's id in [config/systems.json](../config/systems.json): `p1`, `p2`.

1. **The list.** GitHub → Settings → Secrets and variables → Actions → Variables: add the **variable** (not a secret) `WEB_SYSTEMS_JSON`, one object per system:

   ```json
   [
     {"id": "p1", "label": "<label 1>", "url": "https://<ref-1>.supabase.co", "publishableKey": "sb_publishable_<…>"},
     {"id": "p2", "label": "<label 2>", "url": "https://<ref-2>.supabase.co", "publishableKey": "sb_publishable_<…>"}
   ]
   ```

   Leave `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` as they are, and give that project's entry exactly the same URL and the same publishable key: the page then knows it as the project it opened before, so its members stay signed in and their devices keep their saved choices (language, period, and the shop and stores they had open), wherever the entry stands in the list. The page takes a listed system's key from the list and never from `SUPABASE_PUBLISHABLE_KEY`, so a later key rotation replaces the key in both places ([operations.md](operations.md#48-rotating-supabase-keys-and-provider-tokens)). The label is what the switcher shows for the system. Everything in the list is public (it ships in the page and stands once in the build's log), so write a neutral label while the repository is public and never paste a secret key: the run stops at its first step if the list holds one, and that key must then be rotated ([secrets.md](secrets.md#github-actions-variables-public-by-design)).
2. **Deploy.** Run "Deploy web app" from the Actions tab; changing a variable starts nothing by itself. The last line of the step "Build or use the placeholder" must read `systems check: 2 listed systems; entry 1 of 2 is the single project of before the list, so its members stay signed in` (the entry number is that project's place in the list, counted from 1). A warning there means one of two things, and the line says which: no entry has the URL of `SUPABASE_URL` (its members would sign in again and their saved choices would start over), or that entry's key is not `SUPABASE_PUBLISHABLE_KEY` (one of the two is an old key). The log names the build's own variables, `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`, each beside the repository variable it is set from. The warning compares the single project's entry only: a wrong key in any other entry shows no warning, so open `?system=<id>` for each other system and sign in once. Correct the list before members open the page. A list the build cannot read fails the run and names the entry and the field (there the entries count from 0: `1.publishableKey` is the key of the second; a field the list does not know is named by its entry alone, `1: Unrecognized key: "secretKey"`). The ids `demo` and `default` are the page's own and are refused in a list.

   **Going back.** Once members have opened the page with the list, do not clear the variable to undo it; correct the list instead. The page of one system does not use the sessions the listed page saved: when it starts it takes them off the device, and ends its own project's at Auth, so clearing the list signs every member of the current project out once on each device (they sign in again with their password). The same happens to a system that leaves the list or whose id changes: its saved session is removed from each device the next time the page opens there. If the list is removed all the same, put each project's Site URL back to the bare address first: a link Auth sends to `?system=<id>` names a system the one-system page refuses. A reset link that was requested before the switch, in either direction, no longer works: request a new one.
3. **Auth settings, in each project.** Authentication → URL configuration:

   | Setting | Value |
   |---|---|
   | Site URL | `https://manager.<domain>/?system=<id>` |
   | Redirect URLs | none: leave the list empty |
   | Sign In / Providers → Email | the two options of section 5b, step 4 (the current password for a password change, "Secure password change") |

   Do this after step 2, because a page of one system refuses `?system=<id>`. A reset link then returns as `https://manager.<domain>/?code=…&sb_flow_id=…&system=<id>#/mat-khau-moi` (`sb_flow_id` is the id the page gave that one request, so that an older link or a link of another request cannot use up its code), and a link Auth sends without the page's own return address still opens the right system. If the dashboard does not accept a Site URL with `?system=<id>`, keep the bare address there: the reset links the page asks for carry the id themselves.

   The Site URL alone makes the manager page's addresses valid return addresses: Auth accepts every address on the Site URL's host, so an entry `https://manager.<domain>/**` would add nothing, and `http://localhost:5173/**` does not belong in a cloud project (section 1, step 7). An entry is needed only if the Site URL has to be some other address. Auth matches an entry against the whole return address without its `#` part, and the page's reset address now ends in the request's id, so the entry is `https://manager.<domain>/?system=<id>&sb_flow_id=*` (an entry that stops at `?system=<id>` no longer matches, and the link would return to the Site URL). This pattern follows Auth's matching rule but was not tried on an Auth server: prefer a Site URL on the manager page's own host. These settings do not keep a system's links to its own id: a project's Auth also returns to `?system=<another id>` and to the counter's address when asked. The page does that part: it hands a code only to the system named beside it, another system cannot exchange that code, and a session's tokens in an address are never read and are removed from the address ([decisions.md ADR-088](decisions.md#adr-088--a-members-first-sign-in-on-the-manager-page-uses-a-password-the-owner-sets-not-an-invitation-link-each-systems-site-url-names-the-system)).
4. **The first member of the new system.** The tenant must exist in that system first (`tenant create` with the same values, [operations.md](operations.md#413-onboarding-a-new-shop-store-or-pos-account)). Give the command all of that system's values on its own line:

   ```sh
   DATABASE_URL='<that system's session pooler string>?sslmode=require' SUPABASE_URL='https://<ref-2>.supabase.co' SUPABASE_SECRET_KEY='<that system's secret key>' FNB_MEMBER_PASSWORD='<12 characters or more>' pnpm --filter @fnb/jobs fnb -- tenant add-member --tenant <tenant-slug> --email <address> --role owner
   ```

   Name the database `DATABASE_URL` here, not `SUPABASE_DB_URL`: outside CI the CLI reads `DATABASE_URL` first, also from the `.env` file, so an exported `SUPABASE_DB_URL` of the new system loses to a `DATABASE_URL` in `.env` that still points at the local stack or at the first system. A value given on the command line beats the file. The first line of the output says which variable was read and whether it is the local stack or a remote project, never the address. The command refuses to create a login when the database and the URL are two different projects, and a password under 12 characters. It must end with `login created for <address>`. `login exists for …; its password was left unchanged` for a login you meant to create means the command read a database that already has that address: the new system has no such login yet, and the member would meet "E-mail hoặc mật khẩu không đúng." there.

   No e-mail is sent. Tell the member the password in person. The member opens `https://manager.<domain>/?system=<id>`, signs in with the address and that password, and then chooses a password of their own at `https://manager.<domain>/?system=<id>#/mat-khau-moi`: the form names the system whose password it changes, asks for the current password (the one you told them) and the new one, and "Lưu mật khẩu" saves it. The new password has 8 characters or more, and whatever more the project's own policy asks for (section 5b, step 1): the page says so when the system refuses a password, and when the new one is the same as the current one. Nothing in the page links to that address yet, so give it to the member with the password ([user-guide.md](user-guide.md#signing-in) describes the screen). From then on the switcher chooses the shop and the page remembers the last one.
5. **Forgotten passwords.** "Quên mật khẩu?" on the sign-in screen sends the reset e-mail from that system's project. With the built-in mailer it reaches only addresses of that project's Supabase team, two messages an hour, so set the project's own SMTP (section 1, step 8) before members rely on it. Do not use `--invite` for a first sign-in: its link signs nobody in on this page, and the member needs a reset e-mail afterwards, which is the built-in mailer's whole hour.

   Three things a member has to be told, because each ends in "Liên kết đặt lại không còn hiệu lực" or in a form that asks for the password they forgot:

   - **The same browser.** A reset link works only in the browser that asked for it (the page keeps the other half of the request there). Asked for at the PC and opened in the phone's mail app, it signs nobody in; the page says the link cannot be used here and to press "Quên mật khẩu?" on this device.
   - **Save within 15 minutes, in the same tab.** After the link opens, the form asks for the new password alone for 15 minutes. A reload of that tab keeps it. A tab of the page that was already open in the same browser goes to the same form for the same 15 minutes (the browser tells every open tab of a recovery); a tab opened afterwards does not. After the 15 minutes, or once the password was changed in another tab, the form asks for the current password and says that the link can no longer be used on this page; another tab, or the page opened again later, asks for the current password from the start. Request a new link.
   - **Only the page's own "Quên mật khẩu?".** The dashboard's "Send password recovery", "Send magic link" and "Invite user" buttons mail links that carry a whole session in the address. This page reads none of it: it takes the tokens out of the address, ends that session at Auth (the browser's history keeps the address it was given), signs nobody in and says the link cannot be used. Each such mail also uses up one of the built-in mailer's two messages an hour. A mail template that links with `token_hash` is not supported either.

   A link whose code is old or already used returns with Auth's refusal in the address; the page shows the same notice instead of a plain sign-in screen.

## 6. Turn on the incremental sync (owner, about 10 minutes)

Between nightly runs the `sync-incremental` Edge Function keeps today current: `pg_cron` calls it every 30 minutes for each store that is open, and it pulls only the days whose POS totals changed (`docs/sync.md`, "Incremental runner").

1. Deploy it: any push to `main` that touches the function or the packages it imports runs "Deploy Edge Functions" (`deploy-functions.yml`); you can also run it from the Actions tab. It needs only `SUPABASE_PROJECT_ID` and `SUPABASE_ACCESS_TOKEN` and skips with a note until both exist.
2. Give the function the POS credentials. Write a file outside the repository with two lines, the same values as the GitHub secrets, each in single quotes: `POS_ACCOUNTS_JSON='<the JSON array>'` and `IPOS_APP_KEY='<the key>'`. Without the quotes the CLI reads ` #` inside a value (a password such as `Pass #1`) as the start of a comment and uploads the value cut short, and every call then answers 500. Run `pnpm exec supabase secrets set --env-file <that file> --remote=<ref>`, then delete the file. Repeat it whenever you change a POS password. `secrets set`, here and in step 3, needs an access token that may write function secrets; a scoped token needs `projects_read` and `edge_functions_secrets_write`, the second of which the workflows never need. Sign in once on this machine with `pnpm exec supabase login`, or export `SUPABASE_ACCESS_TOKEN` in the shell. CLI 3.0.0 also reads `SUPABASE_ACCESS_TOKEN` from a `.env` in the directory it runs in, so from the repository root the token of section 2 is used ahead of your login; if that token lacks the scope, run `SUPABASE_ACCESS_TOKEN= pnpm exec supabase secrets set …` (an empty value hides the file's) to use the login.
3. Try one store. In the SQL editor run `select app.issue_incremental_sync_ticket(id) from public.stores where active order by external_id limit 1;`, then within 10 minutes post the ticket: `curl -X POST https://<ref>.supabase.co/functions/v1/sync-incremental -H 'content-type: application/json' -d '{"ticket":"<ticket>","wait":true}'`. The answer lists counts only: days checked, changed and synced, connector calls and the duration. If the answer is not 200, the function log (Edge Functions → `sync-incremental` → Logs) has a redacted line that says why:
   - 503 `{"error":"the database is unavailable"}`: the function could not claim the ticket (log line `could not claim the ticket: …`). When the direct host is unreachable (it is IPv6-only on the Free plan), set `FNB_DB_URL` to the session-pooler string with `?sslmode=require`: `pnpm exec supabase secrets set FNB_DB_URL='<the string>' --remote=<ref>`. When the certificate is not trusted, download the CA from Project settings → Database → SSL configuration and set it, line breaks included: `pnpm exec supabase secrets set FNB_DB_CA_CERT="$(cat <ca file>)" --remote=<ref>`. Then issue a new ticket.
   - 500 `{"error":"the function is not configured"}`: a secret is missing or unusable (`POS_ACCOUNTS_JSON` not a JSON array, often a value cut short as in step 2; `FNB_INCREMENTAL_WALL_MS` or `FNB_INCREMENTAL_CPU_MS` out of range) or the database URL allows plaintext (`sslmode=disable`, `allow` or `prefer`). Fix the secret named in the log and issue a new ticket.
   - 500 with a run report: the run itself failed; the report's `stage` and `error` say where (`config` for a missing account entry, `auth` for a rejected POS login, `run` for the sync).
   - 401 `{"error":"unknown, used or expired ticket"}`: the ticket is older than 10 minutes or was used already; issue a new one. If a fresh ticket is refused too, `FNB_DB_URL` points at another database than the SQL editor.
   - 429: more than 32 tickets were being claimed on one worker at once; post again.
4. Enable the schedule in the SQL editor: `select app.enable_incremental_sync('https://<ref>.supabase.co/functions/v1/sync-incremental');`. Until you do, the schedule does nothing; `select app.disable_incremental_sync();` pauses it again.
5. Half an hour later, `fnb status` shows `incremental` runs and the freshness badge of the web app shows a time from the last 30 minutes.

Stores without opening hours are synced around the clock, which costs about 48 small calls a day per store; once the opening hours are entered (phase 10 settings, or `stores.opening_hours`, which the database checks), a store is synced only while it is open and once more just after it closes. A store you want left out gets `{"incremental_sync": false}` in `stores.settings`; the dead-man's switch and the nightly check then leave it alone too, and so they do for inactive stores and paused accounts. On a paid plan the function can use more of the 400-second wall clock: set the `FNB_INCREMENTAL_WALL_MS` function secret (at most 390000).

## 6a. Start the nightly runs from the database (owner, about 15 minutes)

GitHub starts scheduled runs hours late and sometimes skips whole nights, so the database starts the nightly Sync (03:23 Vietnam time) and the nightly Regression pack (02:40) through GitHub's API ([decisions.md, ADR-082](decisions.md#adr-082--the-nightly-sync-and-regression-pack-start-from-the-database-githubs-schedules-are-only-the-fallback)). Until you do these steps, and whenever the dispatcher is off, GitHub's own schedules still run the nights as a fallback, at 04:53 and 04:40 at the earliest; once the database has started a night, the fallback finds that run and skips, so the Sync never runs twice.

1. **Create the token on GitHub.** Your picture → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token. Name it for its use ("nightly dispatcher"); Resource owner: the owner of the repository; Expiration: a custom date at most one year away; Repository access: Only select repositories, and pick this repository alone; Permissions → Repository permissions → Actions: **Read and write** (GitHub adds Metadata: Read-only by itself) and nothing else. Generate it and copy the token, which GitHub shows once. If the repository belongs to an organisation that approves fine-grained tokens, approve the request in the organisation's settings. Put a reminder in your calendar two weeks before the expiry date.
2. **Keep it in Vault.** Supabase dashboard → SQL editor → a new query: `select vault.create_secret('<the token>', 'github_dispatch_token', 'GitHub fine-grained token for the nightly dispatcher, this repository only, Actions read and write, expires <date>');` and Run. Then delete that query from the editor's list, which keeps what was typed (or add the secret in Integrations → Vault → Add new secret, with the same name, which keeps no query). The name must be exactly `github_dispatch_token`. The token goes nowhere else: not into `.env`, a GitHub secret, a chat or a file.
3. **Turn it on.** In the SQL editor: `select app.enable_github_dispatch('<owner>/<repository>');` with the repository as it appears in its GitHub address. The answer lists three jobs (`github-dispatch-regression` at `40 19 * * *`, `github-dispatch-sync` at `23 20 * * *`, `github-dispatch-check` at `*/10 19-21 * * *`; `pg_cron` counts in UTC, so these are 02:40, 03:23 and every 10 minutes from 02:00 to 04:59 in Vietnam) and `"token_stored": true`. `false` means step 2 did not store a secret under that name.
4. **Try it once, by day, with the Regression pack** (the Sync would pull the POS again): `select app.dispatch_github_workflow('regression');`, and a minute later `select app.check_github_dispatches();`. Actions → Regression shows a run named "Regression nightly (dispatched)", and the last line of the log (below) says `ok` with status 204. A try in the daytime does not take the coming night's place.
5. **The next morning**, Actions → Sync shows "Sync nightly (dispatched)" started at about 03:23, and later a "Sync nightly (GitHub schedule)" run whose job "Sync POS sales into the database" was skipped, its summary saying tonight's run was dispatched; Regression shows the same pair. `node scripts/test-report.mjs` reads the dispatched night.
6. **Check what the Data API exposes.** Project settings → Data API → Exposed schemas holds `public` and `graphql_public` only. Never add `net`, `vault` or `app`: `pg_net`'s queue holds the token for the second before it is sent.

**The last dispatches**, newest first: `select job, requested_at at time zone 'Asia/Ho_Chi_Minh' as vietnam_time, outcome, http_status, detail from app.github_dispatches order by id desc limit 10;`

| Outcome | Meaning and what to do |
|---|---|
| `ok` | GitHub accepted it (204) and started the run |
| `pending` | Sent, not checked yet; the check job settles it within 10 minutes (or run `select app.check_github_dispatches();`) |
| `not_configured` | Nothing was sent: the dispatcher is off, or Vault holds no usable `github_dispatch_token` (the `detail` says which); the fallback runs the night |
| `already_dispatched` | Nothing was sent: the job already went out this night (a row `pending`, `ok`, `timed_out` or `no_answer` since midnight in Vietnam, after which GitHub may run it; look in Actions). After any other outcome a retry the same night is sent, for instance once a refused token is rotated |
| `token_refused` (401, 403) | The token expired, was revoked, or lacks Actions write on this repository: rotate it (below) |
| `not_found` (404) | The repository in `app.enable_github_dispatch` is misspelt, the workflow file was renamed, or the token was not given this repository |
| `rejected` (422) | The workflow is disabled (Actions → the workflow → Enable workflow) or its inputs changed; `detail` holds GitHub's message |
| `http_error`, `timed_out`, `failed` | GitHub or the network failed; the fallback runs the night |
| `not_sent`, `no_answer` | `pg_net`'s worker did not send it or kept no answer; the fallback runs the night. Repeated `not_sent` means the `pg_net` worker is stopped (Database → Extensions: turn `pg_net` off and on) |

`pg_cron`'s own record of the jobs: `select j.jobname, d.start_time, d.status, d.return_message from cron.job_run_details d join cron.job j using (jobid) where j.jobname like 'github-dispatch-%' order by d.start_time desc limit 10;`

**Rotating the token** (before it expires, or at once if it may have leaked): create a new token as in step 1, then `select vault.update_secret((select id from vault.secrets where name = 'github_dispatch_token'), '<the new token>');` (and delete that query from the editor's list), then delete the old token on GitHub. The next dispatch uses the new one; nothing else changes.

**Turning it off**: `select app.disable_github_dispatch();` removes the three jobs, and GitHub's schedules run the nights again. To remove the token too: `delete from vault.secrets where name = 'github_dispatch_token';` and delete it on GitHub. `select app.enable_github_dispatch('<owner>/<repository>');` turns it on again.

## 7. Keep it fresh and safe

- "Sync" (`sync.yml`) runs nightly at 03:23 Vietnam time, started by the database (section 6a), or else by GitHub's fallback schedule at 04:53 or later, for the last 14 business days of every account in `POS_ACCOUNTS_JSON` and can be dispatched for one account (by its position in `POS_ACCOUNTS_JSON`, 1 for the first) or all, any window and kind, or as a dry run; runs never overlap (one concurrency group) and the secrets reach only the steps that run `fnb`; it skips itself with a note until `SUPABASE_DB_URL` and `POS_ACCOUNTS_JSON` exist. The Free plan pauses a project after a week without activity, and the nightly job is the activity.
- "Backup" (`backup.yml`) needs `SUPABASE_DB_URL`, `BACKUP_AGE_RECIPIENT`, `BACKUP_REPO` and `BACKUP_REPO_TOKEN`; until they exist it skips with a note. Set them before the first month of real data is in: create a private repository in the organisation for the dumps (no code in it), a fine-grained token limited to it with Contents read and write, and an `age` key pair (`age-keygen -o <file kept offline in two places>`; its public key is the recipient). Then dispatch "Backup database" once and run the restore drill (operations.md 4.10) on what it stored.
- Before every release, and after a brand or store is added: no name the apps show may hold an earlier brand name or an old store name. A brand row keeps the name `fnb zalo config set` inserted until you rename it in Cài đặt → Thương hiệu, and a store shows its iPOS name until you give it a Tên hiển thị in Cài đặt → Cửa hàng. Run `DATABASE_URL=<the cloud database URL> node scripts/check-shown-names.mjs` from a checkout that holds `docs/private/retired-names.txt`, the brand's earlier names one per line (read-only; without `DATABASE_URL` it checks the local stack): it names each tenant, brand or store that shows a retired name by its slug and brand key or store code, never the name, and exits 1 until you rename them.
- `pnpm --filter @fnb/jobs fnb -- doctor` reports database size, migration drift, account logins, the last successful sync and whether the incremental schedule is on; run it when something looks stale.
- A store that goes more than 90 minutes of opening time without a successful sync raises a `sync_stale` line (the dead-man's switch) in the function log, and the scheduler itself records it in `app.sync_alerts` at every tick, together with scheduled calls that expired unclaimed (`dispatch_failed`), so a broken function or delivery is caught within half an hour; `fnb status` and `fnb doctor` show the open alerts, and the nightly job reports any such stretch of the previous day in its log. A POS password that stops working marks the account `auth_failed` in `fnb status`; fix it in `.env`, the GitHub secret and the function secret, then run any `fnb sync window` for it. Section 7a sends these alerts to your phone.

## 7a. Turn on digests and alerts (owner, about 30 minutes)

The daily digest (Bản tin) and the operational alerts reach a phone through a Zalo Bot chat, or by e-mail, sent by the `notify` Edge Function every 5 minutes and by the "Notify" workflow as its fallback ([notifications.md](notifications.md), ADR-030 to ADR-033 in [decisions.md](decisions.md)). Nothing is sent until you do these steps. Every value below is a placeholder: the real ones go only where a step says.

1. **Create the Zalo Bot.** In Zalo, open the official Zalo Bot creator, create a bot for the business and copy its token. Write a file outside the repository with the line `NOTIFY_ZALO_BOT_TOKEN='<the token>'` and store it in three places: the Edge Function secret (`pnpm exec supabase secrets set --env-file <that file> --remote=<ref>`), the GitHub secret of the same name (Settings → Secrets and variables → Actions), and the local `.env`. Then delete the file.
2. **Choose the e-mail provider** (optional; the digest also works by Zalo alone): Brevo works without a domain of your own, Resend needs a verified domain and sends each message with an idempotency key. Store `NOTIFY_EMAIL_API_KEY`, `NOTIFY_EMAIL_FROM` (the sender address the provider accepted) and `NOTIFY_EMAIL_FROM_NAME` (the sender's display name) the same way, in the same three places.
3. **Name the web address the messages link to**: `CI=1 pnpm --filter @fnb/jobs fnb -- notify setup --app-url https://<owner>.github.io/<repository>/` (or your own domain). It writes `app.notify_settings.app_base_url`; the same single update in the SQL editor is `update app.notify_settings set app_base_url = 'https://<owner>.github.io/<repository>/';`.
4. **Link yourself.** `CI=1 pnpm --filter @fnb/jobs fnb -- notify link --tenant <slug> --kind zalo_bot --member <your login e-mail>` prints the notice and a code: send the code to the bot in Zalo and reply "ĐỒNG Ý" when it asks. For e-mail: `… notify link --tenant <slug> --kind email --member <your login e-mail> --provider brevo` (or `resend`) e-mails the notice and a 6-digit code that you type back. Managers and you can also link from the app, Cài đặt → Cảnh báo ([user-guide.md](user-guide.md#cảnh-báo-và-bản-tin-alerts-and-digests)).
5. **Send a test**: `CI=1 pnpm --filter @fnb/jobs fnb -- notify test --tenant <slug>` prints "sent" per destination, and the message arrives with the Vietnamese diacritics right, the e-mail subject included.
6. **Turn on the Supabase dispatcher**, once section 6 is done (the same ticket mechanism): in the SQL editor, `select app.enable_notify('https://<ref>.supabase.co/functions/v1/notify');`. `select app.disable_notify();` pauses it again; the "Notify" workflow then sends on its own schedule.
7. **The fallback list for a failed job.** For each destination that should hear about a failed workflow when the database cannot be reached, run `CI=1 pnpm --filter @fnb/jobs fnb -- notify fallback-entry --tenant <slug> --destination <n>` locally (it refuses to run in CI) and put the printed entries in one JSON array, the GitHub secret `NOTIFY_FALLBACK_TARGETS` (shape in [secrets.md](secrets.md#github-actions-secrets)).
8. **Telegram** (optional): store `NOTIFY_TELEGRAM_BOT_TOKEN` the same way and link with `--kind telegram`.
9. **Privacy notice.** List Zalo (the bot) and the e-mail provider as processors in the privacy notice (#12), and note the transfer of the message text to their servers abroad as ADR-019 describes.
10. **Optional probe.** A workflow that fails before any of its jobs starts is not seen by the failure listener; the probe of #71 covers it once it is built.

**The cloud checks of #18** (owner check OC-08 in [test-plan.md](test-plan.md)): on three mornings compare the digest on your phone with Ngày for the same day; the verifier runs `CI=1 pnpm --filter @fnb/jobs fnb -- digest --tenant <slug> --date <yesterday> --check-ngay` against the cloud database (every line `equal`), checks that the server runs Postgres 15 or later (`select version();`) and that `set local role authenticated;` works on the direct connection, and reads the first message of each channel for its diacritics.

**Rotating** a bot token or the e-mail key: [operations.md](operations.md) 4.8.

## 8. Before the Zalo apps go live (phase 13, the device check #210)

These steps need the owner's Zalo accounts (#8); until then the Zalo functions run only on the local stack against a mock of Zalo.

1. Register the access-token hook on the cloud project. Authentication → Hooks: add the hook that customises the access token, type Postgres, function `app.custom_access_token_claims`, the one `[auth.hook.custom_access_token]` registers locally. The migration `zalo_sign_in` already lets Supabase Auth execute it. Sign in to the web app again afterwards: the new token carries the `memberships` claim ([api.md](api.md#2-authentication-and-roles)). Without the hook, sign-in still works and row-level security is unchanged, but the Mini Apps get no `memberships` claim.
2. Enter each brand with `fnb zalo config set --tenant <slug> --file <brand.json>`, the file kept outside the repository ([api.md](api.md#6-command-line)), and add the new ids to the private identifier list (`docs/private/identifiers.txt`).
3. Set the function secrets `ZALO_APP_SECRET_<BRAND>` and `ZALO_OA_SECRET_<BRAND>` from a file outside the repository, the names the rows hold ([secrets.md](secrets.md)). Leave `ZALO_INTEGRATION`, `ZALO_TENANT_ID` and `ZALO_GRAPH_BASE_URL` unset on the cloud project.
4. Deploy the functions: "Deploy Edge Functions" from the Actions tab deploys every function, a push deploys the ones a change touched.
5. In the Zalo developer console, declare the project's function domain and set `https://<ref>.supabase.co/functions/v1/oa-webhook` as the webhook URL of each brand's Zalo App.
6. Bind your own Zalo account: `fnb zalo bind --tenant <slug> --member <your login e-mail> --brand <key>` prints a 6-digit code valid 10 minutes; open the Development build of the staff Mini App on your phone, enter the code and check that it shows your role and stores. The checks of #210 also record the real error codes, the bytes Zalo signs and the phone-consent probe.
7. Once the first real OA events match their signatures (in the SQL editor, `select day, signature, events from app.oa_event_days order by day desc;` shows `raw` or `compact` and no `mismatch` or `missing`; an owner reads the same counts through `oa_event_counts`), switch each OA from `observe` to `enforce` as [operations.md](operations.md), "Zalo disabled the webhook, or signatures do not match", describes.
8. Every Mini App sign-in verifies a token with Supabase Auth from the function's own address, which Auth limits to 30 verifications per 5 minutes per IP address by default (ADR-037). When more members than that may sign in within 5 minutes, raise the limit for token verifications under Authentication → Rate Limits.

## 9. Kế hoạch chiến lược (phase 11b)

1. Create the publisher login (#199): `fnb tenant add-member --tenant <slug> --email <publisher e-mail> --role publisher` with `FNB_MEMBER_PASSWORD` in `.env`, then put `FNB_PUBLISHER_EMAIL` and `FNB_PUBLISHER_PASSWORD` in `.env` (never your own login).
2. Open one export of a past month in Excel and check it (#196), and review the wording of the new Kế hoạch sentences (#200).
3. Keep your personal strategy command in your own assistant's configuration, outside this repository, started from the repository root ([strategy.md](strategy.md), section 13).
4. Run the strategy twice on real data and publish both plans with `fnb publish-plan` (#201); check that they appear in Kế hoạch with live KPI values and compare them.
5. Decide whether to schedule the monthly run (gate G5, #202).
6. Hygiene: packs and plans stay under `docs/private/`; run `node scripts/check-public-safe.mjs` with `docs/private/identifiers.txt` and `docs/private/forbidden-terms.txt` present before any commit.

## What the owner cannot delegate

Creating the Supabase project and the GitHub secrets, setting the Edge Function secrets and enabling the incremental schedule, creating, storing, renewing and enabling the nightly dispatcher's GitHub token (section 6a), registering the access-token hook and switching an OA webhook to `enforce` (section 8), choosing the backup destination, changing the POS passwords after onboarding people who no longer need them, and the legal registrations listed in `docs/roadmap.md` section 5.
