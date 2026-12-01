import {
	createTranslator,
	type Translate,
} from "@fnb/zalo-mini/i18n/translate";
import {
	MENU_MARK_COPY_KEYS,
	MENU_MARK_SYMBOLS,
} from "@fnb/zalo-mini/ordering";
import { catalogs } from "../../i18n/catalog";
import { RpcError } from "../../lib/rpc";
import type { ItemMark } from "../../menu/menu-editor-api";

export type { Translate };

/**
 * A failed call in words: no network (what was typed stays, try again), the brand rule (42501), a value the server
 * does not take (22023), else a plain failure.
 */
export function failureWords(error: unknown, t: Translate): string {
	if (error instanceof RpcError) {
		if (error.network) return t("menuEdit.offline");
		if (error.forbidden) return t("menuEdit.scope");
		if (error.code === "22023") return t("menuEdit.invalid");
	}
	return t("menuEdit.failed");
}

const REFUSALS = [
	"item_unknown",
	"archived",
	"group_unknown",
	"option_group_unknown",
	"size_unknown",
	"restricted",
	"photo_missing",
	"option_unknown",
	"parent_unknown",
] as const;

/** A refusal the server answered as data, in words (an unknown one as the plain "not saved"). */
export function refusalWords(refusal: string | null, t: Translate): string {
	return (REFUSALS as readonly (string | null)[]).includes(refusal)
		? t(`menuEdit.refusal.${refusal}`)
		: t("menuEdit.refused");
}

/** A mark's name: the catalogue's generic word, or the brand's own when its copy pack words it (ADR-077 point 8). */
export function markName(mark: ItemMark, t: Translate): string {
	return t(MENU_MARK_COPY_KEYS[mark]);
}

/** The symbol before a mark's name (★, ✦); MỚI has none, its name is the badge. */
export function markSymbol(mark: ItemMark): string | null {
	return MENU_MARK_SYMBOLS[mark];
}

const english = createTranslator(catalogs.en, () => undefined);

/** The marks as a customer reading English sees them, for the hint under the marks ("★ Best seller · ✦ Must try · New"). */
export function englishMarks(marks: readonly ItemMark[]): string {
	return marks
		.map((mark) => {
			const symbol = markSymbol(mark);
			const name = english(MENU_MARK_COPY_KEYS[mark]);
			return symbol === null ? name : `${symbol} ${name}`;
		})
		.join(" · ");
}
