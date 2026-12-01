-- The owner's display names (ADR-081): the owner sets the brand's name and each store's name, and every app, receipt
-- and Zalo message shows them; the nightly iPOS sync never overwrites them; the e-invoice seller and legal names stay
-- apart (store_customer_info's seller, the e-invoice provider's seller, tenants.name as the legal entity).
--
-- The brand: the apps already show public.brands.display_name (the counter's top bar through counter_brand, the
-- offers, the customer's data export), never tenants.name, which is the legal entity of the privacy notice and the
-- seller's fallback. No sync or import writes it: the Zalo configuration command inserts it once with the brand and
-- refuses to change a stored row (BrandConflictError), the web's Cài đặt → Thương hiệu renames it under
-- brands_update_for_owners. A brand has no other name beneath it, so it is set, never cleared:
-- owner_set_brand_name refuses an empty name.
--
-- A store: public.stores.name stays the name on iPOS, written by the sync on every run (upsertStores) and by the
-- loyalty-sale fixture command; the owner's name is the new column public.stores.display_name, null until set, which
-- no API role may write (the table's column grants name other columns only) and no sync statement names. Every read
-- that shows a store's name to a customer, a member of staff or on paper goes through one helper, app.store_name (the
-- owner's name, else the iPOS one); REST readers select the computed field shown_name, which calls it. The owner's
-- reports in the web app (store_profiles, pack_fence) and the sync's own views keep the iPOS name.
--
-- Every change of either name, by any path, is one row of public.display_name_changes (who, when, before, after),
-- written by a trigger, append-only.
--
-- A display name is 1 to 80 characters on one line, trimmed, NFC, without control or bidirectional characters, line
-- or paragraph separators, or the markup characters < and >: app.display_name_valid. The brand's existing rows are
-- checked when they are next written (the constraint is added not valid).

-- 1. The rule ---------------------------------------------------------------------------------------------------------

create function app.display_name_valid(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(app.menu_text_valid(p_text, 80) and p_text !~ U&'[<>\2028\2029]', false);
$$;

comment on function app.display_name_valid(text) is 'an owner''s display name of a brand or store (ADR-081): app.menu_text_valid at 80 characters (one line, trimmed, no control or bidirectional character) without a line or paragraph separator (U+2028, U+2029) or the markup characters < and >';

-- 2. The columns ------------------------------------------------------------------------------------------------------

alter table public.stores
  add column display_name text constraint stores_display_name_check check (display_name is null or app.display_name_valid(display_name));

comment on column public.stores.display_name is 'the owner''s name for the store (ADR-081), shown by every app, receipt and Zalo message through app.store_name; null shows the iPOS name; written only by owner_set_store_name (no API role has a column grant, no sync statement names it)';
comment on column public.stores.name is 'the store''s name on iPOS as the sync last wrote it; the apps show app.store_name (the owner''s display_name when set, ADR-081)';

alter table public.brands
  add constraint brands_display_name_plain check (app.display_name_valid(display_name)) not valid;

comment on column public.brands.display_name is 'the brand''s name the apps, receipts and Zalo messages show (ADR-081): set by the owner (owner_set_brand_name, or Cài đặt → Thương hiệu), inserted once by the Zalo configuration command, never written by the sync; not the legal entity (tenants.name)';

-- 3. The log of changes -----------------------------------------------------------------------------------------------

create table public.display_name_changes (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  brand_id uuid,
  store_id uuid,
  changed_by uuid references auth.users (id) on delete set null,
  changed_at timestamptz not null default now(),
  before text,
  after text,
  constraint display_name_changes_subject_check check (num_nonnulls(brand_id, store_id) = 1),
  foreign key (tenant_id, brand_id) references public.brands (tenant_id, id) on delete cascade,
  foreign key (tenant_id, store_id) references public.stores (tenant_id, id) on delete cascade
);

create index display_name_changes_brand_idx on public.display_name_changes (brand_id, id) where brand_id is not null;
create index display_name_changes_store_idx on public.display_name_changes (store_id, id) where store_id is not null;
create index display_name_changes_tenant_idx on public.display_name_changes (tenant_id);

comment on table public.display_name_changes is 'the append-only log of every change of a brand''s or a store''s display name (ADR-081): who (null for the database''s own roles), when, the name before and after (null for a store''s iPOS name); written by a trigger whatever the path, read by the owners of the brand or store; no role changes or deletes a row';

create function app.display_name_changes_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and (
    not exists (select 1 from public.tenants t where t.id = old.tenant_id)
    or (old.brand_id is not null and not exists (select 1 from public.brands b where b.id = old.brand_id))
    or (old.store_id is not null and not exists (select 1 from public.stores s where s.id = old.store_id))
  ) then
    return old;
  end if;
  -- a deleted login leaves the change, without its author (changed_by on delete set null)
  if tg_op = 'UPDATE' and old.changed_by is not null and new.changed_by is null
     and (new.id, new.tenant_id, new.brand_id, new.store_id, new.changed_at, new.before, new.after)
       is not distinct from (old.id, old.tenant_id, old.brand_id, old.store_id, old.changed_at, old.before, old.after) then
    return new;
  end if;
  raise exception 'the display name log is append-only' using errcode = '42501';
end;
$$;

comment on function app.display_name_changes_append_only() is 'trigger refusing every update and delete of the display name log; only the deletion of the tenant, brand or store removes its rows, and a deleted login only empties changed_by';

create trigger display_name_changes_append_only before update or delete on public.display_name_changes
  for each row execute function app.display_name_changes_append_only();

create function app.display_name_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.display_name is distinct from old.display_name then
    insert into public.display_name_changes (tenant_id, brand_id, store_id, changed_by, changed_at, before, after)
    values (new.tenant_id,
      case when tg_table_name = 'brands' then new.id end,
      case when tg_table_name = 'stores' then new.id end,
      (select auth.uid()), now(), old.display_name, new.display_name);
  end if;
  return null;
end;
$$;

comment on function app.display_name_log() is 'trigger on brands and stores: one row of public.display_name_changes for every change of display_name, by any path (owner_set_brand_name, owner_set_store_name, Cài đặt → Thương hiệu)';

create trigger brands_display_name_log after update of display_name on public.brands
  for each row execute function app.display_name_log();
create trigger stores_display_name_log after update of display_name on public.stores
  for each row execute function app.display_name_log();

alter table public.display_name_changes enable row level security;
create policy display_name_changes_select_for_owners on public.display_name_changes
  for select to authenticated
  using (
    case when store_id is not null
      then app.has_store_scope(tenant_id, store_id, array['owner']::public.tenant_role[])
      else app.brand_in_scope(tenant_id, brand_id, array['owner']::public.tenant_role[])
    end
  );
revoke all on public.display_name_changes from anon, authenticated;
grant select on public.display_name_changes to authenticated;

-- 4. The helper every read uses ---------------------------------------------------------------------------------------

create function app.store_name(p_store public.stores)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_store.display_name, p_store.name);
$$;

comment on function app.store_name(public.stores) is 'the store''s name every app, receipt and Zalo message shows (ADR-081): the owner''s display_name, else the name on iPOS';

create function public.shown_name(p_store public.stores)
returns text
language sql
stable
set search_path = ''
as $$
  select app.store_name(p_store);
$$;

comment on function public.shown_name(public.stores) is 'computed field of stores for REST readers (select=id,name:shown_name): app.store_name, the owner''s display name else the iPOS name (ADR-081)';

create function app.store_names_json(p_store public.stores)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('id', p_store.id, 'name', app.store_name(p_store), 'pos_name', p_store.name, 'display_name', p_store.display_name);
$$;

comment on function app.store_names_json(public.stores) is 'a store''s names: {id, name (shown), pos_name (iPOS), display_name (the owner''s, null when unset)}';

-- 5. Setting them -----------------------------------------------------------------------------------------------------

create function app.owner_set_store_name(p_store_id uuid, p_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := nullif(normalize(btrim(coalesce(p_name, '')), nfc), '');
  v_store public.stores;
begin
  if p_store_id is null or (v_name is not null and not app.display_name_valid(v_name)) then
    raise exception 'a store''s display name is 1 to 80 characters on one line, without control characters or < and >' using errcode = '22023';
  end if;
  select s.* into v_store from public.stores s where s.id = p_store_id for update;
  if v_store.id is null or (select auth.uid()) is null
     or not app.has_store_scope(v_store.tenant_id, v_store.id, array['owner']::public.tenant_role[]) then
    raise exception 'only an owner of the store names it' using errcode = '42501';
  end if;
  if v_store.display_name is not distinct from v_name then
    return jsonb_build_object('state', 'unchanged', 'store', app.store_names_json(v_store));
  end if;
  update public.stores s set display_name = v_name where s.id = v_store.id returning s.* into v_store;
  return jsonb_build_object('state', 'saved', 'store', app.store_names_json(v_store));
end;
$$;

comment on function app.owner_set_store_name(uuid, text) is 'an owner whose scope holds the store sets its display name (ADR-081), or clears it with null or an empty text (the apps then show the iPOS name); the name is trimmed and NFC, then checked by app.display_name_valid (22023 before any lookup); 42501 for anyone else and for an unknown store; the same name again answers unchanged and writes nothing; the change is logged by trigger. Answers {state saved|unchanged, store {id, name, pos_name, display_name}}';

create function app.owner_set_brand_name(p_brand_id uuid, p_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name text := nullif(normalize(btrim(coalesce(p_name, '')), nfc), '');
  v_brand public.brands;
begin
  if p_brand_id is null or v_name is null or not app.display_name_valid(v_name) then
    raise exception 'a brand''s name is 1 to 80 characters on one line, without control characters or < and >; it cannot be cleared' using errcode = '22023';
  end if;
  select b.* into v_brand from public.brands b where b.id = p_brand_id for update;
  if v_brand.id is null or (select auth.uid()) is null
     or not app.brand_in_scope(v_brand.tenant_id, v_brand.id, array['owner']::public.tenant_role[]) then
    raise exception 'only an owner with every store of the brand names it' using errcode = '42501';
  end if;
  if v_brand.display_name = v_name then
    return jsonb_build_object('state', 'unchanged', 'brand', jsonb_build_object('id', v_brand.id, 'display_name', v_brand.display_name));
  end if;
  update public.brands b set display_name = v_name where b.id = v_brand.id returning b.* into v_brand;
  return jsonb_build_object('state', 'saved', 'brand', jsonb_build_object('id', v_brand.id, 'display_name', v_brand.display_name));
end;
$$;

comment on function app.owner_set_brand_name(uuid, text) is 'an owner with every store of the brand sets its display name (ADR-081); the name is trimmed and NFC, then checked by app.display_name_valid; an empty name is refused, a brand keeps one (22023 before any lookup); 42501 for anyone else and for an unknown brand; the same name again answers unchanged and writes nothing; the change is logged by trigger. Answers {state saved|unchanged, brand {id, display_name}}';

create function public.owner_set_store_name(p_store uuid, p_name text)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.owner_set_store_name(p_store, p_name); $$;
comment on function public.owner_set_store_name(uuid, text) is 'RPC for the counter''s Quản lý → Cửa hàng: app.owner_set_store_name';

create function public.owner_set_brand_name(p_brand uuid, p_name text)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.owner_set_brand_name(p_brand, p_name); $$;
comment on function public.owner_set_brand_name(uuid, text) is 'RPC for the counter''s Quản lý → Cửa hàng: app.owner_set_brand_name';

-- 6. Quản lý → Cửa hàng reads both names --------------------------------------------------------------------------------

create or replace function app.manager_store_info(p_store_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
  v_brand public.brands;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  if v_store.id is null or not app.has_store_scope(v_store.tenant_id, v_store.id, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only an owner or manager of the store reads its customer information' using errcode = '42501';
  end if;
  v_brand := app.store_offer_brand(v_store.id);
  return jsonb_build_object(
    'store', jsonb_build_object('id', v_store.id, 'code', app.customer_store_code(v_store.code, v_store.external_id), 'name', app.store_name(v_store),
      'pos_name', v_store.name, 'display_name', v_store.display_name,
      'address', nullif(btrim(v_store.address), '')),
    'brand', case when v_brand.id is not null then jsonb_build_object('id', v_brand.id, 'display_name', v_brand.display_name) end,
    'can_name_store', app.has_store_scope(v_store.tenant_id, v_store.id, array['owner']::public.tenant_role[]),
    'can_name_brand', v_brand.id is not null and app.brand_in_scope(v_brand.tenant_id, v_brand.id, array['owner']::public.tenant_role[]),
    'entity_name', (select t.name from public.tenants t where t.id = v_store.tenant_id),
    'info', app.store_customer_info_json(v_store.id)
  );
end;
$$;

comment on function app.manager_store_info(uuid) is 'Quản lý → Cửa hàng (counter) and Cài đặt → Cửa hàng (web): a store''s customer information for its owners and managers (the phone, the Wi-Fi with its password, the seller''s name, number and address, when it was last saved), with the store''s code, shown name, iPOS name (pos_name), owner''s display name and address, the brand that holds it (id and display name, null for none), whether the caller may set the store''s and the brand''s names (ADR-081) and the tenant''s name the app falls back to; 42501 for anyone else and for an unknown store';

-- 7. Every read that shows a store's name (redefinitions of the functions as they stand, changed only there) -----------

-- app.customer_app_stores: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.customer_app_stores(p_zalo_app_id uuid)
 RETURNS TABLE(store_id uuid, code text, name text, address text, opening_hours jsonb, timezone text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select s.id, app.customer_store_code(s.code, s.external_id), app.store_name(s), s.address, s.opening_hours, s.timezone
  from public.zalo_apps a
  join public.brands b on b.id = a.brand_id and b.tenant_id = a.tenant_id
  join public.stores s on s.tenant_id = b.tenant_id and s.id = any (b.store_ids)
  where a.id = p_zalo_app_id
    and s.active
    and app.customer_store_code(s.code, s.external_id) is not null;
$function$;

-- app.customer_pending_bills: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.customer_pending_bills(p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_membership public.memberships := app.customer_session_membership();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', b.id,
      'store_name', app.store_name(s),
      'bill_no', b.bill_no,
      'recorded_at', b.created_at,
      'confirm_by', b.confirm_by
    ) order by b.created_at desc, b.id)
    from public.bill_captures b
    join public.stores s on s.id = b.store_id
    where b.membership_id = v_membership.id
      and b.state = 'awaiting_customer'
      and b.confirm_by > p_at
      and b.created_at <= p_at
      and not exists (select 1 from public.bill_confirmations c where c.bill_id = b.id and c.source = 'customer')
  ), '[]'::jsonb);
end;
$function$;

-- app.customer_orders: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.customer_orders(p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_login app.customer_logins := app.customer_session();
  v_rows jsonb;
begin
  select coalesce(jsonb_agg(x.j order by x.placed_at desc, x.id desc), '[]'::jsonb) into v_rows
  from (
    select o.id, o.placed_at, jsonb_build_object(
      'id', o.id, 'display_no', app.order_display_no(o.order_no), 'store_name', app.store_name(s), 'type', o.order_type, 'table_label', o.table_label,
      'status', o.status, 'payment_status', o.payment_status, 'total', o.total::bigint, 'placed_at', o.placed_at, 'pickup_at', o.pickup_at,
      'ready_estimate_at', app.order_ready_estimate(o),
      'delivery_zone', o.delivery_zone_name,
      'delivery_fee', o.delivery_fee::bigint,
      'items', (select coalesce(sum(l.quantity), 0) from public.order_lines l where l.order_id = o.id)
    ) as j
    from public.orders o join public.stores s on s.id = o.store_id
    where o.customer_login_id = v_login.id
      and (p_before is null or o.placed_at < p_before)
    order by o.placed_at desc, o.id desc
    limit 20
  ) x;
  return jsonb_build_object('orders', v_rows,
    'next_before', case when jsonb_array_length(v_rows) = 20 then (v_rows -> 19 ->> 'placed_at') end);
end;
$function$;

-- app.customer_stamp_card: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.customer_stamp_card(p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_login app.customer_logins := app.customer_session();
  v_brand uuid;
  v_settings record;
  v_card public.stamp_cards;
begin
  select a.brand_id into v_brand from public.zalo_apps a where a.id = v_login.zalo_app_id;
  select s.* into v_settings from app.stamp_settings(v_brand) s;
  select c.* into v_card from public.stamp_cards c where c.brand_id = v_brand and c.customer_login_id = v_login.id;
  return jsonb_build_object(
    'enabled', v_settings.enabled,
    'stamps', coalesce(v_card.stamps, 0),
    'stamps_per_reward', v_settings.stamps_per_reward,
    'reward_name', v_settings.reward_name,
    'total_earned', coalesce(v_card.total_earned, 0),
    'rewards', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'issued_at', r.issued_at) order by r.issued_at, r.id)
      from public.stamp_rewards r where r.card_id = v_card.id and r.status = 'available'
    ), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object('kind', e.kind, 'delta', e.delta, 'balance_after', e.balance_after, 'at', e.occurred_at,
        'order_no', app.order_display_no(o.order_no)) order by e.id desc)
      from (select e.* from public.stamp_entries e where e.card_id = v_card.id order by e.id desc limit 20) e
      left join public.orders o on o.id = e.order_id
    ), '[]'::jsonb),
    'attached', coalesce((
      select jsonb_agg(jsonb_build_object(
        'order_no', app.order_display_no(o.order_no),
        'store_name', app.store_name(s),
        'status', o.status,
        'attached_at', o.member_attached_at,
        'stamps', coalesce((select sum(l.quantity) filter (where l.counts_for_stamps) from public.order_lines l where l.order_id = o.id), 0)
      ) order by o.member_attached_at desc, o.id)
      from public.orders o join public.stores s on s.id = o.store_id
      where o.member_login_id = v_login.id and o.brand_id = v_brand and o.member_attached_at > p_at - interval '7 days'
    ), '[]'::jsonb)
  );
end;
$function$;

-- app.customer_counter_claims: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.customer_counter_claims(p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_membership public.memberships := app.customer_session_membership();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', recent.id,
      'store_name', recent.store_name,
      'bill_no', recent.bill_no,
      'submitted_at', recent.created_at,
      'state', recent.state,
      'waiting_until', case when recent.state = 'awaiting_staff' then recent.confirm_by end,
      'decided_at', case when recent.state not in ('awaiting_staff', 'queued') then coalesce(recent.reversed_at, recent.confirmed_at, recent.decided_at) end
    ) order by recent.created_at desc, recent.id)
    from (
      select b.id, app.store_name(s) as store_name, b.bill_no, b.created_at, b.state, b.confirm_by, b.reversed_at, b.confirmed_at, b.decided_at
      from public.bill_captures b
      join public.stores s on s.id = b.store_id
      where b.membership_id = v_membership.id
        and b.source = 'counter_claim'
        and b.created_at <= p_at
        and (b.state in ('awaiting_staff', 'queued') or b.created_at > p_at - interval '7 days')
      order by b.created_at desc, b.id
      limit 20
    ) as recent
  ), '[]'::jsonb);
end;
$function$;

-- app.customer_wallet: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.customer_wallet(p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_membership public.memberships := app.customer_session_membership();
  v_programme public.loyalty_programmes;
  v_customer public.customers;
  v_timezone text;
  v_balance record;
  v_next_expiry timestamptz;
  v_expiring integer;
  v_history jsonb;
  v_claims jsonb;
begin
  select p.* into v_programme from public.loyalty_programmes p where p.id = v_membership.programme_id;
  select c.* into v_customer from public.customers c where c.id = v_membership.customer_id;
  select t.timezone into v_timezone from public.tenants t where t.id = v_membership.tenant_id;
  select b.* into v_balance from app.loyalty_balance(v_membership.id, p_at) b;

  -- ADR-047: the next instant at which credits end, a confirmed pending earn with the expiry of its confirm
  -- row (ADR-046), a credit a clawback took whole left out; the points ending then are those expiring by
  -- that instant less those already ended (out of the balance before their expire row is written)
  select min(case when l.pending then coalesce(f.expires_at, l.expires_at) else l.expires_at end) into v_next_expiry
  from public.loyalty_ledger l
  left join public.loyalty_ledger f on l.pending and f.entry_kind = 'confirm' and f.source_entry_id = l.id and f.occurred_at <= p_at
  where l.membership_id = v_membership.id
    and l.entry_kind in ('earn', 'adjust')
    and l.point_delta > 0
    and l.reason is distinct from 'redemption_released'
    and l.occurred_at <= p_at
    and (not l.pending or f.id is not null)
    and (case when l.pending then coalesce(f.expires_at, l.expires_at) else l.expires_at end) > p_at
    and l.point_delta + coalesce((
      select sum(c.point_delta) from public.loyalty_ledger c where c.entry_kind = 'clawback' and c.source_entry_id = l.id and c.occurred_at <= p_at
    ), 0) > 0;
  if v_next_expiry is not null then
    v_expiring := app.loyalty_expiring_points(v_membership.id, v_next_expiry) - app.loyalty_expiring_points(v_membership.id, p_at);
  end if;

  select coalesce(jsonb_agg(h.entry order by h.at desc, h.id), '[]'::jsonb)
  into v_history
  from (
    select e.at, e.id, e.entry
    from (
      select
        l.occurred_at as at,
        l.id,
        jsonb_build_object(
          'id', l.id,
          'at', l.occurred_at,
          'kind', case
            when l.entry_kind = 'adjust' and l.reason = 'welcome' and l.approved_by is null and l.invoice_id is null then 'welcome'
            when l.entry_kind = 'clawback' then 'reversal'
            else l.entry_kind::text
          end,
          'state', case
            when exists (select 1 from public.loyalty_ledger c where c.entry_kind = 'clawback' and c.source_entry_id = l.id and c.occurred_at <= p_at) then 'reversed'
            when l.entry_kind = 'redeem' and exists (
              select 1 from public.loyalty_ledger c
              where c.entry_kind = 'adjust' and c.reason = 'redemption_released' and c.source_entry_id = l.id and c.occurred_at <= p_at
            ) then 'reversed'
            when l.pending and not exists (select 1 from public.loyalty_ledger c where c.entry_kind = 'confirm' and c.source_entry_id = l.id and c.occurred_at <= p_at) then 'pending'
            else 'confirmed'
          end,
          'stamps', l.stamp_delta,
          'points', l.point_delta,
          'reason', l.reason,
          'store_name', app.store_name(s),
          'receipt_no', nullif(btrim(i.receipt_no), ''),
          'matched_path', case
            when l.entry_kind = 'earn' then case l.matched_path when 'A' then 'phone' when 'B' then 'member_code' when 'C' then 'receipt_claim' when 'D' then 'voucher' when 'E' then 'bill' end
            when l.entry_kind = 'adjust' and l.reason = 'welcome' and l.approved_by is null and l.invoice_id is null then 'welcome'
            when l.entry_kind = 'adjust' and l.reason = 'redemption_released' and l.source_entry_id is not null then null
            when l.entry_kind = 'adjust' then 'manual'
          end
        ) as entry
      from public.loyalty_ledger l
      left join public.stores s on s.id = l.store_id
      left join public.invoices i on i.id = l.invoice_id
      where l.membership_id = v_membership.id
        and l.entry_kind <> 'confirm'
        and l.occurred_at <= p_at
    ) e
    order by e.at desc, e.id
    limit 100
  ) h;

  select coalesce(jsonb_agg(k.claim order by k.created_at desc, k.id), '[]'::jsonb)
  into v_claims
  from (
    select
      c.created_at,
      c.id,
      jsonb_build_object(
        'id', c.id,
        'store_name', app.store_name(s),
        'receipt_no', c.receipt_no,
        'business_date', to_char(c.business_date, 'YYYY-MM-DD'),
        'submitted_at', c.created_at,
        'state', c.status,
        'reason', c.reason
      ) as claim
    from public.receipt_claims c
    join public.stores s on s.id = c.store_id
    where c.membership_id = v_membership.id
      and c.created_at <= p_at
    order by c.created_at desc, c.id
    limit 50
  ) k;

  return jsonb_build_object(
    'card', jsonb_build_object(
      'programme_name', v_programme.name,
      'display_name', coalesce(nullif(btrim(v_customer.name), ''), 'Thành viên'),
      'phone_masked', '•••• ••• ' || right(coalesce(v_customer.phone, ''), 3),
      'member_since', to_char((v_membership.joined_at at time zone v_timezone)::date, 'YYYY-MM-DD'),
      'purchases', (
        select count(*)::integer
        from public.loyalty_ledger l
        where l.membership_id = v_membership.id
          and l.entry_kind = 'earn'
          and l.occurred_at <= p_at
          and not exists (select 1 from public.loyalty_ledger c where c.entry_kind = 'clawback' and c.source_entry_id = l.id and c.occurred_at <= p_at)
          and (not l.pending or exists (select 1 from public.loyalty_ledger c where c.entry_kind = 'confirm' and c.source_entry_id = l.id and c.occurred_at <= p_at))
      )
    ),
    'stamp_cards', jsonb_build_array(
      jsonb_build_object(
        'id', v_membership.id,
        'name', v_programme.name,
        'stamps', greatest(v_balance.stamps_on_card, 0),
        'stamps_per_card', v_programme.stamps_per_card,
        'pending', greatest(v_balance.pending_stamps, 0),
        -- ADR-047: the last day the next stamp to end is valid (the local date of the last moment before its
        -- expires_at), under the old key too, and the instant
        'expires_on', to_char(((v_balance.next_stamp_expiry - interval '1 microsecond') at time zone v_timezone)::date, 'YYYY-MM-DD'),
        'valid_through', to_char(((v_balance.next_stamp_expiry - interval '1 microsecond') at time zone v_timezone)::date, 'YYYY-MM-DD'),
        'expires_at', v_balance.next_stamp_expiry
      )
    ),
    'points', jsonb_build_object(
      'balance', greatest(v_balance.points, 0),
      'pending', greatest(v_balance.pending_points, 0),
      'expiring', case
        when coalesce(v_expiring, 0) > 0 then jsonb_build_object(
          'points', v_expiring,
          'on', to_char(((v_next_expiry - interval '1 microsecond') at time zone v_timezone)::date, 'YYYY-MM-DD'),
          'valid_through', to_char(((v_next_expiry - interval '1 microsecond') at time zone v_timezone)::date, 'YYYY-MM-DD'),
          'expires_at', v_next_expiry
        )
      end
    ),
    'tier', null,
    'language', (app.customer_session()).language,
    'marketing_consent', app.has_active_consent(v_membership.tenant_id, 'customer', v_membership.customer_id, 'marketing'),
    'history', v_history,
    'claims', v_claims,
    'claims_today', app.customer_claims_today(v_membership.id, p_at),
    'claims_per_day', v_programme.receipt_claims_per_phone_per_day,
    'bills_to_confirm', app.customer_pending_bills(p_at),
    'counter_claims', app.customer_counter_claims(p_at),
    'deletion_request', app.customer_deletion_request(v_membership.tenant_id, v_membership.customer_id, p_at)
  );
end;
$function$;

-- app.customer_vouchers: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.customer_vouchers(p_at timestamp with time zone DEFAULT now())
 RETURNS TABLE(redemption_id uuid, coupon_id uuid, coupon_name text, reward_kind coupon_reward_kind, reward_percent numeric, store_code text, store_name text, code text, qr_payload text, state redemption_state, display_state text, held_at timestamp with time zone, hold_expires_at timestamp with time zone, seconds_left integer, verified boolean, confirmed_at timestamp with time zone, released_at timestamp with time zone, stamps_spent integer, points_spent integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
declare
  v_customer uuid := app.customer_session_customer();
begin
  return query
  select
    r.id,
    c.id,
    c.name,
    c.reward_kind,
    c.reward_percent,
    app.customer_store_code(s.code, s.external_id),
    app.store_name(s),
    case when r.state = 'held' and r.hold_expires_at > p_at then r.code end,
    case when r.state = 'held' and r.hold_expires_at > p_at
      then 'fnb-redeem:1:' || r.code end,
    r.state,
    case
      when r.state = 'held' and r.hold_expires_at > p_at then 'held'
      when r.state = 'held' then 'expired'
      when r.state = 'confirmed' then 'used'
      when r.state = 'released' then 'returned'
      else 'cancelled'
    end,
    r.held_at,
    r.hold_expires_at,
    case when r.state = 'held' then greatest(floor(extract(epoch from (r.hold_expires_at - p_at))), 0)::integer end,
    r.verified_at is not null,
    r.confirmed_at,
    r.released_at,
    coalesce(-l.stamp_delta, c.cost_stamps)::integer,
    coalesce(-l.point_delta, c.cost_points)::integer
  from public.redemptions r
  join public.memberships m on m.id = r.membership_id
  join public.coupons c on c.id = r.coupon_id
  left join public.stores s on s.id = r.store_id
  left join public.loyalty_ledger l on l.id = r.redeem_entry_id
  where m.customer_id = v_customer
    and r.held_at <= p_at
    and (r.state = 'held' or r.held_at > p_at - interval '90 days')
  order by (r.state = 'held') desc, r.held_at desc, r.id
  limit 100;
end;
$function$;

-- app.customer_export_data: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.customer_export_data(p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_login app.customer_logins := app.customer_session();
  v_brand uuid;
  v_out jsonb;
  v_counts jsonb;
begin
  select a.brand_id into v_brand from public.zalo_apps a where a.id = v_login.zalo_app_id;
  v_out := jsonb_build_object(
    'generated_at', p_at,
    'login', jsonb_build_object(
      'zalo_user_id', v_login.zalo_user_id,
      'brand', (select b.display_name from public.brands b where b.id = v_brand),
      'created_at', v_login.created_at,
      'joined', v_login.customer_id is not null,
      'language', v_login.language
    ),
    'customer', (
      select jsonb_build_object('name', c.name, 'phone', c.phone, 'first_seen_at', c.first_seen_at, 'last_seen_at', c.last_seen_at)
      from public.customers c where c.id = v_login.customer_id and c.tenant_id = v_login.tenant_id
    ),
    'memberships', coalesce((
      select jsonb_agg(jsonb_build_object('programme', p.name, 'status', m.status, 'joined_at', m.joined_at, 'channel', m.channel) order by m.joined_at, m.id)
      from public.memberships m join public.loyalty_programmes p on p.id = m.programme_id
      where m.customer_id = v_login.customer_id and m.tenant_id = v_login.tenant_id
    ), '[]'::jsonb),
    'consents', coalesce((
      select jsonb_agg(jsonb_build_object('purpose', r.purpose, 'policy_version', r.policy_version, 'channel', r.channel, 'granted_at', r.granted_at,
        'revoked_at', r.revoked_at) order by r.granted_at, r.id)
      from public.consent_records r
      where r.tenant_id = v_login.tenant_id and r.subject_type = 'customer' and r.subject_id = v_login.customer_id
    ), '[]'::jsonb),
    'stamp_card', (
      select jsonb_build_object(
        'stamps', c.stamps, 'total_earned', c.total_earned, 'created_at', c.created_at,
        'rewards', coalesce((select jsonb_agg(jsonb_build_object('status', r.status, 'stamps', r.stamps, 'issued_at', r.issued_at, 'used_at', r.used_at, 'voided_at', r.voided_at)
          order by r.issued_at, r.id) from public.stamp_rewards r where r.card_id = c.id), '[]'::jsonb),
        'entries', coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'delta', e.delta, 'balance_after', e.balance_after, 'at', e.occurred_at,
          'order_no', app.order_display_no(o.order_no)) order by e.id)
          from public.stamp_entries e left join public.orders o on o.id = e.order_id where e.card_id = c.id), '[]'::jsonb)
      )
      from public.stamp_cards c where c.customer_login_id = v_login.id and c.brand_id = v_brand
    ),
    'orders', coalesce((
      select jsonb_agg(app.order_json(o, 'customer', p_at) || jsonb_build_object(
        'store_name', (select app.store_name(s) from public.stores s where s.id = o.store_id),
        'money', app.order_money_json(o.id, 'customer')) order by o.placed_at, o.id)
      from public.orders o where o.customer_login_id = v_login.id
    ), '[]'::jsonb),
    'attached_orders', coalesce((
      select jsonb_agg(jsonb_build_object('order_no', app.order_display_no(o.order_no), 'business_date', o.business_date,
        'store_name', (select app.store_name(s) from public.stores s where s.id = o.store_id), 'status', o.status, 'total', o.total::bigint,
        'attached_at', o.member_attached_at) order by o.member_attached_at, o.id)
      from public.orders o where o.member_login_id = v_login.id
    ), '[]'::jsonb),
    'requests', coalesce((
      select jsonb_agg(app.request_json(r, 'customer', p_at) || jsonb_build_object('contact_phone', r.contact_phone) order by r.created_at, r.id)
      from public.store_requests r where r.customer_login_id = v_login.id
    ), '[]'::jsonb),
    'invoice_requests', coalesce((
      select jsonb_agg(app.invoice_request_json(r) order by r.requested_at, r.id)
      from public.invoice_requests r where r.customer_login_id = v_login.id
    ), '[]'::jsonb),
    'saved_companies', coalesce((
      select jsonb_agg(app.customer_saved_company_json(c) order by c.created_at, c.id)
      from public.saved_companies c where c.customer_login_id = v_login.id
    ), '[]'::jsonb),
    'staff_calls', coalesce((
      select jsonb_agg(jsonb_build_object('store_name', app.store_name(s), 'table', t.label, 'created_at', c.created_at, 'acknowledged_at', c.acknowledged_at)
        order by c.created_at, c.id)
      from public.table_calls c join public.stores s on s.id = c.store_id left join public.store_tables t on t.id = c.table_id
      where c.customer_login_id = v_login.id
    ), '[]'::jsonb),
    'order_blocks', coalesce((
      select jsonb_agg(jsonb_build_object('reason', b.reason, 'created_at', b.created_at, 'blocked_until', b.blocked_until) order by b.created_at, b.id)
      from public.customer_order_blocks b where b.customer_login_id = v_login.id
    ), '[]'::jsonb),
    'inbox', coalesce((
      select jsonb_agg(jsonb_build_object('kind', i.kind, 'created_at', i.created_at, 'read_at', i.read_at, 'params', i.params,
        'title', i.title, 'line', i.line, 'order_no', app.order_display_no(o.order_no)) order by i.seq)
      from app.customer_inbox i left join public.orders o on o.id = i.order_id
      where i.customer_login_id = v_login.id
    ), '[]'::jsonb),
    'offers', coalesce((
      select jsonb_agg(jsonb_build_object('offer', c.name, 'source', v.source, 'status', v.status, 'issued_at', v.issued_at, 'expires_at', v.expires_at,
        'used_at', v.used_at, 'released_at', v.released_at, 'order_no', app.order_display_no(o.order_no)) order by v.issued_at, v.id)
      from public.offer_vouchers v join public.coupons c on c.id = v.coupon_id left join public.orders o on o.id = v.order_id
      where v.customer_login_id = v_login.id
    ), '[]'::jsonb),
    'favourites', coalesce((
      select jsonb_agg(jsonb_build_object('item', i.name, 'added_at', f.created_at) order by f.created_at, f.menu_item_id)
      from public.customer_favourites f join public.menu_items i on i.id = f.menu_item_id
      where f.customer_login_id = v_login.id
    ), '[]'::jsonb),
    'feedback', coalesce((
      select jsonb_agg(jsonb_build_object('store_name', app.store_name(s), 'created_at', f.created_at, 'text', f.body, 'rating', f.rating,
        'order_no', app.order_display_no(o.order_no), 'status', f.status, 'read_at', f.read_at, 'answer', f.answer, 'answered_at', f.answered_at)
        order by f.created_at, f.id)
      from public.customer_feedback f join public.stores s on s.id = f.store_id left join public.orders o on o.id = f.order_id
      where f.customer_login_id = v_login.id
    ), '[]'::jsonb),
    'deletion_request', case when v_login.customer_id is not null then app.customer_deletion_request(v_login.tenant_id, v_login.customer_id, p_at) end,
    'not_kept', jsonb_build_array('location', 'contacts', 'zalo_messages', 'card_numbers')
  );
  v_counts := jsonb_build_object(
    'orders', jsonb_array_length(v_out -> 'orders'),
    'attached_orders', jsonb_array_length(v_out -> 'attached_orders'),
    'requests', jsonb_array_length(v_out -> 'requests'),
    'invoice_requests', jsonb_array_length(v_out -> 'invoice_requests'),
    'saved_companies', jsonb_array_length(v_out -> 'saved_companies'),
    'staff_calls', jsonb_array_length(v_out -> 'staff_calls'),
    'stamp_entries', coalesce(jsonb_array_length(v_out -> 'stamp_card' -> 'entries'), 0),
    'memberships', jsonb_array_length(v_out -> 'memberships'),
    'consents', jsonb_array_length(v_out -> 'consents'),
    'inbox', jsonb_array_length(v_out -> 'inbox'),
    'offers', jsonb_array_length(v_out -> 'offers'),
    'favourites', jsonb_array_length(v_out -> 'favourites'),
    'feedback', jsonb_array_length(v_out -> 'feedback')
  );
  insert into app.customer_data_exports (tenant_id, customer_login_id, exported_at, counts) values (v_login.tenant_id, v_login.id, p_at, v_counts);
  return v_out || jsonb_build_object('counts', v_counts);
end;
$function$;

-- app.customer_message_parameters: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.customer_message_parameters(p_message_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with msg as (
    select o.* from public.outbound_messages o where o.id = p_message_id
  ),
  zone as (
    select coalesce(t.timezone, 'Asia/Ho_Chi_Minh') as name from msg join public.tenants t on t.id = msg.tenant_id
  ),
  entry as (
    select l.* from msg join public.loyalty_ledger l on l.id = (msg.params ->> 'entry_id')::uuid and l.tenant_id = msg.tenant_id
  ),
  hold as (
    select d.* from msg join public.redemptions d on d.id = (msg.params ->> 'redemption_id')::uuid and d.tenant_id = msg.tenant_id
  ),
  native_order as (
    select o.*, s.timezone as store_zone from msg
    join public.orders o on o.id = (msg.params ->> 'order_id')::uuid and o.tenant_id = msg.tenant_id
    join public.stores s on s.id = o.store_id
  )
  select jsonb_strip_nulls(jsonb_build_object(
    'customer_name', (select nullif(btrim(c.name), '') from msg join public.customers c on c.id = msg.subject_id),
    'points', (msg.params -> 'points'),
    'stamps', (msg.params -> 'stamps'),
    'bill_no', (select nullif(btrim(i.receipt_no), '') from entry join public.invoices i on i.id = entry.invoice_id),
    'store_name', coalesce(
      (select app.store_name(s) from entry join public.stores s on s.id = entry.store_id),
      (select app.store_name(s) from hold join public.stores s on s.id = hold.store_id),
      (select app.store_name(s) from native_order join public.stores s on s.id = native_order.store_id),
      (select app.store_name(s) from public.stores s where s.id = msg.store_id)
    ),
    'reward_name', (select k.name from hold join public.coupons k on k.id = hold.coupon_id),
    'voucher_code', (select hold.code from hold),
    'expires_at', coalesce(
      (select to_char(hold.hold_expires_at at time zone (select name from zone), 'HH24:MI DD/MM/YYYY') from hold),
      (select to_char((msg.params ->> 'expires_on')::date, 'DD/MM/YYYY') where msg.params ->> 'expires_on' is not null)
    ),
    'inactive_days', (msg.params -> 'inactive_days'),
    'order_no', (select coalesce(app.order_display_no(native_order.order_no), to_char(native_order.placed_at at time zone native_order.store_zone, 'HH24:MI'))
      from native_order),
    'pickup_time', (select to_char(coalesce(native_order.pickup_at, native_order.done_at) at time zone native_order.store_zone, 'HH24:MI')
      from native_order where msg.kind = 'takeaway_ready'),
    'amount', (msg.params -> 'amount'),
    'refund_date', (select to_char((msg.params ->> 'refunded_on')::date, 'DD/MM/YYYY') where msg.params ->> 'refunded_on' ~ '^\d{4}-\d{2}-\d{2}$')
  ))
  from msg;
$function$;

-- app.checkout_attempt_json: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.checkout_attempt_json(p_payment_id uuid, p_replayed boolean, p_resumed boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'state', 'pending', 'refusal', null, 'replayed', p_replayed, 'resumed', p_resumed,
    'payment', jsonb_build_object('id', p.id, 'order_id', p.order_id, 'method', p.method, 'amount', p.amount::bigint,
      'reference', a.reference, 'expires_at', a.expires_at, 'mode', a.mode, 'platform_order_id', a.platform_order_id),
    'provider', app.payment_provider_json(v),
    'order', jsonb_build_object(
      'store_name', app.store_name(s),
      'lines', coalesce((select jsonb_agg(jsonb_build_object('id', coalesce(l.size_id, l.id)::text, 'amount', l.line_total::bigint) order by l.line_no)
        from public.order_lines l where l.order_id = p.order_id), '[]'::jsonb)))
  from public.order_payments p
  join app.payment_attempts a on a.payment_id = p.id
  join public.payment_providers v on v.id = a.provider_id
  join public.stores s on s.id = p.store_id
  where p.id = p_payment_id;
$function$;

-- app.checkout_job_work: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.checkout_job_work(p_limit integer DEFAULT 20, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_limit integer := greatest(least(coalesce(p_limit, 20), 100), 1);
  v_refund record;
  v_order public.orders;
begin
  for v_refund in
    select r.id from public.order_refunds r join public.orders o on o.id = r.order_id
    where r.method = 'zalo_checkout' and r.status = 'due' and o.status = 'cancelled'
    order by r.requested_at limit v_limit
    for update of r skip locked
  loop
    update public.order_refunds r set status = 'pending' where r.id = v_refund.id;
    select o.* into v_order from public.orders o join public.order_refunds r on r.order_id = o.id where r.id = v_refund.id;
    v_order := app.order_settle_payment_status(v_order.id, p_at);
    perform app.order_event(v_order, 'payment', 'refund_requested', null, v_order.payment_status::text, 'system', null, 'zalo_checkout', null,
      (select r.amount from public.order_refunds r where r.id = v_refund.id), p_at);
  end loop;
  return jsonb_build_object(
    'requery', coalesce((select jsonb_agg(x.item) from (
      select jsonb_build_object('payment_id', p.id, 'reference', a.reference, 'amount', p.amount::bigint, 'platform_order_id', a.platform_order_id,
        'provider', app.payment_provider_json(v)) as item
      from public.order_payments p join app.payment_attempts a on a.payment_id = p.id join public.payment_providers v on v.id = a.provider_id
      where p.status = 'pending' and (a.platform_order_id is not null or a.adapter = 'mock')
        and p.requested_at <= p_at - interval '3 minutes'
        and (a.last_requery_at is null or a.last_requery_at <= p_at - case when p.requested_at > p_at - interval '1 hour' then interval '3 minutes' else interval '1 hour' end)
      order by a.last_requery_at nulls first, p.requested_at limit v_limit) x), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(x.item) from (
      select jsonb_build_object('refund_id', r.id, 'amount', r.amount::bigint, 'provider_ref', p.provider_ref, 'provider_refund_id', x.provider_refund_id,
        'description', left('Hoàn tiền ' || app.store_name(s), 100), 'provider', app.payment_provider_json(v)) as item
      from public.order_refunds r
      join public.order_payments p on p.id = r.payment_id
      join app.payment_attempts a on a.payment_id = p.id
      join public.payment_providers v on v.id = a.provider_id
      join public.stores s on s.id = r.store_id
      left join app.refund_attempts x on x.refund_id = r.id
      where r.method = 'zalo_checkout' and r.status = 'pending' and p.provider_ref is not null
        and (x.refund_id is null or x.next_at <= p_at) and coalesce(x.attempts, 0) < 20
      order by r.requested_at limit v_limit) x), '[]'::jsonb),
    'reports', coalesce((select jsonb_agg(x.item) from (
      select jsonb_build_object('payment_id', p.id, 'platform_order_id', a.platform_order_id,
        'provider', app.payment_provider_json(app.payment_provider_for(o.brand_id, o.store_id, 'zalo_checkout'))) as item
      from public.order_payments p join app.payment_attempts a on a.payment_id = p.id join public.orders o on o.id = p.order_id
      where p.method = 'vietqr' and p.status = 'succeeded' and a.platform_order_id is not null and a.platform_reported_at is null
        and a.platform_report_attempts < 5
      order by p.settled_at limit v_limit) x), '[]'::jsonb));
end;
$function$;

-- app.einvoice_job_item: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.einvoice_job_item(p_invoice e_invoices, p_order orders, p_original e_invoices, p_provider einvoice_providers, p_query_first boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'invoice_id', p_invoice.id, 'claim', p_invoice.claim_token, 'kind', p_invoice.kind, 'action', p_invoice.action, 'reason', p_invoice.reason,
    'query_first', p_query_first, 'amount', p_invoice.amount::bigint, 'currency', 'VND',
    'sold_at', coalesce(p_order.paid_at, p_invoice.queued_at),
    'order', jsonb_build_object('id', p_order.id, 'display_no', app.order_display_no(p_order.order_no),
      'business_date', to_char(p_order.business_date, 'YYYY-MM-DD'), 'store_name', (select app.store_name(s) from public.stores s where s.id = p_order.store_id)),
    'lines', case when p_invoice.kind in ('sale', 'replacement') then app.einvoice_lines_json(p_order, p_invoice.amount) else '[]'::jsonb end,
    'payment_methods', coalesce((select jsonb_agg(distinct p.method) from public.order_payments p where p.order_id = p_order.id and p.status = 'succeeded'), '[]'::jsonb),
    'buyer', (select jsonb_build_object('tax_code', r.tax_code, 'company_name', r.company_name, 'address', r.address, 'email', r.email)
      from public.invoice_requests r where r.id = p_invoice.request_id),
    'original', case when p_original.id is not null then jsonb_build_object('invoice_id', p_original.id, 'provider_ref', p_original.provider_ref,
      'invoice_no', p_original.invoice_no, 'series', p_original.invoice_series, 'issued_at', p_original.issued_at,
      'amount', app.einvoice_provider_amount(p_original)::bigint) end,
    'provider', app.einvoice_provider_json(p_provider));
$function$;

-- app.einvoice_job_work: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.einvoice_job_work(p_limit integer DEFAULT 10, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_limit integer := greatest(least(coalesce(p_limit, 10), 50), 1);
  v_row record;
  v_invoice public.e_invoices;
  v_order public.orders;
  v_original public.e_invoices;
  v_provider public.einvoice_providers;
  v_net numeric;
  v_amount numeric;
  v_action text;
  v_query_first boolean;
  v_items jsonb := '[]'::jsonb;
  v_emails jsonb := '[]'::jsonb;
  v_request record;
begin
  for v_row in
    select e.id
    from public.e_invoices e
    where e.state in ('queued', 'failed', 'issuing') and app.einvoice_ready(e, p_at)
    order by case e.kind when 'sale' then 0 when 'replacement' then 1 else 2 end, e.queued_at, e.id
    limit v_limit
    for update of e skip locked
  loop
    perform pg_advisory_xact_lock(hashtextextended('fnb-einvoice:' || (select e.order_id from public.e_invoices e where e.id = v_row.id)::text, 0));
    select e.* into v_invoice from public.e_invoices e where e.id = v_row.id;
    select o.* into v_order from public.orders o where o.id = v_invoice.order_id;
    select p.* into v_provider from public.einvoice_providers p where p.id = v_invoice.provider_id;
    v_net := app.einvoice_order_net(v_order.id);
    v_query_first := v_invoice.attempts > 0;
    v_original := null;
    if v_invoice.kind = 'sale' then
      v_action := 'issue';
      v_amount := greatest(v_net, 0);
    elsif v_invoice.kind = 'replacement' then
      v_action := 'replace';
      v_amount := greatest(v_net, 0);
      select e.* into v_original from public.e_invoices e
      where e.order_id = v_order.id and e.kind = 'sale' and e.state in ('issued', 'adjusted')
      order by e.issued_at desc, e.id limit 1;
      if v_original.id is null and v_invoice.original_id is not null then
        select e.* into v_original from public.e_invoices e where e.id = v_invoice.original_id;
      end if;
    else
      if v_invoice.original_id is not null and v_query_first then
        select e.* into v_original from public.e_invoices e where e.id = v_invoice.original_id;
      else
        v_original := app.einvoice_live(v_order.id);
      end if;
      if v_original.id is null then
        v_amount := 0;
        v_action := 'adjust';
      else
        v_amount := v_net - app.einvoice_provider_amount(v_original);
        v_action := case when v_net <= 0 then 'cancel' else 'adjust' end;
      end if;
    end if;
    -- nothing to send and nothing that may already be at the provider: settled here, without a call
    if not v_query_first and (v_amount = 0 and v_invoice.kind in ('adjustment', 'cancellation') or v_amount <= 0 and v_invoice.kind in ('sale', 'replacement')) then
      update public.e_invoices e
      set state = 'cancelled', settled_at = p_at, next_attempt_at = null, gave_up_at = null, claim_token = null, claimed_until = null,
          cancel_reason = case when e.kind in ('sale', 'replacement') then 'nothing_to_invoice' else 'nothing_to_change' end
      where e.id = v_invoice.id;
      if v_invoice.request_id is not null then
        update public.invoice_requests r set status = 'cancelled', closed_at = p_at where r.id = v_invoice.request_id and r.status in ('received', 'issuing', 'failed');
      end if;
      continue;
    end if;
    update public.e_invoices e
    set state = 'issuing', claim_token = gen_random_uuid(), claimed_until = p_at + interval '5 minutes',
        attempts = e.attempts + 1, round_attempts = e.round_attempts + 1, last_attempt_at = p_at, next_attempt_at = null, gave_up_at = null,
        action = v_action, amount = v_amount, mode = v_provider.mode::text, original_id = coalesce(v_original.id, e.original_id)
    where e.id = v_invoice.id
    returning e.* into v_invoice;
    if v_invoice.request_id is not null then
      update public.invoice_requests r set status = 'issuing' where r.id = v_invoice.request_id and r.status in ('received', 'failed');
    end if;
    v_items := v_items || jsonb_build_array(app.einvoice_job_item(v_invoice, v_order, v_original, v_provider, v_query_first));
  end loop;
  for v_request in
    select r.id from public.invoice_requests r
    where r.status = 'issued' and r.emailed_at is null and r.email_attempts < 5
      and (r.email_next_at is null or r.email_next_at <= p_at) and (r.email_claimed_until is null or r.email_claimed_until <= p_at)
    order by r.issued_at, r.id
    limit v_limit
    for update of r skip locked
  loop
    update public.invoice_requests r set email_claimed_until = p_at + interval '5 minutes' where r.id = v_request.id;
    v_emails := v_emails || jsonb_build_array((
      select jsonb_build_object('request_id', r.id, 'to', r.email, 'company_name', r.company_name, 'tax_code', r.tax_code,
        'order_display_no', app.order_display_no(o.order_no), 'store_name', app.store_name(s),
        'invoice', app.einvoice_doc_json(e))
      from public.invoice_requests r
      join public.orders o on o.id = r.order_id
      join public.stores s on s.id = r.store_id
      left join public.e_invoices e on e.id = r.einvoice_id
      where r.id = v_request.id));
  end loop;
  return jsonb_build_object('invoices', v_items, 'emails', v_emails);
end;
$function$;

-- app.zalo_member_profile: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.zalo_member_profile(p_zalo_app_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'status', 'bound',
    'user_id', m.user_id,
    'tenant_id', m.tenant_id,
    'role', m.role,
    'store_ids', to_jsonb(m.store_ids),
    'stores', coalesce(s.names, '[]'::jsonb),
    'brand_store_ids', coalesce(s.ids, '[]'::jsonb)
  )
  from public.zalo_apps a
  join public.brands b on b.id = a.brand_id and b.tenant_id = a.tenant_id
  join public.tenant_members m on m.tenant_id = a.tenant_id and m.user_id = p_user_id
  cross join lateral (
    select
      jsonb_agg(app.store_name(st) order by app.store_name(st), st.id) as names,
      jsonb_agg(st.id order by app.store_name(st), st.id) as ids
    from public.stores st
    where st.tenant_id = m.tenant_id
      and st.id = any (b.store_ids)
      and (m.store_ids is null or st.id = any (m.store_ids))
  ) as s
  where a.id = p_zalo_app_id;
$function$;

-- app.staff_member_lookup: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.staff_member_lookup(p_store_id uuid, p_phone text DEFAULT NULL::text, p_membership_id uuid DEFAULT NULL::uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tenant uuid;
  v_timezone text;
  v_store_name text;
  v_membership public.memberships;
  v_customer public.customers;
  v_balance record;
  v_today date;
  v_locked timestamptz;
begin
  select s.tenant_id, s.timezone, app.store_name(s) into v_tenant, v_timezone, v_store_name from public.stores s where s.id = p_store_id;
  if v_tenant is null or not app.has_store_scope(v_tenant, p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only an owner, manager or staff member of the store looks a member up there' using errcode = '42501';
  end if;
  if num_nonnulls(nullif(btrim(p_phone), ''), p_membership_id) <> 1 then
    raise exception 'a lookup takes either a phone number or a membership' using errcode = '22023';
  end if;
  if p_membership_id is null then
    v_locked := app.code_attempt_gate('staff_member_lookup', v_tenant, p_store_id, (select auth.uid()), p_at);
    if v_locked is not null then
      return jsonb_build_object('found', false, 'locked', true, 'retry_at', v_locked);
    end if;
  end if;
  if p_membership_id is not null then
    select m.* into v_membership
    from public.memberships m
    join public.loyalty_programmes p on p.id = m.programme_id and p.status <> 'draft'
    where m.id = p_membership_id and m.tenant_id = v_tenant;
  elsif app.loyalty_normalize_phone(p_phone) is not null and not app.loyalty_is_staff_phone(v_tenant, p_phone) then
    v_membership := app.loyalty_member_for_phone(v_tenant, p_phone);
  end if;
  if v_membership.id is null then
    if p_membership_id is null then
      perform app.code_attempt_record('staff_member_lookup', v_tenant, p_store_id, (select auth.uid()), p_at);
    end if;
    return jsonb_build_object('found', false);
  end if;
  select c.* into v_customer from public.customers c where c.id = v_membership.customer_id;
  if app.loyalty_is_staff_phone(v_tenant, v_customer.phone) then
    if p_membership_id is null then
      perform app.code_attempt_record('staff_member_lookup', v_tenant, p_store_id, (select auth.uid()), p_at);
    end if;
    return jsonb_build_object('found', false);
  end if;
  select b.* into v_balance from app.loyalty_balance(v_membership.id, p_at) b;
  v_today := app.store_business_date(p_store_id, p_at);
  return jsonb_build_object(
    'found', true,
    'store_name', v_store_name,
    'business_date', to_char(v_today, 'YYYY-MM-DD'),
    'card', jsonb_build_object(
      'membership_id', v_membership.id,
      'phone_masked', app.loyalty_masked_phone(v_customer.phone),
      'display_name', nullif(btrim(v_customer.name), ''),
      'member_since', to_char((v_membership.joined_at at time zone v_timezone)::date, 'YYYY-MM-DD'),
      'status', v_membership.status,
      'tier_name', null,
      'stamps', v_balance.stamps,
      'stamps_per_card', v_balance.stamps_per_card,
      'stamps_on_card', v_balance.stamps_on_card,
      'cards_completed', v_balance.cards_completed,
      'stamps_pending', greatest(v_balance.pending_stamps, 0),
      'points', v_balance.points,
      'points_pending', greatest(v_balance.pending_points, 0)
    ),
    'today', coalesce((
      select jsonb_agg(v.visit order by v.at, v.id)
      from (
        select c.recorded_at as at, c.id, jsonb_build_object(
          'at', c.recorded_at,
          'path', 'member_code',
          'state', case c.status when 'matched' then 'confirmed' when 'recorded' then 'pending' when 'queued' then 'queued' else 'rejected' end,
          'stamps', coalesce(l.stamp_delta, 0),
          'points', coalesce(l.point_delta, 0),
          'receipt_no', nullif(btrim(i.receipt_no), '')
        ) as visit
        from public.pending_checkins c
        left join public.loyalty_ledger l on l.id = c.matched_entry_id
        left join public.invoices i on i.id = c.matched_invoice_id
        where c.membership_id = v_membership.id
          and c.store_id = p_store_id
          and c.recorded_at is not null
          and c.recorded_at <= p_at
          and app.store_business_date(p_store_id, c.recorded_at) = v_today
        union all
        select l.occurred_at, l.id, jsonb_build_object(
          'at', l.occurred_at,
          'path', case l.matched_path when 'A' then 'phone' when 'C' then 'receipt_claim' when 'D' then 'voucher' when 'E' then 'bill' end,
          'state', case
            when exists (select 1 from public.loyalty_ledger x where x.entry_kind = 'clawback' and x.source_entry_id = l.id) then 'rejected'
            when l.pending and not exists (select 1 from public.loyalty_ledger x where x.entry_kind = 'confirm' and x.source_entry_id = l.id) then 'pending'
            else 'confirmed'
          end,
          'stamps', l.stamp_delta,
          'points', l.point_delta,
          'receipt_no', nullif(btrim(i.receipt_no), '')
        )
        from public.loyalty_ledger l
        left join public.invoices i on i.id = l.invoice_id
        where l.membership_id = v_membership.id
          and l.store_id = p_store_id
          and l.entry_kind = 'earn'
          and l.matched_path <> 'B'
          and l.business_date = v_today
          and l.occurred_at <= p_at
        union all
        select r.created_at, r.id, jsonb_build_object(
          'at', r.created_at,
          'path', 'receipt_claim',
          'state', case r.status when 'queued' then 'queued' else 'pending' end,
          'stamps', 0,
          'points', 0,
          'receipt_no', r.receipt_no
        )
        from public.receipt_claims r
        where r.membership_id = v_membership.id
          and r.store_id = p_store_id
          and r.status in ('pending', 'queued')
          and r.created_at <= p_at
          and app.store_business_date(p_store_id, r.created_at) = v_today
        union all
        select l.occurred_at, l.id, jsonb_build_object(
          'at', l.occurred_at,
          'path', 'manual',
          'state', 'confirmed',
          'stamps', l.stamp_delta,
          'points', l.point_delta,
          'receipt_no', null
        )
        from public.loyalty_ledger l
        where l.membership_id = v_membership.id
          and l.store_id = p_store_id
          and l.entry_kind = 'adjust'
          and l.approved_by is not null
          and l.occurred_at <= p_at
          and app.store_business_date(p_store_id, l.occurred_at) = v_today
      ) v
    ), '[]'::jsonb),
    'adjust_limit_stamps', (select t.loyalty_adjust_max_stamps from public.tenants t where t.id = v_tenant),
    'adjust_limit_points', (select t.loyalty_adjust_max_points from public.tenants t where t.id = v_tenant)
  );
end;
$function$;

-- app.staff_my_loyalty_requests: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.staff_my_loyalty_requests()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(x.item order by x.requested_at desc, x.id), '[]'::jsonb)
  from (
    select r.requested_at, r.id, jsonb_build_object(
      'id', r.id,
      'kind', r.kind,
      'created_at', r.requested_at,
      'phone_masked', app.loyalty_masked_phone(c.phone),
      'reason', r.reason,
      'stamps', r.stamp_delta,
      'points', r.point_delta,
      'state', r.status,
      'decided_at', r.decided_at,
      'decision_reason', r.decision_reason,
      'store_name', app.store_name(s)
    ) as item
    from app.loyalty_requests r
    join public.memberships m on m.id = r.membership_id
    join public.customers c on c.id = m.customer_id
    join public.stores s on s.id = r.store_id
    where r.requested_by = (select auth.uid())
      and app.has_store_scope(r.tenant_id, r.store_id, array['owner', 'manager', 'staff']::public.tenant_role[])
    order by r.requested_at desc, r.id
    limit 200
  ) x;
$function$;

-- app.staff_verify_redemption: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.staff_verify_redemption(p_store_id uuid, p_code text, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := (select auth.uid());
  v_raw text := btrim(p_code);
  v_code text;
  v_store public.stores;
  v_redemption public.redemptions;
  v_coupon public.coupons;
  v_membership public.memberships;
  v_customer public.customers;
  v_window integer;
  v_reason text;
  v_refusal text;
  v_first boolean := false;
  v_item_name text;
  v_locked timestamptz;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  if v_store.id is null
    or v_uid is null
    or not app.has_store_scope(v_store.tenant_id, v_store.id, array['owner', 'manager', 'staff']::public.tenant_role[])
  then
    raise exception 'only an owner, manager or staff member of the store verifies a code there' using errcode = '42501';
  end if;
  v_code := coalesce(substring(v_raw from '^fnb-redeem:[0-9]+:(.+)$'), v_raw);
  if v_code is null or char_length(v_code) not between 1 and 64 or v_code ~ '[[:space:][:cntrl:]]' then
    raise exception 'a reward code holds 1 to 64 characters without spaces, or is its QR payload fnb-redeem:1:<code>' using errcode = '22023';
  end if;

  v_locked := app.code_attempt_gate('staff_verify_redemption', v_store.tenant_id, v_store.id, v_uid, p_at);
  if v_locked is not null then
    return jsonb_build_object(
      'state', 'refused',
      'refusal', 'locked',
      'reason', 'locked',
      'text_key', 'redeem.refusal.locked',
      'retry_at', v_locked,
      'used_at', null,
      'used_store_name', null,
      'expired_at', null
    );
  end if;

  select r.* into v_redemption
  from public.redemptions r
  where r.tenant_id = v_store.tenant_id
    and upper(r.code) = upper(v_code)
  order by (r.store_id = p_store_id) desc, (r.state = 'held') desc, r.held_at desc, r.id
  limit 1
  for update;
  select p.checkin_window_after_minutes into v_window
  from public.memberships m
  join public.loyalty_programmes p on p.id = m.programme_id
  where m.id = v_redemption.membership_id;

  if v_redemption.id is null then
    v_reason := 'unknown_code';
  elsif v_redemption.store_id is distinct from p_store_id then
    v_reason := 'other_store';
  elsif v_redemption.state = 'confirmed' then
    v_reason := 'used';
  elsif v_redemption.state = 'released' then
    v_reason := 'released';
  elsif v_redemption.state = 'cancelled' then
    v_reason := 'cancelled';
  elsif v_redemption.hold_expires_at <= p_at then
    v_reason := 'expired';
  elsif v_redemption.verified_at is not null
    and not (v_redemption.verified_by is not distinct from v_uid and v_redemption.verified_at > p_at - make_interval(mins => v_window))
  then
    v_reason := 'already_verified';
  end if;

  if v_reason is not null then
    if v_reason = 'unknown_code' then
      perform app.code_attempt_record('staff_verify_redemption', v_store.tenant_id, v_store.id, v_uid, p_at);
    end if;
    v_refusal := case v_reason
      when 'unknown_code' then 'unknown'
      when 'other_store' then 'wrong_store'
      when 'already_verified' then 'used'
      when 'cancelled' then 'released'
      else v_reason
    end;
    return jsonb_build_object(
      'state', 'refused',
      'refusal', v_refusal,
      'reason', v_reason,
      'text_key', 'redeem.refusal.' || v_refusal,
      'used_at', case v_reason when 'used' then v_redemption.confirmed_at when 'already_verified' then v_redemption.verified_at end,
      'used_store_name', case when v_reason in ('used', 'already_verified') then app.store_name(v_store) end,
      'expired_at', case when v_reason in ('expired', 'released', 'cancelled') then v_redemption.hold_expires_at end
    );
  end if;

  if v_redemption.verified_at is null then
    update public.redemptions r
    set verified_at = p_at, verified_by = v_uid
    where r.id = v_redemption.id
    returning r.* into v_redemption;
    v_first := true;
  end if;
  select c.* into v_coupon from public.coupons c where c.id = v_redemption.coupon_id;
  select m.* into v_membership from public.memberships m where m.id = v_redemption.membership_id;
  select c.* into v_customer from public.customers c where c.id = v_membership.customer_id;
  if v_redemption.pos_free_item_external_id is not null then
    select min(i.name) into v_item_name from public.items i
    where i.tenant_id = v_redemption.tenant_id and i.external_id = v_redemption.pos_free_item_external_id;
  end if;
  return jsonb_build_object(
    'state', 'verified',
    'refusal', null,
    'text_key', 'redeem.valid',
    'first_verification', v_first,
    'redemption_id', v_redemption.id,
    'reward_name', v_coupon.name,
    'reward_kind', v_coupon.reward_kind,
    'reward_percent', v_coupon.reward_percent,
    'rail', v_redemption.rail,
    'pos_discount_name', case when v_redemption.rail = 'pos_payment_discount'
      then coalesce(v_redemption.pos_discount_name, v_item_name, v_redemption.pos_free_item_external_id) end,
    'pos_free_item_external_id', v_redemption.pos_free_item_external_id,
    'voucher_code', case when v_redemption.rail is distinct from 'pos_payment_discount' then v_redemption.code end,
    'min_bill_amount', nullif(v_coupon.min_bill_amount, 0),
    'hold_until', v_redemption.hold_expires_at,
    'confirm_by', case when v_redemption.rail = 'pos_payment_discount'
      then least(v_redemption.verified_at + make_interval(mins => v_window), v_redemption.hold_expires_at) end,
    'verified_at', v_redemption.verified_at,
    'phone_masked', '•••• ••• ' || right(coalesce(v_customer.phone, ''), 3)
  );
end;
$function$;

-- app.claim_next_message: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.claim_next_message(p_worker text, p_secret_names text[], p_lease interval DEFAULT '00:02:00'::interval, p_at timestamp with time zone DEFAULT now(), p_tenant_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(message_id uuid, claimed_at timestamp with time zone, tenant_id uuid, kind text, template_ref text, params jsonb, title text, body text, severity alert_severity, attempts smallint, business_date date, channel_id uuid, channel_kind channel_kind, provider text, secret_name text, address text, config jsonb, channel_label text, reader_timezone text, tenant_name text, currency_code text, store_name text, account_name text, rule_key text)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  max_passes constant integer := 10;
  candidate record;
  verdict record;
  pass integer := 0;
  progressed boolean := true;
begin
  while progressed and pass < max_passes loop
    pass := pass + 1;
    progressed := false;
    for candidate in
      select o.id, o.channel_id
      from public.outbound_messages o
      join public.notification_channels c on c.id = o.channel_id
      where o.status in ('queued', 'held')
        and o.kind is not null
        and coalesce(o.not_before, o.created_at) <= p_at
        and c.secret_name = any (p_secret_names)
        and (p_tenant_id is null or o.tenant_id = p_tenant_id)
      order by case when o.severity = 'critical' then 0 else 1 end, coalesce(o.not_before, o.created_at), o.created_at
      limit 20
      for update of o skip locked
    loop
      continue when not pg_try_advisory_xact_lock(hashtextextended('fnb-notify:channel:' || candidate.channel_id::text, 0));
      select * into verdict from app.message_decision(candidate.id, p_at);
      continue when verdict.decision is null;
      if verdict.decision = 'hold' then
        update public.outbound_messages o
        set status = 'held', not_before = verdict.release_at, hold_reason = verdict.reason, decision = verdict.reason
        where o.id = candidate.id;
        progressed := progressed or coalesce(verdict.release_at > p_at, false);
      elsif verdict.decision = 'cancel' then
        update public.outbound_messages o
        set status = 'cancelled', decision = verdict.reason
        where o.id = candidate.id;
        progressed := true;
      else
        update public.outbound_messages o
        set status = 'sending', claimed_at = p_at, lease_until = p_at + p_lease, attempts = o.attempts + 1,
            send_started_at = null, hold_reason = null, decision = 'send', last_error_code = null
        where o.id = candidate.id;
        return query
          select o.id, o.claimed_at, o.tenant_id, o.kind, o.template_ref, o.params, o.title, o.body, o.severity, o.attempts, o.business_date,
                 c.id, c.kind, c.provider, c.secret_name,
                 case when c.kind = 'email' then coalesce(c.address, u.email::text) else c.address end,
                 c.config, c.label, coalesce(c.timezone, t.timezone), t.name, t.currency_code, app.store_name(s), a.display_name, e.rule_key
          from public.outbound_messages o
          join public.notification_channels c on c.id = o.channel_id
          join public.tenants t on t.id = o.tenant_id
          left join auth.users u on u.id = c.user_id
          left join public.stores s on s.id = o.store_id
          left join public.alert_events e on e.id = o.alert_event_id
          left join public.pos_accounts a on a.id = e.pos_account_id
          where o.id = candidate.id;
        return;
      end if;
    end loop;
  end loop;
end;
$function$;

-- app.manager_offer_json: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.manager_offer_json(p_coupon coupons, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'id', p_coupon.id,
    'name', p_coupon.name,
    'description', p_coupon.description,
    'kind', p_coupon.reward_kind,
    'percent', p_coupon.reward_percent,
    'amount', p_coupon.reward_amount::bigint,
    'max_amount', p_coupon.reward_max_amount::bigint,
    'min_bill', p_coupon.min_bill_amount::bigint,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name) order by u.n)
      from unnest(p_coupon.reward_menu_item_ids) with ordinality as u (id, n)
      join public.menu_items i on i.id = u.id
    ), '[]'::jsonb),
    'excluded', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name) order by u.n)
      from unnest(p_coupon.excluded_menu_item_ids) with ordinality as u (id, n)
      join public.menu_items i on i.id = u.id
    ), '[]'::jsonb),
    'window', case when p_coupon.window_days is not null then jsonb_build_object(
      'days', (select jsonb_agg(d order by d) from unnest(p_coupon.window_days) as u (d)),
      'from', to_char(p_coupon.window_from, 'HH24:MI'),
      'to', to_char(p_coupon.window_to, 'HH24:MI')) end,
    'valid_from', to_char(p_coupon.valid_from, 'YYYY-MM-DD'),
    'valid_until', to_char(p_coupon.valid_until, 'YYYY-MM-DD'),
    'valid_days', p_coupon.valid_days,
    'per_customer', p_coupon.per_member_limit,
    'stores', case when p_coupon.store_ids is not null then coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', app.store_name(s)) order by u.n)
      from unnest(p_coupon.store_ids) with ordinality as u (id, n)
      join public.stores s on s.id = u.id
    ), '[]'::jsonb) end,
    'status', p_coupon.status,
    'state', app.manager_offer_state(p_coupon, d.today),
    'started', p_coupon.valid_from is null or p_coupon.valid_from <= d.today,
    'created_at', p_coupon.created_at,
    'created_by_name', app.offer_person_name(p_coupon.tenant_id, p_coupon.created_by),
    'approved_at', p_coupon.approved_at,
    'approved_by_name', app.offer_person_name(p_coupon.tenant_id, p_coupon.approved_by),
    'usage', (
      select jsonb_build_object(
        'issued', count(*) filter (where v.status <> 'void'),
        'available', count(*) filter (where v.status = 'available' and v.expires_at > p_at),
        'held', count(*) filter (where v.status = 'held'),
        'used', count(*) filter (where v.status = 'used'),
        'used_week', count(*) filter (where v.status = 'used' and v.used_at >= d.week_start),
        'holders', count(distinct v.customer_login_id) filter (where (v.status = 'available' and v.expires_at > p_at) or v.status = 'held'))
      from public.offer_vouchers v
      where v.coupon_id = p_coupon.id
    ),
    'codes', coalesce((
      select jsonb_agg(app.manager_promo_code_json(p, p_at) order by p.created_at desc, p.id)
      from (
        select p.* from public.promo_codes p where p.coupon_id = p_coupon.id order by p.created_at desc, p.id limit 50
      ) p
    ), '[]'::jsonb),
    'codes_total', (select count(*) from public.promo_codes p where p.coupon_id = p_coupon.id)
  )
  from (
    select (p_at at time zone t.timezone)::date as today,
      (date_trunc('week', p_at at time zone t.timezone)) at time zone t.timezone as week_start
    from public.tenants t
    where t.id = p_coupon.tenant_id
  ) d;
$function$;

-- app.manager_offers: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.manager_offers(p_store_id uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_store public.stores;
  v_brand public.brands;
  v_tenant public.tenants;
  v_today date;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  if v_store.id is null or (select auth.uid()) is null
     or not app.has_store_scope(v_store.tenant_id, null, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only owners and managers with every store manage the brand''s offers' using errcode = '42501';
  end if;
  v_brand := app.store_offer_brand(v_store.id);
  if v_brand.id is null then
    raise exception 'the store belongs to no brand' using errcode = '22023';
  end if;
  select t.* into v_tenant from public.tenants t where t.id = v_store.tenant_id;
  v_today := (p_at at time zone v_tenant.timezone)::date;
  return jsonb_build_object(
    'now', p_at,
    'today', to_char(v_today, 'YYYY-MM-DD'),
    'brand', jsonb_build_object('id', v_brand.id, 'name', v_brand.display_name),
    'may_approve', app.has_store_scope(v_store.tenant_id, null, array['owner']::public.tenant_role[]),
    'cap_percent', round(coalesce(app.promotion_discount_cap(v_tenant.country_code, v_today, null), 1) * 100)::integer,
    'weekly_cap', coalesce((app.effective_channel_policy(v_store.tenant_id, 'zalo_zbs', 'advertising')).max_per_week, 2),
    'counts', (
      select jsonb_build_object(
        'running', count(*) filter (where app.manager_offer_state(c, v_today) = 'running'),
        'draft', count(*) filter (where app.manager_offer_state(c, v_today) = 'draft'),
        'off', count(*) filter (where app.manager_offer_state(c, v_today) = 'off'),
        'expired', count(*) filter (where app.manager_offer_state(c, v_today) = 'expired'))
      from public.coupons c
      where c.brand_id = v_brand.id
    ),
    'stores', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', app.store_name(s)) order by u.n)
      from unnest(v_brand.store_ids) with ordinality as u (id, n)
      join public.stores s on s.id = u.id
    ), '[]'::jsonb),
    'menu', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'category', k.name) order by k.sort_order, k.id, i.sort_order, i.id)
      from public.menu_items i
      join public.menu_categories k on k.id = i.category_id
      where i.brand_id = v_brand.id and not i.restricted
    ), '[]'::jsonb),
    'offers', coalesce((
      select jsonb_agg(app.manager_offer_json(x.offer, p_at) order by x.rank, x.created_at desc, x.id)
      from (
        select c as offer, c.created_at, c.id,
          case app.manager_offer_state(c, v_today) when 'running' then 0 when 'draft' then 1 when 'off' then 2 else 3 end as rank
        from public.coupons c
        where c.brand_id = v_brand.id
        order by rank, c.created_at desc, c.id
        limit 200
      ) x
    ), '[]'::jsonb)
  );
end;
$function$;

-- app.customer_home: as before, with the store's name through app.store_name
CREATE OR REPLACE FUNCTION app.customer_home()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_login app.customer_logins := app.customer_session();
  v_app public.zalo_apps;
  v_timezone text;
  v_programme uuid;
begin
  select a.* into v_app from public.zalo_apps a where a.id = v_login.zalo_app_id;
  select t.timezone into v_timezone from public.tenants t where t.id = v_login.tenant_id;
  select p.id into v_programme
  from public.loyalty_programmes p
  where p.tenant_id = v_login.tenant_id
    and p.status <> 'draft'
  order by (p.id is not distinct from app.loyalty_active_programme(v_login.tenant_id, (now() at time zone v_timezone)::date)) desc,
    (p.status = 'active') desc, p.starts_on desc, p.id
  limit 1;
  return jsonb_build_object(
    'programme', app.customer_programme(v_programme),
    'oa_id', (select o.external_id from public.oas o where o.brand_id = v_app.brand_id),
    'brand_name', (select b.display_name from public.brands b where b.id = v_app.brand_id),
    'legal', jsonb_build_object(
      'entity_name', (select t.name from public.tenants t where t.id = v_login.tenant_id),
      'policy_version', (
        select d.version
        from public.legal_documents d
        where d.tenant_id = v_login.tenant_id and d.kind = 'privacy_notice' and d.status = 'published'
        order by d.language <> 'vi', d.language
        limit 1
      ),
      'documents', coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'kind', d.kind,
              'language', d.language,
              'version', d.version,
              'title', d.title,
              'body_markdown', d.body_markdown,
              'published_at', d.published_at
            )
            order by d.kind, d.language <> 'vi', d.language
          )
          from public.legal_documents d
          where d.tenant_id = v_login.tenant_id
            and d.status = 'published'
            and d.kind in ('privacy_notice', 'mini_app_terms')
        ),
        '[]'::jsonb
      )
    ),
    'stores', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'code', s.code, 'name', s.name, 'address', nullif(btrim(s.address), ''), 'opening_hours', s.opening_hours,
            'receipt_numbers_reset', app.receipt_numbers_reset(st.tran_no_reset_period, st.receipt_numbers_reset),
            'confirmation', app.loyalty_store_mode(st.id),
            'counter_claims', coalesce((select ls.confirmation = 'staff' and ls.self_claim from public.loyalty_store_settings ls where ls.store_id = st.id), false)
          )
          || case when i.contact_phone is not null then jsonb_build_object('contact_phone', i.contact_phone) else '{}'::jsonb end
          || case when i.wifi_name is not null then jsonb_build_object('wifi', jsonb_build_object('name', i.wifi_name, 'password', i.wifi_password)) else '{}'::jsonb end
          || case when coalesce(i.seller_name, i.seller_registration_no, i.seller_address) is not null
               then jsonb_build_object('seller', jsonb_build_object('name', i.seller_name, 'registration_no', i.seller_registration_no, 'address', i.seller_address))
               else '{}'::jsonb end
          || case when o.store_id is not null and 'booking' = any (o.request_kinds)
               then jsonb_build_object('booking', jsonb_build_object('answer_minutes', o.request_answer_minutes))
               else '{}'::jsonb end
          order by s.name, s.code
        )
        from app.customer_app_stores(v_login.zalo_app_id) s
        join public.stores st on st.id = s.store_id
        left join public.store_customer_info i on i.store_id = st.id
        left join public.store_ordering_settings o on o.store_id = st.id
      ),
      '[]'::jsonb
    ),
    'menu', '[]'::jsonb,
    'language', v_login.language
  );
end;
$function$;

comment on function app.customer_home() is 'the customer app''s start (C08): the programme, the OA, the brand''s display name (brand_name, ADR-081), the legal documents, the brand''s stores with their customer information under their shown names, and the signed-in customer''s language (follow_zalo, vi or en; ADR-080)';

-- 8. Grants -----------------------------------------------------------------------------------------------------------

revoke all on function app.display_name_valid(text) from public, anon;
grant execute on function app.display_name_valid(text) to authenticated, service_role;
revoke all on function app.store_name(public.stores) from public, anon;
grant execute on function app.store_name(public.stores) to authenticated, service_role;
revoke all on function public.shown_name(public.stores) from public, anon;
grant execute on function public.shown_name(public.stores) to authenticated, service_role;
revoke all on function app.store_names_json(public.stores) from public, anon, authenticated, service_role;
revoke all on function app.display_name_changes_append_only() from public, anon, authenticated, service_role;
revoke all on function app.display_name_log() from public, anon, authenticated, service_role;
revoke all on function app.owner_set_store_name(uuid, text) from public, anon, authenticated, service_role;
revoke all on function app.owner_set_brand_name(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.owner_set_store_name(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.owner_set_brand_name(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.owner_set_store_name(uuid, text) to authenticated;
grant execute on function public.owner_set_brand_name(uuid, text) to authenticated;
