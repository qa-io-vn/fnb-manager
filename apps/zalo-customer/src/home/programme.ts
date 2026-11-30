import type { Translate } from "@fnb/zalo-mini";
import type { Programme } from "@fnb/zalo-mini/loyalty";
import { useCustomerData } from "../data/customer-data";
import { shownDate } from "../data/dates";

/** The programme home names: null while home loads, where it failed, or where the brand set none. */
export function useKnownProgramme(): Programme | null {
	const { home } = useCustomerData();
	return home.status === "ready" ? home.data.programme : null;
}

/**
 * The messages worded by what the programme credits (C5): each has a variant for a programme without points
 * ("{key}Stamps"), so a stamps-only programme never speaks of points, above all on the purpose screen, which is the
 * consent statement and must name only what is processed. "Nhận dấu từ hóa đơn" opens a claim titled the same, whose
 * matched result (a receipt's or the counter's, in the wallet's lists too) says "Đã cộng dấu"; a closed joining says
 * which claim is not open. A text shown only while no programme is known (the join prompt's) is worded for any
 * programme instead, and is not among them.
 */
export const PROGRAMME_WORDED_KEYS = [
	"join.purpose.intro",
	"join.purpose.why",
	"join.purpose.titleClaim",
	"home.claim",
	"join.follow.body",
	"claim.title",
	"claim.state.matched",
	"claim.result.matched.title",
	"counter.result.confirmed.title",
	"counterClaims.state.confirmed",
	"join.closed.no-programme",
	"join.closed.no-privacy",
] as const;
export type ProgrammeWordedKey = (typeof PROGRAMME_WORDED_KEYS)[number];

/** The key to read for a programme: its stamps-only variant when it gives no points; the key itself otherwise or unknown. */
export function programmeKey(
	key: ProgrammeWordedKey,
	programme: Pick<Programme, "pointsEnabled"> | null,
): string {
	return programme !== null && !programme.pointsEnabled ? `${key}Stamps` : key;
}

function programmeWorded(key: string): key is ProgrammeWordedKey {
	return (PROGRAMME_WORDED_KEYS as readonly string[]).includes(key);
}

/**
 * programmeKey for a key put together from a state (`claim.state.${state}`): the programme's variant where the key is
 * one of PROGRAMME_WORDED_KEYS, the key itself for any other state.
 */
export function programmeStateKey(
	key: string,
	programme: Pick<Programme, "pointsEnabled"> | null,
): string {
	return programmeWorded(key) ? programmeKey(key, programme) : key;
}

export interface ProgrammeTexts {
	readonly summary: string;
	readonly reward: string;
	readonly rules: readonly string[];
	readonly period: string | null;
}

export function programmeTexts(
	programme: Programme,
	t: Translate,
): ProgrammeTexts {
	const rules = [
		programme.stampRule ?? t("programme.stampRule"),
		programme.stampValidityMonths === null
			? null
			: t("programme.stampValidity", {
					months: programme.stampValidityMonths,
				}),
		programme.pointsEnabled
			? (programme.pointsRule ?? t("programme.pointsRule"))
			: null,
		programme.pointsEnabled && programme.pointsExpiryMonths !== null
			? t("programme.pointsValidity", { months: programme.pointsExpiryMonths })
			: null,
		programme.welcomeStamps > 0
			? t("home.welcomeStamps", { count: programme.welcomeStamps })
			: null,
	].filter((rule): rule is string => rule !== null);
	const period =
		programme.startsOn === null
			? null
			: programme.endsOn === null
				? t("programme.from", { start: shownDate(programme.startsOn) })
				: t("programme.between", {
						start: shownDate(programme.startsOn),
						end: shownDate(programme.endsOn),
					});
	return {
		summary:
			programme.summary ??
			t("programme.summary", { count: programme.stampsPerCard }),
		reward:
			programme.rewardSummary ??
			t("programme.reward", { count: programme.stampsPerCard }),
		rules,
		period,
	};
}

export function retentionText(programme: Programme, t: Translate): string {
	return programme.retentionMonths === null
		? t("join.purpose.howLongPolicy")
		: t("join.purpose.howLong", { months: programme.retentionMonths });
}
