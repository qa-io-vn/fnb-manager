import { type FormEvent, useState } from "react";
import { Button } from "../../components/ui/button";
import { type MessageKey, type Translate, useT } from "../../i18n";
import type { SettingsAccess } from "../access";
import {
	DISPLAY_NAME_MAX,
	type DisplayNameIssue,
	readDisplayName,
} from "../display-name";
import { controlClass, Field } from "../forms/field";
import { UNAVAILABLE_CLASS } from "../forms/save-bar";
import { ReadOnlyNotice } from "../read-only-notice";
import type { StoreProfile } from "../source";

const ISSUE_KEYS: Readonly<Record<DisplayNameIssue, MessageKey | null>> = {
	// a store's name may be cleared, so an empty field is never an issue
	empty: null,
	tooLong: "settings.store.displayName.issue.tooLong",
	controlChars: "settings.store.displayName.issue.controlChars",
	markup: "settings.store.displayName.issue.markup",
};

export type StoreNameOutcome =
	| { readonly kind: "idle" }
	| {
			readonly kind: "saved";
			readonly state: "saved" | "unchanged";
			readonly cleared: boolean;
	  }
	| { readonly kind: "refused"; readonly errorKey: MessageKey };

export interface StoreNameFormProps {
	readonly profile: StoreProfile;
	readonly access: SettingsAccess;
	readonly saving: boolean;
	readonly outcome: StoreNameOutcome;
	/** the name to save, or null to clear it (the apps show the POS name again) */
	readonly onSave: (displayName: string | null) => void;
	readonly onEdit: () => void;
}

function outcomeText(t: Translate, outcome: StoreNameOutcome): string {
	if (outcome.kind === "refused") return t(outcome.errorKey);
	if (outcome.kind === "saved") {
		if (outcome.state === "unchanged") {
			return t("settings.store.displayName.unchanged");
		}
		return t(
			outcome.cleared
				? "settings.store.displayName.cleared"
				: "settings.store.displayName.saved",
		);
	}
	return "";
}

/**
 * Cài đặt → Cửa hàng, "Tên hiển thị" (ADR-081): the owner's name for the store, beside the name on the POS. An owner of
 * the store types it and saves it, or clears it back to the POS name (owner_set_store_name); everyone else reads it.
 * The form checks what app.display_name_valid checks, so a refusal of the server is rare; its words come from the
 * same rule. The name is always written as text.
 */
export function StoreNameForm({
	profile,
	access,
	saving,
	outcome,
	onSave,
	onEdit,
}: StoreNameFormProps) {
	const t = useT();
	const id = `store-name-${profile.storeId.replace(/[^A-Za-z0-9_-]/g, "-")}`;
	const posName = profile.posName ?? profile.name;
	const saved = profile.displayName ?? null;
	const savedText = saved ?? "";
	const [synced, setSynced] = useState(savedText);
	const [draft, setDraft] = useState(savedText);
	if (synced !== savedText) {
		setSynced(savedText);
		setDraft(savedText);
	}
	if (!access.canWrite) {
		return (
			<div className="min-w-0 space-y-2" data-testid="store-display-name">
				<dl>
					<dt className="text-sm font-medium">
						{t("settings.store.displayName.label")}
					</dt>
					<dd className="break-words" data-testid="store-display-name-value">
						{saved ?? t("settings.store.displayName.unset")}
					</dd>
				</dl>
				<ReadOnlyNotice
					access={access}
					messages={{
						ownerOnly: "settings.store.displayName.readOnly",
						scope: "settings.store.displayName.readOnly",
						role: "settings.store.displayName.readOnly",
					}}
					testId="store-display-name-read-only"
				/>
			</div>
		);
	}
	const reading = readDisplayName(draft, true);
	const issueKey = reading.issue === null ? null : ISSUE_KEYS[reading.issue];
	const changed = reading.value !== savedText;
	const canSave = changed && issueKey === null && !saving;
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!canSave) return;
		onSave(reading.value === "" ? null : reading.value);
	};
	const status = saving ? t("settings.saving") : outcomeText(t, outcome);
	return (
		<form
			className="min-w-0 space-y-2"
			noValidate
			onSubmit={submit}
			data-testid="store-display-name"
		>
			<p className="text-sm text-ink-muted">
				{t("settings.store.displayName.lead")}
			</p>
			<Field
				id={`${id}-input`}
				label={t("settings.store.displayName.label")}
				hint={t(
					saved === null
						? "settings.store.displayName.hint"
						: "settings.store.displayName.hintSet",
					{ pos: posName, max: DISPLAY_NAME_MAX },
				)}
				error={
					issueKey === null || !changed
						? null
						: t(issueKey, { max: DISPLAY_NAME_MAX })
				}
			>
				{(control) => (
					<input
						{...control}
						type="text"
						autoComplete="off"
						spellCheck={false}
						value={draft}
						placeholder={posName}
						readOnly={saving}
						onChange={(event) => {
							setDraft(event.target.value);
							onEdit();
						}}
						className={controlClass}
						data-testid="store-display-name-input"
					/>
				)}
			</Field>
			<div className="flex flex-wrap items-center gap-2">
				<Button
					type="submit"
					tone="secondary"
					size="compact"
					aria-disabled={!canSave || undefined}
					className={UNAVAILABLE_CLASS}
					data-testid="store-display-name-save"
				>
					{t("settings.store.displayName.save")}
				</Button>
				{saved === null ? null : (
					<Button
						tone="secondary"
						size="compact"
						aria-disabled={saving || undefined}
						className={UNAVAILABLE_CLASS}
						onClick={() => {
							if (saving) return;
							setDraft("");
							onSave(null);
						}}
						data-testid="store-display-name-use-pos"
					>
						{t("settings.store.displayName.usePos")}
					</Button>
				)}
			</div>
			<p
				role="status"
				className={
					outcome.kind === "refused" && !saving
						? "text-sm text-negative"
						: "text-sm text-ink-muted"
				}
				data-testid="store-display-name-status"
			>
				{status}
			</p>
		</form>
	);
}
