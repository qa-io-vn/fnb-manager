import { fallbackLang } from "@fnb/ordering";
import { pickText } from "@fnb/zalo-mini/ordering";
import { PriceText, useI18n } from "@fnb/zalo-mini/react";
import { useNavigate } from "react-router-dom";
import { Failed, Loading } from "../ui";
import { StarNoteLine, StarToggle, useFavourites } from "./favourites";
import { useOrdering } from "./ordering-data";
import { FlowBack, Panel } from "./parts";

// C19 Món yêu thích `/mon-yeu-thich` (ADR-076): the items the customer starred, the most recent first, each with its
// star (a pressed button) and, when the store's menu has it, its lowest price from that menu and a way to the item.
// An item the brand hides since stays in the list, said in words, until the customer removes it. The list is the
// login's own: the server never answers another customer's. The names are in the customer's language (ADR-080).

export function FavouritesScreen() {
	const { t, language } = useI18n();
	const navigate = useNavigate();
	const { menu } = useOrdering();
	const { load, starred, note, toggle, reload } = useFavourites();
	if (load.status === "loading") return <Loading />;
	if (load.status === "failed")
		return <Failed failure="network" onRetry={reload} />;
	const onMenu =
		menu.status === "ready"
			? new Map(
					menu.data.categories
						.flatMap((category) => category.items)
						.map((item) => [item.id, item] as const),
				)
			: new Map();
	const { items, max } = load.data;
	return (
		<section className="flex flex-col gap-4 px-4 py-4" data-testid="favourites">
			<FlowBack to="/tai-khoan" />
			<div className="flex items-baseline justify-between gap-3">
				<h1 className="font-display text-[22px] font-extrabold text-ink">
					{t("favourites.title")}
				</h1>
				<p
					className="text-[13px] text-ink-muted"
					data-testid="favourites-count"
				>
					{t("favourites.count", { count: starred.size, max })}
				</p>
			</div>
			<StarNoteLine note={note} />
			{items.length === 0 ? (
				<p
					className="rounded-card bg-neutral-soft px-4 py-3 text-body text-ink"
					data-testid="favourites-empty"
				>
					{t("favourites.empty")}
				</p>
			) : (
				<ul className="flex flex-col gap-3">
					{items.map((item) => {
						const menuItem = item.shown ? onMenu.get(item.itemId) : undefined;
						const lowest =
							menuItem === undefined
								? null
								: Math.min(
										...menuItem.sizes.map(
											(size: { readonly price: number }) => size.price,
										),
									);
						const name = pickText(item.name, item.nameEn, language);
						const lang = fallbackLang(item.nameEn, language);
						return (
							<li key={item.itemId}>
								<Panel testId="favourite-row" className="!gap-1">
									<div
										className="flex items-center gap-3"
										data-item-id={item.itemId}
										data-shown={item.shown}
									>
										<div className="flex min-w-0 flex-1 flex-col gap-0.5">
											{menuItem === undefined ? (
												<span
													className="text-[15px] font-bold text-ink break-words"
													lang={lang}
												>
													{name}
												</span>
											) : (
												<button
													type="button"
													onClick={() => navigate(`/mon/${item.itemId}`)}
													className="min-h-11 text-left text-[15px] font-bold text-ink break-words underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
													data-testid="favourite-open"
													lang={lang}
												>
													{name}
												</button>
											)}
											{item.shown ? null : (
												<span
													className="text-[13px] text-ink-muted"
													data-testid="favourite-hidden"
												>
													{t("favourites.hidden")}
												</span>
											)}
											{lowest === null ? null : (
												<PriceText amount={lowest} size="note" />
											)}
										</div>
										<StarToggle
											name={name}
											on={starred.has(item.itemId)}
											onToggle={() => toggle(item.itemId)}
										/>
									</div>
								</Panel>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}
