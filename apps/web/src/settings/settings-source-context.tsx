import type { SupabaseClient } from "@supabase/supabase-js";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useAppMode } from "../app-mode/app-mode";
import { useSession } from "../auth/session";
import type { CustomerSource, LoyaltySource } from "../loyalty/source";
import type { OperationsSource } from "../operations/source";
import type { ManualSettingsSource } from "./manual/source";
import type { NotifySource } from "./notify/source";
import type { RewardsSource } from "./rewards/source";
import type { SettingsSource } from "./source";
import type { StaffSettingsSource } from "./staff/source";

export interface SettingsSources {
	readonly source: SettingsSource;
	readonly manual: ManualSettingsSource;
	readonly staff: StaffSettingsSource;
	readonly operations: OperationsSource | null;
	readonly loyalty?: LoyaltySource | null;
	readonly customers?: CustomerSource | null;
	readonly rewards?: RewardsSource | null;
	readonly notify?: NotifySource | null;
}

export type SettingsSourceState =
	| { status: "loading" }
	| ({ status: "ready" } & SettingsSources)
	| { status: "failed" };

interface SettingsSourceHandle {
	readonly state: SettingsSourceState;
	readonly request: () => void;
	readonly retry: () => void;
}

const SettingsSourceContext = createContext<SettingsSourceHandle>({
	state: { status: "loading" },
	request: () => undefined,
	retry: () => undefined,
});

export async function loadDemoSettingsSource(): Promise<SettingsSources> {
	const [
		demo,
		manual,
		staff,
		store,
		loyalty,
		rewards,
		notify,
		engine,
		digests,
		analytics,
	] = await Promise.all([
		import("./demo-settings-source"),
		import("./manual/demo-manual-source"),
		import("./staff/demo-staff-source"),
		import("../demo/demo-settings"),
		import("../loyalty/demo-loyalty-source"),
		import("./rewards/demo-rewards-source"),
		import("./notify/demo-notify-source"),
		import("@fnb/demo-analytics"),
		import("./notify/demo-digests"),
		import("../demo/demo-analytics-source"),
	]);
	const settings = store.sharedDemoSettings();
	return {
		source: demo.createDemoSettingsSource(settings),
		manual: manual.createDemoManualSource(settings),
		staff: staff.createDemoStaffSource(settings),
		operations: null,
		loyalty: loyalty.createDemoLoyaltySource(),
		customers: null,
		rewards: rewards.createDemoRewardsSource(),
		notify: notify.createDemoNotifySource({
			storeIds: engine.demoStoreIds(),
			digests: () => {
				const asOf = engine.sharedDemoDays().asOf();
				return digests.buildDemoDigests({
					source: analytics.createWebDemoAnalyticsSource(),
					stores: engine.demoStores(asOf).map((row) => ({
						id: row.id,
						name: row.name,
						timeZone: row.timeZone,
						businessDayStartMinutes: row.businessDayStartMinutes,
					})),
					asOf,
					now: new Date(),
				});
			},
		}),
	};
}

export async function loadSupabaseSettingsSource(
	client: SupabaseClient,
): Promise<SettingsSources> {
	const [live, manual, staff, operations, loyalty, rewards, notify] =
		await Promise.all([
			import("./supabase-settings-source"),
			import("./manual/supabase-manual-source"),
			import("./staff/supabase-staff-source"),
			import("../operations/supabase-operations-source"),
			import("../loyalty/supabase-loyalty-source"),
			import("./rewards/supabase-rewards-source"),
			import("./notify/supabase-notify-source"),
		]);
	return {
		source: live.createSupabaseSettingsSource(client),
		manual: manual.createSupabaseManualSource(client),
		staff: staff.createSupabaseStaffSource(client),
		operations: operations.createSupabaseOperationsSource(client),
		loyalty: loyalty.createSupabaseLoyaltySource(client),
		customers: loyalty.createSupabaseCustomerSource(client),
		rewards: rewards.createSupabaseRewardsSource(client),
		notify: notify.createSupabaseNotifySource(client),
	};
}

function useLoadedSettingsSource(
	load: (() => Promise<SettingsSources>) | null,
): readonly [SettingsSourceState, () => void] {
	const [state, setState] = useState<SettingsSourceState>({
		status: "loading",
	});
	const latestRun = useRef(0);
	const start = useCallback(() => {
		if (!load) return;
		latestRun.current += 1;
		const run = latestRun.current;
		setState({ status: "loading" });
		load().then(
			(sources) =>
				latestRun.current === run && setState({ status: "ready", ...sources }),
			() => latestRun.current === run && setState({ status: "failed" }),
		);
	}, [load]);
	useEffect(() => {
		start();
		return () => {
			latestRun.current += 1;
		};
	}, [start]);
	return [state, start];
}

export function SettingsSourceProvider({ children }: { children: ReactNode }) {
	const { mode } = useAppMode();
	const { client, clientFailed } = useSession();
	const [requested, setRequested] = useState(false);
	const [demoState, reloadDemo] = useLoadedSettingsSource(
		requested && mode === "demo" ? loadDemoSettingsSource : null,
	);
	const loadLive = useMemo(
		() => (client ? () => loadSupabaseSettingsSource(client) : null),
		[client],
	);
	const [liveState, reloadLive] = useLoadedSettingsSource(
		requested && mode !== "demo" ? loadLive : null,
	);
	const failed = mode !== "demo" && clientFailed;
	const state = useMemo<SettingsSourceState>(
		() =>
			mode === "demo" ? demoState : failed ? { status: "failed" } : liveState,
		[mode, demoState, failed, liveState],
	);
	const retry = mode === "demo" ? reloadDemo : reloadLive;
	const failedBefore = useRef(false);
	useEffect(() => {
		failedBefore.current = state.status === "failed";
	}, [state.status]);
	const request = useCallback(() => {
		setRequested(true);
		if (failedBefore.current) {
			failedBefore.current = false;
			retry();
		}
	}, [retry]);
	const handle = useMemo(
		() => ({ state, request, retry }),
		[state, request, retry],
	);
	return (
		<SettingsSourceContext.Provider value={handle}>
			{children}
		</SettingsSourceContext.Provider>
	);
}

export function useSettingsSourceState(): SettingsSourceState {
	const { state, request } = useContext(SettingsSourceContext);
	useEffect(() => {
		request();
	}, [request]);
	return state;
}

export function useRetrySettingsSource(): () => void {
	return useContext(SettingsSourceContext).retry;
}
