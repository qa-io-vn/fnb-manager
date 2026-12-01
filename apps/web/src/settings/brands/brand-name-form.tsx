import "./messages";
import { useId, useState } from "react";
import { type MessageKey, useT } from "../../i18n";
import type { Formatters } from "../../lib/format";
import type { SettingsAccess } from "../access";
import { AuditLine } from "../forms/audit-line";
import { controlClass, Field } from "../forms/field";
import { SaveBar } from "../forms/save-bar";
import { ReadOnlyNotice } from "../read-only-notice";
import type { BrandEntry } from "../source";
import { type ProfileOutcome, profileStatusOf } from "../store/profile-outcome";
import {
	BRAND_NAME_MAX,
	type BrandNameIssue,
	readBrandName,
} from "./brand-name";

export const BRAND_NAME_ISSUE_KEYS: Readonly<
	Record<BrandNameIssue, MessageKey>
> = {
	empty: "settings.brands.name.issue.empty",
	tooLong: "settings.brands.name.issue.tooLong",
	controlChars: "settings.brands.name.issue.controlChars",
	markup: "settings.brands.name.issue.markup",
};

export interface BrandNameFormProps {
	readonly brand: BrandEntry;
	readonly access: SettingsAccess;
	readonly formatters: Formatters;
	readonly timeZone: string;
	readonly saving: boolean;
	readonly outcome: ProfileOutcome;
	readonly onSave: (displayName: string) => void;
	readonly onEdit: () => void;
}

/**
 * The brand's display name (ADR-081: every app, report, ticket and Zalo message shows it): a field and a save bar for an
 * owner with every store (brands_update_for_owners), and for everyone else the name read-only with the reason. The name
 * is always written as text.
 */
export function BrandNameForm({
	brand,
	access,
	formatters,
	timeZone,
	saving,
	outcome,
	onSave,
	onEdit,
}: BrandNameFormProps) {
	const t = useT();
	const ids = useId();
	const saved = brand.displayName;
	const [synced, setSynced] = useState(saved);
	const [draft, setDraft] = useState(saved);
	if (synced !== saved) {
		setSynced(saved);
		setDraft(saved);
	}
	if (!access.canWrite) {
		return (
			<div className="min-w-0 space-y-2">
				<dl data-testid="brand-name-value">
					<dt className="text-sm font-medium">
						{t("settings.brands.name.label")}
					</dt>
					<dd className="break-words">{saved}</dd>
				</dl>
				<ReadOnlyNotice
					access={access}
					messages={{
						ownerOnly: "settings.brands.name.readOnly",
						scope: "settings.brands.name.readOnly",
						role: "settings.brands.name.readOnly",
					}}
					testId="brand-name-read-only"
				/>
			</div>
		);
	}
	const reading = readBrandName(draft);
	const pendingCount = reading.value === saved ? 0 : 1;
	return (
		<div className="min-w-0 space-y-3" data-testid="brand-name-form">
			<Field
				id={`${ids}-name`}
				label={t("settings.brands.name.label")}
				hint={t("settings.brands.name.hint", { max: BRAND_NAME_MAX })}
				error={
					reading.issue === null || pendingCount === 0
						? null
						: t(BRAND_NAME_ISSUE_KEYS[reading.issue], { max: BRAND_NAME_MAX })
				}
			>
				{(control) => (
					<input
						{...control}
						type="text"
						autoComplete="off"
						spellCheck={false}
						value={draft}
						readOnly={saving}
						onChange={(event) => {
							setDraft(event.target.value);
							onEdit();
						}}
						className={controlClass}
						data-testid="brand-name-input"
					/>
				)}
			</Field>
			<AuditLine
				entry={brand.audit}
				formatters={formatters}
				timeZone={timeZone}
			/>
			<SaveBar
				label={t("settings.brands.name.saveBar", { brand: saved })}
				pendingCount={pendingCount}
				canSave={reading.issue === null}
				saving={saving}
				onSave={() => {
					if (reading.issue === null && pendingCount > 0) onSave(reading.value);
				}}
				onCancel={() => {
					setDraft(saved);
					onEdit();
				}}
				status={profileStatusOf(
					t,
					outcome,
					pendingCount,
					reading.issue !== null && pendingCount > 0,
				)}
			/>
		</div>
	);
}
