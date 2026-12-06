import type { LegalDocumentKind } from "@fnb/zalo-mini";
import { useI18n } from "@fnb/zalo-mini/i18n";
import type { CustomerLegal } from "@fnb/zalo-mini/loyalty";
import { Popup } from "@fnb/zalo-mini/ui-kit";
import { isoDateIn, shownDate } from "../time";
import { secondaryButton } from "../ui";
import { type LegalState, legalTitle, pickDocument } from "./legal";
import { MarkdownText } from "./markdown";

// The popup of a legal text, apart from legal.tsx so a host can load it (and the markdown it draws) only when the
// customer opens one: @fnb/ordering/legal-popup.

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
