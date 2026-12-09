import type {
	AuthChangeEvent,
	Session,
	SupabaseClient,
} from "@supabase/supabase-js";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SystemEntry } from "../lib/systems";
import { PreferencesProvider } from "../state/preferences";
import { renderWithLanguage } from "../test/render";
import { NewPasswordPage } from "./new-password-page";
import { SessionProvider } from "./session";

// A member's first sign-in (ADR-088) uses the password the owner set; the member then replaces it at #/mat-khau-moi
// without any e-mail. ISTQB design: a decision table of the page (signed in or signed out), the boundary of the
// password's length (7 and 8 characters), and a security case: with two listed systems the new password goes to
// the client of the system the address names and to no other.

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

function fakeClient(userId: string | null) {
	const current = userId ? ({ user: { id: userId } } as Session) : null;
	const auth = {
		onAuthStateChange: vi.fn(
			(
				_callback: (event: AuthChangeEvent, session: Session | null) => void,
			) => ({
				data: { subscription: { unsubscribe: () => undefined } },
			}),
		),
		getSession: vi.fn(async () => ({ data: { session: current } })),
		startAutoRefresh: vi.fn(async () => undefined),
		stopAutoRefresh: vi.fn(async () => undefined),
		signOut: vi.fn(async () => ({ error: null })),
		exchangeCodeForSession: vi.fn(async () => ({ error: null })),
		updateUser: vi.fn(async (_changes: { password: string }) => ({
			error: null,
		})),
	};
	return { client: { auth } as unknown as SupabaseClient, auth };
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

async function typeAndSave(password: string) {
	const field = await screen.findByLabelText("Mật khẩu mới");
	fireEvent.change(field, { target: { value: password } });
	fireEvent.click(screen.getByRole("button", { name: "Lưu mật khẩu" }));
}

afterEach(() => {
	window.localStorage.clear();
	window.history.replaceState(null, "", "/");
});

describe("the new-password page for a member who signed in with a password (no recovery link)", () => {
	it("shows its form to a signed-in member and saves a password of 8 characters (boundary: the shortest accepted)", async () => {
		const fakes = { p1: fakeClient("a") };
		renderPage([system("p1")], fakes);
		await typeAndSave("12345678");
		await screen.findByText("Đã lưu mật khẩu mới.");
		expect(fakes.p1.auth.updateUser).toHaveBeenCalledTimes(1);
		expect(fakes.p1.auth.updateUser).toHaveBeenCalledWith({
			password: "12345678",
		});
	});

	it("refuses a password of 7 characters without asking Auth (boundary: the longest refused)", async () => {
		const fakes = { p1: fakeClient("a") };
		renderPage([system("p1")], fakes);
		await typeAndSave("1234567");
		await screen.findByRole("alert");
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
	});

	it("offers no form to a visitor who is signed out, only the way to a reset link (decision table: signed out)", async () => {
		const fakes = { p1: fakeClient(null) };
		renderPage([system("p1")], fakes);
		await screen.findByText(
			"Liên kết đặt lại không còn hiệu lực. Hãy yêu cầu liên kết mới.",
		);
		expect(screen.queryByLabelText("Mật khẩu mới")).toBeNull();
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
	});

	it("security: with two systems, ?system=p2 sends the new password to p2's client only, although p1 is signed in too", async () => {
		window.history.replaceState(null, "", "/?system=p2");
		const fakes = { p1: fakeClient("a"), p2: fakeClient("b") };
		renderPage([system("p1"), system("p2")], fakes);
		await typeAndSave("a-new-password-of-p2");
		await screen.findByText("Đã lưu mật khẩu mới.");
		expect(fakes.p2.auth.updateUser).toHaveBeenCalledWith({
			password: "a-new-password-of-p2",
		});
		expect(fakes.p1.auth.updateUser).not.toHaveBeenCalled();
		await waitFor(() => expect(window.location.search).toBe(""));
	});
});
