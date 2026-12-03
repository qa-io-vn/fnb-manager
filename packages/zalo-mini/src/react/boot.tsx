import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { getAccessToken, getSystemInfo, nativeStorage } from "zmp-sdk";
import type { MiniAppBuildConfig } from "../app-config/index";
import { type DataEndpoint, dataEndpointFrom } from "../data/endpoint";
import {
	type CatalogSource,
	catalogsToShow,
	type ShownCatalogs,
} from "../i18n/catalog-source";
import { type Language, languageFrom } from "../i18n/translate";
import { ZALO_SESSION_PATH } from "../session/endpoint";
import { refreshEndpointOf } from "../session/refresh";
import {
	createStandInSessionClient,
	standInSettingsFrom,
} from "../session/stand-in";
import type { MemberProfile, SessionClient } from "../session/types";
import { createZaloSessionClient } from "../session/zalo-session-client";
import { fromZmpNativeStorage } from "../storage/native-storage";
import { applyBrandTheme } from "./brand-theme";
import {
	MiniApp,
	type MiniAppGate,
	type MiniAppRoute,
	type MiniAppTab,
} from "./mini-app-shell";

export const MINI_APP_ROOT_ID = "app";

export interface MiniAppEnvironment {
	readonly runtime: "browser" | "zalo";
	readonly language: Language;
	readonly sessionClient: SessionClient;
	readonly dataEndpoint: DataEndpoint;
}

/**
 * Zalo's language, or Vietnamese when the SDK cannot say: getSystemInfo throws on an old client or without the bridge,
 * and a throw at boot would leave a blank screen (deep dive B15).
 */
export function zaloLanguageOf(
	readSystemInfo: () => { readonly zaloLanguage?: string | null },
): Language {
	try {
		return languageFrom(readSystemInfo().zaloLanguage);
	} catch {
		return "vi";
	}
}

/** Auth's refresh endpoint for a session client that talks to Supabase (B16), or none for the stand-in. */
export function refreshEndpointFor(dataEndpoint: DataEndpoint): {
	readonly refreshEndpoint?: string;
} {
	return dataEndpoint.kind === "supabase" && dataEndpoint.url !== ""
		? { refreshEndpoint: refreshEndpointOf(dataEndpoint.url) }
		: {};
}

export function miniAppEnvironment(
	config: MiniAppBuildConfig,
	standInMember: MemberProfile,
	onboarding = false,
): MiniAppEnvironment {
	const storage = fromZmpNativeStorage(nativeStorage);
	const language = zaloLanguageOf(getSystemInfo);
	const publishableKey = String(
		import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "",
	);
	const dataEndpoint = dataEndpointFrom({
		runtime: String(import.meta.env.VITE_ZALO_RUNTIME ?? ""),
		session: String(import.meta.env.VITE_ZALO_SESSION ?? ""),
		supabaseUrl: String(import.meta.env.VITE_SUPABASE_URL ?? ""),
		publishableKey,
	});
	if (import.meta.env.VITE_ZALO_RUNTIME === "zalo") {
		const supabaseUrl = String(import.meta.env.VITE_SUPABASE_URL ?? "");
		return {
			runtime: "zalo",
			language,
			dataEndpoint,
			sessionClient: createZaloSessionClient({
				endpoint: `${supabaseUrl.replace(/\/$/, "")}${ZALO_SESSION_PATH}`,
				...refreshEndpointFor(dataEndpoint),
				brandKey: config.brand,
				publishableKey,
				storage,
				getAccessToken: () => getAccessToken(),
				onboarding,
			}),
		};
	}
	if (import.meta.env.VITE_ZALO_SESSION === "local") {
		return {
			runtime: "browser",
			language,
			dataEndpoint,
			sessionClient: createZaloSessionClient({
				endpoint: ZALO_SESSION_PATH,
				...refreshEndpointFor(dataEndpoint),
				brandKey: config.brand,
				publishableKey,
				storage,
				getAccessToken: () => getAccessToken(),
				onboarding,
			}),
		};
	}
	return {
		runtime: "browser",
		language,
		dataEndpoint,
		sessionClient: createStandInSessionClient({
			settings: standInSettingsFrom(window.location.search),
			member: standInMember,
			storage,
			getAccessToken: () => getAccessToken(),
			onboarding,
		}),
	};
}

export interface BootOptions {
	readonly config: MiniAppBuildConfig;
	/**
	 * Every language's catalogue, or a loader for one that is fetched only when Zalo's language is that one: the shell
	 * keeps no language choice, so the language read at boot is the one shown until the app is closed (G-107).
	 */
	readonly catalogs: CatalogSource;
	readonly routes: readonly MiniAppRoute[];
	readonly tabs: readonly MiniAppTab[];
	readonly standInMember: MemberProfile;
	readonly onboarding?: boolean;
	readonly gate?: MiniAppGate;
	/** A strip above the tab bar on tab routes (see MiniApp). */
	readonly aboveTabs?: ReactNode;
}

export function bootMiniApp(options: BootOptions): void {
	const container = document.getElementById(MINI_APP_ROOT_ID);
	if (!container)
		throw new Error(`the page needs <div id="${MINI_APP_ROOT_ID}">`);
	const environment = miniAppEnvironment(
		options.config,
		options.standInMember,
		options.onboarding === true,
	);
	document.title = options.config.app.title;
	applyBrandTheme(options.config.theme);
	const root = createRoot(container);
	const render = ({ language, catalogs }: ShownCatalogs) => {
		root.render(
			<StrictMode>
				<MiniApp
					language={language}
					catalogs={catalogs}
					copy={options.config.copy ?? null}
					sessionClient={environment.sessionClient}
					routes={options.routes}
					tabs={options.tabs}
					standInHeader={
						environment.runtime === "browser" ? options.config.app : null
					}
					dataEndpoint={environment.dataEndpoint}
					{...(options.gate === undefined ? {} : { gate: options.gate })}
					{...(options.aboveTabs === undefined
						? {}
						: { aboveTabs: options.aboveTabs })}
				/>
			</StrictMode>,
		);
	};
	// a catalogue held at once renders now, as before; one fetched on demand renders when it arrives
	const shown = catalogsToShow(options.catalogs, environment.language);
	if (shown instanceof Promise) void shown.then(render);
	else render(shown);
}
