import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { createSupabaseRewardsSource } from "./supabase-rewards-source";

// web:unit/rewards-source (regression of C13 and S13, ADR-074 and ADR-075): the reward editor of Cài đặt → Khách hàng
// thân thiết edits a loyalty programme's rewards only. A native brand's offers share public.coupons without a programme
// (S13 manages them on the counter), so the reads and the writes ask for rows with a programme, and a list that holds
// a native offer still loads. Technique: equivalence partitioning of the catalogue's rows (a programme's reward, a
// native offer) and error guessing of a write aimed at a native offer's id.

const TENANT = "33333333-3333-4333-8333-333333333333";
const REWARD = "44444444-4444-4444-8444-444444444444";

interface Recorded {
	readonly table: string;
	readonly calls: [string, unknown[]][];
}

function rewardRow(overrides: Record<string, unknown> = {}) {
	return {
		id: REWARD,
		programme_id: "55555555-5555-4555-8555-555555555555",
		reward_key: "free-drink",
		name: "Ly miễn phí",
		description: null,
		reward_kind: "free_item",
		reward_percent: null,
		reward_amount: null,
		reward_item_external_ids: null,
		excluded_item_external_ids: [],
		cost_stamps: 9,
		cost_points: 0,
		min_bill_amount: "0.00",
		valid_from: null,
		valid_until: null,
		valid_days: 30,
		hold_hours: 24,
		per_member_limit: null,
		store_ids: null,
		status: "active",
		approved_by: null,
		approved_at: "2026-11-01T00:00:00+00:00",
		created_at: "2026-11-01T00:00:00+00:00",
		updated_at: "2026-11-01T00:00:00+00:00",
		updated_by: null,
		...overrides,
	};
}

function fakeClient(rows: () => unknown[]) {
	const log: Recorded[] = [];
	const builder = (table: string) => {
		const recorded: Recorded = { table, calls: [] };
		log.push(recorded);
		const result = Promise.resolve().then(() => ({
			data: table === "coupons" ? rows() : [],
			error: null,
		}));
		const methods: Record<string, unknown> = {};
		const chain = Object.assign(result, methods);
		for (const method of [
			"select",
			"eq",
			"not",
			"is",
			"order",
			"range",
			"update",
			"insert",
		]) {
			methods[method] = (...args: unknown[]) => {
				recorded.calls.push([method, args]);
				return chain;
			};
		}
		Object.assign(chain, methods);
		return chain;
	};
	const client = {
		auth: {
			getUser: async () => ({ data: { user: null }, error: null }),
		},
		from: builder,
	};
	return { client: client as unknown as SupabaseClient, log };
}

const NOT_NATIVE: [string, unknown[]] = ["not", ["programme_id", "is", null]];

describe("the web's reward editor and the native offers", () => {
	it("reads only a programme's rewards", async () => {
		const { client, log } = fakeClient(() => [rewardRow()]);
		const rewards = await createSupabaseRewardsSource(client).rewards(TENANT);
		expect(rewards.map((reward) => reward.name)).toEqual(["Ly miễn phí"]);
		const read = log.find((entry) => entry.table === "coupons");
		expect(read?.calls).toContainEqual(NOT_NATIVE);
		expect(read?.calls).toContainEqual(["eq", ["tenant_id", TENANT]]);
	});

	it("writes a reward's terms and its status only where the row has a programme", async () => {
		const { client, log } = fakeClient(() => [rewardRow()]);
		const source = createSupabaseRewardsSource(client);
		await source.setStatus(TENANT, { id: REWARD, status: "approved" });
		const write = log.find(
			(entry) =>
				entry.table === "coupons" &&
				entry.calls.some(([method]) => method === "update"),
		);
		expect(write?.calls).toContainEqual(["eq", ["id", REWARD]]);
		expect(write?.calls).toContainEqual(NOT_NATIVE);
	});

	it("a write aimed at a native offer's id changes no row and says so", async () => {
		// the server's filter leaves no row to return
		const { client } = fakeClient(() => []);
		await expect(
			createSupabaseRewardsSource(client).setStatus(TENANT, {
				id: REWARD,
				status: "active",
			}),
		).rejects.toThrow();
	});
});
