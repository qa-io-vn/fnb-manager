import { events } from "zmp-sdk/apis/apis/events.js";
import { getAccessToken } from "zmp-sdk/apis/apis/getAccessToken.js";
import { getRouteParams } from "zmp-sdk/apis/apis/getRouteParams.js";
import { getSystemInfo } from "zmp-sdk/apis/apis/getSystemInfo.js";
import { getVersion } from "zmp-sdk/apis/apis/getVersion.js";
import { login } from "zmp-sdk/apis/apis/login.js";
import getEnv from "zmp-sdk/apis/appEnv/getEnv.js";
import { Events as EventName } from "zmp-sdk/apis/types/enum.js";
import { nativeStorage } from "./native-storage";
import { onDemand, onDemandMethods } from "./on-demand";
import { startZaloSdk } from "./start";

// A Zalo build aliases zmp-sdk to this module: the SDK's entry holds every API (about 250 kB of script on the first
// screen, G-107). The APIs the first screen needs are loaded with it, each from its own module, and native storage
// without the zod its argument checks import (native-storage.ts); the ones only a later screen calls (the QR scan, the
// OA follow, the phone number, the photo, the payment, and the ordering Platform's webview, share sheet and vibration)
// are fetched on their first call.
const chooseImage = onDemand<typeof import("zmp-sdk").chooseImage>(
	async () => (await import("zmp-sdk/apis/apis/chooseImage.js")).chooseImage,
);
const followOA = onDemand<typeof import("zmp-sdk").followOA>(
	async () => (await import("zmp-sdk/apis/apis/followOA.js")).followOA,
);
const getPhoneNumber = onDemand<typeof import("zmp-sdk").getPhoneNumber>(
	async () =>
		(await import("zmp-sdk/apis/apis/getPhoneNumber.js")).getPhoneNumber,
);
const openShareSheet = onDemand<typeof import("zmp-sdk").openShareSheet>(
	async () =>
		(await import("zmp-sdk/apis/apis/openShareSheet.js")).openShareSheet,
);
const openWebview = onDemand<typeof import("zmp-sdk").openWebview>(
	async () => (await import("zmp-sdk/apis/apis/openWebview.js")).openWebview,
);
const vibrate = onDemand<typeof import("zmp-sdk").vibrate>(
	async () => (await import("zmp-sdk/apis/apis/vibrate.js")).vibrate,
);
const scanQRCode = onDemand<typeof import("zmp-sdk").scanQRCode>(
	async () => (await import("zmp-sdk/apis/apis/scanQRCode.js")).scanQRCode,
);
const payment = async () =>
	(await import("zmp-sdk/apis/apis/payment/index.js")).Payment;
const PAYMENT_METHODS = [
	"purchase",
	"createOrder",
	"checkTransaction",
	"createOrderIAP",
	"selectPaymentMethod",
	"openCheckoutPopup",
] as const;
const Payment = onDemandMethods<typeof import("zmp-sdk").Payment>(
	payment,
	PAYMENT_METHODS,
);
const CheckoutSDK = onDemandMethods<typeof import("zmp-sdk").CheckoutSDK>(
	payment,
	PAYMENT_METHODS,
);

startZaloSdk(window as unknown as { ZaloMiniAppSDK?: unknown }, {
	getVersion,
	login,
	isMiniApp: () => getEnv()?.appEnv?.isMp === true,
	apis: {
		CheckoutSDK,
		chooseImage,
		events,
		followOA,
		getAccessToken,
		getPhoneNumber,
		getRouteParams,
		getSystemInfo,
		login,
		nativeStorage,
		openShareSheet,
		openWebview,
		Payment,
		scanQRCode,
		vibrate,
	},
});

export {
	CheckoutSDK,
	chooseImage,
	EventName,
	events,
	followOA,
	getAccessToken,
	getPhoneNumber,
	getRouteParams,
	getSystemInfo,
	getVersion,
	login,
	nativeStorage,
	openShareSheet,
	openWebview,
	Payment,
	scanQRCode,
	vibrate,
};
