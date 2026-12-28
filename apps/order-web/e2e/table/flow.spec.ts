import { expect, test } from "@playwright/test";
import {
	addDish,
	closeRounds,
	database,
	phoneContext,
	placeRound,
	scan,
	tableShop,
	toConfirm,
	toMenu,
} from "./site";

// Table mode, end to end (2D′; design proposal 2.3 table screens 1–8 and 2.10): a guest scans the card of Bàn 5, reads
// the menu (with the brand kit's dish drawings), fills a basket, confirms the round the server priced, follows it, and
// sees what the table ordered; the table's other phone sees the same tab; the call sheet sends a reason.

test.beforeEach(async () => {
	await closeRounds(tableShop());
});

test("scan → menu → basket → confirm → round status, the token out of the address", async ({
	page,
}) => {
	const shop = tableShop();
	const placed: Record<string, unknown>[] = [];
	page.on("request", (request) => {
		if (request.url().endsWith("/rest/v1/rpc/customer_place_order"))
			placed.push(
				JSON.parse(request.postData() ?? "{}") as Record<string, unknown>,
			);
	});
	await scan(page, shop, 0);
	// the card's token is sent once through the gate, then taken out of the address
	await expect(page).toHaveURL(new RegExp(`#/s/${shop.storeCode}$`));
	await expect(page.getByTestId("landing-table")).toHaveText(
		"Bàn 5, chào bạn.",
	);
	await expect(page.getByTestId("site-table")).toHaveText("Bàn 5");
	await expect(page.getByTestId("landing-accepting")).toHaveAttribute(
		"data-accepting",
		"yes",
	);
	await toMenu(page);
	// the kit's drawing of "Ốc …" on the menu, the platform's mark for a dish without one
	const snail = page
		.getByTestId("menu-item")
		.filter({ hasText: "Ốc hương xào bơ" });
	await expect(snail.getByTestId("menu-item-art")).toHaveAttribute(
		"src",
		/assets\/kit\/dia-oc\.svg$/,
	);
	await expect(
		page
			.getByTestId("menu-item")
			.filter({ hasText: "Trà tắc" })
			.getByTestId("menu-item-art"),
	).toHaveCount(0);
	// the dish's own page shows the same drawing, and the platform's mark for a dish without one
	await snail.getByTestId("menu-item-name").click();
	await expect(page.getByTestId("item-art")).toHaveAttribute(
		"src",
		/assets\/kit\/dia-oc\.svg$/,
	);
	await page.goBack();
	await page
		.getByTestId("menu-item")
		.filter({ hasText: "Trà tắc" })
		.getByTestId("menu-item-name")
		.click();
	await expect(page.getByTestId("item-photo")).toBeVisible();
	await expect(page.getByTestId("item-art")).toHaveCount(0);
	await page.goBack();
	await addDish(page, "Ốc hương xào bơ");
	await addDish(page, "Trà tắc");
	await toConfirm(page);
	await expect(page.getByTestId("confirm-table")).toHaveText("Đơn của Bàn 5");
	await expect(page.getByTestId("confirm-total")).toHaveAttribute(
		"data-total",
		"110000",
	);
	await expect(page.getByTestId("confirm-payment")).toContainText(
		"Thanh toán khi ăn xong",
	);
	await page.getByTestId("confirm-submit").click();
	await expect(page.getByTestId("order")).toBeVisible();
	// nobody at the shop has taken it on yet: the page says sent, not that the kitchen has it
	await expect(page.getByTestId("order-headline")).toHaveText("Đã gửi đơn");
	await expect(page.getByTestId("round-steps")).toHaveAttribute(
		"data-step",
		"placed",
	);
	await expect(page.getByTestId("order-payment")).toHaveText(
		"Chưa thanh toán (trả khi ăn xong)",
	);
	await expect(page.getByTestId("order-total")).toHaveAttribute(
		"data-total",
		"110000",
	);
	expect(placed).toHaveLength(1);
	expect(placed[0]?.p_request).toMatchObject({
		type: "table",
		payment: "counter",
		expected_total: 110000,
		table_token: shop.tables[0]?.token,
	});
	expect(
		(placed[0]?.p_request as Record<string, unknown> | undefined)?.request_id,
	).toMatch(/^[0-9a-f-]{36}$/);
	// the kitchen starts it: the poll moves the round on
	const sql = database();
	try {
		await sql`update public.orders set status = 'preparing', preparing_at = now() where tenant_id = ${shop.tenantId}`;
	} finally {
		await sql.end();
	}
	await expect(page.getByTestId("round-steps")).toHaveAttribute(
		"data-step",
		"preparing",
		{ timeout: 15_000 },
	);
	await expect(page.getByTestId("round-cancel")).toHaveCount(0);
	// no ETA on a table's round, no address, no phone
	await expect(page.getByTestId("order")).not.toContainText("phút");
});

test("a lost answer sends the same request_id again: one round", async ({
	page,
}) => {
	const shop = tableShop();
	await scan(page, shop, 0);
	await toMenu(page);
	await addDish(page, "Sò điệp nướng");
	await toConfirm(page);
	const ids: string[] = [];
	let first = true;
	await page.route("**/rest/v1/rpc/customer_place_order", async (route) => {
		const body = JSON.parse(route.request().postData() ?? "{}") as {
			p_request: { request_id: string };
		};
		ids.push(body.p_request.request_id);
		if (first) {
			first = false;
			// the round is made, the answer is lost
			await route.fetch();
			await route.abort("connectionreset");
			return;
		}
		await route.continue();
	});
	await page.getByTestId("confirm-submit").click();
	await expect(page.getByTestId("confirm-problem")).toHaveAttribute(
		"data-refusal",
		"lost",
	);
	await page.getByTestId("confirm-submit").click();
	await expect(page.getByTestId("order")).toBeVisible();
	expect(ids).toHaveLength(2);
	expect(ids[1]).toBe(ids[0]);
	const sql = database();
	try {
		const [row] = await sql<
			{ count: number }[]
		>`select count(*)::integer as count from public.orders where tenant_id = ${shop.tenantId}`;
		expect(row?.count).toBe(1);
	} finally {
		await sql.end();
	}
});

test("two phones at Bàn 5 both see what the table ordered and one running total", async ({
	page,
	browser,
}) => {
	const shop = tableShop();
	const other = await phoneContext(browser);
	const second = await other.newPage();
	try {
		await scan(page, shop, 0);
		await placeRound(page, ["Ốc hương xào bơ"]);
		await scan(second, shop, 0);
		await placeRound(second, ["Ốc hương xào bơ", "Trà tắc"]);
		for (const phone of [page, second]) {
			await phone.goto("/#/ban");
			await expect(phone.getByTestId("tab-title")).toHaveText("Bàn 5 đã gọi");
			await expect(phone.getByTestId("tab-round")).toHaveCount(2);
			await expect(
				phone.locator('[data-testid="tab-round"][data-mine="yes"]'),
			).toHaveCount(1);
			await expect(phone.getByTestId("tab-totals")).toHaveAttribute(
				"data-total",
				"205000",
			);
			// the same dish from two phones is one line of the tab
			await expect(
				phone.getByTestId("tab-dish").filter({ hasText: "Ốc hương xào bơ" }),
			).toHaveAttribute("data-quantity", "2");
		}
		// another table sees none of it
		const third = await (await phoneContext(browser)).newPage();
		await scan(third, shop, 1);
		await third.goto("/#/ban");
		await expect(third.getByTestId("tab-empty")).toBeVisible();
		await third.context().close();
		// a third round from the first phone shows on the second through the poll
		await placeRound(page, ["Sò điệp nướng"]);
		await expect(second.getByTestId("tab-round")).toHaveCount(3, {
			timeout: 15_000,
		});
		await expect(second.getByTestId("tab-totals")).toHaveAttribute(
			"data-total",
			"285000",
		);
	} finally {
		await other.close();
	}
});

test("the call sheet sends a reason: 'Đã gọi · Tính tiền' on every phone until staff clear it", async ({
	page,
	browser,
}) => {
	const shop = tableShop();
	await scan(page, shop, 0);
	await page.getByTestId("call-open").click();
	await expect(page.getByTestId("call-sheet")).toBeVisible();
	await page.locator('[data-testid="call-reason"][data-reason="bill"]').click();
	await expect(page.getByTestId("call-called")).toHaveText(
		"Đã gọi · Tính tiền",
	);
	await expect(page.getByTestId("call-toast")).toBeVisible();
	await page.locator('[data-testid="call-reason"][data-reason="ice"]').click();
	await expect(page.getByTestId("call-called")).toHaveText(
		"Đã gọi · Tính tiền, Thêm đá",
	);
	await page.getByTestId("call-close").click();
	const other = await phoneContext(browser);
	try {
		const second = await other.newPage();
		await scan(second, shop, 0);
		await second.goto("/#/ban");
		await expect(second.getByTestId("tab-call")).toHaveText(
			"Đã gọi · Tính tiền, Thêm đá",
		);
		const sql = database();
		try {
			const [call] = await sql<
				{ reasons: string[] }[]
			>`select reasons from public.table_calls where tenant_id = ${shop.tenantId} and acknowledged_at is null`;
			expect(call?.reasons).toEqual(["bill", "ice"]);
			await sql`update public.table_calls set acknowledged_at = now() where tenant_id = ${shop.tenantId}`;
		} finally {
			await sql.end();
		}
		await expect(second.getByTestId("tab-call")).toHaveCount(0, {
			timeout: 15_000,
		});
	} finally {
		await other.close();
	}
});

test("a menu change shows through the version poll", async ({ page }) => {
	const shop = tableShop();
	await scan(page, shop, 0);
	await toMenu(page);
	const sql = database();
	try {
		await sql`update public.menu_items set name = 'Trà tắc mật ong' where tenant_id = ${shop.tenantId} and name = 'Trà tắc'`;
		await expect(
			page.getByTestId("menu-item").filter({ hasText: "Trà tắc mật ong" }),
		).toBeVisible({
			timeout: 20_000,
		});
	} finally {
		await sql`update public.menu_items set name = 'Trà tắc' where tenant_id = ${shop.tenantId} and name = 'Trà tắc mật ong'`;
		await sql.end();
	}
});
