import { formatVnd, formatVndDelta } from "@fnb/zalo-mini/format";
import { dayAndClock } from "../lib/time";
import { isScheduled } from "../orders/board-model";
import { deliveryFeeOf, deliveryPlace } from "../orders/delivery";
import { lineDetails, offerWords, timeOn } from "../orders/order-bits";
import type { Order } from "../orders/types";
import type { TableBill } from "../tables/table-bill";

/**
 * The 80 mm ticket as plain lines (the model an ESC/POS printer would take as well): a big heading with the table or
 * "Mang đi" and the number, each line with its quantity and details, the note, the total and whether it is paid. Text
 * only, so a name or a note with markup prints as written and never as markup.
 */
export interface TicketLine {
	readonly text: string;
	readonly size: "big" | "normal" | "small";
	readonly align?: "left" | "right" | "center";
}

export interface Ticket {
	readonly lines: readonly TicketLine[];
}

type T = (key: string, params?: Record<string, string | number>) => string;

/**
 * The pick-up line of a takeaway (C17): "Hẹn 07:30 · bắt đầu pha 07:15" while its preparation start is ahead at `now`,
 * "Mang đi · lấy 15:30" otherwise; the date is added when it is not the day of `now`. Null for a table order or a
 * takeaway "as soon as possible". The ticket and the order's detail say the same.
 */
export function pickupLine(order: Order, now: number, t: T): string | null {
	if (order.type !== "takeaway" || order.pickup_at === null) return null;
	const time = timeOn(order.pickup_at, now);
	return isScheduled(order, now) && order.start_at
		? t("order.scheduledLine", { time, start: timeOn(order.start_at, now) })
		: t("order.pickupLine", { time });
}

/**
 * The shop's lines at the top of a ticket: the brand, then the store. A brand whose name is not known (yet) leaves its
 * line out rather than printing an empty one, and a store that carries the brand's own name is said once, not twice.
 */
function headOf(context: {
	readonly brand: string;
	readonly store: string;
}): TicketLine[] {
	const brand = context.brand.trim();
	return [
		...(brand === ""
			? []
			: [{ text: context.brand, size: "normal", align: "center" } as const]),
		...(brand !== "" && context.store.trim() === brand
			? []
			: [{ text: context.store, size: "small", align: "center" } as const]),
	];
}

export function ticketOf(
	order: Order,
	context: {
		readonly brand: string;
		readonly store: string;
		readonly printedAt: Date;
	},
	t: T,
): Ticket {
	// a delivery prints its zone, never its address, receiver or phone (the owner's decision: no slip with the phone)
	const place =
		order.type === "delivery"
			? deliveryPlace(order, t)
			: order.table === null
				? t("order.takeaway")
				: order.table.label;
	const lines: TicketLine[] = [
		...headOf(context),
		{
			text: `${place} ${order.display_no ?? ""}`.trim(),
			size: "big",
			align: "center",
		},
		{ text: dayAndClock(order.placed_at), size: "small", align: "center" },
	];
	// a guest's own order from a table QR or the website says so, for the runner who brings it
	if (order.channel === "web")
		lines.push({ text: t("order.webTag"), size: "normal", align: "center" });
	const pickup = pickupLine(order, context.printedAt.getTime(), t);
	if (pickup !== null)
		lines.push({ text: pickup, size: "normal", align: "center" });
	lines.push({ text: "--------------------------------", size: "small" });
	for (const line of order.lines) {
		lines.push({ text: `${line.quantity}× ${line.item_name}`, size: "big" });
		const details = lineDetails(line);
		if (details !== "") lines.push({ text: `   ${details}`, size: "normal" });
		lines.push({
			text: formatVnd(line.line_total),
			size: "small",
			align: "right",
		});
	}
	lines.push({ text: "--------------------------------", size: "small" });
	if (order.note !== null && order.note !== "")
		lines.push({
			text: `${t("order.customerNote")} ${order.note}`,
			size: "normal",
		});
	// C13: a discount is printed as the subtotal, the offer's name with its amount, then the total paid; a delivery
	// prints its fee between them and the total ("Miễn phí giao" for 0, never "0đ")
	const offer = offerWords(order, t);
	const delivery = order.type === "delivery";
	if (offer !== null || delivery)
		lines.push({
			text: `${t("order.subtotal")}: ${formatVnd(order.subtotal)}`,
			size: "normal",
			align: "right",
		});
	if (offer !== null)
		lines.push({
			text: `${offer}: ${formatVndDelta(-order.discount_amount)}`,
			size: "normal",
			align: "right",
		});
	if (delivery) {
		const fee = deliveryFeeOf(order);
		lines.push({
			text:
				fee === 0
					? t("delivery.feeFree")
					: `${t("delivery.feeRow")}: ${formatVnd(fee)}`,
			size: "normal",
			align: "right",
		});
	}
	lines.push({
		text: `${t("order.total")}: ${formatVnd(order.total)}`,
		size: "big",
		align: "right",
	});
	lines.push({
		text: t(`order.payment.${order.payment_status}`),
		size: "normal",
		align: "right",
	});
	lines.push({
		text: t("print.printedAt", { time: dayAndClock(context.printedAt) }),
		size: "small",
		align: "center",
	});
	return { lines };
}

const RULE = "--------------------------------";

/**
 * "In hoá đơn bàn": one bill for the chosen rounds of a table (design proposal 2.4), each round with its number, its
 * lines and its total, then the table's total. Rounds paid already, or not chosen, are left out.
 */
export function tableBillTicketOf(
	bill: TableBill,
	chosen: readonly string[],
	context: {
		readonly brand: string;
		readonly store: string;
		readonly printedAt: Date;
	},
	t: T,
): Ticket {
	const picked = new Set(chosen);
	const rounds = bill.orders.filter(
		(order) => order.payable && picked.has(order.id),
	);
	const lines: TicketLine[] = [
		...headOf(context),
		{ text: bill.table.label, size: "big", align: "center" },
		{ text: t("tableBill.ticketTitle"), size: "normal", align: "center" },
	];
	let total = 0;
	for (const order of rounds) {
		lines.push({ text: RULE, size: "small" });
		lines.push({
			text: [
				order.display_no ?? "",
				order.channel === "web" ? t("order.webTag") : "",
				timeOn(order.placed_at, context.printedAt.getTime()),
			]
				.filter((part) => part !== "")
				.join(" · "),
			size: "normal",
		});
		for (const line of order.lines) {
			lines.push({
				text: `${line.quantity}× ${line.item_name}`,
				size: "normal",
			});
			const details = lineDetails(line);
			if (details !== "") lines.push({ text: `   ${details}`, size: "small" });
			lines.push({
				text: formatVnd(line.line_total),
				size: "small",
				align: "right",
			});
		}
		const offer = offerWords(order, t);
		if (offer !== null)
			lines.push({
				text: `${offer}: ${formatVndDelta(-order.discount_amount)}`,
				size: "small",
				align: "right",
			});
		lines.push({
			text: `${t("tableBill.roundTotal")}: ${formatVnd(order.total)}`,
			size: "normal",
			align: "right",
		});
		total += order.total;
	}
	lines.push({ text: RULE, size: "small" });
	lines.push({
		text: `${t("order.total")}: ${formatVnd(total)}`,
		size: "big",
		align: "right",
	});
	lines.push({
		text: t("print.printedAt", { time: dayAndClock(context.printedAt) }),
		size: "small",
		align: "center",
	});
	return { lines };
}

const SIZE = {
	big: "text-[16pt] font-bold",
	normal: "text-[11pt]",
	small: "text-[9pt]",
} as const;
const ALIGN = {
	left: "text-left",
	right: "text-right",
	center: "text-center",
} as const;

/** The ticket on paper: shown only when printing (the rest of the app is hidden then). */
export function TicketView({ ticket }: { readonly ticket: Ticket }) {
	return (
		<div
			className="print-only w-[74mm] font-mono leading-tight text-black"
			data-testid="print-ticket-view"
		>
			{ticket.lines
				.map((line, position) => ({ ...line, id: `${position}` }))
				.map((line) => (
					<p
						key={line.id}
						className={`${SIZE[line.size]} ${ALIGN[line.align ?? "left"]} whitespace-pre-wrap`}
					>
						{line.text}
					</p>
				))}
		</div>
	);
}
