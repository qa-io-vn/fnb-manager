import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { ChipGroup, PinBadge } from "@fnb/zalo-mini/ui-kit";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { RpcError } from "../lib/rpc";
import { useSession } from "../lib/session";
import { clockOf } from "../lib/time";
import { usePrintTakenOn } from "../print/printer";
import { CallStrip } from "../tables/call-strip";
import { TableBillDialog } from "../tables/table-bill-dialog";
import {
	AlertIcon,
	ClockIcon,
	PlusIcon,
	ScooterIcon,
	WifiOffIcon,
} from "../ui/icons";
import { button, card, Loading, PageTitle, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import { act, deliveryAct } from "./api";
import { useBoard } from "./board-context";
import {
	closedOrders,
	deliverable,
	deliveryStep,
	isClosed,
	isScheduled,
	type Lane,
	laneOrders,
	nextAction,
	payable,
	scheduledOrders,
	waitingMinutes,
} from "./board-model";
import { deliveryRefusalKey, etaWords } from "./delivery";
import { DeliveryChip } from "./delivery-ui";
import {
	doneKey,
	LineList,
	PaymentLabel,
	PickupLabel,
	pickupWords,
	pinProps,
	placeOf,
	StatusLabel,
	useNow,
	WebTag,
} from "./order-bits";
import { PaymentDialog } from "./payment-dialog";
import { TillBillChip, TillGate } from "./till-bill-ui";
import { gateOf, payableNow } from "./till-bill-view";
import type { Order } from "./types";

const LANES: readonly Lane[] = ["new", "making", "done"];

function OrderCard({
	order,
	now,
	onPay,
}: {
	readonly order: Order;
	readonly now: number;
	readonly onPay: (order: Order) => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { update } = useBoard();
	const { show } = useToast();
	const navigate = useNavigate();
	const printTakenOn = usePrintTakenOn();
	const [busy, setBusy] = useState(false);
	const next = nextAction(order);
	// a delivery's own steps: "Bắt đầu giao" when ready (the person who taps it goes), "Đã giao" on its way
	const step = deliveryStep(order);
	const minutes = waitingMinutes(order, now);
	// a booking whose preparation start is ahead is never late and says when to start instead of how long it waited
	const booked = isScheduled(order, now);
	const late = order.late === true && !booked;
	const start = booked ? pickupWords(order, now, t)?.start : null;
	const eta = order.type === "delivery" ? etaWords(order, now, t) : null;
	// the iPOS bill step (ADR-079): "Bắt đầu giao" and "Hoàn thành" wait for the saved bill; the line says why
	const gate = gateOf(order);
	const gated =
		(gate === "delivery" && step === "out_for_delivery") ||
		(gate === "takeaway" && next === "complete");
	const gateId = `card-gate-${order.id}`;
	const quick = async () => {
		if (next === null && step === null) return;
		// "Hoàn thành" and "Đã giao" need the money first: the tap opens "Thu tiền"
		if (
			(next === "complete" || step === "delivered") &&
			order.payment_status === "unpaid"
		) {
			onPay(order);
			return;
		}
		setBusy(true);
		try {
			const answer =
				step !== null
					? await deliveryAct(client, order, step)
					: next !== null
						? await act(client, order, next)
						: null;
			if (answer === null) return;
			if (answer.state === "ok") {
				update(answer.order);
				// taken on at this device: its ticket, when this device prints by itself
				if (step === null && next === "start") printTakenOn(answer.order);
			} else if (answer.state === "conflict") {
				show(t("order.conflict"));
				update(answer.order);
			} else
				show(
					t(
						step !== null
							? deliveryRefusalKey(answer.refusal)
							: `order.refusal.${answer.refusal ?? "failed"}`,
					),
				);
		} catch (error) {
			show(
				t(
					error instanceof RpcError && error.network
						? "common.network"
						: "common.failed",
				),
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<li
			className={`${card} flex flex-col gap-2 border-l-[6px] p-4 ${late ? "border-negative bg-negative-soft" : booked ? "border-l-line-strong" : order.status === "preparing" ? "border-l-warning" : order.status === "out_for_delivery" ? "border-l-positive" : "border-l-accent"}`}
			data-testid="order-card"
			data-order-id={order.id}
			data-late={late ? "true" : "false"}
			data-scheduled={booked ? "true" : "false"}
		>
			<div className="flex flex-wrap items-center gap-2">
				{order.table === null ? null : (
					<PinBadge
						tone="primary"
						{...pinProps(order.table.label)}
						size={48}
						testId="table-pin"
					/>
				)}
				<button
					type="button"
					onClick={() => navigate(`/don/${order.id}`)}
					className="text-left text-xl font-extrabold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-focus"
					data-testid="open-order"
				>
					{placeOf(order, t)}{" "}
					<span className="text-base font-bold text-ink-muted">
						{order.display_no}
					</span>
				</button>
				<PickupLabel order={order} now={now} />
				<DeliveryChip order={order} />
				<span
					className={`ml-auto flex items-center gap-1 text-sm font-bold ${late ? "text-negative" : "text-ink-muted"}`}
					data-testid={start ? "start-time" : undefined}
				>
					<ClockIcon size={16} />
					{start
						? start
						: late
							? t("queue.late", { minutes })
							: t("queue.minutes", { minutes })}
				</span>
			</div>
			<LineList order={order} compact />
			<div className="flex flex-wrap items-center gap-2">
				<StatusLabel order={order} />
				<WebTag order={order} />
				{order.payment_status === "unpaid" ? (
					<PaymentLabel order={order} />
				) : null}
				<TillBillChip order={order} />
				{eta === null ? null : (
					<span className="text-sm font-bold" data-testid="card-eta">
						{eta}
					</span>
				)}
				{order.note === null ? null : (
					<span className="text-sm text-ink-muted">“{order.note}”</span>
				)}
			</div>
			<div className="flex flex-wrap gap-2">
				{payable(order) && payableNow(order) ? (
					<button
						type="button"
						className={`${button.inverse} min-h-12 flex-1`}
						onClick={() => onPay(order)}
						data-testid="card-pay"
					>
						{t("order.pay", { amount: formatVnd(order.total) })}
					</button>
				) : null}
				{next === null ? null : (
					<button
						type="button"
						className={`${next === "start" ? button.warning : next === "done" ? button.positive : button.primary} min-h-12 flex-1`}
						disabled={busy || gated}
						onClick={() => void quick()}
						aria-describedby={gated ? gateId : undefined}
						data-testid={`card-${next}`}
					>
						{next === "done" ? t(doneKey(order)) : t(`order.action.${next}`)}
					</button>
				)}
				{step === null ? null : (
					<button
						type="button"
						className={`${step === "out_for_delivery" ? button.primary : button.positive} min-h-12 flex-1`}
						// an unpaid delivery opens "Thu tiền" first; one with a refund still open waits for it
						disabled={
							busy ||
							gated ||
							(step === "delivered" &&
								order.payment_status !== "unpaid" &&
								!deliverable(order))
						}
						onClick={() => void quick()}
						aria-describedby={gated ? gateId : undefined}
						data-testid={`card-${step}`}
					>
						{step === "out_for_delivery" ? <ScooterIcon /> : null}
						{t(
							step === "out_for_delivery"
								? "delivery.start"
								: "delivery.delivered",
						)}
					</button>
				)}
				{gated && gate !== null ? (
					<TillGate
						order={order}
						kind={gate}
						id={gateId}
						onChanged={(next) => update(next)}
						compact
					/>
				) : null}
			</div>
		</li>
	);
}

function Banners() {
	const { t } = useI18n();
	const { state, dismissResynced } = useBoard();
	const kept = [...state.orders.values()].filter(
		(order) => !isClosed(order),
	).length;
	return (
		<div className="flex flex-col gap-2">
			{state.offline ? (
				<p
					className="flex items-center gap-3 rounded-card-xl bg-negative-soft p-3 font-bold"
					role="alert"
					data-testid="offline-banner"
				>
					<WifiOffIcon />
					{t("queue.offline", { count: kept })}
				</p>
			) : null}
			{state.resynced === null ? null : (
				<p
					className="flex items-center gap-3 rounded-card-xl bg-positive-soft p-3 font-bold"
					role="status"
					data-testid="resynced-banner"
				>
					{t("queue.resynced", { count: state.resynced })}
					<button
						type="button"
						className={`${button.quiet} ml-auto`}
						onClick={dismissResynced}
					>
						{t("common.close")}
					</button>
				</p>
			)}
			{state.webPausedUntil !== null &&
			Date.parse(state.webPausedUntil) > Date.now() ? (
				<p
					className="flex items-center gap-3 rounded-card-xl bg-warning-soft p-3"
					data-testid="web-paused-banner"
				>
					<AlertIcon />
					{t("webPause.banner", { time: clockOf(state.webPausedUntil) })}
				</p>
			) : null}
			{state.ordering !== null && !state.ordering.accepting ? (
				<p
					className="flex items-center gap-3 rounded-card-xl bg-warning-soft p-3"
					data-testid="ordering-closed"
				>
					<AlertIcon />
					{t(`ordering.${state.ordering.reason ?? "closed"}`)}
				</p>
			) : null}
		</div>
	);
}

/**
 * Đơn: the queue in three lanes (S02), newest on top, late ones in red with words, "Chưa thu tiền" on unpaid ones; above
 * them, the takeaway orders booked for later (C17) as "Hẹn giờ", the next to start first, each joining Mới at its start;
 * under them, the deliveries on their way (ADR-078) as "Đang giao", the one due first on top, until "Đã giao" or
 * "Giao không thành công" closes them (the failed ones are among the day's closed orders).
 */
export function QueuePage() {
	const { t } = useI18n();
	const { state } = useBoard();
	const [billOf, setBillOf] = useState<{ id: string; label: string } | null>(
		null,
	);
	// every answer of the board (2 s) moves the clock too, so a booking joins Mới within a poll of its start
	const now = Math.max(useNow(), state.lastOkAt ?? 0);
	const [lane, setLane] = useState<Lane>("new");
	const [paying, setPaying] = useState<Order | null>(null);
	const { update } = useBoard();
	const closed = closedOrders(state);
	const booked = scheduledOrders(state, now);
	const delivering = laneOrders(state, "delivering", now);
	// Đang giao (ADR-078): a fourth tab on a phone and a row under the three lanes on a tablet, for a store with
	// deliveries on the board; a store without any keeps its three lanes as they were
	const delivers =
		delivering.length > 0 ||
		[...state.orders.values()].some((order) => order.type === "delivery");
	const tabs: readonly Lane[] = delivers ? [...LANES, "delivering"] : LANES;
	const shown: Lane = tabs.includes(lane) ? lane : "new";
	const failed = closed.some((order) => order.status === "delivery_failed");
	const column = (key: Lane, visible: boolean, wide = false) => {
		const orders =
			key === "delivering" ? delivering : laneOrders(state, key, now);
		return (
			<section
				key={key}
				className={`${visible ? "flex" : "hidden"} min-w-0 flex-col gap-3 ${wide && orders.length === 0 ? "md:hidden" : "md:flex"}`}
				data-testid={`lane-${key}`}
			>
				<h2 className="hidden text-lg font-extrabold md:block">
					{t(`queue.lane.${key}`)} · {orders.length}
				</h2>
				{orders.length === 0 ? (
					<PlainNote>{t("queue.empty")}</PlainNote>
				) : (
					<ul
						className={
							wide
								? "grid gap-3 md:grid-cols-2 xl:grid-cols-3"
								: "flex flex-col gap-3"
						}
					>
						{orders.map((order) => (
							<OrderCard
								key={order.id}
								order={order}
								now={now}
								onPay={setPaying}
							/>
						))}
					</ul>
				)}
			</section>
		);
	};
	return (
		<div className="flex flex-col gap-4">
			<PageTitle
				aside={
					<Link
						to="/tao-don"
						className={button.primary}
						data-testid="new-counter-order"
					>
						<PlusIcon />
						{t("queue.newOrder")}
					</Link>
				}
			>
				{t("queue.title")}
			</PageTitle>
			<Banners />
			<CallStrip
				onBill={(call) => setBillOf({ id: call.table_id, label: call.label })}
			/>
			{billOf === null ? null : (
				<TableBillDialog
					tableId={billOf.id}
					label={billOf.label}
					onClose={() => setBillOf(null)}
					onSettled={() => setBillOf(null)}
				/>
			)}
			{!state.loaded ? (
				<Loading label={t("app.loading")} />
			) : (
				<>
					{booked.length === 0 ? null : (
						<section
							className="flex flex-col gap-3"
							aria-labelledby="lane-scheduled-title"
							data-testid="lane-scheduled"
						>
							<h2 id="lane-scheduled-title" className="text-lg font-extrabold">
								{t("queue.lane.scheduled")} · {booked.length}
							</h2>
							<p className="text-sm text-ink-muted">
								{t("queue.scheduledLead")}
							</p>
							<ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
								{booked.map((order) => (
									<OrderCard
										key={order.id}
										order={order}
										now={now}
										onPay={setPaying}
									/>
								))}
							</ul>
						</section>
					)}
					<div className="md:hidden">
						<ChipGroup
							label={t("queue.lanes")}
							chips={tabs.map((key) => ({
								key,
								label: `${t(`queue.lane.${key}`)} · ${laneOrders(state, key, now).length}`,
							}))}
							selected={shown}
							onSelect={(key) => setLane(key as Lane)}
							testId="lane-tabs"
						/>
					</div>
					<div className="grid gap-4 md:grid-cols-3">
						{LANES.map((key) => column(key, key === shown))}
					</div>
					{delivers ? column("delivering", shown === "delivering", true) : null}
					<details className={`${card} p-4`} data-testid="closed-today">
						<summary className="min-h-11 cursor-pointer font-bold">
							{t(failed ? "queue.closedTodayWithFailed" : "queue.closedToday", {
								count: closed.length,
							})}
						</summary>
						<ul className="divide-y divide-line">
							{closed.map((order) => (
								<li
									key={order.id}
									className="flex flex-wrap items-center gap-3 py-2"
								>
									<Link
										to={`/don/${order.id}`}
										className="font-bold underline-offset-4 hover:underline"
										data-testid="closed-order"
									>
										{placeOf(order, t)} {order.display_no}
									</Link>
									<StatusLabel order={order} />
									<WebTag order={order} />
									<PaymentLabel order={order} />
									<span className="ml-auto font-bold">
										{formatVnd(order.total)}
									</span>
								</li>
							))}
						</ul>
					</details>
				</>
			)}
			{paying === null ? null : (
				<PaymentDialog
					order={paying}
					onClose={() => setPaying(null)}
					onPaid={(paid) => {
						setPaying(null);
						update(paid);
					}}
				/>
			)}
		</div>
	);
}
