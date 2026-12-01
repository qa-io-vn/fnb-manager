import {
	createContext,
	useCallback,
	useContext,
	useMemo,
	useState,
} from "react";
import type { Language } from "../i18n/translate";
import {
	type CustomerLanguage,
	DEFAULT_CUSTOMER_LANGUAGE,
	effectiveLanguage,
	isCustomerLanguage,
} from "../ordering/language-contract";
import type { NativeStorage } from "../storage/native-storage";

// The customer's language (ADR-080, screen 28): Tôi → Cài đặt → "Ngôn ngữ" chooses "Theo Zalo" (follow_zalo, the
// default: Zalo's own language as the SDK reports it), "Tiếng Việt" or "English". The choice is kept in Native Storage
// on the phone and lives in the shell, above the catalogues, so the whole app switches at once: the provider's
// language changes, nothing remounts, and the basket and the screen stay as they are. Saving it on the member's
// profile (customer_set_language) is the app's work; this module only keeps it on the phone.

/** Where the phone keeps the choice (Native Storage). */
export const LANGUAGE_STORAGE_KEY = "fnb.language";

/** The choice kept on the phone, or null when the customer never chose here (the app then follows Zalo). */
export function readStoredLanguage(
	storage: NativeStorage,
): CustomerLanguage | null {
	try {
		const value = storage.getItem(LANGUAGE_STORAGE_KEY);
		return isCustomerLanguage(value) ? value : null;
	} catch {
		return null;
	}
}

export function storeLanguage(
	storage: NativeStorage,
	choice: CustomerLanguage,
): void {
	try {
		storage.setItem(LANGUAGE_STORAGE_KEY, choice);
	} catch {
		// a phone that cannot keep it follows the choice for this run only
	}
}

export interface LanguageChoiceValue {
	/** what the customer chose (follow_zalo until they choose) */
	readonly choice: CustomerLanguage;
	/** whether the choice was made on this phone (kept in its storage); false while it only follows Zalo by default */
	readonly chosen: boolean;
	/** Zalo's own language, which follow_zalo shows */
	readonly zaloLanguage: Language;
	/** the language the app shows now */
	readonly language: Language;
	/** keeps a choice on the phone and switches the app at once */
	choose(next: CustomerLanguage): void;
}

const LanguageChoiceContext = createContext<LanguageChoiceValue | null>(null);

export const LanguageChoiceProvider = LanguageChoiceContext.Provider;

/** The customer's language choice, or null in an app whose shell keeps none (the staff app follows Zalo). */
export function useLanguageChoice(): LanguageChoiceValue | null {
	return useContext(LanguageChoiceContext);
}

/**
 * The state of the choice for the shell: read once from the phone's storage, then held in memory and written back on
 * each choice. Without a storage the shell keeps no choice (null) and shows Zalo's language as before.
 */
export function useLanguageChoiceState(
	zaloLanguage: Language,
	storage: NativeStorage | undefined,
): LanguageChoiceValue | null {
	const [stored, setStored] = useState<CustomerLanguage | null>(() =>
		storage === undefined ? null : readStoredLanguage(storage),
	);
	const choose = useCallback(
		(next: CustomerLanguage) => {
			if (!isCustomerLanguage(next)) return;
			if (storage !== undefined) storeLanguage(storage, next);
			setStored(next);
		},
		[storage],
	);
	return useMemo(() => {
		if (storage === undefined) return null;
		const choice = stored ?? DEFAULT_CUSTOMER_LANGUAGE;
		return {
			choice,
			chosen: stored !== null,
			zaloLanguage,
			language: effectiveLanguage(choice, zaloLanguage),
			choose,
		};
	}, [storage, stored, zaloLanguage, choose]);
}
