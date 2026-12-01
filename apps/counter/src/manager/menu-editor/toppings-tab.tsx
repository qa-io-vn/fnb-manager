import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { kitButton, Toggle } from "@fnb/zalo-mini/ui-kit";
import { useId, useState } from "react";
import { useSession } from "../../lib/session";
import {
	type EditorToppingGroup,
	type ManagerMenu,
	MENU_LIMITS,
	saveToppings,
	validateToppings,
} from "../../menu/menu-editor-api";
import { Dialog } from "../../ui/dialog";
import { NoteIcon, PlusIcon, TrashIcon } from "../../ui/icons";
import { button, card, PlainNote } from "../../ui/kit";
import { SwitchRow, TextField } from "./fields";
import {
	blankToppingsDraft,
	itemsOf,
	maxOf,
	mergeToppings,
	orderedGroups,
	problemsByField,
	ruleKey,
	type ToppingDraft,
	type ToppingsDraft,
	type ToppingsEdit,
	toppingGroups,
	toppingsChanged,
	toppingsDraft,
	toppingsRequestOf,
	typedToppingPrice,
} from "./model";
import { PriceConfirmDialog, type PriceRow } from "./price-confirm";
import { GripHandle, liftedRow, StepBar, useReorder } from "./reorder";
import { failureWords, refusalWords } from "./words";

/**
 * "Topping" of Thực đơn và giá (screens 24 and 25): each topping group with its toppings (Vietnamese and English
 * names, prices, "Đang bán", the order), "Mỗi ly chọn tối đa", and "Món có topping" (which items offer it, the same
 * link as "Có topping" in an item). Changes gather in a form kept by the page and are saved together with one call
 * (manager_save_toppings); a change of a topping's price asks first and reminds of iPOS.
 */

export interface ToppingsTabProps {
	readonly menu: ManagerMenu;
	readonly brand: string;
	readonly canEdit: boolean;
	/** the forms not saved yet, by topping group (a new group too) */
	readonly edits: ReadonlyMap<string, ToppingsEdit>;
	readonly setEdit: (key: string, edit: ToppingsEdit | null) => void;
	readonly onSaved: (group: EditorToppingGroup, wasNew: boolean) => void;
	readonly reload: () => Promise<unknown>;
	readonly say: (text: string) => void;
}

export function ToppingsTab(props: ToppingsTabProps) {
	const { t } = useI18n();
	const { menu, brand, canEdit, edits, setEdit } = props;
	const [adding, setAdding] = useState(false);
	const saved = toppingGroups(menu);
	const added = [...edits.values()].filter((edit) => edit.base === null);
	const blocks: ToppingsEdit[] = [
		...saved.map(
			(group) =>
				edits.get(group.id) ?? { base: group, draft: toppingsDraft(group) },
		),
		...added,
	];
	return (
		<div className="flex flex-col gap-6" data-testid="menu-toppings">
			{blocks.length === 0 ? (
				<section className={`${card} flex flex-col gap-2 p-4`}>
					<h2 className="text-lg font-extrabold">
						{t("menuEdit.toppings.noneTitle")}
					</h2>
					<p className="text-body text-ink-muted">
						{t("menuEdit.toppings.none")}
					</p>
				</section>
			) : null}
			{blocks.map((edit) => (
				<ToppingBlock key={edit.draft.id} edit={edit} {...props} />
			))}
			{canEdit ? (
				<button
					type="button"
					className={`${kitButton.secondary} self-start`}
					onClick={() => setAdding(true)}
					data-testid="menu-topping-group-add"
				>
					<PlusIcon size={20} />
					{t("menuEdit.toppings.addGroup")}
				</button>
			) : null}
			{adding ? (
				<ToppingGroupSheet
					draft={blankToppingsDraft(brand)}
					isNew
					onClose={() => setAdding(false)}
					onDone={(draft) => {
						setEdit(draft.id, { base: null, draft });
						setAdding(false);
					}}
				/>
			) : null}
		</div>
	);
}

function ToppingBlock({
	edit,
	menu,
	canEdit,
	setEdit,
	onSaved,
	reload,
	say,
}: ToppingsTabProps & { readonly edit: ToppingsEdit }) {
	const { t } = useI18n();
	const { client } = useSession();
	const uid = useId();
	const { base, draft } = edit;
	const [tried, setTried] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [confirm, setConfirm] = useState<readonly PriceRow[] | null>(null);
	const [sheet, setSheet] = useState<
		{ readonly topping: ToppingDraft | null } | "group" | null
	>(null);
	const dirty = toppingsChanged(draft, base);
	const request = toppingsRequestOf(draft);
	const problems = problemsByField(validateToppings(request));
	const problemOf = (field: string): string | null => {
		const rule = tried ? problems.get(field) : undefined;
		return rule === undefined
			? null
			: t(ruleKey(field, rule), { max: maxOf(field, "toppings") });
	};
	const set = (patch: Partial<ToppingsDraft>) =>
		setEdit(draft.id, { base, draft: { ...draft, ...patch } });
	const byId = new Map(draft.options.map((option) => [option.id, option]));
	const options = useReorder({
		ids: draft.options.map((option) => option.id),
		nameOf: (id) => byId.get(id)?.name ?? "",
		commit: async (order) => {
			set({
				options: order
					.map((id) => byId.get(id))
					.filter((option) => option !== undefined),
			});
		},
		disabled: !canEdit,
		say,
	});
	const headingId = `${uid}-title`;
	const itemIds = new Set(draft.item_ids);

	const save = async (confirmed: boolean) => {
		setTried(true);
		if (problems.size > 0) {
			setMessage(t("menuEdit.checkFields"));
			return;
		}
		if (!confirmed && base !== null) {
			const old = new Map(base.options.map((option) => [option.id, option]));
			const changed = request.options
				.filter((option) => {
					const before = old.get(option.id);
					return before !== undefined && before.price !== option.price;
				})
				.map((option) => ({
					key: option.id,
					label: option.name,
					old: old.get(option.id)?.price ?? null,
					next: option.price,
				}));
			if (changed.length > 0) {
				setConfirm(changed);
				return;
			}
		}
		setBusy(true);
		setMessage(null);
		try {
			const answer = await saveToppings(client, request, base?.version ?? 0);
			setConfirm(null);
			if (answer.state === "saved" && answer.value !== null) {
				setTried(false);
				onSaved(answer.value, base === null);
				return;
			}
			if (
				answer.state === "conflict" &&
				answer.value !== null &&
				base !== null
			) {
				setEdit(draft.id, {
					base: answer.value,
					draft: mergeToppings(draft, base, answer.value),
				});
				setMessage(t("menuEdit.toppings.conflict"));
			} else
				setMessage(
					answer.state === "conflict"
						? t("menuEdit.conflict")
						: refusalWords(answer.refusal, t),
				);
			await reload();
		} catch (error) {
			setConfirm(null);
			setMessage(failureWords(error, t));
		} finally {
			setBusy(false);
		}
	};

	const toppingCard = (
		<section
			className={`${card} flex flex-col gap-3 p-4`}
			aria-labelledby={headingId}
			data-testid="menu-topping-group"
			data-group={draft.name}
		>
			<div className="flex items-center gap-2">
				<h2 id={headingId} className="min-w-0 flex-1 text-lg font-extrabold">
					{draft.name.trim() === "" ? t("menuEdit.toppings.title") : draft.name}
				</h2>
				{canEdit ? (
					<button
						type="button"
						className={button.quiet}
						aria-label={t("menuEdit.group.editNamed", { name: draft.name })}
						onClick={() => setSheet("group")}
						data-testid="menu-topping-group-edit"
					>
						<NoteIcon size={20} />
						<span className="pl-1">{t("menuEdit.group.edit")}</span>
					</button>
				) : null}
			</div>
			{draft.name_en.trim() === "" ? null : (
				<p className="-mt-2 kicker text-ink-muted" lang="en">
					{draft.name_en}
				</p>
			)}
			{problemOf("name") === null ? null : (
				<p className="text-sm font-bold text-negative">{problemOf("name")}</p>
			)}
			<div className="flex items-center gap-3 rounded-card-xl bg-surface-sunken px-3 py-2">
				<span className="flex-1 font-bold" id={`${uid}-max`}>
					{t("menuEdit.toppings.maxPerCup")}
				</span>
				<button
					type="button"
					aria-label={t("menuEdit.toppings.less")}
					aria-describedby={`${uid}-max`}
					disabled={
						!canEdit || draft.max_select <= Math.max(1, draft.min_select)
					}
					onClick={() => set({ max_select: draft.max_select - 1 })}
					className="flex size-11 items-center justify-center rounded-full border-outline border-edge bg-surface-raised text-xl font-bold focus-visible:outline-2 focus-visible:outline-focus disabled:border-transparent disabled:text-ink-muted"
					data-testid="menu-topping-max-less"
				>
					<span aria-hidden="true">−</span>
				</button>
				<span
					className="w-8 text-center text-xl font-extrabold tabular-nums"
					aria-live="polite"
					data-testid="menu-topping-max"
				>
					{draft.max_select}
				</span>
				<button
					type="button"
					aria-label={t("menuEdit.toppings.more")}
					aria-describedby={`${uid}-max`}
					disabled={!canEdit || draft.max_select >= MENU_LIMITS.maxPerCupMax}
					onClick={() => set({ max_select: draft.max_select + 1 })}
					className="flex size-11 items-center justify-center rounded-full border-outline border-edge bg-surface-raised focus-visible:outline-2 focus-visible:outline-focus disabled:border-transparent disabled:text-ink-muted"
					data-testid="menu-topping-max-more"
				>
					<PlusIcon size={20} />
				</button>
			</div>
			{draft.options.length === 0 ? (
				<p className="text-body text-ink-muted">
					{t("menuEdit.toppings.empty")}
				</p>
			) : (
				<ul className="divide-y divide-line">
					{options.order.map((id) => {
						const option = byId.get(id);
						if (option === undefined) return null;
						const index = draft.options.indexOf(option);
						const price = typedToppingPrice(option.price);
						const rowProblem =
							problemOf(`options.${index}.name`) ??
							problemOf(`options.${index}.name_en`) ??
							problemOf(`options.${index}.price`);
						const lifted = options.lifted === id;
						return (
							<li
								key={id}
								ref={options.row(id)}
								className={`flex flex-col ${liftedRow(lifted)}`}
								data-testid="menu-topping-row"
								data-topping={option.name}
							>
								<div className="flex min-h-16 items-center gap-1 py-1.5">
									{canEdit ? (
										<GripHandle
											reorder={options}
											id={id}
											label={option.name}
											testId="menu-topping-handle"
										/>
									) : (
										<span className="w-2 shrink-0" />
									)}
									<button
										type="button"
										className="flex min-h-12 min-w-0 flex-1 flex-col items-start justify-center rounded-control text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
										onClick={() => setSheet({ topping: option })}
										disabled={!canEdit}
										data-testid="menu-topping-open"
									>
										{/* named by what it shows (WCAG 2.5.3, label in name), then what a tap does; the spaces between the
										lines are not drawn in a flex column but are read */}
										<span
											className={`font-bold leading-snug ${option.active ? "" : "text-ink-muted"}`}
										>
											{option.name}
										</span>{" "}
										<span className="text-sm text-ink-muted">
											<span className="font-bold text-ink tabular-nums">
												{Number.isSafeInteger(price)
													? `+${formatVnd(price)}`
													: option.price}
											</span>
											{option.name_en.trim() === "" ? null : (
												<>
													{" · "}
													<span lang="en">{option.name_en}</span>
												</>
											)}
										</span>{" "}
										{rowProblem === null ? null : (
											<span className="text-sm font-bold text-negative">
												{rowProblem}
											</span>
										)}{" "}
										<span className="sr-only">
											· {t("menuEdit.toppings.editHint")}
										</span>
									</button>
									<Toggle
										label={t("menuEdit.list.onSaleOf", { name: option.name })}
										checked={option.active}
										stateLabel={
											option.active
												? t("menuEdit.onSale")
												: t("menuEdit.list.offSale")
										}
										disabled={!canEdit}
										onChange={(active) =>
											set({
												options: draft.options.map((each) =>
													each.id === id ? { ...each, active } : each,
												),
											})
										}
										testId="menu-topping-on-sale"
									/>
								</div>
								<StepBar reorder={options} id={id} />
							</li>
						);
					})}
				</ul>
			)}
			{canEdit ? (
				<button
					type="button"
					className={kitButton.secondary}
					disabled={draft.options.length >= MENU_LIMITS.toppingsMax}
					onClick={() => setSheet({ topping: null })}
					data-testid="menu-topping-add"
				>
					<PlusIcon size={20} />
					{t("menuEdit.toppings.add")}
				</button>
			) : null}
		</section>
	);

	const groups = orderedGroups(menu);
	const drinksCard = (
		<section
			className={`${card} flex flex-col gap-3 p-4`}
			aria-labelledby={`${uid}-drinks`}
			data-testid="menu-topping-items"
		>
			<h2 id={`${uid}-drinks`} className="text-lg font-extrabold">
				{t("menuEdit.toppings.items")}
			</h2>
			<p className="-mt-2 text-sm text-ink-muted">
				{t("menuEdit.toppings.itemsLead")}
			</p>
			{groups.map((group) => {
				const items = itemsOf(menu, group.id).filter(
					(item) => !item.restricted,
				);
				if (items.length === 0) return null;
				const count = items.filter((item) => itemIds.has(item.id)).length;
				const all = count === items.length;
				return (
					<fieldset
						key={group.id}
						className="flex min-w-0 flex-col rounded-card-xl border-card border-line p-3"
						data-testid="menu-topping-items-group"
					>
						<legend className="sr-only">{group.name}</legend>
						<div className="flex items-center gap-2 pb-1">
							<span className="flex-1 font-extrabold">
								{group.name}{" "}
								<span className="text-sm font-bold text-ink-muted">
									· {count}/{items.length}
								</span>
							</span>
							{canEdit ? (
								<button
									type="button"
									className={button.quiet}
									aria-label={t(
										all
											? "menuEdit.toppings.noneOfGroup"
											: "menuEdit.toppings.allOfGroup",
										{ name: group.name },
									)}
									onClick={() => {
										const ids = new Set(draft.item_ids);
										for (const item of items) {
											if (all) ids.delete(item.id);
											else ids.add(item.id);
										}
										set({ item_ids: [...ids] });
									}}
								>
									{all
										? t("menuEdit.toppings.clearGroup")
										: t("menuEdit.toppings.selectGroup")}
								</button>
							) : null}
						</div>
						<div className="grid gap-x-3 sm:grid-cols-2">
							{items.map((item) => (
								<label
									key={item.id}
									className="flex min-h-11 items-center gap-3"
								>
									<input
										type="checkbox"
										className="size-6 shrink-0 accent-[var(--accent)]"
										checked={itemIds.has(item.id)}
										disabled={!canEdit}
										onChange={(event) =>
											set({
												item_ids: event.target.checked
													? [...draft.item_ids, item.id]
													: draft.item_ids.filter((each) => each !== item.id),
											})
										}
										data-testid="menu-topping-item"
									/>
									<span>{item.name}</span>
								</label>
							))}
						</div>
					</fieldset>
				);
			})}
		</section>
	);

	return (
		<div className="flex flex-col gap-4">
			{message === null ? null : (
				<PlainNote tone="negative" testId="menu-toppings-message">
					{message}
				</PlainNote>
			)}
			<div className="grid gap-4 lg:grid-cols-2 lg:items-start">
				{toppingCard}
				{drinksCard}
			</div>
			{dirty && canEdit ? (
				<div
					className={`${card} sticky bottom-16 z-20 flex flex-wrap items-center gap-2 p-3 shadow-card md:bottom-2`}
					data-testid="menu-toppings-bar"
				>
					<p className="min-w-0 basis-full text-body font-bold sm:flex-1 sm:basis-auto">
						{base === null
							? t("menuEdit.toppings.newUnsaved")
							: t("menuEdit.toppings.unsaved")}
					</p>
					<button
						type="button"
						className={kitButton.secondary}
						onClick={() => {
							setEdit(draft.id, null);
							setMessage(null);
							setTried(false);
						}}
						disabled={busy}
					>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						className={`${kitButton.primary} min-h-12`}
						onClick={() => void save(false)}
						disabled={busy}
						data-testid="menu-toppings-save"
					>
						{busy ? t("menuEdit.saving") : t("menuEdit.item.saveChanges")}
					</button>
				</div>
			) : null}
			{confirm === null ? null : (
				<PriceConfirmDialog
					name={request.name}
					changed={confirm}
					kept={[]}
					busy={busy}
					onBack={() => setConfirm(null)}
					onConfirm={() => void save(true)}
				/>
			)}
			{sheet === "group" ? (
				<ToppingGroupSheet
					draft={draft}
					isNew={base === null}
					onClose={() => setSheet(null)}
					onDone={(next) => {
						set({ name: next.name, name_en: next.name_en });
						setSheet(null);
					}}
				/>
			) : sheet === null ? null : (
				<ToppingSheet
					draft={draft}
					topping={sheet.topping}
					onClose={() => setSheet(null)}
					onDone={(options) => {
						set({ options });
						setSheet(null);
					}}
				/>
			)}
		</div>
	);
}

/** A topping group's names ("Sửa nhóm" on the Topping tab, or a new group). */
function ToppingGroupSheet({
	draft,
	isNew,
	onClose,
	onDone,
}: {
	readonly draft: ToppingsDraft;
	readonly isNew: boolean;
	readonly onClose: () => void;
	readonly onDone: (draft: ToppingsDraft) => void;
}) {
	const { t } = useI18n();
	const uid = useId();
	const [name, setName] = useState(draft.name);
	const [nameEn, setNameEn] = useState(draft.name_en);
	const [tried, setTried] = useState(false);
	const next = { ...draft, name, name_en: nameEn };
	const problems = problemsByField(validateToppings(toppingsRequestOf(next)));
	const problemOf = (field: string) => {
		const rule = tried ? problems.get(field) : undefined;
		return rule === undefined
			? null
			: t(ruleKey(field, rule), { max: maxOf(field, "toppings") });
	};
	const done = () => {
		setTried(true);
		if (problems.has("name") || problems.has("name_en")) return;
		onDone(next);
	};
	return (
		<Dialog
			title={
				isNew
					? t("menuEdit.toppings.newGroupTitle")
					: t("menuEdit.group.title", { name: draft.name })
			}
			size="sm"
			onClose={onClose}
			closeLabel={t("common.close")}
			testId="menu-topping-group-sheet"
			footer={
				<>
					<button type="button" className={button.secondary} onClick={onClose}>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						className={button.primary}
						onClick={done}
						data-testid="menu-topping-group-done"
					>
						{t("menuEdit.toppings.done")}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-4">
				<TextField
					id={`${uid}-name`}
					label={t("menuEdit.group.name")}
					lang="vi"
					value={name}
					onChange={setName}
					max={MENU_LIMITS.toppingName}
					problem={problemOf("name")}
					placeholder={t("menuEdit.toppings.groupExample")}
				/>
				<TextField
					id={`${uid}-name-en`}
					label={t("menuEdit.item.nameEn")}
					lang="en"
					value={nameEn}
					onChange={setNameEn}
					max={MENU_LIMITS.toppingName}
					problem={problemOf("name_en")}
					placeholder={t("menuEdit.toppings.groupEnExample")}
				/>
				<p className="text-sm text-ink-muted">
					{t("menuEdit.toppings.saveHint")}
				</p>
			</div>
		</Dialog>
	);
}

/** One topping: its names, its price and "Đang bán"; "Xóa topping" takes it out (old orders keep its name). */
function ToppingSheet({
	draft,
	topping,
	onClose,
	onDone,
}: {
	readonly draft: ToppingsDraft;
	/** null: "Thêm topping" */
	readonly topping: ToppingDraft | null;
	readonly onClose: () => void;
	readonly onDone: (options: readonly ToppingDraft[]) => void;
}) {
	const { t } = useI18n();
	const uid = useId();
	const [value, setValue] = useState<ToppingDraft>(
		() =>
			topping ?? {
				id: crypto.randomUUID(),
				name: "",
				name_en: "",
				price: "",
				active: true,
			},
	);
	const [tried, setTried] = useState(false);
	const index =
		topping === null
			? draft.options.length
			: draft.options.findIndex((option) => option.id === topping.id);
	const options =
		topping === null
			? [...draft.options, value]
			: draft.options.map((option) =>
					option.id === value.id ? value : option,
				);
	const problems = problemsByField(
		validateToppings(toppingsRequestOf({ ...draft, options })),
	);
	const problemOf = (field: string) => {
		const key = `options.${index}.${field}`;
		const rule = tried ? problems.get(key) : undefined;
		return rule === undefined
			? null
			: t(ruleKey(key, rule), { max: maxOf(key, "toppings") });
	};
	const done = () => {
		setTried(true);
		if ([...problems.keys()].some((key) => key.startsWith(`options.${index}.`)))
			return;
		onDone(options);
	};
	const priceProblem = problemOf("price");
	return (
		<Dialog
			title={
				topping === null
					? t("menuEdit.toppings.add")
					: t("menuEdit.toppings.editNamed", { name: topping.name })
			}
			size="sm"
			onClose={onClose}
			closeLabel={t("common.close")}
			testId="menu-topping-sheet"
			footer={
				<>
					<button type="button" className={button.secondary} onClick={onClose}>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						className={button.primary}
						onClick={done}
						data-testid="menu-topping-done"
					>
						{t("menuEdit.toppings.done")}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-4">
				<TextField
					id={`${uid}-name`}
					label={t("menuEdit.toppings.name")}
					lang="vi"
					value={value.name}
					onChange={(name) => setValue({ ...value, name })}
					max={MENU_LIMITS.toppingName}
					problem={problemOf("name")}
					testId="menu-topping-name"
				/>
				<TextField
					id={`${uid}-name-en`}
					label={t("menuEdit.item.nameEn")}
					lang="en"
					value={value.name_en}
					onChange={(name_en) => setValue({ ...value, name_en })}
					max={MENU_LIMITS.toppingName}
					problem={problemOf("name_en")}
					testId="menu-topping-name-en"
				/>
				<div className="flex flex-col gap-1">
					<label htmlFor={`${uid}-price`} className="font-bold">
						{t("menuEdit.toppings.price")}
					</label>
					<input
						id={`${uid}-price`}
						className={`min-h-12 w-40 rounded-field border-field bg-surface-raised px-3 text-right text-lg font-bold text-ink tabular-nums focus-visible:outline-2 focus-visible:outline-focus ${priceProblem === null ? "border-line-strong" : "border-negative"}`}
						inputMode="numeric"
						autoComplete="off"
						value={value.price}
						aria-invalid={priceProblem === null ? undefined : true}
						aria-describedby={`${uid}-price-help`}
						onChange={(event) =>
							setValue({
								...value,
								price: event.target.value.replace(/[^\d.,\s]/g, ""),
							})
						}
						data-testid="menu-topping-price"
					/>
					<p
						id={`${uid}-price-help`}
						className={`text-sm ${priceProblem === null ? "text-ink-muted" : "font-bold text-negative"}`}
					>
						{priceProblem ?? t("menuEdit.toppings.priceHelp")}
					</p>
				</div>
				<div className="divide-y divide-line border-y border-line">
					<SwitchRow
						label={t("menuEdit.onSale")}
						help={t("menuEdit.toppings.onSaleHelp")}
						checked={value.active}
						stateLabel={
							value.active ? t("menuEdit.onSale") : t("menuEdit.list.offSale")
						}
						onChange={(active) => setValue({ ...value, active })}
					/>
				</div>
				{topping === null ? null : (
					<button
						type="button"
						className={button.danger}
						onClick={() =>
							onDone(draft.options.filter((option) => option.id !== topping.id))
						}
						data-testid="menu-topping-remove"
					>
						<TrashIcon />
						{t("menuEdit.toppings.remove")}
					</button>
				)}
				<p className="text-sm text-ink-muted">
					{t("menuEdit.toppings.saveHint")}
				</p>
			</div>
		</Dialog>
	);
}
