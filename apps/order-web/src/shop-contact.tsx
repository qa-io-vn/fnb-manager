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
import { useEffect, useState } from "react";
import { contactLinks, hasContact, type WebContact } from "./contact";
import { hoursLine, type ShopHours } from "./shop-hours";

// The shop's own contact under a delivery refusal (refusals.ts, refusalOffersContact): a button that opens the shop's
// Zalo chat, a tel: link with its number, a link back to its website, and one line of hours when the refusal already
// tells them. All of it comes from the brand's `webOrdering.contact` (checked when the site is built and again in
// contact.ts); a brand that gives none gets nothing here, so its page is as it was. Links only: the page still asks no
// other host for anything (its CSP has no navigation rule, and a link is not a request), and the ones that leave the
// page for another site carry rel="noopener noreferrer". The line of hours names an instant ("07:00 ngày mai"), so it
// keeps a clock of its own: a page left open overnight stops saying it once the instant has passed (shop-hours.ts).

function dayWord(t: (key: string) => string, iso: string, now: number): string {
	const day = isoDateIn(Date.parse(iso));
	const today = isoDateIn(now);
	if (day === today) return t("closed.dayToday");
	if (day === addDays(today, 1)) return t("closed.dayTomorrow");
	return shownDate(day);
}

/** how often the line of hours reads the clock while the page is open */
export const HOURS_TICK_MS = 30_000;

/**
 * The clock of the line of hours: read every 30 seconds, and at once when the page is shown again (a phone holds back
 * the timers of a tab in the background, and brings a page back from its memory without loading it).
 */
function useHoursClock(): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const read = () => setNow(Date.now());
		const timer = setInterval(read, HOURS_TICK_MS);
		document.addEventListener("visibilitychange", read);
		window.addEventListener("pageshow", read);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", read);
			window.removeEventListener("pageshow", read);
		};
	}, []);
	return now;
}

/** The line of hours, as true as the clock: it goes once the opening or the closing it names has passed. */
function HoursLine({
	hours,
	at,
}: {
	readonly hours: ShopHours;
	/** a fixed instant (a test's); the clock otherwise */
	readonly at: number | undefined;
}) {
	const { t } = useI18n();
	const clockNow = useHoursClock();
	const now = at ?? clockNow;
	const line = hoursLine(hours, now);
	if (line === null) return null;
	return (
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
	);
}

export function ShopContact({
	contact = config.webOrdering.contact,
	hours = null,
	phone = true,
	tone = "primary",
	now,
}: {
	/** the brand's contact; the build's by default */
	readonly contact?: WebContact | null;
	/** the shop's hours as the refusal tells them (shop-hours.ts); none by default */
	readonly hours?: ShopHours | null;
	/** off where the screen already offers the store's own number */
	readonly phone?: boolean;
	/** the Zalo button: the screen's one action (primary), or one among a problem's steps (secondary) */
	readonly tone?: "primary" | "secondary";
	/** a fixed instant for the line of hours (a test's); the page's clock when left out */
	readonly now?: number;
}) {
	const { t } = useI18n();
	const all = contactLinks(contact);
	const links = phone ? all : { ...all, phone: null };
	if (!hasContact(links)) return null;
	return (
		<div className="flex flex-col gap-3" data-testid="shop-contact">
			{hours === null ? null : <HoursLine hours={hours} at={now} />}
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
