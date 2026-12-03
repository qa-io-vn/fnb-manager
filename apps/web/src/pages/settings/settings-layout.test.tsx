import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { settingsPageOf } from "../../settings/pages";
import type { CatchUpStatus } from "../../settings/source";
import { loadedPageOf, SettingsLayout } from "./settings-layout";

const PENDING: CatchUpStatus = {
	inputsChangedAt: "2026-11-14T17:30:00Z",
	pendingFrom: "2026-05-01",
	pendingTo: "2026-11-15",
	pendingDays: 199,
	canRefresh: false,
};

const current = vi.hoisted(() => ({
	pendingDays: 0,
	membership: {
		status: "success",
		data: { role: "owner", storeIds: null },
	} as unknown,
}));

vi.mock("../../settings/queries", () => ({
	useMembership: () => current.membership,
}));

vi.mock("../../app-mode/app-mode", () => ({
	useAppMode: () => ({ mode: "live" }),
}));

vi.mock("../../state/tenant-scope", () => ({
	useReadyTenantScope: () => ({
		tenant: {
			id: "tenant-1",
			name: "Quán mẫu",
			currencyCode: "VND",
			timeZone: "Asia/Ho_Chi_Minh",
			countryCode: "VN",
		},
	}),
}));

vi.mock("../../settings/catch-up/use-analytics-catch-up", () => ({
	useAnalyticsCatchUp: () => ({
		status: PENDING,
		pendingDays: current.pendingDays,
		running: false,
		problem: null,
		completed: false,
		start: () => undefined,
		abort: () => undefined,
		dismiss: () => undefined,
	}),
}));

function renderSettings(path: string) {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<I18nProvider language="vi" onLanguageChange={() => undefined}>
				<Routes>
					<Route path="/cai-dat/:slug" element={<SettingsLayout />} />
				</Routes>
			</I18nProvider>
		</MemoryRouter>,
	);
}

describe("SettingsLayout", () => {
	beforeAll(() => {
		Element.prototype.scrollIntoView = () => undefined;
	});

	beforeEach(() => {
		current.pendingDays = 0;
		current.membership = {
			status: "success",
			data: { role: "owner", storeIds: null },
		};
	});

	it("opens the built page of the address, loading it lazily, with its place in the sub-navigation", () => {
		renderSettings("/cai-dat/phap-ly");
		expect(
			screen.getByRole("heading", { level: 2, name: "Pháp lý" }),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Pháp lý" })).toHaveAttribute(
			"aria-current",
			"page",
		);
		expect(screen.getByRole("status")).toHaveTextContent("Đang tải…");
		expect(screen.queryByTestId("settings-placeholder")).toBeNull();
		expect(screen.queryByTestId("settings-slot-summary")).toBeNull();
		expect(screen.queryByTestId("catch-up-banner")).toBeNull();
	});

	it.each([
		["canh-bao", "Cảnh báo"],
		["ban-tin", "Bản tin"],
	])(
		"renders the built %s page (phase 12) under the same layout, without a placeholder",
		(slug, title) => {
			renderSettings(`/cai-dat/${slug}`);
			expect(
				screen.getByRole("heading", { level: 2, name: title }),
			).toBeInTheDocument();
			expect(screen.getByRole("link", { name: title })).toHaveAttribute(
				"aria-current",
				"page",
			);
			expect(screen.queryByTestId("settings-placeholder")).toBeNull();
			expect(screen.queryByTestId("settings-slot-summary")).toBeNull();
		},
	);

	it.each([
		["owner", null, true],
		["manager", ["store-1"], true],
		["staff", null, false],
		["viewer", null, false],
		["publisher", null, false],
	])("lists Nhân viên for the %s (stores %j): %s", (role, storeIds, listed) => {
		current.membership = { status: "success", data: { role, storeIds } };
		renderSettings("/cai-dat/cua-hang");
		const nav = screen.getByTestId("settings-nav");
		expect(nav.querySelector('a[href$="/cai-dat/nhan-vien"]') !== null).toBe(
			listed,
		);
		expect(nav.querySelector('a[href$="/cai-dat/phap-ly"]')).not.toBeNull();
	});

	// Decision table: Thương hiệu is listed for the roles that may read the brands (brands_select_for_managers).
	it.each([
		["owner", null, true],
		["owner", ["store-1"], true],
		["manager", null, true],
		["manager", ["store-1"], true],
		["staff", null, false],
		["viewer", null, false],
		["publisher", null, false],
	])(
		"lists Thương hiệu for the %s (stores %j): %s",
		(role, storeIds, listed) => {
			current.membership = { status: "success", data: { role, storeIds } };
			renderSettings("/cai-dat/cua-hang");
			const nav = screen.getByTestId("settings-nav");
			expect(
				nav.querySelector('a[href$="/cai-dat/thuong-hieu"]') !== null,
			).toBe(listed);
		},
	);

	// Decision table: Cửa hàng & kết nối is listed for owners only (owner_store_connections refuses anyone else).
	it.each([
		["owner", null, true],
		["owner", ["store-1"], true],
		["manager", null, false],
		["staff", null, false],
		["viewer", null, false],
		["publisher", null, false],
	])(
		"lists Cửa hàng & kết nối for the %s (stores %j): %s",
		(role, storeIds, listed) => {
			current.membership = { status: "success", data: { role, storeIds } };
			renderSettings("/cai-dat/cua-hang");
			const nav = screen.getByTestId("settings-nav");
			expect(nav.querySelector('a[href$="/cai-dat/ket-noi"]') !== null).toBe(
				listed,
			);
		},
	);

	it("opens Thương hiệu inside the settings layout, right after Cửa hàng in the sub-navigation", () => {
		renderSettings("/cai-dat/thuong-hieu");
		expect(
			screen.getByRole("heading", { level: 2, name: "Thương hiệu" }),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Thương hiệu" })).toHaveAttribute(
			"aria-current",
			"page",
		);
		const links = [
			...screen.getByTestId("settings-nav").querySelectorAll("a"),
		].map((link) => link.textContent);
		expect(links.slice(0, 2)).toEqual(["Cửa hàng", "Thương hiệu"]);
	});

	it("leaves Nhân viên out of the sub-navigation while the membership loads or could not be read, and for a login that is not a member", () => {
		for (const membership of [
			{ status: "pending", data: undefined },
			{ status: "error", data: undefined },
			{ status: "success", data: null },
		]) {
			current.membership = membership;
			const { unmount } = renderSettings("/cai-dat/cua-hang");
			expect(screen.queryByRole("link", { name: "Nhân viên" })).toBeNull();
			unmount();
		}
	});

	it("opens Nhân viên inside the settings layout for a manager", () => {
		current.membership = {
			status: "success",
			data: { role: "manager", storeIds: null },
		};
		renderSettings("/cai-dat/nhan-vien");
		expect(
			screen.getByRole("heading", { level: 2, name: "Nhân viên" }),
		).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Nhân viên" })).toHaveAttribute(
			"aria-current",
			"page",
		);
	});

	it("makes each page's lazy component once, so a move between two built pages can finish", () => {
		const thresholds = settingsPageOf("bao-cao");
		const roles = settingsPageOf("phan-loai");
		const holidays = settingsPageOf("ngay-le");
		const alerts = settingsPageOf("canh-bao");
		if (
			thresholds === null ||
			roles === null ||
			holidays === null ||
			alerts === null
		) {
			throw new Error("a settings page is missing");
		}
		expect(loadedPageOf(thresholds)).toBe(loadedPageOf(thresholds));
		expect(loadedPageOf(roles)).toBe(loadedPageOf(roles));
		expect(loadedPageOf(holidays)).toBe(loadedPageOf(holidays));
		expect(loadedPageOf(roles)).not.toBe(loadedPageOf(thresholds));
		expect(loadedPageOf(alerts)).not.toBeNull();
		expect(loadedPageOf(alerts)).toBe(loadedPageOf(alerts));
	});

	it("shows the catch-up line on every settings page while days are pending, with no action for a member who may not refresh", () => {
		current.pendingDays = 198;
		renderSettings("/cai-dat/canh-bao");
		const banner = screen.getByTestId("catch-up-banner");
		expect(banner).toHaveTextContent("còn 198 ngày");
		expect(banner).toHaveTextContent("Chủ hoặc quản lý có thể cập nhật ngay.");
		expect(screen.queryByTestId("catch-up-action")).toBeNull();
		expect(
			banner.compareDocumentPosition(screen.getByTestId("settings-nav")) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});
});
