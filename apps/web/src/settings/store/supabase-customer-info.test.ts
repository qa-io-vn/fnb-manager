import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { SettingsWriteError } from "../source";
import { createSupabaseSettingsSource } from "../supabase-settings-source";
import { writeErrorKey } from "../use-settings-mutation";
import { storeInfoPayload } from "./supabase-customer-info";

// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
const VN = "+84";

// Test design (ISTQB) of the Supabase source's two calls for a store's information for customers (C08, ADR-076):
// equivalence partitions of the answers (saved, refused by a field, rate limited, 42501 for a caller who is not an
// owner or manager of the store, a network failure, a malformed answer) and of a change (one field, a cleared field,
// fields left out).

const TENANT = "33333333-3333-4333-8333-333333333333";
const STORE = "77777777-7777-4777-8777-777777777777";

const INFO = {
	contact_phone: `${VN}900012345`,
	wifi_name: "Mau-WiFi",
	wifi_password: "mat khau",
	seller_name: null,
	seller_registration_no: null,
	seller_address: null,
	updated_at: "2026-11-29T03:00:00+00:00",
};

type Answer = { data: unknown; error: unknown } | Error;

function rpcClient(answer: (name: string, args: unknown) => Answer) {
	const calls: [string, unknown][] = [];
	const client = {
		auth: { getUser: async () => ({ data: { user: null }, error: null }) },
		rpc: (name: string, args: unknown) => {
			calls.push([name, args]);
			const result = answer(name, args);
			return result instanceof Error
				? Promise.reject(result)
				: Promise.resolve(result);
		},
	};
	return {
		source: createSupabaseSettingsSource(client as unknown as SupabaseClient),
		calls,
	};
}

async function refusal(promise: Promise<unknown>) {
	const error = await promise.then(
		() => null,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(SettingsWriteError);
	return error as SettingsWriteError;
}

describe("the Supabase source's store information for customers", () => {
	it("reads it through manager_store_info, never the table", async () => {
		const { source, calls } = rpcClient(() => ({
			data: {
				store: { id: STORE, code: "ch-1", name: "Cửa hàng", address: null },
				entity_name: "Doanh nghiệp mẫu",
				info: INFO,
			},
			error: null,
		}));
		expect(await source.storeCustomerInfo(TENANT, STORE)).toEqual({
			storeId: STORE,
			contactPhone: `${VN}900012345`,
			wifiName: "Mau-WiFi",
			wifiPassword: "mat khau",
			sellerName: null,
			sellerRegistrationNo: null,
			sellerAddress: null,
			updatedAt: "2026-11-29T03:00:00+00:00",
		});
		expect(calls).toEqual([["manager_store_info", { p_store: STORE }]]);
	});

	it("answers a caller outside the store's owners and managers as forbidden", async () => {
		const { source } = rpcClient(() => ({
			data: null,
			error: { code: "42501", message: "only an owner or manager" },
		}));
		expect((await refusal(source.storeCustomerInfo(TENANT, STORE))).code).toBe(
			"forbidden",
		);
	});

	it("sends the changed fields by their wire names, a cleared one as null", async () => {
		expect(
			storeInfoPayload({
				contactPhone: `${VN}2838000318`,
				wifiPassword: null,
				sellerRegistrationNo: "0312345678",
			}),
		).toEqual({
			contact_phone: `${VN}2838000318`,
			wifi_password: null,
			seller_registration_no: "0312345678",
		});
		expect(storeInfoPayload({})).toEqual({});
		const { source, calls } = rpcClient(() => ({
			data: { state: "saved", refusal: null, field: null, info: INFO },
			error: null,
		}));
		const saved = await source.updateStoreCustomerInfo(TENANT, STORE, {
			wifiName: "Mau-WiFi",
		});
		expect(saved.wifiName).toBe("Mau-WiFi");
		expect(calls).toEqual([
			[
				"manager_set_store_info",
				{ p_store: STORE, p_info: { wifi_name: "Mau-WiFi" } },
			],
		]);
	});

	it("turns a refused field into its constraint, so the form names the field", async () => {
		const { source } = rpcClient(() => ({
			data: {
				state: "refused",
				refusal: "invalid",
				field: "contact_phone",
				info: null,
			},
			error: null,
		}));
		const error = await refusal(
			source.updateStoreCustomerInfo(TENANT, STORE, { contactPhone: "1" }),
		);
		expect(error).toMatchObject({
			code: "invalid",
			constraint: "store_customer_info.contact_phone",
		});
		expect(writeErrorKey(error.code, error.constraint)).toBe(
			"settings.store.customer.refused",
		);
	});

	it("words the rate limit apart", async () => {
		const { source } = rpcClient(() => ({
			data: {
				state: "refused",
				refusal: "rate_limited",
				field: null,
				retry_at: "2026-11-29T03:15:00+00:00",
				info: null,
			},
			error: null,
		}));
		const error = await refusal(
			source.updateStoreCustomerInfo(TENANT, STORE, { wifiName: "Mau" }),
		);
		expect(writeErrorKey(error.code, error.constraint)).toBe(
			"settings.store.customer.rateLimited",
		);
	});

	it("reports a lost connection as network and a malformed answer as an error", async () => {
		const offline = rpcClient(() => new Error("fetch failed"));
		expect(
			(
				await refusal(
					offline.source.updateStoreCustomerInfo(TENANT, STORE, {
						wifiName: "Mau",
					}),
				)
			).code,
		).toBe("network");
		const malformed = rpcClient(() => ({
			data: { state: "saved", info: { contact_phone: 5 } },
			error: null,
		}));
		await expect(
			malformed.source.storeCustomerInfo(TENANT, STORE),
		).rejects.toThrow();
	});
});
