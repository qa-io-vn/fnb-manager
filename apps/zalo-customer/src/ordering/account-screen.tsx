import type { LoyaltyClient } from "@fnb/zalo-mini/loyalty";
import { useI18n } from "@fnb/zalo-mini/react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCustomerData, useLoad } from "../data/customer-data";
import { useNow } from "../data/use-now";
import { JoinActions } from "../home/join-actions";
import { storeByCode } from "../home/model";
import { CODE_PATH } from "../loyalty-paths";
import { FindUsCard } from "./find-us-card";
import { useInboxUnread } from "./inbox-bell";
import { initialOf, openState, sinceText, storeRows } from "./me";
import { useOrdering } from "./ordering-data";
import {
	BellIcon,
	BuildingIcon,
	CalendarIcon,
	ChatIcon,
	ChevronRight,
	GearIcon,
	GiftIcon,
	InfoIcon,
	ListIcon,
	PersonIcon,
	PhoneIcon,
	ScanIcon,
	ShieldIcon,
	StarIcon,
	WifiIcon,
} from "./parts";
import { AddressSheet, PhoneSheet, WifiSheet } from "./store-sheets";

// C08 Tôi of the ordering build (design v2 and ADR-076): the customer's card, the "find us" card of the store, then
// three groups of rows. "Của bạn": the order history (C14), the favourites, the bookings. "Quán": the Wi-Fi, the
// phone, the feedback, the customer's data (C19); a row about the store shows only when the store has that
// information. "Khác": the programme's member code (B6), the offers (C13), the notifications (C12), the company invoices, the
// seller's information and the settings (the marketing consent, the deletion request and the legal texts, on a screen
// of their own). Directions, the phone and the Wi-Fi open sheets with a copy action; nothing opens a map or a call.

type Sheet = "address" | "phone" | "wifi" | null;

function Row({
	icon,
	title,
	value,
	row,
	onOpen,
	chevron = true,
}: {
	readonly icon: ReactNode;
	readonly title: string;
	readonly value?: string | null;
	readonly row: string;
	readonly onOpen: () => void;
	readonly chevron?: boolean;
}) {
	return (
		<li>
			<button
				type="button"
				onClick={onOpen}
				className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
				data-testid="account-row"
				data-row={row}
			>
				<span className="text-highlight">{icon}</span>
				<span className="min-w-0 flex-1 text-[15px] font-bold text-ink break-words">
					{title}
				</span>
				{value === undefined || value === null ? null : (
					<span
						className="shrink-0 text-[13px] text-ink-muted"
						data-testid="account-row-value"
					>
						{value}
					</span>
				)}
				{chevron ? <ChevronRight /> : null}
			</button>
		</li>
	);
}

function Group({
	label,
	group,
	children,
}: {
	readonly label: string;
	readonly group: string;
	readonly children: ReactNode;
}) {
	return (
		<section aria-label={label} data-testid="account-group" data-group={group}>
			<ul className="flex flex-col divide-y divide-line rounded-card border-card border-line/60 bg-surface-raised shadow-card">
				{children}
			</ul>
		</section>
	);
}

function Profile() {
	const { t } = useI18n();
	const { session, member } = useCustomerData();
	const load = useCallback((client: LoyaltyClient) => client.wallet(), []);
	const { state } = useLoad(member ? load : null);
	const card = member && state.status === "ready" ? state.data.card : null;
	const name = card?.displayName ?? session?.customer.displayName ?? null;
	const initial = initialOf(name);
	return (
		<section
			className="flex flex-col gap-3 rounded-card border-card border-line/60 bg-surface-raised p-4 shadow-card"
			data-testid="account-header"
			data-member={member}
		>
			<div className="flex items-center gap-3">
				<span
					aria-hidden="true"
					className="flex size-14 shrink-0 items-center justify-center rounded-full bg-hero font-display text-[26px] font-extrabold text-hero-ink"
					data-testid="account-initial"
				>
					{initial ?? <PersonIcon />}
				</span>
				<div className="flex min-w-0 flex-1 flex-col">
					<h1
						className="font-display text-[22px] leading-tight font-extrabold text-ink break-words"
						data-testid="account-name"
					>
						{name ?? t("me.profile.guest")}
					</h1>
					<p className="text-[13px] text-ink-muted" data-testid="account-sub">
						{card === null
							? member
								? t("me.profile.loading")
								: t("me.profile.visitor")
							: t("me.profile.member", {
									phone: card.phoneMasked,
									since: sinceText(card.memberSince),
								})}
					</p>
				</div>
			</div>
			{session !== null && !member ? <JoinActions claim={false} /> : null}
		</section>
	);
}

export function OrderingAccountScreen() {
	const { t } = useI18n();
	const navigate = useNavigate();
	const { home } = useCustomerData();
	const { store: storeCode, orders, client } = useOrdering();
	const unread = useInboxUnread() ?? 0;
	const now = useNow(60_000);
	const [sheet, setSheet] = useState<Sheet>(null);
	const [favourites, setFavourites] = useState<number | null>(null);
	useEffect(() => {
		if (client === null) return;
		let live = true;
		client.favourites().then(
			(answer) => {
				if (live) setFavourites(answer.count);
			},
			() => undefined,
		);
		return () => {
			live = false;
		};
	}, [client]);
	const stores = home.status === "ready" ? home.data.stores : [];
	const store = storeByCode(stores, storeCode) ?? stores[0] ?? null;
	const rows = storeRows(
		store,
		home.status === "ready" ? home.data.legal : null,
	);
	const open = store === null ? null : openState(store, now);
	const orderCount =
		orders.status === "ready" && orders.data.nextBefore === null
			? orders.data.orders.length
			: null;
	const close = () => setSheet(null);
	return (
		<div className="flex flex-col gap-3 px-4 pt-4 pb-5" data-testid="account">
			<Profile />
			{store === null || open === null ? null : (
				<FindUsCard
					store={store}
					open={open}
					onDirections={rows.directions ? () => setSheet("address") : null}
				/>
			)}
			<Group label={t("me.group.yours")} group="yours">
				<Row
					icon={<ListIcon />}
					title={t("me.orders")}
					value={
						orderCount === null || orderCount === 0
							? null
							: t("me.ordersCount", { count: orderCount })
					}
					row="orders"
					onOpen={() => navigate("/don-hang")}
				/>
				<Row
					icon={<StarIcon />}
					title={t("me.favourites")}
					value={
						favourites === null || favourites === 0
							? null
							: t("me.favouritesCount", { count: favourites })
					}
					row="favourites"
					onOpen={() => navigate("/mon-yeu-thich")}
				/>
				<Row
					icon={<CalendarIcon />}
					title={t("me.requests")}
					row="requests"
					onOpen={() => navigate("/yeu-cau-cua-ban")}
				/>
			</Group>
			<Group label={t("me.group.store")} group="store">
				{store !== null && store.wifi !== null ? (
					<Row
						icon={<WifiIcon />}
						title={t("me.wifi", { name: store.wifi.name })}
						value={t(rows.wifiPassword ? "me.wifiShow" : "me.wifiOpen")}
						row="wifi"
						chevron={false}
						onOpen={() => setSheet("wifi")}
					/>
				) : null}
				{rows.phone ? (
					<Row
						icon={<PhoneIcon />}
						title={t("me.phone")}
						row="phone"
						onOpen={() => setSheet("phone")}
					/>
				) : null}
				<Row
					icon={<ChatIcon />}
					title={t("me.feedback")}
					row="feedback"
					onOpen={() => navigate("/gop-y")}
				/>
				<Row
					icon={<ShieldIcon />}
					title={t("me.data")}
					row="data"
					onOpen={() => navigate("/du-lieu")}
				/>
			</Group>
			<Group label={t("me.group.more")} group="more">
				<Row
					icon={<ScanIcon />}
					title={t("me.code")}
					row="code"
					onOpen={() => navigate(CODE_PATH)}
				/>
				<Row
					icon={<GiftIcon />}
					title={t("me.offers")}
					row="offers"
					onOpen={() => navigate("/uu-dai")}
				/>
				<Row
					icon={<BellIcon />}
					title={t("me.inbox")}
					value={unread > 0 ? t("me.inboxUnread", { count: unread }) : null}
					row="inbox"
					onOpen={() => navigate("/thong-bao")}
				/>
				<Row
					icon={<BuildingIcon />}
					title={t("me.company")}
					row="company"
					onOpen={() => navigate("/hoa-don-cong-ty")}
				/>
				{rows.seller ? (
					<Row
						icon={<InfoIcon />}
						title={t("me.seller")}
						row="seller"
						onOpen={() => navigate("/thong-tin-nguoi-ban")}
					/>
				) : null}
				<Row
					icon={<GearIcon />}
					title={t("me.settings")}
					row="settings"
					onOpen={() => navigate("/cai-dat")}
				/>
			</Group>
			{sheet === "address" && store !== null && open !== null ? (
				<AddressSheet store={store} open={open} onClose={close} />
			) : null}
			{sheet === "phone" && store !== null && store.contactPhone !== null ? (
				<PhoneSheet phone={store.contactPhone} onClose={close} />
			) : null}
			{sheet === "wifi" && store !== null && store.wifi !== null ? (
				<WifiSheet
					name={store.wifi.name}
					password={store.wifi.password}
					onClose={close}
				/>
			) : null}
		</div>
	);
}
