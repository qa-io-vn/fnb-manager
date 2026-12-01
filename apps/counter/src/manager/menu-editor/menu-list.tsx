import { useI18n } from "@fnb/zalo-mini/i18n";
import { StatusPill, Toggle } from "@fnb/zalo-mini/ui-kit";
import { useState } from "react";
import { Link } from "react-router-dom";
import { dayAndClock } from "../../lib/time";
import type {
	EditorGroup,
	EditorItem,
	ManagerMenu,
} from "../../menu/menu-editor-api";
import { EyeOffIcon, NoteIcon } from "../../ui/icons";
import { button, card } from "../../ui/kit";
import { MarkBadges } from "./marks";
import {
	itemPath,
	itemsOf,
	newItemPath,
	orderedGroups,
	thousands,
} from "./model";
import { GripHandle, liftedRow, StepBar, useReorder } from "./reorder";

/**
 * "Món" of Thực đơn và giá (screen 16; the left side of screen 17 on a tablet): the groups in the order customers see
 * them, each with its items, their marks, their prices per size in thousands and the "Đang bán" switch. The handles
 * reorder groups and the items of a group (drag, keys or a tap with Lên / Xuống); a tap on an item opens its editor.
 */

export interface MenuListProps {
	readonly menu: ManagerMenu;
	readonly canEdit: boolean;
	/** the item open in the editor beside the list (a tablet) */
	readonly selected: string | null;
	/** the items with an edit not saved yet */
	readonly unsaved: ReadonlySet<string>;
	readonly onEditGroup: (group: EditorGroup) => void;
	readonly onSale: (item: EditorItem, next: boolean) => Promise<void>;
	readonly reorder: (
		kind: "groups" | "items",
		parent: string | null,
		order: readonly string[],
		seen: readonly string[],
	) => Promise<void>;
	readonly say: (text: string) => void;
}

function Prices({ item }: { readonly item: EditorItem }) {
	const { t } = useI18n();
	const sizes = item.sizes.filter((size) => size.active);
	return (
		<span className="text-sm text-ink-muted tabular-nums">
			{sizes.map((size, index) => (
				<span key={size.id}>
					{index === 0 ? null : <span aria-hidden="true"> · </span>}
					<span className="whitespace-nowrap">
						{size.label === null ? null : (
							<span className="font-bold text-ink">{size.label} </span>
						)}
						{thousands(size.price)}
					</span>
				</span>
			))}
			<span className="sr-only"> {t("menuEdit.list.thousands")}</span>
		</span>
	);
}

function ItemRow({
	item,
	canEdit,
	selected,
	unsaved,
	reorder,
	onSale,
}: {
	readonly item: EditorItem;
	readonly canEdit: boolean;
	readonly selected: boolean;
	readonly unsaved: boolean;
	readonly reorder: ReturnType<typeof useReorder>;
	readonly onSale: (item: EditorItem, next: boolean) => Promise<void>;
}) {
	const { t } = useI18n();
	const [busy, setBusy] = useState(false);
	const lifted = reorder.lifted === item.id;
	const off = !item.visible;
	return (
		<li
			ref={reorder.row(item.id)}
			className={`flex flex-col ${selected && !lifted ? "-mx-2 rounded-card-xl bg-surface-sunken px-2" : ""} ${liftedRow(lifted)}`}
			data-testid="menu-item-row"
			data-item={item.name}
		>
			<div className="flex min-h-16 items-center gap-1 py-1.5">
				{canEdit ? (
					<GripHandle
						reorder={reorder}
						id={item.id}
						label={item.name}
						testId="menu-item-handle"
					/>
				) : (
					<span className="w-2 shrink-0" />
				)}
				<Link
					to={itemPath(item.id)}
					aria-current={selected ? "page" : undefined}
					className="flex min-h-12 min-w-0 flex-1 flex-col justify-center rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
					data-testid="menu-item-open"
				>
					<span
						className={`font-bold leading-snug ${off ? "text-ink-muted" : ""}`}
					>
						{item.name}
						<MarkBadges labels={item.labels} />
					</span>
					<Prices item={item} />
					{unsaved || !item.in_app ? (
						<span className="flex flex-wrap gap-1 pt-1">
							{unsaved ? (
								<StatusPill tone="warning" testId="menu-item-unsaved">
									{t("menuEdit.list.unsaved")}
								</StatusPill>
							) : null}
							{item.in_app ? null : (
								<StatusPill tone="neutral">
									<span className="inline-flex items-center gap-1">
										<EyeOffIcon size={14} />
										{t("menuEdit.list.notInApp")}
									</span>
								</StatusPill>
							)}
						</span>
					) : null}
				</Link>
				{item.restricted ? (
					<StatusPill tone="neutral">
						{t("menuEdit.list.restricted")}
					</StatusPill>
				) : (
					<Toggle
						label={t("menuEdit.list.onSaleOf", { name: item.name })}
						checked={item.visible}
						stateLabel={
							item.visible ? t("menuEdit.onSale") : t("menuEdit.list.offSale")
						}
						disabled={!canEdit}
						busy={busy}
						onChange={(next) => {
							setBusy(true);
							void onSale(item, next).finally(() => setBusy(false));
						}}
						testId="menu-item-on-sale"
					/>
				)}
			</div>
			<StepBar reorder={reorder} id={item.id} />
		</li>
	);
}

function GroupCard({
	group,
	items,
	props,
	groups,
}: {
	readonly group: EditorGroup;
	readonly items: readonly EditorItem[];
	readonly props: MenuListProps;
	readonly groups: ReturnType<typeof useReorder>;
}) {
	const { t } = useI18n();
	const { canEdit, selected, unsaved, onEditGroup, onSale, reorder, say } =
		props;
	const byId = new Map(items.map((item) => [item.id, item]));
	const itemOrder = useReorder({
		ids: items.map((item) => item.id),
		nameOf: (id) => byId.get(id)?.name ?? "",
		commit: (order, seen) => reorder("items", group.id, order, seen),
		disabled: !canEdit,
		say,
	});
	const lifted = groups.lifted === group.id;
	const headingId = `menu-group-${group.id}`;
	const sub = [group.subtitle_vi, group.subtitle_en]
		.filter((text) => text !== null && text !== "")
		.join(" · ");
	return (
		<section
			ref={groups.row(group.id)}
			className={`${card} p-4 ${lifted ? "relative z-10 shadow-[0_10px_24px_-6px_rgb(0_0_0/0.28)]" : ""}`}
			aria-labelledby={headingId}
			data-testid="menu-group"
			data-group={group.name}
		>
			<div className="flex items-center gap-1 border-b border-line pb-2">
				{canEdit ? (
					<GripHandle
						reorder={groups}
						id={group.id}
						label={t("menuEdit.list.groupNamed", { name: group.name })}
						testId="menu-group-handle"
					/>
				) : null}
				<div className="min-w-0 flex-1">
					<h2
						id={headingId}
						className="flex flex-wrap items-center gap-x-2 gap-y-1 text-lg font-extrabold"
					>
						{group.name}
						<span className="text-sm font-bold text-ink-muted">
							· {t("menuEdit.list.count", { count: items.length })}
						</span>
						{group.in_app ? null : (
							<StatusPill tone="neutral">
								<span className="inline-flex items-center gap-1">
									<EyeOffIcon size={14} />
									{t("menuEdit.list.hidden")}
								</span>
							</StatusPill>
						)}
					</h2>
					{sub === "" ? null : <p className="kicker text-ink-muted">{sub}</p>}
				</div>
				{canEdit ? (
					<button
						type="button"
						className={button.quiet}
						aria-label={t("menuEdit.group.editNamed", { name: group.name })}
						onClick={() => onEditGroup(group)}
						data-testid="menu-group-edit"
					>
						<NoteIcon size={20} />
						<span className="pl-1">{t("menuEdit.group.edit")}</span>
					</button>
				) : null}
			</div>
			<StepBar reorder={groups} id={group.id} />
			{items.length === 0 ? (
				<p className="flex flex-wrap items-center gap-2 py-3 text-body text-ink-muted">
					{t("menuEdit.list.emptyGroup")}
					{canEdit ? (
						<Link to={newItemPath(group.id)} className={button.quiet}>
							{t("menuEdit.addItem")}
						</Link>
					) : null}
				</p>
			) : (
				<ul className="divide-y divide-line">
					{itemOrder.order.map((id) => {
						const item = byId.get(id);
						return item === undefined ? null : (
							<ItemRow
								key={id}
								item={item}
								canEdit={canEdit}
								selected={selected === id}
								unsaved={unsaved.has(id)}
								reorder={itemOrder}
								onSale={onSale}
							/>
						);
					})}
				</ul>
			)}
		</section>
	);
}

export function MenuList(props: MenuListProps) {
	const { t } = useI18n();
	const { menu, canEdit, reorder, say } = props;
	const list = orderedGroups(menu);
	const byId = new Map(list.map((group) => [group.id, group]));
	const groups = useReorder({
		ids: list.map((group) => group.id),
		nameOf: (id) => byId.get(id)?.name ?? "",
		commit: (order, seen) => reorder("groups", null, order, seen),
		disabled: !canEdit,
		say,
	});
	return (
		<div className="flex min-w-0 flex-col gap-4" data-testid="menu-list">
			{list.length === 0 ? (
				<p className="text-body text-ink-muted">{t("menuEdit.list.empty")}</p>
			) : null}
			{groups.order.map((id) => {
				const group = byId.get(id);
				return group === undefined ? null : (
					<GroupCard
						key={id}
						group={group}
						items={itemsOf(menu, id)}
						props={props}
						groups={groups}
					/>
				);
			})}
			{menu.archived_items.length === 0 ? null : (
				<details className={`${card} p-4`} data-testid="menu-archived">
					<summary className="flex min-h-11 cursor-pointer items-center font-bold">
						{t("menuEdit.list.archived", {
							count: menu.archived_items.length,
						})}
					</summary>
					<ul className="divide-y divide-line">
						{menu.archived_items.map((item) => (
							<li key={item.id} className="flex flex-col py-2">
								<span className="font-bold text-ink-muted">{item.name}</span>
								<span className="text-sm text-ink-muted">
									{t("menuEdit.list.archivedAt", {
										time: dayAndClock(item.archived_at),
										name: item.archived_by_name ?? t("menuEdit.someone"),
									})}
								</span>
							</li>
						))}
					</ul>
					<p className="pt-2 text-sm text-ink-muted">
						{t("menuEdit.list.archivedLead")}
					</p>
				</details>
			)}
		</div>
	);
}
