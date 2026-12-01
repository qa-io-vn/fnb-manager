import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useId } from "react";
import { type MessageKey, useT } from "../../i18n";
import { todayIn } from "../../lib/business-dates";
import { brandsPageAccess } from "../../settings/access";
import { BrandNameForm } from "../../settings/brands/brand-name-form";
import "../../settings/brands/messages";
import {
	MenuImportSection,
	type StoreNameOf,
} from "../../settings/brands/menu-import-section";
import { useMenuImport } from "../../settings/brands/use-menu-import";
import {
	settingsQueryKey,
	useBrands,
	useMembership,
	useStoreProfiles,
} from "../../settings/queries";
import { ReadOnlyNotice } from "../../settings/read-only-notice";
import { SectionLoadState, useSectionLoad } from "../../settings/section-load";
import type {
	BrandEntry,
	BrandNameSaved,
	SettingsSource,
	SettingsWriteCode,
} from "../../settings/source";
import { profileOutcomeOf } from "../../settings/store/profile-outcome";
import {
	useBrandImportAccess,
	useSettingsAccess,
} from "../../settings/use-settings-access";
import { useSettingsMutation } from "../../settings/use-settings-mutation";
import { useFormatters } from "../../state/formatters";
import { useReadyTenantScope } from "../../state/tenant-scope";

// Cài đặt → Thương hiệu: each brand of the tenant with its display name (what the counter's top bar shows through
// counter_brand and, since ADR-081, every app, report and Zalo message; this app names the tenant by it) and, while its menu is empty and was never imported, the owner's one-time import of the menu from a
// store's POS catalogue (import_menu_from_pos). Owners and managers read the brands (brands_select_for_managers);
// only an owner with every store renames one, and only an owner whose scope holds every store of the brand imports
// its menu. Everyone else sees no control at all, and the database refuses them anyway.

export function brandNameErrorKey(
	errorCode: SettingsWriteCode | null,
	errorKey: MessageKey | null,
): MessageKey | null {
	return errorCode === "forbidden"
		? "settings.brands.name.forbidden"
		: errorKey;
}

export function withSavedBrandName(
	brands: readonly BrandEntry[] | undefined,
	saved: BrandNameSaved,
): BrandEntry[] | undefined {
	return brands?.map((brand) =>
		brand.brandId === saved.brandId
			? { ...brand, displayName: saved.displayName, audit: saved.audit }
			: brand,
	);
}

interface NameWrite {
	readonly brandId: string;
	readonly displayName: string;
}

function BrandNameSection({ brand }: { readonly brand: BrandEntry }) {
	const { tenant } = useReadyTenantScope();
	const formatters = useFormatters(tenant);
	const access = useSettingsAccess("brandName");
	const queryClient = useQueryClient();
	const write = useCallback(
		async (source: SettingsSource, tenantId: string, args: NameWrite) => {
			const saved = await source.updateBrandName(
				tenantId,
				args.brandId,
				args.displayName,
			);
			queryClient.setQueryData<BrandEntry[]>(
				settingsQueryKey(source.kind, tenantId, "brands"),
				(previous) => withSavedBrandName(previous, saved),
			);
			// the app names the tenant by its brands (the tenant picker, Cảnh báo)
			void queryClient.invalidateQueries({
				queryKey: [source.kind, "tenants"],
			});
		},
		[queryClient],
	);
	const mutation = useSettingsMutation(write);
	const errorKey = brandNameErrorKey(mutation.errorCode, mutation.errorKey);
	const outcome = profileOutcomeOf({ ...mutation, errorKey });
	return (
		<BrandNameForm
			brand={brand}
			access={access}
			formatters={formatters}
			timeZone={tenant.timeZone}
			saving={mutation.saving}
			outcome={outcome}
			onSave={(displayName) =>
				void mutation.save({ brandId: brand.brandId, displayName })
			}
			onEdit={() => {
				if (outcome.kind !== "idle" && !mutation.saving) mutation.reset();
			}}
		/>
	);
}

function BrandMenuSection({
	brand,
	storeNameOf,
}: {
	readonly brand: BrandEntry;
	readonly storeNameOf: StoreNameOf;
}) {
	const t = useT();
	const { tenant } = useReadyTenantScope();
	const formatters = useFormatters(tenant);
	const access = useBrandImportAccess(brand.storeIds);
	const flow = useMenuImport(brand.brandId);
	const offered = brand.menu.kind === "empty" || flow.state.step !== "idle";
	let body: ReactNode;
	if (offered) {
		body = access.canWrite ? (
			<MenuImportSection brand={brand} flow={flow} storeNameOf={storeNameOf} />
		) : (
			<p
				className="text-sm text-ink-muted"
				data-testid="brand-menu-owner-imports"
			>
				{t("settings.brands.menu.emptyOthers")}
			</p>
		);
	} else if (brand.menu.kind === "imported") {
		const { importedAt, storeId } = brand.menu;
		body = (
			<p className="text-sm text-ink-muted" data-testid="brand-menu-imported">
				{t("settings.brands.menu.imported", {
					store: storeNameOf(storeId),
					date: formatters.date(todayIn(tenant.timeZone, new Date(importedAt))),
				})}
			</p>
		);
	} else {
		body = (
			<p className="text-sm text-ink-muted" data-testid="brand-menu-has-items">
				{t("settings.brands.menu.hasItems")}
			</p>
		);
	}
	return (
		<div
			className="min-w-0 space-y-2 border-t border-line pt-3"
			data-testid="brand-menu"
			data-menu={brand.menu.kind}
		>
			<h4 className="text-sm font-semibold">
				{t("settings.brands.menu.title")}
			</h4>
			{body}
		</div>
	);
}

function BrandCard({
	brand,
	storeNameOf,
}: {
	readonly brand: BrandEntry;
	readonly storeNameOf: StoreNameOf;
}) {
	const t = useT();
	const titleId = useId();
	return (
		<section
			aria-labelledby={titleId}
			className="min-w-0 space-y-4 rounded-xl border border-line bg-surface-raised p-4"
			data-testid="brand-card"
			data-brand={brand.brandKey}
		>
			<div className="min-w-0 space-y-1">
				<h3
					id={titleId}
					className="break-words text-base font-semibold"
					data-testid="brand-name"
				>
					{brand.displayName}
				</h3>
				<p
					className="break-words text-sm text-ink-muted"
					data-testid="brand-stores"
				>
					{t("settings.brands.stores", {
						stores: brand.storeIds.map(storeNameOf).join(", "),
					})}
				</p>
			</div>
			<BrandNameSection brand={brand} />
			<BrandMenuSection brand={brand} storeNameOf={storeNameOf} />
		</section>
	);
}

function BrandList() {
	const t = useT();
	const brands = useBrands();
	const stores = useStoreProfiles();
	const load = useSectionLoad([brands]);
	if (brands.data === undefined) {
		return <SectionLoadState load={load} failedTestId="brands-load-failed" />;
	}
	if (brands.data.length === 0) {
		return (
			<p className="text-ink-muted" data-testid="brands-empty">
				{t("settings.brands.empty")}
			</p>
		);
	}
	const names = new Map(
		(stores.data ?? []).map((store) => [store.storeId, store.name]),
	);
	const storeNameOf: StoreNameOf = (storeId) =>
		names.get(storeId) ?? t("settings.brands.store.hidden");
	return (
		<div className="space-y-6" data-testid="brand-list">
			{brands.data.map((brand) => (
				<BrandCard
					key={brand.brandId}
					brand={brand}
					storeNameOf={storeNameOf}
				/>
			))}
		</div>
	);
}

function BrandsBody() {
	const t = useT();
	const membership = useMembership();
	const member = membership.status === "success" ? membership.data : undefined;
	const access =
		membership.status === "error"
			? { canWrite: false, reason: "unavailable" as const }
			: brandsPageAccess(member);
	return (
		<div className="space-y-6" data-testid="brands-page">
			<p className="text-sm text-ink-muted" data-testid="brands-page-note">
				{t("settings.brands.intro")}
			</p>
			<ReadOnlyNotice
				access={access}
				messages={{ role: "settings.brands.readOnly.role" }}
			/>
			{access.canWrite ? <BrandList /> : null}
		</div>
	);
}

export default function ThuongHieuPage() {
	const { tenant } = useReadyTenantScope();
	return <BrandsBody key={tenant.id} />;
}
