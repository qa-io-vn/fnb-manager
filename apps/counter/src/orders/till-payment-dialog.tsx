import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { PriceText } from "@fnb/zalo-mini/ui-kit";
import { useState } from "react";
import { changeDue, parseAmount, quickAmounts } from "../lib/cash";
import { RpcError } from "../lib/rpc";
import { useSession } from "../lib/session";
import { Dialog } from "../ui/dialog";
import { BankIcon, CashIcon, ReceiptIcon } from "../ui/icons";
import { button, card, field, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import { recordTillPayment } from "./till-bill";
import { tillPayMethods } from "./till-bill-view";
import type { Order } from "./types";

type Method = "cash" | "transfer" | "card";

/**
 * "Thu tiền" for an order of the iPOS bill step (ADR-079, Design 1 screens 10 and 11): cash or a transfer to the shop's
 * account at the door (a card too at the counter), the order's total as the customer was shown it. The money belongs
 * to the iPOS bill: the dialog says so, needs no shift (it never enters the app's drawer), offers no VietQR (the app's
 * VietQR refuses these orders) and records only that it was taken and how (counter_record_payment, settled at the
 * till). The bill itself was closed on iPOS at once with "Thu khi giao" when it was rung up (the owner's flow): the dialog
 * says only where the money goes (the cash to the cashier for the iPOS drawer, a transfer already in the shop's
 * account), never to pay the bill again.
 */
export function TillPaymentDialog({
	order,
	onClose,
	onPaid,
}: {
	readonly order: Order;
	readonly onClose: () => void;
	readonly onPaid: (order: Order) => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { show } = useToast();
	// the payment names the version seen when the dialog opened
	const [seen] = useState(order);
	const methods = tillPayMethods(order);
	const [method, setMethod] = useState<Method>("cash");
	const [given, setGiven] = useState("");
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const amount = formatVnd(order.total);
	const tendered = parseAmount(given);
	const change =
		tendered === null || given === "" ? null : changeDue(order.total, tendered);
	// cash needs what the customer handed over (the change is said); a transfer or a card is confirmed as it is
	const ready = method !== "cash" || change !== null;
	const billNo = order.till_bill?.bill_no ?? null;

	const submit = async () => {
		setBusy(true);
		setMessage(null);
		try {
			const answer = await recordTillPayment(client, seen, method);
			if (answer.state === "paid") {
				show(t("till.pay.done", { amount }));
				onPaid(answer.order);
				return;
			}
			setMessage(
				t(
					answer.state === "conflict"
						? "order.conflict"
						: `pay.refusal.${answer.refusal ?? "failed"}`,
				),
			);
			if (answer.state === "conflict") onPaid(answer.order);
		} catch (error) {
			setMessage(
				t(
					error instanceof RpcError && error.network
						? "common.network"
						: "pay.refusal.failed",
				),
			);
		} finally {
			setBusy(false);
		}
	};
	const tab = (value: Method) => (
		<button
			key={value}
			type="button"
			role="tab"
			aria-selected={method === value}
			onClick={() => setMethod(value)}
			data-testid={`till-pay-${value}`}
			className={`inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-control px-4 font-bold focus-visible:outline-2 focus-visible:outline-focus ${
				method === value
					? "bg-inverse text-inverse-ink"
					: "bg-surface-sunken text-ink"
			}`}
		>
			{value === "transfer" ? <BankIcon size={20} /> : <CashIcon size={20} />}
			{t(value === "transfer" ? "till.pay.transfer" : `pay.${value}`)}
		</button>
	);
	return (
		<Dialog
			title={t("till.pay.title", {
				amount,
				order: order.display_no ?? "",
			})}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			testId="till-payment-dialog"
			footer={
				<button
					type="button"
					className={`${button.primary} w-full sm:w-auto`}
					disabled={!ready || busy}
					aria-busy={busy}
					onClick={() => void submit()}
					data-testid="till-pay-submit"
				>
					{t(`till.pay.${method}Done`, { amount })}
				</button>
			}
		>
			<div className="flex flex-col gap-4">
				<div role="tablist" aria-label={t("pay.method")} className="flex gap-2">
					{methods.map(tab)}
				</div>
				<div
					className={`${card} flex flex-col gap-2 p-4`}
					data-testid="till-pay-belongs"
				>
					<p className="flex items-center gap-2 font-extrabold">
						<ReceiptIcon size={20} />
						{billNo === null
							? t("till.pay.belongsNoNumber")
							: t("till.pay.belongs", { billNo })}
					</p>
					<ul className="flex flex-col gap-1 text-body">
						<li>• {t("till.pay.notDrawer")}</li>
						<li data-testid="till-pay-at-shop">
							•{" "}
							{t(
								`till.pay.where.${order.type === "delivery" ? "door" : "till"}.${method}`,
							)}
						</li>
						<li data-testid="till-pay-closed">
							•{" "}
							{billNo === null
								? t("till.pay.closedNoNumber")
								: t("till.pay.closed", { bill: `#${billNo}` })}
						</li>
					</ul>
				</div>
				{method === "cash" ? (
					<>
						<label className="flex flex-col gap-1">
							<span className="font-bold">{t("pay.given")}</span>
							<input
								className={`${field} text-2xl font-bold`}
								inputMode="numeric"
								value={given}
								onChange={(event) => setGiven(event.target.value)}
								data-testid="till-pay-given"
								data-autofocus
							/>
						</label>
						<fieldset
							className="flex flex-wrap gap-2"
							aria-label={t("pay.quick")}
						>
							{quickAmounts(order.total).map((each) => (
								<button
									key={each}
									type="button"
									className="min-h-12 rounded-control border-outline border-edge bg-surface-raised px-4 font-bold focus-visible:outline-2 focus-visible:outline-focus"
									onClick={() => setGiven(String(each))}
									data-testid={`till-pay-quick-${each}`}
								>
									{each === order.total ? t("pay.exact") : formatVnd(each)}
								</button>
							))}
						</fieldset>
						<div
							className="rounded-card-xl bg-surface-sunken p-4"
							role="status"
							data-testid="till-pay-change"
						>
							{given === "" ? (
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
				) : (
					<p className="text-body">
						{t(
							method === "transfer"
								? "till.pay.transferLead"
								: "till.pay.cardLead",
						)}
					</p>
				)}
				<p className="text-sm text-ink-muted">{t("till.pay.noShift")}</p>
				{message === null ? null : (
					<PlainNote tone="negative" testId="till-pay-message">
						{message}
					</PlainNote>
				)}
			</div>
		</Dialog>
	);
}
