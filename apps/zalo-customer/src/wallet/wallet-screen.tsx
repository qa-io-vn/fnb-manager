import type {
	ClaimRecord,
	ClaimState,
	CounterClaimRecord,
	CounterClaimRecordState,
	LedgerEntry,
	LedgerState,
	LoyaltyClient,
	Wallet,
} from "@fnb/zalo-mini/loyalty";
import { useI18n } from "@fnb/zalo-mini/react";
import { type ReactNode, useCallback, useEffect, useId, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { BillsToConfirmCard } from "../bills/bill-confirm";
import { claimReasonKey } from "../claim/model";
import { useCustomerData, useLoad } from "../data/customer-data";
import { shownDate, shownInstant } from "../data/dates";
import { useOnline } from "../data/offline";
import { useNow } from "../data/use-now";
import { JoinActions } from "../home/join-actions";
import {
	programmeKey,
	programmeStateKey,
	programmeTexts,
	useKnownProgramme,
} from "../home/programme";
import { CODE_PATH } from "../loyalty-paths";
import {
	Badge,
	Card,
	Failed,
	Loading,
	primaryButton,
	rowButton,
	Screen,
	secondaryButton,
} from "../ui";
import { StampsRing } from "./stamps-ring";

/**
 * ADR-047: a credit is spendable until the instant it ends (the midnight that
 * closes its last valid day), not until the nightly run. While the wallet is
 * open past that instant the notice of it is stale, so it is hidden and the
 * wallet is read again once, and the balance then follows the server.
 */
export function creditStillValid(
	expiresAt: number | null,
	now: number,
): boolean {
	return expiresAt === null || now < expiresAt;
}

function useReloadWhenEnded(
	instants: readonly (number | null)[],
	now: number,
	onChanged: () => void,
): void {
	const ended = instants.some(
		(instant) => instant !== null && !creditStillValid(instant, now),
	);
	const reloaded = useRef(false);
	useEffect(() => {
		if (ended && !reloaded.current) {
			reloaded.current = true;
			onChanged();
		}
	}, [ended, onChanged]);
}

const STATE_TONES: Readonly<
	Record<LedgerState, "pending" | "positive" | "negative">
> = {
	pending: "pending",
	confirmed: "positive",
	reversed: "negative",
};

const CLAIM_TONES: Readonly<
	Record<ClaimState, "pending" | "positive" | "negative" | "neutral">
> = {
	pending: "pending",
	matched: "positive",
	queued: "pending",
	rejected: "negative",
	expired: "neutral",
};

const COUNTER_CLAIM_TONES: Readonly<
	Record<
		CounterClaimRecordState,
		"pending" | "positive" | "negative" | "neutral"
	>
> = {
	awaiting_staff: "pending",
	queued: "pending",
	confirmed: "positive",
	rejected: "negative",
	expired: "neutral",
	reversed: "negative",
};

function signed(value: number): string {
	return value > 0 ? `+${value}` : String(value);
}

export const RELEASED_REASON = "redemption_released";

export function entryTitleKey(entry: LedgerEntry): string {
	if (entry.kind === "adjust" && entry.reason === RELEASED_REASON)
		return "wallet.kind.returned";
	if (entry.kind === "earn")
		return entry.storeName === null ? "wallet.kind.earn" : "wallet.kind.earnAt";
	return `wallet.kind.${entry.kind}`;
}

function HistoryItem({ entry }: { readonly entry: LedgerEntry }) {
	const { t } = useI18n();
	const amounts = [
		entry.stamps === 0
			? null
			: t("wallet.stampsDelta", { count: signed(entry.stamps) }),
		entry.points === 0
			? null
			: t("wallet.pointsDelta", { count: signed(entry.points) }),
	].filter((part): part is string => part !== null);
	return (
		<li
			className="flex flex-col gap-1 rounded-card-xl bg-surface-raised px-4 py-3"
			data-testid="history-item"
			data-state={entry.state}
		>
			<div className="flex items-start justify-between gap-3">
				<span className="text-body font-semibold text-ink">
					{t(entryTitleKey(entry), { store: entry.storeName ?? "" })}
				</span>
				<Badge tone={STATE_TONES[entry.state]}>
					{t(`wallet.state.${entry.state}`)}
				</Badge>
			</div>
			<span className="text-body text-ink">{amounts.join(" · ")}</span>
			<span className="text-sm text-ink-muted">
				{[
					shownInstant(entry.at),
					entry.matchedPath === null || entry.reason === RELEASED_REASON
						? null
						: t(`wallet.path.${entry.matchedPath}`),
					entry.receiptNo === null
						? null
						: t("wallet.receipt", { receipt: entry.receiptNo }),
				]
					.filter((part): part is string => part !== null && part !== "")
					.join(" · ")}
			</span>
		</li>
	);
}

function ClaimItem({ claim }: { readonly claim: ClaimRecord }) {
	const { t } = useI18n();
	const programme = useKnownProgramme();
	return (
		<li
			className="flex flex-col gap-1 rounded-card-xl bg-surface-raised px-4 py-3"
			data-testid="claim-item"
			data-state={claim.state}
		>
			<div className="flex items-start justify-between gap-3">
				<span className="text-body font-semibold text-ink">
					{t("wallet.receipt", { receipt: claim.receiptNo })}
				</span>
				<Badge tone={CLAIM_TONES[claim.state]}>
					{t(programmeStateKey(`claim.state.${claim.state}`, programme))}
				</Badge>
			</div>
			<span className="text-sm text-ink-muted">
				{t("wallet.claimMeta", {
					store: claim.storeName,
					date: shownDate(claim.businessDate),
				})}
			</span>
			{claim.reason === null ? null : (
				<span className="text-sm text-ink-muted">
					{t(claimReasonKey(claim.reason))}
				</span>
			)}
		</li>
	);
}

/**
 * G-92: the bills the customer sent with the counter QR, still waiting or sent in the last 7 days, so a claim does
 * not vanish once its answer screen is closed. Never a total.
 */
export function CounterClaimsCard({
	claims,
}: {
	readonly claims: readonly CounterClaimRecord[];
}) {
	const { t } = useI18n();
	const titleId = useId();
	const programme = useKnownProgramme();
	if (claims.length === 0) return null;
	return (
		<section
			aria-labelledby={titleId}
			className="flex flex-col gap-2"
			data-testid="counter-claims"
		>
			<h2 id={titleId} className="text-lg font-semibold text-ink">
				{t("counterClaims.title")}
			</h2>
			<ul className="flex flex-col gap-2">
				{claims.map((claim) => (
					<li
						key={claim.id}
						className="flex flex-col gap-1 rounded-card-xl bg-surface-raised px-4 py-3"
						data-testid="counter-claim-item"
						data-state={claim.state}
					>
						<div className="flex items-start justify-between gap-3">
							<span className="text-body font-semibold text-ink">
								{t("bill.number", { bill: claim.billNo })}
							</span>
							<Badge tone={COUNTER_CLAIM_TONES[claim.state]}>
								{t(
									programmeStateKey(
										`counterClaims.state.${claim.state}`,
										programme,
									),
								)}
							</Badge>
						</div>
						<span className="text-sm text-ink-muted">
							{t("counterClaims.meta", {
								store: claim.storeName,
								time: shownInstant(claim.submittedAt),
							})}
						</span>
						{claim.waitingUntil === null ? null : (
							<span
								className="text-sm text-ink-muted"
								data-testid="counter-claim-deadline"
							>
								{t("counterClaims.waitingUntil", {
									time: shownInstant(claim.waitingUntil),
								})}
							</span>
						)}
					</li>
				))}
			</ul>
		</section>
	);
}

export function MemberCardView({ wallet }: { readonly wallet: Wallet }) {
	const { t } = useI18n();
	const card = wallet.card;
	return (
		<section
			className="flex flex-col gap-2 rounded-card-2xl bg-accent p-4 text-accent-ink"
			data-testid="member-card"
			aria-label={t("wallet.cardLabel")}
		>
			<p className="text-sm" data-testid="card-programme">
				{card.programmeName}
			</p>
			<p className="text-xl font-semibold" data-testid="card-name">
				{card.displayName}
			</p>
			<p className="text-body" data-testid="card-phone">
				{card.phoneMasked}
			</p>
			<div className="flex flex-wrap justify-between gap-2 text-sm">
				<span>
					{t("wallet.memberSince", { date: shownDate(card.memberSince) })}
				</span>
				<span data-testid="card-purchases">
					{t("wallet.purchases", { count: card.purchases })}
				</span>
			</div>
		</section>
	);
}

function WalletView({
	wallet,
	onChanged,
}: {
	readonly wallet: Wallet;
	readonly onChanged: () => void;
}) {
	const { t } = useI18n();
	const navigate = useNavigate();
	const { home } = useCustomerData();
	const programme = home.status === "ready" ? home.data.programme : null;
	const historyId = useId();
	const claimsId = useId();
	const rewardsId = useId();
	const now = useNow(30_000);
	useReloadWhenEnded(
		[
			...wallet.stampCards.map((card) => card.expiresAt),
			wallet.points.expiring?.expiresAt ?? null,
		],
		now,
		onChanged,
	);
	const expiring =
		wallet.points.expiring !== null &&
		creditStillValid(wallet.points.expiring.expiresAt, now)
			? wallet.points.expiring
			: null;
	return (
		<Screen testId="wallet">
			<h1 className="text-xl font-semibold text-ink">{t("wallet.title")}</h1>
			<MemberCardView wallet={wallet} />
			<BillsToConfirmCard
				bills={wallet.billsToConfirm}
				onAnswered={onChanged}
			/>
			<CounterClaimsCard claims={wallet.counterClaims} />
			{wallet.stampCards.map((card) => (
				<Card key={card.id} testId="stamp-card">
					<div className="flex items-center gap-4">
						<StampsRing
							stamps={card.stamps}
							pending={card.pending}
							perCard={card.stampsPerCard}
						/>
						<div className="flex min-w-0 flex-col gap-1">
							<p
								className="text-body font-semibold text-ink"
								data-testid="stamp-count"
							>
								{t("wallet.stamps", {
									stamps: card.stamps,
									total: card.stampsPerCard,
								})}
							</p>
							<p className="text-sm text-ink">{card.name}</p>
							{card.pending > 0 ? (
								<p className="text-sm text-ink" data-testid="stamps-pending">
									{t("wallet.stampsPending", { count: card.pending })}
								</p>
							) : null}
							{card.validThrough === null ||
							!creditStillValid(card.expiresAt, now) ? null : (
								<p
									className="text-sm text-ink-muted"
									data-testid="stamps-valid-through"
								>
									{t("wallet.stampsValidThrough", {
										date: shownDate(card.validThrough),
									})}
								</p>
							)}
						</div>
					</div>
				</Card>
			))}
			<Card testId="points">
				<div className="flex items-baseline justify-between gap-3">
					<span className="text-body text-ink">{t("wallet.points")}</span>
					<span
						className="text-2xl font-semibold text-ink"
						data-testid="points-balance"
					>
						{wallet.points.balance}
					</span>
				</div>
				{wallet.points.pending > 0 ? (
					<p className="text-sm text-ink" data-testid="points-pending">
						{t("wallet.pointsPending", { count: wallet.points.pending })}
					</p>
				) : null}
				{expiring === null ? null : (
					<p className="text-sm text-ink-muted" data-testid="points-expiring">
						{t("wallet.pointsValidThrough", {
							count: expiring.points,
							date: shownDate(expiring.validThrough),
						})}
					</p>
				)}
				{wallet.tier === null ? null : (
					<p className="text-body text-ink" data-testid="tier">
						{wallet.tier.nextName === null || wallet.tier.pointsToNext === null
							? t("wallet.tierTop", { tier: wallet.tier.name })
							: t("wallet.tier", {
									tier: wallet.tier.name,
									next: wallet.tier.nextName,
									count: wallet.tier.pointsToNext,
								})}
					</p>
				)}
			</Card>
			<div className="flex flex-col gap-2">
				<button
					type="button"
					className={primaryButton}
					onClick={() => navigate(CODE_PATH)}
				>
					{t("wallet.showCode")}
				</button>
				<button
					type="button"
					className={secondaryButton}
					onClick={() => navigate("/nhan-diem")}
				>
					{t(programmeKey("home.claim", programme))}
				</button>
			</div>
			<section
				aria-labelledby={rewardsId}
				className="flex flex-col gap-2"
				data-testid="rewards-entry"
			>
				<h2 id={rewardsId} className="text-lg font-semibold text-ink">
					{t("reward.section")}
				</h2>
				<button
					type="button"
					className={rowButton}
					onClick={() => navigate("/doi-qua")}
				>
					{t("reward.open")}
				</button>
				<button
					type="button"
					className={rowButton}
					onClick={() => navigate("/vi-voucher")}
				>
					{t("voucher.wallet")}
				</button>
			</section>
			{wallet.claims.length === 0 ? null : (
				<section aria-labelledby={claimsId} className="flex flex-col gap-2">
					<h2 id={claimsId} className="text-lg font-semibold text-ink">
						{t("wallet.claims")}
					</h2>
					<ul className="flex flex-col gap-2">
						{wallet.claims.map((claim) => (
							<ClaimItem key={claim.id} claim={claim} />
						))}
					</ul>
				</section>
			)}
			<section aria-labelledby={historyId} className="flex flex-col gap-2">
				<h2 id={historyId} className="text-lg font-semibold text-ink">
					{t("wallet.history")}
				</h2>
				{wallet.history.length === 0 ? (
					<p className="text-body text-ink-muted">{t("wallet.noHistory")}</p>
				) : (
					<ul className="flex flex-col gap-2" data-testid="history">
						{wallet.history.map((entry) => (
							<HistoryItem key={entry.id} entry={entry} />
						))}
					</ul>
				)}
			</section>
		</Screen>
	);
}

export function JoinPrompt({ next }: { readonly next: "card" | "claim" }) {
	const { t } = useI18n();
	const { home } = useCustomerData();
	const programme = home.status === "ready" ? home.data.programme : null;
	return (
		<Screen testId="join-prompt">
			<h1 className="text-xl font-semibold text-ink">
				{t("wallet.notMemberTitle")}
			</h1>
			<p className="text-body text-ink" data-testid="join-prompt-body">
				{programme === null
					? // no programme known: words that hold for any programme (stamps, never points)
						t("wallet.notMemberBody")
					: programmeTexts(programme, t).summary}
			</p>
			<JoinActions next={next} claim={false} />
		</Screen>
	);
}

/**
 * What a build shows in place of the loading or failed state while the phone is offline and nothing was read yet: the
 * ordering build's offline state (C16, with the shop's Wi-Fi); the loyalty build passes none and keeps its own.
 */
export type OfflineFallback = (retry: () => void) => ReactNode;

function MemberWallet({
	offline,
}: {
	readonly offline?: OfflineFallback | undefined;
}) {
	const load = useCallback((client: LoyaltyClient) => client.wallet(), []);
	const { state, reload } = useLoad(load);
	const online = useOnline();
	if (offline !== undefined && !online && state.status !== "ready")
		return <>{offline(reload)}</>;
	if (state.status === "loading") return <Loading />;
	if (state.status === "failed")
		return <Failed failure={state.failure} onRetry={reload} />;
	return <WalletView wallet={state.data} onChanged={reload} />;
}

export function MemberOnly({
	next,
	children,
	offline,
}: {
	readonly next: "card" | "claim";
	readonly children: ReactNode;
	/** the build's offline state, shown in place of a sign-in that has not come through while offline */
	readonly offline?: OfflineFallback | undefined;
}) {
	const { member, session, sessionState, retrySession } = useCustomerData();
	const online = useOnline();
	if (offline !== undefined && !online && session === null)
		return <>{offline(retrySession)}</>;
	if (sessionState.status === "failed")
		return (
			<Failed
				failure={sessionState.reason === "network" ? "network" : "unknown"}
				onRetry={retrySession}
			/>
		);
	if (session === null) return <Loading />;
	return member ? children : <JoinPrompt next={next} />;
}

export function WalletScreen({
	offline,
}: {
	readonly offline?: OfflineFallback;
} = {}) {
	return (
		<MemberOnly next="card" offline={offline}>
			<MemberWallet offline={offline} />
		</MemberOnly>
	);
}
