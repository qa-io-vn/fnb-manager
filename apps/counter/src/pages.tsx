import { useI18n } from "@fnb/zalo-mini/i18n";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { CreateOrderPage } from "./create/create-order-page";
import { unreadIn } from "./inbox/inbox";
import { INBOX_PATH, InboxPage, useInboxItems } from "./inbox/inbox-page";
import { useMember, useSession } from "./lib/session";
import { clockOf } from "./lib/time";
import { DELIVERY_SETTINGS_PATH } from "./manager/delivery-path";
import { EInvoicesPage, useEInvoiceAttention } from "./manager/einvoices-page";
import { FEEDBACK_PATH } from "./manager/feedback";
import { FeedbackPage } from "./manager/feedback-page";
import { ManagerHome } from "./manager/manager-home";
import { MenuEditorPage } from "./manager/menu-page";
import { OFFERS_PATH, OffersPage } from "./manager/offers-page";
import { OverviewPage } from "./manager/overview-page";
import {
	PAYMENT_EXCEPTIONS_PATH,
	PaymentExceptionsPage,
	useOpenPaymentExceptions,
} from "./manager/payment-exceptions-page";
import { QrPage } from "./manager/qr-page";
import { unreadCount } from "./manager/requests";
import { RequestsPage, useInbox } from "./manager/requests-page";
import { ManagerShiftsPage } from "./manager/shifts-page";
import { StaffPage } from "./manager/staff-page";
import { STORE_INFO_PATH } from "./manager/store-info";
import { StoreInfoPage } from "./manager/store-info-page";
import { TILL_BILLS_PATH } from "./manager/till-bills";
import { TillBillsPage, useOpenTillBills } from "./manager/till-bills-page";
import { SoldOutPage } from "./menu/sold-out-page";
import { BoardProvider, useBoard } from "./orders/board-context";
import { laneOrders } from "./orders/board-model";
import { NewOrderNotice } from "./orders/new-order-notice";
import { useNow } from "./orders/order-bits";
import { OrderDetailPage } from "./orders/order-detail";
import { QueuePage } from "./orders/queue-page";
import { AutoPrintItem } from "./print/auto-print-item";
import { PrinterProvider } from "./print/printer";
import { AppShell, type NavItem } from "./shell/layout";
import { OrderingChip, WebPauseChip } from "./shell/ordering-chip";
import { StatusChip, TopBar } from "./shell/top-bar";
import { ShiftProvider, useShift } from "./shift/shift-context";
import { ShiftPage } from "./shift/shift-page";
import { TablesPage } from "./tables/tables-page";
import { DishIcon } from "./ui/dish-icon";
import {
	BellIcon,
	BellOffIcon,
	ChartIcon,
	ClockIcon,
	LockIcon,
	ReceiptIcon,
	TableIcon,
	WifiOffIcon,
} from "./ui/icons";
import { Loading, PlainNote } from "./ui/kit";

// Quản lý → Giao hàng (ADR-078) is opened by owners and managers now and then: it loads when it is opened, so the
// counter's first load does not carry it
const DeliverySettingsPage = lazy(() =>
	import("./manager/delivery-settings-page").then((page) => ({
		default: page.DeliverySettingsPage,
	})),
);

/** Whether the browser says it is online; the board's polls say more once they run. */
export function useBrowserOnline(): boolean {
	const [online, setOnline] = useState(() =>
		typeof navigator === "undefined" ? true : navigator.onLine,
	);
	useEffect(() => {
		const up = () => setOnline(true);
		const down = () => setOnline(false);
		window.addEventListener("online", up);
		window.addEventListener("offline", down);
		return () => {
			window.removeEventListener("online", up);
			window.removeEventListener("offline", down);
		};
	}, []);
	return online;
}

function ConnectionChip() {
	const { t } = useI18n();
	const online = useBrowserOnline();
	return online ? (
		<StatusChip tone="positive" testId="connection" quiet>
			{t("status.online")}
		</StatusChip>
	) : (
		<StatusChip
			tone="negative"
			icon={<WifiOffIcon size={18} />}
			testId="connection"
		>
			{t("status.offline")}
		</StatusChip>
	);
}

function ShiftChip() {
	const { t } = useI18n();
	const navigate = useNavigate();
	const { data, current } = useShift();
	if (data === null) return null;
	const go = () => navigate("/ca");
	if (current === null) {
		return (
			<StatusChip
				tone="warning"
				icon={<ClockIcon size={18} />}
				onClick={go}
				label={t("status.noShift")}
				testId="shift-chip"
			>
				{t("status.noShift")}
			</StatusChip>
		);
	}
	return current.status === "open" ? (
		<StatusChip
			tone="positive"
			icon={<ClockIcon size={18} />}
			onClick={go}
			label={t("status.shiftSince", { time: clockOf(current.clock_in_at) })}
			testId="shift-chip"
		>
			{t("status.shiftSince", { time: clockOf(current.clock_in_at) })}
		</StatusChip>
	) : (
		<StatusChip
			tone="warning"
			icon={<ClockIcon size={18} />}
			onClick={go}
			label={t("shift.status.awaiting_confirmation")}
			testId="shift-chip"
		>
			{t("shift.status.awaiting_confirmation")}
		</StatusChip>
	);
}

function SoundChip() {
	const { t } = useI18n();
	const { soundOn, unlockSound } = useBoard();
	return soundOn ? (
		<StatusChip
			tone="positive"
			icon={<BellIcon size={18} />}
			testId="sound-chip"
			quiet
		>
			{t("status.soundOn")}
		</StatusChip>
	) : (
		<StatusChip
			tone="warning"
			icon={<BellOffIcon size={18} />}
			onClick={() => void unlockSound()}
			label={t("status.soundOff")}
			testId="sound-chip"
		>
			{t("status.soundOff")}
		</StatusChip>
	);
}

/** What a staff member sees at a manager's address: the database refuses them anyway (hiding is never the control). */
export function ManagersOnly() {
	const { t } = useI18n();
	return (
		<div
			className="flex flex-col items-start gap-3"
			data-testid="managers-only"
		>
			<LockIcon />
			<PlainNote tone="warning">{t("manager.only")}</PlainNote>
		</div>
	);
}

function Frame({ manager }: { readonly manager: boolean }) {
	const { t } = useI18n();
	const { member } = useMember();
	const { signOut } = useSession();
	const { state } = useBoard();
	// who is on shift: the signed-in person while their shift is open (a staff member cannot read the others' clock-ins)
	const { current } = useShift();
	const onShift = current?.status === "open" ? [member.display_name] : [];
	// the Đơn tab counts the new orders, not the takeaway orders booked for later until their preparation starts (C17)
	const now = Math.max(useNow(), state.lastOkAt ?? 0);
	// M01: the new requests nobody opened yet and the customers' acceptances nobody saw, on the manager's tab (staff
	// never ask: the database refuses them)
	const unread = unreadCount(useInbox(manager).data);
	// e-invoices that failed and wait for a manager (manager_einvoices; staff never ask: the database refuses them)
	const failingInvoices = useEInvoiceAttention(manager);
	// money a provider reported that waits for a manager (manager_payment_exceptions; staff never ask either)
	const heldPayments = useOpenPaymentExceptions(manager);
	// the iPOS bills the nightly match could not match (ADR-079), at a store whose till is iPOS
	// Hộp thư (#339): the new orders, table calls, open requests (owners and managers) and unread announcements
	const inboxUnread = unreadIn(useInboxItems(manager).items);
	const tillBills = useOpenTillBills(
		manager && state.ordering?.till_mode === "ipos",
	);
	const items: NavItem[] = [
		{
			to: "/don",
			label: t("nav.orders"),
			icon: <ReceiptIcon />,
			testId: "orders",
			badge: laneOrders(state, "new", now).length,
		},
		{
			to: "/ban",
			label: t("nav.tables"),
			icon: <TableIcon />,
			testId: "tables",
			badge: state.calls.length,
		},
		{
			to: INBOX_PATH,
			label: t("nav.inbox"),
			icon: <BellIcon />,
			testId: "inbox",
			badge: inboxUnread,
		},
		{ to: "/mon", label: t("nav.menu"), icon: <DishIcon />, testId: "menu" },
		{ to: "/ca", label: t("nav.shift"), icon: <ClockIcon />, testId: "shift" },
		...(manager
			? [
					{
						to: "/quan-ly",
						label: t("nav.manager"),
						icon: <ChartIcon />,
						testId: "manager",
						badge: unread + failingInvoices + heldPayments + tillBills,
					},
				]
			: []),
	];
	const manage = (page: ReactNode) => (manager ? page : <ManagersOnly />);
	return (
		<>
			<AppShell
				items={items}
				topBar={
					<TopBar
						member={member}
						onShift={onShift}
						pills={
							<>
								<OrderingChip />
								<WebPauseChip />
								<ShiftChip />
								<SoundChip />
								<ConnectionChip />
							</>
						}
						menu={<AutoPrintItem />}
						onSignOut={() => void signOut()}
					/>
				}
			>
				<Routes>
					<Route path="/" element={<Navigate to="/don" replace />} />
					<Route path="/don" element={<QueuePage />} />
					<Route path="/don/:id" element={<OrderDetailPage />} />
					<Route path="/tao-don" element={<CreateOrderPage />} />
					<Route path="/ban" element={<TablesPage />} />
					<Route path={INBOX_PATH} element={<InboxPage manager={manager} />} />
					<Route path="/mon" element={<SoldOutPage />} />
					<Route path="/ca" element={<ShiftPage />} />
					<Route path="/quan-ly" element={manage(<ManagerHome />)} />
					<Route
						path="/quan-ly/ca-lam"
						element={manage(<ManagerShiftsPage />)}
					/>
					<Route path="/quan-ly/tong-quan" element={manage(<OverviewPage />)} />
					<Route
						path="/quan-ly/thuc-don/*"
						element={manage(<MenuEditorPage />)}
					/>
					<Route
						path={DELIVERY_SETTINGS_PATH}
						element={manage(
							<Suspense fallback={<Loading label={t("app.loading")} />}>
								<DeliverySettingsPage />
							</Suspense>,
						)}
					/>
					<Route path={OFFERS_PATH} element={manage(<OffersPage />)} />
					<Route path="/quan-ly/yeu-cau" element={manage(<RequestsPage />)} />
					<Route path={FEEDBACK_PATH} element={manage(<FeedbackPage />)} />
					<Route path={STORE_INFO_PATH} element={manage(<StoreInfoPage />)} />
					<Route path="/quan-ly/nhan-su" element={manage(<StaffPage />)} />
					<Route path="/quan-ly/ma-qr" element={manage(<QrPage />)} />
					<Route
						path="/quan-ly/hoa-don-dien-tu"
						element={manage(<EInvoicesPage />)}
					/>
					<Route
						path={PAYMENT_EXCEPTIONS_PATH}
						element={manage(<PaymentExceptionsPage />)}
					/>
					<Route path={TILL_BILLS_PATH} element={manage(<TillBillsPage />)} />
					<Route path="/quan-ly/*" element={manage(<ManagerHome />)} />
					<Route path="*" element={<Navigate to="/don" replace />} />
				</Routes>
			</AppShell>
			<NewOrderNotice />
		</>
	);
}

export function CounterPages({ manager }: { readonly manager: boolean }) {
	return (
		<ShiftProvider>
			<BoardProvider>
				<PrinterProvider>
					<Frame manager={manager} />
				</PrinterProvider>
			</BoardProvider>
		</ShiftProvider>
	);
}
