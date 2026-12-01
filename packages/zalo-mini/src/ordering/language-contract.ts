// The bilingual menu and the customer's language (ADR-080, docs/api.md 3.37). The customer chooses "Theo Zalo"
// (follow_zalo: the language Zalo itself runs in), "Tiếng Việt" (vi) or "English" (en) in Tôi → Cài đặt; the app keeps
// the choice on the phone and the server on the customer's login (customer_set_language, read back by customer_wallet
// and customer_home). Every customer-facing menu text has a Vietnamese and an English field; the app shows the
// customer's language and falls back to Vietnamese field by field when the English one is empty. Order lines carry the
// English names snapshotted at placement; an older order has none and reads the Vietnamese ones. The counter and the
// staff app always show Vietnamese. The marks of an item are codes whose names come from catalogue keys a brand's copy
// pack may override (ADR-077), in the customer app and in the counter.

import type { Language } from "../i18n/translate";

export const LANGUAGE_FUNCTIONS = {
	setLanguage: "customer_set_language",
} as const;

export const CUSTOMER_LANGUAGES = ["follow_zalo", "vi", "en"] as const;
export type CustomerLanguage = (typeof CUSTOMER_LANGUAGES)[number];

/** A login that never chose follows Zalo's own language. */
export const DEFAULT_CUSTOMER_LANGUAGE: CustomerLanguage = "follow_zalo";

export function isCustomerLanguage(value: unknown): value is CustomerLanguage {
	return (
		typeof value === "string" &&
		(CUSTOMER_LANGUAGES as readonly string[]).includes(value)
	);
}

/**
 * The language an answer carries. A server from before ADR-080 answers none: the login then follows Zalo. Any other
 * value is no answer (an Error, as the other readers refuse what they do not know).
 */
export function readCustomerLanguage(value: unknown): CustomerLanguage {
	if (value === undefined || value === null) return DEFAULT_CUSTOMER_LANGUAGE;
	if (!isCustomerLanguage(value))
		throw new Error("malformed answer: customer language");
	return value;
}

export interface SetLanguageAnswer {
	readonly language: CustomerLanguage;
	/** false when the login already had this language (a double tap): nothing was written */
	readonly changed: boolean;
}

export function readSetLanguageAnswer(value: unknown): SetLanguageAnswer {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new Error("malformed answer: language answer");
	const row = value as Record<string, unknown>;
	if (!isCustomerLanguage(row.language))
		throw new Error("malformed answer: customer language");
	if (typeof row.changed !== "boolean")
		throw new Error("malformed answer: language changed");
	return { language: row.language, changed: row.changed };
}

/** customer_set_language's argument; anything but the three codes is refused before any call. */
export function setLanguageArgs(
	language: CustomerLanguage,
): Readonly<Record<string, unknown>> {
	if (!isCustomerLanguage(language))
		throw new Error("a language is follow_zalo, vi or en");
	return { p_language: language };
}

/** The language the app shows: the customer's choice, or Zalo's own language when the choice follows Zalo. */
export function effectiveLanguage(
	choice: CustomerLanguage,
	zaloLanguage: Language,
): Language {
	return choice === "follow_zalo" ? zaloLanguage : choice;
}

function present(text: string | null | undefined): text is string {
	return typeof text === "string" && text.trim() !== "";
}

/**
 * One menu text in the shown language: the English field when the language is English and it has a value, otherwise
 * the Vietnamese one. Each field falls back on its own (an item with an English name and no English description shows
 * the English name and the Vietnamese description).
 */
export function pickText(
	vi: string,
	en: string | null | undefined,
	language: Language,
): string {
	return language === "en" && present(en) ? en : vi;
}

/** pickText for an optional field (a description, a subtitle, a size label): null when neither language has it. */
export function pickOptionalText(
	vi: string | null | undefined,
	en: string | null | undefined,
	language: Language,
): string | null {
	if (language === "en" && present(en)) return en;
	return present(vi) ? vi : null;
}

/** An order line's item name for the customer's own view (the counter always reads itemName). */
export function lineItemName(
	line: { readonly itemName: string; readonly itemNameEn?: string | null },
	language: Language,
): string {
	return pickText(line.itemName, line.itemNameEn, language);
}

/** An order line's size label for the customer's own view; null for an item of one size. */
export function lineSizeLabel(
	line: {
		readonly sizeLabel: string | null;
		readonly sizeLabelEn?: string | null;
	},
	language: Language,
): string | null {
	return pickOptionalText(line.sizeLabel, line.sizeLabelEn, language);
}

/** A chosen topping's name (and, with group, its group's) for the customer's own view. */
export function chosenOptionText(
	option: {
		readonly name: string;
		readonly nameEn?: string | null;
		readonly group: string;
		readonly groupEn?: string | null;
	},
	language: Language,
): { readonly name: string; readonly group: string } {
	return {
		name: pickText(option.name, option.nameEn, language),
		group: pickText(option.group, option.groupEn, language),
	};
}

/** The marks of an item, in their fixed order: ★ best_seller, ✦ must_try, MỚI new. */
export const MENU_MARKS = ["best_seller", "must_try", "new"] as const;
export type MenuMark = (typeof MENU_MARKS)[number];

/**
 * The catalogue key of each mark's name: generic words in the shared catalogues ("Bán chạy" / "Best seller", "Nên
 * thử" / "Must try", "Mới" / "New") that a brand's copy pack may override.
 */
export const MENU_MARK_COPY_KEYS: Readonly<Record<MenuMark, string>> = {
	best_seller: "menu.mark.best_seller",
	must_try: "menu.mark.must_try",
	new: "menu.mark.new",
};

/** The symbol drawn before a mark's name (MỚI has none: its name is the badge). */
export const MENU_MARK_SYMBOLS: Readonly<Record<MenuMark, string | null>> = {
	best_seller: "★",
	must_try: "✦",
	new: null,
};

/** The known marks of an item's labels, each once, in the fixed order; an unknown code is left out. */
export function menuMarks(labels: readonly string[]): readonly MenuMark[] {
	return MENU_MARKS.filter((mark) => labels.includes(mark));
}
