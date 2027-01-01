import { type FormEvent, useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "../components/ui/button";
import { TextField } from "../components/ui/field";
import { TextLink } from "../components/ui/text-link";
import { useT } from "../i18n";
import { systemHost, systemShortName } from "../lib/systems";
import { AuthLayout } from "./auth-layout";
import { useOptionalSystems, useSession } from "./session";

const MINIMUM_PASSWORD_LENGTH = 8;
/** Auth's code for a sign-in with a wrong password; any other answer means the check itself did not happen. */
const WRONG_PASSWORD_CODE = "invalid_credentials";

type Refusal =
	| "short"
	| "wrong-current"
	| "check-failed"
	| "weak"
	| "same"
	| "not-saved"
	| "link-failed"
	| "recovery-over";
type SaveState = "idle" | "saving" | "saved" | Refusal;

const REFUSAL_TEXT = {
	short: "auth.newPassword.short",
	"wrong-current": "auth.newPassword.currentWrong",
	"check-failed": "auth.newPassword.checkFailed",
	weak: "auth.newPassword.weak",
	same: "auth.newPassword.same",
	"not-saved": "auth.newPassword.notSaved",
	"link-failed": "auth.newPassword.failed",
	"recovery-over": "auth.newPassword.recoveryOver",
} as const satisfies Record<Refusal, string>;

/** Why Auth refused a new password, by its error code: the project's own policy, the same password, or anything else. */
function refusalOf(
	error: { code?: string | undefined },
	viaLink: boolean,
): Refusal {
	if (error.code === "weak_password") return "weak";
	if (error.code === "same_password") return "same";
	return viaLink ? "link-failed" : "not-saved";
}

/**
 * A new password for the signed-in login of the active system, which the form names when the page lists several.
 * After a recovery link (the session is `recovering`) the new password is enough: the link proved the mailbox. Any
 * other session must also give the current password (ADR-088): Auth checks it with a sign-in before the change, and
 * the change carries it as `current_password` for a project whose Auth asks for it. A device left signed in is then
 * not enough to take the login over. The check is a new sign-in, so the session of before it is ended at Auth.
 */
export function NewPasswordPage() {
	const t = useT();
	const navigate = useNavigate();
	const { client, status, session, recovering, finishRecovery, recoveryOpen } =
		useSession();
	const systems = useOptionalSystems();
	const currentId = useId();
	const passwordId = useId();
	const [current, setCurrent] = useState("");
	const [password, setPassword] = useState("");
	const [state, setState] = useState<SaveState>("idle");
	// a save that began after a recovery link stays that form until it ends, whatever the session says meanwhile
	const [savingViaLink, setSavingViaLink] = useState(false);
	// this form was open for a recovery link; once that is over it says why it now asks for the current password
	const [openedByLink, setOpenedByLink] = useState(false);
	if (recovering && !openedByLink) setOpenedByLink(true);

	const named =
		systems !== null && systems.systems.length > 1 ? systems.active : null;
	const systemLine = named ? (
		<p
			className="mb-4 rounded-md border border-line bg-surface-sunken px-3 py-2 text-sm"
			data-testid="new-password-system"
			data-system={named.id}
		>
			{t("auth.newPassword.system", {
				system: systemShortName(named),
				host: systemHost(named),
			})}
		</p>
	) : null;

	if (status === "loading" || systems?.linkPending) {
		return (
			<AuthLayout title={t("auth.newPassword.title")}>
				<p role="status">{t("auth.newPassword.waiting")}</p>
			</AuthLayout>
		);
	}

	if (status === "signed-out" || !client) {
		// with a link that could not be used the way on is a new link; without any link it is the sign-in
		const afterLink = systems?.linkUnusable ?? false;
		return (
			<AuthLayout title={t("auth.newPassword.title")}>
				{systemLine}
				<p className="mb-4" data-testid="new-password-signed-out">
					{t(
						afterLink
							? "auth.newPassword.expired"
							: "auth.newPassword.signInFirst",
					)}
				</p>
				<p className="flex flex-wrap gap-x-4 text-sm">
					{afterLink ? null : (
						<TextLink to="/dang-nhap">{t("auth.login.title")}</TextLink>
					)}
					<TextLink to="/quen-mat-khau">{t("auth.forgot")}</TextLink>
				</p>
			</AuthLayout>
		);
	}

	const asksCurrent = !(recovering || savingViaLink);
	const linkOver = openedByLink && asksCurrent;

	const saveAfterLink = async () => {
		if (!recoveryOpen()) {
			setState("recovery-over");
			return;
		}
		setSavingViaLink(true);
		setState("saving");
		const { error } = await client.auth.updateUser({ password });
		setState(error ? refusalOf(error, true) : "saved");
		if (!error) finishRecovery();
		setSavingViaLink(false);
	};

	const saveWithCurrent = async () => {
		const email = session?.user.email;
		if (current === "") {
			setState("wrong-current");
			return;
		}
		if (!email) {
			setState("check-failed");
			return;
		}
		setState("saving");
		const before = session?.access_token;
		const check = await client.auth.signInWithPassword({
			email,
			password: current,
		});
		if (check.error) {
			setState(
				check.error.code === WRONG_PASSWORD_CODE
					? "wrong-current"
					: "check-failed",
			);
			return;
		}
		// the check signed in anew; the session it replaced is ended, also when the change below is refused
		if (before) {
			void client.auth.admin.signOut(before, "local").catch(() => undefined);
		}
		const { error } = await client.auth.updateUser({
			password,
			current_password: current,
		});
		setState(error ? refusalOf(error, false) : "saved");
	};

	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (password.length < MINIMUM_PASSWORD_LENGTH) {
			setState("short");
			return;
		}
		void (asksCurrent ? saveWithCurrent() : saveAfterLink());
	};

	const refusal =
		state === "idle" || state === "saving" || state === "saved" ? null : state;

	return (
		<AuthLayout title={t("auth.newPassword.title")}>
			{state === "saved" ? (
				<div className="space-y-4">
					<p role="status" className="text-positive">
						{t("auth.newPassword.saved")}
					</p>
					<Button
						type="button"
						onClick={() => navigate("/", { replace: true })}
						className="w-full disabled:opacity-70"
					>
						{t("auth.newPassword.continue")}
					</Button>
				</div>
			) : (
				<form onSubmit={submit} className="space-y-4">
					{systemLine}
					{linkOver && refusal !== "recovery-over" ? (
						<p className="text-sm" data-testid="new-password-link-over">
							{t("auth.newPassword.recoveryOver")}
						</p>
					) : null}
					{asksCurrent ? (
						<div className="space-y-1">
							<TextField
								id={currentId}
								label={t("auth.newPassword.current")}
								type="password"
								value={current}
								onChange={setCurrent}
								autoComplete="current-password"
							/>
							<p className="text-sm">
								<TextLink to="/quen-mat-khau">{t("auth.forgot")}</TextLink>
							</p>
						</div>
					) : null}
					<TextField
						id={passwordId}
						label={t("auth.newPassword.label")}
						type="password"
						value={password}
						onChange={setPassword}
						autoComplete="new-password"
					/>
					<p className="text-sm text-ink-muted">
						{t("auth.newPassword.rule", { count: MINIMUM_PASSWORD_LENGTH })}
					</p>
					{refusal ? (
						<p role="alert" className="text-sm text-negative">
							{t(REFUSAL_TEXT[refusal], { count: MINIMUM_PASSWORD_LENGTH })}
						</p>
					) : null}
					<Button
						type="submit"
						disabled={state === "saving"}
						className="w-full disabled:opacity-70"
					>
						{state === "saving"
							? t("auth.newPassword.saving")
							: t("auth.newPassword.submit")}
					</Button>
				</form>
			)}
		</AuthLayout>
	);
}
