import config from "virtual:mini-app-config";
import {
	LEGAL_LABEL_KEYS,
	type LegalState,
	legalTitle as legalTitleOf,
} from "@fnb/ordering";
import type { LegalDocumentKind, Translate } from "@fnb/zalo-mini";
import { useI18n } from "@fnb/zalo-mini/react";
import { lazy, Suspense, useCallback, useState } from "react";
import { useCustomerData } from "../data/customer-data";
import { quietButton } from "../ui";

// The legal popups of this build: @fnb/ordering's (legal/legal.tsx) with the build's app name and this app's customer
// data. The popup and the markdown it draws load when the customer opens one, off the first screen's budget (G-107).

const LegalPopupView = lazy(async () => ({
	default: (await import("@fnb/ordering/legal-popup")).LegalPopupView,
}));

export {
	LEGAL_LABEL_KEYS,
	LEGAL_TITLE_KEYS,
	LegalContent,
	type LegalState,
	pickDocument,
} from "@fnb/ordering";

export function legalTitle(
	t: Translate,
	kind: LegalDocumentKind,
	appName: string = config.app.title,
): string {
	return legalTitleOf(t, kind, appName);
}

export function LegalPopup({
	kind,
	onClose,
}: {
	readonly kind: LegalDocumentKind;
	readonly onClose: () => void;
}) {
	const { home, reloadHome, sessionState, retrySession } = useCustomerData();
	const onRetry = sessionState.status === "failed" ? retrySession : reloadHome;
	const state: LegalState =
		home.status === "ready"
			? { status: "ready", legal: home.data.legal }
			: home.status === "loading"
				? { status: "loading" }
				: { status: "failed" };
	return (
		<Suspense fallback={null}>
			<LegalPopupView
				kind={kind}
				appName={config.app.title}
				state={state}
				onRetry={onRetry}
				onClose={onClose}
			/>
		</Suspense>
	);
}

export function useLegalPopup() {
	const [open, setOpen] = useState<LegalDocumentKind | null>(null);
	const close = useCallback(() => setOpen(null), []);
	const popup =
		open === null ? null : <LegalPopup kind={open} onClose={close} />;
	return { open: setOpen, popup };
}

export function LegalButtons() {
	const { t } = useI18n();
	const { open, popup } = useLegalPopup();
	return (
		<>
			<div className="flex flex-wrap items-center justify-center gap-x-2">
				<button
					type="button"
					className={quietButton}
					onClick={() => open("privacy_notice")}
				>
					{t(LEGAL_LABEL_KEYS.privacy_notice)}
				</button>
				<button
					type="button"
					className={quietButton}
					onClick={() => open("mini_app_terms")}
				>
					{t(LEGAL_LABEL_KEYS.mini_app_terms)}
				</button>
			</div>
			{popup}
		</>
	);
}
