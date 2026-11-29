-- C08 "Tôi" (the owner's plan, phase 2: "Màn Tôi đầy đủ (C08)"; GA-049 and GA-054; ADR-076): a customer's favourite
-- items (C19 "Món yêu thích", the star on C03) and feedback to the shop (C18 "Góp ý cho quán"), which the store's owners
-- and managers read and answer on the counter (Quản lý → Góp ý).
--
-- 1. public.customer_favourites: one row per Zalo login and menu item of the app's brand, at most 50 a login. Written
--    only by customer_set_favourite (idempotent: on twice is one row, off for an item not starred changes nothing); only
--    an item the brand shows can be starred; a hidden item stays until the customer removes it, marked not shown.
-- 2. public.customer_feedback: a login's text (1 to 500 characters, line breaks kept, no other control character), an
--    optional rating (1 to 5), an optional order of the login at the store, and the state new -> read -> answered with
--    who and when; answered is final. Sent only by customer_send_feedback: one request id one feedback, at most 3 a login
--    in any 24 hours, calls limited as well; read and answered only by owners and managers of the store
--    (manager_feedback, manager_read_feedback, manager_answer_feedback); the customer reads their own with the answer
--    (customer_my_feedback). Shown as plain text everywhere.
-- 3. No API role reads either table: both go with the login (C19's deletion, dsr_delete) and are in the customer's copy
--    and the owner's DSR export (migration customer_me_data_rights). Feedback is deleted 180 days after it was sent
--    (app.purge_customer_feedback, hourly).

-- 1. Rate limits ----------------------------------------------------------------------------------------------------------

alter table app.code_attempt_policies drop constraint code_attempt_policies_endpoint_check;
alter table app.code_attempt_policies add constraint code_attempt_policies_endpoint_check check (endpoint in (
  'staff_verify_redemption', 'staff_member_lookup', 'loyalty_member_lookup', 'customer_redeem', 'staff_submit_bill', 'customer_counter_claim',
  'customer_table', 'customer_call_staff', 'customer_place_order', 'request_app', 'request_website', 'staff_clock_in', 'counter_member_lookup',
  'customer_stamp_code', 'customer_invoice_request', 'customer_change_pickup', 'customer_inbox_read', 'customer_marketing', 'customer_claim_code',
  'manager_offer_write', 'manager_promo_code', 'manager_store_info', 'customer_favourite', 'customer_feedback', 'manager_feedback_answer'
));
insert into app.code_attempt_policies (endpoint, counts, caller_max, scope_max, window_length, lockout)
values
  ('customer_favourite', 'calls', 60, 10000, interval '15 minutes', interval '15 minutes'),
  ('customer_feedback', 'calls', 20, 2000, interval '15 minutes', interval '15 minutes'),
  ('manager_feedback_answer', 'calls', 60, 600, interval '15 minutes', interval '15 minutes');

-- 2. Favourites -----------------------------------------------------------------------------------------------------------

create function app.customer_favourites_max()
returns integer
language sql
immutable
set search_path = ''
as $$ select 50; $$;

comment on function app.customer_favourites_max() is 'C19: the most items a login keeps as favourites (GA-049)';

create table public.customer_favourites (
  customer_login_id uuid not null references app.customer_logins (id) on delete cascade,
  menu_item_id uuid not null,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  brand_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (customer_login_id, menu_item_id),
  foreign key (brand_id, menu_item_id) references public.menu_items (brand_id, id) on delete cascade,
  foreign key (tenant_id, brand_id) references public.brands (tenant_id, id) on delete cascade
);

create index customer_favourites_item_idx on public.customer_favourites (menu_item_id);
create index customer_favourites_tenant_idx on public.customer_favourites (tenant_id);
create index customer_favourites_brand_idx on public.customer_favourites (brand_id, menu_item_id);

comment on table public.customer_favourites is 'C19 "Món yêu thích" (GA-049, ADR-076): the menu items a customer''s Zalo login starred, of the app''s brand, at most 50 a login (app.customer_favourites_max); written only by customer_set_favourite, read only by customer_favourites; read by no API role; deleted with the login (C19, dsr_delete) or the item; in the customer''s copy and the owner''s DSR export';

alter table public.customer_favourites enable row level security;
revoke all on public.customer_favourites from public, anon, authenticated;

create function app.customer_login_brand(p_login app.customer_logins)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select a.brand_id from public.zalo_apps a where a.id = p_login.zalo_app_id and a.tenant_id = p_login.tenant_id;
$$;

comment on function app.customer_login_brand(app.customer_logins) is 'the brand of a customer login''s Zalo App; internal';

create function app.customer_favourites_json(p_login app.customer_logins)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
          'item_id', i.id,
          'name', i.name,
          'photo_path', i.photo_path,
          'shown', i.visible and c.visible and not i.restricted,
          'added_at', f.created_at
        ) order by f.created_at desc, i.id)
      from public.customer_favourites f
      join public.menu_items i on i.id = f.menu_item_id and i.brand_id = f.brand_id
      join public.menu_categories c on c.id = i.category_id and c.brand_id = i.brand_id
      where f.customer_login_id = p_login.id
    ), '[]'::jsonb),
    'count', (select count(*) from public.customer_favourites f where f.customer_login_id = p_login.id),
    'max', app.customer_favourites_max()
  );
$$;

comment on function app.customer_favourites_json(app.customer_logins) is 'a login''s favourites, the most recently starred first: the item''s id, name and photo path, whether the brand shows it (a hidden or restricted item stays until removed) and when it was starred; with the count and the maximum; never a price (the app reads prices from the store''s menu)';

create function app.customer_favourites()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_session();
begin
  return app.customer_favourites_json(v_login);
end;
$$;

comment on function app.customer_favourites() is 'C19 "Món yêu thích": the caller''s own favourites (app.customer_favourites_json); 42501 without a customer session';

create function app.customer_set_favourite(p_item_id uuid, p_on boolean, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_session();
  v_brand uuid;
  v_locked timestamptz;
  v_rows integer;
  v_count integer;
begin
  if p_item_id is null or p_on is null then
    raise exception 'a favourite names an item and whether it is on' using errcode = '22023';
  end if;
  v_brand := app.customer_login_brand(v_login);
  v_locked := app.code_attempt_gate('customer_favourite', v_login.tenant_id, null, v_login.user_id, p_at);
  if v_locked is not null then
    return jsonb_build_object('state', 'refused', 'refusal', 'rate_limited', 'retry_at', v_locked, 'on', null, 'changed', false,
      'count', null, 'max', app.customer_favourites_max());
  end if;
  perform app.code_attempt_record('customer_favourite', v_login.tenant_id, null, v_login.user_id, p_at);
  perform pg_advisory_xact_lock(hashtextextended('fnb-customer-favourites:' || v_login.id::text, 0));

  if not p_on then
    delete from public.customer_favourites f where f.customer_login_id = v_login.id and f.menu_item_id = p_item_id;
    get diagnostics v_rows = row_count;
    select count(*) into v_count from public.customer_favourites f where f.customer_login_id = v_login.id;
    return jsonb_build_object('state', 'ok', 'refusal', null, 'retry_at', null, 'on', false, 'changed', v_rows > 0, 'count', v_count,
      'max', app.customer_favourites_max());
  end if;

  if exists (select 1 from public.customer_favourites f where f.customer_login_id = v_login.id and f.menu_item_id = p_item_id) then
    select count(*) into v_count from public.customer_favourites f where f.customer_login_id = v_login.id;
    return jsonb_build_object('state', 'ok', 'refusal', null, 'retry_at', null, 'on', true, 'changed', false, 'count', v_count,
      'max', app.customer_favourites_max());
  end if;
  if v_brand is null or not exists (
    select 1
    from public.menu_items i
    join public.menu_categories c on c.id = i.category_id and c.brand_id = i.brand_id
    where i.id = p_item_id and i.brand_id = v_brand and i.visible and c.visible and not i.restricted
  ) then
    return jsonb_build_object('state', 'refused', 'refusal', 'unknown_item', 'retry_at', null, 'on', false, 'changed', false, 'count', null,
      'max', app.customer_favourites_max());
  end if;
  select count(*) into v_count from public.customer_favourites f where f.customer_login_id = v_login.id;
  if v_count >= app.customer_favourites_max() then
    return jsonb_build_object('state', 'refused', 'refusal', 'too_many', 'retry_at', null, 'on', false, 'changed', false, 'count', v_count,
      'max', app.customer_favourites_max());
  end if;
  insert into public.customer_favourites (customer_login_id, menu_item_id, tenant_id, brand_id, created_at)
  values (v_login.id, p_item_id, v_login.tenant_id, v_brand, p_at);
  return jsonb_build_object('state', 'ok', 'refusal', null, 'retry_at', null, 'on', true, 'changed', true, 'count', v_count + 1,
    'max', app.customer_favourites_max());
end;
$$;

comment on function app.customer_set_favourite(uuid, boolean, timestamptz) is 'the star on C03 and C19: stars (p_on true) or unstars an item for the caller''s login; idempotent (starring a starred item or unstarring one that is not changes nothing: changed false); answers {state: ok, on, changed, count, max}; refusals rate_limited with retry_at (60 calls of a login, 10,000 of a tenant in 15 minutes), unknown_item (not an item the app''s brand shows: another brand''s, hidden, restricted or unknown alike) and too_many (50 already); calls of one login are serialised; 22023 without an item or a state; 42501 without a customer session';

-- 3. Feedback -------------------------------------------------------------------------------------------------------------

create function app.feedback_text(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  -- line breaks read as \n, spaces and line breaks around the text dropped, composed as NFC; null unless 1 to 500
  -- characters with no control character but the line break
  select case
    when v.t is not null and char_length(v.t) between 1 and 500 and replace(v.t, E'\n', '') !~ '[[:cntrl:]]' then v.t
  end
  from (
    select nullif(btrim(normalize(regexp_replace(p_text, E'\r\n?', E'\n', 'g'), NFC), E' \n\t'), '') as t
  ) v;
$$;

comment on function app.feedback_text(text) is 'a feedback or an answer as the database keeps it: line breaks as \n, the spaces and line breaks around it dropped, composed (NFC); null unless 1 to 500 characters without a control character other than the line break';

create table public.customer_feedback (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  store_id uuid not null,
  customer_login_id uuid not null references app.customer_logins (id) on delete cascade,
  client_request_id uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  order_id uuid references public.orders (id) on delete set null,
  body text not null check (app.feedback_text(body) is not distinct from body),
  rating smallint check (rating between 1 and 5),
  status text not null default 'new' check (status in ('new', 'read', 'answered')),
  version integer not null default 1 check (version >= 1),
  read_at timestamptz,
  read_by uuid references auth.users (id) on delete set null,
  answer text check (answer is null or app.feedback_text(answer) is not distinct from answer),
  answered_at timestamptz,
  answered_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null,
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (customer_login_id, client_request_id),
  foreign key (tenant_id, store_id) references public.stores (tenant_id, id) on delete cascade,
  check ((status = 'new') = (read_at is null)),
  check ((status = 'answered') = (answered_at is not null and answer is not null))
);

create index customer_feedback_store_idx on public.customer_feedback (store_id, status, created_at desc);
create index customer_feedback_login_idx on public.customer_feedback (customer_login_id, created_at desc);
create index customer_feedback_order_idx on public.customer_feedback (order_id) where order_id is not null;
create index customer_feedback_tenant_idx on public.customer_feedback (tenant_id);
create index customer_feedback_created_idx on public.customer_feedback (created_at);

comment on table public.customer_feedback is 'C18 "Góp ý cho quán" (GA-054, ADR-076): what a customer''s Zalo login told a store (1 to 500 characters, an optional rating 1 to 5, optionally about one of its orders there), once per request id; new -> read -> answered with who and when (answered is final, with the answer); sent only by customer_send_feedback (3 a login in 24 hours), read and answered only by owners and managers of the store through manager_feedback, manager_read_feedback and manager_answer_feedback, read back by the customer through customer_my_feedback; read by no API role; shown as plain text; deleted with the login (C19, dsr_delete) and 180 days after it was sent (app.purge_customer_feedback); in the customer''s copy and the owner''s DSR export';

create trigger customer_feedback_set_updated_at before update on public.customer_feedback for each row execute function app.set_updated_at();

alter table public.customer_feedback enable row level security;
revoke all on public.customer_feedback from public, anon, authenticated;

create function app.customer_feedback_daily_max()
returns integer
language sql
immutable
set search_path = ''
as $$ select 3; $$;

comment on function app.customer_feedback_daily_max() is 'C18: the most feedback a login sends in any 24 hours (GA-054)';

create function app.customer_feedback_retention()
returns interval
language sql
immutable
set search_path = ''
as $$ select interval '180 days'; $$;

comment on function app.customer_feedback_retention() is 'how long a feedback is kept after it was sent (180 days, as the store''s requests)';

create function app.feedback_json(p_feedback public.customer_feedback, p_for text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_feedback.id,
    'store', (select app.customer_store_code(s.code, s.external_id) from public.stores s where s.id = p_feedback.store_id),
    'status', p_feedback.status,
    'text', p_feedback.body,
    'rating', p_feedback.rating,
    'order_no', (select app.order_display_no(o.order_no) from public.orders o where o.id = p_feedback.order_id),
    'created_at', p_feedback.created_at,
    'read_at', p_feedback.read_at,
    'answer', p_feedback.answer,
    'answered_at', p_feedback.answered_at
  ) || case when p_for = 'manager' then jsonb_build_object(
    'version', p_feedback.version,
    'order_id', p_feedback.order_id,
    'read_by_name', app.offer_person_name(p_feedback.tenant_id, p_feedback.read_by),
    'answered_by_name', app.offer_person_name(p_feedback.tenant_id, p_feedback.answered_by)
  ) else '{}'::jsonb end;
$$;

comment on function app.feedback_json(public.customer_feedback, text) is 'a feedback as its customer sees it (the store, state, text, rating, order number, when it was read and the answer) or as a manager sees it (also the version, the order and who read and answered it); never who the customer is';

create function app.feedback_refused(p_refusal text, p_retry_at timestamptz default null)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('state', 'refused', 'refusal', p_refusal, 'retry_at', p_retry_at, 'replayed', false, 'feedback', null);
$$;

comment on function app.feedback_refused(text, timestamptz) is 'the answer of a refused feedback';

create function app.customer_send_feedback(p_feedback jsonb, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_session();
  v_request_id uuid;
  v_hash text;
  v_existing public.customer_feedback;
  v_store uuid;
  v_locked timestamptz;
  v_oldest timestamptz;
  v_text text;
  v_rating smallint;
  v_order uuid;
  v_row public.customer_feedback;
begin
  if jsonb_typeof(p_feedback) is distinct from 'object'
     or exists (select 1 from jsonb_object_keys(p_feedback) as k where k not in ('request_id', 'store', 'text', 'rating', 'order'))
     or jsonb_typeof(p_feedback -> 'request_id') is distinct from 'string'
     or (p_feedback ->> 'request_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or jsonb_typeof(p_feedback -> 'store') is distinct from 'string'
     or jsonb_typeof(p_feedback -> 'text') is distinct from 'string'
     or char_length(p_feedback ->> 'text') > 2000
     or (p_feedback ? 'rating' and jsonb_typeof(p_feedback -> 'rating') not in ('number', 'null'))
     or (p_feedback ? 'order' and jsonb_typeof(p_feedback -> 'order') not in ('string', 'null'))
     or (jsonb_typeof(p_feedback -> 'order') = 'string'
         and (p_feedback ->> 'order') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
    raise exception 'a feedback is {request_id, store, text, rating, order}' using errcode = '22023';
  end if;
  v_request_id := (p_feedback ->> 'request_id')::uuid;
  v_hash := app.sha256_hex(p_feedback::text);

  perform pg_advisory_xact_lock(hashtextextended('fnb-customer-feedback:' || v_login.id::text, 0));
  select f.* into v_existing from public.customer_feedback f where f.customer_login_id = v_login.id and f.client_request_id = v_request_id;
  if v_existing.id is not null then
    if v_existing.request_hash <> v_hash then
      return app.feedback_refused('request_conflict');
    end if;
    return jsonb_build_object('state', 'sent', 'refusal', null, 'retry_at', null, 'replayed', true, 'feedback', app.feedback_json(v_existing, 'customer'));
  end if;

  v_store := app.customer_app_store(v_login.zalo_app_id, p_feedback ->> 'store');
  if v_store is null then
    return app.feedback_refused('store_unknown');
  end if;
  v_locked := app.code_attempt_gate('customer_feedback', v_login.tenant_id, v_store, v_login.user_id, p_at);
  if v_locked is not null then
    return app.feedback_refused('rate_limited', v_locked);
  end if;
  perform app.code_attempt_record('customer_feedback', v_login.tenant_id, v_store, v_login.user_id, p_at);

  select min(f.created_at) into v_oldest
  from (
    select f.created_at from public.customer_feedback f
    where f.customer_login_id = v_login.id and f.created_at > p_at - interval '24 hours'
    order by f.created_at desc
    limit app.customer_feedback_daily_max()
  ) f
  having count(*) >= app.customer_feedback_daily_max();
  if v_oldest is not null then
    return app.feedback_refused('daily_limit', v_oldest + interval '24 hours');
  end if;

  v_text := app.feedback_text(p_feedback ->> 'text');
  if v_text is null then
    return app.feedback_refused('text_invalid');
  end if;
  if jsonb_typeof(p_feedback -> 'rating') = 'number' then
    if (p_feedback ->> 'rating')::numeric <> trunc((p_feedback ->> 'rating')::numeric)
       or (p_feedback ->> 'rating')::numeric not between 1 and 5 then
      return app.feedback_refused('rating_invalid');
    end if;
    v_rating := (p_feedback ->> 'rating')::smallint;
  end if;
  if jsonb_typeof(p_feedback -> 'order') = 'string' then
    select o.id into v_order from public.orders o
    where o.id = (p_feedback ->> 'order')::uuid and o.customer_login_id = v_login.id and o.store_id = v_store;
    if v_order is null then
      return app.feedback_refused('unknown_order');
    end if;
  end if;

  insert into public.customer_feedback (tenant_id, store_id, customer_login_id, client_request_id, request_hash, order_id, body, rating, created_at)
  values (v_login.tenant_id, v_store, v_login.id, v_request_id, v_hash, v_order, v_text, v_rating, p_at)
  returning * into v_row;
  return jsonb_build_object('state', 'sent', 'refusal', null, 'retry_at', null, 'replayed', false, 'feedback', app.feedback_json(v_row, 'customer'));
end;
$$;

comment on function app.customer_send_feedback(jsonb, timestamptz) is 'C18 "Gửi góp ý": the caller sends a store of the app''s brand a feedback {request_id, store, text, rating (1 to 5 or null), order (one of the caller''s orders at that store, or null)}. In order: 22023 for a malformed body; the same request id again answers the first feedback (replayed) or request_conflict when its content differs (a login''s calls are serialised); store_unknown; rate_limited with retry_at (20 calls of a login, 2,000 of a store in 15 minutes); daily_limit with retry_at (3 sent in the last 24 hours: the oldest of them plus 24 hours); text_invalid (app.feedback_text: 1 to 500 characters, line breaks kept); rating_invalid; unknown_order (another customer''s, another store''s or an unknown order alike); then the feedback, new; 42501 without a customer session';

create function app.customer_my_feedback(p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_session();
  v_window timestamptz := p_at - interval '24 hours';
  v_recent integer;
  v_oldest timestamptz;
begin
  select count(*), min(f.created_at) into v_recent, v_oldest
  from (
    select f.created_at from public.customer_feedback f
    where f.customer_login_id = v_login.id and f.created_at > v_window
    order by f.created_at desc
    limit app.customer_feedback_daily_max()
  ) f;
  return jsonb_build_object(
    'feedback', coalesce((
      select jsonb_agg(app.feedback_json(f, 'customer') order by f.created_at desc, f.id)
      from (select f.* from public.customer_feedback f where f.customer_login_id = v_login.id order by f.created_at desc, f.id limit 20) f
    ), '[]'::jsonb),
    'left_today', greatest(app.customer_feedback_daily_max() - v_recent, 0),
    'next_at', case when v_recent >= app.customer_feedback_daily_max() then v_oldest + interval '24 hours' end,
    'max_length', 500
  );
end;
$$;

comment on function app.customer_my_feedback(timestamptz) is 'C18: the caller''s own feedback, newest first (at most 20), each with its state and the store''s answer; how many more may be sent now (left_today, of 3 in 24 hours) and, at none, when the next may (next_at); 42501 without a customer session';

-- Managers: the store's feedback, opening one, answering it ------------------------------------------------------------

create function app.manager_feedback_store(p_store_id uuid)
returns public.stores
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
    raise exception 'only an owner or manager of the store reads its feedback' using errcode = '42501';
  end if;
  return v_store;
end;
$$;

comment on function app.manager_feedback_store(uuid) is 'the store whose feedback the caller may read and answer: an owner or manager in its scope; 42501 otherwise or for an unknown store; internal';

create function app.manager_feedback(p_store_id uuid, p_status text default null, p_limit integer default 50, p_at timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store public.stores := app.manager_feedback_store(p_store_id);
begin
  if p_status is not null and p_status not in ('open', 'answered') then
    raise exception 'a feedback filter is open or answered' using errcode = '22023';
  end if;
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception 'a limit is 1 to 200' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'feedback', coalesce((
      select jsonb_agg(app.feedback_json(f, 'manager') order by array_position(array['new', 'read', 'answered'], f.status), f.created_at desc, f.id)
      from (
        select f.* from public.customer_feedback f
        where f.store_id = v_store.id
          and f.created_at > p_at - app.customer_feedback_retention()
          and (p_status is null or (p_status = 'open' and f.status in ('new', 'read')) or (p_status = 'answered' and f.status = 'answered'))
        order by array_position(array['new', 'read', 'answered'], f.status), f.created_at desc, f.id
        limit p_limit
      ) f
    ), '[]'::jsonb),
    'new', (select count(*) from public.customer_feedback f where f.store_id = v_store.id and f.status = 'new'
      and f.created_at > p_at - app.customer_feedback_retention()),
    'open', (select count(*) from public.customer_feedback f where f.store_id = v_store.id and f.status in ('new', 'read')
      and f.created_at > p_at - app.customer_feedback_retention())
  );
end;
$$;

comment on function app.manager_feedback(uuid, text, integer, timestamptz) is 'Quản lý → Góp ý: a store''s feedback for its owners and managers, the new first, then the read, then the answered, each newest first (p_status open: new and read; answered; null: all; p_limit 1 to 200), with the new and open counts; never who the customer is; 42501 for anyone else and an unknown store; 22023 for another filter or limit';

create function app.manager_read_feedback(p_feedback_id uuid, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.customer_feedback;
begin
  select f.* into v_row from public.customer_feedback f where f.id = p_feedback_id;
  if v_row.id is null then
    raise exception 'only an owner or manager of the store reads its feedback' using errcode = '42501';
  end if;
  perform app.manager_feedback_store(v_row.store_id);
  select f.* into v_row from public.customer_feedback f where f.id = v_row.id for update;
  if v_row.status = 'new' then
    update public.customer_feedback f
    set status = 'read', read_at = p_at, read_by = (select auth.uid()), version = f.version + 1
    where f.id = v_row.id
    returning * into v_row;
    return jsonb_build_object('state', 'read', 'changed', true, 'feedback', app.feedback_json(v_row, 'manager'));
  end if;
  return jsonb_build_object('state', 'read', 'changed', false, 'feedback', app.feedback_json(v_row, 'manager'));
end;
$$;

comment on function app.manager_read_feedback(uuid, timestamptz) is 'Quản lý → Góp ý, opening a feedback: a new one becomes read with who and when (changed true); a read or answered one is left as it is (changed false); 42501 for an unknown feedback or one outside the caller''s stores';

create function app.manager_answer_feedback(p_feedback_id uuid, p_answer text, p_expected_version integer, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row public.customer_feedback;
  v_store public.stores;
  v_uid uuid := (select auth.uid());
  v_locked timestamptz;
  v_answer text;
begin
  select f.* into v_row from public.customer_feedback f where f.id = p_feedback_id;
  if v_row.id is null then
    raise exception 'only an owner or manager of the store answers its feedback' using errcode = '42501';
  end if;
  v_store := app.manager_feedback_store(v_row.store_id);
  select f.* into v_row from public.customer_feedback f where f.id = v_row.id for update;
  if p_expected_version is null then
    raise exception 'an answer names the version it read' using errcode = '22023';
  end if;
  v_locked := app.code_attempt_gate('manager_feedback_answer', v_store.tenant_id, v_store.id, v_uid, p_at);
  if v_locked is not null then
    return jsonb_build_object('state', 'refused', 'refusal', 'rate_limited', 'retry_at', v_locked, 'feedback', null);
  end if;
  perform app.code_attempt_record('manager_feedback_answer', v_store.tenant_id, v_store.id, v_uid, p_at);
  if v_row.status = 'answered' then
    return jsonb_build_object('state', 'refused', 'refusal', 'already_answered', 'retry_at', null, 'feedback', app.feedback_json(v_row, 'manager'));
  end if;
  if v_row.version <> p_expected_version then
    return jsonb_build_object('state', 'conflict', 'refusal', null, 'retry_at', null, 'feedback', app.feedback_json(v_row, 'manager'));
  end if;
  v_answer := app.feedback_text(p_answer);
  if v_answer is null then
    return jsonb_build_object('state', 'refused', 'refusal', 'answer_invalid', 'retry_at', null, 'feedback', app.feedback_json(v_row, 'manager'));
  end if;
  update public.customer_feedback f
  set status = 'answered', answer = v_answer, answered_at = p_at, answered_by = v_uid,
      read_at = coalesce(f.read_at, p_at), read_by = case when f.read_at is null then v_uid else f.read_by end,
      version = f.version + 1
  where f.id = v_row.id
  returning * into v_row;
  return jsonb_build_object('state', 'answered', 'refusal', null, 'retry_at', null, 'feedback', app.feedback_json(v_row, 'manager'));
end;
$$;

comment on function app.manager_answer_feedback(uuid, text, integer, timestamptz) is 'Quản lý → Góp ý "Gửi trả lời": an owner or manager of the store answers a new or read feedback with a text (app.feedback_text: 1 to 500 characters, line breaks kept) the customer reads in C18; the feedback becomes answered (final) with who and when, read too when it was not. Answers: answered; conflict (the version read is not the current one: someone else read or answered it since) with the feedback as it is; refused already_answered, answer_invalid, rate_limited with retry_at (60 answers of a caller, 600 of a store in 15 minutes); 42501 for an unknown feedback or one outside the caller''s stores; 22023 without a version';

-- 4. Retention ------------------------------------------------------------------------------------------------------------

create function app.purge_customer_feedback(p_at timestamptz default now(), p_limit integer default 20000)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_purged integer;
begin
  if p_at is null or p_limit is null or p_limit not between 1 and 100000 then
    raise exception 'a purge needs an instant and a limit of 1 to 100000' using errcode = '22023';
  end if;
  delete from public.customer_feedback f
  where f.id in (
    select x.id from public.customer_feedback x
    where x.created_at <= p_at - app.customer_feedback_retention()
    order by x.created_at
    limit p_limit
  );
  get diagnostics v_purged = row_count;
  return v_purged;
end;
$$;

comment on function app.purge_customer_feedback(timestamptz, integer) is 'the body of the pg_cron job customer-feedback-purge (hourly): deletes up to p_limit feedback sent 180 days or more before p_at, oldest first (the readers already leave them out); answers how many it deleted; no API role may run it';

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('customer-feedback-purge', '41 * * * *', 'select app.purge_customer_feedback(now())');
  end if;
end;
$$;

-- 5. Public wrappers and grants -----------------------------------------------------------------------------------------

create function public.customer_favourites()
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.customer_favourites(); $$;
comment on function public.customer_favourites() is 'RPC for the customer Mini App (C19 "Món yêu thích"): app.customer_favourites';

create function public.customer_set_favourite(p_item uuid, p_on boolean)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.customer_set_favourite(p_item, p_on, now()); $$;
comment on function public.customer_set_favourite(uuid, boolean) is 'RPC for the customer Mini App (the star on C03 and C19): app.customer_set_favourite at the current time';

create function public.customer_send_feedback(p_feedback jsonb)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.customer_send_feedback(p_feedback, now()); $$;
comment on function public.customer_send_feedback(jsonb) is 'RPC for the customer Mini App (C18 "Gửi góp ý"): app.customer_send_feedback at the current time';

create function public.customer_my_feedback()
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.customer_my_feedback(now()); $$;
comment on function public.customer_my_feedback() is 'RPC for the customer Mini App (C18): app.customer_my_feedback at the current time';

create function public.manager_feedback(p_store uuid, p_status text default null, p_limit integer default 50)
returns jsonb language sql stable security definer set search_path = ''
as $$ select app.manager_feedback(p_store, p_status, p_limit, now()); $$;
comment on function public.manager_feedback(uuid, text, integer) is 'RPC for the counter''s Quản lý → Góp ý: app.manager_feedback at the current time';

create function public.manager_read_feedback(p_feedback uuid)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_read_feedback(p_feedback, now()); $$;
comment on function public.manager_read_feedback(uuid) is 'RPC for the counter''s Quản lý → Góp ý, opening a feedback: app.manager_read_feedback at the current time';

create function public.manager_answer_feedback(p_feedback uuid, p_answer text, p_expected_version integer)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.manager_answer_feedback(p_feedback, p_answer, p_expected_version, now()); $$;
comment on function public.manager_answer_feedback(uuid, text, integer) is 'RPC for the counter''s Quản lý → Góp ý "Gửi trả lời": app.manager_answer_feedback at the current time';

do $$
declare
  v_fn regprocedure;
begin
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
      and p.proname in ('customer_favourites_max', 'customer_login_brand', 'customer_favourites_json', 'customer_favourites', 'customer_set_favourite',
        'feedback_text', 'customer_feedback_daily_max', 'customer_feedback_retention', 'feedback_json', 'feedback_refused', 'customer_send_feedback',
        'customer_my_feedback', 'manager_feedback_store', 'manager_feedback', 'manager_read_feedback', 'manager_answer_feedback', 'purge_customer_feedback')
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.customer_favourites(), public.customer_set_favourite(uuid, boolean), public.customer_send_feedback(jsonb),
  public.customer_my_feedback(), public.manager_feedback(uuid, text, integer), public.manager_read_feedback(uuid),
  public.manager_answer_feedback(uuid, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.customer_favourites(), public.customer_set_favourite(uuid, boolean), public.customer_send_feedback(jsonb),
  public.customer_my_feedback(), public.manager_feedback(uuid, text, integer), public.manager_read_feedback(uuid),
  public.manager_answer_feedback(uuid, text, integer)
  to authenticated;
