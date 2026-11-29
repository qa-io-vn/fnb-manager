import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
} from "react";
import type { BrandCopy } from "../app-config/copy";
import {
	type Catalog,
	createTranslator,
	type Language,
	type Translate,
} from "../i18n/translate";

interface I18nValue {
	readonly language: Language;
	readonly t: Translate;
}

const I18nContext = createContext<I18nValue | null>(null);
// the brand's own words (its copy pack, ADR-077), kept apart from the catalogues so that a provider nested for a
// feature's messages (one that travels with a lazy screen) answers in the brand's words as well
const CopyContext = createContext<BrandCopy | null>(null);

function reportMissing(key: string): void {
	console.error(`missing message: ${key}`);
}

export interface I18nProviderProps {
	readonly language: Language;
	readonly catalogs: Readonly<Record<Language, Catalog>>;
	/**
	 * The brand's copy pack: a text it overrides is shown in its words, every other one from the catalogues. Left out,
	 * the pack of the provider above applies (the catalogues alone when there is none); null turns it off from here down.
	 */
	readonly copy?: BrandCopy | null;
	readonly children: ReactNode;
}

export function I18nProvider({
	language,
	catalogs,
	copy,
	children,
}: I18nProviderProps) {
	useEffect(() => {
		document.documentElement.lang = language;
	}, [language]);
	const inherited = useContext(CopyContext);
	const pack = copy === undefined ? inherited : copy;
	const value = useMemo(
		() => ({
			language,
			t: createTranslator(catalogs[language], reportMissing, pack?.[language]),
		}),
		[language, catalogs, pack],
	);
	return (
		<CopyContext.Provider value={pack}>
			<I18nContext.Provider value={value}>{children}</I18nContext.Provider>
		</CopyContext.Provider>
	);
}

export function useI18n(): I18nValue {
	const value = useContext(I18nContext);
	if (!value) throw new Error("useI18n needs an I18nProvider");
	return value;
}
