import { defineConfig, devices } from "@playwright/test";
import { E2E_SESSION_PORT, E2E_SITE_PORT } from "./e2e/support/ports";

// The ordering site's end-to-end suite: the production build (its CSP included) against a local Supabase stack and the
// real web-order-session function: `node scripts/with-local-stack.mjs npx playwright test` from apps/order-web
// (SUPABASE_WORKDIR names a second local stack; E2E_PORT_OFFSET moves every port). Phones at 390 and 360 px wide in
// Chromium, and WebKit at 390. The build is the synthetic brand-1's, with the synthetic contact of
// e2e/fixtures/web-ordering.delivery.json (webOrdering.contact). Without a stack the cases that need the seeded shop
// are skipped; e2e/closed-shop.spec.ts answers the gate itself and still runs.
const supabaseUrl = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const publishableKey =
	process.env.SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_missing";
const phone390 = { width: 390, height: 844 };

export default defineConfig({
	testDir: "e2e",
	// the table mode's suite has its own build and config (playwright.table.config.ts)
	testIgnore: "**/table/**",
	outputDir: "test-results/playwright",
	fullyParallel: false,
	workers: 1,
	retries: 0,
	timeout: 90_000,
	expect: { timeout: 15_000 },
	reporter: [["list"]],
	globalSetup: "./e2e/support/global-setup.ts",
	use: {
		baseURL: `http://127.0.0.1:${E2E_SITE_PORT}`,
		locale: "vi-VN",
		timezoneId: "Asia/Ho_Chi_Minh",
		colorScheme: "light",
		trace: "retain-on-failure",
	},
	projects: [
		{
			name: "phone-390-chromium",
			use: { ...devices["Pixel 7"], viewport: phone390 },
		},
		{
			name: "phone-360-chromium",
			testMatch: /layout\.spec\.ts/,
			use: { ...devices["Pixel 7"], viewport: { width: 360, height: 780 } },
		},
		{
			name: "phone-390-webkit",
			testMatch: /delivery\.spec\.ts|layout\.spec\.ts/,
			use: { ...devices["iPhone 14"], viewport: phone390 },
		},
	],
	webServer: {
		command: "npx vite build && npx vite preview",
		url: `http://127.0.0.1:${E2E_SITE_PORT}`,
		reuseExistingServer: false,
		timeout: 180_000,
		env: {
			VITE_BRAND_KEY: "brand-1",
			ORDER_WEB_NEUTRAL_BRAND: "0",
			ORDER_WEB_APP_CONFIG: "",
			ORDER_WEB_WEB_ORDERING: "e2e/fixtures/web-ordering.delivery.json",
			VITE_SUPABASE_URL: supabaseUrl,
			VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
			VITE_ORDER_SESSION_URL: `http://127.0.0.1:${E2E_SESSION_PORT}`,
		},
	},
});
