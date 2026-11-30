import {
	brandImportAccess,
	type SettingsAccess,
	type SettingsArea,
	settingsAccess,
} from "./access";
import { useMembership } from "./queries";

export function useSettingsAccess(
	area: SettingsArea,
	storeId: string | null = null,
): SettingsAccess {
	const membership = useMembership();
	if (membership.status === "error") {
		return { canWrite: false, reason: "unavailable" };
	}
	return settingsAccess(
		area,
		membership.status === "success" ? membership.data : undefined,
		storeId,
	);
}

/** Whether the member may run the one-time menu import of a brand covering these stores. */
export function useBrandImportAccess(
	brandStoreIds: readonly string[],
): SettingsAccess {
	const membership = useMembership();
	if (membership.status === "error") {
		return { canWrite: false, reason: "unavailable" };
	}
	return brandImportAccess(
		membership.status === "success" ? membership.data : undefined,
		brandStoreIds,
	);
}
