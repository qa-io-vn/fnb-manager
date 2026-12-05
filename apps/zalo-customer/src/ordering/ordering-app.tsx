import {
	MenuIcon,
	OrderingProvider,
	PlatformProvider,
	StarIcon,
	tableLinkFromEvent,
	useOrdering,
} from "@fnb/ordering";
import {
	type MiniAppRoute,
	type MiniAppTab,
	useDataEndpoint,
} from "@fnb/zalo-mini/react";
import { type ReactNode, useEffect, useMemo } from "react";
import { CustomerDataProvider, useCustomerData } from "../data/customer-data";
import { LanguageSync } from "../data/language-sync";
import { OfflineNotice } from "../data/offline";
import { StoreLinkProvider } from "../data/store-link";
import { storeByCode } from "../home/model";
import { AccountIcon, HomeIcon } from "../icons";
import { lazyScreen } from "../lazy";
import {
	CARD_PATH,
	CODE_PATH,
	ZALO_CARD_PATH,
	ZALO_CODE_PATH,
} from "../loyalty-paths";
import { ActiveOrderStrip } from "./active-order-strip";
import { OrderingHomeScreen } from "./home-screen";
import { checkoutPortFor } from "./source";
import { rememberStoreWifi } from "./wifi-memory";
import { ZaloOrderingHost } from "./zalo-host";
import { zaloPlatform } from "./zalo-platform";

// The shell of the ordering build (VITE_ORDERING=on; design spec 6.1): four tabs, Trang chủ · Thực đơn · Tích điểm ·
// Tôi, the ordering routes (flow routes hide the tabs), the loyalty routes that stay reachable, the table link opening
// the menu, and the active-order strip above the tabs. The build without the flag never loads this module. Tích điểm
// and "Mã thành viên" are the phone programme's card and code, at the paths the loyalty build uses (B6,
// loyalty-paths.ts); the Zalo account's stamp card and its code have paths of their own.

const MenuScreen = lazyScreen(
	() => import("@fnb/ordering/screens/menu-screen"),
	(m) => m.MenuScreen,
);
const ItemScreen = lazyScreen(
	() => import("@fnb/ordering/screens/item-screen"),
	(m) => m.ItemScreen,
);
const CartScreen = lazyScreen(
	() => import("@fnb/ordering/screens/cart-screen"),
	(m) => m.CartScreen,
);
const CheckoutScreen = lazyScreen(
	() => import("@fnb/ordering/screens/checkout-screen"),
	(m) => m.CheckoutScreen,
);
const PickupScreen = lazyScreen(
	() => import("@fnb/ordering/screens/pickup-screen"),
	(m) => m.PickupScreen,
);
const OrderScreen = lazyScreen(
	() => import("@fnb/ordering/screens/order-screen"),
	(m) => m.OrderScreen,
);
const OrdersScreen = lazyScreen(
	() => import("@fnb/ordering/screens/orders-screen"),
	(m) => m.OrdersScreen,
);
const PaymentScreen = lazyScreen(
	() => import("./payment-screen"),
	(m) => m.PaymentScreen,
);
const PayScreen = lazyScreen(
	() => import("./pay-screen"),
	(m) => m.PayScreen,
);
const StampCardScreen = lazyScreen(
	() => import("./stamp-card-screen"),
	(m) => m.StampCardScreen,
);
const AccountScreen = lazyScreen(
	() => import("./account-screen"),
	(m) => m.OrderingAccountScreen,
);
const DataPolicyScreen = lazyScreen(
	() => import("./data-policy-screen"),
	(m) => m.DataPolicyScreen,
);
const MyRequestsScreen = lazyScreen(
	() => import("./requests-screen"),
	(m) => m.MyRequestsScreen,
);
const StampCodeScreen = lazyScreen(
	() => import("./member-code-screen"),
	(m) => m.OrderingMemberCodeScreen,
);
const MemberCodeScreen = lazyScreen(
	() => import("../wallet/member-code-screen"),
	(m) => m.MemberCodeScreen,
);
const CardScreen = lazyScreen(
	() => import("./card-tab"),
	(m) => m.OrderingCardScreen,
);
const CompanyInvoiceScreen = lazyScreen(
	() => import("./company-invoice-screen"),
	(m) => m.CompanyInvoiceScreen,
);
const OffersScreen = lazyScreen(
	() => import("./offers-screen"),
	(m) => m.OffersScreen,
);
const InboxScreen = lazyScreen(
	() => import("./inbox-screen"),
	(m) => m.InboxScreen,
);
const CompanyHubScreen = lazyScreen(
	() => import("./saved-companies"),
	(m) => m.CompanyHubScreen,
);
const FavouritesScreen = lazyScreen(
	() => import("./favourites-screen"),
	(m) => m.FavouritesScreen,
);
const FeedbackScreen = lazyScreen(
	() => import("./feedback-screen"),
	(m) => m.FeedbackScreen,
);
const SellerScreen = lazyScreen(
	() => import("./seller-screen"),
	(m) => m.SellerScreen,
);
const SettingsScreen = lazyScreen(
	() => import("./settings-route"),
	(m) => m.OrderingSettingsScreen,
);

/** Tôi → Cài đặt: a deletion request sent there forgets the last delivery's details kept on the phone. */
function SettingsRoute() {
	const { forgetDeliveryDetails } = useOrdering();
	return <SettingsScreen onDeletionRequested={forgetDeliveryDetails} />;
}
const StoreScreen = lazyScreen(
	() => import("../home/store-screen"),
	(m) => m.StoreScreen,
);
const JoinFlow = lazyScreen(
	() => import("../join/join-flow"),
	(m) => m.JoinFlow,
);
const ClaimScreen = lazyScreen(
	() => import("../claim/claim-form"),
	(m) => m.ClaimScreen,
);
const CounterClaimScreen = lazyScreen(
	() => import("../counter/counter-claim"),
	(m) => m.CounterClaimScreen,
);
const RewardsScreen = lazyScreen(
	() => import("../wallet/vouchers"),
	(m) => m.RewardsScreen,
);
const VouchersScreen = lazyScreen(
	() => import("../wallet/vouchers"),
	(m) => m.VouchersScreen,
);
const VoucherScreen = lazyScreen(
	() => import("../wallet/vouchers"),
	(m) => m.VoucherScreen,
);

// a screen pushed over the tabs shows no tab active, so every tab (Trang chủ too) opens its screen from it
export const orderingRoutes: readonly MiniAppRoute[] = [
	{ path: "/", element: <OrderingHomeScreen /> },
	{ path: "/thuc-don", element: <MenuScreen /> },
	{ path: CARD_PATH, element: <CardScreen /> },
	{ path: "/tai-khoan", element: <AccountScreen /> },
	{ path: "/mon/:id", chrome: "flow", element: <ItemScreen /> },
	{ path: "/gio-hang", chrome: "flow", element: <CartScreen /> },
	{ path: "/dat-mon", chrome: "flow", element: <CheckoutScreen /> },
	// C17: the takeaway's pick-up time, for the order being confirmed or (with its id) an unpaid order to move
	{ path: "/gio-lay", chrome: "flow", element: <PickupScreen /> },
	{ path: "/gio-lay/:id", chrome: "flow", element: <PickupScreen /> },
	{ path: "/don/:id", activeTab: null, element: <OrderScreen /> },
	{ path: "/don-hang", activeTab: null, element: <OrdersScreen /> },
	// C12: the customer's notifications, with the tabs and none of them active
	{ path: "/thong-bao", activeTab: null, element: <InboxScreen /> },
	// C13: the customer's offers (the stamp card's gifts and the vouchers) and the code field
	{ path: "/uu-dai", activeTab: null, element: <OffersScreen /> },
	{ path: "/tra-tien/:id", chrome: "flow", element: <PayScreen /> },
	{ path: "/thanh-toan/:id", chrome: "flow", element: <PaymentScreen /> },
	{ path: "/du-lieu", chrome: "flow", element: <DataPolicyScreen /> },
	{
		path: "/hoa-don-cong-ty/:id",
		chrome: "flow",
		element: <CompanyInvoiceScreen />,
	},
	{ path: "/hoa-don-cong-ty", activeTab: null, element: <CompanyHubScreen /> },
	{ path: CODE_PATH, activeTab: null, element: <MemberCodeScreen /> },
	// the Zalo account's stamp card (C07) and its code (C20), reached while the brand has that card on
	{ path: ZALO_CARD_PATH, activeTab: null, element: <StampCardScreen /> },
	{ path: ZALO_CODE_PATH, activeTab: null, element: <StampCodeScreen /> },
	{ path: "/yeu-cau-cua-ban", activeTab: null, element: <MyRequestsScreen /> },
	// C08: the favourites, the feedback, the seller's information and the settings, each reached from Tôi
	{ path: "/mon-yeu-thich", activeTab: null, element: <FavouritesScreen /> },
	{ path: "/gop-y", chrome: "flow", element: <FeedbackScreen /> },
	{
		path: "/thong-tin-nguoi-ban",
		activeTab: null,
		element: <SellerScreen />,
	},
	{ path: "/cai-dat", activeTab: null, element: <SettingsRoute /> },
	// the loyalty routes the ordering build keeps as they are (the store page, joining, claims, rewards, vouchers)
	{ path: "/cua-hang/:code", activeTab: null, element: <StoreScreen /> },
	{ path: "/tham-gia", activeTab: null, element: <JoinFlow /> },
	{ path: "/nhan-diem", activeTab: null, element: <ClaimScreen /> },
	{ path: "/quet-ma-quay", activeTab: null, element: <CounterClaimScreen /> },
	{ path: "/doi-qua", activeTab: null, element: <RewardsScreen /> },
	{ path: "/vi-voucher", activeTab: null, element: <VouchersScreen /> },
	{ path: "/voucher/:id", activeTab: null, element: <VoucherScreen /> },
];

export const orderingTabs: readonly MiniAppTab[] = [
	{ path: "/", labelKey: "tab.home", icon: <HomeIcon /> },
	{ path: "/thuc-don", labelKey: "tab.menu", icon: <MenuIcon /> },
	{ path: CARD_PATH, labelKey: "tab.stamps", icon: <StarIcon /> },
	{ path: "/tai-khoan", labelKey: "tab.me", icon: <AccountIcon /> },
];

/** A table's QR opens the menu of its table; any other store link opens the store page as before. */
function pathForLink(_link: unknown, data: unknown): string | null {
	return tableLinkFromEvent(data) === null ? null : "/thuc-don";
}

/**
 * Keeps the Wi-Fi of the store the app orders from (as Tôi picks it) on the phone each time the home is read, so the
 * offline state (C16) can show it later; a store that publishes none makes the phone forget it.
 */
function RememberStoreWifi() {
	const { home } = useCustomerData();
	const { store } = useOrdering();
	useEffect(() => {
		if (home.status !== "ready") return;
		const stores = home.data.stores;
		rememberStoreWifi(storeByCode(stores, store) ?? stores[0] ?? null);
	}, [home, store]);
	return null;
}

/**
 * @fnb/ordering's Platform filled by the Mini App, at the root of the ordering shell: Zalo's SDK, with the Checkout port
 * of the data (Zalo's inside Zalo, the stand-in in a browser).
 */
function ZaloPlatformProvider({ children }: { readonly children: ReactNode }) {
	const endpoint = useDataEndpoint();
	const platform = useMemo(
		() => zaloPlatform(checkoutPortFor(endpoint)),
		[endpoint],
	);
	return <PlatformProvider platform={platform}>{children}</PlatformProvider>;
}

export function OrderingGate({ children }: { readonly children: ReactNode }) {
	return (
		<ZaloPlatformProvider>
			<CustomerDataProvider>
				<LanguageSync />
				<StoreLinkProvider pathFor={pathForLink}>
					<ZaloOrderingHost>
						<OrderingProvider>
							<RememberStoreWifi />
							<OfflineNotice />
							{children}
						</OrderingProvider>
					</ZaloOrderingHost>
				</StoreLinkProvider>
			</CustomerDataProvider>
		</ZaloPlatformProvider>
	);
}

export const orderingAboveTabs: ReactNode = <ActiveOrderStrip />;

export { orderingCatalogs } from "./i18n/catalog";
