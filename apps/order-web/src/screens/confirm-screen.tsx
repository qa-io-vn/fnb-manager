import {
	basketSignature,
	CallShopButton,
	chosenZone,
	deliveryMemory,
	FlowBack,
	latestOnly,
	primaryButton,
	refusalField,
	requestLines,
	Screen,
	Spinner,
	secondaryButton,
	useMenuPoll,
	useOnline,
	useOrdering,
	useOrderingCustomer,
	usePlatform,
	useShopPhone,
} from "@fnb/ordering";
import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	type CartCheck,
	deliveryProblems,
	deliveryRequest,
	firstProblemField,
	lineItemName,
	lineSizeLabel,
	type PlaceRequest,
} from "@fnb/zalo-mini/ordering";
import { PriceText } from "@fnb/zalo-mini/ui-kit";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { requestFor, spendRequest } from "../basket";
import {
	type RefusalOutcome,
	refusalOffersContact,
	refusalOutcome,
} from "../refusals";
import { useGuest } from "../session/guest-provider";
import { ShopContact } from "../shop-contact";
import type { ShopHours } from "../shop-hours";
import { useTabStorage } from "../tab-storage";
import type { DetailsLocationState } from "./details-screen";

// #/xac-nhan: the delivery confirmed (design proposal 2.3, mockups "confirm"). The basket is priced by the server with
// the zone (customer_check_cart), so the fee and the zone's minimum are the shop's; "Đặt giao hàng" sends
// customer_place_order with the request made once for this basket and these details, kept in the tab (basket.ts): a
// retry after a lost answer, a reload, or a tap after the gate was passed again sends the same request_id, so the shop
// gets one order. Each refusal is shown in words with one next step (refusals.ts); gate_expired passes the gate again
// with the session as proof and keeps the request for the next tap. A refusal that sends the guest to the shop also
// shows the brand's contact when it gave one (webOrdering.contact; shop-contact.tsx), beside "Gọi cho quán".

type Check =
	| { readonly status: "checking" }
	| { readonly status: "ready"; readonly check: CartCheck }
	| { readonly status: "failed" };

type Problem =
	| {
			readonly kind: "refused";
			readonly code: string;
			readonly outcome: RefusalOutcome;
	  }
	| { readonly kind: "lost" }
	| { readonly kind: "regating" }
	| { readonly kind: "regated" };

export function ConfirmScreen() {
	const { t, language } = useI18n();
	const navigate = useNavigate();
	const online = useOnline();
	const tab = useTabStorage();
	const { storage } = usePlatform();
	const guest = useGuest();
	const { recover } = useOrderingCustomer();
	const {
		client,
		cart,
		store,
		menu,
		deliveryDraft,
		deliverySave,
		login,
		settlePlacement,
		reloadMenu,
	} = useOrdering();
	useMenuPoll();
	const zones = menu.status === "ready" ? menu.data.delivery.zones : [];
	const zone = chosenZone(zones, deliveryDraft.zone);
	const input = { ...deliveryDraft, zone: zone?.id ?? null };
	const detailsMissing = firstProblemField(deliveryProblems(input)) !== null;
	const policyVersion =
		guest.legal.status === "ready" ? guest.legal.data.policyVersion : null;
	const [check, setCheck] = useState<Check>({ status: "checking" });
	const [sending, setSending] = useState(false);
	const [problem, setProblem] = useState<Problem | null>(null);
	const problemRef = useRef<HTMLDivElement>(null);
	const checks = useRef(latestOnly());
	const zoneId = zone?.id ?? null;

	const runCheck = useCallback(() => {
		if (client === null || store === null || cart.lines.length === 0) return;
		const question = checks.current.next();
		setCheck({ status: "checking" });
		client
			.checkCart({
				store,
				type: "delivery",
				lines: requestLines(cart),
				delivery: { zone: zoneId },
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
	}, [client, store, cart, zoneId, recover]);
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
	if (detailsMissing)
		return (
			<Screen testId="confirm">
				<FlowBack to="/dat-mon" />
				<Link
					to="/dat-mon"
					className={primaryButton}
					data-testid="confirm-to-details"
				>
					{t("web.confirm.editDetails")}
				</Link>
			</Screen>
		);

	const checked = check.status === "ready" ? check.check : null;
	const total = checked?.state === "ok" ? checked.total : null;
	const belowMinimum = checked?.delivery?.state === "below_minimum";
	const checkRefusal = checked?.state === "refused" ? checked.refusal : null;
	const accepting = checked === null || checked.ordering.accepting;
	const shownProblem: Problem | null =
		problem ??
		(belowMinimum
			? {
					kind: "refused",
					code: "below_minimum",
					outcome: refusalOutcome("below_minimum"),
				}
			: checkRefusal !== null
				? {
						kind: "refused",
						code: checkRefusal,
						outcome: refusalOutcome(checkRefusal),
					}
				: !accepting
					? {
							kind: "refused",
							code: checked?.ordering.reason ?? "ordering_off",
							outcome: refusalOutcome(
								checked?.ordering.reason ?? "ordering_off",
							),
						}
					: null);
	const canSend =
		total !== null &&
		online &&
		!sending &&
		policyVersion !== null &&
		!belowMinimum &&
		accepting &&
		problem?.kind !== "regating";

	const send = () => {
		if (client === null || total === null || policyVersion === null || sending)
			return;
		const delivery = deliveryRequest(input, policyVersion);
		const request: PlaceRequest = requestFor(
			tab,
			basketSignature(cart, {
				store,
				type: "delivery",
				payment: "counter",
				delivery,
			}),
			(requestId) => ({
				request_id: requestId,
				store,
				type: "delivery",
				lines: requestLines(cart),
				payment: "counter",
				expected_total: total,
				...(menu.status === "ready"
					? { menu_version: menu.data.menuVersion }
					: {}),
				delivery,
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
					if (deliverySave)
						deliveryMemory(storage).remember(
							{
								zone: delivery.zone,
								address: delivery.address ?? "",
								receiverName: delivery.receiver_name ?? "",
								receiverPhone: deliveryDraft.receiverPhone.trim(),
								note: delivery.note ?? "",
							},
							login,
						);
					navigate(`/don/${answer.order.id}`, { replace: true });
					return;
				}
				const code = answer.refusal ?? "unknown";
				const outcome = refusalOutcome(code);
				if (outcome.action === "regate") {
					// the gate's 12 hours are over: pass it again with the session as proof; the request is kept, so the
					// next tap sends the same request_id
					setProblem({ kind: "regating" });
					void guest
						.regate()
						.then((open) =>
							setProblem(
								open ? { kind: "regated" } : { kind: "refused", code, outcome },
							),
						);
					return;
				}
				spendRequest(tab);
				setProblem({ kind: "refused", code, outcome });
				if (outcome.action === "reload_legal") guest.reloadLegal();
				if (outcome.action === "back_to_cart" || code === "price_changed")
					reloadMenu();
				runCheck();
			},
			(error: unknown) => {
				setSending(false);
				recover(error);
				// the answer may be lost after the order was made: the same request goes again on the next tap
				setProblem({ kind: "lost" });
			},
		);
	};

	const subtotal = checked?.subtotal ?? null;
	const fee = checked?.deliveryFee ?? null;
	return (
		<Screen testId="confirm">
			<FlowBack to="/dat-mon" />
			<h1 className="text-[20px] font-semibold text-ink">
				{t("web.confirm.title")}
			</h1>
			<section
				className="flex flex-col gap-1 rounded-card-xl border-card border-line/60 bg-surface-raised px-4 py-3"
				data-testid="confirm-address"
			>
				<div className="flex items-center justify-between gap-3">
					<h2 className="text-[13px] font-semibold text-ink-muted">
						{t("web.confirm.deliverTo")}
					</h2>
					<Link
						to="/dat-mon"
						className="text-body text-ink underline underline-offset-4"
						data-testid="confirm-edit"
					>
						{t("web.confirm.edit")}
					</Link>
				</div>
				<p className="break-words text-body text-ink">
					{deliveryDraft.address}
				</p>
				<p className="text-body text-ink-muted">
					{deliveryDraft.receiverName} · {deliveryDraft.receiverPhone}
				</p>
				{zone === null ? null : (
					<p className="text-[13px] text-ink-muted">{zone.name}</p>
				)}
			</section>
			<section className="flex flex-col gap-2" data-testid="confirm-lines">
				<h2 className="text-[13px] font-semibold text-ink-muted">
					{t("web.confirm.lines")}
				</h2>
				<ul className="flex flex-col gap-1">
					{cart.lines.map((line) => (
						<li
							key={line.key}
							className="flex justify-between gap-3 text-body text-ink"
						>
							<span className="min-w-0 break-words">
								{line.quantity} ×{" "}
								{[lineItemName(line, language), lineSizeLabel(line, language)]
									.filter((part) => part !== null)
									.join(" · ")}
							</span>
						</li>
					))}
				</ul>
			</section>
			<dl
				className="flex flex-col gap-1 text-body"
				data-testid="confirm-totals"
			>
				{subtotal === null ? null : (
					<div className="flex justify-between">
						<dt className="text-ink-muted">{t("cart.subtotal")}</dt>
						<dd>
							<PriceText amount={subtotal} tone="inherit" />
						</dd>
					</div>
				)}
				{fee === null ? null : (
					<div
						className="flex justify-between"
						data-testid="confirm-fee"
						data-fee={fee}
					>
						<dt className="text-ink-muted">{t("web.confirm.fee")}</dt>
						<dd>
							{fee === 0 ? (
								t("web.cart.free")
							) : (
								<PriceText amount={fee} tone="inherit" />
							)}
						</dd>
					</div>
				)}
				{total === null ? null : (
					<div
						className="flex justify-between font-semibold"
						data-testid="confirm-total"
						data-total={total}
					>
						<dt>{t("cart.total")}</dt>
						<dd>
							<PriceText amount={total} tone="inherit" />
						</dd>
					</div>
				)}
			</dl>
			<div
				className="flex flex-col gap-1 text-[13px] text-ink-muted"
				data-testid="confirm-payment"
			>
				<p className="font-medium text-ink">{t("ordering.payment.line")}</p>
				<p>{t("ordering.payment.confirm_note")}</p>
			</div>
			{shownProblem === null ? null : (
				<ProblemView
					problem={shownProblem}
					problemRef={problemRef}
					hours={accepting ? null : (checked?.ordering ?? null)}
				/>
			)}
			{!online ? (
				<p
					role="status"
					className="rounded-card-xl bg-warning-soft px-4 py-3 text-body text-ink"
					data-testid="confirm-offline"
				>
					{t("web.confirm.offline")}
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
				{t(sending ? "web.confirm.sending" : "web.confirm.submit")}
			</button>
		</Screen>
	);
}

function ProblemView({
	problem,
	problemRef,
	hours,
}: {
	readonly problem: Problem;
	readonly problemRef: React.RefObject<HTMLDivElement | null>;
	/** the store's hours while the check says it takes no order now */
	readonly hours: ShopHours | null;
}) {
	const { t } = useI18n();
	const navigate = useNavigate();
	const storePhone = useShopPhone();
	const text =
		problem.kind === "lost"
			? t("web.confirm.lost")
			: problem.kind === "regating"
				? t("web.confirm.regating")
				: problem.kind === "regated"
					? t("web.confirm.regated")
					: t(problem.outcome.key);
	const action = problem.kind === "refused" ? problem.outcome.action : "none";
	const callShop = action === "call_shop" || action === "retry_later";
	return (
		<div
			ref={problemRef}
			tabIndex={-1}
			role="alert"
			className="flex flex-col gap-3 rounded-card-xl bg-warning-soft px-4 py-3 outline-none"
			data-testid="confirm-problem"
			data-refusal={problem.kind === "refused" ? problem.code : problem.kind}
		>
			<p className="text-body text-ink">{text}</p>
			{callShop ? <CallShopButton testId="confirm-call-shop" /> : null}
			{action === "back_to_cart" ? (
				<button
					type="button"
					className={secondaryButton}
					onClick={() => navigate("/gio-hang")}
					data-testid="confirm-back-to-cart"
				>
					{t("web.confirm.backToCart")}
				</button>
			) : null}
			{action === "edit_details" && problem.kind === "refused" ? (
				<button
					type="button"
					className={secondaryButton}
					onClick={() => {
						const field = refusalField(problem.code);
						const state: DetailsLocationState =
							field === null ? {} : { refused: { field, message: text } };
						navigate("/dat-mon", { state });
					}}
					data-testid="confirm-edit-details"
				>
					{t("web.confirm.editDetails")}
				</button>
			) : null}
			{action === "view_orders" ? (
				<Link
					to="/don-hang"
					className={secondaryButton}
					data-testid="confirm-view-orders"
				>
					{t("web.confirm.viewOrder")}
				</Link>
			) : null}
			{problem.kind === "refused" && refusalOffersContact(problem.code) ? (
				// the store's own number ("Gọi cho quán") stays the one to call where the store set one
				<ShopContact
					hours={hours}
					phone={!(callShop && storePhone !== null)}
					tone="secondary"
				/>
			) : null}
		</div>
	);
}
