import type { TillBill } from "./till-bill";

/** An order as the counter functions answer it (native-till.md section 5, docs/api.md 3.27). */
export type OrderStatus =
	| "awaiting_payment"
	| "accepted"
	| "preparing"
	| "ready"
	| "serving"
	| "completed"
	| "cancelled"
	/** a delivery on its way to the customer ("Bắt đầu giao" from ready, ADR-078); open */
	| "out_for_delivery"
	/** a delivery that did not reach the customer ("Giao không thành công"); closed, like completed and cancelled */
	| "delivery_failed";

/** How the customer gets the order: at a table, picked up at the counter, or delivered by the store's own staff. */
export type OrderType = "table" | "takeaway" | "delivery";

/** Why a delivery failed (counter_delivery_act); "other" carries the shipper's words in the order's log. */
export type DeliveryFailureReason =
	| "not_reachable"
	| "refused"
	| "address_wrong"
	| "other";

/**
 * A delivery without personal data, as every counter answer carries it (app.order_delivery_json): the zone, the fee,
 * the minutes, when it should arrive, when it left or failed and why, and who took it out. Never an address or a phone.
 */
export interface OrderDelivery {
	readonly zone_id: string | null;
	readonly zone_name: string | null;
	readonly fee: number;
	readonly eta_minutes: number | null;
	/** when it should reach the customer: from the ready estimate, the ready time or the departure; null once closed */
	readonly eta_at: string | null;
	readonly out_for_delivery_at: string | null;
	readonly failed_at: string | null;
	readonly failed_reason: string | null;
	/** the roster entry who took it out (the counter's answers only) */
	readonly shipper?: { readonly id: string; readonly name: string } | null;
}

/**
 * The address, note, receiver and phone of a delivery, read only through counter_order (app.delivery_contact_json):
 * visible while the order is open and 24 hours after it ended (visible_until once ended), then masked (the receiver's
 * initial and the phone's last three digits), blanked once purged (30 days, or the customer's deletion).
 */
export type DeliveryContact =
	| {
			readonly state: "visible";
			readonly address: string;
			readonly note: string | null;
			readonly receiver_name: string;
			/** E.164, a Vietnamese mobile: +84 then 3, 5, 7, 8 or 9 and eight digits */
			readonly receiver_phone: string;
			readonly visible_until: string | null;
	  }
	| {
			readonly state: "masked";
			readonly receiver_name_hint: string;
			readonly receiver_phone_hint: string;
	  }
	| { readonly state: "blanked" };

export type PaymentStatus =
	| "unpaid"
	| "paid"
	| "refund_pending"
	| "refunded"
	| "partially_refunded";

export interface OrderLine {
	readonly line_no: number;
	readonly item_id: string;
	readonly size_id: string;
	readonly item_name: string;
	readonly size_label: string | null;
	readonly quantity: number;
	readonly unit_price: number;
	readonly options: readonly {
		readonly group_id: string;
		readonly group: string;
		readonly option_id: string;
		readonly name: string;
		readonly price: number;
	}[];
	readonly options_amount: number;
	readonly line_total: number;
	readonly counts_for_stamps: boolean;
	readonly note: string | null;
}

export interface TimelineEvent {
	readonly kind: string;
	readonly action: string;
	readonly from: string | null;
	readonly to: string | null;
	readonly actor: string;
	readonly actor_user_id?: string | null;
	readonly reason_code: string | null;
	readonly reason_text?: string | null;
	readonly amount: number | null;
	readonly at: string;
}

export interface Money {
	readonly paid: number;
	readonly refunded: number;
	readonly refund_open: number;
	readonly payments: readonly {
		readonly id: string;
		readonly method: string;
		readonly amount: number;
		readonly status: string;
		readonly settled_at: string | null;
		readonly recorded_by?: string | null;
	}[];
	readonly refunds: readonly {
		readonly id: string;
		readonly method: string;
		readonly amount: number;
		readonly status: string;
		readonly reason?: string | null;
		readonly requested_at: string;
		readonly settled_at: string | null;
		readonly recorded_by?: string | null;
	}[];
}

/** The offer that took an order's discount off (C13, ADR-074). */
export interface OrderOffer {
	readonly kind: "voucher" | "reward";
	readonly name: string | null;
	readonly amount: number;
}

export interface Order {
	readonly id: string;
	readonly order_no: number | null;
	readonly display_no: string | null;
	readonly business_date: string;
	readonly source: string;
	readonly type: OrderType;
	readonly table: {
		readonly id?: string | null;
		readonly label: string;
	} | null;
	readonly pickup_at: string | null;
	/** a takeaway booked for a pick-up time: when its preparation should start (the pick-up less the store's prep_minutes) */
	readonly start_at?: string | null;
	/** the server's snapshot of "accepted and start_at still ahead"; the queue decides on its own clock (isScheduled) */
	readonly scheduled?: boolean;
	readonly status: OrderStatus;
	readonly payment_status: PaymentStatus;
	readonly payment_method: string | null;
	readonly version: number;
	readonly subtotal: number;
	/** a delivery's fee in whole đồng, part of the total (total = subtotal + delivery_fee - discount); 0 otherwise */
	readonly delivery_fee?: number;
	readonly discount_amount: number;
	/**
	 * C13: what made discount_amount, as the server names it on every order with a discount: a voucher with the offer's
	 * name, or the stamp card's gift (with the gift's name)
	 */
	readonly offer?: OrderOffer | null;
	readonly total: number;
	readonly note: string | null;
	readonly placed_at: string;
	readonly accepted_at: string | null;
	readonly preparing_at: string | null;
	readonly done_at: string | null;
	readonly completed_at: string | null;
	readonly paid_at: string | null;
	readonly cancelled_at: string | null;
	readonly cancel_reason: string | null;
	readonly late?: boolean;
	/** when the order should be ready (accepted or started plus the store's prep_minutes), null in other states */
	readonly ready_estimate_at?: string | null;
	/** counter answers: whether a stamp card (a member code) is attached to the order */
	readonly member_attached?: boolean;
	/** a delivery's zone, fee, times and shipper (never its address or phone); null for another order type */
	readonly delivery?: OrderDelivery | null;
	/** counter_order only: the delivery's address and receiver, as the privacy window allows; null for another type */
	readonly delivery_contact?: DeliveryContact | null;
	/** the iPOS bill step (ADR-079): the order is rung up on iPOS and leaves only with a saved bill (or "Nhập sau") */
	readonly till_bill_required?: boolean;
	/** counter answers: the order's iPOS bill for the chip and the card; null for an order without the step */
	readonly till_bill?: TillBill | null;
	/** counter answers: where the guest ordered: the Zalo Mini App, the web (a table QR or the website), null at the counter */
	readonly channel?: "zalo" | "web" | null;
	readonly lines: readonly OrderLine[];
	readonly timeline?: readonly TimelineEvent[];
	readonly money?: Money;
}

export interface Ordering {
	readonly accepting: boolean;
	readonly reason: string | null;
	readonly paused_until?: string | null;
	/** the ways customers may pay (app.ordering_state): an online one only when its provider is configured */
	readonly payment_methods?: readonly string[];
	/** the store's till: ipos (with the bill step when till_bill is required) or native */
	readonly till_mode?: "ipos" | "native";
	readonly till_bill?: "off" | "required";
}

/** What a table asks for when it calls (design proposal 2.4): the bill first on every list. */
export type CallReason = "bill" | "ice" | "clear" | "tableware" | "other";

export interface BoardCall {
	readonly id: string;
	readonly table_id: string;
	readonly label: string;
	readonly area: string | null;
	readonly called_at: string;
	/** what the table asked for, in the order asked; empty for a plain call */
	readonly reasons?: readonly CallReason[];
	readonly waiting_seconds?: number;
}

export interface BoardAnswer {
	readonly store_id: string;
	readonly business_date: string;
	readonly ordering: Ordering;
	readonly cursor: number;
	readonly counts: {
		readonly accepted: number;
		/** accepted takeaway orders whose preparation start is still ahead (counted in accepted too) */
		readonly scheduled?: number;
		readonly preparing: number;
		readonly ready: number;
		readonly serving: number;
		/** deliveries on their way (ADR-078) */
		readonly out_for_delivery?: number;
		/** open orders not paid yet, deliveries on their way included */
		readonly unpaid: number;
		readonly completed_today: number;
		readonly cancelled_today: number;
		/** the business day's failed deliveries */
		readonly delivery_failed_today?: number;
		/** open orders of the iPOS bill step without a saved number ("Chưa nhập iPOS"), released ones included */
		readonly till_bill_missing?: number;
	};
	readonly orders: readonly Order[];
	readonly calls: readonly BoardCall[];
	/** until when web orders are paused ("Tạm dừng web"), null when they are not */
	readonly web_paused_until?: string | null;
}

export type ActAnswer = {
	readonly state: "ok" | "conflict" | "refused";
	readonly refusal: string | null;
	readonly replayed: boolean;
	readonly order: Order;
};

export type PayAnswer = {
	readonly state: "paid" | "conflict" | "refused";
	readonly refusal: string | null;
	readonly replayed: boolean;
	readonly payment_id?: string;
	readonly total?: number;
	readonly order: Order;
};

export type RefundAnswer = {
	readonly state: "succeeded" | "pending" | "refused";
	readonly refusal: string | null;
	readonly refundable?: number;
	readonly refund_id?: string;
	readonly amount?: number;
	readonly order: Order;
};
