import { type FormEvent, useId, useState } from "react";
import { Navigate } from "react-router-dom";
import { useAppMode } from "../app-mode/app-mode";
import { Button } from "../components/ui/button";
import { TextField } from "../components/ui/field";
import { TextLink } from "../components/ui/text-link";
import { useT } from "../i18n";
import { systemRedirectUrl } from "../lib/system-link";
import { AuthLayout } from "./auth-layout";
import { NEW_PASSWORD_ROUTE } from "./auth-routes";
import { useSession } from "./session";

/** The reset link returns to this page for this one system (`?system=<id>`, design 1.4). */
export function recoveryRedirectUrl(
	location: Pick<Location, "origin" | "pathname">,
	systemId: string,
): string {
	return systemRedirectUrl(location, systemId, NEW_PASSWORD_ROUTE);
}

type RequestState = "idle" | "sending" | "sent" | "failed";

export function ResetRequestPage() {
	const t = useT();
	const { isConfigured } = useAppMode();
	const { client, clientFailed, systemId } = useSession();
	const emailId = useId();
	const [email, setEmail] = useState("");
	const [state, setState] = useState<RequestState>("idle");

	if (!isConfigured) return <Navigate to="/" replace />;

	const submit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!client || systemId === null) {
			setState("failed");
			return;
		}
		setState("sending");
		const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
			redirectTo: recoveryRedirectUrl(window.location, systemId),
		});
		setState(error ? "failed" : "sent");
	};

	return (
		<AuthLayout title={t("auth.reset.title")}>
			<p className="mb-4 text-sm text-ink-muted">{t("auth.reset.intro")}</p>
			<form onSubmit={(event) => void submit(event)} className="space-y-4">
				<TextField
					id={emailId}
					label={t("auth.email")}
					type="email"
					value={email}
					onChange={setEmail}
					autoComplete="username"
				/>
				{state === "sent" ? (
					<p
						role="status"
						className="text-sm text-positive"
						data-testid="reset-sent"
					>
						{t("auth.reset.sent")}
					</p>
				) : null}
				{state === "failed" ? (
					<p role="alert" className="text-sm text-negative">
						{t("auth.reset.failed")}
					</p>
				) : null}
				<Button
					type="submit"
					disabled={state === "sending" || (!client && !clientFailed)}
					className="w-full disabled:opacity-70"
				>
					{state === "sending"
						? t("auth.reset.sending")
						: t("auth.reset.submit")}
				</Button>
			</form>
			<p className="mt-2 text-sm">
				<TextLink to="/dang-nhap">{t("auth.reset.back")}</TextLink>
			</p>
		</AuthLayout>
	);
}
