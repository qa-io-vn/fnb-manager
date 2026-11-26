// Test design (ISTQB): the drift step after a sync (ADR-058 phase 3, NFR-AVL-04). Decision table of the step:
// not wired, the database has no function (null), counts with and without drift, the function throws. State
// transition of the incremental run: the step runs after the sync with the sync's tenant and window, and a
// failing step leaves the run's outcome "ran" with the step recorded as failed, redacted. The report carries
// counts only.
import { createRedactor } from "@fnb/sync";
import { describe, expect, it } from "vitest";
import {
	type IncrementalStoreRunInput,
	MemoryNotifier,
	type OnlineMenuCounts,
	onlineMenuDatabaseOf,
	onlineMenuDriftSafely,
	onlineMenuLine,
	onlineMenuWorthLogging,
	outcomeReport,
	runIncrementalStore,
} from "../../src/index.js";
import { createRunnerBed, FIXED_NOW, type RunnerBed } from "../support/bed.js";

const WINDOW = { fromDate: "2026-11-03", toDate: "2026-11-05" };
const SECRET = "secret-token-value";

function redactor() {
	return createRedactor([SECRET]);
}

interface DriftCall {
	tenantId: string;
	fromDate: string;
	toDate: string;
	at: string;
}

function driftDatabase(answer: () => Promise<OnlineMenuCounts | null>) {
	const calls: DriftCall[] = [];
	return {
		calls,
		async onlineMenuDrift(
			tenantId: string,
			window: { fromDate: string; toDate: string },
			at: Date,
		) {
			calls.push({ tenantId, ...window, at: at.toISOString() });
			return answer();
		},
	};
}

describe("onlineMenuDriftSafely", () => {
	it("skips when nothing is wired", async () => {
		expect(
			await onlineMenuDriftSafely(
				undefined,
				"tenant",
				WINDOW,
				FIXED_NOW,
				redactor(),
			),
		).toEqual({ status: "skipped", reason: "not_wired" });
		expect(onlineMenuDatabaseOf({})).toBeUndefined();
		expect(onlineMenuDatabaseOf(null)).toBeUndefined();
	});

	it("skips when the database has no drift function yet", async () => {
		const outcome = await onlineMenuDriftSafely(
			driftDatabase(async () => null),
			"tenant",
			WINDOW,
			FIXED_NOW,
			redactor(),
		);

		expect(outcome).toEqual({ status: "skipped", reason: "not_installed" });
		expect(onlineMenuWorthLogging(outcome)).toBe(false);
	});

	it("passes the tenant, window and instant and returns the counts", async () => {
		const database = driftDatabase(async () => ({
			items_flagged: 2,
			new_pos_items: 0,
		}));

		const outcome = await onlineMenuDriftSafely(
			onlineMenuDatabaseOf(database),
			"tenant-1",
			WINDOW,
			FIXED_NOW,
			redactor(),
		);

		expect(database.calls).toEqual([
			{ tenantId: "tenant-1", ...WINDOW, at: FIXED_NOW.toISOString() },
		]);
		expect(outcome).toEqual({
			status: "checked",
			counts: { items_flagged: 2, new_pos_items: 0 },
		});
		expect(onlineMenuWorthLogging(outcome)).toBe(true);
		expect(onlineMenuLine(outcome)).toBe(
			"online menu: checked, items_flagged 2",
		);
	});

	it("does not log a check that found nothing", async () => {
		const outcome = await onlineMenuDriftSafely(
			driftDatabase(async () => ({ items_flagged: 0 })),
			"tenant",
			WINDOW,
			FIXED_NOW,
			redactor(),
		);

		expect(onlineMenuWorthLogging(outcome)).toBe(false);
		expect(onlineMenuLine(outcome)).toBe("online menu: checked, no drift");
	});

	it("turns a throwing database into a failed outcome with a redacted message", async () => {
		const outcome = await onlineMenuDriftSafely(
			driftDatabase(async () => {
				throw new Error(`connection refused for ${SECRET}`);
			}),
			"tenant",
			WINDOW,
			FIXED_NOW,
			redactor(),
		);

		expect(outcome.status).toBe("failed");
		expect(JSON.stringify(outcome)).not.toContain(SECRET);
		expect(onlineMenuWorthLogging(outcome)).toBe(true);
	});
});

describe("the drift step of an incremental run", () => {
	function inputFor(
		bed: RunnerBed,
		lines: string[],
		overrides: Partial<IncrementalStoreRunInput> = {},
	): IncrementalStoreRunInput {
		return {
			repository: bed.repository,
			database: bed.database,
			entries: bed.entries,
			environment: {},
			storeId: bed.store.id,
			notifier: new MemoryNotifier(),
			redact: redactor(),
			triggeredBy: "schedule",
			now: () => FIXED_NOW,
			log: (line) => lines.push(line),
			...overrides,
		};
	}

	it("runs after the sync with the sync's tenant and window", async () => {
		const bed = await createRunnerBed();
		const drift = driftDatabase(async () => ({ items_flagged: 1 }));
		Object.assign(bed.database, { onlineMenuDrift: drift.onlineMenuDrift });
		const lines: string[] = [];

		const outcome = await runIncrementalStore(inputFor(bed, lines));

		expect(outcome.kind).toBe("ran");
		if (outcome.kind !== "ran") {
			return;
		}
		expect(drift.calls).toEqual([
			{
				tenantId: bed.account.tenant_id,
				fromDate: outcome.summary.window.fromDate,
				toDate: outcome.summary.window.toDate,
				at: FIXED_NOW.toISOString(),
			},
		]);
		expect(outcome.onlineMenu).toEqual({
			status: "checked",
			counts: { items_flagged: 1 },
		});
		expect(lines).toContain(
			"account 2 store 1 online menu: checked, items_flagged 1",
		);
		expect(outcomeReport(outcome).online_menu).toEqual({
			status: "checked",
			items_flagged: 1,
		});
	});

	it("keeps the run's result when the drift step fails", async () => {
		const bed = await createRunnerBed();
		Object.assign(bed.database, {
			onlineMenuDrift: async () => {
				throw new Error(`drift broke on ${SECRET}`);
			},
		});
		const lines: string[] = [];

		const outcome = await runIncrementalStore(inputFor(bed, lines));

		expect(outcome.kind).toBe("ran");
		if (outcome.kind !== "ran") {
			return;
		}
		expect(outcome.summary.status).toBe("succeeded");
		expect(outcome.onlineMenu?.status).toBe("failed");
		expect(outcomeReport(outcome).online_menu).toEqual({ status: "failed" });
		expect(lines.join("\n")).toContain("online menu: failed");
		expect(lines.join("\n")).not.toContain(SECRET);
	});

	it("records the step as not wired, without a log line, on a database without it", async () => {
		const bed = await createRunnerBed();
		const lines: string[] = [];

		const outcome = await runIncrementalStore(inputFor(bed, lines));

		expect(outcome.kind === "ran" && outcome.onlineMenu).toEqual({
			status: "skipped",
			reason: "not_wired",
		});
		expect(lines.join("\n")).not.toContain("online menu");
	});
});
