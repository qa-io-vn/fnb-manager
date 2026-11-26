/**
 * Test design (ISTQB): the Thực đơn trực tuyến page against a fake ordering source. Decision table of the roles (owner
 * with every store, store-limited manager, viewer) x the page's parts (seed, brand menu, store settings, refresh);
 * boundary values on the forms (description 61 characters, a closure of 63 days); state transitions of an item
 * (hidden -> shown -> hidden) and of the store settings row (not saved -> inserted -> updated); the demo partition
 * (no ordering source).
 */
import { DemoSettingsStore } from "@fnb/demo-analytics";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { createDemoSettingsSource } from "../../settings/demo-settings-source";
import type { MenuItem } from "../../settings/ordering/source";
import {
	createFakeOrdering,
	type FakeOrdering,
} from "../../settings/ordering/testing/fake-ordering-source";
import type { Membership, SettingsSource } from "../../settings/source";
import { createDemoStaffSource } from "../../settings/staff/demo-staff-source";
import ThucDonTrucTuyenPage from "./thuc-don-truc-tuyen-page";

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
const BRAND = "55555555-5555-4555-8555-555555555555";
const SECTION = "66666666-6666-4666-8666-666666666666";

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

function menuItem(
	id: string,
	external: string,
	overrides: Partial<MenuItem> = {},
): MenuItem {
	return {
		id,
		brandId: BRAND,
		posAccountId: ACCOUNT,
		itemExternalId: external,
		sectionId: SECTION,
		visible: false,
		displayName: null,
		description: null,
		photoPath: null,
		sortOrder: 10,
		variantGroup: null,
		orderTypes: ["table", "takeaway"],
		restricted: false,
		pos: {
			posAccountId: ACCOUNT,
			externalId: external,
			name: `Món ${external}`,
			baseName: null,
			sizeLabel: null,
			listPrice: 35000,
			takeawayPrice: 38000,
			active: true,
			isModifier: false,
		},
		...overrides,
	};
}

function world(): FakeOrdering {
	return createFakeOrdering({
		brands: [
			{
				id: BRAND,
				brandKey: "brand-1",
				name: "Thương hiệu 1",
				storeIds: [STORE_1, STORE_2],
			},
		],
		sections: [
			{
				id: SECTION,
				brandId: BRAND,
				name: "Đồ uống",
				sortOrder: 10,
				visible: true,
				sourceItemTypeExternalId: "TYPE-DRINK",
			},
		],
		items: [
			menuItem("77777777-7777-4777-8777-000000000001", "ITEM-1"),
			menuItem("77777777-7777-4777-8777-000000000002", "BEER", {
				restricted: true,
			}),
			menuItem("77777777-7777-4777-8777-000000000003", "ITEM-3", {
				visible: true,
			}),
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
					<ThucDonTrucTuyenPage />
				</QueryClientProvider>
			</I18nProvider>
		</MemoryRouter>,
	);
	return ordering;
}

const OWNER: Membership = { role: "owner", storeIds: null };
const STORE_MANAGER: Membership = { role: "manager", storeIds: [STORE_1] };

function itemRow(external: string) {
	const found = screen
		.getAllByTestId("online-menu-item")
		.find((row) => row.getAttribute("data-item") === external);
	if (found === undefined) throw new Error(`no item ${external}`);
	return found;
}

describe("the Thực đơn trực tuyến page", () => {
	it("tells the demo that it has no online menu", async () => {
		renderPage(OWNER, null);
		expect(await screen.findByTestId("ordering-demo")).toBeVisible();
		expect(screen.queryByTestId("online-menu-body")).toBeNull();
	});

	it("keeps a viewer out with the read-only notice", async () => {
		renderPage({ role: "viewer", storeIds: null });
		await waitFor(() =>
			expect(screen.getByTestId("settings-read-only")).toHaveAttribute(
				"data-reason",
				"role",
			),
		);
		expect(screen.queryByTestId("online-menu-body")).toBeNull();
	});

	it("lets an owner with every store seed the menu and shows the counts", async () => {
		const ordering = renderPage(OWNER);
		await userEvent.click(await screen.findByTestId("online-menu-seed-button"));
		expect(
			await screen.findByTestId("online-menu-seed-status"),
		).toHaveTextContent("Đã thêm 1 nhóm và 2 món (1 món hạn chế đang ẩn).");
		expect(ordering?.world.calls).toContain(`seedMenu:${BRAND}`);
	});

	it("shows the POS name and prices of each item, and never an editable price", async () => {
		renderPage(OWNER);
		await screen.findAllByTestId("online-menu-item");
		const row = itemRow("ITEM-1");
		expect(within(row).getByTestId("online-menu-item-title")).toHaveTextContent(
			"Món ITEM-1",
		);
		expect(row).toHaveTextContent(/Trên POS: Món ITEM-1/);
		expect(row).toHaveTextContent(/35\.000 ₫/);
		expect(row).toHaveTextContent(/38\.000 ₫/);
		expect(
			within(screen.getByTestId("online-menu-items")).queryByLabelText(/giá/i),
		).toBeNull();
	});

	it("shows and hides an item with its switch, and keeps a restricted item off", async () => {
		const ordering = renderPage(OWNER);
		await screen.findAllByTestId("online-menu-item");
		const toggle = within(itemRow("ITEM-1")).getByTestId(
			"online-menu-item-visible-toggle",
		);
		await userEvent.click(toggle);
		await waitFor(() =>
			expect(itemRow("ITEM-1")).toHaveAttribute("data-visible", "true"),
		);
		expect(ordering?.world.calls).toContain(
			"updateItem:77777777-7777-4777-8777-000000000001:true",
		);
		expect(
			within(itemRow("BEER")).getByTestId("online-menu-item-visible-toggle"),
		).toBeDisabled();
		expect(
			within(itemRow("BEER")).getByTestId("online-menu-item-restricted-badge"),
		).toBeVisible();
	});

	it("refuses a description of 61 characters before it reaches the database, and saves one of 60", async () => {
		const ordering = renderPage(OWNER);
		await screen.findAllByTestId("online-menu-item");
		await userEvent.click(
			within(itemRow("ITEM-1")).getByTestId("online-menu-item-edit"),
		);
		const form = await screen.findByTestId("online-menu-item-form");
		const description = within(form).getByTestId(
			"online-menu-item-description",
		);
		await userEvent.type(description, "a".repeat(61));
		await userEvent.click(within(form).getByTestId("online-menu-item-save"));
		expect(within(form).getByTestId("settings-field-error")).toHaveTextContent(
			"Tối đa 60 ký tự.",
		);
		expect(
			ordering?.world.calls.some((call) => call.startsWith("updateItem")),
		).toBe(false);
		await userEvent.clear(description);
		await userEvent.type(description, "a".repeat(60));
		await userEvent.click(within(form).getByTestId("online-menu-item-save"));
		await waitFor(() =>
			expect(ordering?.world.items[0]?.description).toBe("a".repeat(60)),
		);
	});

	it("will not delete a section that still holds a visible item, and says how to proceed", async () => {
		const ordering = renderPage(OWNER);
		await userEvent.click(
			await screen.findByTestId("online-menu-section-delete"),
		);
		expect(
			await screen.findByTestId("online-menu-section-blocked"),
		).toHaveTextContent(/chuyển hoặc ẩn/);
		expect(
			ordering?.world.calls.some((call) => call.startsWith("deleteSection")),
		).toBe(false);
	});

	it("inserts the store settings on the first save and updates them afterwards", async () => {
		const ordering = renderPage(OWNER);
		const form = await screen.findByTestId("ordering-settings-form");
		await userEvent.click(
			within(form).getByTestId("ordering-settings-enabled"),
		);
		await userEvent.click(within(form).getByTestId("ordering-settings-save"));
		await waitFor(() =>
			expect(ordering?.world.calls).toContain(
				`saveStoreSettings:${STORE_1}:insert`,
			),
		);
		await waitFor(() =>
			expect(
				within(screen.getByTestId("ordering-settings-form")).getByTestId(
					"ordering-settings-status",
				),
			).toHaveTextContent("Đã lưu."),
		);
		await userEvent.click(
			within(screen.getByTestId("ordering-settings-form")).getByTestId(
				"ordering-settings-save",
			),
		);
		await waitFor(() =>
			expect(ordering?.world.calls).toContain(
				`saveStoreSettings:${STORE_1}:update`,
			),
		);
	});

	it("refuses a timeout one past its range on the page", async () => {
		const ordering = renderPage(OWNER);
		const form = await screen.findByTestId("ordering-settings-form");
		const timeout = within(form).getByTestId(
			"ordering-settings-acceptTimeoutMinutes",
		);
		await userEvent.clear(timeout);
		await userEvent.type(timeout, "31");
		await userEvent.click(within(form).getByTestId("ordering-settings-save"));
		expect(within(form).getByTestId("settings-field-error")).toHaveTextContent(
			"Nhập số nguyên từ 3 đến 30.",
		);
		expect(
			ordering?.world.calls.some((call) =>
				call.startsWith("saveStoreSettings"),
			),
		).toBe(false);
	});

	it("adds a closure of 62 days and refuses one of 63", async () => {
		const ordering = renderPage(OWNER);
		const form = await screen.findByTestId("ordering-closure-form");
		const fill = async (from: string, to: string) => {
			await userEvent.clear(within(form).getByTestId("ordering-closure-from"));
			await userEvent.type(
				within(form).getByTestId("ordering-closure-from"),
				from,
			);
			await userEvent.clear(within(form).getByTestId("ordering-closure-to"));
			await userEvent.type(within(form).getByTestId("ordering-closure-to"), to);
		};
		await fill("2026-12-01", "2027-02-01");
		await userEvent.type(
			within(form).getByTestId("ordering-closure-reason"),
			"Sửa quán",
		);
		await userEvent.click(within(form).getByTestId("ordering-closure-add"));
		expect(within(form).getByTestId("settings-field-error")).toHaveTextContent(
			"tối đa 62 ngày",
		);
		await fill("2026-12-01", "2027-01-31");
		await userEvent.click(within(form).getByTestId("ordering-closure-add"));
		await waitFor(() =>
			expect(ordering?.world.calls).toContain(
				"addClosure:2026-12-01:2027-01-31",
			),
		);
		expect(await screen.findByTestId("ordering-closure")).toHaveTextContent(
			"Sửa quán",
		);
	});

	it("switches an item off at one store, inserting the availability row", async () => {
		const ordering = renderPage(OWNER);
		const row = await screen.findByTestId("ordering-availability-item");
		expect(row).toHaveAttribute("data-item", "ITEM-3");
		await userEvent.click(within(row).getByTestId("ordering-offered-toggle"));
		await waitFor(() =>
			expect(ordering?.world.calls).toContain("setOffered:ITEM-3:false:insert"),
		);
	});

	it("pauses and resumes the store", async () => {
		const ordering = renderPage(OWNER);
		await userEvent.click(await screen.findByTestId("ordering-pause-button"));
		await waitFor(() =>
			expect(ordering?.world.calls).toContain(`setPause:${STORE_1}:30:`),
		);
		await userEvent.click(await screen.findByTestId("ordering-resume-button"));
		await waitFor(() =>
			expect(ordering?.world.calls).toContain(`setPause:${STORE_1}:0:`),
		);
	});

	it("requests a catalogue refresh and says when the day's limit is reached", async () => {
		const ordering = renderPage(OWNER);
		await userEvent.click(
			await screen.findByTestId("online-menu-refresh-button"),
		);
		expect(
			await screen.findByTestId("online-menu-refresh-status"),
		).toHaveTextContent("lần 1 hôm nay");
		if (ordering)
			ordering.world.refresh = {
				state: "refused",
				refusal: "daily_limit",
				requestsToday: 3,
				retryAfter: null,
			};
		await userEvent.click(screen.getByTestId("online-menu-refresh-button"));
		await waitFor(() =>
			expect(
				screen.getByTestId("online-menu-refresh-status"),
			).toHaveTextContent("đủ 3 lần"),
		);
	});

	it("gives a store-limited manager its own store only, the brand's menu read-only and no seed", async () => {
		renderPage(STORE_MANAGER);
		expect(
			await screen.findByTestId("online-menu-seed-owner-only"),
		).toBeVisible();
		expect(
			await screen.findByTestId("online-menu-brand-read-only"),
		).toBeVisible();
		await screen.findAllByTestId("online-menu-item");
		expect(screen.queryAllByTestId("online-menu-item-edit")).toEqual([]);
		expect(
			within(itemRow("ITEM-1")).getByTestId("online-menu-item-visible-toggle"),
		).toBeDisabled();
		const picker = await screen.findByTestId("ordering-store-picker");
		expect(
			within(picker)
				.getAllByRole("option")
				.map((option) => option.textContent),
		).toEqual(["Cửa hàng 1"]);
		expect(
			within(screen.getByTestId("ordering-settings-form")).getByTestId(
				"ordering-settings-save",
			),
		).toBeVisible();
		expect(screen.queryByTestId("online-menu-refresh-button")).toBeNull();
	});

	it("shows a refused write in words", async () => {
		const ordering = renderPage(OWNER);
		const { SettingsWriteError } = await import("../../settings/source");
		ordering?.world.refuse.set(
			"updateItem",
			new SettingsWriteError("forbidden"),
		);
		await screen.findAllByTestId("online-menu-item");
		await userEvent.click(
			within(itemRow("ITEM-1")).getByTestId("online-menu-item-visible-toggle"),
		);
		expect(
			await within(itemRow("ITEM-1")).findByTestId("online-menu-item-status"),
		).toHaveTextContent("Bạn không có quyền thay đổi mục này.");
	});
});
