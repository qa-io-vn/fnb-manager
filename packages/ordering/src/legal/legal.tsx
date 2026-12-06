import type {
	LegalDocument,
	LegalDocumentKind,
	Translate,
} from "@fnb/zalo-mini";
import type { CustomerLegal } from "@fnb/zalo-mini/loyalty";

// The privacy notice and the terms (moved from the customer Mini App's legal-popups.tsx, which binds them to its build's
// app name and its customer data): their keys, titles and choice of document here; their popup in
// legal-popup-view.tsx, which a host loads when one opens. The texts are data: the host app gives its name and the
// published documents; nothing here reads a build-time module.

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

/** Where the texts are: still loading, read (each one published or not), or not read, which alone offers a retry. */
export type LegalState =
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly legal: CustomerLegal }
	| { readonly status: "failed" };
