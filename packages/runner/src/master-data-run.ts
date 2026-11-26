import { ConnectorAuthError } from "@fnb/connector-core";
import type { FetchLike } from "@fnb/connector-ipos";
import {
	type JsonObject,
	MasterDataRunError,
	type MasterDataSummary,
	type Redactor,
	SyncEngine,
	type SyncRepository,
	safeErrorMessage,
} from "@fnb/sync";
import {
	AccountConfigError,
	type AccountEntry,
	entryForKey,
} from "./accounts.js";
import {
	connectAccount,
	type RunnerEnvironment,
	repositoryTokenStore,
} from "./connectors.js";
import type { RunnerDatabase } from "./database.js";
import {
	clearAuthFailure,
	type FailureStage,
	markAuthFailed,
	sourceRefusal,
} from "./incremental-run.js";
import type { IposApiMode, IposSnapshots } from "./ipos-mode.js";
import { accountLabel } from "./labels.js";
import {
	authFailedNotification,
	type NotificationSubject,
	type Notifier,
	notifySafely,
	runFailedNotification,
} from "./notifier.js";

export type MasterDataSkipReason =
	| "store_unknown"
	| "account_paused"
	| "account_auth_failed";

export type MasterDataStoreOutcome =
	| { kind: "skipped"; label: string; reason: MasterDataSkipReason }
	| {
			kind: "failed";
			label: string;
			stage: FailureStage;
			error: string;
			summary: MasterDataSummary | null;
			httpRequests: number;
			ipos: IposApiMode | null;
	  }
	| {
			kind: "ran";
			label: string;
			summary: MasterDataSummary;
			httpRequests: number;
			ipos: IposApiMode | null;
	  };

export interface MasterDataRunInput {
	repository: SyncRepository;
	database: RunnerDatabase;
	entries: readonly AccountEntry[];
	environment: RunnerEnvironment;
	/** A store of the account to refresh: the ticket names a store, the run covers the store's whole account. */
	storeId: string;
	notifier: Notifier;
	redact: Redactor;
	triggeredBy: string;
	now?: () => Date;
	fetch?: FetchLike;
	snapshots?: IposSnapshots;
	log?: (line: string) => void;
}

/**
 * One master-data run of the POS account of a store (ADR-058 phase 3): the run a request_catalogue_refresh
 * ticket asks for, the same engine call as `fnb sync master-data`. A paused or auth-failed account is skipped
 * without a POS call; a refused login marks the account auth_failed and alerts once, as the incremental run does.
 */
export async function runMasterDataForStore(
	input: MasterDataRunInput,
): Promise<MasterDataStoreOutcome> {
	const now = input.now ?? (() => new Date());
	const log = input.log ?? ((line: string) => console.warn(line));
	const context = await input.repository.findStore(input.storeId);
	if (!context) {
		return {
			kind: "skipped",
			label: "an unknown store",
			reason: "store_unknown",
		};
	}
	const { account } = context;
	const label = `${accountLabel(input.entries, account.account_key)} master data`;
	if (account.status === "paused") {
		return { kind: "skipped", label, reason: "account_paused" };
	}
	if (account.status === "auth_failed") {
		return { kind: "skipped", label, reason: "account_auth_failed" };
	}
	const subject: NotificationSubject = {
		tenantId: account.tenant_id,
		accountId: account.id,
	};
	const failed = async (
		stage: FailureStage,
		error: string,
		summary: MasterDataSummary | null,
		httpRequests: number,
		ipos: IposApiMode | null,
	): Promise<MasterDataStoreOutcome> => {
		if (stage !== "auth") {
			await notifySafely(
				input.notifier,
				runFailedNotification({
					subject: { ...subject, runId: summary?.runId ?? null },
					label,
					occurredAt: now(),
					error,
					facts: {
						stage,
						kind: "master_data",
						connector_calls: summary?.connectorCalls ?? 0,
					},
				}),
				log,
			);
		}
		return { kind: "failed", label, stage, error, summary, httpRequests, ipos };
	};
	const numbered = entryForKey(input.entries, account.account_key);
	if (!numbered) {
		return failed(
			"config",
			"the store's account has no POS_ACCOUNTS_JSON entry in this runner",
			null,
			0,
			null,
		);
	}
	if (numbered.entry.connector === "ipos-fabi") {
		const refused = await sourceRefusal(input, account.tenant_id);
		if (refused !== null) {
			return {
				kind: "failed",
				label,
				stage: "config",
				error: refused,
				summary: null,
				httpRequests: 0,
				ipos: null,
			};
		}
	}
	let session: Awaited<ReturnType<typeof connectAccount>>;
	try {
		session = await connectAccount(numbered.entry, input.environment, {
			tokenStore: repositoryTokenStore(input.repository, account.id),
			...(input.fetch ? { fetch: input.fetch } : {}),
			...(input.snapshots ? { snapshots: input.snapshots } : {}),
		});
	} catch (error) {
		const message = safeErrorMessage(error, input.redact);
		if (error instanceof ConnectorAuthError) {
			if (await markAuthFailed(input.repository, account.id)) {
				await notifySafely(
					input.notifier,
					authFailedNotification({ subject, label, occurredAt: now() }),
					log,
				);
			}
			return failed("auth", message, null, 0, null);
		}
		return failed(
			error instanceof AccountConfigError ? "config" : "connect",
			message,
			null,
			0,
			null,
		);
	}
	await clearAuthFailure(input.repository, account);
	const engine = new SyncEngine({
		repository: input.repository,
		connector: session.connector,
		now,
		redact: input.redact,
		triggeredBy: input.triggeredBy,
	});
	try {
		const summary = await engine.syncMasterData(account);
		return {
			kind: "ran",
			label,
			summary,
			httpRequests: session.httpRequests(),
			ipos: session.ipos,
		};
	} catch (error) {
		if (error instanceof MasterDataRunError) {
			return failed(
				"run",
				error.summary.error ?? "master data sync failed",
				error.summary,
				session.httpRequests(),
				session.ipos,
			);
		}
		return failed(
			"run",
			safeErrorMessage(error, input.redact),
			null,
			session.httpRequests(),
			session.ipos,
		);
	}
}

/** The Edge Function's JSON answer for a master-data ticket: counts and statuses only, no names or ids. */
export function masterDataOutcomeReport(
	outcome: MasterDataStoreOutcome,
): JsonObject {
	if (outcome.kind === "skipped") {
		return {
			outcome: "skipped",
			kind: "master_data",
			label: outcome.label,
			reason: outcome.reason,
		};
	}
	const base = {
		outcome: outcome.kind,
		kind: "master_data",
		label: outcome.label,
		http_requests: outcome.httpRequests,
	};
	if (outcome.kind === "failed") {
		return {
			...base,
			stage: outcome.stage,
			error: outcome.error,
			...(outcome.summary ? { status: outcome.summary.status } : {}),
		};
	}
	return {
		...base,
		status: outcome.summary.status,
		stores_discovered: outcome.summary.stores.discovered,
		connector_calls: outcome.summary.connectorCalls,
		tables: { ...outcome.summary.tables },
	};
}

export function masterDataOutcomeLine(outcome: MasterDataStoreOutcome): string {
	if (outcome.kind === "skipped") {
		return `${outcome.label}: skipped (${outcome.reason})`;
	}
	if (outcome.kind === "failed") {
		return `${outcome.label}: failed at ${outcome.stage} (${outcome.error})`;
	}
	const tables = Object.entries(outcome.summary.tables)
		.map(([table, count]) => `${table} ${count}`)
		.join(", ");
	return `${outcome.label}: ${outcome.summary.status}, ${outcome.summary.stores.discovered} store(s)${tables ? `, ${tables}` : ""}`;
}
