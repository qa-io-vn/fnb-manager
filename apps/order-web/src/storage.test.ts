import { describe, expect, it } from "vitest";
import {
	brandPrefix,
	clearBrandData,
	isBrandKey,
	prefixedStorage,
} from "./storage";

describe("brand storage", () => {
	it("keys live under fnb.order.<brand>", () => {
		expect(brandPrefix("brand-1")).toBe("fnb.order.brand-1");
		const storage = prefixedStorage("brand-1", window.localStorage);
		storage.setItem("device", "d");
		expect(window.localStorage.getItem("fnb.order.brand-1.device")).toBe("d");
		expect(storage.getItem("device")).toBe("d");
		storage.removeItem("device");
		expect(storage.getItem("device")).toBeNull();
	});
	it("a key belongs to the brand only exactly or under its prefix", () => {
		expect(isBrandKey("brand-1", "fnb.order.brand-1")).toBe(true);
		expect(isBrandKey("brand-1", "fnb.order.brand-1.session")).toBe(true);
		expect(isBrandKey("brand-1", "fnb.order.brand-10.session")).toBe(false);
		expect(isBrandKey("brand-1", "fnb.order.brand-2.session")).toBe(false);
		expect(isBrandKey("brand-1", "other")).toBe(false);
	});
	it("clearing removes the brand's keys from every storage and nothing else", () => {
		window.localStorage.clear();
		window.sessionStorage.clear();
		window.localStorage.setItem("fnb.order.brand-1.session", "s");
		window.localStorage.setItem("fnb.order.brand-1.device", "d");
		window.sessionStorage.setItem("fnb.order.brand-1.cart", "c");
		window.localStorage.setItem("fnb.order.brand-10.session", "keep");
		window.localStorage.setItem("unrelated", "keep");
		expect(
			clearBrandData("brand-1", [
				window.localStorage,
				window.sessionStorage,
				null,
			]),
		).toBe(3);
		expect(window.localStorage.getItem("fnb.order.brand-10.session")).toBe(
			"keep",
		);
		expect(window.localStorage.getItem("unrelated")).toBe("keep");
		expect(window.sessionStorage.length).toBe(0);
	});
	it("a storage that throws keeps nothing and breaks nothing", () => {
		const broken = {
			getItem() {
				throw new Error("denied");
			},
			setItem() {
				throw new Error("denied");
			},
			removeItem() {
				throw new Error("denied");
			},
		} as unknown as Storage;
		const storage = prefixedStorage("brand-1", broken);
		expect(() => storage.setItem("a", "b")).not.toThrow();
		expect(storage.getItem("a")).toBeNull();
		expect(prefixedStorage("brand-1", null).getItem("a")).toBeNull();
	});
});
