import {
	createDemoReportSource,
	type DemoSettingsStore,
	sharedDemoDays,
} from "@fnb/demo-analytics";
import type { ReportSource } from "@fnb/reports";
import { sharedDemoSettings } from "./demo-settings";
import { demoDisplayName } from "./demo-store-names";

/**
 * The demo's report source names a store as the live one does (ADR-081): store_profiles' name, the data pack's store
 * table, is the display name saved in Cài đặt → Cửa hàng this session, else the sample's synthetic name.
 */
export function withDemoStoreNames(
	source: ReportSource,
	settings: DemoSettingsStore,
): ReportSource {
	return {
		...source,
		async callTheme(name, args) {
			const rows = await source.callTheme(name, args);
			if (name !== "store_profiles") return rows;
			return rows.map((row) => {
				const profile = row as { readonly store_id: string };
				const shown = demoDisplayName(settings, profile.store_id);
				return shown === null ? row : { ...row, name: shown };
			}) as typeof rows;
		},
	};
}

export function createWebDemoAnalyticsSource(): ReportSource {
	const settings = sharedDemoSettings();
	return withDemoStoreNames(
		createDemoReportSource({
			now: () => new Date(),
			days: sharedDemoDays(),
			settings,
			validateRows: import.meta.env.DEV,
		}),
		settings,
	);
}
