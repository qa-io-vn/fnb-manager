import type { Page } from "@playwright/test";
import { SIGN_OFF_WORD } from "../src/i18n/plain-wording";
import {
	COFFEE_M,
	placeCustomerOrder,
	seedCustomer,
} from "../test/support/seed";
import {
	clearQueue,
	counterToken,
	expect,
	expectNoHorizontalScroll,
	nav,
	openShiftFor,
	signIn,
	test,
} from "./support/fixtures";
import { E2E_BRAND_URL } from "./support/ports";

// counter:e2e/voice (the brand design v2 at the counter, ADR-077 point 8), on two builds: the synthetic brand-1, which has
// no copy pack (the neutral words, today's look), and the synthetic brand-3, whose staff row has a counter pack:
// - decision table: each screen's words are the catalogue's on the first build and the pack's on the second, and the
//   words that the voice rule keeps plain (the refusal of a completion, the cancel dialog, the totals) are the same on both;
// - use case: an order arrives (the notice with its number, place and count; the table's pin; "Mở đơn"), is read (what
//   the customer will be told, the line said at the table), is started and finished (the third column under its name)
//   and a person clocks in (the button's words, then their name on the shift line of the top bar);
// - state transition of the top bar: orders taken, then a pause (the plain words), then taken again;
// - the pack's art stays off money and errors (the order's totals and its error never sit in a card with an art shape);
// - layout: no horizontal scroll at 1024 and 1280 with the longer words of the pack.

interface Voice {
	readonly name: string;
	readonly baseURL?: string;
	readonly accepting: string;
	readonly onShift: string;
	readonly lane: string;
	readonly notice: string;
	readonly previewLead: string;
	readonly previewAnswer: string;
	readonly previewBody: string;
	readonly sayTitle: string;
	readonly sayEnds: string;
	readonly actDone: string;
	readonly clockIn: string;
}

const VOICES: readonly Voice[] = [
	{
		name: "the neutral words (brand-1, no pack)",
		accepting: "Đang nhận đơn",
		onShift: "Đang trong ca:",
		lane: "Xong",
		notice: "Có đơn mới",
		previewLead: "Món của bạn",
		previewAnswer: "xong rồi!",
		previewBody: "Nhân viên đang mang ra Bàn 2.",
		sayTitle: "Khi mang món ra bàn, nói",
		sayEnds: "của anh/chị ạ.”",
		actDone: "Xong, mang ra",
		clockIn: "Vào ca",
	},
	{
		name: "a brand's voice (brand-3, a counter pack)",
		baseURL: E2E_BRAND_URL,
		accepting: "Mẫu ba đây! Đang nhận đơn",
		onShift: "Mẫu ba đây:",
		lane: "Trao tay đây",
		notice: "Đơn mới đây!",
		previewLead: "Phần của bạn",
		previewAnswer: "đây!",
		previewBody: "Mẫu ba mang ra Bàn 2 ngay.",
		sayTitle: "Khi mang ra bàn, nói",
		sayEnds: "của anh/chị đây ạ.”",
		actDone: "Xong · báo “Phần của bạn đây!”",
		clockIn: "Có mặt! Vào ca",
	},
];

test.beforeEach(async ({ db, seeded }) => {
	await clearQueue(db, seeded);
	await db`delete from public.staff_shifts where tenant_id = ${seeded.tenantId}`;
});

async function placeTableOrder(
	db: Parameters<typeof placeCustomerOrder>[0],
	seeded: Parameters<typeof placeCustomerOrder>[1],
	table: string,
): Promise<string> {
	const customer = await seedCustomer(db, seeded);
	const answer = await placeCustomerOrder(db, seeded, customer, {
		table,
		lines: [{ size: seeded.sizes.coffeeM, qty: 2 }],
		expectedTotal: 2 * COFFEE_M,
	});
	expect(answer.state).toBe("placed");
	return answer.order?.id ?? "";
}

function card(page: Page, id: string) {
	return page.locator(`[data-testid="order-card"][data-order-id="${id}"]`);
}

for (const voice of VOICES) {
	test.describe(voice.name, () => {
		if (voice.baseURL !== undefined) test.use({ baseURL: voice.baseURL });

		test("the top bar says who is on shift and whether the store takes orders", async ({
			page,
			seeded,
			db,
		}) => {
			await openShiftFor(db, seeded, seeded.people.staff.id);
			await signIn(page, seeded.people.staff);
			await expect(page.getByTestId("ordering-chip")).toContainText(
				voice.accepting,
			);
			const onShift = page.getByTestId("on-shift");
			await expect(onShift).toContainText(voice.onShift);
			const tag = onShift.locator('[data-art="tag"]');
			await expect(tag).toHaveCount(1);
			await expect(tag).toHaveText(seeded.people.staff.name);
			await expect(page.getByRole("banner")).toContainText("Quầy");
			await expectNoHorizontalScroll(page);
			// the store pauses: the plain words, in every voice, and back again
			await db`update public.store_ordering_settings set paused_until = now() + interval '1 hour', paused_reason = 'thử' where tenant_id = ${seeded.tenantId}`;
			await expect(page.getByTestId("ordering-chip")).toContainText(
				"Tạm ngừng nhận đơn",
			);
			await expect(page.getByTestId("ordering-chip")).not.toContainText("đây");
			await db`update public.store_ordering_settings set paused_until = null, paused_reason = null where tenant_id = ${seeded.tenantId}`;
			await expect(page.getByTestId("ordering-chip")).toContainText(
				voice.accepting,
			);
		});

		test("an order arrives with its notice and a pin, is read with what the customer will be told, and joins the third column", async ({
			page,
			seeded,
			db,
		}) => {
			await openShiftFor(db, seeded, seeded.people.staff.id);
			await signIn(page, seeded.people.staff);
			await expect(page.getByTestId("lane-done")).toBeVisible();
			await expect(
				page.getByTestId("lane-done").getByRole("heading"),
			).toHaveText(`${voice.lane} · 0`);
			const id = await placeTableOrder(db, seeded, seeded.tables.t2);

			// the notice: the number, the place and the count are facts; the title is the voice's
			const notice = page.getByTestId("new-order-notice");
			await expect(notice).toBeVisible({ timeout: 8_000 });
			await expect(notice).toContainText(voice.notice);
			await expect(page.getByTestId("new-order-notice-detail")).toContainText(
				"Bàn 2 · 2 món",
			);
			await expect(page.getByTestId("new-order-notice-open")).toHaveText(
				"Mở đơn",
			);
			await expectNoHorizontalScroll(page);

			// the card: the table number on a pin, said in words beside it
			const pin = card(page, id).getByTestId("table-pin");
			await expect(pin).toHaveText("2");
			await expect(pin).toHaveAttribute("aria-hidden", "true");
			await expect(card(page, id).getByTestId("open-order")).toContainText(
				"Bàn 2",
			);

			// "Mở đơn" opens the order: the preview and the line at the table
			await page.getByTestId("new-order-notice-open").click();
			await expect(page.getByTestId("order-detail")).toBeVisible();
			await expect(page.getByTestId("new-order-notice")).toHaveCount(0);
			const preview = page.getByTestId("customer-preview");
			await expect(preview).toBeVisible();
			await expect(page.getByTestId("customer-preview-tile")).toContainText(
				voice.previewLead,
			);
			await expect(page.getByTestId("customer-preview-tile")).toContainText(
				voice.previewAnswer,
			);
			await expect(page.getByTestId("customer-preview-body")).toContainText(
				voice.previewBody,
			);
			await expect(page.getByTestId("table-line")).toContainText(
				voice.sayTitle,
			);
			const said = await page.getByTestId("table-line-text").textContent();
			expect(said?.startsWith("“Dạ, cà phê")).toBe(true);
			expect(said?.endsWith(voice.sayEnds)).toBe(true);
			await expectNoHorizontalScroll(page);

			// the order goes on: started, finished, and in the third column under its name
			await page.getByTestId("act-start").click();
			await expect(page.getByTestId("order-detail")).toHaveAttribute(
				"data-order-status",
				"preparing",
			);
			await expect(page.getByTestId("customer-preview")).toBeVisible();
			await expect(page.getByTestId("act-done")).toHaveText(voice.actDone);
			await page.getByTestId("act-done").click();
			await expect(page.getByTestId("order-detail")).toHaveAttribute(
				"data-order-status",
				"serving",
			);
			await page.getByTestId("back-to-queue").click();
			await expect(
				page.getByTestId("lane-done").getByRole("heading"),
			).toHaveText(`${voice.lane} · 1`);
			await expect(
				page.getByTestId("lane-done").getByTestId("order-card"),
			).toHaveCount(1);
		});

		test("money, a refusal and a cancellation keep plain words, and no art sits beside them", async ({
			page,
			seeded,
			db,
		}) => {
			await openShiftFor(db, seeded, seeded.people.staff.id);
			await signIn(page, seeded.people.staff);
			const id = await placeTableOrder(db, seeded, seeded.tables.t1);
			await expect(card(page, id)).toBeVisible({ timeout: 8_000 });
			await card(page, id).getByTestId("open-order").click();
			await expect(page.getByTestId("order-detail")).toBeVisible();

			// the totals' card holds no art shape, and the preview card holds no price
			const totals = page
				.getByTestId("order-total")
				.locator("xpath=ancestor::section[1]");
			await expect(totals.locator("[data-art]")).toHaveCount(0);
			await expect(totals).toContainText(
				`${(2 * COFFEE_M).toLocaleString("de-DE")}đ`,
			);
			expect(
				(await page.getByTestId("customer-preview").textContent()) ?? "",
			).not.toMatch(/\d[.,]\d{3}|\d\s*(đ|₫)/);

			// the cancel dialog: plain words, no art
			await page.getByTestId("open-cancel").click();
			const dialog = page.getByRole("dialog");
			await expect(dialog).toBeVisible();
			expect(SIGN_OFF_WORD.test((await dialog.textContent()) ?? "")).toBe(
				false,
			);
			await expect(dialog.locator("[data-art]")).toHaveCount(0);
			await page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);

			// a completion before the money: refused in plain words
			await page.getByTestId("act-start").click();
			await page.getByTestId("act-done").click();
			await page.getByTestId("act-complete").click();
			const refusal = page.getByTestId("order-message");
			await expect(refusal).toContainText("Đơn chưa thu tiền");
			expect(SIGN_OFF_WORD.test((await refusal.textContent()) ?? "")).toBe(
				false,
			);
			await expect(refusal.locator("[data-art]")).toHaveCount(0);
		});

		test("clocking in: the button says the voice's words and the person's name goes on the shift line", async ({
			page,
			seeded,
			db,
		}) => {
			const token = await counterToken(db, seeded);
			await signIn(page, seeded.people.staff);
			await expect(page.getByTestId("shift-chip")).toContainText("Chưa vào ca");
			await expect(page.getByTestId("on-shift")).toHaveCount(0);
			await nav(page, "shift").click();
			const button = page.getByTestId("clock-in-submit");
			await expect(button).toHaveText(voice.clockIn);
			await expect(
				page.getByRole("button", { name: voice.clockIn, exact: true }),
			).toBeVisible();
			await page.getByTestId("counter-code").fill(token);
			await page.getByTestId("opening-500000").fill("1");
			await button.click();
			await expect(page.getByTestId("open-shift")).toBeVisible();
			await expect(page.getByTestId("shift-chip")).toContainText("Ca từ");
			await expect(page.getByTestId("on-shift")).toContainText(voice.onShift);
			await expect(page.getByTestId("on-shift")).toContainText(
				seeded.people.staff.name,
			);
		});
	});
}
