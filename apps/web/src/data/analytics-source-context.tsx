import type { ReportSource } from "@fnb/reports";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useQueryClient } from "@tanstack/react-query";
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
import { useLanguage } from "../i18n";
import { ANALYTICS_QUERY_ROOT } from "./invalidate-analytics";
import { CASHIER_FUNCTIONS, setNamesLanguage } from "./names-language";

export type AnalyticsSourceState =
	| { status: "loading" }
	| { status: "ready"; source: ReportSource }
	| { status: "failed" };

interface AnalyticsSourceHandle {
	readonly state: AnalyticsSourceState;
	readonly request: () => void;
}

const AnalyticsSourceContext = createContext<AnalyticsSourceHandle>({
	state: { status: "loading" },
	request: () => undefined,
});

export async function loadDemoAnalyticsSource(): Promise<ReportSource> {
	const demo = await import("../demo/demo-analytics-source");
	return demo.createWebDemoAnalyticsSource();
}

export async function loadSupabaseAnalyticsSource(
	client: SupabaseClient,
): Promise<ReportSource> {
	const live = await import("./supabase-analytics-source");
	return live.createSupabaseAnalyticsSource(client);
}

function useLoadedAnalyticsSource(
	load: (() => Promise<ReportSource>) | null,
): AnalyticsSourceState {
	const [state, setState] = useState<AnalyticsSourceState>({
		status: "loading",
	});
	useEffect(() => {
		if (!load) return;
		let active = true;
		setState({ status: "loading" });
		load().then(
			(source) => active && setState({ status: "ready", source }),
			() => active && setState({ status: "failed" }),
		);
		return () => {
			active = false;
		};
	}, [load]);
	return state;
}

/**
 * The cashier labels of report rows ("Thu ngân 2", "Cashier 2") are written in the app's language when the rows are
 * read, so a change of language reads the shift rows again.
 */
function useNamesLanguage(): void {
	const { language } = useLanguage();
	const queryClient = useQueryClient();
	setNamesLanguage(language);
	const seen = useRef(language);
	useEffect(() => {
		if (seen.current === language) return;
		seen.current = language;
		void queryClient.invalidateQueries({
			predicate: (query) =>
				query.queryKey[0] === ANALYTICS_QUERY_ROOT &&
				typeof query.queryKey[3] === "string" &&
				CASHIER_FUNCTIONS.has(query.queryKey[3]),
		});
	}, [language, queryClient]);
}

export function AnalyticsSourceProvider({ children }: { children: ReactNode }) {
	useNamesLanguage();
	const { mode } = useAppMode();
	const { client, clientFailed } = useSession();
	const [requested, setRequested] = useState(false);
	const request = useCallback(() => setRequested(true), []);
	const demoState = useLoadedAnalyticsSource(
		requested && mode === "demo" ? loadDemoAnalyticsSource : null,
	);
	const loadLive = useMemo(
		() => (client ? () => loadSupabaseAnalyticsSource(client) : null),
		[client],
	);
	const liveState = useLoadedAnalyticsSource(
		requested && mode !== "demo" ? loadLive : null,
	);
	const failed = mode !== "demo" && clientFailed;
	const state = useMemo<AnalyticsSourceState>(
		() =>
			mode === "demo" ? demoState : failed ? { status: "failed" } : liveState,
		[mode, demoState, failed, liveState],
	);
	const handle = useMemo(() => ({ state, request }), [state, request]);
	return (
		<AnalyticsSourceContext.Provider value={handle}>
			{children}
		</AnalyticsSourceContext.Provider>
	);
}

export function useAnalyticsSourceState(): AnalyticsSourceState {
	const { state, request } = useContext(AnalyticsSourceContext);
	useEffect(() => request(), [request]);
	return state;
}
