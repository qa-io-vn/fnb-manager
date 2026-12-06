import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	runSessionFunction,
	serveFramer,
	waitForFunction,
} from "../support/global-setup";
import { connect, hasWebOrdering } from "../support/seed";
import {
	TABLE_FRAMER_PORT,
	TABLE_SEEDED_FILE,
	TABLE_SESSION_PORT,
	TABLE_SITE_ORIGIN,
} from "./ports";
import {
	dropTableShop,
	raiseTableLimits,
	restoreTableLimits,
	seedTableShop,
} from "./seed";

// The table suite's stack (2D′): the synthetic table shop on a local Supabase stack, the real web-order-session
// function for its origin, and a page of another origin that frames the site. Skipped without a local stack or
// without the table's tab (migration 20261206200000).

export default async function globalSetup(): Promise<() => Promise<void>> {
	const cacheDir = join(import.meta.dirname, "..", ".cache");
	mkdirSync(cacheDir, { recursive: true });
	const seededPath = join(cacheDir, TABLE_SEEDED_FILE);
	const supabaseUrl = process.env.SUPABASE_URL ?? "";
	const databaseUrl = process.env.ORDER_WEB_DATABASE_URL ?? "";
	const secretKey = process.env.SUPABASE_SECRET_KEY ?? "";
	const skip = (reason: string) => {
		writeFileSync(seededPath, JSON.stringify({ skip: reason }));
		return async () => undefined;
	};
	if (
		process.env.ORDER_WEB_LOCAL_STACK !== "1" ||
		supabaseUrl === "" ||
		databaseUrl === "" ||
		secretKey === ""
	)
		return skip("no local stack (run through scripts/with-local-stack.mjs)");
	const sql = connect(databaseUrl);
	const [tab] = await sql<{ count: number }[]>`
		select count(*)::integer as count from pg_proc p join pg_namespace n on n.oid = p.pronamespace
		where n.nspname = 'public' and p.proname = 'customer_table_orders'`;
	if (!(await hasWebOrdering(sql)) || (tab?.count ?? 0) === 0) {
		await sql.end();
		return skip(
			"the local stack lacks the web ordering migrations (2A, 2D, 2D′)",
		);
	}
	const shop = await seedTableShop(sql, TABLE_SITE_ORIGIN);
	const limits = await raiseTableLimits(sql);
	const running = runSessionFunction(
		{
			SUPABASE_URL: supabaseUrl,
			SUPABASE_SECRET_KEYS: JSON.stringify({ default: secretKey }),
			WEB_ORDER_ORIGINS: `${TABLE_SITE_ORIGIN}=${shop.brandId}`,
			WEB_ORDER_KEY: randomBytes(32).toString("hex"),
			WEB_ORDER_PROXY_HOPS: "0",
			ZALO_LOCAL_DEV: "1",
		},
		TABLE_SESSION_PORT,
	);
	const framer = await serveFramer(
		`${TABLE_SITE_ORIGIN}/#/s/${shop.storeCode}?t=${shop.tables[0]?.token ?? ""}`,
		TABLE_FRAMER_PORT,
	);
	const cleanUp = async () => {
		running.child.kill();
		framer.close();
		await restoreTableLimits(sql, limits);
		await dropTableShop(sql, TABLE_SITE_ORIGIN);
		await sql.end();
	};
	try {
		await waitForFunction(`http://127.0.0.1:${TABLE_SESSION_PORT}`, running);
	} catch (error) {
		await cleanUp();
		throw error;
	}
	writeFileSync(seededPath, JSON.stringify({ skip: null, shop }));
	return cleanUp;
}
