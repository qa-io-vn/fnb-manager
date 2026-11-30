import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import type { Sql } from "postgres";
import {
	allowDelivery,
	asCustomer,
	COFFEE_M,
	placeDelivery,
	restoreDelivery,
	type SeededTenant,
	seedCustomer,
} from "../../test/support/seed";
import { asMember } from "./fixtures";

/**
 * The iPOS bill step for the counter's end-to-end specs (ADR-079): store A becomes a store whose till is iPOS with the
 * step required (switched as the owner switches it, set_store_till_bill) and one free delivery zone; app orders are
 * placed the customer app's way (paid at the counter or the door), a member joins the phone programme the server's
 * way, the counter's own functions move an order along or save its bill as another staff member of the store would,
 * and the nightly match runs on invoices written as the sync writes them. restoreTillBill puts store A back as seeded
 * (native, no step, no delivery), so the other suites find it unchanged. Every value is synthetic.
 */

/** The one free zone of Design 1 (the shop's own staff deliver; delivery is free). */
export const FREE_ZONE = {
	name: "Phường Mẫu 1",
	areas: ["Phố Mẫu", "Tòa nhà Mẫu A"],
	fee: 0,
	freeFrom: null,
	minOrder: 0,
	eta: 30,
} as const;

export const TILL_SOURCE = "Mini App";
/** synthetic: what a customer types for the delivery (the plain address of the review's screens) */
export const TILL_ADDRESS = "Số 12 ngõ Mẫu 34, phố Mẫu, Tòa A, tầng 5";
export const TILL_RECEIVER = "Chị Mẫu Hai";
export const TILL_PHONE_TYPED = "0912 345 678";

/**
 * A bill number of this run: a leading zero kept and five random digits, so no capture of the phone programme left by
 * an earlier run (they outlive the orders) already holds its key.
 */
export function uniqueBillNo(): string {
	return `0${String(10_000 + Math.floor(Math.random() * 90_000))}`;
}

/** A synthetic mobile number of this run: 09 and eight random digits. */
export function syntheticPhone(): string {
	return `09${String(Math.floor(Math.random() * 100_000_000)).padStart(8, "0")}`;
}

/** Store A takes app orders with the bill step: iPOS till, the step required, paid at the counter, one free zone. */
export async function allowTillBill(
	db: Sql,
	seeded: SeededTenant,
): Promise<string> {
	const [zone = ""] = await allowDelivery(db, seeded, [FREE_ZONE]);
	await db`update public.store_ordering_settings set till_mode = 'ipos', payment_methods = array['counter']
		where store_id = ${seeded.storeA}`;
	await asMember(db, seeded.people.owner.id, async (tx) => {
		await tx`select public.set_store_till_bill(${seeded.storeA}::uuid, 'required', ${TILL_SOURCE})`;
	});
	return zone;
}

/** Store A as seeded again: native, the step off, no delivery, no orders, no synced invoices of the spec. */
export async function restoreTillBill(
	db: Sql,
	seeded: SeededTenant,
): Promise<void> {
	// the test's own connection writes the step back directly (no API role may)
	await db`update public.store_ordering_settings set till_bill = 'off', till_source = null
		where store_id in (${seeded.storeA}, ${seeded.storeB})`;
	await db`update public.store_ordering_settings set till_mode = 'native', payment_methods = array['counter']
		where store_id in (${seeded.storeA}, ${seeded.storeB})`;
	await db`delete from public.orders where tenant_id = ${seeded.tenantId}`;
	await db`delete from public.invoices where tenant_id = ${seeded.tenantId} and external_id like 'e2e-till-%'`;
	await db`delete from public.sync_runs where tenant_id = ${seeded.tenantId}`;
	await db`delete from public.staff_shifts where tenant_id = ${seeded.tenantId}`;
	await restoreDelivery(db, seeded);
}

/**
 * A customer who joined the phone programme ("Thẻ tích dấu") from the Mini App: the tenant's programme (made once,
 * running), a customer for a synthetic phone, the membership, and the app login linked to it. Answers the login.
 */
export async function seedMember(
	db: Sql,
	seeded: SeededTenant,
	phone: string,
): Promise<string> {
	const [programme] = await db<{ id: string }[]>`
		select id from public.loyalty_programmes where tenant_id = ${seeded.tenantId} limit 1`;
	if (programme === undefined)
		await db`insert into public.loyalty_programmes (tenant_id, name, starts_on, notification_decision, status, welcome_stamps,
				stamp_min_bill_amount, point_unit_amount, points_per_unit)
			values (${seeded.tenantId}, 'Thẻ tích dấu', current_date - 30, 'below_threshold', 'active', 0, 20000, 10000, 1)`;
	const login = await seedCustomer(db, seeded);
	const [row] = await db<{ zalo: string }[]>`
		select zalo_user_id as zalo from app.customer_logins where user_id = ${login}`;
	const [customer] = await db<{ id: string }[]>`
		select app.loyalty_customer_for_phone(${seeded.tenantId}::uuid, ${phone}, now()) as id`;
	await db`select app.loyalty_join(${seeded.tenantId}::uuid, ${customer?.id ?? ""}::uuid, 'mini_app', ${seeded.storeA}::uuid,
		${seeded.brandId}::uuid, ${row?.zalo ?? ""}, now())`;
	await db`update app.customer_logins set customer_id = ${customer?.id ?? ""}::uuid where user_id = ${login}`;
	return login;
}

/** A delivery of the step placed the customer app's way (paid at the door): one coffee, free delivery. */
export async function placeTillDelivery(
	db: Sql,
	seeded: SeededTenant,
	zone: string,
	customer?: string,
): Promise<{ readonly id: string; readonly displayNo: string }> {
	const login = customer ?? (await seedCustomer(db, seeded));
	const answer = await placeDelivery(db, seeded, login, {
		zone,
		address: TILL_ADDRESS,
		receiverName: TILL_RECEIVER,
		receiverPhone: TILL_PHONE_TYPED,
		note: null,
		expectedTotal: COFFEE_M,
	});
	if (answer.order === null || answer.state !== "placed")
		throw new Error(`refused: ${answer.refusal ?? answer.state}`);
	return { id: answer.order.id, displayNo: answer.order.display_no };
}

/** A takeaway of the step placed the customer app's way: paid at the till when it is picked up. */
export async function placeTillTakeaway(
	db: Sql,
	seeded: SeededTenant,
): Promise<{ readonly id: string; readonly displayNo: string }> {
	const customer = await seedCustomer(db, seeded);
	const answer = await asCustomer(db, seeded, customer, async (tx) => {
		const [row] = await tx<
			{
				r: {
					state: string;
					refusal?: string | null;
					order: { id: string; display_no: string } | null;
				};
			}[]
		>`select app.customer_place_order(${tx.json({
			request_id: randomUUID(),
			store: seeded.storeCodeA,
			type: "takeaway",
			payment: "counter",
			lines: [{ size: seeded.sizes.coffeeM, qty: 1, options: [] }],
			expected_total: COFFEE_M,
		} as never)}::jsonb, now()) as r`;
		return row?.r;
	});
	if (answer?.order === null || answer?.order === undefined)
		throw new Error(`refused: ${answer?.refusal ?? answer?.state}`);
	return { id: answer.order.id, displayNo: answer.order.display_no };
}

/** Saves an order's bill as another staff member of store A would from their device (counter_save_till_bill). */
export async function saveBillAs(
	db: Sql,
	userId: string,
	order: string,
	billNo: string,
	total: number,
	difference: { readonly reason: string; readonly note: string } | null = null,
): Promise<void> {
	await asMember(db, userId, async (tx) => {
		const [answer] = await tx<{ r: { state: string } }[]>`
			select public.counter_save_till_bill(${order}::uuid, ${billNo}, ${total}::numeric, ${difference?.reason ?? null},
				${difference?.note ?? null}, null, 0) as r`;
		if (answer?.r.state !== "saved")
			throw new Error(`not saved: ${JSON.stringify(answer?.r)}`);
	});
}

/**
 * An invoice of store A's iPOS account as the nightly sync writes it (synthetic external id): its receipt number, net
 * and state, sold now, of the app's order source unless another is named.
 */
export async function syncedInvoice(
	db: Sql,
	seeded: SeededTenant,
	receipt: string,
	net: number,
	status: "completed" | "voided" = "completed",
	source: string = TILL_SOURCE,
): Promise<void> {
	await db`insert into public.invoices (tenant_id, store_id, pos_account_id, external_id, receipt_no, sold_at, business_date,
			source_name, gross_amount, net_amount, paid_amount, status)
		select s.tenant_id, s.id, s.pos_account_id, ${`e2e-till-${randomUUID()}`}, ${receipt}, now() - interval '2 minutes',
			(now() at time zone 'Asia/Ho_Chi_Minh')::date, ${source}, ${net}, ${net}, ${net}, ${status}::public.invoice_status
		from public.stores s where s.id = ${seeded.storeA}`;
}

/** The nightly match of the tenant's bills of today, as the runner calls it after a sync (no iPOS call). */
export async function matchBills(db: Sql, seeded: SeededTenant): Promise<void> {
	await db`select app.reconcile_order_bills(${seeded.tenantId}::uuid, (now() at time zone 'Asia/Ho_Chi_Minh')::date, now())`;
}

/** The bill of an order as the database holds it. */
export async function billRow(
	db: Sql,
	order: string,
): Promise<{
	readonly bill_no: string | null;
	readonly bill_total: number | null;
	readonly difference_reason: string | null;
	readonly match_state: string;
	readonly photo: boolean;
	readonly later: boolean;
} | null> {
	const [row] = await db<
		{
			bill_no: string | null;
			bill_total: number | null;
			difference_reason: string | null;
			match_state: string;
			photo: boolean;
			later: boolean;
		}[]
	>`select bill_no, bill_total::int as bill_total, difference_reason, match_state, photo_path is not null as photo,
			later_at is not null as later
		from public.order_till_bills where order_id = ${order}`;
	return row ?? null;
}

/** The order's payments as the database holds them: where each was settled (the app's drawer or the till). */
export async function paymentsOf(
	db: Sql,
	order: string,
): Promise<{ readonly method: string; readonly settled_in: string }[]> {
	return await db<{ method: string; settled_in: string }[]>`
		select method::text as method, settled_in from public.order_payments where order_id = ${order} and status = 'succeeded'`;
}

/** A small JPEG made by the browser's canvas (a bill-like picture), for the camera input. */
export async function billJpeg(page: Page): Promise<Buffer> {
	const base64 = await page.evaluate(async () => {
		const canvas = document.createElement("canvas");
		canvas.width = 240;
		canvas.height = 320;
		const context = canvas.getContext("2d");
		if (context === null) throw new Error("no canvas");
		context.fillStyle = "#fbfaf7";
		context.fillRect(0, 0, 240, 320);
		context.fillStyle = "#57534e";
		context.font = "bold 18px monospace";
		context.fillText("HD 001234", 30, 60);
		context.fillText("TONG 29.000", 30, 260);
		for (let y = 100; y < 220; y += 24) context.fillRect(30, y, 180, 6);
		const blob = await new Promise<Blob | null>((resolve) =>
			canvas.toBlob(resolve, "image/jpeg", 0.8),
		);
		if (blob === null) throw new Error("no JPEG");
		const bytes = new Uint8Array(await blob.arrayBuffer());
		let text = "";
		for (const byte of bytes) text += String.fromCharCode(byte);
		return btoa(text);
	});
	return Buffer.from(base64, "base64");
}

/**
 * A screen of the iPOS bill step for the review: only with TILL_SHOTS_DIR, in phone-chromium (390 wide) and
 * tablet-1024-chromium, in the colour scheme asked for. `at` scrolls an element to the top of the app's scrolling area.
 */
export async function tillShot(
	page: Page,
	info: TestInfo,
	name: string,
	options: {
		readonly at?: string;
		readonly scheme?: "light" | "dark";
		readonly offset?: number;
	} = {},
): Promise<void> {
	const folder = process.env.TILL_SHOTS_DIR;
	if (folder === undefined || folder === "") return;
	const device =
		info.project.name === "phone-chromium"
			? "phone"
			: info.project.name === "tablet-1024-chromium"
				? "tablet"
				: null;
	if (device === null) return;
	mkdirSync(folder, { recursive: true });
	const viewport = page.viewportSize();
	if (device === "phone" && viewport !== null && viewport.width !== 390)
		await page.setViewportSize({ width: 390, height: 844 });
	const scheme = options.scheme ?? "light";
	await page.emulateMedia({ colorScheme: scheme });
	await page
		.getByTestId("toast")
		.waitFor({ state: "detached", timeout: 10_000 })
		.catch(() => undefined);
	if (options.at !== undefined)
		await page
			.getByTestId(options.at)
			.first()
			.evaluate((element, offset) => {
				window.scrollTo(0, 0);
				const main = element.closest("main");
				if (main === null) element.scrollIntoView({ block: "start" });
				else
					main.scrollTop +=
						element.getBoundingClientRect().top -
						main.getBoundingClientRect().top -
						offset;
			}, options.offset ?? 8);
	await page.waitForTimeout(400);
	await page.screenshot({
		path: join(folder, `${name}-${device}-${scheme}.png`),
		caret: "hide",
		animations: "disabled",
	});
	await page.emulateMedia({ colorScheme: "light" });
	if (device === "phone" && viewport !== null && viewport.width !== 390)
		await page.setViewportSize(viewport);
}
