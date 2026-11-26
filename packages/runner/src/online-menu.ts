import type { BusinessDateWindow } from "@fnb/connector-core";
import { type Redactor, safeErrorMessage } from "@fnb/sync";

export type OnlineMenuCounts = Readonly<Record<string, number>>;

/**
 * The drift guard of the online menu (ADR-058 phase 3): after a sync, app.online_menu_drift compares the synced
 * sale lines' menu prices with the online prices, hides an item whose price changed at a store and alerts the
 * owner. It answers counts only; null when the database has no such function yet.
 */
export interface OnlineMenuDatabase {
	onlineMenuDrift(
		tenantId: string,
		window: BusinessDateWindow,
		at: Date,
	): Promise<OnlineMenuCounts | null>;
}

export type OnlineMenuStepOutcome =
	| { readonly status: "checked"; readonly counts: OnlineMenuCounts }
	| { readonly status: "skipped"; readonly reason: string }
	| { readonly status: "failed"; readonly error: string };

/**
 * Runs the drift check after a sync and never throws: a failure becomes an outcome the caller logs, so the sync
 * it follows keeps its own result (NFR-AVL-04).
 */
export async function onlineMenuDriftSafely(
	database: Pick<OnlineMenuDatabase, "onlineMenuDrift"> | undefined,
	tenantId: string,
	window: BusinessDateWindow,
	at: Date,
	redact: Redactor,
): Promise<OnlineMenuStepOutcome> {
	if (!database) {
		return { status: "skipped", reason: "not_wired" };
	}
	try {
		const counts = await database.onlineMenuDrift(tenantId, window, at);
		return counts === null
			? { status: "skipped", reason: "not_installed" }
			: { status: "checked", counts };
	} catch (error) {
		return { status: "failed", error: safeErrorMessage(error, redact) };
	}
}

/** Whether an outcome is worth a log line: a failure, or a check that found something. */
export function onlineMenuWorthLogging(
	outcome: OnlineMenuStepOutcome,
): boolean {
	return (
		outcome.status === "failed" ||
		(outcome.status === "checked" &&
			Object.values(outcome.counts).some((value) => value !== 0))
	);
}

export function onlineMenuLine(outcome: OnlineMenuStepOutcome): string {
	if (outcome.status === "skipped") {
		return `online menu: skipped (${outcome.reason})`;
	}
	if (outcome.status === "failed") {
		return `online menu: failed (${outcome.error})`;
	}
	const parts = Object.entries(outcome.counts)
		.filter(([, value]) => value !== 0)
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
		.map(([key, value]) => `${key} ${value}`);
	return `online menu: checked${parts.length > 0 ? `, ${parts.join(", ")}` : ", no drift"}`;
}

/** Wraps any object that may carry onlineMenuDrift (the CLI's database, a test double) for onlineMenuDriftSafely. */
export function onlineMenuDatabaseOf(
	database: unknown,
): Pick<OnlineMenuDatabase, "onlineMenuDrift"> | undefined {
	const candidate = database as Partial<OnlineMenuDatabase> | null | undefined;
	return candidate && typeof candidate.onlineMenuDrift === "function"
		? {
				onlineMenuDrift: candidate.onlineMenuDrift.bind(candidate),
			}
		: undefined;
}
