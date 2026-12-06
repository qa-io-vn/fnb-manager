import {
	primaryButton,
	Spinner,
	secondaryButton,
	useOnline,
	useOrdering,
	useOrderingCustomer,
} from "@fnb/ordering";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { CALL_REASONS, type CallReason } from "@fnb/zalo-mini/ordering";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { tableRefusalOutcome } from "../refusals";
import { useGuest } from "../session/guest-provider";
import { calledText, reasonKey } from "./table";
import { useTableTab } from "./use-table-tab";

// The call sheet (2.3 table screen 8): "Gọi nhân viên" opens the reasons (Tính tiền, Thêm đá, Dọn bàn, Thêm chén/khăn,
// Khác); one tap sends customer_call_staff with it; the sheet then says "Đã gọi · Tính tiền" (the table's open call,
// from the tab, so every phone of the table sees it) until staff clear the call. "Gọi tính tiền" opens it on the bill.

interface CallSheetValue {
	/** opens the sheet; with a reason, sends it at once ("Gọi tính tiền") */
	open(reason?: CallReason): void;
}

const CallSheetContext = createContext<CallSheetValue | null>(null);

export function useCallSheet(): CallSheetValue {
	const value = useContext(CallSheetContext);
	if (value === null) throw new Error("useCallSheet needs a CallSheetProvider");
	return value;
}

export function CallSheetProvider({
	children,
}: {
	readonly children: ReactNode;
}) {
	const [shown, setShown] = useState<{
		readonly send: CallReason | null;
	} | null>(null);
	const open = useCallback(
		(reason?: CallReason) => setShown({ send: reason ?? null }),
		[],
	);
	const value = useMemo(() => ({ open }), [open]);
	return (
		<CallSheetContext.Provider value={value}>
			{children}
			{shown === null ? null : (
				<CallSheet send={shown.send} onClose={() => setShown(null)} />
			)}
		</CallSheetContext.Provider>
	);
}

/** "Gọi nhân viên" as a button anywhere on a table's page. */
export function CallStaffButton({
	reason,
	testId = "call-open",
	label,
	tone = "secondary",
}: {
	readonly reason?: CallReason;
	readonly testId?: string;
	readonly label?: string;
	readonly tone?: "primary" | "secondary";
}) {
	const { t } = useI18n();
	const { open } = useCallSheet();
	return (
		<button
			type="button"
			className={tone === "primary" ? primaryButton : secondaryButton}
			onClick={() => open(reason)}
			data-testid={testId}
		>
			{label ?? t("table.call.open")}
		</button>
	);
}

type Sent =
	| { readonly status: "idle" }
	| { readonly status: "sending"; readonly reason: CallReason }
	| { readonly status: "called"; readonly reasons: readonly CallReason[] }
	| { readonly status: "refused"; readonly key: string }
	| { readonly status: "failed" };

function CallSheet({
	send: sendFirst,
	onClose,
}: {
	readonly send: CallReason | null;
	readonly onClose: () => void;
}) {
	const { t } = useI18n();
	const online = useOnline();
	const guest = useGuest();
	const { client } = useOrdering();
	const { recover } = useOrderingCustomer();
	const { state: tab, reload } = useTableTab();
	const [sent, setSent] = useState<Sent>({ status: "idle" });
	const titleId = useId();
	const closeRef = useRef<HTMLButtonElement>(null);
	const store = guest.store;
	const token = guest.table?.token ?? null;

	const send = useCallback(
		(reason: CallReason) => {
			if (client === null || store === null || token === null) return;
			setSent({ status: "sending", reason });
			client.callStaff(store, token, reason).then(
				(answer) => {
					if (answer.state === "calling") {
						setSent({ status: "called", reasons: answer.reasons });
						reload();
						return;
					}
					setSent({
						status: "refused",
						key: tableRefusalOutcome(answer.refusal).key,
					});
				},
				(error: unknown) => {
					recover(error);
					setSent({ status: "failed" });
				},
			);
		},
		[client, store, token, recover, reload],
	);
	const sentFirst = useRef(false);
	useEffect(() => {
		if (sendFirst === null || sentFirst.current || client === null) return;
		sentFirst.current = true;
		send(sendFirst);
	}, [sendFirst, send, client]);
	useEffect(() => {
		closeRef.current?.focus();
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [onClose]);

	// the table's open call (every phone's) wins over this phone's last answer; cleared by staff, it goes
	const openCall =
		tab.status === "ready"
			? (tab.tab.call?.reasons ?? null)
			: sent.status === "called"
				? sent.reasons
				: null;
	return (
		<div
			className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center"
			data-testid="call-sheet-backdrop"
		>
			<div
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				className="flex max-h-[90dvh] w-full max-w-xl flex-col gap-4 overflow-y-auto rounded-t-sheet bg-surface-raised p-5 sm:rounded-sheet"
				data-testid="call-sheet"
			>
				<div className="flex items-start justify-between gap-3">
					<div className="flex min-w-0 flex-col gap-1">
						<h2 id={titleId} className="text-[19px] font-bold text-ink">
							{t("table.call.title")}
						</h2>
						<p className="text-body text-ink-muted">{t("table.call.lead")}</p>
					</div>
					<button
						ref={closeRef}
						type="button"
						className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-control text-body text-ink underline underline-offset-4"
						onClick={onClose}
						data-testid="call-close"
					>
						{t("table.call.close")}
					</button>
				</div>
				{openCall === null ? null : (
					<p
						role="status"
						className="rounded-card-xl bg-positive-soft px-4 py-3 text-body font-semibold text-ink"
						data-testid="call-called"
						data-reasons={openCall.join(",")}
					>
						{calledText(openCall, t)}
					</p>
				)}
				{sent.status === "called" ? (
					<p className="text-body text-ink" data-testid="call-toast">
						{t("table.call.toast")}
					</p>
				) : null}
				{sent.status === "refused" || sent.status === "failed" ? (
					<p
						role="alert"
						className="rounded-card-xl bg-warning-soft px-4 py-3 text-body text-ink"
						data-testid="call-problem"
					>
						{t(sent.status === "refused" ? sent.key : "table.call.failed")}
					</p>
				) : null}
				<ul className="grid grid-cols-2 gap-2" data-testid="call-reasons">
					{CALL_REASONS.map((reason) => {
						const asked = openCall?.includes(reason) ?? false;
						const sending = sent.status === "sending" && sent.reason === reason;
						return (
							<li
								key={reason}
								className={reason === "bill" ? "col-span-2" : undefined}
							>
								<button
									type="button"
									className={
										reason === "bill" ? primaryButton : secondaryButton
									}
									disabled={
										!online || sent.status === "sending" || token === null
									}
									aria-pressed={asked}
									onClick={() => send(reason)}
									data-testid="call-reason"
									data-reason={reason}
								>
									{sending ? <Spinner /> : null}
									{t(reasonKey(reason))}
									{asked ? " ✓" : ""}
								</button>
							</li>
						);
					})}
				</ul>
			</div>
		</div>
	);
}
