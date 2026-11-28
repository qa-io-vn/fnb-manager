import {
	normalizePromoCode,
	type Offers,
	PROMO_CODE_INPUT_MAX,
	promoCodeReady,
} from "@fnb/zalo-mini/ordering";
import { kitButton, PriceText, useI18n } from "@fnb/zalo-mini/react";
import {
	type FormEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { useCustomerData } from "../data/customer-data";
import type { Failure } from "../data/source";
import { Failed, failureKey, Loading } from "../ui";
import { splitAtPrice } from "./inbox";
import {
	type CartOffer,
	type CodeResult,
	codeResult,
	type OfferCard,
	offerCards,
} from "./offers";
import { useOrdering } from "./ordering-data";
import { CupIcon, GiftIcon, kicker, StarIcon } from "./parts";

// C13 Ưu đãi của tôi `/uu-dai` (design spec C13, GA-067 to GA-070; ADR-074): the code card ("Nhập mã ưu đãi" with
// "Áp dụng", enabled from 4 characters, and its result line under the field), then the offers as cards in the design's
// order (usable first, then on an order, ended or paused, used), each an article with its kind on the stub, what it
// gives, when it applies (the weekly window in words, once per customer, the stamps, the minimum bill) and its dates.
// "Dùng ngay" puts the offer on the basket (D9): back to the basket when it holds items ("Dùng cho đơn đang đặt"),
// else to the menu. The server prices it there; nothing here computes a discount. The last list read stays on screen
// while offline.

type Load =
	| { readonly status: "loading" }
	| { readonly status: "failed"; readonly failure: Failure }
	| { readonly status: "ready"; readonly offers: Offers };

let cached: Offers | null = null;

/** A line of 13 px with a price drawn where the message holds PRICE_MARK. */
function PricedLine({
	text,
	price,
	tone,
	testId,
}: {
	readonly text: string;
	readonly price: number | null;
	readonly tone: string;
	readonly testId: string;
}) {
	const [before, after] = splitAtPrice(text);
	return (
		<span className={`text-[13px] ${tone}`} data-testid={testId}>
			{before}
			{after !== null && price !== null ? (
				<>
					<PriceText amount={price} tone="inherit" />
					{after}
				</>
			) : null}
		</span>
	);
}

const STUBS: Readonly<
	Record<
		OfferCard["kind"],
		{ readonly icon: () => ReactNode; readonly tone: string }
	>
> = {
	reward: { icon: () => <StarIcon />, tone: "bg-tone-1 text-tone-1-ink" },
	window: { icon: () => <CupIcon />, tone: "bg-tone-2 text-tone-2-ink" },
	once: { icon: () => <CupIcon />, tone: "bg-badge text-badge-ink" },
	voucher: { icon: () => <GiftIcon />, tone: "bg-tone-3 text-tone-3-ink" },
};

function OfferCardView({
	card,
	inBasket,
	basketHasItems,
	onUse,
}: {
	readonly card: OfferCard;
	readonly inBasket: boolean;
	readonly basketHasItems: boolean;
	readonly onUse: (offer: CartOffer) => void;
}) {
	const { t } = useI18n();
	const titleId = useId();
	const stub = STUBS[card.kind];
	const live = card.state === "usable";
	return (
		<article
			aria-labelledby={titleId}
			className="flex overflow-hidden rounded-card border-card border-line/60 bg-surface-raised shadow-card"
			data-testid="offer-card"
			data-kind={card.kind}
			data-state={card.state}
		>
			<span
				aria-hidden="true"
				className={`flex w-[88px] shrink-0 items-center justify-center border-r-2 border-dashed border-surface ${
					live ? stub.tone : "bg-surface-sunken text-ink-muted"
				}`}
			>
				{stub.icon()}
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-1 p-3">
				<h3 id={titleId} className="text-[15px] font-bold text-ink">
					{card.title}
				</h3>
				{card.benefit === null ? null : (
					<PricedLine
						text={card.benefit}
						price={card.benefitPrice}
						tone="text-ink"
						testId="offer-benefit"
					/>
				)}
				{card.condition === null ? null : (
					<span
						className="text-[13px] text-ink-muted"
						data-testid="offer-condition"
					>
						{card.condition}
					</span>
				)}
				{card.minimum === null ? null : (
					<PricedLine
						text={card.minimum}
						price={card.minimumPrice}
						tone="text-ink-muted"
						testId="offer-minimum"
					/>
				)}
				<span
					className="text-[12px] font-semibold text-ink-muted"
					data-testid="offer-meta"
				>
					{card.meta}
				</span>
				<div className="flex flex-wrap items-center justify-between gap-2">
					{card.pill === null ? (
						<span />
					) : (
						<span
							className="rounded-full bg-neutral-soft px-2.5 py-0.5 text-[12px] font-semibold text-ink"
							data-testid="offer-pill"
						>
							{t(`offers.pill.${card.pill}`)}
						</span>
					)}
					{card.offer === null ? null : inBasket ? (
						<span
							className="text-[13px] font-semibold text-ink"
							data-testid="offer-in-cart"
						>
							{t("offers.inCart")}
						</span>
					) : (
						<button
							type="button"
							className={kitButton.quiet}
							onClick={() => {
								if (card.offer !== null) onUse(card.offer);
							}}
							aria-label={
								basketHasItems
									? t("offers.useForCartNamed", { name: card.title })
									: t("offers.useNamed", { name: card.title })
							}
							data-testid="offer-use"
						>
							{basketHasItems ? t("offers.useForCart") : t("offers.use")}
						</button>
					)}
				</div>
			</div>
		</article>
	);
}

function CodeCard({ onClaimed }: { readonly onClaimed: () => void }) {
	const { t } = useI18n();
	const { client } = useOrdering();
	const { recover } = useCustomerData();
	const fieldId = useId();
	const resultId = useId();
	const [code, setCode] = useState("");
	const [busy, setBusy] = useState(false);
	const [result, setResult] = useState<CodeResult | null>(null);

	const apply = async (event: FormEvent) => {
		event.preventDefault();
		if (client === null || busy || !promoCodeReady(code)) return;
		// a code the server could only answer as unknown (a Vietnamese mark, another character) is refused here alike
		if (normalizePromoCode(code) === null) {
			setResult({ result: "invalid", text: t("offers.code.invalid") });
			return;
		}
		setBusy(true);
		setResult(null);
		try {
			const answer = await client.claimCode(code);
			setResult(codeResult(answer, t));
			if (answer.state === "claimed") {
				setCode("");
				onClaimed();
			}
		} catch (error) {
			setResult({ result: "invalid", text: t(failureKey(recover(error))) });
		} finally {
			setBusy(false);
		}
	};

	return (
		<form
			onSubmit={apply}
			className="mx-4 flex flex-col gap-2 rounded-card border-card border-line/60 bg-surface-raised p-4 shadow-card"
			data-testid="offer-code-card"
			noValidate
		>
			<div className="flex items-center gap-3">
				<span
					aria-hidden="true"
					className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-neutral-soft text-ink"
				>
					<GiftIcon />
				</span>
				<label htmlFor={fieldId} className="text-[15px] font-bold text-ink">
					{t("offers.code")}
				</label>
			</div>
			<div className="flex items-center gap-2">
				<input
					id={fieldId}
					value={code}
					onChange={(event) => {
						setCode(event.target.value);
						if (result !== null && result.result !== "ok") setResult(null);
					}}
					maxLength={PROMO_CODE_INPUT_MAX}
					autoCapitalize="characters"
					autoComplete="off"
					spellCheck={false}
					aria-describedby={resultId}
					className="min-h-12 min-w-0 flex-1 rounded-field bg-surface-sunken px-3 text-[16px] text-ink uppercase placeholder:normal-case focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
					data-testid="offer-code"
				/>
				<button
					type="submit"
					className={kitButton.quiet}
					disabled={!promoCodeReady(code) || busy}
					aria-busy={busy}
					data-testid="offer-code-apply"
				>
					{busy ? t("offers.applying") : t("offers.apply")}
				</button>
			</div>
			<p
				id={resultId}
				role={result === null || result.result === "ok" ? "status" : "alert"}
				className="min-h-5 text-[13px] text-ink"
				data-testid="offer-code-result"
				data-result={result?.result ?? ""}
			>
				{result?.text ?? ""}
			</p>
		</form>
	);
}

export function OffersScreen() {
	const { t } = useI18n();
	const navigate = useNavigate();
	const { recover } = useCustomerData();
	const { client, store, cart, offer, setOffer } = useOrdering();
	const [load, setLoad] = useState<Load>(
		cached === null
			? { status: "loading" }
			: { status: "ready", offers: cached },
	);
	const [attempt, setAttempt] = useState(0);
	const reload = useCallback(() => setAttempt((count) => count + 1), []);

	useEffect(() => {
		if (client === null) return;
		void attempt;
		let live = true;
		client.offers(store).then(
			(offers) => {
				if (!live) return;
				cached = offers;
				setLoad({ status: "ready", offers });
			},
			(error: unknown) => {
				if (!live) return;
				const failure = recover(error);
				setLoad((previous) =>
					previous.status === "ready"
						? previous
						: { status: "failed", failure },
				);
			},
		);
		return () => {
			live = false;
		};
	}, [client, store, recover, attempt]);

	const basketHasItems = cart.store === store && cart.lines.length > 0;
	const use = (chosen: CartOffer) => {
		setOffer(chosen);
		navigate("/gio-hang", {
			state: {
				offerApplied: t(
					basketHasItems ? "offers.applied" : "offers.appliedEmpty",
					{
						name: chosen.name,
					},
				),
			},
		});
	};
	const sameOffer = (candidate: CartOffer | null) =>
		offer !== null &&
		candidate !== null &&
		offer.kind === candidate.kind &&
		(offer.kind === "reward" ||
			(candidate.kind === "voucher" &&
				offer.voucherId === candidate.voucherId));

	const cards = load.status === "ready" ? offerCards(load.offers, t) : [];
	return (
		<section className="flex flex-col gap-4 pt-4 pb-6" data-testid="offers">
			<h1 className="px-4 text-xl font-bold text-ink">{t("offers.title")}</h1>
			<CodeCard onClaimed={reload} />
			<section
				aria-labelledby="offers-list"
				className="flex flex-col gap-2 px-4"
			>
				<h2 id="offers-list" className={kicker}>
					{t("offers.list")}
				</h2>
				{load.status === "loading" ? (
					<Loading />
				) : load.status === "failed" ? (
					<Failed failure={load.failure} onRetry={reload} />
				) : cards.length === 0 ? (
					<p className="text-body text-ink-muted" data-testid="offers-empty">
						{t("offers.empty")}
					</p>
				) : (
					<ul className="flex flex-col gap-3">
						{cards.map((card) => (
							<li key={card.key}>
								<OfferCardView
									card={card}
									inBasket={sameOffer(card.offer)}
									basketHasItems={basketHasItems}
									onUse={use}
								/>
							</li>
						))}
					</ul>
				)}
			</section>
		</section>
	);
}
