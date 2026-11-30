import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { PriceText } from "@fnb/zalo-mini/ui-kit";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { changeDue, parseAmount, quickAmounts } from "../lib/cash";
import { RpcError } from "../lib/rpc";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { onShiftAt } from "../shift/api";
import { useShift } from "../shift/shift-context";
import { Dialog } from "../ui/dialog";
import { button, field, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import { recordPayment } from "./api";
import { useBoardOffersVietQr } from "./board-context";
import { TillPaymentDialog } from "./till-payment-dialog";
import type { Order } from "./types";
import { VietQrPanel } from "./vietqr-panel";

type Method = "cash" | "card" | "vietqr";

/**
 * "Thu tiền": an order of the iPOS bill step (ADR-079) takes its money for iPOS (TillPaymentDialog: no shift, never the
 * drawer, no VietQR); any other order the native till's way.
 */
export function PaymentDialog(props: {
	readonly order: Order;
	readonly onClose: () => void;
	readonly onPaid: (order: Order) => void;
}) {
	return props.order.till_bill_required === true ? (
		<TillPaymentDialog {...props} />
	) : (
		<NativePaymentDialog {...props} />
	);
}

/**
 * "Thu tiền" (Q01 frames 4 and the card tab): cash with the amount given and the change, or a card taken on the
 * separate terminal and confirmed here. The server records the full total; the client never sends a price. Cash needs
 * the cashier's open shift, because the drawer count compares with the cash they recorded. Where the store takes a
 * VietQR (its ordering state lists it), a third tab shows the order's QR and waits for the bank: the server marks the
 * order paid when the transfer arrives, and nothing is recorded by hand.
 */
function NativePaymentDialog({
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
	const { current, refresh } = useShift();
	const { store } = useStore();
	const navigate = useNavigate();
	// the payment names the version seen when the dialog opened
	const [seen] = useState(order);
	const { show } = useToast();
	const [method, setMethod] = useState<Method>("cash");
	const [given, setGiven] = useState("");
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	// the provider answered provider_off: the tab goes for this dialog, whatever the last board said
	const [qrOff, setQrOff] = useState(false);
	const offersQr = useBoardOffersVietQr() && !qrOff;
	const tendered = parseAmount(given);
	const change =
		tendered === null || given === "" ? null : changeDue(order.total, tendered);
	// cash and card are taken only by a person on shift at this store (the database's shift_required; Q01-I8, Q02)
	const onShift = onShiftAt(current, store.id);
	const [shiftRefused, setShiftRefused] = useState(false);
	const needsShift = method !== "vietqr" && (!onShift || shiftRefused);
	const ready = !needsShift && (method === "card" || change !== null);
	const goToShift = () => {
		onClose();
		navigate("/ca");
	};
	const submit = async () => {
		if (method === "vietqr") return;
		setBusy(true);
		setMessage(null);
		try {
			const answer = await recordPayment(client, seen, method);
			if (answer.state === "paid") {
				show(t("pay.done", { amount: formatVnd(order.total) }));
				onPaid(answer.order);
				return;
			}
			if (answer.refusal === "shift_required") {
				// the shift closed elsewhere (another device, a manager): say so and read the shift again
				setShiftRefused(true);
				void refresh();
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
						: "common.failed",
				),
			);
		} finally {
			setBusy(false);
		}
	};
	const tab = (value: Method) => (
		<button
			type="button"
			role="tab"
			aria-selected={method === value}
			onClick={() => setMethod(value)}
			data-testid={`pay-${value}`}
			className={`min-h-12 flex-1 rounded-control px-4 font-bold focus-visible:outline-2 focus-visible:outline-focus ${
				method === value
					? "bg-inverse text-inverse-ink"
					: "bg-surface-sunken text-ink"
			}`}
		>
			{t(`pay.${value}`)}
		</button>
	);
	return (
		<Dialog
			title={t("pay.title", { amount: formatVnd(order.total) })}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			testId="payment-dialog"
			footer={
				method === "vietqr" ? (
					<button
						type="button"
						className={`${button.secondary} w-full sm:w-auto`}
						onClick={onClose}
						data-testid="pay-qr-close"
					>
						{t("pay.qr.close")}
					</button>
				) : (
					<button
						type="button"
						className={`${button.primary} w-full sm:w-auto`}
						disabled={!ready || busy}
						onClick={() => void submit()}
						data-testid="pay-submit"
					>
						{method === "cash"
							? t("pay.cashDone", { amount: formatVnd(order.total) })
							: t("pay.cardDone", { amount: formatVnd(order.total) })}
					</button>
				)
			}
		>
			<div className="flex flex-col gap-4">
				<div role="tablist" aria-label={t("pay.method")} className="flex gap-2">
					{tab("cash")}
					{tab("card")}
					{offersQr ? tab("vietqr") : null}
				</div>
				{qrOff ? (
					<PlainNote tone="warning" testId="pay-qr-off">
						{t("pay.qr.off")}
					</PlainNote>
				) : null}
				{needsShift ? (
					<div
						className="flex flex-wrap items-center gap-3 rounded-card-xl bg-warning-soft px-4 py-3"
						role="alert"
						data-testid="pay-need-shift"
					>
						<p className="min-w-0 flex-1 text-body text-ink">
							{t(shiftRefused ? "pay.refusal.shift_required" : "pay.needShift")}
						</p>
						<button
							type="button"
							className={button.secondary}
							onClick={goToShift}
							data-testid="pay-go-shift"
						>
							{t("pay.goToShift")}
						</button>
					</div>
				) : null}
				{method === "vietqr" ? (
					<VietQrPanel
						order={seen}
						onPaid={(paid) => {
							show(t("pay.done", { amount: formatVnd(paid.total) }));
							onPaid(paid);
						}}
						onUnavailable={() => {
							setQrOff(true);
							setMethod("cash");
						}}
					/>
				) : method === "cash" ? (
					<>
						<label className="flex flex-col gap-1">
							<span className="font-bold">{t("pay.given")}</span>
							<input
								className={`${field} text-2xl font-bold`}
								inputMode="numeric"
								value={given}
								onChange={(event) => setGiven(event.target.value)}
								data-testid="pay-given"
								data-autofocus
							/>
						</label>
						<fieldset
							className="flex flex-wrap gap-2"
							aria-label={t("pay.quick")}
						>
							{quickAmounts(order.total).map((amount) => (
								<button
									key={amount}
									type="button"
									className="min-h-12 rounded-control border-outline border-edge bg-surface-raised px-4 font-bold focus-visible:outline-2 focus-visible:outline-focus"
									onClick={() => setGiven(String(amount))}
									data-testid={`pay-quick-${amount}`}
								>
									{amount === order.total ? t("pay.exact") : formatVnd(amount)}
								</button>
							))}
						</fieldset>
						<div
							className="rounded-card-xl bg-surface-sunken p-4"
							role="status"
							data-testid="pay-change"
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
					<p className="text-body">{t("pay.cardLead")}</p>
				)}
				{message === null || shiftRefused ? null : (
					<PlainNote tone="negative" testId="pay-message">
						{message}
					</PlainNote>
				)}
			</div>
		</Dialog>
	);
}
