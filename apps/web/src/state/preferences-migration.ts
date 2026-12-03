/**
 * Preferences v1 → v2, a lazy chunk: main.tsx loads it only on a device that has v1 and no v2 yet. The v1 tenant and
 * stores become the scope of the system that was the single project (the legacy entry, else the first listed); the
 * shared fields (language, period, theme preset, CSV format) carry over. v1 stays in place, unread, so an older build
 * still finds it.
 */
import { readStoredJson, writeStoredJson } from "../lib/storage";
import type { SystemEntry } from "../lib/systems";
import {
	DEMO_SCOPE,
	PREFERENCES_KEY,
	PREFERENCES_V1_KEY,
	parsePreferences,
} from "./preferences";

export function migratePreferences(
	systems: readonly Pick<SystemEntry, "id" | "legacy">[],
): void {
	const v1 = readStoredJson(PREFERENCES_V1_KEY, parsePreferences);
	if (v1 === undefined) return;
	const target =
		systems.find((system) => system.legacy)?.id ?? systems[0]?.id ?? null;
	const { tenantId, storeIds, ...shared } = v1;
	writeStoredJson(PREFERENCES_KEY, {
		...shared,
		activeSystemId: target,
		scopes: {
			[target ?? DEMO_SCOPE]: {
				tenantId: tenantId ?? null,
				storeIds: storeIds ?? null,
			},
		},
	});
}
