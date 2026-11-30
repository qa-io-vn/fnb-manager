import { useI18n } from "@fnb/zalo-mini/i18n";
import { PriceText } from "@fnb/zalo-mini/ui-kit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { RpcError } from "../lib/rpc";
import { isManager, useMember, useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { clockOf } from "../lib/time";
import { useBoard } from "../orders/board-context";
import { SearchIcon } from "../ui/icons";
import { button, card, field, Loading, PageTitle, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import {
	brandToImport,
	byCategory,
	type CounterMenuItem,
	counterMenu,
	matches,
	type SoldOutState,
	setPause,
	setSoldOut,
	soldOutState,
} from "./menu-api";
import {
	EmptyMenu,
	ImportDialog,
	ImportResult,
	useMenuImport,
} from "./menu-import";

const PAUSES = [15, 30, 60] as const;

function PausePanel() {
	const { t } = useI18n();
	const { client } = useSession();
	const { store } = useStore();
	const { member } = useMember();
	const { state, refresh } = useBoard();
	const { show } = useToast();
	const [reason, setReason] = useState("");
	const pausedUntil = state.ordering?.paused_until ?? null;
	const paused = state.ordering?.reason === "paused" && pausedUntil !== null;
	const run = async (minutes: number) => {
		try {
			await setPause(
				client,
				store.id,
				minutes,
				minutes === 0 || reason.trim() === "" ? null : reason.trim(),
			);
			show(minutes === 0 ? t("pause.resumed") : t("pause.paused", { minutes }));
			await refresh();
		} catch (error) {
			show(
				t(
					error instanceof RpcError && error.forbidden
						? "pause.tooLong"
						: "common.failed",
				),
			);
		}
	};
	return (
		<section
			className={`${card} flex flex-col gap-3 p-5`}
			data-testid="pause-panel"
		>
			<h2 className="text-lg font-extrabold">{t("pause.title")}</h2>
			{paused ? (
				<>
					<PlainNote tone="warning" testId="paused-note">
						{t("pause.until", { time: clockOf(pausedUntil) })}
					</PlainNote>
					<button
						type="button"
						className={button.primary}
						onClick={() => void run(0)}
						data-testid="resume"
					>
						{t("pause.resume")}
					</button>
				</>
			) : (
				<>
					<p className="text-sm text-ink-muted">{t("pause.lead")}</p>
					<input
						className={field}
						maxLength={80}
						placeholder={t("pause.reason")}
						aria-label={t("pause.reason")}
						value={reason}
						onChange={(event) => setReason(event.target.value)}
					/>
					<div className="flex flex-wrap gap-2">
						{(isManager(member) ? [...PAUSES, 120] : PAUSES).map((minutes) => (
							<button
								key={minutes}
								type="button"
								className={button.secondary}
								onClick={() => void run(minutes)}
								data-testid={`pause-${minutes}`}
							>
								{t("pause.minutes", { minutes })}
							</button>
						))}
					</div>
				</>
			)}
		</section>
	);
}

// a mark that cannot be in a translation: the hint is cut where the button's word goes, which is drawn bold
const ACTION_AT = "\uE000";

/** "Bấm Hết hôm nay: ứng dụng ẩn món trong vài giây, sáng mai tự bán lại.", with the button's word in bold. */
function SoldOutHint() {
	const { t } = useI18n();
	const [before = "", after = ""] = t("soldOut.hint", {
		action: ACTION_AT,
	}).split(ACTION_AT);
	return (
		<p
			className="rounded-card-xl bg-surface-sunken px-4 py-3 text-sm text-ink"
			data-testid="sold-out-hint"
		>
			{before}
			<span className="font-bold">{t("soldOut.offToday")}</span>
			{after}
		</p>
	);
}

/** The line under an item's name: its price on sale, else why and until when it is not. */
function SoldOutLine({
	item,
	state,
	price,
}: {
	readonly item: CounterMenuItem;
	readonly state: SoldOutState;
	readonly price: number;
}) {
	const { t } = useI18n();
	if (state === "available")
		return (
			<p className="text-sm text-ink-muted">
				<PriceText amount={price} tone="muted" />
			</p>
		);
	if (state === "today")
		return (
			<p className="text-sm font-bold text-ink" data-testid="sold-out-today">
				{t("soldOut.today")}
			</p>
		);
	return (
		<p className="text-sm text-ink-muted">
			{state === "not_offered" || item.sold_out_until === null
				? t("soldOut.notOffered")
				: t("soldOut.until", { time: clockOf(item.sold_out_until) })}
		</p>
	);
}

/**
 * Món: "Hết hôm nay" takes an item off sale until the business day ends (S05), so the customer app hides it within
 * seconds and it is on sale again the next day; "Bán lại" puts it back now. New app orders can be paused. An empty
 * menu says so: the owner brings it in from the POS catalogue once (ADR-060), anyone else is told who can.
 */
export function SoldOutPage() {
	const { t } = useI18n();
	const { client } = useSession();
	const { member } = useMember();
	const { store } = useStore();
	const { show } = useToast();
	const queries = useQueryClient();
	const [search, setSearch] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const menu = useQuery({
		queryKey: ["counter-menu", store.id],
		queryFn: () => counterMenu(client, store.id),
		refetchInterval: 30_000,
	});
	const toggle = async (item: string, soldOut: boolean, name: string) => {
		setBusy(item);
		try {
			await setSoldOut(client, store.id, item, soldOut);
			show(soldOut ? t("soldOut.off", { name }) : t("soldOut.on", { name }));
			await queries.invalidateQueries({ queryKey: ["counter-menu", store.id] });
		} catch (error) {
			show(
				t(
					error instanceof RpcError && error.network
						? "common.network"
						: "common.failed",
				),
			);
		} finally {
			setBusy(null);
		}
	};
	const items = (menu.data?.items ?? []).filter((item) =>
		matches(item, search),
	);
	const dayEndsAt = menu.data?.day_ends_at ?? "";
	const menuEmpty = menu.data !== undefined && menu.data.items.length === 0;
	const brandId = menu.data === undefined ? null : brandToImport(menu.data);
	const importing = useMenuImport(brandId);
	return (
		<div className="flex flex-col gap-4">
			<PageTitle>{t("soldOut.title")}</PageTitle>
			<div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
				<section className="flex flex-col gap-4">
					{importing.done === null ? null : (
						<ImportResult counts={importing.done} />
					)}
					{menuEmpty ? null : (
						<label className="relative">
							<span className="sr-only">{t("soldOut.search")}</span>
							<span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted">
								<SearchIcon />
							</span>
							<input
								className={`${field} pl-11`}
								placeholder={t("soldOut.search")}
								value={search}
								onChange={(event) => setSearch(event.target.value)}
								data-testid="menu-search"
							/>
						</label>
					)}
					{menuEmpty || items.length === 0 ? null : <SoldOutHint />}
					{menu.data === undefined ? (
						<Loading label={t("app.loading")} />
					) : menuEmpty && importing.done === null ? (
						<EmptyMenu
							owner={member.role === "owner"}
							brandId={brandId}
							flow={importing}
						/>
					) : items.length === 0 ? (
						<PlainNote>{t("soldOut.none")}</PlainNote>
					) : (
						byCategory(items).map(([category, list]) => (
							<section key={category} className={`${card} p-4`}>
								<h2 className="pb-2 text-lg font-extrabold">{category}</h2>
								<ul className="divide-y divide-line">
									{list.map((item) => {
										const price =
											item.sizes.find((size) => size.is_default)?.price ??
											item.sizes[0]?.price ??
											0;
										const state = soldOutState(item, dayEndsAt);
										const onSale = state === "available";
										return (
											<li
												key={item.id}
												className="flex min-h-16 items-center gap-3 py-2"
												data-testid="menu-row"
												data-item={item.name}
												data-state={state}
											>
												<div className="min-w-0 flex-1">
													<p
														className={`font-bold ${onSale ? "" : "text-ink-muted line-through"}`}
													>
														{item.name}
													</p>
													<SoldOutLine
														item={item}
														state={state}
														price={price}
													/>
												</div>
												{state === "not_offered" ? null : (
													<button
														type="button"
														className={`${button.secondary} min-h-12 shrink-0 px-4`}
														disabled={busy === item.id}
														aria-label={t(
															onSale
																? "soldOut.offTodayFor"
																: "soldOut.backOnFor",
															{ name: item.name },
														)}
														onClick={() =>
															void toggle(item.id, onSale, item.name)
														}
														data-testid="sold-out-action"
														data-action={onSale ? "off" : "on"}
													>
														{t(onSale ? "soldOut.offToday" : "soldOut.backOn")}
													</button>
												)}
											</li>
										);
									})}
								</ul>
							</section>
						))
					)}
				</section>
				<PausePanel />
			</div>
			{importing.open ? <ImportDialog flow={importing} /> : null}
		</div>
	);
}
