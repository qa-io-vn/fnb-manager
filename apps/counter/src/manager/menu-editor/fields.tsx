import { useI18n } from "@fnb/zalo-mini/i18n";
import { Toggle } from "@fnb/zalo-mini/ui-kit";
import type { ReactNode } from "react";
import { GlobeIcon } from "../../ui/icons";
import { field } from "../../ui/kit";

/** The VI / EN tag beside a label (screens 17 to 19). */
export function LangTag({ lang }: { readonly lang: "vi" | "en" }) {
	return (
		<span className="rounded-full bg-surface-sunken px-2 py-0.5 text-xs font-bold text-ink-muted uppercase">
			{lang}
		</span>
	);
}

/** "Chưa có tiếng Anh": what a customer reading English sees instead (the Vietnamese text). */
export function NoEnglish({
	id,
	what,
}: {
	readonly id: string;
	readonly what: string;
}) {
	const { t } = useI18n();
	return (
		<p id={id} className="flex flex-wrap items-center gap-x-2 text-sm">
			<span className="inline-flex items-center gap-1 font-bold text-warning">
				<GlobeIcon size={16} />
				{t("menuEdit.noEnglish")}
			</span>{" "}
			<span className="text-ink-muted">{what}</span>
		</p>
	);
}

/** One line of text, or a short description (still one line: Enter does not break it). */
export function TextField({
	id,
	label,
	lang,
	value,
	onChange,
	max,
	problem,
	hint,
	placeholder,
	multiline = false,
	testId,
}: {
	readonly id: string;
	readonly label: string;
	readonly lang?: "vi" | "en" | undefined;
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly max: number;
	readonly problem: string | null;
	/** a line under the field (a help or "Chưa có tiếng Anh"), with its own id */
	readonly hint?: { readonly id: string; readonly node: ReactNode } | undefined;
	readonly placeholder?: string | undefined;
	readonly multiline?: boolean;
	readonly testId?: string | undefined;
}) {
	const problemId = `${id}-problem`;
	const describedBy =
		[problem === null ? null : problemId, hint?.id ?? null]
			.filter((part) => part !== null)
			.join(" ") || undefined;
	const common = {
		id,
		value,
		maxLength: max,
		placeholder,
		lang: lang === "en" ? "en" : undefined,
		"aria-invalid": problem === null ? undefined : true,
		"aria-describedby": describedBy,
		"data-testid": testId,
	} as const;
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<label htmlFor={id} className="flex items-center gap-2 font-bold">
				{label}
				{lang === undefined ? null : <LangTag lang={lang} />}
			</label>
			{multiline ? (
				<textarea
					{...common}
					rows={2}
					className={`${field} py-2 leading-snug ${problem === null ? "" : "border-negative"}`}
					onKeyDown={(event) => {
						if (event.key === "Enter") event.preventDefault();
					}}
					onChange={(event) =>
						onChange(event.target.value.replace(/\s*[\r\n]+\s*/g, " "))
					}
				/>
			) : (
				<input
					{...common}
					className={`${field} ${problem === null ? "" : "border-negative"}`}
					onChange={(event) => onChange(event.target.value)}
				/>
			)}
			{problem === null ? null : (
				<p id={problemId} className="text-sm font-bold text-negative">
					{problem}
				</p>
			)}
			{hint === undefined ? null : hint.node}
		</div>
	);
}

/** A labelled switch of a form: the label and its help on the left, the switch and its state word on the right. */
export function SwitchRow({
	label,
	help,
	checked,
	stateLabel,
	onChange,
	testId,
}: {
	readonly label: string;
	readonly help?: string | undefined;
	readonly checked: boolean;
	readonly stateLabel: string;
	readonly onChange: (next: boolean) => void;
	readonly testId?: string | undefined;
}) {
	return (
		<div className="flex items-center gap-3 py-3">
			<div className="min-w-0 flex-1">
				<p className="font-bold">{label}</p>
				{help === undefined ? null : (
					<p className="text-sm text-ink-muted">{help}</p>
				)}
			</div>
			<Toggle
				label={label}
				checked={checked}
				stateLabel={stateLabel}
				onChange={onChange}
				{...(testId === undefined ? {} : { testId })}
			/>
		</div>
	);
}
