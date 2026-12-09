import { useI18n } from "@fnb/zalo-mini/i18n";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { builtInTitle } from "../lib/brand-name";
import { type Blocked, useSession } from "../lib/session";
import {
	LoginError,
	PIN_PATTERN,
	pinDigits,
	pinFormValid,
	type SignInMethods,
} from "../lib/zalo-login";
import { AlertIcon, LockIcon, UserIcon } from "../ui/icons";
import { button, card, field } from "../ui/kit";
import { NoticeBody } from "./notice-body";

/**
 * The heading of the sign-in screen: the brand's name when the build has one, else a line without a brand (the neutral
 * build of the public deploy shows no invented name; the name comes from the database after the sign-in). The line
 * already says "Quầy", so the kicker above it is left out then.
 */
function Brand() {
	const { language, t } = useI18n();
	const title = builtInTitle(language);
	return (
		<div className="flex flex-col items-center gap-2 text-center">
			{title === "" ? null : (
				<p className="kicker text-highlight">{t("app.kicker")}</p>
			)}
			<h1 className="text-3xl font-extrabold">
				{title === ""
					? t("signIn.titleNeutral")
					: t("signIn.title", { brand: title })}
			</h1>
		</div>
	);
}

const ERRORS: Readonly<Record<string, string>> = {
	denied: "signIn.error.denied",
	state_mismatch: "signIn.error.state",
	state_refused: "signIn.error.state",
	zalo_code_refused: "signIn.error.zalo",
	zalo_token_refused: "signIn.error.zalo",
	zalo_unavailable: "signIn.error.zaloDown",
	network: "signIn.error.network",
	expired: "signIn.error.expired",
	locked: "signIn.error.locked",
	role_not_allowed: "signIn.error.role",
	ticket_refused: "signIn.error.ticket",
	pin_refused: "signIn.error.pin",
	pin_locked: "signIn.error.pinLocked",
	invalid_pin: "signIn.error.pinShape",
	invalid_email: "signIn.error.pinShape",
	not_in_brand: "signIn.error.notInBrand",
};

export function errorKey(code: string | undefined): string | null {
	if (code === undefined) return null;
	return ERRORS[code] ?? "signIn.error.failed";
}

interface Failure {
	readonly key: string;
	readonly minutes?: number;
}

function failureOf(reason: unknown): Failure {
	const code =
		reason instanceof LoginError
			? reason.code
			: ((reason as { code?: string } | null)?.code ?? "failed");
	const key = errorKey(code) ?? "signIn.error.failed";
	if (code === "pin_locked") {
		const seconds =
			reason instanceof LoginError ? reason.retryAfter : undefined;
		return { key, minutes: Math.max(1, Math.ceil((seconds ?? 900) / 60)) };
	}
	return { key };
}

/**
 * The email and PIN form (ADR-087): an address and a PIN of 4 to 6 digits typed as a password (never shown, never
 * kept); the button waits for both to be well formed.
 */
function PinForm({
	onFailure,
	busy,
	setBusy,
}: {
	readonly onFailure: (failure: Failure | null) => void;
	readonly busy: boolean;
	readonly setBusy: (busy: boolean) => void;
}) {
	const { t } = useI18n();
	const { signInWithPin } = useSession();
	const [email, setEmail] = useState("");
	const [pin, setPin] = useState("");
	const valid = pinFormValid(email, pin);
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (busy) return;
		if (!valid) {
			onFailure({ key: "signIn.error.pinShape" });
			return;
		}
		setBusy(true);
		onFailure(null);
		signInWithPin(email, pin)
			.catch((reason: unknown) => {
				setPin("");
				onFailure(failureOf(reason));
			})
			.finally(() => setBusy(false));
	};
	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={submit}
			noValidate
			data-testid="pin-form"
		>
			<label className="flex flex-col gap-2">
				<span className="font-bold">{t("signIn.email")}</span>
				<input
					className={field}
					type="email"
					inputMode="email"
					autoComplete="username"
					autoCapitalize="none"
					spellCheck={false}
					maxLength={254}
					value={email}
					onChange={(event) => setEmail(event.target.value)}
					data-testid="pin-email"
				/>
			</label>
			<label className="flex flex-col gap-2">
				<span className="font-bold">{t("signIn.pin")}</span>
				<input
					className={`${field} text-center text-2xl tracking-[0.4em]`}
					type="password"
					inputMode="numeric"
					autoComplete="current-password"
					maxLength={6}
					value={pin}
					onChange={(event) => setPin(pinDigits(event.target.value))}
					aria-describedby="pin-hint"
					data-testid="pin-code"
				/>
				<span id="pin-hint" className="text-sm text-ink-muted">
					{t("signIn.pinHint")}
				</span>
			</label>
			<button
				type="submit"
				className={`${button.primary} w-full`}
				disabled={busy || !PIN_PATTERN.test(pin) || email.trim() === ""}
				data-testid="pin-submit"
			>
				<LockIcon />
				{busy ? t("signIn.pinBusy") : t("signIn.pinButton")}
			</button>
		</form>
	);
}

/**
 * S09: the sign-ins the counter offers (ADR-066, ADR-087): the email and PIN form, and Zalo's web login when the brand
 * has a Zalo App; only the PIN in a shop without one. An error from the last attempt above them.
 */
export function SignInScreen({
	error,
}: {
	readonly error?: string | undefined;
}) {
	const { t } = useI18n();
	const { signIn, signInMethods } = useSession();
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<Failure | null>(null);
	const [methods, setMethods] = useState<SignInMethods | null>(null);
	// back from Zalo (a refused or forged return carries its error): Zalo is there, and nothing more is sent
	const backFromZalo = error !== undefined;
	// asked once per screen: the session value is rebuilt on every state change, and a new function must not ask again
	const askMethods = useRef(signInMethods);
	askMethods.current = signInMethods;
	useEffect(() => {
		if (backFromZalo) {
			setMethods({ zalo: true, pin: true });
			return;
		}
		let live = true;
		askMethods
			.current()
			.then((found) => {
				if (live) setMethods(found);
			})
			.catch(() => {
				if (live) setMethods({ zalo: true, pin: true });
			});
		return () => {
			live = false;
		};
	}, [backFromZalo]);
	const shown =
		failure ??
		((): Failure | null => {
			const key = errorKey(error);
			return key === null ? null : { key };
		})();
	const lead =
		methods === null
			? null
			: methods.pin && methods.zalo
				? "signIn.leadBoth"
				: methods.pin
					? "signIn.leadPin"
					: "signIn.lead";
	return (
		<main className="flex min-h-dvh items-center justify-center bg-surface px-4 py-10 text-ink">
			<div className={`${card} flex w-full max-w-md flex-col gap-6 p-8`}>
				<Brand />
				{lead === null ? (
					<p className="text-center text-body text-ink-muted" role="status">
						{t("signIn.loading")}
					</p>
				) : (
					<p className="text-center text-body text-ink-muted">{t(lead)}</p>
				)}
				{shown === null ? null : (
					<div
						className="flex gap-3 rounded-card-xl bg-negative-soft p-4"
						role="alert"
						data-testid="sign-in-error"
					>
						<AlertIcon />
						<p className="text-body">
							{shown.minutes === undefined
								? t(shown.key)
								: t(shown.key, { minutes: shown.minutes })}
						</p>
					</div>
				)}
				{methods?.pin ? (
					<PinForm onFailure={setFailure} busy={busy} setBusy={setBusy} />
				) : null}
				{methods?.pin && methods.zalo ? (
					<p
						className="flex items-center gap-3 text-sm text-ink-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line"
						aria-hidden="true"
					>
						{t("signIn.or")}
					</p>
				) : null}
				{methods?.zalo ? (
					<button
						type="button"
						className={`${methods.pin ? button.secondary : button.primary} w-full`}
						disabled={busy}
						data-testid="sign-in-zalo"
						onClick={() => {
							setBusy(true);
							setFailure(null);
							signIn().catch((reason: unknown) => {
								setBusy(false);
								setFailure(failureOf(reason));
							});
						}}
					>
						<UserIcon />
						{busy ? t("signIn.opening") : t("signIn.button")}
					</button>
				) : null}
			</div>
		</main>
	);
}

/**
 * The person Zalo verified is not on the list (acceptance criterion 5): no session. They may type the pairing code a
 * manager gave them and accept the staff notice; a person on the roster whose consent is missing accepts the notice.
 * While the shop has published no staff notice, nobody can pair: the screen says so, and where the owner publishes it.
 * The notice's body is the Markdown the owner wrote on the management site, drawn as headings, lists and emphasis
 * (notice-body.tsx), never as the marks themselves and never as markup.
 */
export function BlockedScreen({
	answer,
	error,
}: {
	readonly answer: Blocked;
	readonly error?: string | undefined;
}) {
	const { t } = useI18n();
	const { pair, signOut } = useSession();
	const [code, setCode] = useState("");
	const [accepted, setAccepted] = useState(false);
	const [busy, setBusy] = useState(false);
	const [shownAt] = useState(() => new Date().toISOString());
	const notice = answer.notice;
	// B20: an answer without a notice means the shop has published none, and nobody can pair until it does: say who
	// publishes it and where, rather than a code field that ends in "the notice was just updated"
	const noNotice = notice === undefined;
	const needsCode = answer.status === "unpaired" && !noNotice;
	const codeValid = /^[0-9]{6}$/.test(code);
	const canSubmit =
		!busy && !noNotice && (needsCode ? codeValid : true) && accepted;
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (!canSubmit) return;
		setBusy(true);
		pair({
			pairingCode: needsCode ? code : null,
			noticeShownAt: accepted ? shownAt : null,
		}).finally(() => setBusy(false));
	};
	const reason = noNotice
		? null
		: answer.status === "unpaired" && answer.reason === "code_refused"
			? t("blocked.codeRefused")
			: answer.status === "unpaired" && answer.reason === "wait"
				? t("blocked.wait", {
						minutes: Math.ceil((answer.retry_after ?? 900) / 60),
					})
				: answer.status === "unpaired" && answer.reason === "notice_outdated"
					? t("blocked.noticeOutdated")
					: null;
	const failure = errorKey(error);
	return (
		<main className="flex min-h-dvh items-center justify-center bg-surface px-4 py-10 text-ink">
			<form
				onSubmit={submit}
				className={`${card} flex w-full max-w-lg flex-col gap-5 p-6 sm:p-8`}
				data-testid="blocked"
			>
				<Brand />
				{noNotice ? (
					<div
						className="flex gap-3 rounded-card-xl bg-warning-soft p-4"
						role="status"
						data-testid="blocked-no-notice"
					>
						<AlertIcon />
						<div>
							<p className="font-extrabold">{t("blocked.noNoticeTitle")}</p>
							<p className="text-body">{t("blocked.noNoticeBody")}</p>
						</div>
					</div>
				) : needsCode ? (
					<div
						className="flex gap-3 rounded-card-xl bg-negative-soft p-4"
						role="alert"
					>
						<LockIcon />
						<div>
							<p className="font-extrabold">{t("blocked.title")}</p>
							<p className="text-body">{t("blocked.body")}</p>
						</div>
					</div>
				) : (
					<p className="text-body">{t("blocked.noticeLead")}</p>
				)}
				{answer.contact === undefined ? null : (
					<p className="rounded-card-xl bg-surface-sunken p-3 text-body whitespace-pre-line">
						{answer.contact}
					</p>
				)}
				{reason === null && failure === null ? null : (
					<p
						className="rounded-card-xl bg-warning-soft p-3 text-body"
						role="alert"
						data-testid="blocked-reason"
					>
						{reason ?? (failure === null ? "" : t(failure))}
					</p>
				)}
				{needsCode ? (
					<label className="flex flex-col gap-2">
						<span className="font-bold">{t("blocked.codeLabel")}</span>
						<input
							className={`${field} text-center text-2xl tracking-[0.4em]`}
							inputMode="numeric"
							autoComplete="one-time-code"
							maxLength={6}
							value={code}
							onChange={(event) =>
								setCode(event.target.value.replace(/\D/g, "").slice(0, 6))
							}
							data-testid="pairing-code"
						/>
						<span className="text-sm text-ink-muted">
							{t("blocked.codeHint")}
						</span>
					</label>
				) : null}
				{notice === undefined ? null : (
					<section className="flex flex-col gap-2 rounded-card-xl border-card border-line p-4">
						<h2 className="font-extrabold">{notice.title}</h2>
						<NoticeBody markdown={notice.body_markdown} />
						<label className="flex min-h-11 items-center gap-3 font-bold">
							<input
								type="checkbox"
								className="size-6"
								checked={accepted}
								onChange={(event) => setAccepted(event.target.checked)}
								data-testid="notice-accept"
							/>
							{t("blocked.noticeAccept")}
						</label>
					</section>
				)}
				{noNotice ? null : (
					<button
						type="submit"
						className={`${button.primary} w-full`}
						disabled={!canSubmit}
						data-testid="pair-submit"
					>
						{needsCode ? t("blocked.pair") : t("blocked.continue")}
					</button>
				)}
				<button
					type="button"
					className={`${button.secondary} w-full`}
					onClick={() => void signOut()}
					data-testid="blocked-back"
				>
					{t("blocked.back")}
				</button>
			</form>
		</main>
	);
}

export function NotConfigured() {
	const { t } = useI18n();
	return (
		<main className="flex min-h-dvh items-center justify-center bg-surface p-6 text-ink">
			<p className={`${card} max-w-md p-6 text-body`}>
				{t("app.notConfigured")}
			</p>
		</main>
	);
}
