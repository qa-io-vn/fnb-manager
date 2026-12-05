/// <reference types="vite/client" />

declare module "virtual:order-web-config" {
	const config: import("./brand").OrderWebConfig;
	export default config;
}

declare module "virtual:order-web-theme.css";

interface ImportMetaEnv {
	readonly VITE_SUPABASE_URL?: string;
	readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
	readonly VITE_ORDER_SESSION_URL?: string;
	readonly VITE_BRAND_KEY?: string;
}
