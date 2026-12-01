import { useI18n } from "@fnb/zalo-mini/i18n";
import { kitButton } from "@fnb/zalo-mini/ui-kit";
import { useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMember, useSession } from "../../lib/session";
import {
	archiveMenuItem,
	type EditorItem,
	ITEM_MARKS,
	type ItemMark,
	type ManagerMenu,
	MENU_LIMITS,
	priceChanges,
	saveMenuItem,
	validateItem,
} from "../../menu/menu-editor-api";
import { Dialog } from "../../ui/dialog";
import {
	BackIcon,
	CameraIcon,
	CheckIcon,
	ImageIcon,
	PlusIcon,
	TrashIcon,
} from "../../ui/icons";
import { button, card, PlainNote } from "../../ui/kit";
import { NoEnglish, SwitchRow, TextField } from "./fields";
import { markLabel } from "./marks";
import {
	blankSize,
	type ItemDraft,
	type ItemEdit,
	itemRequestOf,
	MENU_PATH,
	maxOf,
	mergeItem,
	orderedGroups,
	plusShort,
	priceText,
	problemsByField,
	ruleKey,
	type SizeDraft,
	sizeBadge,
	toppingGroups,
	typedPrice,
} from "./model";
import { type MenuPhotoProblem, menuPhotoUrl, uploadMenuPhoto } from "./photo";
import { PriceConfirmDialog, type PriceRow } from "./price-confirm";
import {
	englishMarks,
	failureWords,
	markName,
	refusalWords,
	type Translate,
} from "./words";

/**
 * The item editor (screens 19 to 22 and 26): names and descriptions in Vietnamese and English ("Chưa có tiếng Anh"
 * where the English is missing: a customer reading English sees the Vietnamese), sizes as rows with their prices
 * (added and removed), the marks (one or none), "Có topping", "Tính dấu", "Hiện trên ứng dụng", the group, the photo
 * and "Xóa món". "Lưu" is one call (manager_save_menu_item) with the version read; a change of price asks first and
 * reminds of iPOS (screen 22). What was typed is kept by the page, so a failed save, a conflict (merged: the fields the
 * manager changed stay theirs) or leaving the screen loses nothing. A phone shows it as a page, a tablet beside the
 * list (screen 17).
 */

export interface ItemEditorProps {
	readonly menu: ManagerMenu;
	readonly edit: ItemEdit;
	readonly layout: "page" | "pane";
	readonly canEdit: boolean;
	readonly onChange: (draft: ItemDraft) => void;
	/** after a conflict: what is there now, and the form merged onto it */
	readonly onRebase: (edit: ItemEdit) => void;
	readonly onSaved: (
		item: EditorItem,
		wasNew: boolean,
		priceChanged: boolean,
	) => void;
	readonly onArchived: (name: string) => void;
	/** "Hủy": drops what was typed */
	readonly onCancel: () => void;
	readonly reload: () => Promise<unknown>;
}

type PhotoState =
	| { readonly state: "idle" }
	| { readonly state: "uploading" }
	| { readonly state: "failed"; readonly problem: MenuPhotoProblem };

const SIZE_FIELDS = /^sizes\.(\d+)\.(label|label_en|price)$/;

function sizeName(size: SizeDraft, t: Translate): string {
	const label = size.label.trim();
	return label === "" ? t("menuEdit.oneSize") : label;
}

export function ItemEditor({
	menu,
	edit,
	layout,
	canEdit,
	onChange,
	onRebase,
	onSaved,
	onArchived,
	onCancel,
	reload,
}: ItemEditorProps) {
	const { t } = useI18n();
	const { client } = useSession();
	const { member } = useMember();
	const uid = useId();
	const messageRef = useRef<HTMLDivElement>(null);
	const fileRef = useRef<HTMLInputElement>(null);
	const { base, draft } = edit;
	const isNew = base === null;
	const [tried, setTried] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [confirm, setConfirm] = useState<{
		readonly changed: readonly PriceRow[];
		readonly kept: readonly PriceRow[];
	} | null>(null);
	const [deleting, setDeleting] = useState(false);
	const [named, setNamed] = useState<ReadonlySet<string>>(new Set());
	const [photo, setPhoto] = useState<PhotoState>({ state: "idle" });

	const request = itemRequestOf(draft);
	const problems = problemsByField(validateItem(request));
	const shown = tried ? problems : new Map<string, never>();
	const problemOf = (fieldName: string): string | null => {
		const rule = shown.get(fieldName);
		return rule === undefined
			? null
			: t(ruleKey(fieldName, rule), { max: maxOf(fieldName, "item") });
	};
	const set = (patch: Partial<ItemDraft>) => onChange({ ...draft, ...patch });
	const setSize = (index: number, patch: Partial<SizeDraft>) =>
		set({
			sizes: draft.sizes.map((size, at) =>
				at === index ? { ...size, ...patch } : size,
			),
		});
	const groups = orderedGroups(menu);
	const group = groups.find((each) => each.id === draft.category_id);
	const toppings = toppingGroups(menu);
	const id = (name: string) => `${uid}-${name}`;
	const basePrice = new Map(base?.sizes.map((size) => [size.id, size.price]));

	const say = (text: string) => {
		setMessage(text);
		requestAnimationFrame(() => messageRef.current?.focus());
	};

	const fieldId = (name: string): string => {
		const size = SIZE_FIELDS.exec(name);
		if (size !== null) return id(`size-${size[1]}-${size[2]}`);
		if (name === "sizes") return id("add-size");
		return id(name);
	};

	const save = async (confirmed: boolean) => {
		setTried(true);
		if (problems.size > 0) {
			setMessage(t("menuEdit.checkFields"));
			// a size's names open when they hold the problem
			setNamed(
				new Set([
					...named,
					...draft.sizes
						.filter((_, index) =>
							[...problems.keys()].some((key) =>
								key.startsWith(`sizes.${index}.label`),
							),
						)
						.map((size) => size.id),
				]),
			);
			const first = [...problems.keys()][0];
			if (first !== undefined)
				requestAnimationFrame(() =>
					document.getElementById(fieldId(first))?.focus(),
				);
			return;
		}
		if (!confirmed && base !== null) {
			const change = priceChanges(base, request);
			if (change.changed.length > 0) {
				const label = (sizeId: string, text: string | null) =>
					text ??
					sizeName(
						draft.sizes.find((size) => size.id === sizeId) ?? blankSize(),
						t,
					);
				setConfirm({
					changed: change.changed.map((row) => ({
						key: row.size_id,
						label: label(row.size_id, row.label),
						old: row.old_price,
						next: row.new_price,
					})),
					kept: change.kept.map((row) => ({
						key: row.size_id,
						label: label(row.size_id, row.label),
						old: row.old_price,
						next: row.new_price,
					})),
				});
				return;
			}
		}
		setBusy(true);
		setMessage(null);
		try {
			const answer = await saveMenuItem(client, request, base?.version ?? 0);
			setConfirm(null);
			if (answer.state === "saved" && answer.value !== null) {
				setTried(false);
				onSaved(answer.value, isNew, answer.price_changes.length > 0);
				return;
			}
			if (answer.state === "conflict") {
				if (answer.value !== null && base !== null) {
					onRebase({
						base: answer.value,
						draft: mergeItem(draft, base, answer.value),
					});
					say(t("menuEdit.item.conflict"));
				} else say(t("menuEdit.conflict"));
			} else say(refusalWords(answer.refusal, t));
			await reload();
		} catch (error) {
			setConfirm(null);
			say(failureWords(error, t));
		} finally {
			setBusy(false);
		}
	};

	const pickPhoto = async (file: File | undefined) => {
		if (file === undefined || menu.brand_id === null) return;
		setPhoto({ state: "uploading" });
		const uploaded = await uploadMenuPhoto(
			client,
			member.tenant_id,
			menu.brand_id,
			file,
		);
		if (uploaded.ok) {
			setPhoto({ state: "idle" });
			set({ photo_path: uploaded.path });
		} else setPhoto({ state: "failed", problem: uploaded.problem });
	};

	const toggleMark = (mark: ItemMark) =>
		set({ labels: draft.labels.includes(mark) ? [] : [mark] });

	const photoUrl = menuPhotoUrl(client, draft.photo_path);
	const onSaleWord = draft.visible
		? t("menuEdit.onSale")
		: t("menuEdit.list.offSale");
	const subtitle = `${group?.name ?? t("menuEdit.item.noGroup")} · ${onSaleWord}`;
	const title = isNew
		? t("menuEdit.item.newTitle")
		: layout === "pane"
			? draft.name.trim() || base.name
			: t("menuEdit.item.title");
	const saveLabel =
		layout === "pane" ? t("menuEdit.item.saveChanges") : t("menuEdit.save");

	const header =
		layout === "page" ? (
			<>
				<Link
					to={MENU_PATH}
					className={`${button.quiet} -ml-3 self-start`}
					data-testid="menu-item-back"
				>
					<BackIcon />
					{t("menuEdit.title")}
				</Link>
				<div className="-mt-2 flex items-center gap-3">
					<div className="min-w-0 flex-1">
						<h1 className="text-2xl font-extrabold">{title}</h1>
						<p className="text-sm text-ink-muted">{subtitle}</p>
					</div>
					{canEdit ? (
						<button
							type="button"
							className={`${kitButton.primary} min-h-12`}
							disabled={busy}
							onClick={() => void save(false)}
							data-testid="menu-item-save-top"
						>
							{saveLabel}
						</button>
					) : null}
				</div>
			</>
		) : (
			<div className="flex flex-wrap items-center gap-2">
				<div className="min-w-0 flex-1">
					<h2 className="text-xl font-extrabold">{title}</h2>
					<p className="text-sm text-ink-muted">{subtitle}</p>
				</div>
				{canEdit ? (
					<>
						<button
							type="button"
							className={kitButton.secondary}
							onClick={onCancel}
							disabled={busy}
							data-testid="menu-item-cancel-top"
						>
							{t("common.cancel")}
						</button>
						<button
							type="button"
							className={`${kitButton.primary} min-h-12`}
							disabled={busy}
							onClick={() => void save(false)}
							data-testid="menu-item-save-top"
						>
							{saveLabel}
						</button>
					</>
				) : null}
			</div>
		);

	return (
		<div
			className="flex min-w-0 flex-col gap-4"
			data-testid="menu-item-editor"
			data-item={base?.name ?? ""}
		>
			{header}
			{message === null ? null : (
				<div ref={messageRef} tabIndex={-1} className="outline-none">
					<PlainNote tone="negative" testId="menu-item-message">
						{message}
					</PlainNote>
				</div>
			)}
			<fieldset
				disabled={!canEdit}
				className="flex min-w-0 flex-col gap-4"
				aria-busy={busy || undefined}
			>
				<section
					className={`${card} flex flex-col gap-4 p-4`}
					aria-labelledby={id("names-title")}
				>
					<h2 id={id("names-title")} className="text-lg font-extrabold">
						{t("menuEdit.item.names")}
					</h2>
					<div
						className={`grid gap-4 ${layout === "pane" ? "sm:grid-cols-2" : ""}`}
					>
						<TextField
							id={id("name")}
							label={t("menuEdit.item.name")}
							lang="vi"
							value={draft.name}
							onChange={(name) => set({ name })}
							max={MENU_LIMITS.itemName}
							problem={problemOf("name")}
							testId="menu-item-name"
						/>
						<TextField
							id={id("name_en")}
							label={t("menuEdit.item.nameEn")}
							lang="en"
							value={draft.name_en}
							onChange={(name_en) => set({ name_en })}
							max={MENU_LIMITS.itemName}
							problem={problemOf("name_en")}
							placeholder={t("menuEdit.item.nameEnExample")}
							hint={
								draft.name_en.trim() === ""
									? {
											id: id("name_en-hint"),
											node: (
												<NoEnglish
													id={id("name_en-hint")}
													what={t("menuEdit.item.noEnglishName")}
												/>
											),
										}
									: undefined
							}
							testId="menu-item-name-en"
						/>
						<TextField
							id={id("description")}
							label={t("menuEdit.item.description")}
							lang="vi"
							value={draft.description}
							onChange={(description) => set({ description })}
							max={MENU_LIMITS.description}
							problem={problemOf("description")}
							placeholder={t("menuEdit.item.descriptionExample")}
							multiline
							testId="menu-item-description"
						/>
						<TextField
							id={id("description_en")}
							label={t("menuEdit.item.descriptionEn")}
							lang="en"
							value={draft.description_en}
							onChange={(description_en) => set({ description_en })}
							max={MENU_LIMITS.description}
							problem={problemOf("description_en")}
							placeholder={t("menuEdit.item.descriptionEnExample")}
							multiline
							hint={
								draft.description_en.trim() === "" &&
								draft.description.trim() !== ""
									? {
											id: id("description_en-hint"),
											node: (
												<NoEnglish
													id={id("description_en-hint")}
													what={t("menuEdit.item.noEnglishDescription")}
												/>
											),
										}
									: undefined
							}
							testId="menu-item-description-en"
						/>
					</div>
				</section>

				<section
					className={`${card} flex flex-col gap-3 p-4`}
					aria-labelledby={id("sizes-title")}
					data-testid="menu-item-sizes"
				>
					<div className="flex items-baseline gap-2">
						<h2
							id={id("sizes-title")}
							className="flex-1 text-lg font-extrabold"
						>
							{t("menuEdit.sizes.title")}
						</h2>
						<span className="text-sm text-ink-muted">
							{t("menuEdit.sizes.unit")}
						</span>
					</div>
					<ul className="flex flex-col gap-2">
						{draft.sizes.map((size, index) => {
							const open = named.has(size.id) || size.added;
							const badge = sizeBadge(size.label, size.label_en);
							const name = sizeName(size, t);
							const old = basePrice.get(size.id);
							const price = typedPrice(size.price);
							const changed = old !== undefined && old !== price;
							const priceProblem = problemOf(`sizes.${index}.price`);
							const labelProblem = problemOf(`sizes.${index}.label`);
							const labelEnProblem = problemOf(`sizes.${index}.label_en`);
							return (
								<li
									key={size.id}
									className="flex flex-col gap-2 rounded-card-xl border-card border-line p-2"
									data-testid="menu-size-row"
								>
									<div className="flex items-center gap-2">
										{badge === null ? null : (
											<span
												aria-hidden="true"
												className="flex size-11 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-lg font-extrabold"
											>
												{badge}
											</span>
										)}
										<button
											type="button"
											className="flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center rounded-control text-left focus-visible:outline-2 focus-visible:outline-focus"
											aria-expanded={open}
											aria-controls={id(`size-${index}-names`)}
											onClick={() =>
												setNamed(
													new Set(
														open
															? [...named].filter((each) => each !== size.id)
															: [...named, size.id],
													),
												)
											}
										>
											{/* named by what it shows (WCAG 2.5.3, label in name), then what a tap does; the spaces between
											the lines are not drawn in a flex column but are read */}
											<span className="font-bold leading-tight">{name}</span>{" "}
											{size.label.trim() ===
											"" ? null : size.label_en.trim() === "" ? (
												<span className="text-sm text-ink-muted">
													{t("menuEdit.sizes.noEnglish")}
												</span>
											) : (
												<span className="text-sm text-ink-muted" lang="en">
													{t("menuEdit.sizes.english", {
														label: size.label_en.trim(),
													})}
												</span>
											)}{" "}
											<span className="sr-only">
												· {t("menuEdit.sizes.renameHint")}
											</span>
										</button>
										<label
											className="sr-only"
											htmlFor={id(`size-${index}-price`)}
										>
											{t("menuEdit.sizes.priceOf", { size: name })}
										</label>
										<input
											id={id(`size-${index}-price`)}
											className={`min-h-12 w-28 shrink-0 rounded-field border-field bg-surface-raised px-3 text-right text-lg font-bold text-ink tabular-nums focus-visible:outline-2 focus-visible:outline-focus ${priceProblem !== null ? "border-negative" : changed ? "border-accent bg-positive-soft" : "border-line-strong"}`}
											inputMode="numeric"
											autoComplete="off"
											value={size.price}
											aria-invalid={priceProblem === null ? undefined : true}
											aria-describedby={
												priceProblem === null
													? undefined
													: id(`size-${index}-price-problem`)
											}
											onChange={(event) =>
												setSize(index, {
													price: event.target.value.replace(/[^\d.,\s]/g, ""),
												})
											}
											onBlur={() => {
												const value = typedPrice(size.price);
												if (Number.isSafeInteger(value) && value > 0)
													setSize(index, { price: priceText(value) });
											}}
											data-testid="menu-size-price"
										/>
										<button
											type="button"
											className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-focus disabled:text-line-strong"
											aria-label={t("menuEdit.sizes.remove", { size: name })}
											disabled={draft.sizes.length <= 1}
											onClick={() =>
												set({
													sizes: draft.sizes.filter((_, at) => at !== index),
												})
											}
											data-testid="menu-size-remove"
										>
											<TrashIcon size={20} />
										</button>
									</div>
									{priceProblem === null ? null : (
										<p
											id={id(`size-${index}-price-problem`)}
											className="px-1 text-sm font-bold text-negative"
										>
											{priceProblem}
										</p>
									)}
									{open ? (
										<div
											id={id(`size-${index}-names`)}
											className="grid gap-2 px-1 pb-1 sm:grid-cols-2"
										>
											<TextField
												id={id(`size-${index}-label`)}
												label={t("menuEdit.sizes.label")}
												lang="vi"
												value={size.label}
												onChange={(label) => setSize(index, { label })}
												max={MENU_LIMITS.sizeLabel}
												problem={labelProblem}
												placeholder={t("menuEdit.sizes.labelExample")}
												testId="menu-size-label"
											/>
											<TextField
												id={id(`size-${index}-label_en`)}
												label={t("menuEdit.sizes.labelEn")}
												lang="en"
												value={size.label_en}
												onChange={(label_en) => setSize(index, { label_en })}
												max={MENU_LIMITS.sizeLabel}
												problem={labelEnProblem}
												placeholder={t("menuEdit.sizes.labelEnExample")}
												testId="menu-size-label-en"
											/>
										</div>
									) : null}
								</li>
							);
						})}
					</ul>
					{problemOf("sizes") === null ? null : (
						<p className="text-sm font-bold text-negative">
							{problemOf("sizes")}
						</p>
					)}
					<div className="flex flex-wrap gap-2">
						<button
							type="button"
							id={id("add-size")}
							className={kitButton.secondary}
							disabled={draft.sizes.length >= MENU_LIMITS.sizesMax}
							onClick={() => set({ sizes: [...draft.sizes, blankSize()] })}
							data-testid="menu-size-add"
						>
							<PlusIcon size={20} />
							{t("menuEdit.sizes.add")}
						</button>
					</div>
					<p className="text-sm text-ink-muted">{t("menuEdit.sizes.help")}</p>
				</section>

				<section
					className={`${card} flex flex-col gap-1 p-4`}
					aria-labelledby={id("marks-title")}
				>
					<h2 id={id("marks-title")} className="text-lg font-extrabold">
						{t("menuEdit.marks.title")}
					</h2>
					{/* biome-ignore lint/a11y/useSemanticElements: a plain group of pressed buttons; a fieldset would bring a legend the heading already gives */}
					<div
						className="flex flex-wrap gap-2 py-2"
						role="group"
						aria-labelledby={id("marks-title")}
						data-testid="menu-item-marks"
					>
						{ITEM_MARKS.map((mark) => {
							const on = draft.labels.includes(mark);
							const name = markName(mark, t);
							return (
								<button
									key={mark}
									type="button"
									aria-pressed={on}
									onClick={() => toggleMark(mark)}
									data-mark={mark}
									className={`inline-flex min-h-12 items-center gap-2 rounded-control px-4 font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${on ? "bg-inverse text-inverse-ink" : "border-outline border-edge bg-surface-raised text-ink"}`}
								>
									{on ? <CheckIcon size={18} /> : null}
									<span className={mark === "new" ? "uppercase" : ""}>
										{markLabel(mark, name)}
									</span>
								</button>
							);
						})}
					</div>
					<p className="text-sm text-ink-muted">
						{t("menuEdit.marks.help", { english: englishMarks(ITEM_MARKS) })}
					</p>
				</section>

				<section
					className={`${card} flex flex-col p-4`}
					aria-labelledby={id("how-title")}
				>
					<h2 id={id("how-title")} className="text-lg font-extrabold">
						{t("menuEdit.how.title")}
					</h2>
					<div className="divide-y divide-line">
						<div className="flex flex-col gap-1 py-3">
							<label htmlFor={id("category_id")} className="font-bold">
								{t("menuEdit.how.group")}
							</label>
							<select
								id={id("category_id")}
								className="min-h-12 w-full rounded-field border-field border-line-strong bg-surface-raised px-3 text-base text-ink focus-visible:outline-2 focus-visible:outline-focus"
								value={draft.category_id}
								onChange={(event) => set({ category_id: event.target.value })}
								data-testid="menu-item-group"
							>
								{groups.map((each) => (
									<option key={each.id} value={each.id}>
										{each.name}
									</option>
								))}
							</select>
							{base !== null && draft.category_id !== base.category_id ? (
								<p className="text-sm text-ink-muted">
									{t("menuEdit.how.groupMoved")}
								</p>
							) : null}
						</div>
						{toppings.length === 0 ? (
							<div className="py-3">
								<p className="font-bold">{t("menuEdit.how.toppings")}</p>
								<p className="text-sm text-ink-muted">
									{t("menuEdit.how.noToppings")}
								</p>
							</div>
						) : (
							toppings.map((toppingGroup) => {
								const on = draft.option_group_ids.includes(toppingGroup.id);
								const list = toppingGroup.options
									.filter((option) => option.active)
									.map((option) => `${option.name} ${plusShort(option.price)}`)
									.join(", ");
								return (
									<SwitchRow
										key={toppingGroup.id}
										label={
											toppings.length === 1
												? t("menuEdit.how.toppings")
												: t("menuEdit.how.toppingsOf", {
														name: toppingGroup.name,
													})
										}
										help={
											on
												? list === ""
													? t("menuEdit.how.toppingsEmpty")
													: list
												: toppings.length === 1
													? t("menuEdit.how.toppingsOff")
													: t("menuEdit.how.toppingsOffOf", {
															name: toppingGroup.name,
														})
										}
										checked={on}
										stateLabel={on ? t("menuEdit.yes") : t("menuEdit.no")}
										onChange={(next) =>
											set({
												option_group_ids: next
													? [...draft.option_group_ids, toppingGroup.id]
													: draft.option_group_ids.filter(
															(each) => each !== toppingGroup.id,
														),
											})
										}
										testId="menu-item-toppings"
									/>
								);
							})
						)}
						<SwitchRow
							label={t("menuEdit.how.stamps")}
							help={t("menuEdit.how.stampsHelp")}
							checked={draft.counts_for_stamps}
							stateLabel={
								draft.counts_for_stamps ? t("menuEdit.yes") : t("menuEdit.no")
							}
							onChange={(counts_for_stamps) => set({ counts_for_stamps })}
							testId="menu-item-stamps"
						/>
						<SwitchRow
							label={t("menuEdit.how.inApp")}
							help={t("menuEdit.how.inAppHelp")}
							checked={draft.in_app}
							stateLabel={
								draft.in_app
									? t("menuEdit.how.shown")
									: t("menuEdit.how.hidden")
							}
							onChange={(in_app) => set({ in_app })}
							testId="menu-item-in-app"
						/>
						{base?.restricted ? (
							<p className="py-3 text-sm text-ink-muted">
								{t("menuEdit.how.restricted")}
							</p>
						) : null}
					</div>
				</section>

				<section
					className={`${card} flex flex-col gap-3 p-4`}
					aria-labelledby={id("photo-title")}
				>
					<h2 id={id("photo-title")} className="text-lg font-extrabold">
						{t("menuEdit.photo.title")}{" "}
						<span className="text-base font-normal text-ink-muted">
							{t("menuEdit.photo.optional")}
						</span>
					</h2>
					<div className="flex items-center gap-3">
						{photoUrl === null ? (
							<span
								aria-hidden="true"
								className="flex size-20 shrink-0 items-center justify-center rounded-card-xl bg-surface-sunken text-ink-muted"
							>
								<ImageIcon size={32} />
							</span>
						) : (
							<img
								src={photoUrl}
								alt={t("menuEdit.photo.alt", {
									name: draft.name.trim() || t("menuEdit.item.newTitle"),
								})}
								className="size-20 shrink-0 rounded-card-xl bg-surface-sunken object-cover"
								data-testid="menu-item-photo"
							/>
						)}
						<div className="flex min-w-0 flex-1 flex-col gap-2">
							<p className="text-sm text-ink-muted">
								{t("menuEdit.photo.help")}
							</p>
							<div className="flex flex-wrap gap-2">
								<button
									type="button"
									className={kitButton.secondary}
									disabled={photo.state === "uploading"}
									onClick={() => fileRef.current?.click()}
									data-testid="menu-item-photo-pick"
								>
									<CameraIcon size={20} />
									{photo.state === "uploading"
										? t("menuEdit.photo.uploading")
										: photoUrl === null
											? t("menuEdit.photo.pick")
											: t("menuEdit.photo.change")}
								</button>
								{photoUrl === null ? null : (
									<button
										type="button"
										className={button.quiet}
										onClick={() => set({ photo_path: null })}
									>
										{t("menuEdit.photo.remove")}
									</button>
								)}
							</div>
							<input
								ref={fileRef}
								type="file"
								accept="image/jpeg,image/png,image/webp"
								className="sr-only"
								tabIndex={-1}
								aria-hidden="true"
								onChange={(event) => {
									void pickPhoto(event.target.files?.[0]);
									event.target.value = "";
								}}
							/>
							{photo.state === "failed" ? (
								<p className="text-sm font-bold text-negative" role="alert">
									{t(`menuEdit.photo.problem.${photo.problem}`)}
								</p>
							) : null}
						</div>
					</div>
				</section>

				{isNew ? null : (
					<section
						className={`${card} flex flex-col gap-2 p-4`}
						aria-labelledby={id("delete-title")}
					>
						<h2 id={id("delete-title")} className="text-lg font-extrabold">
							{t("menuEdit.delete.title")}
						</h2>
						<p className="text-sm text-ink-muted">
							{t("menuEdit.delete.lead")}
						</p>
						<button
							type="button"
							className={button.danger}
							onClick={() => setDeleting(true)}
							data-testid="menu-item-delete"
						>
							<TrashIcon />
							{t("menuEdit.delete.title")}
						</button>
					</section>
				)}
			</fieldset>

			{canEdit ? (
				<div className="flex gap-2">
					<button
						type="button"
						className={`${button.secondary} flex-1`}
						onClick={onCancel}
						disabled={busy}
						data-testid="menu-item-cancel"
					>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						className={`${button.primary} flex-[2]`}
						onClick={() => void save(false)}
						disabled={busy}
						data-testid="menu-item-save"
					>
						{busy ? t("menuEdit.saving") : t("menuEdit.item.saveChanges")}
					</button>
				</div>
			) : null}

			{confirm === null ? null : (
				<PriceConfirmDialog
					name={request.name}
					changed={confirm.changed}
					kept={confirm.kept}
					busy={busy}
					onBack={() => setConfirm(null)}
					onConfirm={() => void save(true)}
				/>
			)}
			{deleting && base !== null ? (
				<DeleteDialog
					item={base}
					onClose={() => setDeleting(false)}
					onArchived={onArchived}
					reload={reload}
				/>
			) : null}
		</div>
	);
}

/** "Xóa món …?" (screen 26): hidden for good at the counter and in the app; old orders and the log keep its name. */
function DeleteDialog({
	item,
	onClose,
	onArchived,
	reload,
}: {
	readonly item: EditorItem;
	readonly onClose: () => void;
	readonly onArchived: (name: string) => void;
	readonly reload: () => Promise<unknown>;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { member } = useMember();
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const archive = async () => {
		setBusy(true);
		setMessage(null);
		try {
			const answer = await archiveMenuItem(client, item.id, item.version);
			if (answer.state === "archived") {
				onArchived(item.name);
				return;
			}
			setMessage(
				answer.state === "conflict"
					? t("menuEdit.delete.conflict")
					: refusalWords(answer.refusal, t),
			);
			await reload();
		} catch (error) {
			setMessage(failureWords(error, t));
		} finally {
			setBusy(false);
		}
	};
	return (
		<Dialog
			title={t("menuEdit.delete.confirmTitle", { name: item.name })}
			size="sm"
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			testId="menu-delete-confirm"
			footer={
				<>
					<button
						type="button"
						className={button.secondary}
						onClick={onClose}
						disabled={busy}
						data-autofocus
					>
						{t("common.back")}
					</button>
					<button
						type="button"
						className={button.destructive}
						onClick={() => void archive()}
						disabled={busy}
						data-testid="menu-delete-confirm-yes"
					>
						<TrashIcon />
						{t("menuEdit.delete.title")}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-3">
				<p className="text-body">{t("menuEdit.delete.gone")}</p>
				<p className="text-body">{t("menuEdit.delete.kept")}</p>
				<p className="rounded-card-xl bg-surface-sunken px-4 py-3 text-body text-ink">
					{t("menuEdit.delete.pause")}
				</p>
				{message === null ? null : (
					<PlainNote tone="negative" testId="menu-delete-message">
						{message}
					</PlainNote>
				)}
				<p className="text-sm text-ink-muted">
					{t("menuEdit.delete.log", { name: member.display_name })}
				</p>
			</div>
		</Dialog>
	);
}
