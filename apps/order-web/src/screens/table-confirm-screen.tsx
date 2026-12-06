import {
	basketSignature,
	cartLineDetails,
	cartLineName,
	FlowBack,
	latestOnly,
	primaryButton,
	requestLines,
	Screen,
	Spinner,
	secondaryButton,
	useMenuPoll,
	useOnline,
	useOrdering,
	useOrderingCustomer,
} from "@fnb/ordering";
import { useI18n } from "@fnb/zalo-mini/i18n";
import type { CartCheck, PlaceRequest } from "@fnb/zalo-mini/ordering";
import { PriceText } from "@fnb/zalo-mini/ui-kit";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { requestFor, spendRequest } from "../basket";
import { type TableRefusalOutcome, tableRefusalOutcome } from "../refusals";
import { useGuest } from "../session/guest-provider";
import { useTabStorage } from "../tab-storage";
import { CallStaffButton } from "../table/call-sheet";
import { useTableLabel } from "../table/use-table-label";

// #/dat-mon in a table build: the round confirmed (2.3 table screen 5). No field to fill: the table is the server's,
// the payment is the table's bill at the end. The basket is priced by the server (customer_check_cart, type table,
// with the table's token); "Đặt món" sends customer_place_order with that total as expected_total and the request made
// once for this basket at this table, kept in the tab (basket.ts): a retry after a lost answer, or a reload, sends the
// same request_id, so the kitchen gets one round. A refusal is shown in words with the staff call on offer; the gate's
// end (gate_expired) asks to scan the table's QR again, the basket kept.

type Check =
	| { readonly status: "checking" }
	| { readonly status: "ready"; readonly check: CartCheck }
	| { readonly status: "failed" };

type Problem =
	| {
			readonly kind: "refused";
			readonly code: string;
			readonly outcome: TableRefusalOutcome;
	  }
	| { readonly kind: "lost" };

export function TableConfirmScreen() {
	const { t, language } = useI18n();
	const navigate = useNavigate();
	const online = useOnline();
	const tab = useTabStorage();
	const guest = useGuest();
	const { recover } = useOrderingCustomer();
	const { client, cart, store, menu, settlePlacement, reloadMenu } =
		useOrdering();
	useMenuPoll();
	const label = useTableLabel();
	const token = guest.table?.token ?? null;
	const [check, setCheck] = useState<Check>({ status: "checking" });
	const [sending, setSending] = useState(false);
	const [problem, setProblem] = useState<Problem | null>(null);
	const problemRef = useRef<HTMLDivElement>(null);
	const checks = useRef(latestOnly());

	const runCheck = useCallback(() => {
		if (
			client === null ||
			store === null ||
			token === null ||
			cart.lines.length === 0
		)
			return;
		const question = checks.current.next();
		setCheck({ status: "checking" });
		client
			.checkCart({
				store,
				type: "table",
				table_token: token,
				lines: requestLines(cart),
			})
			.then(
				(answer) => {
					if (checks.current.latest(question))
						setCheck({ status: "ready", check: answer });
				},
				(error: unknown) => {
					if (!checks.current.latest(question)) return;
					recover(error);
					setCheck({ status: "failed" });
				},
			);
	}, [client, store, token, cart, recover]);
	useEffect(() => {
		runCheck();
	}, [runCheck]);
	useEffect(() => {
		if (problem !== null) problemRef.current?.focus();
	}, [problem]);

	if (cart.lines.length === 0 || store === null)
		return (
			<Screen testId="confirm">
				<FlowBack to="/thuc-don" />
				<p className="text-body text-ink">{t("cart.empty.body")}</p>
			</Screen>
		);

	const checked = check.status === "ready" ? check.check : null;
	const total = checked?.state === "ok" ? checked.total : null;
	const checkRefusal = checked?.state === "refused" ? checked.refusal : null;
	const accepting = checked === null || checked.ordering.accepting;
	const notAccepting = checked?.ordering.reason ?? "ordering_off";
	const shown: Problem | null =
		problem ??
		(token === null
			? {
					kind: "refused",
					code: "gate_expired",
					outcome: tableRefusalOutcome("gate_expired"),
				}
			: checkRefusal !== null
				? {
						kind: "refused",
						code: checkRefusal,
						outcome: tableRefusalOutcome(checkRefusal),
					}
				: !accepting
					? {
							kind: "refused",
							code: notAccepting,
							outcome: tableRefusalOutcome(notAccepting),
						}
					: null);
	const canSend =
		total !== null && online && !sending && accepting && token !== null;

	const send = () => {
		if (client === null || total === null || token === null || sending) return;
		const request: PlaceRequest = requestFor(
			tab,
			basketSignature(cart, {
				store,
				type: "table",
				payment: "counter",
				table: token,
			}),
			(requestId) => ({
				request_id: requestId,
				store,
				type: "table",
				table_token: token,
				lines: requestLines(cart),
				payment: "counter",
				expected_total: total,
				...(menu.status === "ready"
					? { menu_version: menu.data.menuVersion }
					: {}),
			}),
		);
		setSending(true);
		setProblem(null);
		client.placeOrder(request).then(
			(answer) => {
				setSending(false);
				if (answer.state !== "refused" && answer.order !== null) {
					spendRequest(tab);
					settlePlacement(answer);
					navigate(`/don/${answer.order.id}`, { replace: true });
					return;
				}
				const code = answer.refusal ?? "unknown";
				const outcome = tableRefusalOutcome(code);
				// the gate's end keeps the request: after a new scan the same tap sends the same request_id
				if (outcome.action !== "rescan") spendRequest(tab);
				setProblem({ kind: "refused", code, outcome });
				if (outcome.action === "reload_legal") guest.reloadLegal();
				if (outcome.action === "back_to_cart" || code === "price_changed")
					reloadMenu();
				runCheck();
			},
			(error: unknown) => {
				setSending(false);
				recover(error);
				// the answer may be lost after the round was made: the same request goes again on the next tap
				setProblem({ kind: "lost" });
			},
		);
	};

	return (
		<Screen testId="confirm">
			<FlowBack to="/gio-hang" />
			<div className="flex flex-col gap-1">
				<h1 className="font-display text-[24px] font-extrabold text-ink">
					{t("table.confirm.title")}
				</h1>
				{label === null ? null : (
					<p className="text-body text-ink-muted" data-testid="confirm-table">
						{t("table.confirm.for", { table: label })}
					</p>
				)}
			</div>
			<section className="flex flex-col gap-2" data-testid="confirm-lines">
				<h2 className="text-[13px] font-semibold text-ink-muted">
					{t("table.confirm.lines")}
				</h2>
				<ul className="flex flex-col divide-y divide-line/60 rounded-card-xl border-card border-line/60 bg-surface-raised px-4">
					{cart.lines.map((line) => {
						// the size and the chosen options in the cart's own words
						const details = cartLineDetails(line, language);
						return (
							<li
								key={line.key}
								className="flex justify-between gap-3 py-3 text-body text-ink"
								data-testid="confirm-line"
							>
								<span className="flex min-w-0 flex-col gap-0.5 break-words">
									<span>
										<span className="font-semibold">{line.quantity} ×</span>{" "}
										{cartLineName(line, language)}
									</span>
									{details === "" ? null : (
										<span
											className="text-[13px] text-ink-muted"
											data-testid="confirm-line-options"
										>
											{details}
										</span>
									)}
								</span>
							</li>
						);
					})}
				</ul>
			</section>
			{total === null ? null : (
				<div
					className="flex justify-between text-[17px] font-bold text-ink"
					data-testid="confirm-total"
					data-total={total}
				>
					<span>{t("cart.total")}</span>
					<PriceText amount={total} tone="inherit" />
				</div>
			)}
			<div
				className="flex flex-col gap-1 text-[13px] text-ink-muted"
				data-testid="confirm-payment"
			>
				<p className="font-medium text-ink">{t("ordering.payment.line")}</p>
				<p>{t("ordering.payment.confirm_note")}</p>
			</div>
			{shown === null ? null : (
				<ProblemView problem={shown} problemRef={problemRef} />
			)}
			{!online ? (
				<p
					role="status"
					className="rounded-card-xl bg-warning-soft px-4 py-3 text-body text-ink"
					data-testid="confirm-offline"
				>
					{t("table.confirm.offline")}
				</p>
			) : null}
			{check.status === "failed" ? (
				<button
					type="button"
					className={secondaryButton}
					onClick={runCheck}
					data-testid="confirm-recheck"
				>
					{t("customer.retry")}
				</button>
			) : null}
			<button
				type="button"
				className={primaryButton}
				data-action="primary"
				disabled={!canSend}
				onClick={send}
				data-testid="confirm-submit"
			>
				{sending ? <Spinner /> : null}
				{t(sending ? "table.confirm.sending" : "table.confirm.submit")}
			</button>
		</Screen>
	);
}

function ProblemView({
	problem,
	problemRef,
}: {
	readonly problem: Problem;
	readonly problemRef: React.RefObject<HTMLDivElement | null>;
}) {
	const { t } = useI18n();
	const action = problem.kind === "refused" ? problem.outcome.action : "none";
	return (
		<div
			ref={problemRef}
			tabIndex={-1}
			role="alert"
			className="flex flex-col gap-3 rounded-card-xl bg-warning-soft px-4 py-3 outline-none"
			data-testid="confirm-problem"
			data-refusal={problem.kind === "refused" ? problem.code : problem.kind}
		>
			<p className="text-body text-ink">
				{problem.kind === "lost"
					? t("table.confirm.lost")
					: t(problem.outcome.key)}
			</p>
			{action === "rescan" ? (
				<p className="text-[13px] text-ink">{t("table.confirm.rescan")}</p>
			) : null}
			{action === "back_to_cart" ? (
				<Link
					to="/gio-hang"
					className={secondaryButton}
					data-testid="confirm-back-to-cart"
				>
					{t("table.confirm.backToCart")}
				</Link>
			) : null}
			{action === "call_staff" || action === "retry_later" ? (
				<CallStaffButton testId="confirm-call-staff" />
			) : null}
		</div>
	);
}
