import { useI18n } from "@fnb/zalo-mini/i18n";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useBoard } from "./board-context";
import { placeOf } from "./order-bits";
import type { Order } from "./types";

/** How long the notice stays: long enough to read the number and reach "Mở đơn", short enough not to pile up. */
export const NOTICE_MS = 8_000;

/** The number of items of an order, quantities added ("2× Phin" is two). */
export function itemCount(order: Pick<Order, "lines">): number {
	return order.lines.reduce((sum, line) => sum + line.quantity, 0);
}

/**
 * The notice of a new order (brand design v2): the chime told the ear, this tells the eye which order it is and opens
 * it. It shows the newest order of the last board answer that this device had not seen, for a few seconds, over the
 * corner of the screen (above the bottom tabs on a phone). Its words are the catalogue's, so a brand's copy pack gives
 * them its voice; the order's number, place and count are plain facts.
 */
export function NewOrderNotice() {
	const { t } = useI18n();
	const navigate = useNavigate();
	const { state } = useBoard();
	const [shown, setShown] = useState<string | null>(null);
	const newest = state.fresh.at(-1) ?? null;
	useEffect(() => {
		if (newest !== null) setShown(newest);
	}, [newest]);
	useEffect(() => {
		if (shown === null) return;
		const timer = setTimeout(() => setShown(null), NOTICE_MS);
		return () => clearTimeout(timer);
	}, [shown]);
	const order = shown === null ? undefined : state.orders.get(shown);
	if (shown === null || order === undefined) return null;
	const detail = t("notice.newOrderDetail", {
		number: order.display_no ?? "",
		place: placeOf(order, t),
		count: itemCount(order),
	})
		// an order without a number starts at its place, not at a separator
		.replace(/^\s*·\s*/, "");
	return (
		<div
			role="status"
			aria-live="polite"
			data-testid="new-order-notice"
			data-order-id={order.id}
			className="fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[1040] flex items-center gap-3 rounded-card-xl bg-inverse p-3 pl-4 text-inverse-ink shadow-card md:inset-x-auto md:right-6 md:bottom-6 md:w-[24rem] print:hidden"
		>
			<div className="min-w-0 flex-1">
				<p className="text-lg leading-tight font-extrabold">
					{t("notice.newOrder")}
				</p>
				<p className="truncate text-sm" data-testid="new-order-notice-detail">
					{detail}
				</p>
			</div>
			<button
				type="button"
				data-testid="new-order-notice-open"
				onClick={() => {
					setShown(null);
					navigate(`/don/${order.id}`);
				}}
				className="min-h-11 shrink-0 rounded-control bg-badge px-4 font-bold text-badge-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
			>
				{t("notice.open")}
			</button>
		</div>
	);
}
