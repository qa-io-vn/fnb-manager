import { CompositeNotifier, OutboxNotifier } from "@fnb/notify/outbox";
import {
	type AccountEntry,
	ConsoleNotifier,
	collectSecretValues,
	edgeFunctionBudget,
	type IncrementalTicket,
	IPOS_REAL_API_VARIABLE,
	type IposApiMode,
	iposApiMode,
	iposModeLine,
	isTicket,
	masterDataOutcomeLine,
	masterDataOutcomeReport,
	type Notifier,
	outcomeLine,
	outcomeReport,
	parseAccountEntries,
	type RunnerDatabase,
	runIncrementalStore,
	runMasterDataForStore,
	type SecretSources,
	usesIpos,
} from "@fnb/runner";
import { PostgresRunnerDatabase } from "@fnb/runner/postgres";
import {
	createRedactor,
	type JsonObject,
	type Redactor,
	type RunBudget,
	type SyncRepository,
	safeErrorMessage,
} from "@fnb/sync";
import {
	createPostgresClient,
	enforcedSsl,
	type PostgresSsl,
	PostgresSyncRepository,
} from "@fnb/sync/postgres";
import { denoPostgresSocket } from "./postgres-socket.ts";

export type FunctionEnvironment = Readonly<Record<string, string | undefined>>;

interface EdgeRuntimeLike {
	waitUntil(promise: Promise<unknown>): void;
}

interface TicketRequest {
	ticket: string;
	wait: boolean;
}

type PostgresClient = ReturnType<typeof createPostgresClient>;

export const CLAIM_QUEUE_LIMIT = 32;
const CLAIM_IDLE_SECONDS = 30;

const SECRET_VARIABLES = [
	"IPOS_APP_KEY",
	"SUPABASE_SERVICE_ROLE_KEY",
	"SUPABASE_ANON_KEY",
] as const;
const NOTIFY_VARIABLE_PATTERN = /^NOTIFY_[A-Z0-9_]{1,60}$/;
const NOTIFY_BASE_URL_PATTERN = /^NOTIFY_[A-Z0-9_]+_BASE_URL$/;
const NOTIFY_NOT_SECRET: ReadonlySet<string> = new Set([
	"NOTIFY_INTEGRATION",
	"NOTIFY_EMAIL_FROM_NAME",
	"NOTIFY_FALLBACK_TARGETS",
]);
const MIN_REDACTED_LENGTH = 6;

export function notifySecretVariables(
	environment: FunctionEnvironment,
): string[] {
	return Object.keys(environment)
		.filter(
			(name) =>
				NOTIFY_VARIABLE_PATTERN.test(name) &&
				!NOTIFY_NOT_SECRET.has(name) &&
				!NOTIFY_BASE_URL_PATTERN.test(name) &&
				(environment[name]?.trim().length ?? 0) >= MIN_REDACTED_LENGTH,
		)
		.sort();
}

export function secretSources(environment: FunctionEnvironment): SecretSources {
	return {
		variables: [...SECRET_VARIABLES, ...notifySecretVariables(environment)],
		databaseVariables: ["FNB_DB_URL", "SUPABASE_DB_URL"],
		dictionaryVariables: ["SUPABASE_SECRET_KEYS", "SUPABASE_PUBLISHABLE_KEYS"],
		includeAccountKeys: true,
	};
}

export function functionRedactor(environment: FunctionEnvironment): Redactor {
	return createRedactor(
		collectSecretValues(environment, secretSources(environment)),
	);
}

export function runNotifier(
	sql: () => PostgresClient,
	redact: Redactor,
	write: (line: string) => void = (line) => console.warn(line),
): Notifier {
	return new CompositeNotifier([
		new ConsoleNotifier(write, redact),
		new OutboxNotifier(sql, "incremental"),
	]);
}

const claimClients = new Map<string, PostgresClient>();
let claimsInFlight = 0;

function json(body: JsonObject, status: number): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function edgeRuntime(): EdgeRuntimeLike | undefined {
	return (globalThis as { EdgeRuntime?: EdgeRuntimeLike }).EdgeRuntime;
}

async function readTicketRequest(
	request: Request,
): Promise<TicketRequest | null> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return null;
	}
	if (body === null || typeof body !== "object") {
		return null;
	}
	const { ticket, wait } = body as Record<string, unknown>;
	return isTicket(ticket) ? { ticket, wait: wait === true } : null;
}

interface DatabaseSettings {
	url: string;
	ssl: PostgresSsl | false;
	caCerts: string[];
}

function connect(
	settings: DatabaseSettings,
	applicationName: string,
	maxConnections: number,
	idleTimeoutSeconds?: number,
): PostgresClient {
	return createPostgresClient(settings.url, {
		maxConnections,
		applicationName,
		connectTimeoutSeconds: 10,
		socket: denoPostgresSocket(settings.caCerts),
		fetchTypes: false,
		...(settings.ssl === false ? {} : { ssl: settings.ssl }),
		...(idleTimeoutSeconds === undefined ? {} : { idleTimeoutSeconds }),
	});
}

function claimClient(settings: DatabaseSettings): PostgresClient {
	const known = claimClients.get(settings.url);
	if (known) {
		return known;
	}
	const created = connect(
		settings,
		"fnb-sync-incremental-claim",
		1,
		CLAIM_IDLE_SECONDS,
	);
	claimClients.set(settings.url, created);
	return created;
}

export interface RunContext {
	environment: FunctionEnvironment;
	entries: AccountEntry[];
	redact: Redactor;
	log: (line: string) => void;
	startedAt: number;
	budget: RunBudget;
}

/** Where a claimed ticket's run reads and writes: the database in production, in-memory doubles in tests. */
export interface TicketStores {
	repository: SyncRepository;
	database: RunnerDatabase;
	notifier: Notifier;
}

/**
 * Runs one claimed ticket: a master-data ticket (ADR-058 phase 3, request_catalogue_refresh) refreshes the
 * catalogue of the store's POS account once; every other ticket is the store's incremental run, as before.
 * Never throws: an unexpected error becomes a failed report.
 */
export async function runTicket(
	context: RunContext,
	stores: TicketStores,
	ticket: IncrementalTicket,
): Promise<JsonObject> {
	try {
		if (ticket.kind === "master_data") {
			const outcome = await runMasterDataForStore({
				...stores,
				entries: context.entries,
				environment: context.environment,
				storeId: ticket.storeId,
				redact: context.redact,
				triggeredBy: ticket.source,
				log: context.log,
			});
			context.log(masterDataOutcomeLine(outcome));
			return masterDataOutcomeReport(outcome);
		}
		const outcome = await runIncrementalStore({
			...stores,
			entries: context.entries,
			environment: context.environment,
			storeId: ticket.storeId,
			redact: context.redact,
			triggeredBy: ticket.source,
			incremental: {
				startedAt: context.startedAt,
				clock: () => performance.now(),
				budget: context.budget,
			},
			log: context.log,
		});
		context.log(outcomeLine(outcome));
		return outcomeReport(outcome);
	} catch (error) {
		const message = safeErrorMessage(error, context.redact);
		context.log(`run aborted: ${message}`);
		return { outcome: "failed", stage: "runner", error: message };
	}
}

async function runClaimed(
	context: RunContext,
	settings: DatabaseSettings,
	ticket: IncrementalTicket,
): Promise<JsonObject> {
	const sql = connect(settings, "fnb-sync-incremental", 2);
	try {
		return await runTicket(
			context,
			{
				repository: new PostgresSyncRepository(sql),
				database: new PostgresRunnerDatabase(sql),
				notifier: runNotifier(() => sql, context.redact),
			},
			ticket,
		);
	} finally {
		await sql.end({ timeout: 5 });
	}
}

export async function handleRequest(
	request: Request,
	environment: FunctionEnvironment,
	startedAt: number = performance.now(),
): Promise<Response> {
	if (request.method !== "POST") {
		return json({ error: "send a POST request with a dispatch ticket" }, 405);
	}
	const parsed = await readTicketRequest(request);
	if (!parsed) {
		return json({ error: "the body must be JSON with a ticket id" }, 400);
	}
	const redact = functionRedactor(environment);
	const log = (line: string) =>
		console.log(redact(`sync-incremental: ${line}`));
	const databaseUrl = environment.FNB_DB_URL || environment.SUPABASE_DB_URL;
	if (!databaseUrl) {
		log("no database URL in the function environment");
		return json({ error: "the function is not configured" }, 500);
	}
	const ssl = enforcedSsl(databaseUrl);
	if (ssl === null) {
		log(
			"the database URL lets the connection to a remote host fall back to plaintext; drop its sslmode or set sslmode=require or verify-full",
		);
		return json({ error: "the function is not configured" }, 500);
	}
	let entries: AccountEntry[];
	let budget: RunBudget;
	try {
		entries = parseAccountEntries(environment.POS_ACCOUNTS_JSON);
	} catch (error) {
		log(`POS_ACCOUNTS_JSON: ${safeErrorMessage(error, redact)}`);
		return json({ error: "the function is not configured" }, 500);
	}
	let mode: IposApiMode;
	try {
		mode = iposApiMode(environment);
	} catch (error) {
		log(safeErrorMessage(error, redact));
		return json({ error: "the function is not configured" }, 500);
	}
	if (usesIpos(entries)) {
		if (mode === "snapshot") {
			log(
				`${IPOS_REAL_API_VARIABLE}=off: the Edge Function keeps no iPOS snapshot and never calls iPOS in that mode; unset it here, and run fnb sync incremental from the CLI to replay the snapshot`,
			);
			return json({ error: "the function is not configured" }, 500);
		}
		log(iposModeLine(mode, null));
	}
	try {
		budget = edgeFunctionBudget(environment);
	} catch (error) {
		log(safeErrorMessage(error, redact));
		return json({ error: "the function is not configured" }, 500);
	}
	if (claimsInFlight >= CLAIM_QUEUE_LIMIT) {
		return json({ error: "too many tickets are being claimed, retry" }, 429);
	}
	const settings: DatabaseSettings = {
		url: databaseUrl,
		ssl,
		caCerts: environment.FNB_DB_CA_CERT ? [environment.FNB_DB_CA_CERT] : [],
	};
	let ticket: IncrementalTicket | null;
	claimsInFlight += 1;
	try {
		ticket = await new PostgresRunnerDatabase(
			claimClient(settings),
		).claimIncrementalTicket(parsed.ticket);
	} catch (error) {
		log(`could not claim the ticket: ${safeErrorMessage(error, redact)}`);
		return json({ error: "the database is unavailable" }, 503);
	} finally {
		claimsInFlight -= 1;
	}
	if (!ticket) {
		return json({ error: "unknown, used or expired ticket" }, 401);
	}
	const run = runClaimed(
		{ environment, entries, redact, log, startedAt, budget },
		settings,
		ticket,
	);
	if (parsed.wait) {
		const report = await run;
		return json(report, report.outcome === "failed" ? 500 : 200);
	}
	const runtime = edgeRuntime();
	if (runtime) {
		runtime.waitUntil(run);
	} else {
		await run;
	}
	return json({ accepted: true }, 202);
}

export async function closeClaimClients(): Promise<void> {
	const clients = [...claimClients.values()];
	claimClients.clear();
	await Promise.all(clients.map((sql) => sql.end({ timeout: 5 })));
}
