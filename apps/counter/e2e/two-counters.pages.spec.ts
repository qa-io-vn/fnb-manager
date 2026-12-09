import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import {
	E2E_FUNCTION_PORT,
	E2E_PAGES_ORIGIN,
	PAGES_COUNTER_PATH,
	PAGES_SECOND_BRAND,
	PAGES_SECOND_COUNTER_PATH,
} from "./support/ports";

// counter:e2e/two-counters: two shops' counters of one system served from two folders of ONE origin (the Pages
// stand-in, e2e/support/pages-site.ts: brand-1 in counter/, brand-2 in counter-two/), in a real browser, which gives
// both builds the same localStorage and the same cache storage. It needs no local stack: a saved sign-in is read from
// the device, and the backend answers nothing (every call to it is answered here with a 503).
// - decision table (same origin, same system): the brand of the till that starts (the one that saved the sign-in or
//   the other shop's) x the names the sign-in is saved under (the build's own, or the names of before, which carry no
//   brand) x the counters the device installed (one or both). A till starts signed in only as its own shop's member;
// - state transitions: the names of before are settled at the first start; the till that took them over is still
//   signed in at the next start, and the other shop's till never is;
// - security: the other shop's till shows the sign-in screen, never the first shop's member, and what the first
//   shop's till saved is untouched by it.
// Chromium runs the cases that read the service worker's caches (the record of the counters a device installed).

const SUPABASE_URL = (
	process.env.SUPABASE_URL ?? "http://127.0.0.1:54321"
).replace(/\/+$/, "");
const SYSTEM = "default";
const FIRST = { folder: PAGES_COUNTER_PATH, brand: "brand-1" } as const;
const SECOND = {
	folder: PAGES_SECOND_COUNTER_PATH,
	brand: PAGES_SECOND_BRAND,
} as const;
type Counter = typeof FIRST | typeof SECOND;

const MEMBER = {
	display_name: "Nhân viên quầy một",
	role: "staff",
	stores: ["Cửa hàng mẫu A"],
	store_ids: ["11111111-0000-4000-8000-000000000001"],
	tenant_id: "11111111-0000-4000-8000-0000000000aa",
} as const;
const USER_ID = "11111111-0000-4000-8000-0000000000c1";

function token(payload: Record<string, unknown>): string {
	const part = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${part({ alg: "HS256", typ: "JWT" })}.${part(payload)}.synthetic`;
}

/** A session as supabase-js keeps it, issued by the build's system and valid long after the test. */
function session(): string {
	const expiresAt = Math.floor(Date.UTC(2099, 0, 1) / 1000);
	return JSON.stringify({
		access_token: token({
			iss: `${SUPABASE_URL}/auth/v1`,
			sub: USER_ID,
			role: "authenticated",
			exp: expiresAt,
		}),
		refresh_token: "synthetic-refresh",
		token_type: "bearer",
		expires_in: 3600,
		expires_at: expiresAt,
		user: { id: USER_ID, aud: "authenticated", role: "authenticated" },
	});
}

/** The keys a build of today saves a sign-in under: its system's and its brand's, the member bound to both. */
function ownSignIn(counter: Counter): Record<string, string> {
	const owner = `${SYSTEM}.${counter.brand}`;
	return {
		[`fnb-counter-auth.${owner}`]: session(),
		[`fnb-counter-member.${owner}`]: JSON.stringify({
			member: MEMBER,
			userId: USER_ID,
			system: SYSTEM,
			brand: counter.brand,
		}),
	};
}

/** The keys a build of before saved a sign-in under: the system's alone, or the first builds' with no system. */
function signInOfBefore(names: "system" | "first"): Record<string, string> {
	const suffix = names === "system" ? `.${SYSTEM}` : "";
	return {
		[`fnb-counter-auth${suffix}`]: session(),
		[`fnb-counter-member${suffix}`]: JSON.stringify({
			member: MEMBER,
			userId: USER_ID,
		}),
		[`fnb-counter-store${suffix}`]: MEMBER.store_ids[0],
	};
}

/** No backend: the sign-in function says which sign-ins there are, and the system's API answers 503 to everything. */
async function withoutBackend(context: BrowserContext): Promise<void> {
	const cors = {
		"access-control-allow-origin": "*",
		"access-control-allow-headers": "*",
		"access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
	};
	await context.route(
		new RegExp(`^http://127\\.0\\.0\\.1:${E2E_FUNCTION_PORT}`),
		async (route) => {
			if (route.request().method() === "OPTIONS") {
				await route.fulfill({ status: 204, headers: cors });
				return;
			}
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				headers: cors,
				body: JSON.stringify({ zalo: true, pin: true }),
			});
		},
	);
	await context.route(
		(url) => url.href.startsWith(`${SUPABASE_URL}/`),
		async (route) => {
			if (route.request().method() === "OPTIONS") {
				await route.fulfill({ status: 204, headers: cors });
				return;
			}
			await route.fulfill({
				status: 503,
				contentType: "application/json",
				headers: cors,
				body: JSON.stringify({ message: "no backend in this test" }),
			});
		},
	);
	// the live channel of a signed-in till: closed at once, so nothing leaves the browser
	await context.routeWebSocket(
		(url) => url.href.startsWith(SUPABASE_URL.replace(/^http/, "ws")),
		(socket) => {
			void socket.close();
		},
	);
}

function addressOf(counter: Counter): string {
	return `${E2E_PAGES_ORIGIN}${counter.folder}`;
}

/** Opens a counter and waits for what it settles as: the signed-in shell (its account button) or the sign-in screen. */
async function start(
	page: Page,
	counter: Counter,
): Promise<"signed in" | "signed out"> {
	await page.goto(addressOf(counter));
	const account = page.getByTestId("account");
	const signIn = page.getByTestId("pin-form");
	await expect(account.or(signIn)).toBeVisible();
	return (await account.isVisible()) ? "signed in" : "signed out";
}

/** Replaces what the origin's storage holds (both counters read the same one). */
async function save(page: Page, values: Record<string, string>): Promise<void> {
	await page.evaluate((entries) => {
		window.localStorage.clear();
		for (const [key, value] of Object.entries(entries)) {
			window.localStorage.setItem(key, value);
		}
	}, values);
}

function stored(page: Page): Promise<Record<string, string>> {
	return page.evaluate(() => ({ ...window.localStorage }));
}

/** Installs a counter on the device as a first visit does: its worker keeps its shell in the origin's caches. */
async function install(page: Page, counter: Counter): Promise<void> {
	await page.goto(addressOf(counter));
	await expect(page.getByTestId("pin-form")).toBeVisible();
	await page.evaluate(async () => {
		await navigator.serviceWorker.ready;
	});
	await expect
		.poll(() =>
			page.evaluate(async (folder) => {
				for (const name of await caches.keys()) {
					const kept = await (await caches.open(name)).keys();
					if (
						kept.some(
							(entry) => new URL(entry.url).pathname === `${folder}index.html`,
						)
					)
						return true;
				}
				return false;
			}, counter.folder),
		)
		.toBe(true);
}

test.beforeEach(async ({ context }) => {
	await withoutBackend(context);
});

test.describe("a sign-in saved under a build's own names", () => {
	// no worker is needed here, and a route does not see the calls of a page that a service worker controls (WebKit)
	test.use({ serviceWorkers: "block" });

	test("the till that saved it starts signed in, the other shop's till on the same origin starts signed out", async ({
		page,
	}) => {
		await page.goto(addressOf(FIRST));
		await save(page, ownSignIn(FIRST));
		const saved = await stored(page);
		// the other shop's till first: it must not start as the first shop's member
		expect(await start(page, SECOND)).toBe("signed out");
		await expect(page.getByTestId("account")).toHaveCount(0);
		await expect(page.locator("body")).not.toContainText(MEMBER.display_name);
		// and it changed nothing the first shop's till saved
		expect(await stored(page)).toMatchObject(saved);
		expect(await start(page, FIRST)).toBe("signed in");
		await expect(page.getByTestId("account")).toContainText(
			MEMBER.display_name,
		);
		// state transition: still so at the next start of each
		expect(await start(page, SECOND)).toBe("signed out");
		expect(await start(page, FIRST)).toBe("signed in");
	});
});

test.describe("a sign-in saved under the names of before, which carry no brand", () => {
	test.beforeEach(({ browserName }) => {
		test.skip(
			browserName !== "chromium",
			"the service worker's caches are read in Chromium",
		);
	});

	for (const names of ["system", "first"] as const) {
		test(`the one counter a device installed keeps its sign-in (${names} names): the till stays signed in after the update`, async ({
			page,
		}) => {
			await install(page, FIRST);
			await save(page, signInOfBefore(names));
			expect(await start(page, FIRST)).toBe("signed in");
			await expect(page.getByTestId("account")).toContainText(
				MEMBER.display_name,
			);
			// the migration path: the keys of before are now the brand's own, the member bound to the system and brand
			const now = await stored(page);
			expect(Object.keys(now).sort()).toEqual([
				"fnb-counter-auth.default.brand-1",
				"fnb-counter-keys.default.brand-1",
				"fnb-counter-member.default.brand-1",
				"fnb-counter-store.default.brand-1",
			]);
			expect(
				JSON.parse(now["fnb-counter-member.default.brand-1"] ?? "{}"),
			).toMatchObject({ system: "default", brand: "brand-1", userId: USER_ID });
			// a second shop's counter comes to the origin later: it starts signed out, the first stays signed in
			expect(await start(page, SECOND)).toBe("signed out");
			expect(await start(page, FIRST)).toBe("signed in");
		});
	}

	test("a new shop's till, opened for the first time on a device where the other shop's till is signed in, starts signed out", async ({
		page,
	}) => {
		await install(page, FIRST);
		await save(page, signInOfBefore("system"));
		const saved = await stored(page);
		expect(await start(page, SECOND)).toBe("signed out");
		await expect(page.locator("body")).not.toContainText(MEMBER.display_name);
		// nothing of before was changed, so the first shop's till still takes its own sign-in over
		expect(await stored(page)).toMatchObject(saved);
		expect(await start(page, FIRST)).toBe("signed in");
		expect(await start(page, SECOND)).toBe("signed out");
	});

	test("on a device that installed both shops' counters, neither till takes the sign-in of before", async ({
		page,
	}) => {
		await install(page, FIRST);
		await install(page, SECOND);
		await save(page, signInOfBefore("system"));
		const saved = await stored(page);
		expect(await start(page, SECOND)).toBe("signed out");
		expect(await start(page, FIRST)).toBe("signed out");
		const now = await stored(page);
		expect(now).toMatchObject(saved);
		expect(
			Object.keys(now)
				.filter((key) => /\.brand-[12](-|$)/.test(key))
				.sort(),
		).toEqual([
			"fnb-counter-keys.default.brand-1",
			"fnb-counter-keys.default.brand-2",
		]);
		// state transition: settled, so a later start does not take it either
		expect(await start(page, FIRST)).toBe("signed out");
	});
});
