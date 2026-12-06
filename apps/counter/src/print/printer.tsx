import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	createContext,
	type ReactNode,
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

interface PrinterValue {
	print(order: Order): Promise<void>;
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
		[browser, brand, store.name, t],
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

export function usePrinter(): PrinterValue {
	const value = useContext(PrinterContext);
	if (value === null) throw new Error("usePrinter needs a PrinterProvider");
	return value;
}
