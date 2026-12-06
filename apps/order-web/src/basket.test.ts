import type { Cart, NewLine } from "@fnb/ordering";
import type { PlaceRequest } from "@fnb/zalo-mini/ordering";
import { describe, expect, it, vi } from "vitest";
import {
	CART_KEY,
	PENDING_KEY,
	readBasket,
	readLine,
	requestFor,
	saveBasket,
	spendRequest,
} from "./basket";
import { prefixedStorage } from "./storage";

const LINE: NewLine = {
	itemId: "item-1",
	itemName: "Cà phê sữa",
	sizeId: "size-1",
	sizeLabel: null,
	unitPrice: 29000,
	options: [
		{ id: "opt-1", name: "Thêm shot", groupName: "Thêm", price: 10000 },
	],
	quantity: 2,
	note: null,
	countsForStamps: true,
};

function tab() {
	window.sessionStorage.clear();
	return prefixedStorage("brand-1", window.sessionStorage);
}

function cart(lines: readonly NewLine[], store: string | null = "s1"): Cart {
	return {
		store,
		lines: lines.map((line, index) => ({ ...line, key: `k${index}` })),
	} as unknown as Cart;
}

describe("readLine", () => {
	it("reads a well-formed line", () => {
		expect(readLine(LINE)).toEqual(LINE);
	});
	it.each([
		["quantity 0", { ...LINE, quantity: 0 }],
		["quantity 21", { ...LINE, quantity: 21 }],
		["quantity 1.5", { ...LINE, quantity: 1.5 }],
		["a negative price", { ...LINE, unitPrice: -1 }],
		["a note of 101", { ...LINE, note: "n".repeat(101) }],
		["no item id", { ...LINE, itemId: "" }],
		[
			"an option without a price",
			{ ...LINE, options: [{ id: "o", name: "x", groupName: "g" }] },
		],
		[
			"21 options",
			{ ...LINE, options: Array.from({ length: 21 }, () => LINE.options[0]) },
		],
		["not an object", "line"],
	])("drops %s", (_name, value) => {
		expect(readLine(value)).toBeNull();
	});
	it("takes the boundaries: quantity 1 and 20, a note of 100", () => {
		expect(readLine({ ...LINE, quantity: 1 })).not.toBeNull();
		expect(
			readLine({ ...LINE, quantity: 20, note: "n".repeat(100) }),
		).not.toBeNull();
	});
});

describe("the basket in the tab", () => {
	it("round-trips for its store only", () => {
		const storage = tab();
		saveBasket(storage, cart([LINE]));
		expect(readBasket(storage, "s1")).toEqual({ store: "s1", lines: [LINE] });
		expect(readBasket(storage, "s2")).toBeNull();
		expect(
			window.sessionStorage.getItem(`fnb.order.brand-1.${CART_KEY}`),
		).not.toBeNull();
	});
	it("an empty basket removes the key", () => {
		const storage = tab();
		saveBasket(storage, cart([LINE]));
		saveBasket(storage, cart([]));
		expect(storage.getItem(CART_KEY)).toBeNull();
	});
	it("a tampered basket is dropped whole", () => {
		const storage = tab();
		storage.setItem(
			CART_KEY,
			JSON.stringify({ store: "s1", lines: [LINE, { ...LINE, quantity: 99 }] }),
		);
		expect(readBasket(storage, "s1")).toBeNull();
		storage.setItem(CART_KEY, "{oops");
		expect(readBasket(storage, "s1")).toBeNull();
	});
});

describe("requestFor", () => {
	const build = (id: string) =>
		({ request_id: id, store: "s1" }) as unknown as PlaceRequest;
	it("the same basket keeps its request_id across retries and reloads", () => {
		const storage = tab();
		const makeId = vi
			.fn()
			.mockReturnValueOnce("id-1")
			.mockReturnValueOnce("id-2");
		const first = requestFor(storage, "sig-a", build, makeId);
		const again = requestFor(
			prefixedStorage("brand-1", window.sessionStorage),
			"sig-a",
			build,
			makeId,
		);
		expect(first.request_id).toBe("id-1");
		expect(again.request_id).toBe("id-1");
		expect(makeId).toHaveBeenCalledTimes(1);
	});
	it("another basket makes a new request", () => {
		const storage = tab();
		requestFor(storage, "sig-a", build, () => "id-1");
		expect(requestFor(storage, "sig-b", build, () => "id-2").request_id).toBe(
			"id-2",
		);
	});
	it("an answer spends it: the next tap makes a new one", () => {
		const storage = tab();
		requestFor(storage, "sig-a", build, () => "id-1");
		spendRequest(storage);
		expect(storage.getItem(PENDING_KEY)).toBeNull();
		expect(requestFor(storage, "sig-a", build, () => "id-3").request_id).toBe(
			"id-3",
		);
	});
	it("a malformed pending request is replaced", () => {
		const storage = tab();
		storage.setItem(
			PENDING_KEY,
			JSON.stringify({ signature: "sig-a", request: {} }),
		);
		expect(requestFor(storage, "sig-a", build, () => "id-4").request_id).toBe(
			"id-4",
		);
	});
});

describe("requestFor at a table", () => {
	it("the same basket at the same table keeps its request_id; at another table it is a new round", () => {
		const storage = prefixedStorage("brand-3", window.sessionStorage);
		const build = (requestId: string) =>
			({ request_id: requestId }) as unknown as PlaceRequest;
		const at = (token: string) =>
			JSON.stringify({
				lines: [],
				store: "s1",
				type: "table",
				payment: "counter",
				table: token,
			});
		expect(
			requestFor(storage, at("tok-5"), build, () => "id-1").request_id,
		).toBe("id-1");
		expect(
			requestFor(storage, at("tok-5"), build, () => "id-2").request_id,
		).toBe("id-1");
		expect(
			requestFor(storage, at("tok-6"), build, () => "id-3").request_id,
		).toBe("id-3");
	});
});
