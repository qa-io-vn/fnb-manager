import { useI18n } from "@fnb/zalo-mini/i18n";
import { ChipGroup, kitButton } from "@fnb/zalo-mini/ui-kit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	Link,
	useNavigate,
	useParams,
	useSearchParams,
} from "react-router-dom";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import {
	type EditorGroup,
	type EditorItem,
	type EditorToppingGroup,
	itemRequest,
	type ManagerMenu,
	managerMenu,
	reorderMenu,
	saveMenuItem,
} from "../menu/menu-editor-api";
import { BackIcon, PlusIcon, ScooterIcon } from "../ui/icons";
import { button, card, Loading, PageTitle, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import { DELIVERY_SETTINGS_PATH } from "./delivery-path";
import { GroupSheet } from "./menu-editor/group-sheet";
import { ItemEditor } from "./menu-editor/item-editor";
import { MenuList } from "./menu-editor/menu-list";
import {
	blankItemDraft,
	type ItemDraft,
	type ItemEdit,
	itemChanged,
	itemDraft,
	itemPath,
	MENU_TABS,
	type MenuTab,
	newItemPath,
	orderedGroups,
	placeOf,
	type ToppingsEdit,
	tabPath,
	toppingsChanged,
} from "./menu-editor/model";
import { PRICE_LOG_KEY, PriceLogTab } from "./menu-editor/price-log-tab";
import { HandleText, ReorderVoice, useVoice } from "./menu-editor/reorder";
import { ToppingsTab } from "./menu-editor/toppings-tab";
import { failureWords, refusalWords } from "./menu-editor/words";
import { TakeawaySettingsCard } from "./takeaway-settings-card";

/**
 * Quản lý → "Thực đơn và giá" (ADR-080, the owner's Design 2, screens 16 to 26): the tabs Món (the list, and the item
 * editor as a page on a phone or beside the list on a tablet), Topping, Nhật ký giá and "Giao hàng, mang đi" (the
 * delivery settings' entry and takeaway booking, C17). The menu lives in the app: every write is one call of the editor
 * functions with the version read; the server decides who may (an owner or a manager of every store of the brand:
 * `can_edit`, others read it), writes the price log and answers a stale version as a conflict. The forms not saved yet
 * are kept here, so switching items or tabs, a failed save or a conflict loses nothing typed.
 */

export const MENU_EDITOR_KEY = "menu-editor";
const WIDE = "(min-width: 1024px)";

/** Whether the screen is a tablet's (the list and the editor side by side). */
function useWide(): boolean {
	const [wide, setWide] = useState(
		() =>
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia(WIDE).matches,
	);
	useEffect(() => {
		if (typeof window.matchMedia !== "function") return;
		const list = window.matchMedia(WIDE);
		const follow = () => setWide(list.matches);
		follow();
		list.addEventListener("change", follow);
		return () => list.removeEventListener("change", follow);
	}, []);
	return wide;
}

const NEW = "new";

export function MenuEditorPage() {
	const { t } = useI18n();
	const { client } = useSession();
	const { store } = useStore();
	const { show } = useToast();
	const queries = useQueryClient();
	const navigate = useNavigate();
	const place = placeOf(useParams()["*"] ?? "");
	const [search] = useSearchParams();
	const wide = useWide();
	const [voice, say] = useVoice();
	const [notice, setNotice] = useState<string | null>(null);
	const [itemEdits, setItemEdits] = useState<ReadonlyMap<string, ItemEdit>>(
		new Map(),
	);
	const [toppingEdits, setToppingEdits] = useState<
		ReadonlyMap<string, ToppingsEdit>
	>(new Map());
	const [groupSheet, setGroupSheet] = useState<{
		readonly group: EditorGroup | null;
	} | null>(null);
	const key = [MENU_EDITOR_KEY, store.id];
	const menu = useQuery({
		queryKey: key,
		queryFn: () => managerMenu(client, store.id),
	});
	const data = menu.data;
	const brand = data?.brand_id ?? null;
	const askedGroup = search.get("nhom");
	const firstGroup =
		data === undefined ? null : (orderedGroups(data)[0]?.id ?? null);
	const newGroup =
		askedGroup !== null && data?.groups.some((group) => group.id === askedGroup)
			? askedGroup
			: firstGroup;
	// a new item's form, made once per opening (its ids are the save's, so a second tap replays it); a new one after
	// a new item is saved or dropped
	const [blankRound, setBlankRound] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: blankRound asks for a fresh form
	const blank = useMemo(
		() =>
			brand === null || newGroup === null
				? null
				: blankItemDraft(brand, newGroup),
		[brand, newGroup, blankRound],
	);

	// leaving the page's place clears the line about the last write
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the place
	useEffect(() => setNotice(null), [place.tab, place.item]);
	// a new place starts at its top: the page on a phone (the list and an item are pages there), the editor beside the
	// list on a tablet (the list keeps its place)
	const pane = useRef<HTMLElement>(null);
	const pageKey = wide ? place.tab : `${place.tab}/${place.item ?? ""}`;
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the place
	useEffect(() => {
		document.getElementById("main")?.scrollTo({ top: 0 });
	}, [pageKey]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the item
	useEffect(() => {
		pane.current?.scrollTo({ top: 0 });
	}, [place.item]);

	const reload = () => menu.refetch();
	const patchMenu = (change: (menu: ManagerMenu) => ManagerMenu) =>
		queries.setQueryData<ManagerMenu>(key, (old) =>
			old === undefined ? old : change(old),
		);
	const afterWrite = () => {
		void queries.invalidateQueries({ queryKey: [PRICE_LOG_KEY, store.id] });
		return reload();
	};

	const setItemDraft = (
		id: string,
		base: EditorItem | null,
		draft: ItemDraft,
	) =>
		setItemEdits((previous) => {
			const next = new Map(previous);
			if (base !== null && !itemChanged(draft, base)) next.delete(id);
			else next.set(id, { base, draft });
			return next;
		});
	const dropItemEdit = (id: string) =>
		setItemEdits((previous) => {
			const next = new Map(previous);
			next.delete(id);
			return next;
		});
	const setToppingEdit = (id: string, edit: ToppingsEdit | null) =>
		setToppingEdits((previous) => {
			const next = new Map(previous);
			if (
				edit === null ||
				(edit.base !== null && !toppingsChanged(edit.draft, edit.base))
			)
				next.delete(id);
			else next.set(id, edit);
			return next;
		});

	const reorder = async (
		kind: "groups" | "items",
		parent: string | null,
		order: readonly string[],
		seen: readonly string[],
	) => {
		if (brand === null) return;
		setNotice(null);
		try {
			const answer = await reorderMenu(
				client,
				brand,
				kind,
				parent,
				seen,
				order,
			);
			if (answer.state === "reordered") show(t("menuEdit.reorder.saved"));
			else
				setNotice(
					answer.state === "conflict"
						? t("menuEdit.reorder.conflict")
						: refusalWords(answer.refusal, t),
				);
		} catch (error) {
			setNotice(failureWords(error, t));
		}
		await reload();
	};

	const onSale = async (item: EditorItem, next: boolean) => {
		setNotice(null);
		try {
			const answer = await saveMenuItem(
				client,
				{ ...itemRequest(item), visible: next },
				item.version,
			);
			if (answer.state === "saved" && answer.value !== null) {
				const saved = answer.value;
				patchMenu((old) => ({
					...old,
					items: old.items.map((each) => (each.id === saved.id ? saved : each)),
				}));
				show(
					t(next ? "menuEdit.list.nowOnSale" : "menuEdit.list.nowOffSale", {
						name: item.name,
					}),
				);
			} else
				setNotice(
					answer.state === "conflict"
						? t("menuEdit.conflict")
						: refusalWords(answer.refusal, t),
				);
		} catch (error) {
			setNotice(failureWords(error, t));
		}
		await reload();
	};

	if (data === undefined)
		return menu.isError ? (
			<div className="mx-auto flex max-w-5xl flex-col gap-3">
				<PageTitle>{t("menuEdit.title")}</PageTitle>
				<PlainNote tone="negative" testId="menu-edit-failed">
					{failureWords(menu.error, t)}
				</PlainNote>
				<button
					type="button"
					className={`${kitButton.secondary} self-start`}
					onClick={() => void reload()}
				>
					{t("menuEdit.retry")}
				</button>
			</div>
		) : (
			<Loading label={t("app.loading")} />
		);
	if (brand === null) return <PlainNote>{t("menuEdit.noBrand")}</PlainNote>;
	const canEdit = data.can_edit;

	// the item open in the editor: its form not saved yet, else the item as read
	const open = (() => {
		if (place.item === null) return null;
		if (place.item === NEW) {
			const edit =
				itemEdits.get(NEW) ??
				(blank === null ? null : { base: null, draft: blank });
			return edit === null ? { missing: true as const } : { key: NEW, edit };
		}
		const item = data.items.find((each) => each.id === place.item);
		const edit = itemEdits.get(place.item);
		if (edit !== undefined) return { key: place.item, edit };
		if (item === undefined) return { missing: true as const };
		return { key: place.item, edit: { base: item, draft: itemDraft(item) } };
	})();

	const editor =
		open === null ? null : "missing" in open ? (
			<div
				className={`${card} flex flex-col gap-3 p-4`}
				data-testid="menu-item-missing"
			>
				<p className="text-body">
					{place.item === NEW
						? t("menuEdit.item.needGroup")
						: data.archived_items.some((each) => each.id === place.item)
							? t("menuEdit.item.archived")
							: t("menuEdit.item.missing")}
				</p>
				<Link to={tabPath("items")} className={`${button.quiet} self-start`}>
					<BackIcon />
					{t("menuEdit.title")}
				</Link>
			</div>
		) : (
			<ItemEditor
				key={open.key === NEW ? open.edit.draft.id : open.key}
				menu={data}
				edit={open.edit}
				layout={wide ? "pane" : "page"}
				canEdit={canEdit}
				onChange={(draft) => setItemDraft(open.key, open.edit.base, draft)}
				onRebase={(edit) =>
					setItemEdits((previous) => new Map(previous).set(open.key, edit))
				}
				onSaved={(item, wasNew, priceChanged) => {
					dropItemEdit(open.key);
					patchMenu((old) => ({
						...old,
						items: wasNew
							? [...old.items, item]
							: old.items.map((each) => (each.id === item.id ? item : each)),
					}));
					show(
						t(
							priceChanged
								? "menuEdit.item.savedPrices"
								: "menuEdit.item.saved",
							{
								name: item.name,
							},
						),
					);
					void afterWrite();
					if (wasNew) {
						setBlankRound((round) => round + 1);
						navigate(itemPath(item.id), { replace: true });
					}
				}}
				onArchived={(name) => {
					dropItemEdit(open.key);
					show(t("menuEdit.delete.done", { name }));
					void afterWrite();
					navigate(tabPath("items"), { replace: true });
				}}
				onCancel={() => {
					dropItemEdit(open.key);
					if (open.key === NEW) setBlankRound((round) => round + 1);
					if (!wide || open.key === NEW) navigate(tabPath("items"));
				}}
				reload={afterWrite}
			/>
		);

	// a phone: the item editor is a page of its own
	if (place.item !== null && !wide)
		return (
			<div className="relative mx-auto flex max-w-3xl flex-col gap-4">
				{editor}
			</div>
		);

	const addButtons = canEdit ? (
		<>
			<Link
				to={newItemPath(null)}
				className={`${kitButton.primary} min-h-12 ${wide ? "" : "flex-1"} ${firstGroup === null ? "pointer-events-none bg-surface-sunken! text-ink-muted! shadow-none!" : ""}`}
				aria-disabled={firstGroup === null || undefined}
				data-testid="menu-add-item"
			>
				<PlusIcon />
				{t("menuEdit.addItem")}
			</Link>
			<button
				type="button"
				className={`${kitButton.secondary} ${wide ? "" : "flex-1"}`}
				onClick={() => setGroupSheet({ group: null })}
				data-testid="menu-add-group"
			>
				<PlusIcon />
				{t("menuEdit.addGroup")}
			</button>
		</>
	) : null;

	const chips = MENU_TABS.map((tab) => ({
		key: tab,
		label:
			tab === "items"
				? t("menuEdit.tab.items", { count: data.counts.items })
				: tab === "toppings"
					? t("menuEdit.tab.toppings", { count: data.counts.toppings })
					: t(`menuEdit.tab.${tab}`),
	}));
	const unsaved = new Set(itemEdits.keys());

	return (
		<div
			className="relative mx-auto flex max-w-6xl flex-col gap-3"
			data-testid="menu-editor"
		>
			{wide ? null : (
				<Link
					to="/quan-ly"
					className={`${button.quiet} -ml-3 self-start`}
					data-testid="menu-back"
				>
					<BackIcon />
					{t("nav.manager")}
				</Link>
			)}
			<PageTitle aside={wide && place.tab === "items" ? addButtons : undefined}>
				{t("menuEdit.title")}
			</PageTitle>
			<div className="-mx-4 -mt-4 md:mx-0 md:[&>div]:px-0">
				<ChipGroup
					label={t("menuEdit.tabs")}
					chips={chips}
					selected={place.tab}
					onSelect={(tab) => navigate(tabPath(tab as MenuTab))}
					testId="menu-tabs"
				/>
			</div>
			{canEdit ? null : (
				<PlainNote tone="warning" testId="menu-edit-readonly">
					{t("menuEdit.scope")}
				</PlainNote>
			)}
			{notice === null ? null : (
				<PlainNote tone="negative" testId="menu-edit-message">
					{notice}
				</PlainNote>
			)}
			<ReorderVoice text={voice} />
			{place.tab === "items" ? (
				<>
					{wide ? null : (
						<div className="flex flex-wrap gap-2">{addButtons}</div>
					)}
					<p className="text-sm text-ink-muted">
						<HandleText
							text={(handle) => t("menuEdit.list.lead", { handle })}
						/>
					</p>
					{wide ? (
						<div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
							<MenuList
								menu={data}
								canEdit={canEdit}
								selected={place.item}
								unsaved={unsaved}
								onEditGroup={(group) => setGroupSheet({ group })}
								onSale={onSale}
								reorder={reorder}
								say={say}
							/>
							<section
								ref={pane}
								// the pane scrolls on its own: read-only (every field disabled) it has nothing to focus, so it takes the
								// focus itself and the arrows scroll it (WCAG 2.1.1)
								aria-label={t("menuEdit.pane")}
								tabIndex={canEdit ? undefined : 0}
								className="relative flex min-w-0 flex-col gap-4 rounded-card-xl focus-visible:outline-2 focus-visible:outline-focus lg:sticky lg:top-0 lg:-mx-2 lg:max-h-[calc(100dvh-6rem)] lg:self-start lg:overflow-y-auto lg:px-2 lg:pt-1 lg:pb-4"
							>
								{editor ?? (
									<div
										className={`${card} flex flex-col gap-2 p-4`}
										data-testid="menu-pick-item"
									>
										<p className="font-bold">{t("menuEdit.pickTitle")}</p>
										<p className="text-sm text-ink-muted">
											{t("menuEdit.pickLead")}
										</p>
									</div>
								)}
							</section>
						</div>
					) : (
						<MenuList
							menu={data}
							canEdit={canEdit}
							selected={null}
							unsaved={unsaved}
							onEditGroup={(group) => setGroupSheet({ group })}
							onSale={onSale}
							reorder={reorder}
							say={say}
						/>
					)}
				</>
			) : place.tab === "toppings" ? (
				<ToppingsTab
					menu={data}
					brand={brand}
					canEdit={canEdit}
					edits={toppingEdits}
					setEdit={setToppingEdit}
					onSaved={(group: EditorToppingGroup, wasNew) => {
						setToppingEdit(group.id, null);
						patchMenu((old) => ({
							...old,
							option_groups: wasNew
								? [...old.option_groups, group]
								: old.option_groups.map((each) =>
										each.id === group.id ? group : each,
									),
						}));
						show(t("menuEdit.toppings.saved", { name: group.name }));
						void afterWrite();
					}}
					reload={afterWrite}
					say={say}
				/>
			) : place.tab === "log" ? (
				<PriceLogTab />
			) : (
				<div className="grid gap-4 md:grid-cols-2 md:items-start">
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
				</div>
			)}
			{groupSheet === null ? null : (
				<GroupSheet
					menu={data}
					brand={brand}
					group={groupSheet.group}
					onClose={() => setGroupSheet(null)}
					onSaved={(group, wasNew) => {
						setGroupSheet(null);
						patchMenu((old) => ({
							...old,
							groups: wasNew
								? [...old.groups, group]
								: old.groups.map((each) =>
										each.id === group.id ? group : each,
									),
						}));
						show(t("menuEdit.group.saved", { name: group.name }));
						void afterWrite();
					}}
					reorder={(order, seen) => reorder("groups", null, order, seen)}
					reload={afterWrite}
				/>
			)}
		</div>
	);
}
