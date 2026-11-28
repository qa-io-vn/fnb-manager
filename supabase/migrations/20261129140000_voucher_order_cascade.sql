-- C13 follow-up (ADR-074): an order is never deleted by the product (only with its tenant), but test suites clean their
-- tenant's orders, and an order holding or having used a voucher must not block that. The voucher an order held or used
-- now goes with the order.

alter table public.offer_vouchers drop constraint offer_vouchers_tenant_id_order_id_fkey;
alter table public.offer_vouchers
  add constraint offer_vouchers_tenant_id_order_id_fkey foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete cascade;

comment on constraint offer_vouchers_tenant_id_order_id_fkey on public.offer_vouchers is 'the order holding or that used the voucher; deleting the order (only ever with its tenant, or a test''s cleanup) deletes the voucher with it';
