import { expect, test } from "@playwright/test";
import { SITE_ORIGIN as DELIVERY_SITE } from "../support/ports";
import {
	TABLE_FRAMER_PORT,
	TABLE_SESSION_PORT,
	TABLE_SITE_ORIGIN,
} from "./ports";
import { TABLE_CAP } from "./seed";
import {
	addDish,
	closeRounds,
	database,
	placeRound,
	scan,
	tableShop,
	toConfirm,
	toMenu,
} from "./site";

// The table gate and its limits seen from the page (2.2 G1, 2.3, 2.10): an expired gate asks to scan again ("Quét lại
// mã QR trên bàn") and never re-sends the kept token; a wrong card is refused and counted under web_table, never under
// the Mini App's customer_table; the table's cap of open rounds is said in words with the staff call; the CSP and the
// framing guard hold on the table build.

const PROJECT_ORIGIN = new URL(
	process.env.SUPABASE_URL ?? "http://127.0.0.1:54321",
).origin;
const SESSION_ORIGIN = `http://127.0.0.1:${TABLE_SESSION_PORT}`;

test.beforeEach(async () => {
	await closeRounds(tableShop());
});

test("a gate over 12 hours old: placing says 'Quét lại mã QR trên bàn', a reload without the card asks to scan", async ({
	page,
}) => {
	const shop = tableShop();
	await scan(page, shop, 0);
	await toMenu(page);
	await addDish(page, "Trà tắc");
	await toConfirm(page);
	const sql = database();
	try {
		await sql`update app.customer_logins set gate_table_at = now() - interval '12 hours 1 minute' where tenant_id = ${shop.tenantId} and channel = 'web'`;
	} finally {
		await sql.end();
	}
	const gates: string[] = [];
	page.on("request", (request) => {
		if (request.url().startsWith(SESSION_ORIGIN))
			gates.push(request.postData() ?? "");
	});
	await page.getByTestId("confirm-submit").click();
	await expect(page.getByTestId("confirm-problem")).toHaveAttribute(
		"data-refusal",
		"gate_expired",
	);
	await expect(page.getByTestId("confirm-problem")).toContainText(
		"Quét lại mã QR trên bàn",
	);
	// the page never passes the gate again with the token it kept
	expect(gates).toEqual([]);
	// the kept session's gate ends on the page too: a reload without the card asks for a scan
	await page.evaluate(() => {
		for (let index = 0; index < localStorage.length; index += 1) {
			const key = localStorage.key(index) ?? "";
			if (!key.endsWith(".session")) continue;
			const row = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<
				string,
				unknown
			>;
			localStorage.setItem(
				key,
				JSON.stringify({ ...row, gateExpiresAt: Date.now() - 1 }),
			);
		}
	});
	await page.goto(`/#/s/${shop.storeCode}`);
	await page.reload();
	await expect(page.getByTestId("landing-refused")).toHaveAttribute(
		"data-refusal",
		"gate_expired",
	);
	await expect(page.getByTestId("landing-refusal-text")).toHaveText(
		"Quét lại mã QR trên bàn",
	);
	expect(gates).toEqual([]);
	// scanning the card again opens the table
	await scan(page, shop, 0);
});

test("a wrong card is refused and counted under web_table, never locking the Mini App's customer_table", async ({
	page,
}) => {
	const shop = tableShop();
	const sql = database();
	try {
		await sql`delete from app.code_attempts where tenant_id = ${shop.tenantId}`;
		await page.goto(`/#/s/${shop.storeCode}?t=${"Z".repeat(22)}`);
		await expect(page.getByTestId("landing-refused")).toHaveAttribute(
			"data-refusal",
			"table_unknown",
		);
		await expect(page.getByTestId("landing-refusal-text")).toContainText(
			"Quét lại mã QR trên bàn",
		);
		const rows = await sql<{ endpoint: string; attempts: number }[]>`
			select endpoint, attempts from app.code_attempts where tenant_id = ${shop.tenantId} order by endpoint, subject_kind`;
		// the miss is counted for the device and the store under web_table (the minting's own counters sit beside it)
		expect(
			rows.filter((row) => row.endpoint === "web_table").length,
		).toBeGreaterThan(0);
		expect(
			rows
				.filter((row) => row.endpoint === "web_table")
				.every((row) => row.attempts === 1),
		).toBe(true);
		expect(rows.some((row) => row.endpoint === "customer_table")).toBe(false);
		// the address no longer carries the wrong token either
		await expect(page).toHaveURL(new RegExp(`#/s/${shop.storeCode}$`));
	} finally {
		await sql`delete from app.code_attempts where tenant_id = ${shop.tenantId}`;
		await sql.end();
	}
});

test("the table's cap of open rounds: the round over it is refused in words, with the staff call", async ({
	page,
}) => {
	const shop = tableShop();
	const sql = database();
	try {
		// the cap lowered to 2 for the run (the boundary 15/16 is pgTAP's): rounds 1 and 2 go, the 3rd is refused
		await sql`update public.store_ordering_settings set table_open_orders_max = 2 where store_id = ${shop.storeId}`;
		await scan(page, shop, 2);
		await placeRound(page, ["Trà tắc"]);
		await placeRound(page, ["Trà tắc"]);
		await page.goto("/#/thuc-don");
		await addDish(page, "Sò điệp nướng");
		await toConfirm(page);
		await page.getByTestId("confirm-submit").click();
		await expect(page.getByTestId("confirm-problem")).toHaveAttribute(
			"data-refusal",
			"too_many_open_orders",
		);
		await expect(page.getByTestId("confirm-problem")).toContainText(
			"Bàn đã có nhiều đơn chưa thanh toán",
		);
		await expect(page.getByTestId("confirm-call-staff")).toBeVisible();
		const [row] = await sql<
			{ count: number }[]
		>`select count(*)::integer as count from public.orders where tenant_id = ${shop.tenantId}`;
		expect(row?.count).toBe(2);
	} finally {
		await sql`update public.store_ordering_settings set table_open_orders_max = ${TABLE_CAP} where store_id = ${shop.storeId}`;
		await sql.end();
	}
});

test("the CSP of 2.3 holds on the table build and the flow breaks no rule nor asks another host", async ({
	page,
}) => {
	const shop = tableShop();
	await page.addInitScript(() => {
		(window as unknown as { violations: string[] }).violations = [];
		document.addEventListener("securitypolicyviolation", (event) => {
			(window as unknown as { violations: string[] }).violations.push(
				`${event.violatedDirective} ${event.blockedURI}`,
			);
		});
	});
	const hosts = new Set<string>();
	page.on("request", (request) => hosts.add(new URL(request.url()).origin));
	await scan(page, shop, 0);
	const policy = await page
		.locator('meta[http-equiv="Content-Security-Policy"]')
		.getAttribute("content");
	expect(policy).toBe(
		`default-src 'none'; script-src 'self'; connect-src ${PROJECT_ORIGIN} ${SESSION_ORIGIN}; img-src 'self' ${PROJECT_ORIGIN} data:; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'`,
	);
	await toMenu(page);
	await addDish(page, "Ốc hương xào bơ");
	await toConfirm(page);
	await page.goto("/#/ban");
	await expect(page.getByTestId("tab-title")).toBeVisible();
	expect(
		await page.evaluate(
			() => (window as unknown as { violations: string[] }).violations,
		),
	).toEqual([]);
	expect(
		[...hosts].filter(
			(origin) =>
				![TABLE_SITE_ORIGIN, PROJECT_ORIGIN, SESSION_ORIGIN].includes(origin),
		),
	).toEqual([]);
	expect(TABLE_SITE_ORIGIN).not.toBe(DELIVERY_SITE);
});

test("framed by another origin, the table page shows words only and passes no gate", async ({
	page,
}) => {
	tableShop();
	const gates: string[] = [];
	page.on("request", (request) => {
		if (request.url().startsWith(SESSION_ORIGIN)) gates.push(request.url());
	});
	await page.goto(`http://127.0.0.1:${TABLE_FRAMER_PORT}/`);
	const frame = page.frameLocator("#site");
	await expect(frame.getByTestId("framed")).toBeVisible();
	await expect(
		frame.locator("button, input, textarea, select, a, form"),
	).toHaveCount(0);
	expect(gates).toEqual([]);
});
