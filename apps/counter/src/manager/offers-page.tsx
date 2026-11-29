import { useI18n } from "@fnb/zalo-mini/i18n";
import { ChipGroup, StatusPill, Toggle } from "@fnb/zalo-mini/ui-kit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { RpcError } from "../lib/rpc";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { dayAndClock } from "../lib/time";
import { Dialog } from "../ui/dialog";
import {
	CupIcon,
	GiftIcon,
	PercentIcon,
	TagIcon,
	UpgradeIcon,
} from "../ui/icons";
import { button, card, Loading, PageTitle, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import { OfferFormDialog } from "./offer-form";
import {
	approvable,
	approveOffer,
	datesWords,
	dayWords,
	failureKey,
	managerOffers,
	minutesUntil,
	OFFER_STATES,
	type Offer,
	type OfferKind,
	type OfferState,
	type OffersPage as OffersAnswer,
	offersOf,
	refusalKey,
	ruleWords,
	switchable,
	switchOffer,
	tileTone,
	usageWords,
	type WriteAnswer,
	windowWords,
} from "./offers";
import { PromoCodesDialog } from "./promo-codes-dialog";

// Quản lý → Ưu đãi (S13, `/quan-ly/uu-dai`; GA-134, GA-135; ADR-075). The brand's native offers in four groups:
// running (with their count), drafts waiting for the owner, off and expired. Each card: a tile by kind, the title, the
// rule, the window, the dates and limits, the usage ("{n} khách đang giữ · Đã dùng {n} lần tuần này", or "Đang tắt"),
// a switch for an approved offer (switching off asks first: customers keep their vouchers but cannot use them), the
// owner's "Duyệt" for a draft, and its promo codes. The info card says the approval rule as it is today (the owner
// approves; K9/D6 is the owner's decision) and the weekly cap of promotional messages. "+ Tạo ưu đãi mới" opens the
// draft form. Owners and managers with every store; the database refuses everyone else (42501), and the page says so.

export { OFFERS_PATH } from "./offers";

const KIND_ICON: Readonly<Record<OfferKind, ReactNode>> = {
	free_item: <GiftIcon />,
	free_upgrade: <UpgradeIcon />,
	percent_off: <PercentIcon />,
	amount_off: <TagIcon />,
};

const STATE_TONE: Readonly<
	Record<OfferState, "positive" | "warning" | "neutral" | "badge">
> = {
	running: "positive",
	draft: "warning",
	off: "neutral",
	expired: "badge",
};

export function useOffers(enabled = true) {
	const { client } = useSession();
	const { store } = useStore();
	return useQuery({
		queryKey: ["offers", store.id],
		queryFn: () => managerOffers(client, store.id),
		refetchInterval: 60_000,
		retry: (count, error) =>
			!(
				error instanceof RpcError &&
				(error.forbidden || error.code === "22023")
			) && count < 1,
		enabled,
	});
}

function OfferCard({
	offer,
	page,
	busy,
	onSwitch,
	onApprove,
	onCodes,
}: {
	readonly offer: Offer;
	readonly page: OffersAnswer;
	readonly busy: boolean;
	readonly onSwitch: (on: boolean) => void;
	readonly onApprove: () => void;
	readonly onCodes: () => void;
}) {
	const { t } = useI18n();
	const usage = usageWords(offer, t);
	const terms = [
		datesWords(offer, t),
		offer.per_customer === null
			? t("promos.perCustomerAny")
			: t("promos.perCustomer", { count: offer.per_customer }),
		t("promos.validDays", { count: offer.valid_days }),
		offer.stores === null
			? t("promos.stores.all")
			: t("promos.stores.some", {
					stores: offer.stores.map((store) => store.name).join(", "),
				}),
	];
	return (
		<li
			className={`${card} flex flex-col gap-3 p-4`}
			data-testid="promo-card"
			data-kind={offer.kind}
			data-status={offer.state}
			data-offer={offer.id}
		>
			<div className="flex items-start gap-3">
				<span
					aria-hidden="true"
					className={`flex size-11 shrink-0 items-center justify-center rounded-card-xl ${tileTone(offer)}`}
					data-testid="promo-tile"
				>
					{offer.kind === "free_item" && offer.state === "running" ? (
						<CupIcon />
					) : (
						KIND_ICON[offer.kind]
					)}
				</span>
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<p className="flex flex-wrap items-center gap-2">
						<span
							className="min-w-0 break-words text-[15px] font-bold"
							data-testid="promo-name"
						>
							{offer.name}
						</span>
						<StatusPill tone={STATE_TONE[offer.state]} testId="promo-state">
							{t(`promos.state.${offer.state}`)}
						</StatusPill>
						{offer.state === "running" && !offer.started ? (
							<StatusPill tone="neutral" testId="promo-starts">
								{t("promos.notStarted", {
									date: dayWords(offer.valid_from ?? page.today),
								})}
							</StatusPill>
						) : null}
					</p>
					<p className="break-words text-[13px]" data-testid="promo-rule">
						{ruleWords(offer, t)}
					</p>
					{offer.window === null ? null : (
						<p className="text-[13px]" data-testid="promo-window">
							{windowWords(offer.window, t)}
						</p>
					)}
					<p
						className="break-words text-[13px] text-ink-muted"
						data-testid="promo-terms"
					>
						{terms.join(" · ")}
					</p>
					{offer.description === null ? null : (
						<p
							className="whitespace-pre-line break-words text-[13px] text-ink-muted"
							data-testid="promo-description"
						>
							{offer.description}
						</p>
					)}
					<p
						className={`text-xs font-semibold ${usage.tone === "positive" ? "text-positive" : "text-ink-muted"}`}
						data-testid="promo-usage"
					>
						{usage.text}
					</p>
					<p className="text-xs text-ink-muted" data-testid="promo-people">
						{[
							offer.created_by_name === null
								? null
								: t("promos.draftedBy", { name: offer.created_by_name }),
							offer.approved_at === null || offer.state === "draft"
								? null
								: t("promos.approvedOn", {
										date: dayAndClock(offer.approved_at),
									}),
						]
							.filter((part) => part !== null)
							.join(" · ")}
					</p>
				</div>
				{switchable(offer) ? (
					<Toggle
						label={t("promos.toggleLabel", { name: offer.name })}
						checked={offer.state === "running"}
						stateLabel={t(
							offer.state === "running"
								? "promos.toggle.on"
								: "promos.toggle.off",
						)}
						onChange={onSwitch}
						busy={busy}
						testId="promo-toggle"
					/>
				) : null}
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<button
					type="button"
					className={`${button.quiet} min-h-11`}
					aria-label={t("promos.codesLabel", { name: offer.name })}
					onClick={onCodes}
					data-testid="promo-codes"
				>
					{t("promos.codesButton", { count: offer.codes_total })}
				</button>
				{approvable(offer, page.may_approve) ? (
					<button
						type="button"
						className={`${button.primary} min-h-11`}
						aria-label={t("promos.approveLabel", { name: offer.name })}
						onClick={onApprove}
						data-testid="promo-approve"
					>
						{t("promos.approve")}
					</button>
				) : offer.state === "draft" ? (
					<span
						className="text-sm text-ink-muted"
						data-testid="promo-owner-approves"
					>
						{t("promos.ownerApproves")}
					</span>
				) : null}
			</div>
		</li>
	);
}

/** "Tắt ưu đãi?" or "Duyệt ưu đãi": one question, one call; the button ignores a second tap while it sends. */
function ConfirmDialog({
	title,
	question,
	detail,
	confirm,
	destructive,
	busy,
	message,
	onConfirm,
	onClose,
	testId,
}: {
	readonly title: string;
	readonly question: string;
	readonly detail: string;
	readonly confirm: string;
	readonly destructive: boolean;
	readonly busy: boolean;
	readonly message: string | null;
	readonly onConfirm: () => void;
	readonly onClose: () => void;
	readonly testId: string;
}) {
	const { t } = useI18n();
	return (
		<Dialog
			title={title}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			size="sm"
			testId={testId}
			footer={
				<>
					<button
						type="button"
						className={button.secondary}
						onClick={onClose}
						disabled={busy}
					>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						className={destructive ? button.destructive : button.primary}
						onClick={onConfirm}
						disabled={busy}
						aria-busy={busy}
						data-autofocus
						data-testid={`${testId}-confirm`}
					>
						{busy ? t("promos.sending") : confirm}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-2">
				<p
					className="text-body font-bold break-words"
					data-testid={`${testId}-question`}
				>
					{question}
				</p>
				<p className="text-body">{detail}</p>
				{message === null ? null : (
					<PlainNote tone="negative" testId={`${testId}-message`}>
						{message}
					</PlainNote>
				)}
			</div>
		</Dialog>
	);
}

export function OffersPage() {
	const { t } = useI18n();
	const { client } = useSession();
	const { store } = useStore();
	const { show } = useToast();
	const queryClient = useQueryClient();
	const [filter, setFilter] = useState<OfferState>("running");
	const [creating, setCreating] = useState(false);
	const [codesOf, setCodesOf] = useState<string | null>(null);
	const [switchingOff, setSwitchingOff] = useState<Offer | null>(null);
	const [approving, setApproving] = useState<Offer | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [message, setMessage] = useState<string | null>(null);
	const [dialogMessage, setDialogMessage] = useState<string | null>(null);
	const sending = useRef(false);
	const list = useOffers();
	const data = list.data;
	const reload = () =>
		void queryClient.invalidateQueries({ queryKey: ["offers", store.id] });

	/** A write's answer in words, the list read again whatever it said. */
	const said = (
		answer: WriteAnswer,
		done: (name: string) => string,
		name: string,
	): string | null => {
		reload();
		if (answer.refusal === null) {
			show(done(answer.offer?.name ?? name));
			return null;
		}
		return answer.refusal === "rate_limited"
			? t(refusalKey(answer.refusal), {
					minutes: minutesUntil(answer.retry_at, Date.now()),
				})
			: t(refusalKey(answer.refusal));
	};

	const send = (
		offer: Offer,
		call: () => Promise<WriteAnswer>,
		done: (name: string) => string,
		onEnd: (refused: string | null) => void,
		forbiddenKey = "promos.refusal.forbidden",
	) => {
		if (sending.current) return;
		sending.current = true;
		setBusy(offer.id);
		setMessage(null);
		call().then(
			(answer) => {
				sending.current = false;
				setBusy(null);
				onEnd(said(answer, done, offer.name));
			},
			(error: unknown) => {
				sending.current = false;
				setBusy(null);
				onEnd(
					t(
						error instanceof RpcError && error.forbidden
							? forbiddenKey
							: failureKey(error),
					),
				);
			},
		);
	};

	const switchOn = (offer: Offer) =>
		send(
			offer,
			() => switchOffer(client, offer.id, true),
			(name) => t("promos.switchedOn", { name }),
			setMessage,
		);

	const confirmOff = () => {
		const offer = switchingOff;
		if (offer === null) return;
		send(
			offer,
			() => switchOffer(client, offer.id, false),
			(name) => t("promos.switchedOff", { name }),
			(refused) => {
				if (refused === null) setSwitchingOff(null);
				setDialogMessage(refused);
			},
		);
	};

	const confirmApprove = () => {
		const offer = approving;
		if (offer === null) return;
		send(
			offer,
			() => approveOffer(client, offer.id),
			(name) => t("promos.approved", { name }),
			(refused) => {
				if (refused === null) setApproving(null);
				setDialogMessage(refused);
			},
			"promos.refusal.approveForbidden",
		);
	};

	const failed = list.isError
		? list.error instanceof RpcError && list.error.forbidden
			? "promos.scope"
			: list.error instanceof RpcError && list.error.code === "22023"
				? "promos.noBrand"
				: "common.failed"
		: null;
	const shown = data === undefined ? [] : offersOf(data, filter);
	const codesOffer =
		data === undefined || codesOf === null
			? null
			: (data.offers.find((offer) => offer.id === codesOf) ?? null);

	return (
		<div className="mx-auto flex max-w-5xl flex-col gap-4" data-testid="promos">
			<PageTitle>{t("promos.title")}</PageTitle>
			{data === undefined ? (
				failed === null ? (
					<Loading label={t("app.loading")} />
				) : (
					<PlainNote tone="warning" testId="promos-failed">
						{t(failed)}
					</PlainNote>
				)
			) : (
				<>
					<p className="text-body">
						{t("promos.brand", { brand: data.brand.name })}
					</p>
					<div className="-mx-4">
						<ChipGroup
							label={t("promos.filters")}
							chips={OFFER_STATES.map((key) => ({
								key,
								label: t(`promos.filter.${key}`, {
									count: data.counts[key],
								}),
							}))}
							selected={filter}
							onSelect={(key) => {
								setFilter(key as OfferState);
								setMessage(null);
							}}
							testId="promos-filter"
						/>
					</div>
					{message === null ? null : (
						<PlainNote tone="warning" testId="promos-message">
							{message}
						</PlainNote>
					)}
					{shown.length === 0 ? (
						<PlainNote testId="promos-empty">
							{t(`promos.empty.${filter}`)}
						</PlainNote>
					) : (
						<ul className="grid gap-3 lg:grid-cols-2" data-testid="promos-list">
							{shown.map((offer) => (
								<OfferCard
									key={offer.id}
									offer={offer}
									page={data}
									busy={busy === offer.id}
									onSwitch={(on) => {
										setMessage(null);
										setDialogMessage(null);
										if (on) switchOn(offer);
										else setSwitchingOff(offer);
									}}
									onApprove={() => {
										setMessage(null);
										setDialogMessage(null);
										setApproving(offer);
									}}
									onCodes={() => setCodesOf(offer.id)}
								/>
							))}
						</ul>
					)}
					{data.offers.length >= 200 ? (
						<p className="text-sm text-ink-muted" data-testid="promos-limited">
							{t("promos.limited")}
						</p>
					) : null}
					<p
						className="rounded-card-2xl border-card border-line-strong p-4 text-body"
						data-testid="promos-info"
					>
						{t("promos.info", { count: data.weekly_cap })}
					</p>
					<div className="flex flex-col sm:flex-row sm:justify-end">
						<button
							type="button"
							className={button.inverse}
							onClick={() => setCreating(true)}
							data-testid="promo-create"
						>
							{t("promos.create")}
						</button>
					</div>
				</>
			)}
			{creating && data !== undefined ? (
				<OfferFormDialog
					page={data}
					onClose={() => setCreating(false)}
					onSaved={(words) => {
						setCreating(false);
						setFilter("draft");
						show(words);
						reload();
					}}
				/>
			) : null}
			{codesOffer === null ? null : (
				<PromoCodesDialog
					offer={codesOffer}
					onClose={() => setCodesOf(null)}
					onCreated={reload}
				/>
			)}
			{switchingOff === null ? null : (
				<ConfirmDialog
					title={t("promos.offConfirm.title")}
					question={t("promos.offConfirm.body", { name: switchingOff.name })}
					detail={ruleWords(switchingOff, t)}
					confirm={t("promos.offConfirm.confirm")}
					destructive
					busy={busy === switchingOff.id}
					message={dialogMessage}
					onConfirm={confirmOff}
					onClose={() => setSwitchingOff(null)}
					testId="promo-off"
				/>
			)}
			{approving === null ? null : (
				<ConfirmDialog
					title={t("promos.approveConfirm.title")}
					question={`${approving.name}: ${ruleWords(approving, t)}`}
					detail={t("promos.approveConfirm.body")}
					confirm={t("promos.approveConfirm.confirm")}
					destructive={false}
					busy={busy === approving.id}
					message={dialogMessage}
					onConfirm={confirmApprove}
					onClose={() => setApproving(null)}
					testId="promo-approve-dialog"
				/>
			)}
		</div>
	);
}
