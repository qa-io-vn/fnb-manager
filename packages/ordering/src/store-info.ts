import type { OpeningSpan } from "@fnb/zalo-mini/loyalty";

// A store's details as the ordering screens show them (moved from the customer Mini App's home/model.ts and me.ts,
// which re-export them).

/** "07:00–11:00, 14:00–22:00" */
export function spansText(spans: readonly OpeningSpan[]): string {
	return spans.map(([open, close]) => `${open}–${close}`).join(", ");
}

/** The store of a code: the exact code, else the one store whose code matches ignoring case; null otherwise. */
export function storeByCode<T extends { readonly code: string }>(
	stores: readonly T[],
	code: string | null | undefined,
): T | null {
	if (code === null || code === undefined || code === "") return null;
	const exact = stores.find((store) => store.code === code);
	if (exact !== undefined) return exact;
	const wanted = code.toLowerCase();
	const matches = stores.filter((store) => store.code.toLowerCase() === wanted);
	return matches.length === 1 ? (matches[0] ?? null) : null;
}

/** A phone as people read it: a Vietnamese number as 0912 345 678, any other as the server keeps it. */
export function shownPhone(e164: string): string {
	const national = /^\+84(\d{9,10})$/.exec(e164)?.[1];
	if (national === undefined) return e164;
	const digits = `0${national}`;
	return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
}

/** Whether a store is open now, with today's hours. */
export type OpenState =
	| { readonly kind: "open"; readonly hours: string }
	| { readonly kind: "closed"; readonly hours: string }
	| { readonly kind: "closed_today" }
	| { readonly kind: "unknown" };

/** A store's Wi-Fi kept on the device for the offline state (C16). */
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
