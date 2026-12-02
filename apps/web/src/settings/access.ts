import type { Membership } from "./source";

export type SettingsArea =
	| "roles"
	| "thresholds"
	| "tenantProfile"
	| "storeProfile"
	| "storeCustomerInfo"
	| "openingHours"
	| "holidays"
	| "alertRules"
	| "alertMutes"
	| "manualData"
	| "legal"
	| "staff"
	| "staffRevenue"
	| "staffContact"
	| "checklists"
	| "loyalty"
	| "rewards"
	| "rewardApproval"
	| "loyaltyConfirmation"
	| "brandName"
	| "storeName";

export type ReadOnlyReason =
	| "notMember"
	| "role"
	| "scope"
	| "ownerOnly"
	| "unknown"
	| "unavailable";

export interface SettingsAccess {
	readonly canWrite: boolean;
	readonly reason: ReadOnlyReason | null;
}

function denied(reason: ReadOnlyReason): SettingsAccess {
	return { canWrite: false, reason };
}

const ALLOWED: SettingsAccess = { canWrite: true, reason: null };

function managesData(membership: Membership): boolean {
	return membership.role === "owner" || membership.role === "manager";
}

function rolesAccess(membership: Membership): SettingsAccess {
	if (!managesData(membership)) return denied("role");
	return membership.storeIds === null ? ALLOWED : denied("scope");
}

function unlimitedOwnerAccess(membership: Membership): SettingsAccess {
	return membership.role === "owner" && membership.storeIds === null
		? ALLOWED
		: denied("ownerOnly");
}

function ownDestinationsAccess(membership: Membership): SettingsAccess {
	return managesData(membership) ? ALLOWED : denied("role");
}

function storeProfileAccess(
	membership: Membership,
	storeId: string | null,
): SettingsAccess {
	if (!managesData(membership)) return denied("role");
	if (membership.storeIds === null) return ALLOWED;
	return storeId !== null && membership.storeIds.includes(storeId)
		? ALLOWED
		: denied("scope");
}

function manualDataAccess(
	membership: Membership,
	storeId: string | null,
): SettingsAccess {
	return storeId === null
		? rolesAccess(membership)
		: storeProfileAccess(membership, storeId);
}

function openingHoursAccess(
	membership: Membership,
	storeId: string | null,
): SettingsAccess {
	const store = storeProfileAccess(membership, storeId);
	if (!store.canWrite) return store;
	return membership.role === "owner" ? ALLOWED : denied("ownerOnly");
}

/** set_loyalty_store_settings: an owner of the whole tenant or of that store. */
function storeOwnerAccess(
	membership: Membership,
	storeId: string | null,
): SettingsAccess {
	if (membership.role !== "owner") return denied("ownerOnly");
	if (membership.storeIds === null) return ALLOWED;
	return storeId !== null && membership.storeIds.includes(storeId)
		? ALLOWED
		: denied("scope");
}

const AREA_ACCESS: Readonly<
	Record<
		SettingsArea,
		(membership: Membership, storeId: string | null) => SettingsAccess
	>
> = {
	roles: rolesAccess,
	thresholds: unlimitedOwnerAccess,
	tenantProfile: unlimitedOwnerAccess,
	storeProfile: storeProfileAccess,
	// C08 (ADR-076): manager_store_info and manager_set_store_info: owners and managers of the store, for reading too
	storeCustomerInfo: storeProfileAccess,
	openingHours: openingHoursAccess,
	holidays: rolesAccess,
	alertRules: unlimitedOwnerAccess,
	alertMutes: ownDestinationsAccess,
	manualData: manualDataAccess,
	legal: unlimitedOwnerAccess,
	staff: manualDataAccess,
	staffRevenue: unlimitedOwnerAccess,
	staffContact: unlimitedOwnerAccess,
	checklists: manualDataAccess,
	loyalty: rolesAccess,
	rewards: rolesAccess,
	rewardApproval: unlimitedOwnerAccess,
	loyaltyConfirmation: storeOwnerAccess,
	// brands_update_for_owners: an owner with every store of the tenant
	brandName: unlimitedOwnerAccess,
	// owner_set_store_name (ADR-081): an owner whose scope holds the store
	storeName: storeOwnerAccess,
};

export function settingsAccess(
	area: SettingsArea,
	membership: Membership | null | undefined,
	storeId: string | null = null,
): SettingsAccess {
	if (membership === undefined) return denied("unknown");
	if (membership === null) return denied("notMember");
	return AREA_ACCESS[area](membership, storeId);
}

export function staffPageAccess(
	membership: Membership | null | undefined,
): SettingsAccess {
	if (membership === undefined) return denied("unknown");
	if (membership === null) return denied("notMember");
	return managesData(membership) ? ALLOWED : denied("role");
}

/**
 * A roster row: the caller's scope must hold every store of the row, and a manager row is an owner's alone
 * (app.roster_manager_guard, #351).
 */
export function staffRowAccess(
	membership: Membership | null | undefined,
	storeIds: readonly string[] | null,
	role: "staff" | "manager" = "staff",
): SettingsAccess {
	const scope = staffScopeAccess(membership, storeIds);
	if (!scope.canWrite || role !== "manager") return scope;
	return canGrantManager(membership) ? ALLOWED : denied("ownerOnly");
}

/** Only an owner adds, promotes, demotes, locks or unlocks a manager (app.roster_manager_guard, #351). */
export function canGrantManager(
	membership: Membership | null | undefined,
): boolean {
	return membership?.role === "owner";
}

function staffScopeAccess(
	membership: Membership | null | undefined,
	storeIds: readonly string[] | null,
): SettingsAccess {
	if (storeIds === null) return settingsAccess("staff", membership, null);
	const page = staffPageAccess(membership);
	if (!page.canWrite) return page;
	if (storeIds.length === 0) return denied("scope");
	for (const storeId of storeIds) {
		const store = settingsAccess("staff", membership, storeId);
		if (!store.canWrite) return store;
	}
	return ALLOWED;
}

/** Cài đặt → Thương hiệu: brands_select_for_managers lets owners and managers read the brands, so they see the page. */
export function brandsPageAccess(
	membership: Membership | null | undefined,
): SettingsAccess {
	return staffPageAccess(membership);
}

/**
 * The one-time menu import of a brand (import_menu_from_pos, app.brand_in_scope with the owner's role): an owner whose
 * scope holds every store of the brand, so an owner limited to the brand's own stores may import it too.
 */
export function brandImportAccess(
	membership: Membership | null | undefined,
	brandStoreIds: readonly string[],
): SettingsAccess {
	if (membership === undefined) return denied("unknown");
	if (membership === null) return denied("notMember");
	if (membership.role !== "owner") return denied("ownerOnly");
	const scope = membership.storeIds;
	if (scope === null) return ALLOWED;
	return brandStoreIds.length > 0 &&
		brandStoreIds.every((storeId) => scope.includes(storeId))
		? ALLOWED
		: denied("scope");
}

export function seesLoyaltyStaffPhones(
	membership: Membership | null | undefined,
): boolean {
	return membership != null && managesData(membership);
}
