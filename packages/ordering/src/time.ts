import { type IsoDate, WEEKDAYS, type Weekday } from "@fnb/zalo-mini/loyalty";

// The shop's calendar and clock as the ordering screens show them (moved from the customer Mini App's data/dates.ts,
// which keeps the loyalty programme's own date rules and re-exports these).

export const SHOP_TIME_ZONE = "Asia/Ho_Chi_Minh";
const DAY_MS = 86_400_000;

export function isoDateIn(
	instant: number,
	timeZone: string = SHOP_TIME_ZONE,
): IsoDate {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(new Date(instant));
	const part = (type: string) =>
		parts.find((entry) => entry.type === type)?.value ?? "";
	return `${part("year")}-${part("month")}-${part("day")}`;
}

export function addDays(date: IsoDate, days: number): IsoDate {
	const at = Date.parse(`${date}T00:00:00Z`) + days * DAY_MS;
	return new Date(at).toISOString().slice(0, 10);
}

export function weekdayOf(date: IsoDate): Weekday {
	const index = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
	return WEEKDAYS[index] ?? "mon";
}

export function shownDate(date: IsoDate): string {
	const [year, month, day] = date.split("-");
	return `${day}/${month}/${year}`;
}

export function shownTime(
	instant: number,
	timeZone: string = SHOP_TIME_ZONE,
): string {
	return new Intl.DateTimeFormat("en-GB", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
	}).format(new Date(instant));
}

export function shownInstant(
	iso: string,
	timeZone: string = SHOP_TIME_ZONE,
): string {
	const instant = Date.parse(iso);
	if (Number.isNaN(instant)) return "";
	const time = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(new Date(instant));
	return `${time} ${shownDate(isoDateIn(instant, timeZone))}`;
}

/** A time of day in the shop's time zone, "14:05". */
export function clock(iso: string): string {
	return shownTime(Date.parse(iso)).slice(0, 5);
}
