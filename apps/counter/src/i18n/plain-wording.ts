import type { Catalog } from "@fnb/zalo-mini/i18n/translate";

/**
 * The messages whose wording stays plain in every brand's voice (the brand design v2, ADR-077 point 8): money, refunds,
 * cancellations, errors and refusals, the e-invoice and the audit log. A brand may sign off its greetings and its
 * answers in its own word; it never does so here, so a cashier reading an amount or a refusal reads it plainly.
 *
 * The keys are found by their names (the catalogue groups money and errors by prefix and by words such as `refusal`),
 * so a new message of that kind is covered without anyone listing it.
 */
const PLAIN_GROUPS =
	/^(pay|cancel|refund|cash|einvoices?|company|paymentExceptions|audit|price|blocked|signIn)\./;
const PLAIN_WORDS =
	/(^|\.)(refusal|refused|failed|failure|error|network|invalid|conflict|forbidden|denied|rateLimited|payFirst|payment|refund|total|subtotal|offer|offerReward|difference|short|over|matched)([A-Z.]|$)/;

export function isPlainKey(key: string): boolean {
	return PLAIN_GROUPS.test(key) || PLAIN_WORDS.test(key);
}

/** The keys of a catalogue that stay plain. */
export function plainKeys(catalog: Catalog): string[] {
	return Object.keys(catalog).filter(isPlainKey);
}

/**
 * The word the brand design v2 keeps out of plain wording. Letter-bounded, so "đây" inside another word does not
 * count, and tolerant of the capital.
 */
export const SIGN_OFF_WORD = /(^|[^\p{L}\p{N}])đây(?![\p{L}\p{N}])/iu;

/**
 * What is wrong with the merged result (the brand's text where it has one, the catalogue's otherwise) for the plain
 * messages: one that carries the sign-off word although the catalogue's own text does not. The catalogue may use the
 * word in its ordinary sense ("Ca gần đây"); a brand's pack may not add it. Empty when the voice stays out of them.
 */
export function plainWordingProblems(
	catalog: Catalog,
	overrides: Catalog,
): string[] {
	const problems: string[] = [];
	for (const key of plainKeys(catalog)) {
		const merged = Object.hasOwn(overrides, key)
			? (overrides[key] ?? "")
			: (catalog[key] ?? "");
		if (SIGN_OFF_WORD.test(merged) && !SIGN_OFF_WORD.test(catalog[key] ?? "")) {
			problems.push(
				`${key} is a plain message: its text must not carry the sign-off word`,
			);
		}
	}
	return problems;
}
