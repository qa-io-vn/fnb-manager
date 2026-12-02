import { Navigate, useLocation } from "react-router-dom";
import { useAppMode } from "../app-mode/app-mode";
import { useT } from "../i18n";
import { AppShell } from "../shell/app-shell";
import { useSession } from "./session";

export function ProtectedShell() {
	const t = useT();
	const { mode } = useAppMode();
	const location = useLocation();
	const { status, recovering, expired } = useSession();
	if (mode === "demo") return <AppShell />;
	if (status === "loading") {
		return (
			<main className="p-6 text-center">
				<p role="status">{t("app.loading")}</p>
			</main>
		);
	}
	if (status === "signed-out") {
		const state = expired
			? { from: `${location.pathname}${location.search}`, expired: true }
			: undefined;
		return <Navigate to="/dang-nhap" replace state={state} />;
	}
	if (recovering) return <Navigate to="/mat-khau-moi" replace />;
	return <AppShell />;
}
