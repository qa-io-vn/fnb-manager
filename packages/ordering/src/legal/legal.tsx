import type {
	LegalDocument,
	LegalDocumentKind,
	Translate,
} from "@fnb/zalo-mini";
import { useI18n } from "@fnb/zalo-mini/i18n";
import type { CustomerLegal } from "@fnb/zalo-mini/loyalty";
import { Popup } from "@fnb/zalo-mini/ui-kit";
import { isoDateIn, shownDate } from "../time";
import { secondaryButton } from "../ui";
import { MarkdownText } from "./markdown";

// The privacy notice and the terms in a popup (moved from the customer Mini App's legal-popups.tsx, which binds them
// to its build's app name and its customer data). The texts are data: the host app gives its name and the published
// documents; nothing here reads a build-time module.

export const LEGAL_TITLE_KEYS: Readonly<Record<LegalDocumentKind, string>> = {
	privacy_notice: "legal.privacyTitle",
	mini_app_terms: "legal.termsTitle",
};

export const LEGAL_LABEL_KEYS: Readonly<Record<LegalDocumentKind, string>> = {
	privacy_notice: "legal.privacy",
	mini_app_terms: "legal.terms",
};

export function pickDocument(
	documents: readonly LegalDocument[],
	kind: LegalDocumentKind,
	language: "vi" | "en",
): LegalDocument | null {
	const ofKind = documents.filter((document) => document.kind === kind);
	return (
		ofKind.find((document) => document.language === language) ??
		ofKind.find((document) => document.language === "vi") ??
		ofKind[0] ??
		null
	);
}

export function legalTitle(
	t: Translate,
	kind: LegalDocumentKind,
	appName: string,
): string {
	return t(LEGAL_TITLE_KEYS[kind], { app: appName });
}

function LegalBody({
	legal,
	kind,
}: {
	readonly legal: CustomerLegal;
	readonly kind: LegalDocumentKind;
}) {
	const { t, language } = useI18n();
	const document = pickDocument(legal.documents, kind, language);
	if (document === null) {
		return (
			<p className="text-body text-ink" data-testid="legal-unpublished">
				{t("legal.notPublished")}
			</p>
		);
	}
	return (
		<div className="flex flex-col gap-3" data-testid="legal-document">
			{legal.entityName === null ? null : (
				<p className="text-body text-ink" data-testid="legal-entity">
					{t("legal.entity", { entity: legal.entityName })}
				</p>
			)}
			<p className="text-sm text-ink-muted" data-testid="legal-version">
				{t("legal.version", {
					version: document.version,
					date: shownDate(isoDateIn(Date.parse(document.publishedAt))),
				})}
			</p>
			<MarkdownText markdown={document.bodyMarkdown} />
		</div>
	);
}

/** Where the texts are: still loading, read (each one published or not), or not read, which alone offers a retry. */
export type LegalState =
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly legal: CustomerLegal }
	| { readonly status: "failed" };

export function LegalContent({
	state,
	kind,
	onRetry,
}: {
	readonly state: LegalState;
	readonly kind: LegalDocumentKind;
	readonly onRetry: () => void;
}) {
	const { t } = useI18n();
	if (state.status === "ready")
		return <LegalBody legal={state.legal} kind={kind} />;
	if (state.status === "loading")
		return (
			<p role="status" className="text-body text-ink">
				{t("customer.loading")}
			</p>
		);
	return (
		<div className="flex flex-col gap-3">
			<p role="alert" className="text-body text-ink">
				{t("legal.unavailable")}
			</p>
			<button type="button" className={secondaryButton} onClick={onRetry}>
				{t("customer.retry")}
			</button>
		</div>
	);
}

/** The popup of one legal text, with the host app's name in its title. */
export function LegalPopupView({
	kind,
	appName,
	state,
	onRetry,
	onClose,
}: {
	readonly kind: LegalDocumentKind;
	readonly appName: string;
	readonly state: LegalState;
	readonly onRetry: () => void;
	readonly onClose: () => void;
}) {
	const { t } = useI18n();
	return (
		<Popup
			title={legalTitle(t, kind, appName)}
			onClose={onClose}
			testId={`legal-${kind}`}
		>
			<LegalContent state={state} kind={kind} onRetry={onRetry} />
		</Popup>
	);
}
