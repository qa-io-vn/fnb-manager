import { useI18n } from "@fnb/zalo-mini/i18n";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { Dialog } from "../ui/dialog";
import { AlertIcon } from "../ui/icons";
import { button, field as fieldClass, PlainNote } from "../ui/kit";
import {
	checkOfferDraft,
	createOffer,
	EMPTY_DRAFT,
	failureKey,
	firstProblem,
	LIMITS,
	minutesUntil,
	newRequestId,
	OFFER_FIELDS,
	OFFER_KINDS,
	type OfferDraftInput,
	type OfferField,
	type OffersPage,
	offerProblemKey,
	refusalKey,
} from "./offers";

// S13 "+ Tạo ưu đãi mới" (GA-135): the draft form. Its checks are the server's (checkOfferDraft mirrors
// app.manager_create_offer field by field); each problem is said under its field (aria-invalid, aria-describedby), the
// focus goes to the first, and a refusal of the server lands on the field it names. One request id per opening, so a
// second tap or a lost answer saves one draft. The draft waits for the owner's approval, whoever saves it.

const ISO_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

function FieldError({
	id,
	words,
	testId,
}: {
	readonly id: string;
	readonly words: string | null;
	readonly testId: string;
}) {
	return (
		<div aria-live="polite">
			{words === null ? null : (
				<p
					id={id}
					className="flex items-start gap-1 text-sm font-bold text-negative"
					data-testid={testId}
				>
					<AlertIcon size={16} />
					<span>{words}</span>
				</p>
			)}
		</div>
	);
}

export function OfferFormDialog({
	page,
	onClose,
	onSaved,
}: {
	readonly page: OffersPage;
	readonly onClose: () => void;
	readonly onSaved: (words: string) => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { store } = useStore();
	const id = useId();
	const [input, setInput] = useState<OfferDraftInput>(EMPTY_DRAFT);
	const [tried, setTried] = useState(false);
	const [server, setServer] = useState<{
		readonly field: string;
		readonly problem: string;
	} | null>(null);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const requestId = useRef(newRequestId());
	const sending = useRef(false);
	const context = useMemo(
		() => ({
			today: page.today,
			capPercent: page.cap_percent,
			menu: new Set(page.menu.map((item) => item.id)),
			brandStores: new Set(page.stores.map((one) => one.id)),
		}),
		[page],
	);
	const checked = checkOfferDraft(input, context);
	const problems: Readonly<Partial<Record<string, string>>> = {
		...(tried ? checked.problems : {}),
		...(server === null ? {} : { [server.field]: server.problem }),
	};
	const fieldId = (name: OfferField) => `${id}-${name}`;
	const errorId = (name: OfferField) => `${id}-${name}-error`;
	const hintId = (name: OfferField) => `${id}-${name}-hint`;
	const words = (name: OfferField): string | null => {
		const problem = problems[name];
		return problem === undefined
			? null
			: t(offerProblemKey(name, problem), { cap: page.cap_percent });
	};
	const described = (name: OfferField, hint: boolean) =>
		[hint ? hintId(name) : null, words(name) === null ? null : errorId(name)]
			.filter((part) => part !== null)
			.join(" ") || undefined;
	const set = (patch: Partial<OfferDraftInput>) => {
		setInput((previous) => ({ ...previous, ...patch }));
		setServer(null);
		setMessage(null);
	};
	const focusField = (name: string) => {
		document.getElementById(`${id}-${name}`)?.focus();
	};

	const submit = () => {
		if (sending.current) return;
		setTried(true);
		setMessage(null);
		const request = checked.request;
		if (request === null) {
			const first = firstProblem(checked.problems, OFFER_FIELDS);
			if (first !== null) focusField(first);
			return;
		}
		sending.current = true;
		setBusy(true);
		createOffer(client, store.id, {
			request_id: requestId.current,
			...request,
		}).then(
			(answer) => {
				sending.current = false;
				setBusy(false);
				if (answer.state === "created") {
					onSaved(
						t(answer.replayed ? "promos.form.replayed" : "promos.form.saved", {
							name: answer.offer?.name ?? request.name,
						}),
					);
					return;
				}
				if (answer.field !== null && answer.refusal !== null) {
					setServer({ field: answer.field, problem: answer.refusal });
					focusField(answer.field);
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

	const kind = input.kind;
	const gift = kind === "free_item" || kind === "free_upgrade";
	const discount = kind === "percent_off" || kind === "amount_off";
	const categories = useMemo(() => {
		const groups = new Map<string, { id: string; name: string }[]>();
		for (const item of page.menu) {
			const group = groups.get(item.category) ?? [];
			group.push({ id: item.id, name: item.name });
			groups.set(item.category, group);
		}
		return [...groups.entries()];
	}, [page.menu]);

	const textField = (
		name: OfferField,
		label: string,
		value: string,
		onChange: (value: string) => void,
		hint: string | null,
		extra: { readonly numeric?: boolean; readonly multiline?: boolean } = {},
	): ReactNode => {
		const shared = {
			id: fieldId(name),
			className: `${fieldClass} ${words(name) === null ? "" : "border-2 border-negative"}`,
			value,
			"aria-invalid": words(name) !== null,
			"aria-describedby": described(name, hint !== null),
			"data-testid": `promo-field-${name}`,
		};
		return (
			<div className="flex flex-col gap-1">
				<label htmlFor={fieldId(name)} className="font-bold">
					{label}
				</label>
				{extra.multiline === true ? (
					<textarea
						{...shared}
						rows={3}
						className={`${shared.className} py-2`}
						onChange={(event) => onChange(event.target.value)}
					/>
				) : (
					<input
						{...shared}
						autoComplete="off"
						inputMode={extra.numeric === true ? "numeric" : undefined}
						onChange={(event) => onChange(event.target.value)}
					/>
				)}
				{hint === null ? null : (
					<p id={hintId(name)} className="text-sm text-ink-muted">
						{hint}
					</p>
				)}
				<FieldError
					id={errorId(name)}
					words={words(name)}
					testId={`promo-error-${name}`}
				/>
			</div>
		);
	};

	const itemChooser = (
		name: "items" | "excluded",
		legend: string,
		chosen: readonly string[],
		onChange: (ids: string[]) => void,
	): ReactNode => (
		<fieldset
			className="flex flex-col gap-1"
			data-testid={`promo-field-${name}`}
		>
			<legend className="pb-1 font-bold">{legend}</legend>
			<p id={hintId(name)} className="text-sm text-ink-muted">
				{t("promos.form.itemsHint", {
					max: name === "items" ? LIMITS.items : LIMITS.excluded,
				})}
			</p>
			<div className="flex max-h-56 flex-col gap-2 overflow-y-auto rounded-card-xl border-card border-line p-2">
				{categories.map(([category, items], groupIndex) => (
					<div key={category} className="flex flex-col">
						<p className="px-1 text-sm font-bold text-ink-muted">{category}</p>
						{items.map((item, index) => (
							<label
								key={item.id}
								className="flex min-h-11 items-center gap-3 rounded-card-xl px-1 hover:bg-surface-sunken"
							>
								<input
									id={
										groupIndex === 0 && index === 0 ? fieldId(name) : undefined
									}
									type="checkbox"
									className="size-5 shrink-0"
									checked={chosen.includes(item.id)}
									aria-invalid={words(name) !== null}
									aria-describedby={described(name, true)}
									onChange={(event) =>
										onChange(
											event.target.checked
												? [...chosen, item.id]
												: chosen.filter((one) => one !== item.id),
										)
									}
								/>
								<span className="break-words">{item.name}</span>
							</label>
						))}
					</div>
				))}
			</div>
			<FieldError
				id={errorId(name)}
				words={words(name)}
				testId={`promo-error-${name}`}
			/>
		</fieldset>
	);

	return (
		<Dialog
			title={t("promos.form.title")}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			size="lg"
			testId="promo-draft-form"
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
						onClick={submit}
						disabled={busy}
						aria-busy={busy}
						data-testid="promo-save"
					>
						{busy ? t("promos.sending") : t("promos.form.save")}
					</button>
				</>
			}
		>
			<form
				className="flex flex-col gap-5"
				noValidate
				onSubmit={(event) => {
					event.preventDefault();
					submit();
				}}
			>
				<p className="text-body">{t("promos.form.lead")}</p>
				<fieldset
					className="flex flex-col gap-1"
					data-testid="promo-field-kind"
				>
					<legend className="pb-2 font-bold">{t("promos.form.kind")}</legend>
					<div className="grid gap-1 sm:grid-cols-2">
						{OFFER_KINDS.map((value, index) => (
							<label
								key={value}
								className="flex min-h-12 items-start gap-3 rounded-card-xl px-2 py-2 hover:bg-surface-sunken"
							>
								<input
									id={index === 0 ? fieldId("kind") : undefined}
									type="radio"
									name={`${id}-kind`}
									className="mt-1 size-5 shrink-0"
									checked={kind === value}
									onChange={() => set({ kind: value })}
									aria-invalid={words("kind") !== null}
									aria-describedby={described("kind", false)}
									data-testid={`promo-kind-${value}`}
									{...(index === 0 ? { "data-autofocus": true } : {})}
								/>
								<span className="flex flex-col">
									<span className="font-semibold">
										{t(`promos.kind.${value}`)}
									</span>
									<span className="text-sm text-ink-muted">
										{t(`promos.form.kindHint.${value}`, {
											cap: page.cap_percent,
										})}
									</span>
								</span>
							</label>
						))}
					</div>
					<FieldError
						id={errorId("kind")}
						words={words("kind")}
						testId="promo-error-kind"
					/>
				</fieldset>
				{textField(
					"name",
					t("promos.form.name"),
					input.name,
					(value) => set({ name: value }),
					t("promos.form.nameHint", { max: LIMITS.name }),
				)}
				{textField(
					"description",
					t("promos.form.description"),
					input.description,
					(value) => set({ description: value }),
					t("promos.form.descriptionHint", { max: LIMITS.description }),
					{ multiline: true },
				)}
				{kind === "percent_off" ? (
					<div className="grid gap-4 sm:grid-cols-2">
						{textField(
							"percent",
							t("promos.form.percent"),
							input.percent,
							(value) => set({ percent: value }),
							t("promos.form.percentHint", { cap: page.cap_percent }),
							{ numeric: true },
						)}
						{textField(
							"max_amount",
							t("promos.form.maxAmount"),
							input.maxAmount,
							(value) => set({ maxAmount: value }),
							t("promos.form.maxAmountHint"),
							{ numeric: true },
						)}
					</div>
				) : null}
				{kind === "amount_off"
					? textField(
							"amount",
							t("promos.form.amount"),
							input.amount,
							(value) => set({ amount: value }),
							t("promos.form.amountHint", { cap: page.cap_percent }),
							{ numeric: true },
						)
					: null}
				{kind === null
					? null
					: textField(
							"min_bill",
							t("promos.form.minBill"),
							input.minBill,
							(value) => set({ minBill: value }),
							t("promos.form.minBillHint"),
							{ numeric: true },
						)}
				{kind === null
					? null
					: itemChooser(
							"items",
							t(gift ? "promos.form.itemsGift" : "promos.form.itemsDiscount"),
							input.items,
							(ids) => set({ items: ids }),
						)}
				{discount && input.items.length === 0
					? itemChooser(
							"excluded",
							t("promos.form.excluded"),
							input.excluded,
							(ids) => set({ excluded: ids }),
						)
					: null}
				<div className="grid gap-4 sm:grid-cols-2">
					<div className="flex flex-col gap-1">
						<label htmlFor={fieldId("valid_from")} className="font-bold">
							{t("promos.form.validFrom")}
						</label>
						<input
							id={fieldId("valid_from")}
							type="date"
							className={`${fieldClass} ${words("valid_from") === null ? "" : "border-2 border-negative"}`}
							value={input.validFrom}
							min={page.today}
							aria-invalid={words("valid_from") !== null}
							aria-describedby={described("valid_from", true)}
							onChange={(event) => set({ validFrom: event.target.value })}
							data-testid="promo-field-valid_from"
						/>
						<p id={hintId("valid_from")} className="text-sm text-ink-muted">
							{t("promos.form.datesHint")}
						</p>
						<FieldError
							id={errorId("valid_from")}
							words={words("valid_from")}
							testId="promo-error-valid_from"
						/>
					</div>
					<div className="flex flex-col gap-1">
						<label htmlFor={fieldId("valid_until")} className="font-bold">
							{t("promos.form.validUntil")}
						</label>
						<input
							id={fieldId("valid_until")}
							type="date"
							className={`${fieldClass} ${words("valid_until") === null ? "" : "border-2 border-negative"}`}
							value={input.validUntil}
							min={input.validFrom === "" ? page.today : input.validFrom}
							aria-invalid={words("valid_until") !== null}
							aria-describedby={described("valid_until", true)}
							onChange={(event) => set({ validUntil: event.target.value })}
							data-testid="promo-field-valid_until"
						/>
						<p id={hintId("valid_until")} className="text-sm text-ink-muted">
							{t("promos.form.datesHint")}
						</p>
						<FieldError
							id={errorId("valid_until")}
							words={words("valid_until")}
							testId="promo-error-valid_until"
						/>
					</div>
				</div>
				<div className="grid gap-4 sm:grid-cols-2">
					{textField(
						"valid_days",
						t("promos.form.validDays"),
						input.validDays,
						(value) => set({ validDays: value }),
						t("promos.form.validDaysHint", { max: LIMITS.validDays }),
						{ numeric: true },
					)}
					{textField(
						"per_customer",
						t("promos.form.perCustomer"),
						input.perCustomer,
						(value) => set({ perCustomer: value }),
						t("promos.form.perCustomerHint", { max: LIMITS.perCustomer }),
						{ numeric: true },
					)}
				</div>
				<fieldset
					className="flex flex-col gap-2"
					data-testid="promo-field-window"
				>
					<legend className="sr-only">{t("promos.form.windowOn")}</legend>
					<label className="flex min-h-11 items-center gap-3">
						<input
							id={fieldId("window")}
							type="checkbox"
							className="size-5 shrink-0"
							checked={input.windowOn}
							aria-invalid={words("window") !== null}
							aria-describedby={described("window", true)}
							onChange={(event) => set({ windowOn: event.target.checked })}
							data-testid="promo-window-on"
						/>
						<span className="font-bold">{t("promos.form.windowOn")}</span>
					</label>
					<p id={hintId("window")} className="text-sm text-ink-muted">
						{t("promos.form.windowHint")}
					</p>
					{input.windowOn ? (
						<>
							{/* biome-ignore lint/a11y/useSemanticElements: the days are a group of check boxes inside the window's fieldset */}
							<div
								role="group"
								aria-label={t("promos.form.windowDays")}
								className="flex flex-wrap gap-2"
							>
								{ISO_DAYS.map((day) => (
									<label
										key={day}
										className="flex min-h-11 min-w-14 items-center justify-center gap-2 rounded-control border-outline border-edge px-3"
									>
										<input
											type="checkbox"
											className="size-5"
											checked={input.windowDays.includes(day)}
											aria-label={t(`promos.day.${day}`)}
											onChange={(event) =>
												set({
													windowDays: event.target.checked
														? [...input.windowDays, day]
														: input.windowDays.filter((one) => one !== day),
												})
											}
											data-testid={`promo-window-day-${day}`}
										/>
										<span aria-hidden="true">
											{t(`promos.dayShort.${day}`)}
										</span>
									</label>
								))}
							</div>
							<div className="grid grid-cols-2 gap-4">
								<label className="flex flex-col gap-1">
									<span className="font-bold">
										{t("promos.form.windowFrom")}
									</span>
									<input
										type="time"
										className={fieldClass}
										value={input.windowFrom}
										onChange={(event) =>
											set({ windowFrom: event.target.value })
										}
										data-testid="promo-window-from"
									/>
								</label>
								<label className="flex flex-col gap-1">
									<span className="font-bold">{t("promos.form.windowTo")}</span>
									<input
										type="time"
										className={fieldClass}
										value={input.windowTo}
										onChange={(event) => set({ windowTo: event.target.value })}
										data-testid="promo-window-to"
									/>
								</label>
							</div>
						</>
					) : null}
					<FieldError
						id={errorId("window")}
						words={words("window")}
						testId="promo-error-window"
					/>
				</fieldset>
				{page.stores.length > 1 ? (
					<fieldset
						className="flex flex-col gap-1"
						data-testid="promo-field-stores"
					>
						<legend className="pb-1 font-bold">
							{t("promos.form.stores")}
						</legend>
						<label className="flex min-h-11 items-center gap-3">
							<input
								id={fieldId("stores")}
								type="checkbox"
								className="size-5 shrink-0"
								checked={input.allStores}
								aria-invalid={words("stores") !== null}
								aria-describedby={described("stores", false)}
								onChange={(event) => set({ allStores: event.target.checked })}
								data-testid="promo-all-stores"
							/>
							<span>{t("promos.form.allStores")}</span>
						</label>
						{input.allStores
							? null
							: page.stores.map((one) => (
									<label
										key={one.id}
										className="flex min-h-11 items-center gap-3 pl-8"
									>
										<input
											type="checkbox"
											className="size-5 shrink-0"
											checked={input.stores.includes(one.id)}
											onChange={(event) =>
												set({
													stores: event.target.checked
														? [...input.stores, one.id]
														: input.stores.filter((id) => id !== one.id),
												})
											}
										/>
										<span className="break-words">{one.name}</span>
									</label>
								))}
						<FieldError
							id={errorId("stores")}
							words={words("stores")}
							testId="promo-error-stores"
						/>
					</fieldset>
				) : null}
				{tried && checked.request === null ? (
					<p
						className="text-sm font-bold text-negative"
						data-testid="promo-form-summary"
					>
						{t("promos.problem.summary")}
					</p>
				) : null}
				{message === null ? null : (
					<PlainNote tone="negative" testId="promo-form-message">
						{message}
					</PlainNote>
				)}
			</form>
		</Dialog>
	);
}
