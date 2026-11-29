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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import type { Feedback, FeedbackList } from "./feedback";
import { FeedbackPage } from "./feedback-page";

// counter:component/feedback-page (Quản lý → Góp ý, C18 from the counter; ADR-076):
// - the list: the new first with their mark (a dot and words for screen readers), the answered under Đã trả lời;
// - state transitions: opening a new feedback records the reading once (manager_read_feedback) and the answer names
//   the version the reading answered; a feedback already read or answered is opened without a call; an answer sent
//   shows the answer; a stale version (conflict) shows the feedback as it is now and says so;
// - boundary values of the answer box (500 characters sendable, 501 not) with its counter;
// - error guessing (security): a customer's text with markup is shown as text, never as markup.

const STORE = "11111111-0000-4000-8000-00000000000a";
const MARKUP = '<img src=x onerror="alert(1)">';
const NEW_ID = "44444444-0000-4000-8000-000000000001";
const READ_ID = "44444444-0000-4000-8000-000000000002";
const DONE_ID = "44444444-0000-4000-8000-000000000003";

const state = vi.hoisted(() => ({
	list: null as unknown,
	answer: null as unknown,
	calls: [] as { fn: string; args: Record<string, unknown> }[],
	toasts: [] as string[],
}));

function feedback(overrides: Partial<Feedback>): Feedback {
	return {
		id: NEW_ID,
		store: "mau-a",
		status: "new",
		text: "Ly hơi ngọt",
		rating: null,
		order_no: null,
		order_id: null,
		created_at: "2026-11-29T03:00:00Z",
		read_at: null,
		read_by_name: null,
		answer: null,
		answered_at: null,
		answered_by_name: null,
		version: 1,
		...overrides,
	};
}

vi.mock("../lib/session", () => ({
	useSession: () => ({
		client: {
			rpc: async (fn: string, args: Record<string, unknown>) => {
				state.calls.push({ fn, args });
				if (fn === "manager_feedback") return { data: state.list, error: null };
				if (fn === "manager_read_feedback") {
					const list = state.list as FeedbackList;
					const item = list.feedback.find(
						(entry) => entry.id === args.p_feedback,
					);
					return {
						data: {
							state: "read",
							changed: true,
							feedback: {
								...item,
								status: "read",
								version: (item?.version ?? 0) + 1,
								read_at: "2026-11-29T05:00:00Z",
								read_by_name: "Quản lý mẫu",
							},
						},
						error: null,
					};
				}
				if (fn === "manager_answer_feedback")
					return { data: state.answer, error: null };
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

function list(): FeedbackList {
	return {
		feedback: [
			feedback({
				id: DONE_ID,
				status: "answered",
				text: "Nhạc to quá",
				created_at: "2026-11-29T04:00:00Z",
				read_at: "2026-11-29T04:10:00Z",
				answer: "Cảm ơn bạn, các em đã vặn nhỏ.",
				answered_at: "2026-11-29T04:10:00Z",
				answered_by_name: "Quản lý mẫu",
				version: 2,
			}),
			feedback({
				id: READ_ID,
				status: "read",
				text: "Bàn hơi nóng",
				created_at: "2026-11-29T02:00:00Z",
				read_at: "2026-11-29T02:30:00Z",
				version: 2,
			}),
			feedback({
				id: NEW_ID,
				text: `Ly hơi ngọt\n${MARKUP}`,
				rating: 4,
				order_no: "#007",
			}),
		],
		new: 1,
		open: 2,
	};
}

function show() {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<I18nProvider language="vi" catalogs={catalogs}>
				<FeedbackPage />
			</I18nProvider>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	state.list = list();
	state.answer = null;
	state.calls = [];
	state.toasts = [];
});

afterEach(() => {
	cleanup();
});

describe("Quản lý → Góp ý", () => {
	it("lists the new first, marked and counted, and keeps the answered apart", async () => {
		show();
		const rows = await screen.findAllByTestId("feedback-row");
		expect(rows.map((row) => row.getAttribute("data-status"))).toEqual([
			"new",
			"read",
		]);
		expect(
			within(rows[0] as HTMLElement).getByTestId("feedback-unread"),
		).toHaveTextContent("chưa đọc");
		expect(rows[0]).toHaveTextContent("Về đơn #007");
		expect(rows[0]).toHaveTextContent("Chấm 4/5");
		expect(screen.getByTestId("feedback-new")).toHaveTextContent("1 góp ý mới");
		fireEvent.click(screen.getByRole("button", { name: "Đã trả lời · 1" }));
		const done = await screen.findAllByTestId("feedback-row");
		expect(done.map((row) => row.getAttribute("data-status"))).toEqual([
			"answered",
		]);
	});

	it("shows a customer's text with markup as text (security)", async () => {
		show();
		const rows = await screen.findAllByTestId("feedback-row");
		expect(
			within(rows[0] as HTMLElement).getByTestId("feedback-text").textContent,
		).toBe(`Ly hơi ngọt\n${MARKUP}`);
		fireEvent.click(rows[0] as HTMLElement);
		const dialog = await screen.findByTestId("feedback-dialog");
		expect(
			within(dialog).getByTestId("feedback-dialog-text"),
		).toHaveTextContent(MARKUP);
		expect(document.querySelector("img")).toBeNull();
	});

	it("records the reading once on opening a new feedback and answers with the version it read", async () => {
		state.answer = {
			state: "answered",
			refusal: null,
			retry_at: null,
			feedback: feedback({
				status: "answered",
				answer: "Cảm ơn bạn, các em giảm đường.",
				answered_at: "2026-11-29T05:01:00Z",
				answered_by_name: "Quản lý mẫu",
				read_at: "2026-11-29T05:00:00Z",
				version: 3,
			}),
		};
		show();
		const rows = await screen.findAllByTestId("feedback-row");
		fireEvent.click(rows[0] as HTMLElement);
		const dialog = await screen.findByTestId("feedback-dialog");
		await waitFor(() =>
			expect(
				within(dialog).getByTestId("feedback-dialog-status"),
			).toHaveTextContent("Đã đọc"),
		);
		expect(
			state.calls.filter((call) => call.fn === "manager_read_feedback"),
		).toEqual([{ fn: "manager_read_feedback", args: { p_feedback: NEW_ID } }]);
		const box = within(dialog).getByLabelText("Trả lời khách");
		fireEvent.change(box, {
			target: { value: "Cảm ơn bạn, các em giảm đường." },
		});
		fireEvent.click(within(dialog).getByTestId("feedback-answer-send"));
		expect(
			await within(dialog).findByTestId("feedback-answer-text"),
		).toHaveTextContent("Cảm ơn bạn, các em giảm đường.");
		expect(within(dialog).getByTestId("feedback-answer-by")).toHaveTextContent(
			"Quản lý mẫu trả lời lúc",
		);
		expect(
			state.calls.find((call) => call.fn === "manager_answer_feedback")?.args,
		).toEqual({
			p_feedback: NEW_ID,
			p_answer: "Cảm ơn bạn, các em giảm đường.",
			p_expected_version: 2,
		});
		expect(state.toasts).toEqual(["Đã gửi trả lời."]);
		expect(
			state.calls.filter((call) => call.fn === "manager_read_feedback"),
		).toHaveLength(1);
	});

	it("opens a feedback already read without recording anything", async () => {
		show();
		const rows = await screen.findAllByTestId("feedback-row");
		fireEvent.click(rows[1] as HTMLElement);
		await screen.findByTestId("feedback-dialog");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(
			state.calls.some((call) => call.fn === "manager_read_feedback"),
		).toBe(false);
	});

	it("takes 500 characters and refuses 501 before any call, with the counter", async () => {
		show();
		const rows = await screen.findAllByTestId("feedback-row");
		fireEvent.click(rows[1] as HTMLElement);
		const dialog = await screen.findByTestId("feedback-dialog");
		const box = within(dialog).getByLabelText("Trả lời khách");
		const send = within(dialog).getByTestId("feedback-answer-send");
		expect(send).toBeDisabled();
		fireEvent.change(box, { target: { value: "ơ".repeat(500) } });
		expect(
			within(dialog).getByTestId("feedback-answer-count"),
		).toHaveTextContent("500/500");
		expect(send).toBeEnabled();
		expect(box).toHaveAttribute("aria-invalid", "false");
		fireEvent.change(box, { target: { value: "ơ".repeat(501) } });
		expect(
			within(dialog).getByTestId("feedback-answer-count"),
		).toHaveTextContent("501/500");
		expect(send).toBeDisabled();
		expect(box).toHaveAttribute("aria-invalid", "true");
		expect(box).toHaveAccessibleDescription(/Câu trả lời tối đa 500 ký tự/);
		expect(dialog).toHaveTextContent("Câu trả lời tối đa 500 ký tự.");
	});

	it("says a conflict and shows the feedback as it is now", async () => {
		state.answer = {
			state: "conflict",
			refusal: null,
			retry_at: null,
			feedback: feedback({
				id: READ_ID,
				status: "answered",
				text: "Bàn hơi nóng",
				answer: "Các em đã bật quạt.",
				answered_at: "2026-11-29T05:00:00Z",
				answered_by_name: "Chủ quán mẫu",
				version: 3,
			}),
		};
		show();
		const rows = await screen.findAllByTestId("feedback-row");
		fireEvent.click(rows[1] as HTMLElement);
		const dialog = await screen.findByTestId("feedback-dialog");
		fireEvent.change(within(dialog).getByLabelText("Trả lời khách"), {
			target: { value: "Cảm ơn bạn" },
		});
		fireEvent.click(within(dialog).getByTestId("feedback-answer-send"));
		expect(
			await within(dialog).findByTestId("feedback-failure"),
		).toHaveTextContent("Góp ý này vừa có người mở hoặc trả lời.");
		expect(
			within(dialog).getByTestId("feedback-answer-text"),
		).toHaveTextContent("Các em đã bật quạt.");
		expect(within(dialog).queryByLabelText("Trả lời khách")).toBeNull();
	});
});
