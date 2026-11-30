/**
 * The iPOS bill step as the customer app reads it (ADR-079, docs/api.md 3.36). At a store whose till is iPOS, an app
 * order is rung up on iPOS before it leaves; the customer pays the app total they were shown, and the order's stamps
 * come to the one card, the phone programme ("Thẻ tích dấu"), once the order is completed and its bill matched. The
 * customer never reads the bill itself, only whether the order goes through the step and where its stamps are.
 */

/** Where an order's stamps are on the phone programme (customer_order's stamps, app.till_bill_stamps_json). */
export const ORDER_STAMPS_STATES = [
	/** the customer has not joined the programme: the order earns nothing */
	"not_member",
	/** until the order is completed with its bill: "sau khi giao xong và quán khớp hóa đơn" */
	"waiting",
	/** the bill's total differs from the order's: a manager decides */
	"pending",
	/** the nightly match flagged the bill: a manager decides */
	"held",
	"credited",
	"reversed",
	/** the order ended unsold, or could not earn (the day's limit, another card already holds the bill) */
	"none",
] as const;
export type OrderStampsState = (typeof ORDER_STAMPS_STATES)[number];

export interface OrderStamps {
	readonly card: "phone";
	readonly member: boolean;
	readonly state: OrderStampsState;
	/** the stamps credited (or reversed) for the order; 0 before */
	readonly stamps: number;
}

/** The stamps line of an order of the step; null for any other order (a native one earns on the Zalo-account card). */
export function readOrderStamps(value: unknown): OrderStamps | null {
	if (value === null || value === undefined) return null;
	if (typeof value !== "object" || Array.isArray(value)) {
		throw new Error("the ordering answer has no valid order stamps");
	}
	const row = value as Record<string, unknown>;
	const state = row.state;
	if (
		typeof state !== "string" ||
		!(ORDER_STAMPS_STATES as readonly string[]).includes(state)
	) {
		throw new Error("the ordering answer has no valid stamps state");
	}
	const stamps = row.stamps;
	return {
		card: "phone",
		member: row.member === true,
		state: state as OrderStampsState,
		stamps:
			typeof stamps === "number" && Number.isInteger(stamps) && stamps >= 0
				? stamps
				: 0,
	};
}

/** The step of a store (app.ordering_state's till_bill): required only at a store whose till is iPOS. */
export function readTillBill(value: unknown): "off" | "required" {
	return value === "required" ? "required" : "off";
}
