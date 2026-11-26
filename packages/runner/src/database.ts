import type { IposDataSource } from "./ipos-source.js";
import type { LoyaltyDatabase } from "./loyalty.js";
import type { OnlineMenuDatabase } from "./online-menu.js";

export type TicketSource = "schedule" | "manual";

/**
 * What a ticket asks for: an incremental run of its store, or (ADR-058 phase 3, request_catalogue_refresh) one
 * master-data run of its store's POS account.
 */
export type TicketKind = "incremental" | "master_data";

export function ticketKindOf(value: unknown): TicketKind {
	return value === "master_data" ? "master_data" : "incremental";
}

export interface IncrementalTicket {
	tenantId: string;
	storeId: string;
	dueAt: string;
	source: TicketSource;
	/** Absent on a ticket of a database before the master-data kind: an incremental run. */
	kind?: TicketKind;
}

export interface RunnerDatabase {
	claimIncrementalTicket(ticket: string): Promise<IncrementalTicket | null>;
	storeWatched(storeId: string): Promise<boolean>;
	syncGapMinutes(storeId: string, at: Date): Promise<number | null>;
	longestSyncGapMinutes(
		storeId: string,
		from: Date,
		to: Date,
	): Promise<number | null>;
	incrementalScheduleEnabled(): Promise<boolean>;
	iposSource(tenantId: string): Promise<IposDataSource | null>;
	claimIposSource(
		tenantId: string,
		source: IposDataSource,
	): Promise<IposDataSource | null>;
	reconcileLoyalty?: LoyaltyDatabase["reconcileLoyalty"];
	onlineMenuDrift?: OnlineMenuDatabase["onlineMenuDrift"];
}

export const TICKET_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isTicket(value: unknown): value is string {
	return typeof value === "string" && TICKET_PATTERN.test(value);
}
