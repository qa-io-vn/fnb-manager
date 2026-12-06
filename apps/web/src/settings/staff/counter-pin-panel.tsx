import { type FormEvent, useId, useState } from "react";
import { Button } from "../../components/ui/button";
import { type MessageKey, useT } from "../../i18n";
import { todayIn } from "../../lib/business-dates";
import { useFormatters } from "../../state/formatters";
import { useReadyTenantScope } from "../../state/tenant-scope";
import { useMyCounterPin } from "../queries";
import {
	type SettingsWrite,
	useSettingsMutation,
} from "../use-settings-mutation";
import {
	type CounterPin,
	type CounterPinDraft,
	counterPinErrorKey,
	counterPinProblems,
	pinDigits,
} from "./counter-pin";

/**
 * The counter's email and PIN sign-in on the web app (ADR-087): a roster row's sign-in email with when its PIN was set,
 * and a form that sets or resets it (an email, a PIN of 4 to 6 digits typed twice, never shown back); the owner's or
 * manager's own on the staff page. The PIN leaves the browser once, to the database, which keeps only its hash.
 */

const FIELD_CLASS =
	"min-h-11 w-full rounded-md border border-line-strong bg-surface px-3 text-base text-ink focus-visible:outline-2 focus-visible:outline-focus";

export function CounterPinForm({
	initialEmail,
	busy,
	errorKey,
	onSubmit,
	onCancel,
	testId = "counter-pin-form",
}: {
	readonly initialEmail: string;
	readonly busy: boolean;
	readonly errorKey: MessageKey | null;
	readonly onSubmit: (email: string, pin: string) => void;
	readonly onCancel?: () => void;
	readonly testId?: string;
}) {
	const t = useT();
	const id = useId();
	const [draft, setDraft] = useState<CounterPinDraft>({
		email: initialEmail,
		pin: "",
		confirm: "",
	});
	const [tried, setTried] = useState(false);
	const problems = counterPinProblems(draft);
	const shown = tried ? problems : { email: null, pin: null, confirm: null };
	const submit = (event: FormEvent) => {
		event.preventDefault();
		setTried(true);
		if (busy) return;
		if (
			problems.email !== null ||
			problems.pin !== null ||
			problems.confirm !== null
		)
			return;
		onSubmit(draft.email.trim().toLowerCase(), draft.pin);
	};
	const problem = (key: MessageKey | null, name: string) =>
		key === null ? null : (
			<p
				id={`${id}-${name}-problem`}
				className="text-sm text-negative"
				data-testid={`${testId}-${name}-problem`}
			>
				{t(key)}
			</p>
		);
	return (
		<form
			className="space-y-3 rounded-md border border-line p-3"
			onSubmit={submit}
			noValidate
			data-testid={testId}
		>
			<label className="block space-y-1">
				<span className="text-sm font-medium">
					{t("settings.staff.pin.email")}
				</span>
				<input
					className={FIELD_CLASS}
					type="email"
					autoComplete="off"
					autoCapitalize="none"
					spellCheck={false}
					maxLength={254}
					value={draft.email}
					aria-invalid={shown.email !== null || undefined}
					aria-describedby={
						shown.email === null ? undefined : `${id}-email-problem`
					}
					onChange={(event) =>
						setDraft({ ...draft, email: event.target.value })
					}
					data-testid={`${testId}-email`}
				/>
				{problem(shown.email, "email")}
			</label>
			<label className="block space-y-1">
				<span className="text-sm font-medium">
					{t("settings.staff.pin.pin")}
				</span>
				<input
					className={FIELD_CLASS}
					type="password"
					inputMode="numeric"
					autoComplete="new-password"
					maxLength={6}
					value={draft.pin}
					aria-invalid={shown.pin !== null || undefined}
					aria-describedby={`${id}-pin-hint`}
					onChange={(event) =>
						setDraft({ ...draft, pin: pinDigits(event.target.value) })
					}
					data-testid={`${testId}-pin`}
				/>
				<span id={`${id}-pin-hint`} className="block text-sm text-ink-muted">
					{t("settings.staff.pin.hint")}
				</span>
				{problem(shown.pin, "pin")}
			</label>
			<label className="block space-y-1">
				<span className="text-sm font-medium">
					{t("settings.staff.pin.confirm")}
				</span>
				<input
					className={FIELD_CLASS}
					type="password"
					inputMode="numeric"
					autoComplete="new-password"
					maxLength={6}
					value={draft.confirm}
					aria-invalid={shown.confirm !== null || undefined}
					onChange={(event) =>
						setDraft({ ...draft, confirm: pinDigits(event.target.value) })
					}
					data-testid={`${testId}-confirm`}
				/>
				{problem(shown.confirm, "confirm")}
			</label>
			{errorKey === null ? null : (
				<p
					role="alert"
					className="text-sm text-negative"
					data-testid={`${testId}-error`}
				>
					{t(errorKey)}
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				<Button
					type="submit"
					size="compact"
					aria-disabled={busy || undefined}
					data-testid={`${testId}-save`}
				>
					{busy ? t("settings.staff.pin.saving") : t("settings.staff.pin.save")}
				</Button>
				{onCancel === undefined ? null : (
					<Button
						type="button"
						tone="secondary"
						size="compact"
						onClick={onCancel}
						data-testid={`${testId}-cancel`}
					>
						{t("settings.staff.pin.cancel")}
					</Button>
				)}
			</div>
		</form>
	);
}

interface SetArgs {
	readonly rosterId: string;
	readonly email: string;
	readonly pin: string;
}

const writeSet: SettingsWrite<SetArgs> = (
	_source,
	tenantId,
	args,
	_manual,
	staff,
) =>
	staff
		.setCounterPin(tenantId, args.rosterId, args.email, args.pin)
		.then(() => undefined);

const writeRemove: SettingsWrite<string> = (
	_source,
	tenantId,
	rosterId,
	_manual,
	staff,
) => staff.removeCounterPin(tenantId, rosterId).then(() => undefined);

const writeMine: SettingsWrite<{
	readonly email: string;
	readonly pin: string;
}> = (_source, tenantId, args, _manual, staff) =>
	staff.setMyCounterPin(tenantId, args.email, args.pin).then(() => undefined);

function SetAtLine({ pin }: { readonly pin: CounterPin }) {
	const t = useT();
	const { tenant } = useReadyTenantScope();
	const formatters = useFormatters(tenant);
	return (
		<span data-testid="counter-pin-email">
			{t("settings.staff.pin.current", {
				email: pin.email,
				date: formatters.date(todayIn(tenant.timeZone, new Date(pin.setAt))),
			})}
		</span>
	);
}

/** One roster row's counter sign-in: the email or "none yet", set or reset, and remove. */
export function RosterCounterPin({
	rosterId,
	name,
	pin,
	busy,
}: {
	readonly rosterId: string;
	readonly name: string;
	readonly pin: CounterPin | null;
	readonly busy: boolean;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const [done, setDone] = useState<MessageKey | null>(null);
	const set = useSettingsMutation(writeSet);
	const remove = useSettingsMutation(writeRemove);
	const errorKey =
		counterPinErrorKey(set.errorCode, set.errorConstraint) ??
		counterPinErrorKey(remove.errorCode, remove.errorConstraint);
	return (
		<div
			className="space-y-2 text-sm"
			data-testid="counter-pin"
			data-roster-id={rosterId}
		>
			<p>
				{pin === null ? (
					<span className="text-ink-muted" data-testid="counter-pin-none">
						{t("settings.staff.pin.none")}
					</span>
				) : (
					<SetAtLine pin={pin} />
				)}
			</p>
			{done === null ? null : (
				<p
					role="status"
					className="text-positive"
					data-testid="counter-pin-done"
				>
					{t(done)}
				</p>
			)}
			{open ? (
				<CounterPinForm
					initialEmail={pin?.email ?? ""}
					busy={set.saving}
					errorKey={counterPinErrorKey(set.errorCode, set.errorConstraint)}
					onSubmit={(email, value) => {
						setDone(null);
						void set.save({ rosterId, email, pin: value }).then((ok) => {
							if (ok) {
								setOpen(false);
								setDone(
									pin === null
										? "settings.staff.pin.doneSet"
										: "settings.staff.pin.doneReset",
								);
							}
						});
					}}
					onCancel={() => {
						set.reset();
						setOpen(false);
					}}
				/>
			) : (
				<div className="flex flex-wrap gap-2">
					<Button
						tone="secondary"
						size="compact"
						aria-label={t(
							pin === null
								? "settings.staff.pin.setLabel"
								: "settings.staff.pin.resetLabel",
							{ name },
						)}
						aria-disabled={busy || undefined}
						onClick={
							busy
								? undefined
								: () => {
										setDone(null);
										setOpen(true);
									}
						}
						data-testid="counter-pin-open"
					>
						{t(
							pin === null
								? "settings.staff.pin.set"
								: "settings.staff.pin.reset",
						)}
					</Button>
					{pin === null ? null : (
						<Button
							tone="secondary"
							size="compact"
							aria-label={t("settings.staff.pin.removeLabel", { name })}
							aria-disabled={busy || remove.saving || undefined}
							onClick={
								busy || remove.saving
									? undefined
									: () => {
											setDone(null);
											void remove.save(rosterId).then((ok) => {
												if (ok) setDone("settings.staff.pin.doneRemoved");
											});
										}
							}
							data-testid="counter-pin-remove"
						>
							{t("settings.staff.pin.remove")}
						</Button>
					)}
				</div>
			)}
			{open || errorKey === null ? null : (
				<p
					role="alert"
					className="text-negative"
					data-testid="counter-pin-error"
				>
					{t(errorKey)}
				</p>
			)}
		</div>
	);
}

/** The owner's or manager's own counter sign-in (the bootstrap of a shop without a Zalo App). */
export function MyCounterPin({
	suggestedEmail,
}: {
	readonly suggestedEmail: string;
}) {
	const t = useT();
	const mine = useMyCounterPin();
	const save = useSettingsMutation(writeMine);
	const [open, setOpen] = useState(false);
	const [done, setDone] = useState(false);
	const pin = mine.data ?? null;
	return (
		<section
			className="space-y-3 rounded-lg border border-line bg-surface-raised p-4"
			aria-labelledby="my-counter-pin-title"
			data-testid="my-counter-pin"
		>
			<h2 id="my-counter-pin-title" className="text-base font-semibold">
				{t("settings.staff.pin.mineTitle")}
			</h2>
			<p className="text-sm text-ink-muted">
				{t("settings.staff.pin.mineNote")}
			</p>
			{mine.isPending ? null : (
				<p className="text-sm">
					{pin === null ? (
						<span className="text-ink-muted" data-testid="counter-pin-none">
							{t("settings.staff.pin.mineNone")}
						</span>
					) : (
						<SetAtLine pin={pin} />
					)}
				</p>
			)}
			{done ? (
				<p
					role="status"
					className="text-sm text-positive"
					data-testid="my-counter-pin-done"
				>
					{t("settings.staff.pin.doneMine")}
				</p>
			) : null}
			{open ? (
				<CounterPinForm
					initialEmail={pin?.email ?? suggestedEmail}
					busy={save.saving}
					errorKey={counterPinErrorKey(save.errorCode, save.errorConstraint)}
					testId="my-counter-pin-form"
					onSubmit={(email, value) => {
						setDone(false);
						void save.save({ email, pin: value }).then((ok) => {
							if (ok) {
								setOpen(false);
								setDone(true);
							}
						});
					}}
					onCancel={() => {
						save.reset();
						setOpen(false);
					}}
				/>
			) : (
				<Button
					tone="secondary"
					size="compact"
					onClick={() => {
						setDone(false);
						setOpen(true);
					}}
					data-testid="my-counter-pin-open"
				>
					{t(
						pin === null
							? "settings.staff.pin.set"
							: "settings.staff.pin.reset",
					)}
				</Button>
			)}
		</section>
	);
}
