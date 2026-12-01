import type { Offers, Voucher } from "@fnb/zalo-mini/ordering";
import { describe, expect, it } from "vitest";
import vi from "./i18n/vi.json";
import { PRICE_MARK } from "./inbox";
import {
	codeResult,
	daysWords,
	offerCards,
	offerRefusalText,
	offerRequest,
	windowWords,
} from "./offers";

// Test design (ISTQB) for C13's view model (design spec C13; ADR-074):
// - equivalence partitions of a card's kind (the stamp reward, a window, once per customer, any other voucher) and of
//   its state (usable, held with and without a number, used, expired, paused, not started yet), with the words of each;
// - decision table of what a voucher gives (percent with and without a cap, an amount, a gift, an upgrade) and when it
//   applies (a window, once, a minimum bill), prices always as PRICE_MARK, never in the words;
// - boundary values of the days in words: one day, two apart, three in a row, all seven; a window from midnight
//   ("Ghé trước") and one from later ("Ghé từ … đến …");
// - the order of the cards (usable first, then held, ended or paused, used) whatever order the server listed them in;
// - the code's result line per answer and the words of each refusal of the basket's offer.

const t = (
	key: string,
	params: Readonly<Record<string, string | number>> = {},
) =>
	((vi as Record<string, string>)[key] ?? key).replace(
		/\{(\w+)\}/g,
		(_, name: string) => String(params[name] ?? `{${name}}`),
	);

const voucher = (overrides: Partial<Voucher> = {}): Voucher => ({
	id: "66666666-0000-4000-8000-000000000001",
	couponId: "77777777-0000-4000-8000-000000000001",
	name: "Ưu đãi mẫu",
	description: null,
	kind: "amount_off",
	percent: null,
	amount: 10000,
	maxAmount: null,
	minBill: 0,
	items: [],
	excluded: [],
	window: null,
	perCustomer: null,
	source: "code",
	state: "usable",
	issuedAt: "2026-11-30T01:00:00Z",
	expiresAt: "2026-12-30T17:00:00Z",
	lastDay: "2026-12-30",
	startsOn: null,
	usedAt: null,
	openNow: null,
	order: null,
	...overrides,
});

const offers = (
	vouchers: readonly Voucher[],
	rewards: Offers["rewards"] = [],
): Offers => ({
	now: "2026-11-30T01:00:00Z",
	card: {
		enabled: true,
		rewardName: "Ly miễn phí",
		stampsPerReward: 9,
		stamps: 0,
	},
	rewards,
	vouchers,
});

describe("days and windows in words", () => {
	it("names one day, days apart, a run of three or more, and every day", () => {
		expect(daysWords([6], t)).toBe("thứ Bảy");
		expect(daysWords([7, 6], t)).toBe("thứ Bảy, Chủ nhật");
		expect(daysWords([1, 3], t)).toBe("thứ Hai, thứ Tư");
		expect(daysWords([3, 1, 2], t)).toBe("thứ Hai – thứ Tư");
		expect(daysWords([1, 2, 3, 4, 5], t)).toBe("thứ Hai – thứ Sáu");
		expect(daysWords([1, 2, 3, 4, 5, 6, 7], t)).toBe("mỗi ngày");
	});

	it("says before the end for a window from midnight, from and to otherwise", () => {
		expect(
			windowWords({ days: [1, 2, 3, 4, 5], from: "00:00", to: "10:00" }, t),
		).toBe("Ghé trước 10:00, thứ Hai – thứ Sáu");
		expect(windowWords({ days: [6, 7], from: "14:00", to: "17:00" }, t)).toBe(
			"Ghé từ 14:00 đến 17:00, thứ Bảy, Chủ nhật",
		);
	});
});

describe("C13's cards", () => {
	it("give each kind its words, prices only as marks", () => {
		const cards = offerCards(
			offers([
				voucher({
					id: "66666666-0000-4000-8000-000000000002",
					kind: "percent_off",
					percent: 20,
					amount: null,
					maxAmount: 15000,
					window: { days: [1, 2, 3, 4, 5], from: "00:00", to: "10:00" },
				}),
				voucher({
					id: "66666666-0000-4000-8000-000000000003",
					kind: "free_item",
					amount: null,
					items: ["Bánh chuối"],
					perCustomer: 1,
				}),
				voucher({ id: "66666666-0000-4000-8000-000000000004", minBill: 50000 }),
				voucher({
					id: "66666666-0000-4000-8000-000000000005",
					kind: "free_upgrade",
					amount: null,
					items: ["Cà phê sữa"],
				}),
			]),
			t,
		);
		expect(cards.map((card) => card.kind)).toEqual([
			"window",
			"once",
			"voucher",
			"voucher",
		]);
		expect(cards[0]).toMatchObject({
			benefit: `Giảm 20%, tối đa ${PRICE_MARK}`,
			benefitPrice: 15000,
			condition: "Ghé trước 10:00, thứ Hai – thứ Sáu",
			meta: "Hết hạn 30/12/2026",
		});
		expect(cards[1]).toMatchObject({
			benefit: "Tặng Bánh chuối",
			condition: "Áp dụng 1 lần cho mỗi khách",
		});
		expect(cards[2]).toMatchObject({
			benefit: `Giảm ${PRICE_MARK}`,
			benefitPrice: 10000,
			condition: null,
			minimum: `Cho đơn từ ${PRICE_MARK}`,
			minimumPrice: 50000,
		});
		expect(cards[3]?.benefit).toBe("Lên cỡ miễn phí: Cà phê sữa");
		for (const card of cards) {
			expect(`${card.benefit} ${card.condition} ${card.meta}`).not.toMatch(
				/\d\.\d{3}đ/,
			);
		}
	});

	it("put usable cards first, then those on an order, ended or paused, then used", () => {
		const cards = offerCards(
			offers(
				[
					voucher({
						id: "66666666-0000-4000-8000-000000000011",
						state: "used",
						usedAt: "2026-11-25T03:00:00Z",
					}),
					voucher({
						id: "66666666-0000-4000-8000-000000000012",
						state: "expired",
					}),
					voucher({
						id: "66666666-0000-4000-8000-000000000013",
						state: "held",
						order: {
							id: "99999999-0000-4000-8000-000000000001",
							displayNo: "#007",
							status: "accepted",
						},
					}),
					voucher({ id: "66666666-0000-4000-8000-000000000014" }),
				],
				[
					{
						id: "88888888-0000-4000-8000-000000000001",
						status: "available",
						issuedAt: "2026-11-29T01:00:00Z",
						usedAt: null,
						order: null,
					},
				],
			),
			t,
		);
		expect(cards.map((card) => `${card.kind}:${card.state}`)).toEqual([
			"reward:usable",
			"voucher:usable",
			"voucher:held",
			"voucher:expired",
			"voucher:used",
		]);
		expect(cards[0]).toMatchObject({
			title: "Ly miễn phí",
			condition: "Đủ 9 dấu thẻ tích dấu",
			meta: "Không hết hạn",
			offer: { kind: "reward", name: "Ly miễn phí" },
		});
		expect(cards[2]).toMatchObject({
			meta: "Đang dùng cho đơn #007",
			pill: "held",
			offer: null,
		});
		expect(cards[3]).toMatchObject({
			meta: "Đã hết hạn 30/12/2026",
			pill: "expired",
			offer: null,
		});
		expect(cards[4]).toMatchObject({
			meta: "Đã dùng 25/11/2026",
			pill: "used",
			offer: null,
		});
	});

	it("word a held voucher without a number, a paused offer and one not started yet", () => {
		const [held, paused, later] = offerCards(
			offers([
				voucher({
					id: "66666666-0000-4000-8000-000000000021",
					state: "held",
					order: {
						id: "99999999-0000-4000-8000-000000000001",
						displayNo: null,
						status: "awaiting_payment",
					},
				}),
				voucher({
					id: "66666666-0000-4000-8000-000000000022",
					state: "unavailable",
				}),
				voucher({
					id: "66666666-0000-4000-8000-000000000023",
					state: "unavailable",
					startsOn: "2026-12-10",
				}),
			]),
			t,
		);
		expect(held?.meta).toBe("Đang dùng cho một đơn chờ thanh toán");
		expect(paused).toMatchObject({
			meta: "Quán đang tạm ngưng ưu đãi này",
			pill: "paused",
			state: "expired",
		});
		expect(later?.meta).toBe("Dùng được từ 10/12/2026");
	});

	it("word an unavailable voucher whose first day has passed as paused, not as starting on a past day", () => {
		// the server answers unavailable for an offer switched off after its first day, and for one whose every gift
		// was archived by "Xóa món" (migration offer_archived_items); now is 2026-11-30 (08:00 in Vietnam)
		const [started, today, tomorrow] = offerCards(
			offers([
				voucher({
					id: "66666666-0000-4000-8000-000000000031",
					state: "unavailable",
					startsOn: "2026-11-20",
				}),
				voucher({
					id: "66666666-0000-4000-8000-000000000032",
					state: "unavailable",
					startsOn: "2026-11-30",
				}),
				voucher({
					id: "66666666-0000-4000-8000-000000000033",
					state: "unavailable",
					startsOn: "2026-12-01",
				}),
			]),
			t,
		);
		expect(started).toMatchObject({
			meta: "Quán đang tạm ngưng ưu đãi này",
			pill: "paused",
		});
		expect(today?.meta).toBe("Quán đang tạm ngưng ưu đãi này");
		expect(tomorrow?.meta).toBe("Dùng được từ 01/12/2026");
	});

	it("leave out the stamp card's gifts when the card is off", () => {
		const cards = offerCards(
			{
				...offers(
					[],
					[
						{
							id: "88888888-0000-4000-8000-000000000001",
							status: "available",
							issuedAt: "2026-11-29T01:00:00Z",
							usedAt: null,
							order: null,
						},
					],
				),
				card: {
					enabled: false,
					rewardName: "Ly miễn phí",
					stampsPerReward: 9,
					stamps: 0,
				},
			},
			t,
		);
		expect(cards).toEqual([]);
	});
});

describe("the code's result and the basket's refusals", () => {
	it("word each answer of the claim", () => {
		expect(
			codeResult({ state: "claimed", replayed: false, voucher: voucher() }, t),
		).toEqual({
			result: "ok",
			text: 'Đã thêm ưu đãi "Ưu đãi mẫu" vào ví của bạn.',
		});
		expect(
			codeResult(
				{ state: "refused", refusal: "invalid", retryAt: null, minutes: null },
				t,
			).text,
		).toBe("Mã không đúng hoặc đã hết hạn.");
		expect(
			codeResult(
				{ state: "refused", refusal: "used", retryAt: null, minutes: null },
				t,
			).text,
		).toBe("Bạn đã dùng mã này rồi.");
		expect(
			codeResult(
				{
					state: "refused",
					refusal: "locked",
					retryAt: "2026-11-30T01:15:00Z",
					minutes: 12,
				},
				t,
			),
		).toEqual({
			result: "locked",
			text: "Bạn nhập sai nhiều lần quá. Thử lại sau 12 phút.",
		});
	});

	it("word a refused voucher with its window, its minimum and the order holding it", () => {
		const none = { minBill: null, window: null, heldBy: null };
		expect(
			offerRefusalText(
				"voucher_outside_window",
				{
					...none,
					window: { days: [1, 2, 3, 4, 5], from: "00:00", to: "10:00" },
				},
				t,
			).text,
		).toBe("Ưu đãi này chỉ dùng được khi: Ghé trước 10:00, thứ Hai – thứ Sáu.");
		expect(
			offerRefusalText("voucher_min_bill", { ...none, minBill: 50000 }, t),
		).toEqual({
			text: `Ưu đãi này cho đơn từ ${PRICE_MARK}. Thêm món để dùng.`,
			price: 50000,
		});
		expect(
			offerRefusalText(
				"voucher_held",
				{
					...none,
					heldBy: {
						id: "99999999-0000-4000-8000-000000000001",
						displayNo: "#007",
						status: "accepted",
					},
				},
				t,
			).text,
		).toBe("Ưu đãi này đang dùng cho đơn #007.");
		expect(offerRefusalText("voucher_expired", none, t).text).toBe(
			"Ưu đãi này đã hết hạn.",
		);
		expect(offerRefusalText("reward_not_applicable", none, t).text).toBe(
			"Quà chỉ dùng được cho đồ uống.",
		);
		expect(offerRefusalText("something_new", none, t).text).toBe(
			"Ưu đãi này chưa áp được vào đơn.",
		);
	});

	it("send a voucher or the stamp reward, never both", () => {
		expect(offerRequest(null)).toEqual({});
		expect(
			offerRequest({
				kind: "voucher",
				voucherId: "66666666-0000-4000-8000-000000000001",
				name: "X",
			}),
		).toEqual({
			voucher: "66666666-0000-4000-8000-000000000001",
		});
		expect(offerRequest({ kind: "reward", name: "Ly miễn phí" })).toEqual({
			use_reward: true,
		});
	});
});
