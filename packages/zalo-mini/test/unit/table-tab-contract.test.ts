import { describe, expect, it } from "vitest";
import type { RestClient } from "../../src/data/rest-client";
import { readCallAnswer } from "../../src/ordering/contract";
import { createRestOrderingClient } from "../../src/ordering/rest-ordering-client";
import {
	CALL_REASONS,
	callArgs,
	isCallReason,
	readCallReasons,
	readTableTab,
} from "../../src/ordering/table-tab-contract";

// The table's tab and the call reasons (design proposal 2.3, table screens 7 and 8): equivalence partitions of the
// answer (ok, refused, malformed), of a reason (each code, unknown, repeated, not a list) and of the call's arguments
// (with and without a reason: the Mini App's two arguments stay as they were).

const round = {
	order_no: 12,
	status: "preparing",
	payment_status: "unpaid",
	placed_at: "2026-12-06T12:00:00Z",
	total: 240000,
	mine: true,
	lines: [
		{
			item_name: "Ốc hương",
			item_name_en: "Sweet snails",
			size_label: null,
			size_label_en: null,
			quantity: 2,
			options: [{ name: "Xào bơ tỏi", name_en: null }],
		},
	],
};

describe("readTableTab", () => {
	it("reads the rounds, the totals and the open call", () => {
		const answer = readTableTab({
			state: "ok",
			table: { label: "Bàn 5", area: null },
			rounds: [
				round,
				{ ...round, order_no: 13, mine: false, payment_status: "paid" },
			],
			total: 480000,
			unpaid: 240000,
			call: { called_at: "2026-12-06T12:05:00Z", reasons: ["bill", "ice"] },
		});
		expect(answer.state).toBe("ok");
		if (answer.state !== "ok") return;
		expect(answer.tab.label).toBe("Bàn 5");
		expect(
			answer.tab.rounds.map((entry) => [entry.orderNo, entry.mine, entry.paid]),
		).toEqual([
			[12, true, false],
			[13, false, true],
		]);
		expect(answer.tab.rounds[0]?.lines[0]).toEqual({
			itemName: "Ốc hương",
			itemNameEn: "Sweet snails",
			sizeLabel: null,
			sizeLabelEn: null,
			quantity: 2,
			options: [{ name: "Xào bơ tỏi", nameEn: null }],
		});
		expect(answer.tab.total).toBe(480000);
		expect(answer.tab.unpaid).toBe(240000);
		expect(answer.tab.call?.reasons).toEqual(["bill", "ice"]);
	});

	it("reads a table without a call", () => {
		const answer = readTableTab({
			state: "ok",
			table: { label: "Bàn 5", area: "Sân" },
			rounds: [],
			total: 0,
			unpaid: 0,
			call: null,
		});
		expect(answer).toEqual({
			state: "ok",
			tab: {
				label: "Bàn 5",
				area: "Sân",
				rounds: [],
				total: 0,
				unpaid: 0,
				call: null,
			},
		});
	});

	it("reads a refusal with its retry time", () => {
		expect(readTableTab({ state: "refused", refusal: "gate_expired" })).toEqual(
			{
				state: "refused",
				refusal: "gate_expired",
				retryAt: null,
			},
		);
		expect(
			readTableTab({
				state: "refused",
				refusal: "rate_limited",
				retry_at: "2026-12-06T12:15:00Z",
			}),
		).toMatchObject({ retryAt: "2026-12-06T12:15:00Z" });
	});

	it.each([
		["no state", { table: {} }],
		["an unknown state", { state: "maybe" }],
		[
			"a round of an unknown state",
			{
				state: "ok",
				table: { label: "B" },
				rounds: [{ ...round, status: "lost" }],
				total: 0,
				unpaid: 0,
			},
		],
		[
			"a negative total",
			{ state: "ok", table: { label: "B" }, rounds: [], total: -1, unpaid: 0 },
		],
		[
			"a quantity of 0",
			{
				state: "ok",
				table: { label: "B" },
				rounds: [{ ...round, lines: [{ ...round.lines[0], quantity: 0 }] }],
				total: 0,
				unpaid: 0,
			},
		],
	])("refuses %s", (_name, value) => {
		expect(() => readTableTab(value)).toThrow();
	});
});

describe("call reasons", () => {
	it("knows the five reasons, bill first", () => {
		expect(CALL_REASONS).toEqual([
			"bill",
			"ice",
			"clear",
			"tableware",
			"other",
		]);
		for (const reason of CALL_REASONS) expect(isCallReason(reason)).toBe(true);
		expect(isCallReason("beer")).toBe(false);
		expect(isCallReason(null)).toBe(false);
	});

	it("keeps the known reasons of an answer once each, in order", () => {
		expect(readCallReasons(["ice", "beer", "bill", "ice"])).toEqual([
			"ice",
			"bill",
		]);
		expect(readCallReasons(undefined)).toEqual([]);
		expect(readCallReasons("bill")).toEqual([]);
	});

	it("reads a call's reasons, and none from a server without them", () => {
		expect(
			readCallAnswer({
				state: "calling",
				called_at: "2026-12-06T12:00:00Z",
				reasons: ["bill"],
				replayed: false,
			}),
		).toEqual({
			state: "calling",
			calledAt: "2026-12-06T12:00:00Z",
			reasons: ["bill"],
			replayed: false,
		});
		expect(
			readCallAnswer({
				state: "calling",
				called_at: "2026-12-06T12:00:00Z",
				replayed: true,
			}),
		).toMatchObject({ reasons: [] });
	});

	it("sends a reason only when there is one (the Mini App's call keeps its two arguments)", () => {
		expect(callArgs("s1", "tok", null)).toEqual({
			p_store_code: "s1",
			p_table_token: "tok",
		});
		expect(callArgs("s1", "tok", "bill")).toEqual({
			p_store_code: "s1",
			p_table_token: "tok",
			p_reason: "bill",
		});
	});

	it("calls the RPCs with those arguments", async () => {
		const calls: [string, unknown][] = [];
		const rest = {
			rpc: async (name: string, args: unknown) => {
				calls.push([name, args]);
				return name === "customer_table_orders"
					? { state: "refused", refusal: "table_unknown" }
					: {
							state: "calling",
							called_at: "2026-12-06T12:00:00Z",
							reasons: ["ice"],
							replayed: false,
						};
			},
		} as unknown as RestClient;
		const client = createRestOrderingClient(rest);
		await client.callStaff("s1", "tok");
		await client.callStaff("s1", "tok", "ice");
		await client.tableOrders("s1", "tok");
		expect(calls).toEqual([
			["customer_call_staff", { p_store_code: "s1", p_table_token: "tok" }],
			[
				"customer_call_staff",
				{ p_store_code: "s1", p_table_token: "tok", p_reason: "ice" },
			],
			["customer_table_orders", { p_store_code: "s1", p_table_token: "tok" }],
		]);
	});
});
