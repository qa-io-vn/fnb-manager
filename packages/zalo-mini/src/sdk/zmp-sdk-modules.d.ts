declare module "zmp-sdk/apis/apis/getAccessToken.js" {
	export const getAccessToken: typeof import("zmp-sdk").getAccessToken;
}
declare module "zmp-sdk/apis/apis/getSystemInfo.js" {
	export const getSystemInfo: typeof import("zmp-sdk").getSystemInfo;
}
declare module "zmp-sdk/apis/apis/getPhoneNumber.js" {
	export const getPhoneNumber: typeof import("zmp-sdk").getPhoneNumber;
}
declare module "zmp-sdk/apis/apis/followOA.js" {
	export const followOA: typeof import("zmp-sdk").followOA;
}
declare module "zmp-sdk/apis/apis/scanQRCode.js" {
	export const scanQRCode: typeof import("zmp-sdk").scanQRCode;
}
declare module "zmp-sdk/apis/apis/chooseImage.js" {
	export const chooseImage: typeof import("zmp-sdk").chooseImage;
}
declare module "zmp-sdk/apis/apis/getRouteParams.js" {
	export const getRouteParams: typeof import("zmp-sdk").getRouteParams;
}
declare module "zmp-sdk/apis/apis/events.js" {
	export const events: typeof import("zmp-sdk").events;
}
declare module "zmp-sdk/apis/apis/login.js" {
	export const login: typeof import("zmp-sdk").login;
}
declare module "zmp-sdk/apis/apis/getVersion.js" {
	export const getVersion: typeof import("zmp-sdk").getVersion;
}
declare module "zmp-sdk/apis/apis/native-storage/index.js" {
	export const nativeStorage: typeof import("zmp-sdk").nativeStorage;
}
declare module "zmp-sdk/apis/apis/payment/index.js" {
	export const CheckoutSDK: typeof import("zmp-sdk").CheckoutSDK;
	export const Payment: typeof import("zmp-sdk").Payment;
}
declare module "zmp-sdk/apis/types/enum.js" {
	export const Events: typeof import("zmp-sdk").EventName;
}
declare module "zmp-sdk/apis/appEnv/getEnv.js" {
	export default function getEnv():
		| { readonly appEnv?: { readonly isMp?: boolean } }
		| undefined;
}
declare module "zmp-sdk/apis/appEnv/index.js" {
	const appEnv: { readonly isMp?: boolean; readonly isMpWeb?: boolean };
	export default appEnv;
}
declare module "zmp-sdk/apis/common/apis/general/storage/index.js" {
	const storage: {
		getItem(key: string): string;
		setItem(key: string, value: string): void;
		removeItem(key: string): void;
		clearStorageSync(): void;
		getStorageInfoSync(): ReturnType<
			typeof import("zmp-sdk").nativeStorage.getStorageInfo
		>;
	};
	export default storage;
}
declare module "zmp-sdk/apis/common/notFound.js" {
	export default function notFound(name: string, detail: object): Error;
}
declare module "zmp-sdk/apis/common/utils.js" {
	export function isAPISupport(android: number, ios: number): boolean;
}
declare module "zmp-sdk/apis/utils/decorator.js" {
	export function functionHandler<T>(
		name: string,
		checks: readonly {
			safeParse(value: unknown): {
				readonly success: boolean;
				readonly data?: unknown;
			};
		}[],
		args: unknown[],
		// biome-ignore lint/suspicious/noExplicitAny: the API is called with its arguments as given, then the checked ones
		api: (...args: any[]) => T,
	): T;
}
declare module "zmp-sdk/apis/utils/response.js" {
	export const apiResponse: {
		readonly error: { clientNotSupport(): Error };
	};
}
declare module "zmp-sdk/apis/apis/openShareSheet.js" {
	export const openShareSheet: typeof import("zmp-sdk").openShareSheet;
}
declare module "zmp-sdk/apis/apis/openWebview.js" {
	export const openWebview: typeof import("zmp-sdk").openWebview;
}
declare module "zmp-sdk/apis/apis/vibrate.js" {
	export const vibrate: typeof import("zmp-sdk").vibrate;
}
