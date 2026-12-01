import { formatDate } from "@fnb/zalo-mini/format";
import type {
	ClaimAnswer,
	Offers,
	OfferWindow,
	PlaceRequest,
	StampRewardOffer,
	Voucher,
	VoucherDetail,
} from "@fnb/zalo-mini/ordering";
import { PRICE_MARK } from "./inbox";

// C13 "Ưu đãi của tôi" (design spec C13, GA-067 to GA-070; ADR-074) and the offer the basket carries (C04, C05): the
// cards of the offers in the design's order with their kind, condition and dates in words, the code's result line,
// and the words of a voucher the server refused. Prices are never written here: a message holds PRICE_MARK where the
// screen draws a PriceText, and every amount comes from the server's answer.

type Translate = (
	key: string,
	params?: Readonly<Record<string, string | number>>,
) => string;

/** The offer the basket carries ("Dùng ngay"): one of the customer's vouchers, or the stamp card's reward. */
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

/** The design's kinds of card: the stamp card's reward, a weekly window, once per customer, any other voucher. */
export type OfferCardKind = "reward" | "window" | "once" | "voucher";
/** The design's states, with held: on an order not finished yet. */
export type OfferCardState = "usable" | "held" | "used" | "expired";

export interface OfferCard {
	readonly key: string;
	readonly kind: OfferCardKind;
	readonly state: OfferCardState;
	readonly title: string;
	/** what it gives, with PRICE_MARK where `benefitPrice` is drawn; null when the title says it (the stamp reward) */
	readonly benefit: string | null;
	readonly benefitPrice: number | null;
	/** when it applies: the window in words, once per customer, the stamps */
	readonly condition: string | null;
	/** the smallest basket it applies to, with PRICE_MARK where `minimumPrice` is drawn; null without one */
	readonly minimum: string | null;
	readonly minimumPrice: number | null;
	/** "Hết hạn {date}", "Không hết hạn", "Đã dùng {date}", "Đang dùng cho đơn #007"… */
	readonly meta: string;
	/** a word on the card besides the meta: used, ended, on an order, paused */
	readonly pill: "used" | "expired" | "held" | "paused" | null;
	/** what "Dùng ngay" puts on the basket; null when it cannot be used now */
	readonly offer: CartOffer | null;
}

/** "thứ Hai – thứ Sáu", "thứ Bảy, Chủ nhật", "mỗi ngày": ISO days 1 (Monday) to 7 (Sunday) in words. */
export function daysWords(days: readonly number[], t: Translate): string {
	const sorted = [...new Set(days)].sort((a, b) => a - b);
	if (sorted.length === 7) return t("offers.days.every");
	const consecutive = sorted.every(
		(day, index) => index === 0 || day === (sorted[index - 1] ?? 0) + 1,
	);
	if (consecutive && sorted.length >= 3)
		return t("offers.days.range", {
			first: t(`offers.day.${sorted[0]}`),
			last: t(`offers.day.${sorted[sorted.length - 1]}`),
		});
	return sorted.map((day) => t(`offers.day.${day}`)).join(", ");
}

/** "Ghé trước 10:00, thứ Hai – thứ Sáu", or "Ghé từ 14:00 đến 17:00, mỗi ngày". */
export function windowWords(window: OfferWindow, t: Translate): string {
	const days = daysWords(window.days, t);
	return window.from === "00:00"
		? t("offers.window.before", { to: window.to, days })
		: t("offers.window.between", { from: window.from, to: window.to, days });
}

/** What a voucher gives, with PRICE_MARK where its amount is drawn. */
function benefitOf(
	voucher: Voucher,
	t: Translate,
): { readonly text: string; readonly price: number | null } {
	const items = voucher.items.join(", ");
	switch (voucher.kind) {
		case "percent_off":
			return voucher.maxAmount === null
				? {
						text: t("offers.kind.percent", {
							percent: voucher.percent ?? 0,
						}),
						price: null,
					}
				: {
						text: t("offers.kind.percentCap", {
							percent: voucher.percent ?? 0,
							price: PRICE_MARK,
						}),
						price: voucher.maxAmount,
					};
		case "amount_off":
			return {
				text: t("offers.kind.amount", { price: PRICE_MARK }),
				price: voucher.amount ?? 0,
			};
		case "free_upgrade":
			return { text: t("offers.kind.free_upgrade", { items }), price: null };
		default:
			return { text: t("offers.kind.free_item", { items }), price: null };
	}
}

function kindOf(voucher: Voucher): OfferCardKind {
	if (voucher.window !== null) return "window";
	if (voucher.perCustomer === 1) return "once";
	return "voucher";
}

/** A voucher's card; today is the shop's day (YYYY-MM-DD), so an unavailable one names its first day only before it. */
function voucherCard(voucher: Voucher, today: string, t: Translate): OfferCard {
	const benefit = benefitOf(voucher, t);
	const condition =
		voucher.window !== null
			? windowWords(voucher.window, t)
			: voucher.perCustomer === 1
				? t("offers.once")
				: null;
	const base = {
		key: `voucher:${voucher.id}`,
		kind: kindOf(voucher),
		title: voucher.name,
		benefit: benefit.text,
		benefitPrice: benefit.price,
		condition,
		minimum:
			voucher.minBill > 0 ? t("offers.minBill", { price: PRICE_MARK }) : null,
		minimumPrice: voucher.minBill > 0 ? voucher.minBill : null,
	};
	switch (voucher.state) {
		case "usable":
			return {
				...base,
				state: "usable",
				meta: t("offers.meta.expires", { date: formatDate(voucher.lastDay) }),
				pill: null,
				offer: { kind: "voucher", voucherId: voucher.id, name: voucher.name },
			};
		case "held":
			return {
				...base,
				state: "held",
				meta:
					voucher.order?.displayNo == null
						? t("offers.meta.heldUnpaid")
						: t("offers.meta.held", { order: voucher.order.displayNo }),
				pill: "held",
				offer: null,
			};
		case "used":
			return {
				...base,
				state: "used",
				meta: t("offers.meta.used", {
					date:
						voucher.usedAt === null ? "" : formatDate(localDay(voucher.usedAt)),
				}),
				pill: "used",
				offer: null,
			};
		case "unavailable":
			return {
				...base,
				state: "expired",
				// switched off, or every gift archived ("Xóa món"), after its first day: paused, not "from" a past day
				meta:
					voucher.startsOn === null || voucher.startsOn <= today
						? t("offers.meta.paused")
						: t("offers.meta.startsOn", { date: formatDate(voucher.startsOn) }),
				pill: "paused",
				offer: null,
			};
		default:
			return {
				...base,
				state: "expired",
				meta: t("offers.meta.expired", { date: formatDate(voucher.lastDay) }),
				pill: "expired",
				offer: null,
			};
	}
}

/** The local (Vietnam) day of an instant, YYYY-MM-DD: the store's clock, whatever the phone's zone. */
export function localDay(iso: string): string {
	return new Date(Date.parse(iso) + 7 * 3_600_000).toISOString().slice(0, 10);
}

function rewardCard(
	reward: StampRewardOffer,
	offers: Offers,
	t: Translate,
): OfferCard {
	const base = {
		key: `reward:${reward.id}`,
		kind: "reward" as const,
		title: offers.card.rewardName,
		benefit: null,
		benefitPrice: null,
		condition: t("offers.rewardCondition", {
			per: offers.card.stampsPerReward,
		}),
		minimum: null,
		minimumPrice: null,
	};
	if (reward.status === "available")
		return {
			...base,
			state: "usable",
			meta: t("offers.meta.noExpiry"),
			pill: null,
			offer: { kind: "reward", name: offers.card.rewardName },
		};
	return {
		...base,
		state: "used",
		meta: t("offers.meta.used", {
			date: reward.usedAt === null ? "" : formatDate(localDay(reward.usedAt)),
		}),
		pill: "used",
		offer: null,
	};
}

const STATE_ORDER: Readonly<Record<OfferCardState, number>> = {
	usable: 0,
	held: 1,
	expired: 2,
	used: 3,
};

/**
 * C13's cards in the design's order: what can be used first (the stamp rewards, then the vouchers as the server listed
 * them), then those on an order, then the ended or paused ones, then the used ones.
 */
export function offerCards(offers: Offers, t: Translate): readonly OfferCard[] {
	const rewards = offers.card.enabled
		? offers.rewards.map((reward) => rewardCard(reward, offers, t))
		: [];
	const today = localDay(offers.now);
	const vouchers = offers.vouchers.map((voucher) =>
		voucherCard(voucher, today, t),
	);
	return [...rewards, ...vouchers]
		.map((card, index) => ({ card, index }))
		.sort(
			(a, b) =>
				STATE_ORDER[a.card.state] - STATE_ORDER[b.card.state] ||
				a.index - b.index,
		)
		.map(({ card }) => card);
}

/** The result line under the code field (`offer-code-result`, data-result). */
export interface CodeResult {
	readonly result: "ok" | "invalid" | "used" | "locked";
	readonly text: string;
}

export function codeResult(answer: ClaimAnswer, t: Translate): CodeResult {
	if (answer.state === "claimed")
		return {
			result: "ok",
			text: t("offers.code.ok", { title: answer.voucher.name }),
		};
	if (answer.refusal === "locked")
		return {
			result: "locked",
			text: t("offers.code.locked", { minutes: answer.minutes ?? 15 }),
		};
	return {
		result: answer.refusal,
		text: t(`offers.code.${answer.refusal}`),
	};
}

/**
 * Why the basket's offer did not apply, in words, with PRICE_MARK where `price` is drawn (the minimum bill): a refusal
 * of a voucher (the window in words, the minimum) or of the stamp reward.
 */
export function offerRefusalText(
	refusal: string,
	detail: VoucherDetail,
	t: Translate,
): { readonly text: string; readonly price: number | null } {
	if (refusal === "voucher_outside_window" && detail.window !== null)
		return {
			text: t("offers.refusal.voucher_outside_window", {
				window: windowWords(detail.window, t),
			}),
			price: null,
		};
	if (refusal === "voucher_min_bill" && detail.minBill !== null)
		return {
			text: t("offers.refusal.voucher_min_bill", { price: PRICE_MARK }),
			price: detail.minBill,
		};
	if (refusal === "voucher_held" && detail.heldBy?.displayNo != null)
		return {
			text: t("offers.refusal.voucher_held_order", {
				order: detail.heldBy.displayNo,
			}),
			price: null,
		};
	const known = [
		"voucher_unknown",
		"voucher_used",
		"voucher_held",
		"voucher_expired",
		"voucher_unavailable",
		"voucher_store",
		"voucher_outside_window",
		"voucher_min_bill",
		"voucher_not_applicable",
		"no_reward",
		"reward_not_applicable",
	];
	return {
		text: t(
			known.includes(refusal)
				? `offers.refusal.${refusal}`
				: "offers.refusal.other",
		),
		price: null,
	};
}
