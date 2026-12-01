import type { Language } from "../i18n";

// Kept apart from names.ts so the app's shell sets the language without loading the readers of names.

let namesLanguage: Language = "vi";

/** The language the cashier labels of report rows are written in (the app's language, set by the provider). */
export function setNamesLanguage(language: Language): void {
	namesLanguage = language;
}

export function namesLanguageNow(): Language {
	return namesLanguage;
}

/** The report functions that answer a cashier per row, read again when the language changes. */
export const CASHIER_FUNCTIONS: ReadonlySet<string> = new Set([
	"shift_review",
	"shift_adjustments",
]);
