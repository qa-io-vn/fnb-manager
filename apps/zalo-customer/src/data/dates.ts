import { addDays, isoDateIn, SHOP_TIME_ZONE } from "@fnb/ordering";
import { CLAIM_WINDOW_HOURS, type IsoDate } from "@fnb/zalo-mini/loyalty";

// The shop's calendar and clock live in @fnb/ordering (time.ts), shared with the ordering screens; the loyalty
// programme's own date rules stay here.
export {
	addDays,
	clock,
	isoDateIn,
	SHOP_TIME_ZONE,
	shownDate,
	shownInstant,
	shownTime,
	weekdayOf,
} from "@fnb/ordering";

const DAY_MS = 86_400_000;

/**
 * A date plus calendar months, clamped to the last day of a shorter month the
 * way PostgreSQL adds months to a date (31 August plus six months is 28
 * February).
 */
export function addMonths(date: IsoDate, months: number): IsoDate {
	const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
	const total = year * 12 + (month - 1) + months;
	const toYear = Math.floor(total / 12);
	const toMonth = ((total % 12) + 12) % 12;
	const lastDay = new Date(Date.UTC(toYear, toMonth + 1, 0)).getUTCDate();
	return new Date(Date.UTC(toYear, toMonth, Math.min(day, lastDay)))
		.toISOString()
		.slice(0, 10);
}

/** The instant of the local midnight that starts a date in the shop's time zone. */
export function localMidnight(
	date: IsoDate,
	timeZone: string = SHOP_TIME_ZONE,
): number {
	const utc = Date.parse(`${date}T00:00:00Z`);
	const shown = Date.parse(`${isoDateIn(utc, timeZone)}T00:00:00Z`);
	const parts = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	})
		.formatToParts(new Date(utc))
		.reduce<Record<string, number>>((all, part) => {
			all[part.type] = Number(part.value);
			return all;
		}, {});
	const offset =
		shown - utc + ((parts.hour ?? 0) * 60 + (parts.minute ?? 0)) * 60_000;
	return utc - offset;
}

/**
 * ADR-047: a credit issued at an instant is valid through the local date of it
 * plus the programme's months and ends at the local midnight closing that day.
 */
export function creditEnd(
	issuedAt: number,
	months: number,
	timeZone: string = SHOP_TIME_ZONE,
): { readonly validThrough: IsoDate; readonly expiresAt: number } {
	const validThrough = addMonths(isoDateIn(issuedAt, timeZone), months);
	return {
		validThrough,
		expiresAt: localMidnight(addDays(validThrough, 1), timeZone),
	};
}

export function daysBetween(from: IsoDate, to: IsoDate): number {
	return Math.round(
		(Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
	);
}

export function claimDates(
	now: number,
	windowHours: number = CLAIM_WINDOW_HOURS,
): readonly IsoDate[] {
	const today = isoDateIn(now);
	const days = Math.max(
		0,
		daysBetween(isoDateIn(now - windowHours * 3_600_000), today),
	);
	return Array.from({ length: days + 1 }, (_, index) => addDays(today, -index));
}
