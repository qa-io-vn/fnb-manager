import { createContext, type ReactNode, useContext } from "react";
import type { Platform } from "./platform";

const PlatformContext = createContext<Platform | null>(null);

/** Gives the ordering code its Platform: the host app wraps its ordering shell in it once, at the root. */
export function PlatformProvider({
	platform,
	children,
}: {
	readonly platform: Platform;
	readonly children: ReactNode;
}) {
	return (
		<PlatformContext.Provider value={platform}>
			{children}
		</PlatformContext.Provider>
	);
}

export function usePlatform(): Platform {
	const platform = useContext(PlatformContext);
	if (platform === null)
		throw new Error("usePlatform needs a PlatformProvider");
	return platform;
}
