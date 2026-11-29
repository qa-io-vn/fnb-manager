# Counter app (`@fnb/counter`)

Vite + React + TypeScript single-page app of the native till: a tablet fixed at the counter, which managers also open on their phones. Staff sign in with Zalo's web login; the design and the decisions are in [the counter's deep dive](../../docs/deep-dives/counter-app.md) and ADR-066.

## Commands

```sh
pnpm --filter @fnb/counter dev            # http://127.0.0.1:5761
pnpm --filter @fnb/counter build          # vite build, then scripts/check-bundle.mjs
pnpm --filter @fnb/counter typecheck
pnpm --filter @fnb/counter test           # Vitest with jsdom
node scripts/with-local-stack.mjs npx playwright test   # from apps/counter, with the local Supabase stack running
node scripts/with-local-stack.mjs npx playwright test --project=pages-chromium --project=pages-webkit   # only the Pages folder (below)
```

`scripts/check-bundle.mjs` fails a build whose bundle holds a secret key, a service-role or non-anon token, a private key, an e-mail address or a non-synthetic UUID; `node scripts/check-bundle.mjs <folder>` checks another build folder. The end-to-end suite and its fixed ports (5762, 5767, 5768, 5769, 5771 and 5796) are described in the deep dive, section 8.

## Base path and GitHub Pages

`VITE_BASE_PATH` sets the folder the build is served from. It defaults to `/`, which is right for development, the tests and a host of its own. The value is normalised (`repo/counter`, `/repo//counter/` and `/repo/counter/` are the same) and a value that could leave the host or never sign in fails the build: a scheme or host, a dot or `..` segment, a query, a hash, a space, a percent sign, a dot in a name, or more than 100 characters. The base path reaches the asset addresses, the manifest, the service worker's scope and caches, the address Zalo returns to and the address printed in the clock-in QR code. Routing uses the hash (`#/…`), so a path is always a real file and no `404.html` is needed or shipped.

`.github/workflows/deploy-web.yml` builds both apps into the one Pages artifact: the manager app at the root and the counter in `counter/`, so `https://<owner>.github.io/<repository>/counter/` (or `https://<your domain>/counter/`). Its base path is `<Pages base path>/counter/`, so nothing names the `github.io` host. On Git Bash for Windows a value such as `VITE_BASE_PATH=/repo/counter/` typed in the shell is rewritten to a Windows path (the build then stops with a message that names it); set `MSYS_NO_PATHCONV=1` first.

## Sign-in at a Pages address

The sign-in function (`counter-session`) sends a person to Zalo only for a return address on its list, byte for byte. For the counter at its Pages address the owner sets two things, written with the slash at the end:

1. The Supabase Edge Function secret `COUNTER_REDIRECT_URIS`: the counter's address, for example `https://<owner>.github.io/<repository>/counter/`, several separated by commas. The function accepts only `https` addresses whose path holds letters, digits, `-`, `_` and `/`, and lets in the origins of the listed addresses for the browser's calls (also the payment function's).
2. The Zalo developer console, the brand's Zalo App, the Zalo Login settings: the same address as a callback URL.

Without the first, the browser's call is refused and the screen says "Chưa đăng nhập được" or "Không có mạng"; without the second, Zalo's own page refuses. The steps for the owner are in [go-live.md](../../docs/go-live.md#5a-open-the-counter-app-on-the-tablet-owner-about-10-minutes).
