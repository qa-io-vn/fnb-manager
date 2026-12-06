// The wire contract of the native till's customer functions (ADR-060 to ADR-065, docs/api.md 3.27): the function
// names, the limits the database enforces, the argument builders and a reader per answer that refuses anything
// malformed. Snake case is the wire; the readers return camel case. Prices are whole đồng; nothing here prices an
// order: the server does, and the app only shows what it answered.

import { type OpeningHours, readOpeningHours } from "../loyalty/contract";
import type {
	AcceptProposalAnswer,
	CancelRequestAnswer,
	CustomerRequest,
	DataExport,
	DeleteAccountAnswer,
	StampCodeAnswer,
} from "./account-contract";
import {
	DELIVERY_CHECK_STATES,
	type DeliveryCheckState,
	type DeliveryRequest,
} from "./delivery-contract";
import type {
	InboxFilter,
	InboxPage,
	InboxReadAnswer,
	StartMarketingAnswer,
} from "./inbox-contract";
import type {
	DeleteSavedCompanyAnswer,
	InvoiceRequestInput,
	InvoiceStatus,
	RequestInvoiceAnswer,
	SavedCompany,
} from "./invoice-contract";
import type { CustomerLanguage, SetLanguageAnswer } from "./language-contract";
import type {
	Favourites,
	FeedbackInput,
	MyFeedback,
	SendFeedbackAnswer,
	SetFavouriteAnswer,
} from "./me-contract";
import {
	type AppliedOffer,
	type ClaimAnswer,
	type Offers,
	readAppliedOffer,
	readVoucherDetail,
	VOUCHER_REFUSALS,
	type VoucherDetail,
} from "./offers-contract";
import {
	type CallReason,
	readCallReasons,
	type TableTabAnswer,
} from "./table-tab-contract";
import {
	type OrderStamps,
	readOrderStamps,
	readTillBill,
} from "./till-bill-contract";

export const ORDERING_FUNCTIONS = {
	menu: "customer_menu",
	menuVersion: "customer_menu_version",
	table: "customer_table",
	callStaff: "customer_call_staff",
	tableOrders: "customer_table_orders",
	checkCart: "customer_check_cart",
	placeOrder: "customer_place_order",
	order: "customer_order",
	orders: "customer_orders",
	cancelOrder: "customer_cancel_order",
	stampCard: "customer_stamp_card",
	takeawaySlots: "customer_takeaway_slots",
	changePickup: "customer_change_pickup",
} as const;

export type OrderingFunction =
	(typeof ORDERING_FUNCTIONS)[keyof typeof ORDERING_FUNCTIONS];

/** The limits of app.order_lines_valid and app.order_request_shape: a request outside them is refused with 22023. */
export const MAX_LINE_QUANTITY = 20;
export const MIN_LINE_QUANTITY = 1;
export const MAX_CART_LINES = 30;
export const MAX_LINE_OPTIONS = 10;
export const LINE_NOTE_MAX = 100;
export const ORDER_NOTE_MAX = 200;
/** How often the app asks customer_menu_version while the menu or the basket is open (a sold-out item goes in 5 s). */
export const MENU_POLL_MS = 3000;
/** How often the order screen asks customer_order while it is open and the order is not finished. */
export const ORDER_POLL_MS = 3000;
export const TABLE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ORDER_ID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ORDER_TYPES = ["table", "takeaway", "delivery"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

export const PAYMENT_METHODS = ["counter", "zalo_checkout", "vietqr"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const ORDER_STATUSES = [
	"awaiting_payment",
	"accepted",
	"preparing",
	"ready",
	"serving",
	"out_for_delivery",
	"completed",
	"cancelled",
	"delivery_failed",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** The states of an open order (app.order_open_statuses): a delivery on its way is open; a failed one has ended. */
export const OPEN_ORDER_STATUSES: readonly OrderStatus[] = [
	"awaiting_payment",
	"accepted",
	"preparing",
	"ready",
	"serving",
	"out_for_delivery",
];

export const PAYMENT_STATUSES = [
	"unpaid",
	"paid",
	"refund_pending",
	"refunded",
	"partially_refunded",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** The reasons app.ordering_state gives, first one that holds; another snake-case reason is read as it is. */
export const ORDERING_REASONS = [
	"ordering_off",
	"hours_unknown",
	"closed_today",
	"paused",
	"closed_now",
	"last_orders_passed",
	"no_staff_online",
	"busy",
] as const;
export type OrderingReason = (typeof ORDERING_REASONS)[number];

/** The refusals of customer_place_order that the app words (besides the ordering reasons above). */
export const PLACE_REFUSALS = [
	"request_conflict",
	"blocked",
	"rate_limited",
	"too_many_open_orders",
	"table_unknown",
	"table_not_for_takeaway",
	"pickup_time_invalid",
	"payment_not_allowed",
	"item_unavailable",
	"option_invalid",
	"no_reward",
	"reward_not_applicable",
	"amount_over_limit",
	"price_changed",
	// a takeaway's pick-up time (C17): too close or passed, outside the hours or before the next opening, full
	"slot_passed",
	"closed",
	"slot_full",
	// a voucher on the order (C13): the server's check at placement, on its clock
	...VOUCHER_REFUSALS,
	// a delivery (ADR-078): the privacy notice shown, the zone, the fields and the zone's minimum
	"privacy_notice_missing",
	"policy_outdated",
	"zone_not_served",
	"delivery_address_invalid",
	"receiver_name_invalid",
	"receiver_phone_invalid",
	"delivery_note_invalid",
	"below_minimum",
] as const;
export type PlaceRefusal = (typeof PLACE_REFUSALS)[number];

/** Why a takeaway slot cannot be booked (customer_takeaway_slots): before now plus the preparation time, or full. */
export const SLOT_REASONS = ["passed", "full"] as const;
export type SlotReason = (typeof SLOT_REASONS)[number];

/** One pick-up slot of C17, every takeaway_slot_minutes on the store's clock. */
export interface TakeawaySlot {
	readonly start: string;
	readonly available: boolean;
	readonly reason: SlotReason | null;
}

/**
 * C17's slots (customer_takeaway_slots): the one day the server lets a customer book (today until its last pick-up
 * passes, else the next opening) on the server's clock; "Càng sớm có thể" only while the store takes orders now.
 */
export interface TakeawaySlots {
	readonly state: "ok" | "refused";
	/** why no slot can be booked: an ordering reason, or no_slots (nothing opens within 8 days) */
	readonly refusal: string | null;
	/** the server's clock when it answered */
	readonly now: string;
	/** the business date of the slots, YYYY-MM-DD */
	readonly date: string | null;
	/** the store is closed now: the slots are a booking for its next opening */
	readonly preOrder: boolean;
	/** "Càng sớm có thể": now plus the preparation time, only while the store takes orders */
	readonly asapAt: string | null;
	readonly opensAt: string | null;
	readonly closesAt: string | null;
	readonly lastPickupAt: string | null;
	readonly prepMinutes: number;
	readonly slotMinutes: number;
	readonly slots: readonly TakeawaySlot[];
	readonly ordering: OrderingState;
}

/** customer_change_pickup: the customer's own unpaid takeaway moved to another slot while its payment is open. */
export type PickupChangeAnswer =
	| {
			readonly state: "changed";
			readonly replayed: boolean;
			readonly order: Order;
	  }
	| {
			readonly state: "refused";
			/** unknown_order, not_changeable, rate_limited, or a slot refusal (slot_passed, closed, slot_full…) */
			readonly refusal: string;
			readonly retryAt: string | null;
			readonly order: Order | null;
	  };

export interface OrderingState {
	readonly accepting: boolean;
	readonly reason: string | null;
	readonly tillMode: string;
	/** the iPOS bill step (ADR-079): required at a store whose till is iPOS and that takes app orders; payment at the counter or the door only */
	readonly tillBill?: "off" | "required";
	readonly orderTypes: readonly OrderType[];
	readonly paymentMethods: readonly PaymentMethod[];
	readonly opensAt: string | null;
	readonly closesAt: string | null;
	readonly lastOrderAt: string | null;
	readonly pausedUntil: string | null;
	readonly closureReason: string | null;
	readonly closureEndsOn: string | null;
}

// The English fields of ADR-080 are optional in the types (an answer from before them, and fixtures written before them,
// have none); the readers always fill them, null when the menu has no English text. Show them with pickText and
// pickOptionalText (language-contract.ts), which fall back to Vietnamese field by field.

export interface MenuSize {
	readonly id: string;
	/** null for an item sold in one size */
	readonly label: string | null;
	/** the size's English label ("Hot" for "Nóng"), null when none */
	readonly labelEn?: string | null;
	readonly price: number;
	readonly isDefault: boolean;
}

export interface MenuItem {
	readonly id: string;
	readonly categoryId: string;
	readonly name: string;
	readonly nameEn?: string | null;
	readonly description: string | null;
	readonly descriptionEn?: string | null;
	readonly photoPath: string | null;
	readonly labels: readonly string[];
	readonly orderTypes: readonly OrderType[];
	readonly countsForStamps: boolean;
	readonly sizes: readonly MenuSize[];
	readonly optionGroupIds: readonly string[];
}

export interface MenuCategory {
	readonly id: string;
	readonly name: string;
	readonly nameEn?: string | null;
	/** "Dòng phụ": the line in small capitals under the group's name */
	readonly subtitleVi?: string | null;
	readonly subtitleEn?: string | null;
	/** "Câu chào": the line at the end of the group, as on the printed menu */
	readonly taglineVi?: string | null;
	readonly taglineEn?: string | null;
	readonly items: readonly MenuItem[];
}

export interface MenuOption {
	readonly id: string;
	readonly name: string;
	readonly nameEn?: string | null;
	readonly priceDelta: number;
	readonly isDefault: boolean;
}

export interface OptionGroup {
	readonly id: string;
	readonly name: string;
	readonly nameEn?: string | null;
	readonly minSelect: number;
	readonly maxSelect: number;
	readonly options: readonly MenuOption[];
}

export interface MenuStore {
	readonly code: string;
	readonly name: string;
	readonly address: string | null;
	readonly openingHours: OpeningHours;
	/**
	 * the store's public phone (store_customer_info.contact_phone, E.164) for "Gọi quán", answered since ADR-086 (2A):
	 * present only when the store set one, so a web guest, who may not read customer_home, can still call the shop
	 */
	readonly phone?: string;
}

/**
 * A delivery zone of the store (app.delivery_zone_json): the areas the owner typed, the fee (0 is free delivery), the
 * subtotal from which delivery is free (null for never), the smallest subtotal delivered (0 for none) and the minutes a
 * delivery takes once it leaves. Whole đồng.
 */
export interface DeliveryZone {
	readonly id: string;
	readonly name: string;
	readonly areaNames: readonly string[];
	readonly fee: number;
	readonly freeFrom: number | null;
	readonly minOrder: number;
	readonly etaMinutes: number;
}

/**
 * Delivery as customer_menu answers it: offered (a native store taking orders, delivery among its types and an active
 * zone), whether it takes a delivery now (its ordering state for delivery) and the active zones in the owner's order.
 */
export interface MenuDelivery {
	readonly offered: boolean;
	readonly ordering: OrderingState;
	readonly zones: readonly DeliveryZone[];
}

export interface Menu {
	readonly store: MenuStore;
	readonly orderType: OrderType | null;
	readonly ordering: OrderingState;
	readonly delivery: MenuDelivery;
	readonly menuVersion: number;
	readonly categories: readonly MenuCategory[];
	readonly optionGroups: readonly OptionGroup[];
	readonly unavailableItems: readonly string[];
}

export interface MenuVersion {
	readonly menuVersion: number;
	readonly ordering: OrderingState;
	readonly unavailableItems: readonly string[];
}

export type TableAnswer =
	| {
			readonly state: "ok";
			readonly label: string;
			readonly area: string | null;
	  }
	| {
			readonly state: "refused";
			readonly refusal: string;
			readonly retryAt: string | null;
	  };

export type CallAnswer =
	| {
			readonly state: "calling";
			readonly calledAt: string;
			/** the reasons of the open call (empty for a plain "Gọi nhân viên", or from a server without reasons) */
			readonly reasons: readonly CallReason[];
			readonly replayed: boolean;
	  }
	| {
			readonly state: "refused";
			readonly refusal: string;
			readonly retryAt: string | null;
	  };

export interface ChosenOption {
	readonly groupId: string;
	readonly group: string;
	/** the group's English name when the order was placed (ADR-080), null when none */
	readonly groupEn?: string | null;
	readonly optionId: string;
	readonly name: string;
	readonly nameEn?: string | null;
	readonly price: number;
}

/**
 * A line priced or sold: the Vietnamese names staff read, and the English ones snapshotted at placement for the
 * customer's own view (lineItemName and lineSizeLabel fall back to Vietnamese for an older order).
 */
export interface PricedLine {
	readonly lineNo: number;
	readonly itemId: string | null;
	readonly sizeId: string | null;
	readonly itemName: string;
	readonly itemNameEn?: string | null;
	readonly sizeLabel: string | null;
	readonly sizeLabelEn?: string | null;
	readonly quantity: number;
	readonly unitPrice: number;
	readonly options: readonly ChosenOption[];
	readonly optionsAmount: number;
	readonly lineTotal: number;
	readonly countsForStamps: boolean;
	readonly note: string | null;
}

export interface CartCheck {
	readonly state: "ok" | "refused";
	readonly refusal: string | null;
	readonly unavailableItems: readonly string[];
	/**
	 * Of the unavailable ones, those gone from the app's menu (ADR-080): archived ("Xóa món"), hidden from the app, or a
	 * size that no longer exists (named by the size's id): the app says the item was removed, not that it sold out.
	 */
	readonly removedItems?: readonly string[];
	/** with option_invalid: the toppings of the basket that no longer exist */
	readonly removedOptions?: readonly string[];
	readonly badLines: readonly number[];
	readonly lines: readonly PricedLine[];
	readonly subtotal: number | null;
	readonly discountAmount: number;
	readonly total: number | null;
	readonly reward: string | null;
	/** the voucher asked for: applied, or why not (a voucher refusal) */
	readonly voucher: string | null;
	/** what a voucher's refusal names (its minimum bill, its window, the order holding it) */
	readonly voucherDetail: VoucherDetail;
	/** the offer that took the discount off: the voucher or the stamp reward */
	readonly offer: AppliedOffer | null;
	/** a delivery's fee for this subtotal (0 for another type, before a zone is chosen, or from the zone's free_from) */
	readonly deliveryFee: number;
	/** a delivery basket's zone and state; null for another type */
	readonly delivery: CartDelivery | null;
	readonly menuVersion: number;
	readonly ordering: OrderingState;
}

/** customer_check_cart's delivery: the zone chosen, whether it is served, the minimum and the fee for this subtotal. */
export interface CartDelivery {
	readonly state: DeliveryCheckState;
	readonly zone: DeliveryZone | null;
	readonly fee: number;
	readonly minOrder: number | null;
	readonly offered: boolean;
}

export interface TimelineEvent {
	readonly kind: "status" | "payment";
	readonly action: string;
	readonly from: string | null;
	readonly to: string | null;
	readonly at: string;
	readonly reasonCode: string | null;
	readonly amount: number | null;
}

export interface OrderPayment {
	/** the payment's id (an online attempt's is the one checkout-order answered), when the answer gives it */
	readonly id: string | null;
	readonly method: string;
	readonly amount: number;
	readonly status: string;
	readonly settledAt: string | null;
}

export interface OrderRefund {
	readonly method: string;
	readonly amount: number;
	readonly status: string;
	readonly requestedAt: string | null;
	readonly settledAt: string | null;
}

export interface OrderMoney {
	readonly paid: number;
	readonly refunded: number;
	readonly refundOpen: number;
	readonly payments: readonly OrderPayment[];
	readonly refunds: readonly OrderRefund[];
}

/** An order's delivery without personal data (app.order_delivery_json): the zone, the fee, the minutes and the times. */
export interface OrderDelivery {
	/** null once the zone is gone with its store */
	readonly zoneId: string | null;
	readonly zoneName: string;
	readonly fee: number;
	readonly etaMinutes: number | null;
	/** when it should arrive: from the ready estimate, the ready time or the departure; null once it ended */
	readonly etaAt: string | null;
	readonly outForDeliveryAt: string | null;
	readonly failedAt: string | null;
	/** not_reachable, refused, address_wrong, other (DELIVERY_FAILURE_REASONS), or a code the app words as other */
	readonly failedReason: string | null;
}

/**
 * The customer's own address, receiver and note on their delivery order (app.delivery_contact_json): visible while
 * kept, blanked 30 days after the order ended. The screens write every field as text, never as markup.
 */
export type DeliveryContact =
	| {
			readonly state: "visible";
			readonly address: string;
			readonly note: string | null;
			readonly receiverName: string;
			/** E.164 */
			readonly receiverPhone: string;
			readonly visibleUntil: string | null;
	  }
	| { readonly state: "masked" }
	| { readonly state: "blanked" };

export interface Order {
	readonly id: string;
	readonly orderNo: number | null;
	/** "#007", or null before the order has a number (an unpaid online attempt) */
	readonly displayNo: string | null;
	readonly businessDate: string;
	readonly source: string;
	readonly type: OrderType;
	readonly tableLabel: string | null;
	readonly pickupAt: string | null;
	/** a takeaway with a pick-up time: when its preparation should start (the pick-up less the preparation time) */
	readonly startAt: string | null;
	/** accepted and its preparation start still ahead (a takeaway booked for later) */
	readonly scheduled: boolean;
	readonly status: OrderStatus;
	readonly paymentStatus: PaymentStatus;
	readonly paymentMethod: PaymentMethod;
	readonly version: number;
	readonly subtotal: number;
	/** the delivery fee the server computed (0 for another type); total = subtotal + deliveryFee - discountAmount */
	readonly deliveryFee: number;
	readonly discountAmount: number;
	/** the offer that made discountAmount (C13): a voucher with its name, or the stamp reward */
	readonly offer: AppliedOffer | null;
	readonly total: number;
	readonly note: string | null;
	readonly placedAt: string;
	readonly paymentDueAt: string | null;
	readonly acceptedAt: string | null;
	readonly preparingAt: string | null;
	readonly doneAt: string | null;
	readonly completedAt: string | null;
	readonly paidAt: string | null;
	readonly cancelledAt: string | null;
	readonly cancelReason: string | null;
	readonly lines: readonly PricedLine[];
	readonly timeline: readonly TimelineEvent[];
	readonly money: OrderMoney | null;
	/**
	 * When the order should be ready, if the server says so (it does not yet: native-till.md keeps prep_minutes on the
	 * store's settings only); the order screen shows an estimate only with it.
	 */
	readonly readyEstimateAt: string | null;
	/** a delivery's zone, fee and times; null for another type */
	readonly delivery: OrderDelivery | null;
	/** the customer's own delivery contact; null for another type */
	readonly deliveryContact: DeliveryContact | null;
	/** the order is rung up on the store's iPOS till (ADR-079): the shop types its bill before it leaves */
	readonly tillBillRequired?: boolean;
	/** customer_order: where an order of the step's stamps are on the phone programme; null for another order */
	readonly stamps?: OrderStamps | null;
}

export type OrderAnswer =
	| { readonly state: "ok"; readonly order: Order }
	| { readonly state: "refused"; readonly refusal: string };

export interface PlaceRequest {
	readonly request_id: string;
	readonly store: string;
	readonly type: OrderType;
	readonly table_token?: string;
	/** a takeaway's pick-up slot (C17), an ISO instant; absent for "Càng sớm có thể" and for a table */
	readonly pickup_at?: string;
	readonly lines: readonly {
		readonly size: string;
		readonly qty: number;
		readonly options?: readonly string[];
		readonly note?: string;
	}[];
	readonly note?: string;
	readonly payment: PaymentMethod;
	readonly expected_total: number;
	readonly menu_version?: number;
	/** the stamp card's reward on this order (never with a voucher) */
	readonly use_reward?: boolean;
	/** one of the customer's vouchers on this order (C13; never with use_reward) */
	readonly voucher?: string;
	/** a delivery's zone, address, receiver, phone, note and the privacy notice's version (only with type delivery) */
	readonly delivery?: DeliveryRequest;
}

export type CheckRequest = Omit<
	PlaceRequest,
	"request_id" | "payment" | "expected_total" | "delivery"
> & {
	readonly payment?: PaymentMethod;
	/** a delivery basket's zone, for its fee and minimum (the address and receiver are not needed to price it) */
	readonly delivery?: { readonly zone: string | null };
};

export interface PlaceAnswer {
	readonly state: "placed" | "awaiting_payment" | "cancelled" | "refused";
	readonly refusal: string | null;
	readonly replayed: boolean;
	readonly order: Order | null;
	/** with a refusal from the ordering state */
	readonly ordering: OrderingState | null;
	readonly retryAt: string | null;
	readonly unavailableItems: readonly string[];
	/** item_unavailable: of those, the ones gone from the app's menu (archived, hidden, a size removed; ADR-080) */
	readonly removedItems?: readonly string[];
	/** option_invalid: the line numbers (from 1) whose options the server refused */
	readonly badLines: readonly number[];
	/** option_invalid: the toppings asked for that no longer exist (ADR-080) */
	readonly removedOptions?: readonly string[];
	/** price_changed and amount_over_limit: the total the server would charge */
	readonly total: number | null;
	readonly discountAmount: number | null;
	readonly maxOrderAmount: number | null;
	readonly menuVersion: number | null;
	/** a slot refusal (slot_full, slot_passed, closed…): the pick-up time asked */
	readonly pickupAt: string | null;
	/** a voucher refusal: its minimum bill, its window or the order holding it */
	readonly voucherDetail: VoucherDetail;
	/** below_minimum: the zone's minimum and the basket's subtotal */
	readonly minOrder: number | null;
	readonly subtotal: number | null;
	/** price_changed: the delivery fee within the total the server would charge */
	readonly deliveryFee: number | null;
}

export type CancelAnswer =
	| {
			readonly state: "cancelled";
			readonly replayed: boolean;
			readonly order: Order;
	  }
	| {
			readonly state: "refused";
			readonly refusal: string;
			readonly order: Order | null;
	  };

export interface OrderSummary {
	readonly id: string;
	readonly displayNo: string | null;
	readonly storeName: string;
	readonly type: OrderType;
	readonly tableLabel: string | null;
	readonly status: OrderStatus;
	readonly paymentStatus: PaymentStatus;
	readonly total: number;
	readonly placedAt: string;
	readonly items: number;
	/** when the order should be ready (accepted or started plus the store's preparation time); null otherwise */
	readonly readyEstimateAt: string | null;
	/** a takeaway's pick-up time (C17), null for "Càng sớm" and a table */
	readonly pickupAt: string | null;
	/** a delivery's zone name (never the address); null for another type */
	readonly deliveryZone: string | null;
	readonly deliveryFee: number;
}

export interface OrderList {
	readonly orders: readonly OrderSummary[];
	readonly nextBefore: string | null;
}

export interface StampEntry {
	readonly kind: string;
	readonly delta: number;
	readonly balanceAfter: number;
	readonly at: string;
	readonly orderNo: string | null;
}

export interface StampReward {
	readonly id: string;
	readonly issuedAt: string;
}

export interface NativeStampCard {
	readonly enabled: boolean;
	readonly stamps: number;
	readonly stampsPerReward: number;
	readonly rewardName: string;
	readonly totalEarned: number;
	readonly rewards: readonly StampReward[];
	readonly history: readonly StampEntry[];
	/** counter orders attached to the card in the last 7 days (C20 frame 5), newest first */
	readonly attached: readonly AttachedOrder[];
}

/** A counter order the counter attached to the card with the member code: its drinks earn when it completes. */
export interface AttachedOrder {
	readonly orderNo: string | null;
	readonly storeName: string;
	readonly status: OrderStatus;
	readonly attachedAt: string;
	readonly stamps: number;
}

export interface OrderingClient {
	menu(store: string, type: OrderType | null): Promise<Menu>;
	menuVersion(store: string): Promise<MenuVersion>;
	table(store: string, token: string): Promise<TableAnswer>;
	/** "Gọi nhân viên", with a reason (the web's call sheet) or without one (the Mini App) */
	callStaff(
		store: string,
		token: string,
		reason?: CallReason | null,
	): Promise<CallAnswer>;
	/** "Bàn 5 đã gọi": the open rounds of the table the token names, and its open call */
	tableOrders(store: string, token: string): Promise<TableTabAnswer>;
	checkCart(request: CheckRequest): Promise<CartCheck>;
	placeOrder(request: PlaceRequest): Promise<PlaceAnswer>;
	order(id: string): Promise<OrderAnswer>;
	orders(before: string | null): Promise<OrderList>;
	cancelOrder(id: string): Promise<CancelAnswer>;
	/** C17: the takeaway pick-up slots of a store, on the server's clock */
	takeawaySlots(store: string): Promise<TakeawaySlots>;
	/** C17: moves the customer's own unpaid takeaway to another slot while its payment is open */
	changePickup(orderId: string, pickupAt: string): Promise<PickupChangeAnswer>;
	stampCard(): Promise<NativeStampCard>;
	/** C20: a new member code of the stamp card (revokes the last one) */
	stampCode(): Promise<StampCodeAnswer>;
	/** C19: deletes a login that never joined with a phone, at once */
	deleteAccount(): Promise<DeleteAccountAnswer>;
	/** C19: one JSON of everything held about the login */
	exportData(): Promise<DataExport>;
	/** the customer's own requests (bookings, holds…) with a time the store proposed */
	requests(): Promise<{ readonly requests: readonly CustomerRequest[] }>;
	cancelRequest(id: string): Promise<CancelRequestAnswer>;
	/**
	 * "Đồng ý giờ mới": accepts the time the store proposed for the customer's own request; attemptId is the app's id of
	 * this acceptance (one per attempt: a double tap or a retry after a lost answer is one acceptance)
	 */
	acceptProposal(id: string, attemptId: string): Promise<AcceptProposalAnswer>;
	/** C18 and C14: whether a company invoice can be asked for the order now, the request and the e-invoice */
	invoiceStatus(orderId: string): Promise<InvoiceStatus>;
	/** C18: asks for a company invoice (one request id per attempt: a retry or a double tap makes one request) */
	requestInvoice(request: InvoiceRequestInput): Promise<RequestInvoiceAnswer>;
	/** C18 and C19: the companies the customer saved, the most recently used first */
	savedCompanies(): Promise<{ readonly companies: readonly SavedCompany[] }>;
	/** C19: forgets a saved company (a request made with it stays) */
	deleteSavedCompany(id: string): Promise<DeleteSavedCompanyAnswer>;
	/** C13: the customer's offers (the stamp card's rewards and their vouchers); with a store, each window's state there */
	offers(store: string | null): Promise<Offers>;
	/** C13 "Áp dụng": claims a promo code (the server normalises it) */
	claimCode(code: string): Promise<ClaimAnswer>;
	/** C12: a page of the customer's own inbox (20, newest first; before is the cursor of the next page) */
	inbox(filter: InboxFilter, before: number | null): Promise<InboxPage>;
	/** C01's bell: how many of the customer's items are unread */
	inboxUnread(): Promise<{ readonly unread: number }>;
	/** C12: marks the customer's own items read (null: every unread one) */
	markInboxRead(ids: readonly string[] | null): Promise<InboxReadAnswer>;
	/**
	 * C12 "Nhận tin ưu đãi qua Zalo" turned on after the opt-in sheet: records the marketing consent with the privacy
	 * notice's version and when the sheet was shown (the opt-in text's version is the contract's)
	 */
	startMarketing(
		policyVersion: string,
		shownAt: string,
	): Promise<StartMarketingAnswer>;
	/** C19: the menu items the login starred, the most recent first (no price: the menu gives it) */
	favourites(): Promise<Favourites>;
	/** the star on C03 and C19: stars or unstars an item; idempotent, at most 50 a login */
	setFavourite(itemId: string, on: boolean): Promise<SetFavouriteAnswer>;
	/** C18: sends a store a feedback (one request id per sending; at most 3 in 24 hours) */
	sendFeedback(input: FeedbackInput): Promise<SendFeedbackAnswer>;
	/** C18: the customer's own feedback with the store's answers, and how many more may be sent now */
	myFeedback(): Promise<MyFeedback>;
	/** Tôi → Cài đặt → "Ngôn ngữ" (ADR-080): keeps the customer's language on their login */
	setLanguage(language: CustomerLanguage): Promise<SetLanguageAnswer>;
}

type Row = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Row {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(what: string): never {
	throw new Error(`the ordering answer has no valid ${what}`);
}

function record(value: unknown, what: string): Row {
	return isRecord(value) ? value : invalid(what);
}

function list(value: unknown, what: string): readonly unknown[] {
	return Array.isArray(value) ? value : invalid(what);
}

function optionalList(value: unknown, what: string): readonly unknown[] {
	return value === null || value === undefined ? [] : list(value, what);
}

function text(value: unknown, what: string): string {
	return typeof value === "string" && value.trim() !== ""
		? value
		: invalid(what);
}

function optionalText(value: unknown, what: string): string | null {
	if (value === null || value === undefined) return null;
	return typeof value === "string" ? value.trim() || null : invalid(what);
}

function id(value: unknown, what: string): string {
	return typeof value === "string" && ORDER_ID_PATTERN.test(value)
		? value
		: invalid(what);
}

function optionalId(value: unknown, what: string): string | null {
	return value === null || value === undefined ? null : id(value, what);
}

function amount(value: unknown, what: string): number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? value
		: invalid(what);
}

function optionalAmount(value: unknown, what: string): number | null {
	return value === null || value === undefined ? null : amount(value, what);
}

function signed(value: unknown, what: string): number {
	return typeof value === "number" && Number.isSafeInteger(value)
		? value
		: invalid(what);
}

function optionalSigned(value: unknown, what: string): number | null {
	return value === null || value === undefined ? null : signed(value, what);
}

function flag(value: unknown, what: string): boolean {
	return typeof value === "boolean" ? value : invalid(what);
}

function instant(value: unknown, what: string): string {
	return typeof value === "string" && !Number.isNaN(Date.parse(value))
		? value
		: invalid(what);
}

function optionalInstant(value: unknown, what: string): string | null {
	return value === null || value === undefined ? null : instant(value, what);
}

function oneOf<T extends string>(
	allowed: readonly T[],
	value: unknown,
	what: string,
): T {
	return allowed.find((candidate) => candidate === value) ?? invalid(what);
}

const CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

function optionalCode(value: unknown, what: string): string | null {
	if (value === null || value === undefined) return null;
	return typeof value === "string" && CODE_PATTERN.test(value)
		? value
		: invalid(what);
}

function code(value: unknown, what: string): string {
	return optionalCode(value, what) ?? invalid(what);
}

function knownList<T extends string>(
	allowed: readonly T[],
	value: unknown,
	what: string,
): readonly T[] {
	return optionalList(value, what).flatMap((entry) => {
		const found = allowed.find((candidate) => candidate === entry);
		return found === undefined ? [] : [found];
	});
}

function ids(value: unknown, what: string): readonly string[] {
	return optionalList(value, what).map((entry) => id(entry, what));
}

export function readOrderingState(value: unknown): OrderingState {
	const row = record(value, "ordering state");
	return {
		accepting: flag(row.accepting, "accepting"),
		reason: optionalCode(row.reason, "ordering reason"),
		tillMode: typeof row.till_mode === "string" ? row.till_mode : "ipos",
		tillBill: readTillBill(row.till_bill),
		orderTypes: knownList(ORDER_TYPES, row.order_types, "order types"),
		paymentMethods: knownList(
			PAYMENT_METHODS,
			row.payment_methods,
			"payment methods",
		),
		opensAt: optionalInstant(row.opens_at, "opens_at"),
		closesAt: optionalInstant(row.closes_at, "closes_at"),
		lastOrderAt: optionalInstant(row.last_order_at, "last_order_at"),
		pausedUntil: optionalInstant(row.paused_until, "paused_until"),
		closureReason: optionalText(row.closure_reason, "closure_reason"),
		closureEndsOn: optionalText(row.closure_ends_on, "closure_ends_on"),
	};
}

function readSize(value: unknown): MenuSize {
	const row = record(value, "size");
	return {
		id: id(row.id, "size id"),
		label: optionalText(row.label, "size label"),
		labelEn: optionalText(row.label_en, "size English label"),
		price: amount(row.price, "size price"),
		isDefault: row.is_default === true,
	};
}

function readItem(value: unknown, categoryId: string): MenuItem {
	const row = record(value, "item");
	const sizes = list(row.sizes, "item sizes").map(readSize);
	if (sizes.length === 0) invalid("item sizes");
	return {
		id: id(row.id, "item id"),
		categoryId,
		name: text(row.name, "item name"),
		nameEn: optionalText(row.name_en, "item English name"),
		description: optionalText(row.description, "item description"),
		descriptionEn: optionalText(row.description_en, "item English description"),
		photoPath: optionalText(row.photo_path, "item photo"),
		labels: optionalList(row.labels, "item labels").filter(
			(label): label is string => typeof label === "string",
		),
		orderTypes: knownList(ORDER_TYPES, row.order_types, "item order types"),
		countsForStamps: row.counts_for_stamps === true,
		sizes,
		optionGroupIds: ids(row.option_group_ids, "item option groups"),
	};
}

function readCategory(value: unknown): MenuCategory {
	const row = record(value, "category");
	const categoryId = id(row.id, "category id");
	return {
		id: categoryId,
		name: text(row.name, "category name"),
		nameEn: optionalText(row.name_en, "category English name"),
		subtitleVi: optionalText(row.subtitle_vi, "category subtitle"),
		subtitleEn: optionalText(row.subtitle_en, "category English subtitle"),
		taglineVi: optionalText(row.tagline_vi, "category tagline"),
		taglineEn: optionalText(row.tagline_en, "category English tagline"),
		items: list(row.items, "category items").map((item) =>
			readItem(item, categoryId),
		),
	};
}

function readOption(value: unknown): MenuOption {
	const row = record(value, "option");
	return {
		id: id(row.id, "option id"),
		name: text(row.name, "option name"),
		nameEn: optionalText(row.name_en, "option English name"),
		priceDelta: amount(row.price_delta, "option price"),
		isDefault: row.is_default === true,
	};
}

function readOptionGroup(value: unknown): OptionGroup {
	const row = record(value, "option group");
	const minSelect = amount(row.min_select, "option group minimum");
	const maxSelect = amount(row.max_select, "option group maximum");
	if (maxSelect < 1 || maxSelect < minSelect) invalid("option group limits");
	return {
		id: id(row.id, "option group id"),
		name: text(row.name, "option group name"),
		nameEn: optionalText(row.name_en, "option group English name"),
		minSelect,
		maxSelect,
		options: list(row.options, "options").map(readOption),
	};
}

function menuVersionOf(value: unknown): number {
	return amount(value, "menu version");
}

const E164_PATTERN = /^\+[1-9]\d{7,14}$/;

function readDeliveryZone(value: unknown): DeliveryZone {
	const row = record(value, "delivery zone");
	const etaMinutes = amount(row.eta_minutes, "delivery minutes");
	if (etaMinutes < 1) invalid("delivery minutes");
	return {
		id: id(row.id, "delivery zone id"),
		name: text(row.name, "delivery zone name"),
		areaNames: list(row.area_names, "delivery areas").map((area) =>
			text(area, "delivery area"),
		),
		fee: amount(row.fee, "delivery fee"),
		freeFrom: optionalAmount(row.free_from, "delivery free from"),
		minOrder: amount(row.min_order ?? 0, "delivery minimum"),
		etaMinutes,
	};
}

/**
 * customer_menu's delivery. An answer without it (a server before delivery) offers none. Offered needs a zone: an
 * answer that offers delivery without one reads as not offered, and zones of a store that does not offer it are not
 * shown. Two zones with one id are refused.
 */
function readMenuDelivery(
	value: unknown,
	fallback: OrderingState,
): MenuDelivery {
	if (value === null || value === undefined)
		return {
			offered: false,
			ordering: {
				...fallback,
				accepting: false,
				reason: fallback.reason ?? "ordering_off",
			},
			zones: [],
		};
	const row = record(value, "delivery");
	const zones = optionalList(row.zones, "delivery zones").map(readDeliveryZone);
	if (new Set(zones.map((zone) => zone.id)).size !== zones.length)
		invalid("delivery zones");
	const offered = flag(row.offered, "delivery offered") && zones.length > 0;
	return {
		offered,
		ordering: readOrderingState(row.ordering),
		zones: offered ? zones : [],
	};
}

/** The store's phone in customer_menu when it is a phone in E.164; absent otherwise (unset, or a server before 2A). */
function menuStorePhone(value: unknown): { readonly phone?: string } {
	return typeof value === "string" && /^\+[1-9]\d{7,14}$/.test(value)
		? { phone: value }
		: {};
}

export function readMenu(value: unknown): Menu {
	const row = record(value, "menu");
	const store = record(row.store, "store");
	const ordering = readOrderingState(row.ordering);
	return {
		store: {
			code: text(store.code, "store code"),
			name: text(store.name, "store name"),
			address: optionalText(store.address, "store address"),
			openingHours: readOpeningHours(store.opening_hours),
			...menuStorePhone(store.phone),
		},
		orderType:
			row.order_type === null || row.order_type === undefined
				? null
				: oneOf(ORDER_TYPES, row.order_type, "order type"),
		ordering,
		delivery: readMenuDelivery(row.delivery, ordering),
		menuVersion: menuVersionOf(row.menu_version),
		categories: list(row.categories, "categories").map(readCategory),
		optionGroups: optionalList(row.option_groups, "option groups").map(
			readOptionGroup,
		),
		unavailableItems: ids(row.unavailable_items, "unavailable items"),
	};
}

export function readMenuVersion(value: unknown): MenuVersion {
	const row = record(value, "menu version");
	return {
		menuVersion: menuVersionOf(row.menu_version),
		ordering: readOrderingState(row.ordering),
		unavailableItems: ids(row.unavailable_items, "unavailable items"),
	};
}

function refusedWith(row: Row): {
	readonly state: "refused";
	readonly refusal: string;
	readonly retryAt: string | null;
} {
	return {
		state: "refused",
		refusal: code(row.refusal, "refusal"),
		retryAt: optionalInstant(row.retry_at, "retry_at"),
	};
}

export function readTableAnswer(value: unknown): TableAnswer {
	const row = record(value, "table answer");
	if (row.state === "refused") return refusedWith(row);
	if (row.state !== "ok") invalid("table state");
	const table = record(row.table, "table");
	return {
		state: "ok",
		label: text(table.label, "table label"),
		area: optionalText(table.area, "table area"),
	};
}

export function readCallAnswer(value: unknown): CallAnswer {
	const row = record(value, "call answer");
	if (row.state === "refused") return refusedWith(row);
	if (row.state !== "calling") invalid("call state");
	return {
		state: "calling",
		calledAt: instant(row.called_at, "called_at"),
		reasons: readCallReasons(row.reasons),
		replayed: row.replayed === true,
	};
}

function readChosenOption(value: unknown): ChosenOption {
	const row = record(value, "chosen option");
	return {
		groupId: id(row.group_id, "chosen option group"),
		group: text(row.group, "chosen option group name"),
		groupEn: optionalText(row.group_en, "chosen option group English name"),
		optionId: id(row.option_id, "chosen option id"),
		name: text(row.name, "chosen option name"),
		nameEn: optionalText(row.name_en, "chosen option English name"),
		price: amount(row.price, "chosen option price"),
	};
}

export function readPricedLine(value: unknown): PricedLine {
	const row = record(value, "line");
	return {
		lineNo: amount(row.line_no, "line number"),
		itemId: optionalId(row.item_id, "line item"),
		sizeId: optionalId(row.size_id, "line size"),
		itemName: text(row.item_name, "line item name"),
		itemNameEn: optionalText(row.item_name_en, "line item English name"),
		sizeLabel: optionalText(row.size_label, "line size label"),
		sizeLabelEn: optionalText(row.size_label_en, "line size English label"),
		quantity: amount(row.quantity, "line quantity"),
		unitPrice: amount(row.unit_price, "line unit price"),
		options: optionalList(row.options, "line options").map(readChosenOption),
		optionsAmount: amount(row.options_amount ?? 0, "line options amount"),
		lineTotal: amount(row.line_total, "line total"),
		countsForStamps: row.counts_for_stamps === true,
		// the note comes back as the customer typed it: the screens write it as text, never as markup
		note: typeof row.note === "string" && row.note !== "" ? row.note : null,
	};
}

function badLinesOf(value: unknown): readonly number[] {
	return optionalList(value, "bad lines").filter(
		(entry): entry is number =>
			typeof entry === "number" && Number.isInteger(entry) && entry >= 1,
	);
}

function readCartDelivery(value: unknown): CartDelivery | null {
	if (value === null || value === undefined) return null;
	const row = record(value, "cart delivery");
	return {
		state: oneOf(DELIVERY_CHECK_STATES, row.state, "cart delivery state"),
		zone:
			row.zone === null || row.zone === undefined
				? null
				: readDeliveryZone(row.zone),
		fee: amount(row.fee ?? 0, "cart delivery fee"),
		minOrder: optionalAmount(row.min_order, "cart delivery minimum"),
		offered: flag(row.offered, "cart delivery offered"),
	};
}

export function readCartCheck(value: unknown): CartCheck {
	const row = record(value, "cart check");
	return {
		state: oneOf(["ok", "refused"] as const, row.state, "cart check state"),
		refusal: optionalCode(row.refusal, "cart check refusal"),
		unavailableItems: ids(row.unavailable_items, "unavailable items"),
		removedItems: ids(row.removed_items, "removed items"),
		removedOptions: ids(row.removed_options, "removed options"),
		badLines: badLinesOf(row.bad_lines),
		lines: optionalList(row.lines, "lines").map(readPricedLine),
		subtotal: optionalAmount(row.subtotal, "subtotal"),
		discountAmount: amount(row.discount_amount ?? 0, "discount"),
		total: optionalAmount(row.total, "total"),
		reward: optionalCode(row.reward, "reward"),
		voucher: optionalCode(row.voucher, "voucher"),
		voucherDetail: readVoucherDetail(row.voucher_detail),
		offer: readAppliedOffer(row.offer),
		deliveryFee: amount(row.delivery_fee ?? 0, "delivery fee"),
		delivery: readCartDelivery(row.delivery),
		menuVersion: menuVersionOf(row.menu_version),
		ordering: readOrderingState(row.ordering),
	};
}

function readTimelineEvent(value: unknown): TimelineEvent {
	const row = record(value, "timeline event");
	return {
		kind: oneOf(["status", "payment"] as const, row.kind, "event kind"),
		action: code(row.action, "event action"),
		from: optionalCode(row.from, "event from"),
		to: optionalCode(row.to, "event to"),
		at: instant(row.at, "event time"),
		reasonCode: optionalCode(row.reason_code, "event reason"),
		amount: optionalSigned(row.amount, "event amount"),
	};
}

function readMoney(value: unknown): OrderMoney | null {
	if (value === null || value === undefined) return null;
	const row = record(value, "money");
	return {
		paid: amount(row.paid ?? 0, "paid"),
		refunded: amount(row.refunded ?? 0, "refunded"),
		refundOpen: amount(row.refund_open ?? 0, "refund open"),
		payments: optionalList(row.payments, "payments").map((entry) => {
			const payment = record(entry, "payment");
			return {
				id: optionalId(payment.id, "payment id"),
				method: text(payment.method, "payment method"),
				amount: amount(payment.amount, "payment amount"),
				status: text(payment.status, "payment status"),
				settledAt: optionalInstant(payment.settled_at, "payment settled"),
			};
		}),
		refunds: optionalList(row.refunds, "refunds").map((entry) => {
			const refund = record(entry, "refund");
			return {
				method: text(refund.method, "refund method"),
				amount: amount(refund.amount, "refund amount"),
				status: text(refund.status, "refund status"),
				requestedAt: optionalInstant(refund.requested_at, "refund requested"),
				settledAt: optionalInstant(refund.settled_at, "refund settled"),
			};
		}),
	};
}

function readOrderDelivery(value: unknown): OrderDelivery | null {
	if (value === null || value === undefined) return null;
	const row = record(value, "order delivery");
	return {
		zoneId: optionalId(row.zone_id, "delivery zone id"),
		zoneName: text(row.zone_name, "delivery zone name"),
		fee: amount(row.fee ?? 0, "delivery fee"),
		etaMinutes: optionalAmount(row.eta_minutes, "delivery minutes"),
		etaAt: optionalInstant(row.eta_at, "delivery estimate"),
		outForDeliveryAt: optionalInstant(
			row.out_for_delivery_at,
			"out_for_delivery_at",
		),
		failedAt: optionalInstant(row.failed_at, "delivery failed_at"),
		failedReason: optionalCode(row.failed_reason, "delivery failed reason"),
	};
}

function readDeliveryContact(value: unknown): DeliveryContact | null {
	if (value === null || value === undefined) return null;
	const row = record(value, "delivery contact");
	if (row.state === "blanked") return { state: "blanked" };
	if (row.state === "masked") return { state: "masked" };
	if (row.state !== "visible") invalid("delivery contact state");
	const phone = row.receiver_phone;
	return {
		state: "visible",
		// the customer's own words, as typed: the screens write them as text, never as markup
		address: text(row.address, "delivery address"),
		note:
			typeof row.note === "string" && row.note.trim() !== "" ? row.note : null,
		receiverName: text(row.receiver_name, "receiver name"),
		receiverPhone:
			typeof phone === "string" && E164_PATTERN.test(phone)
				? phone
				: invalid("receiver phone"),
		visibleUntil: optionalInstant(row.visible_until, "visible_until"),
	};
}

export function readOrder(value: unknown): Order {
	const row = record(value, "order");
	const table =
		row.table === null || row.table === undefined ? null : row.table;
	return {
		id: id(row.id, "order id"),
		orderNo: optionalAmount(row.order_no, "order number"),
		displayNo: optionalText(row.display_no, "order display number"),
		businessDate: text(row.business_date, "business date"),
		source: text(row.source, "order source"),
		type: oneOf(ORDER_TYPES, row.type, "order type"),
		tableLabel:
			table === null
				? null
				: optionalText(record(table, "order table").label, "table label"),
		pickupAt: optionalInstant(row.pickup_at, "pickup time"),
		startAt: optionalInstant(row.start_at, "start_at"),
		scheduled: row.scheduled === true,
		status: oneOf(ORDER_STATUSES, row.status, "order status"),
		paymentStatus: oneOf(
			PAYMENT_STATUSES,
			row.payment_status,
			"payment status",
		),
		paymentMethod: oneOf(PAYMENT_METHODS, row.payment_method, "payment method"),
		version: amount(row.version, "order version"),
		subtotal: amount(row.subtotal, "subtotal"),
		deliveryFee: amount(row.delivery_fee ?? 0, "delivery fee"),
		discountAmount: amount(row.discount_amount ?? 0, "discount"),
		offer: readAppliedOffer(row.offer),
		total: amount(row.total, "total"),
		note: typeof row.note === "string" && row.note !== "" ? row.note : null,
		placedAt: instant(row.placed_at, "placed_at"),
		paymentDueAt: optionalInstant(row.payment_due_at, "payment_due_at"),
		acceptedAt: optionalInstant(row.accepted_at, "accepted_at"),
		preparingAt: optionalInstant(row.preparing_at, "preparing_at"),
		doneAt: optionalInstant(row.done_at, "done_at"),
		completedAt: optionalInstant(row.completed_at, "completed_at"),
		paidAt: optionalInstant(row.paid_at, "paid_at"),
		cancelledAt: optionalInstant(row.cancelled_at, "cancelled_at"),
		cancelReason: optionalCode(row.cancel_reason, "cancel reason"),
		lines: optionalList(row.lines, "order lines").map(readPricedLine),
		timeline: optionalList(row.timeline, "timeline").map(readTimelineEvent),
		money: readMoney(row.money),
		readyEstimateAt: optionalInstant(
			row.ready_estimate_at,
			"ready_estimate_at",
		),
		delivery: readOrderDelivery(row.delivery),
		deliveryContact: readDeliveryContact(row.delivery_contact),
		tillBillRequired: row.till_bill_required === true,
		stamps: readOrderStamps(row.stamps),
	};
}

export function readOrderAnswer(value: unknown): OrderAnswer {
	const row = record(value, "order answer");
	if (row.state === "ok") return { state: "ok", order: readOrder(row.order) };
	if (row.state === "refused")
		return { state: "refused", refusal: code(row.refusal, "refusal") };
	return invalid("order answer state");
}

export function readPlaceAnswer(value: unknown): PlaceAnswer {
	const row = record(value, "placement");
	const state = oneOf(
		["placed", "awaiting_payment", "cancelled", "refused"] as const,
		row.state,
		"placement state",
	);
	const refused = state === "refused";
	// option_invalid answers the refused line numbers in `lines`; price_changed answers the priced lines there
	const badLines =
		row.refusal === "option_invalid" ? badLinesOf(row.lines) : [];
	return {
		state,
		refusal: refused ? code(row.refusal, "refusal") : null,
		replayed: row.replayed === true,
		order: refused ? null : readOrder(row.order),
		ordering:
			row.ordering === undefined || row.ordering === null
				? null
				: readOrderingState(row.ordering),
		retryAt: optionalInstant(row.retry_at, "retry_at"),
		unavailableItems: ids(row.unavailable_items, "unavailable items"),
		removedItems: ids(row.removed_items, "removed items"),
		badLines,
		removedOptions: ids(row.removed_options, "removed options"),
		total: optionalAmount(row.total, "total"),
		discountAmount: optionalAmount(row.discount_amount, "discount"),
		maxOrderAmount: optionalAmount(row.max_order_amount, "max order amount"),
		menuVersion: optionalAmount(row.menu_version, "menu version"),
		pickupAt: optionalInstant(row.pickup_at, "pickup time"),
		voucherDetail: readVoucherDetail(refused ? row : null),
		minOrder: refused ? optionalAmount(row.min_order, "minimum order") : null,
		subtotal: refused ? optionalAmount(row.subtotal, "subtotal") : null,
		deliveryFee: refused
			? optionalAmount(row.delivery_fee, "delivery fee")
			: null,
	};
}

function readTakeawaySlot(value: unknown): TakeawaySlot {
	const row = record(value, "takeaway slot");
	const available = flag(row.available, "slot availability");
	const reason =
		row.reason === null || row.reason === undefined
			? null
			: oneOf(SLOT_REASONS, row.reason, "slot reason");
	if (available === (reason !== null)) invalid("slot reason");
	return { start: instant(row.start, "slot start"), available, reason };
}

/** customer_takeaway_slots: refuses an answer whose slots are not in order, or a slot with an unknown reason. */
export function readTakeawaySlots(value: unknown): TakeawaySlots {
	const row = record(value, "takeaway slots");
	const state = oneOf(["ok", "refused"] as const, row.state, "slots state");
	const slots = optionalList(row.slots, "slots").map(readTakeawaySlot);
	for (let index = 1; index < slots.length; index += 1) {
		const before = slots[index - 1];
		const slot = slots[index];
		if (
			before === undefined ||
			slot === undefined ||
			Date.parse(slot.start) <= Date.parse(before.start)
		)
			invalid("slot order");
	}
	return {
		state,
		refusal: state === "refused" ? code(row.refusal, "slots refusal") : null,
		now: instant(row.now, "server time"),
		date:
			row.date === null || row.date === undefined
				? null
				: typeof row.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.date)
					? row.date
					: invalid("slots date"),
		preOrder: row.pre_order === true,
		asapAt: optionalInstant(row.asap_at, "asap time"),
		opensAt: optionalInstant(row.opens_at, "opening"),
		closesAt: optionalInstant(row.closes_at, "closing"),
		lastPickupAt: optionalInstant(row.last_pickup_at, "last pick-up"),
		prepMinutes: amount(row.prep_minutes ?? 0, "preparation minutes"),
		slotMinutes: amount(row.slot_minutes ?? 15, "slot minutes"),
		slots: state === "ok" ? slots : [],
		ordering: readOrderingState(row.ordering),
	};
}

export function readPickupChangeAnswer(value: unknown): PickupChangeAnswer {
	const row = record(value, "pick-up change");
	if (row.state === "changed")
		return {
			state: "changed",
			replayed: row.replayed === true,
			order: readOrder(row.order),
		};
	if (row.state === "refused")
		return {
			state: "refused",
			refusal: code(row.refusal, "refusal"),
			retryAt: optionalInstant(row.retry_at, "retry_at"),
			order:
				row.order === null || row.order === undefined
					? null
					: readOrder(row.order),
		};
	return invalid("pick-up change state");
}

export function readCancelAnswer(value: unknown): CancelAnswer {
	const row = record(value, "cancellation");
	if (row.state === "cancelled")
		return {
			state: "cancelled",
			replayed: row.replayed === true,
			order: readOrder(row.order),
		};
	if (row.state === "refused")
		return {
			state: "refused",
			refusal: code(row.refusal, "refusal"),
			order:
				row.order === null || row.order === undefined
					? null
					: readOrder(row.order),
		};
	return invalid("cancellation state");
}

function readOrderSummary(value: unknown): OrderSummary {
	const row = record(value, "order summary");
	return {
		id: id(row.id, "order id"),
		displayNo: optionalText(row.display_no, "order number"),
		storeName: text(row.store_name, "store name"),
		type: oneOf(ORDER_TYPES, row.type, "order type"),
		tableLabel: optionalText(row.table_label, "table label"),
		status: oneOf(ORDER_STATUSES, row.status, "order status"),
		paymentStatus: oneOf(
			PAYMENT_STATUSES,
			row.payment_status,
			"payment status",
		),
		total: amount(row.total, "total"),
		placedAt: instant(row.placed_at, "placed_at"),
		items: amount(row.items, "item count"),
		readyEstimateAt: optionalInstant(
			row.ready_estimate_at,
			"ready_estimate_at",
		),
		pickupAt: optionalInstant(row.pickup_at, "pickup time"),
		deliveryZone: optionalText(row.delivery_zone, "delivery zone"),
		deliveryFee: amount(row.delivery_fee ?? 0, "delivery fee"),
	};
}

export function readOrderList(value: unknown): OrderList {
	const row = record(value, "order list");
	return {
		orders: list(row.orders, "orders").map(readOrderSummary),
		nextBefore: optionalInstant(row.next_before, "next page"),
	};
}

export function readStampCard(value: unknown): NativeStampCard {
	const row = record(value, "stamp card");
	const stampsPerReward = amount(row.stamps_per_reward, "stamps per reward");
	if (stampsPerReward < 1) invalid("stamps per reward");
	return {
		enabled: flag(row.enabled, "stamp card enabled"),
		stamps: amount(row.stamps, "stamps"),
		stampsPerReward,
		rewardName: text(row.reward_name, "reward name"),
		totalEarned: amount(row.total_earned ?? 0, "stamps earned"),
		rewards: optionalList(row.rewards, "rewards").map((entry) => {
			const reward = record(entry, "reward");
			return {
				id: id(reward.id, "reward id"),
				issuedAt: instant(reward.issued_at, "reward issued"),
			};
		}),
		history: optionalList(row.history, "stamp history").map((entry) => {
			const item = record(entry, "stamp entry");
			return {
				kind: code(item.kind, "stamp entry kind"),
				delta: signed(item.delta, "stamp delta"),
				balanceAfter: signed(item.balance_after, "stamp balance"),
				at: instant(item.at, "stamp entry time"),
				orderNo: optionalText(item.order_no, "stamp entry order"),
			};
		}),
		attached: optionalList(row.attached, "attached orders").map((entry) => {
			const item = record(entry, "attached order");
			return {
				orderNo: optionalText(item.order_no, "attached order number"),
				storeName: text(item.store_name, "attached order store"),
				status: oneOf(ORDER_STATUSES, item.status, "attached order status"),
				attachedAt: instant(item.attached_at, "attached time"),
				stamps: amount(item.stamps, "attached order stamps"),
			};
		}),
	};
}

export function menuArgs(
	store: string,
	type: OrderType | null,
): Readonly<Record<string, unknown>> {
	return { p_store_code: store, p_order_type: type };
}

export function storeArgs(store: string): Readonly<Record<string, unknown>> {
	return { p_store_code: store };
}

export function tableArgs(
	store: string,
	token: string,
): Readonly<Record<string, unknown>> {
	return { p_store_code: store, p_table_token: token };
}

export function orderArgs(orderId: string): Readonly<Record<string, unknown>> {
	if (!ORDER_ID_PATTERN.test(orderId)) {
		throw new Error("an order id is a UUID");
	}
	return { p_order: orderId };
}

/** customer_change_pickup's arguments: the order and the new pick-up slot (an ISO instant). */
export function pickupArgs(
	orderId: string,
	pickupAt: string,
): Readonly<Record<string, unknown>> {
	if (!Number.isFinite(Date.parse(pickupAt))) {
		throw new Error("a pick-up time is an ISO instant");
	}
	return { ...orderArgs(orderId), p_pickup_at: pickupAt };
}

export function ordersArgs(
	before: string | null,
): Readonly<Record<string, unknown>> {
	return before === null ? {} : { p_before: before };
}

export function requestArgs(
	request: PlaceRequest | CheckRequest,
): Readonly<Record<string, unknown>> {
	return { p_request: request };
}

export function isOrderId(value: string): boolean {
	return ORDER_ID_PATTERN.test(value);
}

export function isOpenStatus(status: OrderStatus): boolean {
	return OPEN_ORDER_STATUSES.includes(status);
}
