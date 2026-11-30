import type {
	CustomerLegal,
	CustomerStore,
	IsoDate,
} from "@fnb/zalo-mini/loyalty";
import { isoDateIn, SHOP_TIME_ZONE } from "../data/dates";
import { hoursOn, spansText } from "../home/model";

// What C08 "Tôi" shows of a store and of the customer (design spec C08, ADR-076), as pure functions: which rows a store
// has the information for, the open state from its hours, the phone as people read it, the seller's information with
// its fallbacks, the customer's initial and the short text of a table's pin.

/** The rows and sheets that depend on what the store told its customers. */
export interface StoreRows {
	/** "Chỉ đường": the store has an address */
	readonly directions: boolean;
	/** "Gọi cho quán": the store set a phone */
	readonly phone: boolean;
	/** the Wi-Fi row: the store set a network; the password sheet only when it has a password */
	readonly wifi: boolean;
	readonly wifiPassword: boolean;
	/** "Thông tin người bán": a name, a number or an address is known (the seller's, else the tenant's and the store's) */
	readonly seller: boolean;
}

export function storeRows(
	store: CustomerStore | null,
	legal: CustomerLegal | null,
): StoreRows {
	const seller = store === null ? null : sellerOf(store, legal);
	return {
		directions: store !== null && store.address !== null,
		phone: store !== null && store.contactPhone !== null,
		wifi: store !== null && store.wifi !== null,
		wifiPassword:
			store !== null && store.wifi !== null && store.wifi.password !== null,
		seller:
			seller !== null &&
			(seller.name !== null ||
				seller.registrationNo !== null ||
				seller.address !== null),
	};
}

export interface SellerInfo {
	readonly name: string | null;
	readonly registrationNo: string | null;
	readonly address: string | null;
	readonly phone: string | null;
}

/** The seller as the screen names it: the store's own entries, else the tenant's name and the store's address. */
export function sellerOf(
	store: CustomerStore,
	legal: CustomerLegal | null,
): SellerInfo {
	return {
		name: store.seller?.name ?? legal?.entityName ?? null,
		registrationNo: store.seller?.registrationNo ?? null,
		address: store.seller?.address ?? store.address,
		phone: store.contactPhone,
	};
}

/** The ways the store sells through this app, in the order the goods line names them. */
export type SellingWay = "table" | "takeaway" | "delivery";

/**
 * The goods line of "Thông tin người bán" follows what the store offers this build (critic, agreement 5.5(a)): table
 * orders where the store takes them (its ordering state's order types) or a table was named, takeaway where it is
 * offered to this build, delivery where the store delivers; none while the menu is unknown.
 */
export function sellingWays(offered: {
	readonly orderTypes: readonly string[] | null;
	readonly seated: boolean;
	readonly takeaway: boolean;
	readonly delivery: boolean;
}): readonly SellingWay[] {
	return [
		...(offered.seated || (offered.orderTypes ?? []).includes("table")
			? (["table"] as const)
			: []),
		...(offered.takeaway ? (["takeaway"] as const) : []),
		...(offered.delivery ? (["delivery"] as const) : []),
	];
}

/** "a", "a và b", "a, b và c": the last two joined by the catalogue's word, the others by commas. */
export function waysText(
	words: readonly string[],
	last: (ways: string, final: string) => string,
): string {
	if (words.length <= 1) return words[0] ?? "";
	return last(words.slice(0, -1).join(", "), words[words.length - 1] ?? "");
}

/** A phone as people read it: a Vietnamese number as 0912 345 678, any other as the server keeps it. */
export function shownPhone(e164: string): string {
	const national = /^\+84(\d{9,10})$/.exec(e164)?.[1];
	if (national === undefined) return e164;
	const digits = `0${national}`;
	return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
}

export type OpenState =
	| { readonly kind: "open"; readonly hours: string }
	| { readonly kind: "closed"; readonly hours: string }
	| { readonly kind: "closed_today" }
	| { readonly kind: "unknown" };

function minutesNow(now: number): number {
	const parts = new Intl.DateTimeFormat("en-GB", {
		timeZone: SHOP_TIME_ZONE,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(now);
	const part = (type: string) =>
		Number(parts.find((entry) => entry.type === type)?.value ?? "0");
	return part("hour") * 60 + part("minute");
}

function minutesOf(time: string): number {
	const [hour, minute] = time.split(":");
	return Number(hour) * 60 + Number(minute);
}

/** Whether the store is open now by its opening hours (the shop's time zone), with today's hours in words. */
export function openState(store: CustomerStore, now: number): OpenState {
	const today: IsoDate = isoDateIn(now);
	const hours = hoursOn(store, today);
	if (hours.kind === "unknown") return { kind: "unknown" };
	if (hours.kind === "closed") return { kind: "closed_today" };
	const at = minutesNow(now);
	const open = hours.spans.some(
		([from, to]) => at >= minutesOf(from) && at < minutesOf(to),
	);
	return { kind: open ? "open" : "closed", hours: spansText(hours.spans) };
}

/** The letter in the customer's circle: the first letter or digit of the name in capitals, or null without one. */
export function initialOf(name: string | null): string | null {
	const first = [...(name ?? "").trim()].find((char) =>
		/[\p{L}\p{N}]/u.test(char),
	);
	return first === undefined ? null : first.toLocaleUpperCase("vi");
}

/** "10/2026" of the day a member joined. */
export function sinceText(date: IsoDate): string {
	const [year, month] = date.split("-");
	return `${month}/${year}`;
}

/** What a table's pin holds: the number its label ends with, three digits at most; null when it has none. */
export function pinText(label: string): string | null {
	const digits = /(\d+)\s*$/.exec(label)?.[1];
	return digits !== undefined && digits.length <= 3 ? digits : null;
}
