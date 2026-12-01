import { useI18n } from "@fnb/zalo-mini/i18n";
import { kitButton } from "@fnb/zalo-mini/ui-kit";
import { useId, useState } from "react";
import { useSession } from "../../lib/session";
import {
	type EditorGroup,
	type ManagerMenu,
	MENU_LIMITS,
	moved,
	saveMenuGroup,
	validateGroup,
} from "../../menu/menu-editor-api";
import { Dialog } from "../../ui/dialog";
import { DownIcon, UpIcon } from "../../ui/icons";
import { button, PlainNote } from "../../ui/kit";
import { SwitchRow, TextField } from "./fields";
import {
	blankGroupDraft,
	type GroupDraft,
	groupDraft,
	groupRequestOf,
	maxOf,
	mergeGroup,
	orderedGroups,
	problemsByField,
	ruleKey,
} from "./model";
import { HandleText } from "./reorder";
import { failureWords, refusalWords } from "./words";

/**
 * "Sửa nhóm" (screen 18): a group's name, its small line under the name and its closing line as the printed menu has
 * them, each in Vietnamese and English, whether the customer app shows it, and its place (Lên / Xuống, saved at once,
 * as the handle in the list does). "Lưu nhóm" is one call with the version read; a conflict keeps what was typed for
 * the fields changed here and takes the rest from what is there now. "Thêm nhóm" opens it empty.
 */
export function GroupSheet({
	menu,
	brand,
	group,
	onClose,
	onSaved,
	reorder,
	reload,
}: {
	readonly menu: ManagerMenu;
	readonly brand: string;
	/** null: "Thêm nhóm" */
	readonly group: EditorGroup | null;
	readonly onClose: () => void;
	readonly onSaved: (group: EditorGroup, wasNew: boolean) => void;
	readonly reorder: (
		order: readonly string[],
		seen: readonly string[],
	) => Promise<void>;
	readonly reload: () => Promise<unknown>;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const uid = useId();
	const [base, setBase] = useState<EditorGroup | null>(group);
	const [draft, setDraft] = useState<GroupDraft>(() =>
		group === null ? blankGroupDraft(brand) : groupDraft(group),
	);
	const [tried, setTried] = useState(false);
	const [busy, setBusy] = useState(false);
	const [moving, setMoving] = useState<readonly string[] | null>(null);
	const [message, setMessage] = useState<string | null>(null);
	const request = groupRequestOf(draft);
	const problems = problemsByField(validateGroup(request));
	const problemOf = (field: string): string | null => {
		const rule = tried ? problems.get(field) : undefined;
		return rule === undefined
			? null
			: t(ruleKey(field, rule), { max: maxOf(field, "group") });
	};
	const set = (patch: Partial<GroupDraft>) => setDraft({ ...draft, ...patch });
	const id = (name: string) => `${uid}-${name}`;
	const ids = orderedGroups(menu).map((each) => each.id);
	const order = moving ?? ids;
	const index = base === null ? -1 : order.indexOf(base.id);

	const move = async (delta: number) => {
		if (base === null || index < 0) return;
		const next = moved(ids, ids.indexOf(base.id), delta);
		if (next === ids) return;
		setMoving(next);
		setMessage(null);
		await reorder(next, ids);
		setMoving(null);
	};

	const save = async () => {
		setTried(true);
		if (problems.size > 0) {
			const first = [...problems.keys()][0];
			if (first !== undefined) document.getElementById(id(first))?.focus();
			return;
		}
		setBusy(true);
		setMessage(null);
		try {
			const answer = await saveMenuGroup(client, request, base?.version ?? 0);
			if (answer.state === "saved" && answer.value !== null) {
				onSaved(answer.value, base === null);
				return;
			}
			if (
				answer.state === "conflict" &&
				answer.value !== null &&
				base !== null
			) {
				setDraft(mergeGroup(draft, base, answer.value));
				setBase(answer.value);
				setMessage(t("menuEdit.group.conflict"));
			} else
				setMessage(
					answer.state === "conflict"
						? t("menuEdit.conflict")
						: refusalWords(answer.refusal, t),
				);
			await reload();
		} catch (error) {
			setMessage(failureWords(error, t));
		} finally {
			setBusy(false);
		}
	};

	const text = (
		name: keyof GroupDraft & string,
		label: string,
		lang: "vi" | "en",
		max: number,
		extra?: { readonly placeholder?: string; readonly help?: string },
	) => (
		<TextField
			id={id(name)}
			label={label}
			lang={lang}
			value={String(draft[name])}
			onChange={(value) => set({ [name]: value } as Partial<GroupDraft>)}
			max={max}
			problem={problemOf(name)}
			placeholder={extra?.placeholder}
			hint={
				extra?.help === undefined
					? undefined
					: {
							id: id(`${name}-help`),
							node: (
								<p id={id(`${name}-help`)} className="text-sm text-ink-muted">
									{extra.help}
								</p>
							),
						}
			}
			testId={`menu-group-${name}`}
		/>
	);

	return (
		<Dialog
			title={
				group === null
					? t("menuEdit.group.newTitle")
					: t("menuEdit.group.title", { name: group.name })
			}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			testId="menu-group-sheet"
			footer={
				<>
					<button
						type="button"
						className={button.secondary}
						onClick={onClose}
						disabled={busy}
					>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						className={button.primary}
						onClick={() => void save()}
						disabled={busy}
						data-testid="menu-group-save"
					>
						{busy ? t("menuEdit.saving") : t("menuEdit.group.save")}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-4">
				{message === null ? null : (
					<PlainNote tone="negative" testId="menu-group-message">
						{message}
					</PlainNote>
				)}
				<div className="grid gap-4 sm:grid-cols-2">
					{text("name", t("menuEdit.group.name"), "vi", MENU_LIMITS.groupName)}
					{text(
						"name_en",
						t("menuEdit.item.nameEn"),
						"en",
						MENU_LIMITS.groupName,
					)}
					{text(
						"subtitle_vi",
						t("menuEdit.group.subtitle"),
						"vi",
						MENU_LIMITS.subtitle,
						{
							placeholder: t("menuEdit.group.subtitleExample"),
							help: t("menuEdit.group.subtitleHelp"),
						},
					)}
					{text(
						"subtitle_en",
						t("menuEdit.group.subtitle"),
						"en",
						MENU_LIMITS.subtitle,
					)}
					{text(
						"tagline_vi",
						t("menuEdit.group.tagline"),
						"vi",
						MENU_LIMITS.tagline,
						{
							help: t("menuEdit.group.taglineHelp"),
						},
					)}
					{text(
						"tagline_en",
						t("menuEdit.group.tagline"),
						"en",
						MENU_LIMITS.tagline,
					)}
				</div>
				<div className="divide-y divide-line border-y border-line">
					<SwitchRow
						label={t("menuEdit.how.inApp")}
						help={t("menuEdit.group.inAppHelp")}
						checked={draft.in_app}
						stateLabel={
							draft.in_app ? t("menuEdit.how.shown") : t("menuEdit.how.hidden")
						}
						onChange={(in_app) => set({ in_app })}
						testId="menu-group-in-app"
					/>
				</div>
				{base === null ? null : (
					<div className="flex flex-col gap-2">
						<p className="font-bold">{t("menuEdit.group.place")}</p>
						<div className="flex flex-wrap items-center gap-2">
							<span
								className="flex-1 text-body"
								aria-live="polite"
								data-testid="menu-group-position"
							>
								{t("menuEdit.group.position", {
									position: index + 1,
									count: order.length,
								})}
							</span>
							<button
								type="button"
								className={kitButton.secondary}
								disabled={index <= 0 || moving !== null}
								onClick={() => void move(-1)}
								data-testid="menu-group-up"
							>
								<UpIcon size={20} />
								{t("menuEdit.reorder.up")}
							</button>
							<button
								type="button"
								className={kitButton.secondary}
								disabled={
									index < 0 || index >= order.length - 1 || moving !== null
								}
								onClick={() => void move(1)}
								data-testid="menu-group-down"
							>
								<DownIcon size={20} />
								{t("menuEdit.reorder.down")}
							</button>
						</div>
						<p className="text-sm text-ink-muted">
							<HandleText
								text={(handle) => t("menuEdit.group.orDrag", { handle })}
							/>
						</p>
					</div>
				)}
			</div>
		</Dialog>
	);
}
