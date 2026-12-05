import { describe, expect, it } from "vitest";
import {
	DELIVERY_MEMORY_KEY,
	type DeliveryDetails,
	deliveryMemory,
	detailsOfAnotherLogin,
	EMPTY_DELIVERY,
	sessionLogin,
} from "../src/modes/delivery/memory";
import type { PlatformStorage } from "../src/platform/platform";

// Test design (ISTQB) for the delivery details kept on the device, through the Platform's storage port only:
// - security: nothing is written until the customer keeps a delivery; only the one key is ever written; forgetting
//   removes it; a storage that throws leaves an empty form and never throws back;
// - equivalence classes of what the storage holds: nothing, an empty text, malformed JSON, an array, a valid row, a
//   row with fields over their bounds (address 200/201, receiver 60/61, note 100/101) and a zone that is no uuid;
// - decision table for "another login": previous × session × owner.

interface Recorded {
	readonly calls: string[];
	readonly data: Map<string, string>;
	readonly storage: PlatformStorage;
}

function recordingStorage(initial: Record<string, string> = {}): Recorded {
	const data = new Map(Object.entries(initial));
	const calls: string[] = [];
	return {
		calls,
		data,
		storage: {
			getItem(key) {
				calls.push(`get ${key}`);
				return data.get(key) ?? null;
			},
			setItem(key, value) {
				calls.push(`set ${key}`);
				data.set(key, value);
			},
			removeItem(key) {
				calls.push(`remove ${key}`);
				data.delete(key);
			},
		},
	};
}

const ZONE = "77777777-7777-4777-8777-777777777701";
const DETAILS: DeliveryDetails = {
	zone: ZONE,
	address: "12 Đường A, Phường B",
	receiverName: "Khách",
	receiverPhone: "0901234567",
	note: "Gọi trước",
};

describe("the storage port is the only way to the device", () => {
	it("reading never writes; nothing is kept until a delivery is remembered", () => {
		const { calls, storage } = recordingStorage();
		const memory = deliveryMemory(storage);
		expect(memory.remembered()).toBe(false);
		expect(memory.rememberedDelivery()).toEqual(EMPTY_DELIVERY);
		expect(memory.rememberedLogin()).toBeNull();
		expect(calls.every((call) => call.startsWith("get "))).toBe(true);
	});

	it("remembering writes the one key only, with the login; forgetting removes it", () => {
		const { calls, data, storage } = recordingStorage();
		const memory = deliveryMemory(storage);
		memory.remember(DETAILS, "login-1");
		expect([...data.keys()]).toEqual([DELIVERY_MEMORY_KEY]);
		expect(memory.rememberedDelivery()).toEqual(DETAILS);
		expect(memory.rememberedLogin()).toBe("login-1");
		memory.forget();
		expect(data.size).toBe(0);
		const writes = calls.filter((call) => !call.startsWith("get "));
		expect(writes).toEqual([
			`set ${DELIVERY_MEMORY_KEY}`,
			`remove ${DELIVERY_MEMORY_KEY}`,
		]);
	});

	it("without a login the row names none", () => {
		const { data, storage } = recordingStorage();
		deliveryMemory(storage).remember(DETAILS);
		expect(
			JSON.parse(data.get(DELIVERY_MEMORY_KEY) ?? "{}"),
		).not.toHaveProperty("login");
	});

	it("a storage that throws gives an empty form and never throws back", () => {
		const broken: PlatformStorage = {
			getItem: () => {
				throw new Error("storage gone");
			},
			setItem: () => {
				throw new Error("storage full");
			},
			removeItem: () => {
				throw new Error("storage gone");
			},
		};
		const memory = deliveryMemory(broken);
		expect(memory.rememberedDelivery()).toEqual(EMPTY_DELIVERY);
		expect(memory.remembered()).toBe(false);
		expect(() => memory.remember(DETAILS, "login-1")).not.toThrow();
		expect(() => memory.forget()).not.toThrow();
	});
});

describe("what the device holds: equivalence classes", () => {
	it.each([
		["an empty text", ""],
		["malformed JSON", "{not json"],
		["an array", "[1,2]"],
		["a number", "42"],
		["null", "null"],
	])("%s is no memory", (_name, raw) => {
		const { storage } = recordingStorage({ [DELIVERY_MEMORY_KEY]: raw });
		const memory = deliveryMemory(storage);
		expect(memory.remembered()).toBe(false);
		expect(memory.rememberedDelivery()).toEqual(EMPTY_DELIVERY);
	});

	it.each([
		["address", 200, 201],
		["receiverName", 60, 61],
		["note", 100, 101],
	] as const)("%s: %s characters kept, %s dropped", (field, at, over) => {
		const keep = recordingStorage({
			[DELIVERY_MEMORY_KEY]: JSON.stringify({
				...DETAILS,
				[field]: "x".repeat(at),
			}),
		});
		expect(deliveryMemory(keep.storage).rememberedDelivery()[field]).toBe(
			"x".repeat(at),
		);
		const drop = recordingStorage({
			[DELIVERY_MEMORY_KEY]: JSON.stringify({
				...DETAILS,
				[field]: "x".repeat(over),
			}),
		});
		expect(deliveryMemory(drop.storage).rememberedDelivery()[field]).toBe("");
	});

	it("a zone that is no uuid, or fields of the wrong type, are dropped", () => {
		const { storage } = recordingStorage({
			[DELIVERY_MEMORY_KEY]: JSON.stringify({
				zone: "../../etc",
				address: 12,
				receiverName: null,
				receiverPhone: { x: 1 },
				note: ["a"],
			}),
		});
		expect(deliveryMemory(storage).rememberedDelivery()).toEqual(
			EMPTY_DELIVERY,
		);
	});
});

describe("the login the details belong to", () => {
	const token = (claims: object) =>
		`h.${btoa(JSON.stringify(claims)).replace(/=+$/, "")}.s`;

	it.each([
		["a JWT with a subject", token({ sub: "u-1" }), "u-1"],
		["a JWT without a subject", token({ role: "x" }), null],
		["an empty subject", token({ sub: "" }), null],
		["the stand-in's token", "stand-in-token", null],
		["a broken payload", "a.%%%.c", null],
	])("%s", (_name, accessToken, login) => {
		expect(sessionLogin(accessToken)).toBe(login);
	});

	it.each([
		[null, "u-1", null, false],
		[null, "u-1", "u-1", false],
		[null, "u-1", "u-2", true],
		["u-1", "u-1", null, false],
		["u-1", "u-2", null, true],
		["u-1", "u-2", "u-2", true],
	] as const)(
		"previous %s, session %s, owner %s: another login %s",
		(previous, login, owner, another) => {
			expect(detailsOfAnotherLogin(previous, login, owner)).toBe(another);
		},
	);
});
