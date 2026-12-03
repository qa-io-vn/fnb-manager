import { describe, expect, it } from "vitest";
import en from "../i18n/en.json";
import vi from "../i18n/vi.json";
import type { StoreRequest } from "../manager/requests";
import type { BoardCall } from "../orders/types";
import { orderOf } from "../test/board-fixture";
import {
	type Announcement,
	filterOf,
	INBOX_FILTERS,
	inboxItems,
	itemsIn,
	targetOf,
	unreadIn,
	withRead,
} from "./inbox";

// counter:unit/inbox (S10, #339: one inbox with the filters Tất cả, Đơn hàng, Kho, Nhân sự and an unread state):
// - equivalence partitions of each source: a new order, a table call, a request new / opened / proposed / confirmed
//   with the customer's acceptance unseen / answered, an announcement read / unread / pinned, a malformed time;
// - decision table of the filter against the kinds (orders: orders, calls, requests; people: announcements; stock:
//   nothing yet), and of the unread count per filter;
// - the order of the list: unread first, then newest, ties by id; the address's filter for anything unknown;
// - security: a target is an in-app path only, an id with a slash or a query cannot leave /don/<id>;
// - staff: no requests source at all (undefined) gives no request row.

const call = (id: string, at: string): BoardCall => ({
	id,
	table_id: "t",
	label: "Bàn 7",
	area: null,
	called_at: at,
});

function request(overrides: Partial<StoreRequest> = {}): StoreRequest {
	return {
		id: "r1",
		kind: "booking",
		status: "new",
		channel: "app",
		party_size: 2,
		requested_for: "2026-11-28T12:00:00Z",
		subject: null,
		note: null,
		created_at: "2026-11-28T02:00:00Z",
		answered_at: null,
		answer_message: null,
		version: 1,
		contact_name: "Khách Mẫu",
		contact_phone: null,
		answer_due_at: null,
		overdue: false,
		read_at: null,
		read_by: null,
		...overrides,
	};
}

function announcement(overrides: Partial<Announcement> = {}): Announcement {
	return {
		announcement_id: "a1",
		title: "Họp đầu tuần",
		body: "Nội dung mẫu",
		pinned: false,
		published_at: "2026-11-28T01:00:00Z",
		expires_at: null,
		read_at: null,
		...overrides,
	};
}

describe("the inbox's items", () => {
	it("puts every source in one list, unread first, then the newest, ties by id", () => {
		const items = inboxItems({
			orders: [
				orderOf("o1", "accepted", { accepted_at: "2026-11-28T03:00:00Z" }),
			],
			calls: [call("c1", "2026-11-28T03:01:00Z")],
			requests: [request()],
			announcements: [
				announcement({
					read_at: "2026-11-28T01:30:00Z",
					published_at: "2026-11-28T04:00:00Z",
				}),
				announcement({ announcement_id: "a2" }),
			],
		});
		expect(items.map((item) => item.id)).toEqual([
			"call:c1",
			"order:o1",
			"request:r1",
			"announcement:a2",
			"announcement:a1",
		]);
		expect(items.map((item) => item.unread)).toEqual([
			true,
			true,
			true,
			true,
			false,
		]);
	});

	it.each([
		["new and unopened", { status: "new" as const }, true, true],
		[
			"new and opened",
			{ status: "new" as const, read_at: "2026-11-28T02:10:00Z" },
			true,
			false,
		],
		[
			"proposed",
			{ status: "proposed" as const, read_at: "2026-11-28T02:10:00Z" },
			true,
			false,
		],
		[
			"confirmed, the customer's acceptance unseen",
			{ status: "confirmed" as const, accepted_unseen: true },
			true,
			true,
		],
		[
			"confirmed and seen",
			{ status: "confirmed" as const, accepted_unseen: false },
			false,
			false,
		],
		["declined", { status: "declined" as const }, false, false],
		["cancelled", { status: "cancelled" as const }, false, false],
	])("a request %s: listed %s, unread %s", (_label, change, listed, unread) => {
		const items = inboxItems({
			orders: [],
			calls: [],
			requests: [request(change)],
		});
		expect(items.length === 1).toBe(listed);
		if (listed) expect(items[0]?.unread).toBe(unread);
	});

	it("gives staff no request row: the requests are not read at all", () => {
		const items = inboxItems({ orders: [], calls: [], requests: undefined });
		expect(items).toEqual([]);
	});

	it("keeps an item whose time is malformed, at the end of its kind", () => {
		const items = inboxItems({
			orders: [],
			calls: [call("bad", "yesterday"), call("good", "2026-11-28T03:00:00Z")],
		});
		expect(items.map((item) => item.id)).toEqual(["call:good", "call:bad"]);
		expect(items[1]?.at).toBe("");
	});
});

describe("the filters", () => {
	const items = inboxItems({
		orders: [orderOf("o1", "accepted")],
		calls: [call("c1", "2026-11-28T03:01:00Z")],
		requests: [request({ read_at: "2026-11-28T02:10:00Z" })],
		announcements: [
			announcement(),
			announcement({ announcement_id: "a2", read_at: "2026-11-28T01:30:00Z" }),
		],
	});

	it.each([
		["all", ["order", "call", "request", "announcement", "announcement"], 3],
		["orders", ["order", "call", "request"], 2],
		["people", ["announcement", "announcement"], 1],
		["stock", [], 0],
	] as const)("%s holds %j with %i unread", (filter, kinds, unread) => {
		expect(
			itemsIn(items, filter)
				.map((item) => item.kind)
				.sort(),
		).toEqual([...kinds].sort());
		expect(unreadIn(items, filter)).toBe(unread);
	});

	it("reads the address's filter and falls back to the whole inbox", () => {
		for (const filter of INBOX_FILTERS) expect(filterOf(filter)).toBe(filter);
		for (const value of [null, "", "ALL", "orders ", "khac", "__proto__"]) {
			expect(filterOf(value)).toBe("all");
		}
	});

	it("names every filter and kind in both languages", () => {
		for (const catalog of [vi, en] as Record<string, string>[]) {
			for (const filter of INBOX_FILTERS)
				expect(catalog[`inbox.filter.${filter}`]).toBeTruthy();
			for (const key of [
				"nav.inbox",
				"inbox.later.stock",
				"inbox.later.people",
				"inbox.kind.order",
				"inbox.kind.call",
				"inbox.kind.announcement",
			]) {
				expect(catalog[key], key).toBeTruthy();
			}
		}
	});
});

describe("where an item opens (security: in-app paths only)", () => {
	it("opens the order, the table map, the requests, or the announcement in place", () => {
		const [order, callItem, requestItem, note] = inboxItems({
			orders: [
				orderOf("o1", "accepted", { accepted_at: "2026-11-28T03:03:00Z" }),
			],
			calls: [call("c1", "2026-11-28T03:02:00Z")],
			requests: [request({ created_at: "2026-11-28T03:01:00Z" })],
			announcements: [announcement({ published_at: "2026-11-28T03:00:00Z" })],
		});
		expect(order && targetOf(order)).toBe("/don/o1");
		expect(callItem && targetOf(callItem)).toBe("/ban");
		expect(requestItem && targetOf(requestItem)).toBe("/quan-ly/yeu-cau");
		expect(note && targetOf(note)).toBeNull();
	});

	it("keeps an order id with a slash, a query or a scheme inside /don/<id>", () => {
		for (const id of ["../quan-ly", "a?b=c", "https://example.com", "a#b"]) {
			const [item] = inboxItems({
				orders: [orderOf(id, "accepted")],
				calls: [],
			});
			const target = item ? targetOf(item) : null;
			expect(target?.startsWith("/don/")).toBe(true);
			expect(target?.slice("/don/".length)).not.toMatch(/[/?#:]/);
		}
	});
});

describe("withRead", () => {
	it("marks only the opened unread announcement and keeps a first read time", () => {
		const rows = [
			announcement(),
			announcement({ announcement_id: "a2", read_at: "2026-11-28T01:30:00Z" }),
		];
		expect(
			withRead(rows, "a1", "2026-11-28T05:00:00Z")?.map((row) => row.read_at),
		).toEqual(["2026-11-28T05:00:00Z", "2026-11-28T01:30:00Z"]);
		expect(withRead(rows, "a2", "2026-11-28T05:00:00Z")?.[1]?.read_at).toBe(
			"2026-11-28T01:30:00Z",
		);
		expect(withRead(undefined, "a1", "2026-11-28T05:00:00Z")).toBeUndefined();
	});
});
