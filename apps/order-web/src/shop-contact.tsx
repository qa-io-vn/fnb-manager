import config from "virtual:order-web-config";
import {
	addDays,
	ChatIcon,
	clock,
	isoDateIn,
	PhoneIcon,
	primaryButton,
	quietButton,
	secondaryButton,
	shownDate,
} from "@fnb/ordering";
import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	contactLinks,
	hasContact,
	hoursLine,
	type ShopHours,
	type WebContact,
} from "./contact";

// The shop's own contact under a delivery refusal (refusals.ts, refusalOffersContact): a button that opens the shop's
// Zalo chat, a tel: link with its number, a link back to its website, and one line of hours when the refusal already
// tells them. All of it comes from the brand's `webOrdering.contact` (checked when the site is built and again in
// contact.ts); a brand that gives none gets nothing here, so its page is as it was. Links only: the page still asks no
// other host for anything (its CSP has no navigation rule, and a link is not a request), and the ones that leave the
// page for another site carry rel="noopener noreferrer".

function dayWord(t: (key: string) => string, iso: string, now: number): string {
	const day = isoDateIn(Date.parse(iso));
	const today = isoDateIn(now);
	if (day === today) return t("closed.dayToday");
	if (day === addDays(today, 1)) return t("closed.dayTomorrow");
	return shownDate(day);
}

export function ShopContact({
	contact = config.webOrdering.contact,
	hours = null,
	phone = true,
	tone = "primary",
	now = Date.now(),
}: {
	/** the brand's contact; the build's by default */
	readonly contact?: WebContact | null;
	/** the shop's hours as the refusal tells them (contact.ts); none by default */
	readonly hours?: ShopHours | null;
	/** off where the screen already offers the store's own number */
	readonly phone?: boolean;
	/** the Zalo button: the screen's one action (primary), or one among a problem's steps (secondary) */
	readonly tone?: "primary" | "secondary";
	readonly now?: number;
}) {
	const { t } = useI18n();
	const all = contactLinks(contact);
	const links = phone ? all : { ...all, phone: null };
	if (!hasContact(links)) return null;
	const line = hoursLine(hours, now);
	return (
		<div className="flex flex-col gap-3" data-testid="shop-contact">
			{line === null ? null : (
				<p
					className="text-body font-medium text-ink"
					data-testid="shop-contact-hours"
					data-hours={line.kind}
				>
					{line.kind === "reopens"
						? t("closed.reopen", {
								time: clock(line.at),
								day: dayWord(t, line.at, now),
							})
						: t("web.contact.openUntil", { time: clock(line.at) })}
				</p>
			)}
			{links.zalo === null ? null : (
				<a
					href={links.zalo}
					target="_blank"
					rel="noopener noreferrer"
					className={tone === "primary" ? primaryButton : secondaryButton}
					// the name a screen reader says: the words shown, then that the chat opens outside this page
					aria-label={`${t("web.contact.zalo")} (${t("web.contact.newTab")})`}
					data-testid="shop-contact-zalo"
				>
					<ChatIcon />
					{t("web.contact.zalo")}
				</a>
			)}
			{links.phone === null ? null : (
				<a
					href={links.phone.href}
					className={secondaryButton}
					data-testid="shop-contact-phone"
				>
					<PhoneIcon />
					{t("web.contact.call", { phone: links.phone.shown })}
				</a>
			)}
			{links.website === null ? null : (
				<a
					href={links.website}
					rel="noopener noreferrer"
					className={quietButton}
					data-testid="shop-contact-website"
				>
					{t("web.contact.website")}
				</a>
			)}
		</div>
	);
}
