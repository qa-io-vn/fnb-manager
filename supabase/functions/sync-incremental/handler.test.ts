import { CompositeNotifier } from "@fnb/notify/outbox";
import {
	type IncrementalTicket,
	type IposDataSource,
	MemoryNotifier,
	type Notification,
	type RunnerDatabase,
} from "@fnb/runner";
import { createRedactor, InMemorySyncRepository } from "@fnb/sync";
import {
	functionRedactor,
	handleRequest,
	notifySecretVariables,
	type RunContext,
	runNotifier,
	runTicket,
	secretSources,
} from "./handler.ts";

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) {
		throw new Error(message);
	}
}

function assertEquals(actual: unknown, expected: unknown, label: string): void {
	const left = JSON.stringify(actual);
	const right = JSON.stringify(expected);
	assert(left === right, `${label}: expected ${right}, got ${left}`);
}

type FakeSql = ReturnType<Parameters<typeof runNotifier>[0]>;

const ENVIRONMENT = {
	SUPABASE_DB_URL:
		"postgresql://postgres.synthetic:synthetic-db-password@example.com:5432/postgres",
	IPOS_APP_KEY: "synthetic-app-key",
	NOTIFY_ZALO_BOT_TOKEN: "synthetic-bot-token",
	NOTIFY_EMAIL_API_KEY: "synthetic-email-key",
	NOTIFY_TELEGRAM_BOT_TOKEN_2: "synthetic-telegram-token",
	NOTIFY_WEBHOOK_SECRET: "synthetic-webhook-secret",
	NOTIFY_EMAIL_FROM_NAME: "FNB Manager",
	NOTIFY_ZALO_BOT_BASE_URL: "http://127.0.0.1:8787",
	NOTIFY_INTEGRATION: "1",
};

const NOTIFICATION: Notification = {
	kind: "auth_failed",
	severity: "critical",
	subject: {
		tenantId: "11111111-1111-4111-8111-111111111111",
		accountId: "22222222-2222-4222-8222-222222222222",
	},
	label: "account 1",
	message: "the POS refused the credentials",
	facts: { stores: 2 },
	occurredAt: "2026-11-09T00:00:00.000Z",
};

Deno.test("every NOTIFY_ credential present joins the secret sources", () => {
	assertEquals(
		notifySecretVariables(ENVIRONMENT),
		[
			"NOTIFY_EMAIL_API_KEY",
			"NOTIFY_TELEGRAM_BOT_TOKEN_2",
			"NOTIFY_WEBHOOK_SECRET",
			"NOTIFY_ZALO_BOT_TOKEN",
		],
		"notify variables",
	);
	const sources = secretSources(ENVIRONMENT);
	assert(sources.variables.includes("IPOS_APP_KEY"), "the POS key stays");
	assert(
		sources.variables.includes("NOTIFY_ZALO_BOT_TOKEN"),
		"the bot token joins",
	);
	assert(
		!sources.variables.includes("NOTIFY_ZALO_BOT_BASE_URL"),
		"base URLs are not secrets",
	);
	assertEquals(secretSources({}).variables.length, 3, "without notify secrets");
});

Deno.test("the redactor hides every NOTIFY_ value and the database password", () => {
	const redact = functionRedactor(ENVIRONMENT);
	const secrets = [
		"synthetic-bot-token",
		"synthetic-email-key",
		"synthetic-telegram-token",
		"synthetic-webhook-secret",
		"synthetic-db-password",
		"synthetic-app-key",
	];
	const line = redact(`run failed near ${secrets.join(" and ")}`);
	for (const secret of secrets) {
		assert(!line.includes(secret), `${secret} must be redacted`);
	}
});

Deno.test("the run's notifier writes the console line and the outbox", async () => {
	const lines: string[] = [];
	const statements: string[] = [];
	const sql = ((strings: TemplateStringsArray) => {
		statements.push(strings.join("?"));
		return Promise.resolve([
			{ event_id: null, outcome: "opened", messages: 1 },
		]);
	}) as unknown as FakeSql;
	const notifier = runNotifier(
		() => sql,
		functionRedactor(ENVIRONMENT),
		(line) => lines.push(line),
	);
	assert(notifier instanceof CompositeNotifier, "a composite notifier");
	await notifier.notify(NOTIFICATION);
	assertEquals(lines.length, 1, "console lines");
	assertEquals(statements.length, 1, "outbox statements");
	assert(
		statements[0]?.includes("app.record_runner_notification"),
		"the outbox records through app.record_runner_notification",
	);
});

Deno.test("a failing outbox write rejects the composite so notifySafely logs it", async () => {
	const lines: string[] = [];
	const sql = (() =>
		Promise.reject(new Error("connection refused"))) as unknown as FakeSql;
	const notifier = runNotifier(
		() => sql,
		functionRedactor(ENVIRONMENT),
		(line) => lines.push(line),
	);
	let rejected = false;
	try {
		await notifier.notify(NOTIFICATION);
	} catch {
		rejected = true;
	}
	assert(rejected, "the composite reports the failed member");
	assertEquals(lines.length, 1, "the console line is still written");
});

// ADR-058 phase 3: the claimed ticket's kind decides the run. These run on in-memory doubles and the mock
// connector, so no database and no POS is reached. Decision table: kind master_data, kind incremental, kind
// absent (a ticket of a database before the kind); account active or paused.
class FakeRunnerDatabase implements RunnerDatabase {
	readonly drifts: string[] = [];
	async claimIncrementalTicket(): Promise<IncrementalTicket | null> {
		return null;
	}
	async storeWatched(): Promise<boolean> {
		return true;
	}
	async syncGapMinutes(): Promise<number | null> {
		return null;
	}
	async longestSyncGapMinutes(): Promise<number | null> {
		return null;
	}
	async incrementalScheduleEnabled(): Promise<boolean> {
		return true;
	}
	async iposSource(): Promise<IposDataSource | null> {
		return null;
	}
	async claimIposSource(): Promise<IposDataSource | null> {
		return null;
	}
	async onlineMenuDrift(tenantId: string) {
		this.drifts.push(tenantId);
		return { items_flagged: 0 };
	}
}

async function ticketBed(status: "active" | "paused" = "active") {
	const repository = new InMemorySyncRepository({
		now: () => new Date("2026-11-05T03:00:00.000Z"),
	});
	const tenant = repository.addTenant("tenant-ticket");
	const account = await repository.upsertAccount({
		tenant_id: tenant.id,
		connector: "mock",
		account_key: "account-ticket",
		display_name: "Ticket account",
	});
	if (status === "paused") {
		await repository.updateAccountStatus(account.id, "paused", ["active"]);
	}
	const store = repository.addStore(account, {
		external_id: "MOCK-S1",
		name: "Synthetic store",
		address: null,
		timezone: "Asia/Ho_Chi_Minh",
		business_day_start_minutes: 0,
		opened_on: "2024-01-01",
		raw: null,
	});
	const lines: string[] = [];
	const context: RunContext = {
		environment: {},
		entries: [{ key: "account-ticket", connector: "mock", seed: 7 }],
		redact: createRedactor(),
		log: (line) => lines.push(line),
		startedAt: performance.now(),
		budget: { wallClockMs: 120_000, cpuMs: 120_000 },
	};
	const database = new FakeRunnerDatabase();
	const stores = { repository, database, notifier: new MemoryNotifier() };
	const ticket = (kind?: "incremental" | "master_data"): IncrementalTicket => ({
		tenantId: tenant.id,
		storeId: store.id,
		dueAt: "2026-11-05T03:00:00.000Z",
		source: "manual",
		...(kind === undefined ? {} : { kind }),
	});
	return { repository, database, context, stores, ticket, lines };
}

Deno.test("a master-data ticket refreshes the account's catalogue once and runs no incremental sync", async () => {
	const bed = await ticketBed();

	const report = await runTicket(
		bed.context,
		bed.stores,
		bed.ticket("master_data"),
	);

	assertEquals(
		[report.outcome, report.kind, report.status],
		["ran", "master_data", "succeeded"],
		"report",
	);
	const tables = report.tables as Record<string, number>;
	assertEquals(tables.item_option_groups, 3, "option groups written");
	assert((tables.items ?? 0) > 0, "items written");
	assertEquals(
		bed.repository.tables.runs.map((run) => [run.kind, run.triggered_by]),
		[["master_data", "manual"]],
		"one master-data run, no incremental run",
	);
	assertEquals(
		bed.database.drifts.length,
		0,
		"no drift check after a catalogue run",
	);
	assert(
		bed.lines.some((line) => line.includes("master data: succeeded")),
		"the outcome is logged",
	);
});

Deno.test("an incremental ticket, with or without a kind, runs the store's incremental sync", async () => {
	for (const kind of ["incremental", undefined] as const) {
		const bed = await ticketBed();

		const report = await runTicket(bed.context, bed.stores, bed.ticket(kind));

		assertEquals(report.outcome, "ran", `outcome (${kind ?? "no kind"})`);
		assertEquals(
			bed.repository.tables.runs.map((run) => run.kind),
			["incremental"],
			`run kinds (${kind ?? "no kind"})`,
		);
		assertEquals(
			bed.database.drifts.length,
			1,
			"the drift check follows the sync",
		);
	}
});

Deno.test("a master-data ticket of a paused account is skipped without a POS call", async () => {
	const bed = await ticketBed("paused");

	const report = await runTicket(
		bed.context,
		bed.stores,
		bed.ticket("master_data"),
	);

	assertEquals(
		[report.outcome, report.reason],
		["skipped", "account_paused"],
		"report",
	);
	assertEquals(bed.repository.tables.runs.length, 0, "no run opened");
});

Deno.test("a request without a ticket is refused before any connection", async () => {
	const response = await handleRequest(
		new Request("http://127.0.0.1/functions/v1/sync-incremental", {
			method: "POST",
			body: JSON.stringify({}),
		}),
		ENVIRONMENT,
	);
	assertEquals(response.status, 400, "status");
});
