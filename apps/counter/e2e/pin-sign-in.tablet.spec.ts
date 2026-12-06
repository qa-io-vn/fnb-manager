import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "@playwright/test";
import type { Sql } from "postgres";
import {
	BREAD,
	COFFEE_M,
	placeCustomerOrder,
	type SeededTenant,
	seedCustomer,
} from "../test/support/seed";
import {
	clearQueue,
	counterToken,
	expect,
	nav,
	test,
} from "./support/fixtures";

// counter:e2e/pin-sign-in (ADR-087): the email and PIN sign-in, end to end on the local stack. The owner sets a staff
// member's email and PIN on the manager web app's staff page (the real web app, served by Vite against the same
// stack); the counter signs in with them through the real counter-session, clocks in ("Vào ca") and settles a table
// bill; five wrong PINs lock the email with the locked message, the same for an email nobody has; the owner resets the
// PIN on the web app and the new one signs in at once; a brand without a Zalo App offers the PIN alone. Screens for
// the review are saved in test-results/review-pin/.

const SHOTS = "test-results/review-pin";
const WEB_PORT = 5798;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;
const PIN = "4807";
const NEW_PIN = "52817";

let web: ChildProcess | null = null;

function stopWeb() {
	if (web?.pid === undefined) return;
	if (process.platform === "win32") {
		try {
			execFileSync("taskkill", ["/pid", String(web.pid), "/T", "/F"], {
				stdio: "ignore",
			});
		} catch {
			// already gone
		}
	} else {
		web.kill();
	}
	web = null;
}

test.beforeAll(async () => {
	test.skip(
		process.env.SUPABASE_URL === undefined ||
			process.env.SUPABASE_PUBLISHABLE_KEY === undefined,
		"the local stack is not available (run through scripts/with-local-stack.mjs)",
	);
	test.setTimeout(120_000);
	mkdirSync(SHOTS, { recursive: true });
	// the manager web app, in development mode, against the same local stack
	web = spawn(
		"npx",
		["vite", "--host", "127.0.0.1", "--port", String(WEB_PORT), "--strictPort"],
		{
			cwd: join(import.meta.dirname, "..", "..", "web"),
			shell: process.platform === "win32",
			stdio: "ignore",
			env: {
				...process.env,
				VITE_SUPABASE_URL: process.env.SUPABASE_URL ?? "",
				VITE_SUPABASE_PUBLISHABLE_KEY:
					process.env.SUPABASE_PUBLISHABLE_KEY ?? "",
				VITE_SYSTEMS: "",
			},
		},
	);
	const until = Date.now() + 90_000;
	for (;;) {
		try {
			const response = await fetch(WEB_URL);
			if (response.ok) break;
		} catch {
			// not up yet
		}
		if (Date.now() > until) {
			stopWeb();
			throw new Error("the web app did not start");
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
});

test.afterAll(() => {
	stopWeb();
});

test.beforeEach(async ({ db, seeded }) => {
	await clearQueue(db, seeded);
	await db`delete from public.staff_shifts where tenant_id = ${seeded.tenantId}`;
	await db`delete from app.counter_pins where tenant_id = ${seeded.tenantId}`;
	await db`delete from app.code_attempts where tenant_id = ${seeded.tenantId} and endpoint in ('counter_pin', 'counter_pin_network')`;
	await db`update public.zalo_apps set status = 'active' where id = ${seeded.zaloAppId}`;
});

// the suite shares one tenant: never leave its Zalo App off, nor a PIN or a lock behind, for the specs after this one
test.afterEach(async ({ db, seeded }) => {
	await db`update public.zalo_apps set status = 'active' where id = ${seeded.zaloAppId}`;
	await db`delete from app.counter_pins where tenant_id = ${seeded.tenantId}`;
	await db`delete from app.code_attempts where tenant_id = ${seeded.tenantId} and endpoint in ('counter_pin', 'counter_pin_network')`;
});

function pinEmail(seeded: SeededTenant): string {
	return `${seeded.slug}-pin-staff@example.com`;
}

/** The owner on the manager web app's staff page (a page of its own, beside the counter's). */
async function ownerOnWeb(browser: Browser, seeded: SeededTenant) {
	const context = await browser.newContext({
		baseURL: WEB_URL,
		locale: "vi-VN",
		timezoneId: "Asia/Ho_Chi_Minh",
		viewport: { width: 1280, height: 900 },
	});
	const page = await context.newPage();
	await page.goto("/");
	await page.getByLabel("E-mail").fill(seeded.people.owner.email);
	await page.getByLabel("Mật khẩu").fill(seeded.people.owner.password);
	await page.getByRole("button", { name: "Đăng nhập" }).click();
	await expect(page.getByRole("heading", { name: "Đăng nhập" })).toHaveCount(
		0,
		{ timeout: 20_000 },
	);
	await page.goto("/#/cai-dat/nhan-vien");
	await expect(page.getByTestId("staff-roster-list")).toBeVisible({
		timeout: 20_000,
	});
	return { context, page };
}

function rosterPin(page: Page, name: string) {
	return page
		.getByTestId("staff-row")
		.filter({
			has: page.getByTestId("staff-name").getByText(name, { exact: true }),
		})
		.getByTestId("counter-pin");
}

async function setPinOnWeb(
	page: Page,
	name: string,
	email: string,
	pin: string,
	shot?: string,
) {
	const panel = rosterPin(page, name);
	await panel.getByTestId("counter-pin-open").click();
	const form = panel.getByTestId("counter-pin-form");
	await form.getByTestId("counter-pin-form-email").fill(email);
	await form.getByTestId("counter-pin-form-pin").fill(pin);
	await form.getByTestId("counter-pin-form-confirm").fill(pin);
	if (shot !== undefined) await panel.screenshot({ path: `${SHOTS}/${shot}` });
	await form.getByTestId("counter-pin-form-save").click();
	await expect(panel.getByTestId("counter-pin-done")).toBeVisible();
	await expect(panel.getByTestId("counter-pin-email")).toContainText(email);
	return panel;
}

async function counterSignInScreen(page: Page) {
	await page.goto("/");
	await page.evaluate(() => {
		window.localStorage.clear();
		window.sessionStorage.clear();
	});
	await page.goto("/");
	await expect(page.getByTestId("pin-form")).toBeVisible();
}

async function typePin(page: Page, email: string, pin: string) {
	await page.getByTestId("pin-email").fill(email);
	await page.getByTestId("pin-code").fill(pin);
	await page.getByTestId("pin-submit").click();
}

async function hashesOf(db: Sql, seeded: SeededTenant) {
	return await db<{ email: string; pin_hash: string }[]>`
		select email, pin_hash from app.counter_pins where tenant_id = ${seeded.tenantId}`;
}

test("the owner sets a PIN on the web app; the counter signs in with it, clocks in and settles a table bill", async ({
	page,
	browser,
	seeded,
	db,
}) => {
	const owner = await ownerOnWeb(browser, seeded);
	const email = pinEmail(seeded);
	await setPinOnWeb(
		owner.page,
		seeded.people.staff.name,
		email,
		PIN,
		"01-web-set-pin.png",
	);
	await owner.page.screenshot({ path: `${SHOTS}/02-web-staff-page.png` });
	// the database keeps a bcrypt hash only; the page never shows the PIN back
	const [row] = await hashesOf(db, seeded);
	expect(row?.email).toBe(email);
	expect(row?.pin_hash).toMatch(/^\$2[abxy]\$10\$/);
	expect(row?.pin_hash).not.toContain(PIN);
	expect(await owner.page.content()).not.toContain(`>${PIN}<`);
	await owner.context.close();

	// a table with two orders to settle
	const customer = await seedCustomer(db, seeded);
	for (const line of [
		{ size: seeded.sizes.coffeeM, price: COFFEE_M },
		{ size: seeded.sizes.bread, price: BREAD },
	]) {
		const placed = await placeCustomerOrder(db, seeded, customer, {
			table: seeded.tables.t1,
			lines: [{ size: line.size, qty: 1 }],
			expectedTotal: line.price,
		});
		expect(placed.state).toBe("placed");
	}

	await counterSignInScreen(page);
	await expect(page.getByTestId("sign-in-zalo")).toBeVisible();
	await page.screenshot({ path: `${SHOTS}/03-counter-sign-in-both.png` });
	await typePin(page, ` ${email.toUpperCase()} `, PIN);
	await expect(page.getByTestId("account")).toBeVisible();
	await page.screenshot({ path: `${SHOTS}/04-counter-signed-in.png` });
	// the session is the staff member's own, as the Zalo path would mint it
	const [session] = await db<{ user_id: string }[]>`
		select user_id::text from auth.sessions where user_id = ${seeded.people.staff.id} order by created_at desc limit 1`;
	expect(session?.user_id).toBe(seeded.people.staff.id);

	// Vào ca
	const token = await counterToken(db, seeded);
	await expect(page.getByTestId("shift-chip")).toContainText("Chưa vào ca");
	await page.getByTestId("shift-chip").click();
	await page.getByTestId("counter-code").fill(token);
	await page.getByTestId("opening-500000").fill("1");
	await page.getByTestId("clock-in-submit").click();
	await expect(page.getByTestId("open-shift")).toBeVisible();
	await expect(page.getByTestId("shift-chip")).toContainText("Ca từ");
	await page.screenshot({ path: `${SHOTS}/05-counter-clocked-in.png` });

	// the table bill
	const total = COFFEE_M + BREAD;
	await nav(page, "tables").click();
	const table = page.locator('[data-testid="table-tile"][data-table="Bàn 1"]');
	await table.getByTestId("open-table-bill").click();
	const dialog = page.getByTestId("table-bill-dialog");
	await expect(dialog.getByTestId("bill-round")).toHaveCount(2);
	await dialog.getByTestId(`bill-quick-1-${total}`).click();
	await dialog.screenshot({ path: `${SHOTS}/06-counter-table-bill.png` });
	await dialog.getByTestId("bill-settle").click();
	await expect(page.getByTestId("toast")).toContainText("Đã thu");
	const paid = await db<{ payment_status: string }[]>`
		select payment_status::text from public.orders where tenant_id = ${seeded.tenantId} and table_id = ${seeded.tables.t1}`;
	expect(paid.map((order) => order.payment_status)).toEqual(["paid", "paid"]);
});

test("five wrong PINs lock the email with the locked message, an unknown email alike; a reset on the web app signs in at once", async ({
	page,
	browser,
	seeded,
	db,
}) => {
	const owner = await ownerOnWeb(browser, seeded);
	const email = pinEmail(seeded);
	await setPinOnWeb(owner.page, seeded.people.staff.name, email, PIN);

	await counterSignInScreen(page);
	for (let attempt = 1; attempt <= 4; attempt += 1) {
		await typePin(page, email, "1357");
		await expect(page.getByTestId("sign-in-error")).toHaveText(
			"Email hoặc mã PIN không đúng.",
		);
	}
	await typePin(page, email, "1357");
	await expect(page.getByTestId("sign-in-error")).toContainText(
		"Đã nhập sai quá nhiều lần. Thử lại sau 15 phút",
	);
	await page.screenshot({ path: `${SHOTS}/07-counter-locked.png` });
	// the right PIN is refused while the lock lasts, with the same message
	await typePin(page, email, PIN);
	await expect(page.getByTestId("sign-in-error")).toContainText(
		"Đã nhập sai quá nhiều lần",
	);
	// an email nobody has: the same answers, the same lock
	const nobody = `${seeded.slug}-nobody@example.com`;
	for (let attempt = 1; attempt <= 4; attempt += 1) {
		await typePin(page, nobody, "1357");
		await expect(page.getByTestId("sign-in-error")).toHaveText(
			"Email hoặc mã PIN không đúng.",
		);
	}
	await typePin(page, nobody, "1357");
	await expect(page.getByTestId("sign-in-error")).toContainText(
		"Đã nhập sai quá nhiều lần. Thử lại sau 15 phút",
	);

	// the owner resets the PIN: the lock of that email is lifted and the new PIN works at once, the old one never
	const before = (await hashesOf(db, seeded))[0]?.pin_hash;
	await owner.page.reload();
	await expect(owner.page.getByTestId("staff-roster-list")).toBeVisible();
	const panel = rosterPin(owner.page, seeded.people.staff.name);
	await panel.getByTestId("counter-pin-open").click();
	await panel.getByTestId("counter-pin-form-pin").fill(NEW_PIN);
	await panel.getByTestId("counter-pin-form-confirm").fill(NEW_PIN);
	await panel.getByTestId("counter-pin-form-save").click();
	await expect(panel.getByTestId("counter-pin-done")).toHaveText(
		"Đã đặt lại mã PIN. Mã cũ không dùng được nữa.",
	);
	await panel.screenshot({ path: `${SHOTS}/08-web-reset.png` });
	expect((await hashesOf(db, seeded))[0]?.pin_hash).not.toBe(before);
	await owner.context.close();

	await typePin(page, email, PIN);
	await expect(page.getByTestId("sign-in-error")).toHaveText(
		"Email hoặc mã PIN không đúng.",
	);
	await typePin(page, email, NEW_PIN);
	await expect(page.getByTestId("account")).toBeVisible();
	await page.screenshot({ path: `${SHOTS}/09-counter-after-reset.png` });
});

test("a brand without a Zalo App offers the email and PIN alone", async ({
	page,
	seeded,
	db,
}) => {
	await db`update public.zalo_apps set status = 'disabled' where id = ${seeded.zaloAppId}`;
	await counterSignInScreen(page);
	await expect(page.getByTestId("sign-in-zalo")).toHaveCount(0);
	await expect(
		page.getByText("Đăng nhập bằng email và mã PIN quản lý đã cấp cho bạn."),
	).toBeVisible();
	await page.screenshot({ path: `${SHOTS}/10-counter-pin-only.png` });
});
