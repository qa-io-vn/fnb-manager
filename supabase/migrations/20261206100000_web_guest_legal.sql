-- Web ordering, phase 2D: the privacy notice a web guest reads before a delivery (design proposal Part 2, sections 2.3
-- and 2.6; ADR-086, ADR-078). A delivery sends the version of the tenant's published privacy notice it showed
-- (customer_place_order checks it: privacy_notice_missing, policy_outdated), and the ordering website links the notice
-- on its landing and its delivery form. The Mini App reads both from customer_home, which a web guest may not call
-- (it carries the stores' Wi-Fi passwords and the programme), so the ordering functions gain a read of the legal texts
-- alone: the tenant's legal entity, the version of its published privacy notice and the notice in each language.
-- Nothing else: no Mini App terms (a web guest has no Mini App), no store, no member data.

create function app.customer_ordering_legal()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_ordering_session();
begin
  return jsonb_build_object(
    'entity_name', (select t.name from public.tenants t where t.id = v_login.tenant_id),
    'policy_version', (
      select d.version
      from public.legal_documents d
      where d.tenant_id = v_login.tenant_id and d.kind = 'privacy_notice' and d.status = 'published'
      order by d.language <> 'vi', d.language
      limit 1
    ),
    'documents', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'kind', d.kind,
          'language', d.language,
          'version', d.version,
          'title', d.title,
          'body_markdown', d.body_markdown,
          'published_at', d.published_at
        )
        order by d.language <> 'vi', d.language
      )
      from public.legal_documents d
      where d.tenant_id = v_login.tenant_id and d.kind = 'privacy_notice' and d.status = 'published'
    ), '[]'::jsonb)
  );
end;
$$;

comment on function app.customer_ordering_legal() is 'the legal texts an ordering session reads (a web guest or a Mini App customer): the tenant''s legal entity, the version of its published privacy notice (the one a delivery sends as policy_version) and the published notice in each language, Vietnamese first; nothing else of customer_home';

create function public.customer_ordering_legal()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$ select app.customer_ordering_legal(); $$;

comment on function public.customer_ordering_legal() is 'RPC for the customer apps (web guest or Mini App): app.customer_ordering_legal, the privacy notice and its version';

revoke all on function app.customer_ordering_legal(), public.customer_ordering_legal() from public, anon, authenticated;
grant execute on function public.customer_ordering_legal() to authenticated;
