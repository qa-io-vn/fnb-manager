import { defineConfig, devices } from "@playwright/test";
import {
	E2E_APP_PORT,
	E2E_BRAND_PORT,
	E2E_CHECKOUT_PORT,
	E2E_FUNCTION_PORT,
	E2E_NEUTRAL_PORT,
	E2E_PAGES_ORIGIN,
	PAGES_COUNTER_PATH,
} from "./e2e/support/ports";

// The counter's end-to-end suite runs the production build (its CSP included) against the local stack, the mock Zalo,
// the real counter-session function and the real checkout-order function (the VietQR, with the mock bank):
// `node scripts/with-local-stack.mjs npx playwright test` from apps/counter.
// Tablets at 1280×800 and 1024×768 in Chromium and WebKit, and phones for the manager pages. Light scheme.
// The app is built for the synthetic brand-1 (no copy pack: the neutral words) on E2E_APP_PORT, and for the
// synthetic brand-3 (a counter pack, ADR-077 point 8, in a generated app-config.json) on E2E_BRAND_PORT;
// voice.*.spec.ts reads both. A third build is the deploy's neutral one (COUNTER_NEUTRAL_BRAND=1, no title at all) on
// E2E_NEUTRAL_PORT: brand-name.neutral.*.spec.ts signs in on it and reads the brand's name from the database.
// brand-shots.tablet.spec.ts takes the screens of a brand's build for its review: it runs only with COUNTER_SHOTS_DIR
// set (and, for a brand's own configuration, COUNTER_APP_CONFIG, which both builds then read).
// The pages-* projects (base-path.pages.spec.ts, issue #334) build the counter once more, for the folder it has on
// GitHub Pages next to the manager app (VITE_BASE_PATH=/fnb-manager/counter/, always the neutral brand-1), and serve it
// the way Pages serves a project site (e2e/support/pages-site.ts, port 5796). They need no local stack, except for the
// one case that asks the real sign-in function; naming only pages-* projects starts only that server. The same site
// holds a second counter, built for another brand of the same system in a folder beside the first
// (/fnb-manager/counter-two/): two-counters.pages.spec.ts starts both on the one origin, whose storage they share.
const supabaseUrl = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const publishableKey =
	process.env.SUPABASE_PUBLISHABLE_KEY ?? "sb_publishable_missing";
const brandOutDir = "node_modules/.cache/e2e-brand-dist";
const brandConfig = "node_modules/.cache/e2e-brand-app-config.json";
const neutralOutDir = "node_modules/.cache/e2e-neutral-dist";
const buildEnvironment = {
	// the two app builds are served from the root of their ports, whatever the shell has set
	VITE_BASE_PATH: "/",
	// the two brand builds keep the synthetic title, whatever the shell has set
	COUNTER_NEUTRAL_BRAND: "0",
	VITE_SUPABASE_URL: supabaseUrl,
	VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
	VITE_COUNTER_SESSION_URL: `http://127.0.0.1:${E2E_FUNCTION_PORT}`,
	VITE_CHECKOUT_ORDER_URL: `http://127.0.0.1:${E2E_CHECKOUT_PORT}`,
};
const tablet = /.*\.tablet\.spec\.ts/;
const phone = /.*\.phone\.spec\.ts/;
const pages = /.*\.pages\.spec\.ts/;

function requestedProjects(
	argv: readonly string[],
): ReadonlySet<string> | null {
	const names = argv.flatMap((argument, index) => {
		if (argument.startsWith("--project=")) {
			return [argument.slice("--project=".length)];
		}
		const next = argv[index + 1];
		return argument === "--project" && next !== undefined ? [next] : [];
	});
	return names.length === 0 ? null : new Set(names);
}

const requested = requestedProjects(process.argv);
const servesPages =
	requested === null ||
	[...requested].some((name) => name.startsWith("pages-"));
const servesApps =
	requested === null ||
	[...requested].some((name) => !name.startsWith("pages-"));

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
		{
			name: "pages-chromium",
			testMatch: pages,
			use: {
				...devices["Desktop Chrome"],
				viewport: { width: 1280, height: 800 },
				baseURL: `${E2E_PAGES_ORIGIN}${PAGES_COUNTER_PATH}`,
			},
		},
		{
			name: "pages-webkit",
			testMatch: pages,
			use: {
				...devices["Desktop Safari"],
				viewport: { width: 1280, height: 800 },
				baseURL: `${E2E_PAGES_ORIGIN}${PAGES_COUNTER_PATH}`,
			},
		},
	],
	webServer: [
		...(servesApps
			? [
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
					{
						// the deploy's build: no brand file, no title (COUNTER_NEUTRAL_BRAND=1); the shell's brand file is not read
						command: `npx vite build --outDir ${neutralOutDir} --emptyOutDir && npx vite preview --outDir ${neutralOutDir} --port ${E2E_NEUTRAL_PORT} --strictPort`,
						url: `http://127.0.0.1:${E2E_NEUTRAL_PORT}`,
						reuseExistingServer: false,
						timeout: 180_000,
						env: {
							...buildEnvironment,
							VITE_BRAND_KEY: "brand-1",
							COUNTER_NEUTRAL_BRAND: "1",
							COUNTER_APP_CONFIG: "",
						},
					},
				]
			: []),
		...(servesPages
			? [
					{
						// builds the counter for /fnb-manager/counter/ and a second shop's for /fnb-manager/counter-two/, and
						// serves both as a Pages project site does (two builds: twice the time of the others)
						command:
							"node ../../node_modules/tsx/dist/cli.mjs e2e/support/pages-site.ts",
						url: `${E2E_PAGES_ORIGIN}${PAGES_COUNTER_PATH}`,
						reuseExistingServer: false,
						timeout: 360_000,
						env: { ...buildEnvironment, VITE_BRAND_KEY: "brand-1" },
					},
				]
			: []),
	],
});
