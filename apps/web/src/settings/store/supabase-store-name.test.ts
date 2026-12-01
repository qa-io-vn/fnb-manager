import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { reportNamesFor } from "../../data/names";
import { createFakeRest } from "../../data/testing/fake-rest";
import { STORE_NAME_REFUSED } from "../display-name";
import { SettingsWriteError } from "../source";
import { createSupabaseSettingsSource } from "../supabase-settings-source";
import {
	STORE_NAME_FUNCTION,
	saveStoreName,
	storeNameErrorOf,
} from "./supabase-store-name";

// web:unit/supabase-store-name (ADR-081): one call of owner_set_store_name from Cài đặt → Cửa hàng.
// Techniques: equivalence partitions of the answer (saved, unchanged, cleared, malformed) and a decision table of the
// server's refusals (22023 → invalid named STORE_NAME_REFUSED, 42501 → forbidden, a network failure, another code);
// the call by POST with the store and the name in the body.

const STORE = "55555555-5555-4555-8555-000000000001";

function answer(state: string, displayName: string | null) {
	return {
		state,
		store: {
			id: STORE,
			name: displayName ?? "Cửa hàng mẫu 1",
			pos_name: "Cửa hàng mẫu 1",
			display_name: displayName,
		},
	};
}

describe("saveStoreName", () => {
	it("sets a name by POST with the store and the name in the body, and reads the names back", async () => {
		const rest = createFakeRest(
			{},
			{ [STORE_NAME_FUNCTION]: () => ({ data: answer("saved", "Tên mới") }) },
		);
		expect(await saveStoreName(rest.client, STORE, "Tên mới")).toEqual({
			state: "saved",
			storeId: STORE,
			name: "Tên mới",
			posName: "Cửa hàng mẫu 1",
			displayName: "Tên mới",
		});
		const call = rest.requests[0];
		expect(call?.method).toBe("POST");
		expect(JSON.parse(call?.body ?? "{}")).toEqual({
			p_store: STORE,
			p_name: "Tên mới",
		});
	});

	it.each([
		["cleared", "saved", null],
		["unchanged", "unchanged", "Tên mới"],
	])("reads %s", async (_case, state, displayName) => {
		const rest = createFakeRest(
			{},
			{
				[STORE_NAME_FUNCTION]: () => ({ data: answer(state, displayName) }),
			},
		);
		const saved = await saveStoreName(rest.client, STORE, displayName);
		expect(saved.state).toBe(state);
		expect(saved.displayName).toBe(displayName);
		expect(saved.name).toBe(displayName ?? "Cửa hàng mẫu 1");
	});

	it.each([
		["22023", "invalid", STORE_NAME_REFUSED],
		["42501", "forbidden", null],
	])("reads the server's %s as %s", async (code, expected, constraint) => {
		const rest = createFakeRest(
			{},
			{
				[STORE_NAME_FUNCTION]: () => ({
					error: { status: code === "42501" ? 403 : 400, code },
				}),
			},
		);
		const error = await saveStoreName(rest.client, STORE, "x").catch(
			(caught: unknown) => caught,
		);
		expect(error).toBeInstanceOf(SettingsWriteError);
		expect((error as SettingsWriteError).code).toBe(expected);
		expect((error as SettingsWriteError).constraint).toBe(constraint);
	});

	it("reads a malformed answer as invalid", async () => {
		const rest = createFakeRest(
			{},
			{ [STORE_NAME_FUNCTION]: () => ({ data: { state: "saved" } }) },
		);
		await expect(saveStoreName(rest.client, STORE, "x")).rejects.toMatchObject({
			code: "invalid",
		});
	});

	it("reads a call that never reached the server as a network failure", async () => {
		const client = {
			rpc: () => Promise.reject(new TypeError("Failed to fetch")),
		} as unknown as SupabaseClient;
		await expect(saveStoreName(client, STORE, "x")).rejects.toMatchObject({
			code: "network",
		});
	});
});

describe("storeNameErrorOf", () => {
	it.each([
		[{ code: "22023", message: "bad name" }, "invalid", STORE_NAME_REFUSED],
		[{ code: "42501", message: "not an owner" }, "forbidden", null],
		[{ code: "", message: "offline" }, "network", null],
	])("maps %j", (failure, code, constraint) => {
		const error = storeNameErrorOf(failure);
		expect(error.code).toBe(code);
		expect(error.constraint).toBe(constraint);
	});
});

// After a save the report rows, Hôm nay and the exports read the store's names again at once (the five-minute cache
// of the names is dropped), so the new name shows without waiting. Technique: state transition of the cache.
describe("the settings source's updateStoreName", () => {
	it("drops the cached names, so the next report reads the new name", async () => {
		const stores = [
			{
				id: STORE,
				tenant_id: "33333333-3333-4333-8333-333333333333",
				pos_account_id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
				name: "Cửa hàng mẫu 1",
				display_name: null as string | null,
			},
		];
		const rest = createFakeRest(
			{ stores },
			{
				[STORE_NAME_FUNCTION]: () => {
					(stores[0] as { display_name: string | null }).display_name =
						"Tên mới";
					return { data: answer("saved", "Tên mới") };
				},
			},
		);
		const names = reportNamesFor(rest.client);
		expect((await names.book([STORE], { stores: true })).storeName(STORE)).toBe(
			"Cửa hàng mẫu 1",
		);
		await createSupabaseSettingsSource(rest.client).updateStoreName(
			"33333333-3333-4333-8333-333333333333",
			STORE,
			"Tên mới",
		);
		expect((await names.book([STORE], { stores: true })).storeName(STORE)).toBe(
			"Tên mới",
		);
	});
});
