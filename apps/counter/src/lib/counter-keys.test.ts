import { describe, expect, it, vi } from "vitest";
import { counterEnvironment } from "../env";
import {
	adoptKeysOfBefore,
	type CounterBuild,
	counterKeys,
	DEVICE_ANSWER_MS,
	ForeignRequestError,
	forgetKeysOfBefore,
	forgetSignInOfBefore,
	guardedFetch,
	installedCounterFolders,
	issuerOf,
	type KeysOfBefore,
	LEGACY_KEYS,
	memberValue,
	type SavedKeys,
	savedMember,
	systemIdOf,
	systemKeys,
	tokenIssuer,
} from "./counter-keys";

// counter:unit/counter-keys (phase 2E, design proposal 1.9, S1 and S11; two shops' counters on one origin): the
// counter's keys per system and per brand, what its member key holds, the one-time question of the keys of before, and
// the iss guard of the counter's client.
// - equivalence partitioning: the system id (valid, invalid) and the brand in the names; the app shells a device keeps
//   (the counter family, another app's caches, pages and other files);
// - decision table: the member a counter reads back (same or another system x same or another brand x a value of
//   before, with neither name), and the keys of before (which names hold the session x who issued it x what the
//   device shows of the counters installed on the origin, the newcomers among them left out x this counter's own
//   session x an earlier start);
// - state transitions: the first start settles the keys of before and no later start looks again; a counter new to
//   the device says so once, and stays out of the count of every later start of another counter; a sign-in of before
//   that nobody takes over is removed when the last counter of the device has settled, and when its person signs out;
// - boundary values: the device's answer one millisecond inside the time a start waits for it, and none at that time;
// - error guessing (security): a member value forged for another brand or with the names left out, a look-alike folder,
//   a storage or a cache that throws, a forged foreign token and another address at the guard (nothing is sent).

class MemoryStorage implements Storage {
	readonly #items = new Map<string, string>();
	get length() {
		return this.#items.size;
	}
	clear() {
		this.#items.clear();
	}
	getItem(key: string) {
		return this.#items.get(key) ?? null;
	}
	key(index: number) {
		return [...this.#items.keys()][index] ?? null;
	}
	removeItem(key: string) {
		this.#items.delete(key);
	}
	setItem(key: string, value: string) {
		this.#items.set(key, value);
	}
	keys() {
		return [...this.#items.keys()].sort();
	}
	entries() {
		return Object.fromEntries(
			[...this.#items.entries()].sort(([a], [b]) => a.localeCompare(b)),
		);
	}
}

function token(payload: Record<string, unknown>): string {
	const part = (value: unknown) =>
		btoa(JSON.stringify(value))
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
	return `${part({ alg: "HS256" })}.${part(payload)}.signature`;
}

const P1 = "https://p1.example.com";
const P2 = "https://p2.example.com";
const ownToken = token({ iss: `${P1}/auth/v1`, sub: "u1" });
const foreignToken = token({ iss: `${P2}/auth/v1`, sub: "u1" });

describe("the system id and its keys", () => {
	it.each([
		[undefined, "default"],
		["", "default"],
		["p1", "p1"],
		[" p2 ", "p2"],
		["P1", "default"],
		["a".repeat(17), "default"],
		["p1.evil", "default"],
	])("VITE_SYSTEM_ID %o names system %s", (value, id) => {
		expect(systemIdOf(value)).toBe(id);
	});

	it("names each key after the system and the brand", () => {
		expect(counterKeys("p2", "brand-3")).toEqual({
			auth: "fnb-counter-auth.p2.brand-3",
			member: "fnb-counter-member.p2.brand-3",
			store: "fnb-counter-store.p2.brand-3",
			settled: "fnb-counter-keys.p2.brand-3",
			login: "fnb-counter-login.p2.brand-3",
		});
	});

	it("still knows the names of before the brand, which every counter of a system shared", () => {
		expect(systemKeys("p2")).toEqual({
			auth: "fnb-counter-auth.p2",
			member: "fnb-counter-member.p2",
			store: "fnb-counter-store.p2",
		});
	});

	// decision table: same or another system x same or another brand; only the same pair shares a name
	it.each([
		["the same system and brand", "p1", "brand-1", true],
		["another brand of the system", "p1", "brand-2", false],
		["a brand whose key begins the same", "p1", "brand-10", false],
		["the same brand on another system", "p2", "brand-1", false],
		["another system and brand", "p2", "brand-2", false],
	])("%s: shares its names %s", (_, system, brand, shared) => {
		const mine = counterKeys("p1", "brand-1");
		const theirs = counterKeys(system, brand);
		// with the two names supabase-js derives from the session's
		const names = (keys: SavedKeys) => [
			keys.auth,
			`${keys.auth}-user`,
			`${keys.auth}-code-verifier`,
			keys.member,
			keys.store,
		];
		const met = names(mine).filter((name) => names(theirs).includes(name));
		expect(met.length > 0).toBe(shared);
		if (!shared) {
			// and none is a name of before either
			const before = [...names(systemKeys("p1")), ...names(LEGACY_KEYS)];
			expect(names(theirs).filter((name) => before.includes(name))).toEqual([]);
		}
	});

	it("reads the build's system and brand into the environment", () => {
		const environment = counterEnvironment(
			{
				VITE_SUPABASE_URL: P1,
				VITE_SUPABASE_PUBLISHABLE_KEY: "k",
				VITE_SYSTEM_ID: "p1",
				VITE_BRAND_KEY: "brand-2",
			},
			"brand-1",
		);
		expect(environment?.systemId).toBe("p1");
		expect(environment?.brand).toBe("brand-2");
	});
});

describe("the member a counter saved", () => {
	const owner = { systemId: "p1", brand: "brand-1" };
	const key = counterKeys("p1", "brand-1").member;
	const member = { display_name: "Nhân viên mẫu", role: "staff" };
	const read = (raw: string) => {
		const storage = new MemoryStorage();
		storage.setItem(key, raw);
		return savedMember(storage, key, owner);
	};

	it("is read back by the counter of the same system and brand", () => {
		expect(read(memberValue(owner, member, "u1"))).toEqual({
			member,
			userId: "u1",
		});
	});

	// decision table: the system and the brand the value names against the counter's own
	it.each([
		["another brand", { systemId: "p1", brand: "brand-2" }],
		["another system", { systemId: "p2", brand: "brand-1" }],
		["another system and brand", { systemId: "p2", brand: "brand-2" }],
	])("reads as nothing saved when %s saved it", (_, other) => {
		expect(read(memberValue(other, member, "u1"))).toBeNull();
	});

	// error guessing (security): what a value of before or a forged one looks like
	it.each([
		["a value of before, with neither name", { member, userId: "u1" }],
		["a value with the brand only", { member, userId: "u1", brand: "brand-1" }],
		["a value with the system only", { member, userId: "u1", system: "p1" }],
		[
			"names of another type",
			{ member, userId: "u1", system: ["p1"], brand: { key: "brand-1" } },
		],
		["no member", { userId: "u1", system: "p1", brand: "brand-1" }],
		[
			"a null member",
			{ member: null, userId: "u1", system: "p1", brand: "brand-1" },
		],
		["no user", { member, system: "p1", brand: "brand-1" }],
		["a list", [member]],
		["null", null],
	])("reads %s as nothing saved", (_, value) => {
		expect(read(JSON.stringify(value))).toBeNull();
	});

	it("reads text that is not JSON, a missing key and a storage that throws as nothing saved", () => {
		expect(read("not json")).toBeNull();
		expect(savedMember(new MemoryStorage(), key, owner)).toBeNull();
		const broken = {
			getItem() {
				throw new Error("storage refused");
			},
		};
		expect(savedMember(broken, key, owner)).toBeNull();
	});
});

/** A cache storage that holds the given caches (name to the addresses kept in it). */
function cachesOf(
	held: Readonly<Record<string, readonly string[]>>,
): Pick<CacheStorage, "keys" | "open"> {
	return {
		keys: async () => Object.keys(held),
		open: async (name: string) =>
			({
				keys: async () =>
					(held[name] ?? []).map((url) => ({ url }) as unknown as Request),
			}) as unknown as Cache,
	};
}

describe("the counters a device installed on the origin", () => {
	const ORIGIN = "https://shops.example.com";
	const shell = (folder: string) =>
		["", "index.html", "manifest.webmanifest", "icon.svg"].map(
			(name) => `${ORIGIN}${folder}${name}`,
		);

	it("reads one counter from the shell its worker keeps", async () => {
		await expect(
			installedCounterFolders(
				cachesOf({
					"fnb-counter-shell-v1": [
						...shell("/shop-a-quay/"),
						`${ORIGIN}/shop-a-quay/assets/index-abc.js`,
					],
				}),
			),
		).resolves.toEqual(["/shop-a-quay/"]);
	});

	it("reads every counter of the origin, across the family's caches, each once", async () => {
		await expect(
			installedCounterFolders(
				cachesOf({
					"fnb-counter-shell-v1": [
						...shell("/shop-b-quay/"),
						...shell("/shop-a-quay/"),
					],
					"fnb-counter-shell-v0": [...shell("/"), ...shell("/shop-a-quay/")],
				}),
			),
		).resolves.toEqual(["/", "/shop-a-quay/", "/shop-b-quay/"]);
	});

	// equivalence partitioning: what is not a counter's shell page
	it("leaves out the caches of another app and files that are not the shell page", async () => {
		await expect(
			installedCounterFolders(
				cachesOf({
					"manager-shell-v1": shell("/"),
					"fnb-counter-shell-v1": [
						`${ORIGIN}/shop-a-quay/`,
						`${ORIGIN}/shop-a-quay/assets/index.html.js`,
						`${ORIGIN}/shop-a-quay/myindex.html`,
						"not an address",
					],
				}),
			),
		).resolves.toEqual([]);
	});

	it("answers null, not an empty list, when the device has no record to read", async () => {
		await expect(installedCounterFolders(undefined)).resolves.toBeNull();
		await expect(
			installedCounterFolders({
				keys: async () => {
					throw new Error("refused");
				},
				open: async () => {
					throw new Error("refused");
				},
			}),
		).resolves.toBeNull();
	});

	// boundary values: an answer one millisecond inside the limit, and none at the limit
	it("waits for the device only so long: without an answer at the limit it has no record to read", async () => {
		vi.useFakeTimers();
		try {
			let answer: readonly string[] | null | undefined;
			void installedCounterFolders({
				keys: () => new Promise<string[]>(() => undefined),
				open: async () => {
					throw new Error("never reached");
				},
			}).then((folders) => {
				answer = folders;
			});
			await vi.advanceTimersByTimeAsync(DEVICE_ANSWER_MS - 1);
			expect(answer).toBeUndefined();
			await vi.advanceTimersByTimeAsync(1);
			expect(answer).toBeNull();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("takes an answer that comes just inside the limit, and leaves no timer behind", async () => {
		vi.useFakeTimers();
		try {
			const slow = {
				...cachesOf({ "fnb-counter-shell-v1": shell("/shop-a-quay/") }),
				keys: () =>
					new Promise<string[]>((resolve) => {
						setTimeout(() => resolve(["fnb-counter-shell-v1"]), 99);
					}),
			};
			const asked = installedCounterFolders(slow, 100);
			await vi.advanceTimersByTimeAsync(99);
			await expect(asked).resolves.toEqual(["/shop-a-quay/"]);
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("a cache that opens and then never lists its files is no record either", async () => {
		vi.useFakeTimers();
		try {
			const asked = installedCounterFolders(
				{
					keys: async () => ["fnb-counter-shell-v1"],
					open: async () =>
						({
							keys: () => new Promise<Request[]>(() => undefined),
						}) as unknown as Cache,
				},
				50,
			);
			await vi.advanceTimersByTimeAsync(50);
			await expect(asked).resolves.toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("the keys of before, settled once", () => {
	const FOLDER = "/shop-a-quay/";
	const OTHER = "/shop-b-quay/";
	const build: CounterBuild = {
		systemId: "p1",
		brand: "brand-1",
		issuer: issuerOf(P1),
		folder: FOLDER,
	};
	const keys = counterKeys("p1", "brand-1");
	const member = { display_name: "Nhân viên mẫu", role: "staff" };
	const save = (storage: MemoryStorage, names: SavedKeys, access: string) => {
		storage.setItem(names.auth, JSON.stringify({ access_token: access }));
		storage.setItem(`${names.auth}-user`, "{}");
		storage.setItem(names.member, JSON.stringify({ member, userId: "u1" }));
		storage.setItem(names.store, "s1");
		storage.setItem("fnb-counter-lang", "vi");
	};
	const shows =
		(folders: readonly string[] | null) =>
		async (): Promise<readonly string[] | null> =>
			folders;
	/** What a build leaves under its settled key: its decision, its folder, and whether it was new to the device. */
	const settled = (
		outcome: KeysOfBefore,
		folders: readonly string[] | null,
		folder = FOLDER,
	) =>
		JSON.stringify({
			keys: outcome,
			folder,
			fresh: folders !== null && !folders.includes(folder),
		});

	// decision table: which names hold the session x who issued it x the counters the device shows on the origin.
	// Only a session of this system on a device that shows this counter alone is taken over.
	const BEFORE = { system: systemKeys("p1"), first: LEGACY_KEYS } as const;
	it.each<
		[
			string,
			keyof typeof BEFORE,
			string,
			readonly string[] | null,
			KeysOfBefore,
		]
	>([
		[
			"the system's names, this counter alone",
			"system",
			ownToken,
			[FOLDER],
			"moved",
		],
		[
			"the first builds' names, this counter alone",
			"first",
			ownToken,
			[FOLDER],
			"moved",
		],
		[
			"the system's names, another counter beside this one",
			"system",
			ownToken,
			[FOLDER, OTHER],
			"shared",
		],
		[
			"the first builds' names, another counter beside this one",
			"first",
			ownToken,
			[FOLDER, OTHER],
			"shared",
		],
		[
			"the system's names, only another counter",
			"system",
			ownToken,
			[OTHER],
			"shared",
		],
		[
			"the system's names, a folder that only begins the same",
			"system",
			ownToken,
			[`${FOLDER}x/`],
			"shared",
		],
		[
			"the system's names, no counter installed",
			"system",
			ownToken,
			[],
			"shared",
		],
		[
			"the system's names, no record on the device",
			"system",
			ownToken,
			null,
			"shared",
		],
		[
			"the system's names, a session of another system",
			"system",
			foreignToken,
			[FOLDER],
			"none",
		],
		[
			"the first builds' names, a session of another system",
			"first",
			foreignToken,
			[FOLDER],
			"none",
		],
		[
			"the system's names, a session that is not a token",
			"system",
			"not-a-token",
			[FOLDER],
			"none",
		],
	])("%s: %s", async (_, names, access, folders, outcome) => {
		const storage = new MemoryStorage();
		save(storage, BEFORE[names], access);
		const saved = storage.entries();
		await expect(
			adoptKeysOfBefore(storage, build, shows(folders)),
		).resolves.toBe(outcome);
		if (outcome === "moved") {
			expect(storage.entries()).toEqual({
				"fnb-counter-auth.p1.brand-1": JSON.stringify({
					access_token: access,
				}),
				"fnb-counter-auth.p1.brand-1-user": "{}",
				"fnb-counter-keys.p1.brand-1": settled("moved", folders),
				"fnb-counter-lang": "vi",
				"fnb-counter-member.p1.brand-1": JSON.stringify({
					member,
					userId: "u1",
					system: "p1",
					brand: "brand-1",
				}),
				"fnb-counter-store.p1.brand-1": "s1",
			});
			// the member now reads as this counter's own
			expect(savedMember(storage, keys.member, build)).toEqual({
				member,
				userId: "u1",
			});
		} else {
			// nothing of before is changed or removed: it may be another counter's, whose build still reads it
			expect(storage.entries()).toEqual({
				...saved,
				"fnb-counter-keys.p1.brand-1": settled(outcome, folders),
			});
			expect(storage.getItem(keys.auth)).toBeNull();
			expect(savedMember(storage, keys.member, build)).toBeNull();
		}
	});

	it("takes the system's names before the first builds' when both hold a session of this system", async () => {
		const storage = new MemoryStorage();
		save(storage, LEGACY_KEYS, token({ iss: `${P1}/auth/v1`, sub: "old" }));
		save(storage, systemKeys("p1"), ownToken);
		await expect(
			adoptKeysOfBefore(storage, build, shows([FOLDER])),
		).resolves.toBe("moved");
		expect(storage.getItem(keys.auth)).toBe(
			JSON.stringify({ access_token: ownToken }),
		);
		expect(storage.getItem(LEGACY_KEYS.auth)).not.toBeNull();
	});

	it("settles with nothing to take when nothing of this system was saved, or nothing readable", async () => {
		const empty = new MemoryStorage();
		await expect(
			adoptKeysOfBefore(empty, build, shows([FOLDER])),
		).resolves.toBe("none");
		expect(empty.entries()).toEqual({
			"fnb-counter-keys.p1.brand-1": settled("none", [FOLDER]),
		});
		const unreadable = new MemoryStorage();
		unreadable.setItem(systemKeys("p1").auth, "not json");
		await expect(
			adoptKeysOfBefore(unreadable, build, shows([FOLDER])),
		).resolves.toBe("none");
		expect(unreadable.getItem(systemKeys("p1").auth)).toBe("not json");
	});

	// decision table: the counters the device shows beside this one x what each said of itself when it settled.
	// A counter that was new to the device saved nothing under the names of before and is left out of the count.
	const second: CounterBuild = { ...build, brand: "brand-2", folder: OTHER };
	it.each<[string, string | null, KeysOfBefore]>([
		[
			"a counter that was new to the device when it settled",
			settled("none", [FOLDER], OTHER),
			"moved",
		],
		[
			"a counter that was installed before it settled",
			settled("none", [FOLDER, OTHER], OTHER),
			"shared",
		],
		["a counter that has not settled yet", null, "shared"],
		[
			"a counter that settled on a device with no record",
			settled("none", null, OTHER),
			"shared",
		],
		["a settled value that is not readable", "not json", "shared"],
		["a settled value of before this rule", "none", "shared"],
		[
			"a settled value that says new without a folder",
			JSON.stringify({ keys: "none", fresh: true }),
			"shared",
		],
		[
			"a settled value that says new for another folder",
			JSON.stringify({ keys: "none", fresh: true, folder: "/elsewhere/" }),
			"shared",
		],
		[
			"a settled value whose word for new is not true",
			JSON.stringify({ keys: "none", fresh: "true", folder: OTHER }),
			"shared",
		],
	])("beside %s, the keys of before are %s", async (_, said, outcome) => {
		const storage = new MemoryStorage();
		save(storage, systemKeys("p1"), ownToken);
		if (said !== null)
			storage.setItem(counterKeys("p1", "brand-2").settled, said);
		await expect(
			adoptKeysOfBefore(storage, build, shows([FOLDER, OTHER])),
		).resolves.toBe(outcome);
		expect(storage.getItem(keys.auth) !== null).toBe(outcome === "moved");
	});

	it("a new shop's counter opened first on the device does not cost the first shop's till its sign-in", async () => {
		const storage = new MemoryStorage();
		save(storage, systemKeys("p1"), ownToken);
		// the second shop's counter was never on this device: it takes nothing and says it is new here
		await expect(
			adoptKeysOfBefore(storage, second, shows([FOLDER])),
		).resolves.toBe("shared");
		expect(storage.getItem(counterKeys("p1", "brand-2").settled)).toBe(
			settled("shared", [FOLDER], OTHER),
		);
		expect(storage.getItem(counterKeys("p1", "brand-2").auth)).toBeNull();
		// its worker has kept its shell by the time the first shop's till starts
		await expect(
			adoptKeysOfBefore(storage, build, shows([FOLDER, OTHER])),
		).resolves.toBe("moved");
		expect(savedMember(storage, keys.member, build)).not.toBeNull();
	});

	it("a counter that is new to the device never takes the keys of before, whatever the others said", async () => {
		const storage = new MemoryStorage();
		save(storage, systemKeys("p1"), ownToken);
		storage.setItem(
			counterKeys("p1", "brand-2").settled,
			settled("none", [FOLDER], OTHER),
		);
		// this counter's own folder is not among the installed ones
		await expect(
			adoptKeysOfBefore(storage, build, shows([OTHER])),
		).resolves.toBe("shared");
		expect(storage.getItem(keys.auth)).toBeNull();
	});

	it("never overwrites this counter's own session", async () => {
		const storage = new MemoryStorage();
		storage.setItem(keys.auth, "mine");
		save(storage, systemKeys("p1"), ownToken);
		await expect(
			adoptKeysOfBefore(storage, build, shows([FOLDER])),
		).resolves.toBe("own");
		expect(storage.getItem(keys.auth)).toBe("mine");
		expect(storage.getItem(systemKeys("p1").auth)).not.toBeNull();
	});

	it("leaves the keys of before alone when this counter signed in while the device was asked", async () => {
		const storage = new MemoryStorage();
		save(storage, systemKeys("p1"), ownToken);
		await expect(
			adoptKeysOfBefore(storage, build, async () => {
				storage.setItem(keys.auth, "signed in meanwhile");
				return [FOLDER];
			}),
		).resolves.toBe("own");
		expect(storage.getItem(keys.auth)).toBe("signed in meanwhile");
		expect(storage.getItem(systemKeys("p1").auth)).not.toBeNull();
	});

	// state transitions: not settled -> settled by the first start; settled stays settled
	it.each<[string, readonly string[] | null]>([
		["a device that showed another counter", [FOLDER, OTHER]],
		["a device with no record", null],
	])(
		"settles once: after %s, a later start never takes the keys of before",
		async (_, first) => {
			const storage = new MemoryStorage();
			save(storage, systemKeys("p1"), ownToken);
			await expect(
				adoptKeysOfBefore(storage, build, shows(first)),
			).resolves.toBe("shared");
			const asked = vi.fn(shows([FOLDER]));
			await expect(adoptKeysOfBefore(storage, build, asked)).resolves.toBe(
				"settled",
			);
			expect(asked).not.toHaveBeenCalled();
			expect(storage.getItem(keys.auth)).toBeNull();
			expect(storage.getItem(systemKeys("p1").auth)).not.toBeNull();
		},
	);

	it("settles once: a session saved under the names of before after the first start is nobody's to take", async () => {
		const storage = new MemoryStorage();
		await expect(
			adoptKeysOfBefore(storage, build, shows([FOLDER])),
		).resolves.toBe("none");
		// a build of before, of whichever shop, still open on the device, signs in later
		save(storage, systemKeys("p1"), ownToken);
		await expect(
			adoptKeysOfBefore(storage, build, shows([FOLDER])),
		).resolves.toBe("settled");
		expect(storage.getItem(keys.auth)).toBeNull();
	});

	it("settles each brand apart: what one counter decided is not the other's decision", async () => {
		const storage = new MemoryStorage();
		save(storage, systemKeys("p1"), ownToken);
		// both counters were installed before: the second shop's starts first and leaves the keys of before alone
		await expect(
			adoptKeysOfBefore(storage, second, shows([FOLDER, OTHER])),
		).resolves.toBe("shared");
		// the first shop's has still to settle, and decides for itself: the device shows two counters of before
		await expect(
			adoptKeysOfBefore(storage, build, shows([FOLDER, OTHER])),
		).resolves.toBe("shared");
		expect(storage.getItem(keys.auth)).toBeNull();
		expect(storage.getItem(counterKeys("p1", "brand-2").auth)).toBeNull();
		expect(storage.getItem(systemKeys("p1").auth)).not.toBeNull();
	});

	it("moves a session whose member is missing or unreadable without inventing one", async () => {
		for (const raw of [null, "not json", JSON.stringify({ userId: "u1" })]) {
			const storage = new MemoryStorage();
			save(storage, systemKeys("p1"), ownToken);
			if (raw === null) storage.removeItem(systemKeys("p1").member);
			else storage.setItem(systemKeys("p1").member, raw);
			await expect(
				adoptKeysOfBefore(storage, build, shows([FOLDER])),
			).resolves.toBe("moved");
			expect(storage.getItem(keys.auth)).not.toBeNull();
			expect(storage.getItem(keys.member)).toBeNull();
			expect(storage.getItem(systemKeys("p1").member)).toBeNull();
		}
	});

	it("does nothing without a storage, with one that throws, or when the device cannot be asked", async () => {
		await expect(adoptKeysOfBefore(null, build, shows([FOLDER]))).resolves.toBe(
			"unavailable",
		);
		const broken = new MemoryStorage();
		broken.getItem = () => {
			throw new Error("storage refused");
		};
		await expect(
			adoptKeysOfBefore(broken, build, shows([FOLDER])),
		).resolves.toBe("unavailable");
		const storage = new MemoryStorage();
		save(storage, systemKeys("p1"), ownToken);
		const saved = storage.entries();
		await expect(
			adoptKeysOfBefore(storage, build, async () => {
				throw new Error("cache refused");
			}),
		).resolves.toBe("unavailable");
		expect(storage.entries()).toEqual(saved);
	});

	// state transition: not settled when the device is asked, settled by another tab of this counter when it answers
	it("leaves everything to the tab that settled while this one waited for the device", async () => {
		const storage = new MemoryStorage();
		save(storage, systemKeys("p1"), ownToken);
		const saved = storage.entries();
		const byTheOtherTab = settled("shared", [FOLDER, OTHER]);
		await expect(
			adoptKeysOfBefore(storage, build, async () => {
				storage.setItem(keys.settled, byTheOtherTab);
				// what this tab is told would let it take the keys of before over
				return [FOLDER];
			}),
		).resolves.toBe("settled");
		expect(storage.entries()).toEqual({
			...saved,
			[keys.settled]: byTheOtherTab,
		});
	});

	// error guessing: a cache storage that never answers (a start is not held by it; nothing of before is taken)
	it("a device that never answers does not hold the start, and nothing of before is taken", async () => {
		vi.useFakeTimers();
		try {
			const storage = new MemoryStorage();
			save(storage, systemKeys("p1"), ownToken);
			const started = adoptKeysOfBefore(storage, build, () =>
				installedCounterFolders({
					keys: () => new Promise<string[]>(() => undefined),
					open: async () => {
						throw new Error("never reached");
					},
				}),
			);
			await vi.advanceTimersByTimeAsync(DEVICE_ANSWER_MS);
			await expect(started).resolves.toBe("shared");
			expect(storage.getItem(keys.auth)).toBeNull();
			expect(storage.getItem(keys.settled)).toBe(settled("shared", null));
			expect(storage.getItem(systemKeys("p1").auth)).not.toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	describe("a sign-in of before that nobody takes over is not kept for good", () => {
		const otherSettled = counterKeys("p1", "brand-2").settled;
		const BOTH = [FOLDER, OTHER];
		interface Given {
			/** what this build left under its settled key, or null when it has not settled */
			readonly own: string | null;
			/** what the other counter left under its settled key */
			readonly other: string | null;
			readonly folders: readonly string[] | null;
			readonly names?: keyof typeof BEFORE;
			readonly access?: string;
		}
		// decision table: this build settled x the names and the issuer of the session of before x what the device shows
		// x what the other counter said of itself. It is removed only when every counter the device shows has settled.
		it.each<[string, Given, boolean]>([
			[
				"both counters of before have settled",
				{
					own: settled("shared", BOTH),
					other: settled("shared", BOTH, OTHER),
					folders: BOTH,
				},
				true,
			],
			[
				"both have settled, the first builds' names",
				{
					own: settled("shared", BOTH),
					other: settled("shared", BOTH, OTHER),
					folders: BOTH,
					names: "first",
				},
				true,
			],
			[
				"the other counter settled as new to the device",
				{
					own: settled("shared", [OTHER]),
					other: settled("none", [FOLDER], OTHER),
					folders: BOTH,
				},
				true,
			],
			[
				"this counter alone, settled with a session of its own",
				{ own: settled("own", [FOLDER]), other: null, folders: [FOLDER] },
				true,
			],
			[
				"a device that keeps no counter's shell",
				{ own: settled("shared", []), other: null, folders: [] },
				true,
			],
			[
				"the other counter has still to settle",
				{ own: settled("shared", BOTH), other: null, folders: BOTH },
				false,
			],
			[
				"the other counter's settled value is not readable",
				{ own: settled("shared", BOTH), other: "not json", folders: BOTH },
				false,
			],
			[
				"the other counter's settled value names no folder",
				{
					own: settled("shared", BOTH),
					other: JSON.stringify({ keys: "shared", fresh: false }),
					folders: BOTH,
				},
				false,
			],
			[
				"the other counter's settled value names another folder",
				{
					own: settled("shared", BOTH),
					other: settled("shared", BOTH, "/elsewhere/"),
					folders: BOTH,
				},
				false,
			],
			[
				"a third counter on the device has still to settle",
				{
					own: settled("shared", BOTH),
					other: settled("shared", BOTH, OTHER),
					folders: [...BOTH, "/shop-c-quay/"],
				},
				false,
			],
			[
				"this build has not settled yet",
				{ own: null, other: settled("shared", BOTH, OTHER), folders: BOTH },
				false,
			],
			[
				"this build has not settled yet, on a device that does not show it",
				{
					own: null,
					other: settled("shared", [OTHER], OTHER),
					folders: [OTHER],
				},
				false,
			],
			[
				"a device with no record",
				{
					own: settled("shared", null),
					other: settled("shared", null, OTHER),
					folders: null,
				},
				false,
			],
			[
				"a session of another system",
				{
					own: settled("none", BOTH),
					other: settled("none", BOTH, OTHER),
					folders: BOTH,
					access: foreignToken,
				},
				false,
			],
			[
				"a session that is not a token",
				{
					own: settled("none", BOTH),
					other: settled("none", BOTH, OTHER),
					folders: BOTH,
					access: "not-a-token",
				},
				false,
			],
		])("%s", async (_, given, removed) => {
			const storage = new MemoryStorage();
			const names = BEFORE[given.names ?? "system"];
			save(storage, names, given.access ?? ownToken);
			if (given.own !== null) storage.setItem(keys.settled, given.own);
			if (given.other !== null) storage.setItem(otherSettled, given.other);
			const saved = storage.entries();
			await expect(
				forgetKeysOfBefore(storage, build, shows(given.folders)),
			).resolves.toBe(removed);
			if (removed) {
				// the session, the key derived from it, its member and its store are gone, and nothing else is touched
				const left = { ...saved };
				for (const key of [
					names.auth,
					`${names.auth}-user`,
					names.member,
					names.store,
				])
					delete left[key];
				expect(storage.entries()).toEqual(left);
				expect(Object.keys(left)).toContain("fnb-counter-lang");
			} else {
				expect(storage.entries()).toEqual(saved);
			}
		});

		// state transitions: saved, left alone by the first counter that settles, removed when the last one has
		it("the last counter of the device to settle is the one that frees it, and no later start finds it", async () => {
			const storage = new MemoryStorage();
			save(storage, systemKeys("p1"), ownToken);
			await expect(
				adoptKeysOfBefore(storage, second, shows(BOTH)),
			).resolves.toBe("shared");
			await expect(
				forgetKeysOfBefore(storage, second, shows(BOTH)),
			).resolves.toBe(false);
			expect(storage.getItem(systemKeys("p1").auth)).not.toBeNull();
			await expect(
				adoptKeysOfBefore(storage, build, shows(BOTH)),
			).resolves.toBe("shared");
			await expect(
				forgetKeysOfBefore(storage, build, shows(BOTH)),
			).resolves.toBe(true);
			expect(storage.keys()).toEqual([
				"fnb-counter-keys.p1.brand-1",
				"fnb-counter-keys.p1.brand-2",
				"fnb-counter-lang",
			]);
			// with nothing left there is nothing to ask the device for
			const asked = vi.fn(shows(BOTH));
			await expect(forgetKeysOfBefore(storage, second, asked)).resolves.toBe(
				false,
			);
			expect(asked).not.toHaveBeenCalled();
		});

		it("a counter that settled first frees it at a later start, once the other has settled", async () => {
			const storage = new MemoryStorage();
			save(storage, systemKeys("p1"), ownToken);
			storage.setItem(keys.settled, settled("shared", BOTH));
			storage.setItem(otherSettled, settled("shared", BOTH, OTHER));
			await expect(
				adoptKeysOfBefore(storage, build, shows(BOTH)),
			).resolves.toBe("settled");
			await expect(
				forgetKeysOfBefore(storage, build, shows(BOTH)),
			).resolves.toBe(true);
			expect(storage.getItem(systemKeys("p1").auth)).toBeNull();
		});

		it("removes both names of before when each holds a session of this system, and leaves another system's", async () => {
			const storage = new MemoryStorage();
			save(storage, systemKeys("p1"), ownToken);
			save(storage, LEGACY_KEYS, ownToken);
			save(storage, systemKeys("p2"), foreignToken);
			storage.setItem(keys.settled, settled("shared", [FOLDER]));
			await expect(
				forgetKeysOfBefore(storage, build, shows([FOLDER])),
			).resolves.toBe(true);
			expect(storage.keys()).toEqual([
				"fnb-counter-auth.p2",
				"fnb-counter-auth.p2-user",
				"fnb-counter-keys.p1.brand-1",
				"fnb-counter-lang",
				"fnb-counter-member.p2",
				"fnb-counter-store.p2",
			]);
		});

		it("never touches what a counter keeps under its own names", async () => {
			const storage = new MemoryStorage();
			save(storage, systemKeys("p1"), ownToken);
			await expect(
				adoptKeysOfBefore(storage, build, shows([FOLDER])),
			).resolves.toBe("moved");
			const own = storage.entries();
			await expect(
				forgetKeysOfBefore(storage, build, shows([FOLDER])),
			).resolves.toBe(false);
			expect(storage.entries()).toEqual(own);
			// and a later sign-in of before, which nobody is left to take, goes without the counter's own keys
			save(storage, systemKeys("p1"), ownToken);
			await expect(
				forgetKeysOfBefore(storage, build, shows([FOLDER])),
			).resolves.toBe(true);
			expect(storage.entries()).toEqual(own);
		});

		it("removes what is there when the device has answered, not what was there when it was asked", async () => {
			const storage = new MemoryStorage();
			save(storage, systemKeys("p1"), ownToken);
			storage.setItem(keys.settled, settled("shared", [FOLDER]));
			await expect(
				forgetKeysOfBefore(storage, build, async () => {
					storage.removeItem(systemKeys("p1").auth);
					return [FOLDER];
				}),
			).resolves.toBe(false);
			// the member and the store beside a session that is gone are not this build's to judge
			expect(storage.getItem(systemKeys("p1").member)).not.toBeNull();
		});

		it("does nothing without a storage, with one that throws, or when the device cannot be asked", async () => {
			await expect(
				forgetKeysOfBefore(null, build, shows([FOLDER])),
			).resolves.toBe(false);
			const broken = new MemoryStorage();
			broken.getItem = () => {
				throw new Error("storage refused");
			};
			await expect(
				forgetKeysOfBefore(broken, build, shows([FOLDER])),
			).resolves.toBe(false);
			const storage = new MemoryStorage();
			save(storage, systemKeys("p1"), ownToken);
			storage.setItem(keys.settled, settled("shared", [FOLDER]));
			const saved = storage.entries();
			await expect(
				forgetKeysOfBefore(storage, build, async () => {
					throw new Error("cache refused");
				}),
			).resolves.toBe(false);
			expect(storage.entries()).toEqual(saved);
		});
	});

	describe("the sign-in of before of the person who signs out", () => {
		const otherPerson = token({ iss: `${P1}/auth/v1`, sub: "u2" });
		const nobody = token({ iss: `${P1}/auth/v1` });
		// decision table: the names x the issuer of the session of before x the person it says it is
		it.each<[string, keyof typeof BEFORE, string, boolean]>([
			["the same person, the system's names", "system", ownToken, true],
			["the same person, the first builds' names", "first", ownToken, true],
			["another person", "system", otherPerson, false],
			["a session that names no person", "system", nobody, false],
			["the same person at another system", "system", foreignToken, false],
			["a session that is not a token", "first", "not-a-token", false],
		])("%s (%s names): removed %s", (_, names, access, removed) => {
			const storage = new MemoryStorage();
			save(storage, BEFORE[names], access);
			storage.setItem(keys.auth, "this counter's own session");
			const saved = storage.entries();
			expect(forgetSignInOfBefore(storage, build, "u1")).toBe(removed);
			if (removed) {
				expect(storage.keys()).toEqual([
					"fnb-counter-auth.p1.brand-1",
					"fnb-counter-lang",
				]);
			} else {
				expect(storage.entries()).toEqual(saved);
			}
		});

		it("removes the person's session under both names of before, and only theirs", () => {
			const storage = new MemoryStorage();
			save(storage, systemKeys("p1"), ownToken);
			save(storage, LEGACY_KEYS, otherPerson);
			expect(forgetSignInOfBefore(storage, build, "u1")).toBe(true);
			expect(storage.getItem(systemKeys("p1").auth)).toBeNull();
			expect(storage.getItem(LEGACY_KEYS.auth)).not.toBeNull();
			expect(storage.getItem(LEGACY_KEYS.member)).not.toBeNull();
		});

		it("does nothing without a storage or with one that throws", () => {
			expect(forgetSignInOfBefore(null, build, "u1")).toBe(false);
			const broken = new MemoryStorage();
			broken.getItem = () => {
				throw new Error("storage refused");
			};
			expect(forgetSignInOfBefore(broken, build, "u1")).toBe(false);
		});
	});
});

describe("the iss guard of the counter's client", () => {
	const system = { supabaseUrl: P1, publishableKey: "sb_publishable_p1" };
	const call = (url: string, authorization?: string) => {
		const base = vi.fn(async () => new Response("{}"));
		const guarded = guardedFetch(system, base as unknown as typeof fetch);
		const headers =
			authorization === undefined ? {} : { Authorization: authorization };
		return { result: guarded(url, { headers }), base };
	};

	it("reads a token's issuer and nothing from anything else", () => {
		expect(tokenIssuer(ownToken)).toBe(`${P1}/auth/v1`);
		expect(tokenIssuer("a.b")).toBeNull();
		expect(tokenIssuer("a.!!!.c")).toBeNull();
	});

	it.each([
		["the publishable key", `Bearer ${system.publishableKey}`],
		["a token of its own Auth", `Bearer ${ownToken}`],
		["no authorization", undefined],
	])("sends a request to its API with %s", async (_, authorization) => {
		const { result, base } = call(
			`${P1}/rest/v1/rpc/counter_board`,
			authorization,
		);
		await expect(result).resolves.toBeInstanceOf(Response);
		expect(base).toHaveBeenCalledOnce();
	});

	it.each([
		[
			"a forged token of another system",
			`${P1}/rest/v1/rpc/x`,
			`Bearer ${foreignToken}`,
		],
		["another key", `${P1}/rest/v1/rpc/x`, "Bearer someone-else"],
		["another system's address", `${P2}/rest/v1/rpc/x`, `Bearer ${ownToken}`],
		[
			"a look-alike address",
			"https://p1.example.com.evil.test/rest/v1",
			undefined,
		],
	])("refuses %s and sends nothing", async (_, url, authorization) => {
		const { result, base } = call(url, authorization);
		await expect(result).rejects.toBeInstanceOf(ForeignRequestError);
		expect(base).not.toHaveBeenCalled();
	});
});
