import { defineConfig, devices } from "@playwright/test";
import { TABLE_SESSION_PORT, TABLE_SITE_PORT } from "./e2e/table/ports";

// The table mode's end-to-end suite (2D′): a table build of the synthetic brand-3 (the tracked table webOrdering and the
// synthetic brand kit of e2e/fixtures) against a local Supabase stack and the real web-order-session function:
// `node scripts/with-local-stack.mjs npx playwright test -c playwright.table.config.ts` from apps/order-web
// (SUPABASE_WORKDIR names a second local stack; E2E_PORT_OFFSET moves every port). Phones at 390 and 360 px wide in
// Chromium, and WebKit at 390.
const supabaseUrl = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const publishableKey =
	process.env.SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_missing";
const phone390 = { width: 390, height: 844 };

export default defineConfig({
	testDir: "e2e/table",
	outputDir: "test-results/playwright-table",
	fullyParallel: false,
	workers: 1,
	retries: 0,
	timeout: 120_000,
	expect: { timeout: 15_000 },
	reporter: [["list"]],
	globalSetup: "./e2e/table/global-setup.ts",
	use: {
		baseURL: `http://127.0.0.1:${TABLE_SITE_PORT}`,
		locale: "vi-VN",
		timezoneId: "Asia/Ho_Chi_Minh",
		colorScheme: "light",
		trace: "retain-on-failure",
	},
	projects: [
		{
			name: "table-390-chromium",
			testIgnore: /layout\.spec\.ts/,
			use: { ...devices["Pixel 7"], viewport: phone390 },
		},
		{
			name: "table-layout-chromium",
			testMatch: /layout\.spec\.ts/,
			use: { ...devices["Pixel 7"], viewport: phone390 },
		},
		{
			name: "table-390-webkit",
			testMatch: /flow\.spec\.ts/,
			use: { ...devices["iPhone 14"], viewport: phone390 },
		},
	],
	webServer: {
		command: `npx vite build --outDir dist-table --emptyOutDir && npx vite preview --outDir dist-table --port ${TABLE_SITE_PORT}`,
		url: `http://127.0.0.1:${TABLE_SITE_PORT}`,
		reuseExistingServer: false,
		timeout: 180_000,
		env: {
			VITE_BRAND_KEY: "brand-3",
			ORDER_WEB_NEUTRAL_BRAND: "0",
			// a review build names the brand's private app config and kit (never tracked); the suite's own build is synthetic
			ORDER_WEB_APP_CONFIG: process.env.ORDER_WEB_REVIEW_APP_CONFIG ?? "",
			ORDER_WEB_WEB_ORDERING: "e2e/fixtures/web-ordering.table.json",
			ORDER_WEB_KIT: process.env.ORDER_WEB_REVIEW_KIT ?? "e2e/fixtures/kit",
			VITE_SUPABASE_URL: supabaseUrl,
			VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
			VITE_ORDER_SESSION_URL: `http://127.0.0.1:${TABLE_SESSION_PORT}`,
		},
	},
});
