import type { PlatformStorage } from "@fnb/ordering";

// What the ordering site keeps in the browser, all under one prefix per brand (design proposal 2.3, 2.6):
// `fnb.order.<brand>.device` (the signed device id, localStorage), `fnb.order.<brand>.session` (the guest's session,
// localStorage), the delivery details only when "Lưu thông tin giao cho lần sau" is ticked (localStorage, through the
// ordering package's storage port), and `fnb.order.<brand>.cart` and `.pending` (the basket and the request being
// placed, sessionStorage: the tab's own, gone when it closes). "Xoá dữ liệu trên máy này" removes every key of the
// prefix from both. Every read and write is guarded: a browser that refuses storage (private mode, full) simply keeps
// nothing, and the page still orders.

export const KEY_ROOT = "fnb.order";

/** The prefix of a brand's keys: `fnb.order.<brand>`. */
export function brandPrefix(brand: string): string {
	return `${KEY_ROOT}.${brand}`;
}

/** Whether a key belongs to the brand: the prefix itself or `<prefix>.<anything>` (never brand-10 for brand-1). */
export function isBrandKey(brand: string, key: string): boolean {
	const prefix = brandPrefix(brand);
	return key === prefix || key.startsWith(`${prefix}.`);
}

/** A browser storage seen through the brand's prefix: `getItem("device")` reads `fnb.order.<brand>.device`. */
export function prefixedStorage(
	brand: string,
	storage: Storage | null,
): PlatformStorage {
	const full = (key: string) => `${brandPrefix(brand)}.${key}`;
	return {
		getItem(key) {
			try {
				return storage?.getItem(full(key)) ?? null;
			} catch {
				return null;
			}
		},
		setItem(key, value) {
			try {
				storage?.setItem(full(key), value);
			} catch {
				// a browser that keeps nothing still orders
			}
		},
		removeItem(key) {
			try {
				storage?.removeItem(full(key));
			} catch {
				// nothing kept, nothing to remove
			}
		},
	};
}

/** Removes every key of the brand from the given storages; answers how many were removed. */
export function clearBrandData(
	brand: string,
	storages: readonly (Storage | null)[],
): number {
	let removed = 0;
	for (const storage of storages) {
		if (storage === null) continue;
		try {
			const keys: string[] = [];
			for (let index = 0; index < storage.length; index += 1) {
				const key = storage.key(index);
				if (key !== null && isBrandKey(brand, key)) keys.push(key);
			}
			for (const key of keys) {
				storage.removeItem(key);
				removed += 1;
			}
		} catch {
			// a storage that cannot be read holds nothing of ours
		}
	}
	return removed;
}

/** The browser's storages, or null where a browser refuses them. */
export function browserStorages(): {
	readonly local: Storage | null;
	readonly session: Storage | null;
} {
	const read = (name: "localStorage" | "sessionStorage"): Storage | null => {
		try {
			return typeof window === "undefined" ? null : window[name];
		} catch {
			return null;
		}
	};
	return { local: read("localStorage"), session: read("sessionStorage") };
}
