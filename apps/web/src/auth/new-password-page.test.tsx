import type {
	AuthChangeEvent,
	Session,
	SupabaseClient,
} from "@supabase/supabase-js";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SystemEntry } from "../lib/systems";
import { PreferencesProvider } from "../state/preferences";
import { renderWithLanguage } from "../test/render";
import { NewPasswordPage } from "./new-password-page";
import { SessionProvider } from "./session";

// A member's first sign-in (ADR-088) uses the password the owner set; the member then replaces it at #/mat-khau-moi
// without any e-mail. ISTQB design: a decision table of the page, {session: none, from a password sign-in, from a
// recovery link} × {current password: right, wrong, empty, the check could not run}; the boundary of the new
// password's length (7 and 8 characters); and the security cases: a session that did not come from a recovery link
// changes nothing without the current password, which Auth checks before the change, and with two listed systems
// both the check and the new password go to the client of the system the address names and to no other.

const CURRENT = "the-password-the-owner-set";
const LOGIN_OF = (userId: string) => `${userId}@example.test`;

function system(id: string): SystemEntry {
	return {
		id,
		label: `Hệ thống ${id}`,
		url: `https://${id}.supabase.co`,
		publishableKey: `sb_publishable_${id}xxxxxxxx`,
		defaultTenantId: null,
		accent: null,
		legacy: false,
	};
}

type SignInAnswer = { error: { status?: number } | null };

function fakeClient(userId: string | null) {
	let listener: (event: AuthChangeEvent, session: Session | null) => void =
		() => undefined;
	const sessionOf = (id: string) =>
		({ user: { id, email: LOGIN_OF(id) } }) as Session;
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
		exchangeCodeForSession: vi.fn(async () => ({ error: null })),
		signInWithPassword: vi.fn(
			async (credentials: {
				email: string;
				password: string;
			}): Promise<SignInAnswer> => {
				calls.push("signInWithPassword");
				return {
					error: credentials.password === CURRENT ? null : { status: 400 },
				};
			},
		),
		updateUser: vi.fn(
			async (_changes: { password: string; current_password?: string }) => {
				calls.push("updateUser");
				return { error: null };
			},
		),
	};
	return {
		client: { auth } as unknown as SupabaseClient,
		auth,
		calls,
		/** the session event of a recovery link whose code was just exchanged */
		recover(id: string) {
			listener("PASSWORD_RECOVERY", sessionOf(id));
		},
	};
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

afterEach(() => {
	window.localStorage.clear();
	window.history.replaceState(null, "", "/");
});

describe("the new-password page for a member who signed in with a password (no recovery link)", () => {
	it("asks for the current password, lets Auth check it first, and then saves a new one of 8 characters (boundary: the shortest accepted)", async () => {
		const fakes = { p1: fakeClient("a") };
		renderPage([system("p1")], fakes);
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
		expect(fakes.p1.calls).toEqual(["signInWithPassword", "updateUser"]);
	});

	it("security: a wrong current password changes nothing (decision table: wrong)", async () => {
		const fakes = { p1: fakeClient("a") };
		renderPage([system("p1")], fakes);
		await typeAndSave("a-new-password", "not-the-current-one");
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Mật khẩu hiện tại không đúng.",
		);
		expect(fakes.p1.auth.signInWithPassword).toHaveBeenCalledTimes(1);
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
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
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Mật khẩu hiện tại không đúng.",
		);
		expect(fakes.p1.auth.signInWithPassword).not.toHaveBeenCalled();
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
	});

	it("when the check could not run (Auth not reached) nothing changes and the page does not blame the password", async () => {
		const fakes = { p1: fakeClient("a") };
		fakes.p1.auth.signInWithPassword.mockResolvedValueOnce({
			error: { status: 0 },
		});
		renderPage([system("p1")], fakes);
		await typeAndSave("a-new-password", CURRENT);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Không lưu được mật khẩu.",
		);
		expect(screen.queryByText("Mật khẩu hiện tại không đúng.")).toBeNull();
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
	});

	it("refuses a new password of 7 characters without asking Auth anything (boundary: the longest refused)", async () => {
		const fakes = { p1: fakeClient("a") };
		renderPage([system("p1")], fakes);
		await typeAndSave("1234567", CURRENT);
		await screen.findByRole("alert");
		expect(fakes.p1.auth.signInWithPassword).not.toHaveBeenCalled();
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
	});

	it("offers no form to a visitor who is signed out, only the way to a reset link (decision table: no session)", async () => {
		const fakes = { p1: fakeClient(null) };
		renderPage([system("p1")], fakes);
		await screen.findByText(
			"Liên kết đặt lại không còn hiệu lực. Hãy yêu cầu liên kết mới.",
		);
		expect(screen.queryByLabelText("Mật khẩu mới")).toBeNull();
		expect(screen.queryByLabelText("Mật khẩu hiện tại")).toBeNull();
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
	});

	it("security: with two systems, ?system=p2 sends the check and the new password to p2's client only, although p1 is signed in too", async () => {
		window.history.replaceState(null, "", "/?system=p2");
		const fakes = { p1: fakeClient("a"), p2: fakeClient("b") };
		renderPage([system("p1"), system("p2")], fakes);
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
		await waitFor(() => expect(window.location.search).toBe(""));
	});
});

describe("the new-password page after a recovery link (state transition: signed out → recovering → saved)", () => {
	it("asks for the new password only, since the link proved the mailbox, and sends no current password", async () => {
		const fakes = { p1: fakeClient(null) };
		renderPage([system("p1")], fakes);
		await screen.findByText(
			"Liên kết đặt lại không còn hiệu lực. Hãy yêu cầu liên kết mới.",
		);
		act(() => fakes.p1.recover("a"));
		await screen.findByLabelText("Mật khẩu mới");
		expect(screen.queryByLabelText("Mật khẩu hiện tại")).toBeNull();
		await typeAndSave("12345678", null);
		await screen.findByText("Đã lưu mật khẩu mới.");
		expect(fakes.p1.auth.signInWithPassword).not.toHaveBeenCalled();
		expect(fakes.p1.auth.updateUser).toHaveBeenCalledTimes(1);
		expect(fakes.p1.auth.updateUser).toHaveBeenCalledWith({
			password: "12345678",
		});
	});
});
