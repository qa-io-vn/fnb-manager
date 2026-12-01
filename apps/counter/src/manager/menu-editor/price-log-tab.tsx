import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { kitButton } from "@fnb/zalo-mini/ui-kit";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useMember, useSession } from "../../lib/session";
import { useStore } from "../../lib/store";
import { dayAndClock } from "../../lib/time";
import { menuPriceLog, type PriceChange } from "../../menu/menu-editor-api";
import { SearchIcon } from "../../ui/icons";
import { card, field, Loading, PlainNote } from "../../ui/kit";
import { failureWords, type Translate } from "./words";

/**
 * "Nhật ký giá" (screen 23): every price the menu was given, newest first, item and size, old → new (or a new item, a
 * new size, a new topping), who and when; a search by name over what is loaded, and the older ones a page at a time.
 */

export const PRICE_LOG_KEY = "menu-price-log";
const PAGE = 50;

/** A name without its marks and case, so "tra sua" finds "Trà sữa". */
export function searchable(text: string): string {
	return text
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/đ/g, "d")
		.replace(/Đ/g, "D")
		.toLowerCase();
}

function whatWords(change: PriceChange, t: Translate): string {
	const amount = formatVnd(Math.round(change.new_price));
	if (change.kind === "new_item") return t("menuEdit.log.newItem", { amount });
	if (change.kind === "new_size") return t("menuEdit.log.newSize", { amount });
	if (change.kind === "new_option")
		return t("menuEdit.log.newOption", { amount });
	return change.old_price === null
		? amount
		: `${formatVnd(Math.round(change.old_price))} → ${amount}`;
}

export function PriceLogTab() {
	const { t } = useI18n();
	const { client } = useSession();
	const { member, userId } = useMember();
	const { store } = useStore();
	const [search, setSearch] = useState("");
	const log = useInfiniteQuery({
		queryKey: [PRICE_LOG_KEY, store.id],
		queryFn: ({ pageParam }) => menuPriceLog(client, store.id, pageParam, PAGE),
		initialPageParam: null as number | null,
		getNextPageParam: (last) => last.next_before ?? undefined,
	});
	const entries = log.data?.pages.flatMap((page) => page.entries) ?? [];
	const wanted = searchable(search.trim());
	const shown =
		wanted === ""
			? entries
			: entries.filter((change) =>
					searchable(`${change.name} ${change.size_label ?? ""}`).includes(
						wanted,
					),
				);
	const who = (change: PriceChange) =>
		change.changed_by === null
			? t("menuEdit.log.system")
			: change.changed_by === userId
				? member.display_name
				: (change.changed_by_name ?? t("menuEdit.someone"));
	return (
		<div className="flex flex-col gap-3" data-testid="price-log">
			<label className="relative">
				<span className="sr-only">{t("menuEdit.log.searchLabel")}</span>
				<span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted">
					<SearchIcon />
				</span>
				<input
					type="search"
					className={`${field} pl-11`}
					placeholder={t("menuEdit.log.search")}
					value={search}
					onChange={(event) => setSearch(event.target.value)}
					data-testid="price-log-search"
				/>
			</label>
			{log.data === undefined ? (
				log.isError ? (
					<PlainNote tone="negative">{failureWords(log.error, t)}</PlainNote>
				) : (
					<Loading label={t("app.loading")} />
				)
			) : shown.length === 0 ? (
				<PlainNote testId="price-log-empty">
					{entries.length === 0
						? t("menuEdit.noChanges")
						: t("menuEdit.log.noMatch")}
				</PlainNote>
			) : (
				<section className={`${card} p-4`} aria-label={t("menuEdit.log")}>
					<ul className="divide-y divide-line">
						{shown.map((change) => (
							<li
								key={change.id}
								className="flex flex-col gap-0.5 py-3"
								data-testid="price-log-line"
							>
								<p className="flex flex-wrap items-baseline gap-x-2">
									<span className="font-bold">{change.name}</span>
									{change.size_label === null ? null : (
										<span className="text-sm font-bold text-ink-muted">
											{change.size_label}
										</span>
									)}
									<span className="ml-auto text-sm text-ink-muted tabular-nums">
										{dayAndClock(change.changed_at)}
									</span>
								</p>
								<p className="flex flex-wrap items-baseline gap-x-2">
									<span className="tabular-nums">{whatWords(change, t)}</span>
									<span className="text-sm text-ink-muted">
										· {who(change)}
									</span>
								</p>
							</li>
						))}
					</ul>
				</section>
			)}
			{log.hasNextPage ? (
				<button
					type="button"
					className={`${kitButton.secondary} self-center`}
					disabled={log.isFetchingNextPage}
					onClick={() => void log.fetchNextPage()}
					data-testid="price-log-more"
				>
					{log.isFetchingNextPage ? t("app.loading") : t("menuEdit.log.more")}
				</button>
			) : null}
		</div>
	);
}
