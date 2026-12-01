// The synthetic native menu of the demo world: store mau-1 takes table orders paid at the counter. Names, prices and
// tokens are invented; ids follow the synthetic pattern (eight identical characters first). The menu is bilingual as
// the menu editor keeps it (ADR-080): English beside the Vietnamese texts, with some left out on purpose so the app's
// field-by-field fallback shows (the bakery group's name, the black coffee's description, the banana cake), the three
// marks (★ best_seller, ✦ must_try, MỚI new), an item hidden from the app (sold at the counter only) and an archived
// one ("Xóa món"), which the customer's menu never shows.

export const DEMO_ORDERING_STORE = "mau-1";

export const DEMO_CATEGORIES = {
	coffee: "cccccccc-0000-4000-8000-000000000001",
	tea: "cccccccc-0000-4000-8000-000000000002",
	bakery: "cccccccc-0000-4000-8000-000000000003",
} as const;

export const DEMO_GROUPS = {
	ice: "aaaaaaaa-0000-4000-8000-000000000001",
	sweet: "aaaaaaaa-0000-4000-8000-000000000002",
	extra: "aaaaaaaa-0000-4000-8000-000000000003",
} as const;

export const DEMO_OPTIONS = {
	iceNormal: "bbbbbbbb-0000-4000-8000-000000000001",
	iceLess: "bbbbbbbb-0000-4000-8000-000000000002",
	iceNone: "bbbbbbbb-0000-4000-8000-000000000003",
	sweetNormal: "bbbbbbbb-0000-4000-8000-000000000004",
	sweetLess: "bbbbbbbb-0000-4000-8000-000000000005",
	sweetNone: "bbbbbbbb-0000-4000-8000-000000000006",
	shot: "bbbbbbbb-0000-4000-8000-000000000007",
	saltCream: "bbbbbbbb-0000-4000-8000-000000000008",
} as const;

export const DEMO_ITEMS = {
	milkCoffee: "dddddddd-0000-4000-8000-000000000001",
	blackCoffee: "dddddddd-0000-4000-8000-000000000002",
	bacXiu: "dddddddd-0000-4000-8000-000000000003",
	peachTea: "dddddddd-0000-4000-8000-000000000004",
	lotusTea: "dddddddd-0000-4000-8000-000000000005",
	bananaCake: "dddddddd-0000-4000-8000-000000000006",
	/** hidden from the app ("Hiện trên ứng dụng" off): the counter sells it, the customer's menu never lists it */
	water: "dddddddd-0000-4000-8000-000000000007",
	/** archived ("Xóa món"): gone from every menu, its name kept on old orders */
	eggCoffee: "dddddddd-0000-4000-8000-000000000008",
} as const;

export const DEMO_SIZES = {
	milkCoffeeM: "eeeeeeee-0000-4000-8000-000000000001",
	milkCoffeeL: "eeeeeeee-0000-4000-8000-000000000002",
	blackCoffee: "eeeeeeee-0000-4000-8000-000000000003",
	bacXiuM: "eeeeeeee-0000-4000-8000-000000000004",
	bacXiuL: "eeeeeeee-0000-4000-8000-000000000005",
	peachTea: "eeeeeeee-0000-4000-8000-000000000006",
	lotusTea: "eeeeeeee-0000-4000-8000-000000000007",
	bananaCake: "eeeeeeee-0000-4000-8000-000000000008",
	water: "eeeeeeee-0000-4000-8000-000000000009",
	eggCoffee: "eeeeeeee-0000-4000-8000-00000000000a",
} as const;

export interface DemoOption {
	readonly id: string;
	readonly name: string;
	readonly name_en: string | null;
	readonly price_delta: number;
	readonly is_default: boolean;
}

export interface DemoGroup {
	readonly id: string;
	readonly name: string;
	readonly name_en: string | null;
	readonly min_select: number;
	readonly max_select: number;
	readonly options: readonly DemoOption[];
}

export interface DemoSize {
	readonly id: string;
	readonly label: string | null;
	readonly label_en?: string | null;
	price: number;
	readonly is_default: boolean;
}

export interface DemoItem {
	readonly id: string;
	readonly category: string;
	readonly name: string;
	readonly name_en?: string | null;
	readonly description: string | null;
	readonly description_en?: string | null;
	readonly labels: readonly string[];
	readonly counts_for_stamps: boolean;
	readonly sizes: readonly DemoSize[];
	readonly groups: readonly string[];
	/** false: hidden from the app from the start (the till can hide or show an item later) */
	readonly in_app?: boolean;
	/** archived from the start (the till can archive an item later) */
	readonly archived?: boolean;
}

export const DEMO_OPTION_GROUPS: readonly DemoGroup[] = [
	{
		id: DEMO_GROUPS.ice,
		name: "Đá",
		name_en: "Ice",
		min_select: 1,
		max_select: 1,
		options: [
			{
				id: DEMO_OPTIONS.iceNormal,
				name: "Bình thường",
				name_en: "Regular",
				price_delta: 0,
				is_default: true,
			},
			{
				id: DEMO_OPTIONS.iceLess,
				name: "Ít đá",
				name_en: "Less ice",
				price_delta: 0,
				is_default: false,
			},
			{
				id: DEMO_OPTIONS.iceNone,
				name: "Không đá",
				name_en: "No ice",
				price_delta: 0,
				is_default: false,
			},
		],
	},
	{
		id: DEMO_GROUPS.sweet,
		name: "Độ ngọt",
		name_en: "Sweetness",
		min_select: 1,
		max_select: 1,
		options: [
			{
				id: DEMO_OPTIONS.sweetNormal,
				name: "Bình thường",
				name_en: "Regular",
				price_delta: 0,
				is_default: true,
			},
			{
				id: DEMO_OPTIONS.sweetLess,
				name: "Ít ngọt",
				name_en: "Less sweet",
				price_delta: 0,
				is_default: false,
			},
			{
				id: DEMO_OPTIONS.sweetNone,
				name: "Không đường",
				name_en: "No sugar",
				price_delta: 0,
				is_default: false,
			},
		],
	},
	{
		id: DEMO_GROUPS.extra,
		name: "Thêm",
		name_en: "Add-ons",
		min_select: 0,
		max_select: 2,
		options: [
			{
				id: DEMO_OPTIONS.shot,
				name: "Thêm một shot",
				name_en: "Extra shot",
				price_delta: 10000,
				is_default: false,
			},
			{
				id: DEMO_OPTIONS.saltCream,
				name: "Kem muối",
				// no English name: the customer reading English sees "Kem muối"
				name_en: null,
				price_delta: 8000,
				is_default: false,
			},
		],
	},
];

export function demoMenuItems(): DemoItem[] {
	return [
		{
			id: DEMO_ITEMS.milkCoffee,
			category: DEMO_CATEGORIES.coffee,
			name: "Cà phê sữa",
			name_en: "Iced milk coffee",
			description: "Cà phê phin, sữa đặc vừa đủ ngọt.",
			description_en: "Phin coffee with just enough sweet milk.",
			labels: ["best_seller"],
			counts_for_stamps: true,
			sizes: [
				{
					id: DEMO_SIZES.milkCoffeeM,
					label: "Vừa",
					label_en: "Medium",
					price: 35000,
					is_default: true,
				},
				{
					id: DEMO_SIZES.milkCoffeeL,
					label: "Lớn",
					label_en: "Large",
					price: 45000,
					is_default: false,
				},
			],
			groups: [DEMO_GROUPS.ice, DEMO_GROUPS.sweet],
		},
		{
			id: DEMO_ITEMS.blackCoffee,
			category: DEMO_CATEGORIES.coffee,
			name: "Cà phê đen",
			name_en: "Black coffee",
			// no English description: it falls back to the Vietnamese one
			description: "Đậm, đắng nhẹ.",
			labels: [],
			counts_for_stamps: true,
			sizes: [
				{
					id: DEMO_SIZES.blackCoffee,
					label: null,
					price: 29000,
					is_default: true,
				},
			],
			groups: [DEMO_GROUPS.ice, DEMO_GROUPS.sweet],
		},
		{
			id: DEMO_ITEMS.bacXiu,
			category: DEMO_CATEGORIES.coffee,
			name: "Bạc xỉu",
			name_en: "Milky white coffee",
			description: "Nhiều sữa, ít cà phê.",
			description_en: "Lots of milk, a little coffee.",
			labels: ["must_try"],
			counts_for_stamps: true,
			sizes: [
				{
					id: DEMO_SIZES.bacXiuM,
					label: "Vừa",
					label_en: "Medium",
					price: 39000,
					is_default: true,
				},
				{
					id: DEMO_SIZES.bacXiuL,
					label: "Lớn",
					label_en: "Large",
					price: 49000,
					is_default: false,
				},
			],
			groups: [DEMO_GROUPS.ice, DEMO_GROUPS.extra],
		},
		{
			id: DEMO_ITEMS.peachTea,
			category: DEMO_CATEGORIES.tea,
			name: "Trà đào",
			name_en: "Peach tea",
			description: "Trà đen, đào miếng.",
			description_en: "Black tea with peach slices.",
			labels: ["new"],
			counts_for_stamps: true,
			sizes: [
				{
					id: DEMO_SIZES.peachTea,
					label: null,
					price: 45000,
					is_default: true,
				},
			],
			groups: [DEMO_GROUPS.ice, DEMO_GROUPS.sweet],
		},
		{
			id: DEMO_ITEMS.lotusTea,
			category: DEMO_CATEGORIES.tea,
			name: "Trà sen",
			name_en: "Lotus tea",
			description: null,
			labels: [],
			counts_for_stamps: true,
			sizes: [
				{
					id: DEMO_SIZES.lotusTea,
					label: null,
					price: 49000,
					is_default: true,
				},
			],
			groups: [],
		},
		{
			id: DEMO_ITEMS.bananaCake,
			category: DEMO_CATEGORIES.bakery,
			// no English at all: the customer reading English sees the Vietnamese name and description
			name: "Bánh chuối",
			description: "Nướng mỗi sáng.",
			labels: [],
			counts_for_stamps: false,
			sizes: [
				{
					id: DEMO_SIZES.bananaCake,
					label: null,
					price: 25000,
					is_default: true,
				},
			],
			groups: [],
		},
		{
			id: DEMO_ITEMS.water,
			category: DEMO_CATEGORIES.bakery,
			name: "Nước suối",
			name_en: "Bottled water",
			description: null,
			labels: [],
			counts_for_stamps: false,
			sizes: [
				{
					id: DEMO_SIZES.water,
					label: null,
					price: 15000,
					is_default: true,
				},
			],
			groups: [],
			in_app: false,
		},
		{
			id: DEMO_ITEMS.eggCoffee,
			category: DEMO_CATEGORIES.coffee,
			name: "Cà phê trứng",
			name_en: "Egg coffee",
			description: "Kem trứng đánh bông.",
			description_en: "Whipped egg cream.",
			labels: ["new"],
			counts_for_stamps: true,
			sizes: [
				{
					id: DEMO_SIZES.eggCoffee,
					label: null,
					price: 45000,
					is_default: true,
				},
			],
			groups: [],
			archived: true,
		},
	];
}

export const DEMO_CATEGORY_NAMES: Readonly<Record<string, string>> = {
	[DEMO_CATEGORIES.coffee]: "Cà phê",
	[DEMO_CATEGORIES.tea]: "Trà",
	[DEMO_CATEGORIES.bakery]: "Bánh",
};

/** A group's English name, its line under the name ("Dòng phụ") and its line at the end ("Câu chào"), as customer_menu answers them. */
export interface DemoCategoryTexts {
	readonly name_en: string | null;
	readonly subtitle_vi: string | null;
	readonly subtitle_en: string | null;
	readonly tagline_vi: string | null;
	readonly tagline_en: string | null;
}

export const DEMO_CATEGORY_TEXTS: Readonly<Record<string, DemoCategoryTexts>> =
	{
		[DEMO_CATEGORIES.coffee]: {
			name_en: "Coffee",
			subtitle_vi: "Cà phê phin",
			subtitle_en: "Vietnamese phin coffee",
			tagline_vi: "Pha chậm, đáng chờ",
			tagline_en: "Slow drip, worth the wait",
		},
		[DEMO_CATEGORIES.tea]: {
			name_en: "Tea",
			subtitle_vi: "Trà trái cây",
			subtitle_en: "Fruit tea",
			tagline_vi: null,
			tagline_en: null,
		},
		// no English name: the group reads "Bánh" in English too
		[DEMO_CATEGORIES.bakery]: {
			name_en: null,
			subtitle_vi: null,
			subtitle_en: null,
			tagline_vi: null,
			tagline_en: null,
		},
	};

/** The tables of mau-1 and the token each card carries now; the old card of table 12 was rotated. */
export const DEMO_TABLES = [
	{ token: "demo-table-12", label: "Bàn 12", area: "Tầng 1" },
	{ token: "demo-table-3", label: "Bàn 3", area: "Sân" },
] as const;

export const DEMO_ROTATED_TABLE_TOKEN = "demo-table-12-old";

/** An order of another customer: reading it answers exactly as an unknown id (IDOR). */
export const DEMO_FOREIGN_ORDER_ID = "ffffffff-0000-4000-8000-000000000001";

/**
 * The synthetic bank account of the demo store's VietQR (a stand-in of the server's provider settings): no real bank,
 * BIN or account.
 */
export const DEMO_BANK = {
	bin: "970400",
	name: "Ngân hàng Mẫu",
	accountNumber: "0123456789",
	accountName: "CUA HANG MAU",
} as const;

/** How long an online attempt holds the order before it is cancelled (payment_timeout). */
export const DEMO_PAYMENT_WINDOW_MS = 15 * 60_000;

/**
 * Delivery (ADR-078) in the demo world: `?delivery=on` gives store mau-1 three zones (a fee free from a subtotal, a
 * free zone with a minimum, a far zone with a fee and a minimum); `?delivery=free` gives it one free zone without a
 * minimum, as a shop that delivers inside its own residential area starts. Names and areas are invented.
 */
export type DemoDeliveryMode = "off" | "zones" | "free";

export const DEMO_ZONE_IDS = {
	near: "dddddddd-0000-4000-8000-0000000000d1",
	middle: "dddddddd-0000-4000-8000-0000000000d2",
	far: "dddddddd-0000-4000-8000-0000000000d3",
	whole: "dddddddd-0000-4000-8000-0000000000d4",
} as const;

export interface DemoZone {
	readonly id: string;
	readonly name: string;
	readonly area_names: readonly string[];
	readonly fee: number;
	readonly free_from: number | null;
	readonly min_order: number;
	readonly eta_minutes: number;
}

export function demoZones(mode: DemoDeliveryMode): readonly DemoZone[] {
	if (mode === "free")
		return [
			{
				id: DEMO_ZONE_IDS.whole,
				name: "Trong khu",
				area_names: ["Toàn bộ khu dân cư Mẫu"],
				fee: 0,
				free_from: null,
				min_order: 0,
				eta_minutes: 20,
			},
		];
	if (mode === "zones")
		return [
			{
				id: DEMO_ZONE_IDS.near,
				name: "Khu gần",
				area_names: ["Đường Số 1", "Đường Số 2", "Tòa Mẫu A"],
				fee: 15000,
				free_from: 150000,
				min_order: 0,
				eta_minutes: 20,
			},
			{
				id: DEMO_ZONE_IDS.middle,
				name: "Khu giữa",
				area_names: ["Phường Mẫu Hai"],
				fee: 0,
				free_from: null,
				min_order: 60000,
				eta_minutes: 30,
			},
			{
				id: DEMO_ZONE_IDS.far,
				name: "Khu xa",
				area_names: ["Phường Mẫu Ba", "Khu Mẫu Bốn"],
				fee: 25000,
				free_from: null,
				min_order: 80000,
				eta_minutes: 45,
			},
		];
	return [];
}
