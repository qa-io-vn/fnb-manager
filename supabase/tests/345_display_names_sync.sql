-- The owner's display names (ADR-081) and the nightly iPOS sync: the sync owns stores.name and never the owner's name.
-- The statements below are the sync's own (packages/sync upsertStores: the insert of STORE_COLUMNS on conflict
-- updating STORE_UPDATE_COLUMNS, opened_on, active and last_seen_at, then the deactivation of the stores iPOS no longer
-- lists), run as the database owner the sync connects as.
-- Techniques: state transitions of a store across runs (named -> renamed on iPOS -> run again -> dropped by iPOS ->
-- back on iPOS -> cleared by the owner), a decision table of owner's name x iPOS name for the name shown, and error
-- guessing (a run that re-sends the same rows, a store iPOS lists for the first time, a brand row the sync never
-- writes, the log left alone by every run).
begin;
select plan(17);

create temp table fx as
select
  'dddddddd-dddd-4ddd-8ddd-0000000345a1'::uuid as tenant_a,
  'cccccccc-cccc-4ccc-8ccc-0000000345a1'::uuid as account_a,
  'ffffffff-ffff-4fff-8fff-0000000345a1'::uuid as store_1,
  'ffffffff-ffff-4fff-8fff-0000000345a2'::uuid as store_2,
  'bbbbbbbb-bbbb-4bbb-8bbb-0000000345a1'::uuid as brand_a,
  'eeeeeeee-eeee-4eee-8eee-000000034501'::uuid as owner_u;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
select owner_u, '00000000-0000-0000-0000-000000000000'::uuid, 'authenticated', 'authenticated', 'sync-345-owner@example.com', '{}'::jsonb from fx;
insert into public.tenants (id, slug, name) select tenant_a, 'sync-345-a', 'Hộ kinh doanh mẫu 345' from fx;
insert into public.pos_accounts (id, tenant_id, connector, account_key, display_name) select account_a, tenant_a, 'mock', 'sync-345-a', 'Synthetic account' from fx;
insert into public.stores (id, tenant_id, pos_account_id, external_id, code, name, address)
select store_1, tenant_a, account_a, 'S345-1', 'sy-1', 'Synthetic till 1', 'Địa chỉ 1' from fx union all
select store_2, tenant_a, account_a, 'S345-2', 'sy-2', 'Synthetic till 2', 'Địa chỉ 2' from fx;
insert into public.tenant_members (tenant_id, user_id, role, store_ids) select tenant_a, owner_u, 'owner', null from fx;
insert into public.brands (id, tenant_id, brand_key, display_name, store_ids) select brand_a, tenant_a, 'brand-1', 'Thương hiệu của chủ', array[store_1, store_2] from fx;

-- The owner names store 1 through the counter's card.
select set_config('request.jwt.claims', jsonb_build_object('sub', owner_u, 'role', 'authenticated')::text, true) from fx;
select is(public.owner_set_store_name((select store_1 from fx), 'Quán của chủ') ->> 'state', 'saved', 'the owner names store 1');
select set_config('request.jwt.claims', '', true);

-- One run of the sync for the account: the rows iPOS lists, upserted as upsertStores writes them, then the deactivation.
create function pg_temp.sync_run(p_stores jsonb) returns void language plpgsql as $$
begin
  insert into public.stores (tenant_id, pos_account_id, external_id, name, address, timezone, business_day_start_minutes, opened_on, receipt_numbers_reset, raw)
  select fx.tenant_a, fx.account_a, s ->> 'external_id', s ->> 'name', s ->> 'address', 'Asia/Ho_Chi_Minh', 0, null, 'daily', s
  from fx cross join jsonb_array_elements(p_stores) s
  on conflict (pos_account_id, external_id)
  do update set name = excluded.name, address = excluded.address, timezone = excluded.timezone,
    business_day_start_minutes = excluded.business_day_start_minutes, receipt_numbers_reset = excluded.receipt_numbers_reset, raw = excluded.raw,
    opened_on = coalesce(public.stores.opened_on, excluded.opened_on),
    active = true,
    last_seen_at = now();
  update public.stores
  set active = false
  where pos_account_id = (select account_a from fx)
    and active
    and external_id <> all (array(select s ->> 'external_id' from jsonb_array_elements(p_stores) s));
end;
$$;
create function pg_temp.state(p_external text) returns text language sql stable as $$
  select s.name || ' | ' || coalesce(s.display_name, '-') || ' | ' || app.store_name(s) || ' | ' || case when s.active then 'active' else 'inactive' end
  from public.stores s where s.pos_account_id = (select account_a from fx) and s.external_id = p_external;
$$;
create function pg_temp.log_count() returns integer language sql stable as $$
  select count(*)::integer from public.display_name_changes c where c.tenant_id = (select tenant_a from fx);
$$;

-- 1. iPOS renames both stores ----------------------------------------------------------------------------------------
select pg_temp.sync_run('[{"external_id": "S345-1", "name": "Synthetic till 1 renamed", "address": "Địa chỉ mới"},
  {"external_id": "S345-2", "name": "Synthetic till 2 renamed", "address": "Địa chỉ 2"}]');
select is(pg_temp.state('S345-1'), 'Synthetic till 1 renamed | Quán của chủ | Quán của chủ | active',
  'a run rewrites the iPOS name of a named store and leaves the owner''s name, which the apps still show');
select is(pg_temp.state('S345-2'), 'Synthetic till 2 renamed | - | Synthetic till 2 renamed | active', 'a store without the owner''s name shows the new iPOS name');
select is((select address from public.stores where id = (select store_1 from fx)), 'Địa chỉ mới', 'the run did write the columns it owns');
select is(pg_temp.log_count(), 1, 'the run logged no change of a display name (the owner''s one row stays alone)');

-- 2. The same run again, and a store iPOS lists for the first time ---------------------------------------------------------
select pg_temp.sync_run('[{"external_id": "S345-1", "name": "Synthetic till 1 renamed", "address": "Địa chỉ mới"},
  {"external_id": "S345-2", "name": "Synthetic till 2 renamed", "address": "Địa chỉ 2"},
  {"external_id": "S345-3", "name": "Synthetic till 3", "address": null}]');
select is(pg_temp.state('S345-1'), 'Synthetic till 1 renamed | Quán của chủ | Quán của chủ | active', 'a run that re-sends the same rows changes nothing of the owner''s');
select is(pg_temp.state('S345-3'), 'Synthetic till 3 | - | Synthetic till 3 | active', 'a new store arrives with no owner''s name and shows its iPOS name');

-- 3. iPOS drops store 1, then lists it again ----------------------------------------------------------------------------
select pg_temp.sync_run('[{"external_id": "S345-2", "name": "Synthetic till 2 renamed", "address": "Địa chỉ 2"},
  {"external_id": "S345-3", "name": "Synthetic till 3", "address": null}]');
select is(pg_temp.state('S345-1'), 'Synthetic till 1 renamed | Quán của chủ | Quán của chủ | inactive', 'a store iPOS no longer lists is made inactive and keeps the owner''s name');
select pg_temp.sync_run('[{"external_id": "S345-1", "name": "Synthetic till 1 back", "address": "Địa chỉ mới"},
  {"external_id": "S345-2", "name": "Synthetic till 2 renamed", "address": "Địa chỉ 2"},
  {"external_id": "S345-3", "name": "Synthetic till 3", "address": null}]');
select is(pg_temp.state('S345-1'), 'Synthetic till 1 back | Quán của chủ | Quán của chủ | active', 'and when iPOS lists it again it is active under the owner''s name still');
select is(pg_temp.log_count(), 1, 'four runs, no row of the log');

-- 4. The owner clears the name: the latest iPOS name shows; the brand was never the sync's ------------------------------
select set_config('request.jwt.claims', jsonb_build_object('sub', owner_u, 'role', 'authenticated')::text, true) from fx;
select is(public.owner_set_store_name((select store_1 from fx), null) ->> 'state', 'saved', 'the owner clears store 1''s name');
select set_config('request.jwt.claims', '', true);
select is(pg_temp.state('S345-1'), 'Synthetic till 1 back | - | Synthetic till 1 back | active', 'the apps show the iPOS name as the last run wrote it');
select pg_temp.sync_run('[{"external_id": "S345-1", "name": "Synthetic till 1 again", "address": "Địa chỉ mới"},
  {"external_id": "S345-2", "name": "Synthetic till 2 renamed", "address": "Địa chỉ 2"},
  {"external_id": "S345-3", "name": "Synthetic till 3", "address": null}]');
select is(pg_temp.state('S345-1'), 'Synthetic till 1 again | - | Synthetic till 1 again | active', 'and follow the next iPOS rename at once');
select is((select display_name from public.brands where id = (select brand_a from fx)), 'Thương hiệu của chủ', 'no run touched the brand''s name');
select is(pg_temp.log_count(), 2, 'the log holds the owner''s two changes and nothing from the runs');

-- 5. The statement the sync runs names no display name ------------------------------------------------------------------
select ok(not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stores' and column_name = 'display_name' and column_default is not null),
  'the column has no default, so an insert that leaves it out (every sync insert) stores no owner''s name');
select ok(not exists (select 1 from pg_trigger t where t.tgrelid = 'public.stores'::regclass and not t.tgisinternal
    and t.tgname not in ('stores_display_name_log') and pg_get_triggerdef(t.oid) ~ 'display_name'),
  'no other trigger on stores writes the owner''s name behind the sync''s back');

select * from finish();
rollback;
