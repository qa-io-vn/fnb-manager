-- C13 follow-up (ADR-074): the placement's answer keeps "order" for the order placed, so a voucher held by another open
-- order is named as held_by in the refusal; and a customer's vouchers are part of their data: the customer's copy (C19
-- "Tải bản sao dữ liệu", customer_export_data) and the owner's data-subject export (dsr_export) list them with their
-- offer, how they were issued, their state and dates and the order that held or used them. Vouchers are deleted with the
-- login (C19 "Xóa tài khoản", dsr_delete) by their foreign key, and an order keeps its discount and the offer's name
-- without the link.

-- 1. A voucher held by another order ------------------------------------------------------------------------------------

create or replace function app.order_voucher_terms(
  p_voucher public.offer_vouchers,
  p_login_id uuid,
  p_brand_id uuid,
  p_store public.stores,
  p_priced jsonb,
  p_at timestamptz
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_coupon public.coupons;
  v_holder public.orders;
  v_date date;
  v_priced jsonb;
begin
  -- another customer's voucher, another brand's, or an unknown id: one answer
  if p_voucher.id is null or p_voucher.customer_login_id is distinct from p_login_id or p_voucher.brand_id is distinct from p_brand_id then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_unknown');
  end if;
  select c.* into v_coupon from public.coupons c where c.id = p_voucher.coupon_id;
  if p_voucher.status in ('used', 'void') then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_used');
  end if;
  if p_voucher.status = 'held' then
    select o.* into v_holder from public.orders o where o.id = p_voucher.order_id;
    -- an order whose payment window passed gives the voucher back at the next placement (or the minute job)
    if not (v_holder.status = 'awaiting_payment' and v_holder.payment_due_at <= p_at) then
      return jsonb_build_object('ok', false, 'refusal', 'voucher_held',
        'held_by', jsonb_build_object('id', v_holder.id, 'display_no', app.order_display_no(v_holder.order_no), 'status', v_holder.status));
    end if;
  end if;
  v_date := app.store_business_date(p_store.id, p_at);
  if p_voucher.expires_at <= p_at or v_coupon.status = 'retired' or (v_coupon.valid_until is not null and v_date > v_coupon.valid_until) then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_expired');
  end if;
  if not v_coupon.active or (v_coupon.valid_from is not null and v_date < v_coupon.valid_from) then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_unavailable');
  end if;
  if v_coupon.store_ids is not null and not (p_store.id = any (v_coupon.store_ids)) then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_store');
  end if;
  if not app.coupon_window_open(v_coupon, p_store.timezone, p_at) then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_outside_window', 'window', jsonb_build_object(
      'days', (select jsonb_agg(d order by d) from unnest(v_coupon.window_days) as u (d)),
      'from', to_char(v_coupon.window_from, 'HH24:MI'), 'to', to_char(v_coupon.window_to, 'HH24:MI')));
  end if;
  if (p_priced ->> 'subtotal')::numeric < v_coupon.min_bill_amount then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_min_bill', 'min_bill', v_coupon.min_bill_amount::bigint);
  end if;
  v_priced := app.order_voucher_discount(v_coupon, p_priced -> 'lines');
  if v_priced is null then
    return jsonb_build_object('ok', false, 'refusal', 'voucher_not_applicable');
  end if;
  return jsonb_build_object('ok', true, 'kind', 'voucher', 'voucher_id', p_voucher.id, 'name', v_coupon.name, 'reward_kind', v_coupon.reward_kind,
    'discount', (v_priced ->> 'discount')::numeric::bigint, 'line_no', (v_priced ->> 'line_no')::integer);
end;
$$;

comment on function app.order_voucher_terms(public.offer_vouchers, uuid, uuid, public.stores, jsonb, timestamptz) is 'whether a voucher applies to priced lines at a store at an instant (the server''s clock), first refusal that holds: voucher_unknown (not the login''s, another brand''s, or none), voucher_used (used or void), voucher_held (on another order that is still open; one whose payment window passed counts as given back) with held_by (the order holding it), voucher_expired (its last day or the offer''s passed, or the offer retired), voucher_unavailable (the offer off, or before its first day), voucher_store, voucher_outside_window with the window, voucher_min_bill with the minimum, voucher_not_applicable (nothing covered or nothing off); else {ok, kind, voucher_id, name, reward_kind, discount, line_no}';

-- 2. The customer's copy of their data ----------------------------------------------------------------------------------

create or replace function app.customer_export_data(p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
      'joined', v_login.customer_id is not null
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
    'offers', jsonb_array_length(v_out -> 'offers')
  );
  insert into app.customer_data_exports (tenant_id, customer_login_id, exported_at, counts) values (v_login.tenant_id, v_login.id, p_at, v_counts);
  return v_out || jsonb_build_object('counts', v_counts);
end;
$$;

comment on function app.customer_export_data(timestamptz) is 'C19 "Tải bản sao dữ liệu": everything the platform holds about the caller''s customer login as one JSON (the login and its Zalo user id, the joined customer''s name, phone and dates, memberships and consent records, the stamp card with every reward and ledger entry, every order with its lines and money as the customer sees them, the counter orders attached to the card, the requests with the contact typed, the company invoice requests and the saved companies, the staff calls, the order blocks, the inbox (C12) with what was read and when, the offers'' vouchers (C13) with their state, dates and order, an open deletion request, and what is never kept), nothing of anyone else; each export recorded with its counts only; 42501 without a customer session';

-- 3. The owner's data-subject export ------------------------------------------------------------------------------------

create or replace function public.dsr_export(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.data_subject_requests;
  v_customer public.customers;
  v_owner boolean;
  v_invoices jsonb;
  v_memberships jsonb;
  v_ledger jsonb;
  v_stamps jsonb;
  v_claims jsonb;
  v_redemptions jsonb;
  v_consents jsonb;
  v_messages jsonb;
  v_inbox jsonb;
  v_vouchers jsonb;
  v_counts jsonb;
  v_at timestamptz := now();
begin
  v_request := app.dsr_request_for_caller(p_request_id, 'dsr_export');
  select c.* into v_customer from public.customers c where c.id = v_request.subject_id and c.tenant_id = v_request.tenant_id;
  if v_customer.id is null then
    raise exception 'the customer of this request no longer exists' using errcode = '22023';
  end if;
  v_owner := app.has_store_scope(v_request.tenant_id, null, array['owner']::public.tenant_role[]);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', i.id, 'external_id', i.external_id, 'sold_at', i.sold_at, 'business_date', i.business_date, 'net_amount', i.net_amount,
    'customer_name', i.customer_name,
    'customer_phone', case when v_owner then i.customer_phone else app.loyalty_masked_phone(i.customer_phone) end
  ) order by i.sold_at, i.id), '[]'::jsonb) into v_invoices
  from public.invoices i
  where i.tenant_id = v_request.tenant_id
    and (i.customer_id = v_customer.id or (v_customer.phone is not null and app.loyalty_normalize_phone(i.customer_phone) = v_customer.phone));
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id, 'programme_id', m.programme_id, 'joined_at', m.joined_at, 'channel', m.channel, 'status', m.status
  ) order by m.joined_at, m.id), '[]'::jsonb) into v_memberships
  from public.memberships m
  where m.tenant_id = v_request.tenant_id and m.customer_id = v_customer.id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', l.id, 'membership_id', l.membership_id, 'entry_kind', l.entry_kind, 'stamp_delta', l.stamp_delta, 'point_delta', l.point_delta,
    'value_amount', l.value_amount, 'invoice_id', l.invoice_id, 'business_date', l.business_date, 'pending', l.pending,
    'reason', l.reason, 'occurred_at', l.occurred_at, 'expires_at', l.expires_at
  ) order by l.occurred_at, l.id), '[]'::jsonb) into v_ledger
  from public.loyalty_ledger l
  join public.memberships m on m.id = l.membership_id
  where m.tenant_id = v_request.tenant_id and m.customer_id = v_customer.id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'membership_id', s.membership_id, 'earned_at', s.earned_at, 'expires_at', s.expires_at, 'state', s.state, 'closed_at', s.closed_at
  ) order by s.earned_at, s.id), '[]'::jsonb) into v_stamps
  from public.stamps s
  join public.memberships m on m.id = s.membership_id
  where m.tenant_id = v_request.tenant_id and m.customer_id = v_customer.id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', q.id, 'membership_id', q.membership_id, 'store_id', q.store_id, 'business_date', q.business_date, 'receipt_no', q.receipt_no,
    'amount', q.amount, 'status', q.status, 'created_at', q.created_at, 'closed_at', q.closed_at
  ) order by q.created_at, q.id), '[]'::jsonb) into v_claims
  from public.receipt_claims q
  join public.memberships m on m.id = q.membership_id
  where m.tenant_id = v_request.tenant_id and m.customer_id = v_customer.id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'membership_id', r.membership_id, 'coupon_id', r.coupon_id, 'code', r.code, 'state', r.state,
    'held_at', r.held_at, 'confirmed_at', r.confirmed_at, 'released_at', r.released_at
  ) order by r.held_at, r.id), '[]'::jsonb) into v_redemptions
  from public.redemptions r
  join public.memberships m on m.id = r.membership_id
  where m.tenant_id = v_request.tenant_id and m.customer_id = v_customer.id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', k.id, 'purpose', k.purpose, 'channel', k.channel, 'policy_version', k.policy_version,
    'granted_at', k.granted_at, 'revoked_at', k.revoked_at
  ) order by k.granted_at, k.id), '[]'::jsonb) into v_consents
  from public.consent_records k
  where k.tenant_id = v_request.tenant_id and k.subject_type = 'customer' and k.subject_id = v_customer.id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', o.id, 'channel', o.channel, 'purpose', o.purpose, 'template_ref', o.template_ref, 'sent_at', o.sent_at, 'status', o.status
  ) order by o.sent_at, o.id), '[]'::jsonb) into v_messages
  from public.outbound_messages o
  where o.tenant_id = v_request.tenant_id and o.subject_type = 'customer' and o.subject_id = v_customer.id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', x.id, 'kind', x.kind, 'created_at', x.created_at, 'read_at', x.read_at, 'params', x.params, 'title', x.title, 'line', x.line,
    'order_id', x.order_id
  ) order by x.created_at, x.seq), '[]'::jsonb) into v_inbox
  from app.customer_inbox x
  join app.customer_logins l on l.id = x.customer_login_id
  where l.tenant_id = v_request.tenant_id and l.customer_id = v_customer.id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', v.id, 'offer', c.name, 'source', v.source, 'status', v.status, 'issued_at', v.issued_at, 'expires_at', v.expires_at, 'used_at', v.used_at,
    'released_at', v.released_at, 'order_id', v.order_id
  ) order by v.issued_at, v.id), '[]'::jsonb) into v_vouchers
  from public.offer_vouchers v
  join public.coupons c on c.id = v.coupon_id
  join app.customer_logins l on l.id = v.customer_login_id
  where l.tenant_id = v_request.tenant_id and l.customer_id = v_customer.id;
  if v_request.status = 'received' then
    update public.data_subject_requests r set status = 'in_progress' where r.id = v_request.id;
  end if;

  v_counts := jsonb_build_object(
    'invoices', jsonb_array_length(v_invoices), 'memberships', jsonb_array_length(v_memberships),
    'loyalty_ledger', jsonb_array_length(v_ledger), 'stamps', jsonb_array_length(v_stamps),
    'receipt_claims', jsonb_array_length(v_claims), 'redemptions', jsonb_array_length(v_redemptions),
    'consent_records', jsonb_array_length(v_consents), 'messages', jsonb_array_length(v_messages),
    'inbox', jsonb_array_length(v_inbox), 'offer_vouchers', jsonb_array_length(v_vouchers)
  );
  -- ADR-054: who made a copy and when, with the counts only; the copy itself is never stored
  insert into public.data_subject_request_actions (
    tenant_id, request_id, action, acted_by, acted_at, counts, first_response_due_at, completion_due_at, responded_on_time, completed_on_time
  )
  values (
    v_request.tenant_id, v_request.id, 'export', (select auth.uid()), v_at, v_counts, v_request.first_response_due_at, v_request.completion_due_at,
    coalesce(v_request.responded_at, v_at) <= v_request.first_response_due_at, v_at <= v_request.completion_due_at
  );
  return jsonb_build_object(
    'request', jsonb_build_object('id', v_request.id, 'request_type', v_request.request_type, 'received_at', v_request.received_at),
    'exported_at', v_at,
    'customer', jsonb_build_object(
      'id', v_customer.id, 'name', v_customer.name,
      'phone', case when v_owner then v_customer.phone else app.loyalty_masked_phone(v_customer.phone) end,
      'first_seen_at', v_customer.first_seen_at, 'last_seen_at', v_customer.last_seen_at
    ),
    'invoices', v_invoices,
    'memberships', v_memberships,
    'loyalty_ledger', v_ledger,
    'stamps', v_stamps,
    'receipt_claims', v_claims,
    'redemptions', v_redemptions,
    'consent_records', v_consents,
    'messages', v_messages,
    'inbox', v_inbox,
    'offer_vouchers', v_vouchers,
    'counts', v_counts
  );
end;
$$;

comment on function public.dsr_export(uuid) is 'RPC for owners and managers with every store (42501 for every other caller, a customer session included): every row of the customer of a data-subject request of their tenant as one JSON (the customer, the customer fields of invoices, memberships, ledger, stamps, claims, redemptions, consent records, message log rows, and the inbox items and offer vouchers of the customer''s Zalo logins, with the counts) and nothing of another customer or tenant; the full phone only for an owner, masked for a manager; moves a received request to in_progress and records an export action in data_subject_request_actions (the caller, the moment, the counts; never the content, ADR-054) at every answer; 22023 for a request about staff, naming no customer, rejected or whose customer is gone';
