import { describe, expect, it, vi } from "vitest";
import { counterEnvironment } from "../env";
import {
	counterKeys,
	ForeignRequestError,
	guardedFetch,
	issuerOf,
	LEGACY_KEYS,
	migrateCounterKeys,
	systemIdOf,
	tokenIssuer,
} from "./counter-keys";

// counter:unit/counter-keys (phase 2E, design proposal 1.9, S1 and S11): the counter's keys per system, the one-time
// move of the keys of before (state transitions: nothing saved, a session of this system, of another system, already
// moved), and the iss guard of the counter's client (security: a forged foreign token or another address throws and
// nothing is sent).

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

	it("names each key after the system", () => {
		expect(counterKeys("p2")).toEqual({
			auth: "fnb-counter-auth.p2",
			member: "fnb-counter-member.p2",
			store: "fnb-counter-store.p2",
		});
	});

	it("reads the build's system into the environment", () => {
		expect(
			counterEnvironment(
				{
					VITE_SUPABASE_URL: P1,
					VITE_SUPABASE_PUBLISHABLE_KEY: "k",
					VITE_SYSTEM_ID: "p1",
				},
				"brand-1",
			)?.systemId,
		).toBe("p1");
	});
});

describe("moving the keys of before, once", () => {
	const keys = counterKeys("p1");
	const issuer = issuerOf(P1);
	const legacy = (storage: MemoryStorage, access: string) => {
		storage.setItem(LEGACY_KEYS.auth, JSON.stringify({ access_token: access }));
		storage.setItem(`${LEGACY_KEYS.auth}-user`, "{}");
		storage.setItem(LEGACY_KEYS.member, '{"userId":"u1"}');
		storage.setItem(LEGACY_KEYS.store, "s1");
		storage.setItem("fnb-counter-lang", "vi");
	};

	it("moves a session this system issued, with its member and store, and removes the old keys", () => {
		const storage = new MemoryStorage();
		legacy(storage, ownToken);
		expect(migrateCounterKeys(storage, keys, issuer)).toBe(true);
		expect(storage.keys()).toEqual([
			"fnb-counter-auth.p1",
			"fnb-counter-auth.p1-user",
			"fnb-counter-lang",
			"fnb-counter-member.p1",
			"fnb-counter-store.p1",
		]);
		expect(storage.getItem(keys.store)).toBe("s1");
	});

	it("leaves a session of another system where it is", () => {
		const storage = new MemoryStorage();
		legacy(storage, foreignToken);
		expect(migrateCounterKeys(storage, keys, issuer)).toBe(false);
		expect(storage.getItem(LEGACY_KEYS.auth)).not.toBeNull();
		expect(storage.getItem(keys.auth)).toBeNull();
	});

	it("does nothing when nothing was saved, or the session is not readable", () => {
		const empty = new MemoryStorage();
		expect(migrateCounterKeys(empty, keys, issuer)).toBe(false);
		expect(empty.length).toBe(0);
		const broken = new MemoryStorage();
		broken.setItem(LEGACY_KEYS.auth, "not json");
		expect(migrateCounterKeys(broken, keys, issuer)).toBe(false);
		expect(broken.getItem(LEGACY_KEYS.auth)).toBe("not json");
	});

	it("runs once: this system's own session is never overwritten", () => {
		const storage = new MemoryStorage();
		storage.setItem(keys.auth, "mine");
		legacy(storage, ownToken);
		expect(migrateCounterKeys(storage, keys, issuer)).toBe(false);
		expect(storage.getItem(keys.auth)).toBe("mine");
		expect(migrateCounterKeys(null, keys, issuer)).toBe(false);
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
