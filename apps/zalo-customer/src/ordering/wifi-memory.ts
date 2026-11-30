import type { CustomerStore } from "@fnb/zalo-mini/loyalty";
import { nativeStorage } from "zmp-sdk";

// The store's Wi-Fi kept on this phone in Zalo's Native Storage, so the offline state (C16) can show it when there is no
// network to read it from: only what the store publishes to its customers in customer_home (the network's name and its
// password, or none for an open network) and the store's code, nothing about the customer. It is written each time the
// home is read while online and forgotten as soon as the store stops publishing it. Every read and write is guarded,
// as delivery-memory.ts guards its own: a storage that throws, is full or holds something malformed means no card.

export const WIFI_MEMORY_KEY = "fnb.store-wifi";
/** The bounds the database keeps (app.store_info_text_valid(…, 64), app.store_wifi_password_valid). */
export const WIFI_NAME_MAX = 64;
export const WIFI_PASSWORD_MAX = 64;
export const STORE_CODE_MAX = 64;

export interface CachedWifi {
	/** the code of the store whose Wi-Fi this is */
	readonly store: string;
	readonly name: string;
	/** null: an open network */
	readonly password: string | null;
}

const CONTROL = /\p{Cc}/u;

function length(text: string): number {
	return [...text].length;
}

/** A network's name as the database keeps it: 1 to 64 characters on one line, no spaces around it. */
function validName(value: unknown): value is string {
	return (
		typeof value === "string" &&
		length(value) >= 1 &&
		length(value) <= WIFI_NAME_MAX &&
		!CONTROL.test(value) &&
		value.trim() === value
	);
}

/** A password as the database keeps it: 1 to 64 characters without control characters (spaces kept as typed). */
function validPassword(value: unknown): value is string {
	return (
		typeof value === "string" &&
		length(value) >= 1 &&
		length(value) <= WIFI_PASSWORD_MAX &&
		!CONTROL.test(value)
	);
}

function validStore(value: unknown): value is string {
	return (
		typeof value === "string" &&
		length(value) >= 1 &&
		length(value) <= STORE_CODE_MAX &&
		!CONTROL.test(value) &&
		value.trim() === value
	);
}

/** The entry the phone keeps, or null when it keeps none or something that is not one. */
export function cachedWifi(): CachedWifi | null {
	try {
		const raw = nativeStorage.getItem(WIFI_MEMORY_KEY);
		if (typeof raw !== "string" || raw === "") return null;
		const row = JSON.parse(raw) as unknown;
		if (typeof row !== "object" || row === null || Array.isArray(row))
			return null;
		const { store, name, password } = row as Record<string, unknown>;
		if (!validStore(store) || !validName(name)) return null;
		if (password !== null && !validPassword(password)) return null;
		return { store, name, password };
	} catch {
		return null;
	}
}

/**
 * The Wi-Fi to show offline: the kept one when it is the store the app orders from, or when the app does not know its
 * store yet (opened offline without a link); never another store's.
 */
export function wifiFor(storeCode: string | null): CachedWifi | null {
	const kept = cachedWifi();
	if (kept === null) return null;
	if (storeCode === null || storeCode === "") return kept;
	return kept.store.toLowerCase() === storeCode.toLowerCase() ? kept : null;
}

/** Forgets the kept Wi-Fi. */
export function forgetStoreWifi(): void {
	try {
		nativeStorage.removeItem(WIFI_MEMORY_KEY);
	} catch {
		// nothing kept, nothing to forget
	}
}

/**
 * Keeps the Wi-Fi a store publishes, read from customer_home while online: written only when it changed, forgotten
 * when the store publishes none (or something the database would not keep). A missing store changes nothing.
 */
export function rememberStoreWifi(
	store: Pick<CustomerStore, "code" | "wifi"> | null,
): void {
	if (store === null) return;
	const wifi = store.wifi;
	if (
		wifi === null ||
		!validStore(store.code) ||
		!validName(wifi.name) ||
		(wifi.password !== null && !validPassword(wifi.password))
	) {
		if (cachedWifi() !== null) forgetStoreWifi();
		return;
	}
	const next: CachedWifi = {
		store: store.code,
		name: wifi.name,
		password: wifi.password,
	};
	const kept = cachedWifi();
	if (
		kept !== null &&
		kept.store === next.store &&
		kept.name === next.name &&
		kept.password === next.password
	)
		return;
	try {
		nativeStorage.setItem(WIFI_MEMORY_KEY, JSON.stringify(next));
	} catch {
		// a phone that cannot keep it shows no card offline
	}
}
