import {
	DELIVERY_ADDRESS_MAX,
	DELIVERY_NOTE_MAX,
	RECEIVER_NAME_MAX,
} from "@fnb/zalo-mini/ordering";
import type { PlatformStorage } from "../../platform/platform";

// The customer's last delivery details (zone, address, receiver, phone, note), kept on this device through the
// Platform's storage port (Zalo's Native Storage in the Mini App, the browser's storage on the web) only when the customer ticks "Lưu thông tin giao cho lần sau" (unticked by default), so the next delivery
// starts filled in. Unticking forgets them. They are tied to the login that saved them: deleting the account, asking
// for its deletion, or a new login on this phone (the old one found deleted) forgets them. Every read and write is
// guarded: a storage that throws, is full or holds something malformed simply means an empty form. Nothing else keeps
// them on the device; the server keeps the order's own copy apart (ADR-078).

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

function stored(storage: PlatformStorage): Record<string, unknown> | null {
	try {
		const raw = storage.getItem(DELIVERY_MEMORY_KEY);
		if (typeof raw !== "string" || raw === "") return null;
		const row = JSON.parse(raw) as unknown;
		return typeof row === "object" && row !== null && !Array.isArray(row)
			? (row as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

/**
 * The login a session's access token names (its `sub`), or null for a token that is not a JWT (the demo's stand-in):
 * the details kept on the phone belong to that login.
 */
export function sessionLogin(accessToken: string): string | null {
	try {
		const parts = accessToken.split(".");
		if (parts.length !== 3) return null;
		const payload = (parts[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
		const claims = JSON.parse(atob(payload)) as { sub?: unknown };
		return typeof claims.sub === "string" && claims.sub !== ""
			? claims.sub
			: null;
	} catch {
		return null;
	}
}

/**
 * Whether the details on the phone and on screen belong to another login than the session's: the session's login
 * changed while the app ran (the old one found deleted), or the phone kept another login's details.
 */
export function detailsOfAnotherLogin(
	previous: string | null,
	login: string,
	owner: string | null,
): boolean {
	return (
		(previous !== null && previous !== login) ||
		(owner !== null && owner !== login)
	);
}

/** The delivery details kept on one device, read and written only through the Platform's storage port. */
export interface DeliveryMemory {
	/** whether the customer chose to keep their details on this device (a valid memory is there) */
	remembered(): boolean;
	/** the login the kept details belong to, or null when none is named */
	rememberedLogin(): string | null;
	/** the details kept on this device, or the empty form */
	rememberedDelivery(): DeliveryDetails;
	/** keeps the details of a delivery just placed for the next one, for the login that placed it (when known) */
	remember(details: DeliveryDetails, login?: string | null): void;
	/** forgets the details (unticked, the account deleted or asked to be deleted, another login) */
	forget(): void;
}

export function deliveryMemory(storage: PlatformStorage): DeliveryMemory {
	return {
		remembered: () => stored(storage) !== null,
		rememberedLogin() {
			const login = stored(storage)?.login;
			return typeof login === "string" && login !== "" ? login : null;
		},
		rememberedDelivery() {
			const row = stored(storage);
			if (row === null) return EMPTY_DELIVERY;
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
		},
		remember(details, login = null) {
			try {
				storage.setItem(
					DELIVERY_MEMORY_KEY,
					JSON.stringify(login === null ? details : { ...details, login }),
				);
			} catch {
				// a device that cannot keep them asks again next time
			}
		},
		forget() {
			try {
				storage.removeItem(DELIVERY_MEMORY_KEY);
			} catch {
				// nothing kept, nothing to forget
			}
		},
	};
}
