import type { PlatformStorage } from "@fnb/ordering";
import { createContext, type ReactNode, useContext } from "react";

// The tab's own storage (sessionStorage under the brand's prefix): the basket, the delivery being filled and the request
// being placed live here, so a reload or a lost connection keeps them, and closing the tab drops them.

const TabStorageContext = createContext<PlatformStorage | null>(null);

export function TabStorageProvider({
	storage,
	children,
}: {
	readonly storage: PlatformStorage;
	readonly children: ReactNode;
}) {
	return (
		<TabStorageContext.Provider value={storage}>
			{children}
		</TabStorageContext.Provider>
	);
}

export function useTabStorage(): PlatformStorage {
	const storage = useContext(TabStorageContext);
	if (storage === null)
		throw new Error("useTabStorage needs a TabStorageProvider");
	return storage;
}
