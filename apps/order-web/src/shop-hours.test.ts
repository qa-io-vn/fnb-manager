import { describe, expect, it } from "vitest";
import { hoursLine, hoursOfRefusal, reopeningOf } from "./shop-hours";

// The hours a delivery refusal tells (ISTQB): equivalence partitioning of the gate's ordering state, a decision table
// over the two instants, a decision table over a closure (the reason x the closure's last day against the day of the
// opening named), boundary values at the instant itself and at the closure's last day, and error guessing for a
// closure whose end the page cannot read. The server names the next opening from the regular hours alone, so the
// negative cases here are the ones where saying it would be untrue.

describe("hoursOfRefusal (equivalence partitioning of the gate's ordering state)", () => {
	it("reads the next opening and the closing time the server sent, with the reason", () => {
		expect(
			hoursOfRefusal({
				accepting: false,
				reason: "closed_now",
				opens_at: "2026-12-11T00:00:00+00:00",
				closes_at: null,
			}),
		).toEqual({
			opensAt: "2026-12-11T00:00:00+00:00",
			closesAt: null,
			reason: "closed_now",
			closureEndsOn: null,
		});
		expect(
			hoursOfRefusal({
				accepting: false,
				reason: "no_staff_online",
				opens_at: null,
				closes_at: "2026-12-10T15:00:00+00:00",
			}),
		).toEqual({
			opensAt: null,
			closesAt: "2026-12-10T15:00:00+00:00",
			reason: "no_staff_online",
			closureEndsOn: null,
		});
	});
	it("reads a closure's last day beside the hours", () => {
		expect(
			hoursOfRefusal({
				accepting: false,
				reason: "closed_today",
				opens_at: "2026-12-11T00:00:00+00:00",
				closes_at: "2026-12-10T16:59:00+00:00",
				closure_reason: "a day off",
				closure_ends_on: "2026-12-15",
			}),
		).toEqual({
			opensAt: "2026-12-11T00:00:00+00:00",
			closesAt: "2026-12-10T16:59:00+00:00",
			reason: "closed_today",
			closureEndsOn: "2026-12-15",
		});
	});
	it.each([
		["a reason that is not text", { reason: 7 }],
		["an empty reason", { reason: "" }],
		["a last day that is not text", { closure_ends_on: 20261215 }],
	])("reads %s as none", (_name, fields) => {
		const hours = hoursOfRefusal({
			opens_at: "2026-12-11T00:00:00+00:00",
			reason: "closed_now",
			...fields,
		});
		expect(hours?.opensAt).toBe("2026-12-11T00:00:00+00:00");
		if ("reason" in fields) expect(hours?.reason).toBeNull();
		else expect(hours?.closureEndsOn).toBeNull();
	});
	it.each([
		["no state", null],
		["a state without hours", { accepting: false, reason: "hours_unknown" }],
		["hours that are not instants", { opens_at: "soon", closes_at: 22 }],
		["empty hours", { opens_at: "", closes_at: "" }],
	])("tells none for %s", (_name, ordering) => {
		expect(hoursOfRefusal(ordering)).toBeNull();
	});
});

describe("hoursLine (decision table over the two instants; boundary at the instant itself)", () => {
	const NOW = Date.parse("2026-12-10T13:00:00Z");
	const later = "2026-12-10T15:00:00Z";
	const tomorrow = "2026-12-11T00:00:00Z";
	const earlier = "2026-12-10T12:00:00Z";
	it.each([
		// opensAt, closesAt, the line
		[tomorrow, null, { kind: "reopens", at: tomorrow }],
		// last orders passed: still open, yet the next opening is what matters
		[tomorrow, later, { kind: "reopens", at: tomorrow }],
		[null, later, { kind: "open_until", at: later }],
		[null, null, null],
		// a page left open: both have passed
		[earlier, null, null],
		[null, earlier, null],
		// a next opening that has passed says nothing of the closing time either (the state is stale)
		[earlier, later, null],
	] as const)("opens %s, closes %s", (opensAt, closesAt, line) => {
		expect(hoursLine({ opensAt, closesAt }, NOW)).toEqual(line);
	});
	it("tells nothing at the instant itself, and one millisecond before it still does (boundary)", () => {
		expect(
			hoursLine({ opensAt: later, closesAt: null }, Date.parse(later)),
		).toBe(null);
		expect(
			hoursLine({ opensAt: later, closesAt: null }, Date.parse(later) - 1),
		).toEqual({ kind: "reopens", at: later });
		expect(
			hoursLine({ opensAt: null, closesAt: later }, Date.parse(later)),
		).toBe(null);
		expect(
			hoursLine({ opensAt: null, closesAt: later }, Date.parse(later) - 1),
		).toEqual({ kind: "open_until", at: later });
	});
	it("tells nothing without hours", () => {
		expect(hoursLine(null, NOW)).toBeNull();
	});
});

describe("a closure and the opening the server names (decision table; boundary at the closure's last day)", () => {
	/** 20:00 on 10 December 2026 at the shop (UTC+7) */
	const NOW = Date.parse("2026-12-10T13:00:00Z");
	/** 07:00 on 11 December at the shop: the next opening by the regular hours */
	const tomorrow = "2026-12-11T00:00:00Z";
	const closing = "2026-12-10T16:59:00Z";
	const reopens = { kind: "reopens", at: tomorrow } as const;
	it.each([
		// the reason, the closure's last day, the line, the name
		["closed_today", "2026-12-10", reopens, "a day off that ends today"],
		[
			"closed_today",
			"2026-12-11",
			null,
			"a closure whose last day is tomorrow",
		],
		["closed_today", "2026-12-15", null, "a closure of five more days"],
		["closed_today", "2027-02-10", null, "a closure of two months"],
		["closed_today", null, null, "a closure whose last day is not told"],
		["closed_today", "next week", null, "a closure whose last day is no date"],
		// another reason never reads the closure's day: none holds the store
		["closed_now", null, reopens, "a shop closed for the night"],
		["closed_now", "2026-12-15", reopens, "a closed shop with a stray date"],
		["last_orders_passed", null, reopens, "last orders taken"],
		[null, null, reopens, "a state that tells no reason"],
	] as const)(
		"%s, last day %s: %o (%s)",
		(reason, closureEndsOn, line, _name) => {
			const hours = {
				opensAt: tomorrow,
				closesAt: closing,
				reason,
				closureEndsOn,
			};
			expect(hoursLine(hours, NOW)).toEqual(line);
			// the landing asks the gate again at the same instant, or not at all
			expect(reopeningOf(hours)).toBe(line === null ? null : tomorrow);
		},
	);
	it("reads the day of the opening at the shop, not in UTC (boundary: an opening just after the shop's midnight)", () => {
		// 00:30 on 12 December at the shop is still 11 December in UTC
		const afterMidnight = "2026-12-11T17:30:00Z";
		const hours = (closureEndsOn: string) => ({
			opensAt: afterMidnight,
			closesAt: null,
			reason: "closed_today",
			closureEndsOn,
		});
		expect(hoursLine(hours("2026-12-11"), NOW)).toEqual({
			kind: "reopens",
			at: afterMidnight,
		});
		expect(hoursLine(hours("2026-12-12"), NOW)).toBeNull();
	});
	it("never says the shop is open until its closing time on a day off (negative)", () => {
		// the regular hours still name today's closing time while a closure holds the day
		expect(
			hoursLine(
				{
					opensAt: null,
					closesAt: closing,
					reason: "closed_today",
					closureEndsOn: "2026-12-10",
				},
				NOW,
			),
		).toBeNull();
		// the same hours without a closure do say it
		expect(
			hoursLine(
				{ opensAt: null, closesAt: closing, reason: "no_staff_online" },
				NOW,
			),
		).toEqual({ kind: "open_until", at: closing });
	});
});

describe("reopeningOf (equivalence partitioning)", () => {
	it.each([
		["no hours", null],
		[
			"hours without an opening",
			{ opensAt: null, closesAt: "2026-12-10T15:00:00Z" },
		],
	])("names no instant for %s", (_name, hours) => {
		expect(reopeningOf(hours)).toBeNull();
	});
	it("names the opening of a closed shop", () => {
		expect(
			reopeningOf({ opensAt: "2026-12-11T00:00:00Z", closesAt: null }),
		).toBe("2026-12-11T00:00:00Z");
	});
});
