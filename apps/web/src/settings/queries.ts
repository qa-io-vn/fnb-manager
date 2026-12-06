import type { QueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import type { IsoDate } from "../lib/business-dates";
import type { LoyaltySource } from "../loyalty/source";
import type { OperationsSource } from "../operations/source";
import { useReadyTenantScope } from "../state/tenant-scope";
import type { ManualSettingsSource } from "./manual/source";
import { useSettingsSourceState } from "./settings-source-context";
import type { CatchUpStatus, SettingsSource } from "./source";
import type { StaffSettingsSource } from "./staff/source";

export const SETTINGS_QUERY_ROOT = "settings";

export type SettingsRead =
	| "membership"
	| "itemTypes"
	| "reportSettings"
	| "catchUp"
	| "tenantProfile"
	| "defaultLanguage"
	| "storeProfiles"
	| "storeCustomerInfo"
	| "items"
	| "paymentMethods"
	| "feeRates"
	| "holidays"
	| "itemCosts"
	| "targets"
	| "legalDocuments"
	| "staffRoster"
	| "staffRevenue"
	| "staffApps"
	| "staffContact"
	| "counterPins"
	| "myCounterPin"
	| "checklistTemplates"
	| "loyaltyProgrammes"
	| "loyaltyStaffPhones"
	| "loyaltyStoreSettings"
	| "loyaltyBillAnomalies"
	| "rewards"
	| "rewardRails"
	| "rewardDiscountDays"
	| "brands"
	| "menuImportPreview"
	| "storeConnections";

export function settingsQueryKey(
	sourceKind: SettingsSource["kind"],
	tenantId: string,
	read: SettingsRead,
	...parts: readonly (string | number)[]
) {
	return [SETTINGS_QUERY_ROOT, sourceKind, tenantId, read, ...parts] as const;
}

export function isTenantSettingsKey(
	queryKey: readonly unknown[],
	tenantId: string,
): boolean {
	return queryKey[0] === SETTINGS_QUERY_ROOT && queryKey[2] === tenantId;
}

export async function invalidateSettings(
	queryClient: QueryClient,
	tenantId: string,
): Promise<void> {
	await queryClient.invalidateQueries({
		predicate: (query) => isTenantSettingsKey(query.queryKey, tenantId),
	});
}

type SettingsLoad<T> = (
	source: SettingsSource,
	tenantId: string,
	manual: ManualSettingsSource,
	staff: StaffSettingsSource,
	operations: OperationsSource | null,
	loyalty: LoyaltySource | null,
) => Promise<T>;

function useSettingsRead<T>(
	read: SettingsRead | readonly [SettingsRead, ...(string | number)[]],
	load: SettingsLoad<T>,
	pollEvery: (data: T | undefined, failed: boolean) => number | false = () =>
		false,
	enabled = true,
) {
	const state = useSettingsSourceState();
	const { tenant } = useReadyTenantScope();
	const ready = state.status === "ready" ? state : null;
	const [name, ...parts] = typeof read === "string" ? [read] : read;
	return useQuery({
		queryKey: settingsQueryKey(
			ready?.source.kind ?? "demo",
			tenant.id,
			name,
			...parts,
		),
		queryFn: () => {
			if (ready === null) throw new Error("settings source not ready");
			return load(
				ready.source,
				tenant.id,
				ready.manual,
				ready.staff,
				ready.operations ?? null,
				ready.loyalty ?? null,
			);
		},
		enabled: ready !== null && enabled,
		refetchInterval: (query) =>
			pollEvery(query.state.data, query.state.status === "error"),
	});
}

export function useMembership() {
	return useSettingsRead("membership", (source, tenantId) =>
		source.membership(tenantId),
	);
}

/**
 * A POS account is named by the stores it serves, with the names the app shows (ADR-081), not by the label the
 * account was set up with; an account without a visible store (the native till's) keeps its label.
 */
export function withAccountNames<
	T extends { readonly posAccountId: string; readonly posAccountName: string },
>(
	entries: readonly T[],
	stores: readonly { readonly name: string; readonly posAccountId: string }[],
): T[] {
	const names = new Map<string, string[]>();
	for (const store of stores) {
		names.set(store.posAccountId, [
			...(names.get(store.posAccountId) ?? []),
			store.name,
		]);
	}
	return entries.map((entry) => {
		const served = names.get(entry.posAccountId);
		return served === undefined || served.length === 0
			? entry
			: {
					...entry,
					posAccountName: [...served]
						.sort((left, right) => left.localeCompare(right, "vi"))
						.join(", "),
				};
	});
}

export function useItemTypes() {
	const { stores } = useReadyTenantScope();
	return useSettingsRead("itemTypes", async (source, tenantId) =>
		withAccountNames(await source.itemTypes(tenantId), stores),
	);
}

export function useReportSettings() {
	return useSettingsRead("reportSettings", (source, tenantId) =>
		source.reportSettings(tenantId),
	);
}

export function useTenantProfile() {
	return useSettingsRead("tenantProfile", (source, tenantId) =>
		source.tenantProfile(tenantId),
	);
}

export function useTenantDefaultLanguage() {
	return useSettingsRead("defaultLanguage", (source, tenantId) =>
		source.defaultLanguage(tenantId),
	);
}

export function useStoreProfiles() {
	return useSettingsRead("storeProfiles", (source, tenantId) =>
		source.storeProfiles(tenantId),
	);
}

/** C08: a store's information for customers; read only when the caller may (owners and managers of the store). */
export function useStoreCustomerInfo(storeId: string, enabled: boolean) {
	return useSettingsRead(
		["storeCustomerInfo", storeId],
		(source, tenantId) => source.storeCustomerInfo(tenantId, storeId),
		undefined,
		enabled,
	);
}

export function useBrands() {
	return useSettingsRead("brands", (source, tenantId) =>
		source.brands(tenantId),
	);
}

/** What a store's POS catalogue would bring into an empty menu; read only for an owner who may import. */
export function useMenuImportPreview(storeId: string, enabled: boolean) {
	return useSettingsRead(
		["menuImportPreview", storeId],
		(source, tenantId) => source.menuImportPreview(tenantId, storeId),
		undefined,
		enabled && storeId !== "",
	);
}

export function useItems() {
	return useSettingsRead("items", (source, tenantId) => source.items(tenantId));
}

export function usePaymentMethods() {
	const { stores } = useReadyTenantScope();
	return useSettingsRead("paymentMethods", async (source, tenantId) =>
		withAccountNames(await source.paymentMethods(tenantId), stores),
	);
}

export function useFeeRates() {
	return useSettingsRead("feeRates", (source, tenantId) =>
		source.feeRates(tenantId),
	);
}

export function useHolidays(year: number) {
	return useSettingsRead(["holidays", year], (source, tenantId) =>
		source.holidays(tenantId, year),
	);
}

export function useItemCosts() {
	return useSettingsRead("itemCosts", (_source, tenantId, manual) =>
		manual.itemCosts(tenantId),
	);
}

export function useTargets() {
	return useSettingsRead("targets", (_source, tenantId, manual) =>
		manual.targets(tenantId),
	);
}

export function useLegalDocuments() {
	return useSettingsRead("legalDocuments", (_source, tenantId, manual) =>
		manual.legalDocuments(tenantId),
	);
}

export function useStaffRoster() {
	return useSettingsRead("staffRoster", (_source, tenantId, _manual, staff) =>
		staff.roster(tenantId),
	);
}

export function useStaffRevenueVisibility() {
	return useSettingsRead("staffRevenue", (_source, tenantId, _manual, staff) =>
		staff.staffRevenueVisibility(tenantId),
	);
}

export function useStaffApps() {
	return useSettingsRead("staffApps", (_source, tenantId, _manual, staff) =>
		staff.staffApps(tenantId),
	);
}

/** ADR-087: the counter's sign-in emails (never a PIN). */
export function useCounterPins(enabled = true) {
	return useSettingsRead(
		"counterPins",
		(_source, tenantId, _manual, staff) => staff.counterPins(tenantId),
		() => false,
		enabled,
	);
}

export function useMyCounterPin(enabled = true) {
	return useSettingsRead(
		"myCounterPin",
		(_source, tenantId, _manual, staff) => staff.myCounterPin(tenantId),
		() => false,
		enabled,
	);
}

export function useStaffContact() {
	return useSettingsRead("staffContact", (_source, tenantId, _manual, staff) =>
		staff.staffContact(tenantId),
	);
}

export function useChecklistTemplates() {
	return useSettingsRead(
		"checklistTemplates",
		(_source, tenantId, _manual, _staff, operations) => {
			if (operations === null) {
				return Promise.reject(new Error("no operations data in this mode"));
			}
			return operations.checklistTemplates(tenantId);
		},
	);
}

function loyaltyOf(loyalty: LoyaltySource | null): LoyaltySource {
	if (loyalty === null) throw new Error("no loyalty data in this mode");
	return loyalty;
}

export function useLoyaltyProgrammes() {
	return useSettingsRead(
		"loyaltyProgrammes",
		(_source, tenantId, _manual, _staff, _operations, loyalty) =>
			loyaltyOf(loyalty).programmes(tenantId),
	);
}

export function useLoyaltyStaffPhones(enabled: boolean) {
	return useSettingsRead(
		"loyaltyStaffPhones",
		(_source, tenantId, _manual, _staff, _operations, loyalty) =>
			loyaltyOf(loyalty).staffPhones(tenantId),
		() => false,
		enabled,
	);
}

function storesPart(storeIds: readonly string[]): string {
	return [...new Set(storeIds)].sort().join(",");
}

export function useLoyaltyStoreSettings(
	storeIds: readonly string[],
	enabled = true,
) {
	return useSettingsRead(
		["loyaltyStoreSettings", storesPart(storeIds)],
		(_source, tenantId, _manual, _staff, _operations, loyalty) =>
			loyaltyOf(loyalty).storeSettings(tenantId, storeIds),
		() => false,
		enabled && storeIds.length > 0,
	);
}

export function useBillAnomalies(
	storeIds: readonly string[],
	from: IsoDate,
	to: IsoDate,
	enabled = true,
) {
	return useSettingsRead(
		["loyaltyBillAnomalies", storesPart(storeIds), from, to],
		(_source, _tenantId, _manual, _staff, _operations, loyalty) =>
			loyaltyOf(loyalty).billAnomalies(storeIds, from, to),
		() => false,
		enabled && storeIds.length > 0,
	);
}

export const CATCH_UP_POLL_MS = 60_000;

export function catchUpPollMs(
	status: CatchUpStatus | undefined,
	failed: boolean,
	now: Date,
): number | false {
	if (failed) return CATCH_UP_POLL_MS;
	const today = now.toISOString().slice(0, 10);
	return status !== undefined &&
		status.pendingFrom !== null &&
		status.pendingFrom <= today
		? CATCH_UP_POLL_MS
		: false;
}

export function useCatchUpStatus() {
	return useSettingsRead(
		"catchUp",
		(source, tenantId) => source.catchUpStatus(tenantId),
		(status, failed) => catchUpPollMs(status, failed, new Date()),
	);
}

/** Cài đặt → Cửa hàng & kết nối: read only for an owner (the server refuses anyone else). */
export function useStoreConnections(enabled: boolean) {
	return useSettingsRead(
		"storeConnections",
		(source, tenantId) => source.storeConnections(tenantId),
		undefined,
		enabled,
	);
}
