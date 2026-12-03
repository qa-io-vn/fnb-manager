import { createHash } from "node:crypto";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type Rolldown } from "vite";
import { contentSecurityPolicy } from "./src/lib/content-security-policy.ts";
import { validateSystemsForBuild } from "./src/lib/systems-schema.ts";

const basePath = process.env.VITE_BASE_PATH || "/";
const buildId = `${new Date().toISOString()}-${Math.random().toString(36).slice(2, 8)}`;

function versionFile(id: string): Plugin {
	const body = JSON.stringify({ buildId: id });
	return {
		name: "fnb-version-file",
		configureServer(server) {
			server.middlewares.use((request, response, next) => {
				if (request.url?.split("?")[0]?.endsWith("/version.json")) {
					response.setHeader("content-type", "application/json");
					response.setHeader("cache-control", "no-store");
					response.end(body);
					return;
				}
				next();
			});
		},
		generateBundle() {
			this.emitFile({ type: "asset", fileName: "version.json", source: body });
		},
	};
}

const demoRowSourceModule = /\/src\/demo\/demo-row-source\.ts$/;

function isDemoBuild(env: Record<string, string | undefined>): boolean {
	if (env.VITE_SYSTEMS?.trim()) return false;
	return (
		!env.VITE_SUPABASE_URL?.trim() || !env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
	);
}

/**
 * The origins of the listed systems for the policy, after the zod check of VITE_SYSTEMS (design 1.3): a bad entry, a
 * duplicate, a non-https URL off loopback, credentials, or a secret or service_role key fails the build (and the dev
 * server) with the entry and field named, never the value.
 */
function systemOrigins(
	env: Record<string, string | undefined>,
): string[] | undefined {
	const raw = env.VITE_SYSTEMS?.trim() ?? "";
	return raw === "" ? undefined : validateSystemsForBuild(raw);
}

function staticChunkClosure(
	bundle: Rolldown.OutputBundle,
	start: Rolldown.OutputChunk,
): string[] {
	const seen = new Set<string>();
	const pending = [start.fileName];
	while (pending.length > 0) {
		const fileName = pending.pop() as string;
		if (seen.has(fileName)) continue;
		seen.add(fileName);
		const output = bundle[fileName];
		if (output?.type === "chunk") pending.push(...output.imports);
	}
	return [...seen];
}

function demoRowSourcePreload(): Plugin {
	let enabled = false;
	let base = "/";
	return {
		name: "fnb-demo-row-source-preload",
		apply: "build",
		configResolved(config) {
			enabled = isDemoBuild(config.env);
			base = config.base;
		},
		transformIndexHtml: {
			order: "post",
			handler(html, context) {
				if (!enabled || !context.bundle) return;
				const demoChunk = Object.values(context.bundle).find(
					(output) =>
						output.type === "chunk" &&
						demoRowSourceModule.test(output.facadeModuleId ?? ""),
				);
				if (demoChunk?.type !== "chunk") return;
				const files = staticChunkClosure(context.bundle, demoChunk).filter(
					(file) => !html.includes(`${base}${file}`),
				);
				return files.map((file) => ({
					tag: "link",
					attrs: {
						rel: "modulepreload",
						crossorigin: true,
						href: `${base}${file}`,
					},
					injectTo: "head" as const,
				}));
			},
		},
	};
}

const inlineScript = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;

function contentSecurityPolicyMeta(): Plugin {
	let supabaseUrl: string | undefined;
	let origins: string[] | undefined;
	let demo = true;
	let serving = false;
	return {
		name: "fnb-content-security-policy",
		configResolved(config) {
			demo = isDemoBuild(config.env);
			origins = systemOrigins(config.env);
			supabaseUrl = demo ? undefined : config.env.VITE_SUPABASE_URL;
			serving = config.command === "serve";
		},
		transformIndexHtml: {
			order: "post",
			handler(html) {
				const hashes = serving
					? [...html.matchAll(inlineScript)].map((match) =>
							createHash("sha256")
								.update(match[1] ?? "")
								.digest("base64"),
						)
					: [];
				const policy = contentSecurityPolicy({
					supabaseUrl,
					systemOrigins: origins,
					...(serving ? { dev: { inlineScriptHashes: hashes } } : {}),
				});
				return [
					{
						tag: "meta",
						attrs: { "http-equiv": "Content-Security-Policy", content: policy },
						injectTo: "head-prepend" as const,
					},
				];
			},
		},
	};
}

export default defineConfig({
	base: basePath,
	define: {
		__BUILD_ID__: JSON.stringify(buildId),
	},
	plugins: [
		react(),
		tailwindcss(),
		versionFile(buildId),
		demoRowSourcePreload(),
		contentSecurityPolicyMeta(),
	],
	build: {
		target: "es2022",
		sourcemap: false,
		manifest: true,
		chunkSizeWarningLimit: 800,
	},
	server: {
		port: 5173,
	},
	preview: {
		port: 4173,
	},
});
