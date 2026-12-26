import { defineConfig, devices } from "@playwright/test";
import { JOURNEY_SESSION_PORT, JOURNEY_SITE_PORT } from "./e2e/journey/ports";
import {
	E2E_APP_PORT,
	E2E_CHECKOUT_PORT,
	E2E_FUNCTION_PORT,
} from "./e2e/support/ports";

// The journey suite: a guest's phone and the counter's tablet in one test, on one synthetic shop, so that what the
// guest sends is what the staff see. The guest uses the production table build of apps/order-web, the staff the
// production build of this app; both talk to the local Supabase stack through the real sign-in functions:
// `node scripts/with-local-stack.mjs npx playwright test -c playwright.journey.config.ts` from apps/counter.
// It takes the counter suite's ports, so the two never run at once. Chromium (an Android phone and a tablet) and
// WebKit (an iPhone and an iPad-sized Safari).
const supabaseUrl = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const publishableKey =
	process.env.SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_missing";
const tablet = { width: 1280, height: 800 };

export default defineConfig({
	testDir: "e2e/journey",
	testMatch: /.*\.journey\.spec\.ts/,
	outputDir: "node_modules/.cache/playwright-journey-results",
	fullyParallel: false,
	workers: 1,
	retries: 0,
	timeout: 120_000,
	expect: { timeout: 15_000 },
	reporter: [["list"]],
	globalSetup: "./e2e/journey/global-setup.ts",
	use: {
		baseURL: `http://127.0.0.1:${E2E_APP_PORT}`,
		locale: "vi-VN",
		timezoneId: "Asia/Ho_Chi_Minh",
		colorScheme: "light",
		actionTimeout: 15_000,
		navigationTimeout: 30_000,
		trace: "retain-on-failure",
	},
	projects: [
		{
			name: "journey-chromium",
			use: { ...devices["Desktop Chrome"], viewport: tablet, hasTouch: true },
		},
		{
			name: "journey-webkit",
			use: { ...devices["Desktop Safari"], viewport: tablet, hasTouch: true },
		},
	],
	webServer: [
		{
			command: "npx vite build && npx vite preview",
			url: `http://127.0.0.1:${E2E_APP_PORT}`,
			reuseExistingServer: false,
			timeout: 180_000,
			env: {
				VITE_BASE_PATH: "/",
				COUNTER_NEUTRAL_BRAND: "0",
				VITE_BRAND_KEY: "brand-1",
				VITE_SUPABASE_URL: supabaseUrl,
				VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
				VITE_COUNTER_SESSION_URL: `http://127.0.0.1:${E2E_FUNCTION_PORT}`,
				// no online payment in a journey: the address is the counter suite's, with nothing listening
				VITE_CHECKOUT_ORDER_URL: `http://127.0.0.1:${E2E_CHECKOUT_PORT}`,
			},
		},
		{
			// the guests' site: the table build of apps/order-web with its synthetic brand kit
			command: `npx vite build --outDir dist-journey --emptyOutDir && npx vite preview --outDir dist-journey --port ${JOURNEY_SITE_PORT} --strictPort`,
			cwd: "../order-web",
			url: `http://127.0.0.1:${JOURNEY_SITE_PORT}`,
			reuseExistingServer: false,
			timeout: 180_000,
			env: {
				VITE_BRAND_KEY: "brand-3",
				ORDER_WEB_NEUTRAL_BRAND: "0",
				ORDER_WEB_APP_CONFIG: "",
				ORDER_WEB_WEB_ORDERING: "e2e/fixtures/web-ordering.table.json",
				ORDER_WEB_KIT: "e2e/fixtures/kit",
				VITE_SUPABASE_URL: supabaseUrl,
				VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
				VITE_ORDER_SESSION_URL: `http://127.0.0.1:${JOURNEY_SESSION_PORT}`,
			},
		},
	],
});
