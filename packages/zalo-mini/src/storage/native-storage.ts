export interface NativeStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export interface ZmpNativeStorage {
	getItem(key: string): string;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

/**
 * Zalo's Native Storage behind the app's interface. A call that throws (the storage permission refused, a bridge that is
 * not there, a full store) moves the adapter to memory for the rest of the run: the app still opens and signs in, and
 * only forgets what it kept when it is opened again (standards §3.5: never a white screen).
 */
export function fromZmpNativeStorage(
	storage: ZmpNativeStorage | null | undefined,
): NativeStorage {
	let memory: NativeStorage | null = null;
	const fallBack = (): NativeStorage => {
		memory ??= createMemoryStorage();
		return memory;
	};
	return {
		getItem(key) {
			if (memory !== null) return memory.getItem(key);
			try {
				const value = (storage as ZmpNativeStorage).getItem(key);
				return typeof value === "string" && value.length > 0 ? value : null;
			} catch {
				return fallBack().getItem(key);
			}
		},
		setItem(key, value) {
			if (memory !== null) {
				memory.setItem(key, value);
				return;
			}
			try {
				(storage as ZmpNativeStorage).setItem(key, value);
			} catch {
				fallBack().setItem(key, value);
			}
		},
		removeItem(key) {
			if (memory !== null) {
				memory.removeItem(key);
				return;
			}
			try {
				(storage as ZmpNativeStorage).removeItem(key);
			} catch {
				fallBack().removeItem(key);
			}
		},
	};
}

export function createMemoryStorage(): NativeStorage {
	const values = new Map<string, string>();
	return {
		getItem: (key) => values.get(key) ?? null,
		setItem: (key, value) => {
			values.set(key, value);
		},
		removeItem: (key) => {
			values.delete(key);
		},
	};
}

export interface SupabaseAuthStorageOptions {
	readonly storage: NativeStorage;
	readonly persistSession: true;
	readonly autoRefreshToken: true;
	readonly detectSessionInUrl: false;
}

export function supabaseAuthOptions(
	storage: NativeStorage,
): SupabaseAuthStorageOptions {
	return {
		storage,
		persistSession: true,
		autoRefreshToken: true,
		detectSessionInUrl: false,
	};
}
