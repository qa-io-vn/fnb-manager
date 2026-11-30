-- Delivery (ADR-078, online-ordering.md section 8 as built): the two lifecycle states a delivery order adds after ready.
-- out_for_delivery ("Đang giao") is open; delivery_failed ("Giao không thành công") is terminal like completed and
-- cancelled. They are added in a migration of their own because a new enum value cannot be used in the transaction
-- that adds it; migration delivery_orders uses them.

alter type public.order_status add value if not exists 'out_for_delivery' after 'serving';
alter type public.order_status add value if not exists 'delivery_failed' after 'cancelled';

comment on type public.order_status is 'the fixed lifecycle of a native order (ADR-061, ADR-078): awaiting_payment -> accepted -> preparing -> ready (takeaway, delivery) or serving (table) -> completed; a delivery goes ready -> out_for_delivery -> completed (delivered) or delivery_failed; cancelled only from awaiting_payment or accepted';
