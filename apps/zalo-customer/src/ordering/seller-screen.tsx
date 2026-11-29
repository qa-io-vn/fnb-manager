import { useI18n } from "@fnb/zalo-mini/react";
import { useCustomerData } from "../data/customer-data";
import { storeByCode } from "../home/model";
import { Failed, Loading } from "../ui";
import { sellerOf, shownPhone } from "./me";
import { useOrdering } from "./ordering-data";
import { FlowBack, Panel } from "./parts";

// Thông tin người bán `/thong-tin-nguoi-ban` (the Mini App agreement 5.5 with ordering; ADR-076): who sells, as the
// store's owners and managers wrote it (the seller's name, else the tenant's; the registration or tax number; the
// registered address, else the store's; the phone), what is sold and how support and complaints are handled. A static
// screen: a field the store did not fill says so. Everything is drawn as text.

function Field({
	label,
	value,
	field,
}: {
	readonly label: string;
	readonly value: string | null;
	readonly field: string;
}) {
	const { t } = useI18n();
	return (
		<div
			className="flex flex-col"
			data-testid="seller-field"
			data-field={field}
		>
			<dt className="text-[13px] text-ink-muted">{label}</dt>
			<dd
				className={`text-[15px] break-words ${value === null ? "text-ink-muted" : "font-bold text-ink"}`}
			>
				{value ?? t("seller.none")}
			</dd>
		</div>
	);
}

export function SellerScreen() {
	const { t } = useI18n();
	const { home, reloadHome } = useCustomerData();
	const { store: storeCode } = useOrdering();
	if (home.status === "loading") return <Loading />;
	if (home.status === "failed")
		return <Failed failure={home.failure} onRetry={reloadHome} />;
	const store =
		storeByCode(home.data.stores, storeCode) ?? home.data.stores[0] ?? null;
	const seller = store === null ? null : sellerOf(store, home.data.legal);
	return (
		<section className="flex flex-col gap-4 px-4 py-4" data-testid="seller">
			<FlowBack to="/tai-khoan" />
			<h1 className="font-display text-[22px] font-extrabold text-ink">
				{t("seller.title")}
			</h1>
			<Panel>
				<dl className="flex flex-col gap-3">
					<Field
						label={t("seller.name")}
						value={seller?.name ?? null}
						field="name"
					/>
					<Field
						label={t("seller.number")}
						value={seller?.registrationNo ?? null}
						field="number"
					/>
					<Field
						label={t("seller.address")}
						value={seller?.address ?? null}
						field="address"
					/>
					<Field
						label={t("seller.phone")}
						value={
							seller === null || seller.phone === null
								? null
								: shownPhone(seller.phone)
						}
						field="phone"
					/>
				</dl>
			</Panel>
			<Panel>
				<h2 className="text-[15px] font-bold text-ink">{t("seller.goods")}</h2>
				<p className="text-body text-ink">{t("seller.goodsBody")}</p>
				<h2 className="text-[15px] font-bold text-ink">
					{t("seller.support")}
				</h2>
				<p className="text-body text-ink">{t("seller.supportBody")}</p>
			</Panel>
		</section>
	);
}
