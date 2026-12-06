import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TAB_POLL_MS, useTableTab } from "./use-table-tab";

// The table's tab is asked every 3 s while the page is on show and not at all while it is hidden (2.5), then at once
// when it is shown again.

const tableOrders = vi.fn(async () => ({
	state: "ok" as const,
	tab: {
		label: "Bàn 5",
		area: null,
		rounds: [],
		total: 0,
		unpaid: 0,
		call: null,
	},
}));

// stable like the real contexts' values (a new object each render would ask again each render)
const ordering = { client: { tableOrders } };
const customer = { recover: () => undefined };
const guest = { store: "s1", table: { token: "tableToken5aaaaaaaaaa" } };
vi.mock("@fnb/ordering", async (original) => ({
	...(await original<typeof import("@fnb/ordering")>()),
	useOrdering: () => ordering,
	useOrderingCustomer: () => customer,
}));
vi.mock("../session/guest-provider", () => ({
	useGuest: () => guest,
}));

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	visibility = "visible";
	Object.defineProperty(document, "visibilityState", {
		configurable: true,
		get: () => visibility,
	});
	tableOrders.mockClear();
});
afterEach(() => {
	vi.useRealTimers();
});

function setVisibility(next: DocumentVisibilityState) {
	visibility = next;
	act(() => {
		document.dispatchEvent(new Event("visibilitychange"));
	});
}

describe("useTableTab", () => {
	it("asks at once, then every 3 s while shown", async () => {
		renderHook(() => useTableTab());
		expect(tableOrders).toHaveBeenCalledTimes(1);
		expect(tableOrders).toHaveBeenCalledWith("s1", "tableToken5aaaaaaaaaa");
		await act(async () => {
			vi.advanceTimersByTime(TAB_POLL_MS * 2);
		});
		expect(tableOrders).toHaveBeenCalledTimes(3);
	});
	it("pauses while the page is hidden and asks at once when shown again", async () => {
		renderHook(() => useTableTab());
		expect(tableOrders).toHaveBeenCalledTimes(1);
		setVisibility("hidden");
		await act(async () => {
			vi.advanceTimersByTime(TAB_POLL_MS * 10);
		});
		expect(tableOrders).toHaveBeenCalledTimes(1);
		setVisibility("visible");
		expect(tableOrders).toHaveBeenCalledTimes(2);
	});
	it("reads the tab", async () => {
		const { result } = renderHook(() => useTableTab());
		await act(async () => {
			await Promise.resolve();
		});
		expect(result.current.state).toMatchObject({
			status: "ready",
			tab: { label: "Bàn 5" },
		});
	});
});
