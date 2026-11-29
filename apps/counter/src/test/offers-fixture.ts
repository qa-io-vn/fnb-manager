// Answers of manager_offers as the server writes them (migration manager_offers), for the counter's S13 tests.

export const COFFEE = "aaaaaaaa-0000-4000-8000-000000000001";
export const CAKE = "aaaaaaaa-0000-4000-8000-000000000002";

export function offerRow(overrides: Record<string, unknown> = {}) {
	return {
		id: "bbbbbbbb-0000-4000-8000-000000000001",
		name: "Cà phê sáng sớm",
		description: null,
		kind: "percent_off",
		percent: 20,
		amount: null,
		max_amount: 15_000,
		min_bill: 30_000,
		items: [{ id: COFFEE, name: "Cà phê" }],
		excluded: [],
		window: { days: [1, 2, 3, 4, 5], from: "07:00", to: "10:00" },
		valid_from: "2026-12-01",
		valid_until: "2026-12-31",
		valid_days: 7,
		per_customer: 1,
		stores: null,
		status: "active",
		state: "running",
		started: true,
		created_at: "2026-11-30T02:00:00+00:00",
		created_by_name: "Quản lý mẫu",
		approved_at: "2026-11-30T03:00:00+00:00",
		approved_by_name: null,
		usage: {
			issued: 5,
			available: 3,
			held: 1,
			used: 1,
			used_week: 1,
			holders: 4,
		},
		codes: [
			{
				id: "cccccccc-0000-4000-8000-000000000001",
				label: "Tờ rơi",
				starts_at: null,
				ends_at: null,
				total_limit: 100,
				per_login_limit: 1,
				claimed: 5,
				active: true,
				state: "live",
				created_at: "2026-11-30T03:10:00+00:00",
			},
		],
		codes_total: 1,
		...overrides,
	};
}

export const STORE_A = "11111111-0000-4000-8000-00000000000a";
export const STORE_B = "11111111-0000-4000-8000-00000000000b";

/** manager_offers' whole answer: the brand, the owner's right to approve, the caps, the counts, the form's choices. */
export function pageAnswer(
	offers: readonly Record<string, unknown>[],
	overrides: Record<string, unknown> = {},
) {
	const count = (state: string) =>
		offers.filter((offer) => offer.state === state).length;
	return {
		now: "2026-12-01T02:00:00+00:00",
		today: "2026-12-01",
		brand: {
			id: "bbbbbbbb-0000-4000-8000-0000000000b1",
			name: "Thương hiệu mẫu",
		},
		may_approve: false,
		cap_percent: 50,
		weekly_cap: 2,
		counts: {
			running: count("running"),
			draft: count("draft"),
			off: count("off"),
			expired: count("expired"),
		},
		stores: [
			{ id: STORE_A, name: "Cửa hàng mẫu A" },
			{ id: STORE_B, name: "Cửa hàng mẫu B" },
		],
		menu: [
			{ id: COFFEE, name: "Cà phê", category: "Đồ uống" },
			{ id: CAKE, name: "Bánh", category: "Bánh" },
		],
		offers,
		...overrides,
	};
}
