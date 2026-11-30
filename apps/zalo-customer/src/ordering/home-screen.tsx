import { kitButton, PinBadge, StatusPill, useI18n } from "@fnb/zalo-mini/react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useCustomerData } from "../data/customer-data";
import { useOnline } from "../data/offline";
import { LegalButtons } from "../legal/legal-popups";
import { ZALO_CARD_PATH } from "../loyalty-paths";
import { Failed } from "../ui";
import { orderingFor } from "./delivery";
import { ONLINE_PAYMENT_ENABLED } from "./flag";
import {
	deliveryTileLine,
	type HomeOffer,
	type HomeTile,
	heroLineKey,
	homeTiles,
	offerPending,
} from "./home-tiles";
import { PageActions } from "./inbox-bell";
import { pinText } from "./me";
import { closedKind } from "./order-view";
import { useOrdering } from "./ordering-data";
import { ChevronRight, ScooterIcon } from "./parts";
import { useStampCard } from "./stamp-card";
import { ClosedState, OrderingOfflineState, useTableScan } from "./states";
import { preOrderOpen } from "./takeaway";

// C01 Trang chủ of the ordering build (design v2): the greeting card (the hello line, the brand's answer line, which a
// copy pack words, the table the server named for the scanned QR as a pin badge, and the line under it, which promises
// only what the store offers), the tiles by what the store offers (C9, home-tiles.ts): "Giao tận nơi · {zone} · Miễn
// phí giao" first where the store delivers (it opens the menu with delivery chosen, and says when deliveries are
// paused), order at the table or scan its code only where the store takes table orders, takeaway "Mang đi · Hẹn giờ
// lấy" where the store offers it to a build that pays online (D7, C17), else the menu; the stamp card's progress and
// the shop's legal texts. No price on this screen. The points programme stays reachable from Tích điểm. Closed (C15), a
// store that books the next morning offers "Hẹn lấy món sáng mai" first. Above the hero, PageActions holds the bell
// with the unread count, which opens C12. While the store's offer is on its way (the first menu read), placeholders
// stand for the tiles and the hero line, so neither changes under the customer's thumb.

/** What the store offers this build, as C01's tiles and hero line read it, and whether it is still on its way. */
function useHomeOffer(): {
	readonly offer: HomeOffer;
	readonly pending: boolean;
} {
	const { home } = useCustomerData();
	const { table, menu, store, takeaway, delivery } = useOrdering();
	return {
		offer: {
			tableLink: table !== null,
			orderTypes:
				menu.status === "ready"
					? menu.data.ordering.orderTypes
					: menu.status === "failed"
						? null
						: [],
			takeaway,
			delivery,
		},
		pending: offerPending({
			menu: menu.status,
			home: home.status,
			store: store !== null,
		}),
	};
}

function Hero() {
	const { t } = useI18n();
	const { session } = useCustomerData();
	const { table } = useOrdering();
	const { offer, pending } = useHomeOffer();
	const name = session?.customer.displayName ?? null;
	const seated = table?.state === "ok" ? table : null;
	return (
		<header
			className="flex min-h-36 items-center gap-3 rounded-panel bg-hero p-5 text-hero-ink"
			data-testid="brand-hero"
		>
			<div className="flex min-w-0 flex-1 flex-col gap-1.5">
				<h1 className="flex flex-col" data-testid="greeting">
					<span className="font-hand text-[20px] leading-tight">
						{name === null
							? t("ordering.hello")
							: t("ordering.helloName", { name })}
					</span>{" "}
					<span
						className="font-display text-[34px] leading-[1.05] font-extrabold break-words"
						data-testid="greeting-answer"
					>
						{t("ordering.answer")}
					</span>
				</h1>
				{seated === null && pending ? (
					// the line waits for the store's offer: a bar of its height, so no promise shows and then changes
					<p
						aria-hidden="true"
						className="text-[14px] leading-snug"
						data-testid="hero-line"
						data-line="pending"
					>
						<span className="block h-[1.375em] w-3/4 animate-pulse rounded-full bg-current opacity-20" />
					</p>
				) : (
					<p
						className="text-[14px] leading-snug"
						data-testid="hero-line"
						data-line={seated === null ? heroLineKey(offer) : "table"}
					>
						{seated === null
							? t(heroLineKey(offer))
							: t("ordering.heroLineTable", { table: seated.label })}
					</p>
				)}
			</div>
			{seated === null ? null : (
				<PinBadge
					tone="light"
					size={60}
					testId="table-pin"
					{...(pinText(seated.label) === null
						? {}
						: { text: pinText(seated.label) ?? "" })}
				/>
			)}
		</header>
	);
}

const tileClass =
	"flex min-h-[76px] flex-col items-start justify-start gap-2 rounded-card border-card border-line/60 bg-surface-raised p-4 text-left shadow-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

function Tile({
	testId,
	title,
	sub,
	icon = null,
	wide,
	pill = null,
	onClick,
	state,
}: {
	readonly testId: string;
	readonly title: string;
	readonly sub: string;
	readonly icon?: ReactNode;
	/** spans both columns: the first tile (delivery), or the last one left alone in its row */
	readonly wide: boolean;
	readonly pill?: ReactNode;
	readonly onClick: () => void;
	readonly state?: string;
}) {
	return (
		<button
			type="button"
			className={`${tileClass}${wide ? " col-span-2" : ""}`}
			onClick={onClick}
			data-testid={testId}
			data-state={state}
			data-wide={wide}
		>
			<span className="flex flex-col gap-0.5">
				<span className="flex items-center gap-2 text-[15px] font-bold text-ink">
					{icon === null ? null : (
						<span aria-hidden="true" className="text-highlight">
							{icon}
						</span>
					)}
					{title}
				</span>
				<span className="text-[13px] text-ink-muted">{sub}</span>
			</span>
			{pill}
		</button>
	);
}

function Tiles() {
	const { t } = useI18n();
	const navigate = useNavigate();
	const { table, menu, setFulfilment } = useOrdering();
	const { scan, problem } = useTableScan();
	const { offer, pending } = useHomeOffer();
	const tiles = homeTiles(offer);
	const paused =
		menu.status === "ready" && closedKind(menu.data.ordering) === "paused";
	// deliveries follow the store's polled state (C14): a pause or another hold shows on the delivery tile
	const deliveryHold =
		menu.status === "ready"
			? closedKind(orderingFor(menu.data, "delivery"))
			: null;
	const tableSub =
		table?.state === "ok"
			? table.area === null
				? t("ordering.tileTableOnly", { table: table.label })
				: t("ordering.tileTableSub", { table: table.label, area: table.area })
			: t("ordering.tileScan");
	// the delivery tile spans the row; of the others, the last one left alone in its row spans it too
	const rest = tiles.filter((tile) => tile !== "delivery");
	const wide = (tile: HomeTile): boolean =>
		tile === "delivery" ||
		(rest.length % 2 === 1 && rest[rest.length - 1] === tile);
	const render = (tile: HomeTile) => {
		switch (tile) {
			case "delivery":
				return (
					<Tile
						key={tile}
						testId="home-tile-delivery"
						title={t("ordering.tileDelivery")}
						sub={deliveryTileLine(
							menu.status === "ready" ? menu.data.delivery.zones : [],
							t,
						)}
						icon={<ScooterIcon />}
						wide={wide(tile)}
						state={deliveryHold ?? "open"}
						pill={
							deliveryHold === null ? null : (
								<StatusPill tone="warning" testId="home-tile-delivery-hold">
									{t(
										deliveryHold === "paused"
											? "ordering.tileDeliveryPaused"
											: "ordering.tileDeliveryHeld",
									)}
								</StatusPill>
							)
						}
						onClick={() => {
							setFulfilment("delivery");
							navigate("/thuc-don");
						}}
					/>
				);
			case "table":
				return (
					<Tile
						key={tile}
						testId="home-tile-table"
						title={t("ordering.tileTable")}
						sub={tableSub}
						wide={wide(tile)}
						state={table?.state === "ok" ? "table" : "scan"}
						pill={
							paused ? (
								<StatusPill tone="warning">
									{t("ordering.tilePaused")}
								</StatusPill>
							) : null
						}
						onClick={() =>
							table?.state === "ok" ? navigate("/thuc-don") : scan()
						}
					/>
				);
			case "takeaway":
				return (
					<Tile
						key={tile}
						testId="home-tile-takeaway"
						title={t("ordering.tileTakeaway")}
						sub={t("ordering.tileTakeawaySub")}
						wide={wide(tile)}
						onClick={() => {
							setFulfilment("takeaway");
							navigate("/thuc-don");
						}}
					/>
				);
			case "menu":
				return (
					<Tile
						key={tile}
						testId="home-tile-menu"
						title={t("ordering.tileMenu")}
						sub={t("ordering.tileMenuSub")}
						wide={wide(tile)}
						onClick={() => navigate("/thuc-don")}
					/>
				);
		}
	};
	return (
		<>
			{pending ? (
				// no tile before the store's offer is known: one tapped now could move under the thumb, or promise what the
				// store does not offer
				<div
					aria-hidden="true"
					className="grid animate-pulse grid-cols-2 gap-3"
					data-testid="home-tiles-pending"
				>
					<div className="col-span-2 h-[76px] rounded-card bg-surface-raised shadow-card" />
					<div className="col-span-2 h-[76px] rounded-card bg-surface-raised shadow-card" />
				</div>
			) : (
				<div className="grid grid-cols-2 gap-3" data-testid="home-tiles">
					{tiles.map(render)}
				</div>
			)}
			{problem === null ? null : (
				<p
					role="alert"
					className="text-body text-ink"
					data-testid="scan-problem"
				>
					{t(problem)}
				</p>
			)}
		</>
	);
}

function StampStrip() {
	const { t } = useI18n();
	const navigate = useNavigate();
	const { load } = useStampCard();
	if (load.status !== "ready" || !load.card.enabled) return null;
	const { card } = load;
	const left = Math.max(0, card.stampsPerReward - card.stamps);
	const percent = Math.round((card.stamps / card.stampsPerReward) * 100);
	return (
		<button
			type="button"
			onClick={() => navigate(ZALO_CARD_PATH)}
			className="flex flex-col gap-1 rounded-card border-card border-line/60 bg-surface-raised px-4 py-3 text-left shadow-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
			data-testid="loyalty-strip"
			data-stamps={card.stamps}
			data-total={card.stampsPerReward}
		>
			<span className="flex items-center justify-between gap-3">
				<span className="text-[15px] font-bold text-ink">
					{t("stampStrip.title")}
				</span>
				<ChevronRight />
			</span>
			<span className="text-[13px] text-ink-muted">
				{card.rewards.length > 0
					? t("stampStrip.full", { reward: card.rewardName })
					: t("stampStrip.left", { total: card.stampsPerReward, left })}
			</span>
			<span
				role="progressbar"
				aria-label={t("stampStrip.title")}
				aria-valuemin={0}
				aria-valuemax={card.stampsPerReward}
				aria-valuenow={card.stamps}
				aria-valuetext={t("stampStrip.progress", {
					stamps: card.stamps,
					total: card.stampsPerReward,
				})}
				className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken"
			>
				<span
					className="block h-full rounded-full bg-accent"
					style={{ width: `${percent}%` }}
				/>
			</span>
		</button>
	);
}

export function OrderingHomeScreen() {
	const { home, sessionState, retrySession, reloadHome } = useCustomerData();
	const { menu, setFulfilment } = useOrdering();
	const navigate = useNavigate();
	const { t } = useI18n();
	const online = useOnline();
	const preOrder =
		menu.status === "ready" &&
		preOrderOpen(menu.data.ordering, ONLINE_PAYMENT_ENABLED);
	// C16: offline before the home was ever read, the whole tab is the offline state (with the shop's Wi-Fi if kept)
	if (!online && home.status !== "ready")
		return (
			<section className="flex flex-col" data-testid="home" data-offline="true">
				<OrderingOfflineState onRetry={reloadHome} />
			</section>
		);
	return (
		<section className="flex flex-col gap-4 px-4 pt-1 pb-5" data-testid="home">
			<PageActions />
			<Hero />
			{home.status === "failed" ? (
				<Failed
					failure={home.failure}
					detail={home.detail}
					onRetry={sessionState.status === "failed" ? retrySession : reloadHome}
				/>
			) : null}
			{menu.status === "ready" &&
			closedKind(menu.data.ordering) === "closed" ? (
				<>
					<ClosedState
						menu={menu.data}
						preOrder={preOrder}
						onPreorder={
							preOrder
								? () => {
										setFulfilment("takeaway");
										navigate("/thuc-don");
									}
								: null
						}
					/>
					<button
						type="button"
						className={`${preOrder ? kitButton.secondary : kitButton.primary} w-full`}
						onClick={() => navigate("/thuc-don")}
						data-testid="closed-menu"
					>
						{t("closed.menu")}
					</button>
				</>
			) : (
				<Tiles />
			)}
			<StampStrip />
			<LegalButtons />
		</section>
	);
}
