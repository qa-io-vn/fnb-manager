import type { Locator, Page } from "@playwright/test";
import type { Sql } from "postgres";
import { type SeededTenant, seedCustomer } from "../test/support/seed";
import {
	clearQueue,
	contrastOf,
	expect,
	expectNoHorizontalScroll,
	nav,
	refusalOf,
	signIn,
	test,
} from "./support/fixtures";

// counter:e2e/offers-managers (Quản lý → Ưu đãi, S13; ADR-075), on the tablets at 1280 and 1024 in Chromium and 1280
// in WebKit, against the real functions of the local stack.
// - use case: a manager with every store drafts an offer through the form (the empty form's problems said under their
//   fields, 51 % refused before any call), the owner approves it ("Duyệt", a confirmation), the manager switches it on,
//   makes a code shown once with "Sao chép mã" and forgotten on closing, a customer claims the code in the app's way and
//   the card counts them; switching off asks first;
// - decision table (who): staff read "managers only" and the functions refuse them; a manager of one store reads who
//   may manage offers; a manager never sees "Duyệt" and the server refuses their approval;
// - accessibility: the switch and the form by their names, no horizontal scroll, the card's words readable (4.5:1) in
//   light and dark.

/** The seeded manager manages store A only; S13 needs every store: widened for these tests, put back after each. */
async function everyStore(db: Sql, seeded: SeededTenant, every: boolean) {
	const stores = every ? null : [seeded.storeA];
	await db`update public.tenant_members set store_ids = ${stores}::uuid[] where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.manager.id}`;
	await db`update public.staff_roster set store_ids = ${stores}::uuid[] where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.manager.id}`;
}

/** No native offer of the tenant and no write counted, so each test starts from an empty page. */
async function dropOffers(db: Sql, seeded: SeededTenant) {
	await clearQueue(db, seeded);
	await db`delete from public.coupons where tenant_id = ${seeded.tenantId} and brand_id is not null`;
	await db`delete from app.code_attempts where tenant_id = ${seeded.tenantId} and endpoint in ('manager_offer_write', 'manager_promo_code', 'customer_claim_code')`;
}

async function claim(
	db: Sql,
	seeded: SeededTenant,
	customer: string,
	code: string,
) {
	return await db.begin(async (tx) => {
		await tx`select set_config('request.jwt.claims', ${JSON.stringify({
			sub: customer,
			role: "authenticated",
			app_metadata: { kind: "customer", tenant_id: seeded.tenantId },
		})}, true)`;
		const [row] = await tx<
			{ r: { state: string } }[]
		>`select app.customer_claim_code(${code}, now()) as r`;
		return row?.r.state;
	});
}

function card(page: Page, name: string): Locator {
	return page
		.getByTestId("promo-card")
		.filter({
			has: page.getByTestId("promo-name").getByText(name, { exact: true }),
		});
}

function chip(page: Page, name: RegExp): Locator {
	return page.getByTestId("promos-filter").getByRole("button", { name });
}

async function expectReadable(locator: Locator) {
	for (const testId of [
		"promo-name",
		"promo-rule",
		"promo-terms",
		"promo-usage",
	]) {
		expect(
			await contrastOf(locator.getByTestId(testId)),
			testId,
		).toBeGreaterThanOrEqual(4.5);
	}
}

test.beforeEach(async ({ db, seeded }) => {
	await dropOffers(db, seeded);
	await everyStore(db, seeded, true);
});

test.afterEach(async ({ db, seeded }) => {
	await everyStore(db, seeded, false);
	await dropOffers(db, seeded);
});

test("a manager drafts an offer, the owner approves it, the manager switches it on and makes a code shown once; a customer's claim is counted", async ({
	page,
	seeded,
	db,
}, testInfo) => {
	await signIn(page, seeded.people.manager);
	await nav(page, "manager").click();
	await page.getByTestId("manager-offers").click();
	await expect(page.getByTestId("promos")).toBeVisible();
	await expect(page.getByTestId("promos-empty")).toHaveText(
		"Chưa có ưu đãi nào đang chạy.",
	);
	await expect(page.getByTestId("promos-info")).toHaveText(
		"Ưu đãi mới cần chủ quán duyệt trước khi khách nhìn thấy. Mỗi khách nhận tối đa 2 tin ưu đãi qua Zalo mỗi tuần.",
	);
	await expectNoHorizontalScroll(page);

	// the draft form: the empty form's problems, the legal cap, then a valid draft
	await page.getByTestId("promo-create").click();
	const form = page.getByTestId("promo-draft-form");
	await expect(form.getByRole("radio", { name: /Tặng món/ })).toBeFocused();
	await form.getByTestId("promo-save").click();
	await expect(form.getByTestId("promo-error-kind")).toHaveText(
		"Chọn loại ưu đãi.",
	);
	await expect(form.getByTestId("promo-error-name")).toHaveText(
		"Nhập tên từ 1 đến 120 ký tự, trên một dòng.",
	);
	await expect(form.getByRole("radio", { name: /Tặng món/ })).toBeFocused();
	await form.getByRole("radio", { name: /Giảm theo %/ }).check();
	await form.getByLabel("Tên ưu đãi").fill("Cà phê sáng sớm");
	await form.getByLabel("Phần trăm giảm").fill("51");
	await form.getByTestId("promo-save").click();
	await expect(form.getByTestId("promo-error-percent")).toHaveText(
		"Theo quy định, mức giảm tối đa là 50%.",
	);
	await expect(form.getByLabel("Phần trăm giảm")).toBeFocused();
	await expect(form.getByLabel("Phần trăm giảm")).toHaveAttribute(
		"aria-invalid",
		"true",
	);
	const [none] = await db<
		{ n: number }[]
	>`select count(*)::int as n from public.coupons where tenant_id = ${seeded.tenantId} and brand_id is not null`;
	expect(none?.n).toBe(0);
	await form.getByLabel("Phần trăm giảm").fill("20");
	await form.getByLabel("Giảm tối đa (không bắt buộc)").fill("15.000");
	await form
		.getByTestId("promo-field-items")
		.getByRole("checkbox", { name: "Cà phê sữa" })
		.check();
	await form.getByTestId("promo-window-on").check();
	await expectNoHorizontalScroll(page);
	await form.getByTestId("promo-save").click();
	await expect(page.getByTestId("toast")).toContainText(
		"Đã lưu bản nháp “Cà phê sáng sớm”. Ưu đãi chờ chủ quán duyệt.",
	);
	await expect(form).toHaveCount(0);
	await expect(chip(page, /Chờ duyệt · 1/)).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	const draft = card(page, "Cà phê sáng sớm");
	await expect(draft).toHaveAttribute("data-status", "draft");
	await expect(draft.getByTestId("promo-rule")).toHaveText(
		"Giảm 20%, tối đa 15.000đ · cho Cà phê sữa",
	);
	await expect(draft.getByTestId("promo-window")).toHaveText(
		"07:00–10:00, thứ Hai – thứ Sáu",
	);
	await expect(draft.getByTestId("promo-approve")).toHaveCount(0);
	await expect(draft.getByTestId("promo-owner-approves")).toBeVisible();
	await expect(draft.getByRole("switch")).toHaveCount(0);
	const [saved] = await db<
		{ id: string; status: string; created_by: string }[]
	>`
		select id, status::text, created_by::text from public.coupons where tenant_id = ${seeded.tenantId} and brand_id is not null`;
	expect(saved).toMatchObject({
		status: "draft",
		created_by: seeded.people.manager.id,
	});
	const offerId = saved?.id ?? "";
	expect(
		await refusalOf(
			db,
			seeded.people.manager.id,
			(tx) => tx`select public.manager_approve_offer(${offerId}::uuid)`,
		),
	).toBe("42501");

	// the owner approves it
	await signIn(page, seeded.people.owner);
	await page.goto("/#/quan-ly/uu-dai");
	await chip(page, /Chờ duyệt · 1/).click();
	await card(page, "Cà phê sáng sớm")
		.getByRole("button", { name: "Duyệt ưu đãi Cà phê sáng sớm" })
		.click();
	const approve = page.getByTestId("promo-approve-dialog");
	await expect(approve).toContainText(
		"Ưu đãi đã duyệt vẫn đang tắt. Bật công tắc khi muốn khách nhìn thấy.",
	);
	await approve.getByTestId("promo-approve-dialog-confirm").click();
	await expect(page.getByTestId("toast")).toContainText(
		"Đã duyệt “Cà phê sáng sớm”. Bật công tắc để khách nhìn thấy.",
	);
	const [approved] = await db<{ status: string; approved_by: string }[]>`
		select status::text, approved_by::text from public.coupons where id = ${offerId}`;
	expect(approved).toEqual({
		status: "approved",
		approved_by: seeded.people.owner.id,
	});

	// the manager switches it on and makes a code
	await signIn(page, seeded.people.manager);
	await page.goto("/#/quan-ly/uu-dai");
	await chip(page, /Đã tắt/).click();
	const off = card(page, "Cà phê sáng sớm");
	await expect(off.getByTestId("promo-usage")).toHaveText("Đang tắt");
	await off.getByRole("switch", { name: "Bật ưu đãi Cà phê sáng sớm" }).click();
	await expect(page.getByTestId("toast")).toContainText(
		"Đã bật “Cà phê sáng sớm”. Khách nhìn thấy và dùng được ưu đãi này.",
	);
	await chip(page, /Đang chạy · 1/).click();
	const running = card(page, "Cà phê sáng sớm");
	await expect(running.getByRole("switch")).toHaveAttribute(
		"aria-checked",
		"true",
	);
	await expect(running.getByTestId("promo-usage")).toHaveText(
		"0 khách đang giữ · Đã dùng 0 lần tuần này",
	);

	if (testInfo.project.name.includes("chromium"))
		await page
			.context()
			.grantPermissions(["clipboard-read", "clipboard-write"]);
	await running
		.getByRole("button", { name: "Mã ưu đãi của Cà phê sáng sớm" })
		.click();
	const codes = page.getByTestId("promo-codes-dialog");
	await expect(codes.getByTestId("codes-empty")).toHaveText("Chưa có mã nào.");
	await codes.getByLabel("Tên gọi").fill("Tờ rơi tháng 12");
	await codes.getByLabel("Tổng số lượt (không bắt buộc)").fill("100");
	await codes.getByTestId("code-create").click();
	const made = codes.getByTestId("code-made");
	await expect(made).toBeFocused();
	const text = (
		(await made.getByTestId("code-made-text").textContent()) ?? ""
	).trim();
	expect(text).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
	await expect(made.getByTestId("code-made-once")).toHaveText(
		"Mã chỉ hiện một lần này. Sao chép hoặc ghi lại trước khi đóng.",
	);
	await made.getByTestId("code-copy").click();
	if (testInfo.project.name.includes("chromium")) {
		await expect(made.getByTestId("code-copied")).toHaveText("Đã sao chép mã.");
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
			text,
		);
	} else {
		await expect(made.getByTestId("code-copied")).not.toHaveText("");
	}
	await expect(codes.getByTestId("code-row")).toHaveCount(1);
	await expect(codes.getByTestId("code-terms")).toContainText("Đã nhận 0/100");
	await codes.getByRole("button", { name: "Đóng" }).last().click();
	await expect(codes).toHaveCount(0);
	await expect(page.locator("body")).not.toContainText(text);

	// a customer claims it in the app's way; the card and the code count them; the code is never read back
	expect(
		await claim(db, seeded, await seedCustomer(db, seeded), text.toLowerCase()),
	).toBe("claimed");
	await page.reload();
	await expect(
		card(page, "Cà phê sáng sớm").getByTestId("promo-usage"),
	).toHaveText("1 khách đang giữ · Đã dùng 0 lần tuần này");
	await card(page, "Cà phê sáng sớm").getByTestId("promo-codes").click();
	await expect(page.getByTestId("code-terms")).toContainText("Đã nhận 1/100");
	await expect(page.getByTestId("code-made")).toHaveCount(0);
	await expect(page.locator("body")).not.toContainText(text);
	await page
		.getByTestId("promo-codes-dialog")
		.getByRole("button", { name: "Đóng" })
		.last()
		.click();

	// readable in light and dark
	await expectReadable(card(page, "Cà phê sáng sớm"));
	await page.emulateMedia({ colorScheme: "dark" });
	await expectReadable(card(page, "Cà phê sáng sớm"));
	await page.emulateMedia({ colorScheme: "light" });

	// switching off asks first
	await card(page, "Cà phê sáng sớm").getByRole("switch").click();
	const ask = page.getByTestId("promo-off");
	await expect(ask.getByTestId("promo-off-question")).toContainText(
		"Khách đã nhận vẫn giữ ưu đãi",
	);
	const [still] = await db<
		{ status: string }[]
	>`select status::text from public.coupons where id = ${offerId}`;
	expect(still?.status).toBe("active");
	await ask.getByTestId("promo-off-confirm").click();
	await expect(page.getByTestId("toast")).toContainText(
		"Đã tắt “Cà phê sáng sớm”.",
	);
	await expect(chip(page, /Đang chạy · 0/)).toBeVisible();
	await expectNoHorizontalScroll(page);
});

test("staff read 'managers only' and are refused by the functions; a manager of one store reads who manages offers", async ({
	page,
	seeded,
	db,
}) => {
	await everyStore(db, seeded, false);
	await signIn(page, seeded.people.staff);
	await page.goto("/#/quan-ly/uu-dai");
	await expect(page.getByTestId("managers-only")).toBeVisible();
	await expect(page.getByTestId("promos")).toHaveCount(0);
	expect(
		await refusalOf(
			db,
			seeded.people.staff.id,
			(tx) => tx`select public.manager_offers(${seeded.storeA}::uuid)`,
		),
	).toBe("42501");

	await signIn(page, seeded.people.manager);
	await page.goto("/#/quan-ly/uu-dai");
	await expect(page.getByTestId("promos-failed")).toHaveText(
		"Chỉ chủ quán và quản lý phụ trách mọi cửa hàng quản lý ưu đãi.",
	);
	await expect(page.getByTestId("promo-create")).toHaveCount(0);
	expect(
		await refusalOf(
			db,
			seeded.people.manager.id,
			(tx) =>
				tx`select public.manager_create_offer(${seeded.storeA}::uuid, ${JSON.stringify({ request_id: crypto.randomUUID(), kind: "percent_off", name: "X", percent: 10 })}::jsonb)`,
		),
	).toBe("42501");
	await expectNoHorizontalScroll(page);
});
