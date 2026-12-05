import type { PlaceRequest } from "@fnb/zalo-mini/ordering";

// The offer the basket carries (C13 "Dùng ngay", moved from the customer Mini App's offers.ts, which re-exports it).
// Only a member has offers: a host without the offers slot never sets one, and the basket then carries none.

/** One of the customer's vouchers, or the stamp card's reward. */
export type CartOffer =
	| {
			readonly kind: "voucher";
			readonly voucherId: string;
			readonly name: string;
	  }
	| { readonly kind: "reward"; readonly name: string };

/** The request's part for the basket's offer: `voucher` or `use_reward`, never both (the server refuses both). */
export function offerRequest(
	offer: CartOffer | null,
): Pick<PlaceRequest, "voucher" | "use_reward"> {
	if (offer === null) return {};
	return offer.kind === "voucher"
		? { voucher: offer.voucherId }
		: { use_reward: true };
}
