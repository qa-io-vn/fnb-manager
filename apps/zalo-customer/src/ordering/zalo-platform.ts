import {
	type CheckoutPort,
	type Platform,
	type ScanResult,
	sdkCheckoutPort,
} from "@fnb/ordering";
import { PAYMENT_METHODS } from "@fnb/zalo-mini/ordering";
import { openShareSheet, openWebview, vibrate } from "zmp-sdk";
import { deviceScan } from "../counter/scan";
import { zaloStorage } from "./zalo-storage";

// The Platform port of @fnb/ordering filled by the Mini App (design proposal "multi-system and web ordering" 2.8):
// Zalo's Native Storage, Zalo's webview for outside addresses, its share sheet and vibration (the mocked SDK records
// them in browser mode), its camera (the stand-in camera in a browser), ZaUI's header drawn by the shell, and every way
// to pay with Zalo's Checkout SDK, which loads only inside the Zalo runtime (the browser's stand-in elsewhere).

/** The real Checkout port: zmp-sdk, loaded only inside the Zalo runtime (a browser build never resolves it). */
export function zaloCheckoutPort(): CheckoutPort {
	return sdkCheckoutPort(async () => {
		if (import.meta.env.VITE_ZALO_RUNTIME !== "zalo")
			throw new Error("the Checkout SDK runs inside Zalo only");
		return (await import("./zalo-checkout")).zaloCheckoutSdk;
	});
}

/** The Mini App's Platform, with the Checkout port of its data (Zalo's SDK, or the stand-in of browser mode). */
export function zaloPlatform(checkout: CheckoutPort): Platform {
	return {
		kind: "zalo",
		storage: zaloStorage,
		async openExternal(url) {
			await openWebview({ url });
		},
		async share({ text }) {
			try {
				await openShareSheet({
					type: "text",
					data: { text, autoParseLink: true },
				});
				return true;
			} catch {
				return false;
			}
		},
		vibrate(milliseconds = 30) {
			vibrate({ type: "oneShot", milliseconds }).catch(() => undefined);
		},
		scanQr: (): Promise<ScanResult> => deviceScan()(),
		navigationChrome: "host",
		payment: { methods: PAYMENT_METHODS, checkout },
	};
}
