import { createHash, randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import type { Sql } from "postgres";
import {
	BREAD,
	COFFEE_M,
	placeCustomerOrder,
	type SeededTenant,
	seedCustomer,
	TEA,
	tableToken,
} from "../test/support/seed";
import {
	asMember,
	clearQueue,
	expect,
	nav,
	openShiftFor,
	signIn,
	test,
} from "./support/fixtures";

// counter:e2e/table-bill (phase 2E, design proposal 2.4 and 2.5): "Tính tiền bàn" at the counter for the rounds web
// guests ordered from two phones at one table, as the web ordering page places them (customer_place_order as a web
// guest gated at the table, the same function PostgREST runs for it). Use cases: three rounds, one bill, one settle,
// and the guests' tab shows them paid; a split into two payments by rounds; a call with reasons shown bill first and
// cleared one by one; the one-tap web pause refuses web guests with "paused" while the Mini App still orders; two
// tablets settling the same table at once: one wins, every round is paid once. Screens for the review are saved in
// test-results/review-2e/.

const SHOTS = "test-results/review-2e";

test.beforeEach(async ({ db, seeded }) => {
	await clearQueue(db, seeded);
	await db`delete from public.table_calls where tenant_id = ${seeded.tenantId}`;
	await db`delete from app.table_settlements where tenant_id = ${seeded.tenantId}`;
	await db`update public.store_ordering_settings set web_paused_until = null, web_paused_by = null where tenant_id = ${seeded.tenantId}`;
});

/** The web ordering origin of the seeded brand (one per run of the suite). */
async function webOrigin(db: Sql, seeded: SeededTenant): Promise<string> {
	const origin = `https://order-${seeded.tenantId.slice(0, 8)}.example.test`;
	const [row] = await db<{ id: string }[]>`
		insert into app.web_order_origins (tenant_id, brand_id, origin, modes)
		values (${seeded.tenantId}, ${seeded.brandId}, ${origin}, array['table'])
		on conflict (origin) do update set active = true
		returning id::text`;
	if (row === undefined) throw new Error("no web origin");
	return row.id;
}

/** A phone at a table: a web guest gated at that table a minute ago, as the ordering page's sign-in leaves it. */
async function webGuest(
	db: Sql,
	seeded: SeededTenant,
	table: string,
): Promise<string> {
	const origin = await webOrigin(db, seeded);
	const id = randomUUID();
	await db`insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data)
		values (${id}, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
			${`${seeded.slug}-web-${id.slice(0, 8)}@example.com`},
			${db.json({ kind: "customer", channel: "web", tenant_id: seeded.tenantId, brand_id: seeded.brandId, customer_id: null } as never)})`;
	await db`insert into app.customer_logins (tenant_id, channel, web_origin_id, user_id, device_key_hash, gate_table_at, gate_table_id)
		values (${seeded.tenantId}, 'web', ${origin}, ${id},
			${createHash("sha256").update(id).digest()}, now() - interval '1 minute', ${table})`;
	return id;
}

async function asGuest<T>(
	db: Sql,
	guest: string,
	run: (tx: Sql) => Promise<T>,
): Promise<T> {
	return (await db.begin(async (tx) => {
		const [user] = await tx<{ meta: unknown }[]>`
			select raw_app_meta_data as meta from auth.users where id = ${guest}`;
		await tx`select set_config('request.jwt.claims', ${JSON.stringify({
			sub: guest,
			role: "authenticated",
			app_metadata: user?.meta,
		})}, true)`;
		return await run(tx as unknown as Sql);
	})) as T;
}

/** A round placed from a guest's phone, paid at the counter: answers the order's id and number, or the refusal. */
async function webRound(
	db: Sql,
	seeded: SeededTenant,
	guest: string,
	table: string,
	line: { readonly size: string; readonly price: number },
): Promise<{ state: string; refusal?: string | null; id: string }> {
	const token = await tableToken(db, seeded, table);
	return await asGuest(db, guest, async (tx) => {
		const [row] = await tx<
			{ r: { state: string; refusal?: string; order: { id: string } | null } }[]
		>`select app.customer_place_order(${tx.json({
			request_id: randomUUID(),
			store: seeded.storeCodeA,
			type: "table",
			table_token: token,
			payment: "counter",
			lines: [{ size: line.size, qty: 1, options: [] }],
			expected_total: line.price,
		} as never)}::jsonb, now()) as r`;
		return {
			state: row?.r.state ?? "none",
			refusal: row?.r.refusal ?? null,
			id: row?.r.order?.id ?? "",
		};
	});
}

/** The guests' tab ("Bàn 2 đã gọi") as one guest's phone reads it. */
async function guestTab(
	db: Sql,
	seeded: SeededTenant,
	guest: string,
	table: string,
): Promise<{
	rounds: { payment_status: string; status: string; total: number }[];
	unpaid: number;
}> {
	const token = await tableToken(db, seeded, table);
	return await asGuest(db, guest, async (tx) => {
		const [row] = await tx<{ r: never }[]>`
			select app.customer_table_orders(${seeded.storeCodeA}, ${token}, now()) as r`;
		return row?.r as never;
	});
}

/** Moves a round to "serving" the way the counter does (Bắt đầu, Xong, Hoàn thành before the payment). */
async function serve(db: Sql, seeded: SeededTenant, order: string) {
	for (const action of ["start", "done", "complete"]) {
		await asMember(db, seeded.people.staff.id, async (tx) => {
			const [row] = await tx<{ version: number }[]>`
				select version from public.orders where id = ${order}`;
			await tx`select app.counter_order_act(${order}::uuid, ${action}, ${row?.version ?? 0}, null, now())`;
		});
	}
}

function tile(page: Page, label: string) {
	return page.locator(`[data-testid="table-tile"][data-table="${label}"]`);
}

test("three rounds from two phones, one bill, one settle: every round paid once, the served one completed, the guests' tab paid", async ({
	page,
	seeded,
	db,
}) => {
	const t2 = seeded.tables.t2;
	const phoneA = await webGuest(db, seeded, t2);
	const phoneB = await webGuest(db, seeded, t2);
	const r1 = await webRound(db, seeded, phoneA, t2, {
		size: seeded.sizes.coffeeM,
		price: COFFEE_M,
	});
	const r2 = await webRound(db, seeded, phoneB, t2, {
		size: seeded.sizes.tea,
		price: TEA,
	});
	const r3 = await webRound(db, seeded, phoneA, t2, {
		size: seeded.sizes.bread,
		price: BREAD,
	});
	expect([r1.state, r2.state, r3.state]).toEqual([
		"placed",
		"placed",
		"placed",
	]);
	await serve(db, seeded, r1.id);
	const total = COFFEE_M + TEA + BREAD;
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await signIn(page, seeded.people.staff);
	// the queue tags each web round
	await expect(page.getByTestId("web-tag").first()).toBeVisible({
		timeout: 6_000,
	});
	await nav(page, "tables").click();
	const table = tile(page, "Bàn 2");
	await expect(table.getByTestId("web-tag")).toBeVisible();
	await expect(table.getByTestId("table-unpaid")).toContainText("93.000");
	await page.screenshot({ path: `${SHOTS}/01-map-web-table.png` });
	await table.getByTestId("open-table-bill").click();
	const dialog = page.getByTestId("table-bill-dialog");
	await expect(dialog.getByTestId("bill-round")).toHaveCount(3);
	await expect(dialog.getByTestId("bill-settle")).toContainText("93.000");
	await dialog.getByTestId(`bill-quick-1-${total}`).click();
	await expect(dialog.getByTestId("bill-change-1")).toContainText("0");
	await dialog.screenshot({ path: `${SHOTS}/02-table-bill.png` });
	await dialog.getByTestId("bill-settle").click();
	await expect(page.getByTestId("toast")).toContainText("Đã thu 93.000");
	await expect(dialog).toHaveCount(0);
	const payments = await db<
		{ order_id: string; amount: number; method: string }[]
	>`
		select order_id::text, amount::int, method from public.order_payments
		where order_id in (${r1.id}, ${r2.id}, ${r3.id}) order by amount`;
	expect(payments.map((payment) => payment.amount)).toEqual([
		BREAD,
		COFFEE_M,
		TEA,
	]);
	expect(new Set(payments.map((payment) => payment.method))).toEqual(
		new Set(["cash"]),
	);
	const [settlement] = await db<{ total: number; settled_by: string }[]>`
		select total::int, settled_by::text from app.table_settlements where table_id = ${t2}`;
	expect(settlement).toEqual({ total, settled_by: seeded.people.staff.id });
	const statuses = await db<
		{ id: string; status: string; payment_status: string }[]
	>`
		select id::text, status::text, payment_status::text from public.orders where id in (${r1.id}, ${r2.id}, ${r3.id})`;
	expect(statuses.find((order) => order.id === r1.id)?.status).toBe(
		"completed",
	);
	expect(statuses.every((order) => order.payment_status === "paid")).toBe(true);
	// the other phone's tab shows the three rounds paid, nothing left to pay
	const tab = await guestTab(db, seeded, phoneB, t2);
	expect(tab.rounds.map((round) => round.payment_status)).toEqual([
		"paid",
		"paid",
		"paid",
	]);
	expect(tab.unpaid).toBe(0);
});

test("a split into two payments by rounds: cash for one phone's rounds, a card for the other's", async ({
	page,
	seeded,
	db,
}) => {
	const t3 = seeded.tables.t3;
	const phoneA = await webGuest(db, seeded, t3);
	const phoneB = await webGuest(db, seeded, t3);
	const a = await webRound(db, seeded, phoneA, t3, {
		size: seeded.sizes.coffeeM,
		price: COFFEE_M,
	});
	const b = await webRound(db, seeded, phoneB, t3, {
		size: seeded.sizes.tea,
		price: TEA,
	});
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await signIn(page, seeded.people.staff);
	await nav(page, "tables").click();
	await tile(page, "Bàn 3").getByTestId("open-table-bill").click();
	const dialog = page.getByTestId("table-bill-dialog");
	await expect(dialog.getByTestId("bill-round")).toHaveCount(2);
	await dialog.getByTestId("bill-split").check();
	// both rounds start in the first payment: the split cannot be sent yet
	await expect(dialog.getByTestId("bill-split-hint")).toBeVisible();
	await expect(dialog.getByTestId("bill-settle")).toBeDisabled();
	await dialog
		.locator('[data-testid="bill-round"]')
		.nth(1)
		.getByTestId("bill-round-move")
		.click();
	await expect(dialog.getByTestId("bill-payment-1")).toContainText("29.000");
	await expect(dialog.getByTestId("bill-payment-2")).toContainText("39.000");
	await dialog.getByTestId(`bill-quick-1-${COFFEE_M}`).click();
	await dialog.getByTestId("bill-pay-2-card").click();
	await dialog.screenshot({ path: `${SHOTS}/03-split-two-payments.png` });
	await dialog.getByTestId("bill-settle").click();
	await expect(page.getByTestId("toast")).toContainText("Đã thu 68.000");
	const payments = await db<{ order_id: string; method: string }[]>`
		select order_id::text, method from public.order_payments where order_id in (${a.id}, ${b.id})`;
	expect(
		Object.fromEntries(payments.map((p) => [p.order_id, p.method])),
	).toEqual({ [a.id]: "cash", [b.id]: "card" });
	const [settlement] = await db<{ payments: unknown }[]>`
		select payments from app.table_settlements where table_id = ${t3}`;
	expect(settlement?.payments).toEqual([
		{ method: "cash", amount: COFFEE_M, orders: [a.id] },
		{ method: "card", amount: TEA, orders: [b.id] },
	]);
});

test("a call with reasons shows Tính tiền first and staff clear the reasons one by one", async ({
	page,
	seeded,
	db,
}) => {
	const t1 = seeded.tables.t1;
	const phone = await webGuest(db, seeded, t1);
	const token = await tableToken(db, seeded, t1);
	for (const reason of ["ice", "bill"]) {
		await asGuest(
			db,
			phone,
			(tx) =>
				tx`select app.customer_call_staff(${seeded.storeCodeA}, ${token}, ${reason}, now())`,
		);
	}
	await signIn(page, seeded.people.staff);
	// the queue lists the call with the bill first
	const row = page.locator('[data-testid="call-row"][data-table="Bàn 1"]');
	await expect(row).toContainText("Bàn 1 · Tính tiền", { timeout: 6_000 });
	await expect(row.getByTestId("call-reason")).toHaveText([
		"Tính tiền ✓",
		"Thêm đá ✓",
	]);
	await nav(page, "tables").click();
	const table = tile(page, "Bàn 1");
	await expect(table).toHaveAttribute("data-state", "calling");
	await page.screenshot({ path: `${SHOTS}/04-call-reasons.png` });
	await table.locator('[data-testid="call-reason"][data-reason="ice"]').click();
	await expect(
		table.locator('[data-testid="call-reason"][data-reason="ice"]'),
	).toHaveCount(0, { timeout: 6_000 });
	await expect(table).toHaveAttribute("data-state", "calling");
	const [open] = await db<
		{ reasons: string[]; acknowledged_at: Date | null }[]
	>`
		select reasons::text[] as reasons, acknowledged_at from public.table_calls where table_id = ${t1}`;
	expect(open).toEqual({ reasons: ["bill"], acknowledged_at: null });
	await table
		.locator('[data-testid="call-reason"][data-reason="bill"]')
		.click();
	await expect(page.getByTestId("toast")).toContainText("Đã nhận lời gọi");
	await expect(table).not.toHaveAttribute("data-state", "calling");
	const [closed] = await db<{ acknowledged_by: string }[]>`
		select acknowledged_by::text from public.table_calls where table_id = ${t1}`;
	expect(closed?.acknowledged_by).toBe(seeded.people.staff.id);
});

test("the one-tap web pause refuses web guests with paused while the Mini App still orders; one tap opens it again", async ({
	page,
	seeded,
	db,
}) => {
	const t1 = seeded.tables.t1;
	const phone = await webGuest(db, seeded, t1);
	const zalo = await seedCustomer(db, seeded);
	await signIn(page, seeded.people.staff);
	const chip = page.getByTestId("web-pause");
	await expect(chip).toHaveAttribute("aria-pressed", "false");
	await chip.click();
	await expect(page.getByTestId("toast")).toContainText("Đã tạm dừng đơn web");
	await expect(chip).toHaveAttribute("aria-pressed", "true");
	await expect(page.getByTestId("web-paused-banner")).toBeVisible({
		timeout: 6_000,
	});
	await page.screenshot({ path: `${SHOTS}/05-web-paused.png` });
	const [paused] = await db<{ minutes: number }[]>`
		select round(extract(epoch from web_paused_until - now()) / 60)::int as minutes
		from public.store_ordering_settings where store_id = ${seeded.storeA}`;
	expect(paused?.minutes).toBeGreaterThanOrEqual(29);
	expect(paused?.minutes).toBeLessThanOrEqual(30);
	const refused = await webRound(db, seeded, phone, t1, {
		size: seeded.sizes.tea,
		price: TEA,
	});
	expect(refused).toMatchObject({ state: "refused", refusal: "paused" });
	const fromZalo = await placeCustomerOrder(db, seeded, zalo, {
		table: t1,
		lines: [{ size: seeded.sizes.tea, qty: 1 }],
		expectedTotal: TEA,
	});
	expect(fromZalo.state).toBe("placed");
	await chip.click();
	await expect(page.getByTestId("toast")).toContainText("Đã mở lại đơn web");
	await expect(chip).toHaveAttribute("aria-pressed", "false");
	const again = await webRound(db, seeded, phone, t1, {
		size: seeded.sizes.tea,
		price: TEA,
	});
	expect(again.state).toBe("placed");
});

test("two tablets settle the same table at once: one wins, the other is told it is paid, every round paid once", async ({
	seeded,
	db,
}) => {
	const t2 = seeded.tables.t2;
	const phone = await webGuest(db, seeded, t2);
	const one = await webRound(db, seeded, phone, t2, {
		size: seeded.sizes.coffeeM,
		price: COFFEE_M,
	});
	const two = await webRound(db, seeded, phone, t2, {
		size: seeded.sizes.tea,
		price: TEA,
	});
	await openShiftFor(db, seeded, seeded.people.staff.id);
	await openShiftFor(db, seeded, seeded.people.staff2.id);
	const settle = (userId: string) =>
		asMember(db, userId, async (tx) => {
			const [row] = await tx<
				{ r: { state: string; refusal: string | null } }[]
			>`
				select app.counter_settle_table(${seeded.storeA}::uuid, ${t2}::uuid,
					array[${one.id}, ${two.id}]::uuid[],
					${tx.json([{ method: "cash", amount: COFFEE_M + TEA }] as never)}::jsonb,
					${randomUUID()}::uuid, now()) as r`;
			return row?.r;
		});
	const answers = await Promise.all([
		settle(seeded.people.staff.id),
		settle(seeded.people.staff2.id),
	]);
	expect(answers.map((answer) => answer?.state).sort()).toEqual([
		"refused",
		"settled",
	]);
	expect(answers.find((answer) => answer?.state === "refused")?.refusal).toBe(
		"already_paid",
	);
	const [count] = await db<{ payments: number; settlements: number }[]>`
		select (select count(*)::int from public.order_payments where order_id in (${one.id}, ${two.id})) as payments,
			(select count(*)::int from app.table_settlements where table_id = ${t2}) as settlements`;
	expect(count).toEqual({ payments: 2, settlements: 1 });
});
