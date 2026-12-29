import { ConnectorRegistry, type PosConnector } from "@fnb/connector-core";
import {
	type FetchLike,
	type IposLogger,
	iposConnectorFactory,
	type LogContext,
	type LoginRetryPolicy,
	type TokenStore,
	toStoredToken,
} from "@fnb/connector-ipos";
import {
	createRecordingFetch,
	createSnapshotReplay,
} from "@fnb/connector-ipos/snapshot";
import { mockConnectorFactory } from "@fnb/connector-mock";
import type { SyncRepository } from "@fnb/sync";
import { AccountConfigError, type AccountEntry } from "./accounts.js";
import {
	type IposApiMode,
	type IposSnapshots,
	iposApiMode,
} from "./ipos-mode.js";

export type RunnerEnvironment = Readonly<Record<string, string | undefined>>;

export const IPOS_APP_KEY_VARIABLE = "IPOS_APP_KEY";
export const SNAPSHOT_APP_KEY = "0123456789abcdef0123456789abcdef";

export interface ConnectorSession {
	connector: PosConnector;
	httpRequests: () => number;
	ipos: IposApiMode | null;
}

export function createConnectorRegistry(): ConnectorRegistry {
	return new ConnectorRegistry()
		.register(iposConnectorFactory)
		.register(mockConnectorFactory);
}

export function credentialsFor(
	entry: AccountEntry,
	environment: RunnerEnvironment,
	mode: IposApiMode = "real",
): unknown {
	if (entry.connector === "mock") {
		return {
			seed: entry.seed ?? 1,
			...(entry.storeCount === undefined
				? {}
				: { storeCount: entry.storeCount }),
			...(entry.rejectLogin === true ? { rejectLogin: true } : {}),
		};
	}
	const appAccessToken =
		entry.appAccessToken ??
		(environment[IPOS_APP_KEY_VARIABLE] || undefined) ??
		(mode === "snapshot" ? SNAPSHOT_APP_KEY : undefined);
	if (!appAccessToken) {
		throw new AccountConfigError(
			`an ipos-fabi account needs the iPOS application key: set ${IPOS_APP_KEY_VARIABLE} or add appAccessToken to its entry`,
		);
	}
	return { email: entry.email, password: entry.password, appAccessToken };
}

export function repositoryTokenStore(
	repository: Pick<SyncRepository, "readToken" | "writeToken">,
	accountId: string,
): TokenStore {
	return {
		async get() {
			const stored = await repository.readToken(accountId);
			if (!stored) {
				return null;
			}
			try {
				return toStoredToken(stored.token);
			} catch {
				return null;
			}
		},
		async set(_key, token) {
			await repository.writeToken(accountId, {
				token: token.token,
				expires_at: new Date(token.expiresAt).toISOString(),
			});
		},
	};
}

export function readOnlyTokenStore(
	repository: Pick<SyncRepository, "readToken" | "writeToken">,
	accountId: string,
): TokenStore {
	const stored = repositoryTokenStore(repository, accountId);
	return {
		get: stored.get,
		async set() {},
	};
}

export interface ConnectOptions {
	tokenStore?: TokenStore;
	fetch?: FetchLike;
	snapshots?: IposSnapshots;
	/**
	 * Retries of an iPOS login that cannot reach iPOS (NIGHTLY_LOGIN_RETRY for the sync window the nightly job runs).
	 * Left out (the Edge Function, the doctor, onboarding), the login keeps the transport's quick retries only, so a
	 * run inside a wall-clock budget never waits minutes on it.
	 */
	loginRetry?: LoginRetryPolicy;
	/** where the iPOS client's warnings go as lines (each login retry); nowhere when left out */
	log?: (line: string) => void;
}

/**
 * An iPOS logger that writes warnings and errors as one line each, the context as "name value" pairs; debug and info
 * stay quiet. The client puts no credential, token or server message in a warning's context, so the lines are safe for
 * a job's log (the CLI's output redacts them as well).
 */
export function lineLogger(log: (line: string) => void): IposLogger {
	const write = (message: string, context?: LogContext) => {
		const fields = Object.entries(context ?? {})
			.filter(([, value]) => value !== undefined && value !== null)
			.map(([name, value]) => `${name} ${String(value)}`);
		log(fields.length === 0 ? message : `${message} (${fields.join(", ")})`);
	};
	const quiet = () => undefined;
	return { debug: quiet, info: quiet, warn: write, error: write };
}

async function iposTransport(
	entry: AccountEntry,
	mode: IposApiMode,
	options: ConnectOptions,
): Promise<FetchLike> {
	const snapshots = options.snapshots;
	if (mode === "snapshot") {
		if (!snapshots) {
			throw new AccountConfigError(
				"IPOS_REAL_API is off (or unset), but this runner has no iPOS snapshot to answer from; it never calls the real API in that mode",
			);
		}
		const storage = snapshots.open(entry.key);
		if (!(await storage.readManifest())) {
			throw new AccountConfigError(
				"IPOS_REAL_API is off (or unset), but this account has no iPOS snapshot yet: build it with fnb ipos-snapshot from-db --tenant <slug>, or record it with IPOS_REAL_API=on",
			);
		}
		return createSnapshotReplay(storage, {
			onWarning: (line) => snapshots.warn(line),
		});
	}
	const network: FetchLike =
		options.fetch ?? ((input, init) => fetch(input, init));
	const recording = snapshots?.recordTo(entry.key) ?? null;
	return recording === null
		? network
		: createRecordingFetch(network, recording, {
				onWarning: (line) => snapshots?.warn(line),
			});
}

export async function connectAccount(
	entry: AccountEntry,
	environment: RunnerEnvironment,
	options: ConnectOptions = {},
): Promise<ConnectorSession> {
	const mode = iposApiMode(environment);
	const ipos = entry.connector === "ipos-fabi";
	let requests = 0;
	const transport = ipos ? await iposTransport(entry, mode, options) : null;
	const counted =
		(inner: FetchLike): FetchLike =>
		(input, init) => {
			requests += 1;
			return inner(input, init);
		};
	const connectorOptions =
		transport === null
			? {}
			: {
					fetch: counted(transport),
					...(options.tokenStore ? { tokenStore: options.tokenStore } : {}),
					...(options.loginRetry ? { loginRetry: options.loginRetry } : {}),
					...(options.log ? { logger: lineLogger(options.log) } : {}),
				};
	const connector = createConnectorRegistry().create(
		entry.connector,
		connectorOptions,
	);
	await connector.authenticate(credentialsFor(entry, environment, mode));
	return {
		connector,
		httpRequests: () => requests,
		ipos: ipos ? mode : null,
	};
}
