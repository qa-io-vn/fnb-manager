import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	type Menu,
	type MenuItem,
	type MenuSize,
	type OrderSummary,
	pickOptionalText,
	pickText,
} from "@fnb/zalo-mini/ordering";
import {
	ChipGroup,
	FloatingBar,
	PriceText,
	Toast,
} from "@fnb/zalo-mini/ui-kit";
import { useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
	cartCount,
	cartOption,
	cartSubtotal,
	defaultChoice,
	english,
	groupsOf,
	rowSizes,
	selectionProblem,
	sizeCounts,
} from "../cart";
import { useOrderingConfig, useOrderingSlots } from "../host/host";
import { fallbackLang, MenuMarks } from "../menu-text";
import { orderingFor } from "../modes/delivery/delivery";
import { orderingOpen, preOrderOpen } from "../modes/takeaway/takeaway";
import { useOnline } from "../offline";
import { closedKind, openOrderLines, openOrders } from "../order-view";
import { useMenuPoll, useOrdering } from "../ordering-data";
import {
	BagIcon,
	kicker,
	MenuIcon,
	MinusIcon,
	PlusIcon,
	SearchIcon,
} from "../parts";
import { searchMenu } from "../search";
import {
	ClosedState,
	OrderingHeld,
	OrderingOfflineState,
	TableContextNote,
} from "../states";
import { Failed } from "../ui";

// C02 Thực đơn (design spec 6.2): search with or without marks, a sticky row of sections, the items with their
// lowest price, an add button when the shop takes orders, and the basket bar. A dish added shows on its own button: the
// row in the accent's colour and a stepper "− 2 +" in place of "+", whose count pops each time it changes (no message
// over the page; a screen reader hears the words). A message shows only when the basket would not take it. Sold-out items are not listed (the
// server leaves them out and the version poll removes them within 5 seconds); C15 sits on top when the shop is
// closed, C16 replaces the screen offline with nothing to show. In English (screen 29, ADR-080) every text is the
// menu's English one where it has one, field by field: the group's name with its line under it and its line at the
// end, the item's name with the Vietnamese name kept beside the description (what the counter calls it), the marks
// ★ ✦ MỚI in the catalogue's or the brand's words. Archived items and items hidden from the app never come from the
// server.

/** The lowest price of an item: its only size, or "from" the cheapest. */
function ItemPrice({ item }: { readonly item: MenuItem }) {
	const { t } = useI18n();
	const prices = item.sizes.map((size) => size.price);
	const lowest = Math.min(...prices);
	return (
		<span className="flex items-baseline gap-1">
			{prices.length > 1 ? (
				<span className="text-sm text-ink-muted">{t("menu.fromPrice")}</span>
			) : null}
			<PriceText amount={lowest} size="list" testId="menu-item-price" />
		</span>
	);
}

/**
 * The stepper of a menu row or of one size on it: "+" alone until the basket holds some, then "− 2 +" on one plate,
 * the count drawn anew (it pops) each time it changes. `kind` names its test ids (menu-item-add, menu-size-add).
 */
function Stepper({
	kind,
	count,
	addLabel,
	lessLabel,
	onAdd,
	onLess,
}: {
	readonly kind: "item" | "size";
	readonly count: number;
	readonly addLabel: string;
	readonly lessLabel: string;
	readonly onAdd: () => void;
	readonly onLess: () => void;
}) {
	return (
		<div
			className={`flex shrink-0 items-center rounded-control ${
				count > 0 ? "bg-inverse text-inverse-ink" : ""
			}`}
		>
			{count > 0 ? (
				<>
					<button
						type="button"
						aria-label={lessLabel}
						onClick={(event) => {
							// the button goes with the last one taken out: the focus moves to "+", not off the page
							if (count === 1)
								event.currentTarget.parentElement
									?.querySelector<HTMLElement>(
										`[data-testid="menu-${kind}-add"]`,
									)
									?.focus();
							onLess();
						}}
						className="flex h-11 w-10 items-center justify-center rounded-control transition-transform active:scale-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
						data-testid={`menu-${kind}-less`}
					>
						<MinusIcon />
					</button>
					{/* keyed by the count, so it is drawn anew and pops on every change */}
					<span
						key={count}
						aria-hidden="true"
						className="min-w-7 pr-2 text-center text-xl font-bold motion-safe:animate-added"
						data-testid={`menu-${kind}-count`}
					>
						{count}
					</span>
				</>
			) : null}
			<button
				type="button"
				aria-label={addLabel}
				onClick={onAdd}
				className="flex size-11 shrink-0 items-center justify-center rounded-control bg-accent text-accent-ink transition-transform active:scale-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
				data-testid={`menu-${kind}-add`}
				data-count={count}
			>
				<PlusIcon />
			</button>
		</div>
	);
}

/** A dish's row on the menu. Exported for its component test; the menu screen is its one user. */
export function ItemRow({
	item,
	canAdd,
	count,
	sizes,
	sizeCount,
	onAdd,
	onLess,
}: {
	readonly item: MenuItem;
	readonly canAdd: boolean;
	/** how many of this dish the basket holds */
	readonly count: number;
	/**
	 * the sizes that have a line and a "+" each on the row (a host's sizesOnRow, a dish with only its size to say);
	 * null keeps the row's one "+"
	 */
	readonly sizes: readonly MenuSize[] | null;
	/** how many of a size of this dish the basket holds */
	readonly sizeCount: (sizeId: string) => number;
	readonly onAdd: (item: MenuItem, size?: MenuSize) => void;
	/** one of this dish (of this size, when one is named) out of the basket */
	readonly onLess: (item: MenuItem, size?: MenuSize) => void;
}) {
	const { t, language } = useI18n();
	const navigate = useNavigate();
	const { itemArt } = useOrderingSlots();
	const art = itemArt?.(item.name) ?? null;
	const name = pickText(item.name, item.nameEn, language);
	// in English the Vietnamese name stays beside the description, as the printed menu has it: the counter knows it so
	const viName = language === "en" && name !== item.name ? item.name : null;
	const description = pickOptionalText(
		item.description,
		item.descriptionEn,
		language,
	);
	// each size on a line of its own under the dish, as a menu board lists its cups: every "+" adds at once
	const lines = canAdd ? sizes : null;
	const head = (
		<button
			type="button"
			onClick={() => navigate(`/mon/${item.id}`)}
			className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-control text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
		>
			{art === null ? (
				<span
					aria-hidden="true"
					className="flex size-14 shrink-0 items-center justify-center rounded-card-xl bg-surface-sunken text-ink-muted"
				>
					<MenuIcon />
				</span>
			) : (
				<img
					src={art}
					alt=""
					width={56}
					height={56}
					className="size-14 shrink-0 rounded-full bg-surface-sunken object-contain"
					data-testid="menu-item-art"
				/>
			)}
			<span className="flex min-w-0 flex-col gap-0.5">
				<span className="flex flex-wrap items-center gap-2">
					<span
						className="text-[15px] font-bold text-ink"
						lang={fallbackLang(item.nameEn, language)}
						data-testid="menu-item-name"
					>
						{name}
					</span>
					<MenuMarks labels={item.labels} />
				</span>
				{viName === null && description === null ? null : (
					<span
						className="text-sm text-ink-muted"
						data-testid="menu-item-description"
					>
						{viName === null ? null : (
							<>
								<span
									lang="vi"
									className="font-semibold text-ink"
									data-testid="menu-item-vi-name"
								>
									{viName}
								</span>
								{description === null ? null : " · "}
							</>
						)}
						{description === null ? null : (
							<span lang={fallbackLang(item.descriptionEn, language)}>
								{description}
							</span>
						)}
					</span>
				)}
				{/* the sizes' lines carry each price; without them the row shows the lowest */}
				{lines === null ? <ItemPrice item={item} /> : null}
			</span>
		</button>
	);
	return (
		<li
			// a dish the basket holds stands out in a long menu: the whole row turns to the accent's colour, mixed into the page's
			className={`flex gap-3 rounded-card-2xl border-card p-3 transition-colors ${
				lines === null ? "items-center" : "flex-col gap-1"
			} ${
				count > 0
					? "border-accent bg-accent/40"
					: "border-line/60 bg-surface-raised"
			}`}
			data-testid="menu-item"
			data-selected={count > 0}
			data-item-id={item.id}
		>
			{lines === null ? (
				<>
					{head}
					{canAdd ? (
						// the dish's own stepper: "+" alone until the basket holds the dish, then "− 2 +" on one plate
						<Stepper
							kind="item"
							count={count}
							addLabel={t("menu.add", { name })}
							lessLabel={t("menu.less", { name })}
							onAdd={() => onAdd(item)}
							onLess={() => onLess(item)}
						/>
					) : null}
				</>
			) : (
				<>
					<div className="flex items-center gap-3">{head}</div>
					<ul className="flex flex-col" data-testid="menu-item-sizes">
						{lines.map((size) => {
							const label =
								pickOptionalText(size.label, size.labelEn, language) ?? "";
							const sized = label === "" ? name : `${name}, ${label}`;
							return (
								<li
									key={size.id}
									// under the dish's name, past its picture (56 px and the gap)
									className="flex min-h-12 items-center gap-3 border-t border-line/60 pl-[68px]"
									data-testid="menu-item-size"
									data-size-id={size.id}
								>
									<span
										className="min-w-0 flex-1 text-[15px] text-ink"
										lang={fallbackLang(size.labelEn, language)}
										data-testid="menu-size-label"
									>
										{label}
									</span>
									<PriceText
										amount={size.price}
										size="list"
										testId="menu-size-price"
									/>
									<Stepper
										kind="size"
										count={sizeCount(size.id)}
										addLabel={t("menu.add", { name: sized })}
										lessLabel={t("menu.less", { name: sized })}
										onAdd={() => onAdd(item, size)}
										onLess={() => onLess(item, size)}
									/>
								</li>
							);
						})}
					</ul>
				</>
			)}
		</li>
	);
}

/**
 * The open order on the basket bar's left (design spec 6.1 item 1, deep dive C12): the strip that says it is hidden
 * while the basket bar shows (at most two bars), so the bar carries "Đơn #012 · Đang pha" and opens C06. An order
 * without a number yet reads "Đơn đang chờ thanh toán". It is a link (it opens another screen), so the bar keeps one
 * button, the basket's.
 */
function OpenOrderLink({ order: latest }: { readonly order: OrderSummary }) {
	const { t } = useI18n();
	const navigate = useNavigate();
	const [first, second] = openOrderLines(latest, t);
	return (
		// biome-ignore lint/a11y/useSemanticElements: the Mini App routes in memory, so a real href would point outside it; a button that says it opens another screen
		<button
			type="button"
			role="link"
			onClick={() => navigate(`/don/${latest.id}`)}
			className="flex max-w-[42%] min-w-0 shrink-0 flex-col items-start justify-center gap-0.5 rounded-control border-r border-inverse-ink/25 py-1.5 pr-3 pl-4 text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
			data-testid="cart-bar-order"
			data-order-id={latest.id}
		>
			<span className="w-full truncate font-bold">{first}</span>
			{second === null ? null : (
				<>
					{/* the name is the visible words, read as "Đơn #012, Đang pha" */}
					<span className="sr-only">, </span>
					<span className="w-full truncate">{second}</span>
				</>
			)}
		</button>
	);
}

function ReadyMenu({ menu }: { readonly menu: Menu }) {
	const { t, language } = useI18n();
	const { onlinePayments, sizesOnRow = false } = useOrderingConfig();
	const navigate = useNavigate();
	const {
		add,
		cart,
		store,
		unavailable,
		fulfilment,
		setFulfilment,
		orders,
		setQuantity,
		remove,
	} = useOrdering();
	// the open order the basket bar carries while the strip is hidden (C12)
	const openOrder =
		orders.status === "ready"
			? (openOrders(orders.data.orders)[0] ?? null)
			: null;
	const [query, setQuery] = useState("");
	const [toast, setToast] = useState<string | null>(null);
	// what a screen reader hears after an add; the eye has the count on the button and the basket bar
	const [said, setSaid] = useState("");
	const searchId = useId();
	const sectionRefs = useRef(new Map<string, HTMLElement>());
	const visible = useMemo(
		() =>
			menu.categories
				.map((category) => ({
					...category,
					items: category.items.filter((item) => !unavailable.has(item.id)),
				}))
				.filter((category) => category.items.length > 0),
		[menu, unavailable],
	);
	const shown = useMemo(() => searchMenu(visible, query), [visible, query]);
	const [selected, setSelected] = useState(visible[0]?.id ?? "");
	// a delivery follows the store's ordering state for delivery; the other ways follow the store's
	const ordering = orderingFor(menu, fulfilment);
	const kind = closedKind(ordering);
	// a closed store that books the next morning takes a takeaway's items (C15 with D7, C17)
	const preOrder = preOrderOpen(menu.ordering, onlinePayments);
	const canAdd = orderingOpen(ordering, fulfilment, onlinePayments);
	const inCart = cart.store === store ? cartCount(cart) : 0;
	const counts = useMemo(() => {
		const held = new Map<string, number>();
		if (cart.store !== store) return held;
		for (const line of cart.lines)
			held.set(line.itemId, (held.get(line.itemId) ?? 0) + line.quantity);
		return held;
	}, [cart, store]);

	// by dish, then by size: what each size's own stepper shows on a row that lists its sizes
	const bySize = useMemo(() => sizeCounts(cart, store), [cart, store]);

	// `picked`: the size whose "+" was tapped on a row that lists its sizes; without it the dish's one size
	const onAdd = (item: MenuItem, picked?: MenuSize) => {
		const groups = groupsOf(item, menu.optionGroups);
		const choice = defaultChoice(item, groups);
		const ready =
			(item.sizes.length === 1 || picked !== undefined) &&
			groups.every(
				(group) =>
					selectionProblem(group, choice.options[group.id] ?? []) === null,
			);
		if (!ready) {
			navigate(`/mon/${item.id}`);
			return;
		}
		const size = picked ?? item.sizes[0];
		if (size === undefined) return;
		const said = [
			pickText(item.name, item.nameEn, language),
			picked === undefined
				? null
				: pickOptionalText(picked.label, picked.labelEn, language),
		]
			.filter((part) => part !== null && part !== "")
			.join(", ");
		const options = groups.flatMap((group) =>
			(choice.options[group.id] ?? []).flatMap((id) => {
				const option = group.options.find((entry) => entry.id === id);
				return option === undefined ? [] : [cartOption(option, group)];
			}),
		);
		const outcome = add({
			itemId: item.id,
			itemName: item.name,
			...english("itemNameEn", item.nameEn),
			sizeId: size.id,
			sizeLabel: size.label,
			...english("sizeLabelEn", size.labelEn),
			unitPrice: size.price,
			options,
			quantity: 1,
			note: null,
			countsForStamps: item.countsForStamps,
		});
		const count = inCart + 1;
		if (outcome === "full") setToast(t("menu.addFull"));
		else if (outcome === "capped")
			setToast(t("menu.addCapped", { count: inCart }));
		else setSaid(t("menu.added", { name: said, count }));
	};

	// one of the dish out, from the line put in last (a dish with choices can hold several lines); of the size named,
	// when the row lists its sizes
	const onLess = (item: MenuItem, picked?: MenuSize) => {
		if (cart.store !== store) return;
		const line = cart.lines.findLast(
			(entry) =>
				entry.itemId === item.id &&
				(picked === undefined || entry.sizeId === picked.id),
		);
		if (line === undefined) return;
		if (line.quantity > 1) setQuantity(line.key, line.quantity - 1);
		else remove(line.key);
		setSaid(
			t("menu.lessDone", {
				name: [
					pickText(item.name, item.nameEn, language),
					picked === undefined
						? null
						: pickOptionalText(picked.label, picked.labelEn, language),
				]
					.filter((part) => part !== null && part !== "")
					.join(", "),
				count: inCart - 1,
			}),
		);
	};

	const jump = (id: string) => {
		setSelected(id);
		const section = sectionRefs.current.get(id);
		if (section === undefined) return;
		// One scroll, at once. Safari on an iPhone stopped drawing the bars that stay at the top (the header, this row of
		// sections) when a smooth scroll and the scroll a focus brings ran together, so the focus moves without scrolling
		// and the page jumps; a menu of a hundred dishes is long to glide over anyway.
		section.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
		section.scrollIntoView?.({ behavior: "auto", block: "start" });
	};

	return (
		<>
			<div className="flex flex-col gap-3 px-4 pt-4">
				<TableContextNote />
				{kind === "closed" ? (
					<ClosedState
						menu={menu}
						preOrder={preOrder}
						onPreorder={
							preOrder && fulfilment !== "takeaway"
								? () => setFulfilment("takeaway")
								: null
						}
					/>
				) : null}
				<OrderingHeld
					ordering={ordering}
					delivery={fulfilment === "delivery"}
				/>
				<label htmlFor={searchId} className="sr-only">
					{t("menu.searchLabel")}
				</label>
				<span className="relative flex items-center">
					<span className="pointer-events-none absolute left-3 text-ink-muted">
						<SearchIcon />
					</span>
					<input
						id={searchId}
						type="search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t("menu.search")}
						className="min-h-12 w-full rounded-field border-field border-line-strong bg-surface-raised pr-4 pl-11 text-base text-ink"
						data-testid="menu-search"
					/>
				</span>
			</div>
			{query.trim() === "" && visible.length > 1 ? (
				<div className="sticky top-0 z-20 transform-gpu bg-surface">
					<ChipGroup
						label={t("menu.groups")}
						chips={visible.map((category) => ({
							key: category.id,
							label: pickText(category.name, category.nameEn, language),
						}))}
						selected={selected}
						onSelect={jump}
						testId="menu-chips"
					/>
				</div>
			) : null}
			<div className="flex flex-col gap-5 px-4 pt-2 pb-6">
				{visible.length === 0 ? (
					<p className="text-body text-ink" data-testid="menu-empty">
						{t("menu.empty")}
					</p>
				) : shown.length === 0 ? (
					<p className="text-body text-ink" data-testid="menu-no-results">
						{t("menu.noResults", { query: query.trim() })}
					</p>
				) : (
					shown.map((category) => {
						// the group's line under its name and its line at the end (the printed menu's), each in the customer's
						// language or the Vietnamese one
						const subtitle = pickOptionalText(
							category.subtitleVi,
							category.subtitleEn,
							language,
						);
						const tagline = pickOptionalText(
							category.taglineVi,
							category.taglineEn,
							language,
						);
						return (
							<section
								key={category.id}
								ref={(element) => {
									if (element === null) sectionRefs.current.delete(category.id);
									else sectionRefs.current.set(category.id, element);
								}}
								aria-labelledby={`section-${category.id}`}
								className="flex scroll-mt-16 flex-col gap-2"
								data-testid="menu-section"
								data-section={category.id}
							>
								<div>
									<h2
										id={`section-${category.id}`}
										tabIndex={-1}
										className="text-[15px] font-bold text-ink"
										lang={fallbackLang(category.nameEn, language)}
									>
										{pickText(category.name, category.nameEn, language)}
									</h2>
									{subtitle === null ? null : (
										<p
											className={kicker}
											lang={fallbackLang(category.subtitleEn, language)}
											data-testid="menu-section-subtitle"
										>
											{subtitle}
										</p>
									)}
								</div>
								<ul className="flex flex-col gap-2">
									{category.items.map((item) => (
										<ItemRow
											key={item.id}
											item={item}
											canAdd={canAdd}
											count={counts.get(item.id) ?? 0}
											sizes={
												sizesOnRow
													? rowSizes(item, groupsOf(item, menu.optionGroups))
													: null
											}
											sizeCount={(sizeId) =>
												bySize.get(item.id)?.get(sizeId) ?? 0
											}
											onAdd={onAdd}
											onLess={onLess}
										/>
									))}
								</ul>
								{tagline === null ? null : (
									<p
										className="px-1 text-[15px] text-ink-muted italic"
										lang={fallbackLang(category.taglineEn, language)}
										data-testid="menu-section-tagline"
									>
										{tagline}
									</p>
								)}
							</section>
						);
					})
				)}
			</div>
			<FloatingBar kind="cart" testId="cart-bar" show={inCart > 0}>
				{openOrder === null ? (
					// the basket alone: a pill with the basket's mark, the count over the total, and the way on as a button of the
					// accent's colour, the one thing on the bar that asks to be tapped
					<button
						type="button"
						onClick={() => navigate("/gio-hang")}
						className="flex min-h-16 w-full items-center justify-between gap-3 rounded-full bg-inverse py-2 pr-2 pl-3 text-left text-inverse-ink shadow-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
						data-layout="row"
					>
						<span className="flex min-w-0 items-center gap-3">
							<span
								aria-hidden="true"
								className="flex size-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink"
							>
								<BagIcon />
							</span>
							<span className="flex min-w-0 flex-col leading-tight">
								<span
									data-testid="cart-bar-count"
									className="text-sm font-semibold opacity-75"
								>
									{t("menu.cartBar", { count: inCart })}
								</span>
								<span className="text-lg font-bold whitespace-nowrap">
									<PriceText
										amount={cartSubtotal(cart)}
										size="list"
										tone="inherit"
										testId="cart-bar-total"
									/>
								</span>
							</span>
						</span>
						<span className="flex min-h-12 shrink-0 items-center rounded-full bg-accent px-5 text-body font-bold whitespace-nowrap text-accent-ink">
							{t("menu.cartBarOpen")} ›
						</span>
					</button>
				) : (
					<div className="flex min-h-14 w-full items-stretch rounded-control bg-inverse text-inverse-ink shadow-card">
						<OpenOrderLink order={openOrder} />
						{/* beside an order the basket's words stack in two lines, so nothing overlaps at 360 px */}
						<button
							type="button"
							onClick={() => navigate("/gio-hang")}
							className="flex min-w-0 flex-1 flex-col items-end justify-center gap-0.5 rounded-control px-4 py-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
							data-layout="stacked"
						>
							<span className="flex max-w-full min-w-0 items-center gap-2 overflow-hidden text-[15px] font-bold whitespace-nowrap">
								<span data-testid="cart-bar-count" className="shrink-0">
									{t("menu.cartBar", { count: inCart })}
								</span>
								<span aria-hidden="true">·</span>
								<PriceText
									amount={cartSubtotal(cart)}
									size="list"
									tone="inherit"
									testId="cart-bar-total"
								/>
							</span>
							<span className="shrink-0 text-sm font-bold whitespace-nowrap">
								{t("menu.cartBarOpen")} ›
							</span>
						</button>
					</div>
				)}
			</FloatingBar>
			<p role="status" className="sr-only" data-testid="menu-added">
				{said}
			</p>
			{toast === null ? null : (
				<Toast
					message={toast}
					onDone={() => setToast(null)}
					testId="menu-toast"
				/>
			)}
		</>
	);
}

export function MenuScreen() {
	const { t } = useI18n();
	const { menu, reloadMenu } = useOrdering();
	const online = useOnline();
	useMenuPoll();
	return (
		<section data-testid="ordering-menu" className="flex flex-col">
			<h1 className="px-4 pt-4 text-xl font-bold text-ink">
				{t("menu.title")}
			</h1>
			{menu.status === "ready" ? (
				<ReadyMenu menu={menu.data} />
			) : !online ? (
				<OrderingOfflineState onRetry={reloadMenu} />
			) : menu.status === "failed" ? (
				<Failed failure={menu.failure} onRetry={reloadMenu} />
			) : (
				<div
					aria-hidden="true"
					className="flex animate-pulse flex-col gap-3 px-4 pt-4"
					data-testid="menu-skeleton"
				>
					<div className="h-12 rounded-field bg-surface-raised" />
					<div className="h-20 rounded-card-2xl bg-surface-raised" />
					<div className="h-20 rounded-card-2xl bg-surface-raised" />
				</div>
			)}
		</section>
	);
}
