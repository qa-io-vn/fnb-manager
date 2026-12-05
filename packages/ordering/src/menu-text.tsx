import type { Language, Translate } from "@fnb/zalo-mini";
import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	MENU_MARK_COPY_KEYS,
	MENU_MARK_SYMBOLS,
	type MenuMark,
	menuMarks,
	pickText,
} from "@fnb/zalo-mini/ordering";
import { StatusPill } from "@fnb/zalo-mini/ui-kit";

// The bilingual menu in the customer's screens (ADR-080, screen 29): every menu text is picked in the customer's
// language with pickText and pickOptionalText (language-contract.ts), each field falling back to Vietnamese on its own.
// A Vietnamese text shown in an English screen is marked lang="vi", so a screen reader reads it in Vietnamese. The marks
// are codes whose names come from catalogue keys (menu.mark.*) a brand's copy pack may override.

function present(text: string | null | undefined): text is string {
	return typeof text === "string" && text.trim() !== "";
}

/** "vi" when the text shown is the Vietnamese fallback of an English screen, else undefined (the screen's language). */
export function fallbackLang(
	en: string | null | undefined,
	language: Language,
): "vi" | undefined {
	return language === "en" && !present(en) ? "vi" : undefined;
}

/** A menu text in the customer's language; its Vietnamese fallback in an English screen is marked lang="vi". */
export function MenuText({
	vi,
	en,
}: {
	readonly vi: string;
	readonly en?: string | null | undefined;
}) {
	const { language } = useI18n();
	const lang = fallbackLang(en, language);
	const text = pickText(vi, en, language);
	return lang === undefined ? text : <span lang={lang}>{text}</span>;
}

/** A mark's words: its symbol (★, ✦; MỚI has none) and its name from the catalogue or the brand's copy pack. */
export function markText(mark: MenuMark, t: Translate): string {
	const symbol = MENU_MARK_SYMBOLS[mark];
	const name = t(MENU_MARK_COPY_KEYS[mark]);
	return symbol === null ? name : `${symbol} ${name}`;
}

/** The marks of an item as pills, in their fixed order (★ ✦ MỚI); an unknown code is left out. */
export function MenuMarks({ labels }: { readonly labels: readonly string[] }) {
	const { t } = useI18n();
	return menuMarks(labels).map((mark) => {
		const symbol = MENU_MARK_SYMBOLS[mark];
		return (
			<span key={mark} data-testid="menu-item-badge" data-badge={mark}>
				<StatusPill tone="badge">
					{symbol === null ? null : (
						<span aria-hidden="true" className="pr-1">
							{symbol}
						</span>
					)}
					{t(MENU_MARK_COPY_KEYS[mark])}
				</StatusPill>
			</span>
		);
	});
}
