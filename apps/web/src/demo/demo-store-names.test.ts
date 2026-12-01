import {
	createDemoReportSource,
	DemoDayCache,
	DemoSettingsStore,
} from "@fnb/demo-analytics";
import type { ReportSource } from "@fnb/reports";
import { describe, expect, it } from "vitest";
import { createDemoSettingsSource } from "../settings/demo-settings-source";
import { STORE_NAME_REFUSED } from "../settings/display-name";
import { SettingsWriteError } from "../settings/source";
import { withDemoStoreNames } from "./demo-analytics-source";
import { createDemoRowSource, DEMO_TENANT_ID } from "./demo-row-source";
import { demoDisplayName, setDemoDisplayName } from "./demo-store-names";

// web:unit/demo-store-names (ADR-081 in the demo, the review of 2026-12-01, #7): a display name saved in Cài đặt →
// Cửa hàng reaches the store picker, Hôm nay, the reports, the exports, the plans and the data pack's store table, as
// it does live, and only for the session's demo store.
// Techniques: state transitions of a demo store's name (unset → saved → unchanged → cleared); equivalence partitions
// of what is saved (a valid name, one the rule refuses, an unknown store); isolation between two demo settings stores;
// the report source's store_profiles renamed and every other function untouched.

const AT = new Date("2026-11-08T05:30:00.000Z");
const STORE = "MOCK-S1";

function demo() {
	const settings = new DemoSettingsStore();
	const days = new DemoDayCache({ now: () => AT });
	return {
		settings,
		days,
		source: createDemoSettingsSource(settings),
		rows: createDemoRowSource(() => AT, days, settings),
	};
}

describe("a demo store's display name", () => {
	it("reaches the store list and the store names, with the sample's name as the POS name, and clears", async () => {
		const { source, rows } = demo();
		const before = await rows.stores(DEMO_TENANT_ID);
		const posName = before.find((store) => store.id === STORE)?.name;
		expect(posName).toBeDefined();
		expect(
			await source.updateStoreName(DEMO_TENANT_ID, STORE, "  Tên mới  "),
		).toMatchObject({
			state: "saved",
			name: "Tên mới",
			posName,
			displayName: "Tên mới",
		});
		const after = await rows.stores(DEMO_TENANT_ID);
		expect(after.find((store) => store.id === STORE)).toMatchObject({
			name: "Tên mới",
			posName,
			displayName: "Tên mới",
		});
		expect(
			(await rows.storeNames?.(DEMO_TENANT_ID))?.find(
				(store) => store.id === STORE,
			),
		).toEqual({ id: STORE, name: "Tên mới", posName });
		expect(
			(await source.updateStoreName(DEMO_TENANT_ID, STORE, "Tên mới")).state,
		).toBe("unchanged");
		expect(
			await source.updateStoreName(DEMO_TENANT_ID, STORE, null),
		).toMatchObject({ state: "saved", name: posName, displayName: null });
		expect(
			(await rows.stores(DEMO_TENANT_ID)).find((store) => store.id === STORE)
				?.name,
		).toBe(posName);
	});

	it.each([
		["a name with <", "Tên <b>", "invalid"],
		["a name with a line break", "Tên\nmới", "invalid"],
		["a name of 81 characters", "a".repeat(81), "invalid"],
	])("refuses %s as the server would", async (_case, name, code) => {
		const { source, settings } = demo();
		const error = await source
			.updateStoreName(DEMO_TENANT_ID, STORE, name)
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(SettingsWriteError);
		expect((error as SettingsWriteError).code).toBe(code);
		expect((error as SettingsWriteError).constraint).toBe(STORE_NAME_REFUSED);
		expect(demoDisplayName(settings, STORE)).toBeNull();
	});

	it("refuses a store the demo does not have", async () => {
		const { source } = demo();
		await expect(
			source.updateStoreName(DEMO_TENANT_ID, "MOCK-S99", "Tên"),
		).rejects.toMatchObject({ code: "forbidden" });
	});

	it("keeps one demo settings store's names apart from another's", () => {
		const first = new DemoSettingsStore();
		const second = new DemoSettingsStore();
		expect(setDemoDisplayName(first, STORE, "Một")).toBeNull();
		expect(setDemoDisplayName(first, STORE, "Hai")).toBe("Một");
		expect(demoDisplayName(first, STORE)).toBe("Hai");
		expect(demoDisplayName(second, STORE)).toBeNull();
	});
});

describe("the demo report source's store names", () => {
	function reportSource(settings: DemoSettingsStore): ReportSource {
		const days = new DemoDayCache({ now: () => AT });
		return withDemoStoreNames(
			createDemoReportSource({ now: () => AT, days, settings }),
			settings,
		);
	}

	it("names store_profiles' stores by their display names and leaves the others", async () => {
		const settings = new DemoSettingsStore();
		setDemoDisplayName(settings, STORE, "Tên mới");
		const source = reportSource(settings);
		const profiles = await source.callTheme("store_profiles", {
			store_ids: [STORE, "MOCK-S2"],
		});
		const names = new Map(profiles.map((row) => [row.store_id, row.name]));
		expect(names.get(STORE)).toBe("Tên mới");
		expect(names.get("MOCK-S2")).not.toBe("Tên mới");
		expect(names.get("MOCK-S2")).toBeTruthy();
		const plain = await createDemoReportSource({
			now: () => AT,
			days: new DemoDayCache({ now: () => AT }),
			settings,
		}).callTheme("store_profiles", { store_ids: [STORE] });
		expect(plain[0]?.name).not.toBe("Tên mới");
	});
});
