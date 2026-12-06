import { expect, test } from "@playwright/test";
import { TABLE_SITE_ORIGIN } from "./ports";
import {
	addDish,
	closeRounds,
	database,
	tableShop,
	toConfirm,
	toMenu,
} from "./site";

// A table card's link when the ordering site is a static host's project page, served under a path of its origin
// (ADR-086, note of 2026-12-06; migration web_order_base_path): the origin's base_path goes into the printed link
// (app.table_web_link), and the build (base "./", hash routing) loads from that folder: its assets, the store's route
// from the card, the guest's session (web-order-session still matches the bare origin) and a placed round. The
// preview serves the build at the root, so the browser's requests under the folder are answered from the root; any
// request of the site outside the folder fails the test.

const BASE_PATH = "/synthetic-order/";

test.beforeEach(async () => {
	await closeRounds(tableShop());
});

test.afterEach(async () => {
	const sql = database();
	try {
		await sql`update app.web_order_origins set base_path = '/' where origin = ${TABLE_SITE_ORIGIN}`;
	} finally {
		await sql.end();
	}
});

test("a card's link under a project page's folder opens the table, the menu and places a round", async ({
	page,
}) => {
	const shop = tableShop();
	const card = shop.tables[0];
	if (card === undefined) throw new Error("no table seeded");
	const sql = database();
	let link: string;
	try {
		const [before] = await sql<{ link: string }[]>`
			select app.table_web_link(${shop.storeId}, ${card.token}) as link`;
		expect(before?.link).toBe(
			`${TABLE_SITE_ORIGIN}/#/s/${shop.storeCode}?t=${card.token}`,
		);
		await sql`update app.web_order_origins set base_path = ${BASE_PATH} where origin = ${TABLE_SITE_ORIGIN}`;
		const [after] = await sql<{ link: string }[]>`
			select app.table_web_link(${shop.storeId}, ${card.token}) as link`;
		link = after?.link ?? "";
	} finally {
		await sql.end();
	}
	expect(link).toBe(
		`${TABLE_SITE_ORIGIN}${BASE_PATH}#/s/${shop.storeCode}?t=${card.token}`,
	);

	const outside: string[] = [];
	await page.route(`${TABLE_SITE_ORIGIN}/**`, async (route) => {
		const url = new URL(route.request().url());
		if (!url.pathname.startsWith(BASE_PATH)) {
			outside.push(url.pathname);
			await route.fulfill({ status: 404, body: "outside the folder" });
			return;
		}
		// the page itself goes to the preview, whose fallback answers the folder with index.html as a project page's host
		// does (a page fulfilled here would lose its loopback address space, and Chromium would then refuse its calls to
		// the local session function)
		if (route.request().resourceType() === "document") {
			await route.continue();
			return;
		}
		url.pathname = `/${url.pathname.slice(BASE_PATH.length)}`;
		const response = await route.fetch({ url: url.toString() });
		await route.fulfill({ response });
	});

	await page.goto(link);
	await expect(page.getByTestId("landing-table")).toContainText(card.label);
	expect(new URL(page.url()).pathname).toBe(BASE_PATH);
	await toMenu(page);
	await addDish(page, "Trà tắc");
	await toConfirm(page);
	await page.getByTestId("confirm-submit").click();
	await expect(page.getByTestId("order")).toBeVisible();
	expect(page.url()).toMatch(
		new RegExp(`^${TABLE_SITE_ORIGIN}${BASE_PATH}#/don/[0-9a-f-]{36}$`),
	);
	expect(outside).toEqual([]);
});
