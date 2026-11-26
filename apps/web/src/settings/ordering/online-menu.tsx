import { type FormEvent, useId, useState } from "react";
import { Button } from "../../components/ui/button";
import { type MessageKey, type Translate, useT } from "../../i18n";
import { settingsAccess } from "../access";
import { controlClass, Field } from "../forms/field";
import type { Membership } from "../source";
import {
	CheckboxRow,
	OutcomeLine,
	PANEL_CLASS,
	useMoneyText,
} from "./ordering-common";
import {
	browserPhotoDevice,
	PhotoError,
	resizePhoto,
	thumbPathOf,
} from "./photo";
import { useOnlineMenu, useOrderingAction, useOrderingSource } from "./queries";
import {
	DESCRIPTION_MAX,
	type DescriptionIssue,
	DISPLAY_NAME_MAX,
	type ItemDraft,
	itemDraftOf,
	posPriceOf,
	readItemDraft,
	readSectionDraft,
	SECTION_NAME_MAX,
	type SectionDraft,
	sectionDraftOf,
	sectionHoldsVisibleItems,
	shownNameOf,
	type TextIssue,
	VARIANT_GROUP_MAX,
} from "./rules";
import {
	type ItemChange,
	type MenuItem,
	type MenuSection,
	OFFERED_ORDER_TYPES,
	type OnlineMenu,
	type OrderingBrand,
	type OrderType,
	type SeedResult,
} from "./source";

const TEXT_ISSUE_KEYS: Readonly<Record<TextIssue, MessageKey>> = {
	empty: "settings.ordering.issue.empty",
	long: "settings.ordering.issue.long",
	space: "settings.ordering.issue.space",
	control: "settings.ordering.issue.control",
};

const DESCRIPTION_ISSUE_KEYS: Readonly<Record<DescriptionIssue, MessageKey>> = {
	...TEXT_ISSUE_KEYS,
	link: "settings.ordering.issue.link",
	phone: "settings.ordering.issue.phone",
};

export const ORDER_TYPE_KEYS: Readonly<
	Record<(typeof OFFERED_ORDER_TYPES)[number], MessageKey>
> = {
	table: "settings.ordering.type.table",
	takeaway: "settings.ordering.type.takeaway",
};

export function textIssueText(
	t: Translate,
	issue: TextIssue | null,
	max: number,
): string | null {
	return issue === null ? null : t(TEXT_ISSUE_KEYS[issue], { max });
}

function seedErrorKey(code: string): MessageKey | null {
	return code === "forbidden" ? "settings.ordering.seed.forbidden" : null;
}

export function SeedPanel({
	brand,
	member,
}: {
	readonly brand: OrderingBrand;
	readonly member: Membership;
}) {
	const t = useT();
	const access = settingsAccess("onlineMenuSeed", member);
	const [result, setResult] = useState<SeedResult | null>(null);
	const seed = useOrderingAction(
		(source, _tenantId, brandId: string) => source.seedMenu(brandId),
		["menu"],
		seedErrorKey,
	);
	return (
		<section
			aria-labelledby="online-menu-seed-title"
			className={`${PANEL_CLASS} print:hidden`}
			data-testid="online-menu-seed"
		>
			<h3 id="online-menu-seed-title" className="font-semibold">
				{t("settings.ordering.seed.title")}
			</h3>
			<p className="text-sm text-ink-muted">
				{t("settings.ordering.seed.body")}
			</p>
			{access.canWrite ? (
				<Button
					disabled={seed.busy}
					aria-busy={seed.busy || undefined}
					onClick={async () => {
						const answer = await seed.run(brand.id);
						if (answer.ok) setResult(answer.value);
					}}
					data-testid="online-menu-seed-button"
				>
					{t("settings.ordering.seed.button")}
				</Button>
			) : (
				<p className="text-sm" data-testid="online-menu-seed-owner-only">
					{t("settings.ordering.seed.ownerOnly")}
				</p>
			)}
			<OutcomeLine
				errorKey={seed.errorKey}
				doneText={
					result === null
						? null
						: t("settings.ordering.seed.done", {
								sections: result.sectionsCreated,
								items: result.itemsCreated,
								restricted: result.itemsRestricted,
							})
				}
				testId="online-menu-seed-status"
			/>
		</section>
	);
}

function sectionErrorKey(code: string): MessageKey | null {
	if (code === "invalid") return "settings.ordering.sections.refused";
	return null;
}

function SectionForm({
	section,
	busy,
	onSubmit,
	onCancel,
}: {
	readonly section: MenuSection | null;
	readonly busy: boolean;
	readonly onSubmit: (draft: SectionDraft) => void;
	readonly onCancel: () => void;
}) {
	const t = useT();
	const id = useId();
	const [draft, setDraft] = useState<SectionDraft>(() =>
		sectionDraftOf(section),
	);
	const [submitted, setSubmitted] = useState(false);
	const reading = readSectionDraft(draft);
	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setSubmitted(true);
		if (reading.change === null || busy) return;
		onSubmit(draft);
	};
	return (
		<form
			noValidate
			onSubmit={submit}
			className="grid min-w-0 gap-3 rounded-lg border border-line bg-surface p-3 sm:grid-cols-[minmax(0,1fr)_8rem]"
			data-testid="online-menu-section-form"
		>
			<Field
				id={`${id}-name`}
				label={t("settings.ordering.sections.name")}
				hint={t("settings.ordering.sections.nameHint", {
					max: SECTION_NAME_MAX,
				})}
				error={
					submitted
						? textIssueText(t, reading.nameIssue, SECTION_NAME_MAX)
						: null
				}
			>
				{(control) => (
					<input
						{...control}
						value={draft.name}
						onChange={(event) =>
							setDraft({ ...draft, name: event.target.value })
						}
						className={controlClass}
						data-testid="online-menu-section-name"
					/>
				)}
			</Field>
			<Field
				id={`${id}-sort`}
				label={t("settings.ordering.sortOrder")}
				error={
					submitted && reading.sortIssue
						? t("settings.ordering.issue.sort")
						: null
				}
			>
				{(control) => (
					<input
						{...control}
						inputMode="numeric"
						value={draft.sortOrder}
						onChange={(event) =>
							setDraft({ ...draft, sortOrder: event.target.value })
						}
						className={controlClass}
						data-testid="online-menu-section-sort"
					/>
				)}
			</Field>
			<CheckboxRow
				id={`${id}-visible`}
				label={t("settings.ordering.sections.visible")}
				checked={draft.visible}
				onChange={(visible) => setDraft({ ...draft, visible })}
				testId="online-menu-section-visible"
			/>
			<div className="flex flex-wrap gap-2 sm:col-span-2">
				<Button
					type="submit"
					disabled={busy}
					data-testid="online-menu-section-save"
				>
					{t("settings.ordering.save")}
				</Button>
				<Button tone="secondary" onClick={onCancel} disabled={busy}>
					{t("settings.ordering.cancel")}
				</Button>
			</div>
		</form>
	);
}

export function SectionsPanel({
	brand,
	menu,
	canWrite,
}: {
	readonly brand: OrderingBrand;
	readonly menu: OnlineMenu;
	readonly canWrite: boolean;
}) {
	const t = useT();
	const [editing, setEditing] = useState<string | "new" | null>(null);
	const [blocked, setBlocked] = useState<string | null>(null);
	const save = useOrderingAction(
		async (
			source,
			tenantId,
			args: { readonly sectionId: string | null; readonly draft: SectionDraft },
		) => {
			const change = readSectionDraft(args.draft).change;
			if (change === null) throw new Error("invalid section");
			if (args.sectionId === null) {
				await source.addSection(tenantId, brand.id, change);
			} else {
				await source.updateSection(args.sectionId, change);
			}
		},
		["menu"],
		sectionErrorKey,
	);
	const remove = useOrderingAction(
		(source, _tenantId, sectionId: string) => source.deleteSection(sectionId),
		["menu"],
		(code) =>
			code === "invalid" ? "settings.ordering.sections.deleteRefused" : null,
	);
	return (
		<section
			aria-labelledby="online-menu-sections-title"
			className={`${PANEL_CLASS} print:hidden`}
			data-testid="online-menu-sections"
		>
			<h3 id="online-menu-sections-title" className="font-semibold">
				{t("settings.ordering.sections.title")}
			</h3>
			{menu.sections.length === 0 ? (
				<p
					className="text-sm text-ink-muted"
					data-testid="online-menu-sections-empty"
				>
					{t("settings.ordering.sections.empty")}
				</p>
			) : null}
			<ul className="space-y-2">
				{menu.sections.map((section) => (
					<li
						key={section.id}
						className="space-y-2 rounded-lg border border-line p-3"
						data-testid="online-menu-section"
						data-section={section.name}
					>
						{editing === section.id ? (
							<SectionForm
								section={section}
								busy={save.busy}
								onCancel={() => setEditing(null)}
								onSubmit={async (draft) => {
									if ((await save.run({ sectionId: section.id, draft })).ok)
										setEditing(null);
								}}
							/>
						) : (
							<div className="flex flex-wrap items-center justify-between gap-2">
								<p className="min-w-0 font-medium">
									<span data-testid="online-menu-section-title">
										{section.name}
									</span>{" "}
									<span className="text-sm text-ink-muted">
										{section.visible
											? t("settings.ordering.sections.shown", {
													count: menu.items.filter(
														(item) => item.sectionId === section.id,
													).length,
												})
											: t("settings.ordering.sections.hidden")}
									</span>
								</p>
								{canWrite ? (
									<div className="flex flex-wrap gap-2">
										<Button
											tone="secondary"
											size="compact"
											onClick={() => {
												setBlocked(null);
												setEditing(section.id);
											}}
											data-testid="online-menu-section-edit"
										>
											{t("settings.ordering.edit")}
										</Button>
										<Button
											tone="secondary"
											size="compact"
											disabled={remove.busy}
											onClick={async () => {
												if (sectionHoldsVisibleItems(section.id, menu.items)) {
													setBlocked(section.id);
													return;
												}
												setBlocked(null);
												await remove.run(section.id);
											}}
											data-testid="online-menu-section-delete"
										>
											{t("settings.ordering.delete")}
										</Button>
									</div>
								) : null}
							</div>
						)}
						{blocked === section.id ? (
							<p
								role="alert"
								className="text-sm text-negative"
								data-testid="online-menu-section-blocked"
							>
								{t("settings.ordering.sections.deleteRefused")}
							</p>
						) : null}
					</li>
				))}
			</ul>
			{canWrite ? (
				editing === "new" ? (
					<SectionForm
						section={null}
						busy={save.busy}
						onCancel={() => setEditing(null)}
						onSubmit={async (draft) => {
							if ((await save.run({ sectionId: null, draft })).ok)
								setEditing(null);
						}}
					/>
				) : (
					<Button
						tone="secondary"
						onClick={() => setEditing("new")}
						data-testid="online-menu-section-add"
					>
						{t("settings.ordering.sections.add")}
					</Button>
				)
			) : null}
			<OutcomeLine
				errorKey={save.errorKey ?? remove.errorKey}
				doneText={null}
				testId="online-menu-sections-status"
			/>
		</section>
	);
}

function issueTextOf(
	t: Translate,
	reading: ReturnType<typeof readItemDraft>,
	field: string,
): string | null {
	const found = reading.issues.find((issue) => issue.field === field);
	if (found === undefined) return null;
	switch (found.field) {
		case "displayName":
			return t(TEXT_ISSUE_KEYS[found.issue], { max: DISPLAY_NAME_MAX });
		case "variantGroup":
			return t(TEXT_ISSUE_KEYS[found.issue], { max: VARIANT_GROUP_MAX });
		case "description":
			return t(DESCRIPTION_ISSUE_KEYS[found.issue], { max: DESCRIPTION_MAX });
		case "sortOrder":
			return t("settings.ordering.issue.sort");
		case "orderTypes":
			return t("settings.ordering.issue.orderTypes");
		case "visible":
			return found.issue === "restricted"
				? t("settings.ordering.items.restrictedHidden")
				: t("settings.ordering.items.needsSection");
	}
}

function photoErrorKey(error: unknown): MessageKey {
	if (error instanceof PhotoError) {
		return error.reason === "type"
			? "settings.ordering.photo.type"
			: error.reason === "size"
				? "settings.ordering.photo.size"
				: "settings.ordering.photo.unreadable";
	}
	return "settings.ordering.photo.unreadable";
}

function PhotoControl({
	item,
	brand,
	canWrite,
}: {
	readonly item: MenuItem;
	readonly brand: OrderingBrand;
	readonly canWrite: boolean;
}) {
	const t = useT();
	const id = useId();
	const ordering = useOrderingSource();
	const upload = useOrderingAction(
		async (source, tenantId, file: File) => {
			const resized = await resizePhoto(file, browserPhotoDevice());
			return source.uploadPhoto(tenantId, brand.id, item.id, resized);
		},
		["menu"],
		(code, error) =>
			error instanceof PhotoError
				? photoErrorKey(error)
				: code === "forbidden"
					? "settings.ordering.photo.forbidden"
					: null,
	);
	const remove = useOrderingAction(
		(source, _tenantId, itemId: string) => source.removePhoto(itemId),
		["menu"],
	);
	const thumb = item.photoPath === null ? null : thumbPathOf(item.photoPath);
	const url =
		ordering.status === "ready" && thumb !== null
			? ordering.source.photoUrl(thumb)
			: null;
	return (
		<div className="space-y-2" data-testid="online-menu-photo">
			<p className="text-sm font-medium">
				{t("settings.ordering.photo.title")}
			</p>
			{url !== null ? (
				<img
					src={url}
					alt={t("settings.ordering.photo.alt", { name: shownNameOf(item) })}
					className="aspect-square w-24 rounded-lg border border-line object-cover"
					loading="lazy"
					data-testid="online-menu-photo-image"
				/>
			) : (
				<p
					className="text-sm text-ink-muted"
					data-testid="online-menu-photo-none"
				>
					{t("settings.ordering.photo.none")}
				</p>
			)}
			{canWrite ? (
				<div className="flex flex-wrap items-center gap-2">
					<label htmlFor={`${id}-file`} className="text-sm">
						{t("settings.ordering.photo.choose")}
					</label>
					<input
						id={`${id}-file`}
						type="file"
						accept="image/webp,image/jpeg,image/png"
						disabled={upload.busy}
						className="min-h-11 max-w-full text-sm"
						data-testid="online-menu-photo-input"
						onChange={async (event) => {
							const file = event.target.files?.[0];
							event.target.value = "";
							if (file === undefined) return;
							await upload.run(file);
						}}
					/>
					{item.photoPath !== null ? (
						<Button
							tone="secondary"
							size="compact"
							disabled={remove.busy}
							onClick={() => void remove.run(item.id)}
							data-testid="online-menu-photo-remove"
						>
							{t("settings.ordering.photo.remove")}
						</Button>
					) : null}
				</div>
			) : null}
			<p className="text-xs text-ink-muted">
				{t("settings.ordering.photo.hint")}
			</p>
			<OutcomeLine
				errorKey={upload.errorKey ?? remove.errorKey}
				doneText={upload.done ? t("settings.ordering.photo.saved") : null}
				testId="online-menu-photo-status"
			/>
		</div>
	);
}

function ItemForm({
	item,
	sections,
	busy,
	onSubmit,
	onCancel,
}: {
	readonly item: MenuItem;
	readonly sections: readonly MenuSection[];
	readonly busy: boolean;
	readonly onSubmit: (change: ItemChange) => void;
	readonly onCancel: () => void;
}) {
	const t = useT();
	const id = useId();
	const [draft, setDraft] = useState<ItemDraft>(() => itemDraftOf(item));
	const [submitted, setSubmitted] = useState(false);
	const reading = readItemDraft(draft);
	const shown = (field: string) =>
		submitted ? issueTextOf(t, reading, field) : null;
	const toggleType = (type: OrderType, checked: boolean) =>
		setDraft({
			...draft,
			orderTypes: checked
				? [...draft.orderTypes, type]
				: draft.orderTypes.filter((candidate) => candidate !== type),
		});
	return (
		<form
			noValidate
			className="grid min-w-0 gap-3 rounded-lg border border-line bg-surface p-3 sm:grid-cols-2"
			data-testid="online-menu-item-form"
			onSubmit={(event) => {
				event.preventDefault();
				setSubmitted(true);
				if (reading.change === null || busy) return;
				onSubmit(reading.change);
			}}
		>
			<Field
				id={`${id}-name`}
				label={t("settings.ordering.items.displayName")}
				hint={t("settings.ordering.items.displayNameHint", {
					name: item.pos?.name ?? item.itemExternalId,
					max: DISPLAY_NAME_MAX,
				})}
				error={shown("displayName")}
			>
				{(control) => (
					<input
						{...control}
						value={draft.displayName}
						onChange={(event) =>
							setDraft({ ...draft, displayName: event.target.value })
						}
						className={controlClass}
						data-testid="online-menu-item-name"
					/>
				)}
			</Field>
			<Field
				id={`${id}-description`}
				label={t("settings.ordering.items.description")}
				hint={t("settings.ordering.items.descriptionHint", {
					max: DESCRIPTION_MAX,
				})}
				error={shown("description")}
			>
				{(control) => (
					<input
						{...control}
						value={draft.description}
						onChange={(event) =>
							setDraft({ ...draft, description: event.target.value })
						}
						className={controlClass}
						data-testid="online-menu-item-description"
					/>
				)}
			</Field>
			<Field id={`${id}-section`} label={t("settings.ordering.items.section")}>
				{(control) => (
					<select
						id={control.id}
						value={draft.sectionId ?? ""}
						onChange={(event) =>
							setDraft({
								...draft,
								sectionId:
									event.target.value === "" ? null : event.target.value,
							})
						}
						className={controlClass}
						data-testid="online-menu-item-section"
					>
						<option value="">{t("settings.ordering.items.noSection")}</option>
						{sections.map((section) => (
							<option key={section.id} value={section.id}>
								{section.name}
							</option>
						))}
					</select>
				)}
			</Field>
			<Field
				id={`${id}-sort`}
				label={t("settings.ordering.sortOrder")}
				error={shown("sortOrder")}
			>
				{(control) => (
					<input
						{...control}
						inputMode="numeric"
						value={draft.sortOrder}
						onChange={(event) =>
							setDraft({ ...draft, sortOrder: event.target.value })
						}
						className={controlClass}
						data-testid="online-menu-item-sort"
					/>
				)}
			</Field>
			<Field
				id={`${id}-group`}
				label={t("settings.ordering.items.variantGroup")}
				hint={t("settings.ordering.items.variantGroupHint")}
				error={shown("variantGroup")}
			>
				{(control) => (
					<input
						{...control}
						value={draft.variantGroup}
						onChange={(event) =>
							setDraft({ ...draft, variantGroup: event.target.value })
						}
						className={controlClass}
						data-testid="online-menu-item-group"
					/>
				)}
			</Field>
			<fieldset className="min-w-0 space-y-1">
				<legend className="text-sm font-medium">
					{t("settings.ordering.items.orderTypes")}
				</legend>
				{OFFERED_ORDER_TYPES.map((type) => (
					<CheckboxRow
						key={type}
						id={`${id}-type-${type}`}
						label={t(ORDER_TYPE_KEYS[type])}
						checked={draft.orderTypes.includes(type)}
						onChange={(checked) => toggleType(type, checked)}
						testId={`online-menu-item-type-${type}`}
					/>
				))}
				{shown("orderTypes") !== null ? (
					<p
						className="text-sm text-negative"
						data-testid="settings-field-error"
					>
						{shown("orderTypes")}
					</p>
				) : null}
			</fieldset>
			<CheckboxRow
				id={`${id}-visible`}
				label={t("settings.ordering.items.visible")}
				checked={draft.visible}
				disabled={draft.restricted}
				onChange={(visible) => setDraft({ ...draft, visible })}
				testId="online-menu-item-visible"
			/>
			<CheckboxRow
				id={`${id}-restricted`}
				label={t("settings.ordering.items.restricted")}
				checked={draft.restricted}
				onChange={(restricted) =>
					setDraft({
						...draft,
						restricted,
						visible: restricted ? false : draft.visible,
					})
				}
				testId="online-menu-item-restricted"
			/>
			{shown("visible") !== null ? (
				<p
					className="text-sm text-negative sm:col-span-2"
					data-testid="settings-field-error"
				>
					{shown("visible")}
				</p>
			) : null}
			<div className="flex flex-wrap gap-2 sm:col-span-2">
				<Button
					type="submit"
					disabled={busy}
					data-testid="online-menu-item-save"
				>
					{t("settings.ordering.save")}
				</Button>
				<Button tone="secondary" onClick={onCancel} disabled={busy}>
					{t("settings.ordering.cancel")}
				</Button>
			</div>
		</form>
	);
}

function itemErrorKey(code: string): MessageKey | null {
	return code === "invalid" ? "settings.ordering.items.refused" : null;
}

function ItemRow({
	item,
	brand,
	sections,
	canWrite,
}: {
	readonly item: MenuItem;
	readonly brand: OrderingBrand;
	readonly sections: readonly MenuSection[];
	readonly canWrite: boolean;
}) {
	const t = useT();
	const money = useMoneyText();
	const [editing, setEditing] = useState(false);
	const save = useOrderingAction(
		(source, _tenantId, change: ItemChange) =>
			source.updateItem(item.id, change),
		["menu"],
		itemErrorKey,
	);
	const quickChange = (visible: boolean): ItemChange | null => {
		const draft = { ...itemDraftOf(item), visible };
		return readItemDraft(draft).change;
	};
	const posName = item.pos?.name ?? item.itemExternalId;
	return (
		<li
			className="space-y-2 rounded-lg border border-line p-3"
			data-testid="online-menu-item"
			data-item={item.itemExternalId}
			data-visible={item.visible ? "true" : "false"}
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0">
					<p className="font-medium" data-testid="online-menu-item-title">
						{shownNameOf(item)}
					</p>
					<p className="text-xs text-ink-muted">
						{t("settings.ordering.items.posLine", {
							name: posName,
							table: money(posPriceOf(item, "table")),
							takeaway: money(posPriceOf(item, "takeaway")),
						})}
					</p>
					{item.description !== null ? (
						<p
							className="text-sm"
							data-testid="online-menu-item-description-text"
						>
							{item.description}
						</p>
					) : null}
					{item.restricted ? (
						<p
							className="text-xs font-medium text-negative"
							data-testid="online-menu-item-restricted-badge"
						>
							{t("settings.ordering.items.restrictedBadge")}
						</p>
					) : null}
					{item.pos !== null && !item.pos.active ? (
						<p className="text-xs text-ink-muted">
							{t("settings.ordering.items.posInactive")}
						</p>
					) : null}
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<CheckboxRow
						id={`online-item-visible-${item.id}`}
						label={t("settings.ordering.items.visibleShort")}
						checked={item.visible}
						disabled={
							!canWrite ||
							save.busy ||
							item.restricted ||
							(item.sectionId === null && !item.visible)
						}
						onChange={async (visible) => {
							const change = quickChange(visible);
							if (change !== null) await save.run(change);
						}}
						testId="online-menu-item-visible-toggle"
					/>
					{canWrite ? (
						<Button
							tone="secondary"
							size="compact"
							onClick={() => setEditing(!editing)}
							aria-expanded={editing}
							data-testid="online-menu-item-edit"
						>
							{t("settings.ordering.edit")}
						</Button>
					) : null}
				</div>
			</div>
			{editing ? (
				<>
					<ItemForm
						item={item}
						sections={sections}
						busy={save.busy}
						onCancel={() => setEditing(false)}
						onSubmit={async (change) => {
							if ((await save.run(change)).ok) setEditing(false);
						}}
					/>
					<PhotoControl item={item} brand={brand} canWrite={canWrite} />
				</>
			) : null}
			<OutcomeLine
				errorKey={save.errorKey}
				doneText={null}
				testId="online-menu-item-status"
			/>
		</li>
	);
}

export function ItemsPanel({
	brand,
	menu,
	canWrite,
}: {
	readonly brand: OrderingBrand;
	readonly menu: OnlineMenu;
	readonly canWrite: boolean;
}) {
	const t = useT();
	const [filter, setFilter] = useState("");
	const needle = filter.trim().toLocaleLowerCase("vi");
	const shownItems = menu.items.filter(
		(item) =>
			needle === "" ||
			shownNameOf(item).toLocaleLowerCase("vi").includes(needle) ||
			(item.pos?.name ?? "").toLocaleLowerCase("vi").includes(needle),
	);
	const groups: { key: string; title: string; items: MenuItem[] }[] = [
		...menu.sections.map((section) => ({
			key: section.id,
			title: section.name,
			items: shownItems.filter((item) => item.sectionId === section.id),
		})),
		{
			key: "none",
			title: t("settings.ordering.items.noSection"),
			items: shownItems.filter((item) => item.sectionId === null),
		},
	].filter((group) => group.items.length > 0);
	return (
		<section
			aria-labelledby="online-menu-items-title"
			className={`${PANEL_CLASS} print:hidden`}
			data-testid="online-menu-items"
		>
			<h3 id="online-menu-items-title" className="font-semibold">
				{t("settings.ordering.items.title")}
			</h3>
			<p className="text-sm text-ink-muted">
				{t("settings.ordering.items.pricesFromPos")}
			</p>
			<Field
				id="online-menu-filter"
				label={t("settings.ordering.items.filter")}
			>
				{(control) => (
					<input
						{...control}
						type="search"
						value={filter}
						onChange={(event) => setFilter(event.target.value)}
						className={controlClass}
						data-testid="online-menu-filter"
					/>
				)}
			</Field>
			{menu.items.length === 0 ? (
				<p
					className="text-sm text-ink-muted"
					data-testid="online-menu-items-empty"
				>
					{t("settings.ordering.items.empty")}
				</p>
			) : null}
			{groups.map((group) => (
				<div key={group.key} className="space-y-2">
					<h4 className="text-sm font-semibold">{group.title}</h4>
					<ul className="space-y-2">
						{group.items.map((item) => (
							<ItemRow
								key={item.id}
								item={item}
								brand={brand}
								sections={menu.sections}
								canWrite={canWrite}
							/>
						))}
					</ul>
				</div>
			))}
		</section>
	);
}

/** The brand-level part of the page: seed, sections and items. */
export function BrandMenu({
	brand,
	member,
}: {
	readonly brand: OrderingBrand;
	readonly member: Membership;
}) {
	const t = useT();
	const menu = useOnlineMenu(brand.id);
	const access = settingsAccess("onlineMenu", member);
	return (
		<div className="space-y-4" data-testid="online-menu-brand">
			<SeedPanel brand={brand} member={member} />
			{access.canWrite ? null : (
				<p
					role="note"
					className="rounded-lg border border-line bg-surface-sunken px-3 py-2 text-sm"
					data-testid="online-menu-brand-read-only"
				>
					{t("settings.ordering.brandReadOnly")}
				</p>
			)}
			{menu.isError ? (
				<p
					role="alert"
					className="text-sm text-negative"
					data-testid="online-menu-load-failed"
				>
					{t("settings.ordering.loadFailed")}
				</p>
			) : menu.data === undefined ? (
				<p role="status">{t("settings.ordering.loading")}</p>
			) : (
				<>
					<SectionsPanel
						brand={brand}
						menu={menu.data}
						canWrite={access.canWrite}
					/>
					<ItemsPanel
						brand={brand}
						menu={menu.data}
						canWrite={access.canWrite}
					/>
				</>
			)}
		</div>
	);
}
