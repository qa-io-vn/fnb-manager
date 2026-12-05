import type { PaymentMethod } from "@fnb/zalo-mini/ordering";
import type { CheckoutPort } from "../payment-port";

// The Platform port (design proposal "multi-system and web ordering" 2.8): everything the ordering code needs from the
// app it runs in. The customer Zalo Mini App fills it with Zalo's SDK (Native Storage, Zalo's camera, ZaUI's header, the
// Checkout SDK); the web ordering app (phase 2D) with the browser (its storage, no camera, a plain header, the counter
// only). Nothing in this package imports Zalo's SDK or ZaUI, and nothing here writes to the device except through
// `storage` (a test checks both).

/** The device's key-value storage: Zalo's Native Storage in the Mini App, the browser's storage on the web. */
export interface PlatformStorage {
	/** the value kept under the key; null (or an empty text) when none */
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

/** What a QR reader answers: the text it read, the camera refused, or nothing read. */
export type ScanResult =
	| { readonly kind: "content"; readonly content: string }
	| { readonly kind: "refused" }
	| { readonly kind: "cancelled" };

export interface ShareInput {
	/** the text shared; a link in it is kept as a link */
	readonly text: string;
}

/**
 * Who draws the header of a screen: the host app (ZaUI's header with its back button inside Zalo), or the screen itself
 * as a plain header (a browser, which has only its own back button).
 */
export type NavigationChrome = "host" | "plain";

/** The ways to pay the platform can take, and the wallet and QR popups behind them. */
export interface PaymentPort {
	/** the methods this platform can take at all: the Mini App every one, the web only `counter` */
	readonly methods: readonly PaymentMethod[];
	/** Zalo's Checkout SDK, a browser's stand-in, or `noCheckoutPort()` where only the counter is taken */
	readonly checkout: CheckoutPort;
}

export interface Platform {
	readonly kind: "zalo" | "web";
	readonly storage: PlatformStorage;
	/** opens an address outside the app (a map, the shop's page) */
	openExternal(url: string): Promise<void>;
	/** shares a text; answers whether a share sheet was opened */
	share(input: ShareInput): Promise<boolean>;
	/** a short vibration where the device has one; nothing elsewhere */
	vibrate(milliseconds?: number): void;
	/** the camera's QR reader; null where the platform has none (on the web the phone's camera app opened the page) */
	readonly scanQr: (() => Promise<ScanResult>) | null;
	readonly navigationChrome: NavigationChrome;
	readonly payment: PaymentPort;
}

/**
 * The methods a customer may choose: those the store offers (its ordering state's payment_methods) that the platform
 * can take, in the store's order. The counter needs no platform support beyond being listed.
 */
export function platformMethods(
	offered: readonly PaymentMethod[],
	platform: Pick<PaymentPort, "methods">,
): readonly PaymentMethod[] {
	return offered.filter((method) => platform.methods.includes(method));
}
