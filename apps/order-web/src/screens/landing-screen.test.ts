import { describe, expect, it } from "vitest";
import { minutesToWait, storeToOpen } from "./landing-screen";

describe("storeToOpen", () => {
	it("the address names the store", () => {
		expect(storeToOpen("s-1", [])).toBe("s-1");
		expect(storeToOpen("s-1", [{ code: "a" }, { code: "b" }])).toBe("s-1");
	});
	it("a malformed code in the address opens nothing", () => {
		expect(storeToOpen("a/b", [{ code: "a" }])).toBeNull();
		expect(storeToOpen("x".repeat(41), [])).toBeNull();
	});
	it("a brand of one store opens it; of several, none until chosen", () => {
		expect(storeToOpen(undefined, [{ code: "a" }])).toBe("a");
		expect(storeToOpen(undefined, [{ code: "a" }, { code: "b" }])).toBeNull();
		expect(storeToOpen(undefined, [])).toBeNull();
	});
});

describe("minutesToWait", () => {
	const NOW = 1_000_000;
	it.each([
		[null, null],
		[NOW, null],
		[NOW - 1, null],
		[NOW + 1, 1],
		[NOW + 60_000, 1],
		[NOW + 60_001, 2],
		[NOW + 3_600_000, 60],
	])("retry at %s waits %s minutes", (retryAt, minutes) => {
		expect(minutesToWait(retryAt, NOW)).toBe(minutes);
	});
});
