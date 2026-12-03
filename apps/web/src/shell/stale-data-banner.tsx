import { useQuery } from "@tanstack/react-query";
import { useAppMode } from "../app-mode/app-mode";
import type { Freshness, RowSource, TenantRow } from "../data/row-source";
import { useT } from "../i18n";
import { localHourOf, todayIn } from "../lib/business-dates";
import { useFormatters } from "../state/formatters";

export const STALE_AFTER_MINUTES = 90;
export const OPENING_FROM_HOUR = 7;
export const OPENING_UNTIL_HOUR = 22;

export type StaleState =
	| { kind: "fresh" }
	| { kind: "unreachable" }
	| { kind: "never" }
	| { kind: "stale"; finishedAt: Date };

export interface StaleInput {
	readonly freshness: Freshness | undefined;
	readonly failed: boolean;
	readonly now: Date;
	readonly timeZone: string;
}

export function isOpeningHour(now: Date, timeZone: string): boolean {
	const hour = localHourOf(now, timeZone);
	return hour >= OPENING_FROM_HOUR && hour < OPENING_UNTIL_HOUR;
}

export function staleStateOf({
	freshness,
	failed,
	now,
	timeZone,
}: StaleInput): StaleState {
	if (failed) return { kind: "unreachable" };
	if (freshness === undefined || freshness.kind === "sample") {
		return { kind: "fresh" };
	}
	if (!isOpeningHour(now, timeZone)) return { kind: "fresh" };
	if (freshness.kind === "never") return { kind: "never" };
	const ageMs = now.getTime() - freshness.finishedAt.getTime();
	return ageMs > STALE_AFTER_MINUTES * 60_000
		? { kind: "stale", finishedAt: freshness.finishedAt }
		: { kind: "fresh" };
}

export function StaleDataBanner({
	source,
	tenant,
	now = () => new Date(),
}: {
	source: RowSource;
	tenant: TenantRow;
	now?: () => Date;
}) {
	const t = useT();
	const { mode } = useAppMode();
	const formatters = useFormatters(tenant);
	const freshness = useQuery({
		queryKey: [source.kind, "freshness", tenant.id],
		queryFn: () => source.freshness(tenant.id),
		refetchInterval: 5 * 60_000,
	});
	if (mode === "demo") return null;
	const current = now();
	const state = staleStateOf({
		freshness: freshness.data,
		failed: freshness.isError && freshness.data === undefined,
		now: current,
		timeZone: tenant.timeZone,
	});
	if (state.kind === "fresh") return null;
	const text = (() => {
		if (state.kind === "unreachable") return t("stale.unreachable");
		if (state.kind === "never") return t("stale.never");
		const time = formatters.time(state.finishedAt);
		const finishedOn = todayIn(tenant.timeZone, state.finishedAt);
		return finishedOn === todayIn(tenant.timeZone, current)
			? t("stale.banner", { time })
			: t("stale.bannerOn", { time, date: formatters.date(finishedOn) });
	})();
	return (
		<div
			role="status"
			className="border-b border-warning bg-warning-soft px-4 py-1.5 text-xs text-ink sm:text-sm print:hidden"
			data-testid="stale-data-banner"
		>
			<p className="mx-auto max-w-6xl font-medium">{text}</p>
		</div>
	);
}
