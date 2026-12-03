# Shops and systems

One codebase serves several shops. Each shop is described by a private folder of the owner (one private repository per shop); the code never names a real shop, so every example here is synthetic. A **system** is one Supabase project with its own GitHub Environment (`system-p1`, later `system-p2`); one system can hold several shops as separate tenants.

## The shop folder

A shop folder holds two files the shared code reads:

- `shop.json`: `brandKey` (brand-1 …), `tenantSlug`, `system` (p1, p2 …), `systemHost` (this shop's folder describes the system's project too), `codeRef` (what the system last ran: main, release-<name> or a commit), `status` (active or planned), `modes` (delivery, table, takeaway, pickup), `pos` (ipos, native or none), `origins` (manager, counter, order and website addresses, https only) and `zalo` (the file names of the brand file and the two copy packs). An optional `todo` lists open points in words.
- `secrets.names.json`: `{"secrets": [{"name", "store", "note"?}]}`. A name is UPPER_SNAKE; the store is `environment:system-p<n>`, `repository`, `supabase-functions` or `local`. **Values never go in this file**, nor in any repository: they live in GitHub Environment secrets and in Supabase.

Synthetic examples: [apps/jobs/test/fixtures/shops](../apps/jobs/test/fixtures/shops).

## fnb shop check

```
fnb shop check --shop <folder> [--shop <folder> …]
```

It refuses an unknown field, a system id that is not p<n>, an active shop on a system missing from [config/systems.json](../config/systems.json) (a shop on a system that does not exist yet stays planned), an active shop without a mode or tenant slug, a mode twice, one address twice, a secret placed in another system's environment, a name listed twice in one store, and any string shaped like a secret (a JWT, a key prefix, a hex or mixed base64 run, a private key, a database URL with a password). A note in the names file may not hold a URL, domain, email, phone, UUID or long id. With several folders it also refuses one brand key, or one counter, order or website address, in two shops (the manager page is shared). Messages name the file and the field, never the value.

A folder is read only from outside the repository, from below `docs/private/` where git ignores it, or from the synthetic fixtures. CI runs the check on the fixtures.

## config/systems.json

The deployed systems, and nothing else: `{"systems": [{"id": "p1", "environment": "system-p1"}]}`. It names no brand, POS or mode; the brands of a system come from that system's database rows.

## Linked shop folders and what the CLI may read

On the owner's PC each shop repository is linked into the checkout at `docs/private/shops/<brand-key>` (a junction on Windows), by the private workspace's link script. git ignores the links (`.gitignore` has `/docs/private/shops` without a trailing slash, since git sees a link as a file) and CI asserts it with `git check-ignore`.

Commands that read a private file (`fnb zalo config set --file`, `fnb zalo oa-menu set --file`, `fnb shop check --shop`) accept a path outside the repository or below an ignored `docs/private/`, for example `fnb zalo config set --tenant <slug> --file docs/private/shops/brand-3/zalo/brand-3.json`. They refuse:

- a path into a `.git` or `.local` folder, also when a link leads there under another name;
- an environment file (`.env`, `.env.*`, `*.env`, any case);
- a path that climbs with `..`;
- a link inside a linked folder that leads out of it;
- a file the public repository tracks, also below `docs/private/` (a force-added file).

The refusal names the reason, never the path.
