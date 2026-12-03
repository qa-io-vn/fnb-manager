import { randomBytes } from "node:crypto";
import { prepareBotDestination } from "@fnb/notify/postgres";
import {
	createTenantCycle,
	deleteFixturePollState,
	type FixtureCycleOptions,
	INTEGRATION_SECRET_NAMES,
	type MockProviders,
	type MockZaloMessage,
	SYNTHETIC_BOT_TOKEN,
	startMockProviders,
	type TenantCycle,
} from "@fnb/notify/testing";
import postgres from "postgres";
import {
	fixtureDatabaseUrl,
	type SettingsFixture,
	type SettingsRole,
} from "./settings-fixture";

export interface NotifyFixture {
	readonly mock: MockProviders;
	readonly chatId: string;
	prepareZaloBot(role: SettingsRole): Promise<string>;
	sendFromChat(text: string, chatId?: string): Promise<void>;
	recordSyncChecks(businessDate: string): Promise<number>;
	cycle(options?: FixtureCycleOptions): ReturnType<TenantCycle["cycle"]>;
	zaloMessages(chatId?: string): readonly MockZaloMessage[];
	teardown(): Promise<void>;
}

export async function createNotifyFixture(
	settings: SettingsFixture,
): Promise<NotifyFixture> {
	const databaseUrl = fixtureDatabaseUrl();
	const sql = postgres(databaseUrl, { max: 4, onnotice: () => undefined });
	const mock = await startMockProviders();
	let tenantCycle: TenantCycle;
	try {
		tenantCycle = createTenantCycle(sql, {
			mock,
			databaseUrl,
			tenantId: settings.tenantId,
			worker: `e2e-${settings.tenantId.slice(0, 8)}`,
		});
	} catch (error) {
		await mock.close();
		await sql.end();
		throw error;
	}
	const chatId = `synthetic-chat-${randomBytes(4).toString("hex")}`;

	const prepareZaloBot = async (role: SettingsRole): Promise<string> => {
		const prepared = await prepareBotDestination(sql, {
			tenantId: settings.tenantId,
			userId: settings.logins[role].userId,
			kind: "zalo_bot",
			provider: "zalo_bot",
			label: "Zalo Bot",
			secretName: INTEGRATION_SECRET_NAMES.zalo_bot,
			timezone: null,
			storeIds: null,
		});
		return prepared.channelId;
	};

	const sendFromChat = async (text: string, from = chatId): Promise<void> => {
		mock.queueZaloUpdate(SYNTHETIC_BOT_TOKEN, { chatId: from, text });
	};

	const cycle = (
		options?: FixtureCycleOptions,
	): ReturnType<TenantCycle["cycle"]> => tenantCycle.cycle(options);

	// What the nightly sync check records for a day of the fixture's own invoices: due_digests builds
	// a digest only for stores with checked history, as on a real tenant.
	const recordSyncChecks = async (businessDate: string): Promise<number> => {
		const rows = await sql`
			insert into public.sync_checks (
				tenant_id, store_id, business_date, source_invoice_count, source_net_amount,
				local_invoice_count, local_net_amount, is_matched
			)
			select s.tenant_id, s.id, ${businessDate}::date, count(i.id), coalesce(sum(i.net_amount), 0),
				count(i.id), coalesce(sum(i.net_amount), 0), true
			from public.stores s
			left join public.invoices i on i.store_id = s.id and i.business_date = ${businessDate}::date
			where s.tenant_id = ${settings.tenantId}
			group by s.tenant_id, s.id
			on conflict (store_id, business_date) do nothing
			returning id
		`;
		return rows.length;
	};

	const zaloMessages = (to = chatId): readonly MockZaloMessage[] =>
		mock.zaloMessages(SYNTHETIC_BOT_TOKEN).filter((row) => row.chatId === to);

	let closed = false;
	const teardown = async (): Promise<void> => {
		if (closed) return;
		closed = true;
		try {
			await deleteFixturePollState(sql);
		} finally {
			await mock.close();
			await sql.end();
		}
	};

	return {
		mock,
		chatId,
		prepareZaloBot,
		sendFromChat,
		recordSyncChecks,
		cycle,
		zaloMessages,
		teardown,
	};
}
