import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { PriceText } from "@fnb/zalo-mini/ui-kit";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { changeDue, parseAmount, quickAmounts } from "../lib/cash";
import { RpcError, rpc } from "../lib/rpc";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { useBoardOffersVietQr } from "../orders/board-context";
import { StatusLabel, WebTag } from "../orders/order-bits";
import { VietQrPanel } from "../orders/vietqr-panel";
import { usePrinter } from "../print/printer";
import { onShiftAt } from "../shift/api";
import { useShift } from "../shift/shift-context";
import { Dialog } from "../ui/dialog";
import { button, field, Loading, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import {
	notPayableReason,
	payableIds,
	type SettleAnswer,
	type SettleMethod,
	settleKey,
	settlePayments,
	splitParts,
	type TableBill,
	toggleRound,
	totalOf,
} from "./table-bill";

type Method = SettleMethod | "vietqr";

/**
 * "Tính tiền bàn" (design proposal 2.4): every open round of the table, from each phone and from the counter, ticked
 * when the counter can take its money; untick rounds to take only some, or split the chosen ones into two payments by
 * rounds ("Chia 2 lần trả"). One printed bill for the chosen rounds; cash with the change, a card, or for a single round
 * the store's VietQR. The request id stays the same while the request does, so a retry after a lost answer replays.
 */
export function TableBillDialog({
	tableId,
	label,
	onClose,
	onSettled,
}: {
	readonly tableId: string;
	readonly label: string;
	readonly onClose: () => void;
	readonly onSettled: () => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { store } = useStore();
	const { current, refresh } = useShift();
	const { show } = useToast();
	const printer = usePrinter();
	const navigate = useNavigate();
	const offersQr = useBoardOffersVietQr();
	const [chosen, setChosen] = useState<Set<string> | null>(null);
	const [split, setSplit] = useState(false);
	const [second, setSecond] = useState<Set<string>>(new Set());
	const [methods, setMethods] = useState<[Method, Method]>(["cash", "cash"]);
	const [given, setGiven] = useState<[string, string]>(["", ""]);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [shiftRefused, setShiftRefused] = useState(false);
	const request = useRef<{ key: string; id: string } | null>(null);
	const bill = useQuery({
		queryKey: ["table-bill", store.id, tableId],
		queryFn: () =>
			rpc<TableBill>(client, "counter_table_bill", {
				p_store: store.id,
				p_table: tableId,
			}),
		refetchInterval: 5_000,
	});
	const data = bill.data;
	// the rounds ticked: every payable one until staff change it; a round that stopped being payable drops out
	const ticked = new Set(
		data === undefined
			? []
			: [...(chosen ?? payableIds(data))].filter((id) =>
					data.orders.some((order) => order.id === id && order.payable),
				),
	);
	const parts =
		data === undefined
			? { first: [], second: [] }
			: splitParts(data, ticked, split ? second : new Set());
	const amounts: [number, number] =
		data === undefined
			? [0, 0]
			: split
				? [totalOf(data, parts.first), totalOf(data, parts.second)]
				: [totalOf(data, ticked), 0];
	// VietQR is one order's QR (the bank pays one order): offered for a single round and no split
	const qrRound =
		!split && offersQr && ticked.size === 1 ? [...ticked][0] : undefined;
	const qrOrder = data?.orders.find((order) => order.id === qrRound);
	const method0: Method =
		methods[0] === "vietqr" && qrOrder === undefined ? "cash" : methods[0];
	const settleMethod = (method: Method): SettleMethod =>
		method === "vietqr" ? "cash" : method;
	const usedMethods: [SettleMethod, SettleMethod] = [
		settleMethod(method0),
		settleMethod(methods[1]),
	];
	const onShift =
		onShiftAt(current, store.id) && data?.shift_open !== false && !shiftRefused;
	const cashOk = (index: 0 | 1) =>
		usedMethods[index] !== "cash" ||
		(given[index] !== "" &&
			changeDue(amounts[index], parseAmount(given[index]) ?? -1) !== null);
	const settle =
		data === undefined
			? null
			: settlePayments(
					data,
					ticked,
					split
						? {
								second,
								methods: usedMethods,
							}
						: null,
					usedMethods[0],
				);
	const ready =
		settle !== null &&
		method0 !== "vietqr" &&
		onShift &&
		cashOk(0) &&
		(!split || cashOk(1));
	const pick = (id: string) => {
		if (data === undefined) return;
		setChosen(toggleRound(data, ticked, id));
		setMessage(null);
	};
	const moveRound = (id: string) => {
		const next = new Set(second);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		setSecond(next);
	};
	const submit = async () => {
		if (data === undefined || settle === null) return;
		// the same request keeps its id, so a retry after a lost answer is answered by the first settlement
		const key = settleKey(data.table.id, settle);
		if (request.current?.key !== key)
			request.current = { key, id: crypto.randomUUID() };
		setBusy(true);
		setMessage(null);
		try {
			const answer = await rpc<SettleAnswer>(client, "counter_settle_table", {
				p_store: store.id,
				p_table: data.table.id,
				p_orders: settle.orders,
				p_payments: settle.payments,
				p_request_id: request.current.id,
			});
			if (answer.state === "settled") {
				request.current = null;
				show(
					t("tableBill.done", {
						amount: formatVnd(answer.total),
						table: data.table.label,
					}),
				);
				onSettled();
				return;
			}
			if (answer.refusal === "shift_required") {
				setShiftRefused(true);
				void refresh();
			}
			// something changed under the dialog (paid on another tablet, cancelled): read the bill again
			request.current = null;
			setChosen(null);
			await bill.refetch();
			setMessage(
				t(`tableBill.refusal.${answer.refusal}`, {
					no: answer.order_no ?? "",
				}),
			);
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
	const methodTabs = (index: 0 | 1) => {
		const current = index === 0 ? method0 : methods[1];
		const choices: Method[] =
			index === 0 && qrOrder !== undefined
				? ["cash", "card", "vietqr"]
				: ["cash", "card"];
		return (
			<div role="tablist" aria-label={t("pay.method")} className="flex gap-2">
				{choices.map((value) => (
					<button
						key={value}
						type="button"
						role="tab"
						aria-selected={current === value}
						onClick={() => {
							const next: [Method, Method] = [...methods];
							next[index] = value;
							setMethods(next);
						}}
						data-testid={`bill-pay-${index + 1}-${value}`}
						className={`min-h-12 flex-1 rounded-control px-4 font-bold focus-visible:outline-2 focus-visible:outline-focus ${
							current === value
								? "bg-inverse text-inverse-ink"
								: "bg-surface-sunken text-ink"
						}`}
					>
						{t(`pay.${value}`)}
					</button>
				))}
			</div>
		);
	};
	const cashBox = (index: 0 | 1) => {
		const amount = amounts[index];
		const tendered = parseAmount(given[index]);
		const change =
			tendered === null || given[index] === ""
				? null
				: changeDue(amount, tendered);
		const setOne = (value: string) => {
			const next: [string, string] = [...given];
			next[index] = value;
			setGiven(next);
		};
		return (
			<>
				<label className="flex flex-col gap-1">
					<span className="font-bold">{t("pay.given")}</span>
					<input
						className={`${field} text-2xl font-bold`}
						inputMode="numeric"
						value={given[index]}
						onChange={(event) => setOne(event.target.value)}
						data-testid={`bill-given-${index + 1}`}
					/>
				</label>
				{amount > 0 ? (
					<fieldset
						className="flex flex-wrap gap-2"
						aria-label={t("pay.quick")}
					>
						{quickAmounts(amount).map((value) => (
							<button
								key={value}
								type="button"
								className="min-h-12 rounded-control border-outline border-edge bg-surface-raised px-4 font-bold focus-visible:outline-2 focus-visible:outline-focus"
								onClick={() => setOne(String(value))}
								data-testid={`bill-quick-${index + 1}-${value}`}
							>
								{value === amount ? t("pay.exact") : formatVnd(value)}
							</button>
						))}
					</fieldset>
				) : null}
				<div
					className="rounded-card-xl bg-surface-sunken p-3"
					role="status"
					data-testid={`bill-change-${index + 1}`}
				>
					{given[index] === "" ? (
						<p className="text-ink-muted">{t("pay.enterGiven")}</p>
					) : change === null ? (
						<p className="font-bold">{t("pay.notEnough")}</p>
					) : (
						<p className="flex items-baseline justify-between gap-3">
							<span className="font-bold">{t("pay.change")}</span>
							<PriceText amount={change} size="lead" tone="ink" />
						</p>
					)}
				</div>
			</>
		);
	};
	const paymentBlock = (index: 0 | 1) => (
		<section
			className="flex flex-col gap-3 rounded-card-xl border-outline border-edge p-4"
			data-testid={`bill-payment-${index + 1}`}
		>
			<p className="flex items-baseline justify-between gap-3 font-bold">
				<span>
					{split
						? t("tableBill.paymentN", { n: index + 1 })
						: t("tableBill.toPay")}
				</span>
				<PriceText amount={amounts[index]} size="lead" tone="ink" />
			</p>
			{methodTabs(index)}
			{(index === 0 ? method0 : methods[1]) === "cash" ? cashBox(index) : null}
			{index === 0 && method0 === "vietqr" && qrOrder !== undefined ? (
				<VietQrPanel
					order={qrOrder}
					onPaid={(paid) => {
						show(t("pay.done", { amount: formatVnd(paid.total) }));
						onSettled();
					}}
					onUnavailable={() => setMethods(["cash", methods[1]])}
				/>
			) : null}
		</section>
	);
	return (
		<Dialog
			title={t("tableBill.title", { table: label })}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			size="lg"
			testId="table-bill-dialog"
			footer={
				<div className="flex w-full flex-wrap justify-end gap-2">
					<button
						type="button"
						className={button.secondary}
						disabled={data === undefined || ticked.size === 0}
						onClick={() =>
							data === undefined
								? undefined
								: void printer.printTableBill(data, [...ticked])
						}
						data-testid="bill-print"
					>
						{t("tableBill.print")}
					</button>
					<button
						type="button"
						className={button.primary}
						disabled={!ready || busy}
						onClick={() => void submit()}
						data-testid="bill-settle"
					>
						{t("tableBill.settle", {
							amount: formatVnd(amounts[0] + amounts[1]),
						})}
					</button>
				</div>
			}
		>
			{data === undefined ? (
				bill.isError ? (
					<PlainNote tone="negative">{t("common.failed")}</PlainNote>
				) : (
					<Loading label={t("app.loading")} />
				)
			) : (
				<div className="flex flex-col gap-4">
					{data.orders.length === 0 ? (
						<PlainNote testId="bill-empty">{t("tableBill.empty")}</PlainNote>
					) : (
						<ul className="flex flex-col gap-2" data-testid="bill-rounds">
							{data.orders.map((order) => {
								const why = notPayableReason(order);
								const inSecond = split && second.has(order.id);
								return (
									<li
										key={order.id}
										className="flex flex-wrap items-center gap-3 rounded-card-xl bg-surface-sunken p-3"
										data-testid="bill-round"
										data-order={order.display_no ?? ""}
									>
										<label className="flex min-h-12 min-w-0 flex-1 items-center gap-3">
											<input
												type="checkbox"
												className="size-6"
												checked={ticked.has(order.id)}
												disabled={why !== null}
												onChange={() => pick(order.id)}
												data-testid="bill-round-pick"
											/>
											<span className="flex min-w-0 flex-col">
												<span className="flex flex-wrap items-center gap-2 font-bold">
													{order.display_no}
													<WebTag order={order} />
													<StatusLabel order={order} />
												</span>
												<span className="truncate text-sm text-ink-muted">
													{order.lines
														.map(
															(line) => `${line.quantity}× ${line.item_name}`,
														)
														.join(", ")}
												</span>
												{why === null ? null : (
													<span className="text-sm font-bold">
														{t(`tableBill.not.${why}`)}
													</span>
												)}
											</span>
										</label>
										<PriceText amount={order.total} size="list" tone="ink" />
										{split && ticked.has(order.id) ? (
											<button
												type="button"
												className={button.secondary}
												onClick={() => moveRound(order.id)}
												data-testid="bill-round-move"
											>
												{t("tableBill.inPayment", { n: inSecond ? 2 : 1 })}
											</button>
										) : null}
									</li>
								);
							})}
						</ul>
					)}
					{data.paid > 0 ? (
						<p
							className="text-sm text-ink-muted"
							data-testid="bill-paid-before"
						>
							{t("tableBill.paidBefore", { amount: formatVnd(data.paid) })}
						</p>
					) : null}
					{ticked.size > 1 ? (
						<label className="flex min-h-12 items-center gap-3 font-bold">
							<input
								type="checkbox"
								className="size-6"
								checked={split}
								onChange={(event) => {
									setSplit(event.target.checked);
									setSecond(new Set());
								}}
								data-testid="bill-split"
							/>
							{t("tableBill.split")}
						</label>
					) : null}
					{split && settle === null ? (
						<PlainNote tone="warning" testId="bill-split-hint">
							{t("tableBill.splitHint")}
						</PlainNote>
					) : null}
					{!onShift && method0 !== "vietqr" ? (
						<div
							className="flex flex-wrap items-center gap-3 rounded-card-xl bg-warning-soft px-4 py-3"
							role="alert"
							data-testid="bill-need-shift"
						>
							<p className="min-w-0 flex-1 text-body text-ink">
								{t(
									shiftRefused ? "pay.refusal.shift_required" : "pay.needShift",
								)}
							</p>
							<button
								type="button"
								className={button.secondary}
								onClick={() => {
									onClose();
									navigate("/ca");
								}}
							>
								{t("pay.goToShift")}
							</button>
						</div>
					) : null}
					{ticked.size > 0 ? (
						<div className="grid gap-3 md:grid-cols-2">
							{paymentBlock(0)}
							{split ? paymentBlock(1) : null}
						</div>
					) : null}
					{message === null ? null : (
						<PlainNote tone="negative" testId="bill-message">
							{message}
						</PlainNote>
					)}
				</div>
			)}
		</Dialog>
	);
}
