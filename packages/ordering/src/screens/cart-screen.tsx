import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	type CartCheck,
	MAX_LINE_QUANTITY,
	type OptionGroup,
	pickText,
} from "@fnb/zalo-mini/ordering";
import {
	kitButton,
	PriceText,
	Stepper,
	StickyActionBar,
} from "@fnb/zalo-mini/ui-kit";
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
	type CartLine,
	cartLineDetails,
	cartLineName,
	cartSubtotal,
	choiceNeeded,
	lineTotal,
	requestLines,
	unavailableLines,
} from "../cart";
import { type CartOffer, offerRequest } from "../cart-offer";
import {
	useOfferRefusalText,
	useOrderingConfig,
	useOrderingCustomer,
	useOrderingSlots,
} from "../host/host";
import { fallbackLang } from "../menu-text";
import { orderingFor } from "../modes/delivery/delivery";
import { orderingOpen, pickupWords } from "../modes/takeaway/takeaway";
import { useOnline } from "../offline";
import { deliveryReasonKey } from "../order-view";
import { useMenuPoll, useOrdering } from "../ordering-data";
import {
	BagIcon,
	FlowBack,
	MenuIcon,
	Notice,
	Panel,
	PlusIcon,
	Problem,
	ScooterIcon,
	TableIcon,
} from "../parts";
import { splitAtPrice } from "../price-mark";
import type { ReorderReport } from "../reorder";
import { ReorderReportNotice } from "../reorder-report";
import { useTableScan } from "../states";

// C04 Giỏ của bạn and C10 Giỏ trống (design spec 6.2). The basket shows the lines with the menu's prices, flags a line
// whose item just sold out (the version poll, criterion 2) and refuses to go on until it is removed, flags a line that
// lacks a required choice (a basket "Đặt lại" filled, C14) until it is chosen on the item screen, and goes on to the
// confirmation only with a table the server named (or as a takeaway, C17), a shop that takes orders (or books a
// takeaway for its next opening) and a network. Arriving from "Đặt lại", it says first what could not be added. A
// line whose item left the app's menu (archived, hidden from the app, a size removed; ADR-080) says so, not that it
// sold out, and is removed the same way. The lines read in the customer's language (each name falls back on its own).

/** The navigation state "Đặt lại" and "Dùng ngay" leave for the basket. */
export interface CartLocationState {
	readonly reorder?: ReorderReport;
	/** C13: the words of the offer just put on the basket */
	readonly offerApplied?: string;
}

/** The server's price of the basket with its offer (customer_check_cart), asked again whenever either changes. */
type OfferCheck =
	| { readonly status: "idle" }
	| { readonly status: "checking" }
	| { readonly status: "ready"; readonly check: CartCheck }
	| { readonly status: "failed" };

function useOfferCheck(offer: CartOffer | null): OfferCheck {
	const { client, store, cart, fulfilment, table } = useOrdering();
	const { recover } = useOrderingCustomer();
	const [check, setCheck] = useState<OfferCheck>({ status: "idle" });
	const tableToken = table?.state === "ok" ? table.token : null;
	useEffect(() => {
		if (
			offer === null ||
			client === null ||
			store === null ||
			cart.store !== store ||
			cart.lines.length === 0
		) {
			setCheck({ status: "idle" });
			return;
		}
		let live = true;
		setCheck({ status: "checking" });
		// a burst of quantity taps asks once
		const timer = setTimeout(() => {
			client
				.checkCart({
					store,
					type: fulfilment,
					...(tableToken === null || fulfilment !== "table"
						? {}
						: { table_token: tableToken }),
					lines: requestLines(cart),
					...offerRequest(offer),
				})
				.then(
					(answer) => {
						if (live) setCheck({ status: "ready", check: answer });
					},
					(error: unknown) => {
						if (!live) return;
						recover(error);
						setCheck({ status: "failed" });
					},
				);
		}, 250);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [offer, client, store, cart, fulfilment, tableToken, recover]);
	return check;
}

/** Whether the basket's offer applied: the voucher's or the stamp reward's answer of the check. */
function offerOutcome(
	offer: CartOffer,
	check: CartCheck,
): { readonly applied: boolean; readonly refusal: string | null } {
	if (check.state !== "ok") return { applied: false, refusal: null };
	const answer = offer.kind === "voucher" ? check.voucher : check.reward;
	return answer === "applied"
		? { applied: true, refusal: null }
		: { applied: false, refusal: answer ?? "other" };
}

/** C04's discount line (D9): "Ưu đãi {name} −{amount}" with "Bỏ ưu đãi", or why it did not apply. */
function OfferLine({
	offer,
	check,
	onRemove,
}: {
	readonly offer: CartOffer;
	readonly check: OfferCheck;
	readonly onRemove: () => void;
}) {
	const { t } = useI18n();
	const refusalText = useOfferRefusalText();
	const label =
		offer.kind === "voucher"
			? t("cart.offer", { name: offer.name })
			: t("cart.offerReward", { name: offer.name });
	const remove = (
		<button
			type="button"
			className={kitButton.quiet}
			onClick={onRemove}
			aria-label={t("cart.offerRemoveNamed", { name: offer.name })}
			data-testid="cart-offer-remove"
		>
			{t("cart.offerRemove")}
		</button>
	);
	if (check.status !== "ready")
		return (
			<div className="flex flex-col gap-1" data-testid="cart-offer">
				<div className="flex items-center justify-between gap-2 text-body text-ink">
					<span>{label}</span>
					{remove}
				</div>
				<p
					className="text-[13px] text-ink-muted"
					data-testid="cart-offer-checking"
				>
					{check.status === "failed"
						? t("customer.error.network")
						: t("cart.offerChecking")}
				</p>
			</div>
		);
	const outcome = offerOutcome(offer, check.check);
	if (outcome.applied)
		return (
			<div className="flex flex-col gap-1" data-testid="cart-offer">
				<div className="flex items-center justify-between gap-2 text-body text-ink">
					<span>{label}</span>
					<PriceText
						amount={-check.check.discountAmount}
						kind="delta"
						tone="ink"
						testId="cart-discount"
					/>
				</div>
				<div className="flex justify-end">{remove}</div>
			</div>
		);
	const refusal = refusalText(
		outcome.refusal ?? "other",
		check.check.voucherDetail,
		t,
	);
	const [before, after] = splitAtPrice(refusal.text);
	return (
		<div className="flex flex-col gap-1" data-testid="cart-offer">
			<div className="flex items-center justify-between gap-2 text-body text-ink">
				<span>{label}</span>
				{remove}
			</div>
			<Problem testId="cart-offer-refused">
				{before}
				{after !== null && refusal.price !== null ? (
					<>
						<PriceText amount={refusal.price} tone="inherit" />
						{after}
					</>
				) : null}
			</Problem>
		</div>
	);
}

export function EmptyCart() {
	const { t } = useI18n();
	const navigate = useNavigate();
	return (
		<section
			className="flex flex-col items-center gap-3 px-4 py-10 text-center"
			data-testid="cart-empty"
		>
			<span
				aria-hidden="true"
				className="flex size-18 items-center justify-center rounded-full bg-surface-sunken text-ink-muted"
			>
				<MenuIcon />
			</span>
			<h1 className="text-[22px] font-bold text-ink">
				{t("cart.empty.title")}
			</h1>
			<p className="max-w-[300px] text-body text-ink-muted">
				{t("cart.empty.body")}
			</p>
			<button
				type="button"
				className={`${kitButton.primary} w-full`}
				onClick={() => navigate("/thuc-don")}
				data-testid="cart-empty-menu"
			>
				{t("cart.empty.menu")}
			</button>
		</section>
	);
}

function ContextCard() {
	const { t } = useI18n();
	const { table, fulfilment, takeaway, setFulfilment, pickup } = useOrdering();
	const { scan, problem } = useTableScan();
	if (fulfilment === "delivery")
		return (
			<Panel testId="cart-context">
				<div className="flex items-center gap-3">
					<span className="text-highlight">
						<ScooterIcon />
					</span>
					<div className="flex min-w-0 flex-1 flex-col">
						<p
							className="text-[15px] font-bold text-ink"
							data-testid="cart-delivery"
						>
							{t("cart.deliveryContext")}
						</p>
						<p className="text-[13px] text-ink-muted">
							{t("cart.deliveryContextSub")}
						</p>
					</div>
					{takeaway ? (
						<button
							type="button"
							className={kitButton.quiet}
							onClick={() => setFulfilment("takeaway")}
							data-testid="cart-context-change"
						>
							{t("checkout.takeaway")}
						</button>
					) : null}
				</div>
			</Panel>
		);
	if (fulfilment === "takeaway")
		return (
			<Panel testId="cart-context">
				<div className="flex items-center gap-3">
					<span className="text-highlight">
						<BagIcon />
					</span>
					<div className="flex min-w-0 flex-1 flex-col">
						<p
							className="text-[15px] font-bold text-ink"
							data-testid="cart-takeaway"
						>
							{t("cart.takeawayContext")}
						</p>
						<p className="text-[13px] text-ink-muted">
							{pickup === null
								? t("cart.takeawayContextSub")
								: t("cart.takeawayPickup", {
										when:
											pickup.kind === "asap"
												? t("checkout.pickupAsap")
												: pickupWords(t, pickup.at, Date.now()),
									})}
						</p>
					</div>
					{table?.state === "ok" ? (
						<button
							type="button"
							className={kitButton.quiet}
							onClick={() => setFulfilment("table")}
							data-testid="cart-context-change"
						>
							{t("checkout.table", { table: table.label })}
						</button>
					) : (
						<button
							type="button"
							className={kitButton.quiet}
							onClick={scan}
							data-testid="cart-context-change"
						>
							{t("cart.scan")}
						</button>
					)}
				</div>
				{problem === null ? null : (
					<p role="alert" className="text-body text-ink">
						{t(problem)}
					</p>
				)}
			</Panel>
		);
	return (
		<Panel testId="cart-context">
			<div className="flex items-center gap-3">
				<span className="text-highlight">
					<TableIcon />
				</span>
				<div className="flex min-w-0 flex-1 flex-col">
					{table?.state === "ok" ? (
						<>
							<p
								className="text-[15px] font-bold text-ink"
								data-testid="cart-table"
							>
								{t("cart.tableContext", { table: table.label })}
							</p>
							<p className="text-[13px] text-ink-muted">
								{t("cart.tableContextSub")}
							</p>
						</>
					) : (
						<>
							<p className="text-[15px] font-bold text-ink">
								{t("cart.noTable")}
							</p>
							<p className="text-[13px] text-ink-muted">
								{t("cart.noTableSub")}
							</p>
						</>
					)}
				</div>
				{table?.state === "ok" ? (
					takeaway ? (
						<button
							type="button"
							className={kitButton.quiet}
							onClick={() => setFulfilment("takeaway")}
							data-testid="cart-context-change"
						>
							{t("cart.switchTakeaway")}
						</button>
					) : null
				) : (
					<button
						type="button"
						className={kitButton.quiet}
						onClick={scan}
						data-testid="cart-context-change"
					>
						{t("cart.scan")}
					</button>
				)}
			</div>
			{problem === null ? null : (
				<p role="alert" className="text-body text-ink">
					{t(problem)}
				</p>
			)}
		</Panel>
	);
}

function LineCard({
	line,
	soldOut,
	removed,
	choose,
}: {
	readonly line: CartLine;
	readonly soldOut: boolean;
	/** the item left the app's menu (ADR-080), rather than sold out */
	readonly removed: boolean;
	/** a required group the line's options do not satisfy */
	readonly choose: OptionGroup | null;
}) {
	const { t, language } = useI18n();
	const navigate = useNavigate();
	const { setQuantity, remove } = useOrdering();
	const name = cartLineName(line, language);
	const details = cartLineDetails(line, language);
	const group =
		choose === null
			? ""
			: pickText(choose.name, choose.nameEn, language).toLowerCase();
	const edit = () =>
		navigate(`/mon/${line.itemId}`, { state: { lineKey: line.key } });
	return (
		<li
			className="flex flex-col gap-2 rounded-card-2xl border-card border-line/60 bg-surface-raised p-3"
			data-testid="cart-line"
			data-item-id={line.itemId}
			data-sold-out={soldOut}
			data-removed={soldOut && removed}
			data-needs-choice={!soldOut && choose !== null}
		>
			<div className="flex items-start gap-3">
				<span
					aria-hidden="true"
					className="flex size-14 shrink-0 items-center justify-center rounded-card-xl bg-surface-sunken text-ink-muted"
				>
					<MenuIcon />
				</span>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<button
						type="button"
						onClick={edit}
						aria-label={t("cart.edit", { name })}
						className="min-h-11 self-start text-left text-[15px] font-bold text-ink underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
						disabled={soldOut}
						lang={fallbackLang(line.itemNameEn, language)}
						data-testid="cart-line-name"
					>
						{name}
					</button>
					{details === "" ? null : (
						<p
							className="text-[13px] text-ink-muted"
							data-testid="cart-line-options"
						>
							{details}
						</p>
					)}
					{line.note === null ? null : (
						// the note is the customer's own text, shown as text (never as markup)
						<p
							className="text-[13px] text-ink break-words"
							data-testid="cart-line-note"
						>
							{line.note}
						</p>
					)}
					<PriceText
						amount={lineTotal(line)}
						size="list"
						testId="cart-line-price"
					/>
				</div>
			</div>
			{soldOut ? (
				<div className="flex flex-col gap-2">
					<Problem
						testId="cart-removed"
						data={{ reason: removed ? "removed" : "sold_out" }}
					>
						{t(removed ? "cart.removedFromMenu" : "cart.soldOut", { name })}
					</Problem>
					<button
						type="button"
						className={`${kitButton.danger} w-full`}
						onClick={() => remove(line.key)}
						data-testid="cart-line-remove"
					>
						{t("cart.removeNamed", { name })}
					</button>
				</div>
			) : (
				<>
					{choose === null ? null : (
						<div className="flex flex-col gap-2">
							<Problem testId="cart-line-choose">
								{t("cart.needsChoice", { group, name })}
							</Problem>
							<button
								type="button"
								className={`${kitButton.secondary} w-full`}
								onClick={edit}
								aria-label={t("cart.chooseNamed", { group, name })}
								data-testid="cart-line-choose-open"
							>
								{t("cart.choose", { group })}
							</button>
						</div>
					)}
					<fieldset className="m-0 flex justify-end border-0 p-0">
						<legend className="sr-only">
							{t("cart.lineQuantity", { name })}
						</legend>
						<Stepper
							value={line.quantity}
							min={1}
							max={MAX_LINE_QUANTITY}
							onChange={(next) => setQuantity(line.key, next)}
							onRemove={() => remove(line.key)}
							decreaseLabel={t("item.less")}
							increaseLabel={t("item.more")}
							removeLabel={t("cart.removeNamed", { name })}
							testId="cart-line-qty"
						/>
					</fieldset>
				</>
			)}
		</li>
	);
}

export function CartScreen() {
	const { t, language } = useI18n();
	// C13's "Dùng ưu đãi", only where the host has offers (a member's)
	const offersSlot = useOrderingSlots().offers;
	const { onlinePayments } = useOrderingConfig();
	const navigate = useNavigate();
	const online = useOnline();
	const {
		cart,
		store,
		unavailable,
		removed,
		table,
		menu,
		priceChanges,
		acknowledgePriceChanges,
		fulfilment,
	} = useOrdering();
	const { offer, setOffer } = useOrdering();
	const [announce, setAnnounce] = useState("");
	const located = useLocation().state as CartLocationState | null;
	const report = located?.reorder;
	const offerApplied = located?.offerApplied;
	const offerCheck = useOfferCheck(offer);
	useMenuPoll();
	if (cart.store !== store || cart.lines.length === 0)
		return (
			<section className="flex flex-col gap-4 px-4 pt-4" data-testid="cart">
				<FlowBack />
				{report === undefined ? null : <ReorderReportNotice report={report} />}
				{offerApplied === undefined || offer === null ? null : (
					<Notice testId="cart-offer-applied">{offerApplied}</Notice>
				)}
				<EmptyCart />
			</section>
		);
	const outcome =
		offer !== null && offerCheck.status === "ready"
			? offerOutcome(offer, offerCheck.check)
			: null;
	const total =
		outcome?.applied === true &&
		offerCheck.status === "ready" &&
		offerCheck.check.total !== null
			? offerCheck.check.total
			: cartSubtotal(cart);
	const removeOffer = () => {
		setOffer(null);
		setAnnounce(t("cart.offerRemoved"));
	};
	const soldOut = unavailableLines(cart, unavailable);
	const choices = new Map(
		cart.lines.map((line) => [
			line.key,
			menu.status === "ready" ? choiceNeeded(line, menu.data) : null,
		]),
	);
	const toChoose = [...choices.values()].some((group) => group !== null);
	// a delivery follows the store's ordering state for delivery
	const ordering =
		menu.status === "ready" ? orderingFor(menu.data, fulfilment) : null;
	const held =
		ordering !== null && !orderingOpen(ordering, fulfilment, onlinePayments);
	const reason = !online
		? t("cart.offline")
		: soldOut.length > 0
			? t(
					soldOut.every((line) => removed.has(line.itemId))
						? "cart.blockedRemoved"
						: "cart.blockedSoldOut",
				)
			: toChoose
				? t("cart.blockedChoice")
				: fulfilment === "table" && table?.state !== "ok"
					? t("cart.blockedNoTable")
					: held && ordering !== null
						? fulfilment === "delivery"
							? `${t("checkout.deliveryOff")}. ${t(deliveryReasonKey(ordering.reason))}`
							: t(`order.reason.${ordering.reason ?? "ordering_off"}`)
						: offer !== null && outcome === null
							? t("cart.offerChecking")
							: outcome !== null && !outcome.applied
								? t("cart.blockedOffer")
								: null;
	return (
		<>
			<section className="flex flex-col gap-4 px-4 py-4" data-testid="cart">
				<FlowBack />
				<h1 className="text-xl font-bold text-ink">{t("cart.title")}</h1>
				{report === undefined ? null : <ReorderReportNotice report={report} />}
				{offerApplied === undefined || offer === null ? null : (
					<Notice testId="cart-offer-applied">{offerApplied}</Notice>
				)}
				<ContextCard />
				{priceChanges.length === 0 ? null : (
					<Notice testId="cart-price-changed">
						{priceChanges.map((change) => (
							<span key={change.key} className="block">
								{t("cart.priceChanged", {
									name: pickText(change.itemName, change.itemNameEn, language),
								})}{" "}
								<PriceText amount={change.after} tone="inherit" />.
							</span>
						))}
						<span className="block">{t("cart.priceChangedCheck")}</span>
					</Notice>
				)}
				<ul className="flex flex-col gap-2" aria-label={t("cart.title")}>
					{cart.lines.map((line) => (
						<LineCard
							key={line.key}
							line={line}
							soldOut={soldOut.some((entry) => entry.key === line.key)}
							removed={removed.has(line.itemId)}
							choose={choices.get(line.key) ?? null}
						/>
					))}
				</ul>
				<p className="sr-only" aria-live="polite">
					{announce}
				</p>
				<button
					type="button"
					className={`${kitButton.quiet} self-start`}
					onClick={() => navigate("/thuc-don")}
					data-testid="cart-add-more"
				>
					<PlusIcon />
					{t("cart.addMore")}
				</button>
				<Panel testId="cart-summary">
					<div className="flex items-center justify-between text-body text-ink">
						<span>{t("cart.subtotal")}</span>
						<PriceText
							amount={cartSubtotal(cart)}
							tone="ink"
							testId="cart-subtotal"
						/>
					</div>
					{offer === null ? (
						offersSlot === undefined ? null : (
							<button
								type="button"
								className={`${kitButton.quiet} self-start`}
								onClick={() => navigate(offersSlot.pickPath)}
								data-testid="cart-offer-pick"
							>
								{t("cart.offerPick")}
							</button>
						)
					) : (
						<OfferLine
							offer={offer}
							check={offerCheck}
							onRemove={removeOffer}
						/>
					)}
					<div className="flex items-center justify-between border-t border-dashed border-line pt-3">
						<span className="text-[19px] font-bold text-ink">
							{t("cart.total")}
						</span>
						<PriceText amount={total} size="lead" testId="cart-total" />
					</div>
				</Panel>
				{reason === null ? null : (
					<p
						className="text-body text-ink"
						data-testid={online ? "cart-blocked" : "cart-offline"}
					>
						{reason}
					</p>
				)}
			</section>
			<StickyActionBar testId="cart-bar-action">
				<button
					type="button"
					className={`${kitButton.primary} flex-1`}
					disabled={reason !== null}
					onClick={() => {
						acknowledgePriceChanges();
						setAnnounce("");
						navigate("/dat-mon");
					}}
					data-testid="cart-continue"
				>
					{t("cart.continue")}
				</button>
			</StickyActionBar>
		</>
	);
}
