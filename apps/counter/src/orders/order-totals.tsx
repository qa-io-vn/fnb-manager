import { useI18n } from "@fnb/zalo-mini/i18n";
import { PriceText } from "@fnb/zalo-mini/ui-kit";
import { deliveryFeeOf } from "./delivery";
import { offerWords } from "./order-bits";
import type { Order } from "./types";

/**
 * The money of an order's detail: the total, and above it the subtotal when something stands between the two: the
 * offer that took a discount off (C13) and a delivery's fee (ADR-078), "Phí giao hàng" with its amount or "Miễn phí
 * giao" for a fee of 0 (never "0đ"). The total is the server's (subtotal + fee - discount); nothing is added here.
 */
export function OrderTotals({ order }: { readonly order: Order }) {
	const { t } = useI18n();
	const offer = offerWords(order, t);
	const delivery = order.type === "delivery";
	const fee = deliveryFeeOf(order);
	return (
		<>
			{offer === null && !delivery ? null : (
				<p
					className="flex items-baseline justify-between border-t border-line pt-3 text-body"
					data-testid="order-subtotal-row"
				>
					<span>{t("order.subtotal")}</span>
					<PriceText
						amount={order.subtotal}
						tone="ink"
						testId="order-subtotal"
					/>
				</p>
			)}
			{offer === null ? null : (
				<p
					className="flex items-baseline justify-between gap-3 text-body font-bold"
					data-testid="order-offer"
				>
					<span>{offer}</span>
					<PriceText
						amount={-order.discount_amount}
						kind="delta"
						tone="ink"
						testId="order-discount"
					/>
				</p>
			)}
			{delivery ? (
				<p
					className="flex items-baseline justify-between gap-3 text-body"
					data-testid="order-delivery-fee-row"
				>
					<span>{t("delivery.feeRow")}</span>
					{fee === 0 ? (
						<span className="font-bold" data-testid="order-delivery-fee-free">
							{t("delivery.feeFree")}
						</span>
					) : (
						<PriceText amount={fee} tone="ink" testId="order-delivery-fee" />
					)}
				</p>
			) : null}
			<p className="flex items-baseline justify-between border-t border-line pt-3 text-lg font-extrabold">
				<span>{t("order.total")}</span>
				<PriceText amount={order.total} size="lead" testId="order-total" />
			</p>
		</>
	);
}
