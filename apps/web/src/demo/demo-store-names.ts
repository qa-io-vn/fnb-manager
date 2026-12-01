import type { DemoSettingsStore } from "@fnb/demo-analytics";

// The demo stores' display names (ADR-081), kept for the session only, beside the sample data's synthetic names (the
// POS names). One map per demo settings store, read by Cài đặt → Cửa hàng and by the demo row source, so a name saved
// in Cài đặt reaches the store picker, the reports, the exports and the plans as it does live.

const displayNames = new WeakMap<DemoSettingsStore, Map<string, string>>();

function namesOf(settings: DemoSettingsStore): Map<string, string> {
	const kept = displayNames.get(settings);
	if (kept !== undefined) return kept;
	const created = new Map<string, string>();
	displayNames.set(settings, created);
	return created;
}

/** The demo store's display name, null when none is set. */
export function demoDisplayName(
	settings: DemoSettingsStore,
	storeId: string,
): string | null {
	return namesOf(settings).get(storeId) ?? null;
}

/** Sets the demo store's display name, or clears it with null; answers the name it had. */
export function setDemoDisplayName(
	settings: DemoSettingsStore,
	storeId: string,
	name: string | null,
): string | null {
	const names = namesOf(settings);
	const before = names.get(storeId) ?? null;
	if (name === null) names.delete(storeId);
	else names.set(storeId, name);
	return before;
}
