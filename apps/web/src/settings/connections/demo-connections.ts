import { addDays, type IsoDate } from "../../lib/business-dates";
import type { StoreProfile } from "../source";
import type { StoreConnection } from "./connections";

export function demoConnections(
	profiles: readonly StoreProfile[],
	asOf: IsoDate,
): StoreConnection[] {
	return profiles.map((profile, index) => ({
		storeId: profile.storeId,
		name: profile.name,
		code: profile.code,
		active: true,
		connector: "mock",
		accountPosition: 1,
		accountStatus: "active",
		incrementalSync: true,
		openingHoursSet: profile.openingHours !== null,
		lastSuccess: {
			incremental: `${asOf}T04:30:00.000Z`,
			nightly: `${addDays(asOf, -index)}T20:00:00.000Z`,
		},
		verifiedDays: 14 - index,
		resyncDates: [],
		businessToday: asOf,
	}));
}
