-- C08 "Tôi" (the owner's plan, phase 2: "Màn Tôi đầy đủ (C08)"; GA-051 to GA-053, GA-056, GA-079; ADR-076): what a
-- store tells its customers in the app besides its name, address and hours.
--
-- 1. public.store_customer_info, one row per store: the phone customers may call (contact_phone, kept as E.164), the
--    shop's Wi-Fi (wifi_name and wifi_password, at most 64 characters each) and the seller's information the Mini App
--    agreement 5.5 asks for with ordering (the seller's legal name, registration or tax number and registered address;
--    each falls back in the app to the tenant's name and the store's address when empty).
-- 2. Who reads it: no API role reads the table. Owners and managers of the store read and write it through
--    manager_store_info and manager_set_store_info (the counter's Quản lý → Cửa hàng and the web's Cài đặt → Cửa hàng).
--    Customers read it only through customer_home, for the stores of their app's brand: a customer of another brand or
--    tenant never receives it, staff and viewers do not read it, anon calls nothing. The Wi-Fi password is as public as
--    the sign in the shop to the brand's app users, and to no one else.
-- 3. customer_home adds contact_phone, wifi, seller and booking (the minutes the store promises to answer a booking in,
--    when the store takes bookings) to a store's entry only when they are set, so a brand without them answers as
--    before.
-- Every write is rate limited (manager_store_info: 30 a caller and 300 a store in 15 minutes) and checked field by
-- field; a refusal names the field.

-- 1. Rate limits ----------------------------------------------------------------------------------------------------------

alter table app.code_attempt_policies drop constraint code_attempt_policies_endpoint_check;
alter table app.code_attempt_policies add constraint code_attempt_policies_endpoint_check check (endpoint in (
  'staff_verify_redemption', 'staff_member_lookup', 'loyalty_member_lookup', 'customer_redeem', 'staff_submit_bill', 'customer_counter_claim',
  'customer_table', 'customer_call_staff', 'customer_place_order', 'request_app', 'request_website', 'staff_clock_in', 'counter_member_lookup',
  'customer_stamp_code', 'customer_invoice_request', 'customer_change_pickup', 'customer_inbox_read', 'customer_marketing', 'customer_claim_code',
  'manager_offer_write', 'manager_promo_code', 'manager_store_info'
));
insert into app.code_attempt_policies (endpoint, counts, caller_max, scope_max, window_length, lockout)
values ('manager_store_info', 'calls', 30, 300, interval '15 minutes', interval '15 minutes');

-- 2. The table ------------------------------------------------------------------------------------------------------------

create function app.store_info_text_valid(p_text text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text is null or app.native_text_valid(p_text, p_max);
$$;

comment on function app.store_info_text_valid(text, integer) is 'a store''s customer information text: null, or 1 to p_max characters on one line without control characters or spaces around it (app.native_text_valid)';

create function app.store_wifi_password_valid(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text is null or (char_length(p_text) between 1 and 64 and p_text !~ '[[:cntrl:]]');
$$;

comment on function app.store_wifi_password_valid(text) is 'a Wi-Fi password: null (an open network) or 1 to 64 characters without control characters; spaces are kept as typed';

create function app.store_registration_no_valid(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text is null or (p_text ~ '^[A-Za-z0-9][A-Za-z0-9 ./-]{0,29}$' and p_text = btrim(p_text) and p_text ~ '[0-9]');
$$;

comment on function app.store_registration_no_valid(text) is 'the seller''s business, household or tax registration number: null, or 1 to 30 letters, digits, spaces, dots, slashes and hyphens, with a digit, starting with a letter or digit';

create table public.store_customer_info (
  store_id uuid primary key,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  contact_phone text check (contact_phone is null or contact_phone ~ '^\+[1-9][0-9]{7,14}$'),
  wifi_name text check (app.store_info_text_valid(wifi_name, 64)),
  wifi_password text check (app.store_wifi_password_valid(wifi_password)),
  seller_name text check (app.store_info_text_valid(seller_name, 120)),
  seller_registration_no text check (app.store_registration_no_valid(seller_registration_no)),
  seller_address text check (app.store_info_text_valid(seller_address, 200)),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (tenant_id, store_id),
  foreign key (tenant_id, store_id) references public.stores (tenant_id, id) on delete cascade,
  constraint store_customer_info_wifi_named check (wifi_password is null or wifi_name is not null)
);

create index store_customer_info_tenant_idx on public.store_customer_info (tenant_id);

comment on table public.store_customer_info is 'C08 (ADR-076): what a store tells its customers in the app: the phone to call (E.164), the shop''s Wi-Fi (name and password, at most 64 characters each; a password needs a name) and the seller''s information of the Mini App agreement 5.5 (legal name, registration or tax number, registered address); written only by manager_set_store_info (owners and managers of the store), read by no API role: customers receive it through customer_home for the stores of their app''s brand, owners and managers through manager_store_info';
comment on column public.store_customer_info.contact_phone is 'the store''s phone for customers, as E.164 (app.loyalty_normalize_phone of what the manager typed); the app shows it with a copy action, never a call link';
comment on column public.store_customer_info.wifi_password is 'the shop''s Wi-Fi password as typed (spaces kept), null for an open network; given only to the brand''s app users (customer_home) and the store''s owners and managers';
comment on column public.store_customer_info.seller_name is 'the seller''s legal name on Thông tin người bán; empty means the tenant''s name';
comment on column public.store_customer_info.seller_address is 'the seller''s registered address; empty means the store''s address';

alter table public.store_customer_info enable row level security;
revoke all on public.store_customer_info from public, anon, authenticated;

-- 3. Reading and writing it (owners and managers of the store) ---------------------------------------------------------

create function app.store_customer_info_json(p_store_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'contact_phone', i.contact_phone,
    'wifi_name', i.wifi_name,
    'wifi_password', i.wifi_password,
    'seller_name', i.seller_name,
    'seller_registration_no', i.seller_registration_no,
    'seller_address', i.seller_address,
    'updated_at', i.updated_at
  )
  from (select 1) as one
  left join public.store_customer_info i on i.store_id = p_store_id;
$$;

comment on function app.store_customer_info_json(uuid) is 'a store''s customer information as its owners and managers edit it (every field, null when unset; updated_at null before the first save); internal';

create function app.manager_store_info(p_store_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  if v_store.id is null or not app.has_store_scope(v_store.tenant_id, v_store.id, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only an owner or manager of the store reads its customer information' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'store', jsonb_build_object('id', v_store.id, 'code', app.customer_store_code(v_store.code, v_store.external_id), 'name', v_store.name,
      'address', nullif(btrim(v_store.address), '')),
    'entity_name', (select t.name from public.tenants t where t.id = v_store.tenant_id),
    'info', app.store_customer_info_json(v_store.id)
  );
end;
$$;

comment on function app.manager_store_info(uuid) is 'Quản lý → Cửa hàng (counter) and Cài đặt → Cửa hàng (web): a store''s customer information for its owners and managers (the phone, the Wi-Fi with its password, the seller''s name, number and address, when it was last saved), with the store''s code, name and address and the tenant''s name the app falls back to; 42501 for anyone else and for an unknown store';

create function app.store_info_refused(p_refusal text, p_field text default null, p_retry_at timestamptz default null)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('state', 'refused', 'refusal', p_refusal, 'field', p_field, 'retry_at', p_retry_at, 'info', null);
$$;

comment on function app.store_info_refused(text, text, timestamptz) is 'the answer of a refused store information write: the refusal, the field it is about and when to retry';

create function app.manager_set_store_info(p_store_id uuid, p_info jsonb, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_store public.stores;
  v_uid uuid := (select auth.uid());
  v_current public.store_customer_info;
  v_locked timestamptz;
  v_key text;
  v_phone text;
  v_wifi_name text;
  v_wifi_password text;
  v_seller_name text;
  v_registration text;
  v_seller_address text;
begin
  select s.* into v_store from public.stores s where s.id = p_store_id;
  if v_store.id is null or not app.has_store_scope(v_store.tenant_id, v_store.id, array['owner', 'manager']::public.tenant_role[]) then
    raise exception 'only an owner or manager of the store writes its customer information' using errcode = '42501';
  end if;
  if jsonb_typeof(p_info) is distinct from 'object' then
    raise exception 'the customer information is an object' using errcode = '22023';
  end if;
  for v_key in select k from jsonb_object_keys(p_info) as k loop
    if v_key not in ('contact_phone', 'wifi_name', 'wifi_password', 'seller_name', 'seller_registration_no', 'seller_address') then
      raise exception 'unknown field %', v_key using errcode = '22023';
    end if;
    if jsonb_typeof(p_info -> v_key) not in ('string', 'null') then
      raise exception 'the field % is a text or null', v_key using errcode = '22023';
    end if;
  end loop;

  v_locked := app.code_attempt_gate('manager_store_info', v_store.tenant_id, v_store.id, v_uid, p_at);
  if v_locked is not null then
    return app.store_info_refused('rate_limited', null, v_locked);
  end if;
  perform app.code_attempt_record('manager_store_info', v_store.tenant_id, v_store.id, v_uid, p_at);

  select i.* into v_current from public.store_customer_info i where i.store_id = v_store.id for update;
  -- a missing key keeps the saved value; an empty text clears it
  v_phone := case when p_info ? 'contact_phone' then nullif(btrim(p_info ->> 'contact_phone'), '') else v_current.contact_phone end;
  v_wifi_name := case when p_info ? 'wifi_name' then nullif(btrim(p_info ->> 'wifi_name'), '') else v_current.wifi_name end;
  v_wifi_password := case when p_info ? 'wifi_password' then nullif(p_info ->> 'wifi_password', '') else v_current.wifi_password end;
  v_seller_name := case when p_info ? 'seller_name' then nullif(btrim(p_info ->> 'seller_name'), '') else v_current.seller_name end;
  v_registration := case when p_info ? 'seller_registration_no' then nullif(btrim(p_info ->> 'seller_registration_no'), '') else v_current.seller_registration_no end;
  v_seller_address := case when p_info ? 'seller_address' then nullif(btrim(p_info ->> 'seller_address'), '') else v_current.seller_address end;

  if v_phone is not null then
    if char_length(v_phone) > 30 then
      return app.store_info_refused('invalid', 'contact_phone');
    end if;
    v_phone := app.loyalty_normalize_phone(v_phone);
    if v_phone is null then
      return app.store_info_refused('invalid', 'contact_phone');
    end if;
  end if;
  if not app.store_info_text_valid(v_wifi_name, 64) then
    return app.store_info_refused('invalid', 'wifi_name');
  end if;
  if not app.store_wifi_password_valid(v_wifi_password) then
    return app.store_info_refused('invalid', 'wifi_password');
  end if;
  if v_wifi_password is not null and v_wifi_name is null then
    return app.store_info_refused('invalid', 'wifi_name');
  end if;
  if not app.store_info_text_valid(v_seller_name, 120) then
    return app.store_info_refused('invalid', 'seller_name');
  end if;
  if not app.store_registration_no_valid(v_registration) then
    return app.store_info_refused('invalid', 'seller_registration_no');
  end if;
  if not app.store_info_text_valid(v_seller_address, 200) then
    return app.store_info_refused('invalid', 'seller_address');
  end if;

  insert into public.store_customer_info as i (store_id, tenant_id, contact_phone, wifi_name, wifi_password, seller_name, seller_registration_no,
    seller_address, created_by, created_at, updated_by, updated_at)
  values (v_store.id, v_store.tenant_id, v_phone, v_wifi_name, v_wifi_password, v_seller_name, v_registration, v_seller_address, v_uid, p_at, v_uid, p_at)
  on conflict (store_id) do update
  set contact_phone = excluded.contact_phone, wifi_name = excluded.wifi_name, wifi_password = excluded.wifi_password,
      seller_name = excluded.seller_name, seller_registration_no = excluded.seller_registration_no, seller_address = excluded.seller_address,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  return jsonb_build_object('state', 'saved', 'refusal', null, 'field', null, 'retry_at', null, 'info', app.store_customer_info_json(v_store.id));
end;
$$;

comment on function app.manager_set_store_info(uuid, jsonb, timestamptz) is 'Quản lý → Cửa hàng "Lưu": an owner or manager of the store saves its customer information ({contact_phone, wifi_name, wifi_password, seller_name, seller_registration_no, seller_address}, each a text or null; a missing key keeps the saved value, an empty text clears it; texts but the password are trimmed). Refusals {state: refused, refusal, field}: invalid with the field (a phone app.loyalty_normalize_phone cannot read; a Wi-Fi name or password over 64 characters or with control characters; a password without a name; a seller name over 120 or an address over 200 characters or on several lines; a registration number that is not 1 to 30 letters, digits, spaces, dots, slashes and hyphens with a digit) and rate_limited with retry_at (30 saves of a caller, 300 of a store in 15 minutes); then {state: saved, info} with the phone as E.164; 42501 for anyone else or an unknown store; 22023 for a body that is not an object, an unknown key or a value that is not a text or null';

-- 4. customer_home: the store's phone, Wi-Fi, seller and booking promise, when set ---------------------------------------

create or replace function app.customer_home()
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
    'menu', '[]'::jsonb
  );
end;
$function$;

comment on function app.customer_home() is 'RPC core (customer session): programme, OA, legal texts, the stores of the app with their receipt numbering, loyalty confirmation mode (pos_sync or staff) and whether counter claims are open, and, when set (C08, ADR-076), each store''s contact_phone (E.164), wifi {name, password}, seller {name, registration_no, address} and booking {answer_minutes} (a store with ordering settings that takes bookings); and the menu';

-- 5. Public wrappers and grants -----------------------------------------------------------------------------------------

create function public.manager_store_info(p_store uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.manager_store_info(p_store); $$;
comment on function public.manager_store_info(uuid) is 'RPC for Quản lý → Cửa hàng (counter) and Cài đặt → Cửa hàng (web): app.manager_store_info';

create function public.manager_set_store_info(p_store uuid, p_info jsonb)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_set_store_info(p_store, p_info, now()); $$;
comment on function public.manager_set_store_info(uuid, jsonb) is 'RPC for Quản lý → Cửa hàng "Lưu": app.manager_set_store_info at the current time';

revoke all on function app.store_info_text_valid(text, integer), app.store_wifi_password_valid(text), app.store_registration_no_valid(text),
  app.store_customer_info_json(uuid), app.manager_store_info(uuid), app.store_info_refused(text, text, timestamptz),
  app.manager_set_store_info(uuid, jsonb, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.manager_store_info(uuid), public.manager_set_store_info(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.manager_store_info(uuid), public.manager_set_store_info(uuid, jsonb) to authenticated;
