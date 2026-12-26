import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createMockZalo } from "@fnb/zalo/testing";
import {
	connect,
	dropCounterTenant,
	localStackFromEnv,
	seedCounterTenant,
} from "../../test/support/seed";
import {
	backendEnvironment,
	type RunningFunction,
	runFunction,
	serveMock,
	waitFor,
} from "../support/global-setup";
import {
	E2E_FUNCTION_PORT,
	E2E_MOCK_ZALO_PORT,
	SEEDED_FILE,
} from "../support/ports";
import {
	JOURNEY_FILE,
	JOURNEY_SESSION_PORT,
	JOURNEY_SITE_ORIGIN,
} from "./ports";
import {
	dropStaleJourneys,
	JOURNEY_PREFIX,
	raiseGuestLimits,
	restoreGuestLimits,
	seedJourney,
} from "./seed";

/**
 * The journey suite's stack: one synthetic shop that both sides of an order use. The counter's tenant (its staff, its
 * tables, its menu) gains a web ordering origin and a dish with cooking ways; the mock Zalo and the real
 * counter-session function sign the staff in, and the real web-order-session function signs the guests in at the
 * ordering site's origin. Nothing here reaches Zalo or the cloud. Without the local stack's addresses
 * (scripts/with-local-stack.mjs gives them) the suite is skipped.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
	const stack = localStackFromEnv();
	const cacheDir = join(import.meta.dirname, "..", ".cache");
	mkdirSync(cacheDir, { recursive: true });
	const skip = (reason: string) => {
		writeFileSync(join(cacheDir, SEEDED_FILE), JSON.stringify({ skip: true }));
		writeFileSync(
			join(cacheDir, JOURNEY_FILE),
			JSON.stringify({ skip: reason }),
		);
		return async () => undefined;
	};
	if (stack === null)
		return skip(
			"the local stack is not available (run through scripts/with-local-stack.mjs)",
		);
	const sql = connect(stack);
	const [ready] = await sql<{ ready: boolean }[]>`
		select to_regclass('app.web_order_origins') is not null
			and exists (
				select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
				where n.nspname = 'public' and p.proname = 'customer_table_orders'
			) as ready`;
	if (ready?.ready !== true) {
		await sql.end({ timeout: 5 });
		return skip("the local stack lacks the web ordering migrations");
	}
	await dropStaleJourneys(sql, JOURNEY_SITE_ORIGIN);
	const seeded = await seedCounterTenant(stack, sql, JOURNEY_PREFIX);
	const limits = await raiseGuestLimits(sql);
	const mock = createMockZalo({ startAt: Date.now() });
	mock.registerApp({
		appId: seeded.externalAppId,
		appSecret: seeded.appSecret,
	});
	const mockServer = await serveMock(mock, E2E_MOCK_ZALO_PORT);
	const mockUrl = `http://127.0.0.1:${E2E_MOCK_ZALO_PORT}`;
	const running: RunningFunction[] = [];
	const cleanUp = async () => {
		for (const each of running) each.child.kill();
		await new Promise<void>((resolve) => mockServer.close(() => resolve()));
		await restoreGuestLimits(sql, limits);
		await dropCounterTenant(stack, sql, seeded);
		await sql`delete from app.web_order_origins where origin = ${JOURNEY_SITE_ORIGIN}`;
		await sql.end({ timeout: 5 });
	};
	try {
		const shop = await seedJourney(sql, seeded, JOURNEY_SITE_ORIGIN);
		const staff = runFunction("counter-session", E2E_FUNCTION_PORT, {
			...backendEnvironment(stack),
			ZALO_TENANT_ID: seeded.tenantId,
			ZALO_GRAPH_BASE_URL: mockUrl,
			ZALO_OAUTH_BASE_URL: mockUrl,
			[seeded.secretName]: seeded.appSecret,
		});
		running.push(staff);
		const guests = runFunction("web-order-session", JOURNEY_SESSION_PORT, {
			...backendEnvironment(stack),
			WEB_ORDER_ORIGINS: `${JOURNEY_SITE_ORIGIN}=${seeded.brandId}`,
			WEB_ORDER_KEY: randomBytes(32).toString("hex"),
			WEB_ORDER_PROXY_HOPS: "0",
		});
		running.push(guests);
		// counter-session answers an empty body 400; web-order-session refuses a request from no allowed origin (403)
		await waitFor(`http://127.0.0.1:${E2E_FUNCTION_PORT}`, staff, 400);
		await waitFor(`http://127.0.0.1:${JOURNEY_SESSION_PORT}`, guests, 403);
		writeFileSync(
			join(cacheDir, SEEDED_FILE),
			JSON.stringify({
				skip: false,
				seeded,
				mockUrl,
				stack: { databaseUrl: stack.databaseUrl },
			}),
		);
		writeFileSync(
			join(cacheDir, JOURNEY_FILE),
			JSON.stringify({ skip: null, shop }),
		);
	} catch (error) {
		await cleanUp();
		throw error;
	}
	return cleanUp;
}
