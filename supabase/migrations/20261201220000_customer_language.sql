-- The customer's language (ADR-080, screen 28): Tôi → Cài đặt → "Ngôn ngữ" with "Theo Zalo" (follow_zalo, the default:
-- the language Zalo itself runs in, as the app already detects), "Tiếng Việt" (vi) and "English" (en). The app keeps
-- the choice on the phone; the server keeps it on the customer's login of the brand's app (app.customer_logins: the
-- record the app's orders, inbox, favourites and stamp card already hang on, deleted with the account), set by the
-- signed-in customer through customer_set_language and read back by customer_wallet (the member read) and
-- customer_home (every signed-in customer), exported with the customer's data. Nothing is sent in English yet: the
-- choice is kept for the messages that will read it.

alter table app.customer_logins
  add column language text not null default 'follow_zalo' constraint customer_logins_language_check check (language in ('follow_zalo', 'vi', 'en')),
  add column language_set_at timestamptz;

comment on column app.customer_logins.language is 'the language the customer chose in the app (ADR-080): follow_zalo (Zalo''s own language, the default), vi or en';
comment on column app.customer_logins.language_set_at is 'when the customer last changed the language, null before';

create function app.customer_set_language(p_language text, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins;
  v_changed boolean;
begin
  if p_language is null or p_language not in ('follow_zalo', 'vi', 'en') then
    raise exception 'a language is follow_zalo, vi or en' using errcode = '22023';
  end if;
  v_login := app.customer_session();
  update app.customer_logins l
  set language = p_language, language_set_at = p_at, updated_at = p_at
  where l.id = v_login.id and l.language is distinct from p_language;
  v_changed := found;
  return jsonb_build_object('language', p_language, 'changed', v_changed);
end;
$$;

comment on function app.customer_set_language(text, timestamptz) is '"Ngôn ngữ" in Tôi → Cài đặt (ADR-080): the signed-in customer''s language for the brand''s app, follow_zalo, vi or en (22023 otherwise, before the session is read); kept on the customer''s own login only (42501 without a customer session); idempotent: the same language again answers changed false and writes nothing. Answers {language, changed}';

create function public.customer_set_language(p_language text)
returns jsonb language sql volatile security definer set search_path = ''
as $$ select app.customer_set_language(p_language, now()); $$;
comment on function public.customer_set_language(text) is 'RPC for the customer Mini App: app.customer_set_language at the current time';

-- The reads that carry it (redefinitions of the functions as they stand, changed only there)

-- customer_wallet: as before, with the changes this migration names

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
          'store_name', s.name,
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
        'store_name', s.name,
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
$function$
;

-- customer_home: as before, with the changes this migration names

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
$function$
;

-- customer_export_data: as before, with the changes this migration names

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
        'store_name', (select s.name from public.stores s where s.id = o.store_id),
        'money', app.order_money_json(o.id, 'customer')) order by o.placed_at, o.id)
      from public.orders o where o.customer_login_id = v_login.id
    ), '[]'::jsonb),
    'attached_orders', coalesce((
      select jsonb_agg(jsonb_build_object('order_no', app.order_display_no(o.order_no), 'business_date', o.business_date,
        'store_name', (select s.name from public.stores s where s.id = o.store_id), 'status', o.status, 'total', o.total::bigint,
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
      select jsonb_agg(jsonb_build_object('store_name', s.name, 'table', t.label, 'created_at', c.created_at, 'acknowledged_at', c.acknowledged_at)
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
      select jsonb_agg(jsonb_build_object('store_name', s.name, 'created_at', f.created_at, 'text', f.body, 'rating', f.rating,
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
$function$
;

comment on function app.customer_home() is 'the customer app''s start (C08): the programme, the OA, the legal documents, the brand''s stores with their customer information, and the signed-in customer''s language (follow_zalo, vi or en; ADR-080)';

revoke all on function app.customer_set_language(text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.customer_set_language(text) from public, anon, service_role;
grant execute on function public.customer_set_language(text) to authenticated;
comment on function app.customer_wallet(timestamptz) is 'RPC core (customer session): the member''s card, stamp cards, points, history (path E earns read matched_path bill), receipt claims, the bills waiting for the customer''s blind total (bills_to_confirm, never the staff total), the counter claims waiting or sent in the last 7 days (counter_claims, never a total; G-92) and the deletion request state; balances at the moment (ADR-047: a credit past its expiry is out before the nightly run writes its row), the points balance never below zero (greatest(0, ...), ADR-046); the stamp card and the next expiring points give the last valid day as valid_through (also under the old keys expires_on and on) and the instant as expires_at, the points being those that end at that instant; and the signed-in customer''s language (follow_zalo, vi or en; ADR-080)';
comment on function app.customer_export_data(timestamptz) is 'C19 "Tải bản sao dữ liệu": everything the platform holds about the caller''s customer login as one JSON (the login and its Zalo user id, the joined customer''s name, phone and dates, memberships and consent records, the stamp card with every reward and ledger entry, every order with its lines and money as the customer sees them, the counter orders attached to the card, the requests with the contact typed, the company invoice requests and the saved companies, the staff calls, the order blocks, the inbox (C12) with what was read and when, the offers'' vouchers (C13) with their state, dates and order, the favourites (C19) with when each was starred, the feedback (C18) with its store, text, rating, order, state and the store''s answer, an open deletion request, and what is never kept), nothing of anyone else; each export recorded with its counts only; 42501 without a customer session; the login''s language is in login (ADR-080)';
