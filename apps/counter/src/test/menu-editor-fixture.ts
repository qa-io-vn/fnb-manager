import type {
	ArchivedItem,
	EditorGroup,
	EditorItem,
	EditorToppingGroup,
	ItemRequest,
	ManagerMenu,
	PriceChange,
} from "../menu/menu-editor-api";

// A synthetic brand's menu and a fake of the menu editor's functions (manager_menu, the five saves, the price log) for
// the component tests of Quản lý → "Thực đơn và giá" (ADR-080). The fake keeps the rules the screens rely on: a save
// names the version it read (0 for a new row) or is answered as a conflict with the row as it stands; a version moves
// on every real save; a reorder names the order it saw; "Xóa món" archives; the price log gets a row per real change.
// A test can queue its own answer for the next call of a function (a refusal, a conflict, a database error, a lost
// network). All names and values are invented.

export const STORE = "11111111-0000-4000-8000-00000000000a";
export const BRAND = "22222222-0000-4000-8000-0000000000b1";
export const TENANT = "00000000-0000-4000-8000-000000000001";
export const ME = "88888888-0000-4000-8000-0000000000aa";
export const OTHER = "88888888-0000-4000-8000-0000000000bb";

export const G = {
	coffee: "aaaaaaaa-0000-4000-8000-0000000000a1",
	tea: "aaaaaaaa-0000-4000-8000-0000000000a2",
	cake: "aaaaaaaa-0000-4000-8000-0000000000a3",
} as const;

export const I = {
	milkCoffee: "bbbbbbbb-0000-4000-8000-0000000000b1",
	bacXiu: "bbbbbbbb-0000-4000-8000-0000000000b2",
	saltCoffee: "bbbbbbbb-0000-4000-8000-0000000000b3",
	peachTea: "bbbbbbbb-0000-4000-8000-0000000000b4",
	beer: "bbbbbbbb-0000-4000-8000-0000000000b5",
	lycheeTea: "bbbbbbbb-0000-4000-8000-0000000000b6",
} as const;

export const S = {
	milkM: "cccccccc-0000-4000-8000-0000000000c1",
	milkL: "cccccccc-0000-4000-8000-0000000000c2",
	bacXiu: "cccccccc-0000-4000-8000-0000000000c3",
	salt: "cccccccc-0000-4000-8000-0000000000c4",
	peach: "cccccccc-0000-4000-8000-0000000000c5",
	beer: "cccccccc-0000-4000-8000-0000000000c6",
} as const;

export const T = {
	addOns: "dddddddd-0000-4000-8000-0000000000d1",
	pearl: "dddddddd-0000-4000-8000-0000000000e1",
	jelly: "dddddddd-0000-4000-8000-0000000000e2",
	cheese: "dddddddd-0000-4000-8000-0000000000e3",
} as const;

/** markup in a name: every screen must draw it as text */
export const MARKUP = '<img src=x onerror="alert(1)">';

const clone = <V>(value: V): V => JSON.parse(JSON.stringify(value)) as V;

export function group(
	id: string,
	name: string,
	sort: number,
	extra: Partial<EditorGroup> = {},
): EditorGroup {
	return {
		id,
		brand_id: BRAND,
		name,
		name_en: null,
		subtitle_vi: null,
		subtitle_en: null,
		tagline_vi: null,
		tagline_en: null,
		in_app: true,
		visible: true,
		sort_order: sort,
		version: 1,
		item_count: 0,
		...extra,
	};
}

export function item(
	id: string,
	category: string,
	name: string,
	sort: number,
	extra: Partial<EditorItem> = {},
): EditorItem {
	return {
		id,
		brand_id: BRAND,
		category_id: category,
		name,
		name_en: null,
		description: null,
		description_en: null,
		labels: [],
		photo_path: null,
		visible: true,
		in_app: true,
		counts_for_stamps: true,
		order_types: ["table", "takeaway"],
		sizes: [],
		option_group_ids: [],
		restricted: false,
		sort_order: sort,
		version: 1,
		archived_at: null,
		...extra,
	};
}

/** The menu as the editor reads it: two groups with items, an empty group, a topping group, an archived item. */
export function sampleMenu(canEdit = true): ManagerMenu {
	const items: EditorItem[] = [
		item(I.milkCoffee, G.coffee, "Cà phê sữa", 1, {
			name_en: "Iced milk coffee",
			description: "Cà phê phin, sữa đặc",
			description_en: "Phin coffee, condensed milk",
			labels: ["best_seller"],
			sizes: [
				{
					id: S.milkM,
					label: "Vừa",
					label_en: "Medium",
					price: 29_000,
					is_default: true,
					active: true,
				},
				{
					id: S.milkL,
					label: "Lớn",
					label_en: null,
					price: 35_000,
					is_default: false,
					active: true,
				},
			],
			option_group_ids: [T.addOns],
			version: 3,
		}),
		item(I.bacXiu, G.coffee, "Bạc xỉu", 2, {
			labels: ["must_try"],
			sizes: [
				{
					id: S.bacXiu,
					label: null,
					label_en: null,
					price: 32_500,
					is_default: true,
					active: true,
				},
			],
		}),
		item(I.saltCoffee, G.coffee, "Cà phê muối", 3, {
			labels: ["new"],
			visible: false,
			sizes: [
				{
					id: S.salt,
					label: null,
					label_en: null,
					price: 39_000,
					is_default: true,
					active: true,
				},
			],
		}),
		item(I.peachTea, G.tea, "Trà đào", 1, {
			in_app: false,
			sizes: [
				{
					id: S.peach,
					label: null,
					label_en: null,
					price: 39_000,
					is_default: true,
					active: true,
				},
			],
		}),
		item(I.beer, G.tea, "Bia lon", 2, {
			restricted: true,
			visible: false,
			sizes: [
				{
					id: S.beer,
					label: null,
					label_en: null,
					price: 25_000,
					is_default: true,
					active: true,
				},
			],
		}),
	];
	const groups = [
		group(G.coffee, "Cà phê", 1, {
			name_en: "Coffee",
			subtitle_vi: "Rang mộc",
			subtitle_en: "Light roast",
			item_count: 3,
		}),
		group(G.tea, "Trà", 2, { in_app: false, item_count: 2 }),
		group(G.cake, "Bánh", 3),
	];
	const toppings: EditorToppingGroup[] = [
		{
			id: T.addOns,
			brand_id: BRAND,
			name: "Thêm vào ly",
			name_en: "Add-ons",
			min_select: 0,
			max_select: 2,
			options: [
				{
					id: T.pearl,
					name: "Trân châu",
					name_en: "Pearls",
					price: 10_000,
					active: true,
					is_default: false,
				},
				{
					id: T.jelly,
					name: "Thạch",
					name_en: null,
					price: 5_000,
					active: true,
					is_default: false,
				},
				{
					id: T.cheese,
					name: "Kem cheese",
					name_en: null,
					price: 12_500,
					active: false,
					is_default: false,
				},
			],
			item_ids: [I.milkCoffee],
			sort_order: 1,
			version: 4,
		},
	];
	const archived: ArchivedItem[] = [
		{
			id: I.lycheeTea,
			category_id: G.tea,
			name: "Trà vải",
			name_en: null,
			archived_at: "2026-11-28T03:00:00Z",
			archived_by: OTHER,
			archived_by_name: "Chủ quán mẫu",
		},
	];
	return {
		store_id: STORE,
		brand_id: BRAND,
		can_edit: canEdit,
		menu_version: 10,
		groups,
		items,
		option_groups: toppings,
		archived_items: archived,
		counts: { items: items.length, toppings: 3 },
	};
}

export interface Call {
	readonly fn: string;
	readonly args: Record<string, unknown>;
}

/** What a queued answer does: the data the function answers, a database error, or a failed fetch (no network). */
export type Scripted =
	| { readonly data: unknown }
	| { readonly error: { readonly code: string; readonly message: string } }
	| { readonly network: true }
	| { readonly hold: Promise<void> };

export function logRow(
	id: number,
	name: string,
	extra: Partial<PriceChange> = {},
): PriceChange {
	return {
		id,
		kind: "price",
		item_id: I.milkCoffee,
		size_id: S.milkM,
		option_id: null,
		name,
		size_label: null,
		subject_name: name,
		old_price: 29_000,
		new_price: 30_000,
		changed_by: OTHER,
		changed_by_name: "Chủ quán mẫu",
		changed_at: "2026-11-30T02:15:00Z",
		...extra,
	};
}

/**
 * The fake server. `menu` is what it holds now (a test may change it, as another device would); `calls` is every
 * call in order; `script(fn, …answers)` queues what the next calls of a function answer instead of the fake's rules.
 */
export class FakeMenuServer {
	menu: ManagerMenu;
	log: PriceChange[] = [];
	readonly calls: Call[] = [];
	private readonly scripts = new Map<string, Scripted[]>();
	private nextLog = 1000;

	constructor(menu: ManagerMenu = sampleMenu()) {
		this.menu = clone(menu);
	}

	script(fn: string, ...answers: Scripted[]): void {
		this.scripts.set(fn, [...(this.scripts.get(fn) ?? []), ...answers]);
	}

	callsOf(fn: string): readonly Call[] {
		return this.calls.filter((call) => call.fn === fn);
	}

	/** Another device saves the item: its version moves and the fields change. */
	touchItem(id: string, patch: Partial<EditorItem>): EditorItem {
		const current = this.findItem(id);
		const next = { ...current, ...patch, version: current.version + 1 };
		this.menu = {
			...this.menu,
			items: this.menu.items.map((each) => (each.id === id ? next : each)),
		};
		return next;
	}

	findItem(id: string): EditorItem {
		const found = this.menu.items.find((each) => each.id === id);
		if (found === undefined) throw new Error(`no item ${id}`);
		return found;
	}

	readonly client = {
		rpc: async (fn: string, args: Record<string, unknown>) => {
			this.calls.push({ fn, args: clone(args) });
			const queued = this.scripts.get(fn);
			const scripted = queued?.shift();
			if (scripted !== undefined) {
				if ("hold" in scripted) await scripted.hold;
				else if ("network" in scripted) throw new TypeError("Failed to fetch");
				else if ("error" in scripted)
					return { data: null, error: scripted.error };
				else return { data: clone(scripted.data), error: null };
			}
			return { data: this.answer(fn, args), error: null };
		},
		storage: {
			from: (bucket: string) => ({
				getPublicUrl: (path: string) => ({
					data: {
						publicUrl: `https://storage.example.com/${bucket}/${path}`,
					},
				}),
				upload: async () => ({ data: null, error: null }),
			}),
		},
	};

	private answer(fn: string, args: Record<string, unknown>): unknown {
		switch (fn) {
			case "manager_menu":
				return clone(this.menu);
			case "manager_menu_price_log":
				return this.priceLog(args);
			case "manager_save_menu_item":
				return this.saveItem(
					args.p_item as ItemRequest,
					args.p_expected_version as number,
				);
			case "manager_save_menu_group":
				return this.saveGroup(
					args.p_group as EditorGroup,
					args.p_expected_version as number,
				);
			case "manager_reorder_menu":
				return this.reorder(args);
			case "manager_archive_menu_item":
				return this.archive(
					args.p_item as string,
					args.p_expected_version as number,
				);
			case "manager_save_toppings":
				return this.saveToppings(
					args.p_group as EditorToppingGroup,
					args.p_expected_version as number,
				);
			default:
				return null;
		}
	}

	private bump(): number {
		this.menu = { ...this.menu, menu_version: this.menu.menu_version + 1 };
		return this.menu.menu_version;
	}

	private priceLog(args: Record<string, unknown>) {
		const before = args.p_before as number | null;
		const limit = args.p_limit as number;
		const sorted = [...this.log].sort((a, b) => b.id - a.id);
		const rest = sorted.filter((row) => before === null || row.id < before);
		const page = rest.slice(0, limit);
		const last = page[page.length - 1];
		return {
			store_id: STORE,
			brand_id: BRAND,
			entries: page,
			next_before: rest.length > limit && last !== undefined ? last.id : null,
		};
	}

	private saveItem(request: ItemRequest, version: number) {
		const current = this.menu.items.find((each) => each.id === request.id);
		if (current === undefined && version !== 0)
			return this.refused("item_unknown", "item");
		if (current !== undefined && current.version !== version)
			return {
				state: "conflict",
				refusal: "conflict",
				replayed: false,
				item: current,
				price_changes: [],
				menu_version: this.menu.menu_version,
			};
		const changes: PriceChange[] = [];
		const oldPrices = new Map(
			current?.sizes.map((size) => [size.id, size.price]),
		);
		for (const size of request.sizes) {
			const old = oldPrices.get(size.id);
			if (old === size.price) continue;
			changes.push({
				id: this.nextLog++,
				kind:
					current === undefined
						? "new_item"
						: old === undefined
							? "new_size"
							: "price",
				item_id: request.id,
				size_id: size.id,
				option_id: null,
				name: request.name,
				size_label: size.label,
				subject_name: request.name,
				old_price: old ?? null,
				new_price: size.price,
				changed_by: ME,
				changed_by_name: "Quản lý thử",
				changed_at: "2026-12-01T03:00:00Z",
			});
		}
		this.log.push(...changes);
		const inGroup = this.menu.items.filter(
			(each) => each.category_id === request.category_id,
		);
		const moves =
			current === undefined || current.category_id !== request.category_id;
		const saved: EditorItem = {
			...(current ?? item(request.id, request.category_id, request.name, 0)),
			...request,
			labels: [...request.labels],
			sizes: request.sizes.map((size, index) => ({
				...size,
				is_default:
					size.is_default ||
					(index === 0 && !request.sizes.some((each) => each.is_default)),
				active: true,
			})),
			sort_order: moves
				? Math.max(0, ...inGroup.map((each) => each.sort_order)) + 1
				: (current?.sort_order ?? 1),
			version: (current?.version ?? 0) + 1,
		};
		this.menu = {
			...this.menu,
			items:
				current === undefined
					? [...this.menu.items, saved]
					: this.menu.items.map((each) =>
							each.id === saved.id ? saved : each,
						),
			counts: {
				...this.menu.counts,
				items: this.menu.counts.items + (current === undefined ? 1 : 0),
			},
		};
		return {
			state: "saved",
			refusal: null,
			replayed: false,
			item: saved,
			price_changes: changes,
			menu_version: this.bump(),
		};
	}

	private saveGroup(request: EditorGroup, version: number) {
		const current = this.menu.groups.find((each) => each.id === request.id);
		if (current === undefined && version !== 0)
			return this.refused("group_unknown", "group");
		if (current !== undefined && current.version !== version)
			return {
				state: "conflict",
				refusal: "conflict",
				replayed: false,
				group: current,
				menu_version: this.menu.menu_version,
			};
		const saved: EditorGroup = {
			...(current ??
				group(
					request.id,
					request.name,
					Math.max(0, ...this.menu.groups.map((each) => each.sort_order)) + 1,
				)),
			...request,
			version: (current?.version ?? 0) + 1,
		};
		this.menu = {
			...this.menu,
			groups:
				current === undefined
					? [...this.menu.groups, saved]
					: this.menu.groups.map((each) =>
							each.id === saved.id ? saved : each,
						),
		};
		return {
			state: "saved",
			refusal: null,
			replayed: false,
			group: saved,
			menu_version: this.bump(),
		};
	}

	private reorder(args: Record<string, unknown>) {
		const kind = args.p_kind as string;
		const parent = args.p_parent as string | null;
		const seen = args.p_seen as string[];
		const order = args.p_order as string[];
		const rows: { id: string; sort_order: number }[] =
			kind === "groups"
				? [...this.menu.groups]
				: kind === "items"
					? this.menu.items.filter((each) => each.category_id === parent)
					: [
							...(this.menu.option_groups.find((each) => each.id === parent)
								?.options ?? []),
						].map((option, index) => ({ id: option.id, sort_order: index }));
		const current = [...rows]
			.sort((a, b) => a.sort_order - b.sort_order)
			.map((row) => row.id);
		if (current.join(",") !== seen.join(","))
			return {
				state: "conflict",
				refusal: "conflict",
				replayed: false,
				order: current,
				menu_version: this.menu.menu_version,
			};
		const place = new Map(order.map((id, index) => [id, index + 1]));
		if (kind === "groups")
			this.menu = {
				...this.menu,
				groups: this.menu.groups.map((each) => ({
					...each,
					sort_order: place.get(each.id) ?? each.sort_order,
				})),
			};
		else if (kind === "items")
			this.menu = {
				...this.menu,
				items: this.menu.items.map((each) => ({
					...each,
					sort_order: place.get(each.id) ?? each.sort_order,
				})),
			};
		return {
			state: "reordered",
			refusal: null,
			replayed: false,
			order,
			menu_version: this.bump(),
		};
	}

	private archive(id: string, version: number) {
		const current = this.menu.items.find((each) => each.id === id);
		if (current === undefined)
			return {
				state: "refused",
				refusal: "item_unknown",
				replayed: false,
				item: null,
				menu_version: this.menu.menu_version,
			};
		if (current.version !== version)
			return {
				state: "conflict",
				refusal: "conflict",
				replayed: false,
				item: current,
				menu_version: this.menu.menu_version,
			};
		const archived = {
			...current,
			archived_at: "2026-12-01T03:00:00Z",
			version: current.version + 1,
		};
		this.menu = {
			...this.menu,
			items: this.menu.items.filter((each) => each.id !== id),
			archived_items: [
				...this.menu.archived_items,
				{
					id,
					category_id: current.category_id,
					name: current.name,
					name_en: current.name_en,
					archived_at: "2026-12-01T03:00:00Z",
					archived_by: ME,
					archived_by_name: "Quản lý thử",
				},
			],
			counts: { ...this.menu.counts, items: this.menu.counts.items - 1 },
		};
		return {
			state: "archived",
			refusal: null,
			replayed: false,
			item: archived,
			menu_version: this.bump(),
		};
	}

	private saveToppings(request: EditorToppingGroup, version: number) {
		const current = this.menu.option_groups.find(
			(each) => each.id === request.id,
		);
		if (current === undefined && version !== 0)
			return this.refused("group_unknown", "toppings");
		if (current !== undefined && current.version !== version)
			return {
				state: "conflict",
				refusal: "conflict",
				replayed: false,
				toppings: current,
				price_changes: [],
				menu_version: this.menu.menu_version,
			};
		const old = new Map(
			current?.options.map((option) => [option.id, option.price]),
		);
		const changes: PriceChange[] = [];
		for (const option of request.options) {
			const before = old.get(option.id);
			if (before === option.price) continue;
			changes.push({
				...logRow(this.nextLog++, `Topping: ${option.name}`),
				kind: before === undefined ? "new_option" : "price",
				item_id: null,
				size_id: null,
				option_id: option.id,
				old_price: before ?? null,
				new_price: option.price,
				changed_by: ME,
			});
		}
		this.log.push(...changes);
		const saved: EditorToppingGroup = {
			...request,
			options: request.options.map((option) => ({
				...option,
				is_default: false,
			})),
			sort_order:
				current?.sort_order ??
				Math.max(0, ...this.menu.option_groups.map((each) => each.sort_order)) +
					1,
			version: (current?.version ?? 0) + 1,
		};
		const linked = new Set(request.item_ids);
		this.menu = {
			...this.menu,
			option_groups:
				current === undefined
					? [...this.menu.option_groups, saved]
					: this.menu.option_groups.map((each) =>
							each.id === saved.id ? saved : each,
						),
			items: this.menu.items.map((each) => {
				const has = each.option_group_ids.includes(request.id);
				if (has === linked.has(each.id)) return each;
				return {
					...each,
					option_group_ids: has
						? each.option_group_ids.filter((id) => id !== request.id)
						: [...each.option_group_ids, request.id],
					version: each.version + 1,
				};
			}),
		};
		return {
			state: "saved",
			refusal: null,
			replayed: false,
			toppings: saved,
			price_changes: changes,
			menu_version: this.bump(),
		};
	}

	private refused(refusal: string, key: string) {
		return {
			state: "refused",
			refusal,
			replayed: false,
			[key]: null,
			price_changes: [],
			menu_version: this.menu.menu_version,
		};
	}
}

/** window.matchMedia for a tablet (min-width 1024 matches) or a phone; jsdom has none. */
export function screenWidth(wide: boolean): () => void {
	const before = window.matchMedia;
	window.matchMedia = ((query: string) => ({
		matches: wide && query.includes("min-width: 1024px"),
		media: query,
		onchange: null,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
		addListener: () => undefined,
		removeListener: () => undefined,
		dispatchEvent: () => false,
	})) as typeof window.matchMedia;
	return () => {
		window.matchMedia = before;
	};
}
