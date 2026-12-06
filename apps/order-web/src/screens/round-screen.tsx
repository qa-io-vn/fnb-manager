import {
	canCancel,
	clock,
	dangerButton,
	isTerminal,
	Loading,
	primaryButton,
	Screen,
	Spinner,
	secondaryButton,
	useOrdering,
	useOrderingCustomer,
	usePageVisible,
} from "@fnb/ordering";
import { RestError } from "@fnb/zalo-mini";
import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	chosenOptionText,
	lineItemName,
	lineSizeLabel,
	ORDER_POLL_MS,
	type Order,
} from "@fnb/zalo-mini/ordering";
import { PriceText } from "@fnb/zalo-mini/ui-kit";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CallStaffButton } from "../table/call-sheet";
import { ROUND_STEPS, roundState, stepTimes } from "../table/table";

// #/don/<id> in a table build: the status of a round (2.3 table screen 6). The order number, the steps Đã nhận → Đang
// làm → Đang mang ra bàn → Hoàn tất with the time of each step passed and no ETA (a table order has no source for one),
// the payment line "Chưa thanh toán (trả khi ăn xong)", the lines and the round's total, cancel while the kitchen has
// not started, "Gọi thêm món", "Bàn đã gọi" and "Gọi nhân viên". The order is asked again every 3 s while the page is
// on show and the round is not finished (paused while hidden).

type Load =
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly order: Order }
	| { readonly status: "missing" }
	| { readonly status: "failed" };

function useRound(id: string | undefined) {
	const { client } = useOrdering();
	const { recover } = useOrderingCustomer();
	const [load, setLoad] = useState<Load>({ status: "loading" });
	const generation = useRef(0);
	const reload = useCallback(() => {
		if (client === null || id === undefined) return;
		generation.current += 1;
		const current = generation.current;
		client.order(id).then(
			(answer) => {
				if (generation.current !== current) return;
				setLoad(
					answer.state === "ok"
						? { status: "ready", order: answer.order }
						: { status: "missing" },
				);
			},
			(error: unknown) => {
				if (generation.current !== current) return;
				if (error instanceof Error && !(error instanceof RestError)) {
					setLoad({ status: "missing" });
					return;
				}
				recover(error);
				setLoad((before) =>
					before.status === "ready" ? before : { status: "failed" },
				);
			},
		);
	}, [client, id, recover]);
	useEffect(() => {
		reload();
	}, [reload]);
	const visible = usePageVisible();
	const finished = load.status === "ready" && isTerminal(load.order);
	useEffect(() => {
		if (load.status !== "ready" || finished || !visible) return;
		const timer = setInterval(reload, ORDER_POLL_MS);
		return () => clearInterval(timer);
	}, [load.status, finished, visible, reload]);
	const replace = useCallback(
		(order: Order) => setLoad({ status: "ready", order }),
		[],
	);
	return { load, reload, replace };
}

function Steps({ order }: { readonly order: Order }) {
	const { t } = useI18n();
	const state = roundState(order.status);
	const times = stepTimes(order);
	const reached = state.kind === "step" ? state.index : -1;
	return (
		<ol
			className="grid grid-cols-4 gap-1"
			data-testid="round-steps"
			data-step={state.kind === "step" ? state.step : "cancelled"}
		>
			{ROUND_STEPS.map((step, index) => {
				const done = index <= reached;
				const time = times[step];
				return (
					<li
						key={step}
						className="flex min-w-0 flex-col gap-1"
						aria-current={index === reached ? "step" : undefined}
						data-testid="round-step"
						data-done={done ? "yes" : "no"}
					>
						<span
							aria-hidden="true"
							className={`h-1.5 rounded-full ${done ? "bg-accent" : "bg-line"}`}
						/>
						<span
							className={`text-[12px] leading-tight ${done ? "font-semibold text-ink" : "text-ink-muted"}`}
						>
							{t(`table.round.step.${step}`)}
						</span>
						{time === null ? null : (
							<span className="text-[11px] text-ink-muted">{clock(time)}</span>
						)}
					</li>
				);
			})}
		</ol>
	);
}

function Cancel({
	order,
	onCancelled,
}: {
	readonly order: Order;
	readonly onCancelled: (order: Order | null) => void;
}) {
	const { t } = useI18n();
	const { client } = useOrdering();
	const { recover } = useOrderingCustomer();
	const [asking, setAsking] = useState(false);
	const [working, setWorking] = useState(false);
	const [refused, setRefused] = useState(false);
	if (!canCancel(order) && !refused) return null;
	const cancel = () => {
		if (client === null) return;
		setWorking(true);
		client.cancelOrder(order.id).then(
			(answer) => {
				setWorking(false);
				setAsking(false);
				if (answer.state === "cancelled") onCancelled(answer.order);
				else {
					setRefused(true);
					onCancelled(answer.order);
				}
			},
			(error: unknown) => {
				setWorking(false);
				recover(error);
			},
		);
	};
	if (refused)
		return (
			<p
				role="alert"
				className="rounded-card-xl bg-warning-soft px-4 py-3 text-body text-ink"
				data-testid="round-cancel-refused"
			>
				{t("table.round.cancelRefused")}
			</p>
		);
	return asking ? (
		<div
			className="flex flex-col gap-2 rounded-card-xl border-card border-line/60 p-4"
			data-testid="round-cancel-ask"
		>
			<p className="text-body text-ink">{t("table.round.cancelAsk")}</p>
			<button
				type="button"
				className={dangerButton}
				disabled={working}
				onClick={cancel}
				data-testid="round-cancel-confirm"
			>
				{working ? <Spinner /> : null}
				{t("table.round.cancelConfirm")}
			</button>
			<button
				type="button"
				className={secondaryButton}
				disabled={working}
				onClick={() => setAsking(false)}
			>
				{t("table.round.cancelKeep")}
			</button>
		</div>
	) : (
		<button
			type="button"
			className="self-center text-body text-ink underline underline-offset-4"
			onClick={() => setAsking(true)}
			data-testid="round-cancel"
		>
			{t("table.round.cancel")}
		</button>
	);
}

export function RoundScreen() {
	const { t, language } = useI18n();
	const navigate = useNavigate();
	const { id } = useParams();
	const { load, reload, replace } = useRound(id);
	if (load.status === "loading") return <Loading />;
	if (load.status === "missing" || load.status === "failed")
		return (
			<Screen testId="order">
				<p className="text-body text-ink" data-testid="round-missing">
					{t(
						load.status === "missing"
							? "table.round.missing"
							: "customer.error.network",
					)}
				</p>
				{load.status === "failed" ? (
					<button type="button" className={secondaryButton} onClick={reload}>
						{t("customer.retry")}
					</button>
				) : null}
				<Link to="/thuc-don" className={primaryButton}>
					{t("table.round.more")}
				</Link>
			</Screen>
		);
	const { order } = load;
	const state = roundState(order.status);
	const cancelled = state.kind === "cancelled";
	return (
		<Screen testId="order">
			<div className="flex flex-col items-center gap-2 pt-2 text-center">
				<span
					aria-hidden="true"
					className={`flex size-14 items-center justify-center rounded-full text-[26px] font-bold ${cancelled ? "bg-surface-sunken text-ink-muted" : "bg-positive-soft text-positive"}`}
				>
					{cancelled ? "×" : "✓"}
				</span>
				<h1
					className="font-display text-[24px] font-extrabold text-ink"
					data-testid="order-headline"
				>
					{t(cancelled ? "table.round.cancelledTitle" : "table.round.received")}
				</h1>
				<p
					className="text-body text-ink-muted"
					data-testid="order-number"
					data-order-no={order.orderNo ?? ""}
				>
					{order.displayNo === null
						? t("table.round.titlePending")
						: t("table.round.title", { number: order.displayNo })}
					{order.tableLabel === null ? "" : ` · ${order.tableLabel}`}
				</p>
			</div>
			{cancelled ? null : <Steps order={order} />}
			<section
				className="flex flex-col divide-y divide-line/60 rounded-card-xl border-card border-line/60 bg-surface-raised px-4"
				data-testid="order-lines"
			>
				{order.lines.map((line) => {
					const options = line.options
						.map((option) => chosenOptionText(option, language).name)
						.join(" · ");
					return (
						<div
							key={line.lineNo}
							className="flex justify-between gap-3 py-3 text-body text-ink"
						>
							<span className="min-w-0 break-words">
								<span className="font-semibold">{line.quantity} ×</span>{" "}
								{[lineItemName(line, language), lineSizeLabel(line, language)]
									.filter((part) => part !== null)
									.join(" · ")}
								{options === "" ? null : (
									<span className="block text-[13px] text-ink-muted">
										{options}
									</span>
								)}
							</span>
						</div>
					);
				})}
				<div
					className="flex justify-between py-3 font-bold text-ink"
					data-testid="order-total"
					data-total={order.total}
				>
					<span>{t("cart.total")}</span>
					<PriceText amount={order.total} tone="inherit" />
				</div>
			</section>
			{cancelled || order.paymentStatus !== "unpaid" ? null : (
				<p className="text-[13px] text-ink-muted" data-testid="order-payment">
					{t("ordering.payment.status_unpaid")}
				</p>
			)}
			<Cancel
				order={order}
				onCancelled={(next) => (next === null ? reload() : replace(next))}
			/>
			<button
				type="button"
				className={primaryButton}
				onClick={() => navigate("/thuc-don")}
				data-testid="order-more"
			>
				+ {t("table.round.more")}
			</button>
			<Link to="/ban" className={secondaryButton} data-testid="order-tab">
				{t("table.round.tab")}
			</Link>
			<CallStaffButton />
		</Screen>
	);
}
