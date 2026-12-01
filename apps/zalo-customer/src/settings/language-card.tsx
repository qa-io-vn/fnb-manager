import type { Language } from "@fnb/zalo-mini";
import {
	type CustomerLanguage,
	effectiveLanguage,
} from "@fnb/zalo-mini/loyalty";
import { useI18n, useLanguageChoice } from "@fnb/zalo-mini/react";
import { useId, useState } from "react";
import { useCustomerData } from "../data/customer-data";
import { Card } from "../ui";

// Screen 28 (ADR-080): Tôi → Cài đặt → "Ngôn ngữ · Language" with "Theo Zalo" (the default, Zalo's own language, named
// under it), "Tiếng Việt" and "English". The choice is kept on the phone at once and the whole app follows it without
// losing the basket or the screen (the shell holds it above the catalogues); a member's choice is saved on their
// profile as well (customer_set_language), a visitor's stays on the phone. A save that fails leaves the phone's choice
// in place and says so: the app saves it again the next time it opens (LanguageSync). Each language is named in its own
// words, and the heading carries both, so a customer who cannot read the current language still finds it.

const OPTIONS: readonly CustomerLanguage[] = ["follow_zalo", "vi", "en"];

function optionLang(
	option: CustomerLanguage,
	language: Language,
): Language | undefined {
	if (option === "follow_zalo") return undefined;
	return option === language ? undefined : option;
}

export function LanguageCard() {
	const { t, language } = useI18n();
	const choice = useLanguageChoice();
	const { member, client } = useCustomerData();
	const titleId = useId();
	const name = useId();
	const [notSaved, setNotSaved] = useState(false);
	const [announced, setAnnounced] = useState(false);
	if (choice === null)
		return <p className="text-sm text-ink-muted">{t("settings.language")}</p>;
	const select = (next: CustomerLanguage) => {
		if (next === choice.choice) return;
		choice.choose(next);
		setAnnounced(true);
		setNotSaved(false);
		// a member's choice goes to their profile too; a visitor keeps it on the phone only
		if (member && client !== null)
			client.setLanguage(next).then(
				() => undefined,
				() => setNotSaved(true),
			);
	};
	const zaloNow = effectiveLanguage("follow_zalo", choice.zaloLanguage);
	const other: Language = language === "vi" ? "en" : "vi";
	return (
		<Card labelledBy={titleId} testId="settings-language">
			<h2 id={titleId} className="text-lg font-semibold text-ink">
				{t("settings.languageTitle")}
				{/* a space a screen reader keeps: the name reads "Ngôn ngữ Language", not as one word */}{" "}
				<span aria-hidden="true">· </span>
				<span lang={other}>{t("settings.languageTitleOther")}</span>
			</h2>
			<fieldset
				className="m-0 flex min-w-0 flex-col border-0 p-0"
				data-testid="language-options"
				data-choice={choice.choice}
			>
				<legend className="sr-only">{t("settings.languageLegend")}</legend>
				{OPTIONS.map((option) => {
					const label =
						option === "follow_zalo"
							? t("settings.languageFollow")
							: t(`settings.languageName.${option}`);
					const note =
						option === "follow_zalo"
							? t("settings.languageFollowNow", {
									language: t(`settings.languageName.${zaloNow}`),
								})
							: option === "en"
								? t("settings.languageEnglishNote")
								: null;
					const selected = choice.choice === option;
					// the whole row is the radio's target (at least 44 px, as every radio card of the app): the input
					// covers it unseen and the circle is drawn, its ring and dot in the accent when chosen
					return (
						<label
							key={option}
							className="relative flex min-h-14 cursor-pointer items-center gap-3 rounded-card-xl px-1 py-1 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus"
							lang={optionLang(option, language)}
							data-testid="language-option"
							data-language={option}
							data-selected={selected}
						>
							<input
								type="radio"
								name={name}
								value={option}
								checked={selected}
								onChange={() => select(option)}
								className="absolute inset-0 m-0 size-full cursor-pointer appearance-none rounded-card-xl opacity-0"
								data-testid={`language-${option}`}
							/>
							<span
								aria-hidden="true"
								className={`flex size-6 shrink-0 items-center justify-center rounded-full border-2 ${selected ? "border-accent" : "border-line-strong"}`}
							>
								{selected ? (
									<span className="size-3 rounded-full bg-accent" />
								) : null}
							</span>
							<span className="flex min-w-0 flex-col">
								<span className="text-[15px] font-bold text-ink">{label}</span>
								{note === null ? null : (
									<span className="text-[13px] text-ink-muted">{note}</span>
								)}
							</span>
						</label>
					);
				})}
			</fieldset>
			<p className="text-[13px] text-ink-muted">{t("settings.languageNote")}</p>
			{notSaved ? (
				<p
					role="status"
					className="text-[13px] text-ink"
					data-testid="language-not-saved"
				>
					{t("settings.languageNotSaved")}
				</p>
			) : null}
			<p className="sr-only" aria-live="polite" data-testid="language-announce">
				{announced
					? t("settings.languageChanged", {
							language: t(`settings.languageName.${language}`),
						})
					: ""}
			</p>
		</Card>
	);
}
