import type { Language } from "@fnb/zalo-mini";
import {
	LINE_NOTE_MAX,
	MAX_CART_LINES,
	MAX_LINE_QUANTITY,
	type Menu,
	type MenuItem,
	type MenuOption,
	type MenuSize,
	MIN_LINE_QUANTITY,
	type OptionGroup,
	type PlaceRequest,
	pickOptionalText,
	pickText,
} from "@fnb/zalo-mini/ordering";

// The basket of the customer app (design spec C03, C04; native-till.md 5.3). It lives in memory only, for one store,
// and never prices an order: the prices it holds are the menu's, to show a total before the server's check, and the
// server prices the order again from its own menu at placement. Its limits are the database's (app.order_lines_valid):
// 1 to 20 of a line, 30 lines, a line note of at most 100 characters without a control character. A line holds the
// menu's Vietnamese and English names (ADR-080), so the basket follows the customer's language when it changes.

export interface CartOption {
	readonly id: string;
	readonly name: string;
	readonly nameEn?: string | null;
	readonly groupName: string;
	readonly groupNameEn?: string | null;
	readonly price: number;
}

export interface CartLine {
	readonly key: string;
	readonly itemId: string;
	readonly itemName: string;
	readonly itemNameEn?: string | null;
	readonly sizeId: string;
	readonly sizeLabel: string | null;
	readonly sizeLabelEn?: string | null;
	readonly unitPrice: number;
	readonly options: readonly CartOption[];
	readonly quantity: number;
	readonly note: string | null;
	readonly countsForStamps: boolean;
}

export interface Cart {
	readonly store: string | null;
	readonly lines: readonly CartLine[];
}

export const EMPTY_CART: Cart = { store: null, lines: [] };

export type NewLine = Omit<CartLine, "key">;

export type AddOutcome = "added" | "merged" | "capped" | "full" | "invalid";

export type NoteProblem = "too_long" | "control" | null;

/** A control character or a bidirectional override, which the database refuses in a note (app.order_text_ok). */
export function hasForbiddenCharacter(text: string): boolean {
	for (const character of text) {
		const code = character.codePointAt(0) ?? 0;
		if (
			code <= 0x1f ||
			(code >= 0x7f && code <= 0x9f) ||
			code === 0x200e ||
			code === 0x200f ||
			(code >= 0x202a && code <= 0x202e) ||
			(code >= 0x2066 && code <= 0x2069)
		)
			return true;
	}
	return false;
}

/** The number of characters as Postgres counts them (code points), so the app's limit is the server's. */
export function characterCount(text: string): number {
	return [...text].length;
}

export function noteProblem(
	note: string,
	max: number = LINE_NOTE_MAX,
): NoteProblem {
	const trimmed = note.trim();
	if (hasForbiddenCharacter(trimmed)) return "control";
	if (characterCount(trimmed) > max) return "too_long";
	return null;
}

/** A note as the order sends it: trimmed, and null when empty. */
export function cleanNote(note: string): string | null {
	const trimmed = note.trim();
	return trimmed === "" ? null : trimmed;
}

export function validQuantity(quantity: number): boolean {
	return (
		Number.isInteger(quantity) &&
		quantity >= MIN_LINE_QUANTITY &&
		quantity <= MAX_LINE_QUANTITY
	);
}

function sameChoice(a: NewLine, b: NewLine): boolean {
	if (a.sizeId !== b.sizeId || a.note !== b.note) return false;
	const left = a.options.map((option) => option.id).sort();
	const right = b.options.map((option) => option.id).sort();
	return (
		left.length === right.length &&
		left.every((value, index) => value === right[index])
	);
}

let nextKey = 0;

function newKey(): string {
	nextKey += 1;
	return `line-${nextKey}`;
}

/**
 * Adds a line: the same size with the same options and note adds to the line already there (up to 20, "capped" when
 * it reached it), another choice makes a new line unless the basket holds 30 ("full"). A line of another store
 * empties the basket first. A quantity outside 1 to 20 or a note the server would refuse is "invalid".
 */
export function addToCart(
	cart: Cart,
	store: string,
	line: NewLine,
): { readonly cart: Cart; readonly outcome: AddOutcome } {
	if (
		!validQuantity(line.quantity) ||
		(line.note !== null && noteProblem(line.note) !== null)
	) {
		return { cart, outcome: "invalid" };
	}
	const base = cart.store === store ? cart : { store, lines: [] };
	const same = base.lines.find((entry) => sameChoice(entry, line));
	if (same !== undefined) {
		const wanted = same.quantity + line.quantity;
		const quantity = Math.min(wanted, MAX_LINE_QUANTITY);
		return {
			cart: {
				store,
				lines: base.lines.map((entry) =>
					entry.key === same.key ? { ...entry, quantity } : entry,
				),
			},
			outcome: wanted > MAX_LINE_QUANTITY ? "capped" : "merged",
		};
	}
	if (base.lines.length >= MAX_CART_LINES) return { cart, outcome: "full" };
	return {
		cart: { store, lines: [...base.lines, { ...line, key: newKey() }] },
		outcome: "added",
	};
}

/** Replaces a line edited on the item screen; the same choice as another line merges into it. */
export function replaceLine(cart: Cart, key: string, line: NewLine): Cart {
	if (
		!validQuantity(line.quantity) ||
		(line.note !== null && noteProblem(line.note) !== null)
	) {
		return cart;
	}
	const others = cart.lines.filter((entry) => entry.key !== key);
	const same = others.find((entry) => sameChoice(entry, line));
	if (same !== undefined) {
		return {
			...cart,
			lines: others.map((entry) =>
				entry.key === same.key
					? {
							...entry,
							quantity: Math.min(
								entry.quantity + line.quantity,
								MAX_LINE_QUANTITY,
							),
						}
					: entry,
			),
		};
	}
	return {
		...cart,
		lines: cart.lines.map((entry) =>
			entry.key === key ? { ...line, key } : entry,
		),
	};
}

/** Sets the quantity of a line to a whole number from 1 to 20; anything else leaves the basket as it is. */
export function setQuantity(cart: Cart, key: string, quantity: number): Cart {
	if (!validQuantity(quantity)) return cart;
	return {
		...cart,
		lines: cart.lines.map((line) =>
			line.key === key ? { ...line, quantity } : line,
		),
	};
}

export function removeLine(cart: Cart, key: string): Cart {
	return { ...cart, lines: cart.lines.filter((line) => line.key !== key) };
}

export function lineUnit(
	line: Pick<CartLine, "unitPrice" | "options">,
): number {
	return line.unitPrice + line.options.reduce((sum, o) => sum + o.price, 0);
}

export function lineTotal(line: CartLine): number {
	return line.quantity * lineUnit(line);
}

export function cartCount(cart: Cart): number {
	return cart.lines.reduce((sum, line) => sum + line.quantity, 0);
}

export function cartSubtotal(cart: Cart): number {
	return cart.lines.reduce((sum, line) => sum + lineTotal(line), 0);
}

/** The lines whose item the store no longer sells (sold out, not offered): they block the order (criterion 2). */
export function unavailableLines(
	cart: Cart,
	unavailable: ReadonlySet<string>,
): readonly CartLine[] {
	return cart.lines.filter((line) => unavailable.has(line.itemId));
}

export interface PriceChange {
	readonly key: string;
	readonly itemName: string;
	readonly itemNameEn?: string | null;
	readonly before: number;
	readonly after: number;
}

/**
 * The basket against a menu the server answered again: the prices and names of each line from the new menu (size and
 * options), which lines changed price, the items gone from it (not listed any more, or listed as unavailable) and, of
 * those, the ones removed from the app's menu (ADR-080: archived, hidden from the app, or a size that no longer exists),
 * which the basket words as removed, not sold out. A topping the menu no longer has is taken off its line, so the next
 * placement does not send it again; a required choice it leaves open is asked for (choiceNeeded).
 */
export function againstMenu(
	cart: Cart,
	menu: Menu,
): {
	readonly cart: Cart;
	readonly changes: readonly PriceChange[];
	readonly gone: ReadonlySet<string>;
	readonly removed: ReadonlySet<string>;
} {
	const sizes = new Map<
		string,
		{ item: MenuItem; price: number; labelEn: string | null }
	>();
	for (const category of menu.categories) {
		for (const item of category.items) {
			for (const size of item.sizes)
				sizes.set(size.id, {
					item,
					price: size.price,
					labelEn: size.labelEn ?? null,
				});
		}
	}
	const menuOptions = new Map<
		string,
		{ option: MenuOption; group: OptionGroup }
	>();
	for (const group of menu.optionGroups) {
		for (const option of group.options)
			menuOptions.set(option.id, { option, group });
	}
	const unavailable = new Set(menu.unavailableItems);
	const gone = new Set<string>(menu.unavailableItems);
	const removed = new Set<string>();
	const changes: PriceChange[] = [];
	const lines = cart.lines.map((line) => {
		const found = sizes.get(line.sizeId);
		if (found === undefined) {
			gone.add(line.itemId);
			if (!unavailable.has(line.itemId)) removed.add(line.itemId);
			return line;
		}
		const options = line.options.flatMap((option): CartOption[] => {
			const known = menuOptions.get(option.id);
			if (known === undefined) return [];
			const { nameEn: _name, groupNameEn: _group, ...rest } = option;
			return [
				{
					...rest,
					...english("nameEn", known.option.nameEn),
					...english("groupNameEn", known.group.nameEn),
					price: known.option.priceDelta,
				},
			];
		});
		const { itemNameEn: _item, sizeLabelEn: _size, ...rest } = line;
		const repriced: CartLine = {
			...rest,
			...english("itemNameEn", found.item.nameEn),
			...english("sizeLabelEn", found.labelEn),
			unitPrice: found.price,
			options,
		};
		const before = lineUnit(line);
		const after = lineUnit(repriced);
		if (before !== after)
			changes.push({
				key: line.key,
				itemName: line.itemName,
				...english("itemNameEn", repriced.itemNameEn),
				before,
				after,
			});
		return repriced;
	});
	return { cart: { ...cart, lines }, changes, gone, removed };
}

/** A basket line's item name in the customer's language (falls back to Vietnamese). */
export function cartLineName(
	line: Pick<CartLine, "itemName" | "itemNameEn">,
	language: Language,
): string {
	return pickText(line.itemName, line.itemNameEn, language);
}

/** A basket line's size and toppings in a few words, in the customer's language: "Lớn · Kem muối". */
export function cartLineDetails(
	line: Pick<CartLine, "sizeLabel" | "sizeLabelEn" | "options">,
	language: Language,
): string {
	return [
		pickOptionalText(line.sizeLabel, line.sizeLabelEn, language),
		...line.options.map((option) =>
			pickText(option.name, option.nameEn, language),
		),
	]
		.filter((part): part is string => part !== null)
		.join(" · ");
}

/** { [key]: text } when the English text is there, else nothing: a line keeps no empty English field. */
export function english<K extends string>(
	key: K,
	text: string | null | undefined,
): { readonly [P in K]?: string } {
	return typeof text === "string" && text.trim() !== ""
		? ({ [key]: text } as { readonly [P in K]: string })
		: {};
}

/** A chosen topping as a basket line holds it, with both languages' names (ADR-080). */
export function cartOption(option: MenuOption, group: OptionGroup): CartOption {
	return {
		id: option.id,
		name: option.name,
		...english("nameEn", option.nameEn),
		groupName: group.name,
		...english("groupNameEn", group.nameEn),
		price: option.priceDelta,
	};
}

/** The lines as customer_place_order and customer_check_cart take them: no price, the server prices them. */
export function requestLines(cart: Cart): PlaceRequest["lines"] {
	return cart.lines.map((line) => ({
		size: line.sizeId,
		qty: line.quantity,
		...(line.options.length === 0
			? {}
			: { options: line.options.map((option) => option.id) }),
		...(line.note === null ? {} : { note: line.note }),
	}));
}

export type SelectionProblem = "missing" | "too_many" | null;

export function selectionProblem(
	group: OptionGroup,
	chosen: readonly string[],
): SelectionProblem {
	const count = chosen.filter((id) =>
		group.options.some((option) => option.id === id),
	).length;
	if (count < group.minSelect) return "missing";
	if (count > group.maxSelect) return "too_many";
	return null;
}

/** The size and options an item screen starts with: the default size, and each group's defaults within its limit. */
export function defaultChoice(
	item: MenuItem,
	groups: readonly OptionGroup[],
): {
	readonly sizeId: string;
	readonly options: Readonly<Record<string, readonly string[]>>;
} {
	const size = item.sizes.find((entry) => entry.isDefault) ?? item.sizes[0];
	const options: Record<string, readonly string[]> = {};
	for (const group of groups) {
		options[group.id] = group.options
			.filter((option) => option.isDefault)
			.slice(0, group.maxSelect)
			.map((option) => option.id);
	}
	return { sizeId: size?.id ?? "", options };
}

/**
 * The sizes a menu row gives a "+" each, where the host asks for it (OrderingConfig.sizesOnRow): a dish sold in
 * several sizes whose other choices all stand as they are by default, so the size is the one thing to say and the
 * row can ask it without opening the dish's page. Null keeps the row's one "+": a dish of one size (it adds at once)
 * and a dish with a choice still to make (its page asks it).
 */
export function rowSizes(
	item: MenuItem,
	groups: readonly OptionGroup[],
): readonly MenuSize[] | null {
	if (item.sizes.length < 2) return null;
	const choice = defaultChoice(item, groups);
	return groups.every(
		(group) => selectionProblem(group, choice.options[group.id] ?? []) === null,
	)
		? item.sizes
		: null;
}

/** How many of each size of each dish the basket holds for a store: dish id, then size id. */
export function sizeCounts(
	cart: Cart,
	store: string | null,
): ReadonlyMap<string, ReadonlyMap<string, number>> {
	const held = new Map<string, Map<string, number>>();
	if (cart.store !== store) return held;
	for (const line of cart.lines) {
		const sizes = held.get(line.itemId) ?? new Map<string, number>();
		sizes.set(line.sizeId, (sizes.get(line.sizeId) ?? 0) + line.quantity);
		held.set(line.itemId, sizes);
	}
	return held;
}

/**
 * The first option group of a line's item that the line's options do not satisfy (a group required since, or a line
 * "Đặt lại" put back without a default to take), or null; an item gone from the menu is the sold-out check's.
 */
export function choiceNeeded(
	line: Pick<CartLine, "itemId" | "options">,
	menu: Pick<Menu, "categories" | "optionGroups">,
): OptionGroup | null {
	const item = menu.categories
		.flatMap((category) => category.items)
		.find((entry) => entry.id === line.itemId);
	if (item === undefined) return null;
	const ids = line.options.map((option) => option.id);
	return (
		groupsOf(item, menu.optionGroups).find(
			(group) => selectionProblem(group, ids) !== null,
		) ?? null
	);
}

/** The option groups of an item, in the order the item lists them. */
export function groupsOf(
	item: MenuItem,
	groups: readonly OptionGroup[],
): readonly OptionGroup[] {
	return item.optionGroupIds.flatMap((id) => {
		const group = groups.find((entry) => entry.id === id);
		return group === undefined ? [] : [group];
	});
}
