import sharedEn from "../i18n/messages/en.json";
import sharedVi from "../i18n/messages/vi.json";
import type { Catalog, Language } from "../i18n/translate";
import { mergeCatalogs } from "../i18n/translate";

export {
	type BootOptions,
	bootMiniApp,
	MINI_APP_ROOT_ID,
	type MiniAppEnvironment,
	miniAppEnvironment,
	refreshEndpointFor,
	zaloLanguageOf,
} from "./boot";
export {
	BAR_SELECTOR,
	BottomBarsContext,
	clearHeightOf,
	FloatingBar,
	type FloatingBarProps,
	focusScrollDelta,
	MAX_BOTTOM_BARS,
	scrollContainerOf,
	useBarRegistry,
	useBottomBar,
} from "./bottom-bars";
export {
	applyBrandTheme,
	BRAND_THEME_STYLE_ID,
	BrandBanner,
	BrandHero,
	BrandWordmark,
	currentBrandTheme,
} from "./brand-theme";
export { type ColorScheme, useColorScheme } from "./color-scheme";
export {
	bootCustomerMiniApp,
	type CustomerBootOptions,
	type CustomerEnvironment,
	type CustomerStandIn,
	customerMiniAppEnvironment,
} from "./customer-boot";
export {
	CustomerSessionProvider,
	type CustomerSessionProviderProps,
	type CustomerSessionValue,
	settledCustomerSession,
	useCustomerSession,
} from "./customer-session";
export {
	DataEndpointProvider,
	type DataEndpointProviderProps,
	useDataEndpoint,
} from "./data-endpoint";
export {
	CrashScreen,
	type CrashScreenProps,
	crashCodeOf,
	ErrorBoundary,
	type ErrorBoundaryProps,
} from "./error-boundary";
export { I18nProvider, type I18nProviderProps, useI18n } from "./i18n";
export {
	LANGUAGE_STORAGE_KEY,
	LanguageChoiceProvider,
	type LanguageChoiceValue,
	readStoredLanguage,
	storeLanguage,
	useLanguageChoice,
	useLanguageChoiceState,
} from "./language-choice";
export {
	MAX_BADGE,
	MAX_TABS,
	MiniApp,
	type MiniAppGate,
	type MiniAppProps,
	type MiniAppRoute,
	type MiniAppTab,
	PlainState,
	ROUTE_CHROMES,
	type RouteChrome,
	routeAt,
	shellProblems,
} from "./mini-app-shell";
export {
	Popup,
	type PopupProps,
	RESULT_MODAL_MS,
	ResultModal,
	type ResultModalProps,
} from "./popup";
export {
	SessionProvider,
	type SessionProviderProps,
	settledSession,
	useSession,
} from "./session";
export {
	FailureDetail,
	SessionScreen,
	sessionFailureKeys,
} from "./session-screen";

export const sharedCatalogs: Readonly<Record<Language, Catalog>> = {
	vi: sharedVi,
	en: sharedEn,
};

export function withSharedMessages(
	catalogs: Readonly<Record<Language, Catalog>>,
): Readonly<Record<Language, Catalog>> {
	return {
		vi: mergeCatalogs(sharedCatalogs.vi, catalogs.vi),
		en: mergeCatalogs(sharedCatalogs.en, catalogs.en),
	};
}
export {
	type LazyViews,
	lazyCard,
	lazyScreen,
	PRELOAD_DELAY_MS,
	preloadLazyScreens,
} from "./lazy";
export {
	type AnswerGround,
	AnswerTile,
	type AnswerTileProps,
	answerGround,
	type Chip,
	ChipGroup,
	type ChipGroupProps,
	type ChipTone,
	type DrawnText,
	type KitButtonVariant,
	kitButton,
	LARGE_BOLD_PX,
	NameTag,
	type NameTagProps,
	type OptionPill,
	OptionPills,
	type OptionPillsProps,
	PIN_TEXT_MAX,
	PinBadge,
	type PinBadgeProps,
	type PinBadgeTone,
	POINT_CORNERS,
	type PointCorner,
	PriceText,
	type PriceTextProps,
	type PriceTextSize,
	type PriceTextTone,
	StatusPill,
	type StatusPillProps,
	type StatusPillTone,
	Stepper,
	type StepperProps,
	StickyActionBar,
	type StickyActionBarProps,
	TOAST_MS,
	Toast,
	type ToastProps,
	Toggle,
	type ToggleProps,
} from "./ui-kit/index";
