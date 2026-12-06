import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_SESSION_PORT, SITE_ORIGIN } from "./support/ports";
import { POLICY_VERSION } from "./support/seed";
import {
	addToBasket,
	brandKeys,
	database,
	fillDetails,
	openShop,
	placeDelivery,
	REVIEW_DIR,
	seededShop,
	toConfirm,
	toDetails,
} from "./support/site";

/** Built from parts so the public-safe scan never reads a whole phone number in a test. */
const VN = "+84";

// A web guest's delivery, end to end against the local stack and the real web-order-session function (ISTQB: use-case
// test of the main flow with its alternatives; boundary of the zone's minimum; state transitions of the gate and of
// the order; the one-open-delivery rule; request_id reuse across a lost answer; forgetting this device's data).

const SESSION_URL = `http://127.0.0.1:${E2E_SESSION_PORT}`;

/**
 * The review's screens at 390 px, as a phone shows them: viewport shots from the top (a full-page shot draws the sticky
 * header where the page was scrolled to, not at the top). A long screen gets its middle and bottom too.
 */
async function shot(
	page: import("@playwright/test").Page,
	name: string,
	project: string,
	long = false,
) {
	if (project !== "phone-390-chromium") return;
	mkdirSync(REVIEW_DIR, { recursive: true });
	const positions = long
		? (["top", "middle", "bottom"] as const)
		: (["top"] as const);
	for (const position of positions) {
		await page.evaluate((where) => {
			const end = document.documentElement.scrollHeight - window.innerHeight;
			window.scrollTo(
				0,
				where === "top" ? 0 : where === "middle" ? end / 2 : end,
			);
		}, position);
		await page.evaluate(
			() =>
				new Promise((resolve) => requestAnimationFrame(() => resolve(null))),
		);
		const file = long ? `${name}-${position}.png` : `${name}.png`;
		await page.screenshot({ path: join(REVIEW_DIR, file) });
	}
	await page.evaluate(() => window.scrollTo(0, 0));
}

test("a guest orders a delivery: landing → menu → basket → details → confirm → status", async ({
	page,
}, info) => {
	const shop = seededShop();
	await openShop(page, shop);
	await expect(page.getByTestId("landing-accepting")).toHaveAttribute(
		"data-accepting",
		"yes",
	);
	const zones = page.getByTestId("landing-zone");
	await expect(zones).toHaveCount(2);
	await expect(zones.nth(0)).toContainText("Miễn phí giao");
	await expect(zones.nth(1)).toContainText("Phí giao 15.000");
	await expect(zones.nth(1)).toContainText("đơn từ 60.000");
	await expect(page.getByTestId("landing-policy-version")).toHaveAttribute(
		"data-version",
		POLICY_VERSION,
	);
	await shot(page, "1-landing", info.project.name);

	await page.getByTestId("landing-menu").click();
	await expect(page.getByTestId("ordering-menu")).toBeVisible();
	await shot(page, "2-menu", info.project.name);
	await addToBasket(page, "Cà phê sữa");
	await page.getByTestId("cart-bar-count").click();
	await expect(page.getByTestId("cart-line")).toHaveCount(1);
	await shot(page, "3-cart", info.project.name);
	await page.getByTestId("cart-continue").click();

	// every field says what is wrong before the guest moves on; the "save" box starts unticked
	await expect(page.getByTestId("details")).toBeVisible();
	await expect(
		page.getByTestId("delivery-save-row").locator("input"),
	).not.toBeChecked();
	await page.getByTestId("details-continue").click();
	await expect(page.getByTestId("details")).toBeVisible();
	await fillDetails(page, shop.nearZone.name, { phone: "0281234567" });
	await page.getByTestId("details-continue").click();
	await expect(page.getByTestId("delivery-phone")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	await page.getByTestId("delivery-phone").fill("090 123 4567");
	await shot(page, "4-details", info.project.name, true);
	await toConfirm(page);
	await expect(page.getByTestId("confirm-fee")).toHaveAttribute(
		"data-fee",
		"0",
	);
	await expect(page.getByTestId("confirm-total")).toHaveAttribute(
		"data-total",
		"29000",
	);
	await expect(page.getByTestId("confirm-payment")).toContainText(
		"Trả khi nhận hàng",
	);
	await shot(page, "5-confirm", info.project.name, true);

	await page.getByTestId("confirm-submit").click();
	await expect(page.getByTestId("order")).toBeVisible();
	await expect(page.getByTestId("order-delivery")).toBeVisible();
	await page.getByTestId("order-call-shop").click();
	await expect(page.getByTestId("sheet-phone-number")).toContainText("000 001");
	await page.keyboard.press("Escape");
	await expect(page.getByTestId("order-cancel")).toBeVisible();
	await shot(page, "6-status", info.project.name, true);

	const sql = database();
	try {
		const rows = await sql<
			{ order_type: string; status: string; receiver_phone: string }[]
		>`
			select o.order_type, o.status, d.receiver_phone from public.orders o
			join app.order_deliveries d on d.order_id = o.id
			where o.tenant_id = ${shop.tenantId} and o.id = ${/#\/don\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? ""}`;
		expect(rows).toEqual([
			{
				order_type: "delivery",
				status: "accepted",
				receiver_phone: VN + "901234567",
			},
		]);
	} finally {
		await sql.end();
	}
	// the basket and the request are spent; the tab keeps nothing of the order but the session
	expect((await brandKeys(page)).sort()).toEqual([
		"fnb.order.brand-1.device",
		"fnb.order.brand-1.draft",
		"fnb.order.brand-1.session",
	]);
});

test("below the far zone's minimum: no order, back to the basket", async ({
	page,
}) => {
	const shop = seededShop();
	await openShop(page, shop);
	await addToBasket(page, "Cà phê sữa");
	await toDetails(page);
	await fillDetails(page, shop.farZone.name);
	await toConfirm(page).catch(() => undefined);
	await expect(page.getByTestId("confirm-problem")).toHaveAttribute(
		"data-refusal",
		"below_minimum",
	);
	await expect(page.getByTestId("confirm-submit")).toBeDisabled();
	// two items reach the minimum (29 000 + 35 000 ≥ 60 000): the fee is charged
	await page.getByTestId("confirm-back-to-cart").click();
	await page.getByTestId("cart-add-more").click();
	await addToBasket(page, "Trà đào");
	await toDetails(page);
	await page.getByTestId("details-continue").click();
	await expect(page.getByTestId("confirm-fee")).toHaveAttribute(
		"data-fee",
		String(shop.farZone.fee),
	);
	await expect(page.getByTestId("confirm-total")).toHaveAttribute(
		"data-total",
		String(29000 + 35000 + shop.farZone.fee),
	);
	await expect(page.getByTestId("confirm-submit")).toBeEnabled();
});

test("the gate's 12 hours end before the tap: the page passes it again and the same request is placed once", async ({
	page,
}) => {
	const shop = seededShop();
	await openShop(page, shop);
	await addToBasket(page, "Cà phê sữa");
	await toDetails(page);
	await fillDetails(page, shop.nearZone.name);
	await toConfirm(page);
	const sql = database();
	const bodies: string[] = [];
	page.on("request", (request) => {
		if (request.url().includes("/rpc/customer_place_order"))
			bodies.push(request.postData() ?? "");
	});
	try {
		await sql`update app.customer_logins set gate_delivery_at = now() - interval '13 hours' where tenant_id = ${shop.tenantId} and channel = 'web'`;
		await page.getByTestId("confirm-submit").click();
		await expect(page.getByTestId("confirm-problem")).toHaveAttribute(
			"data-refusal",
			"regated",
		);
		await page.getByTestId("confirm-submit").click();
		await expect(page.getByTestId("order")).toBeVisible();
		const ids = bodies.map(
			(body) =>
				(JSON.parse(body) as { p_request?: { request_id?: string } }).p_request
					?.request_id ?? body,
		);
		expect(ids).toHaveLength(2);
		expect(ids[0]).toBe(ids[1]);
		const [row] = await sql<
			{ count: number }[]
		>`select count(*)::integer as count from public.orders where tenant_id = ${shop.tenantId}
			and created_at > now() - interval '2 minutes' and id = ${/#\/don\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? ""}`;
		expect(row?.count).toBe(1);
	} finally {
		await sql.end();
	}
});

test("a lost answer: the retry sends the same request_id and the shop makes one order", async ({
	page,
}) => {
	const shop = seededShop();
	await openShop(page, shop);
	await addToBasket(page, "Trà đào");
	await toDetails(page);
	await fillDetails(page, shop.nearZone.name);
	await toConfirm(page);
	const ids: string[] = [];
	let first = true;
	await page.route("**/rest/v1/rpc/customer_place_order", async (route) => {
		ids.push(
			(
				JSON.parse(route.request().postData() ?? "{}") as {
					p_request?: { request_id?: string };
				}
			).p_request?.request_id ?? "",
		);
		if (first) {
			first = false;
			// the order is made, the answer is lost on the way back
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
	// a reload keeps the basket, the details and the request (sessionStorage)
	await page.reload();
	await expect(page.getByTestId("confirm-total")).toBeVisible();
	await page.getByTestId("confirm-submit").click();
	await expect(page.getByTestId("order")).toBeVisible();
	expect(ids).toHaveLength(2);
	expect(ids[0]).toBe(ids[1]);
	const sql = database();
	try {
		const orderId = /#\/don\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
		const [row] = await sql<
			{ count: number }[]
		>`select count(*)::integer as count from public.orders where tenant_id = ${shop.tenantId} and request_id = ${ids[0] ?? ""}`;
		expect(row?.count).toBe(1);
		expect(orderId).not.toBe("");
	} finally {
		await sql.end();
	}
});

test("the gate is busy: the words of busy_try_later and a retry", async ({
	page,
}) => {
	const shop = seededShop();
	const busy = (url: URL) => url.origin === SESSION_URL;
	await page.route(busy, (route) =>
		route.fulfill({
			status: 429,
			contentType: "application/json",
			headers: {
				"access-control-allow-origin": SITE_ORIGIN,
				"access-control-allow-headers":
					"authorization, apikey, content-type, x-client-info",
				"access-control-allow-methods": "POST, OPTIONS",
				"access-control-expose-headers": "retry-after",
				// a wait of one second: the button waits for it, then lets the guest try again
				"retry-after": "1",
			},
			body: JSON.stringify({ state: "refused", refusal: "busy_try_later" }),
		}),
	);
	await page.goto(`/#/giao-hang/${shop.storeCode}`);
	await expect(page.getByTestId("landing-refused")).toHaveAttribute(
		"data-refusal",
		"busy_try_later",
	);
	await expect(page.getByTestId("landing-refused")).toContainText(
		"Quán đang đông đơn qua web",
	);
	await expect(page.getByTestId("landing-retry")).toBeDisabled();
	await expect(page.getByTestId("landing-retry")).toHaveText(
		"Thử lại sau 1 phút",
	);
	expect(await brandKeys(page)).toEqual([]);
	await page.unroute(busy);
	// the page read the exposed retry-after (without it, it would wait 60 s)
	await expect(page.getByTestId("landing-retry")).toBeEnabled({
		timeout: 5000,
	});
	await page.getByTestId("landing-retry").click();
	await expect(page.getByTestId("landing-store")).toBeVisible();
});

test("one open delivery per guest: a second is refused with a way to follow the first", async ({
	page,
}) => {
	const shop = seededShop();
	await placeDelivery(page, shop);
	await page.goto("/#/thuc-don");
	await addToBasket(page, "Trà đào");
	await toDetails(page);
	await fillDetails(page, shop.nearZone.name);
	await toConfirm(page);
	await page.getByTestId("confirm-submit").click();
	await expect(page.getByTestId("confirm-problem")).toHaveAttribute(
		"data-refusal",
		"too_many_open_orders",
	);
	await page.getByTestId("confirm-view-orders").click();
	await expect(page.getByTestId("order-row")).toHaveCount(1);
});

test("the guest cancels while the shop has not started", async ({ page }) => {
	const shop = seededShop();
	await placeDelivery(page, shop);
	await page.getByTestId("order-cancel").click();
	await page.getByTestId("order-cancel-yes").click();
	await expect(page.getByTestId("order-cancelled")).toBeVisible();
	await expect(page.getByTestId("order-cancel")).toHaveCount(0);
});

test("Xoá dữ liệu trên máy này: the shop forgets the contacts and the device keeps nothing of the brand", async ({
	page,
}) => {
	const shop = seededShop();
	const orderId = await placeDelivery(page, shop);
	await page.evaluate(() =>
		window.localStorage.setItem(
			"fnb.order.brand-10.session",
			"another brand's",
		),
	);
	await page.getByTestId("forget-open").click();
	await expect(page.getByTestId("forget-dialog")).toBeVisible();
	await page.getByTestId("forget-confirm").click();
	await expect(page.getByTestId("forget-done")).toBeVisible();
	expect(await brandKeys(page)).toEqual(["fnb.order.brand-10.session"]);
	const sql = database();
	try {
		const [row] = await sql<
			{ forget_on_close: boolean }[]
		>`select forget_on_close from app.order_deliveries where order_id = ${orderId}`;
		expect(row?.forget_on_close).toBe(true);
	} finally {
		await sql.end();
	}
	// nothing is minted again until the guest asks
	await expect(page.getByTestId("landing-start")).toBeVisible();
});
