import { checkPage } from "../support/checks";
import { isLocalStackConfigured, localDate } from "../support/local-stack";
import {
	createNotifyFixture,
	type NotifyFixture,
} from "../support/notify-fixture";
import { expect, type Page, test } from "../support/policy-test";
import {
	type RealTenantsSnapshot,
	snapshotRealTenants,
} from "../support/real-tenants";
import {
	expectNoConsoleErrors,
	headlineExact,
	waitForSettledCards,
	watchConsoleErrors,
} from "../support/reports";
import { openSettings } from "../support/settings";
import {
	createSettingsFixture,
	openFixtureDatabase,
	type SettingsFixture,
	type SettingsRole,
} from "../support/settings-fixture";

test.skip(
	!isLocalStackConfigured,
	"the local Supabase stack is not configured in .env.local",
);

test.describe.configure({ mode: "serial" });

const FIXTURE_ZONE = "Asia/Ho_Chi_Minh";

let fixture: SettingsFixture | undefined;
let before: RealTenantsSnapshot | undefined;
let notify: NotifyFixture | undefined;

function settings(): SettingsFixture {
	if (fixture === undefined) throw new Error("the fixture was not created");
	return fixture;
}

test.beforeAll(async () => {
	before = await snapshotRealTenants();
	fixture = await createSettingsFixture();
	notify = await createNotifyFixture(fixture);
});

test.afterAll(async () => {
	await fixture?.teardown();
	await notify?.teardown();
});

function dispatch(): NotifyFixture {
	if (notify === undefined)
		throw new Error("the notify fixture was not created");
	return notify;
}

async function signedIn(page: Page, role: SettingsRole): Promise<void> {
	watchConsoleErrors(page);
	await settings().signIn(page, role);
}

async function query<T>(
	run: (sql: ReturnType<typeof openFixtureDatabase>) => Promise<T>,
): Promise<T> {
	const sql = openFixtureDatabase();
	try {
		return await run(sql);
	} finally {
		await sql.end();
	}
}

test("the owner receives by e-mail from the page with one web_session consent, and the test waits for the next run while the schedule is off", async ({
	page,
}) => {
	await signedIn(page, "owner");
	await openSettings(page, "canh-bao");
	await expect(page.getByTestId("notify-destinations-empty")).toBeVisible();
	await expect(page.getByTestId("notify-schedule")).not.toHaveAttribute(
		"data-enabled",
		"true",
	);
	await page.getByTestId("notify-link-email").click();
	await page.getByTestId("notify-link-start").click();
	await expect(page.getByTestId("notify-link-done")).toBeVisible();
	const destination = page.locator(
		'[data-testid="notify-destination"][data-kind="email"]',
	);
	await expect(destination).toHaveAttribute("data-status", "active");
	const consents = await query(
		(sql) => sql<{ method: string }[]>`
			select evidence ->> 'method' as method from public.consent_records
			where tenant_id = ${settings().tenantId} and subject_id = ${settings().logins.owner.userId}
				and purpose = 'notifications' and revoked_at is null
		`,
	);
	expect(consents.map((row) => row.method)).toEqual(["web_session"]);
	await destination.getByTestId("notify-test").click();
	await expect(destination.getByTestId("notify-test-outcome")).toContainText(
		"chờ lần chạy tiếp theo",
		{ timeout: 10_000 },
	);
	const tests = await query(
		(sql) => sql<{ count: number }[]>`
			select count(*)::int as count from public.outbound_messages
			where tenant_id = ${settings().tenantId} and kind = 'test'
		`,
	);
	expect(tests[0]?.count).toBe(1);
	await checkPage(page);
	expectNoConsoleErrors(page);
});

test("the owner overrides a rule through RLS and Mặc định deletes it; a manager reads the rules and mutes one on their own destination", async ({
	page,
}) => {
	await signedIn(page, "owner");
	await openSettings(page, "canh-bao");
	const rule = page.locator(
		'[data-testid="notify-rule"][data-rule="ticket_drop"]',
	);
	await rule.getByTestId("notify-rule-edit").click();
	await rule.getByTestId("notify-rule-enabled").uncheck();
	await rule.getByTestId("notify-rule-save").click();
	await expect(rule).toHaveAttribute("data-source", "tenant");
	const saved = await query(
		(sql) => sql<{ created_by: string; enabled: boolean }[]>`
			select created_by::text, enabled from public.alert_rules
			where tenant_id = ${settings().tenantId} and rule_key = 'ticket_drop' and store_id is null
		`,
	);
	expect(saved).toEqual([
		{ created_by: settings().logins.owner.userId, enabled: false },
	]);
	await rule.getByTestId("notify-rule-reset").click();
	await expect(rule).toHaveAttribute("data-source", "catalogue");
	expectNoConsoleErrors(page);

	const managerPage = await page.context().browser()?.newPage();
	if (managerPage === undefined) throw new Error("no browser");
	await signedIn(managerPage, "manager");
	await openSettings(managerPage, "canh-bao");
	await expect(managerPage.getByTestId("notify-rules-read-only")).toBeVisible();
	await expect(managerPage.getByTestId("notify-rule-edit")).toHaveCount(0);
	await expect(managerPage.getByTestId("notify-policy-edit")).toHaveCount(0);
	await managerPage.getByTestId("notify-link-email").click();
	await managerPage.getByTestId("notify-link-start").click();
	await expect(managerPage.getByTestId("notify-link-done")).toBeVisible();
	await managerPage
		.locator('[data-testid="notify-rule"][data-rule="ticket_drop"]')
		.getByTestId("notify-rule-mute")
		.check();
	await expect
		.poll(async () =>
			query(
				(sql) => sql<{ muted: string[] }[]>`
					select muted_rules as muted from public.notification_channels
					where tenant_id = ${settings().tenantId} and user_id = ${settings().logins.manager.userId}
				`,
			),
		)
		.toEqual([{ muted: ["ticket_drop"] }]);
	await managerPage.close();
});

test("a Zalo Bot link from the page completes with the member's ĐỒNG Ý through the mock bot, and the test button sends exactly one message that the log shows sent", async ({
	page,
}) => {
	const tenant = settings().tenantId;
	const owner = settings().logins.owner.userId;
	const channelId = await dispatch().prepareZaloBot("owner");
	await signedIn(page, "owner");
	await openSettings(page, "canh-bao");
	await page.getByTestId("notify-link-bot").click();
	await expect(page.getByTestId("notify-link-notice")).toBeVisible();
	await page.getByTestId("notify-link-start").click();
	const codeText =
		(await page.getByTestId("notify-link-code").textContent()) ?? "";
	const code = /FNB-[A-Z0-9]{8}/.exec(codeText)?.[0];
	if (code === undefined) throw new Error("the page showed no link code");
	const channels = await query(
		(sql) => sql<{ id: string; status: string }[]>`
			select id::text, status from public.notification_channels
			where tenant_id = ${tenant} and user_id = ${owner} and kind = 'zalo_bot'
		`,
	);
	expect(channels).toEqual([{ id: channelId, status: "pending" }]);

	const stranger = `${dispatch().chatId}-stranger`;
	await dispatch().sendFromChat("FNB-AAAAAAAA", stranger);
	await dispatch().cycle();
	await dispatch().sendFromChat("ĐỒNG Ý", stranger);
	await dispatch().cycle();
	const stillPending = await query(
		(sql) => sql<{ status: string }[]>`
			select status from public.notification_channels where id = ${channelId}
		`,
	);
	expect(stillPending).toEqual([{ status: "pending" }]);
	await expect(page.getByTestId("notify-link-done")).toHaveCount(0);

	await dispatch().sendFromChat(code);
	await dispatch().cycle();
	await dispatch().sendFromChat("ĐỒNG Ý");
	await dispatch().cycle();
	await expect(page.getByTestId("notify-link-done")).toBeVisible();
	const bot = page.locator(
		'[data-testid="notify-destination"][data-kind="zalo_bot"]',
	);
	await expect(bot).toHaveAttribute("data-status", "active");
	const linked = await query(
		(sql) => sql<{ status: string; method: string | null }[]>`
			select c.status, r.evidence ->> 'method' as method
			from public.notification_channels c
			left join public.consent_records r on r.id = c.consent_record_id
			where c.id = ${channelId}
		`,
	);
	expect(linked).toEqual([{ status: "active", method: expect.any(String) }]);
	const sentBefore = dispatch().zaloMessages().length;
	await bot.getByTestId("notify-test").click();
	await expect
		.poll(async () =>
			query(
				(sql) => sql<{ count: number }[]>`
					select count(*)::int as count from public.outbound_messages
					where channel_id = ${channelId} and kind = 'test'
				`,
			),
		)
		.toEqual([{ count: 1 }]);
	await dispatch().cycle();
	await dispatch().cycle();
	const sent = dispatch().zaloMessages();
	expect(sent.length - sentBefore).toBe(1);
	const tests = await query(
		(sql) => sql<{ status: string }[]>`
			select status::text from public.outbound_messages
			where channel_id = ${channelId} and kind = 'test'
		`,
	);
	expect(tests).toEqual([{ status: "sent" }]);
	await page.reload();
	await expect(
		page
			.getByTestId("notify-message")
			.filter({ hasText: "Tin thử" })
			.filter({ hasText: "Zalo" })
			.first(),
	).toHaveAttribute("data-status", "sent");
	await checkPage(page);
	expectNoConsoleErrors(page);
});

test("Bản tin lists the digest the dispatch cycle built for the fixture tenant, with its text, its e-mail delivery and a link to Ngày whose figures equal it, and stopping all disables the member's destinations", async ({
	page,
}) => {
	const tenant = settings().tenantId;
	const owner = settings().logins.owner.userId;
	const today = localDate(FIXTURE_ZONE, new Date());
	const yesterday = localDate(FIXTURE_ZONE, new Date(), -1);
	const noon = new Date(`${today}T12:00:00+07:00`);
	const unchecked = await dispatch().cycle({ at: noon, buildDigests: true });
	expect(unchecked.get("digests_built")).toBe(0);
	expect(await dispatch().recordSyncChecks(yesterday)).toBe(2);
	const report = await dispatch().cycle({ at: noon, buildDigests: true });
	expect(report.get("digests_built")).toBe(1);
	expect(report.get("digests_failed")).toBe(0);
	const built = await query(
		(sql) => sql<
			{ business_date: string; store_ids: string[]; state: string }[]
		>`
			select business_date::text, store_ids::text[] as store_ids, state
			from public.digests where tenant_id = ${tenant}
		`,
	);
	expect(built).toEqual([
		{
			business_date: yesterday,
			store_ids: [...settings().storeIds].sort(),
			state: "built",
		},
	]);
	const messages = await query(
		(sql) => sql<{ member: string; kind: string }[]>`
			select case when c.user_id = ${owner} then 'owner' else 'other' end as member, c.kind::text
			from public.outbound_messages o
			join public.notification_channels c on c.id = o.channel_id
			where o.tenant_id = ${tenant} and o.kind = 'digest' and o.body is not null
			order by 1, 2
		`,
	);
	// the owner's e-mail and Zalo Bot, and the manager's e-mail of the earlier tests: every store, one scope
	expect(messages).toEqual([
		{ member: "other", kind: "email" },
		{ member: "owner", kind: "email" },
		{ member: "owner", kind: "zalo_bot" },
	]);
	await signedIn(page, "owner");
	await openSettings(page, "ban-tin");
	const card = page.getByTestId("digest-card");
	await expect(card).toHaveCount(1);
	await expect(card).toHaveAttribute("data-date", yesterday);
	await expect(card.getByTestId("digest-delivery")).toHaveCount(3);
	await expect(
		card.getByTestId("digest-delivery").filter({ hasText: "E-mail" }),
	).toHaveCount(2);
	await expect(card.getByTestId("digest-text").first()).not.toBeEmpty();
	await checkPage(page);
	const headline =
		(await card.getByTestId("digest-headline").textContent()) ?? "";
	await card.getByTestId("digest-open-day").click();
	await expect(page).toHaveURL((url) =>
		url.hash.startsWith(`#/bao-cao/ngay?date=${yesterday}`),
	);
	await waitForSettledCards(page);
	const ngayNet = await headlineExact(page.getByTestId("card-day-net_revenue"));
	const ngayInvoices = await headlineExact(
		page.getByTestId("card-day-invoices"),
	);
	expect(ngayNet).not.toBeNull();
	expect(ngayInvoices).not.toBeNull();
	expect(headline).toContain(ngayNet ?? "");
	expect(headline).toContain(ngayInvoices ?? "");
	await openSettings(page, "canh-bao");
	await page.getByTestId("notify-stop-all").click();
	await page.getByTestId("notify-stop-yes").click();
	await expect(page.getByTestId("notify-stop-done")).toBeVisible();
	const left = await query(
		(sql) => sql<{ status: string }[]>`
			select status from public.notification_channels
			where tenant_id = ${tenant} and user_id = ${settings().logins.owner.userId}
		`,
	);
	expect(left.map((row) => row.status)).toEqual(["disabled", "disabled"]);
	expectNoConsoleErrors(page);
});

test("teardown leaves no fixture tenant or login and every real tenant's rows and logins are as they were", async () => {
	if (before === undefined) throw new Error("no snapshot was taken");
	await settings().teardown();
	await dispatch().teardown();
	expect(await snapshotRealTenants(before)).toEqual(before);
	const pollRows = await query(
		(sql) => sql<{ count: number }[]>`
			select count(*)::int as count from app.bot_poll_state where secret_name like '%\_IT'
		`,
	);
	expect(pollRows).toEqual([{ count: 0 }]);
});
