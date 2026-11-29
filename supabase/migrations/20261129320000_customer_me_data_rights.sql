-- C08 "Tôi" (ADR-076): the customer's favourites (C19) and feedback (C18) in the customer's rights, as the inbox and the
-- vouchers before them (migrations customer_inbox and voucher_data_rights).
--
-- 1. Deleting the account (C19 "Xóa tài khoản", customer_delete_account) counts both; the rows go with the login (foreign
--    keys on delete cascade), as they do in the owner's data-subject deletion (dsr_delete deletes the customer's
--    logins).
-- 2. The customer's copy (C19 "Tải bản sao dữ liệu", customer_export_data) gains favourites (the item's name and when it
--    was starred) and feedback (the store, the text, the rating, the order number, the state and the store's answer),
--    with their counts.
-- 3. The owner's DSR export (dsr_export) gains the favourites and the feedback of the customer's Zalo logins, with their
--    counts.

-- 1. Deleting the account (C19) --------------------------------------------------------------------------------------------

create or replace function app.customer_delete_account(p_confirm boolean, p_at timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_login app.customer_logins := app.customer_session();
  v_open integer;
  v_refunds integer;
  v_counts jsonb;
  v_rows integer;
begin
  if p_confirm is distinct from true then
    raise exception 'deleting the account needs the customer''s confirmation' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fnb-customer-login:' || v_login.id::text, 0));
  if v_login.customer_id is not null then
    return jsonb_build_object('state', 'refused', 'refusal', 'member_request', 'deleted', false);
  end if;
  select count(*) filter (where o.status = any (app.order_open_statuses())),
         count(*) filter (where o.payment_status = 'refund_pending' or exists (
           select 1 from public.order_refunds r where r.order_id = o.id and r.status in ('due', 'pending', 'failed')))
  into v_open, v_refunds
  from public.orders o where o.customer_login_id = v_login.id;
  if v_open > 0 then
    return jsonb_build_object('state', 'refused', 'refusal', 'open_orders', 'deleted', false, 'orders', v_open);
  end if;
  if v_refunds > 0 then
    return jsonb_build_object('state', 'refused', 'refusal', 'refund_pending', 'deleted', false, 'orders', v_refunds);
  end if;

  update public.order_lines l set note = null
  where l.note is not null and l.order_id in (select o.id from public.orders o where o.customer_login_id = v_login.id);
  get diagnostics v_rows = row_count;
  v_counts := jsonb_build_object('line_notes_cleared', v_rows);
  update public.orders o set note = null where o.customer_login_id = v_login.id and o.note is not null;
  get diagnostics v_rows = row_count;
  v_counts := v_counts || jsonb_build_object('order_notes_cleared', v_rows);
  v_counts := v_counts || jsonb_build_object(
    'orders_unlinked', (select count(*) from public.orders o where o.customer_login_id = v_login.id),
    'attached_orders_unlinked', (select count(*) from public.orders o where o.member_login_id = v_login.id),
    'staff_calls_unlinked', (select count(*) from public.table_calls c where c.customer_login_id = v_login.id),
    'stamp_cards', (select count(*) from public.stamp_cards c where c.customer_login_id = v_login.id),
    'stamp_entries', (select count(*) from public.stamp_entries e join public.stamp_cards c on c.id = e.card_id where c.customer_login_id = v_login.id),
    'stamp_rewards', (select count(*) from public.stamp_rewards r join public.stamp_cards c on c.id = r.card_id where c.customer_login_id = v_login.id),
    'member_codes', (select count(*) from app.stamp_member_codes m where m.customer_login_id = v_login.id),
    'requests', (select count(*) from public.store_requests r where r.customer_login_id = v_login.id),
    'order_blocks', (select count(*) from public.customer_order_blocks b where b.customer_login_id = v_login.id),
    'saved_companies', (select count(*) from public.saved_companies c where c.customer_login_id = v_login.id),
    'invoice_requests_unlinked', (select count(*) from public.invoice_requests r where r.customer_login_id = v_login.id),
    'inbox_items', (select count(*) from app.customer_inbox i where i.customer_login_id = v_login.id),
    'favourites', (select count(*) from public.customer_favourites f where f.customer_login_id = v_login.id),
    'feedback', (select count(*) from public.customer_feedback f where f.customer_login_id = v_login.id)
  );

  insert into app.customer_login_erasures (tenant_id, login_hash, erased_at, counts)
  values (v_login.tenant_id, app.customer_login_hash(v_login), p_at, v_counts);

  delete from app.customer_logins l where l.id = v_login.id;
  delete from auth.users u
  where u.id = v_login.user_id
    and not exists (select 1 from public.tenant_members m where m.user_id = u.id)
    and not exists (select 1 from public.zalo_identities z where z.user_id = u.id)
    and not exists (select 1 from app.customer_logins l where l.user_id = u.id);
  get diagnostics v_rows = row_count;
  v_counts := v_counts || jsonb_build_object('auth_users', v_rows);

  return jsonb_build_object('state', 'deleted', 'refusal', null, 'deleted', true, 'deleted_at', p_at, 'counts', v_counts);
end;
$$;

comment on function app.customer_delete_account(boolean, timestamptz) is 'C19 "Xóa tài khoản" for a customer who never joined with a phone, with p_confirm true (22023 otherwise): refused while an order of theirs is open (open_orders) or owes a refund (refund_pending), and for a joined customer (member_request: customer_request_deletion is their path); otherwise deletes the stamp card with its rewards and ledger, the member codes, the requests, the order blocks, the saved companies, the inbox, the favourites and the feedback (C08), the login and its Auth user with every session, clears the notes the customer typed on their orders, unlinks their orders, the counter orders attached to their card, their staff calls and their company invoice requests (the money records and the invoices'' buyer data stay for the legal period), records the deletion as a keyed hash with the counts in app.customer_login_erasures, and answers the counts; 42501 without a customer session (so a second call after the deletion is refused)';

-- 2. The customer's copy (C19) ---------------------------------------------------------------------------------------------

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
$$;

comment on function app.customer_export_data(timestamptz) is 'C19 "Tải bản sao dữ liệu": everything the platform holds about the caller''s customer login as one JSON (the login and its Zalo user id, the joined customer''s name, phone and dates, memberships and consent records, the stamp card with every reward and ledger entry, every order with its lines and money as the customer sees them, the counter orders attached to the card, the requests with the contact typed, the company invoice requests and the saved companies, the staff calls, the order blocks, the inbox (C12) with what was read and when, the offers'' vouchers (C13) with their state, dates and order, the favourites (C19) with when each was starred, the feedback (C18) with its store, text, rating, order, state and the store''s answer, an open deletion request, and what is never kept), nothing of anyone else; each export recorded with its counts only; 42501 without a customer session';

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
  v_favourites jsonb;
  v_feedback jsonb;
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
  select coalesce(jsonb_agg(jsonb_build_object(
    'item_id', f.menu_item_id, 'item', i.name, 'added_at', f.created_at
  ) order by f.created_at, f.menu_item_id), '[]'::jsonb) into v_favourites
  from public.customer_favourites f
  join public.menu_items i on i.id = f.menu_item_id
  join app.customer_logins l on l.id = f.customer_login_id
  where l.tenant_id = v_request.tenant_id and l.customer_id = v_customer.id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', f.id, 'store_id', f.store_id, 'created_at', f.created_at, 'text', f.body, 'rating', f.rating, 'order_id', f.order_id, 'status', f.status,
    'read_at', f.read_at, 'answer', f.answer, 'answered_at', f.answered_at
  ) order by f.created_at, f.id), '[]'::jsonb) into v_feedback
  from public.customer_feedback f
  join app.customer_logins l on l.id = f.customer_login_id
  where l.tenant_id = v_request.tenant_id and l.customer_id = v_customer.id;
  if v_request.status = 'received' then
    update public.data_subject_requests r set status = 'in_progress' where r.id = v_request.id;
  end if;

  v_counts := jsonb_build_object(
    'invoices', jsonb_array_length(v_invoices), 'memberships', jsonb_array_length(v_memberships),
    'loyalty_ledger', jsonb_array_length(v_ledger), 'stamps', jsonb_array_length(v_stamps),
    'receipt_claims', jsonb_array_length(v_claims), 'redemptions', jsonb_array_length(v_redemptions),
    'consent_records', jsonb_array_length(v_consents), 'messages', jsonb_array_length(v_messages),
    'inbox', jsonb_array_length(v_inbox), 'offer_vouchers', jsonb_array_length(v_vouchers),
    'favourites', jsonb_array_length(v_favourites), 'feedback', jsonb_array_length(v_feedback)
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
    'favourites', v_favourites,
    'feedback', v_feedback,
    'counts', v_counts
  );
end;
$$;

comment on function public.dsr_export(uuid) is 'RPC for owners and managers with every store (42501 for every other caller, a customer session included): every row of the customer of a data-subject request of their tenant as one JSON (the customer, the customer fields of invoices, memberships, ledger, stamps, claims, redemptions, consent records, message log rows, and the inbox items, offer vouchers, favourites and feedback of the customer''s Zalo logins, with the counts) and nothing of another customer or tenant; the full phone only for an owner, masked for a manager; moves a received request to in_progress and records an export action in data_subject_request_actions (the caller, the moment, the counts; never the content, ADR-054) at every answer; 22023 for a request about staff, naming no customer, rejected or whose customer is gone';
