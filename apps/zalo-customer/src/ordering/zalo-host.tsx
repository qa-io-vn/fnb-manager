import config from "virtual:mini-app-config";
import {
	type OrderingHost,
	OrderingHostProvider,
	type OrderingSlots,
} from "@fnb/ordering";
import { useDataEndpoint } from "@fnb/zalo-mini/react";
import { type ReactNode, useMemo } from "react";
import { useCustomerData } from "../data/customer-data";
import { useStoreLink } from "../data/store-link";
import { useItemFavourite } from "./favourites";
import { ONLINE_PAYMENT_ENABLED } from "./flag";
import { InvoiceEntryCard } from "./invoice-entry";
import { offerRefusalText } from "./offers";
import { type OrderingSourceFactory, zaloOrderingSource } from "./source";
import { StampsCard } from "./till-stamps";
import { wifiFor } from "./wifi-memory";

// @fnb/ordering's Host filled by the customer Mini App: its customer data, its store link, the ordering functions of
// its data endpoint, its build flags (flag.ts, read at render so the tests' vi.mock("./flag") still holds), its name
// for the legal texts, and the member-only extras (the offers, the favourites' star, the order's stamps and company
// invoice, the store's Wi-Fi kept on the phone).

const ZALO_SLOTS: OrderingSlots = {
	offers: { pickPath: "/uu-dai", refusalText: offerRefusalText },
	favourites: { useItemFavourite },
	orderCards: { Stamps: StampsCard, InvoiceEntry: InvoiceEntryCard },
	offlineWifi: wifiFor,
};

export function ZaloOrderingHost({
	children,
	sourceFor = zaloOrderingSource,
}: {
	readonly children: ReactNode;
	/** the ordering functions for the data endpoint (@fnb/ordering's OrderingSource) */
	readonly sourceFor?: OrderingSourceFactory;
}) {
	const customer = useCustomerData();
	const { currentStore, opening } = useStoreLink();
	const endpoint = useDataEndpoint();
	const source = useMemo(() => sourceFor(endpoint), [endpoint, sourceFor]);
	const host = useMemo<OrderingHost>(
		() => ({
			customer,
			storeLink: { currentStore, opening },
			source,
			config: { channel: "zalo", onlinePayments: ONLINE_PAYMENT_ENABLED },
			legal: { appName: config.app.title },
			slots: ZALO_SLOTS,
		}),
		[customer, currentStore, opening, source],
	);
	return <OrderingHostProvider host={host}>{children}</OrderingHostProvider>;
}
