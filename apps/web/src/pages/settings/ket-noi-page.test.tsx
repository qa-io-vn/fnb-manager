import { describe, expect, it } from "vitest";
import type { IsoDate } from "../../lib/business-dates";
import {
	connectionHealth,
	parseConnection,
	parseConnections,
	resyncBounds,
	resyncDateAllowed,
	type StoreConnection,
	withConnection,
} from "../../settings/connections/connections";
import { demoConnections } from "../../settings/connections/demo-connections";
import { connectionsAccessOf } from "./ket-noi-page";

const row = {
	store_id: "aaaaaaaa-0000-4000-8000-000000000001",
	name: "Store one",
	code: "S1",
	active: true,
	connector: "mock",
	account_position: 1,
	account_status: "active",
	incremental_sync: true,
	opening_hours_set: true,
	last_success: {
		incremental: "2026-12-02T03:00:00+00:00",
		nightly: "2026-12-01T20:00:00+00:00",
		unknown_kind: "2026-12-01T20:00:00+00:00",
	},
	verified_days_14: 13,
	resync_dates: ["2026-11-30"],
	business_today: "2026-12-02",
};

describe("connectionsAccessOf", () => {
	it("lets only an owner of a live tenant change connections", () => {
		expect(connectionsAccessOf("supabase", "owner")).toBe("owner");
		for (const role of ["manager", "staff", "viewer", "publisher"]) {
			expect(connectionsAccessOf("supabase", role)).toBe("refused");
		}
	});

	it("keeps the demo read-only whatever its role", () => {
		expect(connectionsAccessOf("demo", "owner")).toBe("demo");
	});

	it("waits for the membership before deciding", () => {
		expect(connectionsAccessOf("supabase", undefined)).toBe("unknown");
	});
});

describe("parseConnections", () => {
	it("reads the server's rows into the page model", () => {
		const [connection] = parseConnections([row]);
		expect(connection).toMatchObject({
			storeId: row.store_id,
			accountPosition: 1,
			incrementalSync: true,
			verifiedDays: 13,
			resyncDates: ["2026-11-30"],
			businessToday: "2026-12-02",
		});
		expect(connection?.lastSuccess).toEqual({
			incremental: row.last_success.incremental,
			nightly: row.last_success.nightly,
		});
	});

	it("never carries an account key or name, even if the server sent one (security)", () => {
		const [connection] = parseConnections([
			{ ...row, account_key: "secret-key", account_name: "Account label" },
		]);
		expect(JSON.stringify(connection)).not.toMatch(/secret-key|Account label/);
	});

	it.each([
		["a verified count above 14", { verified_days_14: 15 }],
		["a non-positive account position", { account_position: 0 }],
		["a malformed re-sync date", { resync_dates: ["30/11/2026"] }],
		["a store id that is not a UUID", { store_id: "1; drop table" }],
		["no business day", { business_today: undefined }],
		["a malformed business day", { business_today: "2026-12-02T00:00" }],
	])("refuses %s", (_label, change) => {
		expect(() => parseConnection({ ...row, ...change })).toThrow();
	});

	it("reads a null answer as no stores", () => {
		expect(parseConnections(null)).toEqual([]);
	});
});

describe("re-sync day bounds", () => {
	const today = { businessToday: "2026-12-02" as IsoDate };

	it("allows yesterday back to 62 days and nothing else (boundaries)", () => {
		expect(resyncBounds(today)).toEqual({
			min: "2026-10-01",
			max: "2026-12-01",
		});
		expect(resyncDateAllowed("2026-12-01", today)).toBe(true);
		expect(resyncDateAllowed("2026-10-01", today)).toBe(true);
		expect(resyncDateAllowed("2026-12-02", today)).toBe(false);
		expect(resyncDateAllowed("2026-09-30", today)).toBe(false);
	});

	it("follow the store's business day, not the calendar date (a day starting at 04:00, at 02:00 local)", () => {
		// 2026-12-10 02:00 in the store's zone: its business day 2026-12-09 is still open
		const store = parseConnection({ ...row, business_today: "2026-12-09" });
		expect(resyncBounds(store).max).toBe("2026-12-08");
		expect(resyncDateAllowed("2026-12-09", store)).toBe(false);
		expect(resyncDateAllowed("2026-12-08", store)).toBe(true);
	});

	it("refuses text that is not a date", () => {
		expect(resyncDateAllowed("", today)).toBe(false);
		expect(resyncDateAllowed("2026-12-01' or 1=1", today)).toBe(false);
	});
});

describe("connectionHealth and withConnection", () => {
	const connection = parseConnection(row);

	it("names the state a store is in", () => {
		expect(connectionHealth(connection)).toBe("ok");
		expect(connectionHealth({ ...connection, incrementalSync: false })).toBe(
			"paused",
		);
		expect(
			connectionHealth({ ...connection, accountStatus: "auth_failed" }),
		).toBe("attention");
		expect(connectionHealth({ ...connection, active: false })).toBe("inactive");
	});

	it("replaces only the saved store's row", () => {
		const other: StoreConnection = {
			...connection,
			storeId: "aaaaaaaa-0000-4000-8000-000000000002",
		};
		const saved = { ...connection, incrementalSync: false };
		expect(withConnection([connection, other], saved)).toEqual([saved, other]);
		expect(withConnection(undefined, saved)).toBeUndefined();
	});
});

describe("demoConnections", () => {
	it("shows each demo store with a mock connection", () => {
		const rows = demoConnections(
			[
				{
					storeId: "s1",
					posAccountId: "a",
					name: "Demo one",
					code: "D1",
					openingHours: null,
					seatCount: null,
					openedOn: null,
					eInvoiceStatus: "unknown",
					tranNoResetPeriod: "unknown",
					memberCaptureStatus: "unknown",
					address: null,
					timeZone: "Asia/Ho_Chi_Minh",
					businessDayStartMinutes: 0,
					audit: null,
				},
			],
			"2026-12-02" as IsoDate,
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			name: "Demo one",
			connector: "mock",
			openingHoursSet: false,
			businessToday: "2026-12-02",
		});
	});
});
