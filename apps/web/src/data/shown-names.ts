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

const UNCHANGED: TextRewrite = (text) => text;

/**
 * Text written before a store was renamed (a sent message, a digest, a plan) names it by its iPOS name: this swaps
 * each renamed store's iPOS name, as a whole word, for the name the app shows now.
 */
export function storeNameRewrite(
	stores: readonly {
		readonly name: string;
		readonly posName?: string | undefined;
	}[],
): TextRewrite {
	const pairs = new Map<string, string>();
	for (const store of stores) {
		const pos = store.posName?.normalize("NFC").trim();
		if (pos === undefined || pos === "" || pos === store.name) continue;
		pairs.set(pos, store.name);
	}
	if (pairs.size === 0) return UNCHANGED;
	const names = [...pairs.keys()].sort(
		(left, right) => right.length - left.length,
	);
	const pattern = new RegExp(
		`(?<![\\p{L}\\p{N}])(?:${names.map(escapedPattern).join("|")})(?![\\p{L}\\p{N}])`,
		"gu",
	);
	return (text) =>
		text
			.normalize("NFC")
			.replace(pattern, (found) => pairs.get(found) ?? found);
}
