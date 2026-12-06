import { useQuery } from "@tanstack/react-query";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import { query } from "./rpc";
import { keysOf, useMember, useSession } from "./session";

export interface StoreChoice {
	readonly id: string;
	readonly name: string;
}

interface StoreValue {
	readonly store: StoreChoice;
	readonly stores: readonly StoreChoice[];
	choose(id: string): void;
}

const StoreContext = createContext<StoreValue | null>(null);

/** The stores of the signed-in member at this brand: from the sign-in answer, else read under RLS. */
function useMemberStores(): readonly StoreChoice[] | null {
	const { member } = useMember();
	const { client } = useSession();
	const given = useMemo(() => {
		if (member.store_ids === null) return null;
		return member.store_ids.map((id, index) => ({
			id,
			name: member.stores[index] ?? id,
		}));
	}, [member]);
	const [read, setRead] = useState<readonly StoreChoice[] | null>(null);
	useEffect(() => {
		if (given !== null) return;
		// shown_name: the owner's display name of the store, else its iPOS name (ADR-081)
		query<{ id: string; name: string }[]>(
			client
				.from("stores")
				.select("id, name:shown_name")
				.eq("tenant_id", member.tenant_id)
				.order("shown_name"),
		)
			.then((rows) =>
				setRead(rows.map((row) => ({ id: row.id, name: row.name }))),
			)
			.catch(() => setRead([]));
	}, [client, given, member.tenant_id]);
	return given ?? read;
}

/** The query of the stores' shown names; the owner's "Tên hiển thị" card asks it again after renaming a store. */
const STORE_NAMES_KEY = "store-names";
const NAMES_STALE_MS = 5 * 60_000;
const NAMES_AGAIN_MS = 15 * 60_000;

/**
 * The member's stores with their names as shown now (ADR-081). The sign-in answer and the first read carry the names of
 * that moment, so the shown names (the owner's display name, else the iPOS name) are read again under RLS at the start,
 * every 15 minutes and after the owner renames a store on this counter: the printed ticket, the top bar and the picker
 * then name the store as the owner does without a new sign-in. A failed read keeps the names already known, and the list
 * keeps its identity until a name really changes.
 */
function useShownStores(
	listed: readonly StoreChoice[] | null,
): readonly StoreChoice[] | null {
	const { client } = useSession();
	const ids = useMemo(() => (listed ?? []).map((store) => store.id), [listed]);
	const asked = useQuery({
		queryKey: [STORE_NAMES_KEY, ids],
		queryFn: async () => {
			const rows = await query<{ id: string; name: unknown }[]>(
				client.from("stores").select("id, name:shown_name").in("id", ids),
			);
			const names: Record<string, string> = {};
			for (const row of rows) {
				if (typeof row.name === "string" && row.name.trim() !== "")
					names[row.id] = row.name;
			}
			return names;
		},
		enabled: ids.length > 0,
		staleTime: NAMES_STALE_MS,
		refetchInterval: NAMES_AGAIN_MS,
		retry: false,
	});
	const names = asked.data;
	return useMemo(() => {
		if (listed === null || names === undefined) return listed;
		if (listed.every((store) => (names[store.id] ?? store.name) === store.name))
			return listed;
		return listed.map((store) => ({
			id: store.id,
			name: names[store.id] ?? store.name,
		}));
	}, [listed, names]);
}

export function StoreProvider({
	children,
	picker,
	loading,
	none,
}: {
	readonly children: ReactNode;
	readonly picker: (
		stores: readonly StoreChoice[],
		choose: (id: string) => void,
	) => ReactNode;
	readonly loading: ReactNode;
	readonly none: ReactNode;
}) {
	const stores = useShownStores(useMemberStores());
	const storeKey = keysOf(useSession().environment).store;
	const [chosen, setChosen] = useState<string | null>(() => {
		try {
			return window.localStorage.getItem(storeKey);
		} catch {
			return null;
		}
	});
	const choose = (id: string) => {
		try {
			window.localStorage.setItem(storeKey, id);
		} catch {
			// remembered for this visit only
		}
		setChosen(id);
	};
	if (stores === null) return <>{loading}</>;
	if (stores.length === 0) return <>{none}</>;
	const store =
		stores.find((candidate) => candidate.id === chosen) ??
		(stores.length === 1 ? stores[0] : undefined);
	if (store === undefined) return <>{picker(stores, choose)}</>;
	return (
		<StoreContext.Provider value={{ store, stores, choose }}>
			{children}
		</StoreContext.Provider>
	);
}

export function useStore(): StoreValue {
	const value = useContext(StoreContext);
	if (value === null) throw new Error("useStore needs a StoreProvider");
	return value;
}
