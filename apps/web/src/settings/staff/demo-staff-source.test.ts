import { DemoSettingsStore, demoStoreIds } from "@fnb/demo-analytics";
import { describe, expect, it } from "vitest";
import { writeCodeOf } from "../source";
import { createDemoStaffSource, demoStaffRows } from "./demo-staff-source";

const TENANT = "demo";

async function refusal(promise: Promise<unknown>) {
	return writeCodeOf(
		await promise.then(
			() => null,
			(error: unknown) => error,
		),
	);
}

describe("the demo staff source", () => {
	it("starts the session with neutral sample staff in every status, across the demo stores", async () => {
		const source = createDemoStaffSource(new DemoSettingsStore());
		const roster = await source.roster(TENANT);
		expect(
			roster.map((row) => [row.displayName, row.role, row.status]),
		).toEqual([
			["Nhân viên 1", "staff", "active"],
			["Nhân viên 2", "staff", "invited"],
			["Nhân viên 3", "staff", "inactive"],
			["Quản lý 1", "manager", "active"],
		]);
		const stores = new Set<string>(demoStoreIds());
		for (const row of roster) {
			for (const storeId of row.storeIds ?? []) {
				expect(stores.has(storeId)).toBe(true);
			}
			expect(row.audit).toBeNull();
		}
		expect(await source.staffRevenueVisibility(TENANT)).toBe("all");
		expect(await source.staffApps(TENANT)).toEqual([]);
	});

	it("dates the sample pairing and deactivation before the demo's day", () => {
		const rows = demoStaffRows("2026-11-03");
		expect(rows.find((row) => row.id === "demo-staff-1")?.pairedAt).toBe(
			"2026-10-13T02:30:00.000Z",
		);
		expect(rows.find((row) => row.id === "demo-staff-4")?.deactivatedAt).toBe(
			"2026-10-25T02:30:00.000Z",
		);
	});

	it("adds, updates, deactivates and reactivates for the session, stamping each row's audit", async () => {
		const store = new DemoSettingsStore();
		const source = createDemoStaffSource(store);
		const [first = "", second = ""] = demoStoreIds();
		const id = await source.addStaff(TENANT, {
			displayName: "Nhân viên 5",
			role: "staff",
			storeIds: [first],
		});
		let added = (await source.roster(TENANT)).find((row) => row.id === id);
		expect(added).toMatchObject({
			status: "invited",
			pairedAt: null,
			audit: { author: { kind: "you" } },
		});
		await source.updateStaff(TENANT, id, {
			displayName: "Nhân viên 5",
			role: "manager",
			storeIds: [first, second],
		});
		await source.deactivateStaff(TENANT, id);
		added = (await source.roster(TENANT)).find((row) => row.id === id);
		expect(added).toMatchObject({
			role: "manager",
			storeIds: [first, second],
			status: "inactive",
		});
		expect(added?.deactivatedAt).not.toBeNull();
		await source.deactivateStaff(TENANT, id);
		await source.reactivateStaff(TENANT, id);
		added = (await source.roster(TENANT)).find((row) => row.id === id);
		expect(added).toMatchObject({
			status: "invited",
			deactivatedAt: null,
			pairedAt: null,
		});
		const other = createDemoStaffSource(new DemoSettingsStore());
		expect((await other.roster(TENANT)).some((row) => row.id === id)).toBe(
			false,
		);
	});

	it("drops the phone of a deactivated person and asks them to pair again after a reactivation", async () => {
		const source = createDemoStaffSource(new DemoSettingsStore());
		await source.deactivateStaff(TENANT, "demo-staff-1");
		let row = (await source.roster(TENANT)).find(
			(candidate) => candidate.id === "demo-staff-1",
		);
		expect(row?.phoneHint).toBeNull();
		await source.reactivateStaff(TENANT, "demo-staff-1");
		row = (await source.roster(TENANT)).find(
			(candidate) => candidate.id === "demo-staff-1",
		);
		expect(row).toMatchObject({ status: "invited", pairedAt: null });
	});

	it("refuses what the database refuses with the same codes", async () => {
		const source = createDemoStaffSource(new DemoSettingsStore());
		const [first = ""] = demoStoreIds();
		expect(
			await refusal(
				source.addStaff(TENANT, {
					displayName: " ",
					role: "staff",
					storeIds: [first],
				}),
			),
		).toBe("invalid");
		expect(
			await refusal(
				source.addStaff(TENANT, {
					displayName: "Nhân viên 6",
					role: "staff",
					storeIds: [],
				}),
			),
		).toBe("invalid");
		expect(
			await refusal(
				source.addStaff(TENANT, {
					displayName: "Nhân viên 6",
					role: "staff",
					storeIds: ["another-store"],
				}),
			),
		).toBe("invalid");
		expect(await refusal(source.deactivateStaff(TENANT, "missing"))).toBe(
			"forbidden",
		);
		expect(
			await refusal(
				source.setStaffRevenueVisibility(
					TENANT,
					"everything" as unknown as "all",
				),
			),
		).toBe("invalid");
	});

	it("issues six-digit pairing codes valid ten minutes, keeps none of them, and refuses a deactivated or unknown person", async () => {
		const source = createDemoStaffSource(new DemoSettingsStore());
		const before = Date.now();
		const first = await source.issuePairingCode(TENANT, "demo-staff-2");
		expect(first.rosterId).toBe("demo-staff-2");
		expect(first.code).toMatch(/^[0-9]{6}$/);
		expect(Date.parse(first.expiresAt)).toBeGreaterThanOrEqual(
			before + 10 * 60 * 1000,
		);
		const codes = new Set<string>();
		for (let index = 0; index < 20; index++) {
			codes.add((await source.issuePairingCode(TENANT, "demo-staff-1")).code);
		}
		expect(codes.size).toBeGreaterThan(1);
		expect(JSON.stringify(await source.roster(TENANT))).not.toContain(
			first.code,
		);
		expect(await refusal(source.issuePairingCode(TENANT, "demo-staff-4"))).toBe(
			"invalid",
		);
		expect(await refusal(source.issuePairingCode(TENANT, "missing"))).toBe(
			"forbidden",
		);
	});

	it("keeps the staff revenue visibility for the session", async () => {
		const store = new DemoSettingsStore();
		const source = createDemoStaffSource(store);
		expect(await source.setStaffRevenueVisibility(TENANT, "store_totals")).toBe(
			"store_totals",
		);
		expect(
			await createDemoStaffSource(store).staffRevenueVisibility(TENANT),
		).toBe("store_totals");
	});
});

describe("the demo's staff contact note", () => {
	it("starts with a neutral sample note, saves a new one for the session and clears it with an empty text", async () => {
		const source = createDemoStaffSource(new DemoSettingsStore());
		expect(await source.staffContact("demo")).toMatch(/^Gặp quản lý ca/);
		expect(
			await source.setStaffContact(
				"demo",
				" Gặp chị quản lý ở quầy.\r\nGọi 0901 234 567. ",
			),
		).toBe("Gặp chị quản lý ở quầy.\nGọi 0901 234 567.");
		expect(await source.staffContact("demo")).toBe(
			"Gặp chị quản lý ở quầy.\nGọi 0901 234 567.",
		);
		expect(await source.setStaffContact("demo", " \n ")).toBeNull();
		expect(await source.setStaffContact("demo", null)).toBeNull();
		expect(await source.staffContact("demo")).toBeNull();
	});

	it("refuses a link or a text over 500 characters as the database does", async () => {
		const source = createDemoStaffSource(new DemoSettingsStore());
		await expect(
			source
				.setStaffContact("demo", "Xem https://example.com")
				.catch(writeCodeOf),
		).resolves.toBe("invalid");
		await expect(
			source.setStaffContact("demo", "x".repeat(501)).catch(writeCodeOf),
		).resolves.toBe("invalid");
		expect(await source.staffContact("demo")).toMatch(/^Gặp quản lý ca/);
	});
});

describe("the demo counter PINs (ADR-087)", () => {
	it("sets, lists, resets and removes a person's PIN, keeping only the email and when", async () => {
		const source = createDemoStaffSource(new DemoSettingsStore());
		const [first] = await source.roster(TENANT);
		if (first === undefined) throw new Error("no roster");
		expect(await source.counterPins(TENANT)).toEqual([]);
		const set = await source.setCounterPin(
			TENANT,
			first.id,
			" One@Example.com ",
			"4807",
		);
		expect(set).toMatchObject({
			rosterId: first.id,
			own: false,
			email: "one@example.com",
		});
		expect(JSON.stringify(await source.counterPins(TENANT))).not.toContain(
			"4807",
		);
		await source.setCounterPin(TENANT, first.id, "one@example.com", "2580");
		expect(await source.counterPins(TENANT)).toHaveLength(1);
		expect(await source.removeCounterPin(TENANT, first.id)).toBe(true);
		expect(await source.removeCounterPin(TENANT, first.id)).toBe(false);
	});

	it("refuses what the database refuses", async () => {
		const source = createDemoStaffSource(new DemoSettingsStore());
		const roster = await source.roster(TENANT);
		const [first, second] = roster;
		const inactive = roster.find((row) => row.status === "inactive");
		if (first === undefined || second === undefined || inactive === undefined) {
			throw new Error("no roster");
		}
		const reason = (promise: Promise<unknown>) =>
			promise.then(
				() => null,
				(error: { reason?: string }) => error.reason ?? null,
			);
		expect(
			await reason(
				source.setCounterPin(TENANT, first.id, "a@example.com", "480"),
			),
		).toBe("invalid_pin");
		expect(
			await reason(
				source.setCounterPin(TENANT, first.id, "a@example.com", "1234"),
			),
		).toBe("pin_too_simple");
		expect(
			await reason(source.setCounterPin(TENANT, first.id, "nope", "4807")),
		).toBe("invalid_email");
		expect(
			await reason(
				source.setCounterPin(TENANT, inactive.id, "c@example.com", "4807"),
			),
		).toBe("inactive");
		await source.setCounterPin(TENANT, first.id, "a@example.com", "4807");
		expect(
			await reason(
				source.setCounterPin(TENANT, second.id, "a@example.com", "4807"),
			),
		).toBe("email_taken");
		expect(
			await refusal(
				source.setCounterPin(TENANT, second.id, "a@example.com", "4807"),
			),
		).toBe("invalid");
	});

	it("keeps the owner's own PIN apart from the roster's", async () => {
		const source = createDemoStaffSource(new DemoSettingsStore());
		expect(await source.myCounterPin(TENANT)).toBeNull();
		await source.setMyCounterPin(TENANT, "owner@example.com", "52817");
		expect(await source.myCounterPin(TENANT)).toMatchObject({
			rosterId: null,
			own: true,
		});
		expect(await source.counterPins(TENANT)).toHaveLength(1);
	});
});
