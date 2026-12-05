import { useI18n } from "@fnb/zalo-mini/i18n";
import type { Menu, OrderingState } from "@fnb/zalo-mini/ordering";
import { kitButton } from "@fnb/zalo-mini/ui-kit";
import { useState } from "react";
import { CopyAction } from "./copy-action";
import { useOrderingCustomer, useOrderingSlots } from "./host/host";
import { useOfflineScreen } from "./offline";
import { closedKind, deliveryReasonKey } from "./order-view";
import { useOrdering } from "./ordering-data";
import {
	CalendarIcon,
	ClockIcon,
	Notice,
	Problem,
	ScanIcon,
	ScooterIcon,
	WifiIcon,
	WifiOffIcon,
} from "./parts";
import { usePlatform } from "./platform/context";
import { type OfflineWifi, spansText } from "./store-info";
import { addDays, clock, isoDateIn, shownDate, weekdayOf } from "./time";

// The states the ordering screens share: the shop closed (C15), offline without anything to show (C16), the table
// context and its problems, and the scan of a table's code.

function dayWord(t: (key: string) => string, iso: string, now: number): string {
	const day = isoDateIn(Date.parse(iso));
	const today = isoDateIn(now);
	if (day === today) return t("closed.dayToday");
	if (day === addDays(today, 1)) return t("closed.dayTomorrow");
	return shownDate(day);
}

/**
 * C15: the shop is closed now (or today, or has no hours); no character on a state about hours. A store that books a
 * takeaway for its next opening (D7, C17) says so in the body and offers "Hẹn lấy món sáng mai" first (onPreorder);
 * without it the screen is as it was.
 */
export function ClosedState({
	menu,
	preOrder = false,
	onPreorder = null,
}: {
	readonly menu: Menu;
	/** the store books a takeaway for its next opening: the body says so */
	readonly preOrder?: boolean;
	/** "Hẹn lấy món sáng mai": shown when given */
	readonly onPreorder?: (() => void) | null;
}) {
	const { t } = useI18n();
	const ordering = menu.ordering;
	const now = Date.now();
	const spans = menu.store.openingHours[weekdayOf(isoDateIn(now))] ?? [];
	const opensTomorrow =
		ordering.opensAt !== null &&
		isoDateIn(Date.parse(ordering.opensAt)) === addDays(isoDateIn(now), 1);
	return (
		<section
			className="flex flex-col items-center gap-3 rounded-card bg-surface-raised px-5 py-6 text-center shadow-card"
			data-testid="ordering-closed"
			data-reason={ordering.reason ?? ""}
			data-preorder={preOrder}
		>
			<h2 className="text-xl font-bold text-ink">
				{ordering.reason === "hours_unknown"
					? t("closed.unknown")
					: t("closed.title")}
			</h2>
			{ordering.reason === "closed_today" && ordering.closureReason !== null ? (
				<p className="text-body text-ink">
					{t("closed.today", { reason: ordering.closureReason })}
				</p>
			) : null}
			<p className="text-body text-ink" data-testid="closed-body">
				{preOrder && !opensTomorrow
					? t("closed.bodyPreorderLater")
					: spans.length > 0
						? t(preOrder ? "closed.bodyPreorder" : "closed.body", {
								hours: spansText(spans),
							})
						: preOrder
							? t("closed.bodyPreorderLater")
							: t("closed.bodyNoHours")}
			</p>
			{ordering.opensAt === null ? null : (
				<p
					className="flex items-center gap-2 rounded-card-2xl bg-surface-sunken px-4 py-3 text-body font-bold text-ink"
					data-testid="closed-reopen"
				>
					<span className="text-highlight">
						<ClockIcon />
					</span>
					{t("closed.reopen", {
						time: clock(ordering.opensAt),
						day: dayWord(t, ordering.opensAt, now),
					})}
				</p>
			)}
			{onPreorder === null ? null : (
				<button
					type="button"
					className={`${kitButton.primary} w-full`}
					onClick={onPreorder}
					data-testid="closed-preorder"
				>
					<CalendarIcon />
					{t(opensTomorrow ? "closed.preorder" : "closed.preorderLater")}
				</button>
			)}
		</section>
	);
}

/** A hold that is not the closed screen: paused, no staff online, busy, ordering off (a delivery's in its words). */
export function OrderingHeld({
	ordering,
	delivery = false,
}: {
	readonly ordering: OrderingState;
	/** the hold is of deliveries: its words name delivery, not the counter */
	readonly delivery?: boolean;
}) {
	const { t } = useI18n();
	const kind = closedKind(ordering);
	if (kind === null || kind === "closed") return null;
	const reason = ordering.reason ?? "ordering_off";
	return (
		<Notice testId="ordering-paused" data={{ reason: ordering.reason ?? "" }}>
			{delivery
				? `${t("checkout.deliveryOff")}. ${t(deliveryReasonKey(reason))}`
				: t(`order.reason.${reason}`)}
		</Notice>
	);
}

/**
 * C16's Wi-Fi card: the shop's network kept from the last time the app was online, with its password to copy. It is
 * "Wi-Fi quán" for the store the app orders from, and names the store ("Wi-Fi quán {store}") when the app does not know
 * its store yet, so a network kept from another store's visit is never shown as this one's.
 */
function WifiCard({ wifi }: { readonly wifi: OfflineWifi }) {
	const { t } = useI18n();
	return (
		<div
			className="flex w-full flex-col gap-2 rounded-card-2xl bg-surface-raised px-4 py-3 text-left shadow-card"
			data-testid="offline-wifi"
			data-open={wifi.password === null}
			data-named={wifi.named}
		>
			<p className="flex items-center gap-2 text-[15px] font-bold text-ink">
				<span aria-hidden="true" className="text-highlight">
					<WifiIcon />
				</span>
				<span className="min-w-0 break-words" data-testid="offline-wifi-title">
					{wifi.named
						? t("offline.wifiTitleStore", { store: wifi.storeName })
						: t("offline.wifiTitle")}
				</span>
			</p>
			<p
				className="text-[13px] text-ink break-all whitespace-pre-wrap"
				data-testid="offline-wifi-line"
			>
				{wifi.password === null
					? t("offline.wifiOpen", { ssid: wifi.name })
					: t("offline.wifi", { ssid: wifi.name, password: wifi.password })}
			</p>
			{wifi.password === null ? null : (
				<CopyAction text={wifi.password} label={t("offline.wifiCopy")} />
			)}
		</div>
	);
}

/**
 * C16: offline with nothing cached to show. The shop's Wi-Fi card shows when the phone kept it the last time the app was
 * online (wifi-memory.ts); while this state is on screen the offline banner stays away.
 */
export function OfflineState({
	hasCart,
	onRetry,
	wifi = null,
}: {
	readonly hasCart: boolean;
	readonly onRetry: () => void;
	readonly wifi?: OfflineWifi | null;
}) {
	const { t } = useI18n();
	useOfflineScreen();
	return (
		<section
			className="flex flex-col items-center gap-3 px-4 py-8 text-center"
			data-testid="offline-screen"
			data-has-cart={hasCart}
		>
			<span
				aria-hidden="true"
				className="flex size-24 items-center justify-center rounded-full bg-surface-sunken text-ink"
			>
				<WifiOffIcon />
			</span>
			<h2 className="text-xl font-bold text-ink">{t("offline.title")}</h2>
			<p className="max-w-xs text-body text-ink">
				{t(hasCart ? "offline.bodyCart" : "offline.body")}
			</p>
			{wifi === null ? null : <WifiCard wifi={wifi} />}
			<button
				type="button"
				className={`${kitButton.primary} w-full`}
				onClick={onRetry}
				data-testid="offline-retry"
			>
				{t("customer.retry")}
			</button>
		</section>
	);
}

/**
 * C16 on a screen of the ordering build: the offline state with the basket's words and the Wi-Fi kept for the store the
 * app orders from (named with its store while the app does not know its own). "Thử lại" signs in again when the sign-in itself failed, else reads the screen again (onRetry).
 */
export function OrderingOfflineState({
	onRetry,
}: {
	readonly onRetry: () => void;
}) {
	const { cart, store } = useOrdering();
	const { sessionState, retrySession } = useOrderingCustomer();
	const { offlineWifi } = useOrderingSlots();
	return (
		<OfflineState
			hasCart={cart.lines.length > 0}
			onRetry={sessionState.status === "failed" ? retrySession : onRetry}
			wifi={offlineWifi?.(store) ?? null}
		/>
	);
}

/** Scans a table's code with the device's camera (the Platform's; a stand-in in the browser) and sets the table the server names. */
export function useTableScan(): {
	readonly scan: () => void;
	readonly problem: string | null;
} {
	const { scanTable } = useOrdering();
	const platform = usePlatform();
	const [problem, setProblem] = useState<string | null>(null);
	const scan = () => {
		setProblem(null);
		// a device without a camera reads as a scan that failed
		const scanQr = platform.scanQr;
		if (scanQr === null) {
			setProblem("ordering.scanFailed");
			return;
		}
		void scanQr().then((result) => {
			if (result.kind === "content") {
				if (!scanTable(result.content)) setProblem("ordering.scanNotTable");
			} else if (result.kind === "refused") {
				setProblem("ordering.scanFailed");
			}
		});
	};
	return { scan, problem };
}

/** The table the orders go to, as the server named it, or why there is none; a takeaway or a delivery says so instead. */
export function TableContextNote() {
	const { t } = useI18n();
	const { table, retryTable, fulfilment } = useOrdering();
	const { scan, problem } = useTableScan();
	if (fulfilment === "delivery")
		return (
			<p
				className="inline-flex items-center gap-2 self-start rounded-full bg-neutral-soft px-3 py-1.5 text-body font-bold text-ink"
				data-testid="delivery-banner"
			>
				<ScooterIcon />
				{t("ordering.deliveryBanner")}
			</p>
		);
	if (fulfilment === "takeaway")
		return (
			<p
				className="inline-flex items-center gap-2 self-start rounded-full bg-neutral-soft px-3 py-1.5 text-body font-bold text-ink"
				data-testid="takeaway-banner"
			>
				{t("ordering.takeawayBanner")}
			</p>
		);
	if (table?.state === "ok")
		return (
			<p
				className="inline-flex items-center gap-2 self-start rounded-full bg-neutral-soft px-3 py-1.5 text-body font-bold text-ink"
				data-testid="table-banner"
			>
				{table.area === null
					? t("ordering.tableBanner", { table: table.label })
					: t("ordering.tableBanner", {
							table: t("ordering.tableArea", {
								table: table.label,
								area: table.area,
							}),
						})}
			</p>
		);
	if (table?.state === "checking")
		return (
			<p
				role="status"
				className="text-body text-ink"
				data-testid="table-checking"
			>
				{t("ordering.tableChecking")}
			</p>
		);
	if (table?.state === "refused")
		return (
			<Problem testId="table-refused" data={{ refusal: table.refusal }}>
				{t(
					table.refusal === "rate_limited"
						? "ordering.tableLimited"
						: "ordering.tableRefused",
				)}
				<button
					type="button"
					className={`${kitButton.secondary} mt-3 w-full`}
					onClick={scan}
				>
					<ScanIcon />
					{t("ordering.tileScan")}
				</button>
			</Problem>
		);
	if (table?.state === "failed")
		return (
			<Problem testId="table-failed">
				{t("ordering.tableFailed")}
				<button
					type="button"
					className={`${kitButton.secondary} mt-3 w-full`}
					onClick={retryTable}
				>
					{t("customer.retry")}
				</button>
			</Problem>
		);
	return (
		<div className="flex flex-col gap-2">
			<Notice testId="no-table">{t("ordering.noTable")}</Notice>
			<button
				type="button"
				className={`${kitButton.secondary} w-full`}
				onClick={scan}
				data-testid="scan-table"
			>
				<ScanIcon />
				{t("ordering.tileScan")}
			</button>
			{problem === null ? null : (
				<p
					role="alert"
					className="text-body text-ink"
					data-testid="scan-problem"
				>
					{t(problem)}
				</p>
			)}
		</div>
	);
}
