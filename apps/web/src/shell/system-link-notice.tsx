import { useSystems } from "../auth/session";
import { useT } from "../i18n";

const NOTICE_CLASS =
	"flex items-center justify-between gap-2 border-b border-line bg-surface-sunken px-4 py-2 text-sm";

/**
 * Says what the page did with the link it was opened with. A link that named a system that is not listed (security
 * S3) was ignored and nothing changed. A link the page could not use (a reset code that is old, used or was asked
 * for in another browser; Auth's refusal; a link that carried a session, as an invitation or a recovery sent from
 * the dashboard does) signed nobody in: the member is told to ask for a new one on this device, instead of meeting
 * a plain sign-in screen. The demo build has no sign-in and says nothing.
 */
export function SystemLinkNotice() {
	const t = useT();
	const {
		systems,
		linkRefused,
		dismissLinkRefused,
		linkUnusable,
		dismissLinkUnusable,
	} = useSystems();
	return (
		<>
			{linkRefused ? (
				<div
					role="alert"
					className={NOTICE_CLASS}
					data-testid="system-link-refused"
				>
					<span>{t("shell.system.linkRefused")}</span>
					<button
						type="button"
						onClick={dismissLinkRefused}
						className="underline"
					>
						{t("shell.system.close")}
					</button>
				</div>
			) : null}
			{linkUnusable && systems.length > 0 ? (
				<div
					role="alert"
					className={NOTICE_CLASS}
					data-testid="system-link-unusable"
				>
					<span>{t("shell.system.linkUnusable")}</span>
					<button
						type="button"
						onClick={dismissLinkUnusable}
						className="underline"
					>
						{t("shell.system.close")}
					</button>
				</div>
			) : null}
		</>
	);
}
