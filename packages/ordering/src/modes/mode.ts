import type { Language } from "@fnb/zalo-mini";
import type { OrderType } from "@fnb/zalo-mini/ordering";
import type { StepKey } from "../order-view";

// The mode modules (design proposal "multi-system and web ordering" 2.2a): the shared code is mode-agnostic (menu, item,
// basket, check, confirm, status); each mode contributes its entry, its fields at confirm, its payment wording and its
// status steps. The Mini App registers every mode; the web ordering app only its brand's.

export type ModeId = OrderType;

/** The per-brand copy keys of a mode's payment wording (ADR-077's copy pack); the brand's words win over the defaults. */
export const PAYMENT_COPY_KEYS = {
	/** the line under the total at confirm */
	line: "ordering.payment.line",
	/** the order's payment while it is unpaid */
	statusUnpaid: "ordering.payment.status_unpaid",
	/** the note above the confirm button */
	confirmNote: "ordering.payment.confirm_note",
	/** the refusal while no staff device takes orders */
	noStaffOnline: "ordering.refusal.no_staff_online",
} as const;

export type PaymentCopyField = keyof typeof PAYMENT_COPY_KEYS;
export type PaymentCopyKey = (typeof PAYMENT_COPY_KEYS)[PaymentCopyField];

/** A mode's default payment words in each language, until the brand sets its own (the owner reviews them, O-15). */
export type PaymentCopy = Readonly<
	Record<Language, Readonly<Record<PaymentCopyField, string>>>
>;

/** Where a guest enters the mode. */
export type ModeEntry =
	/** the table's QR opened the app or was scanned: the table landing */
	| "table-scan"
	/** the store and the delivery zone are chosen first */
	| "store-and-zone"
	/** the store and the pick-up time are chosen */
	| "store-and-pickup";

/** A field the mode asks for at confirm. */
export type ConfirmField =
	| "zone"
	| "address"
	| "receiverName"
	| "receiverPhone"
	| "note"
	/** "Lưu thông tin giao cho lần sau": off by default, the details kept on the device only when ticked */
	| "saveDetails"
	| "pickup";

export interface OrderingMode {
	readonly id: ModeId;
	readonly entry: ModeEntry;
	readonly confirmFields: readonly ConfirmField[];
	/** the status steps of an order of this mode that goes as planned, in order (order-view's timelineSteps) */
	readonly steps: readonly StepKey[];
	/** the step an order of this mode can end on instead of its last one, if any */
	readonly failureStep: StepKey | null;
	readonly paymentCopy: PaymentCopy;
}

/**
 * A mode's payment words: the brand's copy pack first (a key it sets, not blank), else the mode's default in the
 * language. `brandCopy` holds the brand's texts by copy key for the language shown.
 */
export function paymentWords(
	mode: Pick<OrderingMode, "paymentCopy">,
	language: Language,
	brandCopy: Readonly<Record<string, string | undefined>> = {},
): Readonly<Record<PaymentCopyField, string>> {
	const defaults = mode.paymentCopy[language];
	const pick = (field: PaymentCopyField): string => {
		const own = brandCopy[PAYMENT_COPY_KEYS[field]]?.trim();
		return own === undefined || own === "" ? defaults[field] : own;
	};
	return {
		line: pick("line"),
		statusUnpaid: pick("statusUnpaid"),
		confirmNote: pick("confirmNote"),
		noStaffOnline: pick("noStaffOnline"),
	};
}

/**
 * Whether a mode is shown (2.2a): only when every layer agrees: the brand's build ships it, the origin serves it (the
 * web; the Mini App passes its own modes), the store takes the order type, ordering is live at the store, and for a
 * delivery an active zone with the counter method is there. Otherwise the app says the shop takes no such order now.
 */
export function modeShown(
	mode: ModeId,
	layers: {
		readonly brandModes: readonly ModeId[];
		readonly originModes: readonly ModeId[];
		readonly storeOrderTypes: readonly OrderType[];
		readonly orderingLive: boolean;
		/** delivery only: an active zone and the counter method */
		readonly deliveryReady: boolean;
	},
): boolean {
	return (
		layers.brandModes.includes(mode) &&
		layers.originModes.includes(mode) &&
		layers.storeOrderTypes.includes(mode) &&
		layers.orderingLive &&
		(mode !== "delivery" || layers.deliveryReady)
	);
}

/** The registered modes by id, in the order given; a mode registered twice is a mistake. */
export function registerModes(
	modes: readonly OrderingMode[],
): ReadonlyMap<ModeId, OrderingMode> {
	const registry = new Map<ModeId, OrderingMode>();
	for (const mode of modes) {
		if (registry.has(mode.id))
			throw new Error(`ordering mode registered twice: ${mode.id}`);
		registry.set(mode.id, mode);
	}
	return registry;
}
