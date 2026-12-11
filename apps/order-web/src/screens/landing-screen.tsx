import config from "virtual:order-web-config";
import {
	deliveryOpen,
	feeWords,
	minimumOf,
	orderingFor,
	pageVisible,
	primaryButton,
	rowButton,
	Screen,
	Spinner,
	secondaryButton,
	useLegalPopup,
	useNow,
	useOrdering,
} from "@fnb/ordering";
import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { useEffect, useRef } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { refusalOffersContact, refusalOutcome } from "../refusals";
import { useGuest } from "../session/guest-provider";
import { STORE_CODE_PATTERN } from "../session/guest-session";
import { ShopContact } from "../shop-contact";
import { hoursOfRefusal, reopeningOf } from "../shop-hours";

// #/giao-hang: the site's landing for delivery (design proposal 2.3, mockups "landing"). The store comes from the
// address (#/giao-hang/<code>) or, for a brand of one store, from the build; a brand of several lists them. Once a store
// is chosen the guest passes the delivery gate (web-order-session); the page then shows whether the store takes a
// delivery now, its zones with the fee in words ("Miễn phí giao", "Phí giao 15.000 ₫"), the privacy line with the
// notice's version, and "Xem thực đơn". Where the gate refuses, or the store takes no delivery now, a brand that gave its
// contact (webOrdering.contact) has it shown under the words: its Zalo chat, its phone, its website, and the hours
// the refusal tells (shop-contact.tsx); a brand that gave none has the words alone, as before. A landing without a
// store (the bare address of a brand of several stores, a code that is no code) sends the guest to the shop's own
// link, so it shows the contact too. A closed shop's refusal names its next opening: once that instant has passed on a
// page left open, the landing asks the gate again, once, so the guest who comes back in the morning is not told the
// shop opens "tomorrow".

/** The store the landing opens: the address's, else the only one the build names. */
export function storeToOpen(
	param: string | undefined,
	stores: readonly { readonly code: string }[],
): string | null {
	if (param !== undefined) return STORE_CODE_PATTERN.test(param) ? param : null;
	return stores.length === 1 ? (stores[0]?.code ?? null) : null;
}

/**
 * The whole minutes left before a limit lets the guest try again (the function's retry-after), at least 1; null once
 * it has passed or when there is no wait.
 */
export function minutesToWait(
	retryAt: number | null,
	now: number,
): number | null {
	if (retryAt === null || retryAt <= now) return null;
	return Math.max(1, Math.ceil((retryAt - now) / 60_000));
}

export function RetryButton({
	retryAt,
	onRetry,
}: {
	readonly retryAt: number | null;
	readonly onRetry: () => void;
}) {
	const { t } = useI18n();
	const now = useNow(1000);
	const wait = minutesToWait(retryAt, now);
	return (
		<button
			type="button"
			className={secondaryButton}
			disabled={wait !== null}
			onClick={onRetry}
			data-testid="landing-retry"
			data-wait={wait ?? 0}
		>
			{wait === null
				? t("web.landing.retry")
				: t("web.landing.retryIn", { minutes: wait })}
		</button>
	);
}

/** how often a refused landing looks whether the opening its refusal names has passed */
export const REOPEN_CHECK_MS = 30_000;

/**
 * Asks again (`ask`) once an instant has passed while the page is open and on show: looked at every 30 seconds and
 * when the page is shown again. Once for each instant: an answer that names the same opening again (a phone whose
 * clock runs ahead of the shop's) is not asked about a second time, so the gate's limits are never spent in a loop;
 * a page in the background asks nothing until someone looks at it.
 */
export function useAskAgainAt(at: string | null, ask: () => void): void {
	const asked = useRef<string | null>(null);
	useEffect(() => {
		if (at === null) return;
		const due = Date.parse(at);
		if (Number.isNaN(due)) return;
		const look = () => {
			if (asked.current === at || Date.now() < due || !pageVisible()) return;
			asked.current = at;
			ask();
		};
		const timer = setInterval(look, REOPEN_CHECK_MS);
		document.addEventListener("visibilitychange", look);
		window.addEventListener("pageshow", look);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", look);
			window.removeEventListener("pageshow", look);
		};
	}, [at, ask]);
}

function GateState() {
	const { t } = useI18n();
	const guest = useGuest();
	const { state } = guest;
	// a closed shop's refusal is true until the opening it names: the gate is asked again then
	useAskAgainAt(
		state.status === "refused" && state.refusal === "not_accepting"
			? reopeningOf(hoursOfRefusal(state.ordering))
			: null,
		guest.retry,
	);
	switch (state.status) {
		case "connecting":
		case "idle":
			return (
				<p
					role="status"
					className="flex items-center gap-2 text-body text-ink-muted"
					data-testid="landing-connecting"
				>
					<Spinner />
					{t("web.landing.connecting")}
				</p>
			);
		case "refused":
		case "later":
		case "failed": {
			const code = state.status === "failed" ? state.reason : state.refusal;
			const outcome = refusalOutcome(code);
			return (
				<div
					className="flex flex-col gap-3"
					data-testid="landing-refused"
					data-refusal={code}
				>
					<p
						role="alert"
						className="rounded-card-xl bg-warning-soft px-4 py-3 text-body text-ink"
					>
						{t(outcome.key)}
					</p>
					{state.status === "refused" ? null : (
						<RetryButton
							retryAt={state.status === "later" ? state.retryAt : null}
							onRetry={guest.retry}
						/>
					)}
					{refusalOffersContact(code) ? (
						<ShopContact
							hours={
								state.status === "refused"
									? hoursOfRefusal(state.ordering)
									: null
							}
						/>
					) : null}
				</div>
			);
		}
		default:
			return null;
	}
}

function Zones() {
	const { t } = useI18n();
	const { menu } = useOrdering();
	if (menu.status !== "ready") return null;
	const zones = menu.data.delivery.zones;
	if (zones.length === 0) return null;
	return (
		<section
			className="flex flex-col gap-2"
			aria-labelledby="landing-zones"
			data-testid="landing-zones"
		>
			<h2
				id="landing-zones"
				className="text-[13px] font-semibold uppercase tracking-wide text-ink-muted"
			>
				{t("web.landing.zones")}
			</h2>
			<ul className="flex flex-col gap-2">
				{zones.map((zone) => {
					const fee = feeWords(zone.fee);
					const minimum = minimumOf(zone);
					return (
						<li
							key={zone.id}
							className="rounded-card-xl border-card border-line/60 bg-surface-raised px-4 py-3"
							data-testid="landing-zone"
						>
							<p className="text-body font-medium text-ink">{zone.name}</p>
							<p className="text-[13px] text-ink-muted">
								{[
									fee.kind === "free"
										? t("web.landing.zoneFree")
										: t("web.landing.zoneFee", {
												amount: formatVnd(fee.amount),
											}),
									t("web.landing.zoneEta", { minutes: zone.etaMinutes }),
									...(minimum === null
										? []
										: [
												t("web.landing.zoneMinimum", {
													amount: formatVnd(minimum),
												}),
											]),
								].join(" · ")}
							</p>
						</li>
					);
				})}
			</ul>
		</section>
	);
}

export function PrivacyLine() {
	const { t } = useI18n();
	const { legal } = useGuest();
	const { open, popup } = useLegalPopup();
	const version = legal.status === "ready" ? legal.data.policyVersion : null;
	return (
		<div
			className="flex flex-col gap-1 text-[13px] text-ink-muted"
			data-testid="landing-privacy"
		>
			<p>{t("web.privacy.line")}</p>
			{version === null ? null : (
				<p data-testid="landing-policy-version" data-version={version}>
					{t("web.privacy.version", { version })}{" "}
					<button
						type="button"
						className="text-ink underline underline-offset-4"
						onClick={() => open("privacy_notice")}
						data-testid="landing-privacy-open"
					>
						{t("web.privacy.open")}
					</button>
				</p>
			)}
			{popup}
		</div>
	);
}

function ReadyLanding() {
	const { t } = useI18n();
	const navigate = useNavigate();
	const { menu, orders } = useOrdering();
	if (menu.status === "loading")
		return (
			<p
				role="status"
				className="flex items-center gap-2 text-body text-ink-muted"
			>
				<Spinner />
				{t("customer.loading")}
			</p>
		);
	if (menu.status === "failed")
		return (
			<p
				role="alert"
				className="rounded-card-xl bg-negative-soft px-4 py-3 text-body text-negative"
			>
				{t("customer.error.network")}
			</p>
		);
	const accepting = deliveryOpen(menu.data);
	const hasOrders = orders.status === "ready" && orders.data.orders.length > 0;
	return (
		<>
			<div className="flex flex-col gap-1">
				<h1
					className="text-[22px] font-semibold text-ink"
					data-testid="landing-store"
				>
					{menu.data.store.name}
				</h1>
				{menu.data.store.address === null ? null : (
					<p className="text-body text-ink-muted">{menu.data.store.address}</p>
				)}
				<p
					className={`text-body font-medium ${accepting ? "text-positive" : "text-warning"}`}
					data-testid="landing-accepting"
					data-accepting={accepting ? "yes" : "no"}
				>
					{t(accepting ? "web.landing.accepting" : "web.landing.notAccepting")}
				</p>
			</div>
			{accepting ? null : (
				<ShopContact
					hours={orderingFor(menu.data, "delivery")}
					tone="secondary"
				/>
			)}
			<Zones />
			<button
				type="button"
				className={primaryButton}
				data-action="primary"
				onClick={() => navigate("/thuc-don")}
				data-testid="landing-menu"
			>
				{t("web.landing.viewMenu")}
			</button>
			{hasOrders ? (
				<Link
					to="/don-hang"
					className={secondaryButton}
					data-testid="landing-orders"
				>
					{t("web.landing.myOrders")}
				</Link>
			) : null}
			<PrivacyLine />
		</>
	);
}

export function ForgottenNotice() {
	const { t } = useI18n();
	const { state } = useGuest();
	if (state.status !== "forgotten") return null;
	const { outcome } = state;
	return (
		<p
			role="status"
			className="rounded-card-xl bg-positive-soft px-4 py-3 text-body text-ink"
			data-testid="forget-done"
		>
			{outcome.server === "done"
				? t("web.forget.doneServer", {
						blanked: outcome.blanked,
						waiting: outcome.waiting,
					})
				: outcome.server === "failed"
					? t("web.forget.serverFailed")
					: t("web.forget.done")}
		</p>
	);
}

export function LandingScreen() {
	const { t } = useI18n();
	const { store: param } = useParams();
	const guest = useGuest();
	const stores = config.webOrdering.stores;
	const code = storeToOpen(param, stores);
	const forgotten = guest.state.status === "forgotten";
	const { connect, store: connected } = guest;
	useEffect(() => {
		// after "Xoá dữ liệu trên máy này" nothing is minted again until the guest asks
		if (code !== null && !forgotten && connected !== code) connect(code);
	}, [code, forgotten, connected, connect]);

	return (
		<Screen testId="landing">
			<p className="text-[13px] font-semibold uppercase tracking-wide text-ink-muted">
				{t("web.landing.delivery")}
			</p>
			<ForgottenNotice />
			{code === null ? (
				stores.length > 1 ? (
					<nav
						className="flex flex-col gap-2"
						aria-label={t("web.landing.chooseStore")}
						data-testid="landing-stores"
					>
						<h1 className="text-[20px] font-semibold text-ink">
							{t("web.landing.chooseStore")}
						</h1>
						{stores.map((store) => (
							<Link
								key={store.code}
								to={`/giao-hang/${store.code}`}
								className={rowButton}
								data-testid="landing-store-link"
							>
								{store.name}
							</Link>
						))}
					</nav>
				) : (
					<>
						<p className="text-body text-ink" data-testid="landing-no-store">
							{t("web.landing.noStore")}
						</p>
						{/* the words send the guest to the shop's own link: its contact is the way there */}
						<ShopContact />
					</>
				)
			) : forgotten ? (
				<button
					type="button"
					className={primaryButton}
					onClick={() => connect(code)}
					data-testid="landing-start"
				>
					{t("web.landing.viewMenu")}
				</button>
			) : guest.state.status === "ready" && connected === code ? (
				<ReadyLanding />
			) : (
				<GateState />
			)}
		</Screen>
	);
}
