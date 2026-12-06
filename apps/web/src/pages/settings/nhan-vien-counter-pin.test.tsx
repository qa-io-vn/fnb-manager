import { DemoSettingsStore } from "@fnb/demo-analytics";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { createDemoSettingsSource } from "../../settings/demo-settings-source";
import type { Membership, SettingsSource } from "../../settings/source";
import { CounterPinRefusal } from "../../settings/staff/counter-pin";
import { createDemoStaffSource } from "../../settings/staff/demo-staff-source";
import type { StaffSettingsSource } from "../../settings/staff/source";
import NhanVienPage from "./nhan-vien-page";

/** ADR-087: the counter's email and PIN sign-in on the staff page, set, reset and removed by a manager. */

const TENANT = {
	id: "33333333-3333-4333-8333-333333333333",
	name: "Quán mẫu",
	currencyCode: "VND",
	timeZone: "Asia/Ho_Chi_Minh",
	countryCode: "VN",
};

const OWNER: Membership = { role: "owner", storeIds: null };

const current = vi.hoisted(() => ({
	state: { status: "loading" } as unknown,
}));

vi.mock("../../state/tenant-scope", () => ({
	useReadyTenantScope: () => ({ tenant: TENANT, stores: [] }),
}));

vi.mock("../../settings/settings-source-context", () => ({
	useSettingsSourceState: () => current.state,
	useRetrySettingsSource: () => () => undefined,
}));

vi.mock("../../settings/catch-up/catch-up-context", () => ({
	useCatchUpRunner: () => ({
		running: false,
		problem: null,
		completed: false,
		start: () => undefined,
		abort: () => undefined,
		dismiss: () => undefined,
	}),
}));

function renderPage(staff: Partial<StaffSettingsSource> = {}) {
	const store = new DemoSettingsStore();
	const source: SettingsSource = {
		...createDemoSettingsSource(store),
		membership: async () => OWNER,
	};
	const staffSource: StaffSettingsSource = {
		...createDemoStaffSource(store),
		...staff,
	};
	current.state = { status: "ready", source, staff: staffSource };
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<MemoryRouter>
			<I18nProvider language="vi" onLanguageChange={() => undefined}>
				<QueryClientProvider client={client}>
					<NhanVienPage />
				</QueryClientProvider>
			</I18nProvider>
		</MemoryRouter>,
	);
	return staffSource;
}

async function rowOf(name: string) {
	await screen.findByTestId("staff-roster-list");
	return waitFor(() => {
		const row = screen
			.getAllByTestId("staff-row")
			.find(
				(candidate) =>
					within(candidate).getByTestId("staff-name").textContent === name,
			);
		if (row === undefined) throw new Error(`no row for ${name}`);
		return row;
	});
}

async function pinOf(name: string) {
	const row = await rowOf(name);
	return waitFor(() => within(row).getByTestId("counter-pin"));
}

describe("the counter sign-in on the Nhân viên page", () => {
	it("sets an email and PIN for a person, never shows the PIN back, then resets and removes it", async () => {
		const user = userEvent.setup();
		const source = renderPage();
		const panel = await pinOf("Nhân viên 1");
		expect(within(panel).getByTestId("counter-pin-none")).toHaveTextContent(
			"Chưa có email và mã PIN đăng nhập quầy.",
		);
		await user.click(
			within(panel).getByRole("button", {
				name: "Đặt email và mã PIN đăng nhập quầy cho Nhân viên 1",
			}),
		);
		const form = within(panel).getByTestId("counter-pin-form");
		await user.type(
			within(form).getByTestId("counter-pin-form-email"),
			" Staff.One@Example.com ",
		);
		await user.type(within(form).getByTestId("counter-pin-form-pin"), "4807");
		await user.type(
			within(form).getByTestId("counter-pin-form-confirm"),
			"4807",
		);
		await user.click(within(form).getByTestId("counter-pin-form-save"));
		await waitFor(() =>
			expect(within(panel).getByTestId("counter-pin-done")).toHaveTextContent(
				"Đã lưu. Báo cho người này email và mã PIN để đăng nhập quầy.",
			),
		);
		expect(within(panel).queryByTestId("counter-pin-form")).toBeNull();
		await waitFor(() =>
			expect(within(panel).getByTestId("counter-pin-email")).toHaveTextContent(
				/^Đăng nhập quầy: staff\.one@example\.com · đặt mã PIN ngày \d\d\/\d\d\/\d{4}$/,
			),
		);
		expect(panel.textContent).not.toContain("4807");
		const pins = await source.counterPins(TENANT.id);
		expect(pins).toHaveLength(1);
		expect(JSON.stringify(pins)).not.toContain("4807");

		await user.click(
			within(panel).getByRole("button", {
				name: "Đặt lại mã PIN đăng nhập quầy của Nhân viên 1",
			}),
		);
		const again = within(panel).getByTestId("counter-pin-form");
		expect(within(again).getByTestId("counter-pin-form-email")).toHaveValue(
			"staff.one@example.com",
		);
		expect(within(again).getByTestId("counter-pin-form-pin")).toHaveValue("");
		await user.type(within(again).getByTestId("counter-pin-form-pin"), "2580");
		await user.type(
			within(again).getByTestId("counter-pin-form-confirm"),
			"2580",
		);
		await user.click(within(again).getByTestId("counter-pin-form-save"));
		await waitFor(() =>
			expect(within(panel).getByTestId("counter-pin-done")).toHaveTextContent(
				"Đã đặt lại mã PIN. Mã cũ không dùng được nữa.",
			),
		);

		await user.click(
			within(panel).getByRole("button", {
				name: "Bỏ đăng nhập quầy bằng mã PIN của Nhân viên 1",
			}),
		);
		await waitFor(() =>
			expect(within(panel).getByTestId("counter-pin-done")).toHaveTextContent(
				"Đã bỏ đăng nhập bằng mã PIN.",
			),
		);
		await waitFor(() =>
			expect(within(panel).getByTestId("counter-pin-none")).toBeInTheDocument(),
		);
	});

	it("checks the form before sending: email, the PIN's shape and simplicity, and the second PIN", async () => {
		const user = userEvent.setup();
		const setCounterPin = vi.fn();
		renderPage({ setCounterPin });
		const panel = await pinOf("Nhân viên 1");
		await user.click(within(panel).getByTestId("counter-pin-open"));
		const form = within(panel).getByTestId("counter-pin-form");
		const pin = within(form).getByTestId("counter-pin-form-pin");
		expect(pin).toHaveAttribute("type", "password");
		expect(pin).toHaveAttribute("inputmode", "numeric");
		expect(pin).toHaveAttribute("maxlength", "6");
		expect(pin).toHaveAttribute("autocomplete", "new-password");
		await user.click(within(form).getByTestId("counter-pin-form-save"));
		expect(
			within(form).getByTestId("counter-pin-form-email-problem"),
		).toHaveTextContent("Nhập email đăng nhập.");
		expect(
			within(form).getByTestId("counter-pin-form-pin-problem"),
		).toHaveTextContent("Mã PIN gồm 4 đến 6 chữ số.");
		await user.type(
			within(form).getByTestId("counter-pin-form-email"),
			"not-an-email",
		);
		await user.type(pin, "480");
		expect(
			within(form).getByTestId("counter-pin-form-email-problem"),
		).toHaveTextContent("Email chưa đúng dạng");
		expect(
			within(form).getByTestId("counter-pin-form-pin-problem"),
		).toBeInTheDocument();
		await user.clear(within(form).getByTestId("counter-pin-form-email"));
		await user.type(
			within(form).getByTestId("counter-pin-form-email"),
			"a@example.com",
		);
		await user.clear(pin);
		await user.type(pin, "1234");
		expect(
			within(form).getByTestId("counter-pin-form-pin-problem"),
		).toHaveTextContent("Mã PIN quá dễ đoán");
		await user.clear(pin);
		await user.type(pin, "4807");
		await user.type(
			within(form).getByTestId("counter-pin-form-confirm"),
			"4806",
		);
		expect(
			within(form).getByTestId("counter-pin-form-confirm-problem"),
		).toHaveTextContent("Hai lần nhập mã PIN không giống nhau.");
		await user.click(within(form).getByTestId("counter-pin-form-save"));
		expect(setCounterPin).not.toHaveBeenCalled();
		await user.click(within(form).getByTestId("counter-pin-form-cancel"));
		expect(within(panel).queryByTestId("counter-pin-form")).toBeNull();
	});

	it("names the database's refusals and keeps the form open", async () => {
		const user = userEvent.setup();
		renderPage({
			setCounterPin: async () => {
				throw new CounterPinRefusal("email_taken");
			},
		});
		const panel = await pinOf("Nhân viên 1");
		await user.click(within(panel).getByTestId("counter-pin-open"));
		const form = within(panel).getByTestId("counter-pin-form");
		await user.type(
			within(form).getByTestId("counter-pin-form-email"),
			"a@example.com",
		);
		await user.type(within(form).getByTestId("counter-pin-form-pin"), "4807");
		await user.type(
			within(form).getByTestId("counter-pin-form-confirm"),
			"4807",
		);
		await user.click(within(form).getByTestId("counter-pin-form-save"));
		await waitFor(() =>
			expect(
				within(form).getByTestId("counter-pin-form-error"),
			).toHaveTextContent(
				"Email này đã là email đăng nhập của người khác trong doanh nghiệp.",
			),
		);
		expect(within(panel).getByTestId("counter-pin-form")).toBeInTheDocument();
	});

	it("offers no PIN on a deactivated person's row", async () => {
		renderPage();
		await pinOf("Nhân viên 1");
		const out = await rowOf("Nhân viên 3");
		expect(within(out).queryByTestId("counter-pin")).toBeNull();
	});

	it("lets the owner set their own email and PIN, the bootstrap of a shop without a Zalo App", async () => {
		const user = userEvent.setup();
		const source = renderPage();
		const mine = await screen.findByTestId("my-counter-pin");
		await waitFor(() =>
			expect(within(mine).getByTestId("counter-pin-none")).toHaveTextContent(
				"Bạn chưa có email và mã PIN đăng nhập quầy.",
			),
		);
		await user.click(within(mine).getByTestId("my-counter-pin-open"));
		const form = within(mine).getByTestId("my-counter-pin-form");
		await user.type(
			within(form).getByTestId("my-counter-pin-form-email"),
			"owner@example.com",
		);
		await user.type(
			within(form).getByTestId("my-counter-pin-form-pin"),
			"52817",
		);
		await user.type(
			within(form).getByTestId("my-counter-pin-form-confirm"),
			"52817",
		);
		await user.click(within(form).getByTestId("my-counter-pin-form-save"));
		await waitFor(() =>
			expect(
				within(mine).getByTestId("my-counter-pin-done"),
			).toBeInTheDocument(),
		);
		await waitFor(() =>
			expect(within(mine).getByTestId("counter-pin-email")).toHaveTextContent(
				"owner@example.com",
			),
		);
		expect(await source.myCounterPin(TENANT.id)).toMatchObject({
			own: true,
			email: "owner@example.com",
		});
	});
});
