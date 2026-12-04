import { type FormEvent, useId, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { useAppMode } from "../app-mode/app-mode";
import { Button } from "../components/ui/button";
import { TextField } from "../components/ui/field";
import { TextLink } from "../components/ui/text-link";
import { useT } from "../i18n";
import { readStoredJson, writeStoredJson } from "../lib/storage";
import { type SystemEntry, systemHost, systemShortName } from "../lib/systems";
import { AuthLayout } from "./auth-layout";
import { returnStateOf, useOptionalSystems, useSession } from "./session";

const LAST_LOGIN_PREFIX = "fnb.last-login.";

function lastLogin(system: SystemEntry | null): string {
	if (system === null) return "";
	return (
		readStoredJson(`${LAST_LOGIN_PREFIX}${system.id}`, (value) =>
			typeof value === "string" ? value : undefined,
		) ?? ""
	);
}

/** With several systems the form names the one it signs into, and offers the others (design 1.5). */
function SystemChoice({ active }: { active: SystemEntry }) {
	const t = useT();
	const systems = useOptionalSystems();
	const others = (systems?.systems ?? []).filter(
		(system) => system.id !== active.id,
	);
	return (
		<>
			<p
				className="mb-4 rounded-md border border-line bg-surface-sunken px-3 py-2 text-sm"
				data-testid="login-system"
				data-system={active.id}
			>
				{t("auth.login.system", {
					system: systemShortName(active),
					host: systemHost(active),
				})}
			</p>
			{others.length > 0 ? (
				<nav
					aria-label={t("auth.login.otherSystems")}
					className="mt-4 flex flex-wrap gap-2 text-sm"
				>
					{others.map((system) => (
						<Button
							key={system.id}
							tone="secondary"
							size="compact"
							onClick={() => systems?.activate(system.id)}
						>
							{t("shell.system.signIn", { system: systemShortName(system) })}
						</Button>
					))}
				</nav>
			) : null}
		</>
	);
}

export function LoginPage() {
	const t = useT();
	const navigate = useNavigate();
	const returnTo = returnStateOf(useLocation().state);
	const { mode, isConfigured, enterDemo } = useAppMode();
	const { client, clientFailed, status } = useSession();
	const systems = useOptionalSystems();
	const multi =
		systems !== null && systems.systems.length > 1 ? systems.active : null;
	const emailId = useId();
	const passwordId = useId();
	const [email, setEmail] = useState(() => lastLogin(multi));
	const [password, setPassword] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [failed, setFailed] = useState(false);

	if (!isConfigured || mode === "demo" || status === "signed-in") {
		return <Navigate to={mode === "demo" ? "/" : returnTo.from} replace />;
	}

	const submit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!client) {
			setFailed(true);
			return;
		}
		setSubmitting(true);
		setFailed(false);
		const { error } = await client.auth.signInWithPassword({
			email: email.trim(),
			password,
		});
		setSubmitting(false);
		if (error) {
			setFailed(true);
			return;
		}
		if (multi) writeStoredJson(`${LAST_LOGIN_PREFIX}${multi.id}`, email.trim());
		navigate(returnTo.from, { replace: true });
	};

	const openDemo = () => {
		enterDemo();
		navigate("/", { replace: true });
	};

	return (
		<AuthLayout title={t("auth.login.title")}>
			{returnTo.expired ? (
				<p
					role="status"
					className="mb-4 rounded-md border border-line bg-surface-sunken px-3 py-2 text-sm"
					data-testid="session-expired"
				>
					{t("auth.login.expired")}
				</p>
			) : null}
			{multi ? <SystemChoice active={multi} /> : null}
			<p className="mb-4 text-sm text-ink-muted">{t("auth.login.intro")}</p>
			<form
				onSubmit={(event) => void submit(event)}
				className="space-y-4"
				noValidate={false}
			>
				<TextField
					id={emailId}
					label={t("auth.email")}
					type="email"
					value={email}
					onChange={setEmail}
					autoComplete="username"
				/>
				<TextField
					id={passwordId}
					label={t("auth.password")}
					type="password"
					value={password}
					onChange={setPassword}
					autoComplete="current-password"
				/>
				{failed ? (
					<p role="alert" className="text-sm text-negative">
						{clientFailed ? t("app.error") : t("auth.login.failed")}
					</p>
				) : null}
				<Button
					type="submit"
					disabled={submitting || (status === "loading" && !clientFailed)}
					className="w-full disabled:opacity-70"
				>
					{submitting ? t("auth.login.submitting") : t("auth.login.submit")}
				</Button>
			</form>
			<p className="mt-2 text-sm">
				<TextLink to="/quen-mat-khau">{t("auth.forgot")}</TextLink>
			</p>
			<div className="mt-6 border-t border-line pt-4">
				<p className="mb-2 text-sm text-ink-muted">{t("demo.offer")}</p>
				<Button
					type="button"
					onClick={openDemo}
					tone="secondary"
					className="w-full"
				>
					{t("demo.open")}
				</Button>
			</div>
		</AuthLayout>
	);
}
