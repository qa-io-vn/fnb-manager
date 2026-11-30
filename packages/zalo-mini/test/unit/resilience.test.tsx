import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../src/react/i18n";
import {
	CustomerSessionProvider,
	crashCodeOf,
	MiniApp,
	SessionProvider,
	SessionScreen,
	sessionFailureKeys,
	sharedCatalogs,
	useCustomerSession,
	useSession,
	zaloLanguageOf,
} from "../../src/react/index";
import type { CustomerSessionClient } from "../../src/session/customer-session-client";
import type {
	SessionClient,
	SessionState,
	StaffSessionFailure,
} from "../../src/session/types";
import { createZaloSessionClient } from "../../src/session/zalo-session-client";
import {
	fromZmpNativeStorage,
	type ZmpNativeStorage,
} from "../../src/storage/native-storage";

// Test design (ISTQB) for what keeps a Mini App off a blank screen (deep dive B15) and for the staff failed screen (S2):
// - error guessing at the SDK: Native Storage that throws on read, on write or is missing, getSystemInfo that throws,
//   a session client that rejects or throws, a screen that throws while it draws;
// - state transitions of the error screen (drawn, Thử lại, drawn again once the screen recovers);
// - a decision table of the failure reason against the words shown, and of the build stage against the detail line.

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

function throwingStorage(
	failOn: "get" | "set" | "all",
): ZmpNativeStorage & { readonly calls: string[] } {
	const calls: string[] = [];
	const values = new Map<string, string>();
	return {
		calls,
		getItem(key) {
			calls.push(`get ${key}`);
			if (failOn !== "set") throw new Error("storage refused");
			return values.get(key) ?? "";
		},
		setItem(key, value) {
			calls.push(`set ${key}`);
			if (failOn !== "get") throw new Error("storage refused");
			values.set(key, value);
		},
		removeItem(key) {
			calls.push(`remove ${key}`);
			if (failOn === "all") throw new Error("storage refused");
			values.delete(key);
		},
	};
}

describe("Native Storage that throws (B15)", () => {
	it("moves to memory at the first throw and keeps what is written for the rest of the run", () => {
		for (const failOn of ["get", "set", "all"] as const) {
			const zmp = throwingStorage(failOn);
			const storage = fromZmpNativeStorage(zmp);
			if (failOn === "set") {
				expect(storage.getItem("fnb.session")).toBeNull();
				storage.setItem("fnb.session", "{}");
			} else {
				expect(storage.getItem("fnb.session")).toBeNull();
				storage.setItem("fnb.session", "{}");
			}
			expect(storage.getItem("fnb.session")).toBe("{}");
			const before = zmp.calls.length;
			storage.removeItem("fnb.session");
			expect(storage.getItem("fnb.session")).toBeNull();
			// once in memory, the SDK is not asked again
			expect(zmp.calls.length).toBe(before);
		}
	});

	it("works without the SDK's storage at all", () => {
		const storage = fromZmpNativeStorage(undefined);
		storage.setItem("key", "value");
		expect(storage.getItem("key")).toBe("value");
	});

	it("still reaches sign-in when every storage call throws", async () => {
		const client = createZaloSessionClient({
			endpoint: "https://project.example.com/functions/v1/zalo-session",
			brandKey: "brand-1",
			publishableKey: "publishable-test",
			storage: fromZmpNativeStorage(throwingStorage("all")),
			getAccessToken: async () => "zalo-token",
			fetch: async () =>
				new Response(
					JSON.stringify({
						status: "bound",
						access_token: "a",
						refresh_token: "r",
						expires_at: Date.now() / 1000 + 3600,
						member: { display_name: "Thử", role: "staff", stores: [] },
					}),
				),
		});
		expect((await client.connect()).status).toBe("signed-in");
		// and the session is kept in memory for the rest of the run
		expect((await client.connect()).status).toBe("signed-in");
	});
});

describe("Zalo's language (B15)", () => {
	it("is Vietnamese when getSystemInfo throws or says nothing, and English when Zalo is in English", () => {
		expect(
			zaloLanguageOf(() => {
				throw new Error("no bridge");
			}),
		).toBe("vi");
		expect(zaloLanguageOf(() => ({}))).toBe("vi");
		expect(zaloLanguageOf(() => ({ zaloLanguage: "en" }))).toBe("en");
		expect(zaloLanguageOf(() => ({ zaloLanguage: "vi" }))).toBe("vi");
	});
});

function StateProbe() {
	const { state } = useSession();
	return (
		<p data-testid="probe">
			{state.status === "failed"
				? `${state.status} ${state.reason} ${state.detail ?? ""}`
				: state.status}
		</p>
	);
}

function CustomerProbe() {
	const { state } = useCustomerSession();
	return <p data-testid="probe">{state.status}</p>;
}

describe("a session client that rejects or throws (B15)", () => {
	const base: SessionClient = {
		connect: () => Promise.reject(new Error("bridge gone")),
		start: () => Promise.reject(new Error("bridge gone")),
		bind: () => Promise.reject(new Error("bridge gone")),
		pair: () => Promise.reject(new Error("bridge gone")),
		acceptNotice: () => Promise.reject(new Error("bridge gone")),
		texts: async () => null,
		forget: () => undefined,
	};

	it("ends in a failed state the app can show and retry, for a rejection and for a synchronous throw", async () => {
		for (const client of [
			base,
			{
				...base,
				connect: () => {
					throw new Error("sync");
				},
			},
		]) {
			const view = render(
				<SessionProvider client={client}>
					<StateProbe />
				</SessionProvider>,
			);
			expect((await screen.findByText(/^failed/)).textContent).toBe(
				"failed network session threw",
			);
			view.unmount();
		}
	});

	it("ends a customer session in a failed state too", async () => {
		const client: CustomerSessionClient = {
			connect: () => Promise.reject(new Error("bridge gone")),
			refresh: () => Promise.reject(new Error("bridge gone")),
			join: () => Promise.reject(new Error("bridge gone")),
			forget: () => undefined,
		};
		render(
			<CustomerSessionProvider client={client}>
				<CustomerProbe />
			</CustomerSessionProvider>,
		);
		expect((await screen.findByText("failed")).textContent).toBe("failed");
	});
});

const idleClient: SessionClient = {
	connect: () => new Promise(() => undefined),
	start: () => new Promise(() => undefined),
	bind: () => new Promise(() => undefined),
	pair: () => new Promise(() => undefined),
	acceptNotice: () => new Promise(() => undefined),
	texts: () => new Promise(() => undefined),
	forget: () => undefined,
};

const broken = { throws: true };

function Fragile() {
	if (broken.throws) throw new TypeError("Cannot read properties of undefined");
	return <p>the screen drew</p>;
}

function showApp(showCrashCode: boolean) {
	return render(
		<MiniApp
			language="vi"
			catalogs={sharedCatalogs}
			sessionClient={idleClient}
			routes={[{ path: "/", element: <Fragile /> }]}
			tabs={[]}
			standInHeader={null}
			showCrashCode={showCrashCode}
		/>,
	);
}

describe("the error screen (B15)", () => {
	it("replaces a screen that throws, with the code in a Development build, and draws it again on Thử lại", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		broken.throws = true;
		showApp(true);
		expect(screen.getByTestId("crash-screen")).toBeTruthy();
		expect(
			screen.getByRole("heading", { name: "Ứng dụng gặp lỗi" }),
		).toBeTruthy();
		expect(screen.getByRole("alert").textContent).toBe(
			sharedCatalogs.vi["shell.crash.body"],
		);
		expect(screen.getByTestId("crash-code").textContent).toBe(
			"TypeError: Cannot read properties of undefined",
		);
		broken.throws = false;
		act(() => {
			fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
		});
		expect(screen.getByText("the screen drew")).toBeTruthy();
		expect(screen.queryByTestId("crash-screen")).toBeNull();
	});

	it("prints no code outside a Development build", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		broken.throws = true;
		showApp(false);
		expect(screen.getByTestId("crash-screen")).toBeTruthy();
		expect(screen.queryByTestId("crash-code")).toBeNull();
	});

	it("shortens a long message and names what is not an Error", () => {
		expect(crashCodeOf(new Error("x".repeat(500)))).toHaveLength(120);
		expect(crashCodeOf("plain words")).toBe("plain words");
		expect(crashCodeOf(42)).toBe("unknown error");
		expect(crashCodeOf(new RangeError("a\n  b"))).toBe("RangeError: a b");
	});
});

function FailedHarness({ state }: { readonly state: SessionState }) {
	const [client] = useState<SessionClient>(() => ({
		...idleClient,
		connect: async () => state,
	}));
	return (
		<I18nProvider language="vi" catalogs={sharedCatalogs}>
			<SessionProvider client={client}>
				<SessionScreen />
			</SessionProvider>
		</I18nProvider>
	);
}

describe("the shared failed screen (S2)", () => {
	const reasons: readonly StaffSessionFailure[] = [
		"network",
		"zalo",
		"refused",
		"forbidden",
		"unavailable",
	];

	it("words every reason apart", async () => {
		const titles = new Set<string>();
		for (const reason of reasons) {
			const keys = sessionFailureKeys(reason);
			titles.add(sharedCatalogs.vi[keys.title] ?? "");
			const view = render(
				<FailedHarness state={{ status: "failed", reason, detail: "x" }} />,
			);
			expect(
				await screen.findByRole("heading", {
					name: sharedCatalogs.vi[keys.title] ?? keys.title,
				}),
			).toBeTruthy();
			expect(screen.getByText(sharedCatalogs.vi[keys.body] ?? "")).toBeTruthy();
			view.unmount();
		}
		expect(titles.size).toBe(reasons.length);
		expect(sharedCatalogs.vi["session.failed.unavailableBody"]).toContain(
			"tạm gián đoạn",
		);
	});

	// Error guessing on the cause each failure names: the only 403 is app_disabled (the brand's Zalo App switched off),
	// never the person's account; an outage may be zalo-session's, its relay's or Auth's refresh, so it blames no one
	it("blames the switched-off app for a 403, and no service for an outage, in both languages", () => {
		expect(sharedCatalogs.vi["session.failed.forbiddenBody"]).toBe(
			"Ứng dụng của cửa hàng đang tạm tắt. Hãy báo chủ cửa hàng.",
		);
		expect(sharedCatalogs.en["session.failed.forbiddenBody"]).toBe(
			"The store's app is switched off for now. Tell the store owner.",
		);
		for (const language of ["vi", "en"] as const) {
			const catalog = sharedCatalogs[language];
			for (const key of [
				"session.failed.forbiddenTitle",
				"session.failed.forbiddenBody",
			]) {
				expect(catalog[key]).not.toMatch(/tài khoản|account/i);
			}
			for (const key of [
				"session.failed.unavailableTitle",
				"session.failed.unavailableBody",
			]) {
				expect(catalog[key]).not.toMatch(/zalo/i);
			}
		}
		expect(sharedCatalogs.vi["session.failed.unavailableBody"]).toBe(
			"Hệ thống đang tạm gián đoạn, thường chỉ vài phút. Hãy thử lại sau ít phút.",
		);
	});

	it("prints the detail only in a Development build", async () => {
		const state: SessionState = {
			status: "failed",
			reason: "unavailable",
			detail: "session 503 zalo_unavailable",
		};
		vi.stubEnv("VITE_MINI_APP_STAGE", "testing");
		const testing = render(<FailedHarness state={state} />);
		await screen.findByRole("heading", { name: "Hệ thống đang tạm gián đoạn" });
		expect(screen.queryByTestId("failed-detail")).toBeNull();
		testing.unmount();
		vi.stubEnv("VITE_MINI_APP_STAGE", "development");
		render(<FailedHarness state={state} />);
		expect((await screen.findByTestId("failed-detail")).textContent).toBe(
			"session 503 zalo_unavailable",
		);
	});
});
