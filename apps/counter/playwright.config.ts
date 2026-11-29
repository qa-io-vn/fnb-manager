import { defineConfig, devices } from "@playwright/test";
import {
	E2E_APP_PORT,
	E2E_BRAND_PORT,
	E2E_CHECKOUT_PORT,
	E2E_FUNCTION_PORT,
} from "./e2e/support/ports";

// The counter's end-to-end suite runs the production build (its CSP included) against the local stack, the mock Zalo,
// the real counter-session function and the real checkout-order function (the VietQR, with the mock bank):
// `node scripts/with-local-stack.mjs npx playwright test` from apps/counter.
// Tablets at 1280×800 and 1024×768 in Chromium and WebKit, and phones for the manager pages. Light scheme.
// The app is built twice: for the synthetic brand-1 (no copy pack: the neutral words) on E2E_APP_PORT, and for the
// synthetic brand-3 (a counter pack, ADR-077 point 8, in a generated app-config.json) on E2E_BRAND_PORT;
// voice.*.spec.ts reads both.
// brand-shots.tablet.spec.ts takes the screens of a brand's build for its review: it runs only with COUNTER_SHOTS_DIR
// set (and, for a brand's own configuration, COUNTER_APP_CONFIG, which both builds then read).
const supabaseUrl = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const publishableKey =
	process.env.SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_missing";
const brandOutDir = "node_modules/.cache/e2e-brand-dist";
const brandConfig = "node_modules/.cache/e2e-brand-app-config.json";
const buildEnvironment = {
	VITE_SUPABASE_URL: supabaseUrl,
	VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
	VITE_COUNTER_SESSION_URL: `http://127.0.0.1:${E2E_FUNCTION_PORT}`,
	VITE_CHECKOUT_ORDER_URL: `http://127.0.0.1:${E2E_CHECKOUT_PORT}`,
};
const tablet = /.*\.tablet\.spec\.ts/;
const phone = /.*\.phone\.spec\.ts/;

export default defineConfig({
	testDir: "e2e",
	outputDir: "node_modules/.cache/playwright-results",
	fullyParallel: false,
	workers: 1,
	retries: 0,
	timeout: 120_000,
	testIgnore: process.env.COUNTER_SHOTS_DIR ? [] : [/brand-shots\./],
	expect: { timeout: 15_000 },
	reporter: [["list"]],
	globalSetup: "./e2e/support/global-setup.ts",
	use: {
		baseURL: `http://127.0.0.1:${E2E_APP_PORT}`,
		locale: "vi-VN",
		timezoneId: "Asia/Ho_Chi_Minh",
		colorScheme: "light",
		trace: "retain-on-failure",
	},
	projects: [
		{
			name: "tablet-1280-chromium",
			testMatch: tablet,
			use: {
				...devices["Desktop Chrome"],
				viewport: { width: 1280, height: 800 },
				hasTouch: true,
			},
		},
		{
			name: "tablet-1024-chromium",
			testMatch: tablet,
			use: {
				...devices["Desktop Chrome"],
				viewport: { width: 1024, height: 768 },
				hasTouch: true,
			},
		},
		{
			name: "tablet-1280-webkit",
			testMatch: tablet,
			use: {
				...devices["Desktop Safari"],
				viewport: { width: 1280, height: 800 },
				hasTouch: true,
			},
		},
		{
			name: "phone-chromium",
			testMatch: phone,
			use: { ...devices["Pixel 7"] },
		},
		{
			name: "phone-webkit",
			testMatch: phone,
			use: { ...devices["iPhone 14"] },
		},
	],
	webServer: [
		{
			command: "npx vite build && npx vite preview",
			url: `http://127.0.0.1:${E2E_APP_PORT}`,
			reuseExistingServer: false,
			timeout: 180_000,
			env: { ...buildEnvironment, VITE_BRAND_KEY: "brand-1" },
		},
		{
			// the build reads a generated app-config.json, as a brand's build does (ADR-066): the app-config command writes
			// the synthetic brand-3's staff file, with its counter pack inside, and the build checks the pack again. The
			// brand key the app signs in with stays brand-1, the seeded tenant's.
			command: `node ../../node_modules/tsx/dist/cli.mjs ../../packages/zalo-mini/src/app-config/cli.ts --config ../../packages/zalo-mini/config/synthetic-brands.json --brand brand-3 --app staff --out ${brandConfig} && npx vite build --outDir ${brandOutDir} --emptyOutDir && npx vite preview --outDir ${brandOutDir} --port ${E2E_BRAND_PORT} --strictPort`,
			url: `http://127.0.0.1:${E2E_BRAND_PORT}`,
			reuseExistingServer: false,
			timeout: 180_000,
			env: {
				...buildEnvironment,
				VITE_BRAND_KEY: "brand-1",
				COUNTER_APP_CONFIG: brandConfig,
			},
		},
	],
});
