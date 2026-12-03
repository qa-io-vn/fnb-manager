import type { Sql } from "postgres";
import { createAdapterRegistry } from "../channels/registry.js";
import {
	CLI_CYCLE_LIMITS,
	type CycleBudgetLimits,
	createCycleBudget,
} from "../dispatch/budget.js";
import { runNotifyCycle } from "../dispatch/cycle.js";
import type { CycleReport } from "../dispatch/report.js";
import type { NotifyRepository } from "../dispatch/repository.js";
import { createPostgresDigestBuilder } from "../postgres/digest-builder.js";
import { createPostgresNotifyRepository } from "../postgres/repository.js";
import {
	SYNTHETIC_BOT_TOKEN,
	SYNTHETIC_EMAIL_KEY,
	SYNTHETIC_TELEGRAM_BOT,
	SYNTHETIC_TELEGRAM_TOKEN,
	SYNTHETIC_WEBHOOK_SECRET,
	syntheticEnvironment,
} from "./environment.js";
import type { MockProviders } from "./mock-providers.js";

export interface FixtureCycleOptions {
	readonly at?: Date | (() => Date);
	readonly worker?: string;
	readonly runSqlTick?: boolean;
	readonly repository?: NotifyRepository;
	readonly budget?: Partial<CycleBudgetLimits>;
	readonly buildDigests?: boolean;
}

export interface TenantCycleOptions {
	readonly mock: MockProviders;
	readonly databaseUrl: string;
	readonly tenantId: string;
	readonly worker?: string;
}

export interface TenantCycle {
	readonly tenantId: string;
	readonly environment: Readonly<Record<string, string>>;
	repository(): NotifyRepository;
	cycle(options?: FixtureCycleOptions): Promise<CycleReport>;
}

export class TenantCycleError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TenantCycleError";
	}
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const UUID_SHAPE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isLoopbackUrl(url: string): boolean {
	try {
		return LOOPBACK_HOSTS.has(new URL(url).hostname);
	} catch {
		return false;
	}
}

export function registerSyntheticCredentials(mock: MockProviders): void {
	mock.registerZaloBot(SYNTHETIC_BOT_TOKEN, "Bot synthetic");
	mock.registerTelegramBot(SYNTHETIC_TELEGRAM_TOKEN, SYNTHETIC_TELEGRAM_BOT);
	mock.registerEmailKey(SYNTHETIC_EMAIL_KEY);
	mock.registerWebhookSecret(SYNTHETIC_WEBHOOK_SECRET);
}

export function createTenantCycle(
	sql: Sql,
	options: TenantCycleOptions,
): TenantCycle {
	if (!UUID_SHAPE.test(options.tenantId)) {
		throw new TenantCycleError(
			"a tenant cycle is scoped to one tenant and needs its id",
		);
	}
	if (!isLoopbackUrl(options.databaseUrl)) {
		throw new TenantCycleError(
			"a tenant cycle runs only against a database on a loopback host",
		);
	}
	const mockEnvironment = options.mock.environment();
	const outside = Object.entries(mockEnvironment).filter(
		([key, value]) => key.endsWith("_BASE_URL") && !isLoopbackUrl(value),
	);
	if (outside.length > 0) {
		throw new TenantCycleError(
			"a tenant cycle sends only to providers on a loopback host",
		);
	}
	const environment = syntheticEnvironment({
		databaseUrl: options.databaseUrl,
		mockEnvironment,
	});
	registerSyntheticCredentials(options.mock);
	const tenantId = options.tenantId;
	const worker = options.worker ?? `it-${tenantId.slice(0, 8)}`;

	const repository = (): NotifyRepository =>
		createPostgresNotifyRepository(sql, { environment, simulatedClock: true });

	const cycle = (
		cycleOptions: FixtureCycleOptions = {},
	): Promise<CycleReport> => {
		const at = cycleOptions.at;
		const clock =
			at === undefined
				? () => new Date()
				: typeof at === "function"
					? at
					: () => at;
		return runNotifyCycle({
			...(cycleOptions.buildDigests === true
				? {
						digests: createPostgresDigestBuilder(sql, {
							environment,
							simulatedClock: true,
						}),
					}
				: {}),
			repository: cycleOptions.repository ?? repository(),
			adapters: createAdapterRegistry(),
			environment,
			runtime: "cli",
			worker: cycleOptions.worker ?? worker,
			tenantId,
			clock,
			fetch: (input, init) => fetch(input, init),
			log: () => undefined,
			budget: createCycleBudget({
				...CLI_CYCLE_LIMITS,
				linkPollSeconds: 5,
				...(cycleOptions.budget ?? {}),
			}),
			runSqlTick: cycleOptions.runSqlTick ?? false,
			dryRun: false,
			sleep: async () => undefined,
		});
	};

	return { tenantId, environment, repository, cycle };
}
