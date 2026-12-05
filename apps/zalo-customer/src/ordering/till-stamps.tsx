import { kicker, Panel, StarIcon } from "@fnb/ordering";
import type { Order } from "@fnb/zalo-mini/ordering";
import { useI18n } from "@fnb/zalo-mini/react";

// The order's stamps where the shop's till is iPOS (ADR-079, the owner's Design 1 screen 15): one card, the phone
// programme ("Thẻ tích dấu"). The shop rings the order up on iPOS and types its bill; the stamps come once the order
// is delivered (or collected) and the bill matches, usually within minutes, at the latest the next morning after the
// nightly sync. The customer never reads the bill and never gives a phone number for it. Any other order (a native
// one, which earns on the Zalo-account card) has no such line.

export interface StampsView {
	/** the message key, with {card} set in bold */
	readonly lead: string;
	/** the small print under it, or null */
	readonly sub: string | null;
	readonly count: number;
	readonly state: string;
}

/** What the stamps' card says for an order of the step, or null (no card: another order, or one that earns nothing). */
export function stampsView(
	order: Pick<Order, "stamps" | "type" | "status">,
): StampsView | null {
	const stamps = order.stamps;
	if (stamps === null || stamps === undefined) return null;
	const kind = order.type === "delivery" ? "delivery" : "takeaway";
	const state = stamps.member ? stamps.state : "not_member";
	switch (state) {
		case "waiting":
			return {
				lead: `order.stamps.waiting.${kind}`,
				sub: `order.stamps.waitingSub.${kind}`,
				count: 0,
				state,
			};
		case "pending":
		case "held":
			return { lead: "order.stamps.checking", sub: null, count: 0, state };
		case "credited":
			return {
				lead:
					stamps.stamps > 0
						? "order.stamps.credited"
						: "order.stamps.creditedNone",
				sub: null,
				count: stamps.stamps,
				state,
			};
		case "reversed":
			return { lead: "order.stamps.reversed", sub: null, count: 0, state };
		case "not_member":
			// a visitor of an order that ended unsold has nothing to be told
			return order.status === "cancelled" || order.status === "delivery_failed"
				? null
				: { lead: "order.stamps.notMember", sub: null, count: 0, state };
		default:
			return null;
	}
}

/** A sentinel the translator keeps as it is, to set the card's name in bold. */
const MARK = "\u0001";

export function StampsCard({ order }: { readonly order: Order }) {
	const { t } = useI18n();
	const view = stampsView(order);
	if (view === null) return null;
	const [before = "", after = ""] = t(view.lead, {
		card: MARK,
		count: view.count,
	}).split(MARK);
	return (
		<Panel testId="order-stamps" labelledBy="order-stamps-title">
			<h2 id="order-stamps-title" className={kicker}>
				{t("order.stamps.title")}
			</h2>
			<p
				className="flex items-start gap-2 text-[15px] text-ink"
				data-testid="order-stamps-line"
				data-state={view.state}
			>
				<StarIcon />
				<span>
					{before}
					<span className="font-bold">{t("order.stamps.card")}</span>
					{after}
				</span>
			</p>
			{view.sub === null ? null : (
				<p
					className="text-[13px] text-ink-muted"
					data-testid="order-stamps-sub"
				>
					{t(view.sub)}
				</p>
			)}
		</Panel>
	);
}
