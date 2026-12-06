/// <reference types="vite/client" />

declare module "virtual:order-web-config" {
	const config: import("./brand").OrderWebConfig;
	export default config;
}

declare module "virtual:order-web-theme.css";

/** the build's modes (vite/order-web-config.ts): a mode the brand does not take is left out of the bundle */
declare const __ORDER_WEB_DELIVERY__: boolean;
declare const __ORDER_WEB_TABLE__: boolean;

interface ImportMetaEnv {
	readonly VITE_SUPABASE_URL?: string;
	readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
	readonly VITE_ORDER_SESSION_URL?: string;
	readonly VITE_BRAND_KEY?: string;
}
