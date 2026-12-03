import { useSystems } from "../auth/session";
import { useT } from "../i18n";

/** Says that the address named a system that is not listed (security S3): the link was ignored, nothing changed. */
export function SystemLinkNotice() {
	const t = useT();
	const { linkRefused, dismissLinkRefused } = useSystems();
	if (!linkRefused) return null;
	return (
		<div
			role="alert"
			className="flex items-center justify-between gap-2 border-b border-line bg-surface-sunken px-4 py-2 text-sm"
			data-testid="system-link-refused"
		>
			<span>{t("shell.system.linkRefused")}</span>
			<button type="button" onClick={dismissLinkRefused} className="underline">
				{t("shell.system.close")}
			</button>
		</div>
	);
}
