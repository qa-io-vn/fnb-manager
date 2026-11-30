import { kitButton, useI18n } from "@fnb/zalo-mini/react";
import { useState } from "react";
import { useCustomerData } from "../data/customer-data";
import { storeByCode } from "../home/model";
import { useOrdering } from "./ordering-data";
import { PhoneIcon } from "./parts";
import { PhoneSheet } from "./store-sheets";

// "Gọi cho quán" where a delivery needs the shop (C11): on C06 for a delivery and under C05's delivery refusals that
// ask the customer to contact the shop. It opens the phone sheet of the store orders go to (the number to copy; the
// Mini App rules hold back opening a call), and shows nothing where the store set no phone.

/** The phone of the store orders go to (the linked store, else the brand's first), or null where none was set. */
export function useShopPhone(): string | null {
	const { home } = useCustomerData();
	const { store: storeCode } = useOrdering();
	const stores = home.status === "ready" ? home.data.stores : [];
	const store = storeByCode(stores, storeCode) ?? stores[0] ?? null;
	return store?.contactPhone ?? null;
}

export function CallShopButton({
	className = "",
	testId = "call-shop",
}: {
	readonly className?: string;
	readonly testId?: string;
}) {
	const { t } = useI18n();
	const phone = useShopPhone();
	const [open, setOpen] = useState(false);
	if (phone === null) return null;
	return (
		<>
			<button
				type="button"
				className={`${kitButton.secondary} ${className}`}
				onClick={() => setOpen(true)}
				data-testid={testId}
			>
				<PhoneIcon />
				{t("me.phone")}
			</button>
			{open ? (
				<PhoneSheet phone={phone} onClose={() => setOpen(false)} />
			) : null}
		</>
	);
}
