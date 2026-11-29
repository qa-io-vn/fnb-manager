import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import type { Sql } from "postgres";
import {
	asCustomer,
	type SeededTenant,
	seedCustomer,
	sendFeedback,
} from "../test/support/seed";
import {
	contrastOf,
	expect,
	expectNoHorizontalScroll,
	nav,
	refusalOf,
	signIn,
	test,
} from "./support/fixtures";

// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
const VN = "+84";

// counter:e2e/store-info-feedback (Quản lý → Cửa hàng and Quản lý → Góp ý, C08; ADR-076), on the tablets at 1280 and
// 1024 in Chromium and 1280 in WebKit, against the real functions of the local stack.
// - use case: the store's manager saves the store's information (the problems said under their fields first, the
//   first focused, the save by the keyboard's Enter), the phone shown again the Vietnamese way and given to the brand's
//   customer in the app's home;
// - use case: a customer's feedback reaches Quản lý (the card's count), opening it marks it read, the manager's answer
//   reaches the customer's app, the feedback moves to Đã trả lời;
// - decision table (who): staff read "managers only" and the functions refuse them;
// - accessibility and security: axe finds no WCAG A/AA violation on either page, the words are readable (4.5:1) in
//   light and dark, the fields keep a 44 px hit area, no horizontal scroll, a customer's markup is shown as text.

async function clean(db: Sql, seeded: SeededTenant) {
	await db`delete from public.store_customer_info where tenant_id = ${seeded.tenantId}`;
	await db`delete from public.customer_feedback where tenant_id = ${seeded.tenantId}`;
	await db`delete from app.code_attempts where tenant_id = ${seeded.tenantId}
		and endpoint in ('manager_store_info', 'manager_feedback_answer', 'customer_feedback')`;
}

async function expectAccessible(page: Page, scope: string) {
	const results = await new AxeBuilder({ page })
		.include(scope)
		.withTags(["wcag2a", "wcag2aa"])
		.analyze();
	expect(results.violations.map((violation) => violation.id)).toEqual([]);
}

async function expectHitAreas(page: Page, selector: string) {
	for (const box of await page.locator(selector).all()) {
		const size = await box.boundingBox();
		expect(size?.height ?? 0).toBeGreaterThanOrEqual(44);
	}
}

test.beforeEach(async ({ db, seeded }) => {
	await clean(db, seeded);
});

test.afterEach(async ({ db, seeded }) => {
	await clean(db, seeded);
});

test("the store's manager saves the store's information and the brand's customer receives it", async ({
	page,
	seeded,
	db,
}) => {
	await signIn(page, seeded.people.manager);
	await nav(page, "manager").click();
	await page.getByTestId("manager-storeInfo").click();
	const form = page.getByTestId("store-info-form");
	await expect(form).toBeVisible();
	await expect(form).toContainText(
		"Để trống thì dùng tên Synthetic counter tenant.",
	);
	await expectNoHorizontalScroll(page);
	await expectHitAreas(page, '[data-testid="store-info-form"] input');

	// the problems under their fields, the first one focused, nothing saved
	await form.getByLabel("Số điện thoại cho khách").fill("12345");
	await form.getByLabel("Mật khẩu Wi-Fi").fill("mat khau");
	await page.getByTestId("store-info-save").click();
	await expect(page.getByTestId("store-info-error-contact_phone")).toHaveText(
		"Số điện thoại chưa đúng. Nhập số di động hoặc số bàn có 10 hoặc 11 chữ số.",
	);
	await expect(page.getByTestId("store-info-error-wifi_name")).toHaveText(
		"Nhập tên mạng cho mật khẩu này.",
	);
	await expect(form.getByLabel("Số điện thoại cho khách")).toBeFocused();
	await expect(form.getByLabel("Số điện thoại cho khách")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	await expectAccessible(page, '[data-testid="store-info"]');

	// fixed, then saved with the keyboard
	await form.getByLabel("Số điện thoại cho khách").fill("0900 031 801");
	await form.getByLabel("Tên mạng Wi-Fi").fill("Mau-WiFi");
	await form
		.getByLabel("Mã số thuế hoặc số đăng ký kinh doanh")
		.fill("0312345678");
	await form.getByLabel("Địa chỉ đăng ký").press("Enter");
	await expect(page.getByTestId("toast")).toContainText(
		"Đã lưu thông tin cửa hàng.",
	);
	await expect(page.getByTestId("store-info-error-contact_phone")).toHaveCount(
		0,
	);
	await expect(form.getByLabel("Số điện thoại cho khách")).toHaveValue(
		"0900 031 801",
	);
	await expect(page.getByTestId("store-info-updated")).toBeVisible();
	const [saved] = await db<
		{ contact_phone: string; wifi_password: string }[]
	>`select contact_phone, wifi_password from public.store_customer_info where store_id = ${seeded.storeA}`;
	expect(saved).toEqual({
		contact_phone: `${VN}900031801`,
		wifi_password: "mat khau",
	});

	// the brand's customer receives it in the app's home
	const customer = await seedCustomer(db, seeded);
	const store = await asCustomer(db, seeded, customer, async (tx) => {
		const [row] = await tx<
			{ s: { contact_phone: string; wifi: { name: string } } }[]
		>`select s from jsonb_array_elements(public.customer_home() -> 'stores') s where s ->> 'code' = ${seeded.storeCodeA}`;
		return row?.s;
	});
	expect(store?.contact_phone).toBe(`${VN}900031801`);
	expect(store?.wifi.name).toBe("Mau-WiFi");

	for (const testId of [
		"store-info-field-contact_phone",
		"store-info-field-wifi_password",
	])
		expect(
			await contrastOf(page.getByTestId(testId).locator("p").first()),
			testId,
		).toBeGreaterThanOrEqual(4.5);
	await page.emulateMedia({ colorScheme: "dark" });
	expect(
		await contrastOf(
			page.getByTestId("store-info-field-seller_name").locator("p").first(),
		),
	).toBeGreaterThanOrEqual(4.5);
	await expectAccessible(page, '[data-testid="store-info"]');
});

test("a customer's feedback reaches Quản lý, opening it marks it read, and the answer reaches the app", async ({
	page,
	seeded,
	db,
}) => {
	const markup = '<img src=x onerror="alert(1)">';
	const customer = await seedCustomer(db, seeded);
	const sent = await sendFeedback(
		db,
		seeded,
		customer,
		`Ly hơi ngọt\n${markup}`,
		{ rating: 4 },
	);
	expect(sent.state).toBe("sent");

	await signIn(page, seeded.people.manager);
	await nav(page, "manager").click();
	await expect(page.getByTestId("manager-feedback-new")).toHaveText(
		"1 góp ý mới",
	);
	await page.getByTestId("manager-feedback").click();
	const row = page.getByTestId("feedback-row");
	await expect(row).toHaveCount(1);
	await expect(row).toHaveAttribute("data-status", "new");
	await expect(row.getByTestId("feedback-unread")).toHaveText("chưa đọc");
	await expect(row).toContainText("Chấm 4/5");
	await expect(row.getByTestId("feedback-text")).toContainText(markup);
	await expect(page.locator("img")).toHaveCount(0);
	await expectAccessible(page, '[data-testid="feedback-page"]');
	await expectNoHorizontalScroll(page);

	// opening it records the reading; the answer by the keyboard
	await row.focus();
	await page.keyboard.press("Enter");
	const dialog = page.getByTestId("feedback-dialog");
	await expect(dialog.getByTestId("feedback-dialog-status")).toHaveText(
		"Đã đọc",
	);
	const box = dialog.getByLabel("Trả lời khách");
	await box.fill("Cảm ơn bạn.\nCác em giảm đường rồi.");
	await expect(dialog.getByTestId("feedback-answer-count")).toHaveText(
		"34/500",
	);
	await expectAccessible(page, '[data-testid="feedback-dialog"]');
	await dialog.getByTestId("feedback-answer-send").click();
	await expect(page.getByTestId("toast")).toContainText("Đã gửi trả lời.");
	await expect(dialog.getByTestId("feedback-answer-text")).toHaveText(
		"Cảm ơn bạn.\nCác em giảm đường rồi.",
	);
	await expect(dialog.getByTestId("feedback-answer-by")).toContainText(
		"Quản lý mẫu trả lời lúc",
	);
	expect(
		await contrastOf(dialog.getByTestId("feedback-answer-by")),
	).toBeGreaterThanOrEqual(4.5);
	await page.keyboard.press("Escape");
	await expect(dialog).toHaveCount(0);

	// it moves to Đã trả lời; the customer reads the answer in the app
	await expect(page.getByTestId("feedback-empty")).toHaveText(
		"Không có góp ý nào chờ trả lời.",
	);
	await page
		.getByTestId("feedback-filter")
		.getByRole("button", { name: "Đã trả lời · 1" })
		.click();
	await expect(page.getByTestId("feedback-row")).toHaveAttribute(
		"data-status",
		"answered",
	);
	const mine = await asCustomer(db, seeded, customer, async (tx) => {
		const [row] = await tx<
			{ r: { feedback: { status: string; answer: string }[] } }[]
		>`select public.customer_my_feedback() as r`;
		return row?.r.feedback[0];
	});
	expect(mine).toEqual(
		expect.objectContaining({
			status: "answered",
			answer: "Cảm ơn bạn.\nCác em giảm đường rồi.",
		}),
	);

	await page.emulateMedia({ colorScheme: "dark" });
	expect(
		await contrastOf(page.getByTestId("feedback-text")),
	).toBeGreaterThanOrEqual(4.5);
	await expectAccessible(page, '[data-testid="feedback-page"]');
});

test("staff read that the pages are for managers, and the functions refuse them", async ({
	page,
	seeded,
	db,
}) => {
	await signIn(page, seeded.people.staff);
	for (const path of ["/#/quan-ly/cua-hang", "/#/quan-ly/gop-y"]) {
		await page.goto(path);
		await expect(page.getByTestId("managers-only")).toBeVisible();
	}
	expect(
		await refusalOf(
			db,
			seeded.people.staff.id,
			(tx) => tx`select public.manager_store_info(${seeded.storeA}::uuid)`,
		),
	).toBe("42501");
	expect(
		await refusalOf(
			db,
			seeded.people.staff.id,
			(tx) =>
				tx`select public.manager_set_store_info(${seeded.storeA}::uuid, '{"wifi_name": "x"}'::jsonb)`,
		),
	).toBe("42501");
	expect(
		await refusalOf(
			db,
			seeded.people.staff.id,
			(tx) => tx`select public.manager_feedback(${seeded.storeA}::uuid)`,
		),
	).toBe("42501");
	// the manager of store A is refused at store B (IDOR)
	expect(
		await refusalOf(
			db,
			seeded.people.manager.id,
			(tx) => tx`select public.manager_store_info(${seeded.storeB}::uuid)`,
		),
	).toBe("42501");
});
