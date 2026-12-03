import { z } from "zod";
import { addDays, type IsoDate } from "../../lib/business-dates";

export const SYNC_KINDS = [
	"incremental",
	"nightly",
	"backfill",
	"master_data",
	"reconciliation",
] as const;

export type SyncKind = (typeof SYNC_KINDS)[number];

export const VERIFIED_WINDOW_DAYS = 14;
export const RESYNC_MAX_DAYS_BACK = 62;

export interface StoreConnection {
	readonly storeId: string;
	readonly name: string;
	readonly code: string | null;
	readonly active: boolean;
	readonly connector: string;
	readonly accountPosition: number;
	readonly accountStatus: string;
	readonly incrementalSync: boolean;
	readonly openingHoursSet: boolean;
	readonly lastSuccess: Readonly<Partial<Record<SyncKind, string>>>;
	readonly verifiedDays: number;
	readonly resyncDates: readonly IsoDate[];
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const connectionRow = z.object({
	store_id: z.string().uuid(),
	name: z.string(),
	code: z.string().nullable(),
	active: z.boolean(),
	connector: z.string(),
	account_position: z.number().int().positive(),
	account_status: z.string(),
	incremental_sync: z.boolean(),
	opening_hours_set: z.boolean(),
	last_success: z.record(z.string(), z.string()),
	verified_days_14: z.number().int().min(0).max(VERIFIED_WINDOW_DAYS),
	resync_dates: z.array(isoDate),
});

function connectionOf(row: z.infer<typeof connectionRow>): StoreConnection {
	const lastSuccess: Partial<Record<SyncKind, string>> = {};
	for (const kind of SYNC_KINDS) {
		const at = row.last_success[kind];
		if (at !== undefined) lastSuccess[kind] = at;
	}
	return {
		storeId: row.store_id,
		name: row.name,
		code: row.code,
		active: row.active,
		connector: row.connector,
		accountPosition: row.account_position,
		accountStatus: row.account_status,
		incrementalSync: row.incremental_sync,
		openingHoursSet: row.opening_hours_set,
		lastSuccess,
		verifiedDays: row.verified_days_14,
		resyncDates: row.resync_dates as IsoDate[],
	};
}

export function parseConnections(data: unknown): StoreConnection[] {
	return z
		.array(connectionRow)
		.parse(data ?? [])
		.map(connectionOf);
}

export function parseConnection(data: unknown): StoreConnection {
	return connectionOf(connectionRow.parse(data));
}

export function withConnection(
	rows: readonly StoreConnection[] | undefined,
	saved: StoreConnection,
): StoreConnection[] | undefined {
	return rows?.map((row) => (row.storeId === saved.storeId ? saved : row));
}

export interface ResyncBounds {
	readonly min: IsoDate;
	readonly max: IsoDate;
}

export function resyncBounds(today: IsoDate): ResyncBounds {
	return {
		min: addDays(today, -RESYNC_MAX_DAYS_BACK),
		max: addDays(today, -1),
	};
}

export function resyncDateAllowed(date: string, today: IsoDate): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
	const { min, max } = resyncBounds(today);
	return date >= min && date <= max;
}

export type ConnectionHealth = "ok" | "paused" | "inactive" | "attention";

export function connectionHealth(
	connection: StoreConnection,
): ConnectionHealth {
	if (!connection.active) return "inactive";
	if (connection.accountStatus !== "active") return "attention";
	if (!connection.incrementalSync) return "paused";
	return "ok";
}
