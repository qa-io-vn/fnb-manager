import { checkPage } from "../support/checks";
import { isLocalStackConfigured } from "../support/local-stack";
import { expect, test } from "../support/policy-test";
import { expectNoConsoleErrors, watchConsoleErrors } from "../support/reports";
import { openSettings } from "../support/settings";
import {
	createSettingsFixture,
	openFixtureDatabase,
	type SettingsFixture,
} from "../support/settings-fixture";

test.skip(
	!isLocalStackConfigured,
	"the local Supabase stack is not configured in .env.local",
);

test.describe.configure({ mode: "serial" });

let fixture: SettingsFixture;

test.beforeAll(async () => {
	fixture = await createSettingsFixture();
});

test.afterAll(async () => {
	await fixture?.teardown();
});

async function storeSettings(storeId: string) {
	const sql = openFixtureDatabase();
	try {
		const [row] = await sql<{ settings: Record<string, unknown> }[]>`
			select settings from public.stores where id = ${storeId}
		`;
		const requests = await sql<{ business_date: string }[]>`
			select business_date::text from public.store_resync_requests
			where store_id = ${storeId} and done_at is null
		`;
		return { settings: row?.settings ?? {}, requests };
	} finally {
		await sql.end();
	}
}

test("an owner resumes and pauses a store's schedule and asks for a day again", async ({
	page,
}) => {
	watchConsoleErrors(page);
	await fixture.signIn(page, "owner");
	await openSettings(page, "ket-noi");
	const cards = page.getByTestId("connection-card");
	await expect(cards).toHaveCount(2);
	await checkPage(page);
	const [storeOne] = fixture.storeIds;
	const card = cards.filter({ has: page.locator(`#connection-${storeOne}`) });

	await expect(card.getByTestId("connection-health")).toHaveText(
		"Tạm dừng đồng bộ trong ngày",
	);
	await card
		.getByRole("button", { name: "Tiếp tục đồng bộ trong ngày" })
		.click();
	await expect(card.getByTestId("connection-health")).toHaveText(
		"Đang đồng bộ",
	);
	expect(
		(await storeSettings(storeOne)).settings.incremental_sync,
	).toBeUndefined();

	await card
		.getByRole("button", { name: "Tạm dừng đồng bộ trong ngày" })
		.click();
	await expect(card.getByTestId("connection-health")).toHaveText(
		"Tạm dừng đồng bộ trong ngày",
	);
	expect((await storeSettings(storeOne)).settings.incremental_sync).toBe(false);

	const yesterday = new Date(Date.now() - 24 * 60 * 60_000).toLocaleDateString(
		"sv-SE",
		{ timeZone: "Asia/Ho_Chi_Minh" },
	);
	await card.getByLabel("Đồng bộ lại ngày").fill(yesterday);
	await card.getByRole("button", { name: "Yêu cầu đồng bộ lại" }).click();
	await expect(card.getByTestId("resync-pending")).toBeVisible();
	expect((await storeSettings(storeOne)).requests).toEqual([
		{ business_date: yesterday },
	]);
	expectNoConsoleErrors(page);
});

for (const role of ["manager", "viewer"] as const) {
	test(`a ${role} sees no connections and no control`, async ({ page }) => {
		watchConsoleErrors(page);
		await fixture.signIn(page, role);
		await openSettings(page, "ket-noi");
		await expect(page.getByTestId("connections-owner-only")).toBeVisible();
		await expect(page.getByTestId("connection-card")).toHaveCount(0);
		await checkPage(page);
		expectNoConsoleErrors(page);
	});
}

test("the server refuses a viewer's direct resume of a paused store (security)", async () => {
	const client = await fixture.clientAs("viewer");
	const { error } = await client.rpc("owner_set_store_incremental_sync", {
		p_store_id: fixture.storeIds[0],
		p_enabled: true,
	});
	expect(error?.code).toBe("42501");
	expect(
		(await storeSettings(fixture.storeIds[0])).settings.incremental_sync,
	).toBe(false);
});
