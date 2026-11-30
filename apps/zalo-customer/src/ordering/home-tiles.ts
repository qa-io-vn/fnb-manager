import type { DeliveryZone, OrderType } from "@fnb/zalo-mini/ordering";

// C01's tiles and hero line by what the store offers (C9): "Giao tận nơi" first where the store delivers, the table's
// tile only where the store takes table orders (or a table's link is there), takeaway where it is offered to this
// build, else the menu; and a hero line that promises only what the store offers. Pure, for the decision tables.

export type HomeTile = "delivery" | "table" | "takeaway" | "menu";

export interface HomeOffer {
	/** a table's link opened or scanned, whatever its state (checking, ok, refused, failed) */
	readonly tableLink: boolean;
	/**
	 * the store's order types (its ordering state): an empty list while the menu loads, null when it could not be read
	 * (the table's tile then stays, as before, so a table can still be scanned)
	 */
	readonly orderTypes: readonly OrderType[] | null;
	/** the store offers takeaway to this build now */
	readonly takeaway: boolean;
	/** the store delivers (an active zone and the counter method: deliveryAvailable) */
	readonly delivery: boolean;
}

/** Whether the table's tile is shown: a table's link is there, or the store takes table orders (or is unknown). */
function tableOffered(offer: HomeOffer): boolean {
	return (
		offer.tableLink ||
		offer.orderTypes === null ||
		offer.orderTypes.includes("table")
	);
}

/**
 * The tiles in order: delivery first (never while a table's link is there: a table's order is served at the table),
 * then the table's, then takeaway, else the menu.
 */
export function homeTiles(offer: HomeOffer): readonly HomeTile[] {
	return [
		...(offer.delivery && !offer.tableLink ? (["delivery"] as const) : []),
		...(tableOffered(offer) ? (["table"] as const) : []),
		offer.takeaway ? "takeaway" : "menu",
	];
}

/**
 * The hero line's key when no table was named: delivery's where the store delivers, the scan's where it takes table
 * orders, takeaway's where it offers takeaway, else the menu's. A seated customer reads "ordering.heroLineTable".
 */
export function heroLineKey(offer: HomeOffer): string {
	if (offer.delivery && !offer.tableLink) return "ordering.heroLineDelivery";
	if (tableOffered(offer)) return "ordering.heroLine";
	return offer.takeaway ? "ordering.heroLineTakeaway" : "ordering.heroLineMenu";
}

/**
 * The delivery tile's line: the zone (its name when there is one, else how many) and its fee in words, "Miễn phí
 * giao" when every zone is free; no amount, since C01 shows no price.
 */
export function deliveryTileLine(
	zones: readonly DeliveryZone[],
	t: (
		key: string,
		params?: Readonly<Record<string, string | number>>,
	) => string,
): string {
	const zone =
		zones.length === 1
			? (zones[0]?.name ?? "")
			: t("ordering.tileDeliveryZones", { count: zones.length });
	const fee =
		zones.length > 0 && zones.every((entry) => entry.fee <= 0)
			? t("checkout.zoneFree")
			: t("ordering.tileDeliveryFee");
	return t("ordering.tileDeliverySub", { zone, fee });
}
