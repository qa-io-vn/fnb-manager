import type { LegalDocumentKind } from "@fnb/zalo-mini";
import { type ReactNode, useCallback, useState } from "react";
import { useOrderingHost } from "../host/host";
import type { LegalState } from "./legal";
import { LegalPopupView } from "./legal-popup-view";

/** The legal popup of the ordering screens, with the host's name and the texts of the customer's home. */
export function useLegalPopup(): {
	readonly open: (kind: LegalDocumentKind) => void;
	readonly popup: ReactNode;
} {
	const { customer, legal } = useOrderingHost();
	const [open, setOpen] = useState<LegalDocumentKind | null>(null);
	const close = useCallback(() => setOpen(null), []);
	const { home, reloadHome, sessionState, retrySession } = customer;
	const state: LegalState =
		home.status === "ready"
			? { status: "ready", legal: home.data.legal }
			: home.status === "loading"
				? { status: "loading" }
				: { status: "failed" };
	const popup =
		open === null ? null : (
			<LegalPopupView
				kind={open}
				appName={legal.appName}
				state={state}
				onRetry={sessionState.status === "failed" ? retrySession : reloadHome}
				onClose={close}
			/>
		);
	return { open: setOpen, popup };
}
