-- C13 "Ưu đãi của tôi" (`/uu-dai`; the owner's plan, phase 2: "Ưu đãi và mã giảm (C13, S13)"; GA-067 to GA-070; ADR-074):
-- the offers a native brand gives its customers' Zalo logins, the promo codes that issue them, and their weekly time
-- windows.
--
-- The offer catalogue stays public.coupons, the table the web's reward editor and S13 manage, with its approval rule
-- (app.guard_coupon_terms: only an owner with every store approves; a manager's edit of approved terms goes back to
-- draft) and its legal discount cap. A coupon now belongs either to a loyalty programme (the phone memberships, bought
-- with stamps or points and redeemed at the POS through a rail, as before) or to a brand of the native till: a native
-- offer costs nothing, names the brand's menu items it gives or discounts, may carry a percent-off cap
-- (reward_max_amount) and a weekly window (days, from, to on the store's wall clock), and needs no POS rail.
--
-- A native offer reaches a customer as a voucher (public.offer_vouchers): one row per Zalo login and issue, available,
-- held by an open order, used by a completed one, or void; it expires at the end of its last day (valid_days after the
-- issue, never past the offer's valid_until). The first issuer is a promo code (public.promo_codes): stored as an HMAC
-- under the tenant's secret key, never as text, with a valid window, a total limit and a limit per login;
-- customer_claim_code issues the voucher, and its misses count towards the guessing lock of app.code_attempts (10 a
-- login, 1,000 a tenant in 15 minutes, then 15 minutes locked). Unknown, expired, used-up and foreign codes answer
-- alike. customer_offers lists the login's vouchers and the stamp card's rewards for C13. Applying a voucher to an order
-- is migration voucher_orders.

-- 1. Rate limit of the claim --------------------------------------------------------------------------------------------

alter table app.code_attempt_policies drop constraint code_attempt_policies_endpoint_check;
alter table app.code_attempt_policies add constraint code_attempt_policies_endpoint_check check (endpoint in (
  'staff_verify_redemption', 'staff_member_lookup', 'loyalty_member_lookup', 'customer_redeem', 'staff_submit_bill', 'customer_counter_claim',
  'customer_table', 'customer_call_staff', 'customer_place_order', 'request_app', 'request_website', 'staff_clock_in', 'counter_member_lookup',
  'customer_stamp_code', 'customer_invoice_request', 'customer_change_pickup', 'customer_inbox_read', 'customer_marketing', 'customer_claim_code'
));
insert into app.code_attempt_policies (endpoint, counts, caller_max, scope_max, window_length, lockout)
values ('customer_claim_code', 'misses', 10, 1000, interval '15 minutes', interval '15 minutes');

-- 2. Native offers in the catalogue -------------------------------------------------------------------------------------

create function app.coupon_window_days_valid(p_days smallint[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_days is null or (
    cardinality(p_days) between 1 and 7
    and array_position(p_days, null) is null
    and (select bool_and(d between 1 and 7) and count(distinct d) = count(*) from unnest(p_days) as u (d))
  );
$$;

comment on function app.coupon_window_days_valid(smallint[]) is 'whether a weekly window''s days are 1 to 7 distinct ISO weekdays (1 Monday … 7 Sunday), or null';

alter table public.coupons
  alter column programme_id drop not null,
  add column brand_id uuid,
  add column reward_menu_item_ids uuid[],
  add column excluded_menu_item_ids uuid[] not null default '{}',
  add column reward_max_amount numeric(14, 2),
  add column window_days smallint[],
  add column window_from time,
  add column window_to time,
  add constraint coupons_tenant_id_brand_id_fkey foreign key (tenant_id, brand_id) references public.brands (tenant_id, id) on delete cascade,
  drop constraint coupons_check,
  add constraint coupons_owner_check check ((programme_id is null) <> (brand_id is null)),
  add constraint coupons_cost_check check (
    case when programme_id is not null then cost_stamps > 0 or cost_points > 0 else cost_stamps = 0 and cost_points = 0 end
  ),
  add constraint coupons_item_source_check check (
    case when brand_id is null
      then reward_menu_item_ids is null and cardinality(excluded_menu_item_ids) = 0
      else reward_item_external_ids is null and cardinality(excluded_item_external_ids) = 0
    end
  ),
  add constraint coupons_menu_items_check check (
    (reward_menu_item_ids is null or (cardinality(reward_menu_item_ids) between 1 and 50 and array_position(reward_menu_item_ids, null) is null))
    and cardinality(excluded_menu_item_ids) <= 100 and array_position(excluded_menu_item_ids, null) is null
  ),
  add constraint coupons_native_gift_check check (brand_id is null or reward_kind not in ('free_item', 'free_upgrade') or reward_menu_item_ids is not null),
  add constraint coupons_native_amounts_check check (
    brand_id is null or (min_bill_amount = trunc(min_bill_amount) and coalesce(reward_amount = trunc(reward_amount), true)
      and coalesce(reward_max_amount = trunc(reward_max_amount), true))
  ),
  add constraint coupons_reward_max_amount_check check (
    reward_max_amount is null or (reward_kind = 'percent_off' and reward_max_amount > 0 and reward_max_amount <= 100000000)
  ),
  add constraint coupons_window_check check (
    (window_days is null and window_from is null and window_to is null)
    or (window_days is not null and window_from is not null and window_to is not null and window_from < window_to
        and app.coupon_window_days_valid(window_days))
  );

create unique index coupons_brand_reward_key on public.coupons (brand_id, reward_key) where brand_id is not null;
create index coupons_brand_idx on public.coupons (tenant_id, brand_id) where brand_id is not null;

comment on column public.coupons.programme_id is 'the loyalty programme of a reward bought with stamps or points (redeemed at the POS through a rail); null for an offer of the native till, which names its brand instead';
comment on column public.coupons.brand_id is 'the native brand whose customers'' Zalo logins receive the offer as vouchers (C13; ADR-074); null for a loyalty programme''s reward';
comment on column public.coupons.reward_menu_item_ids is 'a native offer: the brand''s menu items it gives (free_item, free_upgrade) or discounts (percent_off, amount_off); null for the whole order';
comment on column public.coupons.excluded_menu_item_ids is 'a native offer: the brand''s menu items it never discounts';
comment on column public.coupons.reward_max_amount is 'the most a percent_off reward takes off, in whole đồng; null for no cap';
comment on column public.coupons.window_days is 'the weekly window (GA-069): the ISO weekdays (1 Monday … 7 Sunday) of the store''s wall clock on which the offer applies; null for every day and hour';
comment on column public.coupons.window_from is 'the weekly window: the first minute it applies on the store''s wall clock (inclusive)';
comment on column public.coupons.window_to is 'the weekly window: when it stops applying on the store''s wall clock (exclusive), after window_from on the same day';

create or replace function app.guard_coupon()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_missing uuid[];
begin
  -- a native offer is redeemed in our own orders, so it needs no POS discount entry
  if new.active and new.brand_id is null then
    v_missing := app.coupon_unmapped_stores(new.tenant_id, new.reward_key, new.store_ids);
    if cardinality(v_missing) > 0 or (new.store_ids is null and not exists (select 1 from public.stores s where s.tenant_id = new.tenant_id and s.active)) then
      raise exception 'a reward is active only when every store in its scope maps it to a POS discount or 0-price line with an e-invoice display (coupon_rail_rewards)' using errcode = '22023';
    end if;
  end if;
  new.name := btrim(new.name);
  return new;
end;
$$;

comment on function app.guard_coupon() is 'trigger on coupons: an active loyalty reward needs every store of its scope to map it to a POS discount (coupon_rail_rewards; a native offer needs none); trims the name';

create or replace function app.guard_coupon_terms()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_country text;
  v_timezone text;
  v_today date;
  v_cap numeric;
  v_item text;
  v_terms_changed boolean := false;
begin
  if tg_op = 'UPDATE'
    and pg_trigger_depth() > 1
    and old.approved_by is not null
    and new.approved_by is null
    and to_jsonb(new) - 'approved_by' = to_jsonb(old) - 'approved_by'
    and not exists (select 1 from auth.users u where u.id = old.approved_by)
  then
    return new;
  end if;

  new.description := nullif(btrim(new.description), '');
  new.reward_item_external_ids := case when new.reward_item_external_ids is null then null
    else (select array_agg(btrim(i) order by o) from unnest(new.reward_item_external_ids) with ordinality as u (i, o)) end;
  new.excluded_item_external_ids := coalesce((select array_agg(btrim(i) order by o) from unnest(new.excluded_item_external_ids) with ordinality as u (i, o)), '{}'::text[]);
  foreach v_item in array coalesce(new.reward_item_external_ids, '{}'::text[]) || new.excluded_item_external_ids loop
    if v_item is null or char_length(v_item) not between 1 and 100 or v_item ~ '[[:cntrl:]]' then
      raise exception 'each reward or excluded item is a POS item external id of 1 to 100 characters' using errcode = '22023';
    end if;
  end loop;
  if new.reward_item_external_ids is not null and new.reward_item_external_ids && new.excluded_item_external_ids then
    raise exception 'an item is either a reward item or an excluded item' using errcode = '22023';
  end if;

  -- a native offer names items of its brand's menu and stores of its brand
  if new.brand_id is not null then
    if new.reward_menu_item_ids is not null and new.reward_menu_item_ids && new.excluded_menu_item_ids then
      raise exception 'an item is either a reward item or an excluded item' using errcode = '22023';
    end if;
    if exists (
      select 1 from unnest(coalesce(new.reward_menu_item_ids, '{}'::uuid[]) || new.excluded_menu_item_ids) as u (id)
      where not exists (select 1 from public.menu_items i where i.id = u.id and i.brand_id = new.brand_id and i.tenant_id = new.tenant_id)
    ) then
      raise exception 'a native offer names only items of its brand''s menu' using errcode = '22023';
    end if;
    if new.store_ids is not null and exists (
      select 1 from unnest(new.store_ids) as u (id)
      where not exists (select 1 from public.brands b where b.id = new.brand_id and u.id = any (b.store_ids))
    ) then
      raise exception 'a native offer is valid only at stores of its brand' using errcode = '22023';
    end if;
  end if;

  select t.country_code, t.timezone into v_country, v_timezone from public.tenants t where t.id = new.tenant_id;
  v_today := (now() at time zone coalesce(v_timezone, 'UTC'))::date;
  if new.reward_kind in ('percent_off', 'amount_off') then
    v_cap := app.promotion_discount_cap(v_country, coalesce(new.valid_from, v_today), new.valid_until);
    if v_cap is not null and new.reward_kind = 'percent_off' and new.reward_percent > v_cap * 100 then
      raise exception 'a price-reducing reward gives at most % %% off the price it reduces (FR-CMP-12)', round(v_cap * 100) using errcode = '22023';
    end if;
    if v_cap is not null and new.reward_kind = 'amount_off' then
      if new.min_bill_amount <= 0 then
        raise exception 'an amount-off reward names the minimum bill it reduces, so the discount cap can be checked (FR-CMP-12)' using errcode = '22023';
      end if;
      if new.reward_amount > v_cap * new.min_bill_amount then
        raise exception 'an amount-off reward gives at most % %% of its minimum bill (FR-CMP-12)', round(v_cap * 100) using errcode = '22023';
      end if;
    end if;
  end if;

  if tg_op = 'INSERT' then
    if new.status = 'retired' then
      raise exception 'a new reward starts as a draft, approved or active' using errcode = '22023';
    end if;
    if new.active and new.status = 'draft' then
      new.status := 'active';
    end if;
  else
    if old.status = 'retired' and new.status is distinct from 'retired' then
      raise exception 'a retired reward stays retired: create a new one' using errcode = '22023';
    end if;
    if new.status is not distinct from old.status and new.active is distinct from old.active then
      new.status := case when new.active then 'active'::public.coupon_status
        when old.status = 'active' then 'approved'::public.coupon_status
        else old.status end;
    end if;
    v_terms_changed := (new.programme_id, new.brand_id, new.reward_key, new.reward_kind, new.reward_percent, new.reward_amount,
        new.reward_max_amount, new.reward_item_external_ids, new.excluded_item_external_ids, new.reward_menu_item_ids, new.excluded_menu_item_ids,
        new.cost_stamps, new.cost_points, new.min_bill_amount, new.valid_days, new.hold_hours, new.valid_from, new.valid_until, new.per_member_limit,
        new.window_days, new.window_from, new.window_to, new.store_ids)
      is distinct from (old.programme_id, old.brand_id, old.reward_key, old.reward_kind, old.reward_percent, old.reward_amount,
        old.reward_max_amount, old.reward_item_external_ids, old.excluded_item_external_ids, old.reward_menu_item_ids, old.excluded_menu_item_ids,
        old.cost_stamps, old.cost_points, old.min_bill_amount, old.valid_days, old.hold_hours, old.valid_from, old.valid_until, old.per_member_limit,
        old.window_days, old.window_from, old.window_to, old.store_ids);
    if v_terms_changed and old.status in ('approved', 'active') and new.status = old.status
      and v_uid is not null and not app.has_store_scope(new.tenant_id, null, array['owner']::public.tenant_role[])
    then
      new.status := 'draft';
    end if;
  end if;

  if new.status = 'draft' then
    new.approved_by := null;
    new.approved_at := null;
  elsif new.status in ('approved', 'active')
    and (tg_op = 'INSERT' or old.status not in ('approved', 'active') or v_terms_changed or old.approved_at is null)
  then
    if v_uid is not null then
      if not app.has_store_scope(new.tenant_id, null, array['owner']::public.tenant_role[]) then
        raise exception 'only an owner with every store approves a reward' using errcode = '42501';
      end if;
      new.approved_by := v_uid;
      new.approved_at := now();
    else
      new.approved_at := coalesce(new.approved_at, now());
    end if;
  elsif tg_op = 'UPDATE' then
    new.approved_by := old.approved_by;
    new.approved_at := old.approved_at;
  end if;
  new.active := new.status = 'active';

  if new.active and new.brand_id is null and cardinality(app.coupon_stores_without_rail(new.tenant_id, new.store_ids)) > 0 then
    raise exception 'a reward is active only when every store in its scope has a coupon rail (coupon_rails)' using errcode = '22023';
  end if;
  return new;
end;
$$;

comment on function app.guard_coupon_terms() is 'trigger on coupons before app.guard_coupon, for every writer: trims the description and the item lists, keeps a native offer to its brand''s menu items and stores, refuses a percent_off above the dated discount cap and an amount_off above the cap times its minimum bill (or without one), keeps active equal to status = active (an old writer setting active moves the status), keeps retired final, records the approval (approved_by the owner, or the service role and database owner without one) when a reward leaves draft or an approved reward''s terms change (the native terms, the window and the stores included), sends a reward whose terms a manager changes back to draft, refuses approval by anyone but an owner with every store (42501) and refuses an active loyalty reward while a store of its scope has no active coupon_rails row (22023; a native offer needs none)';

-- a customer reads a loyalty programme's active rewards directly (customer_coupons); a native offer only as a voucher
drop policy coupons_select_for_data_members on public.coupons;
create policy coupons_select_for_data_members on public.coupons
for select to authenticated
using (
  tenant_id = any ((select app.current_user_data_tenant_ids())::uuid[])
  or (active and programme_id is not null and tenant_id = (select app.current_customer_tenant_id()))
);

-- 3. Promo codes --------------------------------------------------------------------------------------------------------

create table public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  brand_id uuid not null,
  coupon_id uuid not null,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  label text not null check (char_length(btrim(label)) between 1 and 80 and label !~ '[[:cntrl:]]'),
  starts_at timestamptz,
  ends_at timestamptz,
  total_limit integer check (total_limit is null or total_limit between 1 and 1000000),
  per_login_limit smallint not null default 1 check (per_login_limit between 1 and 100),
  claimed integer not null default 0 check (claimed >= 0),
  active boolean not null default true,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (brand_id, code_hash),
  foreign key (tenant_id, brand_id) references public.brands (tenant_id, id) on delete cascade,
  foreign key (tenant_id, coupon_id) references public.coupons (tenant_id, id) on delete cascade,
  check (starts_at is null or ends_at is null or ends_at > starts_at),
  check (total_limit is null or claimed <= total_limit)
);

create index promo_codes_coupon_idx on public.promo_codes (tenant_id, coupon_id);

comment on table public.promo_codes is 'C13 "Nhập mã ưu đãi" (GA-067): a code that issues a native offer''s voucher to a Zalo login; the code is kept only as an HMAC under the tenant''s secret key (app.promo_code_hash), never as text; valid from starts_at (inclusive) to ends_at (exclusive), at most total_limit claims in all (claimed counts them under the row''s lock) and per_login_limit per login; written only by app.promo_code_create and app.customer_claim_code; read by owners and managers with every store';
comment on column public.promo_codes.code_hash is 'HMAC-SHA-256 of the normalised code (upper case, no spaces or hyphens) under the tenant''s key, with the brand as a purpose label; one code per brand';
comment on column public.promo_codes.label is 'what owners and managers call the code; never shown to customers';
comment on column public.promo_codes.claimed is 'how many vouchers the code issued; the total limit is checked against it under the row''s lock, so two claims of the last place cannot both pass';

alter table public.promo_codes enable row level security;
revoke all on table public.promo_codes from public, anon, authenticated, service_role;
grant select on table public.promo_codes to authenticated;
grant select, insert, update, delete on table public.promo_codes to service_role;
create policy promo_codes_select on public.promo_codes
for select to authenticated
using (app.has_store_scope(tenant_id, null, array['owner', 'manager']::public.tenant_role[]));

-- 4. Vouchers -----------------------------------------------------------------------------------------------------------

create table public.offer_vouchers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  brand_id uuid not null,
  coupon_id uuid not null,
  customer_login_id uuid not null references app.customer_logins (id) on delete cascade,
  source text not null check (source in ('code', 'campaign')),
  promo_code_id uuid,
  status text not null default 'available' check (status in ('available', 'held', 'used', 'void')),
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  order_id uuid,
  held_at timestamptz,
  used_at timestamptz,
  released_at timestamptz,
  void_reason text check (void_reason is null or void_reason ~ '^[a-z_]{1,40}$'),
  unique (tenant_id, id),
  foreign key (tenant_id, brand_id) references public.brands (tenant_id, id) on delete cascade,
  foreign key (tenant_id, coupon_id) references public.coupons (tenant_id, id) on delete cascade,
  foreign key (tenant_id, promo_code_id) references public.promo_codes (tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id),
  check (expires_at > issued_at),
  check (source <> 'code' or promo_code_id is not null),
  check ((status in ('held', 'used')) = (order_id is not null)),
  check (status <> 'held' or held_at is not null),
  check (status <> 'used' or used_at is not null),
  check ((status = 'void') = (void_reason is not null))
);

create unique index offer_vouchers_order_key on public.offer_vouchers (order_id) where order_id is not null;
create index offer_vouchers_login_idx on public.offer_vouchers (customer_login_id, status);
create index offer_vouchers_coupon_login_idx on public.offer_vouchers (coupon_id, customer_login_id);
create index offer_vouchers_promo_login_idx on public.offer_vouchers (promo_code_id, customer_login_id) where promo_code_id is not null;
create index offer_vouchers_tenant_brand_idx on public.offer_vouchers (tenant_id, brand_id);
create index offer_vouchers_tenant_coupon_idx on public.offer_vouchers (tenant_id, coupon_id);
create index offer_vouchers_tenant_promo_idx on public.offer_vouchers (tenant_id, promo_code_id) where promo_code_id is not null;
create index offer_vouchers_tenant_order_idx on public.offer_vouchers (tenant_id, order_id) where order_id is not null;

comment on table public.offer_vouchers is 'C13: a native offer issued to a customer''s Zalo login (by a promo code, or later a campaign): available; held by one open order of that login (released when the order is cancelled, by anyone or by the payment window''s end); used when that order completes (a later refund does not give it back); void. Expired is read from expires_at. Written only by the claim and the order functions; read by owners, managers and viewers of the tenant, and by the customer through customer_offers; deleted with the login';
comment on column public.offer_vouchers.expires_at is 'the end of the voucher''s last day in the tenant''s zone: valid_days days after the issue day, never past the offer''s valid_until';
comment on column public.offer_vouchers.order_id is 'the order that holds (held) or used (used) the voucher; null while available or void';
comment on column public.offer_vouchers.released_at is 'when an order holding the voucher was last cancelled and gave it back';

alter table public.offer_vouchers enable row level security;
revoke all on table public.offer_vouchers from public, anon, authenticated, service_role;
grant select on table public.offer_vouchers to authenticated;
grant select, insert, update, delete on table public.offer_vouchers to service_role;
create policy offer_vouchers_select on public.offer_vouchers
for select to authenticated
using (app.has_tenant_role(tenant_id, array['owner', 'manager', 'viewer']::public.tenant_role[]));

-- 5. Codes, windows, issue and reading ----------------------------------------------------------------------------------

create function app.promo_code_normalize(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when n.code ~ '^[A-Z0-9]{4,32}$' then n.code end
  from (
    select case when char_length(coalesce(p_code, '')) <= 64 and coalesce(p_code, '') ~ '^[A-Za-z0-9 \t-]*$'
      then upper(regexp_replace(p_code, '[ \t-]+', '', 'g')) end as code
  ) n;
$$;

comment on function app.promo_code_normalize(text) is 'a promo code as stored: at most 64 characters of ASCII letters, digits, spaces, tabs and hyphens, the spaces and hyphens removed and the letters in upper case, 4 to 32 left; null for anything else (a Vietnamese mark, another character, too short or too long)';

create function app.promo_code_hash(p_tenant_id uuid, p_brand_id uuid, p_code text)
returns text
language sql
volatile
security definer
set search_path = ''
as $$
  select encode(extensions.hmac(convert_to('promo-code:' || p_brand_id::text || ':' || p_code, 'UTF8'), app.table_qr_key(p_tenant_id), 'sha256'), 'hex');
$$;

comment on function app.promo_code_hash(uuid, uuid, text) is 'the stored form of a normalised promo code: HMAC-SHA-256 under the tenant''s secret key (app.table_qr_key, the ADR-052 pattern) with the brand as a purpose label, so a copy of the table cannot be turned back into codes';

create function app.promo_code_create(
  p_coupon_id uuid,
  p_code text,
  p_label text,
  p_starts_at timestamptz default null,
  p_ends_at timestamptz default null,
  p_total_limit integer default null,
  p_per_login_limit smallint default 1
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_coupon public.coupons;
  v_code text := app.promo_code_normalize(p_code);
  v_id uuid;
begin
  select c.* into v_coupon from public.coupons c where c.id = p_coupon_id;
  if v_coupon.id is null or v_coupon.brand_id is null then
    raise exception 'a promo code issues a native offer (a coupon with a brand)' using errcode = '22023';
  end if;
  if v_code is null then
    raise exception 'a promo code is 4 to 32 letters and digits (spaces and hyphens are ignored)' using errcode = '22023';
  end if;
  if exists (select 1 from public.promo_codes p where p.brand_id = v_coupon.brand_id and p.code_hash = app.promo_code_hash(v_coupon.tenant_id, v_coupon.brand_id, v_code)) then
    raise exception 'the brand already has this code' using errcode = '23505';
  end if;
  insert into public.promo_codes (tenant_id, brand_id, coupon_id, code_hash, label, starts_at, ends_at, total_limit, per_login_limit)
  values (v_coupon.tenant_id, v_coupon.brand_id, v_coupon.id, app.promo_code_hash(v_coupon.tenant_id, v_coupon.brand_id, v_code), btrim(p_label),
    p_starts_at, p_ends_at, p_total_limit, coalesce(p_per_login_limit, 1))
  returning id into v_id;
  return v_id;
end;
$$;

comment on function app.promo_code_create(uuid, text, text, timestamptz, timestamptz, integer, smallint) is 'creates a promo code of a native offer, keeping only its keyed hash: 22023 for a loyalty reward or a malformed code, 23505 when the brand has it already; no API role may run it (the server, the tests and the demo seed; S13 wraps it for managers)';

create function app.coupon_window_open(p_coupon public.coupons, p_timezone text, p_at timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select p_coupon.window_days is null or (
    extract(isodow from (p_at at time zone p_timezone))::smallint = any (p_coupon.window_days)
    and (p_at at time zone p_timezone)::time >= p_coupon.window_from
    and (p_at at time zone p_timezone)::time < p_coupon.window_to
  );
$$;

comment on function app.coupon_window_open(public.coupons, text, timestamptz) is 'GA-069: whether an offer''s weekly window is open at an instant on a store''s wall clock: its weekday (ISO, the calendar day, not the business date) is one of window_days and its time is from window_from (inclusive) to window_to (exclusive); always open without a window';

create function app.offer_voucher_expiry(p_coupon public.coupons, p_timezone text, p_at timestamptz)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select ((least((p_at at time zone p_timezone)::date + p_coupon.valid_days, coalesce(p_coupon.valid_until, 'infinity'::date)) + 1)::timestamp)
    at time zone p_timezone;
$$;

comment on function app.offer_voucher_expiry(public.coupons, text, timestamptz) is 'when a voucher issued at an instant ends: the end of its last day in the zone, which is valid_days days after the issue day, or the offer''s valid_until when that comes first';

create function app.offer_voucher_issue(p_coupon public.coupons, p_login app.customer_logins, p_source text, p_promo_code_id uuid, p_at timestamptz)
returns public.offer_vouchers
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_voucher public.offer_vouchers;
begin
  if p_coupon.brand_id is null or p_login.tenant_id is distinct from p_coupon.tenant_id then
    raise exception 'a voucher is a native offer of the login''s tenant' using errcode = '22023';
  end if;
  insert into public.offer_vouchers (tenant_id, brand_id, coupon_id, customer_login_id, source, promo_code_id, status, issued_at, expires_at)
  values (p_coupon.tenant_id, p_coupon.brand_id, p_coupon.id, p_login.id, p_source, p_promo_code_id, 'available', p_at,
    app.offer_voucher_expiry(p_coupon, (select t.timezone from public.tenants t where t.id = p_coupon.tenant_id), p_at))
  returning * into v_voucher;
  return v_voucher;
end;
$$;

comment on function app.offer_voucher_issue(public.coupons, app.customer_logins, text, uuid, timestamptz) is 'issues one voucher of a native offer to a login (the claim of a code; later a campaign): available, ending with app.offer_voucher_expiry; the caller checks the limits';

create function app.offer_voucher_state(p_voucher public.offer_vouchers, p_coupon public.coupons, p_at timestamptz)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p_voucher.status = 'used' then 'used'
    when p_voucher.status = 'void' then 'void'
    when p_voucher.status = 'held' then 'held'
    when p_voucher.expires_at <= p_at or p_coupon.status = 'retired'
      or (p_coupon.valid_until is not null and (p_at at time zone t.timezone)::date > p_coupon.valid_until) then 'expired'
    when not p_coupon.active or (p_coupon.valid_from is not null and (p_at at time zone t.timezone)::date < p_coupon.valid_from) then 'unavailable'
    else 'usable'
  end
  from public.tenants t
  where t.id = p_coupon.tenant_id;
$$;

comment on function app.offer_voucher_state(public.offer_vouchers, public.coupons, timestamptz) is 'how C13 shows a voucher at an instant: used, void, held (on an open order), expired (its last day or the offer''s ended, or the offer retired), unavailable (the offer switched off, or before its first day), else usable';

create function app.offer_voucher_json(p_voucher public.offer_vouchers, p_store_id uuid, p_at timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_voucher.id,
    'coupon_id', c.id,
    'name', c.name,
    'description', c.description,
    'kind', c.reward_kind,
    'percent', c.reward_percent,
    'amount', c.reward_amount::bigint,
    'max_amount', c.reward_max_amount::bigint,
    'min_bill', c.min_bill_amount::bigint,
    'items', coalesce((
      select jsonb_agg(i.name order by u.n)
      from unnest(c.reward_menu_item_ids) with ordinality as u (id, n)
      join public.menu_items i on i.id = u.id
    ), '[]'::jsonb),
    'excluded', coalesce((
      select jsonb_agg(i.name order by u.n)
      from unnest(c.excluded_menu_item_ids) with ordinality as u (id, n)
      join public.menu_items i on i.id = u.id
    ), '[]'::jsonb),
    'window', case when c.window_days is not null then jsonb_build_object(
      'days', (select jsonb_agg(d order by d) from unnest(c.window_days) as u (d)),
      'from', to_char(c.window_from, 'HH24:MI'),
      'to', to_char(c.window_to, 'HH24:MI')) end,
    'per_customer', c.per_member_limit,
    'source', p_voucher.source,
    'state', app.offer_voucher_state(p_voucher, c, p_at),
    'issued_at', p_voucher.issued_at,
    'expires_at', p_voucher.expires_at,
    'last_day', to_char(((p_voucher.expires_at at time zone t.timezone) - interval '1 second')::date, 'YYYY-MM-DD'),
    'starts_on', to_char(c.valid_from, 'YYYY-MM-DD'),
    'used_at', p_voucher.used_at,
    'open_now', case when s.id is not null then app.coupon_window_open(c, s.timezone, p_at) end,
    'order', (
      select jsonb_build_object('id', o.id, 'display_no', app.order_display_no(o.order_no), 'status', o.status)
      from public.orders o where o.id = p_voucher.order_id
    )
  )
  from public.coupons c
  join public.tenants t on t.id = c.tenant_id
  left join public.stores s on s.id = p_store_id
  where c.id = p_voucher.coupon_id;
$$;

comment on function app.offer_voucher_json(public.offer_vouchers, uuid, timestamptz) is 'a voucher as C13 shows it: its offer''s name, description, kind, percent, amount, cap, minimum bill, the names of the items it gives or discounts and of those it excludes, the weekly window (ISO days, from, to), the per-customer limit, its state at the instant, its dates (last_day is the last day it is valid), whether the window is open now at a store, and the order holding or that used it';

create function app.claim_refused(p_refusal text, p_retry_at timestamptz, p_at timestamptz)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'state', 'refused',
    'refusal', p_refusal,
    'replayed', false,
    'voucher', null,
    'retry_at', p_retry_at,
    'minutes', case when p_retry_at is not null then greatest(1, ceil(extract(epoch from (p_retry_at - p_at)) / 60))::integer end
  );
$$;

comment on function app.claim_refused(text, timestamptz, timestamptz) is 'the answer of a refused claim: invalid, used or locked (with when the lock ends and the whole minutes left)';

create function app.customer_claim_code(p_code text, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_session();
  v_brand uuid;
  v_timezone text;
  v_locked timestamptz;
  v_code text;
  v_promo public.promo_codes;
  v_coupon public.coupons;
  v_today date;
  v_mine integer;
  v_of_offer integer;
  v_live public.offer_vouchers;
  v_voucher public.offer_vouchers;
begin
  if p_code is null or char_length(p_code) > 64 then
    raise exception 'a code is a text of at most 64 characters' using errcode = '22023';
  end if;
  select a.brand_id into v_brand from public.zalo_apps a where a.id = v_login.zalo_app_id;
  select t.timezone into v_timezone from public.tenants t where t.id = v_login.tenant_id;
  v_locked := app.code_attempt_gate('customer_claim_code', v_login.tenant_id, null, v_login.user_id, p_at);
  if v_locked is not null then
    return app.claim_refused('locked', v_locked, p_at);
  end if;

  v_code := app.promo_code_normalize(p_code);
  if v_code is not null and v_brand is not null then
    -- the code's row is locked, so the total limit and a login's own limit are counted one claim at a time
    select p.* into v_promo
    from public.promo_codes p
    where p.brand_id = v_brand and p.code_hash = app.promo_code_hash(v_login.tenant_id, v_brand, v_code)
    for update;
  end if;
  if v_promo.id is not null then
    select c.* into v_coupon from public.coupons c where c.id = v_promo.coupon_id;
    v_today := (p_at at time zone v_timezone)::date;
  end if;
  -- an unknown code, a code of another brand, one not yet or no longer valid, used up, or of an offer that is off or
  -- ended: one answer, and one miss towards the guessing lock
  if v_promo.id is null or not v_promo.active
     or (v_promo.starts_at is not null and p_at < v_promo.starts_at)
     or (v_promo.ends_at is not null and p_at >= v_promo.ends_at)
     or (v_promo.total_limit is not null and v_promo.claimed >= v_promo.total_limit)
     or v_coupon.id is null or not v_coupon.active or v_coupon.brand_id is distinct from v_brand
     or (v_coupon.valid_until is not null and v_today > v_coupon.valid_until)
  then
    v_locked := app.code_attempt_record('customer_claim_code', v_login.tenant_id, null, v_login.user_id, p_at);
    return app.claim_refused(case when v_locked is null then 'invalid' else 'locked' end, v_locked, p_at);
  end if;

  perform pg_advisory_xact_lock(hashtextextended('fnb-offer-voucher:' || v_login.id::text || ':' || v_coupon.id::text, 0));
  select count(*) into v_mine from public.offer_vouchers v where v.promo_code_id = v_promo.id and v.customer_login_id = v_login.id;
  select count(*) into v_of_offer from public.offer_vouchers v where v.coupon_id = v_coupon.id and v.customer_login_id = v_login.id and v.status <> 'void';
  if v_mine >= v_promo.per_login_limit or (v_coupon.per_member_limit is not null and v_of_offer >= v_coupon.per_member_limit) then
    -- a second tap of a code just claimed answers the voucher it gave; a code whose voucher was used is used
    select v.* into v_live
    from public.offer_vouchers v
    where v.promo_code_id = v_promo.id and v.customer_login_id = v_login.id and v.status in ('available', 'held') and v.expires_at > p_at
    order by v.issued_at desc, v.id
    limit 1;
    if v_live.id is not null then
      return jsonb_build_object('state', 'claimed', 'refusal', null, 'replayed', true, 'voucher', app.offer_voucher_json(v_live, null, p_at),
        'retry_at', null, 'minutes', null);
    end if;
    return app.claim_refused('used', null, p_at);
  end if;

  v_voucher := app.offer_voucher_issue(v_coupon, v_login, 'code', v_promo.id, p_at);
  update public.promo_codes p set claimed = p.claimed + 1, updated_at = p_at where p.id = v_promo.id;
  return jsonb_build_object('state', 'claimed', 'refusal', null, 'replayed', false, 'voucher', app.offer_voucher_json(v_voucher, null, p_at),
    'retry_at', null, 'minutes', null);
end;
$$;

comment on function app.customer_claim_code(text, timestamptz) is 'C13 "Áp dụng" (GA-067): the caller''s login claims a promo code of its app''s brand; while the login or the tenant is locked, locked; the code normalised and found by its keyed hash under the code''s row lock; an unknown, malformed, foreign, not yet or no longer valid, used up or switched-off code is invalid and one miss (the 10th miss of a login, or the 1,000th of a tenant, in 15 minutes locks for 15 minutes and answers locked); past the code''s limit per login or the offer''s per customer: the live voucher it gave (replayed) or used; else issues the voucher and counts the claim. Answers {state, refusal, replayed, voucher, retry_at, minutes}; 22023 for a code over 64 characters; 42501 without a customer session';

create function app.customer_offers(p_store text default null, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_session();
  v_brand uuid;
  v_store uuid;
  v_settings record;
  v_card public.stamp_cards;
begin
  if p_store is not null then
    v_store := app.customer_app_store(v_login.zalo_app_id, p_store);
    if v_store is null then
      raise exception 'the store is not a store of this app' using errcode = '22023';
    end if;
  end if;
  select a.brand_id into v_brand from public.zalo_apps a where a.id = v_login.zalo_app_id;
  select s.* into v_settings from app.stamp_settings(v_brand) s;
  select c.* into v_card from public.stamp_cards c where c.brand_id = v_brand and c.customer_login_id = v_login.id;
  return jsonb_build_object(
    'now', p_at,
    'card', jsonb_build_object(
      'enabled', v_settings.enabled,
      'reward_name', v_settings.reward_name,
      'stamps_per_reward', v_settings.stamps_per_reward,
      'stamps', coalesce(v_card.stamps, 0)
    ),
    'rewards', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id,
        'status', r.status,
        'issued_at', r.issued_at,
        'used_at', r.used_at,
        'order', (select jsonb_build_object('id', o.id, 'display_no', app.order_display_no(o.order_no), 'status', o.status)
                  from public.orders o where o.id = r.used_order_id)
      ) order by (r.status = 'available') desc, r.issued_at, r.id)
      from public.stamp_rewards r
      where r.card_id = v_card.id
        and (r.status = 'available' or (r.status = 'used' and r.used_at > p_at - interval '90 days'))
    ), '[]'::jsonb),
    'vouchers', coalesce((
      select jsonb_agg(x.item order by x.rank, x.expires_at, x.issued_at, x.id)
      from (
        select v.id, v.expires_at, v.issued_at, app.offer_voucher_json(v, v_store, p_at) as item,
          case app.offer_voucher_state(v, c, p_at) when 'usable' then 0 when 'held' then 1 when 'unavailable' then 2 when 'used' then 3 else 4 end as rank
        from public.offer_vouchers v
        join public.coupons c on c.id = v.coupon_id
        where v.customer_login_id = v_login.id
          and v.brand_id = v_brand
          and v.status <> 'void'
          and (v.status = 'held' or coalesce(v.used_at, v.expires_at) > p_at - interval '90 days')
        order by v.issued_at desc
        limit 100
      ) x
    ), '[]'::jsonb)
  );
end;
$$;

comment on function app.customer_offers(text, timestamptz) is 'C13 "Ưu đãi" (GA-068): the caller''s offers in the app''s brand: the stamp card (on or off, the reward''s name, stamps per reward, stamps now), its rewards (available, and used in the last 90 days with the order), and its vouchers (app.offer_voucher_json; not void; held ones, and the others until 90 days after their use or end; at most 100), usable first, then held, unavailable, used and expired; with a store of the app, whether each window is open there now; 22023 for a store of no app; 42501 without a customer session; writes nothing';

-- 6. Public wrappers and grants -----------------------------------------------------------------------------------------

create function public.customer_offers(p_store text default null)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.customer_offers(p_store, now()); $$;
comment on function public.customer_offers(text) is 'RPC for the customer Mini App (C13): app.customer_offers at the current time';

create function public.customer_claim_code(p_code text)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.customer_claim_code(p_code, now()); $$;
comment on function public.customer_claim_code(text) is 'RPC for the customer Mini App (C13 "Áp dụng"): app.customer_claim_code at the current time';

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in ('promo_code_normalize', 'promo_code_hash', 'promo_code_create',
        'coupon_window_open', 'offer_voucher_expiry', 'offer_voucher_issue', 'offer_voucher_state', 'offer_voucher_json', 'claim_refused',
        'customer_claim_code', 'customer_offers')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;

-- the check constraint of coupons.window_days runs as whoever writes a coupon (the web's reward editor writes as the user)
revoke all on function app.coupon_window_days_valid(smallint[]) from public, anon;
grant execute on function app.coupon_window_days_valid(smallint[]) to authenticated, service_role;

revoke all on function public.customer_offers(text), public.customer_claim_code(text) from public, anon, authenticated, service_role;
grant execute on function public.customer_offers(text), public.customer_claim_code(text) to authenticated;
