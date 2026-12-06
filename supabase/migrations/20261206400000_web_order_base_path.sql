-- Web ordering (ADR-086, note of 2026-12-06): the folder an ordering site is served from.
--
-- A brand's ordering site may be a project page of a static host, served under a path of its origin
-- (https://<owner>.github.io/<site>/) rather than at the root of its own origin. The origin (scheme, host, port) stays
-- what the Edge Function web-order-session and WEB_ORDER_ORIGINS match against the browser's Origin header; the new
-- base_path is only where the site's index lives, and the table card's web link is built from both:
-- origin || base_path || '#/s/<store code>?t=<token>'. With the default '/' the link is byte-identical to before.

-- 1. The base path of an origin ----------------------------------------------------------------------------------------

alter table app.web_order_origins
  add column base_path text not null default '/'
    constraint web_order_origins_base_path_check check (
      char_length(base_path) <= 100
      and base_path ~ '^/([a-z0-9._~-]+/)*$'
      and position('..' in base_path) = 0
      and base_path !~ '/\./'
    );

comment on column app.web_order_origins.base_path is 'the folder of the origin the ordering site is served from: ''/'' (the default) for the root, or ''/<segment>/.../'' (lower-case letters, digits and . _ ~ -; no empty, . or .. segment; no query, fragment, percent escape or space; at most 100 characters); the table card''s web link is origin || base_path || ''#/s/...''; the origin alone is what web-order-session matches';

-- 2. The web link of a table card ---------------------------------------------------------------------------------------

-- latest body in web_guest_privacy_and_cleanup: the link carries the origin's base path
create or replace function app.table_web_link(p_store_id uuid, p_token text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select o.origin || o.base_path || '#/s/' || app.customer_store_code(s.code, s.external_id) || '?t=' || p_token
  from public.stores s
  join lateral (
    select w.origin, w.base_path
    from public.brands b
    join app.web_order_origins w on w.brand_id = b.id and w.tenant_id = b.tenant_id and w.active and 'table' = any (w.modes)
    where b.tenant_id = s.tenant_id and s.id = any (b.store_ids)
    order by char_length(b.brand_key), b.brand_key, w.created_at, w.origin
    limit 1
  ) o on true
  where s.id = p_store_id
    and app.customer_store_code(s.code, s.external_id) is not null
    and p_token is not null;
$$;

comment on function app.table_web_link(uuid, text) is 'the web ordering link a table card prints: <the brand''s active table origin><its base path>#/s/<store code>?t=<token> (base path ''/'' by default, so <origin>/#/s/...); the token sits in the fragment, so it never reaches the static host''s logs or a Referer; null without such an origin; internal';

revoke all on function app.table_web_link(uuid, text) from public, anon, authenticated;
