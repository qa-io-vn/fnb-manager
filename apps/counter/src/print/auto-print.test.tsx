import { I18nProvider } from "@fnb/zalo-mini/i18n";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import { orderOf } from "../test/board-fixture";
import { AutoPrintItem } from "./auto-print-item";
import {
	AUTO_PRINT_KEY,
	PrinterProvider,
	readAutoPrint,
	usePrintTakenOn,
} from "./printer";

// counter:component/auto-print ("Tự in phiếu khi nhận đơn"). Test design (ISTQB):
// - state transitions of the device's switch: off (the start) → on → off, each kept in the browser's storage and read
//   back by a new visit;
// - decision table: switch off / on × an order taken on → nothing / one print of that order's ticket;
// - boundary: a stored value that is not "1" (another app's, a hand edit) is off, never on by accident;
// - error guessing: a browser that refuses its storage keeps working and the switch still holds for the visit; a
//   screen shown without a printer does nothing;
// - accessibility: the switch is a checkbox item whose state is in words as well as in aria-checked.

vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: "s1", name: "Cửa hàng mẫu" } }),
}));
vi.mock("../lib/brand-name", () => ({ useBrandName: () => "Quán mẫu" }));

const order = orderOf("o1", "preparing", { display_no: "#007" });

function TakeOn() {
	const printTakenOn = usePrintTakenOn();
	return (
		<button type="button" onClick={() => printTakenOn(order)}>
			take on
		</button>
	);
}

function show() {
	return render(
		<I18nProvider language="vi" catalogs={catalogs}>
			<PrinterProvider>
				<div role="menu">
					<AutoPrintItem />
				</div>
				<TakeOn />
			</PrinterProvider>
		</I18nProvider>,
	);
}

const item = () => screen.getByTestId("auto-print");
const words = () => screen.getByTestId("auto-print-state").textContent;

beforeEach(() => {
	window.localStorage.clear();
	vi.useFakeTimers();
	window.print = vi.fn();
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("the device's switch", () => {
	it("starts off, in words and for assistive technology", () => {
		show();
		expect(item()).toHaveAttribute("role", "menuitemcheckbox");
		expect(item()).toHaveAttribute("aria-checked", "false");
		expect(item()).toHaveTextContent("Tự in phiếu khi nhận đơn");
		expect(words()).toBe("Tắt");
		expect(readAutoPrint()).toBe(false);
	});

	it("turns on and off at a tap and keeps each state for the next visit", () => {
		show();
		fireEvent.click(item());
		expect(item()).toHaveAttribute("aria-checked", "true");
		expect(words()).toBe("Bật");
		expect(window.localStorage.getItem(AUTO_PRINT_KEY)).toBe("1");
		cleanup();
		show();
		expect(item()).toHaveAttribute("aria-checked", "true");
		fireEvent.click(item());
		expect(words()).toBe("Tắt");
		expect(window.localStorage.getItem(AUTO_PRINT_KEY)).toBeNull();
		cleanup();
		show();
		expect(item()).toHaveAttribute("aria-checked", "false");
	});

	it("reads any stored value but its own as off", () => {
		for (const stored of ["0", "true", "on", "", " 1", "11"]) {
			window.localStorage.setItem(AUTO_PRINT_KEY, stored);
			expect(readAutoPrint(), JSON.stringify(stored)).toBe(false);
		}
		window.localStorage.setItem(AUTO_PRINT_KEY, "1");
		expect(readAutoPrint()).toBe(true);
	});

	it("still works for the visit when the browser refuses its storage", () => {
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("denied");
		});
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("denied");
		});
		show();
		expect(words()).toBe("Tắt");
		fireEvent.click(item());
		expect(words()).toBe("Bật");
	});
});

describe("an order taken on at this device", () => {
	it("prints nothing while the switch is off", async () => {
		show();
		fireEvent.click(screen.getByText("take on"));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(200);
		});
		expect(window.print).not.toHaveBeenCalled();
		expect(screen.queryByTestId("print-ticket-view")).not.toBeInTheDocument();
	});

	it("prints that order's ticket once while the switch is on", async () => {
		show();
		fireEvent.click(item());
		fireEvent.click(screen.getByText("take on"));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(200);
		});
		expect(window.print).toHaveBeenCalledTimes(1);
		expect(screen.getByTestId("print-ticket-view")).toHaveTextContent("#007");
	});

	it("does nothing on a screen shown without a printer", () => {
		render(<TakeOn />);
		expect(() => fireEvent.click(screen.getByText("take on"))).not.toThrow();
		expect(window.print).not.toHaveBeenCalled();
	});
});
