// The Zalo build's stand-in for zmp-sdk's entry (G-107): techniques: equivalence partitions of the runtime (browser,
// Zalo) for the alias; state transitions of an on-demand API (not loaded, loading, loaded, failed and retried);
// boundary of the calls (none, one, many at once); the SDK entry's start-up as a decision table (inside the Zalo app or
// not, a login that refuses or throws); security: the shim exposes no API beyond the ones named, and a Payment method
// it does not name is not reachable.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { onDemand, onDemandMethods } from "../../src/sdk/on-demand";
import { startZaloSdk } from "../../src/sdk/start";
import {
	MOCK_SDK_PATH,
	ZALO_SDK_SHIM_PATH,
	zmpSdkAlias,
} from "../../src/vite/index";

describe("the zmp-sdk alias", () => {
	it("is the mocked SDK in a browser build", () => {
		const alias = zmpSdkAlias("browser");
		expect(alias.replacement).toBe(MOCK_SDK_PATH);
	});

	it("is the shim in a Zalo build, never the SDK's entry", () => {
		const alias = zmpSdkAlias("zalo");
		expect(alias.replacement).toBe(ZALO_SDK_SHIM_PATH);
		expect(alias.replacement.replaceAll("\\", "/")).toMatch(
			/packages\/zalo-mini\/src\/sdk\/zalo-sdk\.ts$/,
		);
	});

	it("matches the bare package only, so the shim's own deep imports reach the SDK", () => {
		const { find } = zmpSdkAlias("zalo");
		expect(find.test("zmp-sdk")).toBe(true);
		expect(find.test("zmp-sdk/apis/apis/login.js")).toBe(false);
		expect(find.test("zmp-sdk-extra")).toBe(false);
		expect(find.test("x/zmp-sdk")).toBe(false);
	});
});

describe("an on-demand SDK API", () => {
	it("fetches nothing until it is first called", () => {
		const load = vi.fn(async () => async () => "answer");
		onDemand(load);
		expect(load).not.toHaveBeenCalled();
	});

	it("calls the API with the same arguments and gives its answer", async () => {
		const api = vi.fn(async (a: { readonly x: number }, b?: string) => ({
			a,
			b,
		}));
		const wrapped = onDemand(async () => api);
		await expect(wrapped({ x: 1 }, "two")).resolves.toEqual({
			a: { x: 1 },
			b: "two",
		});
		expect(api).toHaveBeenCalledWith({ x: 1 }, "two");
	});

	it("fetches the module once for many calls, even at the same time", async () => {
		const load = vi.fn(async () => async (n: number) => n * 2);
		const wrapped = onDemand(load);
		await expect(
			Promise.all([wrapped(1), wrapped(2), wrapped(3)]),
		).resolves.toEqual([2, 4, 6]);
		await wrapped(4);
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("passes the API's refusal on as it is", async () => {
		const refusal = Object.assign(new Error("denied"), { code: -201 });
		const wrapped = onDemand(async () => async () => {
			throw refusal;
		});
		await expect(wrapped()).rejects.toBe(refusal);
	});

	it("refuses the call when the module cannot be fetched, and tries again at the next call", async () => {
		let attempts = 0;
		const wrapped = onDemand(async () => {
			attempts += 1;
			if (attempts === 1) throw new Error("offline");
			return async () => "ok";
		});
		await expect(wrapped()).rejects.toThrow("offline");
		await expect(wrapped()).resolves.toBe("ok");
		expect(attempts).toBe(2);
	});

	it("leaves the success and fail callbacks to the API", async () => {
		const success = vi.fn();
		const wrapped = onDemand(
			async () =>
				async (args: { readonly success: (value: string) => void }) => {
					args.success("scanned");
					return "scanned";
				},
		);
		await wrapped({ success });
		expect(success).toHaveBeenCalledWith("scanned");
	});
});

describe("an on-demand SDK object", () => {
	const loaded = () => {
		const target = {
			factor: 3,
			async createOrder(this: { factor: number }, n: number) {
				return n * this.factor;
			},
			async checkTransaction() {
				return "checked";
			},
			async hidden() {
				return "never";
			},
		};
		return { target, load: vi.fn(async () => target) };
	};

	it("calls each named method on the fetched object, fetched once", async () => {
		const { load } = loaded();
		const object = onDemandMethods(load, ["createOrder", "checkTransaction"]);
		await expect(object.createOrder(2)).resolves.toBe(6);
		await expect(object.checkTransaction()).resolves.toBe("checked");
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("holds only the methods it names, and cannot be changed", () => {
		const { load } = loaded();
		const object = onDemandMethods(load, ["createOrder"]);
		expect(Object.keys(object)).toEqual(["createOrder"]);
		expect("hidden" in object).toBe(false);
		expect(Object.isFrozen(object)).toBe(true);
	});

	it("refuses a named method the SDK no longer has", async () => {
		const object = onDemandMethods(
			async () => ({}) as { gone?: () => Promise<void> },
			["gone"],
		);
		await expect(object.gone?.()).rejects.toThrow("the SDK has no gone");
	});
});

describe("the SDK's start-up", () => {
	const version = () => "2.53.3";

	it("sets the version reader and starts the login outside the Zalo app, and exposes no API", () => {
		const host: { ZaloMiniAppSDK?: unknown } = {};
		const login = vi.fn(async () => undefined);
		startZaloSdk(host, {
			getVersion: version,
			login,
			isMiniApp: () => false,
			apis: { scanQRCode: () => undefined },
		});
		expect(host.ZaloMiniAppSDK).toEqual({ getVersion: version });
		expect(login).toHaveBeenCalledTimes(1);
	});

	it("exposes the named APIs with the version reader inside the Zalo app", () => {
		const host: { ZaloMiniAppSDK?: unknown } = {};
		const scanQRCode = () => undefined;
		startZaloSdk(host, {
			getVersion: version,
			login: async () => undefined,
			isMiniApp: () => true,
			apis: { scanQRCode },
		});
		expect(host.ZaloMiniAppSDK).toEqual({ getVersion: version, scanQRCode });
	});

	it("survives a login that refuses or throws, and an environment check that throws", async () => {
		const host: { ZaloMiniAppSDK?: unknown } = {};
		expect(() =>
			startZaloSdk(host, {
				getVersion: version,
				login: () => Promise.reject(new Error("no session")),
				isMiniApp: () => {
					throw new Error("no bridge");
				},
				apis: {},
			}),
		).not.toThrow();
		expect(() =>
			startZaloSdk(host, {
				getVersion: version,
				login: () => {
					throw new Error("at once");
				},
				isMiniApp: () => false,
				apis: {},
			}),
		).not.toThrow();
		await Promise.resolve();
		expect(host.ZaloMiniAppSDK).toEqual({ getVersion: version });
	});
});

// Regression (2C): an API an app imports from zmp-sdk that the shim does not export fails only the Zalo build (the
// browser build reads the mocked SDK), with MISSING_EXPORT. Every name the apps' sources import is checked here, and
// each on-demand API's module is one the SDK ships.
describe("the shim's exports", () => {
	const workspace = join(import.meta.dirname, "..", "..", "..", "..");
	const shim = readFileSync(
		join(import.meta.dirname, "..", "..", "src", "sdk", "zalo-sdk.ts"),
		"utf8",
	);
	const exported = new Set(
		(shim.match(/export\s*\{([^}]*)\};?\s*$/)?.[1] ?? "")
			.split(",")
			.map((name) => name.trim())
			.filter(Boolean),
	);

	function sources(folder: string): string[] {
		return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
			const path = join(folder, entry.name);
			if (entry.isDirectory())
				return entry.name === "node_modules" ? [] : sources(path);
			return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
				? [path]
				: [];
		});
	}

	it("holds every API the apps import from zmp-sdk", () => {
		const imported = new Map<string, string>();
		for (const app of ["zalo-customer", "zalo-staff"]) {
			for (const file of sources(join(workspace, "apps", app, "src"))) {
				const text = readFileSync(file, "utf8");
				for (const match of text.matchAll(
					/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"zmp-sdk"/g,
				)) {
					if (/import\s*type/.test(match[0])) continue;
					for (const part of (match[1] ?? "").split(",")) {
						const name = part.trim().split(/\s+as\s+/)[0] ?? "";
						if (name !== "" && !name.startsWith("type "))
							imported.set(name, file);
					}
				}
			}
		}
		expect(imported.size).toBeGreaterThan(3);
		expect(imported.has("openShareSheet")).toBe(true);
		const missing = [...imported.keys()].filter((name) => !exported.has(name));
		expect(missing).toEqual([]);
	});

	it("loads each on-demand API from a module the SDK ships", () => {
		// the device APIs come together from device-apis.ts, which the shim fetches on the first call of one
		const device = readFileSync(
			join(import.meta.dirname, "..", "..", "src", "sdk", "device-apis.ts"),
			"utf8",
		);
		expect(shim).toContain('import("./device-apis")');
		const modules = [
			...shim.matchAll(/import\("(zmp-sdk\/apis\/apis\/[\w/]+\.js)"\)/g),
			...device.matchAll(/from "(zmp-sdk\/apis\/apis\/[\w/]+\.js)"/g),
		].map((match) => match[1] ?? "");
		expect(modules).toEqual(
			expect.arrayContaining([
				"zmp-sdk/apis/apis/openShareSheet.js",
				"zmp-sdk/apis/apis/openWebview.js",
				"zmp-sdk/apis/apis/vibrate.js",
			]),
		);
		const sdk = dirname(
			createRequire(import.meta.url).resolve("zmp-sdk/package.json"),
		);
		for (const module of modules)
			expect(
				existsSync(join(sdk, module.slice("zmp-sdk/".length))),
				module,
			).toBe(true);
	});
});
