import type { SupabaseClient } from "@supabase/supabase-js";
import { rpc } from "../lib/rpc";
import {
	inOpenTab,
	needsReading,
	type StoreRequest,
} from "../manager/requests";
import type { BoardCall, Order } from "../orders/types";

/**
 * Hộp thư (S10, #339): one list of what is waiting for the counter, with filters and an unread state. It is put
 * together on the device from what the counter already reads: the new paid orders and the table calls of the board
 * (counter_board), the booking requests of the store (manager_requests, owners and managers only: the database
 * refuses staff) and the announcements the signed-in member may read (announcement_feed, its own read receipt).
 * Low stock and shift swaps arrive with phase 3; the Kho filter says so until then.
 */

export const INBOX_FILTERS = ["all", "orders", "stock", "people"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];
export type InboxGroup = Exclude<InboxFilter, "all">;

export interface Announcement {
	readonly announcement_id: string;
	readonly title: string;
	readonly body: string;
	readonly pinned: boolean;
	readonly published_at: string;
	readonly expires_at: string | null;
	readonly read_at: string | null;
}

interface Base {
	readonly id: string;
	readonly group: InboxGroup;
	/** when it arrived, for the order of the list */
	readonly at: string;
	readonly unread: boolean;
}

export type InboxItem =
	| (Base & { readonly kind: "order"; readonly order: Order })
	| (Base & { readonly kind: "call"; readonly call: BoardCall })
	| (Base & { readonly kind: "request"; readonly request: StoreRequest })
	| (Base & {
			readonly kind: "announcement";
			readonly announcement: Announcement;
	  });

export interface InboxSources {
	/** the board's new orders (the Mới lane: paid and accepted, not booked for later) */
	readonly orders: readonly Order[];
	readonly calls: readonly BoardCall[];
	/** undefined for staff, who never read the requests */
	readonly requests?: readonly StoreRequest[] | undefined;
	readonly announcements?: readonly Announcement[] | undefined;
}

const DATE = /^\d{4}-\d{2}-\d{2}T/;

function validTime(at: string | null | undefined): string | null {
	return typeof at === "string" &&
		DATE.test(at) &&
		Number.isFinite(Date.parse(at))
		? at
		: null;
}

/** Every item of the inbox, unread first, then the newest first (a pinned announcement counts as new while unread). */
export function inboxItems(sources: InboxSources): InboxItem[] {
	const items: InboxItem[] = [];
	for (const order of sources.orders) {
		items.push({
			kind: "order",
			id: `order:${order.id}`,
			group: "orders",
			at: validTime(order.accepted_at ?? order.placed_at) ?? "",
			unread: true,
			order,
		});
	}
	for (const call of sources.calls) {
		items.push({
			kind: "call",
			id: `call:${call.id}`,
			group: "orders",
			at: validTime(call.called_at) ?? "",
			unread: true,
			call,
		});
	}
	for (const request of sources.requests ?? []) {
		if (!inOpenTab(request)) continue;
		items.push({
			kind: "request",
			id: `request:${request.id}`,
			group: "orders",
			at: validTime(request.created_at) ?? "",
			unread: needsReading(request),
			request,
		});
	}
	for (const announcement of sources.announcements ?? []) {
		items.push({
			kind: "announcement",
			id: `announcement:${announcement.announcement_id}`,
			group: "people",
			at: validTime(announcement.published_at) ?? "",
			unread: announcement.read_at === null,
			announcement,
		});
	}
	return items.sort(
		(a, b) =>
			Number(b.unread) - Number(a.unread) ||
			b.at.localeCompare(a.at) ||
			a.id.localeCompare(b.id),
	);
}

export function itemsIn(
	items: readonly InboxItem[],
	filter: InboxFilter,
): InboxItem[] {
	return filter === "all"
		? [...items]
		: items.filter((item) => item.group === filter);
}

/** The unread items of a filter: the number on the Hộp thư tab (all) and on each filter. */
export function unreadIn(
	items: readonly InboxItem[],
	filter: InboxFilter = "all",
): number {
	return itemsIn(items, filter).filter((item) => item.unread).length;
}

/** The filter of the address (?loai=…), the whole inbox for anything else. */
export function filterOf(value: string | null): InboxFilter {
	return (INBOX_FILTERS as readonly string[]).includes(value ?? "")
		? (value as InboxFilter)
		: "all";
}

/** Where an item opens: the order, the table map, the requests (owners and managers) or the announcement in place. */
export function targetOf(item: InboxItem): string | null {
	switch (item.kind) {
		case "order":
			return `/don/${encodeURIComponent(item.order.id)}`;
		case "call":
			return "/ban";
		case "request":
			return "/quan-ly/yeu-cau";
		default:
			return null;
	}
}

export const announcementFeed = (client: SupabaseClient, store: string) =>
	rpc<Announcement[] | null>(client, "announcement_feed", {
		p_store_id: store,
		p_include_expired: false,
	}).then((rows) => rows ?? []);

/** The member's own read receipt; the first one is kept (the database refuses to move it). */
export const markAnnouncementRead = (
	client: SupabaseClient,
	announcement: string,
) =>
	rpc<unknown>(client, "mark_announcement_read", {
		p_announcement_id: announcement,
	});

/** The feed with an announcement marked read on this device, until the next read of the feed says so too. */
export function withRead(
	rows: readonly Announcement[] | undefined,
	id: string,
	at: string,
): Announcement[] | undefined {
	return rows?.map((row) =>
		row.announcement_id === id && row.read_at === null
			? { ...row, read_at: at }
			: row,
	);
}
