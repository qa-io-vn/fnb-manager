-- Drop the plain indexes whose columns are a leading prefix of a unique index on the same table (#42). Each unique
-- index already serves every lookup the plain one served, so the plain ones only cost space and write time: about 7 MB
-- on the cloud project for the two on invoice_lines and invoice_payments alone. A read-only catalogue query listed the
-- 29 below on a database rebuilt from every migration; partial unique indexes and expression indexes were left out, as
-- they cannot stand in for a full index. pgTAP 353 checks that each one is gone, that its unique index stays, and that
-- no plain index of public or app is still a leading prefix of a full unique index.

drop index if exists public.invoice_lines_invoice_id_idx;
drop index if exists public.invoice_payments_invoice_id_idx;
drop index if exists public.checklist_answers_run_idx;
drop index if exists public.order_lines_order_idx;
drop index if exists public.order_payments_order_idx;
drop index if exists app.voucher_callback_answers_store_sale_idx;
drop index if exists public.customers_tenant_id_idx;
drop index if exists public.customer_feedback_tenant_idx;
drop index if exists public.customer_order_blocks_tenant_idx;
drop index if exists public.delivery_zones_tenant_idx;
drop index if exists public.menu_categories_tenant_idx;
drop index if exists public.menu_item_sizes_tenant_idx;
drop index if exists public.menu_items_tenant_idx;
drop index if exists public.menu_option_groups_tenant_idx;
drop index if exists public.menu_options_tenant_idx;
drop index if exists public.menu_store_items_tenant_idx;
drop index if exists public.oa_users_tenant_idx;
drop index if exists public.order_payments_tenant_idx;
drop index if exists public.order_refunds_tenant_idx;
drop index if exists public.ordering_closures_tenant_idx;
drop index if exists public.orders_tenant_idx;
drop index if exists public.payment_providers_tenant_idx;
drop index if exists public.staff_shifts_tenant_idx;
drop index if exists public.stamp_rewards_tenant_idx;
drop index if exists public.store_customer_info_tenant_idx;
drop index if exists public.store_ordering_settings_tenant_idx;
drop index if exists public.store_requests_tenant_idx;
drop index if exists public.store_tables_tenant_idx;
drop index if exists public.table_calls_tenant_idx;
