/**
 * Test design (ISTQB): the Bàn & mã QR page against a fake ordering source. Equivalence partitions of a table label
 * (valid, 21 characters, a name an active table already has); state transitions of a table (added -> printed ->
 * rotated, the rotation only after a confirmation -> deactivated, no longer printed); the missing-link partitions
 * (no customer Mini App, no store code); roles (owner, store-limited manager on its own store, viewer).
 */
import { DemoSettingsStore } from "@fnb/demo-analytics";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { createDemoSettingsSource } from "../../settings/demo-settings-source";
import {
	createFakeOrdering,
	type FakeOrdering,
} from "../../settings/ordering/testing/fake-ordering-source";
import type { Membership, SettingsSource } from "../../settings/source";
import { createDemoStaffSource } from "../../settings/staff/demo-staff-source";
import BanVaMaQrPage from "./ban-va-ma-qr-page";

const TENANT = {
	id: "11111111-1111-4111-8111-111111111111",
	name: "Quán mẫu",
	currencyCode: "VND",
	timeZone: "Asia/Ho_Chi_Minh",
	countryCode: "VN",
};
const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const STORE_1 = "33333333-3333-4333-8333-333333333333";
const STORE_2 = "44444444-4444-4444-8444-444444444444";
const TABLE_1 = "55555555-5555-4555-8555-555555555551";

const STORES = [
	{
		id: STORE_1,
		tenantId: TENANT.id,
		name: "Cửa hàng 1",
		code: "sa-1",
		timeZone: TENANT.timeZone,
		businessDayStartMinutes: 0,
		posAccountId: ACCOUNT,
	},
	{
		id: STORE_2,
		tenantId: TENANT.id,
		name: "Cửa hàng 2",
		code: "sa-2",
		timeZone: TENANT.timeZone,
		businessDayStartMinutes: 0,
		posAccountId: ACCOUNT,
	},
];

const current = vi.hoisted(() => ({ state: { status: "loading" } as unknown }));

vi.mock("../../state/tenant-scope", () => ({
	useReadyTenantScope: () => ({ tenant: TENANT, stores: STORES }),
}));

vi.mock("../../settings/settings-source-context", () => ({
	useSettingsSourceState: () => current.state,
	useRetrySettingsSource: () => () => undefined,
}));

function world(
	missing: "customer_mini_app" | "store_code" | null = null,
): FakeOrdering {
	return createFakeOrdering({
		missing,
		tables: [
			{
				id: TABLE_1,
				storeId: STORE_1,
				label: "Sofa 1",
				area: "Tầng 1",
				sortOrder: 10,
				active: true,
				qrVersion: 1,
				qrIssuedAt: null,
			},
		],
	});
}

function renderPage(
	membership: Membership,
	ordering: FakeOrdering | null = world(),
) {
	const store = new DemoSettingsStore();
	const source: SettingsSource = {
		...createDemoSettingsSource(store),
		membership: async () => membership,
	};
	current.state = {
		status: "ready",
		source,
		staff: createDemoStaffSource(store),
		operations: null,
		ordering,
	};
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<MemoryRouter>
			<I18nProvider language="vi" onLanguageChange={() => undefined}>
				<QueryClientProvider client={client}>
					<BanVaMaQrPage />
				</QueryClientProvider>
			</I18nProvider>
		</MemoryRouter>,
	);
	return ordering;
}

const OWNER: Membership = { role: "owner", storeIds: null };

describe("the Bàn & mã QR page", () => {
	it("tells the demo that it has no tables", async () => {
		renderPage(OWNER, null);
		expect(await screen.findByTestId("ordering-demo")).toBeVisible();
	});

	it("keeps a viewer out with the read-only notice", async () => {
		renderPage({ role: "viewer", storeIds: null });
		await waitFor(() =>
			expect(screen.getByTestId("settings-read-only")).toHaveAttribute(
				"data-reason",
				"role",
			),
		);
		expect(screen.queryByTestId("store-tables")).toBeNull();
	});

	it("adds a table with an owner-chosen name and area", async () => {
		const ordering = renderPage(OWNER);
		await userEvent.click(await screen.findByTestId("table-add"));
		const form = screen.getByTestId("table-form");
		await userEvent.type(within(form).getByTestId("table-label"), "Cửa sổ 2");
		await userEvent.type(within(form).getByTestId("table-area"), "Tầng 2");
		await userEvent.click(within(form).getByTestId("table-save"));
		await waitFor(() =>
			expect(ordering?.world.calls).toContain("addTable:Cửa sổ 2"),
		);
		await waitFor(() =>
			expect(
				screen
					.getAllByTestId("table-row")
					.map((row) => row.getAttribute("data-label")),
			).toContain("Cửa sổ 2"),
		);
	});

	it.each([
		["SOFA 1", "Đã có bàn đang dùng với tên này."],
		["t".repeat(21), "Tối đa 20 ký tự."],
		["", "Hãy nhập nội dung."],
	])("refuses the label %j on the page: %s", async (label, message) => {
		const ordering = renderPage(OWNER);
		await userEvent.click(await screen.findByTestId("table-add"));
		const form = screen.getByTestId("table-form");
		if (label !== "")
			await userEvent.type(within(form).getByTestId("table-label"), label);
		await userEvent.click(within(form).getByTestId("table-save"));
		expect(within(form).getByTestId("settings-field-error")).toHaveTextContent(
			message,
		);
		expect(
			ordering?.world.calls.some((call) => call.startsWith("addTable")),
		).toBe(false);
	});

	it("prints one card per active table with its QR code, label and the neutral instruction", async () => {
		renderPage(OWNER);
		await userEvent.click(await screen.findByTestId("table-cards-toggle"));
		const cards = await screen.findAllByTestId("table-card");
		expect(cards).toHaveLength(1);
		expect(
			within(cards[0] as HTMLElement).getByTestId("table-card-qr"),
		).toBeVisible();
		expect(cards[0]).toHaveTextContent("Sofa 1");
		expect(cards[0]).toHaveTextContent("Quét bằng Zalo để gọi món");
		expect(screen.getByTestId("table-cards-print")).toBeVisible();
		expect(document.body.textContent).not.toContain("https://zalo.me");
	});

	it("changes a table's QR code only after a confirmation and shows the new version", async () => {
		const ordering = renderPage(OWNER);
		await userEvent.click(await screen.findByTestId("table-rotate"));
		expect(screen.getByTestId("table-rotate-confirm")).toHaveTextContent(
			"ngừng dùng được ngay",
		);
		await userEvent.click(screen.getByTestId("table-rotate-no"));
		expect(
			ordering?.world.calls.some((call) => call.startsWith("rotateTableQr")),
		).toBe(false);
		await userEvent.click(screen.getByTestId("table-rotate"));
		await userEvent.click(screen.getByTestId("table-rotate-yes"));
		expect(await screen.findByTestId("table-rotate-status")).toHaveTextContent(
			"lần 2",
		);
		expect(ordering?.world.calls).toContain(`rotateTableQr:${TABLE_1}`);
	});

	it("drops a deactivated table from the cards", async () => {
		const ordering = renderPage(OWNER);
		await userEvent.click(await screen.findByTestId("table-edit"));
		await userEvent.click(
			within(screen.getByTestId("table-form")).getByTestId("table-active"),
		);
		await userEvent.click(
			within(screen.getByTestId("table-form")).getByTestId("table-save"),
		);
		await waitFor(() =>
			expect(ordering?.world.calls).toContain("updateTable:Sofa 1:false"),
		);
		await userEvent.click(screen.getByTestId("table-cards-toggle"));
		expect(await screen.findByTestId("table-cards-empty")).toBeVisible();
	});

	it.each([
		["customer_mini_app", "chưa có ứng dụng khách"],
		["store_code", "chưa có mã liên kết"],
	] as const)(
		"explains a missing link (%s) instead of printing",
		async (missing, text) => {
			renderPage(OWNER, world(missing));
			await userEvent.click(await screen.findByTestId("table-cards-toggle"));
			expect(
				await screen.findByTestId("table-cards-missing"),
			).toHaveTextContent(text);
			expect(screen.queryByTestId("table-cards-print")).toBeNull();
		},
	);

	it("gives a store-limited manager its own store only", async () => {
		renderPage({ role: "manager", storeIds: [STORE_1] });
		const picker = await screen.findByTestId("tables-store-picker");
		expect(
			within(picker)
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["Cửa hàng 1"]);
		expect(await screen.findByTestId("table-add")).toBeVisible();
	});
});
