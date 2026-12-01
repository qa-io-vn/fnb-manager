import type { Sql } from "postgres";
import type { SeededTenant } from "../test/support/seed";
import {
	expect,
	expectNoHorizontalScroll,
	nav,
	signIn,
	test,
} from "./support/fixtures";
import { E2E_APP_PORT, E2E_BRAND_URL, E2E_NEUTRAL_URL } from "./support/ports";

// counter:e2e/brand-name (the brand's name from the database), on the deploy's neutral build (COUNTER_NEUTRAL_BRAND=1: no
// brand file, no title, E2E_NEUTRAL_PORT), through the real sign-in function, the mock Zalo and the local stack:
// - use case: before the sign-in the screen says a line without a brand; after it, the top bar of an owner, a manager and
//   a staff member (who cannot read the table `brands`) shows the display name of the brand of the store; the owner's edit
//   shows at the next load; the document title stays "Quầy";
// - error guessing (security): a name with quotes and script-like words is text and runs nothing (since ADR-081 the
//   database refuses < and > in a brand name); a name of 80 characters does not
//   push the pills, the account or the clock off the bar at either tablet width (no horizontal scroll);
// - failure: a call that fails (the server answers 500) leaves no name, no alert and no toast, and the counter works
//   (the sections are there, the queue opens);
// - regression: the builds that have a title (brand-1 with the synthetic one, brand-3 with its brand file) keep it and
//   make no call for the name: a brand file's title wins.

const SEEDED_NAME = "Synthetic brand";
const INVENTED = /Quán Mẫu|Sample Shop/;

test.use({ baseURL: E2E_NEUTRAL_URL });

async function rename(db: Sql, seeded: SeededTenant, name: string) {
	await db`update public.brands set display_name = ${name} where id = ${seeded.brandId}`;
}

test.afterEach(async ({ db, seeded }) => {
	await rename(db, seeded, SEEDED_NAME);
});

test("before the sign-in the screen says a line without a brand, and the document title is Quầy", async ({
	page,
	seeded,
}) => {
	expect(seeded.slug).toMatch(/^ct-e2e-/);
	await page.goto("/");
	await expect(page.getByTestId("sign-in-zalo")).toBeVisible();
	await expect(page.getByRole("heading", { level: 1 })).toHaveText(
		"Quầy · Nội bộ",
	);
	await expect(page).toHaveTitle("Quầy");
	expect(await page.locator("body").textContent()).not.toMatch(INVENTED);
	await page.goto("/?lang=en");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText(
		"Counter · Staff",
	);
});

for (const who of ["owner", "manager", "staff"] as const) {
	test(`the top bar of the ${who} shows the brand's display name after the sign-in`, async ({
		page,
		seeded,
	}) => {
		await signIn(page, seeded.people[who]);
		await expect(page.getByTestId("brand-name")).toHaveText(SEEDED_NAME);
		const header = page.getByRole("banner");
		await expect(header).toContainText("Quầy");
		await expect(header).not.toContainText("Quán Mẫu");
		await expect(page.getByTestId("account")).toContainText(
			seeded.people[who].name,
		);
		await expect(page).toHaveTitle("Quầy");
		await expect(nav(page, "orders")).toBeVisible();
	});
}

test("the owner's edit of the name shows at the next load, for a staff member", async ({
	page,
	seeded,
	db,
}) => {
	await signIn(page, seeded.people.staff);
	await expect(page.getByTestId("brand-name")).toHaveText(SEEDED_NAME);
	await rename(db, seeded, "Thương hiệu đã đổi");
	await page.reload();
	await expect(page.getByTestId("brand-name")).toHaveText("Thương hiệu đã đổi");
});

// a route does not see the calls of a page that a service worker controls (WebKit), so the worker is left out of this case
test.describe("a call that fails", () => {
	test.use({ serviceWorkers: "block" });

	test("leaves no name, no alert and no toast, and the counter works", async ({
		page,
		seeded,
	}) => {
		let asked = 0;
		await page.route("**/rest/v1/rpc/counter_brand", async (route) => {
			asked += 1;
			await route.fulfill({
				status: 500,
				contentType: "application/json",
				headers: { "access-control-allow-origin": "*" },
				body: JSON.stringify({ code: "XX000", message: "synthetic failure" }),
			});
		});
		await signIn(page, seeded.people.staff);
		await expect.poll(() => asked).toBeGreaterThan(0);
		await expect(page.getByTestId("account")).toBeVisible();
		await expect(page.getByTestId("brand-name")).toHaveCount(0);
		await expect(page.getByRole("alert")).toHaveCount(0);
		await expect(page.getByRole("status")).toHaveCount(0);
		for (const section of ["orders", "tables", "menu", "shift"]) {
			await expect(nav(page, section)).toBeVisible();
		}
		await nav(page, "orders").click();
		await expect(page.getByTestId("brand-name")).toHaveCount(0);
		await expect(page.getByTestId("connection")).toBeVisible();
	});
});

test("a name with quotes and script-like words is text and runs nothing", async ({
	page,
	seeded,
	db,
}) => {
	// since ADR-081 a brand name holds no < or > (brands_display_name_plain): quotes, an ampersand and an attribute stand in
	const markup = 'Trà "x" onerror="window.__xss=1" & \'b\'';
	await rename(db, seeded, markup);
	await signIn(page, seeded.people.manager);
	await expect(page.getByTestId("brand-name")).toHaveText(markup);
	expect(await page.locator("header img, header b").count()).toBe(0);
	expect(
		await page.evaluate(() => (window as { __xss?: number }).__xss),
	).toBeUndefined();
});

test("a name of 80 characters leaves the pills, the account and the clock on the bar, with no horizontal scroll", async ({
	page,
	seeded,
	db,
}) => {
	await rename(db, seeded, "Đ".repeat(80));
	await signIn(page, seeded.people.owner);
	const name = page.getByTestId("brand-name");
	await expect(name).toHaveText("Đ".repeat(80));
	await expectNoHorizontalScroll(page);
	const [nameBox, accountBox] = await Promise.all([
		name.boundingBox(),
		page.getByTestId("account").boundingBox(),
	]);
	expect(nameBox).not.toBeNull();
	expect(accountBox).not.toBeNull();
	// the name is cut by the layout before it reaches the account
	expect((nameBox?.x ?? 0) + (nameBox?.width ?? 0)).toBeLessThanOrEqual(
		(accountBox?.x ?? 0) + 1,
	);
	await expect(page.getByTestId("connection")).toBeVisible();
});

for (const [name, url] of [
	["the synthetic brand-1 build", `http://127.0.0.1:${E2E_APP_PORT}`],
	["the brand-3 build with its brand file", E2E_BRAND_URL],
] as const) {
	test.describe(`${name}`, () => {
		test.use({ baseURL: url });

		test("keeps its own title in the top bar and makes no call for the name", async ({
			page,
			seeded,
		}) => {
			const asked: string[] = [];
			page.on("request", (request) => {
				if (request.url().includes("counter_brand")) asked.push(request.url());
			});
			await signIn(page, seeded.people.staff);
			await expect(page.getByTestId("brand-name")).toBeVisible();
			await expect(page.getByTestId("brand-name")).not.toHaveText(SEEDED_NAME);
			await expect(page.getByTestId("brand-name")).toContainText(/Quán Mẫu/);
			await page.waitForLoadState("networkidle");
			expect(asked).toEqual([]);
		});
	});
}
