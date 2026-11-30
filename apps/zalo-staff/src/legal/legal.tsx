import type { StaffNotice } from "@fnb/zalo-mini";
import { Popup, useI18n } from "@fnb/zalo-mini/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { quietButton, secondaryButton, shownDate } from "../ui";
import { MarkdownText } from "./markdown";

// The staff app's legal texts. Its "Quyền riêng tư" is the staff notice the shop published (what the app keeps about a
// staff member and why), never the customer privacy notice; and until the shop has terms written for staff, its
// "Điều khoản sử dụng" says that none apply and points to the staff notice. A notice the shop has not published is
// said as such, with no retry; only a notice that failed to load offers one (deep dive B20).

/** Reads the published staff notice: null when the shop has published none, a rejection when it could not be read. */
export type StaffNoticeLoader = () => Promise<StaffNotice | null>;

export type StaffLegalKind = "notice" | "terms";

type NoticeLoad =
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly notice: StaffNotice }
	| { readonly status: "unpublished" }
	| { readonly status: "failed" };

function NoticeBody({ load }: { readonly load: StaffNoticeLoader }) {
	const { t } = useI18n();
	const [state, setState] = useState<NoticeLoad>({ status: "loading" });
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	const fetchNotice = useCallback(() => {
		setState({ status: "loading" });
		load().then(
			(notice) => {
				if (!mounted.current) return;
				setState(
					notice === null
						? { status: "unpublished" }
						: { status: "ready", notice },
				);
			},
			() => {
				if (mounted.current) setState({ status: "failed" });
			},
		);
	}, [load]);
	useEffect(() => {
		fetchNotice();
	}, [fetchNotice]);
	switch (state.status) {
		case "loading":
			return (
				<p
					role="status"
					aria-live="polite"
					className="flex items-center gap-3 text-body text-ink"
				>
					<span
						aria-hidden="true"
						className="size-5 animate-spin rounded-full border-2 border-line border-t-accent"
					/>
					{t("legal.loading")}
				</p>
			);
		case "unpublished":
			return (
				<p className="text-body text-ink" data-testid="legal-unpublished">
					{t("legal.notice.unpublished")}
				</p>
			);
		case "failed":
			return (
				<div className="flex flex-col gap-3">
					<p role="alert" className="text-body text-ink">
						{t("legal.unavailable")}
					</p>
					<button
						type="button"
						className={secondaryButton}
						onClick={fetchNotice}
					>
						{t("entry.retry")}
					</button>
				</div>
			);
		case "ready":
			return (
				<div className="flex flex-col gap-3" data-testid="legal-document">
					<h3 className="text-body font-semibold text-ink">
						{state.notice.title}
					</h3>
					<p className="text-sm text-ink-muted" data-testid="legal-version">
						{t("legal.version", {
							version: state.notice.version,
							date: shownDate(state.notice.publishedAt),
						})}
					</p>
					<MarkdownText markdown={state.notice.bodyMarkdown} headingLevel={4} />
				</div>
			);
	}
}

export function LegalPopup({
	kind,
	load,
	onClose,
	onOpen,
}: {
	readonly kind: StaffLegalKind;
	/** Null before the person is signed in: the notice is then read in the next step, before pairing. */
	readonly load: StaffNoticeLoader | null;
	readonly onClose: () => void;
	readonly onOpen: (kind: StaffLegalKind) => void;
}) {
	const { t } = useI18n();
	if (kind === "terms") {
		return (
			<Popup title={t("legal.terms")} onClose={onClose} testId="legal-terms">
				<div className="flex flex-col gap-3">
					<p className="text-body text-ink" data-testid="legal-terms-none">
						{t("legal.terms.none")}
					</p>
					<button
						type="button"
						className={secondaryButton}
						onClick={() => onOpen("notice")}
					>
						{t("legal.terms.openNotice")}
					</button>
				</div>
			</Popup>
		);
	}
	return (
		<Popup
			title={t("legal.privacy")}
			onClose={onClose}
			testId="legal-staff-notice"
		>
			{load === null ? (
				<p className="text-body text-ink" data-testid="legal-next-step">
					{t("legal.notice.nextStep")}
				</p>
			) : (
				<NoticeBody load={load} />
			)}
		</Popup>
	);
}

export function LegalButtons({
	load,
}: {
	readonly load: StaffNoticeLoader | null;
}) {
	const { t } = useI18n();
	const [open, setOpen] = useState<StaffLegalKind | null>(null);
	const close = useCallback(() => setOpen(null), []);
	return (
		<>
			<div className="flex flex-wrap items-center justify-center gap-x-2">
				<button
					type="button"
					className={quietButton}
					onClick={() => setOpen("notice")}
				>
					{t("legal.privacy")}
				</button>
				<button
					type="button"
					className={quietButton}
					onClick={() => setOpen("terms")}
				>
					{t("legal.terms")}
				</button>
			</div>
			{open === null ? null : (
				<LegalPopup
					key={open}
					kind={open}
					load={load}
					onClose={close}
					onOpen={setOpen}
				/>
			)}
		</>
	);
}
