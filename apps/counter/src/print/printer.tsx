import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useMemo,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { useBrandName } from "../lib/brand-name";
import { useStore } from "../lib/store";
import type { Order } from "../orders/types";
import type { TableBill } from "../tables/table-bill";
import { type Ticket, TicketView, tableBillTicketOf, ticketOf } from "./ticket";

/**
 * The printer seam (ADR-066): the app prints a ticket through a TicketPrinter. v1 is the browser's print dialog with an
 * 80 mm print style sheet; an ESC/POS printer over WebUSB or Web Bluetooth is a second implementation later, fed the
 * same Ticket model (lines of text with sizes), so no screen changes when it comes.
 */
export interface TicketPrinter {
	readonly kind: "browser" | "escpos";
	print(ticket: Ticket): Promise<void>;
}

/**
 * "Tự in phiếu khi nhận đơn": a switch of THIS device, kept in the browser's storage, because a printer belongs to a
 * device and not to a person or a store. Off until somebody turns it on: a print dialog nobody asked for would stop a
 * phone's work. A browser that refuses its storage (private mode) keeps the switch for the visit only.
 */
export const AUTO_PRINT_KEY = "counter:auto-print";

export function readAutoPrint(): boolean {
	try {
		return window.localStorage.getItem(AUTO_PRINT_KEY) === "1";
	} catch {
		return false;
	}
}

function writeAutoPrint(on: boolean): void {
	try {
		if (on) window.localStorage.setItem(AUTO_PRINT_KEY, "1");
		else window.localStorage.removeItem(AUTO_PRINT_KEY);
	} catch {
		// the switch still holds for this visit
	}
}

interface PrinterValue {
	print(order: Order): Promise<void>;
	/** whether this device prints the ticket of an order by itself when somebody here takes the order on */
	readonly auto: boolean;
	setAuto(on: boolean): void;
	/** "In hoá đơn bàn": one bill for the chosen rounds of a table */
	printTableBill(bill: TableBill, chosen: readonly string[]): Promise<void>;
	readonly kind: TicketPrinter["kind"];
}

const PrinterContext = createContext<PrinterValue | null>(null);

export function PrinterProvider({
	children,
}: {
	readonly children: ReactNode;
}) {
	const { t } = useI18n();
	const { store } = useStore();
	const brand = useBrandName();
	const [ticket, setTicket] = useState<Ticket | null>(null);
	const [auto, setAutoState] = useState(readAutoPrint);
	const setAuto = useCallback((on: boolean) => {
		writeAutoPrint(on);
		setAutoState(on);
	}, []);
	const browser = useMemo<TicketPrinter>(
		() => ({
			kind: "browser",
			async print(next) {
				setTicket(next);
				// let React draw the ticket before the dialog opens; only the ticket prints while the class is on
				await new Promise((resolve) => setTimeout(resolve, 50));
				document.body.classList.add("printing-ticket");
				const done = () => document.body.classList.remove("printing-ticket");
				window.addEventListener("afterprint", done, { once: true });
				window.print();
				// a print dialog that blocks returns after printing; one that does not fires afterprint
				setTimeout(done, 1_000);
			},
		}),
		[],
	);
	const value = useMemo<PrinterValue>(
		() => ({
			kind: browser.kind,
			auto,
			setAuto,
			print: (order) =>
				browser.print(
					ticketOf(
						order,
						{
							brand,
							store: store.name,
							printedAt: new Date(),
						},
						t,
					),
				),
			printTableBill: (bill, chosen) =>
				browser.print(
					tableBillTicketOf(
						bill,
						chosen,
						{ brand, store: store.name, printedAt: new Date() },
						t,
					),
				),
		}),
		[browser, brand, store.name, t, auto, setAuto],
	);
	return (
		<PrinterContext.Provider value={value}>
			{children}
			{ticket === null
				? null
				: createPortal(<TicketView ticket={ticket} />, document.body)}
		</PrinterContext.Provider>
	);
}

/**
 * The print of an order somebody on this device has just taken on ("Bắt đầu"): its ticket, for whoever makes it, and
 * only while this device's switch is on. A device that only watches the queue prints nothing, so one order gives one
 * such ticket; an order keyed in here waits for the same tap, so it prints then and not twice (the ticket printed
 * after a payment at the counter is the guest's and is not this one). A screen shown without a printer does nothing.
 */
export function usePrintTakenOn(): (order: Order) => void {
	const value = useContext(PrinterContext);
	return useCallback(
		(order: Order) => {
			if (value?.auto === true) void value.print(order);
		},
		[value],
	);
}

export function usePrinter(): PrinterValue {
	const value = useContext(PrinterContext);
	if (value === null) throw new Error("usePrinter needs a PrinterProvider");
	return value;
}
