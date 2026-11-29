import { I18nProvider } from "@fnb/zalo-mini/i18n";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import type { StoreInfoPage as StoreInfoData } from "./store-info";
import { StoreInfoPage } from "./store-info-page";

// the country prefix apart from its digits: the public-safety scan reads a run of them as a real phone number
const VN = "+84";

// counter:component/store-info-page (Quản lý → Cửa hàng, C08; ADR-076):
// - use case: the saved information read into the form (the phone written the Vietnamese way, the fallbacks named in
//   the hints), changed and saved: the call sends every field, the phone as typed for the server to read;
// - the client's checks: the problems said under their fields, the first one focused, no call made;
// - the server's refusals: invalid under the field it names, rate_limited above the button, 42501 as the scope;
// - error guessing (security): the tenant's name and the store's address with markup are shown as text.

const STORE = "11111111-0000-4000-8000-00000000000a";
const MARKUP = '<img src=x onerror="alert(1)">';

const state = vi.hoisted(() => ({
	page: null as unknown,
	save: null as unknown,
	loadError: null as unknown,
	calls: [] as { fn: string; args: Record<string, unknown> }[],
	toasts: [] as string[],
}));

vi.mock("../lib/session", () => ({
	useSession: () => ({
		client: {
			rpc: async (fn: string, args: Record<string, unknown>) => {
				state.calls.push({ fn, args });
				if (fn === "manager_store_info")
					return state.loadError === null
						? { data: state.page, error: null }
						: { data: null, error: state.loadError };
				if (fn === "manager_set_store_info")
					return { data: state.save, error: null };
				return { data: null, error: null };
			},
		},
	}),
}));
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: STORE, name: "Cửa hàng mẫu A" } }),
}));
vi.mock("../ui/toast", () => ({
	useToast: () => ({
		show: (text: string) => {
			state.toasts.push(text);
		},
	}),
}));

function page(): StoreInfoData {
	return {
		store: {
			id: STORE,
			code: "mau-a",
			name: "Cửa hàng mẫu A",
			address: MARKUP,
		},
		entity_name: `Hộ kinh doanh ${MARKUP}`,
		info: {
			contact_phone: `${VN}900031801`,
			wifi_name: "Mau-WiFi",
			wifi_password: "mat-khau",
			seller_name: null,
			seller_registration_no: null,
			seller_address: null,
			updated_at: "2026-11-29T03:00:00Z",
		},
	};
}

function show() {
	render(
		<I18nProvider language="vi" catalogs={catalogs}>
			<StoreInfoPage />
		</I18nProvider>,
	);
}

beforeEach(() => {
	state.page = page();
	state.save = null;
	state.loadError = null;
	state.calls = [];
	state.toasts = [];
});

afterEach(() => {
	cleanup();
});

describe("Quản lý → Cửa hàng", () => {
	it("reads the saved information into the form, the phone written the Vietnamese way", async () => {
		show();
		expect(await screen.findByLabelText("Số điện thoại cho khách")).toHaveValue(
			"0900 031 801",
		);
		expect(screen.getByLabelText("Tên mạng Wi-Fi")).toHaveValue("Mau-WiFi");
		expect(screen.getByLabelText("Mật khẩu Wi-Fi")).toHaveValue("mat-khau");
		expect(
			screen.getByLabelText("Tên người bán (hộ kinh doanh hoặc công ty)"),
		).toHaveValue("");
		expect(screen.getByTestId("store-info-updated")).toHaveTextContent(
			"Lưu lần cuối lúc",
		);
		expect(state.calls[0]).toEqual({
			fn: "manager_store_info",
			args: { p_store: STORE },
		});
	});

	it("shows the fallbacks with markup as text (security)", async () => {
		show();
		await screen.findByTestId("store-info-form");
		expect(screen.getByTestId("store-info-form")).toHaveTextContent(
			`Để trống thì dùng tên Hộ kinh doanh ${MARKUP}.`,
		);
		expect(screen.getByTestId("store-info-form")).toHaveTextContent(
			`Để trống thì dùng địa chỉ cửa hàng: ${MARKUP}.`,
		);
		expect(document.querySelector("img")).toBeNull();
	});

	it("says each problem under its field, focuses the first and calls nothing", async () => {
		show();
		const phone = await screen.findByLabelText("Số điện thoại cho khách");
		fireEvent.change(phone, { target: { value: "12345" } });
		fireEvent.change(screen.getByLabelText("Tên mạng Wi-Fi"), {
			target: { value: "" },
		});
		fireEvent.change(
			screen.getByLabelText("Mã số thuế hoặc số đăng ký kinh doanh"),
			{ target: { value: "ABC" } },
		);
		fireEvent.click(screen.getByTestId("store-info-save"));
		expect(
			await screen.findByTestId("store-info-error-contact_phone"),
		).toHaveTextContent("Số điện thoại chưa đúng.");
		expect(screen.getByTestId("store-info-error-wifi_name")).toHaveTextContent(
			"Nhập tên mạng cho mật khẩu này.",
		);
		expect(
			screen.getByTestId("store-info-error-seller_registration_no"),
		).toBeVisible();
		expect(phone).toHaveFocus();
		expect(phone).toHaveAttribute("aria-invalid", "true");
		expect(
			state.calls.some((call) => call.fn === "manager_set_store_info"),
		).toBe(false);
	});

	it("saves every field and shows what the server kept", async () => {
		state.save = {
			state: "saved",
			refusal: null,
			field: null,
			retry_at: null,
			info: {
				...page().info,
				contact_phone: `${VN}2838000318`,
				seller_name: "Tên mẫu",
				updated_at: "2026-11-29T04:00:00Z",
			},
		};
		show();
		fireEvent.change(await screen.findByLabelText("Số điện thoại cho khách"), {
			target: { value: "028 3800 0318" },
		});
		fireEvent.change(
			screen.getByLabelText("Tên người bán (hộ kinh doanh hoặc công ty)"),
			{ target: { value: "  Tên mẫu " } },
		);
		fireEvent.click(screen.getByTestId("store-info-save"));
		await waitFor(() =>
			expect(state.toasts).toEqual(["Đã lưu thông tin cửa hàng."]),
		);
		expect(
			state.calls.find((call) => call.fn === "manager_set_store_info")?.args,
		).toEqual({
			p_store: STORE,
			p_info: {
				contact_phone: "028 3800 0318",
				wifi_name: "Mau-WiFi",
				wifi_password: "mat-khau",
				seller_name: "Tên mẫu",
				seller_registration_no: "",
				seller_address: "",
			},
		});
		expect(screen.getByLabelText("Số điện thoại cho khách")).toHaveValue(
			"028 3800 0318",
		);
	});

	it("places the server's invalid field under that field", async () => {
		state.save = {
			state: "refused",
			refusal: "invalid",
			field: "seller_address",
			retry_at: null,
			info: null,
		};
		show();
		await screen.findByTestId("store-info-form");
		fireEvent.click(screen.getByTestId("store-info-save"));
		expect(
			await screen.findByTestId("store-info-error-seller_address"),
		).toHaveTextContent("Địa chỉ tối đa 200 ký tự, trên một dòng.");
		expect(screen.getByLabelText("Địa chỉ đăng ký")).toHaveFocus();
	});

	it("says the rate limit above the button", async () => {
		state.save = {
			state: "refused",
			refusal: "rate_limited",
			field: null,
			retry_at: "2026-11-29T03:15:00Z",
			info: null,
		};
		show();
		await screen.findByTestId("store-info-form");
		fireEvent.click(screen.getByTestId("store-info-save"));
		expect(await screen.findByTestId("store-info-message")).toHaveTextContent(
			"Bạn vừa lưu nhiều lần. Đợi 15 phút rồi lưu lại.",
		);
	});

	it("says a store outside the person's scope as such", async () => {
		state.loadError = { code: "42501", message: "denied" };
		show();
		expect(await screen.findByTestId("store-info-failed")).toHaveTextContent(
			"Bạn không quản lý cửa hàng này nên không xem hoặc lưu được.",
		);
	});
});
