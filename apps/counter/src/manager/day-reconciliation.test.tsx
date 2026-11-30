import { I18nProvider } from "@fnb/zalo-mini/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import type { DayReconciliation } from "../shift/api";
import { Reconciliation } from "./shifts-page";

// counter:component/day-reconciliation (review fix 7, ADR-079): "Đối soát ngày" shows the day's app orders rung up on
// iPOS apart from the app's revenue: waiting for iPOS (count and total), matched (count and the iPOS net), the money
// collected for iPOS (never in the drawer), and a note that they are iPOS's sales; a day without them reads as before
// (regression); the drawer's match is the server's, untouched by them.

const state = vi.hoisted(() => ({
	day: null as unknown,
	calls: [] as string[],
}));

vi.mock("../lib/session", () => ({
	useSession: () => ({
		client: {
			rpc: async (fn: string) => {
				state.calls.push(fn);
				if (fn === "manager_day_reconciliation")
					return { data: state.day, error: null };
				return { data: { counts: { open: 0 }, items: [] }, error: null };
			},
		},
	}),
}));
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: "s", name: "Cửa hàng mẫu A" } }),
}));

function dayOf(overrides: Partial<DayReconciliation> = {}): DayReconciliation {
	return {
		store_id: "s",
		business_date: "2026-11-30",
		revenue: 500_000,
		by_method: { cash: 300_000, card: 200_000 },
		online_confirmed: 0,
		card: 200_000,
		cash: {
			invoiced: 300_000,
			expected: 300_000,
			counted: 300_000,
			difference: 0,
		},
		shifts_open: 0,
		shifts_awaiting_confirmation: 0,
		paid_not_completed: 0,
		cash_refund_owed: 0,
		cancelled_cash: 0,
		difference: 0,
		matched: true,
		...overrides,
	};
}

function show(day: DayReconciliation) {
	state.day = day;
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<I18nProvider language="vi" catalogs={catalogs}>
				<MemoryRouter>
					<Reconciliation date="2026-11-30" />
				</MemoryRouter>
			</I18nProvider>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	state.day = null;
	state.calls = [];
});
afterEach(cleanup);

describe("the day's app orders rung up on iPOS", () => {
	it("are shown apart: waiting for iPOS, matched and the money collected for iPOS", async () => {
		show(
			dayOf({
				till_bill: {
					completed: 5,
					waiting_ipos: { count: 2, total: 58_000 },
					linked: { count: 3, net: 87_000 },
					collected_for_ipos: 145_000,
				},
			}),
		);
		const block = await screen.findByTestId("reconciliation-till");
		// each amount is read with its word for screen readers ("58.000 đồng")
		expect(
			screen.getByTestId("reconciliation-till-waiting").closest("p"),
		).toHaveTextContent("Đơn ứng dụng · chờ iPOS · 2 đơn58.000đ");
		expect(
			screen.getByTestId("reconciliation-till-linked").closest("p"),
		).toHaveTextContent("Đơn ứng dụng · đã khớp iPOS · 3 đơn87.000đ");
		expect(
			screen.getByTestId("reconciliation-till-collected").closest("p"),
		).toHaveTextContent("Thu cho bill iPOS (không vào két)145.000đ");
		expect(block.textContent).toContain(
			"Đơn ứng dụng bấm trên iPOS là doanh thu của iPOS: không cộng vào đối soát này.",
		);
		// the app's revenue and the drawer's match are the server's, never these orders'
		expect(screen.getByTestId("reconciliation-revenue")).toHaveTextContent(
			"500.000đ",
		);
		expect(screen.getByTestId("reconciliation-status")).toHaveTextContent(
			"Khớp",
		);
	});

	it("leaves out the money line when none was collected", async () => {
		show(
			dayOf({
				till_bill: {
					completed: 1,
					waiting_ipos: { count: 1, total: 29_000 },
					linked: { count: 0, net: 0 },
					collected_for_ipos: 0,
				},
			}),
		);
		await screen.findByTestId("reconciliation-till");
		expect(screen.queryByTestId("reconciliation-till-collected")).toBeNull();
	});

	it("reads a day without them as before (regression)", async () => {
		show(
			dayOf({
				till_bill: {
					completed: 0,
					waiting_ipos: { count: 0, total: 0 },
					linked: { count: 0, net: 0 },
					collected_for_ipos: 0,
				},
			}),
		);
		await screen.findByTestId("reconciliation");
		expect(screen.queryByTestId("reconciliation-till")).toBeNull();
	});
});
