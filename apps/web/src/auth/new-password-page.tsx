import { type FormEvent, useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "../components/ui/button";
import { TextField } from "../components/ui/field";
import { TextLink } from "../components/ui/text-link";
import { useT } from "../i18n";
import { AuthLayout } from "./auth-layout";
import { useSession } from "./session";

const MINIMUM_PASSWORD_LENGTH = 8;
/** Auth's status for a sign-in with a wrong password; anything else means the check itself did not happen. */
const WRONG_PASSWORD_STATUS = 400;

type SaveState = "idle" | "saving" | "saved" | "failed" | "wrong-current";

/**
 * A new password for the signed-in login of the active system. After a recovery link (the session is `recovering`)
 * the new password is enough: the link proved the mailbox. Any other session must also give the current password
 * (ADR-088): Auth checks it with a sign-in before the change, and the change carries it as `current_password` for a
 * project whose Auth asks for it. A device left signed in is then not enough to take the login over.
 */
export function NewPasswordPage() {
	const t = useT();
	const navigate = useNavigate();
	const { client, status, session, recovering, finishRecovery } = useSession();
	const currentId = useId();
	const passwordId = useId();
	const [current, setCurrent] = useState("");
	const [password, setPassword] = useState("");
	const [state, setState] = useState<SaveState>("idle");

	if (status === "loading") {
		return (
			<AuthLayout title={t("auth.newPassword.title")}>
				<p role="status">{t("auth.newPassword.waiting")}</p>
			</AuthLayout>
		);
	}

	if (status === "signed-out" || !client) {
		return (
			<AuthLayout title={t("auth.newPassword.title")}>
				<p className="mb-4">{t("auth.newPassword.expired")}</p>
				<TextLink to="/quen-mat-khau">{t("auth.forgot")}</TextLink>
			</AuthLayout>
		);
	}

	const asksCurrent = !recovering;

	const submit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (password.length < MINIMUM_PASSWORD_LENGTH) {
			setState("failed");
			return;
		}
		if (!asksCurrent) {
			setState("saving");
			const { error } = await client.auth.updateUser({ password });
			setState(error ? "failed" : "saved");
			if (!error) finishRecovery();
			return;
		}
		const email = session?.user.email;
		if (current === "") {
			setState("wrong-current");
			return;
		}
		if (email === undefined) {
			setState("failed");
			return;
		}
		setState("saving");
		const check = await client.auth.signInWithPassword({
			email,
			password: current,
		});
		if (check.error) {
			setState(
				check.error.status === WRONG_PASSWORD_STATUS
					? "wrong-current"
					: "failed",
			);
			return;
		}
		const { error } = await client.auth.updateUser({
			password,
			current_password: current,
		});
		setState(error ? "failed" : "saved");
	};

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
				<form onSubmit={(event) => void submit(event)} className="space-y-4">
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
					{state === "wrong-current" ? (
						<p role="alert" className="text-sm text-negative">
							{t("auth.newPassword.currentWrong")}
						</p>
					) : null}
					{state === "failed" ? (
						<p role="alert" className="text-sm text-negative">
							{t("auth.newPassword.failed")}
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
