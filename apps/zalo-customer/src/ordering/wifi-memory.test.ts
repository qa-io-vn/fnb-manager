import type { CustomerStore } from "@fnb/zalo-mini/loyalty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nativeStorage } from "zmp-sdk";
import {
	cachedWifi,
	forgetStoreWifi,
	rememberStoreWifi,
	WIFI_MEMORY_KEY,
	WIFI_NAME_MAX,
	WIFI_PASSWORD_MAX,
	wifiFor,
} from "./wifi-memory";

// zalo-customer:unit/wifi-memory (C13: the store's Wi-Fi kept on the phone for the offline state, C16):
// - equivalence partitions of what Native Storage holds: nothing, an entry with a password, an open network's entry,
//   text that is not JSON, JSON that is not an object (an array, a number, null), an object missing a field;
// - boundary values as the database keeps them: the name at 0, 1, 64 and 65 characters (counted as characters, so a
//   name of 64 accented or emoji characters is kept), the password at 0 (""), 1, 64 and 65, the store code at 64 and
//   65; a control character in the name or the password, spaces around the name, spaces inside the password kept;
// - state transitions of the memory: none → kept (a store that publishes its Wi-Fi) → the same again (no write) →
//   changed (written) → forgotten (the store stops publishing it, or publishes what the database would not keep);
// - decision table of wifiFor: kept or not x the app's store unknown, the same (any case), another → the entry or none;
// - security: only the store's code, the network's name and its password are written, never anything else a store
//   or a customer carries; a storage that throws on read, write or remove neither breaks the app nor shows a card.

// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
const VN = "+84";

const STORE: Pick<CustomerStore, "code" | "wifi"> = {
	code: "mau-1",
	wifi: { name: "QuanMau-Khach", password: "camonban2026" },
};

function raw(): string {
	return nativeStorage.getItem(WIFI_MEMORY_KEY);
}

beforeEach(() => {
	nativeStorage.clear();
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe("what the phone holds", () => {
	it("is nothing at first", () => {
		expect(cachedWifi()).toBeNull();
		expect(wifiFor(null)).toBeNull();
	});

	it.each([
		["text that is not JSON", "{not json"],
		["an array", "[1,2]"],
		["a number", "42"],
		["null", "null"],
		["no name", JSON.stringify({ store: "mau-1", password: null })],
		["no store", JSON.stringify({ name: "Mang", password: null })],
		[
			"a password that is not text",
			JSON.stringify({ store: "mau-1", name: "Mang", password: 1234 }),
		],
	])("is no entry when it holds %s", (_label, value) => {
		nativeStorage.setItem(WIFI_MEMORY_KEY, value);
		expect(cachedWifi()).toBeNull();
	});

	it("reads an entry with a password and one for an open network", () => {
		nativeStorage.setItem(
			WIFI_MEMORY_KEY,
			JSON.stringify({ store: "mau-1", name: "Mang", password: "a b c" }),
		);
		expect(cachedWifi()).toEqual({
			store: "mau-1",
			name: "Mang",
			password: "a b c",
		});
		nativeStorage.setItem(
			WIFI_MEMORY_KEY,
			JSON.stringify({ store: "mau-1", name: "Mang", password: null }),
		);
		expect(cachedWifi()?.password).toBeNull();
	});
});

describe("rememberStoreWifi: boundaries as the database keeps them", () => {
	const name = (n: number, unit = "a") => unit.repeat(n);
	it.each([
		["a name of 1 character", name(1), "p", true],
		["a name of 64 characters", name(WIFI_NAME_MAX), "p", true],
		["a name of 64 accented characters", name(WIFI_NAME_MAX, "ữ"), "p", true],
		["a name of 64 emoji", name(WIFI_NAME_MAX, "☕"), "p", true],
		["a name of 65 characters", name(WIFI_NAME_MAX + 1), "p", false],
		["an empty name", "", "p", false],
		["a name with spaces around it", " Mang ", "p", false],
		["a name with a line break", "Mang\nKhach", "p", false],
		["a password of 1 character", "Mang", "x", true],
		["a password of 64 characters", "Mang", name(WIFI_PASSWORD_MAX), true],
		["a password of 65 characters", "Mang", name(WIFI_PASSWORD_MAX + 1), false],
		["a password with spaces inside", "Mang", " pass word ", true],
		["a password with a tab", "Mang", "pass\tword", false],
		["an open network", "Mang", null, true],
	] as const)("%s: kept %s", (_label, wifiName, password, kept) => {
		rememberStoreWifi({ code: "mau-1", wifi: { name: wifiName, password } });
		expect(cachedWifi() !== null).toBe(kept);
		if (kept)
			expect(cachedWifi()).toEqual({
				store: "mau-1",
				name: wifiName,
				password,
			});
	});

	it.each([
		["64", "s".repeat(64), true],
		["65", "s".repeat(65), false],
	])("a store code of %s characters: kept %s", (_label, code, kept) => {
		rememberStoreWifi({ code, wifi: STORE.wifi });
		expect(cachedWifi() !== null).toBe(kept);
	});
});

describe("rememberStoreWifi: state transitions", () => {
	it("keeps, keeps again without a write, changes, then forgets when the store stops publishing it", () => {
		const set = vi.spyOn(nativeStorage, "setItem");
		rememberStoreWifi(STORE);
		expect(cachedWifi()).toEqual({
			store: "mau-1",
			name: "QuanMau-Khach",
			password: "camonban2026",
		});
		expect(set).toHaveBeenCalledTimes(1);

		rememberStoreWifi(STORE);
		expect(set).toHaveBeenCalledTimes(1);

		rememberStoreWifi({ code: "mau-1", wifi: { name: "Moi", password: null } });
		expect(set).toHaveBeenCalledTimes(2);
		expect(cachedWifi()).toEqual({
			store: "mau-1",
			name: "Moi",
			password: null,
		});

		rememberStoreWifi({ code: "mau-1", wifi: null });
		expect(cachedWifi()).toBeNull();
		expect(raw()).toBe("");
	});

	it("forgets what was kept when the store publishes something the database would not keep", () => {
		rememberStoreWifi(STORE);
		rememberStoreWifi({
			code: "mau-1",
			wifi: { name: "x".repeat(65), password: null },
		});
		expect(cachedWifi()).toBeNull();
	});

	it("changes nothing without a store", () => {
		rememberStoreWifi(STORE);
		rememberStoreWifi(null);
		expect(cachedWifi()?.store).toBe("mau-1");
	});

	it("forgetStoreWifi forgets it", () => {
		rememberStoreWifi(STORE);
		forgetStoreWifi();
		expect(cachedWifi()).toBeNull();
	});
});

describe("wifiFor: whose Wi-Fi is shown", () => {
	beforeEach(() => rememberStoreWifi(STORE));
	it.each([
		["the app's store is not known yet", null, true],
		["an empty store code", "", true],
		["the same store", "mau-1", true],
		["the same store in other case", "MAU-1", true],
		["another store", "mau-2", false],
	])("%s: shown %s", (_label, store, shown) => {
		expect(wifiFor(store) !== null).toBe(shown);
	});
});

describe("security", () => {
	it("writes only the store's code, the network and its password, whatever else the store carries", () => {
		const store = {
			...STORE,
			name: "Cửa hàng mẫu",
			contactPhone: `${VN}900000321`,
			seller: {
				name: "Hộ kinh doanh mẫu",
				registrationNo: null,
				address: null,
			},
		} as unknown as CustomerStore;
		rememberStoreWifi(store);
		expect(Object.keys(JSON.parse(raw()) as object).sort()).toEqual([
			"name",
			"password",
			"store",
		]);
		expect(raw()).not.toContain(VN);
		expect(raw()).not.toContain("Hộ kinh doanh");
	});

	it("survives a storage that throws on every call, and shows no card", () => {
		vi.spyOn(nativeStorage, "getItem").mockImplementation(() => {
			throw new Error("refused");
		});
		vi.spyOn(nativeStorage, "setItem").mockImplementation(() => {
			throw new Error("refused");
		});
		vi.spyOn(nativeStorage, "removeItem").mockImplementation(() => {
			throw new Error("refused");
		});
		expect(() => rememberStoreWifi(STORE)).not.toThrow();
		expect(() =>
			rememberStoreWifi({ code: "mau-1", wifi: null }),
		).not.toThrow();
		expect(() => forgetStoreWifi()).not.toThrow();
		expect(cachedWifi()).toBeNull();
		expect(wifiFor("mau-1")).toBeNull();
	});
});
