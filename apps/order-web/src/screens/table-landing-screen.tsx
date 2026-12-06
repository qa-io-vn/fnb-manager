import config from "virtual:order-web-config";
import { primaryButton, Screen, Spinner, useOrdering } from "@fnb/ordering";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { useEffect } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { tableRefusalOutcome } from "../refusals";
import { useGuest } from "../session/guest-provider";
import { CallStaffButton } from "../table/call-sheet";
import { tableEntryFrom } from "../table/table";
import { useTableLabel } from "../table/use-table-label";
import { ForgottenNotice, PrivacyLine, RetryButton } from "./landing-screen";

// #/s/<store>?t=<token>: the scan landing of a table's card (2.3 table screen 1). The token is read from the fragment,
// sent once through the table gate (web-order-session, mode table), then taken out of the address so a shared or
// bookmarked page never carries it. The landing shows the table the server named ("Bàn 5, chào bạn."), whether the
// shop takes orders now, "Xem thực đơn", "Gọi nhân viên", the privacy line. A reload opens the kept session while its
// gate holds; after 12 hours, or without a card, it asks to scan the table's QR again.

function TableGateState() {
	const { t } = useI18n();
	const guest = useGuest();
	const { state } = guest;
	switch (state.status) {
		case "idle":
		case "connecting":
			return (
				<p
					role="status"
					className="flex items-center gap-2 text-body text-ink-muted"
					data-testid="landing-connecting"
				>
					<Spinner />
					{t("table.landing.connecting")}
				</p>
			);
		case "refused":
		case "later":
		case "failed": {
			const code = state.status === "failed" ? state.reason : state.refusal;
			const outcome = tableRefusalOutcome(code);
			return (
				<div
					className="flex flex-col gap-3"
					data-testid="landing-refused"
					data-refusal={code}
				>
					<p
						role="alert"
						className="rounded-card-xl bg-warning-soft px-4 py-3 text-body text-ink"
						data-testid="landing-refusal-text"
					>
						{t(outcome.key)}
					</p>
					{state.status === "refused" ? null : (
						<RetryButton
							retryAt={state.status === "later" ? state.retryAt : null}
							onRetry={guest.retry}
						/>
					)}
				</div>
			);
		}
		default:
			return null;
	}
}

function Hero({ label }: { readonly label: string | null }) {
	const { t, language } = useI18n();
	const { menu } = useOrdering();
	const accepting =
		menu.status === "ready" ? menu.data.ordering.accepting : null;
	const reason = menu.status === "ready" ? menu.data.ordering.reason : null;
	const name = config.title[language] || config.title.vi;
	return (
		<div
			className="-mx-4 -mt-5 flex flex-col gap-3 bg-hero px-5 pt-7 pb-8 text-hero-ink"
			data-testid="table-hero"
		>
			<p className="text-[12px] font-bold uppercase tracking-[0.12em]">
				<span aria-hidden="true" className="text-badge">
					●{" "}
				</span>
				{t("table.landing.kicker")}
			</p>
			<h1
				className="font-display text-[30px] leading-tight font-extrabold"
				data-testid="landing-table"
			>
				{label === null ? name : t("table.landing.hello", { table: label })}
			</h1>
			{label !== null && name !== "" ? (
				<p className="text-body opacity-85" data-testid="landing-store">
					{name}
				</p>
			) : (
				<p className="text-body opacity-85" data-testid="landing-store">
					{menu.status === "ready" ? menu.data.store.name : ""}
				</p>
			)}
			{accepting === null ? null : (
				<p
					className="text-body font-semibold"
					data-testid="landing-accepting"
					data-accepting={accepting ? "yes" : "no"}
				>
					<span
						aria-hidden="true"
						className={accepting ? "text-positive" : "text-warning"}
					>
						●{" "}
					</span>
					{accepting
						? t("table.landing.accepting")
						: `${t("table.landing.notAccepting")}${reason === null ? "" : ` · ${t(`order.reason.${reason}`)}`}`}
				</p>
			)}
		</div>
	);
}

function ReadyTable() {
	const { t } = useI18n();
	const navigate = useNavigate();
	const { menu, table } = useOrdering();
	const label = useTableLabel();
	if (table?.state === "refused")
		return (
			<p
				role="alert"
				className="rounded-card-xl bg-warning-soft px-4 py-3 text-body text-ink"
				data-testid="landing-refused"
				data-refusal={table.refusal}
			>
				{t(tableRefusalOutcome(table.refusal).key)}
			</p>
		);
	return (
		<>
			<Hero label={label} />
			{menu.status === "loading" ? (
				<p
					role="status"
					className="flex items-center gap-2 text-body text-ink-muted"
				>
					<Spinner />
					{t("customer.loading")}
				</p>
			) : null}
			{menu.status === "failed" ? (
				<p
					role="alert"
					className="rounded-card-xl bg-negative-soft px-4 py-3 text-body text-negative"
				>
					{t("customer.error.network")}
				</p>
			) : null}
			<button
				type="button"
				className={primaryButton}
				data-action="primary"
				disabled={menu.status !== "ready"}
				onClick={() => navigate("/thuc-don")}
				data-testid="landing-menu"
			>
				{t("table.landing.viewMenu")} →
			</button>
			<p className="text-center text-[13px] text-ink-muted">
				{t("table.landing.noApp")}
			</p>
			<CallStaffButton />
			<Link
				to="/ban"
				className="text-center text-body text-ink underline underline-offset-4"
				data-testid="landing-tab"
			>
				{t("table.header.tab")}
			</Link>
			<p
				className="rounded-card-xl border-card border-line/60 bg-surface-raised px-4 py-3 text-[13px] text-ink-muted"
				data-testid="landing-wrong-table"
			>
				{t("table.landing.wrongTable")}
			</p>
			<PrivacyLine />
		</>
	);
}

export function TableLandingScreen() {
	const { t } = useI18n();
	const { store: param } = useParams();
	const { search } = useLocation();
	const navigate = useNavigate();
	const guest = useGuest();
	const entry = tableEntryFrom(param, search);
	const forgotten = guest.state.status === "forgotten";
	const { connect, store: connected } = guest;
	const store = entry?.store ?? null;
	const token = entry?.token ?? null;
	useEffect(() => {
		if (store === null) return;
		if (token !== null) {
			// a card scanned now: through the gate with its token, then out of the address
			connect(store, token);
			navigate(`/s/${store}`, { replace: true });
			return;
		}
		// a reload or a link without the token: the kept session while its gate holds, else "scan again"
		if (!forgotten && connected !== store) connect(store, null);
	}, [store, token, forgotten, connected, connect, navigate]);

	return (
		<Screen testId="landing">
			<ForgottenNotice />
			{store === null ? (
				<p className="text-body text-ink" data-testid="landing-no-store">
					{t("table.landing.noCard")}
				</p>
			) : guest.state.status === "ready" && connected === store ? (
				<ReadyTable />
			) : forgotten ? (
				<p className="text-body text-ink" data-testid="landing-no-store">
					{t("table.landing.noCard")}
				</p>
			) : (
				<TableGateState />
			)}
		</Screen>
	);
}
