import type {
	AuthChangeEvent,
	Session,
	SupabaseClient,
} from "@supabase/supabase-js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SystemEntry } from "../lib/systems";
import { SystemLinkNotice } from "../shell/system-link-notice";
import { PreferencesProvider } from "../state/preferences";
import { renderWithLanguage } from "../test/render";
import { SessionProvider, useSession, useSystems } from "./session";

function system(id: string): SystemEntry {
	return {
		id,
		label: `Hệ thống ${id}`,
		url: `https://${id}.supabase.co`,
		publishableKey: `sb_publishable_${id}xxxxxxxx`,
		defaultTenantId: null,
		accent: null,
		legacy: false,
	};
}

const systems = [system("p1"), system("p2")];

function fakeClient(userId: string | null) {
	let listener: (event: AuthChangeEvent, session: Session | null) => void =
		() => undefined;
	let current = userId ? ({ user: { id: userId } } as Session) : null;
	const auth = {
		onAuthStateChange: vi.fn((callback: typeof listener) => {
			listener = callback;
			return { data: { subscription: { unsubscribe: () => undefined } } };
		}),
		getSession: vi.fn(async () => ({ data: { session: current } })),
		startAutoRefresh: vi.fn(async () => undefined),
		stopAutoRefresh: vi.fn(async () => undefined),
		signOut: vi.fn(async () => ({ error: null })),
		exchangeCodeForSession: vi.fn(async () => ({ error: null })),
		setSession: vi.fn(async () => ({ error: null })),
		verifyOtp: vi.fn(async () => ({ error: null })),
	};
	return {
		client: { auth } as unknown as SupabaseClient,
		auth,
		emit(event: AuthChangeEvent, id: string | null) {
			current = id ? ({ user: { id } } as Session) : null;
			listener(event, current);
		},
	};
}

const rendered: string[] = [];
const loaded: string[] = [];
const queryClients = new Map<string, ReturnType<typeof useQueryClient>>();
let controls: ReturnType<typeof useSystems> | null = null;

function Probe() {
	const { systemId, status } = useSession();
	controls = useSystems();
	const queryClient = useQueryClient();
	if (systemId) queryClients.set(systemId, queryClient);
	const { data } = useQuery({
		queryKey: ["supabase", "tenants"],
		queryFn: async () => `rows of ${systemId}`,
		enabled: status === "signed-in",
	});
	if (data) rendered.push(`${systemId}: ${data}`);
	return (
		<p data-testid="probe">
			{systemId} {status} {data ?? "-"}
		</p>
	);
}

function renderProvider(
	fakes: Record<string, ReturnType<typeof fakeClient>>,
	listed: readonly SystemEntry[] = systems,
) {
	return renderWithLanguage(
		<PreferencesProvider>
			<SessionProvider
				systems={listed}
				loadClient={async (entry) => {
					loaded.push(entry.id);
					const fake = fakes[entry.id];
					if (!fake) throw new Error("unlisted");
					return fake.client;
				}}
			>
				<SystemLinkNotice />
				<Probe />
			</SessionProvider>
		</PreferencesProvider>,
	);
}

beforeEach(() => {
	rendered.length = 0;
	loaded.length = 0;
	queryClients.clear();
	controls = null;
});

afterEach(() => {
	window.localStorage.clear();
	window.history.replaceState(null, "", "/");
});

describe("SessionProvider across systems", () => {
	it("S6: after a switch no query result of the other system is rendered; each keeps its session and cache", async () => {
		const fakes = { p1: fakeClient("a"), p2: fakeClient("b") };
		renderProvider(fakes);
		await screen.findByText("p1 signed-in rows of p1");
		rendered.length = 0;
		act(() => controls?.activate("p2"));
		await screen.findByText("p2 signed-in rows of p2");
		expect(rendered.every((line) => line.startsWith("p2: rows of p2"))).toBe(
			true,
		);
		act(() => controls?.activate("p1"));
		await screen.findByText("p1 signed-in rows of p1");
		expect(fakes.p1.auth.signOut).not.toHaveBeenCalled();
		expect(queryClients.get("p1")).not.toBe(queryClients.get("p2"));
	});

	it("a user change in one system clears that system's cache only", async () => {
		const fakes = { p1: fakeClient("a"), p2: fakeClient("b") };
		renderProvider(fakes);
		await screen.findByText("p1 signed-in rows of p1");
		act(() => controls?.activate("p2"));
		await screen.findByText("p2 signed-in rows of p2");
		const p1Cache = queryClients.get("p1");
		const p2Cache = queryClients.get("p2");
		expect(p1Cache?.getQueryData(["supabase", "tenants"])).toBe("rows of p1");
		act(() => fakes.p2.emit("SIGNED_IN", "c"));
		await waitFor(() =>
			expect(p2Cache?.getQueryData(["supabase", "tenants"])).not.toBe(
				"rows of p2",
			),
		);
		expect(p1Cache?.getQueryData(["supabase", "tenants"])).toBe("rows of p1");
	});

	it("opens the system a listed ?system= names, and removes it from the address", async () => {
		window.history.replaceState(null, "", "/?system=p2#/bao-cao");
		const fakes = { p1: fakeClient("a"), p2: fakeClient("b") };
		renderProvider(fakes);
		await screen.findByText("p2 signed-in rows of p2");
		expect(window.location.search).toBe("");
		expect(window.location.hash).toBe("#/bao-cao");
		expect(screen.queryByTestId("system-link-refused")).toBeNull();
	});

	it("a listed ?system= wins over the system saved on this device, and is then saved", async () => {
		window.localStorage.setItem(
			"fnb.preferences.v2",
			JSON.stringify({ activeSystemId: "p2", scopes: {} }),
		);
		window.history.replaceState(null, "", "/?system=p1#/");
		const fakes = { p1: fakeClient("a"), p2: fakeClient("b") };
		renderProvider(fakes);
		await screen.findByText("p1 signed-in rows of p1");
		expect(
			JSON.parse(window.localStorage.getItem("fnb.preferences.v2") ?? "{}")
				.activeSystemId,
		).toBe("p1");
		expect(rendered.some((line) => line.startsWith("p2"))).toBe(false);
		// the saved system was never opened on the way
		expect(loaded).toEqual(["p1"]);
	});

	it("S2: hands a ?code= to the named system's client only", async () => {
		window.history.replaceState(null, "", "/?system=p2&code=abc#/mat-khau-moi");
		const fakes = { p1: fakeClient(null), p2: fakeClient(null) };
		renderProvider(fakes);
		await waitFor(() =>
			expect(fakes.p2.auth.exchangeCodeForSession).toHaveBeenCalledWith("abc"),
		);
		expect(fakes.p1.auth.exchangeCodeForSession).not.toHaveBeenCalled();
		expect(window.location.search).toBe("");
	});

	it.each([
		"/?system=p9",
		"/?system=..%2F&code=abc",
		"/?system=https%3A%2F%2Fevil.example",
		"/?code=abc",
	])(
		"S3: refuses %s: no exchange, the active system unchanged, a notice shown",
		async (address) => {
			window.history.replaceState(null, "", address);
			const fakes = { p1: fakeClient("a"), p2: fakeClient("b") };
			renderProvider(fakes);
			await screen.findByText("p1 signed-in rows of p1");
			expect(screen.getByTestId("system-link-refused")).toHaveTextContent(
				"không có trong danh sách",
			);
			expect(fakes.p1.auth.exchangeCodeForSession).not.toHaveBeenCalled();
			expect(fakes.p2.auth.exchangeCodeForSession).not.toHaveBeenCalled();
			expect(window.location.search).toBe("");
		},
	);

	// Use case (ADR-088), partition "a listed id, signed out": the first sign-in of a member of the second system.
	it("a member of the second system opens ?system=p2: its sign-in, signed out, and the first system is never loaded", async () => {
		window.history.replaceState(null, "", "/?system=p2");
		const fakes = { p1: fakeClient("a"), p2: fakeClient(null) };
		renderProvider(fakes);
		await screen.findByText("p2 signed-out -");
		expect(loaded).toEqual(["p2"]);
		expect(window.location.search).toBe("");
		expect(screen.queryByTestId("system-link-refused")).toBeNull();
	});

	// The upgrade from the page of one system (ADR-088). Decision table of {saved system: "default", none} ×
	// {a legacy entry: listed last, not listed}; boundary: the entry is the last of the list. The device opens the
	// project it showed before, wherever its entry stands, and not the sign-in of a system the member has no login for.
	it.each([
		[
			"the page of one system saved it (default)",
			{ activeSystemId: "default", scopes: {} },
		],
		["nothing is saved on the device", null],
	])(
		"when %s, the legacy entry opens although it is listed last, and the first entry is never loaded",
		async (_name, saved) => {
			if (saved !== null)
				window.localStorage.setItem(
					"fnb.preferences.v2",
					JSON.stringify(saved),
				);
			const fakes = { p1: fakeClient(null), p2: fakeClient("b") };
			renderProvider(fakes, [system("p1"), { ...system("p2"), legacy: true }]);
			await screen.findByText("p2 signed-in rows of p2");
			expect(loaded).toEqual(["p2"]);
			await waitFor(() =>
				expect(
					JSON.parse(window.localStorage.getItem("fnb.preferences.v2") ?? "{}")
						.activeSystemId,
				).toBe("p2"),
			);
		},
	);

	it("without a legacy entry a device with no saved choice opens the first entry (partition: no project of before)", async () => {
		const fakes = { p1: fakeClient("a"), p2: fakeClient("b") };
		renderProvider(fakes);
		await screen.findByText("p1 signed-in rows of p1");
		expect(loaded).toEqual(["p1"]);
	});

	// Security (ADR-088): an invitation returns with tokens in the fragment; the page reads ?system and ?code only,
	// so no client is handed a token from the address. Partitions: with the system named, and without it.
	it.each([
		["/?system=p2#access_token=aaa.bbb.ccc&refresh_token=r&type=invite", "p2"],
		[
			"/?system=p2#/mat-khau-moi#access_token=aaa.bbb.ccc&refresh_token=r&type=invite",
			"p2",
		],
		["/#access_token=aaa.bbb.ccc&refresh_token=r&type=invite", "p1"],
	])(
		"an invitation's address %s signs nobody in and gives no client a token",
		async (address, opened) => {
			window.history.replaceState(null, "", address);
			const fakes = { p1: fakeClient(null), p2: fakeClient(null) };
			renderProvider(fakes);
			await screen.findByText(`${opened} signed-out -`);
			for (const fake of Object.values(fakes)) {
				expect(fake.auth.exchangeCodeForSession).not.toHaveBeenCalled();
				expect(fake.auth.setSession).not.toHaveBeenCalled();
				expect(fake.auth.verifyOtp).not.toHaveBeenCalled();
			}
			expect(loaded).toEqual([opened]);
			expect(window.location.search).toBe("");
			expect(screen.queryByTestId("system-link-refused")).toBeNull();
		},
	);

	it("sign-out of the active system leaves the other's session and storage", async () => {
		const fakes = { p1: fakeClient("a"), p2: fakeClient("b") };
		window.localStorage.setItem("fnb.auth.p1", "x");
		window.localStorage.setItem("fnb.auth.p2", "x");
		renderProvider(fakes);
		await screen.findByText("p1 signed-in rows of p1");
		await act(async () => {
			await controls?.signOutSystem("p1");
		});
		expect(window.localStorage.getItem("fnb.auth.p1")).toBeNull();
		expect(window.localStorage.getItem("fnb.auth.p2")).toBe("x");
		expect(fakes.p2.auth.signOut).not.toHaveBeenCalled();
	});
});
