-- Redundant indexes (#42, migration drop_redundant_indexes): each plain index whose columns were a leading prefix of a
-- unique index is gone and the unique index that covers its lookups stays; a catalogue check finds no plain index of
-- public or app that is still such a prefix (error guessing: a later migration bringing one back); and the queries that
-- used the two largest ones still reach their rows through an index (the planner is pushed off sequential scans).
begin;
select plan(62);

select hasnt_index('public', 'checklist_answers', 'checklist_answers_run_idx', 'checklist_answers_run_idx is dropped');
select hasnt_index('public', 'customer_feedback', 'customer_feedback_tenant_idx', 'customer_feedback_tenant_idx is dropped');
select hasnt_index('public', 'customer_order_blocks', 'customer_order_blocks_tenant_idx', 'customer_order_blocks_tenant_idx is dropped');
select hasnt_index('public', 'customers', 'customers_tenant_id_idx', 'customers_tenant_id_idx is dropped');
select hasnt_index('public', 'delivery_zones', 'delivery_zones_tenant_idx', 'delivery_zones_tenant_idx is dropped');
select hasnt_index('public', 'invoice_lines', 'invoice_lines_invoice_id_idx', 'invoice_lines_invoice_id_idx is dropped');
select hasnt_index('public', 'invoice_payments', 'invoice_payments_invoice_id_idx', 'invoice_payments_invoice_id_idx is dropped');
select hasnt_index('public', 'menu_categories', 'menu_categories_tenant_idx', 'menu_categories_tenant_idx is dropped');
select hasnt_index('public', 'menu_item_sizes', 'menu_item_sizes_tenant_idx', 'menu_item_sizes_tenant_idx is dropped');
select hasnt_index('public', 'menu_items', 'menu_items_tenant_idx', 'menu_items_tenant_idx is dropped');
select hasnt_index('public', 'menu_option_groups', 'menu_option_groups_tenant_idx', 'menu_option_groups_tenant_idx is dropped');
select hasnt_index('public', 'menu_options', 'menu_options_tenant_idx', 'menu_options_tenant_idx is dropped');
select hasnt_index('public', 'menu_store_items', 'menu_store_items_tenant_idx', 'menu_store_items_tenant_idx is dropped');
select hasnt_index('public', 'oa_users', 'oa_users_tenant_idx', 'oa_users_tenant_idx is dropped');
select hasnt_index('public', 'order_lines', 'order_lines_order_idx', 'order_lines_order_idx is dropped');
select hasnt_index('public', 'order_payments', 'order_payments_order_idx', 'order_payments_order_idx is dropped');
select hasnt_index('public', 'order_payments', 'order_payments_tenant_idx', 'order_payments_tenant_idx is dropped');
select hasnt_index('public', 'order_refunds', 'order_refunds_tenant_idx', 'order_refunds_tenant_idx is dropped');
select hasnt_index('public', 'ordering_closures', 'ordering_closures_tenant_idx', 'ordering_closures_tenant_idx is dropped');
select hasnt_index('public', 'orders', 'orders_tenant_idx', 'orders_tenant_idx is dropped');
select hasnt_index('public', 'payment_providers', 'payment_providers_tenant_idx', 'payment_providers_tenant_idx is dropped');
select hasnt_index('public', 'staff_shifts', 'staff_shifts_tenant_idx', 'staff_shifts_tenant_idx is dropped');
select hasnt_index('public', 'stamp_rewards', 'stamp_rewards_tenant_idx', 'stamp_rewards_tenant_idx is dropped');
select hasnt_index('public', 'store_customer_info', 'store_customer_info_tenant_idx', 'store_customer_info_tenant_idx is dropped');
select hasnt_index('public', 'store_ordering_settings', 'store_ordering_settings_tenant_idx', 'store_ordering_settings_tenant_idx is dropped');
select hasnt_index('public', 'store_requests', 'store_requests_tenant_idx', 'store_requests_tenant_idx is dropped');
select hasnt_index('public', 'store_tables', 'store_tables_tenant_idx', 'store_tables_tenant_idx is dropped');
select hasnt_index('public', 'table_calls', 'table_calls_tenant_idx', 'table_calls_tenant_idx is dropped');
select hasnt_index('app', 'voucher_callback_answers', 'voucher_callback_answers_store_sale_idx', 'voucher_callback_answers_store_sale_idx is dropped');

select has_index('public', 'checklist_answers', 'checklist_answers_run_id_item_id_key', 'checklist_answers_run_id_item_id_key still covers checklist_answers');
select has_index('public', 'customer_feedback', 'customer_feedback_tenant_id_id_key', 'customer_feedback_tenant_id_id_key still covers customer_feedback');
select has_index('public', 'customer_order_blocks', 'customer_order_blocks_tenant_id_id_key', 'customer_order_blocks_tenant_id_id_key still covers customer_order_blocks');
select has_index('public', 'customers', 'customers_tenant_id_id_key', 'customers_tenant_id_id_key still covers customers');
select has_index('public', 'delivery_zones', 'delivery_zones_tenant_id_id_key', 'delivery_zones_tenant_id_id_key still covers delivery_zones');
select has_index('public', 'invoice_lines', 'invoice_lines_invoice_id_external_id_key', 'invoice_lines_invoice_id_external_id_key still covers invoice_lines');
select has_index('public', 'invoice_payments', 'invoice_payments_invoice_id_sequence_no_key', 'invoice_payments_invoice_id_sequence_no_key still covers invoice_payments');
select has_index('public', 'menu_categories', 'menu_categories_tenant_id_id_key', 'menu_categories_tenant_id_id_key still covers menu_categories');
select has_index('public', 'menu_item_sizes', 'menu_item_sizes_tenant_id_id_key', 'menu_item_sizes_tenant_id_id_key still covers menu_item_sizes');
select has_index('public', 'menu_items', 'menu_items_tenant_id_id_key', 'menu_items_tenant_id_id_key still covers menu_items');
select has_index('public', 'menu_option_groups', 'menu_option_groups_tenant_id_id_key', 'menu_option_groups_tenant_id_id_key still covers menu_option_groups');
select has_index('public', 'menu_options', 'menu_options_tenant_id_id_key', 'menu_options_tenant_id_id_key still covers menu_options');
select has_index('public', 'menu_store_items', 'menu_store_items_tenant_id_id_key', 'menu_store_items_tenant_id_id_key still covers menu_store_items');
select has_index('public', 'oa_users', 'oa_users_tenant_id_id_key', 'oa_users_tenant_id_id_key still covers oa_users');
select has_index('public', 'order_lines', 'order_lines_order_id_line_no_key', 'order_lines_order_id_line_no_key still covers order_lines');
select has_index('public', 'order_payments', 'order_payments_order_id_idempotency_key_key', 'order_payments_order_id_idempotency_key_key still covers order_payments');
select has_index('public', 'order_payments', 'order_payments_tenant_id_id_key', 'order_payments_tenant_id_id_key still covers order_payments');
select has_index('public', 'order_refunds', 'order_refunds_tenant_id_id_key', 'order_refunds_tenant_id_id_key still covers order_refunds');
select has_index('public', 'ordering_closures', 'ordering_closures_tenant_id_id_key', 'ordering_closures_tenant_id_id_key still covers ordering_closures');
select has_index('public', 'orders', 'orders_tenant_id_id_key', 'orders_tenant_id_id_key still covers orders');
select has_index('public', 'payment_providers', 'payment_providers_tenant_id_id_key', 'payment_providers_tenant_id_id_key still covers payment_providers');
select has_index('public', 'staff_shifts', 'staff_shifts_tenant_id_id_key', 'staff_shifts_tenant_id_id_key still covers staff_shifts');
select has_index('public', 'stamp_rewards', 'stamp_rewards_tenant_id_id_key', 'stamp_rewards_tenant_id_id_key still covers stamp_rewards');
select has_index('public', 'store_customer_info', 'store_customer_info_tenant_id_store_id_key', 'store_customer_info_tenant_id_store_id_key still covers store_customer_info');
select has_index('public', 'store_ordering_settings', 'store_ordering_settings_tenant_id_store_id_key', 'store_ordering_settings_tenant_id_store_id_key still covers store_ordering_settings');
select has_index('public', 'store_requests', 'store_requests_tenant_id_id_key', 'store_requests_tenant_id_id_key still covers store_requests');
select has_index('public', 'store_tables', 'store_tables_tenant_id_id_key', 'store_tables_tenant_id_id_key still covers store_tables');
select has_index('public', 'table_calls', 'table_calls_tenant_id_id_key', 'table_calls_tenant_id_id_key still covers table_calls');
select has_index('app', 'voucher_callback_answers', 'voucher_callback_answers_store_id_sale_ref_redemption_id_key', 'voucher_callback_answers_store_id_sale_ref_redemption_id_key still covers voucher_callback_answers');

select is_empty(
  $$
    select i.relname
    from pg_index x
    join pg_class i on i.oid = x.indexrelid
    join pg_class c on c.oid = x.indrelid
    join pg_namespace n on n.oid = c.relnamespace
    join pg_index y
      on y.indrelid = x.indrelid
     and y.indexrelid <> x.indexrelid
     and (y.indisunique or y.indisprimary)
     and y.indpred is null
     and y.indexprs is null
    where n.nspname in ('public', 'app')
      and not x.indisunique
      and not x.indisprimary
      and x.indpred is null
      and x.indexprs is null
      and array_to_string((y.indkey::int2[])[0:array_length(x.indkey::int2[], 1) - 1], ',')
        = array_to_string(x.indkey::int2[], ',')
  $$,
  'no plain index of public or app is a leading prefix of a full unique index'
);

set local enable_seqscan = off;
create function pg_temp.plan_of(p_query text)
returns text
language plpgsql
as $$
declare
  v_line text;
  v_plan text := '';
begin
  for v_line in execute 'explain (costs off) ' || p_query loop
    v_plan := v_plan || v_line || E'\n';
  end loop;
  return v_plan;
end;
$$;

select matches(
  pg_temp.plan_of($q$select * from public.invoice_lines where invoice_id = '00000000-0000-0000-0000-000000000001'$q$),
  'invoice_lines_invoice_id_external_id_key',
  'lines of one invoice are found through the unique key on (invoice_id, external_id)'
);
select matches(
  pg_temp.plan_of($q$select * from public.invoice_payments where invoice_id = '00000000-0000-0000-0000-000000000001'$q$),
  'invoice_payments_invoice_id_sequence_no_key',
  'payments of one invoice are found through the unique key on (invoice_id, sequence_no)'
);
select doesnt_match(
  pg_temp.plan_of($q$select * from public.orders where tenant_id = '00000000-0000-0000-0000-000000000001'$q$),
  'Seq Scan',
  'orders of one tenant are still found through an index'
);

select * from finish();
rollback;
