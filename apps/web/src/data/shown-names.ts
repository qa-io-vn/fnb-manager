// The store names the app shows (ADR-081), with no reader behind them, so the shell and any page may use them.

/** app.store_name: the owner's display name when set, else the name on iPOS. */
export function shownStoreName(store: {
	readonly name: string;
	readonly display_name?: string | null | undefined;
}): string {
	return store.display_name ?? store.name;
}

function escapedPattern(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type TextRewrite = (text: string) => string;

export const UNCHANGED_TEXT: TextRewrite = (text) => text;

/** A store as the rewrite knows it: the name the app shows and the name on iPOS. */
export interface RewriteStore {
	readonly name: string;
	readonly posName?: string | undefined;
}

/**
 * Text written before a store was renamed (a sent message, a digest, a plan) names it by its iPOS name: this swaps
 * each renamed store's iPOS name, as a whole word, for the name the app shows now. Every store's iPOS name and every
 * renamed store's shown name take part in one pattern, longest first, so at each place the longest name wins:
 * - a store that was not renamed keeps its name, even when a renamed store's iPOS name is part of it ("Sao Mai 2" stays
 *   "Sao Mai 2" when only "Sao Mai" was renamed);
 * - text written after the rename, which already spells the shown name, stays as it is, even when the shown name holds
 *   the iPOS name ("Nhà Mới Nguyễn Trãi" is not made "Nhà Mới Nhà Mới Nguyễn Trãi");
 * - a text that is one store's iPOS name and another's shown name is read as the iPOS name (old text names the store
 *   by what was its name then).
 */
export function storeNameRewrite(stores: readonly RewriteStore[]): TextRewrite {
	const target = new Map<string, string>();
	let renamed = false;
	for (const store of stores) {
		const pos = store.posName?.normalize("NFC").trim();
		if (pos === undefined || pos === "") continue;
		const shown = store.name.normalize("NFC");
		if (pos !== shown.trim()) {
			target.set(pos, shown);
			renamed = true;
		} else if (!target.has(pos)) {
			target.set(pos, pos);
		}
	}
	if (!renamed) return UNCHANGED_TEXT;
	for (const store of stores) {
		const shown = store.name.normalize("NFC").trim();
		if (shown !== "" && !target.has(shown)) target.set(shown, shown);
	}
	const names = [...target.keys()].sort(
		(left, right) => right.length - left.length,
	);
	const pattern = new RegExp(
		`(?<![\\p{L}\\p{N}])(?:${names.map(escapedPattern).join("|")})(?![\\p{L}\\p{N}])`,
		"gu",
	);
	return (text) =>
		text
			.normalize("NFC")
			.replace(pattern, (found) => target.get(found) ?? found);
}
