import {
	type Cart,
	type NewLine,
	newRequestId,
	type PlatformStorage,
} from "@fnb/ordering";
import type { PlaceRequest } from "@fnb/zalo-mini/ordering";

// The basket and the request being placed, kept in the tab's sessionStorage (design proposal 2.3, "Offline: the cart
// is kept in sessionStorage"): a reload or a lost connection keeps what the guest chose, and the request made for a
// basket keeps its request_id across retries and reloads, so a tap after a lost answer replays the first order
// (`replayed`) instead of placing a second one. A new basket (other lines, zone, address…) makes a new request; an
// answer (an order or a refusal) spends it. Anything malformed read back is dropped.

export const CART_KEY = "cart";
export const PENDING_KEY = "pending";
const QUANTITY_MAX = 20;
const LINES_MAX = 30;
const NOTE_MAX = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = 200): value is string {
	return typeof value === "string" && value !== "" && [...value].length <= max;
}

function optionalText(value: unknown, max = 200): boolean {
	return value === undefined || value === null || text(value, max);
}

function price(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** One line read back, or null when anything about it is off. */
export function readLine(value: unknown): NewLine | null {
	if (!isRecord(value)) return null;
	const options = value.options;
	if (
		!text(value.itemId, 64) ||
		!text(value.itemName) ||
		!optionalText(value.itemNameEn) ||
		!text(value.sizeId, 64) ||
		!(value.sizeLabel === null || text(value.sizeLabel)) ||
		!optionalText(value.sizeLabelEn) ||
		!price(value.unitPrice) ||
		typeof value.quantity !== "number" ||
		!Number.isInteger(value.quantity) ||
		value.quantity < 1 ||
		value.quantity > QUANTITY_MAX ||
		!(value.note === null || text(value.note, NOTE_MAX)) ||
		typeof value.countsForStamps !== "boolean" ||
		!Array.isArray(options) ||
		options.length > 20
	)
		return null;
	const checked = options.map((option) =>
		isRecord(option) &&
		text(option.id, 64) &&
		text(option.name) &&
		optionalText(option.nameEn) &&
		text(option.groupName) &&
		optionalText(option.groupNameEn) &&
		price(option.price)
			? {
					id: option.id,
					name: option.name,
					...(option.nameEn === undefined
						? {}
						: { nameEn: option.nameEn as string | null }),
					groupName: option.groupName,
					...(option.groupNameEn === undefined
						? {}
						: { groupNameEn: option.groupNameEn as string | null }),
					price: option.price,
				}
			: null,
	);
	if (checked.some((option) => option === null)) return null;
	return {
		itemId: value.itemId,
		itemName: value.itemName,
		...(value.itemNameEn === undefined
			? {}
			: { itemNameEn: value.itemNameEn as string | null }),
		sizeId: value.sizeId,
		sizeLabel: value.sizeLabel as string | null,
		...(value.sizeLabelEn === undefined
			? {}
			: { sizeLabelEn: value.sizeLabelEn as string | null }),
		unitPrice: value.unitPrice,
		options: checked as NewLine["options"],
		quantity: value.quantity,
		note: value.note as string | null,
		countsForStamps: value.countsForStamps,
	};
}

export interface SavedBasket {
	readonly store: string;
	readonly lines: readonly NewLine[];
}

/** Keeps the basket for its store; an empty basket removes the key. */
export function saveBasket(storage: PlatformStorage, cart: Cart): void {
	if (cart.store === null || cart.lines.length === 0) {
		storage.removeItem(CART_KEY);
		return;
	}
	const lines = cart.lines.map(({ key: _key, ...line }) => line);
	storage.setItem(CART_KEY, JSON.stringify({ store: cart.store, lines }));
}

/** The basket kept for a store, or null (none, another store's, or malformed). */
export function readBasket(
	storage: PlatformStorage,
	store: string,
): SavedBasket | null {
	try {
		const raw = storage.getItem(CART_KEY);
		if (raw === null || raw === "") return null;
		const row = JSON.parse(raw) as unknown;
		if (!isRecord(row) || row.store !== store || !Array.isArray(row.lines))
			return null;
		if (row.lines.length === 0 || row.lines.length > LINES_MAX) return null;
		const lines = row.lines.map(readLine);
		if (lines.some((line) => line === null)) return null;
		return { store, lines: lines as NewLine[] };
	} catch {
		return null;
	}
}

interface Pending {
	readonly signature: string;
	readonly request: PlaceRequest;
}

function readPending(storage: PlatformStorage): Pending | null {
	try {
		const raw = storage.getItem(PENDING_KEY);
		if (raw === null || raw === "") return null;
		const row = JSON.parse(raw) as unknown;
		if (
			!isRecord(row) ||
			typeof row.signature !== "string" ||
			!isRecord(row.request) ||
			typeof row.request.request_id !== "string"
		)
			return null;
		return {
			signature: row.signature,
			request: row.request as unknown as PlaceRequest,
		};
	} catch {
		return null;
	}
}

/**
 * The request for a basket: the one made before when the basket (its signature) is the same, so every retry sends the
 * same request_id; else a new one, kept until an answer spends it.
 */
export function requestFor(
	storage: PlatformStorage,
	signature: string,
	build: (requestId: string) => PlaceRequest,
	makeId: () => string = newRequestId,
): PlaceRequest {
	const known = readPending(storage);
	if (known !== null && known.signature === signature) return known.request;
	const request = build(makeId());
	storage.setItem(PENDING_KEY, JSON.stringify({ signature, request }));
	return request;
}

/** An answer came back (an order or a refusal): the request is spent; the next tap makes a new one. */
export function spendRequest(storage: PlatformStorage): void {
	storage.removeItem(PENDING_KEY);
}
