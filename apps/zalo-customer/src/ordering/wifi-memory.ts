import type { CustomerStore } from "@fnb/zalo-mini/loyalty";
import { nativeStorage } from "zmp-sdk";

// The store's Wi-Fi kept on this phone in Zalo's Native Storage, so the offline state (C16) can show it when there is no
// network to read it from: only what the store publishes to its customers in customer_home (the network's name and its
// password, or none for an open network), the store's code and the store's name as the app shows it, nothing about the
// customer. It is written each time the home is read while online and forgotten as soon as the store stops publishing
// it. Every read and write is guarded, as delivery-memory.ts guards its own: a storage that throws, is full or holds
// something malformed means no card.

export const WIFI_MEMORY_KEY = "fnb.store-wifi";
/** The bounds the database keeps (app.store_info_text_valid(…, 64), app.store_wifi_password_valid). */
export const WIFI_NAME_MAX = 64;
export const WIFI_PASSWORD_MAX = 64;
export const STORE_CODE_MAX = 64;
/**
 * The longest store name the phone keeps for the card's title. The database sets no bound (the name comes from the
 * till); a longer one is not a name the card would show, so nothing is kept for it.
 */
export const STORE_NAME_MAX = 200;

export interface CachedWifi {
	/** the code of the store whose Wi-Fi this is */
	readonly store: string;
	/** that store's name as the app shows it, for the card's title when the app does not know its own store */
	readonly storeName: string;
	readonly name: string;
	/** null: an open network */
	readonly password: string | null;
}

/** What C16 shows: the kept Wi-Fi, and whether its card names the store it belongs to. */
export interface OfflineWifi extends CachedWifi {
	/**
	 * The card says whose Wi-Fi it is ("Wi-Fi quán {storeName}"): the app does not know which store it orders from (opened
	 * offline without a link), so the kept entry may be another store's, from an earlier visit through its table.
	 */
	readonly named: boolean;
}

const CONTROL = /\p{Cc}/u;

function length(text: string): number {
	return [...text].length;
}

/** Text on one line: 1 to `max` characters, no control character, no spaces around it. */
function oneLine(value: unknown, max: number): value is string {
	return (
		typeof value === "string" &&
		length(value) >= 1 &&
		length(value) <= max &&
		!CONTROL.test(value) &&
		value.trim() === value
	);
}

/** A network's name as the database keeps it: 1 to 64 characters on one line, no spaces around it. */
function validName(value: unknown): value is string {
	return oneLine(value, WIFI_NAME_MAX);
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
	return oneLine(value, STORE_CODE_MAX);
}

/** A store's name as the phone keeps it: 1 to 200 characters on one line, written without the spaces around it. */
function validStoreName(value: unknown): value is string {
	return oneLine(value, STORE_NAME_MAX);
}

/** The entry the phone keeps, or null when it keeps none or something that is not one. */
export function cachedWifi(): CachedWifi | null {
	try {
		const raw = nativeStorage.getItem(WIFI_MEMORY_KEY);
		if (typeof raw !== "string" || raw === "") return null;
		const row = JSON.parse(raw) as unknown;
		if (typeof row !== "object" || row === null || Array.isArray(row))
			return null;
		const { store, storeName, name, password } = row as Record<string, unknown>;
		if (!validStore(store) || !validStoreName(storeName) || !validName(name))
			return null;
		if (password !== null && !validPassword(password)) return null;
		return { store, storeName, name, password };
	} catch {
		return null;
	}
}

/**
 * The Wi-Fi to show offline: the kept one when it is the store the app orders from; when the app does not know its
 * store yet (opened offline without a link), the kept one named with its store, since it may be another store's; never
 * another store's otherwise.
 */
export function wifiFor(storeCode: string | null): OfflineWifi | null {
	const kept = cachedWifi();
	if (kept === null) return null;
	if (storeCode === null || storeCode === "") return { ...kept, named: true };
	return kept.store.toLowerCase() === storeCode.toLowerCase()
		? { ...kept, named: false }
		: null;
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
 * Keeps the Wi-Fi a store publishes, read from customer_home while online, with the store's code and name: written only
 * when it changed, forgotten when the store publishes none (or something the database would not keep, or a name the
 * card would not show). A missing store changes nothing.
 */
export function rememberStoreWifi(
	store: Pick<CustomerStore, "code" | "name" | "wifi"> | null,
): void {
	if (store === null) return;
	const wifi = store.wifi;
	const storeName =
		typeof store.name === "string" ? store.name.trim() : store.name;
	if (
		wifi === null ||
		!validStore(store.code) ||
		!validStoreName(storeName) ||
		!validName(wifi.name) ||
		(wifi.password !== null && !validPassword(wifi.password))
	) {
		if (cachedWifi() !== null) forgetStoreWifi();
		return;
	}
	const next: CachedWifi = {
		store: store.code,
		storeName,
		name: wifi.name,
		password: wifi.password,
	};
	const kept = cachedWifi();
	if (
		kept !== null &&
		kept.store === next.store &&
		kept.storeName === next.storeName &&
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
