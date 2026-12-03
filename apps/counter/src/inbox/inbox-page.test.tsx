import { I18nProvider } from "@fnb/zalo-mini/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import type { BoardState } from "../orders/board-model";
import { boardOf, orderOf } from "../test/board-fixture";
import type { Announcement } from "./inbox";
import { INBOX_PATH, InboxPage } from "./inbox-page";

// counter:component/inbox-page (S10, #339):
// - decision table of the role: a manager's inbox holds the requests, a staff member's never asks for them;
// - state transitions of an announcement: unread, opened (the receipt written once, the dot gone), closed and opened
//   again (no second receipt); a receipt that fails keeps it unread and says so;
// - the filters as the address keeps them (?loai=), with the unread count on each chip and the later note on Kho and
//   Nhân sự; the empty state; a feed that failed is said, the board's items still shown;
// - security: an announcement's title and body with markup are shown as text, never as HTML.

const state = vi.hoisted(() => ({
	board: null as BoardState | null,
	announcements: [] as Announcement[],
	feedFails: false,
	readFails: false,
	calls: [] as { fn: string; args: Record<string, unknown> }[],
}));

vi.mock("../orders/board-context", () => ({
	useBoard: () => ({ state: state.board }),
}));
vi.mock("../lib/store", () => ({
	useStore: () => ({ store: { id: "s1", name: "Cửa hàng mẫu A" } }),
}));
vi.mock("../lib/session", () => ({
	useSession: () => ({
		client: {
			rpc: async (fn: string, args: Record<string, unknown>) => {
				state.calls.push({ fn, args });
				if (fn === "announcement_feed") {
					return state.feedFails
						? { data: null, error: { code: "42501", message: "refused" } }
						: { data: state.announcements, error: null };
				}
				if (fn === "mark_announcement_read") {
					return state.readFails
						? { data: null, error: { code: "", message: "Failed to fetch" } }
						: { data: { state: "read" }, error: null };
				}
				if (fn === "manager_requests") {
					return {
						data: {
							requests: [
								{
									id: "r1",
									kind: "booking",
									status: "new",
									channel: "app",
									party_size: 2,
									requested_for: "2026-11-28T12:00:00Z",
									subject: null,
									note: null,
									created_at: "2026-11-28T02:00:00Z",
									answered_at: null,
									answer_message: null,
									version: 1,
									contact_name: "Khách Mẫu",
									contact_phone: null,
									answer_due_at: null,
									overdue: false,
									read_at: null,
								},
							],
							new: 1,
							unread: 1,
							overdue: 0,
						},
						error: null,
					};
				}
				return { data: null, error: { code: "42883", message: "unknown" } };
			},
		},
	}),
}));

function note(overrides: Partial<Announcement> = {}): Announcement {
	return {
		announcement_id: "a1",
		title: "Họp đầu tuần",
		body: "Nội dung mẫu",
		pinned: false,
		published_at: "2026-11-28T01:00:00Z",
		expires_at: null,
		read_at: null,
		...overrides,
	};
}

function Where() {
	const location = useLocation();
	return <p data-testid="where">{`${location.pathname}${location.search}`}</p>;
}

function show(manager: boolean, entry = INBOX_PATH) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<I18nProvider language="vi" catalogs={catalogs}>
				<MemoryRouter initialEntries={[entry]}>
					<Routes>
						<Route
							path={INBOX_PATH}
							element={<InboxPage manager={manager} />}
						/>
						<Route path="*" element={<Where />} />
					</Routes>
					<Where />
				</MemoryRouter>
			</I18nProvider>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	state.board = boardOf([orderOf("o1", "accepted")], {
		calls: [
			{
				id: "c1",
				table_id: "t",
				label: "Bàn 3",
				area: null,
				called_at: "2026-11-28T03:01:00Z",
			},
		],
	});
	state.announcements = [note()];
	state.feedFails = false;
	state.readFails = false;
	state.calls = [];
});
afterEach(cleanup);

async function rows() {
	await waitFor(() =>
		expect(screen.getAllByTestId("inbox-row").length).toBeGreaterThan(0),
	);
	return screen.getAllByTestId("inbox-row");
}

describe("who sees what", () => {
	it("shows a manager the orders, the call, the request and the announcement", async () => {
		show(true);
		await waitFor(() =>
			expect(screen.getAllByTestId("inbox-row")).toHaveLength(4),
		);
		const kinds = screen
			.getAllByTestId("inbox-row")
			.map((row) => row.dataset.kind);
		expect(kinds.sort()).toEqual(["announcement", "call", "order", "request"]);
		expect(screen.getByText("Bàn 3 gọi nhân viên")).toBeInTheDocument();
	});

	it("never asks for the requests for staff", async () => {
		show(false);
		await waitFor(() =>
			expect(screen.getAllByTestId("inbox-row")).toHaveLength(3),
		);
		expect(state.calls.map((call) => call.fn)).not.toContain(
			"manager_requests",
		);
		expect(
			state.calls.find((call) => call.fn === "announcement_feed")?.args,
		).toEqual({
			p_store_id: "s1",
			p_include_expired: false,
		});
	});
});

describe("an announcement", () => {
	it("is marked read once when first opened, and its dot goes", async () => {
		show(false);
		await rows();
		const row = screen
			.getAllByTestId("inbox-row")
			.find((element) => element.dataset.kind === "announcement");
		if (row === undefined) throw new Error("no announcement row");
		expect(row.dataset.unread).toBe("true");
		fireEvent.click(row);
		await waitFor(() =>
			expect(screen.getByTestId("announcement-body")).toHaveTextContent(
				"Nội dung mẫu",
			),
		);
		await waitFor(() =>
			expect(
				screen
					.getAllByTestId("inbox-row")
					.find((element) => element.dataset.kind === "announcement")?.dataset
					.unread,
			).toBe("false"),
		);
		const again = screen
			.getAllByTestId("inbox-row")
			.find((element) => element.dataset.kind === "announcement");
		if (again === undefined) throw new Error("no announcement row");
		fireEvent.click(again);
		fireEvent.click(again);
		const reads = state.calls.filter(
			(call) => call.fn === "mark_announcement_read",
		);
		expect(reads).toEqual([
			{ fn: "mark_announcement_read", args: { p_announcement_id: "a1" } },
		]);
	});

	it("stays unread and says so when the receipt cannot be saved", async () => {
		state.readFails = true;
		show(false);
		await rows();
		const row = screen
			.getAllByTestId("inbox-row")
			.find((element) => element.dataset.kind === "announcement");
		if (row === undefined) throw new Error("no announcement row");
		fireEvent.click(row);
		expect(
			await screen.findByTestId("announcement-read-failed"),
		).toBeInTheDocument();
		expect(row.dataset.unread).toBe("true");
	});

	it("shows markup in its title and body as text (security)", async () => {
		state.announcements = [
			note({ title: "<b>Tiêu đề</b>", body: "<img src=x onerror=alert(1)>" }),
		];
		show(false);
		await rows();
		expect(screen.getByText("<b>Tiêu đề</b>")).toBeInTheDocument();
		const row = screen
			.getAllByTestId("inbox-row")
			.find((element) => element.dataset.kind === "announcement");
		if (row === undefined) throw new Error("no announcement row");
		fireEvent.click(row);
		const body = await screen.findByTestId("announcement-body");
		expect(body.textContent).toBe("<img src=x onerror=alert(1)>");
		expect(body.querySelector("img")).toBeNull();
	});
});

describe("the filters", () => {
	it("counts the unread on each chip and keeps the filter in the address", async () => {
		show(true);
		await rows();
		const chips = within(screen.getByTestId("inbox-filters"));
		expect(
			chips.getByRole("button", { name: /Tất cả · 4/ }),
		).toBeInTheDocument();
		expect(
			chips.getByRole("button", { name: /Đơn hàng · 3/ }),
		).toBeInTheDocument();
		expect(
			chips.getByRole("button", { name: /Nhân sự · 1/ }),
		).toBeInTheDocument();
		fireEvent.click(chips.getByRole("button", { name: /Nhân sự/ }));
		await waitFor(() =>
			expect(screen.getAllByTestId("where").at(-1)).toHaveTextContent(
				`${INBOX_PATH}?loai=people`,
			),
		);
		expect(
			screen.getAllByTestId("inbox-row").map((row) => row.dataset.kind),
		).toEqual(["announcement"]);
		expect(screen.getByTestId("inbox-later")).toHaveTextContent("Đổi ca");
	});

	it("opens Kho from the address with the later note and the empty state", async () => {
		show(true, `${INBOX_PATH}?loai=stock`);
		expect(await screen.findByTestId("inbox-empty")).toBeInTheDocument();
		expect(screen.getByTestId("inbox-later")).toHaveTextContent("hàng sắp hết");
	});

	it("says when the announcements could not load and still shows the board's items", async () => {
		state.feedFails = true;
		show(false);
		expect(
			await screen.findByTestId("inbox-announcements-failed"),
		).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.getAllByTestId("inbox-row")).toHaveLength(2),
		);
	});

	it("opens an order from its row", async () => {
		show(false);
		const order = (await rows()).find((row) => row.dataset.kind === "order");
		if (order === undefined) throw new Error("no order row");
		fireEvent.click(order);
		await waitFor(() =>
			expect(screen.getAllByTestId("where").at(-1)).toHaveTextContent(
				"/don/o1",
			),
		);
	});
});
