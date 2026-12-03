import type { Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	createTenantCycle,
	type MockProviders,
	SYNTHETIC_BOT_TOKEN,
	SYNTHETIC_ENVIRONMENT_KEYS,
	startMockProviders,
	TenantCycleError,
} from "../../src/testing/index.js";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LOCAL_DB = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const unusedSql = {} as Sql;

describe("a dispatch cycle scoped to one tenant", () => {
	let mock: MockProviders;

	beforeAll(async () => {
		mock = await startMockProviders();
	});

	afterAll(async () => {
		await mock.close();
	});

	it.each([
		["an empty id", ""],
		["a pattern", "%"],
		["a slug", "e2e-settings-1a2b3c4d"],
		["an id with a trailing clause", `${TENANT}' or true --`],
	])("refuses %s as the tenant", (_name, tenantId) => {
		expect(() =>
			createTenantCycle(unusedSql, { mock, databaseUrl: LOCAL_DB, tenantId }),
		).toThrow(TenantCycleError);
	});

	it.each([
		["a cloud host", "postgresql://db.example.supabase.co:5432/postgres"],
		["a private address", "postgresql://10.0.0.5:5432/postgres"],
		[
			"a host that only starts like loopback",
			"postgresql://127.0.0.1.example.com:5432/postgres",
		],
		["text that is not a URL", "not a url"],
	])("refuses %s as the database", (_name, databaseUrl) => {
		expect(() =>
			createTenantCycle(unusedSql, { mock, databaseUrl, tenantId: TENANT }),
		).toThrow(TenantCycleError);
	});

	it("refuses providers whose base URL leaves the machine", () => {
		const outside: MockProviders = {
			...mock,
			environment: () => ({
				...mock.environment(),
				NOTIFY_ZALO_BOT_BASE_URL: "https://bot-api.example.com",
			}),
		};
		expect(() =>
			createTenantCycle(unusedSql, {
				mock: outside,
				databaseUrl: LOCAL_DB,
				tenantId: TENANT,
			}),
		).toThrow(TenantCycleError);
	});

	it("builds a synthetic environment on loopback providers and registers the synthetic credentials", async () => {
		const before = await fetch(
			`${mock.baseUrl}/bot${SYNTHETIC_BOT_TOKEN}/getMe`,
			{ method: "POST", body: "{}" },
		).then((response) => response.json() as Promise<{ ok: boolean }>);
		expect(before.ok).toBe(false);
		const cycle = createTenantCycle(unusedSql, {
			mock,
			databaseUrl: LOCAL_DB,
			tenantId: TENANT,
		});
		expect(cycle.tenantId).toBe(TENANT);
		const allowed = new Set<string>(SYNTHETIC_ENVIRONMENT_KEYS);
		for (const key of Object.keys(cycle.environment)) {
			expect(allowed.has(key)).toBe(true);
		}
		expect(cycle.environment.DATABASE_URL).toBe(LOCAL_DB);
		for (const [key, value] of Object.entries(cycle.environment)) {
			if (key.endsWith("_BASE_URL")) {
				expect(new URL(value).hostname).toBe("127.0.0.1");
			}
		}
		const after = await fetch(
			`${mock.baseUrl}/bot${SYNTHETIC_BOT_TOKEN}/getMe`,
			{ method: "POST", body: "{}" },
		).then((response) => response.json() as Promise<{ ok: boolean }>);
		expect(after.ok).toBe(true);
	});
});
