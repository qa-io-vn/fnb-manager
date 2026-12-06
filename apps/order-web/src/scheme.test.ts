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
	it("leaves the root alone without darkFrom", () => {
		const root = document.createElement("html");
		root.dataset.scheme = "dark";
		keepScheme(null, root)();
		expect(root.dataset.scheme).toBeUndefined();
	});
});
