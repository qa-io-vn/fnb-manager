import { describe, expect, it, vi } from "vitest";
import { keepScheme, schemeAt, shopMinutes } from "./scheme";

// The brand's evening: boundary values around darkFrom (17:29/17:30) and the morning (04:59/05:00), in the shop's
// clock (UTC+7) whatever the phone's.

/** an instant at a time of the shop's day (2026-12-06) */
function at(hhmm: string): number {
	const [h, m] = hhmm.split(":").map(Number);
	return Date.UTC(2026, 11, 6, (h ?? 0) - 7, m ?? 0);
}

describe("schemeAt", () => {
	it.each([
		["12:00", "light"],
		["17:29", "light"],
		["17:30", "dark"],
		["23:59", "dark"],
		["00:00", "dark"],
		["04:59", "dark"],
		["05:00", "light"],
	] as const)("at %s with darkFrom 17:30 → %s", (time, scheme) => {
		expect(schemeAt("17:30", at(time))).toBe(scheme);
	});
	it("follows the phone without darkFrom", () => {
		expect(schemeAt(null, at("20:00"))).toBeNull();
	});
	it("reads the shop's clock", () => {
		expect(shopMinutes(Date.UTC(2026, 11, 6, 17, 0))).toBe(0);
	});
});

describe("keepScheme", () => {
	it("sets data-scheme and moves with the clock", () => {
		vi.useFakeTimers();
		const root = document.createElement("html");
		let now = at("17:29");
		const stop = keepScheme("17:30", root, () => now);
		expect(root.dataset.scheme).toBe("light");
		now = at("17:30");
		vi.advanceTimersByTime(60_000);
		expect(root.dataset.scheme).toBe("dark");
		stop();
		vi.useRealTimers();
	});
	// the palette a brand keeps all day. Decision table: fixed (light, dark) x an evening named or not x the hour (day,
	// evening); the fixed palette wins every time and no clock moves it.
	it.each([
		["light", null, "12:00"],
		["light", null, "20:00"],
		["light", "17:30", "20:00"],
		["dark", null, "12:00"],
		["dark", "17:30", "12:00"],
	] as const)(
		"keeps %s all day (evening %s, at %s) and never moves with the clock",
		(fixed, darkFrom, time) => {
			vi.useFakeTimers();
			const root = document.createElement("html");
			let now = at(time);
			const stop = keepScheme(darkFrom, root, () => now, fixed);
			expect(root.dataset.scheme).toBe(fixed);
			now = at(time === "12:00" ? "20:00" : "12:00");
			vi.advanceTimersByTime(24 * 60 * 60_000);
			expect(root.dataset.scheme).toBe(fixed);
			expect(vi.getTimerCount()).toBe(0);
			stop();
			vi.useRealTimers();
		},
	);
	it("replaces what the root said before", () => {
		const root = document.createElement("html");
		root.dataset.scheme = "dark";
		keepScheme(null, root, Date.now, "light")();
		expect(root.dataset.scheme).toBe("light");
	});
	it("leaves the root alone without darkFrom", () => {
		const root = document.createElement("html");
		root.dataset.scheme = "dark";
		keepScheme(null, root)();
		expect(root.dataset.scheme).toBeUndefined();
	});
});
