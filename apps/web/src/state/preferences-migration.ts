/**
 * Preferences v1 → v2, a lazy chunk: main.tsx loads it only on a device that has v1 and no v2 yet. The v1 tenant and
 * stores become the scope of the system that was the single project (the legacy entry, else the first listed); the
 * shared fields (language, period, theme preset, CSV format) carry over. v1 stays in place, unread, so an older build
 * still finds it.
 *
 * The same chunk carries a v2 saved by the page of one system over to the listed entry of that project
 * (carrySingleSystemScope), which main.tsx asks for when savedByTheSingleSystem() says so.
 */
import { readStoredJson, writeStoredJson } from "../lib/storage";
import { DEFAULT_SYSTEM_ID, type SystemEntry } from "../lib/systems";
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

function storedRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

/**
 * The page of one system saves its tenant and stores under the scope `default` and names `default` the active
 * system. Once the build lists that project under an id of its own (the legacy entry), that scope is copied to the
 * entry's id and the entry becomes the active system, so the device opens the shop and the stores it showed before,
 * wherever the entry stands in the list. The device was last on the one-system page, so its scope wins over an
 * older one of the entry. `scopes.default` stays in place: the one-system page finds it again if the list is taken
 * away. Every other saved field is written back as it was read.
 */
export function carrySingleSystemScope(
	systems: readonly Pick<SystemEntry, "id" | "legacy">[],
): void {
	const legacy = systems.find((system) => system.legacy);
	if (
		legacy === undefined ||
		systems.some((system) => system.id === DEFAULT_SYSTEM_ID)
	)
		return;
	const stored = readStoredJson(PREFERENCES_KEY, storedRecord);
	if (stored === undefined || stored.activeSystemId !== DEFAULT_SYSTEM_ID)
		return;
	const scopes = storedRecord(stored.scopes) ?? {};
	const scope = scopes[DEFAULT_SYSTEM_ID];
	writeStoredJson(PREFERENCES_KEY, {
		...stored,
		activeSystemId: legacy.id,
		scopes: scope === undefined ? scopes : { ...scopes, [legacy.id]: scope },
	});
}
