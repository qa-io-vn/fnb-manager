import config from "virtual:order-web-config";
import {
	Loading,
	OfflineNotice,
	OrderingProvider,
	PlatformProvider,
} from "@fnb/ordering";
import { I18nProvider, useI18n } from "@fnb/zalo-mini/i18n";
import { type Language, languageFrom } from "@fnb/zalo-mini/i18n/translate";
import { lazy, type ReactNode, Suspense, useMemo, useState } from "react";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { SiteBottomBars } from "./bottom-bars";
import { siteCatalogs } from "./catalogs";
import { type OrderWebEnvironment, orderWebEnvironment } from "./env";
import { DetailsScreen } from "./screens/details-screen";
import { LandingScreen } from "./screens/landing-screen";
import { GuestProvider, useGuest } from "./session/guest-provider";
import {
	DeliveryOnly,
	Footer,
	Header,
	Reconnect,
	TabKeeper,
	TableHeader,
	TableOnly,
	TableReconnect,
} from "./shell";
import { browserStorages, prefixedStorage } from "./storage";
import { TabStorageProvider } from "./tab-storage";
import { CallSheetProvider } from "./table/call-sheet";
import {
	LearnStoreFromMenu,
	StoresProvider,
	WebOrderingHost,
	webPlatform,
} from "./web-host";

// The ordering site of one brand (phase 2D; design proposal 2.3): delivery first. The routes, all under the hash:
// #/giao-hang (the landing, #/giao-hang/<store> for a store's own link) → #/thuc-don (the menu) → #/mon/<id> (an item)
// → #/gio-hang (the basket) → #/dat-mon (the delivery's details) → #/xac-nhan (confirm) → #/don/<id> (the order's
// status) and #/don-hang (the guest's orders). The menu, item, basket and status screens are @fnb/ordering's.
//
// A table build (2D′, webOrdering.entry "table"): #/s/<store>?t=<token> (the card's scan landing) → #/thuc-don →
// #/mon/<id> → #/gio-hang → #/dat-mon (confirm the round) → #/don/<id> (the round's status) and #/ban ("Bàn 5 đã
// gọi"), with the call sheet over any of them. A build carries one mode's screens (the other's are left out).

const TABLE = __ORDER_WEB_TABLE__;

/** A screen of the mode this build leaves out (its chunk is not built: the constant folds at build time). */
function Unbuilt() {
	return null;
}

const MenuScreen = lazy(() =>
	import("@fnb/ordering/screens/menu-screen").then((m) => ({
		default: m.MenuScreen,
	})),
);
const ItemScreen = lazy(() =>
	import("@fnb/ordering/screens/item-screen").then((m) => ({
		default: m.ItemScreen,
	})),
);
const CartScreen = lazy(() =>
	import("@fnb/ordering/screens/cart-screen").then((m) => ({
		default: m.CartScreen,
	})),
);
const OrderScreen = !__ORDER_WEB_TABLE__
	? lazy(() =>
			import("@fnb/ordering/screens/order-screen").then((m) => ({
				default: m.OrderScreen,
			})),
		)
	: Unbuilt;
const OrdersScreen = !__ORDER_WEB_TABLE__
	? lazy(() =>
			import("@fnb/ordering/screens/orders-screen").then((m) => ({
				default: m.OrdersScreen,
			})),
		)
	: Unbuilt;
const TableLandingScreen = __ORDER_WEB_TABLE__
	? lazy(() =>
			import("./screens/table-landing-screen").then((m) => ({
				default: m.TableLandingScreen,
			})),
		)
	: Unbuilt;
const TableConfirmScreen = __ORDER_WEB_TABLE__
	? lazy(() =>
			import("./screens/table-confirm-screen").then((m) => ({
				default: m.TableConfirmScreen,
			})),
		)
	: Unbuilt;
const RoundScreen = __ORDER_WEB_TABLE__
	? lazy(() =>
			import("./screens/round-screen").then((m) => ({
				default: m.RoundScreen,
			})),
		)
	: Unbuilt;
const TabScreen = __ORDER_WEB_TABLE__
	? lazy(() =>
			import("./screens/tab-screen").then((m) => ({
				default: m.TabScreen,
			})),
		)
	: Unbuilt;
const ConfirmScreen = !__ORDER_WEB_TABLE__
	? lazy(() =>
			import("./screens/confirm-screen").then((m) => ({
				default: m.ConfirmScreen,
			})),
		)
	: Unbuilt;

const catalogs = siteCatalogs(
	config.sharedMessages,
	TABLE ? "table" : "delivery",
);

/** The brand's own start language when its site names one (webOrdering.startIn), else the phone's. */
function startLanguage(): Language {
	const fixed = config.webOrdering.startIn;
	if (fixed !== null) return fixed;
	return typeof navigator === "undefined"
		? "vi"
		: languageFrom(navigator.language);
}

function Site({
	children,
}: {
	readonly children: (
		language: Language,
		setLanguage: (language: Language) => void,
	) => ReactNode;
}) {
	// the language lives in memory only: nothing about the guest is kept that the order does not need
	const [language, setLanguage] = useState<Language>(startLanguage);
	return (
		<I18nProvider language={language} catalogs={catalogs} copy={config.copy}>
			<SiteBottomBars>{children(language, setLanguage)}</SiteBottomBars>
		</I18nProvider>
	);
}

function Static({
	titleKey,
	bodyKey,
	testId,
}: {
	readonly titleKey: string | null;
	readonly bodyKey: string;
	readonly testId: string;
}) {
	const { t } = useI18n();
	return (
		<main
			className="mx-auto flex max-w-xl flex-col gap-3 px-4 py-8"
			data-testid={testId}
		>
			{titleKey === null ? null : (
				<h1 className="text-[20px] font-semibold text-ink">{t(titleKey)}</h1>
			)}
			<p className="text-body text-ink">{t(bodyKey)}</p>
		</main>
	);
}

/** Inside another page: words only, nothing to tap or fill (src/framing.ts). */
export function FramedPage() {
	return (
		<Site>
			{() => (
				<Static
					titleKey="web.framed.title"
					bodyKey="web.framed.body"
					testId="framed"
				/>
			)}
		</Site>
	);
}

/** Any other address of a table build: the kept table's landing, else "scan the QR on your table". */
function TableHome() {
	const { store } = useGuest();
	if (store !== null) return <Navigate to={`/s/${store}`} replace />;
	return (
		<Static
			titleKey={null}
			bodyKey="table.landing.noCard"
			testId="landing-no-store"
		/>
	);
}

/** The ordering below the guest: started afresh after each "Xoá dữ liệu trên máy này". */
function Ordering({
	language,
	onLanguage,
}: {
	readonly language: Language;
	readonly onLanguage: (language: Language) => void;
}) {
	const { generation } = useGuest();
	if (TABLE)
		return (
			<OrderingProvider key={generation}>
				<LearnStoreFromMenu />
				<TableReconnect />
				<TableOnly />
				<TabKeeper />
				<CallSheetProvider>
					<div className="mx-auto flex min-h-dvh w-full max-w-xl flex-col">
						<TableHeader language={language} onLanguage={onLanguage} />
						<OfflineNotice />
						<main className="flex-1 pb-[var(--bottom-bars,0px)]">
							<Suspense fallback={<Loading />}>
								<Routes>
									<Route path="/s/:store" element={<TableLandingScreen />} />
									<Route path="/thuc-don" element={<MenuScreen />} />
									<Route path="/mon/:id" element={<ItemScreen />} />
									<Route path="/gio-hang" element={<CartScreen />} />
									<Route path="/dat-mon" element={<TableConfirmScreen />} />
									<Route path="/don/:id" element={<RoundScreen />} />
									<Route path="/ban" element={<TabScreen />} />
									<Route path="*" element={<TableHome />} />
								</Routes>
							</Suspense>
						</main>
						<Footer />
					</div>
				</CallSheetProvider>
			</OrderingProvider>
		);
	return (
		<OrderingProvider key={generation}>
			<LearnStoreFromMenu />
			<Reconnect />
			<DeliveryOnly />
			<TabKeeper />
			<div className="mx-auto flex min-h-dvh w-full max-w-xl flex-col">
				<Header language={language} onLanguage={onLanguage} />
				<OfflineNotice />
				<main className="flex-1 pb-[var(--bottom-bars,0px)]">
					<Suspense fallback={<Loading />}>
						<Routes>
							<Route path="/" element={<Navigate to="/giao-hang" replace />} />
							<Route path="/giao-hang" element={<LandingScreen />} />
							<Route path="/giao-hang/:store" element={<LandingScreen />} />
							<Route path="/thuc-don" element={<MenuScreen />} />
							<Route path="/mon/:id" element={<ItemScreen />} />
							<Route path="/gio-hang" element={<CartScreen />} />
							<Route path="/dat-mon" element={<DetailsScreen />} />
							<Route path="/xac-nhan" element={<ConfirmScreen />} />
							<Route path="/don/:id" element={<OrderScreen />} />
							<Route path="/don-hang" element={<OrdersScreen />} />
							<Route path="*" element={<Navigate to="/giao-hang" replace />} />
						</Routes>
					</Suspense>
				</main>
				<Footer />
			</div>
		</OrderingProvider>
	);
}

function Shop({
	environment,
	language,
	onLanguage,
}: {
	readonly environment: OrderWebEnvironment;
	readonly language: Language;
	readonly onLanguage: (language: Language) => void;
}) {
	const { local, tab } = useMemo(() => {
		const storages = browserStorages();
		return {
			local: prefixedStorage(config.brand, storages.local),
			tab: prefixedStorage(config.brand, storages.session),
		};
	}, []);
	const platform = useMemo(() => webPlatform(local), [local]);
	const appName = config.title[language] || config.title.vi;
	return (
		<HashRouter>
			<TabStorageProvider storage={tab}>
				<GuestProvider
					brand={config.brand}
					mode={TABLE ? "table" : "delivery"}
					environment={environment}
					storage={local}
				>
					<StoresProvider>
						<PlatformProvider platform={platform}>
							<WebOrderingHost environment={environment} appName={appName}>
								<Ordering language={language} onLanguage={onLanguage} />
							</WebOrderingHost>
						</PlatformProvider>
					</StoresProvider>
				</GuestProvider>
			</TabStorageProvider>
		</HashRouter>
	);
}

const environment = orderWebEnvironment(import.meta.env);

export function App() {
	return (
		<Site>
			{(language, setLanguage) =>
				environment === null ? (
					<Static
						titleKey={null}
						bodyKey="web.unconfigured"
						testId="unconfigured"
					/>
				) : (
					<Shop
						environment={environment}
						language={language}
						onLanguage={setLanguage}
					/>
				)
			}
		</Site>
	);
}
