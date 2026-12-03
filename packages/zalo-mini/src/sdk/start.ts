/** What the SDK's own entry does when it loads, without loading every API it holds (G-107). */
export interface SdkStart {
	readonly getVersion: unknown;
	readonly login: () => unknown;
	readonly isMiniApp: () => boolean;
	readonly apis: Readonly<Record<string, unknown>>;
}

export interface SdkHost {
	ZaloMiniAppSDK?: unknown;
}

/**
 * zmp-sdk's entry first sets the host's ZaloMiniAppSDK to the version reader and starts the login, then, inside the Zalo
 * runtime, replaces it with the APIs it exports. This does the same with the APIs the Mini Apps import.
 */
export function startZaloSdk(host: SdkHost, start: SdkStart): void {
	host.ZaloMiniAppSDK = { getVersion: start.getVersion };
	try {
		Promise.resolve(start.login()).catch(() => undefined);
	} catch {
		// a login that throws at once is retried by the first getAccessToken, as with the entry
	}
	let miniApp = false;
	try {
		miniApp = start.isMiniApp();
	} catch {
		miniApp = false;
	}
	if (miniApp) {
		host.ZaloMiniAppSDK = { getVersion: start.getVersion, ...start.apis };
	}
}
