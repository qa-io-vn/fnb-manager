import config from "virtual:order-web-config";
import {
	noCheckoutPort,
	type OrderingCustomer,
	type OrderingHost,
	OrderingHostProvider,
	type Platform,
	type PlatformStorage,
	restOrderingSource,
	useOrdering,
} from "@fnb/ordering";
import { createRestClient } from "@fnb/zalo-mini";
import type { CustomerHome, CustomerStore } from "@fnb/zalo-mini/loyalty";
import type { MenuStore } from "@fnb/zalo-mini/ordering";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import { artFor } from "./dish-art";
import type { OrderWebEnvironment } from "./env";
import { useGuest } from "./session/guest-provider";

// @fnb/ordering's seams filled by the ordering site (phase 2D; packages/ordering/README.md): the browser as the
// Platform (its storage under the brand's prefix, no camera, a plain header, the counter as the only way to pay), and
// the guest's session as the Host (its brand's legal texts, the stores as their menus name them, the Data API of the
// brand's project, channel web). The member-only slots are left out: a web guest has no membership.

/** The browser as @fnb/ordering's Platform. */
export function webPlatform(storage: PlatformStorage): Platform {
	return {
		kind: "web",
		storage,
		async openExternal(url) {
			window.open(url, "_blank", "noopener,noreferrer");
		},
		async share({ text }) {
			if (typeof navigator.share !== "function") return false;
			try {
				await navigator.share({ text });
				return true;
			} catch {
				return false;
			}
		},
		vibrate(milliseconds = 30) {
			navigator.vibrate?.(milliseconds);
		},
		scanQr: null,
		navigationChrome: "plain",
		payment: { methods: ["counter"], checkout: noCheckoutPort() },
	};
}

/** A store as the ordering screens read it, from what its menu says (a web guest may not read customer_home). */
export function storeFromMenu(store: MenuStore): CustomerStore {
	return {
		code: store.code,
		name: store.name,
		address: store.address,
		openingHours: store.openingHours,
		receiptNumbersReset: "unknown",
		confirmation: "staff",
		counterClaims: false,
		contactPhone: store.phone ?? null,
		wifi: null,
		seller: null,
		booking: null,
	};
}

interface StoresValue {
	readonly stores: readonly CustomerStore[];
	learn(store: MenuStore): void;
}

const StoresContext = createContext<StoresValue | null>(null);

/** Keeps the stores the guest's menus named, for "Gọi quán" and the order's store. */
export function StoresProvider({ children }: { readonly children: ReactNode }) {
	const [stores, setStores] = useState<readonly CustomerStore[]>([]);
	const learn = useCallback((store: MenuStore) => {
		setStores((known) => {
			const next = storeFromMenu(store);
			const same = known.find((entry) => entry.code === next.code);
			if (
				same !== undefined &&
				same.name === next.name &&
				same.contactPhone === next.contactPhone &&
				same.address === next.address
			)
				return known;
			return [...known.filter((entry) => entry.code !== next.code), next];
		});
	}, []);
	const value = useMemo(() => ({ stores, learn }), [stores, learn]);
	return (
		<StoresContext.Provider value={value}>{children}</StoresContext.Provider>
	);
}

function useStores(): StoresValue {
	const value = useContext(StoresContext);
	if (value === null) throw new Error("useStores needs a StoresProvider");
	return value;
}

/** Inside the ordering data: tells the host the store each menu names. */
export function LearnStoreFromMenu() {
	const { menu } = useOrdering();
	const { learn } = useStores();
	useEffect(() => {
		if (menu.status === "ready") learn(menu.data.store);
	}, [menu, learn]);
	return null;
}

/** The brand kit's dish drawings on the menu and the dish's page (vite/brand-kit.ts); the platform's mark without a kit. */
const ITEM_ART =
	config.art.dishes.length === 0 && config.art.plate === null
		? {}
		: { itemArt: (name: string) => artFor(name, config.art) };

export function WebOrderingHost({
	environment,
	appName,
	children,
}: {
	readonly environment: OrderWebEnvironment;
	/** the shop's name for the legal popup's title */
	readonly appName: string;
	readonly children: ReactNode;
}) {
	const guest = useGuest();
	const { stores } = useStores();
	const source = useMemo(
		() =>
			restOrderingSource({
				rest: (accessToken) =>
					createRestClient({
						url: environment.supabaseUrl,
						publishableKey: environment.publishableKey,
						accessToken,
					}),
			}),
		[environment],
	);
	const ready = guest.state.status === "ready" ? guest.state.session : null;
	const session = useMemo(
		() =>
			ready === null
				? null
				: {
						accessToken: ready.accessToken,
						refreshToken: ready.refreshToken,
						expiresAt: ready.expiresAt,
						customer: {
							tenantId: ready.tenantId,
							customerId: null,
							displayName: null,
						},
					},
		[ready],
	);
	const home = useMemo<OrderingCustomer["home"]>(() => {
		if (guest.legal.status !== "ready") return guest.legal;
		const data: CustomerHome = {
			programme: null,
			oaId: null,
			legal: guest.legal.data,
			stores,
			menu: [],
		};
		return { status: "ready", data };
	}, [guest.legal, stores]);
	const sessionState = useMemo<OrderingCustomer["sessionState"]>(() => {
		switch (guest.state.status) {
			case "ready":
				return session === null
					? { status: "connecting" }
					: { status: "ready", session };
			case "failed":
				return { status: "failed", reason: "network" };
			case "refused":
			case "later":
				return { status: "failed", reason: "refused" };
			default:
				return { status: "connecting" };
		}
	}, [guest.state.status, session]);
	// a table guest's table, as the link a card opens (the ordering data asks customer_table for its name)
	const tableToken =
		guest.mode === "table" && guest.state.status === "ready"
			? (guest.table?.token ?? null)
			: null;
	const opening = useMemo(
		() =>
			tableToken === null || guest.store === null
				? null
				: {
						data: {
							params: { src: "table", store: guest.store, t: tableToken },
						},
					},
		[tableToken, guest.store],
	);
	const host = useMemo<OrderingHost>(
		() => ({
			customer: {
				sessionState,
				session,
				home,
				recover: guest.recover,
				reloadHome: guest.reloadLegal,
				retrySession: guest.retry,
			},
			storeLink: { currentStore: guest.store, opening },
			source,
			config: {
				channel: "web",
				onlinePayments: false,
				sizesOnRow: config.webOrdering.sizesOnRow,
			},
			legal: { appName },
			slots: ITEM_ART,
		}),
		[
			sessionState,
			session,
			home,
			guest.recover,
			guest.reloadLegal,
			guest.retry,
			guest.store,
			opening,
			source,
			appName,
		],
	);
	return <OrderingHostProvider host={host}>{children}</OrderingHostProvider>;
}
