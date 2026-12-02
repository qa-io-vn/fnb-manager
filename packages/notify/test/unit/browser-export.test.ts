import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import packageJson from "../../package.json" with { type: "json" };

const SOURCE = resolve(import.meta.dirname, "..", "..", "src");
const BROWSER_ENTRY = join(SOURCE, "browser.ts");
const ALLOWED_PACKAGES = new Set(["@fnb/core", "@fnb/reports", "zod"]);
const SPECIFIER =
	/(?:import|export)\s(?!type\s)[^;]*?from\s+"([^"]+)"|import\s*\(\s*"([^"]+)"\s*\)/gs;

function specifiersOf(file: string): string[] {
	const text = readFileSync(file, "utf8");
	return [...text.matchAll(SPECIFIER)]
		.map((match) => match[1] ?? match[2] ?? "")
		.filter((value) => value !== "");
}

function moduleGraph(entry: string): { files: string[]; packages: string[] } {
	const files = new Set<string>();
	const packages = new Set<string>();
	const queue = [entry];
	while (queue.length > 0) {
		const file = queue.pop() as string;
		if (files.has(file)) continue;
		files.add(file);
		for (const specifier of specifiersOf(file)) {
			if (specifier.startsWith(".")) {
				queue.push(resolve(dirname(file), specifier.replace(/\.js$/, ".ts")));
			} else {
				packages.add(specifier);
			}
		}
	}
	return { files: [...files], packages: [...packages].sort() };
}

describe("@fnb/notify/browser", () => {
	it("is a package export that points at src/browser.ts", () => {
		expect(packageJson.exports["./browser"]).toEqual({
			types: "./src/browser.ts",
			import: "./src/browser.ts",
		});
	});

	it("pulls no Node built-in, no database driver and no runner into the browser", () => {
		const graph = moduleGraph(BROWSER_ENTRY);
		const refused = graph.packages.filter(
			(name) => !ALLOWED_PACKAGES.has(name),
		);
		expect(refused).toEqual([]);
		expect(
			graph.files.some(
				(file) =>
					file.includes(`${join("src", "postgres")}`) ||
					file.includes(`${join("src", "channels")}`) ||
					file.includes(`${join("src", "dispatch")}`) ||
					file.includes(`${join("src", "testing")}`),
			),
		).toBe(false);
		for (const file of graph.files) {
			expect(readFileSync(file, "utf8")).not.toMatch(/\bprocess\.env\b/);
		}
	});

	it("renders the same notice as @fnb/notify/render, which the CLI prints", async () => {
		const browser = await import("../../src/browser.js");
		const root = await import("../../src/render/index.js");
		for (const [channelKind, provider] of [
			["zalo_bot", "zalo_bot"],
			["telegram", "telegram"],
			["email", "brevo"],
			["email", "resend"],
		] as const) {
			const facts = { tenantName: "Cửa hàng mẫu", channelKind, provider };
			expect(browser.renderNotice(facts)).toBe(root.renderNotice(facts));
			expect(browser.renderNotice(facts)).toContain("Cửa hàng mẫu");
		}
	});

	it("leaves the tenant name as text: markup in it is not interpreted and no placeholder is left", async () => {
		const { renderNotice } = await import("../../src/browser.js");
		const notice = renderNotice({
			tenantName: "<img src=x onerror=alert(1)> {kênh}",
			channelKind: "zalo_bot",
			provider: "zalo_bot",
		});
		expect(
			notice.startsWith("Khi liên kết, <img src=x onerror=alert(1)> {kênh}"),
		).toBe(true);
		expect(notice).toContain("Zalo Bot");
	});
});
