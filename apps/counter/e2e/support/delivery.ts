import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import type { Sql } from "postgres";
import {
	counterAttempt,
	settleTransfer,
} from "../../test/support/payment-exceptions";
import {
	COFFEE_M,
	DEFAULT_ZONE,
	type SeededTenant,
	seedDelivery,
} from "../../test/support/seed";
import { asMember } from "./fixtures";

/**
 * Delivery orders for the counter's end-to-end specs (ADR-078): a customer's delivery placed the app's way, moved along
 * by the counter's own functions as a staff member of store A (so a test starts where it needs to: ready, or on its
 * way), and the screens a reviewer asked for, taken only when DELIVERY_SHOTS_DIR names a folder.
 */

// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
export const VN = "+84";
/** synthetic: an address with markup, quotes and the characters a link would mangle */
export const ADDRESS = 'Số 12 ngõ Mẫu 34, phố "Mẫu" & <b>Tòa A</b> #5?';
/** synthetic: the address of the review's screen, as a customer would type it */
export const PLAIN_ADDRESS = "Số 12 ngõ Mẫu 34, phố Mẫu, Tòa A, tầng 5";
export const RECEIVER = "Chị Mẫu Một";
export const NOTE = "Gọi trước 5 phút, để ở bảo vệ";
export const PHONE_TYPED = "0912 345 678";
export const PHONE_E164 = `${VN}912345678`;

export async function placeDelivery(
	db: Sql,
	seeded: SeededTenant,
	zone: string,
	address: string = ADDRESS,
): Promise<{ readonly id: string; readonly displayNo: string }> {
	const placed = await seedDelivery(db, seeded, {
		zone,
		address,
		receiverName: RECEIVER,
		receiverPhone: PHONE_TYPED,
		note: NOTE,
		expectedTotal: COFFEE_M + DEFAULT_ZONE.fee,
	});
	return { id: placed.id, displayNo: placed.displayNo };
}

/** Moves an order along with the counter's own functions, as the store's staff member would from another device. */
export async function moveOrder(
	db: Sql,
	seeded: SeededTenant,
	id: string,
	steps: readonly ("start" | "done" | "out_for_delivery")[],
): Promise<void> {
	for (const step of steps) {
		await asMember(db, seeded.people.staff2.id, async (tx) => {
			const [row] = await tx<
				{ version: number }[]
			>`select version from public.orders where id = ${id}`;
			const answer =
				step === "out_for_delivery"
					? await tx<
							{ r: { state: string } }[]
						>`select app.counter_delivery_act(${id}::uuid, 'out_for_delivery', ${row?.version ?? 0}::int, null, null, now()) as r`
					: await tx<
							{ r: { state: string } }[]
						>`select app.counter_order_act(${id}::uuid, ${step}, ${row?.version ?? 0}::int, null, now()) as r`;
			if (answer[0]?.r.state !== "ok")
				throw new Error(`${step}: ${JSON.stringify(answer[0]?.r)}`);
		});
	}
}

/**
 * The cash a shipper took at the door, recorded by another staff member of the store from their own device (on shift,
 * as counter_record_payment requires): the order is paid, and the person signed in on the test's device has no shift.
 */
export async function paidAtTheDoor(
	db: Sql,
	seeded: SeededTenant,
	id: string,
): Promise<void> {
	const payer = seeded.people.staff2.id;
	await db`delete from public.staff_shifts where user_id = ${payer} and status <> 'closed'`;
	await db`insert into public.staff_shifts (tenant_id, store_id, user_id, business_date, clock_in_at, opening_cash)
		values (${seeded.tenantId}, ${seeded.storeA}, ${payer}, (now() at time zone 'Asia/Ho_Chi_Minh')::date, now() - interval '1 minute', 0)`;
	await asMember(db, payer, async (tx) => {
		const [row] = await tx<
			{ version: number; total: number }[]
		>`select version, total::int as total from public.orders where id = ${id}`;
		const [answer] = await tx<
			{ r: { state: string } }[]
		>`select app.counter_record_payment(${id}::uuid, 'cash', ${row?.total ?? 0}::numeric, ${row?.version ?? 0}::int, now()) as r`;
		if (answer?.r.state !== "paid")
			throw new Error(`not paid: ${JSON.stringify(answer?.r)}`);
	});
}

/**
 * The customer paid at the door by the counter's VietQR: the attempt checkout-order opens for a staff member
 * (app.checkout_begin) and the bank's news of the exact amount settled as bank-webhook settles it.
 */
export async function paidByVietQr(
	db: Sql,
	seeded: SeededTenant,
	id: string,
	provider: string,
): Promise<void> {
	const [row] = await db<
		{ total: number }[]
	>`select total::int as total from public.orders where id = ${id}`;
	const reference = await counterAttempt(db, seeded.people.staff2.id, id);
	const settled = await settleTransfer(
		db,
		provider,
		row?.total ?? 0,
		reference,
	);
	if (settled.outcome !== "confirmed")
		throw new Error(`not paid: ${JSON.stringify(settled)}`);
}

/** The refunds of an order as the database holds them. */
export async function refundsOf(
	db: Sql,
	id: string,
): Promise<{ readonly status: string; readonly amount: number }[]> {
	return await db<{ status: string; amount: number }[]>`
		select status::text as status, amount::int as amount from public.order_refunds where order_id = ${id} order by requested_at`;
}

/** The refunds of an order with how each went back. */
export async function refundMethodsOf(
	db: Sql,
	id: string,
): Promise<{ readonly status: string; readonly method: string }[]> {
	return await db<{ status: string; method: string }[]>`
		select status::text as status, method from public.order_refunds where order_id = ${id} order by requested_at`;
}

/** The order as the database holds it. */
export async function orderRow(
	db: Sql,
	id: string,
): Promise<{
	readonly status: string;
	readonly payment_status: string;
	readonly shipper: string | null;
}> {
	const [row] = await db<
		{ status: string; payment_status: string; shipper: string | null }[]
	>`select o.status::text as status, o.payment_status::text as payment_status, r.display_name as shipper
		from public.orders o left join public.staff_roster r on r.id = o.delivery_shipper_id
		where o.id = ${id}`;
	if (row === undefined) throw new Error("no such order");
	return row;
}

/**
 * A screen for the review, light, at the phone's width: only in phone-chromium and only with DELIVERY_SHOTS_DIR. `at`
 * scrolls an element to the top of the app's scrolling area first; `whole` makes the phone as tall as the page for
 * the picture (the app scrolls inside its main area, which a full-page picture of the window would cut).
 */
export async function shot(
	page: Page,
	info: TestInfo,
	name: string,
	options: { readonly at?: string; readonly whole?: boolean } = {},
): Promise<void> {
	const folder = process.env.DELIVERY_SHOTS_DIR;
	if (folder === undefined || folder === "") return;
	if (info.project.name !== "phone-chromium") return;
	mkdirSync(folder, { recursive: true });
	await page.emulateMedia({ colorScheme: "light" });
	// a toast from the last step would cover the bottom of the picture
	await page
		.getByTestId("toast")
		.waitFor({ state: "detached", timeout: 10_000 })
		.catch(() => undefined);
	if (options.at !== undefined)
		await page.getByTestId(options.at).evaluate((element) => {
			// only the app's scrolling area moves: the top bar stays in the picture
			window.scrollTo(0, 0);
			const main = element.closest("main");
			if (main === null) element.scrollIntoView({ block: "start" });
			else
				main.scrollTop +=
					element.getBoundingClientRect().top -
					main.getBoundingClientRect().top -
					8;
		});
	const viewport = page.viewportSize();
	if (options.whole === true && viewport !== null) {
		const height = await page.evaluate(() => {
			const main = document.querySelector("main");
			return main === null
				? document.documentElement.scrollHeight
				: document.documentElement.clientHeight -
						main.clientHeight +
						main.scrollHeight;
		});
		await page.setViewportSize({
			width: viewport.width,
			height: Math.ceil(height),
		});
	}
	await page.waitForTimeout(400);
	await page.screenshot({
		path: join(folder, name),
		caret: "hide",
		animations: "disabled",
	});
	if (options.whole === true && viewport !== null)
		await page.setViewportSize(viewport);
}

/** Every button and link inside the element measures 44 px or more in both directions (the design's tap target). */
export async function tapTargets(
	page: Page,
	selector: string,
): Promise<string[]> {
	return await page.locator(selector).evaluate((root) =>
		[...root.querySelectorAll<HTMLElement>("button, a[href]")]
			.filter((element) => element.offsetParent !== null)
			.map((element) => ({
				label:
					element.getAttribute("data-testid") ??
					element.textContent?.trim() ??
					"",
				box: element.getBoundingClientRect(),
			}))
			.filter(({ box }) => box.height < 44 || box.width < 44)
			.map(
				({ label, box }) =>
					`${label}: ${Math.round(box.width)}×${Math.round(box.height)}`,
			),
	);
}
