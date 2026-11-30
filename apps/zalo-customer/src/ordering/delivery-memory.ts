import {
	DELIVERY_ADDRESS_MAX,
	DELIVERY_NOTE_MAX,
	RECEIVER_NAME_MAX,
} from "@fnb/zalo-mini/ordering";
import { nativeStorage } from "zmp-sdk";

// The customer's last delivery details (zone, address, receiver, phone, note), kept only on this phone in Zalo's
// Native Storage so the next delivery starts filled in. Nothing else keeps them on the device; the server keeps the
// order's own copy apart (ADR-078). Every read and write is guarded: a storage that throws, is full or holds something
// malformed simply means an empty form. Deleting the account in the app forgets them (data-policy-screen).

export const DELIVERY_MEMORY_KEY = "fnb.delivery-details";

export interface DeliveryDetails {
	readonly zone: string | null;
	readonly address: string;
	readonly receiverName: string;
	readonly receiverPhone: string;
	readonly note: string;
}

export const EMPTY_DELIVERY: DeliveryDetails = {
	zone: null,
	address: "",
	receiverName: "",
	receiverPhone: "",
	note: "",
};

function field(value: unknown, max: number): string {
	return typeof value === "string" && [...value].length <= max ? value : "";
}

/** The details kept on this phone, or the empty form. */
export function rememberedDelivery(): DeliveryDetails {
	try {
		const raw = nativeStorage.getItem(DELIVERY_MEMORY_KEY);
		if (typeof raw !== "string" || raw === "") return EMPTY_DELIVERY;
		const row = JSON.parse(raw) as Record<string, unknown> | null;
		if (typeof row !== "object" || row === null) return EMPTY_DELIVERY;
		return {
			zone:
				typeof row.zone === "string" && /^[0-9a-f-]{36}$/i.test(row.zone)
					? row.zone
					: null,
			address: field(row.address, DELIVERY_ADDRESS_MAX),
			receiverName: field(row.receiverName, RECEIVER_NAME_MAX),
			receiverPhone: field(row.receiverPhone, 20),
			note: field(row.note, DELIVERY_NOTE_MAX),
		};
	} catch {
		return EMPTY_DELIVERY;
	}
}

/** Keeps the details of a delivery just placed for the next one. */
export function rememberDelivery(details: DeliveryDetails): void {
	try {
		nativeStorage.setItem(DELIVERY_MEMORY_KEY, JSON.stringify(details));
	} catch {
		// a phone that cannot keep them asks again next time
	}
}

/** Forgets the details (the customer deleted their account). */
export function forgetDelivery(): void {
	try {
		nativeStorage.removeItem(DELIVERY_MEMORY_KEY);
	} catch {
		// nothing kept, nothing to forget
	}
}
