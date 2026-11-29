-- The counter's top bar names the brand of the store the person works at (the counter web app, ADR-066). A build of the
-- counter that has no brand file (the public deploy on GitHub Pages never has one: a brand's name is never in the
-- repository or its workflows) has no name built in, so the top bar asks the database after the sign-in.
--
-- No call a counter member could already make carries the brand's display name: the counter-session answer holds the
-- person's own name, role and stores, counter_menu and the board hold brand ids but no name, and the table `brands`
-- is readable by managers only (brands_select_for_managers), so a staff member cannot read the name through it.
--
-- public.counter_brand(p_store) answers {display_name} of the brand that holds the store, to an owner, manager or
-- staff member whose scope holds the store (42501 for anyone else and for a store that does not exist, so a caller
-- cannot tell the two apart). It answers the display name and nothing else of the brand: not its key, its stores or
-- its Zalo rows. A store of no brand answers null (the counter shows no name); a store that two brands hold answers
-- the first by key, as the offers do (app.store_offer_brand). The owner edits the name in the web app's settings, so
-- the next call answers the new one. It writes nothing.

create function app.counter_brand(p_store_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_brand public.brands := app.store_offer_brand(v_store.id);
begin
  if v_brand.id is null then
    return null;
  end if;
  return jsonb_build_object('display_name', v_brand.display_name);
end;
$$;

comment on function app.counter_brand(uuid) is 'the counter''s top bar: {display_name} of the brand that holds the store (the first by key when several do), for an owner, manager or staff member whose scope holds the store; 42501 otherwise, the same for a store that does not exist; null for a store of no brand; nothing else of the brand is answered; writes nothing';

create function public.counter_brand(p_store uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.counter_brand(p_store); $$;
comment on function public.counter_brand(uuid) is 'RPC for the counter web app (top bar): app.counter_brand';

revoke all on function app.counter_brand(uuid) from public, anon, authenticated, service_role;
revoke all on function public.counter_brand(uuid) from public, anon, authenticated, service_role;
grant execute on function public.counter_brand(uuid) to authenticated;
