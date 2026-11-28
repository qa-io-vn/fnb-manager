-- C13 follow-up (ADR-074): deleting a customer's login (C19 "Xóa tài khoản", dsr_delete) deletes their vouchers and
-- unlinks their orders in one statement. The order's link to its voucher is set to null by the voucher's deletion, but
-- the unlinking of the same order may be checked first (always for an order written in the same transaction), and the
-- check then finds the voucher already gone. The link is checked at the end of the transaction instead, once every
-- cascade has run; the set-null itself is not deferred.

alter table public.orders alter constraint orders_voucher_id_fkey deferrable initially deferred;

comment on constraint orders_voucher_id_fkey on public.orders is 'the voucher an order used; set to null when the voucher is deleted with its login; checked at the end of the transaction, so the deletion of a login (its vouchers and the unlinking of its orders in one statement) never trips on the order of the cascades';
