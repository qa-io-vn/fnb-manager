import type { CustomerStore } from "@fnb/zalo-mini/loyalty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nativeStorage } from "zmp-sdk";
import {
	cachedWifi,
	forgetStoreWifi,
	rememberStoreWifi,
	STORE_NAME_MAX,
	WIFI_MEMORY_KEY,
	WIFI_NAME_MAX,
	WIFI_PASSWORD_MAX,
	wifiFor,
} from "./wifi-memory";

// zalo-customer:unit/wifi-memory (C13: the store's Wi-Fi kept on the phone for the offline state, C16):
// - equivalence partitions of what Native Storage holds: nothing, an entry with a password, an open network's entry,
//   text that is not JSON, JSON that is not an object (an array, a number, null), an object missing a field (an entry
//   written before the store's name was kept among them), a store name that is not text or too long;
// - boundary values as the database keeps them: the name at 0, 1, 64 and 65 characters (counted as characters, so a
//   name of 64 accented or emoji characters is kept), the password at 0 (""), 1, 64 and 65, the store code at 64 and
//   65, the store's name at 0, 1, 200 and 201 characters (spaces around it trimmed, blank or on two lines not kept);
//   a control character in the name or the password, spaces around the name, spaces inside the password kept;
// - state transitions of the memory: none → kept (a store that publishes its Wi-Fi) → the same again (no write) →
//   changed (written; the store's name too) → forgotten (the store stops publishing it, or publishes what the database
//   would not keep, or a name the card would not show);
// - decision table of wifiFor: kept or not x the app's store unknown, the same (any case), another x whose entry is
//   kept → none, the entry as "Wi-Fi quán", or the entry named with its store (the app's store unknown, whichever
//   store's entry is kept: another store's from a visit through its table is shown only with that store's name);
// - security: only the store's code and name, the network's name and its password are written, never anything else a
//   store or a customer carries; a storage that throws on read, write or remove neither breaks the app nor shows a card.

// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
const VN = "+84";

const STORE: Pick<CustomerStore, "code" | "name" | "wifi"> = {
	code: "mau-1",
	name: "Cửa hàng Mẫu 1",
	wifi: { name: "QuanMau-Khach", password: "camonban2026" },
};

const OTHER: Pick<CustomerStore, "code" | "name" | "wifi"> = {
	code: "mau-2",
	name: "Cửa hàng Mẫu 2",
	wifi: { name: "Mang-Khac", password: "khac12345" },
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
		[
			"no name",
			JSON.stringify({ store: "mau-1", storeName: "Mẫu 1", password: null }),
		],
		[
			"no store",
			JSON.stringify({ storeName: "Mẫu 1", name: "Mang", password: null }),
		],
		[
			"no store name (written before the store's name was kept)",
			JSON.stringify({ store: "mau-1", name: "Mang", password: null }),
		],
		[
			"a store name that is not text",
			JSON.stringify({
				store: "mau-1",
				storeName: 7,
				name: "Mang",
				password: null,
			}),
		],
		[
			"a store name of 201 characters",
			JSON.stringify({
				store: "mau-1",
				storeName: "m".repeat(STORE_NAME_MAX + 1),
				name: "Mang",
				password: null,
			}),
		],
		[
			"a store name with a line break",
			JSON.stringify({
				store: "mau-1",
				storeName: "Mẫu\n1",
				name: "Mang",
				password: null,
			}),
		],
		[
			"a password that is not text",
			JSON.stringify({
				store: "mau-1",
				storeName: "Mẫu 1",
				name: "Mang",
				password: 1234,
			}),
		],
	])("is no entry when it holds %s", (_label, value) => {
		nativeStorage.setItem(WIFI_MEMORY_KEY, value);
		expect(cachedWifi()).toBeNull();
		expect(wifiFor(null)).toBeNull();
	});

	it("reads an entry with a password and one for an open network", () => {
		nativeStorage.setItem(
			WIFI_MEMORY_KEY,
			JSON.stringify({
				store: "mau-1",
				storeName: "Mẫu 1",
				name: "Mang",
				password: "a b c",
			}),
		);
		expect(cachedWifi()).toEqual({
			store: "mau-1",
			storeName: "Mẫu 1",
			name: "Mang",
			password: "a b c",
		});
		nativeStorage.setItem(
			WIFI_MEMORY_KEY,
			JSON.stringify({
				store: "mau-1",
				storeName: "Mẫu 1",
				name: "Mang",
				password: null,
			}),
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
		rememberStoreWifi({
			code: "mau-1",
			name: STORE.name,
			wifi: { name: wifiName, password },
		});
		expect(cachedWifi() !== null).toBe(kept);
		if (kept)
			expect(cachedWifi()).toEqual({
				store: "mau-1",
				storeName: STORE.name,
				name: wifiName,
				password,
			});
	});

	it.each([
		["64", "s".repeat(64), true],
		["65", "s".repeat(65), false],
	])("a store code of %s characters: kept %s", (_label, code, kept) => {
		rememberStoreWifi({ code, name: STORE.name, wifi: STORE.wifi });
		expect(cachedWifi() !== null).toBe(kept);
	});

	it.each([
		["of 1 character", "M", "M"],
		["of 200 characters", name(STORE_NAME_MAX, "m"), name(STORE_NAME_MAX, "m")],
		[
			"of 200 accented characters",
			name(STORE_NAME_MAX, "ữ"),
			name(STORE_NAME_MAX, "ữ"),
		],
		["of 201 characters", name(STORE_NAME_MAX + 1, "m"), null],
		["that is empty", "", null],
		["of spaces only", "   ", null],
		[
			"with spaces around it (kept without them)",
			"  Cửa hàng Mẫu 1 ",
			"Cửa hàng Mẫu 1",
		],
		["on two lines", "Cửa hàng\nMẫu 1", null],
	])("a store name %s: kept as %s", (_label, storeName, kept) => {
		rememberStoreWifi({ code: "mau-1", name: storeName, wifi: STORE.wifi });
		expect(cachedWifi()?.storeName ?? null).toBe(kept);
	});
});

describe("rememberStoreWifi: state transitions", () => {
	it("keeps, keeps again without a write, changes, then forgets when the store stops publishing it", () => {
		const set = vi.spyOn(nativeStorage, "setItem");
		rememberStoreWifi(STORE);
		expect(cachedWifi()).toEqual({
			store: "mau-1",
			storeName: "Cửa hàng Mẫu 1",
			name: "QuanMau-Khach",
			password: "camonban2026",
		});
		expect(set).toHaveBeenCalledTimes(1);

		rememberStoreWifi(STORE);
		expect(set).toHaveBeenCalledTimes(1);

		rememberStoreWifi({ ...STORE, wifi: { name: "Moi", password: null } });
		expect(set).toHaveBeenCalledTimes(2);
		expect(cachedWifi()).toEqual({
			store: "mau-1",
			storeName: "Cửa hàng Mẫu 1",
			name: "Moi",
			password: null,
		});

		rememberStoreWifi({
			...STORE,
			name: "Cửa hàng Mẫu Một",
			wifi: { name: "Moi", password: null },
		});
		expect(set).toHaveBeenCalledTimes(3);
		expect(cachedWifi()?.storeName).toBe("Cửa hàng Mẫu Một");

		rememberStoreWifi({ ...STORE, wifi: null });
		expect(cachedWifi()).toBeNull();
		expect(raw()).toBe("");
	});

	it("forgets what was kept when the store publishes something the database would not keep", () => {
		rememberStoreWifi(STORE);
		rememberStoreWifi({
			...STORE,
			wifi: { name: "x".repeat(65), password: null },
		});
		expect(cachedWifi()).toBeNull();
	});

	it("forgets what was kept when the store's name is one the card would not show", () => {
		rememberStoreWifi(STORE);
		rememberStoreWifi({ ...STORE, name: "m".repeat(STORE_NAME_MAX + 1) });
		expect(cachedWifi()).toBeNull();
	});

	it("replaces an entry written before the store's name was kept", () => {
		nativeStorage.setItem(
			WIFI_MEMORY_KEY,
			JSON.stringify({
				store: "mau-1",
				name: "QuanMau-Khach",
				password: "camonban2026",
			}),
		);
		expect(cachedWifi()).toBeNull();
		rememberStoreWifi(STORE);
		expect(cachedWifi()?.storeName).toBe("Cửa hàng Mẫu 1");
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

describe("wifiFor: whose Wi-Fi is shown, and how", () => {
	// the app's store x the store whose entry is kept → none, "Wi-Fi quán" (plain), or named with the kept store
	it.each([
		["the app's store unknown, its own entry kept", null, STORE, "named"],
		["an empty store code, its own entry kept", "", STORE, "named"],
		[
			"the app's store unknown, another store's entry kept (a visit through its table)",
			null,
			OTHER,
			"named",
		],
		["an empty store code, another store's entry kept", "", OTHER, "named"],
		["the same store", "mau-1", STORE, "plain"],
		["the same store in other case", "MAU-1", STORE, "plain"],
		["another store", "mau-2", STORE, "none"],
		["the app's store mau-1, mau-2's entry kept", "mau-1", OTHER, "none"],
	] as const)("%s: %s", (_label, app, kept, expected) => {
		rememberStoreWifi(kept);
		const shown = wifiFor(app);
		if (expected === "none") {
			expect(shown).toBeNull();
			return;
		}
		expect(shown).toEqual({
			store: kept.code,
			storeName: kept.name,
			name: kept.wifi?.name,
			password: kept.wifi?.password,
			named: expected === "named",
		});
	});

	it("nothing kept: none whatever the app's store", () => {
		for (const app of [null, "", "mau-1"]) expect(wifiFor(app)).toBeNull();
	});
});

describe("security", () => {
	it("writes only the store's code and name, the network and its password, whatever else the store carries", () => {
		const store = {
			...STORE,
			address: "12 Đường Số 1",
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
			"storeName",
		]);
		expect(raw()).not.toContain(VN);
		expect(raw()).not.toContain("Hộ kinh doanh");
		expect(raw()).not.toContain("Đường Số");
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
		expect(() => rememberStoreWifi({ ...STORE, wifi: null })).not.toThrow();
		expect(() => forgetStoreWifi()).not.toThrow();
		expect(cachedWifi()).toBeNull();
		expect(wifiFor("mau-1")).toBeNull();
		expect(wifiFor(null)).toBeNull();
	});
});
