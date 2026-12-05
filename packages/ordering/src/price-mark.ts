// The price marker of a message line (moved from the customer Mini App's inbox.ts, which re-exports it): a message
// holds PRICE_MARK where PriceText draws the price, since no message writes a price itself.

export const PRICE_MARK = "⁣¤⁣";

/** A line cut at the price marker: the text before it, and after it when the line names a price. */
export function splitAtPrice(line: string): readonly [string, string | null] {
	const at = line.indexOf(PRICE_MARK);
	if (at < 0) return [line, null];
	return [line.slice(0, at), line.slice(at + PRICE_MARK.length)];
}
