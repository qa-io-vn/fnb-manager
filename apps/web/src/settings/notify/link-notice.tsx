import { renderNotice } from "@fnb/notify/browser";
import { useLanguage, useT } from "../../i18n";
import type { LinkableKind } from "./source";
import { kindKey } from "./words";

export const WEB_EMAIL_PROVIDER = "brevo";

export function linkNoticeText(
	tenantName: string,
	channel: LinkableKind,
): string {
	return renderNotice({
		tenantName,
		channelKind: channel,
		provider: channel === "email" ? WEB_EMAIL_PROVIDER : channel,
	});
}

export function LinkNotice({
	tenantName,
	channel,
}: {
	tenantName: string;
	channel: LinkableKind;
}) {
	const t = useT();
	const { language } = useLanguage();
	return (
		<>
			<p className="text-sm" lang="vi" data-testid="notify-link-notice-text">
				{linkNoticeText(tenantName, channel)}
			</p>
			{language === "en" ? (
				<p className="text-sm" data-testid="notify-link-notice-gloss">
					{t("settings.notify.link.notice", {
						tenant: tenantName,
						channel: t(kindKey(channel)),
					})}
				</p>
			) : null}
		</>
	);
}
