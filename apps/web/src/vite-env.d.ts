declare const __BUILD_ID__: string;

interface ImportMetaEnv {
	readonly VITE_SUPABASE_URL?: string;
	readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
	/** the systems list (JSON), validated at build: lib/systems-schema.ts */
	readonly VITE_SYSTEMS?: string;
}

interface ImportMeta {
	readonly env: ImportMetaEnv;
}
