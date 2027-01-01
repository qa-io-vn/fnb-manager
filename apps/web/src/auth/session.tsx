import type { SupabaseClient } from "@supabase/supabase-js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { forgetPacks } from "../datapack/pack-cache";
import { configuredSystems } from "../lib/env";
import { setStorageNamespace } from "../lib/storage-namespace";
import { type SystemClientLoader, systemClient } from "../lib/supabase";
import {
	addressWithoutLink,
	readSystemLink,
	type SystemLink,
	unusableLink,
} from "../lib/system-link";
import { type SystemEntry, storageNamespaceOf } from "../lib/systems";
import { DEMO_SCOPE, usePreferences } from "../state/preferences";
import {
	type SessionState,
	SystemSessions,
	type SystemSlot,
} from "./system-sessions";

export {
	nextSessionState,
	type SessionState,
	type SessionStatus,
} from "./system-sessions";

export interface ReturnState {
	from: string;
	expired: boolean;
}

const AUTH_PATHS = ["/dang-nhap", "/quen-mat-khau", "/mat-khau-moi"];

function isControl(character: string): boolean {
	const code = character.codePointAt(0) ?? 0;
	return code < 0x20 || code === 0x7f;
}

export function safeReturnPath(path: unknown): string {
	if (typeof path !== "string" || !path.startsWith("/")) return "/";
	if (path.startsWith("//") || path.includes("\\")) return "/";
	if ([...path].some(isControl)) return "/";
	const bare = path.split(/[?#]/)[0] ?? "/";
	return AUTH_PATHS.includes(bare) ? "/" : path;
}

export function returnStateOf(state: unknown): ReturnState {
	if (typeof state !== "object" || state === null) {
		return { from: "/", expired: false };
	}
	const record = state as Record<string, unknown>;
	return {
		from: safeReturnPath(record.from),
		expired: record.expired === true,
	};
}

interface SessionContextValue extends SessionState {
	/** the active system (null in the demo build) */
	systemId: string | null;
	client: SupabaseClient | null;
	clientFailed: boolean;
	finishRecovery: () => void;
	/** asked when a new password is saved: false once the recovery's time is over, and the recovery then ends */
	recoveryOpen: () => boolean;
	signOut: () => Promise<void>;
}

export interface SystemsContextValue {
	systems: readonly SystemEntry[];
	active: SystemEntry | null;
	slot: (systemId: string) => SystemSlot;
	/** loads a system's client (the switcher reads its tenants) without making it active */
	ensure: (systemId: string) => Promise<SupabaseClient | null>;
	/** opens a system, and a tenant of it when given; the page stays on its route */
	activate: (systemId: string, tenantId?: string) => void;
	signOutSystem: (systemId: string) => Promise<void>;
	signOutAll: () => Promise<void>;
	/** the address named a system that is not listed (or a code without one): it was ignored */
	linkRefused: boolean;
	dismissLinkRefused: () => void;
	/** the address carried a reset code that is still being exchanged */
	linkPending: boolean;
	/** the page was opened with a link it could not use (system-link.ts unusableLink) */
	linkUnusable: boolean;
	dismissLinkUnusable: () => void;
	/** changes with every session change of any system */
	version: number;
}

const SessionContext = createContext<SessionContextValue | null>(null);
const SystemsContext = createContext<SystemsContextValue | null>(null);

const SIGNED_OUT: SystemSlot = {
	status: "signed-out",
	session: null,
	recovering: false,
	expired: false,
	client: null,
	clientFailed: false,
	loaded: false,
};

function useQueryClients() {
	const [clients] = useState(() => new Map<string, QueryClient>());
	return useCallback(
		(scope: string) => {
			let client = clients.get(scope);
			if (client === undefined) {
				client = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });
				clients.set(scope, client);
			}
			return client;
		},
		[clients],
	);
}

function readLinkOnce(systems: readonly SystemEntry[]): SystemLink {
	if (typeof window === "undefined") return { kind: "none" };
	return readSystemLink(window.location.search, systems);
}

function activeSystemOf(
	systems: readonly SystemEntry[],
	link: SystemLink,
	preferred: string | null,
): SystemEntry | null {
	const byId = (id: string | null) =>
		systems.find((system) => system.id === id);
	if (link.kind === "system") return byId(link.systemId) ?? null;
	// without a saved choice the page opens what it opened before the list: that project's entry, wherever it stands
	return (
		byId(preferred) ??
		systems.find((system) => system.legacy) ??
		systems[0] ??
		null
	);
}

/**
 * The sessions of every listed system (system-sessions.ts) and the active one. Each system has its own React Query
 * cache: the tree below is keyed by the active system, so a switch starts from that system's cache and no query
 * result of one system is ever rendered for another; a user change or sign-out clears only that system's cache and
 * data packs. useSession() keeps its shape for the active system.
 */
export function SessionProvider({
	systems = configuredSystems,
	loadClient = systemClient,
	children,
}: {
	systems?: readonly SystemEntry[];
	loadClient?: SystemClientLoader;
	children: ReactNode;
}) {
	const queryClientFor = useQueryClients();
	const [link] = useState(() => readLinkOnce(systems));
	const [linkRefused, setLinkRefused] = useState(link.kind === "refused");
	const [linkPending, setLinkExchanging] = useState(
		link.kind === "system" && link.code !== null,
	);
	const linkUnusable = useSyncExternalStore(
		unusableLink.subscribe,
		unusableLink.seen,
	);
	const { preferences, update } = usePreferences();
	const [store] = useState(
		() =>
			new SystemSessions(systems, loadClient, {
				onUserChange: (systemId) => {
					queryClientFor(systemId).clear();
					const system = systems.find((entry) => entry.id === systemId);
					if (system) forgetPacks(storageNamespaceOf(system));
				},
			}),
	);
	useSyncExternalStore(store.subscribe, store.getVersion);
	const [linkActive] = useState(() =>
		activeSystemOf(systems, link, preferences.activeSystemId),
	);
	// a listed ?system= wins over the saved choice until it is saved (the effect below)
	const [linkUnsaved, setLinkUnsaved] = useState(link.kind === "system");
	const active = useMemo(() => {
		if (linkUnsaved) return linkActive;
		const chosen = systems.find(
			(system) => system.id === preferences.activeSystemId,
		);
		return chosen ?? linkActive;
	}, [systems, preferences.activeSystemId, linkActive, linkUnsaved]);
	const activeId = active?.id ?? null;
	setStorageNamespace(active ? storageNamespaceOf(active) : "");

	useEffect(() => {
		store.activate(activeId);
	}, [store, activeId]);

	useEffect(() => {
		if (activeId !== preferences.activeSystemId && activeId !== null) {
			update({ activeSystemId: activeId });
		}
	}, [activeId, preferences.activeSystemId, update]);

	const handled = useRef(false);
	useEffect(() => {
		if (handled.current || link.kind === "none") return;
		handled.current = true;
		window.history.replaceState(
			window.history.state,
			"",
			addressWithoutLink(window.location.href),
		);
		if (link.kind === "system") {
			update({ activeSystemId: link.systemId });
			setLinkUnsaved(false);
			if (link.code !== null) {
				// a code that signs nobody in (used, old, or asked for in another browser) is said on the page
				void store
					.exchange(link.systemId, link.code, link.flowId)
					.then((exchanged) => {
						if (!exchanged) unusableLink.set(true);
						setLinkExchanging(false);
					});
			}
		}
	}, [link, store, update]);

	const slot = activeId === null ? SIGNED_OUT : store.slot(activeId);
	const finishRecovery = useCallback(() => {
		if (activeId !== null) store.finishRecovery(activeId);
	}, [store, activeId]);
	const recoveryOpen = useCallback(
		() => activeId !== null && store.recoveryOpen(activeId),
		[store, activeId],
	);
	const signOut = useCallback(async () => {
		if (activeId !== null) await store.signOut(activeId);
	}, [store, activeId]);

	const session = useMemo<SessionContextValue>(
		() => ({
			status: slot.status,
			session: slot.session,
			recovering: slot.recovering,
			expired: slot.expired,
			client: slot.client,
			clientFailed: slot.clientFailed,
			systemId: activeId,
			finishRecovery,
			recoveryOpen,
			signOut,
		}),
		[slot, activeId, finishRecovery, recoveryOpen, signOut],
	);

	const activate = useCallback(
		(systemId: string, tenantId?: string) => {
			if (!systems.some((system) => system.id === systemId)) return;
			update({
				activeSystemId: systemId,
				...(tenantId === undefined ? {} : { tenantId, storeIds: null }),
			});
		},
		[systems, update],
	);
	const version = store.getVersion();
	const systemsValue = useMemo<SystemsContextValue>(
		() => ({
			systems,
			active,
			slot: (systemId) => store.slot(systemId),
			ensure: (systemId) => store.ensure(systemId),
			activate,
			signOutSystem: (systemId) => store.signOut(systemId),
			signOutAll: () => store.signOutAll(),
			linkRefused,
			dismissLinkRefused: () => setLinkRefused(false),
			linkPending,
			linkUnusable,
			dismissLinkUnusable: () => unusableLink.set(false),
			version,
		}),
		[
			systems,
			active,
			store,
			activate,
			linkRefused,
			linkPending,
			linkUnusable,
			version,
		],
	);

	const scope = activeId ?? DEMO_SCOPE;
	return (
		<SystemsContext.Provider value={systemsValue}>
			<SessionContext.Provider value={session}>
				<QueryClientProvider key={scope} client={queryClientFor(scope)}>
					{children}
				</QueryClientProvider>
			</SessionContext.Provider>
		</SystemsContext.Provider>
	);
}

export function useSession(): SessionContextValue {
	const value = useContext(SessionContext);
	if (value === null) throw new Error("SessionProvider is missing");
	return value;
}

export function useSystems(): SystemsContextValue {
	const value = useContext(SystemsContext);
	if (value === null) throw new Error("SessionProvider is missing");
	return value;
}

/** The active system, or null outside a SessionProvider (unit tests) and in the demo build. */
export function useActiveSystem(): SystemEntry | null {
	return useContext(SystemsContext)?.active ?? null;
}

/** The listed systems, empty outside a SessionProvider. */
export function useSystemCount(): number {
	return useContext(SystemsContext)?.systems.length ?? 0;
}

/** The systems context, or null outside a SessionProvider (pages tested on their own). */
export function useOptionalSystems(): SystemsContextValue | null {
	return useContext(SystemsContext);
}
