import type { Locator, Page } from "@playwright/test";
import type { Sql } from "postgres";
import type { SeededTenant } from "../test/support/seed";
import {
	clearQueue,
	contrastOf,
	expect,
	expectNoHorizontalScroll,
	nav,
	signIn,
	test,
} from "./support/fixtures";

// counter:e2e/offers-managers-phone (Quản lý → Ưu đãi on a manager's phone, S13; ADR-075), in Chromium and WebKit.
// - use case: the offers a manager runs from the phone: the groups and their counts, a running offer switched off after
//   the sheet asks, a gift drafted through the form (a sheet from the bottom), a code typed by the manager shown once
//   as customers type it, the same code again refused under its field (the brand has it);
// - accessibility: the switch, the chips and the form by their names; no horizontal scroll at phone width with the
//   sheets open; the card's words readable (4.5:1) in light and dark.

async function everyStore(db: Sql, seeded: SeededTenant, every: boolean) {
	const stores = every ? null : [seeded.storeA];
	await db`update public.tenant_members set store_ids = ${stores}::uuid[] where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.manager.id}`;
	await db`update public.staff_roster set store_ids = ${stores}::uuid[] where tenant_id = ${seeded.tenantId} and user_id = ${seeded.people.manager.id}`;
}

async function dropOffers(db: Sql, seeded: SeededTenant) {
	await clearQueue(db, seeded);
	await db`delete from public.coupons where tenant_id = ${seeded.tenantId} and brand_id is not null`;
	await db`delete from app.code_attempts where tenant_id = ${seeded.tenantId} and endpoint in ('manager_offer_write', 'manager_promo_code')`;
}

function card(page: Page, name: string): Locator {
	return page
		.getByTestId("promo-card")
		.filter({
			has: page.getByTestId("promo-name").getByText(name, { exact: true }),
		});
}

test.beforeEach(async ({ db, seeded }) => {
	await dropOffers(db, seeded);
	await everyStore(db, seeded, true);
	// two approved offers of the brand (approved by the database owner, as the owner's approval would)
	await db`insert into public.coupons (tenant_id, brand_id, reward_key, name, reward_kind, reward_amount, min_bill_amount, per_member_limit, status)
		values (${seeded.tenantId}, ${seeded.brandId}, 'phone-running', 'Giảm 10.000đ', 'amount_off', 10000, 30000, 1, 'active'),
			(${seeded.tenantId}, ${seeded.brandId}, 'phone-off', 'Cuối tuần', 'amount_off', 5000, 20000, null, 'approved')`;
});

test.afterEach(async ({ db, seeded }) => {
	await everyStore(db, seeded, false);
	await dropOffers(db, seeded);
});

test("on a phone a manager switches an offer off after the sheet asks, drafts a gift and makes a code shown once", async ({
	page,
	seeded,
	db,
}) => {
	await signIn(page, seeded.people.manager);
	await nav(page, "manager").click();
	await page.getByTestId("manager-offers").click();
	const running = card(page, "Giảm 10.000đ");
	await expect(running.getByTestId("promo-rule")).toHaveText(
		"Giảm 10.000đ · cả đơn · đơn từ 30.000đ",
	);
	await expect(running.getByTestId("promo-terms")).toContainText(
		"Mỗi khách 1 lần",
	);
	await expect(
		page
			.getByTestId("promos-filter")
			.getByRole("button", { name: "Đang chạy · 1" }),
	).toHaveAttribute("aria-pressed", "true");
	await expectNoHorizontalScroll(page);
	for (const testId of ["promo-name", "promo-rule", "promo-usage"])
		expect(
			await contrastOf(running.getByTestId(testId)),
			testId,
		).toBeGreaterThanOrEqual(4.5);

	// switching off asks in a sheet
	await running
		.getByRole("switch", { name: "Bật ưu đãi Giảm 10.000đ" })
		.click();
	const sheet = page.getByTestId("promo-off");
	await expect(sheet.getByTestId("promo-off-confirm")).toBeFocused();
	await expectNoHorizontalScroll(page);
	await sheet.getByTestId("promo-off-confirm").click();
	await expect(page.getByTestId("toast")).toContainText(
		"Đã tắt “Giảm 10.000đ”.",
	);
	await expect(page.getByTestId("promos-empty")).toHaveText(
		"Chưa có ưu đãi nào đang chạy.",
	);
	await page
		.getByTestId("promos-filter")
		.getByRole("button", { name: "Đã tắt" })
		.click();
	await expect(page.getByTestId("promo-card")).toHaveCount(2);

	// a gift through the form
	await page.getByTestId("promo-create").click();
	const form = page.getByTestId("promo-draft-form");
	await form.getByRole("radio", { name: /Tặng món/ }).check();
	await form.getByLabel("Tên ưu đãi").fill("Tặng bánh chuối");
	await form.getByTestId("promo-save").click();
	await expect(form.getByTestId("promo-error-items")).toHaveText(
		"Chọn ít nhất một món.",
	);
	await form
		.getByTestId("promo-field-items")
		.getByRole("checkbox", { name: "Bánh chuối" })
		.check();
	await form.getByLabel("Mỗi khách dùng tối đa (lần)").fill("");
	await expectNoHorizontalScroll(page);
	await form.getByTestId("promo-save").click();
	await expect(page.getByTestId("toast")).toContainText(
		"Đã lưu bản nháp “Tặng bánh chuối”.",
	);
	const draft = card(page, "Tặng bánh chuối");
	await expect(draft.getByTestId("promo-rule")).toHaveText("Tặng Bánh chuối");
	await expect(draft.getByTestId("promo-terms")).toContainText(
		"Không giới hạn mỗi khách",
	);

	// a code typed by the manager, shown once as customers type it; the same code again is the brand's already
	await draft.getByTestId("promo-codes").click();
	const codes = page.getByTestId("promo-codes-dialog");
	await expect(codes.getByTestId("codes-not-running")).toBeVisible();
	await codes.getByLabel("Mã (không bắt buộc)").fill("tet-2027");
	await codes.getByLabel("Tên gọi").fill("Tết");
	await codes.getByTestId("code-create").click();
	await expect(codes.getByTestId("code-made-text")).toHaveText("TET2027");
	await expectNoHorizontalScroll(page);
	await codes.getByLabel("Mã (không bắt buộc)").fill("TET 2027");
	await codes.getByLabel("Tên gọi").fill("Tết lần hai");
	await codes.getByTestId("code-create").click();
	await expect(codes.getByTestId("code-error-code")).toHaveText(
		"Thương hiệu đã có mã này. Chọn mã khác.",
	);
	await expect(codes.getByLabel("Mã (không bắt buộc)")).toBeFocused();
	await expect(codes.getByTestId("code-row")).toHaveCount(1);
	const [kept] = await db<{ n: number }[]>`
		select count(*)::int as n from public.promo_codes p join public.coupons c on c.id = p.coupon_id
		where c.tenant_id = ${seeded.tenantId} and c.name = 'Tặng bánh chuối'`;
	expect(kept?.n).toBe(1);
	await codes.getByRole("button", { name: "Đóng" }).last().click();

	// dark: still readable
	await page.emulateMedia({ colorScheme: "dark" });
	for (const testId of [
		"promo-name",
		"promo-rule",
		"promo-terms",
		"promo-usage",
	])
		expect(
			await contrastOf(draft.getByTestId(testId)),
			testId,
		).toBeGreaterThanOrEqual(4.5);
	await expectNoHorizontalScroll(page);
});
