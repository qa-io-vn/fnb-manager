import { useState } from "react";
import { useT } from "../../i18n";
import { BrandMenu } from "../../settings/ordering/online-menu";
import {
	BrandPicker,
	OrderingPageFrame,
	storesInScope,
} from "../../settings/ordering/ordering-common";
import { useOrderingBrands } from "../../settings/ordering/queries";
import {
	RefreshPanel,
	StoreOrdering,
} from "../../settings/ordering/store-ordering";
import type { Membership } from "../../settings/source";
import { useReadyTenantScope } from "../../state/tenant-scope";

function OnlineMenuBody({ member }: { readonly member: Membership }) {
	const t = useT();
	const { stores } = useReadyTenantScope();
	const brands = useOrderingBrands();
	const [chosen, setChosen] = useState<string | null>(null);
	if (brands.isError) {
		return (
			<p
				role="alert"
				className="text-sm text-negative"
				data-testid="online-menu-load-failed"
			>
				{t("settings.ordering.loadFailed")}
			</p>
		);
	}
	if (brands.data === undefined) {
		return <p role="status">{t("settings.ordering.loading")}</p>;
	}
	if (brands.data.length === 0) {
		return (
			<p className="text-sm text-ink-muted" data-testid="online-menu-no-brand">
				{t("settings.ordering.noBrand")}
			</p>
		);
	}
	const brand =
		brands.data.find((candidate) => candidate.id === chosen) ?? brands.data[0];
	if (brand === undefined) return null;
	const scoped = storesInScope(stores, member);
	return (
		<div className="space-y-4" data-testid="online-menu-body" key={brand.id}>
			<div className="max-w-sm print:hidden">
				<BrandPicker
					brands={brands.data}
					brandId={brand.id}
					onChange={setChosen}
				/>
			</div>
			<BrandMenu brand={brand} member={member} />
			<StoreOrdering brand={brand} stores={scoped} member={member} />
			<RefreshPanel brand={brand} stores={stores} member={member} />
		</div>
	);
}

export default function ThucDonTrucTuyenPage() {
	const { tenant } = useReadyTenantScope();
	return (
		<OrderingPageFrame
			key={tenant.id}
			testId="online-menu-page"
			introKey="settings.ordering.menuIntro"
		>
			{(member) => <OnlineMenuBody member={member} />}
		</OrderingPageFrame>
	);
}
