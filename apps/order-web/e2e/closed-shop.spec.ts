import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { E2E_SESSION_PORT, SITE_ORIGIN } from "./support/ports";
import { brandKeys } from "./support/site";

// The closed shop's way out (ISTQB: a use-case test of the guest who cannot order, a decision table over the gate's
// answer, and the security cases of the links). The suite's build carries the synthetic contact of
// e2e/fixtures/web-ordering.delivery.json (webOrdering.contact); the gate's answer is the test's own, so these cases
// need no stack: every request of the browser is answered or refused here, and one that goes anywhere but the site,
// the gate or the two stubbed pages a link opens fails the test. Nothing reaches Zalo, the example site or a project.
// Added with the review's findings: a closure of several days (decision table: the closure's last day against the
// opening the server names), a landing without a store (equivalence partitioning of the address), and a state
// transition over the page's clock (a refused landing left open overnight asks the gate again once, in the morning).

const SESSION_ORIGIN = `http://127.0.0.1:${E2E_SESSION_PORT}`;
const ZALO_CHAT = "https://zalo.me/0900000000";
const WEBSITE = "https://example.com/";
const STORE = "s-1";

/** 07:00 tomorrow at the shop (UTC+7), as the server would send the next opening */
function tomorrowAtSeven(): string {
	const today = new Intl.DateTimeFormat("en-CA", {
		timeZone: "Asia/Ho_Chi_Minh",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date());
	const next = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000);
	return `${next.toISOString().slice(0, 10)}T07:00:00+07:00`;
}

interface Gate {
	readonly status: number;
	readonly body: Readonly<Record<string, unknown>>;
	readonly retryAfter?: string;
}

interface Watch {
	/** how many times the gate was asked (its POSTs) */
	asked: number;
	/** requests that went anywhere but the site, the gate or a stubbed page */
	readonly outside: string[];
	/** the referrers the stubbed pages were asked with */
	readonly referrers: (string | undefined)[];
}

/**
 * Answers every request of the context itself: the site's files go on, the gate answers as told (one answer, or one
 * for each time it is asked), the rest never leaves.
 */
async function standIn(
	context: BrowserContext,
	answer: Gate | ((asked: number) => Gate),
): Promise<Watch> {
	const watch: Watch = { asked: 0, outside: [], referrers: [] };
	await context.route("**/*", async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin === SITE_ORIGIN) return route.continue();
		if (url.origin === SESSION_ORIGIN) {
			if (request.method() === "POST") watch.asked += 1;
			const gate = typeof answer === "function" ? answer(watch.asked) : answer;
			return route.fulfill({
				status: request.method() === "OPTIONS" ? 204 : gate.status,
				contentType: "application/json",
				headers: {
					"access-control-allow-origin": SITE_ORIGIN,
					"access-control-allow-headers":
						"authorization, apikey, content-type, x-client-info",
					"access-control-allow-methods": "POST, OPTIONS",
					"access-control-expose-headers": "retry-after",
					...(gate.retryAfter === undefined
						? {}
						: { "retry-after": gate.retryAfter }),
				},
				body: request.method() === "OPTIONS" ? "" : JSON.stringify(gate.body),
			});
		}
		if (request.url() === ZALO_CHAT || request.url() === WEBSITE) {
			watch.referrers.push(request.headers().referer);
			return route.fulfill({
				status: 200,
				contentType: "text/html; charset=utf-8",
				body: "<!doctype html><title>stub</title><p id=stub>a stub of the test</p>",
			});
		}
		watch.outside.push(request.url());
		return route.abort();
	});
	return watch;
}

async function watchPolicy(page: Page): Promise<void> {
	await page.addInitScript(() => {
		(window as unknown as { violations: string[] }).violations = [];
		document.addEventListener("securitypolicyviolation", (event) => {
			(window as unknown as { violations: string[] }).violations.push(
				`${event.violatedDirective} ${event.blockedURI}`,
			);
		});
	});
}

const violations = (page: Page) =>
	page.evaluate(
		() => (window as unknown as { violations: string[] }).violations,
	);

test("a closed shop: the words, when it opens again, its Zalo chat, its phone and its website", async ({
	page,
	context,
}) => {
	const watch = await standIn(context, {
		status: 422,
		body: {
			state: "refused",
			refusal: "not_accepting",
			ordering: {
				accepting: false,
				reason: "closed_now",
				opens_at: tomorrowAtSeven(),
				closes_at: null,
			},
		},
	});
	await watchPolicy(page);
	await page.goto(`/#/giao-hang/${STORE}`);
	const refused = page.getByTestId("landing-refused");
	await expect(refused).toHaveAttribute("data-refusal", "not_accepting");
	await expect(refused.getByRole("alert")).toHaveText(
		"Quán chưa nhận đơn giao lúc này",
	);
	await expect(page.getByTestId("shop-contact-hours")).toHaveText(
		"Mở lại lúc 07:00 ngày mai",
	);

	// (a) the Zalo chat: a new tab, no opener, no referrer
	const zalo = page.getByTestId("shop-contact-zalo");
	await expect(zalo).toHaveAttribute("href", ZALO_CHAT);
	await expect(zalo).toHaveAttribute("target", "_blank");
	await expect(zalo).toHaveAttribute("rel", "noopener noreferrer");
	await expect(zalo).toHaveAccessibleName(
		"Nhắn Zalo cho quán (mở trong thẻ mới)",
	);
	// (b) the phone: a tel: link with the number as people read it
	const phone = page.getByTestId("shop-contact-phone");
	await expect(phone).toHaveAttribute("href", "tel:0900000000");
	await expect(phone).toHaveText("Gọi quán 0900 000 000");
	// (c) the shop's website
	const website = page.getByTestId("shop-contact-website");
	await expect(website).toHaveAttribute("href", WEBSITE);
	await expect(website).toHaveText("Về trang của quán");

	// a finger reaches each of them, and the screen fits a phone of 390 and of 360 px
	for (const link of [zalo, phone, website]) {
		const box = await link.boundingBox();
		expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
	}
	for (const width of [390, 360]) {
		await page.setViewportSize({ width, height: 780 });
		const widths = await page.evaluate(() => ({
			scroll: document.documentElement.scrollWidth,
			view: window.innerWidth,
		}));
		expect(widths.scroll, `${width} px scrolls sideways`).toBeLessThanOrEqual(
			widths.view,
		);
	}

	// nothing of a refused gate is kept, the page's policy holds, and it asked no host but its own and the gate
	expect(await brandKeys(page)).toEqual([]);
	expect(await violations(page)).toEqual([]);
	expect(watch.outside).toEqual([]);
	expect(watch.referrers).toEqual([]);

	// the chat opens beside the page: the new tab cannot reach the ordering page, and is told nothing of it
	const [chat] = await Promise.all([
		context.waitForEvent("page"),
		zalo.click(),
	]);
	await chat.waitForLoadState();
	expect(chat.url()).toBe(ZALO_CHAT);
	expect(await chat.evaluate(() => window.opener)).toBeNull();
	expect(await chat.evaluate(() => document.referrer)).toBe("");
	await chat.close();
	await expect(refused).toBeVisible();

	// the website link leaves the page for the shop's site, again without a referrer
	await website.click();
	await page.waitForURL(WEBSITE);
	expect(await page.evaluate(() => document.referrer)).toBe("");
	expect(watch.referrers).toEqual([undefined, undefined]);
	expect(watch.outside).toEqual([]);
});

test("a shop whose counter is not open yet tells until when the shop is open", async ({
	page,
	context,
}) => {
	const closes = new Date(Date.now() + 2 * 3_600_000).toISOString();
	const watch = await standIn(context, {
		status: 422,
		body: {
			state: "refused",
			refusal: "not_accepting",
			ordering: {
				accepting: false,
				reason: "no_staff_online",
				opens_at: null,
				closes_at: closes,
			},
		},
	});
	await page.goto(`/#/giao-hang/${STORE}`);
	await expect(page.getByTestId("shop-contact-hours")).toHaveAttribute(
		"data-hours",
		"open_until",
	);
	await expect(page.getByTestId("shop-contact-hours")).toContainText(
		"Quán đang mở cửa đến",
	);
	await expect(page.getByTestId("shop-contact").getByRole("link")).toHaveCount(
		3,
	);
	expect(watch.outside).toEqual([]);
});

// decision table: the gate's answer → the retry and the contact
for (const row of [
	{ refusal: "blocked", status: 422, retry: false },
	{ refusal: "mode_not_offered", status: 422, retry: false },
	{ refusal: "store_unknown", status: 422, retry: false },
	{ refusal: "busy_try_later", status: 429, retry: true },
	{ refusal: "over_capacity", status: 429, retry: true },
] as const)
	test(`the gate answers ${row.refusal}: the words, ${row.retry ? "a retry, " : ""}the contact and no hours`, async ({
		page,
		context,
	}) => {
		const watch = await standIn(context, {
			status: row.status,
			body: { state: "refused", refusal: row.refusal },
			...(row.retry ? { retryAfter: "60" } : {}),
		});
		await watchPolicy(page);
		await page.goto(`/#/giao-hang/${STORE}`);
		await expect(page.getByTestId("landing-refused")).toHaveAttribute(
			"data-refusal",
			row.refusal,
		);
		await expect(page.getByTestId("landing-retry")).toHaveCount(
			row.retry ? 1 : 0,
		);
		await expect(
			page.getByTestId("shop-contact").getByRole("link"),
		).toHaveCount(3);
		await expect(page.getByTestId("shop-contact-hours")).toHaveCount(0);
		expect(await violations(page)).toEqual([]);
		expect(watch.outside).toEqual([]);
	});

test("without a network the page offers a retry and no contact (the gate was never reached)", async ({
	page,
	context,
}) => {
	await context.route("**/*", (route) =>
		new URL(route.request().url()).origin === SITE_ORIGIN
			? route.continue()
			: route.abort("internetdisconnected"),
	);
	await page.goto(`/#/giao-hang/${STORE}`);
	await expect(page.getByTestId("landing-refused")).toHaveAttribute(
		"data-refusal",
		"network",
	);
	await expect(page.getByTestId("landing-retry")).toBeVisible();
	await expect(page.getByTestId("shop-contact")).toHaveCount(0);
});

/** the shop's date (UTC+7) a number of days from today, YYYY-MM-DD */
function shopDate(daysAhead: number): string {
	const today = new Intl.DateTimeFormat("en-CA", {
		timeZone: "Asia/Ho_Chi_Minh",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date());
	return new Date(Date.parse(`${today}T00:00:00Z`) + daysAhead * 86_400_000)
		.toISOString()
		.slice(0, 10);
}

// decision table: a closure's last day against the opening the server names from the regular hours alone
for (const row of [
	{ name: "a closure of five more days", lastDay: 5, hours: false },
	{ name: "a closure whose last day is tomorrow", lastDay: 1, hours: false },
	{ name: "a day off that ends today", lastDay: 0, hours: true },
] as const)
	test(`${row.name}: the opening named for tomorrow is ${row.hours ? "told" : "not told"}`, async ({
		page,
		context,
	}) => {
		const watch = await standIn(context, {
			status: 422,
			body: {
				state: "refused",
				refusal: "not_accepting",
				ordering: {
					accepting: false,
					reason: "closed_today",
					opens_at: tomorrowAtSeven(),
					closes_at: `${shopDate(0)}T23:59:00+07:00`,
					closure_reason: "a day off",
					closure_ends_on: shopDate(row.lastDay),
				},
			},
		});
		await page.goto(`/#/giao-hang/${STORE}`);
		await expect(
			page.getByTestId("landing-refused").getByRole("alert"),
		).toHaveText("Quán chưa nhận đơn giao lúc này");
		await expect(
			page.getByTestId("shop-contact").getByRole("link"),
		).toHaveCount(3);
		if (row.hours)
			await expect(page.getByTestId("shop-contact-hours")).toHaveText(
				"Mở lại lúc 07:00 ngày mai",
			);
		else {
			await expect(page.getByTestId("shop-contact-hours")).toHaveCount(0);
			// neither an opening nor "open until": the shop is closed for the day
			await expect(page.getByText("Mở lại lúc")).toHaveCount(0);
			await expect(page.getByText("Quán đang mở cửa")).toHaveCount(0);
		}
		expect(watch.outside).toEqual([]);
	});

// equivalence partitioning of the address: no store named (the build names none), and a code that is no code
for (const address of ["/", "/#/giao-hang", "/#/giao-hang/bad!code"])
	test(`a landing without a store (${address}) shows the way to the shop and asks nothing of the gate`, async ({
		page,
		context,
	}) => {
		const watch = await standIn(context, {
			status: 500,
			body: { state: "failed" },
		});
		await watchPolicy(page);
		await page.goto(address);
		await expect(page.getByTestId("landing-no-store")).toHaveText(
			"Mở trang đặt món từ đường dẫn của quán.",
		);
		const contact = page.getByTestId("shop-contact");
		await expect(contact.getByRole("link")).toHaveCount(3);
		await expect(page.getByTestId("shop-contact-zalo")).toHaveAttribute(
			"href",
			ZALO_CHAT,
		);
		await expect(page.getByTestId("shop-contact-zalo")).toHaveAttribute(
			"rel",
			"noopener noreferrer",
		);
		await expect(page.getByTestId("shop-contact-website")).toHaveAttribute(
			"href",
			WEBSITE,
		);
		await expect(page.getByTestId("shop-contact-hours")).toHaveCount(0);
		for (const link of await contact.getByRole("link").all()) {
			const box = await link.boundingBox();
			expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
		}
		// no store, so no gate: nothing was asked, kept or broken
		expect(watch.asked).toBe(0);
		expect(await brandKeys(page)).toEqual([]);
		expect(await violations(page)).toEqual([]);
		expect(watch.outside).toEqual([]);
	});

test("a refused landing left open overnight: the opening is today's after midnight, and once it has passed the gate is asked again, once", async ({
	page,
	context,
}) => {
	// state transition over the page's clock: 23:00 at the shop, the shop opens at 07:00
	await page.clock.install({ time: new Date("2026-12-10T23:00:00+07:00") });
	const watch = await standIn(context, (asked) =>
		asked <= 1
			? {
					status: 422,
					body: {
						state: "refused",
						refusal: "not_accepting",
						ordering: {
							accepting: false,
							reason: "closed_now",
							opens_at: "2026-12-11T07:00:00+07:00",
							closes_at: null,
						},
					},
				}
			: {
					// the morning's answer: the shop is open, its counter not signed in yet
					status: 422,
					body: {
						state: "refused",
						refusal: "not_accepting",
						ordering: {
							accepting: false,
							reason: "no_staff_online",
							opens_at: null,
							closes_at: "2026-12-11T22:00:00+07:00",
						},
					},
				},
	);
	await page.goto(`/#/giao-hang/${STORE}`);
	const hours = page.getByTestId("shop-contact-hours");
	await expect(hours).toHaveText("Mở lại lúc 07:00 ngày mai");
	expect(watch.asked).toBe(1);

	// 01:00: the same opening is today's, and nothing was asked
	await page.clock.fastForward("02:00:00");
	await expect(hours).toHaveText("Mở lại lúc 07:00 hôm nay");
	expect(watch.asked).toBe(1);

	// 08:30, the guest looks at the tab again: the night's answer is not on the screen any more
	await page.clock.fastForward("07:30:00");
	await expect(hours).toHaveText("Quán đang mở cửa đến 22:00");
	await expect(page.getByText("ngày mai")).toHaveCount(0);
	await expect(page.getByText("Mở lại lúc")).toHaveCount(0);
	expect(watch.asked).toBe(2);

	// the morning goes on: the new answer names no opening, so nothing more is asked
	await page.clock.fastForward("01:00:00");
	await expect(hours).toHaveText("Quán đang mở cửa đến 22:00");
	expect(watch.asked).toBe(2);
	expect(watch.outside).toEqual([]);
});
