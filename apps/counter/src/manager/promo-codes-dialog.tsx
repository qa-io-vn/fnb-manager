import { useI18n } from "@fnb/zalo-mini/i18n";
import { StatusPill } from "@fnb/zalo-mini/ui-kit";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useSession } from "../lib/session";
import { dayAndClock } from "../lib/time";
import { Dialog } from "../ui/dialog";
import { AlertIcon, CopyIcon } from "../ui/icons";
import { button, card, field as fieldClass, PlainNote } from "../ui/kit";
import {
	CODE_FIELDS,
	type CodeDraftInput,
	type CodeField,
	type CodeState,
	checkCodeDraft,
	codable,
	codeProblemKey,
	createPromoCode,
	EMPTY_CODE,
	failureKey,
	firstProblem,
	LIMITS,
	minutesUntil,
	type Offer,
	type PromoCode,
	refusalKey,
} from "./offers";

// S13 "Mã ưu đãi" of one offer: its codes (label, state, window, claims, limit per customer; never the code, which the
// server keeps only as a keyed hash) and "Tạo mã mới": the code typed (checked as the server reads it) or made by the
// server, a label, a window in Vietnam time and the limits. The new code is shown once, here, with "Sao chép mã";
// closing the dialog or making another forgets it. An expired offer takes no new code.

const CODE_TONE: Readonly<
	Record<CodeState, "positive" | "neutral" | "warning" | "badge">
> = {
	live: "positive",
	scheduled: "warning",
	used_up: "neutral",
	ended: "badge",
	off: "neutral",
};

function windowOf(
	code: Pick<PromoCode, "starts_at" | "ends_at">,
	t: (key: string, params?: Record<string, string | number>) => string,
): string {
	if (code.starts_at !== null && code.ends_at !== null)
		return t("promos.codes.between", {
			from: dayAndClock(code.starts_at),
			until: dayAndClock(code.ends_at),
		});
	if (code.starts_at !== null)
		return t("promos.codes.from", { from: dayAndClock(code.starts_at) });
	if (code.ends_at !== null)
		return t("promos.codes.until", { until: dayAndClock(code.ends_at) });
	return t("promos.codes.always");
}

export function PromoCodesDialog({
	offer,
	onClose,
	onCreated,
}: {
	readonly offer: Offer;
	readonly onClose: () => void;
	readonly onCreated: () => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const id = useId();
	const [input, setInput] = useState<CodeDraftInput>(EMPTY_CODE);
	const [tried, setTried] = useState(false);
	const [server, setServer] = useState<{
		readonly field: string;
		readonly problem: string;
	} | null>(null);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [made, setMade] = useState<string | null>(null);
	const [copied, setCopied] = useState<"copied" | "failed" | null>(null);
	const sending = useRef(false);
	const madeSection = useRef<HTMLElement>(null);
	// the new code takes the focus, so it is read out at once
	useEffect(() => {
		if (made !== null) madeSection.current?.focus();
	}, [made]);
	const checked = checkCodeDraft(input, Date.now());
	const problems: Readonly<Partial<Record<string, string>>> = {
		...(tried ? checked.problems : {}),
		...(server === null ? {} : { [server.field]: server.problem }),
	};
	const fieldId = (name: CodeField) => `${id}-${name}`;
	const errorId = (name: CodeField) => `${id}-${name}-error`;
	const hintId = (name: CodeField) => `${id}-${name}-hint`;
	const words = (name: CodeField): string | null => {
		const problem = problems[name];
		return problem === undefined ? null : t(codeProblemKey(name, problem));
	};
	const set = (patch: Partial<CodeDraftInput>) => {
		setInput((previous) => ({ ...previous, ...patch }));
		setServer(null);
		setMessage(null);
	};

	const submit = () => {
		if (sending.current) return;
		setTried(true);
		setMessage(null);
		const request = checked.request;
		if (request === null) {
			const first = firstProblem(checked.problems, CODE_FIELDS);
			if (first !== null) document.getElementById(`${id}-${first}`)?.focus();
			return;
		}
		sending.current = true;
		setBusy(true);
		createPromoCode(client, offer.id, request).then(
			(answer) => {
				sending.current = false;
				setBusy(false);
				if (answer.state === "created" && answer.code !== null) {
					setMade(answer.code);
					setCopied(null);
					setInput(EMPTY_CODE);
					setTried(false);
					onCreated();
					return;
				}
				if (answer.field !== null && answer.refusal !== null) {
					setServer({ field: answer.field, problem: answer.refusal });
					document.getElementById(`${id}-${answer.field}`)?.focus();
					return;
				}
				setMessage(
					t(refusalKey(answer.refusal), {
						minutes: minutesUntil(answer.retry_at, Date.now()),
					}),
				);
			},
			(error: unknown) => {
				sending.current = false;
				setBusy(false);
				setMessage(t(failureKey(error)));
			},
		);
	};

	const copy = (code: string) => {
		const clipboard = navigator.clipboard;
		if (clipboard === undefined) {
			setCopied("failed");
			return;
		}
		clipboard.writeText(code).then(
			() => setCopied("copied"),
			() => setCopied("failed"),
		);
	};

	const textField = (
		name: CodeField,
		label: string,
		value: string,
		onChange: (value: string) => void,
		hint: string | null,
		extra: { readonly type?: string; readonly numeric?: boolean } = {},
	): ReactNode => (
		<div className="flex flex-col gap-1">
			<label htmlFor={fieldId(name)} className="font-bold">
				{label}
			</label>
			<input
				id={fieldId(name)}
				type={extra.type ?? "text"}
				className={`${fieldClass} ${words(name) === null ? "" : "border-2 border-negative"}`}
				value={value}
				autoComplete="off"
				autoCapitalize={name === "code" ? "characters" : undefined}
				spellCheck={name === "code" ? false : undefined}
				inputMode={extra.numeric === true ? "numeric" : undefined}
				aria-invalid={words(name) !== null}
				aria-describedby={
					[
						hint === null ? null : hintId(name),
						words(name) === null ? null : errorId(name),
					]
						.filter((part) => part !== null)
						.join(" ") || undefined
				}
				onChange={(event) => onChange(event.target.value)}
				data-testid={`code-field-${name}`}
			/>
			{hint === null ? null : (
				<p id={hintId(name)} className="text-sm text-ink-muted">
					{hint}
				</p>
			)}
			<div aria-live="polite">
				{words(name) === null ? null : (
					<p
						id={errorId(name)}
						className="flex items-start gap-1 text-sm font-bold text-negative"
						data-testid={`code-error-${name}`}
					>
						<AlertIcon size={16} />
						<span>{words(name)}</span>
					</p>
				)}
			</div>
		</div>
	);

	return (
		<Dialog
			title={t("promos.codes.title")}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			size="lg"
			testId="promo-codes-dialog"
			footer={
				codable(offer) ? (
					<>
						<button
							type="button"
							className={button.secondary}
							onClick={onClose}
							disabled={busy}
						>
							{t("common.close")}
						</button>
						<button
							type="button"
							className={button.primary}
							onClick={submit}
							disabled={busy}
							aria-busy={busy}
							data-testid="code-create"
						>
							{busy ? t("promos.sending") : t("promos.code.create")}
						</button>
					</>
				) : undefined
			}
		>
			<div className="flex flex-col gap-4">
				<p className="text-body break-words">
					{t("promos.codes.lead", { name: offer.name })}
				</p>
				{made === null ? null : (
					<section
						ref={madeSection}
						tabIndex={-1}
						className="flex flex-col gap-2 rounded-card-2xl border-2 border-positive bg-positive-soft p-4 focus-visible:outline-2 focus-visible:outline-focus"
						aria-labelledby={`${id}-made`}
						data-testid="code-made"
					>
						<h3 id={`${id}-made`} className="font-bold">
							{t("promos.code.created")}
						</h3>
						<output
							className="block select-all break-all font-mono text-2xl font-extrabold tracking-wider"
							data-testid="code-made-text"
						>
							{made}
						</output>
						<p className="text-body font-bold" data-testid="code-made-once">
							{t("promos.code.once")}
						</p>
						<div className="flex flex-wrap items-center gap-3">
							<button
								type="button"
								className={button.secondary}
								onClick={() => copy(made)}
								data-testid="code-copy"
							>
								<CopyIcon />
								{t("promos.code.copy")}
							</button>
							<span
								role="status"
								className="text-sm font-bold"
								data-testid="code-copied"
							>
								{copied === null
									? ""
									: t(
											copied === "copied"
												? "promos.code.copied"
												: "promos.code.copyFailed",
										)}
							</span>
						</div>
					</section>
				)}
				{offer.codes.length === 0 ? (
					<PlainNote testId="codes-empty">{t("promos.codes.empty")}</PlainNote>
				) : (
					<ul className="flex flex-col gap-2" data-testid="codes-list">
						{offer.codes.map((code) => (
							<li
								key={code.id}
								className={`${card} flex flex-col gap-1 p-3`}
								data-testid="code-row"
								data-code={code.id}
								data-state={code.state}
							>
								<p className="flex flex-wrap items-center gap-2">
									<span
										className="min-w-0 break-words font-bold"
										data-testid="code-label"
									>
										{code.label}
									</span>
									<StatusPill tone={CODE_TONE[code.state]} testId="code-state">
										{t(`promos.codeState.${code.state}`)}
									</StatusPill>
								</p>
								<p className="text-sm text-ink-muted" data-testid="code-terms">
									{[
										code.total_limit === null
											? t("promos.codes.claimsOpen", { claimed: code.claimed })
											: t("promos.codes.claims", {
													claimed: code.claimed,
													total: code.total_limit,
												}),
										t("promos.codes.perLogin", { count: code.per_login_limit }),
										windowOf(code, t),
									].join(" · ")}
								</p>
							</li>
						))}
					</ul>
				)}
				{offer.codes_total > offer.codes.length ? (
					<p className="text-sm text-ink-muted" data-testid="codes-more">
						{t("promos.codes.more", {
							shown: offer.codes.length,
							total: offer.codes_total,
						})}
					</p>
				) : null}
				<p className="text-sm text-ink-muted">{t("promos.codes.secret")}</p>
				{offer.state === "draft" || offer.state === "off" ? (
					<PlainNote tone="warning" testId="codes-not-running">
						{t("promos.codes.draftNote")}
					</PlainNote>
				) : null}
				{codable(offer) ? (
					<form
						className="flex flex-col gap-4"
						noValidate
						onSubmit={(event) => {
							event.preventDefault();
							submit();
						}}
						data-testid="code-form"
					>
						<h3 className="text-lg font-extrabold">{t("promos.code.form")}</h3>
						{textField(
							"code",
							t("promos.code.code"),
							input.code,
							(value) => set({ code: value }),
							t("promos.code.codeHint"),
						)}
						{textField(
							"label",
							t("promos.code.label"),
							input.label,
							(value) => set({ label: value }),
							t("promos.code.labelHint", { max: LIMITS.label }),
						)}
						<div className="grid gap-4 sm:grid-cols-2">
							{textField(
								"starts_at",
								t("promos.code.startsAt"),
								input.startsAt,
								(value) => set({ startsAt: value }),
								t("promos.code.windowHint"),
								{ type: "datetime-local" },
							)}
							{textField(
								"ends_at",
								t("promos.code.endsAt"),
								input.endsAt,
								(value) => set({ endsAt: value }),
								t("promos.code.windowHint"),
								{ type: "datetime-local" },
							)}
						</div>
						<div className="grid gap-4 sm:grid-cols-2">
							{textField(
								"total_limit",
								t("promos.code.totalLimit"),
								input.totalLimit,
								(value) => set({ totalLimit: value }),
								t("promos.code.totalLimitHint"),
								{ numeric: true },
							)}
							{textField(
								"per_login_limit",
								t("promos.code.perLogin"),
								input.perLoginLimit,
								(value) => set({ perLoginLimit: value }),
								t("promos.code.perLoginHint"),
								{ numeric: true },
							)}
						</div>
						{message === null ? null : (
							<PlainNote tone="negative" testId="code-message">
								{message}
							</PlainNote>
						)}
					</form>
				) : (
					<PlainNote testId="codes-expired">
						{t("promos.codes.expired")}
					</PlainNote>
				)}
			</div>
		</Dialog>
	);
}
