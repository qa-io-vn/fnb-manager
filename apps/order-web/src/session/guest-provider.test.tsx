import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prefixedStorage } from "../storage";
import { DEVICE, guestToken } from "../test/tokens";
import { GuestProvider, type GuestValue, useGuest } from "./guest-provider";

// The guest's session in the page: the gate is passed once for a store and the device id kept; a kept session is used
// without asking the gate again; "Xoá dữ liệu trên máy này" asks the shop to forget the contacts, signs out, and
// removes every key of the brand (and nothing else).

const ENV = {
	supabaseUrl: "https://p.example",
	publishableKey: "pk",
	sessionUrl: "https://p.example/functions/v1/web-order-session",
};

function minted() {
	return new Response(
		JSON.stringify({
			state: "created",
			session: {
				access_token: guestToken(),
				refresh_token: "r1",
				expires_at: Math.floor(Date.now() / 1000) + 3600,
			},
			device: DEVICE,
			mode: "delivery",
			table: null,
			gate_expires_at: new Date(Date.now() + 12 * 3_600_000).toISOString(),
		}),
		{ status: 200 },
	);
}

let guest: GuestValue | null = null;
function Probe() {
	guest = useGuest();
	return <p data-testid="state">{guest.state.status}</p>;
}

function mount(send: typeof fetch) {
	return render(
		<GuestProvider
			brand="brand-1"
			environment={ENV}
			storage={prefixedStorage("brand-1", window.localStorage)}
			send={send}
			pageStart={() => 5000}
		>
			<Probe />
		</GuestProvider>,
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
	window.localStorage.clear();
	window.sessionStorage.clear();
	guest = null;
});

describe("GuestProvider", () => {
	it("passes the gate once and keeps the session and the signed device", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("{}", { status: 200 })),
		);
		const send = vi.fn(async () => minted());
		mount(send as unknown as typeof fetch);
		act(() => guest?.connect("s1"));
		await waitFor(() =>
			expect(screen.getByTestId("state").textContent).toBe("ready"),
		);
		expect(send).toHaveBeenCalledTimes(1);
		expect(window.localStorage.getItem("fnb.order.brand-1.device")).toBe(
			DEVICE,
		);
		expect(
			window.localStorage.getItem("fnb.order.brand-1.session"),
		).not.toBeNull();
	});
	it("a kept session for the store is used without the gate", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("{}", { status: 200 })),
		);
		const first = vi.fn(async () => minted());
		const { unmount } = mount(first as unknown as typeof fetch);
		act(() => guest?.connect("s1"));
		await waitFor(() =>
			expect(screen.getByTestId("state").textContent).toBe("ready"),
		);
		unmount();
		const second = vi.fn(async () => minted());
		mount(second as unknown as typeof fetch);
		act(() => guest?.connect("s1"));
		await waitFor(() =>
			expect(screen.getByTestId("state").textContent).toBe("ready"),
		);
		expect(second).not.toHaveBeenCalled();
	});
	it("a refusal of the gate keeps nothing", async () => {
		const send = vi.fn(
			async () =>
				new Response(
					JSON.stringify({ state: "refused", refusal: "not_accepting" }),
					{ status: 422 },
				),
		);
		mount(send as unknown as typeof fetch);
		act(() => guest?.connect("s1"));
		await waitFor(() =>
			expect(screen.getByTestId("state").textContent).toBe("refused"),
		);
		expect(window.localStorage.length).toBe(0);
	});
	it("forgets: asks the shop, signs out, removes the brand's keys only", async () => {
		const rest = vi.fn(async (input: RequestInfo | URL) =>
			String(input).includes("customer_forget_my_contact")
				? new Response(JSON.stringify({ blanked: 2, waiting: 1 }), {
						status: 200,
						headers: { "content-type": "application/json" },
					})
				: new Response(
						JSON.stringify({
							entity_name: "x",
							policy_version: null,
							documents: [],
						}),
						{ status: 200, headers: { "content-type": "application/json" } },
					),
		);
		vi.stubGlobal("fetch", rest);
		const send = vi.fn(async (input: RequestInfo | URL) =>
			String(input).includes("logout")
				? new Response(null, { status: 204 })
				: minted(),
		);
		mount(send as unknown as typeof fetch);
		act(() => guest?.connect("s1"));
		await waitFor(() =>
			expect(screen.getByTestId("state").textContent).toBe("ready"),
		);
		window.sessionStorage.setItem("fnb.order.brand-1.cart", "{}");
		window.localStorage.setItem("fnb.order.brand-2.session", "keep");
		let outcome: unknown = null;
		await act(async () => {
			outcome = await guest?.forget();
		});
		expect(outcome).toEqual({ server: "done", blanked: 2, waiting: 1 });
		expect(
			send.mock.calls.some(([input]) =>
				String(input).endsWith("/auth/v1/logout?scope=local"),
			),
		).toBe(true);
		expect(window.localStorage.getItem("fnb.order.brand-1.session")).toBeNull();
		expect(window.localStorage.getItem("fnb.order.brand-1.device")).toBeNull();
		expect(window.sessionStorage.getItem("fnb.order.brand-1.cart")).toBeNull();
		expect(window.localStorage.getItem("fnb.order.brand-2.session")).toBe(
			"keep",
		);
		expect(screen.getByTestId("state").textContent).toBe("forgotten");
		expect(guest?.generation).toBe(1);
	});
});

describe("GuestProvider at a table", () => {
	const TOKEN = "tableToken5aaaaaaaaaa";
	function tableMinted() {
		return new Response(
			JSON.stringify({
				state: "created",
				session: {
					access_token: guestToken(),
					refresh_token: "r1",
					expires_at: Math.floor(Date.now() / 1000) + 3600,
				},
				device: DEVICE,
				mode: "table",
				table: { label: "Bàn 5", area: null },
				gate_expires_at: new Date(Date.now() + 12 * 3_600_000).toISOString(),
			}),
			{ status: 200 },
		);
	}
	function mountTable(send: typeof fetch) {
		return render(
			<GuestProvider
				brand="brand-3"
				mode="table"
				environment={ENV}
				storage={prefixedStorage("brand-3", window.localStorage)}
				send={send}
				pageStart={() => 5000}
			>
				<Probe />
			</GuestProvider>,
		);
	}
	it("passes the table gate with the card's token and keeps the table", async () => {
		const send = vi.fn(async () => tableMinted());
		mountTable(send as unknown as typeof fetch);
		act(() => guest?.connect("s1", TOKEN));
		await waitFor(() =>
			expect(screen.getByTestId("state").textContent).toBe("ready"),
		);
		const [, init] = send.mock.calls[0] as unknown as [string, RequestInit];
		expect(JSON.parse(String(init.body))).toMatchObject({
			mode: "table",
			table_token: TOKEN,
		});
		expect(guest?.table).toEqual({ token: TOKEN, label: "Bàn 5", area: null });
		expect(guest?.mode).toBe("table");
	});
	it("without a card and no kept session asks for a scan, without the gate", async () => {
		const send = vi.fn(async () => tableMinted());
		mountTable(send as unknown as typeof fetch);
		act(() => guest?.connect("s1", null));
		await waitFor(() =>
			expect(screen.getByTestId("state").textContent).toBe("refused"),
		);
		expect(guest?.state).toMatchObject({ refusal: "gate_expired" });
		expect(send).not.toHaveBeenCalled();
	});
	it("a reload re-opens the kept table session; regate is refused (scan again)", async () => {
		const send = vi.fn(async () => tableMinted());
		const { unmount } = mountTable(send as unknown as typeof fetch);
		act(() => guest?.connect("s1", TOKEN));
		await waitFor(() =>
			expect(screen.getByTestId("state").textContent).toBe("ready"),
		);
		unmount();
		const again = vi.fn(async () => tableMinted());
		mountTable(again as unknown as typeof fetch);
		act(() => guest?.connect("s1", null));
		await waitFor(() =>
			expect(screen.getByTestId("state").textContent).toBe("ready"),
		);
		expect(guest?.table?.token).toBe(TOKEN);
		let regated: boolean | undefined;
		await act(async () => {
			regated = await guest?.regate();
		});
		expect(regated).toBe(false);
		expect(again).not.toHaveBeenCalled();
	});
});
