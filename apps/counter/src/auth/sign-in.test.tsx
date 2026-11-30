import { I18nProvider } from "@fnb/zalo-mini/i18n";
import type { Language } from "@fnb/zalo-mini/i18n/translate";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import type { Blocked } from "../lib/session";
import { BlockedScreen, SignInScreen } from "./sign-in";

// counter:component/sign-in (the heading of the sign-in screen and of the blocked screen):
// - decision table of the heading: the build has a title (a brand file or the synthetic configuration) or none (the
//   neutral build of the public deploy) x vi or en: a titled build reads "<name> · Nội bộ" under its kicker; an untitled
//   one reads a line without any brand and leaves the kicker out (the line already says "Quầy");
// - boundary values of the title: empty, spaces only (both are none), one character, a long name;
// - error guessing (security): a title with markup is drawn as text; no placeholder is left in the heading;
// - regression: the button, the lead and an error of the last attempt are where they were in both builds, and the
//   blocked screen (another person's first sight of the counter) carries the same heading.

const build = vi.hoisted(() => ({
	title: { vi: "Quán Mẫu Một", en: "Sample Shop One" },
}));
vi.mock("virtual:counter-config", () => ({
	default: {
		brand: "brand-1",
		get title() {
			return build.title;
		},
		theme: null,
		copy: null,
	},
}));
vi.mock("../lib/session", () => ({
	useSession: () => ({
		signIn: async () => undefined,
		pair: async () => undefined,
		signOut: async () => undefined,
	}),
}));

beforeEach(() => {
	build.title = { vi: "Quán Mẫu Một", en: "Sample Shop One" };
});
afterEach(cleanup);

function show(node: React.ReactNode, language: Language = "vi") {
	render(
		<I18nProvider language={language} catalogs={catalogs}>
			{node}
		</I18nProvider>,
	);
}

const BLOCKED: Blocked = {
	status: "unpaired",
	ticket: "synthetic-ticket",
} as Blocked;

describe("the heading of a build that has a title", () => {
	it("names the brand under the kicker, in Vietnamese", () => {
		show(<SignInScreen />);
		expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
			"Quán Mẫu Một · Nội bộ",
		);
		expect(screen.getByText("Quầy")).toBeInTheDocument();
	});

	it("names the brand in English with the English title", () => {
		show(<SignInScreen />, "en");
		expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
			"Sample Shop One · Staff",
		);
		expect(screen.getByText("Counter")).toBeInTheDocument();
	});

	it("draws a title with markup as text", () => {
		build.title = { vi: "<img src=x onerror=alert(1)>", en: "x" };
		show(<SignInScreen />);
		const heading = screen.getByRole("heading", { level: 1 });
		expect(heading).toHaveTextContent("<img src=x onerror=alert(1)> · Nội bộ");
		expect(heading.querySelector("img")).toBeNull();
	});

	it("names a brand of one character, and a long name whole", () => {
		build.title = { vi: "X", en: "X" };
		show(<SignInScreen />);
		expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
			"X · Nội bộ",
		);
		cleanup();
		const long = "Đ".repeat(80);
		build.title = { vi: long, en: long };
		show(<SignInScreen />);
		expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
			`${long} · Nội bộ`,
		);
	});
});

describe("the heading of a build without a title (the neutral build)", () => {
	beforeEach(() => {
		build.title = { vi: "", en: "" };
	});

	it("reads a line without a brand, in Vietnamese, and leaves the kicker out", () => {
		show(<SignInScreen />);
		expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
			"Quầy · Nội bộ",
		);
		expect(document.body).not.toHaveTextContent("Quán Mẫu");
		// the line says "Quầy" itself: no second "Quầy" above it
		expect(screen.getAllByText(/Quầy/)).toHaveLength(1);
	});

	it("reads it in English too", () => {
		show(<SignInScreen />, "en");
		expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
			"Counter · Staff",
		);
		expect(screen.getAllByText(/Counter/)).toHaveLength(1);
	});

	it("treats a title of spaces only as no title", () => {
		build.title = { vi: "   ", en: " " };
		show(<SignInScreen />);
		expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
			"Quầy · Nội bộ",
		);
	});

	it("leaves no placeholder, no dot without a name and no brand in the heading", () => {
		show(<SignInScreen />);
		const text = screen.getByRole("heading", { level: 1 }).textContent ?? "";
		expect(text).not.toMatch(/[{}]|undefined|null/);
		expect(text.startsWith("·")).toBe(false);
	});

	it("keeps the lead, the button and an error of the last attempt (regression)", () => {
		show(<SignInScreen error="network" />);
		expect(screen.getByTestId("sign-in-zalo")).toHaveTextContent(
			"Đăng nhập bằng Zalo",
		);
		expect(screen.getByTestId("sign-in-error")).toHaveTextContent(
			"Không có mạng",
		);
		expect(
			screen.getByText(/Dành cho nhân viên và quản lý/),
		).toBeInTheDocument();
	});

	it("gives the blocked screen the same heading", () => {
		show(<BlockedScreen answer={BLOCKED} />);
		expect(screen.getByTestId("blocked")).toBeInTheDocument();
		expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
			"Quầy · Nội bộ",
		);
		expect(document.body).not.toHaveTextContent("Quán Mẫu");
	});
});

// counter:component/blocked (deep dive B20): decision table of the answer (unpaired or notice_required) x a published
// notice or none x the reason given. Without a notice nobody can pair: the screen says the shop has published none and
// that the owner publishes it in Cài đặt → Pháp lý, and shows no code field and no submit (the old screen asked for a
// code, then answered "the notice was just updated", a dead end). With a notice the pairing works as before.
const NOTICE = {
	version: "notice-1",
	title: "Thông báo cho nhân viên (bản thử)",
	body_markdown: "Văn bản thử.",
	published_at: "2026-11-01T00:00:00+00:00",
};

describe("the blocked screen without a published staff notice", () => {
	it.each([
		["unpaired", undefined],
		["unpaired", "notice_outdated"],
		["unpaired", "code_refused"],
		["notice_required", undefined],
	] as const)(
		"%s (%s): says who publishes it and where, with no code field and no submit",
		(status, reason) => {
			show(
				<BlockedScreen
					answer={
						{
							status,
							ticket: "synthetic-ticket",
							...(reason === undefined ? {} : { reason }),
							contact: "Hỏi quản lý tại quầy.",
						} as Blocked
					}
				/>,
			);
			const box = screen.getByTestId("blocked-no-notice");
			expect(box).toHaveTextContent(
				"Cửa hàng chưa công bố thông báo cho nhân viên",
			);
			expect(box).toHaveTextContent("Cài đặt → Pháp lý");
			expect(screen.queryByTestId("pairing-code")).not.toBeInTheDocument();
			expect(screen.queryByTestId("pair-submit")).not.toBeInTheDocument();
			expect(screen.queryByTestId("blocked-reason")).not.toBeInTheDocument();
			expect(document.body).not.toHaveTextContent(
				"Thông báo vừa được cập nhật",
			);
			expect(screen.getByText("Hỏi quản lý tại quầy.")).toBeInTheDocument();
			expect(screen.getByTestId("blocked-back")).toBeInTheDocument();
		},
	);

	it("speaks English too", () => {
		show(<BlockedScreen answer={BLOCKED} />, "en");
		expect(screen.getByTestId("blocked-no-notice")).toHaveTextContent(
			"Settings → Legal",
		);
	});
});

describe("the blocked screen with a published staff notice (regression)", () => {
	it("asks for the code and the agreement before pairing", () => {
		show(<BlockedScreen answer={{ ...BLOCKED, notice: NOTICE } as Blocked} />);
		expect(screen.queryByTestId("blocked-no-notice")).not.toBeInTheDocument();
		const submit = screen.getByTestId("pair-submit");
		expect(submit).toBeDisabled();
		fireEvent.change(screen.getByTestId("pairing-code"), {
			target: { value: "48a2913" },
		});
		expect(screen.getByTestId("pairing-code")).toHaveValue("482913");
		expect(submit).toBeDisabled();
		fireEvent.click(screen.getByTestId("notice-accept"));
		expect(submit).toBeEnabled();
	});

	it("asks a person on the roster only for the agreement", () => {
		show(
			<BlockedScreen
				answer={
					{
						status: "notice_required",
						ticket: "synthetic-ticket",
						notice: NOTICE,
					} as Blocked
				}
			/>,
		);
		expect(screen.queryByTestId("pairing-code")).not.toBeInTheDocument();
		expect(screen.getByTestId("pair-submit")).toBeDisabled();
		fireEvent.click(screen.getByTestId("notice-accept"));
		expect(screen.getByTestId("pair-submit")).toBeEnabled();
	});
});
