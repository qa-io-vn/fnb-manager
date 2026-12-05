import { useI18n } from "@fnb/zalo-mini/i18n";
import { kitButton } from "@fnb/zalo-mini/ui-kit";
import { useState } from "react";
import { useOrderingCustomer } from "./host/host";
import { useOrdering } from "./ordering-data";
import { PhoneIcon } from "./parts";
import { storeByCode } from "./store-info";
import { PhoneSheet } from "./store-sheets";

// "Gọi cho quán" where a delivery needs the shop (C11): on C06 for a delivery and under C05's delivery refusals that
// ask the customer to contact the shop. It opens the phone sheet of the store concerned (the number to copy; the Mini
// App rules hold back opening a call): on C05 the store orders go to, on C06 the store the order belongs to. It shows
// nothing where that store set no phone, or where the order's store is not known for sure.

/** The phone of the store orders go to (the linked store, else the brand's first), or null where none was set. */
export function useShopPhone(): string | null {
	const { home } = useOrderingCustomer();
	const { store: storeCode } = useOrdering();
	const stores = home.status === "ready" ? home.data.stores : [];
	const store = storeByCode(stores, storeCode) ?? stores[0] ?? null;
	return store?.contactPhone ?? null;
}

/**
 * The store an order belongs to, by the name the order history gives it (customer_order names no store, by code or
 * otherwise): the one store of that name; while the order's store is not known, the brand's only store. Null where the
 * name is another store's than the brand lists, two stores share it, or a brand of several stores is not told which,
 * so a store the customer linked later never lends its number to another store's order.
 */
export function orderStore<T extends { readonly name: string }>(
	stores: readonly T[],
	storeName: string | null,
): T | null {
	if (storeName === null)
		return stores.length === 1 ? (stores[0] ?? null) : null;
	const named = stores.filter((store) => store.name === storeName);
	return named.length === 1 ? (named[0] ?? null) : null;
}

/** The phone of the store an order belongs to (orderStore, from the customer's orders as last read), or null. */
export function useOrderShopPhone(orderId: string | null): string | null {
	const { home } = useOrderingCustomer();
	const { orders } = useOrdering();
	if (orderId === null) return null;
	const stores = home.status === "ready" ? home.data.stores : [];
	const summary =
		orders.status === "ready"
			? (orders.data.orders.find((order) => order.id === orderId) ?? null)
			: null;
	return orderStore(stores, summary?.storeName ?? null)?.contactPhone ?? null;
}

export function CallShopButton({
	orderId = null,
	className = "",
	testId = "call-shop",
}: {
	/** C06: the order whose store is called; without it, the store orders go to (C05) */
	readonly orderId?: string | null;
	readonly className?: string;
	readonly testId?: string;
}) {
	const { t } = useI18n();
	const linked = useShopPhone();
	const ofOrder = useOrderShopPhone(orderId);
	const phone = orderId === null ? linked : ofOrder;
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
