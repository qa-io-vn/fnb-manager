import type { CustomerSessionState, Translate } from "@fnb/zalo-mini";
import type { CustomerHome, CustomerSession } from "@fnb/zalo-mini/loyalty";
import type { Order, VoucherDetail } from "@fnb/zalo-mini/ordering";
import {
	type ComponentType,
	createContext,
	type ReactNode,
	useContext,
} from "react";
import type { Failure, Load } from "../failure";
import { refusalKey } from "../order-view";
import type { OrderingSource } from "../source";
import type { OfflineWifi } from "../store-info";

// The Host seam (phase 2C): what the ordering screens need from the app that runs them, beside the Platform (the
// device). The customer Mini App fills it from its customer data, its store link, its build flags and its member
// screens; the web ordering app (phase 2D) from its guest session and its brand's configuration, leaving the
// member-only slots out. It is given once, at the root of the ordering shell, with <OrderingHostProvider>.

/** The customer's session and the brand's home as the host reads them, and how a failed call is recovered. */
export interface OrderingCustomer {
	readonly sessionState: CustomerSessionState;
	/** null until signed in */
	readonly session: CustomerSession | null;
	/** the brand's stores, its legal texts and its programme (the web reads the stores and texts of its brand) */
	readonly home: Load<CustomerHome>;
	/** tells a failed call to the customer, and signs in again where the session ended */
	recover(error: unknown): Failure;
	reloadHome(): void;
	retrySession(): void;
}

/** The store the app was opened for, and the link that opened it (a table's QR carries its token). */
export interface OrderingStoreLink {
	/** the code of the store the customer chose or a link named; null without one */
	readonly currentStore: string | null;
	/** the data of the link that opened the app (at launch or later); null without one */
	readonly opening: { readonly data: unknown } | null;
}

/** The host's build flags, as a typed object instead of build-time variables. */
export interface OrderingConfig {
	/** whose session the ordering calls carry (DataAuth): the Mini App's Zalo customer, or a web guest */
	readonly channel: "zalo" | "web";
	/**
	 * the online ways to pay (Zalo's wallet, the dynamic VietQR) can be chosen where the store offers them; off, they
	 * show disabled, and takeaway (prepaid online) is not offered
	 */
	readonly onlinePayments: boolean;
	/**
	 * a dish sold in several sizes with nothing else to choose shows a line and a "+" for each size on its menu row,
	 * so every "+" adds at once (a shop whose guests found the dish's page a step too many); off or absent, "+" opens
	 * the dish's page to ask the size
	 */
	readonly sizesOnRow?: boolean;
}

/** The legal texts' popup: the host's name in its title (the texts themselves come with the home). */
export interface OrderingLegal {
	readonly appName: string;
}

/** The member-only extras: a host leaves out what its customers do not have (a web guest has no membership). */
export interface OrderingSlots {
	/**
	 * a brand's drawing of a dish by its (Vietnamese) name, as an address the page may load (its own origin); null or
	 * absent keeps the platform's plain mark
	 */
	readonly itemArt?: (name: string) => string | null;
	/** C13: the customer's offers; without it the basket shows no "Dùng ưu đãi" and carries no offer */
	readonly offers?: {
		/** the path of the offers screen ("Dùng ưu đãi") */
		readonly pickPath: string;
		/** the words of an offer the server refused, with the price they name */
		refusalText(
			refusal: string,
			detail: VoucherDetail,
			t: Translate,
		): { readonly text: string; readonly price: number | null };
	};
	/** C12: the item's star and the line that tells its outcome; a hook, called once per item screen */
	readonly favourites?: {
		useItemFavourite(
			itemId: string,
			name: string,
		): { readonly star: ReactNode; readonly note: ReactNode };
	};
	/** cards of the order screen that only a member has: the stamps the order earned, the company invoice */
	readonly orderCards?: {
		readonly Stamps?: ComponentType<{ readonly order: Order }>;
		readonly InvoiceEntry?: ComponentType<{ readonly order: Order }>;
	};
	/** C16: the store's Wi-Fi kept on the device, shown when the app is offline; null where none is kept */
	readonly offlineWifi?: (storeCode: string | null) => OfflineWifi | null;
}

export interface OrderingHost {
	readonly customer: OrderingCustomer;
	readonly storeLink: OrderingStoreLink;
	/** the ordering functions for this host's data */
	readonly source: OrderingSource;
	readonly config: OrderingConfig;
	readonly legal: OrderingLegal;
	readonly slots: OrderingSlots;
}

const HostContext = createContext<OrderingHost | null>(null);

export function OrderingHostProvider({
	host,
	children,
}: {
	readonly host: OrderingHost;
	readonly children: ReactNode;
}) {
	return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}

export function useOrderingHost(): OrderingHost {
	const host = useContext(HostContext);
	if (host === null)
		throw new Error("useOrderingHost needs an OrderingHostProvider");
	return host;
}

/** The customer's session and home (the Mini App's customer data, a web guest's session). */
export function useOrderingCustomer(): OrderingCustomer {
	return useOrderingHost().customer;
}

export function useOrderingConfig(): OrderingConfig {
	return useOrderingHost().config;
}

export function useOrderingSlots(): OrderingSlots {
	return useOrderingHost().slots;
}

type RefusalText = NonNullable<OrderingSlots["offers"]>["refusalText"];

/** Without the offers slot the basket carries no offer; a refusal still reads as the server's reason. */
const plainRefusalText: RefusalText = (refusal, _detail, t) => ({
	text: t(refusalKey(refusal)),
	price: null,
});

/** The words of an offer the server refused: the host's (its offers' windows and minimums), else the plain reason. */
export function useOfferRefusalText(): RefusalText {
	return useOrderingSlots().offers?.refusalText ?? plainRefusalText;
}
