import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SystemSlot } from "../../auth/system-sessions";
import type { TenantRow } from "../../data/row-source";
import type { SystemEntry } from "../../lib/systems";
import { renderWithLanguage } from "../../test/render";
import { SwitcherRows } from "./switcher-rows";

function system(id: string): SystemEntry {
	return {
		id,
		label: `Hệ thống ${id.slice(1)}`,
		url: `https://${id}.supabase.co`,
		publishableKey: `sb_publishable_${id}xxxxxxxx`,
		defaultTenantId: null,
		accent: null,
		legacy: false,
	};
}

const tenant = (id: string, name: string): TenantRow => ({
	id,
	name,
	currencyCode: "VND",
	timeZone: "Asia/Ho_Chi_Minh",
	countryCode: "VN",
});

const state = vi.hoisted(() => ({
	systems: [] as SystemEntry[],
	active: null as SystemEntry | null,
	slots: {} as Record<string, Partial<SystemSlot>>,
	tenants: {} as Record<string, TenantRow[]>,
	roles: {} as Record<string, { tenant_id: string; role: string }[]>,
	activate: vi.fn(),
	signOutSystem: vi.fn(async () => undefined),
	signOutAll: vi.fn(async () => undefined),
	ensure: vi.fn(async () => null),
	value: null as unknown,
}));

function systemsValue() {
	return {
		systems: state.systems,
		active: state.active,
		slot: (id: string) => ({
			status: "loading",
			session: null,
			recovering: false,
			expired: false,
			client: null,
			clientFailed: false,
			loaded: false,
			...state.slots[id],
		}),
		ensure: state.ensure,
		activate: state.activate,
		signOutSystem: state.signOutSystem,
		signOutAll: state.signOutAll,
		version: 0,
	};
}

vi.mock("../../auth/session", () => ({
	// one value per test, as the provider gives one value per session version
	useSystems: () => state.value,
}));

vi.mock("../../data/supabase-row-source", () => ({
	createSupabaseRowSource: (client: { id: string }) => ({
		tenants: async () => state.tenants[client.id] ?? [],
	}),
}));

function clientOf(id: string): SupabaseClient {
	return {
		id,
		from: () => ({
			select: () => ({
				eq: async () => ({ data: state.roles[id] ?? [], error: null }),
			}),
		}),
	} as unknown as SupabaseClient;
}

function signedIn(id: string): Partial<SystemSlot> {
	return {
		status: "signed-in",
		loaded: true,
		client: clientOf(id),
		session: { user: { id: `user-${id}` } } as Session,
	};
}

const onDone = vi.fn();

function group(id: string) {
	const found = screen
		.getAllByTestId("switcher-system")
		.find((element) => element.getAttribute("data-system") === id);
	if (!found) throw new Error(`no group ${id}`);
	return within(found);
}

beforeEach(() => {
	state.systems = [system("p1"), system("p2")];
	state.active = state.systems[0] ?? null;
	state.slots = {};
	state.tenants = {};
	state.roles = {};
	vi.clearAllMocks();
	state.value = systemsValue();
});

afterEach(() => window.localStorage.clear());

/**
 * Decision table (tests 1.13): a system's rows by {signed in, signed out, never opened, failed} × {0, 1, 2 tenants}
 * × {active, inactive}.
 */
describe("the switcher's rows per system", () => {
	it("signed in with 2 tenants, active: one row per tenant with its role, the shown one marked, and sign-out", async () => {
		state.slots.p1 = signedIn("p1");
		state.tenants.p1 = [tenant("t1", "Quán A"), tenant("t3", "Quán C")];
		state.roles.p1 = [
			{ tenant_id: "t1", role: "owner" },
			{ tenant_id: "t3", role: "viewer" },
		];
		renderWithLanguage(<SwitcherRows selectedTenantId="t1" onDone={onDone} />);
		const p1 = group("p1");
		await waitFor(() =>
			expect(p1.getAllByTestId("switcher-shop")).toHaveLength(2),
		);
		const [first, second] = p1.getAllByTestId("switcher-shop");
		expect(first).toHaveTextContent("Quán AChủ");
		expect(first).toHaveAttribute("aria-current", "true");
		expect(second).toHaveTextContent("Quán CXem");
		expect(second).not.toHaveAttribute("aria-current");
		expect(p1.getByTestId("switcher-sign-out")).toHaveTextContent(
			"Đăng xuất khỏi Hệ thống 1",
		);
		fireEvent.click(second as HTMLElement);
		expect(state.activate).toHaveBeenCalledWith("p1", "t3");
		expect(onDone).toHaveBeenCalled();
	});

	it("signed in with 1 tenant, inactive: the row opens that system and tenant", async () => {
		state.slots.p2 = signedIn("p2");
		state.tenants.p2 = [tenant("t2", "Quán B")];
		renderWithLanguage(<SwitcherRows selectedTenantId="t1" onDone={onDone} />);
		const p2 = group("p2");
		const row = await p2.findByTestId("switcher-shop");
		expect(row).not.toHaveAttribute("aria-current");
		fireEvent.click(row);
		expect(state.activate).toHaveBeenCalledWith("p2", "t2");
	});

	it("clicking the shown shop changes nothing", async () => {
		state.slots.p1 = signedIn("p1");
		state.tenants.p1 = [tenant("t1", "Quán A")];
		renderWithLanguage(<SwitcherRows selectedTenantId="t1" onDone={onDone} />);
		fireEvent.click(await group("p1").findByTestId("switcher-shop"));
		expect(state.activate).not.toHaveBeenCalled();
		expect(onDone).toHaveBeenCalled();
	});

	it("signed in with 0 tenants (active or not): a greyed no-access row with sign-out, never another system's shops", async () => {
		state.slots.p1 = signedIn("p1");
		state.slots.p2 = signedIn("p2");
		state.tenants.p1 = [tenant("t1", "Quán A")];
		state.tenants.p2 = [];
		renderWithLanguage(<SwitcherRows selectedTenantId="t1" onDone={onDone} />);
		const p2 = group("p2");
		expect(await p2.findByTestId("switcher-no-access")).toHaveTextContent(
			"Không có quyền truy cập",
		);
		expect(p2.queryByTestId("switcher-shop")).toBeNull();
		fireEvent.click(p2.getByRole("button", { name: "Đăng xuất" }));
		expect(state.signOutSystem).toHaveBeenCalledWith("p2");
	});

	it("signed out: one sign-in row that opens that system's login, no tenants asked for", async () => {
		state.slots.p2 = { status: "signed-out", loaded: true };
		renderWithLanguage(
			<SwitcherRows selectedTenantId={null} onDone={onDone} />,
		);
		const row = await group("p2").findByTestId("switcher-sign-in");
		expect(row).toHaveTextContent("Đăng nhập Hệ thống 2");
		fireEvent.click(row);
		expect(state.activate).toHaveBeenCalledExactlyOnceWith("p2");
	});

	it("never opened and nothing stored: signed out without loading its client", async () => {
		renderWithLanguage(
			<SwitcherRows selectedTenantId={null} onDone={onDone} />,
		);
		await group("p2").findByTestId("switcher-sign-in");
		expect(state.ensure).not.toHaveBeenCalledWith("p2");
	});

	it("never opened but a session is stored: its client is loaded to read its tenants", async () => {
		window.localStorage.setItem("fnb.auth.p2", "{}");
		renderWithLanguage(
			<SwitcherRows selectedTenantId={null} onDone={onDone} />,
		);
		await waitFor(() => expect(state.ensure).toHaveBeenCalledWith("p2"));
		expect(group("p2").getByRole("status")).toHaveTextContent("Đang tải");
	});

	it("a system whose client failed says so and offers no action", async () => {
		state.slots.p2 = { status: "signed-out", loaded: true, clientFailed: true };
		renderWithLanguage(
			<SwitcherRows selectedTenantId={null} onDone={onDone} />,
		);
		expect(
			await group("p2").findByText("Không đọc được hệ thống này."),
		).toBeVisible();
		expect(group("p2").queryByRole("button")).toBeNull();
	});

	it("offers sign-out of all", () => {
		renderWithLanguage(
			<SwitcherRows selectedTenantId={null} onDone={onDone} />,
		);
		fireEvent.click(screen.getByTestId("switcher-sign-out-all"));
		expect(state.signOutAll).toHaveBeenCalledOnce();
	});
});
