import type { Plugin } from "vite";

/**
 * The content security policy of an ordering site build, written into index.html as a meta element (design proposal
 * 2.3; GitHub Pages sends no header): nothing by default; scripts and styles only from the site itself (no inline
 * script or style, no third-party host); network calls only to the brand's Supabase project (its Data API, its Auth
 * and its web-order-session function) and, where the function is served on an address of its own (a local test
 * stack), that address; images from the site, the project's Storage and data addresses; fonts from the site (a brand
 * kit's); no other base, no form
 * target. A meta CSP cannot carry frame-ancestors, so the page guards against framing itself (src/framing.ts). A dev
 * server is left without it, because Vite's own client injects inline scripts.
 */

export function originOf(url: string | undefined): string | null {
	if (url === undefined || url.trim() === "") return null;
	try {
		const parsed = new URL(url);
		return parsed.protocol === "https:" || parsed.protocol === "http:"
			? parsed.origin
			: null;
	} catch {
		return null;
	}
}

export function orderWebPolicy(origins: {
	/** the Supabase project's origin (Data API, Auth, Storage, functions) */
	readonly project: string | null;
	/** the session function's origin when it is not the project's */
	readonly session: string | null;
}): string {
	const connect = [
		...new Set(
			[origins.project, origins.session].filter(
				(origin): origin is string => origin !== null,
			),
		),
	];
	const images = [
		"'self'",
		...(origins.project === null ? [] : [origins.project]),
		"data:",
	];
	return [
		"default-src 'none'",
		"script-src 'self'",
		`connect-src ${connect.length === 0 ? "'none'" : connect.join(" ")}`,
		`img-src ${images.join(" ")}`,
		"style-src 'self'",
		// the brand kit's own fonts, served with the site (no font host)
		"font-src 'self'",
		"base-uri 'none'",
		"form-action 'none'",
	].join("; ");
}

export function orderWebCsp(): Plugin {
	let policy = "";
	return {
		name: "fnb-order-web-csp",
		apply: "build",
		configResolved(config) {
			const env = config.env;
			policy = orderWebPolicy({
				project: originOf(env.VITE_SUPABASE_URL),
				session: originOf(env.VITE_ORDER_SESSION_URL),
			});
		},
		transformIndexHtml: {
			order: "post",
			handler() {
				return [
					{
						tag: "meta",
						attrs: { "http-equiv": "Content-Security-Policy", content: policy },
						injectTo: "head-prepend",
					},
				];
			},
		},
	};
}
