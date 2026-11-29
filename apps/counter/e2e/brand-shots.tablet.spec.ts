import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	COFFEE_M,
	placeCustomerOrder,
	seedCustomer,
	TEA,
} from "../test/support/seed";
import {
	asMember,
	clearQueue,
	expect,
	openShiftFor,
	signIn,
	test,
} from "./support/fixtures";

// counter:e2e/brand-shots: the queue and one order of a brand's build at 1280×800, for the brand's review against its
// design. It runs only with COUNTER_SHOTS_DIR set (playwright.config.ts leaves it out otherwise), and it does not
// assert the brand's words: it takes the screens. Run it on the tablet project of 1280×800 with the brand's generated
// app-config.json (COUNTER_APP_CONFIG, written by the app-config command from the brand's private file):
//   COUNTER_SHOTS_DIR=<folder> COUNTER_APP_CONFIG=<app-config.json> node scripts/with-local-stack.mjs \
//     npx playwright test e2e/brand-shots.tablet.spec.ts --project=tablet-1280-chromium
// The data is the synthetic tenant's (its menu and its tables), so the screens show the layout and the voice, not the
// brand's own dishes.

type Db = Parameters<typeof clearQueue>[0];
type Seeded = Parameters<typeof clearQueue>[1];

async function tableOrder(
	db: Db,
	seeded: Seeded,
	table: string,
	lines: readonly { size: string; qty: number }[],
): Promise<string> {
	const customer = await seedCustomer(db, seeded);
	const total = lines.reduce(
		(sum, line) =>
			sum + line.qty * (line.size === seeded.sizes.tea ? TEA : COFFEE_M),
		0,
	);
	const answer = await placeCustomerOrder(db, seeded, customer, {
		table,
		lines,
		expectedTotal: total,
	});
	return answer.order?.id ?? "";
}

async function takeawayOrder(
	db: Db,
	seeded: Seeded,
	userId: string,
	qty: number,
): Promise<string> {
	return await asMember(db, userId, async (tx) => {
		const [created] = await tx<{ r: { order: { id: string } } }[]>`
			select app.counter_create_order(${seeded.storeA}::uuid, ${tx.json({
				request_id: randomUUID(),
				type: "takeaway",
				lines: [{ size: seeded.sizes.coffeeM, qty }],
			} as never)}::jsonb) as r`;
		return created?.r.order.id ?? "";
	});
}

async function advance(
	db: Db,
	userId: string,
	id: string,
	actions: readonly string[],
): Promise<void> {
	await asMember(db, userId, async (tx) => {
		for (const action of actions) {
			const [current] = await tx<
				{ version: number }[]
			>`select version from public.orders where id = ${id}`;
			await tx`select app.counter_order_act(${id}::uuid, ${action}, ${current?.version ?? 1})`;
		}
	});
}

test("the queue and an order, as the brand's build draws them at 1280 × 800", async ({
	page,
	seeded,
	db,
}) => {
	const directory = process.env.COUNTER_SHOTS_DIR ?? "";
	test.skip(directory === "", "COUNTER_SHOTS_DIR is not set");
	mkdirSync(directory, { recursive: true });
	await clearQueue(db, seeded);
	await db`delete from public.staff_shifts where tenant_id = ${seeded.tenantId}`;
	const staff = seeded.people.staff.id;
	await openShiftFor(db, seeded, staff);

	// the day so far: one new, two being made, one ready
	await tableOrder(db, seeded, seeded.tables.t1, [
		{ size: seeded.sizes.coffeeM, qty: 1 },
		{ size: seeded.sizes.tea, qty: 1 },
	]);
	const making = await tableOrder(db, seeded, seeded.tables.t2, [
		{ size: seeded.sizes.coffeeM, qty: 1 },
		{ size: seeded.sizes.tea, qty: 1 },
	]);
	await advance(db, staff, making, ["start"]);
	const making2 = await tableOrder(db, seeded, seeded.tables.t3, [
		{ size: seeded.sizes.tea, qty: 1 },
	]);
	await advance(db, staff, making2, ["start"]);
	const ready = await takeawayOrder(db, seeded, staff, 1);
	await advance(db, staff, ready, ["start", "done"]);

	await signIn(page, seeded.people.staff);
	await expect(page.getByTestId("order-card")).toHaveCount(4);
	await expect(page.getByTestId("ordering-chip")).toBeVisible();

	// a new takeaway order arrives: the notice is on screen for the shot
	await takeawayOrder(db, seeded, staff, 2);
	await expect(page.getByTestId("new-order-notice")).toBeVisible({
		timeout: 8_000,
	});
	await expect(page.getByTestId("order-card")).toHaveCount(5);
	await page.screenshot({ path: join(directory, "queue-1280x800.png") });

	// one order being made, with what the customer will be told and the line at the table
	await page
		.locator(`[data-testid="order-card"][data-order-id="${making}"]`)
		.getByTestId("open-order")
		.click();
	await expect(page.getByTestId("customer-preview")).toBeVisible();
	await expect(page.getByTestId("table-line")).toBeVisible();
	await page.screenshot({ path: join(directory, "order-1280x800.png") });
});
