import type { MessageKey } from "../../i18n";
import { type SettingsWriteCode, SettingsWriteError } from "../source";

/**
 * The counter's email and PIN sign-in (ADR-087), as the web app sets it: a sign-in email and a PIN of 4 to 6 digits
 * per person on the roster, and an owner's or manager's own. The database keeps only a bcrypt hash and answers the
 * email and when the PIN was set, never the PIN.
 */
export interface CounterPin {
	/** the roster row, or null for an owner's own PIN on their login */
	readonly rosterId: string | null;
	readonly own: boolean;
	readonly email: string;
	readonly setAt: string;
}

export const COUNTER_PIN_PATTERN = /^[0-9]{4,6}$/;
export const COUNTER_EMAIL_PATTERN = /^[^@\s]{1,200}@[^@\s]+\.[^@\s]+$/;
export const COUNTER_EMAIL_MAX_LENGTH = 254;

/** Why the database refused a PIN: the hint of its 22023. */
export const COUNTER_PIN_REASONS = [
	"invalid_pin",
	"pin_too_simple",
	"invalid_email",
	"email_taken",
	"inactive",
	"owner_only",
] as const;

export type CounterPinReason = (typeof COUNTER_PIN_REASONS)[number];

export class CounterPinRefusal extends SettingsWriteError {
	readonly reason: CounterPinReason;
	constructor(reason: CounterPinReason) {
		super(reason === "owner_only" ? "forbidden" : "invalid", reason);
		this.name = "CounterPinRefusal";
		this.reason = reason;
	}
}

export function counterPinReasonOf(hint: unknown): CounterPinReason | null {
	return COUNTER_PIN_REASONS.find((reason) => reason === hint) ?? null;
}

/** What the PIN field keeps of a typed or pasted text: its digits, at most six. */
export function pinDigits(value: string): string {
	return value.replace(/\D/g, "").slice(0, 6);
}

/** One digit repeated (1111) or a run up or down (1234, 6543, 7890), as the database refuses them. */
export function pinTooSimple(pin: string): boolean {
	if (!COUNTER_PIN_PATTERN.test(pin)) return false;
	const steps = new Set<number>();
	for (let index = 1; index < pin.length; index += 1) {
		steps.add((Number(pin[index]) - Number(pin[index - 1]) + 10) % 10);
	}
	return steps.size === 1 && (steps.has(0) || steps.has(1) || steps.has(9));
}

export interface CounterPinDraft {
	readonly email: string;
	readonly pin: string;
	readonly confirm: string;
}

export interface CounterPinProblems {
	readonly email: MessageKey | null;
	readonly pin: MessageKey | null;
	readonly confirm: MessageKey | null;
}

/** The form's own checks, the same rules as the database's, before anything is sent. */
export function counterPinProblems(draft: CounterPinDraft): CounterPinProblems {
	const email = draft.email.trim().toLowerCase();
	const emailProblem: MessageKey | null =
		email === ""
			? "settings.staff.pin.error.emailMissing"
			: email.length > COUNTER_EMAIL_MAX_LENGTH ||
					!COUNTER_EMAIL_PATTERN.test(email)
				? "settings.staff.pin.error.email"
				: null;
	const pinProblem: MessageKey | null = !COUNTER_PIN_PATTERN.test(draft.pin)
		? "settings.staff.pin.error.pinShape"
		: pinTooSimple(draft.pin)
			? "settings.staff.pin.error.pinSimple"
			: null;
	const confirmProblem: MessageKey | null =
		pinProblem === null && draft.confirm !== draft.pin
			? "settings.staff.pin.error.confirm"
			: null;
	return { email: emailProblem, pin: pinProblem, confirm: confirmProblem };
}

export function counterPinDraftValid(draft: CounterPinDraft): boolean {
	const problems = counterPinProblems(draft);
	return (
		problems.email === null &&
		problems.pin === null &&
		problems.confirm === null
	);
}

/** The message of a refused save, from its write code and the refusal's reason (carried as the constraint). */
export function counterPinErrorKey(
	code: SettingsWriteCode | null,
	constraint: string | null,
): MessageKey | null {
	if (code === null) return null;
	const reason = counterPinReasonOf(constraint);
	if (reason !== null) {
		switch (reason) {
			case "email_taken":
				return "settings.staff.pin.error.emailTaken";
			case "pin_too_simple":
				return "settings.staff.pin.error.pinSimple";
			case "invalid_pin":
				return "settings.staff.pin.error.pinShape";
			case "invalid_email":
				return "settings.staff.pin.error.email";
			case "inactive":
				return "settings.staff.pin.error.inactive";
			case "owner_only":
				return "settings.staff.pin.error.ownerOnly";
		}
	}
	if (code === "forbidden") return "settings.staff.pin.error.forbidden";
	if (code === "network") return "settings.staff.pin.error.network";
	return "settings.staff.pin.error.failed";
}
