import type { Page } from "@playwright/test";
import { contentSecurityPolicy, originOf } from "../vite/csp";
import { expect, test } from "./support/fixtures";
import {
	E2E_CHECKOUT_PORT,
	E2E_FUNCTION_PORT,
	E2E_PAGES_ORIGIN,
	PAGES_COUNTER_PATH,
	PAGES_REPOSITORY_PATH,
} from "./support/ports";

// counter:e2e/base-path (issue #334): the counter built for the folder it has on GitHub Pages next to the manager app
// ("/fnb-manager/counter/", VITE_BASE_PATH) and served as Pages serves a project site (e2e/support/pages-site.ts: only
// the repository's folder, static files, no fallback to index.html, a 301 for a folder without its last slash).
// - use cases: the sign-in screen loads with no console error, no failed request and every address under the folder; the
//   manifest, its icons, the service worker (scope, offline reload, its caches among the manager app's) follow the folder;
//   the sign-in sends the folder's address as its return address, whatever the page was opened as;
// - state transitions: a reload of a deep link (hash routes, a file name, the folder without its slash) stays in the
//   counter, and the manager app's own page at the root of the repository stays where it is;
// - the deploy's build is the neutral one (COUNTER_NEUTRAL_BRAND=1): the sign-in screen, in both languages, reads a line
//   without a brand and nowhere in the page, the manifest or the bundle is the repository's invented shop name; the
//   document title stays "Quầy" (the brand's real name comes from the database after the sign-in, which the tablet
//   projects check against the local stack: brand-name.neutral.tablet.spec.ts);
// - security: the content security policy of the build is the counter's own and holds in the browser; the bundle carries
//   no secret (the build checks it as well); the real sign-in function refuses a foreign origin and an address of the
//   folder that is not on its list; a crafted path is a plain 404 that never answers with a Location or leaves the host
//   (there is no 404.html and no fallback script, so there is nothing to redirect with).
// Chromium runs the service worker and manifest cases; WebKit (the iPad's engine) runs the rest.

const FOLDER = PAGES_COUNTER_PATH;
const COUNTER_URL = `${E2E_PAGES_ORIGIN}${FOLDER}`;

interface Observed {
	readonly errors: string[];
	readonly failed: string[];
}

/** Console errors, page errors and every answer of 400 or more or request that failed, from now on. */
function observe(page: Page): Observed {
	const errors: string[] = [];
	const failed: string[] = [];
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("response", (response) => {
		if (response.status() >= 400) {
			failed.push(`${response.status()} ${new URL(response.url()).pathname}`);
		}
	});
	page.on("requestfailed", (request) => {
		failed.push(`failed ${request.url()}`);
	});
	return { errors, failed };
}

async function signInScreen(page: Page) {
	const button = page.getByTestId("sign-in-zalo");
	await expect(button).toBeVisible();
	return button;
}

test.describe("the sign-in screen under the folder", () => {
	test("loads with no console error and no failed request, and every address is under the folder", async ({
		page,
	}) => {
		const seen = observe(page);
		await page.goto("./");
		await signInScreen(page);
		await page.waitForLoadState("networkidle");
		const resources = await page.evaluate(() =>
			performance
				.getEntriesByType("resource")
				.map((entry) => new URL(entry.name)),
		);
		expect(resources.length).toBeGreaterThan(1);
		// ADR-087: the one request outside the folder is the sign-in function's question which sign-ins the brand has
		const outside = resources.filter((url) => url.origin !== E2E_PAGES_ORIGIN);
		expect(outside.map((url) => url.origin)).toEqual([
			`http://127.0.0.1:${E2E_FUNCTION_PORT}`,
		]);
		for (const url of resources.filter(
			(url) => url.origin === E2E_PAGES_ORIGIN,
		)) {
			expect(url.origin, url.href).toBe(E2E_PAGES_ORIGIN);
			expect(url.pathname.startsWith(FOLDER), url.href).toBe(true);
		}
		const linked = await page
			.locator("script[src], link[href]")
			.evaluateAll((nodes) =>
				nodes.map(
					(node) =>
						(node as HTMLScriptElement).src || (node as HTMLLinkElement).href,
				),
			);
		expect(linked.length).toBeGreaterThanOrEqual(5);
		for (const href of linked) {
			expect(new URL(href).pathname.startsWith(FOLDER), href).toBe(true);
		}
		expect(seen.errors).toEqual([]);
		expect(seen.failed).toEqual([]);
	});

	test("the manifest, its start address and its icons are the folder's", async ({
		page,
		request,
		browserName,
	}) => {
		const seen = observe(page);
		await page.goto("./");
		await signInScreen(page);
		const href = await page
			.locator('link[rel="manifest"]')
			.getAttribute("href");
		const manifestUrl = new URL(href ?? "", page.url());
		expect(manifestUrl.pathname).toBe(`${FOLDER}manifest.webmanifest`);
		const response = await request.get(manifestUrl.href);
		expect(response.status()).toBe(200);
		const manifest = (await response.json()) as {
			start_url: string;
			scope: string;
			display: string;
			icons: { src: string }[];
		};
		expect(new URL(manifest.start_url, manifestUrl).href).toBe(COUNTER_URL);
		expect(new URL(manifest.scope, manifestUrl).href).toBe(COUNTER_URL);
		expect(manifest.display).toBe("standalone");
		for (const icon of manifest.icons) {
			const answer = await request.get(new URL(icon.src, manifestUrl).href);
			expect(answer.status(), icon.src).toBe(200);
		}
		for (const rel of ["icon", "apple-touch-icon"]) {
			const link = await page
				.locator(`link[rel="${rel}"]`)
				.getAttribute("href");
			expect(link, rel).toBe(`${FOLDER}icon.svg`);
		}
		if (browserName === "chromium") {
			const devtools = await page.context().newCDPSession(page);
			const parsed = await devtools.send("Page.getAppManifest");
			expect(parsed.url).toBe(manifestUrl.href);
			expect(parsed.errors).toEqual([]);
		}
		expect(seen.failed).toEqual([]);
	});
});

test.describe("the sign-in screen of the neutral build names no brand", () => {
	const INVENTED = /Quán Mẫu|Sample Shop|Quan Mau/i;

	test("reads a line without a brand in Vietnamese and in English, under the document title Quầy", async ({
		page,
	}) => {
		await page.goto("./");
		await signInScreen(page);
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(
			"Quầy · Nội bộ",
		);
		await expect(page).toHaveTitle("Quầy");
		expect(await page.locator("body").textContent()).not.toMatch(INVENTED);
		await page.goto("./?lang=en");
		await signInScreen(page);
		await expect(page.getByRole("heading", { level: 1 })).toHaveText(
			"Counter · Staff",
		);
		await expect(page).toHaveTitle("Quầy");
		expect(await page.locator("body").textContent()).not.toMatch(INVENTED);
	});

	test("carries no invented shop name in the page, the manifest or any file of the bundle", async ({
		page,
		request,
	}) => {
		await page.goto("./");
		await signInScreen(page);
		const sources = await page
			.locator('script[src], link[rel="stylesheet"]')
			.evaluateAll((nodes) =>
				nodes.map(
					(node) =>
						(node as HTMLScriptElement).src || (node as HTMLLinkElement).href,
				),
			);
		expect(sources.length).toBeGreaterThan(1);
		for (const source of [
			...sources,
			`${COUNTER_URL}index.html`,
			`${COUNTER_URL}sw.js`,
			`${COUNTER_URL}manifest.webmanifest`,
		]) {
			expect(await (await request.get(source)).text(), source).not.toMatch(
				INVENTED,
			);
		}
	});

	test("keeps the lead and the sign-in button as they were, with no kicker above the line", async ({
		page,
	}) => {
		await page.goto("./");
		await expect(page.getByTestId("sign-in-zalo")).toHaveText(
			"Đăng nhập bằng Zalo",
		);
		await expect(page.getByText(/Dành cho nhân viên và quản lý/)).toBeVisible();
		await expect(page.locator(".kicker")).toHaveCount(0);
	});
});

test.describe("a reload stays in the counter", () => {
	for (const hash of [
		"#/orders",
		"#/tables",
		"#/manager/shifts",
		"#/ca?ma=x",
	]) {
		test(`a reload of ${hash} keeps the folder and shows the counter`, async ({
			page,
		}) => {
			const seen = observe(page);
			await page.goto(`./${hash}`);
			await signInScreen(page);
			await page.reload();
			await signInScreen(page);
			const url = new URL(page.url());
			expect(url.origin).toBe(E2E_PAGES_ORIGIN);
			expect(url.pathname).toBe(FOLDER);
			expect(url.hash).toBe(hash);
			expect(seen.errors).toEqual([]);
			expect(seen.failed).toEqual([]);
		});
	}

	test("the file's own name and the folder without its last slash open the counter too", async ({
		page,
	}) => {
		await page.goto("index.html");
		await signInScreen(page);
		expect(new URL(page.url()).pathname).toBe(`${FOLDER}index.html`);
		// a static host answers a folder asked for without the slash with a redirect to the folder
		await page.goto(`${E2E_PAGES_ORIGIN}${FOLDER.slice(0, -1)}`);
		await signInScreen(page);
		expect(new URL(page.url()).pathname).toBe(FOLDER);
	});

	test("the manager app's page at the root of the repository stays its own after the counter was opened", async ({
		page,
	}) => {
		await page.goto("./");
		await signInScreen(page);
		await page.goto(`${E2E_PAGES_ORIGIN}${PAGES_REPOSITORY_PATH}#/reports/day`);
		await expect(page.locator("#manager-stand-in")).toBeVisible();
		await page.reload();
		await expect(page.locator("#manager-stand-in")).toBeVisible();
		expect(new URL(page.url()).pathname).toBe(PAGES_REPOSITORY_PATH);
		await expect(page.getByTestId("sign-in-zalo")).toHaveCount(0);
	});
});

test.describe("the service worker follows the folder", () => {
	test.beforeEach(({ browserName }) => {
		test.skip(
			browserName !== "chromium",
			"the service worker cases run in Chromium",
		);
	});

	test("is registered for the folder only, and is not the manager app's", async ({
		page,
	}) => {
		await page.goto("./");
		await signInScreen(page);
		const scope = await page.evaluate(
			async () => (await navigator.serviceWorker.ready).scope,
		);
		expect(scope).toBe(COUNTER_URL);
		const registered = await page.evaluate(async () =>
			(await navigator.serviceWorker.getRegistrations()).map(
				(registration) => registration.scope,
			),
		);
		expect(registered).toEqual([COUNTER_URL]);
		// the manager app's page, one folder up, is outside the worker's scope
		await page.goto(`${E2E_PAGES_ORIGIN}${PAGES_REPOSITORY_PATH}`);
		await expect(page.locator("#manager-stand-in")).toBeVisible();
		expect(
			await page.evaluate(() => navigator.serviceWorker.controller === null),
		).toBe(true);
	});

	test("keeps the shell under the folder and lets a tablet that lost the network reload the app", async ({
		page,
		context,
	}) => {
		await page.goto("./");
		await signInScreen(page);
		await page.evaluate(async () => {
			await navigator.serviceWorker.ready;
		});
		// the second load runs under the worker, which keeps the assets it sees
		await page.reload();
		await signInScreen(page);
		await expect
			.poll(() =>
				page.evaluate(async () => {
					const names = await caches.keys();
					const keys = (
						await Promise.all(
							names.map(async (name) =>
								(
									await (await caches.open(name)).keys()
								).map((entry) => new URL(entry.url).pathname),
							),
						)
					).flat();
					return {
						names,
						shell: keys.includes(`${location.pathname}index.html`),
						assets: keys.some((key) => key.includes("/assets/")),
						outside: keys.filter((key) => !key.startsWith(location.pathname)),
					};
				}),
			)
			.toEqual({
				names: ["fnb-counter-shell-v1"],
				shell: true,
				assets: true,
				outside: [],
			});
		await context.setOffline(true);
		await page.reload();
		await signInScreen(page);
		await context.setOffline(false);
	});

	test("removes only its own old caches, never the manager app's", async ({
		page,
	}) => {
		await page.goto(`${E2E_PAGES_ORIGIN}${PAGES_REPOSITORY_PATH}`);
		await expect(page.locator("#manager-stand-in")).toBeVisible();
		await page.evaluate(async () => {
			await caches.open("manager-shell-v1");
		});
		await page.goto("./");
		await signInScreen(page);
		await page.evaluate(async () => {
			await navigator.serviceWorker.ready;
			await caches.open("fnb-counter-shell-v0");
			// a new worker installs and activates on the next load
			const registration = await navigator.serviceWorker.ready;
			await registration.unregister();
		});
		await page.reload();
		await signInScreen(page);
		await expect
			.poll(() => page.evaluate(async () => (await caches.keys()).sort()))
			.toEqual(["fnb-counter-shell-v1", "manager-shell-v1"]);
	});
});

test.describe("the sign-in's return address", () => {
	// a route does not see the calls of a page that a service worker controls (WebKit); the worker has its own cases
	test.use({ serviceWorkers: "block" });
	for (const entry of ["./", "index.html?x=1#/orders", "./?lang=en#/tables"]) {
		test(`is the folder's address when the page was opened as ${entry}`, async ({
			page,
		}) => {
			let sent: Record<string, unknown> | null = null;
			await page.route(
				new RegExp(`^http://127\\.0\\.0\\.1:${E2E_FUNCTION_PORT}`),
				async (route) => {
					const cors = {
						"access-control-allow-origin": "*",
						"access-control-allow-headers": "content-type, apikey",
						"access-control-allow-methods": "POST, OPTIONS",
					};
					// the preflight of a cross-origin call (WebKit shows it to the route, Chromium does not)
					if (route.request().method() === "OPTIONS") {
						await route.fulfill({ status: 204, headers: cors });
						return;
					}
					sent = route.request().postDataJSON() as Record<string, unknown>;
					await route.fulfill({
						status: 403,
						contentType: "application/json",
						headers: cors,
						body: JSON.stringify({ error: "redirect_not_allowed" }),
					});
				},
			);
			await page.goto(entry);
			await (await signInScreen(page)).click();
			await expect(page.getByTestId("sign-in-error")).toBeVisible();
			expect(sent).toMatchObject({
				action: "start",
				brand: "brand-1",
				redirect_uri: COUNTER_URL,
			});
		});
	}
});

test.describe("security", () => {
	test("the page carries the counter's own policy and the browser holds to it", async ({
		page,
	}) => {
		await page.addInitScript(() => {
			const violations: string[] = [];
			(window as unknown as { cspViolations: string[] }).cspViolations =
				violations;
			document.addEventListener("securitypolicyviolation", (event) => {
				violations.push(`${event.violatedDirective} ${event.blockedURI}`);
			});
		});
		const seen = observe(page);
		await page.goto("./");
		await signInScreen(page);
		await page.waitForLoadState("networkidle");
		const metas = page.locator('meta[http-equiv="Content-Security-Policy"]');
		await expect(metas).toHaveCount(1);
		const policy = (await metas.getAttribute("content")) ?? "";
		const supabaseUrl = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
		expect(policy).toBe(
			contentSecurityPolicy([
				originOf(supabaseUrl),
				originOf(`http://127.0.0.1:${E2E_FUNCTION_PORT}`),
				originOf(`http://127.0.0.1:${E2E_CHECKOUT_PORT}`),
			]),
		);
		for (const directive of [
			"script-src 'self'",
			"object-src 'none'",
			"base-uri 'self'",
			"form-action 'self'",
		]) {
			expect(policy).toContain(directive);
		}
		expect(policy).not.toMatch(/unsafe-eval|\*/);
		// the policy comes before every script of the page
		expect(
			await page.evaluate(() => {
				const meta = document.querySelector(
					'meta[http-equiv="Content-Security-Policy"]',
				);
				const script = document.querySelector("script[src]");
				return (
					meta !== null &&
					script !== null &&
					Boolean(
						meta.compareDocumentPosition(script) &
							Node.DOCUMENT_POSITION_FOLLOWING,
					)
				);
			}),
		).toBe(true);
		expect(
			await page.evaluate(
				() => (window as unknown as { cspViolations: string[] }).cspViolations,
			),
		).toEqual([]);
		expect(seen.errors).toEqual([]);
		// an inline script does not run and a call to another host is blocked
		const outcome = await page.evaluate(async () => {
			const script = document.createElement("script");
			script.textContent = "window.inlineRan = true;";
			document.head.append(script);
			await new Promise((resolve) => setTimeout(resolve, 50));
			let foreign = "reached";
			try {
				await fetch("https://example.com/");
			} catch {
				foreign = "blocked";
			}
			return {
				inline: (window as unknown as { inlineRan?: boolean }).inlineRan,
				foreign,
			};
		});
		expect(outcome.inline).toBeUndefined();
		expect(outcome.foreign).toBe("blocked");
	});

	test("the bundle under the folder names no secret, service role, private key or e-mail address", async ({
		page,
		request,
	}) => {
		await page.goto("./");
		await signInScreen(page);
		const sources = await page
			.locator("script[src], link[rel='stylesheet']")
			.evaluateAll((nodes) =>
				nodes.map(
					(node) =>
						(node as HTMLScriptElement).src || (node as HTMLLinkElement).href,
				),
			);
		expect(sources.length).toBeGreaterThan(1);
		for (const source of [
			...sources,
			`${COUNTER_URL}index.html`,
			`${COUNTER_URL}sw.js`,
			`${COUNTER_URL}manifest.webmanifest`,
		]) {
			const body = await (await request.get(source)).text();
			expect(body, source).not.toMatch(/sb_secret_[A-Za-z0-9_-]{6,}/);
			expect(body, source).not.toMatch(/service_role/);
			expect(body, source).not.toMatch(/ZALO_APP_SECRET_[A-Z0-9_]+\s*[:=]/);
			expect(body, source).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
			expect(body, source).not.toMatch(
				/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.(com|vn|net|org|io)\b/,
			);
		}
	});

	test("the real sign-in function refuses a foreign origin and a folder address that is not on its list", async ({
		page,
		seeded,
	}) => {
		expect(seeded.slug).toMatch(/^ct-e2e-/);
		await page.goto("./");
		await signInScreen(page);
		const answers = await page.evaluate(
			async ({ port, addresses }) => {
				const results: string[] = [];
				for (const address of addresses) {
					const response = await fetch(`http://127.0.0.1:${port}`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							action: "start",
							brand: "brand-1",
							redirect_uri: address,
							code_challenge: "c".repeat(43),
						}),
					});
					results.push(`${response.status}:${(await response.json()).error}`);
				}
				return results;
			},
			{
				port: E2E_FUNCTION_PORT,
				addresses: [
					`https://evil.example.com${FOLDER}`,
					`https://evil.example.com${PAGES_REPOSITORY_PATH}`,
					// the folder on this host: loopback is allowed only at the root of a host on the local stack
					COUNTER_URL,
					`${COUNTER_URL}index.html`,
					`${COUNTER_URL}?x=1`,
				],
			},
		);
		expect(answers).toEqual(Array(5).fill("403:redirect_not_allowed"));
	});

	test("a crafted path is a plain 404 that never redirects and never leaves the host", async ({
		page,
		request,
	}) => {
		const crafted = [
			`${FOLDER}/evil.example.com/`,
			`${FOLDER}%2F%2Fevil.example.com/`,
			`${FOLDER}%5Cevil.example.com`,
			`${FOLDER}..%2F..%2Fevil.example.com/`,
			`${FOLDER}https:/evil.example.com/`,
			`${FOLDER}index.html/evil.example.com`,
			`${PAGES_REPOSITORY_PATH}evil.example.com`,
			`/evil.example.com${FOLDER}`,
			"//evil.example.com/fnb-manager/counter/",
			"/%2F%2Fevil.example.com/",
			"/\\evil.example.com/",
		];
		for (const path of crafted) {
			const response = await request.get(`${E2E_PAGES_ORIGIN}${path}`, {
				maxRedirects: 0,
			});
			expect(response.status(), path).toBe(404);
			expect(response.headers().location, path).toBeUndefined();
			const body = await response.text();
			expect(body, path).not.toMatch(/<script|http-equiv=["']?refresh/i);
		}
		for (const path of crafted.slice(0, 4)) {
			await page.goto(`${E2E_PAGES_ORIGIN}${path}`);
			expect(new URL(page.url()).origin, path).toBe(E2E_PAGES_ORIGIN);
		}
		// the artifact has no fallback page at all: neither the repository's root nor the counter's folder has one
		for (const path of [
			`${PAGES_REPOSITORY_PATH}404.html`,
			`${FOLDER}404.html`,
		]) {
			expect(
				(await request.get(`${E2E_PAGES_ORIGIN}${path}`)).status(),
				path,
			).toBe(404);
		}
		// and nothing of the host's root is served: a missing asset is a 404, never the app's page
		expect(
			(
				await request.get(`${E2E_PAGES_ORIGIN}${FOLDER}assets/missing.js`)
			).status(),
		).toBe(404);
		expect(
			(await request.get(`${E2E_PAGES_ORIGIN}/assets/x.js`)).status(),
		).toBe(404);
	});
});
