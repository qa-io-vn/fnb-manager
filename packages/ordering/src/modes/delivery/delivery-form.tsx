import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	DELIVERY_ADDRESS_MAX,
	DELIVERY_NOTE_MAX,
	type DeliveryField,
	type DeliveryFieldProblem,
	type DeliveryZone,
	oneLine,
	RECEIVER_NAME_MAX,
} from "@fnb/zalo-mini/ordering";
import { kitButton, PriceText } from "@fnb/zalo-mini/ui-kit";
import { type ReactNode, useId } from "react";
import { kicker, Panel } from "../../parts";
import { PRICE_MARK, splitAtPrice } from "../../price-mark";
import { CheckControl } from "../../ui";
import {
	feeWords,
	fieldProblemKey,
	freeFromHint,
	minimumOf,
	zoneFee,
} from "./delivery";
import type { DeliveryDetails } from "./memory";

// C05's "THÔNG TIN GIAO HÀNG" (ADR-078; the owner's rules for delivery): the zone (a fixed line when the store has
// one, else a choice of its zones, each with its fee or "Miễn phí giao", "Miễn phí giao từ …" while it costs
// something, "~{n} phút" and its minimum), the address on one line with a counter, the receiver (the Zalo name when
// shared), the phone typed by the customer and a note for the shipper; "Lưu thông tin giao cho lần sau", unticked by
// default, which keeps them on this phone only; and what the address and the phone are used for, with the privacy
// notice. A field says what is wrong once the customer left it or tried to order; every value is written as text,
// never as markup.

const fieldClass =
	"min-h-12 w-full rounded-field border-field border-line-strong bg-surface-raised px-4 text-base text-ink";

function WarnIcon() {
	return (
		<svg
			aria-hidden="true"
			width="18"
			height="18"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			className="shrink-0"
		>
			<path d="M12 4l9 16H3zM12 10v4M12 17h.01" />
		</svg>
	);
}

/** A message with one price in it: the text around PRICE_MARK and a PriceText in its place. */
export function WithPrice({
	text,
	amount,
}: {
	readonly text: string;
	readonly amount: number;
}) {
	const [before, after] = splitAtPrice(text);
	return (
		<>
			{before}
			{after === null ? null : (
				<>
					<PriceText amount={amount} tone="inherit" />
					{after}
				</>
			)}
		</>
	);
}

/** A zone's fee for this basket, its free-from hint, its minutes and its minimum. */
function ZoneFacts({
	zone,
	subtotal,
}: {
	readonly zone: DeliveryZone;
	readonly subtotal: number | null;
}) {
	const { t } = useI18n();
	const fee = feeWords(subtotal === null ? zone.fee : zoneFee(zone, subtotal));
	const hint = fee.kind === "fee" ? freeFromHint(zone) : null;
	const minimum = minimumOf(zone);
	return (
		<span className="flex flex-col gap-0.5 text-[13px] text-ink">
			<span className="flex flex-wrap items-center gap-x-2">
				<span
					className="font-bold"
					data-testid="delivery-zone-fee"
					data-free={fee.kind === "free"}
				>
					{fee.kind === "free" ? (
						t("checkout.zoneFree")
					) : (
						<WithPrice
							text={t("checkout.zoneFee", { amount: PRICE_MARK })}
							amount={fee.amount}
						/>
					)}
				</span>
				<span aria-hidden="true">·</span>
				<span data-testid="delivery-zone-eta">
					{t("checkout.zoneEta", { minutes: zone.etaMinutes })}
				</span>
			</span>
			{hint === null ? null : (
				<span data-testid="delivery-zone-free-from">
					<WithPrice
						text={t("checkout.zoneFreeFrom", { amount: PRICE_MARK })}
						amount={hint}
					/>
				</span>
			)}
			{minimum === null ? null : (
				<span data-testid="delivery-zone-minimum">
					<WithPrice
						text={t("checkout.zoneMinimum", { amount: PRICE_MARK })}
						amount={minimum}
					/>
				</span>
			)}
		</span>
	);
}

function FieldError({
	id,
	field,
	message,
}: {
	readonly id: string;
	readonly field: DeliveryField;
	readonly message: string | null;
}) {
	return (
		<div aria-live="polite">
			{message === null ? null : (
				<p
					id={id}
					className="flex items-start gap-1 text-[13px] font-bold text-negative"
					data-testid={`delivery-${field}-error`}
				>
					<WarnIcon />
					<span>{message}</span>
				</p>
			)}
		</div>
	);
}

interface FieldProps {
	readonly field: DeliveryField;
	readonly label: string;
	readonly optional?: boolean;
	readonly message: string | null;
	readonly counter?: { readonly count: number; readonly max: number };
	readonly children: (ids: {
		readonly id: string;
		readonly describedBy: string | undefined;
	}) => ReactNode;
}

function Field({
	field,
	label,
	optional = false,
	message,
	counter,
	children,
}: FieldProps) {
	const { t } = useI18n();
	const id = useId();
	const errorId = `${id}-error`;
	const countId = `${id}-count`;
	const describedBy =
		[counter === undefined ? null : countId, message === null ? null : errorId]
			.filter((part) => part !== null)
			.join(" ") || undefined;
	return (
		<div className="flex flex-col gap-1">
			<label htmlFor={id} className="text-[15px] font-bold text-ink">
				{label}
				{optional ? (
					<span className="font-normal text-ink-muted">
						{" "}
						{t("checkout.optional")}
					</span>
				) : null}
			</label>
			{children({ id, describedBy })}
			{counter === undefined ? null : (
				<p
					id={countId}
					className={`text-[13px] ${counter.count > counter.max ? "font-bold text-negative" : "text-ink-muted"}`}
					data-testid={`delivery-${field}-count`}
				>
					{t("checkout.count", { count: counter.count, max: counter.max })}
				</p>
			)}
			<FieldError id={errorId} field={field} message={message} />
		</div>
	);
}

export interface DeliveryFormProps {
	readonly zones: readonly DeliveryZone[];
	/** the zone the order goes to: the only one, or the customer's choice */
	readonly zone: DeliveryZone | null;
	readonly draft: DeliveryDetails;
	readonly onChange: (draft: DeliveryDetails) => void;
	readonly onBlur: (field: DeliveryField) => void;
	/** the problems to show now: of the fields left or of every field once the customer tried to order */
	readonly problems: Partial<Record<DeliveryField, DeliveryFieldProblem>>;
	/** a field the server refused, with the words of its refusal */
	readonly refused: {
		readonly field: DeliveryField;
		readonly message: string;
	} | null;
	/** the basket's subtotal, for the fee each zone takes on it */
	readonly subtotal: number | null;
	readonly disabled: boolean;
	/** the shop published no privacy notice: no delivery can be ordered */
	readonly policyMissing: boolean;
	readonly fieldRef: (
		field: DeliveryField,
	) => (element: HTMLElement | null) => void;
	readonly onPrivacy: () => void;
	/** "Lưu thông tin giao cho lần sau": unticked by default; unticking forgets what the phone kept */
	readonly save: boolean;
	readonly onSave: (save: boolean) => void;
	/**
	 * The id of a heading of the screen that already names the form (the web's details screen is titled "Thông tin giao
	 * hàng"): the form is labelled by it and shows no kicker of its own. Left out, the form shows its kicker as before.
	 */
	readonly labelledBy?: string;
}

export function DeliveryForm({
	zones,
	zone,
	draft,
	onChange,
	onBlur,
	problems,
	refused,
	subtotal,
	disabled,
	policyMissing,
	fieldRef,
	onPrivacy,
	save,
	onSave,
	labelledBy,
}: DeliveryFormProps) {
	const { t } = useI18n();
	const headingId = useId();
	const saveId = useId();
	const zoneErrorId = useId();
	const message = (field: DeliveryField): string | null => {
		const problem = problems[field];
		if (problem !== undefined)
			return t(fieldProblemKey(field, problem), {
				max:
					field === "address"
						? DELIVERY_ADDRESS_MAX
						: field === "note"
							? DELIVERY_NOTE_MAX
							: RECEIVER_NAME_MAX,
			});
		return refused?.field === field ? refused.message : null;
	};
	const set = (patch: Partial<DeliveryDetails>) =>
		onChange({ ...draft, ...patch });
	const invalid = (field: DeliveryField) => message(field) !== null;
	const zoneMessage = message("zone");
	return (
		<section
			className="flex flex-col gap-2"
			aria-labelledby={labelledBy ?? headingId}
			data-testid="checkout-delivery"
		>
			{labelledBy === undefined ? (
				<h2 id={headingId} className={kicker}>
					{t("checkout.deliveryInfo")}
				</h2>
			) : null}
			<Panel>
				{zones.length === 1 && zone !== null ? (
					<div
						className="flex flex-col gap-1"
						data-testid="delivery-zone-fixed"
						data-zone-id={zone.id}
					>
						<p className="text-[13px] text-ink-muted">{t("checkout.zone")}</p>
						<p className="text-[15px] font-bold text-ink">{zone.name}</p>
						<p
							className="text-[13px] text-ink-muted break-words"
							data-testid="delivery-zone-areas"
						>
							{zone.areaNames.join(", ")}
						</p>
						<ZoneFacts zone={zone} subtotal={subtotal} />
					</div>
				) : (
					<fieldset
						className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
						data-testid="delivery-zones"
						aria-describedby={zoneMessage === null ? undefined : zoneErrorId}
					>
						<legend className="pb-1 text-[15px] font-bold text-ink">
							{t("checkout.zoneChoose")}
						</legend>
						{zones.map((option, index) => {
							const selected = option.id === zone?.id;
							return (
								<label
									key={option.id}
									className={`relative flex min-h-16 items-start gap-3 rounded-card border-field p-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus ${selected ? "border-accent bg-surface-raised" : "border-line-strong bg-surface-raised"}`}
									data-testid="delivery-zone"
									data-zone-id={option.id}
									data-selected={selected}
								>
									<input
										ref={index === 0 ? fieldRef("zone") : undefined}
										type="radio"
										name={`${headingId}-zone`}
										value={option.id}
										checked={selected}
										disabled={disabled}
										aria-invalid={zoneMessage !== null}
										onChange={() => set({ zone: option.id })}
										onBlur={() => onBlur("zone")}
										className="absolute inset-0 m-0 size-full cursor-pointer appearance-none rounded-card opacity-0"
									/>
									<span
										aria-hidden="true"
										className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border-2 ${selected ? "border-accent" : "border-line-strong"}`}
									>
										{selected ? (
											<span className="size-3 rounded-full bg-accent" />
										) : null}
									</span>
									<span className="flex min-w-0 flex-col gap-0.5">
										<span className="text-[15px] font-bold text-ink">
											{option.name}
										</span>
										<span className="text-[13px] text-ink-muted break-words">
											{option.areaNames.join(", ")}
										</span>
										<ZoneFacts zone={option} subtotal={subtotal} />
									</span>
								</label>
							);
						})}
						<FieldError id={zoneErrorId} field="zone" message={zoneMessage} />
					</fieldset>
				)}
				<Field
					field="address"
					label={t("checkout.address")}
					message={message("address")}
					counter={{
						count: [...oneLine(draft.address)].length,
						max: DELIVERY_ADDRESS_MAX,
					}}
				>
					{({ id, describedBy }) => (
						<textarea
							id={id}
							ref={fieldRef("address")}
							rows={2}
							value={draft.address}
							placeholder={t("checkout.addressPlaceholder")}
							autoComplete="street-address"
							disabled={disabled}
							aria-required="true"
							aria-invalid={invalid("address")}
							aria-describedby={describedBy}
							onChange={(event) => set({ address: event.target.value })}
							onBlur={() => onBlur("address")}
							className={`${fieldClass} resize-none py-3 ${invalid("address") ? "border-2 border-negative" : ""}`}
							data-testid="delivery-address"
						/>
					)}
				</Field>
				<Field
					field="receiverName"
					label={t("checkout.receiverName")}
					message={message("receiverName")}
				>
					{({ id, describedBy }) => (
						<input
							id={id}
							ref={fieldRef("receiverName")}
							type="text"
							value={draft.receiverName}
							autoComplete="name"
							disabled={disabled}
							aria-required="true"
							aria-invalid={invalid("receiverName")}
							aria-describedby={describedBy}
							onChange={(event) => set({ receiverName: event.target.value })}
							onBlur={() => onBlur("receiverName")}
							className={`${fieldClass} ${invalid("receiverName") ? "border-2 border-negative" : ""}`}
							data-testid="delivery-name"
						/>
					)}
				</Field>
				<Field
					field="receiverPhone"
					label={t("checkout.receiverPhone")}
					message={message("receiverPhone")}
				>
					{({ id, describedBy }) => (
						<input
							id={id}
							ref={fieldRef("receiverPhone")}
							type="tel"
							inputMode="tel"
							value={draft.receiverPhone}
							placeholder={t("checkout.receiverPhonePlaceholder")}
							autoComplete="tel"
							disabled={disabled}
							aria-required="true"
							aria-invalid={invalid("receiverPhone")}
							aria-describedby={describedBy}
							onChange={(event) => set({ receiverPhone: event.target.value })}
							onBlur={() => onBlur("receiverPhone")}
							className={`${fieldClass} ${invalid("receiverPhone") ? "border-2 border-negative" : ""}`}
							data-testid="delivery-phone"
						/>
					)}
				</Field>
				<Field
					field="note"
					label={t("checkout.deliveryNote")}
					optional
					message={message("note")}
					counter={{
						count: [...oneLine(draft.note)].length,
						max: DELIVERY_NOTE_MAX,
					}}
				>
					{({ id, describedBy }) => (
						<input
							id={id}
							ref={fieldRef("note")}
							type="text"
							value={draft.note}
							placeholder={t("checkout.deliveryNotePlaceholder")}
							autoComplete="off"
							disabled={disabled}
							aria-invalid={invalid("note")}
							aria-describedby={describedBy}
							onChange={(event) => set({ note: event.target.value })}
							onBlur={() => onBlur("note")}
							className={`${fieldClass} ${invalid("note") ? "border-2 border-negative" : ""}`}
							data-testid="delivery-note"
						/>
					)}
				</Field>
				<div className="flex items-start gap-3" data-testid="delivery-save-row">
					<CheckControl
						id={saveId}
						kind="checkbox"
						checked={save}
						disabled={disabled}
						describedBy={`${saveId}-hint`}
						testId="delivery-save"
						onChange={onSave}
					/>
					<span className="flex min-w-0 flex-col gap-0.5 pt-2">
						<label htmlFor={saveId} className="text-[15px] font-bold text-ink">
							{t("checkout.deliverySave")}
						</label>
						<span id={`${saveId}-hint`} className="text-[13px] text-ink-muted">
							{t("checkout.deliverySaveHint")}
						</span>
					</span>
				</div>
				<p
					className="text-[13px] leading-relaxed text-ink"
					data-testid="delivery-privacy"
				>
					{t("checkout.deliveryPrivacy")}{" "}
					<button
						type="button"
						className={`${kitButton.quiet} -my-2 px-1 text-[13px]`}
						onClick={onPrivacy}
						data-testid="delivery-privacy-open"
					>
						{t("checkout.deliveryPrivacyOpen")}
					</button>
				</p>
				{policyMissing ? (
					<p
						role="alert"
						className="rounded-card bg-negative-soft px-4 py-3 text-body text-ink"
						data-testid="delivery-no-privacy"
					>
						{t("checkout.deliveryNoPrivacy")}
					</p>
				) : null}
			</Panel>
		</section>
	);
}
