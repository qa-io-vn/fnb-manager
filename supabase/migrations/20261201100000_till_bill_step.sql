-- The iPOS bill step (ADR-079, Design 1 of the owner's decisions of 2026-11-30): iPOS stays the till of a store, and the
-- customer Mini App's orders are made at the counter. Staff ring each app order up on iPOS, close the bill there at once
-- (a payment method such as "Thu khi giao", so the nightly sync receives it) and type the bill's number into the counter
-- app, with an optional photo of the bill. Then the order may leave.
--
-- This migration builds the step itself:
-- 1. store_ordering_settings.till_bill (off | required) and till_source (the iPOS order source of app orders), switched
--    by an owner with every store through set_store_till_bill; a store whose till is iPOS takes app orders while the step
--    is required (app.ordering_live): every check of till_mode = 'native' was audited and each decision is in ADR-079.
-- 2. orders.till_bill: an app order placed while its store's step is required (a trigger at insert), paid at the counter
--    or the door only (customer_place_order: payment_not_allowed otherwise, takeaway included).
-- 3. order_till_bills: one row per order, the bill number as printed (digits, leading zeros kept) and its key without
--    leading zeros (app.bill_key, as receipt claims match), unique per store and business date; the bill total against
--    the order total (a difference above 1.000đ needs a reason and a short note); the photo's path and hash in the
--    brand's private bucket; who saved and edited it; the manager's "Nhập sau" with a reason; the match against the
--    synced invoice. order_till_bill_events is the append-only audit of every save, edit, release, fix, check and match.
-- 4. counter_save_till_bill (idempotent with the bill's version; staff of the store until the end of the business day,
--    then managers only), counter_till_bill_photo_path, the manager's counter_till_bill_later ("Nhập sau"), and the
--    gate: counter_delivery_act refuses out_for_delivery and counter_order_act refuses complete with till_bill_required
--    until a bill is saved or released; "Xong" is never blocked. The board and the order read the bill for the chip.
-- 5. Stamps: one card. When an order of the step completes with a saved bill, its membership earns once on the phone
--    programme through a bill capture of source online_order (path E): equal totals (within 1.000đ) confirm at once, a
--    bigger difference waits for a manager. The native Zalo-account card never earns on such an order, and the order
--    writes no native invoice (its sale is the iPOS invoice the sync brings).

-- 1. The per-store switch -------------------------------------------------------------------------------------------

alter table public.store_ordering_settings
  add column till_bill text not null default 'off' check (till_bill in ('off', 'required')),
  add column till_source text check (till_source is null or app.native_text_valid(till_source, 60)),
  add constraint store_ordering_settings_till_bill_ipos check (till_bill = 'off' or till_mode = 'ipos');

comment on column public.store_ordering_settings.till_bill is 'the iPOS bill step (ADR-079): off, or required for a store whose till is iPOS: app orders are taken there, rung up on iPOS and leave only with a saved bill number (or a manager''s "Nhập sau"); written only through set_store_till_bill by an owner with every store; switching the store to native turns it off';
comment on column public.store_ordering_settings.till_source is 'the order source staff choose on iPOS for app orders (for example "Mini App"), matched against invoices.source_name or source_external_id when a manager looks for the right bill; null matches any source';

create function app.ordering_live(p_settings public.store_ordering_settings)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_settings.till_mode = 'native' or (p_settings.till_mode = 'ipos' and p_settings.till_bill = 'required'), false);
$$;

comment on function app.ordering_live(public.store_ordering_settings) is 'whether a store''s settings let this platform run orders there: the platform is the till (native), or iPOS is the till with the bill step required (ADR-079); the ordering switch, the order types and the hours decide the rest';

create function app.store_till_bill_required(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.store_ordering_settings s
    where s.store_id = p_store_id and s.till_mode = 'ipos' and s.till_bill = 'required'
  );
$$;

comment on function app.store_till_bill_required(uuid) is 'whether a store''s app orders go through the iPOS bill step now (till iPOS, till_bill required); internal';

create function app.store_runs_orders(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.store_ordering_settings s where s.store_id = p_store_id and app.ordering_live(s));
$$;

comment on function app.store_runs_orders(uuid) is 'app.ordering_live for a store id: native, or iPOS with the bill step required; internal';

create function app.set_store_till_bill(p_store_id uuid, p_mode text, p_source text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
  v_settings public.store_ordering_settings;
  v_source text := nullif(btrim(p_source), '');
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  if v_store.id is null or (select auth.uid()) is null or not app.has_store_scope(v_store.tenant_id, null, array['owner']::public.tenant_role[]) then
    raise exception 'only an owner with every store switches a store''s iPOS bill step' using errcode = '42501';
  end if;
  if p_mode is null or p_mode not in ('off', 'required') then
    raise exception 'the bill step is off or required' using errcode = '22023';
  end if;
  if v_source is not null and not app.native_text_valid(v_source, 60) then
    raise exception 'the iPOS order source is 1 to 60 characters on one line' using errcode = '22023';
  end if;
  select s.* into v_settings from public.store_ordering_settings s where s.store_id = v_store.id for update;
  if p_mode = 'required' and coalesce(v_settings.till_mode, 'ipos') <> 'ipos' then
    raise exception 'the bill step is for a store whose till is iPOS' using errcode = '22023';
  end if;
  insert into public.store_ordering_settings as o (store_id, tenant_id, till_bill, till_source, created_by, updated_by)
  values (v_store.id, v_store.tenant_id, p_mode, v_source, (select auth.uid()), (select auth.uid()))
  on conflict (store_id) do update set till_bill = excluded.till_bill, till_source = excluded.till_source
  returning o.* into v_settings;
  return jsonb_build_object('store_id', v_store.id, 'till_mode', v_settings.till_mode, 'till_bill', v_settings.till_bill,
    'till_source', v_settings.till_source, 'ordering_enabled', v_settings.ordering_enabled);
end;
$$;

comment on function app.set_store_till_bill(uuid, text, text) is 'switches the iPOS bill step of a store whose till is iPOS (ADR-079): required takes app orders there through the bill step, off stops them; p_source names the iPOS order source of app orders (null for any); creates the settings row when there is none; orders already placed keep the step they were placed under (orders.till_bill); an owner with every store (42501), 22023 for another mode, a source over 60 characters or a native store';

-- set_store_till_mode: switching a store to native turns its bill step off

CREATE OR REPLACE FUNCTION app.set_store_till_mode(p_store_id uuid, p_mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_store public.stores;
  v_settings public.store_ordering_settings;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  if v_store.id is null or not app.has_store_scope(v_store.tenant_id, null, array['owner']::public.tenant_role[]) then
    raise exception 'only an owner with every store changes a store''s till mode' using errcode = '42501';
  end if;
  if p_mode is null or p_mode not in ('ipos', 'native') then
    raise exception 'a till mode is ipos or native' using errcode = '22023';
  end if;
  if p_mode = 'ipos' and exists (select 1 from public.orders o where o.store_id = v_store.id and o.status = any (app.order_open_statuses())) then
    raise exception 'the store still has open orders; finish or cancel them first' using errcode = '22023';
  end if;
  insert into public.store_ordering_settings as o (store_id, tenant_id, till_mode, created_by, updated_by)
  values (v_store.id, v_store.tenant_id, p_mode, (select auth.uid()), (select auth.uid()))
  on conflict (store_id) do update set till_mode = excluded.till_mode, till_bill = case when excluded.till_mode = 'native' then 'off' else o.till_bill end
  returning o.* into v_settings;
  return jsonb_build_object('store_id', v_store.id, 'till_mode', v_settings.till_mode, 'ordering_enabled', v_settings.ordering_enabled);
end;
$function$

;

-- The audit of till_mode = 'native' (ADR-079): the ordering state, the customer menu and its version, and delivery
-- follow app.ordering_live (native, or iPOS with the bill step); a store of the step offers payment at the counter only.

-- ordering_state

CREATE OR REPLACE FUNCTION app.ordering_state(p_store_id uuid, p_order_type text, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_store public.stores;
  v_settings public.store_ordering_settings;
  v_closure public.ordering_closures;
  v_opens timestamptz;
  v_closes timestamptz;
  v_last timestamptz;
  v_reason text;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  select o.* into v_settings from public.store_ordering_settings o where o.store_id = p_store_id;
  if v_store.id is not null and coalesce(app.opening_hours_known(v_store.opening_hours), false) then
    select sp.opens_at, sp.closes_at into v_opens, v_closes from app.ordering_span_at(p_store_id, p_at) sp;
    v_last := v_closes - make_interval(mins => coalesce(v_settings.last_order_minutes, 0));
  end if;
  if v_store.id is not null then
    select c.* into v_closure
    from public.ordering_closures c
    where c.store_id = p_store_id
      and app.store_business_date(p_store_id, p_at) between c.starts_on and c.ends_on
    order by c.ends_on desc, c.id
    limit 1;
  end if;

  if v_store.id is null or v_settings.store_id is null or not app.ordering_live(v_settings) or not v_settings.ordering_enabled
     or (p_order_type is not null and not (p_order_type = any (v_settings.order_types)))
  then
    v_reason := 'ordering_off';
  elsif not coalesce(app.opening_hours_known(v_store.opening_hours), false) then
    v_reason := 'hours_unknown';
  elsif v_closure.id is not null then
    v_reason := 'closed_today';
  elsif v_settings.paused_until > p_at then
    v_reason := 'paused';
  elsif v_opens is null then
    v_reason := 'closed_now';
  elsif p_at >= v_last then
    v_reason := 'last_orders_passed';
  elsif v_settings.staff_presence_required and not app.ordering_staff_present(p_store_id, p_at) then
    v_reason := 'no_staff_online';
  elsif app.ordering_waiting_orders(p_store_id, p_at) >= v_settings.max_waiting_orders then
    v_reason := 'busy';
  end if;
  return jsonb_build_object(
    'accepting', v_reason is null,
    'reason', v_reason,
    'till_mode', coalesce(v_settings.till_mode, 'ipos'),
    'till_bill', case when v_settings.till_mode = 'ipos' then coalesce(v_settings.till_bill, 'off') else 'off' end,
    'order_types', coalesce(to_jsonb(case when v_settings.ordering_enabled and app.ordering_live(v_settings) then v_settings.order_types end), '[]'::jsonb),
    -- a store of the bill step is paid at the counter or the door only: its money belongs to iPOS
    'payment_methods', coalesce(to_jsonb(case when v_settings.ordering_enabled and app.ordering_live(v_settings) then
      case when v_settings.till_mode = 'ipos' then array(select m from unnest(v_settings.payment_methods) m where m = 'counter') else v_settings.payment_methods end
    end), '[]'::jsonb),
    'opens_at', case when v_reason in ('closed_now', 'last_orders_passed', 'closed_today') then app.ordering_next_opening(p_store_id, greatest(p_at, coalesce(v_closes, p_at))) end,
    'closes_at', v_closes,
    'last_order_at', v_last,
    'paused_until', case when v_settings.paused_until > p_at then v_settings.paused_until end,
    'closure_reason', v_closure.reason,
    'closure_ends_on', v_closure.ends_on
  );
end;
$function$

;

-- customer_menu

CREATE OR REPLACE FUNCTION app.customer_menu(p_store_code text, p_order_type text DEFAULT NULL::text, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ctx record;
  v_store record;
  v_items uuid[];
  v_native boolean;
begin
  if p_order_type is not null and p_order_type not in ('table', 'takeaway', 'delivery') then
    raise exception 'an order type is table, takeaway or delivery' using errcode = '22023';
  end if;
  select c.* into v_ctx from app.customer_menu_store(p_store_code) c;
  select s.code, s.name, s.address, s.opening_hours into v_store
  from app.customer_app_stores((v_ctx.login).zalo_app_id) s where s.store_id = v_ctx.store_id;
  v_native := app.store_runs_orders(v_ctx.store_id);
  select coalesce(array_agg(distinct r.item_id), '{}'::uuid[]) into v_items
  from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
  where v_native and r.available and (p_order_type is null or p_order_type = any (r.order_types)) and cardinality(r.order_types) > 0;
  return jsonb_build_object(
    'store', jsonb_build_object('code', v_store.code, 'name', v_store.name, 'address', nullif(btrim(v_store.address), ''), 'opening_hours', v_store.opening_hours),
    'order_type', p_order_type,
    'ordering', app.ordering_state(v_ctx.store_id, p_order_type, p_at),
    'delivery', app.customer_delivery_json(v_ctx.store_id, p_at),
    'menu_version', app.menu_version(v_ctx.brand_id),
    'currency', 'VND',
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.category_id, 'name', c.category_name, 'items', c.items) order by c.category_sort, c.category_name, c.category_id)
      from (
        select it.category_id, it.category_name, it.category_sort,
          jsonb_agg(
            jsonb_build_object(
              'id', it.item_id, 'name', it.item_name, 'description', it.description, 'photo_path', it.photo_path,
              'labels', to_jsonb(it.labels), 'order_types', to_jsonb(it.order_types), 'counts_for_stamps', it.counts_for_stamps,
              'sizes', it.sizes,
              'option_group_ids', coalesce((
                select jsonb_agg(l.group_id order by l.sort_order, l.group_id) from public.menu_item_option_groups l where l.item_id = it.item_id
              ), '[]'::jsonb)
            )
            order by it.item_sort, it.item_name, it.item_id
          ) as items
        from (
          select r.item_id, r.category_id, r.category_name, r.category_sort, r.item_name, r.description, r.photo_path, r.labels, r.item_sort,
            r.order_types, r.counts_for_stamps,
            jsonb_agg(jsonb_build_object('id', r.size_id, 'label', r.size_label, 'price', r.price::bigint, 'is_default', r.is_default)
              order by r.size_sort, r.price, r.size_id) as sizes
          from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
          where r.item_id = any (v_items) and r.available
          group by r.item_id, r.category_id, r.category_name, r.category_sort, r.item_name, r.description, r.photo_path, r.labels, r.item_sort,
            r.order_types, r.counts_for_stamps
        ) it
        group by it.category_id, it.category_name, it.category_sort
      ) c
    ), '[]'::jsonb),
    'option_groups', app.menu_option_groups_json(v_ctx.brand_id, v_items),
    'unavailable_items', coalesce((
      select jsonb_agg(distinct r.item_id) from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
      where v_native and r.shown and not (r.item_id = any (v_items))
    ), '[]'::jsonb)
  );
end;
$function$

;

-- customer_menu_version

CREATE OR REPLACE FUNCTION app.customer_menu_version(p_store_code text, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ctx record;
begin
  select c.* into v_ctx from app.customer_menu_store(p_store_code) c;
  return jsonb_build_object(
    'menu_version', app.menu_version(v_ctx.brand_id),
    'ordering', app.ordering_state(v_ctx.store_id, null, p_at),
    'unavailable_items', coalesce((
      select jsonb_agg(distinct r.item_id) from app.menu_rows(v_ctx.store_id, v_ctx.brand_id, p_at) r
      where r.shown and not r.available
        and app.store_runs_orders(v_ctx.store_id)
    ), '[]'::jsonb)
  );
end;
$function$

;

-- delivery_offered

CREATE OR REPLACE FUNCTION app.delivery_offered(p_store_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.store_ordering_settings s
    where s.store_id = p_store_id and app.ordering_live(s) and s.ordering_enabled and 'delivery' = any (s.order_types)
      and 'counter' = any (s.payment_methods)
  ) and exists (select 1 from public.delivery_zones z where z.store_id = p_store_id and z.active);
$function$

;


-- 2. The order's step ------------------------------------------------------------------------------------------------

alter table public.orders add column till_bill boolean not null default false;

comment on column public.orders.till_bill is 'the order was placed through the app while its store''s iPOS bill step was required (ADR-079): it is rung up on iPOS, leaves only with a saved bill (or a manager''s "Nhập sau"), its money is settled at the till, and it writes no native invoice, no e-invoice and no native stamps; set once at placement';

create function app.orders_till_bill_flag()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.till_bill := coalesce(new.till_bill, false) or (new.source = 'app' and app.store_till_bill_required(new.store_id));
  return new;
end;
$$;

comment on function app.orders_till_bill_flag() is 'trigger before insert on orders: an app order of a store whose iPOS bill step is required carries the step (orders.till_bill) for the rest of its life';

create trigger orders_till_bill_flag before insert on public.orders
  for each row execute function app.orders_till_bill_flag();

-- the money of such an order is taken for iPOS ("Đã thu" at the counter or the door): recorded on the order as settled
-- at the till, in cash, by card or by a transfer to the shop's account, never in the app's drawer (migration till_money)
alter table public.order_payments
  add column settled_in text not null default 'app' check (settled_in in ('app', 'till'));
alter table public.order_payments drop constraint order_payments_method_check;
alter table public.order_payments add constraint order_payments_method_check
  check (method in ('cash', 'card', 'zalo_checkout', 'vietqr', 'transfer'));
alter table public.order_payments drop constraint order_payments_check;
alter table public.order_payments add constraint order_payments_check check ((method in ('cash', 'card', 'transfer')) = (provider is null));
alter table public.order_payments add constraint order_payments_till_method_check check (
  (settled_in = 'app' and method <> 'transfer') or (settled_in = 'till' and method in ('cash', 'card', 'transfer'))
);

comment on column public.order_payments.settled_in is 'app: money the app holds (the shift''s drawer, the card terminal, a provider); till (ADR-079): money taken for the iPOS bill of an order of the bill step, recorded on the order only, never in a drawer, the sales facts or the day''s app revenue; transfer (a transfer to the shop''s account at the till or the door) is a till method only';

-- 3. The bill of an order --------------------------------------------------------------------------------------------

create function app.till_bill_tolerance()
returns numeric
language sql
immutable
set search_path = ''
as $$
  select 1000::numeric;
$$;

comment on function app.till_bill_tolerance() is 'the owner''s tolerance between a till bill and its order (ADR-079): a difference of at most 1.000đ passes without a reason, and agreeing totals confirm the stamps at once';

create function app.till_bill_no_valid(p_bill_no text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_bill_no ~ '^[0-9]{1,20}$' and p_bill_no !~ '^0+$', false);
$$;

comment on function app.till_bill_no_valid(text) is 'a bill number as iPOS prints it: 1 to 20 digits, leading zeros kept, not zeros only';

create function app.till_bill_text_ok(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(app.native_text_valid(p_text, p_max) and p_text !~ '([0-9][^0-9]?){9,}', false);
$$;

comment on function app.till_bill_text_ok(text, integer) is 'a note or reason of the bill step: 1 to p_max characters on one line, trimmed, never a phone number (nine digits or more, each followed by at most one other character)';

create table public.order_till_bills (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  store_id uuid not null,
  order_id uuid not null,
  business_date date not null,
  bill_no text check (bill_no is null or app.till_bill_no_valid(bill_no)),
  bill_key text,
  bill_total numeric(14, 2) check (bill_total is null or app.native_price_valid(bill_total, 0, 100000000)),
  order_total numeric(14, 2) not null check (app.native_price_valid(order_total, 0, 100000000)),
  difference_reason text check (difference_reason is null or difference_reason in ('ipos_price_stale', 'wrong_items', 'other')),
  difference_note text check (difference_note is null or app.till_bill_text_ok(difference_note, 120)),
  photo_bucket text check (photo_bucket is null or photo_bucket ~ '^ops-brand-[1-9][0-9]{0,2}$'),
  photo_path text check (photo_path is null or char_length(photo_path) between 1 and 300),
  photo_hash text check (photo_hash is null or photo_hash ~ '^[0-9a-f]{64}$'),
  photo_removed_at timestamptz,
  captured_by uuid references auth.users (id) on delete set null,
  captured_at timestamptz,
  edited_by uuid references auth.users (id) on delete set null,
  edited_at timestamptz,
  later_by uuid references auth.users (id) on delete set null,
  later_at timestamptz,
  later_reason text check (later_reason is null or app.till_bill_text_ok(later_reason, 200)),
  invoice_id uuid,
  match_state text not null default 'pending'
    check (match_state in ('pending', 'matched', 'not_found', 'amount_differs', 'voided', 'missing', 'not_voided', 'checked')),
  matched_at timestamptz,
  checked_state text check (checked_state is null or checked_state in ('not_found', 'amount_differs', 'voided', 'missing', 'not_voided')),
  checked_by uuid references auth.users (id) on delete set null,
  checked_at timestamptz,
  check_note text check (check_note is null or app.till_bill_text_ok(check_note, 200)),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (tenant_id, id),
  unique (order_id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete cascade,
  foreign key (tenant_id, store_id) references public.stores (tenant_id, id) on delete cascade,
  foreign key (tenant_id, invoice_id) references public.invoices (tenant_id, id) on delete set null (invoice_id),
  constraint order_till_bills_number_check check (
    (bill_no is null) = (bill_key is null) and (bill_no is null) = (bill_total is null)
    and (bill_no is null or bill_key = app.bill_key(bill_no))
  ),
  constraint order_till_bills_released_check check (bill_no is not null or later_at is not null),
  constraint order_till_bills_later_check check ((later_at is null) = (later_reason is null)),
  constraint order_till_bills_difference_check check ((difference_reason is null) = (difference_note is null)),
  constraint order_till_bills_photo_check check ((photo_path is null) = (photo_hash is null) and (photo_path is null) = (photo_bucket is null)),
  constraint order_till_bills_checked_check check ((match_state = 'checked') = (checked_state is not null) and (checked_at is null) = (check_note is null)),
  constraint order_till_bills_invoice_check check (invoice_id is null or bill_no is not null)
);

create unique index order_till_bills_bill_key on public.order_till_bills (store_id, business_date, bill_key) where bill_key is not null;
create unique index order_till_bills_invoice_key on public.order_till_bills (invoice_id) where invoice_id is not null;
create index order_till_bills_tenant_day_idx on public.order_till_bills (tenant_id, business_date);
create index order_till_bills_store_state_idx on public.order_till_bills (store_id, match_state, business_date);
create index order_till_bills_photo_idx on public.order_till_bills (photo_path) where photo_path is not null and photo_removed_at is null;

comment on table public.order_till_bills is 'the iPOS bill of an order of the bill step (ADR-079): its number as printed and its key without leading zeros (unique per store and business date), the bill''s total against the order''s, the reason and note of a difference above 1.000đ, the optional photo (path and hash in the brand''s private bucket, kept 30 days), who saved and edited it, a manager''s "Nhập sau" (released without a bill, with a reason), the synced invoice it matched and the match state (pending, matched, not_found, amount_differs, voided, missing, not_voided, checked by a manager with a note); written only by the counter and manager functions and the reconcile; owners and managers of the store read it';
comment on column public.order_till_bills.bill_key is 'app.bill_key(bill_no): the matching form of the number (leading zeros dropped), as receipt claims and bill captures match; store + business date + key is unique';
comment on column public.order_till_bills.order_total is 'the order''s total when the bill was first written: what the customer was shown and pays';
comment on column public.order_till_bills.match_state is 'pending until the store''s day is over and synced; matched (the invoice is there with the order''s total within 1.000đ, or an order that ended unsold has no live sale); not_found; amount_differs (the invoice''s net differs from the order''s total by more than 1.000đ); voided (the invoice was voided on iPOS); missing (released with "Nhập sau" and never given a number); not_voided (the order was cancelled or failed but the iPOS bill is a sale); checked (a manager looked at one of those and wrote a note; checked_state keeps which)';

create table public.order_till_bill_events (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  store_id uuid not null,
  bill_id uuid not null,
  order_id uuid not null,
  action text not null check (action in ('saved', 'edited', 'later', 'fixed', 'checked', 'matched', 'flagged', 'stamps_confirmed', 'stamps_reversed')),
  actor_kind text not null check (actor_kind in ('staff', 'system')),
  actor_user_id uuid,
  old_values jsonb check (old_values is null or jsonb_typeof(old_values) = 'object'),
  new_values jsonb check (new_values is null or jsonb_typeof(new_values) = 'object'),
  note text check (note is null or (char_length(note) between 1 and 200 and note !~ '[[:cntrl:]]')),
  occurred_at timestamptz not null,
  foreign key (tenant_id, bill_id) references public.order_till_bills (tenant_id, id) on delete cascade
);

create index order_till_bill_events_bill_idx on public.order_till_bill_events (bill_id, id);
create index order_till_bill_events_tenant_idx on public.order_till_bill_events (tenant_id);

comment on table public.order_till_bill_events is 'the append-only audit of every iPOS bill (ADR-079): each save, edit, "Nhập sau", manager''s fix and check, each match decision and each stamp decision, with who (staff with the user, or the system), when, and the values before and after (number, totals, reason, note, whether a photo was attached, the match state; never the photo''s path or hash); no role changes or deletes a row';

create function app.keep_till_bill_events()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and (
    not exists (select 1 from public.tenants t where t.id = old.tenant_id)
    or not exists (select 1 from public.order_till_bills b where b.id = old.bill_id)
  ) then
    return old;
  end if;
  raise exception 'order_till_bill_events is an append-only log' using errcode = '42501';
end;
$$;

comment on function app.keep_till_bill_events() is 'trigger: order_till_bill_events is append-only for every role; only the cascade of a tenant or of its bill removes rows';

create function app.refuse_till_bill_events_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'order_till_bill_events is an append-only log and is never truncated' using errcode = '42501';
end;
$$;

comment on function app.refuse_till_bill_events_truncate() is 'trigger: order_till_bill_events is never truncated';

create trigger order_till_bill_events_append_only before update or delete on public.order_till_bill_events
  for each row execute function app.keep_till_bill_events();
create trigger order_till_bill_events_no_truncate before truncate on public.order_till_bill_events
  for each statement execute function app.refuse_till_bill_events_truncate();

alter table public.order_till_bills enable row level security;
alter table public.order_till_bill_events enable row level security;

create policy order_till_bills_select on public.order_till_bills
  for select to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]));
create policy order_till_bill_events_select on public.order_till_bill_events
  for select to authenticated
  using (app.has_store_scope(tenant_id, store_id, array['owner', 'manager']::public.tenant_role[]));

revoke all on public.order_till_bills, public.order_till_bill_events from anon, authenticated;
grant select on public.order_till_bills, public.order_till_bill_events to authenticated;

-- 4. Stamps on the phone programme: a bill capture of the order -----------------------------------------------------

alter table public.bill_captures drop constraint bill_captures_source_check;
alter table public.bill_captures add constraint bill_captures_source_check check (source in ('staff_scan', 'counter_claim', 'online_order'));
alter table public.bill_captures drop constraint bill_captures_queue_reason_check;
alter table public.bill_captures add constraint bill_captures_queue_reason_check check (queue_reason in ('over_approval', 'disagreement', 'till_bill'));
alter table public.bill_captures add column order_id uuid;
alter table public.bill_captures
  add constraint bill_captures_order_fkey foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete set null (order_id),
  add constraint bill_captures_order_source_check check (order_id is null or source = 'online_order');
create unique index bill_captures_one_per_order_key on public.bill_captures (order_id) where order_id is not null;

comment on column public.bill_captures.order_id is 'source online_order (ADR-079): the app order whose iPOS bill this is; its stamps come from the bill once, credited to the order''s membership when the order completes';
comment on column public.bill_captures.queue_reason is 'why a bill waits for a manager: over_approval, disagreement (the two readings differ; for an online order the bill''s total and the order''s), or till_bill (the nightly match found the iPOS bill missing, voided or with another total)';

alter table public.bill_confirmations drop constraint bill_confirmations_source_check;
alter table public.bill_confirmations add constraint bill_confirmations_source_check check (source in ('staff', 'customer', 'reader', 'order'));
comment on column public.bill_confirmations.source is 'whose reading: the staff member''s typed total, the customer''s blind total, the photo reader''s reading, or for an online order the order''s total the database priced (order, the customer''s side)';

create function app.till_bill_day_end(p_store_id uuid, p_date date)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select ((p_date + 1)::timestamp + make_interval(mins => s.business_day_start_minutes)) at time zone s.timezone
  from public.stores s where s.id = p_store_id;
$$;

comment on function app.till_bill_day_end(uuid, date) is 'the end of a store''s business day (the next day''s start on the store''s clock): until then staff of the store may edit a bill of that day, afterwards only a manager; the match decides not_found and missing only after it';

create function app.till_bill_released(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.order_till_bills b where b.order_id = p_order_id and (b.bill_no is not null or b.later_at is not null));
$$;

comment on function app.till_bill_released(uuid) is 'the gate of the bill step: an order may leave ("Bắt đầu giao", "Hoàn thành") once its bill is saved or a manager released it with "Nhập sau"';

create function app.till_bill_values(p_bill public.order_till_bills)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when p_bill.id is not null then jsonb_build_object(
    'bill_no', p_bill.bill_no, 'bill_total', p_bill.bill_total::bigint, 'order_total', p_bill.order_total::bigint,
    'difference_reason', p_bill.difference_reason, 'difference_note', p_bill.difference_note,
    'photo', p_bill.photo_path is not null, 'later_reason', p_bill.later_reason, 'match_state', p_bill.match_state,
    'invoice', p_bill.invoice_id is not null
  ) end;
$$;

comment on function app.till_bill_values(public.order_till_bills) is 'a bill''s values for its audit (old and new): number, totals, reason, note, whether a photo is attached, the release reason, the match state and whether an invoice is linked; never the photo''s path or hash';

create function app.till_bill_log(p_bill public.order_till_bills, p_action text, p_actor uuid, p_old jsonb, p_note text, p_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
begin
  insert into public.order_till_bill_events (tenant_id, store_id, bill_id, order_id, action, actor_kind, actor_user_id, old_values, new_values, note, occurred_at)
  values (p_bill.tenant_id, p_bill.store_id, p_bill.id, p_bill.order_id, p_action, case when p_actor is null then 'system' else 'staff' end, p_actor,
    p_old, app.till_bill_values(p_bill), left(p_note, 200), p_at);
  select o.* into v_order from public.orders o where o.id = p_bill.order_id;
  perform app.order_event(v_order, 'till', 'till_bill_' || p_action, p_old ->> 'bill_no', p_bill.bill_no,
    case when p_actor is null then 'system' else 'staff' end, p_actor,
    case when p_action in ('matched', 'flagged', 'checked') then p_bill.match_state else p_bill.difference_reason end,
    case when p_action in ('later', 'checked') then left(p_note, 200) end, p_bill.bill_total, p_at);
end;
$$;

comment on function app.till_bill_log(public.order_till_bills, text, uuid, jsonb, text, timestamptz) is 'records one step of a bill: a row of order_till_bill_events with the values before and after, and an order event of kind till (till_bill_<action>, from the old number to the new, the bill total, the reason or the match state) for the order''s timeline; customers never see till events; internal';

alter table public.order_events drop constraint order_events_kind_check;
alter table public.order_events add constraint order_events_kind_check check (kind in ('status', 'payment', 'member', 'till'));

create function app.till_bill_stamps_json(p_order public.orders)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_order.till_bill then jsonb_build_object(
    'card', 'phone',
    'member', m.id is not null,
    'state', case
      when c.id is not null then case
        when c.state = 'confirmed' then 'credited'
        when c.state = 'queued' and c.queue_reason = 'till_bill' then 'held'
        when c.state in ('queued', 'awaiting_staff', 'awaiting_customer') then 'pending'
        else 'reversed' end
      when m.id is null then 'not_member'
      when p_order.status in ('cancelled', 'delivery_failed') then 'none'
      when p_order.status = 'completed' and b.bill_no is not null then 'none'
      else 'waiting' end,
    'stamps', coalesce((select l.stamp_delta from public.loyalty_ledger l where l.bill_id = c.id and l.entry_kind = 'earn'), 0)
  ) end
  from (select app.customer_order_membership(p_order) as id) m
  left join public.bill_captures c on c.order_id = p_order.id
  left join public.order_till_bills b on b.order_id = p_order.id;
$$;

comment on function app.till_bill_stamps_json(public.orders) is 'the stamps of an order of the bill step on the one card, the phone programme (ADR-079): {card phone, member, state, stamps}; state not_member (no active membership), waiting (until the order completes with a saved bill), pending (the bill''s total differs: a manager decides), held (the nightly match flagged the bill), credited (with the stamps earned), reversed, or none (an order that ended unsold, or completed but could not earn: another card already holds the bill, the daily limit, a staff phone, the programme off); null for another order';

create function app.till_bill_json(p_order public.orders, p_at timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_order.till_bill then jsonb_build_object(
    'required', true,
    'state', case when b.bill_no is not null then 'saved' when b.later_at is not null then 'later' else 'missing' end,
    'id', b.id,
    'version', coalesce(b.version, 0),
    'bill_no', b.bill_no,
    'bill_total', b.bill_total::bigint,
    'order_total', p_order.total::bigint,
    'difference', (b.bill_total - p_order.total)::bigint,
    'difference_reason', b.difference_reason,
    'difference_note', b.difference_note,
    'photo', b.photo_path is not null and b.photo_removed_at is null,
    'captured_by', b.captured_by,
    'captured_by_name', app.offer_person_name(p_order.tenant_id, b.captured_by),
    'captured_at', b.captured_at,
    'edited_by', b.edited_by,
    'edited_by_name', app.offer_person_name(p_order.tenant_id, b.edited_by),
    'edited_at', b.edited_at,
    'later', case when b.later_at is not null then jsonb_build_object('by', b.later_by, 'by_name', app.offer_person_name(p_order.tenant_id, b.later_by),
      'at', b.later_at, 'reason', b.later_reason) end,
    'editable_until', app.till_bill_day_end(p_order.store_id, p_order.business_date),
    'staff_may_edit', p_at < app.till_bill_day_end(p_order.store_id, p_order.business_date),
    'match_state', coalesce(b.match_state, 'pending'),
    'stamps', app.till_bill_stamps_json(p_order)
  ) end
  from (select 1) x
  left join public.order_till_bills b on b.order_id = p_order.id;
$$;

comment on function app.till_bill_json(public.orders, timestamptz) is 'an order''s iPOS bill as the counter reads it (ADR-079): required, state (missing: no bill yet, the chip "Chưa nhập iPOS"; saved; later: released by a manager''s "Nhập sau", still without a number), the bill''s id and version (0 before the first save), number, totals and their difference, the reason and note, whether a photo is attached (never its path), who saved and edited it and when (with the roster''s or the sign-in''s name), the release, until when staff may edit it (the end of the business day) and whether they still may, the match state and the stamps (app.till_bill_stamps_json); null for an order without the step';

create function app.till_bill_credit(p_order_id uuid, p_actor uuid, p_at timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_bill public.order_till_bills;
  v_member public.memberships;
  v_programme public.loyalty_programmes;
  v_capture public.bill_captures;
  v_agree boolean;
  v_held boolean;
  v_confirm boolean;
  v_phone text;
  v_today integer;
begin
  select o.* into v_order from public.orders o where o.id = p_order_id;
  if v_order.id is null or not v_order.till_bill or v_order.status <> 'completed' then
    return 'not_due';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fnb-till-bill-credit:' || v_order.id::text, 0));
  if exists (select 1 from public.bill_captures c where c.order_id = v_order.id) then
    return 'already_credited';
  end if;
  select b.* into v_bill from public.order_till_bills b where b.order_id = v_order.id;
  if v_bill.bill_no is null then
    return 'no_bill';
  end if;
  select m.* into v_member from public.memberships m where m.id = app.customer_order_membership(v_order) for update;
  if v_member.id is null then
    return 'not_member';
  end if;
  select p.* into v_programme from public.loyalty_programmes p where p.id = v_member.programme_id;
  if v_programme.status is distinct from 'active' or v_order.business_date < v_programme.starts_on
     or (v_programme.ends_on is not null and v_order.business_date > v_programme.ends_on) then
    return 'programme_inactive';
  end if;
  if v_order.total <= 0 then
    return 'nothing_paid';
  end if;
  select app.loyalty_normalize_phone(c.phone) into v_phone from public.customers c where c.id = v_member.customer_id;
  if app.loyalty_is_staff_phone(v_member.tenant_id, v_phone) then
    return 'excluded_phone';
  end if;
  if v_bill.invoice_id is not null and exists (select 1 from public.loyalty_ledger l where l.invoice_id = v_bill.invoice_id and l.entry_kind = 'earn') then
    return 'already_earned';
  end if;
  if exists (select 1 from public.bill_captures c
             where c.store_id = v_order.store_id and c.business_date = v_bill.business_date and c.bill_key = v_bill.bill_key
               and c.state not in ('rejected', 'expired')) then
    return 'bill_taken';
  end if;
  select count(*) into v_today
  from public.loyalty_ledger e
  where e.membership_id = v_member.id and e.entry_kind = 'earn' and e.business_date = v_order.business_date
    and not exists (select 1 from public.loyalty_ledger c where c.entry_kind = 'clawback' and c.source_entry_id = e.id);
  if v_today >= v_programme.earning_invoices_per_phone_per_day then
    return 'daily_cap';
  end if;
  v_agree := abs(v_bill.bill_total - v_order.total) <= app.till_bill_tolerance();
  -- a bill the match already decided: an agreeing invoice confirms whatever was typed, a flagged one holds the stamps
  v_held := v_bill.match_state in ('not_found', 'amount_differs', 'voided', 'missing', 'not_voided', 'checked');
  v_confirm := v_bill.match_state = 'matched' or (v_agree and not v_held);
  insert into public.bill_captures (tenant_id, store_id, membership_id, source, order_id, captured_by, business_date, bill_no, bill_key, total,
    evidence_level, state, queue_reason, confirm_by, invoice_id, shadow_state, shadow_checked_at, created_at)
  values (v_order.tenant_id, v_order.store_id, v_member.id, 'online_order', v_order.id, v_bill.captured_by, v_bill.business_date, v_bill.bill_no,
    v_bill.bill_key, v_order.total, case when v_confirm then 2 else 0 end, case when v_confirm then 'awaiting_staff' else 'queued' end,
    case when v_confirm then null when v_held then 'till_bill' else 'disagreement' end, p_at + interval '30 days',
    case when v_bill.invoice_id is not null and not exists (select 1 from public.bill_captures o where o.invoice_id = v_bill.invoice_id) then v_bill.invoice_id end,
    case when v_bill.match_state = 'pending' then null when v_bill.match_state = 'matched' then 'matched' when v_bill.invoice_id is null then 'no_invoice' else 'mismatch' end,
    case when v_bill.match_state <> 'pending' then p_at end,
    p_at)
  returning * into v_capture;
  insert into public.bill_confirmations (tenant_id, bill_id, source, entered_total, agrees, entered_by, entered_at)
  values (v_capture.tenant_id, v_capture.id, 'staff', v_bill.bill_total, v_agree, v_bill.captured_by, coalesce(v_bill.captured_at, p_at)),
         (v_capture.tenant_id, v_capture.id, 'order', v_order.total, v_agree, null, v_order.placed_at);
  perform app.loyalty_audit(v_capture.tenant_id, v_capture.store_id, p_actor, 'bill_recorded', v_capture.id, v_member.id, v_capture.total,
    jsonb_build_object('source', 'online_order', 'agrees', v_agree), p_at);
  if v_confirm then
    perform app.bill_confirm(v_capture.id, p_actor, p_at);
    return 'credited';
  end if;
  perform app.bill_earn(v_capture.id, true, p_at);
  perform app.loyalty_audit(v_capture.tenant_id, v_capture.store_id, p_actor, 'bill_queued', v_capture.id, v_member.id, v_capture.total,
    jsonb_build_object('queue_reason', v_capture.queue_reason, 'source', 'online_order'), p_at);
  return case when v_held then 'held' else 'pending' end;
end;
$$;

comment on function app.till_bill_credit(uuid, uuid, timestamptz) is 'the stamps of a completed order of the bill step, once (ADR-079): a bill capture of source online_order for the order''s membership on the phone programme, its total the order''s (what the customer paid), its readings the staff''s bill total and the order''s total: within 1.000đ the earn is confirmed at once (evidence level 2), a bigger difference writes it pending and queues the capture for a manager (disagreement). Nothing is written and the answer says why for an order not completed or without the step (not_due), one already credited, one without a bill number (no_bill), a customer who is not a member (not_member), a programme not running that day, a free order (nothing_paid), a staff phone (excluded_phone), an invoice that already earned on a phone path (already_earned), a bill key another capture of the store''s day holds (bill_taken), or the member''s daily limit (daily_cap); internal';

-- customer_place_order: a store of the bill step takes payment at the counter or the door only (takeaway included)

-- customer_place_order

CREATE OR REPLACE FUNCTION app.customer_place_order(p_request jsonb, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ctx record;
  v_login app.customer_logins;
  v_store public.stores;
  v_settings public.store_ordering_settings;
  v_request_id uuid;
  v_hash text;
  v_existing public.orders;
  v_state jsonb;
  v_locked timestamptz;
  v_table jsonb := null;
  v_type text := p_request ->> 'type';
  v_payment text := p_request ->> 'payment';
  v_pickup timestamptz;
  v_slot_refusal text;
  v_priced jsonb;
  v_total numeric;
  v_order public.orders;
  v_status public.order_status;
  v_reward public.stamp_rewards;
  v_discount numeric := 0;
  v_voucher_id uuid;
  v_voucher public.offer_vouchers;
  v_holder public.orders;
  v_terms jsonb;
  v_discount_name text;
  v_delivery jsonb := p_request -> 'delivery';
  v_zone public.delivery_zones;
  v_policy text;
  v_address text;
  v_receiver text;
  v_phone text;
  v_dnote text;
  v_fee numeric := 0;
begin
  perform app.order_request_shape(p_request, false);
  v_login := app.customer_session();
  v_request_id := (p_request ->> 'request_id')::uuid;
  v_hash := app.sha256_hex(p_request::text);
  perform pg_advisory_xact_lock(hashtextextended('fnb-order-request:' || v_login.id::text || ':' || v_request_id::text, 0));
  select o.* into v_existing from public.orders o where o.customer_login_id = v_login.id and o.request_id = v_request_id and o.source = 'app';
  if v_existing.id is not null then
    if v_existing.request_hash <> v_hash then
      return app.order_refused('request_conflict');
    end if;
    return app.order_place_answer(v_existing, true, p_at);
  end if;

  select c.* into v_ctx from app.customer_menu_store(p_request ->> 'store') c;
  select s.* into v_store from public.stores s where s.id = v_ctx.store_id;
  select o.* into v_settings from public.store_ordering_settings o where o.store_id = v_store.id;
  v_state := app.ordering_state(v_store.id, v_type, p_at);
  -- a closed store still books a takeaway for a time from its next opening (the slot check below decides the time);
  -- a delivery is taken only while the store takes orders now
  if not (v_state ->> 'accepting')::boolean
     and not (v_type = 'takeaway' and jsonb_typeof(p_request -> 'pickup_at') is not distinct from 'string'
              and coalesce(v_state ->> 'reason' in ('closed_now', 'last_orders_passed', 'closed_today'), false)) then
    return app.order_refused(v_state ->> 'reason', jsonb_build_object('ordering', v_state));
  end if;
  if exists (select 1 from public.customer_order_blocks b where b.customer_login_id = v_login.id and b.tenant_id = v_store.tenant_id and b.blocked_until > p_at) then
    return app.order_refused('blocked');
  end if;
  v_locked := app.code_attempt_gate('customer_place_order', v_store.tenant_id, v_store.id, v_login.user_id, p_at);
  if v_locked is not null then
    return app.order_refused('rate_limited', jsonb_build_object('retry_at', v_locked));
  end if;
  perform app.code_attempt_record('customer_place_order', v_store.tenant_id, v_store.id, v_login.user_id, p_at);
  if (select count(*) from public.orders o
      where o.customer_login_id = v_login.id and o.status = any (app.order_open_statuses())
        and not (o.status = 'awaiting_payment' and o.payment_due_at <= p_at)) >= 3 then
    return app.order_refused('too_many_open_orders');
  end if;

  if v_type = 'table' then
    if jsonb_typeof(p_request -> 'table_token') is distinct from 'string' then
      return app.order_refused('table_unknown');
    end if;
    v_table := app.table_from_token(v_store.tenant_id, v_store.id, p_request ->> 'table_token', v_login.user_id, p_at);
    if v_table ->> 'state' <> 'ok' then
      return app.order_refused(v_table ->> 'refusal', case when v_table ? 'retry_at' then jsonb_build_object('retry_at', v_table -> 'retry_at') else '{}'::jsonb end);
    end if;
    if jsonb_typeof(p_request -> 'pickup_at') = 'string' then
      return app.order_refused('pickup_time_invalid');
    end if;
  else
    if jsonb_typeof(p_request -> 'table_token') = 'string' then
      return app.order_refused('table_not_for_takeaway');
    end if;
    if jsonb_typeof(p_request -> 'pickup_at') = 'string' then
      if v_type = 'delivery' then
        -- no delivery booked for later in the first release
        return app.order_refused('pickup_time_invalid');
      end if;
      v_pickup := (p_request ->> 'pickup_at')::timestamptz;
    end if;
  end if;
  -- takeaway is prepaid online; a delivery is paid to the shipper (cash or a transfer at the door) and recorded at the
  -- counter, so it takes the counter method only (a store setting delivery_requires_prepay would refuse it here). A store
  -- of the iPOS bill step (ADR-079) is paid on iPOS: at the counter for takeaway and table, at the door for delivery,
  -- never online, since money the app took would be a second till
  if v_settings.till_mode = 'ipos' then
    if v_payment <> 'counter' or not ('counter' = any (v_settings.payment_methods)) then
      return app.order_refused('payment_not_allowed');
    end if;
  elsif not (v_payment = any (v_settings.payment_methods)) or (v_type = 'takeaway' and v_payment = 'counter')
     or (v_type = 'delivery' and v_payment <> 'counter') then
    return app.order_refused('payment_not_allowed');
  end if;
  if v_type = 'delivery' then
    if not exists (select 1 from public.legal_documents d where d.tenant_id = v_store.tenant_id and d.kind = 'privacy_notice' and d.status = 'published') then
      return app.order_refused('privacy_notice_missing');
    end if;
    v_policy := v_delivery ->> 'policy_version';
    if v_policy is null or not exists (
      select 1 from public.legal_documents d
      where d.tenant_id = v_store.tenant_id and d.kind = 'privacy_notice' and d.status = 'published' and d.version = v_policy
    ) then
      return app.order_refused('policy_outdated');
    end if;
    if jsonb_typeof(v_delivery -> 'zone') = 'string' then
      select z.* into v_zone from public.delivery_zones z
      where z.id = (v_delivery ->> 'zone')::uuid and z.store_id = v_store.id and z.active;
    end if;
    if v_zone.id is null then
      return app.order_refused('zone_not_served');
    end if;
    v_address := app.order_note(v_delivery -> 'address');
    if v_address is null or char_length(v_address) > 200 or not app.order_text_ok(v_delivery -> 'address', 200) then
      return app.order_refused('delivery_address_invalid');
    end if;
    v_receiver := app.order_note(v_delivery -> 'receiver_name');
    if v_receiver is null or char_length(v_receiver) > 60 or not app.order_text_ok(v_delivery -> 'receiver_name', 60) then
      return app.order_refused('receiver_name_invalid');
    end if;
    v_phone := app.delivery_phone(v_delivery ->> 'receiver_phone');
    if v_phone is null then
      return app.order_refused('receiver_phone_invalid');
    end if;
    if not app.order_text_ok(v_delivery -> 'note', 100) then
      return app.order_refused('delivery_note_invalid');
    end if;
    v_dnote := app.order_note(v_delivery -> 'note');
  end if;
  if v_pickup is not null then
    -- one placement per slot at a time: the second of two customers taking the last place counts the first's order
    perform pg_advisory_xact_lock(hashtextextended('fnb-takeaway-slot:' || v_store.id::text || ':' || extract(epoch from v_pickup)::text, 0));
    v_slot_refusal := app.takeaway_slot_refusal(v_store.id, v_pickup, p_at);
    if v_slot_refusal is not null then
      return app.order_refused(v_slot_refusal, jsonb_build_object('pickup_at', v_pickup));
    end if;
  end if;

  v_priced := app.order_price_lines(v_store.id, v_ctx.brand_id, v_type, p_request -> 'lines', p_at);
  if not (v_priced ->> 'ok')::boolean then
    return app.order_refused(v_priced ->> 'refusal', v_priced - 'ok' - 'refusal' || jsonb_build_object('menu_version', app.menu_version(v_ctx.brand_id)));
  end if;
  v_total := (v_priced ->> 'subtotal')::numeric;
  if v_type = 'delivery' then
    if v_total < v_zone.min_order then
      return app.order_refused('below_minimum', jsonb_build_object('min_order', v_zone.min_order::bigint, 'subtotal', v_total::bigint));
    end if;
    v_fee := app.delivery_fee_for(v_zone, v_total);
  end if;
  if jsonb_typeof(p_request -> 'use_reward') = 'boolean' and (p_request ->> 'use_reward')::boolean then
    select r.* into v_reward
    from public.stamp_rewards r
    join public.stamp_cards c on c.id = r.card_id
    where c.brand_id = v_ctx.brand_id and c.customer_login_id = v_login.id and r.status = 'available'
    order by r.issued_at, r.id
    limit 1
    for update of r;
    if v_reward.id is null then
      return app.order_refused('no_reward');
    end if;
    select min((l ->> 'unit_price')::numeric) into v_discount
    from jsonb_array_elements(v_priced -> 'lines') as x (l)
    where (l ->> 'counts_for_stamps')::boolean;
    if v_discount is null then
      return app.order_refused('reward_not_applicable');
    end if;
    v_total := v_total - v_discount;
  end if;
  if jsonb_typeof(p_request -> 'voucher') = 'string' then
    v_voucher_id := (p_request ->> 'voucher')::uuid;
    -- the order holding the voucher is locked before the voucher, as the minute job and the counter lock an order before
    -- giving its voucher back; one whose payment window passed is cancelled here as the job would, giving it back
    select v.* into v_voucher from public.offer_vouchers v where v.id = v_voucher_id and v.customer_login_id = v_login.id;
    if v_voucher.status = 'held' then
      select o.* into v_holder from public.orders o where o.id = v_voucher.order_id for update;
      if v_holder.status = 'awaiting_payment' and v_holder.payment_due_at <= p_at then
        perform app.order_move(v_holder, 'cancelled', 'payment_timeout', 'system', null, 'payment_timeout', null, p_at);
      end if;
    end if;
    -- one placement at a time per voucher: the second of two orders taking it reads it held
    select v.* into v_voucher from public.offer_vouchers v where v.id = v_voucher_id and v.customer_login_id = v_login.id for update;
    v_terms := app.order_voucher_terms(v_voucher, v_login.id, v_ctx.brand_id, v_store, v_priced, p_at);
    if not (v_terms ->> 'ok')::boolean then
      return app.order_refused(v_terms ->> 'refusal', v_terms - 'ok' - 'refusal');
    end if;
    v_discount := (v_terms ->> 'discount')::numeric;
    v_discount_name := v_terms ->> 'name';
    v_total := v_total - v_discount;
  end if;
  -- the fee is added after the discount, which only ever covers lines
  v_total := v_total + v_fee;
  if v_total > v_settings.max_order_amount then
    return app.order_refused('amount_over_limit', jsonb_build_object('total', v_total::bigint, 'max_order_amount', v_settings.max_order_amount::bigint));
  end if;
  if v_total <> (p_request ->> 'expected_total')::numeric then
    return app.order_refused('price_changed', jsonb_build_object('total', v_total::bigint, 'discount_amount', v_discount::bigint, 'delivery_fee', v_fee::bigint,
      'menu_version', app.menu_version(v_ctx.brand_id), 'lines', v_priced -> 'lines'));
  end if;

  v_status := case when v_payment = 'counter' or v_total = 0 then 'accepted' else 'awaiting_payment' end;
  insert into public.orders (tenant_id, brand_id, store_id, source, customer_login_id, order_type, table_id, table_label, pickup_at, business_date,
    order_no, status, payment_status, payment_method, subtotal, delivery_fee, discount_amount, total, note, request_id, request_hash, menu_version,
    placed_at, payment_due_at, accepted_at, paid_at, voucher_id, discount_name, delivery_zone_id, delivery_zone_name, delivery_eta_minutes)
  values (v_store.tenant_id, v_ctx.brand_id, v_store.id, 'app', v_login.id, v_type, (v_table ->> 'table_id')::uuid, v_table ->> 'label', v_pickup,
    app.store_business_date(v_store.id, coalesce(v_pickup, p_at)),
    case when v_status = 'accepted' then app.next_order_no(v_store.id, app.store_business_date(v_store.id, coalesce(v_pickup, p_at))) end,
    v_status, case when v_total = 0 then 'paid' else 'unpaid' end::public.order_payment_status, v_payment, (v_priced ->> 'subtotal')::numeric, v_fee,
    v_discount, v_total, app.order_note(p_request -> 'note'), v_request_id, v_hash,
    coalesce((p_request ->> 'menu_version')::bigint, app.menu_version(v_ctx.brand_id)),
    p_at,
    case when v_status = 'awaiting_payment' then p_at + make_interval(mins => case when v_pickup is not null
      then least(v_settings.payment_window_minutes, app.takeaway_hold_minutes()) else v_settings.payment_window_minutes end) end,
    case when v_status = 'accepted' then p_at end, case when v_total = 0 then p_at end,
    v_voucher_id, v_discount_name, v_zone.id, v_zone.name, v_zone.eta_minutes)
  returning * into v_order;
  insert into public.order_lines (tenant_id, store_id, order_id, line_no, item_id, size_id, item_name, size_label, quantity, unit_price, options,
    options_amount, line_total, counts_for_stamps, note)
  select v_order.tenant_id, v_order.store_id, v_order.id, (l ->> 'line_no')::smallint, (l ->> 'item_id')::uuid, (l ->> 'size_id')::uuid, l ->> 'item_name',
    l ->> 'size_label', (l ->> 'quantity')::integer, (l ->> 'unit_price')::numeric, l -> 'options', (l ->> 'options_amount')::numeric,
    (l ->> 'line_total')::numeric, (l ->> 'counts_for_stamps')::boolean, l ->> 'note'
  from jsonb_array_elements(v_priced -> 'lines') as x (l);
  if v_type = 'delivery' then
    insert into app.order_deliveries (order_id, tenant_id, store_id, address, note, receiver_name, receiver_phone, privacy_notice_version, created_at)
    values (v_order.id, v_order.tenant_id, v_order.store_id, v_address, v_dnote, v_receiver, v_phone, v_policy, p_at);
  end if;
  perform app.order_event(v_order, 'status', 'placed', null, v_status::text, 'customer', v_login.user_id, null, null, v_order.total, p_at);
  if v_reward.id is not null then
    update public.stamp_rewards r set status = 'used', used_order_id = v_order.id, used_at = p_at where r.id = v_reward.id;
    perform app.stamp_entry(v_reward.card_id, 'reward_used', 0, v_order.id, v_reward.id, 'customer', v_login.user_id, null, p_at);
  end if;
  if v_voucher_id is not null then
    update public.offer_vouchers v set status = 'held', order_id = v_order.id, held_at = p_at where v.id = v_voucher_id;
  end if;
  if v_order.total = 0 then
    perform app.order_event(v_order, 'payment', 'paid', 'unpaid', 'paid', 'customer', v_login.user_id,
      case when v_voucher_id is not null then 'voucher' else 'reward' end, null, 0, p_at);
  end if;
  return app.order_place_answer(v_order, false, p_at);
end;
$function$

;


-- 5. The match against the synced invoices (one bill) ---------------------------------------------------------------

create function app.till_bill_day_synced(p_store_id uuid, p_date date)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.invoices i join public.pos_accounts a on a.id = i.pos_account_id and a.connector <> 'native'
    where i.store_id = p_store_id and i.business_date = p_date
  ) or exists (
    select 1 from public.stores s join public.sync_runs r on r.pos_account_id = s.pos_account_id
    where s.id = p_store_id and r.status = 'succeeded' and r.range_start <= p_date and r.range_end >= p_date
      and r.finished_at >= app.till_bill_day_end(p_store_id, p_date)
  );
$$;

comment on function app.till_bill_day_synced(uuid, date) is 'whether the store''s POS sales of a business date have arrived: an invoice of the store''s own POS account that day, or a successful sync of its account covering the date that finished after the day ended; internal';

create function app.till_bill_match(p_bill_id uuid, p_at timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_bill public.order_till_bills;
  v_order public.orders;
  v_invoice public.invoices;
  v_capture public.bill_captures;
  v_state text;
  v_old jsonb;
  v_day_over boolean;
  v_unsold boolean;
  v_effective text;
begin
  select b.* into v_bill from public.order_till_bills b where b.id = p_bill_id for update;
  if v_bill.id is null then
    return null;
  end if;
  select o.* into v_order from public.orders o where o.id = v_bill.order_id;
  v_old := app.till_bill_values(v_bill);
  v_day_over := p_at >= app.till_bill_day_end(v_bill.store_id, v_bill.business_date);
  v_unsold := v_order.status in ('cancelled', 'delivery_failed');
  if v_bill.bill_no is null then
    v_state := case when v_unsold then 'matched' when v_day_over and v_order.status = 'completed' then 'missing' else 'pending' end;
  else
    select i.* into v_invoice from public.invoices i
    where i.id = v_bill.invoice_id and i.store_id = v_bill.store_id and i.business_date = v_bill.business_date
      and app.bill_key(i.receipt_no) = v_bill.bill_key;
    if v_invoice.id is null then
      select i.* into v_invoice
      from public.invoices i join public.pos_accounts a on a.id = i.pos_account_id and a.connector <> 'native'
      where i.store_id = v_bill.store_id and i.business_date = v_bill.business_date and app.bill_key(i.receipt_no) = v_bill.bill_key
        and i.status <> 'refund'
        and not exists (select 1 from public.order_till_bills o where o.invoice_id = i.id and o.id <> v_bill.id)
      order by (i.status = 'voided'), i.sold_at, i.id
      limit 1;
    end if;
    if v_invoice.id is not null then
      v_state := case
        when v_unsold then case when v_invoice.status = 'voided' then 'matched' else 'not_voided' end
        when v_invoice.status = 'voided' then 'voided'
        when abs(v_invoice.net_amount - v_order.total) > app.till_bill_tolerance() then 'amount_differs'
        else 'matched' end;
    elsif v_day_over and app.till_bill_day_synced(v_bill.store_id, v_bill.business_date) then
      v_state := case when v_unsold then 'matched' else 'not_found' end;
    else
      v_state := 'pending';
    end if;
  end if;
  -- a bill a manager checked stays checked while the match finds the same problem; another outcome reopens it
  v_effective := case when v_bill.match_state = 'checked' and v_state = v_bill.checked_state then 'checked' else v_state end;
  if v_effective is distinct from v_bill.match_state or v_invoice.id is distinct from v_bill.invoice_id then
    update public.order_till_bills b
    set match_state = v_effective,
        checked_state = case when v_effective = 'checked' then b.checked_state end,
        invoice_id = v_invoice.id,
        matched_at = case when v_effective = 'pending' then null else p_at end,
        version = b.version + 1,
        updated_at = p_at
    where b.id = v_bill.id
    returning b.* into v_bill;
    if v_effective is distinct from (v_old ->> 'match_state') then
      perform app.till_bill_log(v_bill, case when v_effective in ('matched', 'pending') then 'matched' else 'flagged' end, null, v_old, null, p_at);
    end if;
  end if;
  -- the order's stamps follow the match: the invoice is linked to the capture (so no phone path earns it again), an
  -- agreeing invoice releases stamps waiting for a manager, a problem holds those not yet confirmed
  select c.* into v_capture from public.bill_captures c where c.order_id = v_order.id for update;
  if v_capture.id is not null and v_capture.state not in ('reversed', 'rejected', 'expired') then
    if v_bill.bill_no is not null then
      update public.bill_captures c
      set invoice_id = case when v_invoice.id is not null and not exists (select 1 from public.bill_captures o where o.invoice_id = v_invoice.id and o.id <> c.id)
            then v_invoice.id end,
          shadow_state = case when v_state = 'pending' then null when v_state = 'matched' then 'matched' when v_invoice.id is null then 'no_invoice' else 'mismatch' end,
          shadow_checked_at = case when v_state = 'pending' then null else p_at end,
          bill_no = v_bill.bill_no,
          bill_key = v_bill.bill_key
      where c.id = v_capture.id
        and not exists (select 1 from public.bill_captures o
                        where o.id <> c.id and o.store_id = c.store_id and o.business_date = c.business_date and o.bill_key = v_bill.bill_key
                          and o.state not in ('rejected', 'expired'));
    end if;
    if v_state = 'matched' and v_capture.state in ('queued', 'awaiting_staff', 'awaiting_customer') and not v_unsold then
      perform app.bill_confirm(v_capture.id, null, p_at);
    elsif v_state in ('not_found', 'amount_differs', 'voided', 'missing', 'not_voided') and v_capture.state in ('queued', 'awaiting_staff', 'awaiting_customer')
          and v_capture.queue_reason is distinct from 'till_bill' then
      update public.bill_captures c set state = 'queued', queue_reason = 'till_bill' where c.id = v_capture.id;
      perform app.loyalty_audit(v_capture.tenant_id, v_capture.store_id, null, 'bill_queued', v_capture.id, v_capture.membership_id, v_capture.total,
        jsonb_build_object('queue_reason', 'till_bill', 'match_state', v_state), p_at);
    end if;
  end if;
  return v_effective;
end;
$$;

comment on function app.till_bill_match(uuid, timestamptz) is 'matches one iPOS bill against the invoices already synced, never calling iPOS (ADR-079): the invoice of the store, business date and bill key (leading zeros ignored) of the store''s own POS account, not linked to another bill; an order completed or out: matched when its net is within 1.000đ of the order''s total, amount_differs above, voided when voided on iPOS; an order cancelled or failed: matched when its bill is voided or absent, not_voided when iPOS still holds the sale; no invoice: not_found once the store''s day is over and synced, else pending; no number ("Nhập sau"): missing once the day is over for a completed order. A bill checked by a manager stays checked while the outcome is the same. Each change is logged; the capture of the order''s stamps gets the invoice (so no phone path earns it again), is confirmed when the invoice agrees and held (queued, till_bill) on a problem; returns the state; internal';

-- 6. The photo of a bill: the brand's private bucket ----------------------------------------------------------------

create function app.till_bill_photo_name(p_order public.orders)
returns text
language sql
volatile
set search_path = ''
as $$
  select p_order.tenant_id::text || '/' || p_order.store_id::text || '/till-bill/' || p_order.id::text || '/' || replace(gen_random_uuid()::text, '-', '') || '.jpg';
$$;

comment on function app.till_bill_photo_name(public.orders) is 'a fresh object name for a bill photo: <tenant>/<store>/till-bill/<order>/<32 hex>.jpg in the brand''s bucket ops-<brand key>; internal';

create function app.till_bill_bucket(p_order public.orders)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select 'ops-' || b.brand_key from public.brands b where b.id = p_order.brand_id;
$$;

comment on function app.till_bill_bucket(public.orders) is 'the private bucket of an order''s bill photo: ops-<the order''s brand key>; internal';

-- 7. The counter's steps ---------------------------------------------------------------------------------------------

create function app.counter_till_bill_photo_path(p_order_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
begin
  select o.* into v_order from public.orders o where o.id = p_order_id;
  if v_order.id is null or (select auth.uid()) is null
     or not app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only staff of the order''s store take its bill photo' using errcode = '42501';
  end if;
  if not v_order.till_bill then
    return jsonb_build_object('state', 'refused', 'refusal', 'not_till_bill', 'photo', null);
  end if;
  if v_order.status in ('cancelled', 'delivery_failed', 'awaiting_payment') then
    return jsonb_build_object('state', 'refused', 'refusal', 'order_closed', 'photo', null);
  end if;
  return jsonb_build_object('state', 'ok', 'refusal', null, 'photo', jsonb_build_object(
    'bucket', app.till_bill_bucket(v_order), 'path', app.till_bill_photo_name(v_order), 'content_type', 'image/jpeg', 'max_bytes', 1048576));
end;
$$;

comment on function app.counter_till_bill_photo_path(uuid, timestamptz) is 'where the counter uploads a bill photo (ADR-079): {bucket ops-<brand key>, path <tenant>/<store>/till-bill/<order>/<name>.jpg, content_type image/jpeg, max_bytes 1 MiB}, a fresh name each time; the Storage policy lets staff of the store upload there while the order is not cancelled or failed; owners, managers and staff of the order''s store (42501 otherwise, the same for an unknown order); refusals not_till_bill, order_closed';

create function app.counter_save_till_bill(p_order_id uuid, p_bill_no text, p_total numeric, p_reason text, p_note text, p_photo jsonb,
  p_expected_version integer, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_uid uuid := (select auth.uid());
  v_manager boolean;
  v_bill public.order_till_bills;
  v_old jsonb;
  v_reason text := nullif(btrim(p_reason), '');
  v_note text := nullif(btrim(p_note), '');
  v_path text;
  v_hash text;
  v_bucket text;
  v_other public.orders;
  v_new boolean;
begin
  if p_bill_no is null or not app.till_bill_no_valid(p_bill_no) then
    raise exception 'a bill number is 1 to 20 digits as printed, not zeros only' using errcode = '22023';
  end if;
  if p_total is null or not app.native_price_valid(p_total, 0, 100000000) then
    raise exception 'a bill total is a whole number of dong from 0 to 100,000,000' using errcode = '22023';
  end if;
  if v_reason is not null and v_reason not in ('ipos_price_stale', 'wrong_items', 'other') then
    raise exception 'a difference reason is ipos_price_stale, wrong_items or other' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 0 then
    raise exception 'a save names the version of the bill it saw (0 for none)' using errcode = '22023';
  end if;
  if p_photo is not null and jsonb_typeof(p_photo) <> 'null' and (
       jsonb_typeof(p_photo) <> 'object'
       or exists (select 1 from jsonb_object_keys(p_photo) k where k not in ('path', 'hash', 'remove'))
       or (p_photo ? 'remove' and (p_photo -> 'remove') <> 'true'::jsonb)
       or (not p_photo ? 'remove' and (jsonb_typeof(p_photo -> 'path') is distinct from 'string' or jsonb_typeof(p_photo -> 'hash') is distinct from 'string'
           or (p_photo ->> 'hash') !~ '^[0-9a-f]{64}$' or char_length(p_photo ->> 'path') > 300))
       or (p_photo ? 'remove' and (p_photo ? 'path' or p_photo ? 'hash'))) then
    raise exception 'a photo is {path, hash} with the SHA-256 in lower-case hex, or {remove: true}' using errcode = '22023';
  end if;
  select o.* into v_order from public.orders o where o.id = p_order_id for update;
  if v_order.id is null or v_uid is null
     or not app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only staff of the order''s store save its bill' using errcode = '42501';
  end if;
  v_manager := app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager']::public.tenant_role[]);
  if not v_order.till_bill then
    return jsonb_build_object('state', 'refused', 'refusal', 'not_till_bill', 'replayed', false, 'bill', null, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.status in ('cancelled', 'delivery_failed', 'awaiting_payment') then
    return jsonb_build_object('state', 'refused', 'refusal', 'order_closed', 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  select b.* into v_bill from public.order_till_bills b where b.order_id = v_order.id for update;
  -- the difference rule: within 1.000đ no reason (any reason or note sent is dropped), above it a reason and a note
  if abs(p_total - v_order.total) <= app.till_bill_tolerance() then
    v_reason := null;
    v_note := null;
  else
    if v_reason is null then
      return jsonb_build_object('state', 'refused', 'refusal', 'reason_required', 'replayed', false, 'difference', (p_total - v_order.total)::bigint,
        'bill', app.till_bill_json(v_order, p_at), 'order', app.order_json(v_order, 'counter', p_at));
    end if;
    if v_note is null then
      return jsonb_build_object('state', 'refused', 'refusal', 'note_required', 'replayed', false, 'difference', (p_total - v_order.total)::bigint,
        'bill', app.till_bill_json(v_order, p_at), 'order', app.order_json(v_order, 'counter', p_at));
    end if;
    if not app.till_bill_text_ok(v_note, 120) then
      return jsonb_build_object('state', 'refused', 'refusal', 'note_invalid', 'replayed', false,
        'bill', app.till_bill_json(v_order, p_at), 'order', app.order_json(v_order, 'counter', p_at));
    end if;
  end if;
  -- the photo: kept when none is sent, removed on {remove: true}, else an uploaded object of this order in its bucket
  v_bucket := app.till_bill_bucket(v_order);
  if p_photo is null or jsonb_typeof(p_photo) = 'null' then
    v_path := v_bill.photo_path;
    v_hash := v_bill.photo_hash;
  elsif p_photo ? 'remove' then
    v_path := null;
    v_hash := null;
  else
    v_path := p_photo ->> 'path';
    v_hash := p_photo ->> 'hash';
    if v_path !~ ('^' || v_order.tenant_id::text || '/' || v_order.store_id::text || '/till-bill/' || v_order.id::text || '/[a-z0-9][a-z0-9_-]{0,63}\.jpe?g$')
       or not exists (select 1 from storage.objects s where s.bucket_id = v_bucket and s.name = v_path) then
      return jsonb_build_object('state', 'refused', 'refusal', 'photo_missing', 'replayed', false,
        'bill', app.till_bill_json(v_order, p_at), 'order', app.order_json(v_order, 'counter', p_at));
    end if;
  end if;
  -- a replay: the bill already holds exactly this (a double tap, a lost answer)
  if v_bill.id is not null and v_bill.bill_no is not distinct from p_bill_no and v_bill.bill_total = p_total
     and v_bill.difference_reason is not distinct from v_reason and v_bill.difference_note is not distinct from v_note
     and v_bill.photo_path is not distinct from v_path then
    return jsonb_build_object('state', 'saved', 'refusal', null, 'replayed', true, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if coalesce(v_bill.version, 0) <> p_expected_version then
    return jsonb_build_object('state', 'conflict', 'refusal', 'conflict', 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if not v_manager and p_at >= app.till_bill_day_end(v_order.store_id, v_order.business_date) then
    return jsonb_build_object('state', 'refused', 'refusal', 'manager_required', 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  -- one number of a store's day at a time: the second of two saves of the same number reads the first
  perform pg_advisory_xact_lock(hashtextextended('fnb-till-bill-key:' || v_order.store_id::text || ':' || v_order.business_date::text || ':' || app.bill_key(p_bill_no), 0));
  select o.* into v_other from public.order_till_bills b join public.orders o on o.id = b.order_id
  where b.store_id = v_order.store_id and b.business_date = v_order.business_date and b.bill_key = app.bill_key(p_bill_no) and b.order_id <> v_order.id;
  if v_other.id is not null then
    return jsonb_build_object('state', 'refused', 'refusal', 'bill_no_taken', 'replayed', false,
      'taken_by', jsonb_build_object('order_id', v_other.id, 'display_no', app.order_display_no(v_other.order_no), 'type', v_other.order_type),
      'bill', app.till_bill_json(v_order, p_at), 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  v_new := v_bill.id is null or v_bill.bill_no is null;
  v_old := app.till_bill_values(v_bill);
  if v_bill.id is null then
    insert into public.order_till_bills (tenant_id, store_id, order_id, business_date, bill_no, bill_key, bill_total, order_total,
      difference_reason, difference_note, photo_bucket, photo_path, photo_hash, captured_by, captured_at, created_at, updated_at)
    values (v_order.tenant_id, v_order.store_id, v_order.id, v_order.business_date, p_bill_no, app.bill_key(p_bill_no), p_total, v_order.total,
      v_reason, v_note, case when v_path is not null then v_bucket end, v_path, v_hash, v_uid, p_at, p_at, p_at)
    returning * into v_bill;
  else
    update public.order_till_bills b
    set bill_no = p_bill_no,
        bill_key = app.bill_key(p_bill_no),
        bill_total = p_total,
        difference_reason = v_reason,
        difference_note = v_note,
        photo_bucket = case when v_path is not null then v_bucket end,
        photo_path = v_path,
        photo_hash = v_hash,
        photo_removed_at = case when v_path is distinct from b.photo_path then null else b.photo_removed_at end,
        captured_by = case when v_new then v_uid else b.captured_by end,
        captured_at = case when v_new then p_at else b.captured_at end,
        edited_by = case when v_new then b.edited_by else v_uid end,
        edited_at = case when v_new then b.edited_at else p_at end,
        invoice_id = case when b.bill_key is distinct from app.bill_key(p_bill_no) then null else b.invoice_id end,
        match_state = case when b.bill_key is distinct from app.bill_key(p_bill_no) or b.bill_total is distinct from p_total then 'pending' else b.match_state end,
        checked_state = case when b.bill_key is distinct from app.bill_key(p_bill_no) or b.bill_total is distinct from p_total then null else b.checked_state end,
        version = b.version + 1,
        updated_at = p_at
    where b.id = v_bill.id
    returning b.* into v_bill;
  end if;
  perform app.till_bill_log(v_bill, case when v_new then 'saved' else 'edited' end, v_uid, v_old, null, p_at);
  -- a matching invoice already synced (a late entry) links first, so a phone path that already earned it is seen; then a
  -- bill saved after the order completed (released with "Nhập sau") earns the order's stamps
  perform app.till_bill_match(v_bill.id, p_at);
  perform app.till_bill_credit(v_order.id, v_uid, p_at);
  select o.* into v_order from public.orders o where o.id = v_order.id;
  return jsonb_build_object('state', 'saved', 'refusal', null, 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
    'order', app.order_json(v_order, 'counter', p_at));
end;
$$;

comment on function app.counter_save_till_bill(uuid, text, numeric, text, text, jsonb, integer, timestamptz) is '"Lưu hóa đơn" (ADR-079): the iPOS bill of an order of the bill step: its number as printed (1 to 20 digits, leading zeros kept), its total (whole đồng), and above 1.000đ of difference with the order''s total a reason (ipos_price_stale, wrong_items, other) and a short note (1 to 120 characters on one line, no phone number); within 1.000đ the reason and note are dropped; the photo {path, hash} of an object uploaded to the path counter_till_bill_photo_path gave, {remove: true}, or null to keep the current one. Idempotent: the same values again answer saved with replayed; otherwise the version must be the bill''s (0 before the first save) or the answer is conflict with the current bill. Staff of the store save and edit until the end of the business day, then owners and managers only (manager_required). Refusals: not_till_bill, order_closed (cancelled, failed), reason_required, note_required, note_invalid (with the difference), photo_missing (another path or no uploaded object), bill_no_taken (another order of the store''s day holds the number; with that order''s number), manager_required, conflict. Every save and edit is logged with the values before and after; a bill saved after completion earns the order''s stamps; the match runs against data already synced. Answers {state saved | refused | conflict, refusal, replayed, bill, order}; owners, managers and staff of the order''s store (42501 otherwise, the same for an unknown order); 22023 for a malformed number, total, reason, photo or version';

create function app.counter_till_bill_later(p_order_id uuid, p_reason text, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_uid uuid := (select auth.uid());
  v_reason text := nullif(btrim(p_reason), '');
  v_bill public.order_till_bills;
begin
  if v_reason is null or not app.till_bill_text_ok(v_reason, 200) then
    raise exception '"Nhập sau" needs a reason of 1 to 200 characters on one line without a phone number' using errcode = '22023';
  end if;
  select o.* into v_order from public.orders o where o.id = p_order_id for update;
  if v_order.id is null or v_uid is null
     or not app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only staff of the order''s store act on it' using errcode = '42501';
  end if;
  if not v_order.till_bill then
    return jsonb_build_object('state', 'refused', 'refusal', 'not_till_bill', 'replayed', false, 'bill', null, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  select b.* into v_bill from public.order_till_bills b where b.order_id = v_order.id for update;
  if v_bill.bill_no is not null then
    return jsonb_build_object('state', 'refused', 'refusal', 'bill_saved', 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_bill.later_at is not null then
    return jsonb_build_object('state', 'released', 'refusal', null, 'replayed', true, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if not app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager']::public.tenant_role[]) then
    return jsonb_build_object('state', 'refused', 'refusal', 'manager_required', 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.status not in ('accepted', 'preparing', 'ready', 'serving') then
    return jsonb_build_object('state', 'refused', 'refusal', 'order_closed', 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
      'order', app.order_json(v_order, 'counter', p_at));
  end if;
  insert into public.order_till_bills (tenant_id, store_id, order_id, business_date, order_total, later_by, later_at, later_reason, created_at, updated_at)
  values (v_order.tenant_id, v_order.store_id, v_order.id, v_order.business_date, v_order.total, v_uid, p_at, v_reason, p_at, p_at)
  returning * into v_bill;
  perform app.till_bill_log(v_bill, 'later', v_uid, null, v_reason, p_at);
  return jsonb_build_object('state', 'released', 'refusal', null, 'replayed', false, 'bill', app.till_bill_json(v_order, p_at),
    'order', app.order_json(v_order, 'counter', p_at));
end;
$$;

comment on function app.counter_till_bill_later(uuid, text, timestamptz) is '"Nhập sau" (ADR-079): an owner or manager of the store lets an order of the bill step leave without its iPOS bill (iPOS down, a queue at the till), with a reason of 1 to 200 characters on one line without a phone number (22023 otherwise); the order keeps the chip "Chưa nhập iPOS" until a number is saved, and the nightly match lists it missing if none ever is. A second call is a replay; staff are refused manager_required; refusals not_till_bill, bill_saved (a number is already saved), order_closed (only before the order left: accepted, preparing, ready or serving). Answers {state released | refused, refusal, replayed, bill, order}; members of the order''s store (42501 otherwise, the same for an unknown order)';

-- 8. The gate and what the counter reads ---------------------------------------------------------------------------

-- counter_order_act: complete needs the bill; start takes an unpaid takeaway of the step (paid at the till)

CREATE OR REPLACE FUNCTION app.counter_order_act(p_order_id uuid, p_action text, p_expected_version integer, p_reason text DEFAULT NULL::text, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order public.orders;
  v_uid uuid := (select auth.uid());
  v_target public.order_status;
  v_code text;
  v_text text;
  v_blocked boolean := false;
begin
  if p_action is null or p_action not in ('start', 'done', 'complete', 'cancel') then
    raise exception 'an action is start, done, complete or cancel' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'an action names the version of the order it saw' using errcode = '22023';
  end if;
  select o.* into v_order from public.orders o where o.id = p_order_id for update;
  if v_order.id is null or v_uid is null
     or not app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only staff of the order''s store act on it' using errcode = '42501';
  end if;
  if p_action = 'cancel' then
    v_code := split_part(coalesce(p_reason, ''), ':', 1);
    v_text := nullif(btrim(substring(coalesce(p_reason, '') from position(':' in coalesce(p_reason, '')) + 1)), '');
    if position(':' in coalesce(p_reason, '')) = 0 then
      v_text := null;
    end if;
    if not (v_code = any (app.order_cancel_reasons())) or (v_code = 'other' and v_text is null)
       or (v_text is not null and (char_length(v_text) > 200 or v_text ~ '[[:cntrl:]]'))
       or (v_code = 'outside_delivery_area' and v_order.order_type <> 'delivery') then
      raise exception 'a cancellation names its reason (%; outside_delivery_area for a delivery), other with a text: other:<text>', array_to_string(app.order_cancel_reasons(), ', ') using errcode = '22023';
    end if;
  end if;
  v_target := case p_action
    when 'start' then 'preparing'
    when 'done' then case v_order.order_type when 'table' then 'serving' else 'ready' end
    when 'complete' then 'completed'
    when 'cancel' then 'cancelled'
  end;
  if v_order.status = v_target then
    return jsonb_build_object('state', 'ok', 'refusal', null, 'replayed', true, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.version <> p_expected_version then
    return jsonb_build_object('state', 'conflict', 'refusal', 'conflict', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if not (
    (p_action = 'start' and v_order.status = 'accepted')
    or (p_action = 'done' and v_order.status = 'preparing')
    or (p_action = 'complete' and v_order.status in ('ready', 'serving') and v_order.order_type <> 'delivery')
    or (p_action = 'cancel' and v_order.status in ('awaiting_payment', 'accepted'))
  ) then
    return jsonb_build_object('state', 'refused', 'refusal', case v_order.status
        when 'cancelled' then 'already_cancelled' when 'completed' then 'already_completed' when 'delivery_failed' then 'already_failed' else 'not_allowed' end,
      'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  -- the iPOS bill step (ADR-079): "Hoàn thành" needs the bill saved or released by a manager; the money taken at the till
  -- belongs to iPOS, so an order holding it is not cancelled here (the payment is undone first and the bill voided on iPOS)
  if p_action = 'complete' and v_order.till_bill and not app.till_bill_released(v_order.id) then
    return jsonb_build_object('state', 'refused', 'refusal', 'till_bill_required', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if p_action = 'cancel' and v_order.till_bill
     and exists (select 1 from public.order_payments p where p.order_id = v_order.id and p.status = 'succeeded' and p.settled_in = 'till') then
    return jsonb_build_object('state', 'refused', 'refusal', 'till_payment_recorded', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  -- a takeaway of the bill step is paid at the till when it is picked up, so it is started unpaid
  if (p_action = 'complete' and v_order.payment_status <> 'paid')
     or (p_action = 'start' and v_order.order_type = 'takeaway' and v_order.payment_status <> 'paid' and not v_order.till_bill) then
    return jsonb_build_object('state', 'refused', 'refusal', 'payment_required', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  v_order := app.order_move(v_order, v_target, p_action, 'staff', v_uid, v_code, v_text, p_at);
  if p_action = 'cancel' and v_code = 'suspected_prank' then
    v_blocked := app.order_block_if_pranks(v_order, p_at);
  end if;
  return jsonb_build_object('state', 'ok', 'refusal', null, 'replayed', false, 'customer_blocked', v_blocked, 'order', app.order_json(v_order, 'counter', p_at));
end;
$function$

;

-- counter_delivery_act: out_for_delivery needs the bill

CREATE OR REPLACE FUNCTION app.counter_delivery_act(p_order_id uuid, p_action text, p_expected_version integer, p_reason text DEFAULT NULL::text, p_shipper uuid DEFAULT NULL::uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order public.orders;
  v_uid uuid := (select auth.uid());
  v_target public.order_status;
  v_code text;
  v_text text;
  v_shipper public.staff_roster;
begin
  if p_action is null or p_action not in ('out_for_delivery', 'delivered', 'delivery_failed') then
    raise exception 'a delivery action is out_for_delivery, delivered or delivery_failed' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'an action names the version of the order it saw' using errcode = '22023';
  end if;
  if p_action = 'delivery_failed' then
    v_code := split_part(coalesce(p_reason, ''), ':', 1);
    v_text := case when position(':' in coalesce(p_reason, '')) > 0
      then nullif(btrim(substring(p_reason from position(':' in p_reason) + 1)), '') end;
    -- the text is the shipper's words for the counter: one short line, never the address or a phone number
    if not (v_code = any (app.delivery_failure_reasons())) or (v_code = 'other' and v_text is null)
       or (v_text is not null and (char_length(v_text) > 100 or v_text ~ '[[:cntrl:]]' or v_text ~ '([0-9][^0-9]?){9,}')) then
      raise exception 'a failed delivery names its reason (%), other with a text of at most 100 characters without a phone number: other:<text>',
        array_to_string(app.delivery_failure_reasons(), ', ') using errcode = '22023';
    end if;
  elsif p_reason is not null then
    raise exception 'only a failed delivery takes a reason' using errcode = '22023';
  end if;
  if p_shipper is not null and p_action <> 'out_for_delivery' then
    raise exception 'only out_for_delivery names a shipper' using errcode = '22023';
  end if;
  select o.* into v_order from public.orders o where o.id = p_order_id for update;
  if v_order.id is null or v_uid is null
     or not app.has_store_scope(v_order.tenant_id, v_order.store_id, array['owner', 'manager', 'staff']::public.tenant_role[]) then
    raise exception 'only staff of the order''s store act on it' using errcode = '42501';
  end if;
  if v_order.order_type <> 'delivery' then
    return jsonb_build_object('state', 'refused', 'refusal', 'not_delivery', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  v_target := case p_action when 'out_for_delivery' then 'out_for_delivery' when 'delivered' then 'completed' else 'delivery_failed' end;
  if v_order.status = v_target then
    return jsonb_build_object('state', 'ok', 'refusal', null, 'replayed', true, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if v_order.version <> p_expected_version then
    return jsonb_build_object('state', 'conflict', 'refusal', 'conflict', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if not (
    (p_action = 'out_for_delivery' and v_order.status = 'ready')
    or (p_action in ('delivered', 'delivery_failed') and v_order.status = 'out_for_delivery')
  ) then
    return jsonb_build_object('state', 'refused', 'refusal', case v_order.status
        when 'cancelled' then 'already_cancelled' when 'completed' then 'already_completed' when 'delivery_failed' then 'already_failed' else 'not_allowed' end,
      'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  -- the iPOS bill step (ADR-079): "Bắt đầu giao" needs the bill saved or released by a manager; money taken at the door
  -- for iPOS is not handed back here (the payment is undone first and the bill voided on iPOS)
  if p_action = 'out_for_delivery' and v_order.till_bill and not app.till_bill_released(v_order.id) then
    return jsonb_build_object('state', 'refused', 'refusal', 'till_bill_required', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if p_action = 'delivery_failed' and v_order.till_bill
     and exists (select 1 from public.order_payments p where p.order_id = v_order.id and p.status = 'succeeded' and p.settled_in = 'till') then
    return jsonb_build_object('state', 'refused', 'refusal', 'till_payment_recorded', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if p_action = 'delivered' and v_order.payment_status not in ('paid', 'partially_refunded') then
    return jsonb_build_object('state', 'refused', 'refusal', 'payment_required', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  -- a transfer still open could land after the failure: the counter waits for it or for the code to lapse first
  if p_action = 'delivery_failed' and exists (select 1 from public.order_payments p where p.order_id = v_order.id and p.status = 'pending') then
    return jsonb_build_object('state', 'refused', 'refusal', 'payment_pending', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
  end if;
  if p_action = 'out_for_delivery' then
    if p_shipper is not null then
      select r.* into v_shipper from public.staff_roster r
      where r.id = p_shipper and r.tenant_id = v_order.tenant_id and r.status = 'active'
        and (r.store_ids is null or v_order.store_id = any (r.store_ids));
      if v_shipper.id is null then
        return jsonb_build_object('state', 'refused', 'refusal', 'shipper_unknown', 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
      end if;
    else
      select r.* into v_shipper from public.staff_roster r
      where r.tenant_id = v_order.tenant_id and r.user_id = v_uid and r.status = 'active';
    end if;
  end if;
  v_order := app.order_move(v_order, v_target, p_action, 'staff', v_uid, v_code, v_text, p_at);
  -- a refund made while the order was on its way ran before any stamp was earned: take back now what it covers
  -- (app.stamps_on_refund counts what earlier reversals took, so running it again changes nothing)
  if p_action = 'delivered' and v_order.payment_status = 'partially_refunded' then
    perform app.stamps_on_refund(v_order, p_at);
  end if;
  if p_action = 'out_for_delivery' and v_shipper.id is not null then
    update public.orders o set delivery_shipper_id = v_shipper.id where o.id = v_order.id returning o.* into v_order;
  end if;
  return jsonb_build_object('state', 'ok', 'refusal', null, 'replayed', false, 'order', app.order_json(v_order, 'counter', p_at));
end;
$function$

;

-- order_json: the counter's orders carry their bill

CREATE OR REPLACE FUNCTION app.order_json(p_order orders, p_for text, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'id', p_order.id,
    'order_no', p_order.order_no,
    'display_no', app.order_display_no(p_order.order_no),
    'business_date', to_char(p_order.business_date, 'YYYY-MM-DD'),
    'source', p_order.source,
    'type', p_order.order_type,
    'table', case when p_order.table_label is not null then jsonb_build_object('id', case when p_for = 'counter' then p_order.table_id end, 'label', p_order.table_label) end,
    'pickup_at', p_order.pickup_at,
    'start_at', app.order_start_at(p_order),
    'scheduled', p_order.status = 'accepted' and coalesce(app.order_start_at(p_order) > p_at, false),
    'status', p_order.status,
    'payment_status', p_order.payment_status,
    'payment_method', p_order.payment_method,
    'version', p_order.version,
    'subtotal', p_order.subtotal::bigint,
    'delivery_fee', p_order.delivery_fee::bigint,
    'discount_amount', p_order.discount_amount::bigint,
    'offer', case when p_order.discount_amount > 0 or p_order.voucher_id is not null then jsonb_build_object(
      'kind', case when p_order.discount_name is not null or p_order.voucher_id is not null then 'voucher' else 'reward' end,
      'name', coalesce(p_order.discount_name, (select s.reward_name from app.stamp_settings(p_order.brand_id) s)),
      'amount', p_order.discount_amount::bigint) end,
    'total', p_order.total::bigint,
    'note', p_order.note,
    'placed_at', p_order.placed_at,
    'payment_due_at', p_order.payment_due_at,
    'accepted_at', p_order.accepted_at,
    'preparing_at', p_order.preparing_at,
    'done_at', p_order.done_at,
    'completed_at', p_order.completed_at,
    'paid_at', p_order.paid_at,
    'cancelled_at', p_order.cancelled_at,
    'cancel_reason', p_order.cancel_reason,
    'ready_estimate_at', app.order_ready_estimate(p_order),
    'delivery', app.order_delivery_json(p_order, p_for, p_at),
    'delivery_contact', case when p_for = 'customer' then app.delivery_contact_json(p_order, 'customer', p_at) end,
    'member_attached', case when p_for = 'counter' then p_order.member_login_id is not null end,
    'late', p_for = 'counter' and p_order.status in ('accepted', 'preparing')
      and greatest(p_order.accepted_at, coalesce(app.order_start_at(p_order), p_order.accepted_at)) <= p_at - make_interval(mins => coalesce(
        (select s.late_order_minutes from public.store_ordering_settings s where s.store_id = p_order.store_id), 10)),
    -- the iPOS bill step (ADR-079): whether the order is rung up on iPOS, and for the counter its bill (the chip)
    'till_bill_required', p_order.till_bill,
    'till_bill', case when p_for = 'counter' then app.till_bill_json(p_order, p_at) end,
    'lines', app.order_lines_json(p_order.id)
  );
$function$

;

-- counter_board: counts the open orders of the step still without a bill

CREATE OR REPLACE FUNCTION app.counter_board(p_store_id uuid, p_cursor bigint DEFAULT 0, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_store public.stores := app.counter_store(p_store_id, array['owner', 'manager', 'staff']::public.tenant_role[]);
  v_today date := app.store_business_date(p_store_id, p_at);
  v_cursor bigint := greatest(coalesce(p_cursor, 0), 0);
begin
  insert into app.ordering_presence as p (store_id, user_id, seen_at)
  values (v_store.id, (select auth.uid()), p_at)
  on conflict (store_id, user_id) do update set seen_at = greatest(p.seen_at, excluded.seen_at);
  return jsonb_build_object(
    'store_id', v_store.id,
    'business_date', to_char(v_today, 'YYYY-MM-DD'),
    'ordering', app.ordering_state(v_store.id, null, p_at),
    'cursor', greatest(v_cursor, coalesce((select max(o.change_seq) from public.orders o where o.store_id = v_store.id), 0)),
    'counts', (
      select jsonb_build_object(
        'accepted', count(*) filter (where o.status = 'accepted'),
        'scheduled', count(*) filter (where o.status = 'accepted' and coalesce(app.order_start_at(o) > p_at, false)),
        'preparing', count(*) filter (where o.status = 'preparing'),
        'ready', count(*) filter (where o.status = 'ready'),
        'serving', count(*) filter (where o.status = 'serving'),
        'out_for_delivery', count(*) filter (where o.status = 'out_for_delivery'),
        'unpaid', count(*) filter (where o.payment_status = 'unpaid' and o.status in ('accepted', 'preparing', 'ready', 'serving', 'out_for_delivery')),
        'completed_today', count(*) filter (where o.status = 'completed' and o.business_date = v_today),
        'cancelled_today', count(*) filter (where o.status = 'cancelled' and o.business_date = v_today and o.order_no is not null),
        'delivery_failed_today', count(*) filter (where o.status = 'delivery_failed' and o.business_date = v_today),
        -- open orders of the iPOS bill step without a saved number ("Chưa nhập iPOS"), those released by "Nhập sau" too
        'till_bill_missing', count(*) filter (where o.till_bill and o.status in ('accepted', 'preparing', 'ready', 'serving', 'out_for_delivery')
          and not exists (select 1 from public.order_till_bills b where b.order_id = o.id and b.bill_no is not null))
      )
      from public.orders o
      where o.store_id = v_store.id
        and (o.status in ('accepted', 'preparing', 'ready', 'serving', 'out_for_delivery') or o.business_date = v_today)
    ),
    'orders', coalesce((
      select jsonb_agg(app.order_json(o, 'counter', p_at) order by o.change_seq)
      from (
        select o.* from public.orders o
        where o.store_id = v_store.id
          and o.change_seq > v_cursor
          and o.status <> 'awaiting_payment'
          and not (o.status = 'cancelled' and o.order_no is null)
          and (o.status in ('accepted', 'preparing', 'ready', 'serving', 'out_for_delivery') or o.business_date = v_today)
        order by o.change_seq
        limit 200
      ) o
    ), '[]'::jsonb),
    'calls', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'table_id', c.table_id, 'label', t.label, 'area', t.area, 'called_at', c.created_at) order by c.created_at)
      from public.table_calls c join public.store_tables t on t.id = c.table_id
      where c.store_id = v_store.id and c.acknowledged_at is null
    ), '[]'::jsonb)
  );
end;
$function$

;

-- customer_order: the stamps of an order of the step

CREATE OR REPLACE FUNCTION app.customer_order(p_order_id uuid, p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_login app.customer_logins := app.customer_session();
  v_order public.orders;
begin
  select o.* into v_order from public.orders o where o.id = p_order_id and o.customer_login_id = v_login.id;
  if v_order.id is null then
    return jsonb_build_object('state', 'refused', 'refusal', 'unknown_order', 'order', null);
  end if;
  return jsonb_build_object('state', 'ok', 'refusal', null,
    'order', app.order_json(v_order, 'customer', p_at) || jsonb_build_object('timeline', app.order_timeline(v_order.id, 'customer'), 'money', app.order_money_json(v_order.id, 'customer'),
      -- the iPOS bill step (ADR-079): the order's stamps on the one card, the phone programme; null for another order
      'stamps', app.till_bill_stamps_json(v_order)));
end;
$function$

;

-- order_timeline: customers never see the bill's steps

CREATE OR REPLACE FUNCTION app.order_timeline(p_order_id uuid, p_for text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
    'kind', e.kind, 'action', e.action, 'from', e.from_state, 'to', e.to_state, 'actor', e.actor_kind,
    'actor_user_id', case when p_for = 'counter' then e.actor_user_id end,
    'reason_code', e.reason_code, 'reason_text', case when p_for = 'counter' then e.reason_text end,
    'amount', e.amount::bigint, 'at', e.occurred_at
  ) order by e.id), '[]'::jsonb)
  from public.order_events e
  where e.order_id = p_order_id
    and (p_for = 'counter' or e.kind <> 'till');
$function$

;

-- 9. Completion: one card, no native invoice ---------------------------------------------------------------------

-- order_after_completion

CREATE OR REPLACE FUNCTION app.order_after_completion(p_order orders, p_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- an order of the iPOS bill step (ADR-079): its sale is the iPOS invoice the sync brings, so it writes no native
  -- invoice; its stamps are the phone programme's, credited from its bill, never the Zalo-account card's
  if p_order.till_bill then
    perform app.vouchers_on_completion(p_order, p_at);
    perform app.till_bill_credit(p_order.id, null, p_at);
    return;
  end if;
  perform app.stamps_on_completion(p_order, p_at);
  perform app.vouchers_on_completion(p_order, p_at);
  perform app.native_order_invoice(p_order.id, p_at);
end;
$function$

;

-- order_after_refund

CREATE OR REPLACE FUNCTION app.order_after_refund(p_order orders, p_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- an order of the iPOS bill step holds no app money to refund (counter_refund refuses it) and has no native invoice
  if p_order.till_bill then
    return;
  end if;
  perform app.stamps_on_refund(p_order, p_at);
  perform app.native_order_refunded(p_order, p_at);
end;
$function$

;

-- 10. The bill photos in the private bucket: written by staff of the order's store, read by its owners and managers,
-- deleted after 30 days by the photo retention job (fnb photos purge: app.expired_ops_photos, then app.mark_removed_ops_photos)

-- ops_photo_object

CREATE OR REPLACE FUNCTION app.ops_photo_object(p_name text)
 RETURNS TABLE(tenant_id uuid, store_id uuid, kind text, parent_id uuid)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select m[1]::uuid, m[2]::uuid, m[3], m[4]::uuid
  from regexp_match(
    p_name,
    '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/(run|incident|till-bill)/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[a-z0-9][a-z0-9_-]{0,63}\.jpe?g$'
  ) as m
  where m is not null;
$function$

;

-- ops_photo_readable

CREATE OR REPLACE FUNCTION app.ops_photo_readable(p_bucket_id text, p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from app.ops_photo_object(p_name) p
    join public.checklist_runs r
      on p.kind = 'run'
     and r.id = p.parent_id
     and r.tenant_id = p.tenant_id
     and r.store_id = p.store_id
     and r.photo_bucket = p_bucket_id
    where app.ops_can_manage(r.tenant_id, r.store_id)
       or (r.created_by = (select auth.uid()) and app.ops_can_write_own(r.tenant_id, r.store_id))
  )
  or exists (
    select 1
    from app.ops_photo_object(p_name) p
    join public.incidents i
      on p.kind = 'incident'
     and i.id = p.parent_id
     and i.tenant_id = p.tenant_id
     and i.store_id = p.store_id
     and i.photo_bucket = p_bucket_id
    where app.ops_can_manage(i.tenant_id, i.store_id)
       or (i.created_by = (select auth.uid()) and app.ops_can_write_own(i.tenant_id, i.store_id))
  )
  -- a bill photo (ADR-079): the owners and managers of the order's store only, through short signed links
  or exists (
    select 1
    from app.ops_photo_object(p_name) p
    join public.orders o
      on p.kind = 'till-bill'
     and o.id = p.parent_id
     and o.tenant_id = p.tenant_id
     and o.store_id = p.store_id
    join public.brands b on b.id = o.brand_id and p_bucket_id = 'ops-' || b.brand_key
    where o.till_bill
      and app.ops_can_manage(o.tenant_id, o.store_id)
  );
$function$

;

-- ops_photo_writable

CREATE OR REPLACE FUNCTION app.ops_photo_writable(p_bucket_id text, p_name text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from app.ops_photo_object(p_name) p
    join public.checklist_runs r
      on p.kind = 'run'
     and r.id = p.parent_id
     and r.tenant_id = p.tenant_id
     and r.store_id = p.store_id
     and r.photo_bucket = p_bucket_id
    where r.status = 'open'
      and r.created_by = (select auth.uid())
      and app.ops_can_write_own(r.tenant_id, r.store_id)
  )
  or exists (
    select 1
    from app.ops_photo_object(p_name) p
    join public.incidents i
      on p.kind = 'incident'
     and i.id = p.parent_id
     and i.tenant_id = p.tenant_id
     and i.store_id = p.store_id
     and i.photo_bucket = p_bucket_id
    where i.status = 'open'
      and i.created_by = (select auth.uid())
      and app.ops_can_write_own(i.tenant_id, i.store_id)
  )
  -- a bill photo (ADR-079): staff of the order's store, into its folder in its brand's bucket, while the order may
  -- still be billed (not cancelled, failed or awaiting an online payment)
  or exists (
    select 1
    from app.ops_photo_object(p_name) p
    join public.orders o
      on p.kind = 'till-bill'
     and o.id = p.parent_id
     and o.tenant_id = p.tenant_id
     and o.store_id = p.store_id
    join public.brands b on b.id = o.brand_id and p_bucket_id = 'ops-' || b.brand_key
    where o.till_bill
      and o.status not in ('cancelled', 'delivery_failed', 'awaiting_payment')
      and app.ops_can_write_own(o.tenant_id, o.store_id)
  );
$function$

;

-- expired_ops_photos

CREATE OR REPLACE FUNCTION app.expired_ops_photos(p_at timestamp with time zone DEFAULT now(), p_limit integer DEFAULT 500)
 RETURNS TABLE(bucket_id text, name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select o.bucket_id, o.name
  from storage.objects o
  left join lateral app.ops_photo_object(o.name) p on true
  left join public.tenants t on t.id = p.tenant_id
  where left(o.bucket_id, 4) = 'ops-'
    -- a bill photo is kept 30 days (ADR-079), whatever the tenant's retention of operations photos
    and o.created_at < p_at - make_interval(days => case when p.kind = 'till-bill' then 30 else coalesce(t.ops_photo_retention_days, 90)::integer end)
  order by o.created_at, o.bucket_id, o.name
  limit greatest(least(coalesce(p_limit, 500), 1000), 1);
$function$

;

-- mark_removed_ops_photos

CREATE OR REPLACE FUNCTION app.mark_removed_ops_photos(p_at timestamp with time zone DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_marked integer;
  v_reports integer;
  v_bills integer;
begin
  update public.checklist_answers a
  set photo_removed_at = p_at
  from public.checklist_runs r
  where r.id = a.run_id
    and a.photo_path is not null
    and a.photo_removed_at is null
    and not exists (
      select 1 from storage.objects o where o.bucket_id = r.photo_bucket and o.name = a.photo_path
    );
  get diagnostics v_marked = row_count;
  update public.incidents i
  set photo_removed_at = p_at
  where cardinality(i.photo_paths) > 0
    and i.photo_removed_at is null
    and not exists (
      select 1 from storage.objects o where o.bucket_id = i.photo_bucket and o.name = any (i.photo_paths)
    );
  get diagnostics v_reports = row_count;
  -- the bill photos of the iPOS bill step (ADR-079): the path stays, the photo is marked gone
  update public.order_till_bills b
  set photo_removed_at = p_at
  where b.photo_path is not null
    and b.photo_removed_at is null
    and not exists (
      select 1 from storage.objects o where o.bucket_id = b.photo_bucket and o.name = b.photo_path
    );
  get diagnostics v_bills = row_count;
  return v_marked + v_reports + v_bills;
end;
$function$

;

comment on function app.mark_removed_ops_photos(timestamptz) is 'housekeeping: sets the photo-removed marker on every checklist answer, report and iPOS bill whose photo object is gone from its bucket and returns how many rows it marked; the path stays';
comment on function app.expired_ops_photos(timestamptz, integer) is 'housekeeping: up to p_limit (at most 1000) objects of the ops- buckets older than their tenant''s ops_photo_retention_days (90 for a path naming no tenant), and the iPOS bill photos (kind till-bill) older than 30 days, oldest first; the job removes them through the Storage API, which also deletes the files, and then calls app.mark_removed_ops_photos';
comment on function app.ops_photo_object(text) is 'parses an operations photo''s object name <tenant>/<store>/<run|incident|till-bill>/<parent id>/<name>.jpg into its parts; no row for any other name';
comment on function app.ops_photo_readable(text, text) is 'storage policy helper: whether the caller may read an operations photo: a run or report of that tenant and store whose bucket it is in, by a manager of the store or the run''s actor or the reporter still working there; an iPOS bill photo (till-bill, ADR-079) of an order of the bill step in its brand''s bucket, by the owners and managers of the order''s store only; staff never read another member''s photos';
comment on function app.ops_photo_writable(text, text) is 'storage policy helper: whether the caller may upload an operations photo: only into the path of their own open run, or of their own report while it is unacknowledged, in its bucket; or, for the iPOS bill step (ADR-079), into the folder of an order of the step of their store (owners, managers, staff) in its brand''s bucket while the order is not cancelled, failed or awaiting an online payment';

-- 11. Comments of the audited functions, the public wrappers and the grants ------------------------------------------

comment on function app.ordering_state(uuid, text, timestamptz) is 'whether a store takes orders of a type (any type when null) at an instant, with the first reason that holds it (native-till.md section 2, ADR-079): ordering_off (no settings, a store neither native nor of the iPOS bill step (app.ordering_live), not enabled or the type not offered), hours_unknown, closed_today (a closure covers the business date; its reason), paused, closed_now (opens_at), last_orders_passed (from closing less last_order_minutes), no_staff_online (presence required and no counter poll in 180 seconds), busy (accepted orders not started and due, a takeaway booked for later excluded, reach max_waiting_orders); accepting when none holds; with till_mode, till_bill (off or required), the order types and the payment methods (counter only for a store of the bill step)';
comment on function app.delivery_offered(uuid) is 'whether a store offers delivery: it runs orders (native, or iPOS with the bill step: app.ordering_live), ordering is enabled, delivery is among its order types, the counter method is offered (a delivery is paid at the door) and at least one zone is active';
comment on function app.set_store_till_mode(uuid, text) is 'switches a store between ipos (the POS is the till) and native (this platform is the till), creating its settings row when there is none; switching to native turns the iPOS bill step off (ADR-079); switching to ipos is refused while the store has open orders; an owner with every store';
comment on function app.order_after_completion(public.orders, timestamptz) is 'the completion hook: the native card''s stamps, the voucher used and the native sales fact; for an order of the iPOS bill step (ADR-079) only the voucher and the phone programme''s stamps from its bill (app.till_bill_credit): its sale is the iPOS invoice';
comment on function app.order_after_refund(public.orders, timestamptz) is 'the refund hook: the native card''s stamps back and the native invoice adjusted; nothing for an order of the iPOS bill step, which holds no app money';
comment on function app.order_timeline(uuid, text) is 'an order''s events in order: kind, action, from, to, actor kind, reason code, amount and time; the counter also reads who acted and the reason text, and the iPOS bill''s steps (kind till, ADR-079), which the customer never sees';

create function public.set_store_till_bill(p_store uuid, p_mode text, p_source text default null)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.set_store_till_bill(p_store, p_mode, p_source); $$;
comment on function public.set_store_till_bill(uuid, text, text) is 'RPC: app.set_store_till_bill';

create function public.counter_save_till_bill(p_order uuid, p_bill_no text, p_total numeric, p_reason text default null, p_note text default null,
  p_photo jsonb default null, p_expected_version integer default 0)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.counter_save_till_bill(p_order, p_bill_no, p_total, p_reason, p_note, p_photo, p_expected_version, now()); $$;
comment on function public.counter_save_till_bill(uuid, text, numeric, text, text, jsonb, integer) is 'RPC for the counter web app: app.counter_save_till_bill at the current time';

create function public.counter_till_bill_photo_path(p_order uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.counter_till_bill_photo_path(p_order, now()); $$;
comment on function public.counter_till_bill_photo_path(uuid) is 'RPC for the counter web app: app.counter_till_bill_photo_path';

create function public.counter_till_bill_later(p_order uuid, p_reason text)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.counter_till_bill_later(p_order, p_reason, now()); $$;
comment on function public.counter_till_bill_later(uuid, text) is 'RPC for the counter web app: app.counter_till_bill_later at the current time';

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in ('ordering_live', 'store_till_bill_required', 'store_runs_orders', 'set_store_till_bill', 'set_store_till_mode', 'ordering_state',
        'customer_menu', 'customer_menu_version', 'delivery_offered', 'orders_till_bill_flag', 'till_bill_tolerance', 'till_bill_no_valid',
        'keep_till_bill_events', 'refuse_till_bill_events_truncate', 'customer_place_order', 'till_bill_day_end', 'till_bill_released',
        'till_bill_values', 'till_bill_log', 'till_bill_stamps_json', 'till_bill_json', 'till_bill_credit', 'till_bill_day_synced', 'till_bill_match',
        'till_bill_photo_name', 'till_bill_bucket', 'counter_till_bill_photo_path', 'counter_save_till_bill', 'counter_till_bill_later',
        'counter_order_act', 'counter_delivery_act', 'order_json', 'counter_board', 'customer_order', 'order_timeline', 'order_after_completion',
        'order_after_refund', 'expired_ops_photos', 'mark_removed_ops_photos')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;

-- the CHECK helpers of the bill's table run for every writer of it; like the house's other CHECK helpers they keep no
-- PUBLIC or anon execute
revoke all on function app.till_bill_text_ok(text, integer) from public, anon;
grant execute on function app.till_bill_text_ok(text, integer) to authenticated, service_role;
revoke all on function app.till_bill_no_valid(text) from anon;
grant execute on function app.till_bill_no_valid(text) to authenticated, service_role;

-- the photo jobs of the service role keep their execute
grant execute on function app.expired_ops_photos(timestamptz, integer), app.mark_removed_ops_photos(timestamptz) to service_role;

revoke all on function public.set_store_till_bill(uuid, text, text), public.counter_save_till_bill(uuid, text, numeric, text, text, jsonb, integer),
  public.counter_till_bill_photo_path(uuid), public.counter_till_bill_later(uuid, text) from public, anon, service_role;
grant execute on function public.set_store_till_bill(uuid, text, text), public.counter_save_till_bill(uuid, text, numeric, text, text, jsonb, integer),
  public.counter_till_bill_photo_path(uuid), public.counter_till_bill_later(uuid, text) to authenticated;

