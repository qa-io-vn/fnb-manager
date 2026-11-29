import config from "virtual:counter-config";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { useQuery } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext } from "react";
import { counterBrandName } from "./counter-brand";
import { useSession } from "./session";
import { useStore } from "./store";

/**
 * The brand's name on the counter's screens (the top bar, the customer preview, the printed ticket).
 *
 * A build with a brand file (COUNTER_APP_CONFIG) or the synthetic configuration has the title built in, and that title
 * is used as it was: no call is made. The neutral build (COUNTER_NEUTRAL_BRAND=1, the public deploy) has no title, so
 * after the sign-in the name is read from the database: counter_brand answers the display name of the brand of the
 * current store to every role of the counter (the owner edits it in the web app's settings; the table `brands` itself is
 * readable by managers only). While it loads, when the call fails and for a store of no brand, the name is the empty
 * string and each screen draws nothing in its place: no spinner, no error. A failed first answer is asked again every
 * minute, so a counter that started offline names the brand once it is back.
 *
 * BrandNameProvider sits inside the store provider and asks; the screens only read (useBrandName), so a screen shown
 * outside the provider (a test, a preview) has the build's own title and nothing else.
 */

/** A name that could not be read yet is asked again this often; one that was read stays fresh for the time below. */
const ASK_AGAIN_MS = 60_000;
const STALE_MS = 5 * 60_000;

/** The title the build carries for the language; empty in a neutral build. */
export function builtInTitle(language: string): string {
	return (language === "en" ? config.title.en : config.title.vi).trim();
}

const BrandNameContext = createContext<string | null>(null);

/** Asks the database for the brand's name of the current store, in a neutral build only, and gives it to the screens. */
export function BrandNameProvider({
	children,
}: {
	readonly children: ReactNode;
}) {
	const { language } = useI18n();
	const { client } = useSession();
	const { store } = useStore();
	const asked = useQuery({
		queryKey: ["counter-brand", store.id],
		queryFn: () => counterBrandName(client, store.id),
		enabled: builtInTitle(language) === "",
		staleTime: STALE_MS,
		refetchInterval: (query) =>
			query.state.data === undefined ? ASK_AGAIN_MS : false,
	});
	return (
		<BrandNameContext.Provider value={asked.data ?? ""}>
			{children}
		</BrandNameContext.Provider>
	);
}

/** The brand's name: the build's own title when it has one, else the database's once known, else "" (draw nothing). */
export function useBrandName(): string {
	const { language } = useI18n();
	const own = builtInTitle(language);
	const asked = useContext(BrandNameContext);
	return own !== "" ? own : (asked ?? "");
}
