import { orderStore } from "@fnb/ordering";
import { describe, expect, it } from "vitest";

// Unit tests of the store whose number C06's "Gọi cho quán" offers for a delivery (C11), by the name the order history
// gives the order's store (customer_order names no store):
// - decision table: the brand's stores (one, several, two of the same name) x the order's store name (unknown yet, one
//   of the brand's, another store's) → the store, or none;
// - security: a store the customer linked later never lends its number to another store's order; where it is not sure
//   which store the order is of, no number is offered at all.

interface Store {
	readonly code: string;
	readonly name: string;
}

const ONE: Store = { code: "mau-1", name: "Cửa hàng Mẫu 1" };
const TWO: Store = { code: "mau-2", name: "Cửa hàng Mẫu 2" };
const TWIN: Store = { code: "mau-3", name: "Cửa hàng Mẫu 1" };

describe("the store of an order (C06's Gọi cho quán)", () => {
	it.each([
		// stores, the order's store name → the store
		["one store, its order", [ONE], "Cửa hàng Mẫu 1", ONE],
		["one store, the order's store not read yet", [ONE], null, ONE],
		[
			"one store, an order of a store it does not list",
			[ONE],
			"Cửa hàng Khác",
			null,
		],
		[
			"several stores, an order of the first",
			[ONE, TWO],
			"Cửa hàng Mẫu 1",
			ONE,
		],
		[
			"several stores, an order of the second",
			[ONE, TWO],
			"Cửa hàng Mẫu 2",
			TWO,
		],
		["several stores, the order's store not read yet", [ONE, TWO], null, null],
		[
			"several stores, a store they do not list",
			[ONE, TWO],
			"Cửa hàng Khác",
			null,
		],
		["two stores of the same name", [ONE, TWIN], "Cửa hàng Mẫu 1", null],
		["no store read", [], "Cửa hàng Mẫu 1", null],
		["no store read, nothing known", [], null, null],
	] as const)("%s", (_case, stores, name, store) => {
		expect(orderStore(stores, name)).toBe(store);
	});

	it("never answers the linked store for another store's order", () => {
		// the customer linked the first store later; the order is the second's
		expect(orderStore([ONE, TWO], TWO.name)).not.toBe(ONE);
		// the name must match exactly: no prefix, no case folding
		expect(orderStore([ONE, TWO], "Cửa hàng Mẫu")).toBeNull();
		expect(orderStore([ONE, TWO], "cửa hàng mẫu 2")).toBeNull();
	});
});
