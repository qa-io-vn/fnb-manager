import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { StatusPill } from "@fnb/zalo-mini/ui-kit";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { RpcError } from "../lib/rpc";
import { isManager, useMember, useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { clockOf, dayAndClock } from "../lib/time";
import { usePrinter, usePrintTakenOn } from "../print/printer";
import { pickupLine } from "../print/ticket";
import { BackIcon, NoteIcon, PrinterIcon, QrIcon } from "../ui/icons";
import { button, card, Loading, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import {
	act,
	type CounterAction,
	orderDetail,
	refundOffer,
	rosterNames,
} from "./api";
import { useBoard } from "./board-context";
import { cancellable, nextAction, payable } from "./board-model";
import { CancelDialog, RefundDialog } from "./cancel-dialog";
import { CustomerPreview, previewShown, TableLine } from "./customer-preview";
import {
	DeliveryActions,
	DeliveryCard,
	ForgetContact,
	useContactReload,
} from "./delivery-ui";
import { EInvoiceCard } from "./einvoice-ui";
import { attachable } from "./member";
import { MemberDialog } from "./member-dialog";
import {
	doneKey,
	LineList,
	PaymentLabel,
	placeOf,
	StatusLabel,
	useNow,
	WebTag,
} from "./order-bits";
import { OrderTotals } from "./order-totals";
import { PaymentDialog } from "./payment-dialog";
import { TillBillCard, TillBillChip, TillGate } from "./till-bill-ui";
import {
	billReloadKey,
	deliveryCardFirst,
	gateOf,
	hasTillBill,
	payableNow,
} from "./till-bill-view";
import type { Order, TimelineEvent } from "./types";

const ACTION_STYLE: Readonly<Record<Exclude<CounterAction, "cancel">, string>> =
	{
		start: button.warning,
		done: button.positive,
		complete: button.primary,
	};

function actionLabel(
	order: Order,
	action: Exclude<CounterAction, "cancel">,
	t: (key: string) => string,
): string {
	if (action === "done") return t(doneKey(order));
	return t(`order.action.${action}`);
}

/** One line of the order's log: "27/11 14:36 · Minh · hủy đơn · lý do … · 167.000đ" (Q03's audit line). */
export function auditLine(
	event: TimelineEvent,
	names: ReadonlyMap<string, string>,
	t: (key: string, params?: Record<string, string | number>) => string,
): string {
	const who =
		event.actor === "staff"
			? ((event.actor_user_id === null || event.actor_user_id === undefined
					? undefined
					: names.get(event.actor_user_id)) ?? t("audit.staff"))
			: t(`audit.actor.${event.actor}`);
	const what = t(`audit.action.${event.action}`);
	// the iPOS bill's steps (ADR-079): the number from old to new, the reason or the match state, the bill's total
	if (event.kind === "till") return tillAuditLine(event, who, what, t);
	// a failed delivery's reason is a delivery reason ("Không liên lạc được người nhận"), never a cancellation's
	const reasons =
		event.action === "delivery_failed"
			? "delivery.failReason"
			: "cancel.reason";
	const reason =
		event.reason_code === null
			? null
			: event.reason_code.startsWith("other:")
				? event.reason_code.slice(6)
				: (event.reason_text ?? t(`${reasons}.${event.reason_code}`));
	return [
		dayAndClock(event.at),
		who,
		what,
		reason,
		event.amount === null ? null : formatVnd(Math.abs(event.amount)),
	]
		.filter((part): part is string => part !== null && part !== "")
		.join(" · ");
}

/** A step of the iPOS bill in the order's log: "28/11 14:12 · Lan · nhập hóa đơn iPOS · #001234 · 75.000đ". */
function tillAuditLine(
	event: TimelineEvent,
	who: string,
	what: string,
	t: (key: string, params?: Record<string, string | number>) => string,
): string {
	const number =
		event.to === null
			? null
			: event.from !== null && event.from !== event.to
				? t("audit.tillNumberChange", { from: event.from, to: event.to })
				: t("audit.tillNumber", { number: event.to });
	const matchStep =
		event.action === "till_bill_matched" ||
		event.action === "till_bill_flagged" ||
		event.action === "till_bill_checked";
	const code =
		event.reason_code === null
			? null
			: matchStep
				? t(`tillBills.state.${event.reason_code}`)
				: t(`till.reason.${event.reason_code}`);
	const text =
		event.reason_text === null || event.reason_text === undefined
			? null
			: `“${event.reason_text}”`;
	return [
		dayAndClock(event.at),
		who,
		what,
		number,
		code,
		text,
		event.amount === null ? null : formatVnd(Math.abs(event.amount)),
	]
		.filter((part): part is string => part !== null && part !== "")
		.join(" · ");
}

export function OrderDetailPage() {
	const { t } = useI18n();
	const { id = "" } = useParams();
	const { client } = useSession();
	const { member, userId } = useMember();
	const { state, update } = useBoard();
	const { show } = useToast();
	const printer = usePrinter();
	const printTakenOn = usePrintTakenOn();
	const [order, setOrder] = useState<Order | null>(null);
	const [missing, setMissing] = useState(false);
	const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
	const [dialog, setDialog] = useState<
		"pay" | "cancel" | "refund" | "member" | null
	>(null);
	const now = useNow(30_000);
	const { store } = useStore();
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const boardVersion = state.orders.get(id)?.version;
	// a bill saved, released or matched on another device reaches the board without a new order version (ADR-079)
	const boardBill = billReloadKey(state.orders.get(id));

	const load = useCallback(async () => {
		try {
			setOrder(await orderDetail(client, id));
		} catch (error) {
			if (error instanceof RpcError && error.forbidden) setMissing(true);
		}
	}, [client, id]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: the detail is read again when the board sees a new version or a changed bill
	useEffect(() => {
		void load();
	}, [load, boardVersion, boardBill]);
	useEffect(() => {
		rosterNames(client).then((map) =>
			setNames(new Map([...map, [userId, member.display_name]])),
		);
	}, [client, userId, member.display_name]);

	// a contact shown while the order ended hides 24 hours later: read the order again then
	useContactReload(order?.delivery_contact, load);

	const changed = (next: Order, text?: string) => {
		update(next);
		void load();
		if (text !== undefined) show(text);
	};

	const run = async (action: Exclude<CounterAction, "cancel">) => {
		if (order === null) return;
		setBusy(true);
		setMessage(null);
		try {
			const answer = await act(client, order, action);
			if (answer.state === "ok") {
				changed(answer.order);
				// taken on at this device: its ticket, when this device prints by itself
				if (action === "start") printTakenOn(answer.order);
			} else if (answer.state === "conflict") {
				show(t("order.conflict"));
				changed(answer.order);
			} else {
				setMessage(t(`order.refusal.${answer.refusal ?? "failed"}`));
			}
		} catch (error) {
			setMessage(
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

	if (missing)
		return <PlainNote tone="negative">{t("order.unknown")}</PlainNote>;
	if (order === null) return <Loading label={t("app.loading")} />;
	const next = nextAction(order);
	const manager = isManager(member);
	// a refund owed (a cancellation's, a failed delivery's, one a provider failed) is settled one at a time, for the
	// amount of the next one, never for what a gateway is still sending back; with none owed, a manager refunds a
	// completed order for what it still holds beyond a gateway's pending refund
	const due = refundOffer(order, manager);
	// the iPOS bill step (ADR-079): its money is iPOS's (refunded there) and iPOS issues its e-invoice
	const tillStep = hasTillBill(order);
	const canRefund = due > 0 && !tillStep;
	const gate = gateOf(order);
	const gateId = `gate-${order.id}`;
	const deliveryTop = deliveryCardFirst(order);
	return (
		<div
			className="mx-auto flex max-w-5xl flex-col gap-4"
			data-testid="order-detail"
			data-order-status={order.status}
		>
			<Link
				to="/don"
				className={`${button.quiet} self-start`}
				data-testid="back-to-queue"
			>
				<BackIcon />
				{t("order.backToQueue")}
			</Link>
			<section className={`${card} flex flex-col gap-2 p-5`}>
				<div className="flex flex-wrap items-center gap-3">
					<h1 className="text-3xl font-extrabold">{placeOf(order, t)}</h1>
					<span className="text-lg font-bold text-ink-muted">
						{order.display_no}
					</span>
					<span className="ml-auto flex flex-wrap gap-2">
						<StatusLabel order={order} />
						<WebTag order={order} />
						<PaymentLabel order={order} />
						{order.member_attached === true ? (
							<StatusPill tone="positive" testId="member-attached">
								{t("member.attached")}
							</StatusPill>
						) : null}
						<TillBillChip order={order} savedToo={false} />
					</span>
				</div>
				<p className="text-sm text-ink-muted">
					{t("order.placedAt", { time: clockOf(order.placed_at) })} ·{" "}
					{t(`order.source.${order.source}`)}
				</p>
				{pickupLine(order, now, t) === null ? null : (
					<p className="text-lg font-extrabold" data-testid="order-pickup">
						{pickupLine(order, now, t)}
					</p>
				)}
			</section>
			{/* Design 1 (ADR-079): before an order of the bill step leaves, its lines and the bill come first and the
			    delivery card last; once it is on its way the delivery card is back on top, for the door */}
			{deliveryTop ? <DeliveryCard order={order} now={now} /> : null}
			{deliveryTop ? (
				<ForgetContact order={order} onDone={() => void load()} />
			) : null}
			<div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
				<div className="flex min-w-0 flex-col gap-4">
					<section className={`${card} flex flex-col gap-3 p-5`}>
						<LineList order={order} />
						{order.note === null ? null : (
							<p className="flex gap-2 rounded-card-xl bg-warning-soft p-3 text-body">
								<NoteIcon />
								<span>
									<span className="font-bold">{t("order.customerNote")}</span> “
									{order.note}”
								</span>
							</p>
						)}
						<OrderTotals order={order} />
					</section>
					<TillBillCard order={order} onChanged={changed} />
					{/* the ready preview speaks of a table or the counter: a delivery's customer is told it left instead */}
					{previewShown(order) && order.type !== "delivery" ? (
						<CustomerPreview order={order} />
					) : null}
					{previewShown(order) ? <TableLine order={order} /> : null}
				</div>
				<section
					className={`flex flex-col gap-3 ${tillStep ? "lg:sticky lg:top-0 lg:self-start" : ""}`}
				>
					{order.type === "delivery" && order.status === "ready" ? (
						<DeliveryActions order={order} onChanged={changed} />
					) : null}
					{next === null ? null : (
						<button
							type="button"
							className={ACTION_STYLE[next]}
							disabled={busy || (next === "complete" && gate === "takeaway")}
							onClick={() => void run(next)}
							aria-describedby={
								next === "complete" && gate === "takeaway" ? gateId : undefined
							}
							data-testid={`act-${next}`}
						>
							{actionLabel(order, next, t)}
						</button>
					)}
					{next === "complete" && gate === "takeaway" ? (
						<TillGate
							order={order}
							kind="takeaway"
							id={gateId}
							onChanged={changed}
						/>
					) : null}
					{next === "complete" && order.payment_status === "unpaid" ? (
						<PlainNote tone="warning">{t("order.payFirst")}</PlainNote>
					) : null}
					{payable(order) && payableNow(order) ? (
						<button
							type="button"
							className={button.inverse}
							onClick={() => setDialog("pay")}
							data-testid="open-pay"
						>
							{t("order.pay", { amount: formatVnd(order.total) })}
						</button>
					) : null}
					{order.status === "out_for_delivery" ? (
						<DeliveryActions order={order} onChanged={changed} />
					) : null}
					{canRefund ? (
						<button
							type="button"
							className={button.danger}
							onClick={() => setDialog("refund")}
							data-testid="open-refund"
						>
							{t("order.refund", { amount: formatVnd(due) })}
						</button>
					) : null}
					{attachable(order, now) ? (
						<button
							type="button"
							className={button.secondary}
							onClick={() => setDialog("member")}
							data-testid="open-member"
						>
							<QrIcon />
							{t("member.open")}
						</button>
					) : null}
					{cancellable(order) ? (
						<button
							type="button"
							className={button.danger}
							onClick={() => setDialog("cancel")}
							data-testid="open-cancel"
						>
							{t("order.cancel")}
						</button>
					) : null}
					<button
						type="button"
						className={button.secondary}
						onClick={() => void printer.print(order)}
						data-testid="print-ticket"
					>
						<PrinterIcon />
						{t("print.ticket")}
					</button>
					{message === null ? null : (
						<PlainNote tone="negative" testId="order-message">
							{message}
						</PlainNote>
					)}
					{tillStep ? null : <EInvoiceCard order={order} />}
				</section>
			</div>
			{order.type === "delivery" && !deliveryTop ? (
				<>
					<DeliveryCard order={order} now={now} />
					<ForgetContact order={order} onDone={() => void load()} />
				</>
			) : null}
			<section
				className={`${card} flex flex-col gap-2 p-5`}
				data-testid="order-log"
			>
				<h2 className="text-lg font-extrabold">{t("order.log")}</h2>
				<ol className="flex flex-col gap-1 text-sm">
					{(order.timeline ?? []).map((event, index) => (
						// the log is append-only and in order, so the position is stable
						// biome-ignore lint/suspicious/noArrayIndexKey: an append-only log
						<li key={index} data-testid="audit-line">
							{auditLine(event, names, t)}
						</li>
					))}
				</ol>
			</section>
			{dialog === "pay" ? (
				<PaymentDialog
					order={order}
					onClose={() => setDialog(null)}
					onPaid={(paid) => {
						setDialog(null);
						changed(paid);
					}}
				/>
			) : null}
			{dialog === "member" ? (
				<MemberDialog
					store={store.id}
					order={order}
					onClose={() => setDialog(null)}
					onAttached={(answer) => {
						setDialog(null);
						changed(
							answer.order,
							answer.stamps_earned_now === true
								? t("member.earnedNow", { count: answer.stamps ?? 0 })
								: t("member.attachedToast", {
										order: answer.order.display_no ?? "",
										count: answer.stamps ?? 0,
									}),
						);
					}}
				/>
			) : null}
			{dialog === "cancel" ? (
				<CancelDialog
					order={order}
					onClose={() => setDialog(null)}
					onDone={(done, text) => {
						setDialog(null);
						changed(done, text);
					}}
				/>
			) : null}
			{dialog === "refund" ? (
				<RefundDialog
					order={order}
					onClose={() => setDialog(null)}
					onDone={(done, text) => {
						setDialog(null);
						changed(done, text);
					}}
				/>
			) : null}
		</div>
	);
}
