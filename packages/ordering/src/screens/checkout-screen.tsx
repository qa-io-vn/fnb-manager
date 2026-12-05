import { RestError } from "@fnb/zalo-mini";
import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	type CartCheck,
	type DeliveryField,
	deliveryProblems,
	deliveryRequest,
	firstProblemField,
	isVoucherRefusal,
	lineItemName,
	lineSizeLabel,
	ORDERING_REASONS,
	type OrderingState,
	type PaymentMethod,
	type PlaceAnswer,
	type VoucherDetail,
} from "@fnb/zalo-mini/ordering";
import { kitButton, PriceText, StickyActionBar } from "@fnb/zalo-mini/ui-kit";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CallShopButton } from "../call-shop";
import { requestLines } from "../cart";
import { offerRequest } from "../cart-offer";
import {
	useOfferRefusalText,
	useOrderingConfig,
	useOrderingCustomer,
} from "../host/host";
import { useLegalPopup } from "../legal/use-legal-popup";
import { fallbackLang } from "../menu-text";
import {
	asksToContactShop,
	chosenZone,
	deliveryAvailable,
	deliveryHoldKey,
	latestOnly,
	orderingFor,
	refusalField,
	refusalLifted,
} from "../modes/delivery/delivery";
import { DeliveryForm, WithPrice } from "../modes/delivery/delivery-form";
import { deliveryMemory } from "../modes/delivery/memory";
import {
	type Fulfilment,
	orderingOpen,
	type PickupChoice,
	paysAtCounter,
	relativeDay,
	slotRefusal,
	takeawayMethods,
	vietnameseWeekday,
} from "../modes/takeaway/takeaway";
import { useOnline } from "../offline";
import {
	deliveryReasonKey,
	refusalBacksToCart,
	refusalKey,
	removedRefusalKey,
} from "../order-view";
import { basketSignature, useMenuPoll, useOrdering } from "../ordering-data";
import {
	ClockIcon,
	FlowBack,
	kicker,
	Notice,
	Panel,
	Problem,
	ScooterIcon,
} from "../parts";
import { methodSelectable } from "../payment-step";
import { usePlatform } from "../platform/context";
import { PRICE_MARK, splitAtPrice } from "../price-mark";
import { clock, isoDateIn, shownDate } from "../time";
import { Loading } from "../ui";
import type { PickupLocationState } from "./pickup-screen";

// C05 Xác nhận đơn (design spec 6.2). The server prices the basket first (customer_check_cart) and the button shows
// its total; "Đặt món" sends customer_place_order with a request_id made once for this basket and this way to pay (not
// for the total or the menu's version the poll may move meanwhile), so a double tap or a retry after a lost answer gives
// one order (criterion 3). Paying at the counter always works; "Ví ZaloPay" and "Chuyển khoản QR" can be chosen only in
// a build with VITE_ONLINE_PAYMENT=on and where the store offers them (its ordering state's payment_methods), otherwise
// they are shown disabled with a note. An order paid online waits for its payment (awaiting_payment) and goes to the
// payment step; the app sends no price.
// Delivery (ADR-078) is offered away from a table: "Giao hàng" with the zone, the address, the receiver, the phone and a
// note (delivery-form), checked field by field before anything is sent, the fee and the zone's minimum from the cart
// check, paid to the shipper ("Trả khi nhận hàng", the counter method), and the published privacy notice's version
// sent with the order; a store that does not deliver, or not now, shows it disabled with "Chưa nhận giao hàng".

type Check =
	| { readonly status: "checking" }
	| { readonly status: "ready"; readonly check: CartCheck }
	| { readonly status: "failed" };

type CheckoutProblem =
	| {
			readonly kind: "refused";
			readonly answer: PlaceAnswer;
			/** the way the refused order was to be paid (payment_not_allowed lifts once the store takes it) */
			readonly payment: PaymentMethod;
	  }
	| {
			readonly kind: "check";
			readonly refusal: string | null;
			/** the words of an item or option gone from the menu (ADR-080), null for another refusal */
			readonly removedKey: string | null;
	  }
	/** C13: the basket's offer did not apply (at the check or at placement); "Bỏ ưu đãi" takes it off */
	| {
			readonly kind: "offer";
			readonly refusal: string;
			readonly detail: VoucherDetail;
	  }
	| { readonly kind: "network" }
	| { readonly kind: "unknown" };

/** What of a polled ordering state decides an order (C14): a change of it checks the basket again. */
export function orderingStateKey(state: OrderingState): string {
	return [
		state.accepting,
		state.reason ?? "",
		state.orderTypes.join(","),
		state.paymentMethods.join(","),
	].join("|");
}

/** A refusal of the basket's offer: a voucher's, or the stamp reward's. */
function offerRefused(refusal: string | null): refusal is string {
	return (
		isVoucherRefusal(refusal) ||
		refusal === "no_reward" ||
		refusal === "reward_not_applicable"
	);
}

const METHODS: readonly {
	readonly method: PaymentMethod;
	readonly title: string;
	readonly sub: string;
}[] = [
	{
		method: "zalo_checkout",
		title: "checkout.wallet",
		sub: "checkout.walletSub",
	},
	{ method: "vietqr", title: "checkout.transfer", sub: "checkout.transferSub" },
	{
		method: "counter",
		title: "checkout.counter",
		sub: "checkout.counterSubTable",
	},
];

/** The pick-up row of C05: "Hôm nay · 15:00", "Ngày mai · 07:30", or "Càng sớm có thể". */
function pickupRow(
	t: (
		key: string,
		params?: Readonly<Record<string, string | number>>,
	) => string,
	pickup: PickupChoice,
	now: number,
): string {
	if (pickup.kind === "asap") return t("checkout.pickupAsap");
	const time = clock(pickup.at);
	const date = isoDateIn(Date.parse(pickup.at));
	switch (relativeDay(date, now)) {
		case "today":
			return t("checkout.pickupRowToday", { time });
		case "tomorrow":
			return t("checkout.pickupRowTomorrow", { time });
		default:
			return t("checkout.pickupRowLater", {
				day: `${vietnameseWeekday(date)}, ${shownDate(date).slice(0, 5)}`,
				time,
			});
	}
}

/** The basket's offer refused at the check or at placement, with "Bỏ ưu đãi" to go on without it. */
function OfferProblem({
	refusal,
	detail,
	onRemove,
}: {
	readonly refusal: string;
	readonly detail: VoucherDetail;
	readonly onRemove: () => void;
}) {
	const { t } = useI18n();
	const refusalText = useOfferRefusalText();
	const words = refusalText(refusal, detail, t);
	const [before, after] = splitAtPrice(words.text);
	return (
		<Problem testId="checkout-problem" data={{ problem: refusal }}>
			<span className="block">
				{before}
				{after !== null && words.price !== null ? (
					<>
						<PriceText amount={words.price} tone="inherit" />
						{after}
					</>
				) : null}
			</span>
			<button
				type="button"
				className={`${kitButton.secondary} mt-3 w-full`}
				onClick={onRemove}
				data-testid="checkout-offer-remove"
			>
				{t("cart.offerRemove")}
			</button>
		</Problem>
	);
}

function lostAnswer(error: unknown): boolean {
	return (
		error instanceof RestError && (error.status === 0 || error.status >= 500)
	);
}

export function CheckoutScreen() {
	const { t, language } = useI18n();
	const { onlinePayments } = useOrderingConfig();
	const { storage } = usePlatform();
	const navigate = useNavigate();
	const online = useOnline();
	const { recover, home, session, reloadHome } = useOrderingCustomer();
	const {
		client,
		cart,
		store,
		table,
		menu,
		placement,
		settlePlacement,
		reloadMenu,
		fulfilment,
		takeaway,
		setFulfilment,
		pickup,
		offer,
		setOffer,
		deliveryDraft,
		setDeliveryDraft,
		deliverySave,
		setDeliverySave,
		login,
	} = useOrdering();
	// C14: the menu's version poll runs on C05 too, so a store that opens, pauses or stops delivering while the customer
	// confirms is seen within seconds (and the basket checked again, below)
	useMenuPoll();
	const forTakeaway = fulfilment === "takeaway";
	const forDelivery = fulfilment === "delivery";
	const zones = menu.status === "ready" ? menu.data.delivery.zones : [];
	const zone = chosenZone(zones, deliveryDraft.zone);
	const zoneId = zone?.id ?? null;
	const policyVersion =
		home.status === "ready" ? home.data.legal.policyVersion : null;
	const [tried, setTried] = useState(false);
	const [left, setLeft] = useState<ReadonlySet<DeliveryField>>(() => new Set());
	const [refusedField, setRefusedField] = useState<{
		readonly field: DeliveryField;
		readonly message: string;
	} | null>(null);
	const fieldRefs = useRef<Partial<Record<DeliveryField, HTMLElement | null>>>(
		{},
	);
	const fieldRef = useCallback(
		(field: DeliveryField) => (element: HTMLElement | null) => {
			fieldRefs.current[field] = element;
		},
		[],
	);
	// the receiver starts as the Zalo name when the customer shared it, once, and only into an empty field
	const displayName = session?.customer.displayName ?? null;
	const prefilled = useRef(false);
	useEffect(() => {
		if (!forDelivery || prefilled.current || displayName === null) return;
		prefilled.current = true;
		if (deliveryDraft.receiverName === "")
			setDeliveryDraft({ ...deliveryDraft, receiverName: displayName });
	}, [forDelivery, displayName, deliveryDraft, setDeliveryDraft]);
	const storeAddress = menu.status === "ready" ? menu.data.store.address : null;
	const { open, popup } = useLegalPopup();
	const [check, setCheck] = useState<Check>({ status: "checking" });
	const [chosen, setChosen] = useState<PaymentMethod>("counter");
	const [sending, setSending] = useState(false);
	const [problem, setProblem] = useState<CheckoutProblem | null>(null);
	const problemRef = useRef<HTMLDivElement>(null);
	const paymentId = useId();
	const tableToken = table?.state === "ok" ? table.token : null;
	const menuVersion = menu.status === "ready" ? menu.data.menuVersion : null;

	// only the last check asked counts: an answer that comes back after a newer question (another zone) is dropped
	const checks = useRef(latestOnly());
	// the refusal of a check the menu was read again for: reading the menu again hands the basket back, which asks the
	// check again; the same refusal then reads the menu no more, so an item gone at checkout (sold out, archived or
	// hidden, ADR-080) is checked twice, not in a loop
	const reloadedFor = useRef<string | null>(null);
	const runCheck = useCallback(() => {
		if (client === null || store === null || cart.lines.length === 0) return;
		const question = checks.current.next();
		setCheck({ status: "checking" });
		client
			.checkCart({
				store,
				type: fulfilment,
				...(tableToken === null || fulfilment !== "table"
					? {}
					: { table_token: tableToken }),
				lines: requestLines(cart),
				...offerRequest(offer),
				// a delivery's zone prices its fee and decides its minimum (asked again when the zone changes)
				...(fulfilment === "delivery" ? { delivery: { zone: zoneId } } : {}),
			})
			.then(
				(answer) => {
					if (!checks.current.latest(question)) return;
					setCheck({ status: "ready", check: answer });
					if (answer.state === "refused") {
						setProblem({
							kind: "check",
							refusal: answer.refusal,
							removedKey: removedRefusalKey(
								answer.refusal,
								answer.removedItems,
								answer.removedOptions,
							),
						});
						const refused = JSON.stringify([
							answer.refusal,
							answer.unavailableItems,
							answer.removedItems ?? [],
							answer.removedOptions ?? [],
							answer.badLines,
						]);
						if (reloadedFor.current !== refused) {
							reloadedFor.current = refused;
							reloadMenu();
						}
						return;
					}
					reloadedFor.current = null;
					// a zone switched off since the menu was read: the menu is read again with the zones left
					if (answer.delivery?.state === "zone_not_served") reloadMenu();
					// the store takes this order again (it opened, a pause ended, the way to pay is back, C14): a refusal it
					// gave for its state no longer holds, so its words and "Gọi cho quán" leave as "Đặt món" turns on
					setProblem((previous) =>
						(previous?.kind === "refused" &&
							refusalLifted(
								previous.answer.refusal,
								answer.ordering,
								previous.payment,
							)) ||
						(previous?.kind === "check" &&
							refusalLifted(previous.refusal, answer.ordering, null))
							? null
							: previous,
					);
					const asked =
						offer === null
							? null
							: offer.kind === "voucher"
								? answer.voucher
								: answer.reward;
					if (offer !== null && asked !== "applied")
						setProblem({
							kind: "offer",
							refusal: asked ?? "other",
							detail: answer.voucherDetail,
						});
				},
				(error: unknown) => {
					if (!checks.current.latest(question)) return;
					recover(error);
					setCheck({ status: "failed" });
				},
			);
	}, [
		client,
		store,
		cart,
		tableToken,
		fulfilment,
		recover,
		reloadMenu,
		offer,
		zoneId,
	]);

	useEffect(() => {
		runCheck();
	}, [runCheck]);

	// the store's state as the poll last read it: when it changes (opened, paused, delivery or the counter method taken
	// off), the basket is checked again, so the check's state, which decides "Đặt món", is never older than the poll's
	const polledState =
		menu.status === "ready" ? orderingStateKey(menu.data.ordering) : null;
	const seenState = useRef(polledState);
	useEffect(() => {
		const before = seenState.current;
		if (before === polledState) return;
		seenState.current = polledState;
		if (before !== null && polledState !== null) runCheck();
	}, [polledState, runCheck]);

	// a refusal about one delivery field moves the focus to that field; any other to the problem
	useEffect(() => {
		if (problem === null) return;
		const field =
			problem.kind === "refused" ? refusalField(problem.answer.refusal) : null;
		const target = field === null ? null : (fieldRefs.current[field] ?? null);
		if (target !== null) target.focus();
		else problemRef.current?.focus();
	}, [problem]);

	if (cart.lines.length === 0 || store === null) {
		return (
			<section className="flex flex-col gap-4 px-4 py-4" data-testid="checkout">
				<FlowBack to="/gio-hang" />
				<p className="text-body text-ink">{t("cart.empty.body")}</p>
			</section>
		);
	}

	const total =
		check.status === "ready" && check.check.state === "ok"
			? check.check.total
			: null;
	// the ways the store offers now: the cart check's answer, else the menu's (both carry the ordering state)
	const offered =
		check.status === "ready"
			? check.check.ordering.paymentMethods
			: menu.status === "ready"
				? menu.data.ordering.paymentMethods
				: [];
	// a store of the iPOS bill step (ADR-079) is paid at the counter: a takeaway there is paid when it is picked up
	const atCounter = paysAtCounter(
		check.status === "ready"
			? check.check.ordering
			: menu.status === "ready"
				? menu.data.ordering
				: {},
	);
	// a takeaway is prepaid elsewhere: only the online ways, the first one the store offers chosen unless the customer
	// chose; at a store of the step the counter only
	const ways = METHODS.filter(
		({ method: way }) =>
			!forTakeaway || takeawayMethods([way], atCounter).length > 0,
	);
	const firstTakeaway =
		takeawayMethods(offered, atCounter).find((way) =>
			methodSelectable(way, offered, onlinePayments),
		) ?? null;
	// a way that stops being offered falls back to the counter (to the first online way for a takeaway); a delivery is
	// paid to the shipper, which the server records as the counter's
	const method: PaymentMethod | null = forDelivery
		? "counter"
		: forTakeaway
			? !atCounter &&
				chosen !== "counter" &&
				methodSelectable(chosen, offered, onlinePayments)
				? chosen
				: firstTakeaway
			: methodSelectable(chosen, offered, onlinePayments)
				? chosen
				: "counter";
	// delivery's own ordering state: the check's for a delivery basket, else the menu's
	// delivery is paid at the door: a store without the counter method offers none
	const deliveryOffered =
		menu.status === "ready" &&
		deliveryAvailable(menu.data) &&
		(check.status !== "ready" ||
			check.check.ordering.paymentMethods.includes("counter"));
	const deliveryOrdering =
		forDelivery && check.status === "ready"
			? check.check.ordering
			: menu.status === "ready"
				? orderingFor(menu.data, "delivery")
				: null;
	const deliveryAccepting =
		deliveryOffered && deliveryOrdering?.accepting === true;
	const deliveryHold =
		deliveryOrdering === null
			? null
			: deliveryHoldKey(deliveryOrdering, deliveryOffered);
	const ordering =
		check.status === "ready"
			? check.check.ordering
			: menu.status === "ready"
				? orderingFor(menu.data, fulfilment)
				: null;
	// a closed store takes a takeaway booked for a slot of its next opening, never "Càng sớm"
	const orderable =
		ordering === null ||
		(forTakeaway
			? orderingOpen(ordering, "takeaway", onlinePayments) &&
				(ordering.accepting || pickup?.kind === "slot")
			: forDelivery
				? deliveryAccepting
				: ordering.accepting);
	const checkedDelivery =
		check.status === "ready" ? check.check.delivery : null;
	// the zone's minimum and a zone no longer served block the order; a zone not chosen yet is a field to fill
	const zoneBlocks =
		checkedDelivery?.state === "below_minimum" ||
		checkedDelivery?.state === "zone_not_served";
	const deliveryInput = { ...deliveryDraft, zone: zoneId };
	const fieldProblems = forDelivery ? deliveryProblems(deliveryInput) : {};
	const shownProblems = Object.fromEntries(
		Object.entries(fieldProblems).filter(
			([field]) =>
				tried || (field !== "zone" && left.has(field as DeliveryField)),
		),
	) as typeof fieldProblems;
	const canSend =
		total !== null &&
		problem?.kind !== "offer" &&
		method !== null &&
		online &&
		!sending &&
		orderable &&
		(forDelivery
			? policyVersion !== null && !zoneBlocks
			: forTakeaway
				? pickup !== null
				: tableToken !== null);

	const send = () => {
		if (client === null || total === null || method === null || sending) return;
		if (forTakeaway ? pickup === null : !forDelivery && tableToken === null)
			return;
		if (forDelivery) {
			// every field says what is wrong before anything is sent; the first one takes the focus
			const first = firstProblemField(fieldProblems);
			if (first !== null) {
				setTried(true);
				requestAnimationFrame(() => fieldRefs.current[first]?.focus());
				return;
			}
			if (policyVersion === null) return;
		}
		const delivery =
			forDelivery && policyVersion !== null
				? deliveryRequest(deliveryInput, policyVersion)
				: null;
		const pickupAt =
			forTakeaway && pickup?.kind === "slot" ? pickup.at : undefined;
		// The basket's identity: what the customer chose, never what the server read for it. The total and the menu's
		// version move with the poll (a sold-out toggle or a pause elsewhere on the menu moves the version); with them in
		// it, a tap after a lost answer would make a new request_id and a second order. The request made before is sent
		// again as it was (its expected_total and menu_version too): the server replays the order it made, or answers
		// price_changed when the total is stale, and the tap after that makes a new request.
		const request = placement(
			basketSignature(cart, {
				store,
				type: fulfilment,
				table: fulfilment === "table" ? tableToken : null,
				pickup: pickupAt ?? null,
				payment: method,
				offer:
					offer === null
						? null
						: offer.kind === "voucher"
							? offer.voucherId
							: "reward",
				// another address or receiver is another request
				delivery,
			}),
			(requestId) => ({
				request_id: requestId,
				store,
				type: fulfilment,
				...(fulfilment !== "table" || tableToken === null
					? {}
					: { table_token: tableToken }),
				...(pickupAt === undefined ? {} : { pickup_at: pickupAt }),
				lines: requestLines(cart),
				payment: method,
				expected_total: total,
				...(menuVersion === null ? {} : { menu_version: menuVersion }),
				...offerRequest(offer),
				...(delivery === null ? {} : { delivery }),
			}),
		);
		setSending(true);
		setProblem(null);
		setRefusedField(null);
		client.placeOrder(request).then(
			(answer) => {
				setSending(false);
				settlePlacement(answer);
				if (answer.state !== "refused" && answer.order !== null) {
					// the details start the next delivery filled in (kept on this phone only)
					// only when the customer ticked "Lưu thông tin giao cho lần sau", for this login
					if (delivery !== null && deliverySave)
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
					// an order paid online waits for its payment: the payment step opens it
					navigate(
						answer.order.status === "awaiting_payment"
							? `/tra-tien/${answer.order.id}`
							: `/don/${answer.order.id}`,
						{ replace: true },
					);
					return;
				}
				// the time the customer chose filled, passed or is closed: back to C17 to choose another (frame 3)
				if (forTakeaway && slotRefusal(answer.refusal)) {
					const state: PickupLocationState = {
						problem: answer.refusal as NonNullable<
							PickupLocationState["problem"]
						>,
						at: answer.pickupAt ?? pickupAt ?? null,
					};
					navigate("/gio-lay", { state });
					return;
				}
				if (offerRefused(answer.refusal)) {
					setProblem({
						kind: "offer",
						refusal: answer.refusal,
						detail: answer.voucherDetail,
					});
					return;
				}
				setProblem({ kind: "refused", answer, payment: method });
				// a refusal about one field marks that field with the refusal's words (and takes the focus)
				const field = refusalField(answer.refusal);
				if (forDelivery && field !== null)
					setRefusedField({ field, message: t(refusalKey(answer.refusal)) });
				// a newer privacy notice: the app reads it, and the next tap sends its version
				if (answer.refusal === "policy_outdated") reloadHome();
				if (
					answer.refusal === "price_changed" ||
					answer.refusal === "zone_not_served" ||
					refusalBacksToCart(answer.refusal)
				)
					reloadMenu();
				// a store that stopped taking this order (paused, closed, busy…) is checked again, so the screen says so
				if (
					answer.refusal === "price_changed" ||
					answer.refusal === "below_minimum" ||
					answer.refusal === "zone_not_served" ||
					answer.ordering !== null
				)
					runCheck();
			},
			(error: unknown) => {
				setSending(false);
				recover(error);
				// the answer may be lost after the order was made: the same request goes again on the next tap
				setProblem(
					lostAnswer(error) ? { kind: "network" } : { kind: "unknown" },
				);
			},
		);
	};

	const refusal =
		problem?.kind === "refused"
			? problem.answer.refusal
			: problem?.kind === "check"
				? problem.refusal
				: null;
	// a delivery held by the store's state reads in delivery's words (not "gọi món tại quầy")
	const refusalWords = (code: string | null): string =>
		forDelivery &&
		code !== null &&
		(ORDERING_REASONS as readonly string[]).includes(code)
			? deliveryReasonKey(code)
			: forDelivery && code === "payment_not_allowed"
				? "checkout.deliveryPayNotAllowed"
				: refusalKey(code);
	// an item or option gone from the menu since the basket was filled reads as removed, not sold out (ADR-080)
	const removedKey =
		problem?.kind === "refused"
			? removedRefusalKey(
					problem.answer.refusal,
					problem.answer.removedItems,
					problem.answer.removedOptions,
				)
			: problem?.kind === "check"
				? problem.removedKey
				: null;
	const minimum =
		problem?.kind === "refused" && problem.answer.refusal === "below_minimum"
			? problem.answer.minOrder
			: null;
	const seated = table?.state === "ok";
	// delivery is offered away from a table (a table's order is served at the table)
	const modes: readonly Fulfilment[] = [
		...(seated ? (["table"] as const) : []),
		"takeaway",
		...(table === null ? (["delivery"] as const) : []),
	];
	const deliveryOff = (
		<p
			className="text-[13px] text-ink"
			data-testid="fulfilment-delivery-off"
			data-reason={deliveryOrdering?.reason ?? ""}
		>
			{t("checkout.deliveryOff")}
			{deliveryHold === null ? null : ` · ${t(deliveryHold)}`}
		</p>
	);

	return (
		<>
			<section className="flex flex-col gap-5 px-4 py-4" data-testid="checkout">
				<FlowBack to="/gio-hang" />
				<h1 className="text-xl font-bold text-ink">{t("checkout.title")}</h1>
				{problem?.kind === "offer" ? (
					<div ref={problemRef} tabIndex={-1} className="outline-none">
						<OfferProblem
							refusal={problem.refusal}
							detail={problem.detail}
							onRemove={() => {
								setOffer(null);
								setProblem(null);
							}}
						/>
					</div>
				) : problem === null ? null : (
					<div ref={problemRef} tabIndex={-1} className="outline-none">
						<Problem
							testId="checkout-problem"
							data={{
								problem:
									problem.kind === "refused" || problem.kind === "check"
										? (refusal ?? "unknown")
										: problem.kind,
							}}
						>
							<span className="block">
								{problem.kind === "network"
									? t("order.problem.network")
									: t(removedKey ?? refusalWords(refusal))}
							</span>
							{minimum === null ? null : (
								<span
									className="mt-1 block font-bold"
									data-testid="checkout-minimum"
								>
									<WithPrice
										text={t("checkout.minimumLine", { amount: PRICE_MARK })}
										amount={minimum}
									/>
								</span>
							)}
							{problem.kind === "refused" &&
							problem.answer.refusal === "price_changed" &&
							problem.answer.total !== null ? (
								<span
									className="mt-1 block font-bold"
									data-testid="checkout-new-total"
								>
									{t("checkout.newTotal")}:{" "}
									<PriceText amount={problem.answer.total} tone="inherit" />
								</span>
							) : null}
							{forDelivery && asksToContactShop(refusal) ? (
								<CallShopButton
									className="mt-3 w-full"
									testId="checkout-call-shop"
								/>
							) : null}
							{refusalBacksToCart(refusal) ||
							refusal === "table_unknown" ||
							refusal === "below_minimum" ? (
								<button
									type="button"
									className={`${kitButton.secondary} mt-3 w-full`}
									onClick={() => navigate("/gio-hang")}
									data-testid="checkout-back-to-cart"
								>
									{t("checkout.backToCart")}
								</button>
							) : null}
						</Problem>
					</div>
				)}
				<fieldset
					className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
					data-testid="fulfilment"
					data-mode={fulfilment}
				>
					<legend className={`${kicker} pb-2`}>
						{t("checkout.fulfilment")}
					</legend>
					{takeaway ? (
						<Panel>
							<div className="flex flex-wrap gap-2">
								{modes.map((mode: Fulfilment) => {
									const selected = mode === fulfilment;
									// "Giao hàng" cannot be chosen while the store does not deliver, or not now
									const off = mode === "delivery" && !deliveryAccepting;
									return (
										<label
											key={mode}
											className={`relative inline-flex min-h-12 items-center gap-1.5 rounded-full border-field px-4 text-[15px] font-bold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus ${selected ? "border-ink bg-ink text-surface-raised" : off ? "border-line bg-surface-sunken text-ink-muted" : "border-line-strong bg-surface-raised text-ink"}`}
											data-testid={`fulfilment-${mode}`}
											data-selected={selected}
											data-disabled={off}
										>
											<input
												type="radio"
												name={`${paymentId}-fulfilment`}
												value={mode}
												checked={selected}
												disabled={sending || (off && !selected)}
												aria-describedby={
													mode === "delivery" && off
														? `${paymentId}-delivery-off`
														: undefined
												}
												onChange={() => setFulfilment(mode)}
												className="absolute inset-0 m-0 size-full cursor-pointer appearance-none rounded-full opacity-0 disabled:cursor-default"
											/>
											{mode === "delivery" ? <ScooterIcon /> : null}
											{mode === "table" && table?.state === "ok"
												? t("checkout.table", { table: table.label })
												: mode === "delivery"
													? t("checkout.delivery")
													: t("checkout.takeaway")}
										</label>
									);
								})}
							</div>
							{fulfilment === "table" ? (
								<p className="text-[13px] text-ink-muted">
									{t("checkout.tableSub")}
								</p>
							) : forDelivery ? (
								<p className="text-[13px] text-ink-muted">
									{t("checkout.deliverySub")}
								</p>
							) : null}
							{table === null && !deliveryAccepting ? (
								<div id={`${paymentId}-delivery-off`}>{deliveryOff}</div>
							) : null}
						</Panel>
					) : forDelivery ? (
						<Panel>
							<div className="flex items-center gap-3">
								<span aria-hidden="true" className="text-highlight">
									<ScooterIcon />
								</span>
								<div className="flex min-w-0 flex-col">
									<p
										className="text-[15px] font-bold text-ink"
										data-testid="fulfilment-delivery"
									>
										{t("checkout.delivery")}
									</p>
									<p className="text-[13px] text-ink-muted">
										{t("checkout.deliverySub")}
									</p>
								</div>
							</div>
							{deliveryAccepting ? null : deliveryOff}
						</Panel>
					) : (
						<Panel>
							<p
								className="text-[15px] font-bold text-ink"
								data-testid="fulfilment-table"
							>
								{table?.state === "ok"
									? t("checkout.table", { table: table.label })
									: t("cart.noTable")}
							</p>
							<p className="text-[13px] text-ink-muted">
								{table?.state === "ok"
									? t("checkout.tableSub")
									: t("cart.noTableSub")}
							</p>
						</Panel>
					)}
				</fieldset>
				{forDelivery ? (
					<DeliveryForm
						zones={zones}
						zone={zone}
						draft={deliveryDraft}
						onChange={(next) => {
							setDeliveryDraft(next);
							setRefusedField(null);
						}}
						onBlur={(field) =>
							setLeft((known) =>
								known.has(field) ? known : new Set([...known, field]),
							)
						}
						problems={shownProblems}
						refused={refusedField}
						subtotal={
							check.status === "ready" && check.check.subtotal !== null
								? check.check.subtotal
								: null
						}
						disabled={sending}
						policyMissing={home.status === "ready" && policyVersion === null}
						fieldRef={fieldRef}
						onPrivacy={() => open("privacy_notice")}
						save={deliverySave}
						onSave={setDeliverySave}
					/>
				) : null}
				{forTakeaway ? (
					<section
						className="flex flex-col gap-2"
						aria-labelledby={`${paymentId}-pickup`}
					>
						<h2 id={`${paymentId}-pickup`} className={kicker}>
							{t("checkout.pickup")}
						</h2>
						<Panel testId="checkout-pickup">
							<div className="flex items-center gap-3">
								<span
									aria-hidden="true"
									className="flex size-10 shrink-0 items-center justify-center rounded-card-xl bg-surface-sunken text-highlight"
								>
									<ClockIcon />
								</span>
								<div className="flex min-w-0 flex-1 flex-col">
									<p
										className="text-[15px] font-bold text-ink"
										data-testid="checkout-pickup-when"
										data-kind={pickup?.kind ?? "none"}
									>
										{pickup === null
											? t("checkout.pickupNone")
											: pickupRow(t, pickup, Date.now())}
									</p>
									<p className="text-[13px] text-ink-muted">
										{storeAddress === null
											? t("checkout.pickupWhereShort")
											: t("checkout.pickupWhere", { address: storeAddress })}
									</p>
								</div>
								<button
									type="button"
									className={`${kitButton.quiet} shrink-0`}
									onClick={() => navigate("/gio-lay")}
									aria-label={
										pickup === null
											? undefined
											: t("checkout.pickupChangeLabel")
									}
									data-testid="checkout-pickup-change"
								>
									{pickup === null
										? t("checkout.pickupChoose")
										: t("checkout.pickupChange")}
								</button>
							</div>
							{pickup === null ? (
								<p
									className="text-[13px] text-ink"
									data-testid="checkout-pickup-needed"
								>
									{t("checkout.pickupNeeded")}
								</p>
							) : null}
						</Panel>
					</section>
				) : null}
				{forDelivery ? (
					<section
						className="flex flex-col gap-2"
						aria-labelledby={`${paymentId}-delivery-pay`}
					>
						<h2 id={`${paymentId}-delivery-pay`} className={kicker}>
							{t("checkout.payment")}
						</h2>
						<div
							className="flex min-h-16 flex-col gap-0.5 rounded-card border-field border-accent bg-surface-raised p-4"
							data-testid="checkout-delivery-pay"
							data-method="counter"
						>
							<span className="text-[15px] font-bold text-ink">
								{t("checkout.deliveryPay")}
							</span>
							<span className="text-[13px] text-ink-muted">
								{t("checkout.deliveryPaySub")}
							</span>
						</div>
					</section>
				) : (
					<fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
						<legend className={`${kicker} pb-2`}>
							{t("checkout.payment")}
						</legend>
						{ways.map(({ method: way, title, sub }) => {
							const ready = methodSelectable(way, offered, onlinePayments);
							const selected = way === method;
							const id = `${paymentId}-${way}`;
							return (
								<label
									key={way}
									htmlFor={id}
									className={`relative flex min-h-16 items-start gap-3 rounded-card border-field p-4 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus ${ready ? `cursor-pointer bg-surface-raised ${selected ? "border-accent" : "border-line-strong"}` : "border-line bg-surface-sunken"}`}
									data-testid="payment-method"
									data-method={way}
									data-ready={ready}
									data-selected={selected}
								>
									<input
										id={id}
										type="radio"
										name="payment"
										value={way}
										checked={selected}
										disabled={!ready || sending}
										onChange={() => setChosen(way)}
										aria-describedby={ready ? undefined : `${id}-note`}
										className="absolute inset-0 m-0 size-full cursor-pointer appearance-none rounded-card opacity-0 disabled:cursor-default"
									/>
									<span
										aria-hidden="true"
										className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border-2 ${selected ? "border-accent" : "border-line-strong"}`}
									>
										{selected ? (
											<span className="size-3 rounded-full bg-accent" />
										) : null}
									</span>
									<span className="flex min-w-0 flex-col gap-0.5">
										<span className="text-[15px] font-bold text-ink">
											{t(title)}
										</span>
										<span className="text-[13px] text-ink-muted">
											{t(
												way === "counter" && forTakeaway
													? "checkout.counterSubTakeaway"
													: sub,
											)}
										</span>
										{ready ? null : (
											<span
												id={`${id}-note`}
												className="text-[13px] text-ink"
												data-testid="payment-not-ready"
											>
												{t("checkout.notReady")}
											</span>
										)}
									</span>
								</label>
							);
						})}
						{forTakeaway && atCounter ? (
							<p
								className="rounded-card bg-surface-sunken px-4 py-3 text-[13px] text-ink"
								data-testid="checkout-takeaway-at-counter"
							>
								{t("checkout.takeawayAtCounter")}
							</p>
						) : forTakeaway ? (
							<p
								className="rounded-card bg-surface-sunken px-4 py-3 text-[13px] text-ink"
								data-testid="checkout-takeaway-prepaid"
							>
								{t("checkout.takeawayPrepaid")}
							</p>
						) : null}
					</fieldset>
				)}
				{forDelivery &&
				checkedDelivery?.state === "below_minimum" &&
				checkedDelivery.minOrder !== null ? (
					<div className="flex flex-col gap-2">
						<Notice testId="checkout-below-minimum">
							<WithPrice
								text={t("checkout.belowMinimum", {
									zone: checkedDelivery.zone?.name ?? "",
									amount: PRICE_MARK,
								})}
								amount={checkedDelivery.minOrder}
							/>
						</Notice>
						<button
							type="button"
							className={`${kitButton.secondary} w-full`}
							onClick={() => navigate("/thuc-don")}
							data-testid="checkout-add-more"
						>
							{t("checkout.addMore")}
						</button>
					</div>
				) : null}
				{forDelivery && checkedDelivery?.state === "zone_not_served" ? (
					<Problem testId="checkout-zone-gone">
						{t("order.problem.zone_not_served")}
					</Problem>
				) : null}
				<Panel testId="checkout-lines">
					<h2 className={kicker}>{t("checkout.lines")}</h2>
					{check.status === "checking" ? (
						<Loading label={t("checkout.checking")} />
					) : check.status === "failed" ? (
						<p role="alert" className="text-body text-ink">
							{t("customer.error.network")}
						</p>
					) : (
						<ul className="flex flex-col gap-2">
							{check.check.lines.map((line) => (
								<li
									key={line.lineNo}
									className="flex items-start justify-between gap-3 text-body text-ink"
									data-testid="checkout-line"
								>
									<span className="min-w-0">
										<span
											lang={fallbackLang(line.itemNameEn, language)}
											data-testid="checkout-line-name"
										>
											{lineItemName(line, language)}
										</span>
										{lineSizeLabel(line, language) === null
											? ""
											: ` (${lineSizeLabel(line, language)})`}{" "}
										×{line.quantity}
										{line.note === null ? null : (
											<span className="block text-[13px] text-ink-muted break-words">
												{line.note}
											</span>
										)}
									</span>
									<PriceText amount={line.lineTotal} tone="ink" />
								</li>
							))}
						</ul>
					)}
					{check.status === "ready" &&
					check.check.offer !== null &&
					check.check.discountAmount > 0 ? (
						<div
							className="flex items-center justify-between gap-3 text-body text-ink"
							data-testid="checkout-offer"
						>
							<span>
								{check.check.offer.kind === "voucher"
									? t("cart.offer", { name: check.check.offer.name ?? "" })
									: t("cart.offerReward", {
											name: check.check.offer.name ?? "",
										})}
							</span>
							<PriceText
								amount={-check.check.discountAmount}
								kind="delta"
								tone="ink"
								testId="checkout-discount"
							/>
						</div>
					) : null}
					{forDelivery &&
					check.status === "ready" &&
					check.check.state === "ok" ? (
						<div
							className="flex items-center justify-between gap-3 text-body text-ink"
							data-testid="checkout-delivery-fee"
							data-free={
								checkedDelivery?.zone != null && check.check.deliveryFee === 0
							}
						>
							<span>{t("checkout.deliveryFee")}</span>
							{checkedDelivery?.zone == null ? (
								<span className="text-[13px] text-ink-muted">
									{t("checkout.deliveryFeeNoZone")}
								</span>
							) : check.check.deliveryFee === 0 ? (
								<span className="font-bold">{t("checkout.zoneFree")}</span>
							) : (
								<PriceText
									amount={check.check.deliveryFee}
									tone="ink"
									testId="checkout-fee"
								/>
							)}
						</div>
					) : null}
					{total === null ? null : (
						<div className="flex items-center justify-between border-t border-dashed border-line pt-3">
							<span className="text-[19px] font-bold text-ink">
								{t("cart.total")}
							</span>
							<PriceText amount={total} size="lead" testId="checkout-total" />
						</div>
					)}
				</Panel>
				<p
					className="text-xs leading-relaxed text-ink-muted"
					data-testid="checkout-terms"
				>
					{t("checkout.terms")}{" "}
					<button
						type="button"
						className={`${kitButton.quiet} -my-2 px-1 text-xs`}
						onClick={() => open("mini_app_terms")}
					>
						{t("checkout.termsOpen")}
					</button>
				</p>
				{!online ? (
					<p className="text-body text-ink" data-testid="cart-offline">
						{t("cart.offline")}
					</p>
				) : null}
			</section>
			<StickyActionBar testId="checkout-bar">
				<button
					type="button"
					className={`${kitButton.primary} flex-1`}
					disabled={!canSend}
					aria-busy={sending}
					onClick={send}
					data-testid="checkout-submit"
				>
					{sending ? (
						t("checkout.sending")
					) : (
						<>
							{t(
								forTakeaway && !atCounter
									? "checkout.submitTakeaway"
									: "checkout.submit",
							)}
							{total === null ? null : (
								<>
									<span aria-hidden="true">·</span>
									<PriceText amount={total} tone="inherit" />
								</>
							)}
						</>
					)}
				</button>
			</StickyActionBar>
			{popup}
		</>
	);
}
