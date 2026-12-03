import { type Catalog, LANGUAGES, type Language } from "./translate";

/**
 * One language's catalogue for an app that boots in one language and never switches (the staff app follows Zalo's
 * language, read once at boot): the catalogue itself, or a loader that fetches it on demand, so a language few people
 * use stays out of the first-load script (G-107).
 */
export type CatalogEntry = Catalog | (() => Promise<Catalog>);

export type CatalogSource = Readonly<Record<Language, CatalogEntry>>;

export interface ShownCatalogs {
	/** the language the app shows: the one asked for, or the fallback when its catalogue could not be fetched */
	readonly language: Language;
	readonly catalogs: Readonly<Record<Language, Catalog>>;
}

function isLoader(entry: CatalogEntry): entry is () => Promise<Catalog> {
	return typeof entry === "function";
}

/** The first language whose catalogue is held at once (Vietnamese first), which is shown when a loader fails. */
export function fallbackLanguage(source: CatalogSource): Language | null {
	return LANGUAGES.find((language) => !isLoader(source[language])) ?? null;
}

function shown(
	source: CatalogSource,
	language: Language,
	catalog: Catalog,
): ShownCatalogs {
	const catalogs = Object.fromEntries(
		LANGUAGES.map((each) => {
			const entry = source[each];
			// a language left on demand is never shown by a shell that does not switch: it answers as the shown one
			return [each, isLoader(entry) ? catalog : entry];
		}),
	) as Record<Language, Catalog>;
	return { language, catalogs };
}

/**
 * The catalogues to boot with in `language`: at once when its catalogue is held, otherwise after its loader answers.
 * A loader that fails (a dropped connection) leaves the app in the fallback language rather than a blank screen; with
 * no held catalogue to fall back on, the failure is the caller's.
 */
export function catalogsToShow(
	source: CatalogSource,
	language: Language,
): ShownCatalogs | Promise<ShownCatalogs> {
	const entry = source[language];
	if (!isLoader(entry)) return shown(source, language, entry);
	return entry().then(
		(catalog) => shown(source, language, catalog),
		(error: unknown) => {
			const fallback = fallbackLanguage(source);
			if (fallback === null) throw error;
			const held = source[fallback];
			if (isLoader(held)) throw error;
			return shown(source, fallback, held);
		},
	);
}
