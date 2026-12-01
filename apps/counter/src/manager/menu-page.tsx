import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { parseAmount } from "../lib/cash";
import { RpcError } from "../lib/rpc";
import { useMember, useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { dayAndClock } from "../lib/time";
import {
	type EditorItem,
	type EditorSize,
	itemRequest,
	managerMenu,
	menuPriceLog,
	newGroupRequest,
	newItemRequest,
	saveMenuGroup,
	saveMenuItem,
} from "../menu/menu-editor-api";
import { rosterNames } from "../orders/api";
import { PlusIcon, ScooterIcon } from "../ui/icons";
import { button, card, field, Loading, PageTitle, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import { DELIVERY_SETTINGS_PATH } from "./delivery-path";
import { TakeawaySettingsCard } from "./takeaway-settings-card";

/**
 * The editor's read (manager_menu) and the price log (manager_menu_price_log); null for a store of no brand. Since
 * ADR-080 the menu is written only through the editor functions, one call per save with the version read.
 */
async function loadMenu(client: SupabaseClient, storeId: string) {
	const [menu, log, names] = await Promise.all([
		managerMenu(client, storeId),
		menuPriceLog(client, storeId, null, 30),
		rosterNames(client),
	]);
	if (menu.brand_id === null) return null;
	return {
		brandId: menu.brand_id,
		canEdit: menu.can_edit,
		groups: menu.groups,
		items: menu.items.filter((item) => !item.restricted),
		changes: log.entries,
		names,
	};
}

/** A refusal in words: the brand rule (42501), a value the server does not take (22023), else a failure. */
function writeError(error: unknown, t: (key: string) => string): string {
	if (error instanceof RpcError && error.code === "42501")
		return t("menuEdit.scope");
	if (error instanceof RpcError && error.code === "22023")
		return t("menuEdit.invalid");
	return t("common.failed");
}

function PriceField({
	size,
	onSave,
}: {
	readonly size: EditorSize;
	readonly onSave: (size: EditorSize, price: number) => Promise<void>;
}) {
	const { t } = useI18n();
	const [text, setText] = useState(String(Math.round(Number(size.price))));
	const price = parseAmount(text);
	const changed = price !== null && price !== Math.round(Number(size.price));
	return (
		<span className="flex items-center gap-2">
			<span className="min-w-12 text-sm text-ink-muted">
				{size.label ?? t("menuEdit.oneSize")}
			</span>
			<input
				className={`${field} w-32`}
				inputMode="numeric"
				aria-label={t("menuEdit.priceOf", {
					size: size.label ?? t("menuEdit.oneSize"),
				})}
				value={text}
				onChange={(event) => setText(event.target.value)}
				data-testid="price-input"
			/>
			<button
				type="button"
				className={button.quiet}
				disabled={!changed || price === null || price < 1}
				onClick={() => price !== null && void onSave(size, price)}
				data-testid="price-save"
			>
				{t("menuEdit.save")}
			</button>
		</span>
	);
}

/**
 * Quản lý → Thực đơn và giá: groups, items, sizes and prices, each save one call of the editor functions (ADR-080);
 * every price change is in the log; beside them the store's takeaway booking settings (C17). The editor of Design 2
 * (screens 16 to 26) replaces this page on the same functions.
 */
export function MenuEditorPage() {
	const { t } = useI18n();
	const { client } = useSession();
	const { member, userId } = useMember();
	const { store } = useStore();
	const { show } = useToast();
	const [newItem, setNewItem] = useState({ name: "", category: "", price: "" });
	const [newCategory, setNewCategory] = useState("");
	const [message, setMessage] = useState<string | null>(null);
	const menu = useQuery({
		queryKey: ["menu-editor", store.id],
		queryFn: () => loadMenu(client, store.id),
	});
	const run = async (
		work: () => Promise<{
			readonly state: string;
			readonly refusal: string | null;
		}>,
		done: string,
		after?: () => void,
	) => {
		setMessage(null);
		try {
			const answer = await work();
			if (answer.state === "conflict") setMessage(t("menuEdit.conflict"));
			else if (answer.state === "refused") setMessage(t("menuEdit.refused"));
			else {
				after?.();
				show(done);
			}
			await menu.refetch();
		} catch (error) {
			setMessage(writeError(error, t));
		}
	};
	if (menu.data === undefined) return <Loading label={t("app.loading")} />;
	if (menu.data === null) return <PlainNote>{t("menuEdit.noBrand")}</PlainNote>;
	const data = menu.data;
	const price = parseAmount(newItem.price);
	const saveItem = (item: EditorItem, change: Partial<EditorItem>) =>
		saveMenuItem(client, itemRequest({ ...item, ...change }), item.version);
	return (
		<div className="mx-auto flex max-w-5xl flex-col gap-4">
			<PageTitle>{t("menuEdit.title")}</PageTitle>
			{message === null ? null : (
				<PlainNote tone="negative" testId="menu-edit-message">
					{message}
				</PlainNote>
			)}
			<div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
				<section className="flex flex-col gap-4">
					{data.groups.map((category) => (
						<section key={category.id} className={`${card} p-4`}>
							<h2 className="pb-2 text-lg font-extrabold">{category.name}</h2>
							<ul className="divide-y divide-line">
								{data.items
									.filter((item) => item.category_id === category.id)
									.map((item) => (
										<li
											key={item.id}
											className="flex flex-col gap-2 py-3"
											data-testid="edit-item"
											data-item={item.name}
										>
											<div className="flex flex-wrap items-center gap-2">
												<span className="flex-1 font-extrabold">
													{item.name}
												</span>
												<label className="flex min-h-11 items-center gap-2 text-sm font-bold">
													<input
														type="checkbox"
														className="size-6"
														checked={item.visible}
														onChange={(event) =>
															void run(
																() =>
																	saveItem(item, {
																		visible: event.target.checked,
																	}),
																t("menuEdit.saved"),
															)
														}
														data-testid="item-visible"
													/>
													{t("menuEdit.onSale")}
												</label>
											</div>
											<div className="flex flex-wrap gap-3">
												{item.sizes
													.filter((size) => size.active)
													.map((size) => (
														<PriceField
															key={`${size.id}-${size.price}`}
															size={size}
															onSave={(target, value) =>
																run(
																	() =>
																		saveItem(item, {
																			sizes: item.sizes.map((entry) =>
																				entry.id === target.id
																					? { ...entry, price: value }
																					: entry,
																			),
																		}),
																	t("menuEdit.priceSaved", {
																		amount: formatVnd(value),
																	}),
																)
															}
														/>
													))}
											</div>
										</li>
									))}
							</ul>
						</section>
					))}
				</section>
				<aside className="flex flex-col gap-4">
					<section
						className={`${card} flex flex-col gap-2 p-4`}
						data-testid="delivery-settings-entry"
					>
						<h2 className="flex items-center gap-2 font-extrabold">
							<ScooterIcon />
							{t("deliverySettings.title")}
						</h2>
						<p className="text-sm text-ink-muted">
							{t("deliverySettings.entryLead")}
						</p>
						<Link
							to={DELIVERY_SETTINGS_PATH}
							className={button.secondary}
							data-testid="delivery-settings-open"
						>
							{t("deliverySettings.open")}
						</Link>
					</section>
					<TakeawaySettingsCard />
					<section className={`${card} flex flex-col gap-2 p-4`}>
						<h2 className="font-extrabold">{t("menuEdit.addItem")}</h2>
						<input
							className={field}
							placeholder={t("menuEdit.itemName")}
							aria-label={t("menuEdit.itemName")}
							maxLength={60}
							value={newItem.name}
							onChange={(event) =>
								setNewItem({ ...newItem, name: event.target.value })
							}
							data-testid="new-item-name"
						/>
						<select
							className={field}
							aria-label={t("menuEdit.category")}
							value={newItem.category}
							onChange={(event) =>
								setNewItem({ ...newItem, category: event.target.value })
							}
							data-testid="new-item-category"
						>
							<option value="">{t("menuEdit.category")}</option>
							{data.groups.map((category) => (
								<option key={category.id} value={category.id}>
									{category.name}
								</option>
							))}
						</select>
						<input
							className={field}
							inputMode="numeric"
							placeholder={t("menuEdit.price")}
							aria-label={t("menuEdit.price")}
							value={newItem.price}
							onChange={(event) =>
								setNewItem({ ...newItem, price: event.target.value })
							}
							data-testid="new-item-price"
						/>
						<button
							type="button"
							className={button.primary}
							disabled={
								newItem.name.trim() === "" ||
								newItem.category === "" ||
								price === null ||
								price < 1
							}
							data-testid="new-item-save"
							onClick={() =>
								price !== null &&
								void run(
									() =>
										saveMenuItem(
											client,
											newItemRequest(
												data.brandId,
												newItem.category,
												newItem.name,
												price,
											),
											0,
										),
									t("menuEdit.added"),
									() =>
										setNewItem({
											name: "",
											category: newItem.category,
											price: "",
										}),
								)
							}
						>
							<PlusIcon />
							{t("menuEdit.addItem")}
						</button>
					</section>
					<section className={`${card} flex flex-col gap-2 p-4`}>
						<h2 className="font-extrabold">{t("menuEdit.addCategory")}</h2>
						<input
							className={field}
							maxLength={40}
							placeholder={t("menuEdit.categoryName")}
							aria-label={t("menuEdit.categoryName")}
							value={newCategory}
							onChange={(event) => setNewCategory(event.target.value)}
						/>
						<button
							type="button"
							className={button.secondary}
							disabled={newCategory.trim() === ""}
							onClick={() =>
								void run(
									() =>
										saveMenuGroup(
											client,
											newGroupRequest(data.brandId, newCategory),
											0,
										),
									t("menuEdit.added"),
									() => setNewCategory(""),
								)
							}
						>
							{t("menuEdit.addCategory")}
						</button>
					</section>
					<section
						className={`${card} flex flex-col gap-2 p-4`}
						data-testid="price-log"
					>
						<h2 className="font-extrabold">{t("menuEdit.log")}</h2>
						{data.changes.length === 0 ? (
							<PlainNote>{t("menuEdit.noChanges")}</PlainNote>
						) : (
							<ul className="flex flex-col gap-1 text-sm">
								{data.changes.map((change) => (
									<li key={change.id} data-testid="price-log-line">
										{dayAndClock(change.changed_at)} · {change.subject_name} ·{" "}
										{change.old_price === null
											? ""
											: `${formatVnd(change.old_price)} → `}
										{formatVnd(change.new_price)} ·{" "}
										{change.changed_by === null
											? t("audit.staff")
											: change.changed_by === userId
												? member.display_name
												: (data.names.get(change.changed_by) ??
													change.changed_by_name ??
													t("menuEdit.someone"))}
									</li>
								))}
							</ul>
						)}
					</section>
				</aside>
			</div>
		</div>
	);
}
