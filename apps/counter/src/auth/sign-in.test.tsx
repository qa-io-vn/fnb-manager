import { I18nProvider } from "@fnb/zalo-mini/i18n";
import type { Language } from "@fnb/zalo-mini/i18n/translate";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import type { Blocked } from "../lib/session";
import { LoginError, type SignInMethods } from "../lib/zalo-login";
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
const session = vi.hoisted(() => ({
	methods: { zalo: true, pin: true } as SignInMethods,
	signInWithPin: vi.fn(async (_email: string, _pin: string) => undefined),
	asked: vi.fn(),
	// one function for every render, as the real session gives until its state changes
	signInMethods: async () => {
		session.asked();
		return session.methods;
	},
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
		signInWithPin: session.signInWithPin,
		signInMethods: session.signInMethods,
		pair: async () => undefined,
		signOut: async () => undefined,
	}),
}));

beforeEach(() => {
	build.title = { vi: "Quán Mẫu Một", en: "Sample Shop One" };
	session.methods = { zalo: true, pin: true };
	session.signInWithPin.mockReset();
	session.asked.mockReset();
	session.signInWithPin.mockResolvedValue(undefined);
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

	it("keeps the lead, the button and an error of the last attempt (regression)", async () => {
		show(<SignInScreen error="network" />);
		expect(await screen.findByTestId("sign-in-zalo")).toHaveTextContent(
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

// counter:component/blocked-notice: the notice's body is the Markdown the owner wrote on the management site, whose
// hint names ##, - and **; the screen draws it (notice-body.tsx, whose own tests hold the subset and the injection
// classes) and never shows the marks.
// - equivalence partitioning: a body with marks, a body of plain lines (every notice published before this);
// - error guessing (security): a body with a script and an image is text, and the title is text as before.
describe("the staff notice's body on the blocked screen", () => {
	const blocked = (body_markdown: string, title = NOTICE.title) =>
		({
			status: "notice_required",
			notice: { ...NOTICE, title, body_markdown },
		}) as Blocked;

	it("draws the Markdown the management site's hint asks for, without its marks", () => {
		show(
			<BlockedScreen
				answer={blocked(
					"## Quy định\n\nGiữ **bí mật** thông tin khách.\n\n- Đăng xuất khi hết ca\n- Không dùng chung mã PIN",
				)}
			/>,
		);
		const body = screen.getByTestId("notice-body");
		// under the notice's title (the section's h2), which stays the only h2
		expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
		expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(
			NOTICE.title,
		);
		expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent(
			"Quy định",
		);
		expect(body.querySelector("strong")).toHaveTextContent("bí mật");
		expect(body.querySelectorAll("ul > li")).toHaveLength(2);
		expect(body.textContent).not.toMatch(/[#*]|(^|\n)- /);
		expect(screen.getByTestId("blocked")).not.toHaveTextContent("##");
		expect(screen.getByTestId("blocked")).not.toHaveTextContent("**");
	});

	it("draws a notice of plain lines line for line, as before (regression)", () => {
		show(
			<BlockedScreen answer={blocked("Dòng một.\nDòng hai.\n\nĐoạn hai.")} />,
		);
		const body = screen.getByTestId("notice-body");
		const paragraphs = body.querySelectorAll("p");
		expect(paragraphs).toHaveLength(2);
		expect(paragraphs[0]?.querySelectorAll("br")).toHaveLength(1);
		expect(body).toHaveTextContent("Dòng một.Dòng hai.Đoạn hai.");
	});

	it("draws markup in the body and in the title as text, and the agreement still works", () => {
		const markup =
			'<script>document.title = "x"</script><img src=x onerror=alert(1)>';
		show(
			<BlockedScreen
				answer={blocked(`${markup}\n\n[bấm](javascript:alert\`1\`)`, markup)}
			/>,
		);
		const box = screen.getByTestId("blocked");
		expect(box.querySelector("script, img, a")).toBeNull();
		expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(markup);
		expect(screen.getByTestId("notice-body")).toHaveTextContent(markup);
		expect(screen.getByTestId("notice-body")).toHaveTextContent("bấm");
		expect(document.title).not.toBe("x");
		expect(screen.getByTestId("pair-submit")).toBeDisabled();
		fireEvent.click(screen.getByTestId("notice-accept"));
		expect(screen.getByTestId("pair-submit")).toBeEnabled();
	});
});

// counter:component/sign-in-pin (ADR-087): decision table of the methods the counter offers (Zalo and PIN, PIN only,
// Zalo only) x the lead and the controls shown; boundary values of the PIN (3, 4, 6 digits; a seventh digit and a
// letter are not typed); equivalence of the email (empty, malformed, well formed); state transitions of the form
// (idle -> checking -> refused with the PIN cleared, locked with the minutes, not in the brand); security: the PIN
// field is a password field and is never echoed.
describe("the email and PIN sign-in", () => {
	function fill(email: string, pin: string) {
		fireEvent.change(screen.getByTestId("pin-email"), {
			target: { value: email },
		});
		fireEvent.change(screen.getByTestId("pin-code"), {
			target: { value: pin },
		});
	}

	it("offers the PIN form and Zalo when the brand has a Zalo App", async () => {
		show(<SignInScreen />);
		expect(await screen.findByTestId("pin-form")).toBeInTheDocument();
		expect(screen.getByTestId("sign-in-zalo")).toBeInTheDocument();
		expect(
			screen.getByText(
				/email và mã PIN quản lý đã cấp, hoặc bằng tài khoản Zalo/,
			),
		).toBeInTheDocument();
	});

	it("asks nothing after a refused return from Zalo (CSRF: a forged return sends nothing) and offers both", async () => {
		session.methods = { zalo: false, pin: true };
		show(<SignInScreen error="state_mismatch" />);
		expect(await screen.findByTestId("pin-form")).toBeInTheDocument();
		expect(screen.getByTestId("sign-in-zalo")).toBeInTheDocument();
		expect(session.asked).not.toHaveBeenCalled();
	});

	it("asks the function which sign-ins there are when the screen opens", async () => {
		show(<SignInScreen />);
		await screen.findByTestId("pin-form");
		expect(session.asked).toHaveBeenCalledTimes(1);
	});

	it("offers only the PIN form in a shop without a Zalo App", async () => {
		session.methods = { zalo: false, pin: true };
		show(<SignInScreen />);
		expect(await screen.findByTestId("pin-form")).toBeInTheDocument();
		expect(screen.queryByTestId("sign-in-zalo")).toBeNull();
		expect(
			screen.getByText(/Đăng nhập bằng email và mã PIN quản lý đã cấp cho bạn/),
		).toBeInTheDocument();
		expect(document.body).not.toHaveTextContent("Zalo");
	});

	it("offers only Zalo when the build says so (the lead as before)", async () => {
		session.methods = { zalo: true, pin: false };
		show(<SignInScreen />);
		expect(await screen.findByTestId("sign-in-zalo")).toBeInTheDocument();
		expect(screen.queryByTestId("pin-form")).toBeNull();
		expect(
			screen.getByText(/Đăng nhập bằng tài khoản Zalo đã được chủ quán thêm/),
		).toBeInTheDocument();
	});

	it("types the PIN as a password field of six characters at most, with the numeric keyboard", async () => {
		show(<SignInScreen />);
		const field = await screen.findByTestId("pin-code");
		expect(field).toHaveAttribute("type", "password");
		expect(field).toHaveAttribute("autocomplete", "current-password");
		expect(field).toHaveAttribute("maxlength", "6");
		expect(field).toHaveAttribute("inputmode", "numeric");
	});

	it.each([
		["3 digits", "135", true],
		["4 digits", "1357", false],
		["6 digits", "135792", false],
	])(
		"the button with a PIN of %s is disabled: %s",
		async (_label, pin, disabled) => {
			show(<SignInScreen />);
			await screen.findByTestId("pin-form");
			fill("staff@example.com", pin);
			if (disabled) expect(screen.getByTestId("pin-submit")).toBeDisabled();
			else expect(screen.getByTestId("pin-submit")).toBeEnabled();
		},
	);

	it("waits for an email before the button works", async () => {
		show(<SignInScreen />);
		await screen.findByTestId("pin-form");
		fill("", "1357");
		expect(screen.getByTestId("pin-submit")).toBeDisabled();
	});

	it("refuses a malformed email on the screen, without asking", async () => {
		show(<SignInScreen />);
		await screen.findByTestId("pin-form");
		fill("staff.example.com", "1357");
		fireEvent.click(screen.getByTestId("pin-submit"));
		expect(await screen.findByTestId("sign-in-error")).toHaveTextContent(
			"Nhập email và mã PIN gồm 4 đến 6 chữ số.",
		);
		expect(session.signInWithPin).not.toHaveBeenCalled();
	});

	it("sends the email and the PIN", async () => {
		show(<SignInScreen />);
		await screen.findByTestId("pin-form");
		fill("Staff@Example.com", "1357");
		fireEvent.click(screen.getByTestId("pin-submit"));
		await waitFor(() =>
			expect(session.signInWithPin).toHaveBeenCalledWith(
				"Staff@Example.com",
				"1357",
			),
		);
	});

	it("says a wrong email or PIN plainly, the same for both, and clears the PIN", async () => {
		session.signInWithPin.mockRejectedValue(new LoginError("pin_refused"));
		show(<SignInScreen />);
		await screen.findByTestId("pin-form");
		fill("staff@example.com", "1357");
		fireEvent.click(screen.getByTestId("pin-submit"));
		expect(await screen.findByTestId("sign-in-error")).toHaveTextContent(
			"Email hoặc mã PIN không đúng.",
		);
		expect(screen.getByTestId("pin-code")).toHaveValue("");
		expect(document.body).not.toHaveTextContent("1357");
	});

	it("says how long a lock lasts, in minutes", async () => {
		session.signInWithPin.mockRejectedValue(new LoginError("pin_locked", 840));
		show(<SignInScreen />);
		await screen.findByTestId("pin-form");
		fill("staff@example.com", "1357");
		fireEvent.click(screen.getByTestId("pin-submit"));
		expect(await screen.findByTestId("sign-in-error")).toHaveTextContent(
			"Thử lại sau 14 phút",
		);
	});

	it("names a person of none of this counter's stores", async () => {
		session.signInWithPin.mockRejectedValue(new LoginError("not_in_brand"));
		show(<SignInScreen />, "en");
		await screen.findByTestId("pin-form");
		fill("staff@example.com", "1357");
		fireEvent.click(screen.getByTestId("pin-submit"));
		expect(await screen.findByTestId("sign-in-error")).toHaveTextContent(
			"This account works at none of this counter's stores.",
		);
	});

	it("asks a person signing in with a PIN only to accept the staff notice", () => {
		show(
			<BlockedScreen
				answer={{ status: "notice_required", notice: NOTICE } as Blocked}
			/>,
		);
		expect(screen.queryByTestId("pairing-code")).toBeNull();
		expect(screen.getByTestId("notice-accept")).toBeInTheDocument();
		expect(screen.getByTestId("pair-submit")).toBeDisabled();
		fireEvent.click(screen.getByTestId("notice-accept"));
		expect(screen.getByTestId("pair-submit")).toBeEnabled();
	});
});
