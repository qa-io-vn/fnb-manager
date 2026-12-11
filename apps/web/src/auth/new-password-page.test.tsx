import type {
	AuthChangeEvent,
	Session,
	SupabaseClient,
} from "@supabase/supabase-js";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { unusableLink } from "../lib/system-link";
import type { SystemEntry } from "../lib/systems";
import { SystemLinkNotice } from "../shell/system-link-notice";
import { PreferencesProvider } from "../state/preferences";
import { renderWithLanguage } from "../test/render";
import { NewPasswordPage } from "./new-password-page";
import { SessionProvider, useSession } from "./session";
import { RECOVERY_LIMIT_MS } from "./system-sessions";

// A member's first sign-in (ADR-088) uses the password the owner set; the member then replaces it at #/mat-khau-moi
// without any e-mail. ISTQB design: a decision table of the page, {session: none, from a password sign-in, from a
// recovery link} × {current password: right, wrong, empty, the check could not run} × {Auth's answer to the change:
// saved, the project's policy, the same password, anything else}; the boundary of the new password's length (7 and
// 8 characters) and of a recovery's time (just inside and at its limit); state transitions of a recovery (signed
// out → recovering → saved, and recovering → changed in another tab); and the security cases: a session that did
// not come from a recovery link changes nothing without the current password, which Auth checks before the change,
// the session the check replaced is ended, and with two listed systems the form names the system and both the check
// and the new password go to the client of the system the address names and to no other.

const CURRENT = "the-password-the-owner-set";
const LOGIN_OF = (userId: string) => `${userId}@example.test`;

function system(id: string): SystemEntry {
	return {
		id,
		label: `Hệ thống ${id}`,
		url: `https://${id}.supabase.co`,
		publishableKey: `sb_publishable_AbCdEfGh12345678${id}`,
		defaultTenantId: null,
		accent: null,
		legacy: false,
	};
}

type AuthAnswer = {
	error: { code?: string; status?: number } | null;
};

const encode = (value: unknown) =>
	btoa(JSON.stringify(value)).replace(/=+$/, "");
/** An access token as Auth signs it: only its `session_id` is read here (the recovery belongs to one session). */
const tokenOf = (userId: string, sessionId: string) =>
	`${encode({ alg: "HS256" })}.${encode({ sub: userId, session_id: sessionId })}.c2ln`;

function fakeClient(userId: string | null, email?: string | null) {
	let listener: (event: AuthChangeEvent, session: Session | null) => void =
		() => undefined;
	const sessionOf = (id: string, sessionId = "first") =>
		({
			access_token: tokenOf(id, sessionId),
			user: { id, ...(email === null ? {} : { email: email ?? LOGIN_OF(id) }) },
		}) as Session;
	const current = userId ? sessionOf(userId) : null;
	const calls: string[] = [];
	const auth = {
		onAuthStateChange: vi.fn((callback: typeof listener) => {
			listener = callback;
			return { data: { subscription: { unsubscribe: () => undefined } } };
		}),
		getSession: vi.fn(async () => ({ data: { session: current } })),
		startAutoRefresh: vi.fn(async () => undefined),
		stopAutoRefresh: vi.fn(async () => undefined),
		signOut: vi.fn(async () => ({ error: null })),
		exchangeCodeForSession: vi.fn(
			async (
				_code: string,
				_options?: { flowId?: string },
			): Promise<AuthAnswer> => ({
				error: null,
			}),
		),
		signInWithPassword: vi.fn(
			async (credentials: {
				email: string;
				password: string;
			}): Promise<AuthAnswer> => {
				calls.push("signInWithPassword");
				return {
					error:
						credentials.password === CURRENT
							? null
							: { code: "invalid_credentials", status: 400 },
				};
			},
		),
		updateUser: vi.fn(
			async (_changes: {
				password: string;
				current_password?: string;
			}): Promise<AuthAnswer> => {
				calls.push("updateUser");
				return { error: null };
			},
		),
		admin: {
			signOut: vi.fn(async (_token: string, _scope: string) => {
				calls.push("admin.signOut");
				return { data: null, error: null };
			}),
		},
	};
	return {
		client: { auth } as unknown as SupabaseClient,
		auth,
		calls,
		sessionOf,
		/** a session event as auth-js reports it, also the ones another tab of the browser broadcasts */
		emit(event: AuthChangeEvent, id: string, sessionId = "from-link") {
			listener(event, sessionOf(id, sessionId));
		},
		/** the session event of a recovery link whose code was just exchanged */
		recover(id: string) {
			listener("PASSWORD_RECOVERY", sessionOf(id, "from-link"));
		},
	};
}

function Recovering() {
	return (
		<span data-testid="recovering">{String(useSession().recovering)}</span>
	);
}

function renderPage(
	systems: readonly SystemEntry[],
	fakes: Record<string, ReturnType<typeof fakeClient>>,
) {
	return renderWithLanguage(
		<PreferencesProvider>
			<SessionProvider
				systems={systems}
				loadClient={async (entry) => {
					const fake = fakes[entry.id];
					if (!fake) throw new Error("unlisted");
					return fake.client;
				}}
			>
				<SystemLinkNotice />
				<Recovering />
				<MemoryRouter initialEntries={["/mat-khau-moi"]}>
					<NewPasswordPage />
				</MemoryRouter>
			</SessionProvider>
		</PreferencesProvider>,
	);
}

async function typeAndSave(password: string, current: string | null) {
	const field = await screen.findByLabelText("Mật khẩu mới");
	fireEvent.change(field, { target: { value: password } });
	if (current !== null) {
		fireEvent.change(screen.getByLabelText("Mật khẩu hiện tại"), {
			target: { value: current },
		});
	}
	fireEvent.click(screen.getByRole("button", { name: "Lưu mật khẩu" }));
}

/** The page's own refusal under the form (the notice of a link stands outside the form). */
async function refusal(): Promise<HTMLElement> {
	const form = (await screen.findByLabelText("Mật khẩu mới")).closest("form");
	if (form === null) throw new Error("the field stands in no form");
	return waitFor(() => {
		const alert = form.querySelector<HTMLElement>('[role="alert"]');
		if (alert === null) throw new Error("no refusal yet");
		return alert;
	});
}

afterEach(() => {
	vi.restoreAllMocks();
	window.localStorage.clear();
	window.sessionStorage.clear();
	window.history.replaceState(null, "", "/");
	unusableLink.set(false);
});

describe("the new-password page for a member who signed in with a password (no recovery link)", () => {
	it("asks for the current password, lets Auth check it first, and then saves a new one of 8 characters (boundary: the shortest accepted)", async () => {
		const fakes = { p1: fakeClient("a") };
		renderPage([system("p1")], fakes);
		await screen.findByLabelText("Mật khẩu hiện tại");
		// no link was ever open on this form, so it says nothing about one
		expect(screen.queryByTestId("new-password-link-over")).toBeNull();
		await typeAndSave("12345678", CURRENT);
		await screen.findByText("Đã lưu mật khẩu mới.");
		expect(fakes.p1.auth.signInWithPassword).toHaveBeenCalledTimes(1);
		expect(fakes.p1.auth.signInWithPassword).toHaveBeenCalledWith({
			email: LOGIN_OF("a"),
			password: CURRENT,
		});
		expect(fakes.p1.auth.updateUser).toHaveBeenCalledTimes(1);
		expect(fakes.p1.auth.updateUser).toHaveBeenCalledWith({
			password: "12345678",
			current_password: CURRENT,
		});
		// the check comes before the change
		expect(fakes.p1.calls.filter((call) => call !== "admin.signOut")).toEqual([
			"signInWithPassword",
			"updateUser",
		]);
	});

	it("security: a wrong current password changes nothing (decision table: wrong)", async () => {
		const fakes = { p1: fakeClient("a") };
		renderPage([system("p1")], fakes);
		await typeAndSave("a-new-password", "not-the-current-one");
		expect(await refusal()).toHaveTextContent("Mật khẩu hiện tại không đúng.");
		expect(fakes.p1.auth.signInWithPassword).toHaveBeenCalledTimes(1);
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
		expect(fakes.p1.auth.admin.signOut).not.toHaveBeenCalled();
		expect(screen.queryByText("Đã lưu mật khẩu mới.")).toBeNull();
	});

	it("security: an empty current password changes nothing, also where the browser does not hold the form back (error guessing)", async () => {
		const fakes = { p1: fakeClient("a") };
		renderPage([system("p1")], fakes);
		const field = await screen.findByLabelText("Mật khẩu mới");
		fireEvent.change(field, { target: { value: "a-new-password" } });
		const form = field.closest("form");
		if (form === null) throw new Error("the field stands in no form");
		fireEvent.submit(form);
		expect(await refusal()).toHaveTextContent("Mật khẩu hiện tại không đúng.");
		expect(fakes.p1.auth.signInWithPassword).not.toHaveBeenCalled();
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
	});

	// Decision table of the check's answer: only Auth's code for a wrong password blames the password. A 400 of any
	// other code (a captcha, a banned login), a rate limit and an Auth that was not reached all mean "not checked".
	it.each([
		["a 400 that is a failed captcha", { code: "captcha_failed", status: 400 }],
		["a 400 that is a banned login", { code: "user_banned", status: 400 }],
		["a 400 without any code", { status: 400 }],
		["a rate limit", { code: "over_request_rate_limit", status: 429 }],
		["Auth not reached", { status: 0 }],
	])(
		"decision table, the check answered %s: nothing changes and the page does not blame the password",
		async (_name, error) => {
			const fakes = { p1: fakeClient("a") };
			fakes.p1.auth.signInWithPassword.mockResolvedValueOnce({ error });
			renderPage([system("p1")], fakes);
			await typeAndSave("a-new-password", CURRENT);
			expect(await refusal()).toHaveTextContent(
				"Chưa kiểm tra được mật khẩu hiện tại. Hãy thử lại sau ít phút.",
			);
			expect(screen.queryByText("Mật khẩu hiện tại không đúng.")).toBeNull();
			expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
			expect(screen.queryByText("Đã lưu mật khẩu mới.")).toBeNull();
		},
	);

	it.each([
		["no e-mail address at all", null],
		["an empty e-mail address", ""],
	])(
		"equivalence partition, a session with %s: nothing can be checked, so nothing changes and nothing is saved",
		async (_name, email) => {
			const fakes = { p1: fakeClient("a", email) };
			renderPage([system("p1")], fakes);
			await typeAndSave("a-new-password", CURRENT);
			expect(await refusal()).toHaveTextContent(
				"Chưa kiểm tra được mật khẩu hiện tại.",
			);
			expect(fakes.p1.auth.signInWithPassword).not.toHaveBeenCalled();
			expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
			expect(screen.queryByText("Đã lưu mật khẩu mới.")).toBeNull();
		},
	);

	it("refuses a new password of 7 characters without asking Auth anything, and says the length (boundary: the longest refused)", async () => {
		const fakes = { p1: fakeClient("a") };
		renderPage([system("p1")], fakes);
		await typeAndSave("1234567", CURRENT);
		expect(await refusal()).toHaveTextContent(
			"Mật khẩu mới cần ít nhất 8 ký tự.",
		);
		expect(fakes.p1.auth.signInWithPassword).not.toHaveBeenCalled();
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
	});

	// Decision table of Auth's answer to the change itself, the current password being right. The member came
	// without any e-mail, so no message sends them to a link.
	it.each([
		[
			"the project's own password policy",
			{ code: "weak_password", status: 422 },
			"Hệ thống không nhận mật khẩu này: cần dài hơn hoặc thêm loại ký tự khác (chữ hoa, chữ số, ký hiệu).",
		],
		[
			"the password it already has",
			{ code: "same_password", status: 422 },
			"Mật khẩu mới phải khác mật khẩu hiện tại.",
		],
		[
			"a rate limit",
			{ code: "over_request_rate_limit", status: 429 },
			"Không lưu được mật khẩu. Hãy thử lại sau ít phút.",
		],
		[
			"an answer without a code",
			{ status: 500 },
			"Không lưu được mật khẩu. Hãy thử lại sau ít phút.",
		],
	])(
		"decision table, Auth refuses the change with %s: the page says so and never reports it saved",
		async (_name, error, text) => {
			const fakes = { p1: fakeClient("a") };
			fakes.p1.auth.updateUser.mockResolvedValueOnce({ error });
			renderPage([system("p1")], fakes);
			await typeAndSave("a-new-password", CURRENT);
			const alert = await refusal();
			expect(alert).toHaveTextContent(text);
			expect(alert).not.toHaveTextContent("e-mail");
			expect(fakes.p1.auth.updateUser).toHaveBeenCalledTimes(1);
			expect(screen.queryByText("Đã lưu mật khẩu mới.")).toBeNull();
			expect(screen.queryByRole("button", { name: "Vào ứng dụng" })).toBeNull();
		},
	);

	it("security, error guessing: the session the check replaced is ended at Auth, after the check and also when the change is then refused", async () => {
		const fakes = { p1: fakeClient("a") };
		fakes.p1.auth.updateUser.mockResolvedValueOnce({
			error: { code: "weak_password", status: 422 },
		});
		renderPage([system("p1")], fakes);
		await typeAndSave("a-new-password", CURRENT);
		await refusal();
		expect(fakes.p1.auth.admin.signOut).toHaveBeenCalledTimes(1);
		expect(fakes.p1.auth.admin.signOut).toHaveBeenCalledWith(
			fakes.p1.sessionOf("a").access_token,
			"local",
		);
		const order = (mock: { mock: { invocationCallOrder: number[] } }) =>
			mock.mock.invocationCallOrder[0] ?? 0;
		expect(order(fakes.p1.auth.signInWithPassword)).toBeLessThan(
			order(fakes.p1.auth.admin.signOut),
		);
		expect(order(fakes.p1.auth.admin.signOut)).toBeLessThan(
			order(fakes.p1.auth.updateUser),
		);
	});

	it("names no system on the form of a page with one system (equivalence partition: one listed system)", async () => {
		const fakes = { p1: fakeClient("a") };
		renderPage([system("p1")], fakes);
		await screen.findByLabelText("Mật khẩu mới");
		expect(screen.queryByTestId("new-password-system")).toBeNull();
	});

	it("security: with two systems the form names the one whose password it changes, and ?system=p2 sends the check and the new password to p2's client only, although p1 is signed in too", async () => {
		window.history.replaceState(null, "", "/?system=p2");
		const fakes = { p1: fakeClient("a"), p2: fakeClient("b") };
		renderPage([system("p1"), system("p2")], fakes);
		await screen.findByLabelText("Mật khẩu mới");
		const line = screen.getByTestId("new-password-system");
		expect(line).toHaveAttribute("data-system", "p2");
		expect(line).toHaveTextContent(
			"Đổi mật khẩu của Hệ thống p2 (p2.supabase.co).",
		);
		await typeAndSave("a-new-password-of-p2", CURRENT);
		await screen.findByText("Đã lưu mật khẩu mới.");
		expect(fakes.p2.auth.signInWithPassword).toHaveBeenCalledWith({
			email: LOGIN_OF("b"),
			password: CURRENT,
		});
		expect(fakes.p2.auth.updateUser).toHaveBeenCalledWith({
			password: "a-new-password-of-p2",
			current_password: CURRENT,
		});
		expect(fakes.p1.auth.signInWithPassword).not.toHaveBeenCalled();
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
		expect(fakes.p1.auth.admin.signOut).not.toHaveBeenCalled();
		await waitFor(() => expect(window.location.search).toBe(""));
	});

	it("with two systems and no ?system=, the form names the active system (decision table: the saved choice)", async () => {
		const fakes = { p1: fakeClient("a"), p2: fakeClient("b") };
		renderPage([system("p1"), system("p2")], fakes);
		await screen.findByLabelText("Mật khẩu mới");
		expect(screen.getByTestId("new-password-system")).toHaveTextContent(
			"Đổi mật khẩu của Hệ thống p1 (p1.supabase.co).",
		);
	});
});

describe("the new-password page for a visitor who is signed out (decision table: no session × a link or none)", () => {
	it("equivalence partition, a signed-out visit without a link: it offers no form and sends the visitor to the sign-in, not to an e-mail", async () => {
		const fakes = { p1: fakeClient(null) };
		renderPage([system("p1")], fakes);
		expect(
			await screen.findByTestId("new-password-signed-out"),
		).toHaveTextContent(
			"Hãy đăng nhập trước, rồi mở lại trang này để đổi mật khẩu.",
		);
		expect(screen.getByRole("link", { name: "Đăng nhập" })).toHaveAttribute(
			"href",
			"/dang-nhap",
		);
		expect(
			screen.getByRole("link", { name: "Quên mật khẩu?" }),
		).toHaveAttribute("href", "/quen-mat-khau");
		expect(
			screen.queryByText("Liên kết đặt lại không còn hiệu lực.", {
				exact: false,
			}),
		).toBeNull();
		expect(screen.queryByLabelText("Mật khẩu mới")).toBeNull();
		expect(screen.queryByLabelText("Mật khẩu hiện tại")).toBeNull();
		expect(screen.queryByTestId("system-link-unusable")).toBeNull();
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
	});

	it("decision table, a reset code that Auth refuses: it says the link is no longer valid, once on the page and once in the notice", async () => {
		window.history.replaceState(null, "", "/?code=used-code&system=p1");
		const fakes = { p1: fakeClient(null) };
		fakes.p1.auth.exchangeCodeForSession.mockResolvedValueOnce({
			error: { code: "flow_state_not_found", status: 404 },
		});
		renderPage([system("p1")], fakes);
		expect(
			await screen.findByTestId("new-password-signed-out"),
		).toHaveTextContent(
			"Liên kết đặt lại không còn hiệu lực. Hãy yêu cầu liên kết mới.",
		);
		expect(screen.getByTestId("system-link-unusable")).toHaveTextContent(
			"Liên kết vừa mở không dùng được ở đây",
		);
		expect(screen.queryByRole("link", { name: "Đăng nhập" })).toBeNull();
		expect(screen.queryByLabelText("Mật khẩu mới")).toBeNull();
		expect(fakes.p1.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
		expect(fakes.p1.auth.exchangeCodeForSession).toHaveBeenCalledWith(
			"used-code",
		);
	});

	it("after a link that carried a session or Auth's refusal (noted at start) it says the same, and the notice can be closed (state transition)", async () => {
		unusableLink.set(true);
		const fakes = { p1: fakeClient(null) };
		renderPage([system("p1")], fakes);
		expect(
			await screen.findByTestId("new-password-signed-out"),
		).toHaveTextContent("Liên kết đặt lại không còn hiệu lực.");
		expect(screen.getByTestId("system-link-unusable")).toBeVisible();
		fireEvent.click(screen.getByRole("button", { name: "Đóng" }));
		expect(screen.queryByTestId("system-link-unusable")).toBeNull();
	});

	it("while the code of a link is being exchanged it waits, and shows neither text (state transition: pending → refused)", async () => {
		window.history.replaceState(null, "", "/?code=slow-code&system=p1");
		const fakes = { p1: fakeClient(null) };
		let answer: (value: AuthAnswer) => void = () => undefined;
		fakes.p1.auth.exchangeCodeForSession.mockReturnValueOnce(
			new Promise<AuthAnswer>((resolve) => {
				answer = resolve;
			}),
		);
		renderPage([system("p1")], fakes);
		await waitFor(() =>
			expect(fakes.p1.auth.exchangeCodeForSession).toHaveBeenCalled(),
		);
		expect(screen.getByRole("status")).toHaveTextContent(
			"Đang kiểm tra liên kết đặt lại…",
		);
		expect(screen.queryByTestId("new-password-signed-out")).toBeNull();
		await act(async () => answer({ error: { code: "bad_code_verifier" } }));
		expect(
			await screen.findByTestId("new-password-signed-out"),
		).toHaveTextContent("Liên kết đặt lại không còn hiệu lực.");
	});
});

describe("a reset link opened where an older session is held (security, error guessing)", () => {
	it("decision table, a failed code beside an older session: nobody is signed in anew, the form asks for the current password and the page says the link was not used", async () => {
		window.history.replaceState(null, "", "/?code=other-device&system=p1");
		const fakes = { p1: fakeClient("a") };
		fakes.p1.auth.exchangeCodeForSession.mockResolvedValueOnce({
			error: { code: "pkce_code_verifier_missing" },
		});
		renderPage([system("p1")], fakes);
		expect(await screen.findByTestId("system-link-unusable")).toHaveTextContent(
			"Liên kết vừa mở không dùng được ở đây: nó đã cũ, đã dùng rồi, hoặc được yêu cầu từ trình duyệt khác. Hãy bấm “Quên mật khẩu?” trên chính thiết bị này để nhận liên kết mới.",
		);
		await screen.findByLabelText("Mật khẩu mới");
		expect(screen.getByLabelText("Mật khẩu hiện tại")).toBeVisible();
		expect(screen.getByTestId("recovering")).toHaveTextContent("false");
	});

	it("a code that is exchanged shows no notice, and goes to Auth with the id of the reset request it answers (decision table: the link worked)", async () => {
		window.history.replaceState(
			null,
			"",
			"/?code=good-code&sb_flow_id=aaaaaaaabbbbbbbb&system=p1",
		);
		const fakes = { p1: fakeClient("a") };
		renderPage([system("p1")], fakes);
		await screen.findByLabelText("Mật khẩu mới");
		await waitFor(() =>
			expect(fakes.p1.auth.exchangeCodeForSession).toHaveBeenCalledWith(
				"good-code",
				{ flowId: "aaaaaaaabbbbbbbb" },
			),
		);
		expect(screen.queryByTestId("system-link-unusable")).toBeNull();
		await waitFor(() => expect(window.location.search).toBe(""));
	});
});

describe("the new-password page after a recovery link (state transitions of a recovery)", () => {
	it("state transition, signed out → recovering → saved: asks for the new password only, since the link proved the mailbox, sends no current password, and the recovery is over once saved", async () => {
		const fakes = { p1: fakeClient(null) };
		renderPage([system("p1")], fakes);
		await screen.findByTestId("new-password-signed-out");
		act(() => fakes.p1.recover("a"));
		await screen.findByLabelText("Mật khẩu mới");
		expect(screen.queryByLabelText("Mật khẩu hiện tại")).toBeNull();
		expect(screen.getByTestId("recovering")).toHaveTextContent("true");
		await typeAndSave("12345678", null);
		await screen.findByText("Đã lưu mật khẩu mới.");
		expect(fakes.p1.auth.signInWithPassword).not.toHaveBeenCalled();
		expect(fakes.p1.auth.updateUser).toHaveBeenCalledTimes(1);
		expect(fakes.p1.auth.updateUser).toHaveBeenCalledWith({
			password: "12345678",
		});
		// the shell sends a recovering session back to this form: after the save it must not
		expect(screen.getByTestId("recovering")).toHaveTextContent("false");
		expect(window.sessionStorage.getItem("fnb.recovery.p1")).toBeNull();
	});

	it("decision table, Auth refuses the change after a link: the page says so, never reports it saved, and the recovery stays open", async () => {
		const fakes = { p1: fakeClient(null) };
		fakes.p1.auth.updateUser.mockResolvedValueOnce({
			error: { code: "unexpected_failure", status: 500 },
		});
		renderPage([system("p1")], fakes);
		await screen.findByTestId("new-password-signed-out");
		act(() => fakes.p1.recover("a"));
		await typeAndSave("12345678", null);
		expect(await refusal()).toHaveTextContent(
			"Không lưu được mật khẩu. Kiểm tra độ dài hoặc mở lại liên kết trong e-mail.",
		);
		expect(screen.queryByText("Đã lưu mật khẩu mới.")).toBeNull();
		expect(screen.getByTestId("recovering")).toHaveTextContent("true");
		expect(screen.queryByLabelText("Mật khẩu hiện tại")).toBeNull();
	});

	it("state transition, recovering → changed in another tab: the form asks for the current password again (security: a stale tab is no way around it)", async () => {
		const fakes = { p1: fakeClient(null) };
		renderPage([system("p1")], fakes);
		await screen.findByTestId("new-password-signed-out");
		act(() => fakes.p1.recover("a"));
		await screen.findByLabelText("Mật khẩu mới");
		expect(screen.queryByLabelText("Mật khẩu hiện tại")).toBeNull();
		// the other tab saved the new password: auth-js broadcasts USER_UPDATED to every tab of the browser
		act(() => fakes.p1.emit("USER_UPDATED", "a"));
		expect(await screen.findByLabelText("Mật khẩu hiện tại")).toBeVisible();
		expect(screen.getByTestId("recovering")).toHaveTextContent("false");
		// the form does not change without a word: it says the link is over and what to do instead
		expect(screen.getByTestId("new-password-link-over")).toHaveTextContent(
			"Liên kết đặt lại không còn dùng được trên trang này. Hãy nhập mật khẩu hiện tại, hoặc yêu cầu liên kết mới.",
		);
		await typeAndSave("a-new-password", "not-the-current-one");
		expect(await refusal()).toHaveTextContent("Mật khẩu hiện tại không đúng.");
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
	});

	it.each([
		["one second inside the limit", RECOVERY_LIMIT_MS - 1000, true],
		["at the limit", RECOVERY_LIMIT_MS, false],
	])(
		"boundary of a recovery's time, %s: the new password alone is enough is %s",
		async (_name, later, open) => {
			const start = Date.now();
			const clock = vi.spyOn(Date, "now").mockReturnValue(start);
			const fakes = { p1: fakeClient(null) };
			renderPage([system("p1")], fakes);
			await screen.findByTestId("new-password-signed-out");
			act(() => fakes.p1.recover("a"));
			await screen.findByLabelText("Mật khẩu mới");
			clock.mockReturnValue(start + later);
			await typeAndSave("12345678", null);
			if (open) {
				await screen.findByText("Đã lưu mật khẩu mới.");
				expect(fakes.p1.auth.updateUser).toHaveBeenCalledWith({
					password: "12345678",
				});
				return;
			}
			expect(await refusal()).toHaveTextContent(
				"Liên kết đặt lại không còn dùng được trên trang này. Hãy nhập mật khẩu hiện tại, hoặc yêu cầu liên kết mới.",
			);
			expect(screen.getByLabelText("Mật khẩu hiện tại")).toBeVisible();
			expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
			expect(screen.getByTestId("recovering")).toHaveTextContent("false");
		},
	);
});
