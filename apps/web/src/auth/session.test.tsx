import type { Session } from "@supabase/supabase-js";
import { fireEvent, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { renderWithLanguage } from "../test/render";
import { LoginPage } from "./login-page";
import { ProtectedShell } from "./protected-shell";
import {
	nextSessionState,
	returnStateOf,
	type SessionState,
	safeReturnPath,
} from "./session";

const fakeSession = { user: { id: "u1" } } as unknown as Session;
const signedIn: SessionState = {
	status: "signed-in",
	session: fakeSession,
	recovering: false,
	expired: false,
};
const signedOut: SessionState = {
	status: "signed-out",
	session: null,
	recovering: false,
	expired: false,
};

describe("nextSessionState", () => {
	it("marks a sign-out the user did not ask for as an expired session", () => {
		expect(nextSessionState(signedIn, "SIGNED_OUT", null, false).expired).toBe(
			true,
		);
	});

	it("does not mark the user's own sign-out as expired", () => {
		expect(nextSessionState(signedIn, "SIGNED_OUT", null, true).expired).toBe(
			false,
		);
	});

	it("does not mark a visitor who was never signed in as expired", () => {
		expect(
			nextSessionState(signedOut, "INITIAL_SESSION", null, false).expired,
		).toBe(false);
	});

	it("clears the expired mark on the next sign-in", () => {
		const expired = nextSessionState(signedIn, "SIGNED_OUT", null, false);
		const back = nextSessionState(expired, "SIGNED_IN", fakeSession, false);
		expect(back).toMatchObject({ status: "signed-in", expired: false });
	});

	it("keeps the recovery flag on a password recovery event", () => {
		expect(
			nextSessionState(signedOut, "PASSWORD_RECOVERY", fakeSession, false)
				.recovering,
		).toBe(true);
	});
});

/**
 * ISTQB state transitions of a recovery (ADR-088): it begins with PASSWORD_RECOVERY, stays while events only repeat
 * the same session, and ends when the user was changed (USER_UPDATED, which every tab of the browser hears), when
 * the session is another one (another login, or a new sign-in of the same login), and with the session itself.
 * A decision table of {event} × {the session: the same, the same login signed in anew, another login, none}.
 */
describe("nextSessionState: the recovery of a reset link", () => {
	const encode = (value: unknown) =>
		btoa(JSON.stringify(value)).replace(/=+$/, "");
	const sessionOf = (userId: string, sessionId: string) =>
		({
			access_token: `${encode({ alg: "HS256" })}.${encode({ session_id: sessionId })}.c2ln`,
			user: { id: userId },
		}) as unknown as Session;
	const fromLink = sessionOf("u1", "from-link");
	const recovering = nextSessionState(
		signedOut,
		"PASSWORD_RECOVERY",
		fromLink,
		false,
	);

	it.each([
		["TOKEN_REFRESHED", "the same session", fromLink, true],
		["SIGNED_IN", "the same session (the tab shown again)", fromLink, true],
		["INITIAL_SESSION", "the same session", fromLink, true],
		["USER_UPDATED", "the same session", fromLink, false],
		[
			"SIGNED_IN",
			"a new sign-in of the same login",
			sessionOf("u1", "by-password"),
			false,
		],
		["TOKEN_REFRESHED", "another login", sessionOf("u2", "from-link"), false],
		["SIGNED_OUT", "no session", null, false],
	] as const)(
		"recovering, then %s with %s: recovering is %s",
		(event, _name, session, expected) => {
			expect(recovering.recovering).toBe(true);
			expect(
				nextSessionState(recovering, event, session, false).recovering,
			).toBe(expected);
		},
	);

	it("security: USER_UPDATED from another tab ends the recovery, and no later event of that session brings it back", () => {
		const changed = nextSessionState(
			recovering,
			"USER_UPDATED",
			fromLink,
			false,
		);
		expect(changed).toMatchObject({ status: "signed-in", recovering: false });
		for (const event of ["TOKEN_REFRESHED", "SIGNED_IN"] as const) {
			expect(nextSessionState(changed, event, fromLink, false).recovering).toBe(
				false,
			);
		}
	});

	it("equivalence partition: a session that never came from a link is never recovering, whatever the event", () => {
		for (const event of [
			"SIGNED_IN",
			"TOKEN_REFRESHED",
			"USER_UPDATED",
			"INITIAL_SESSION",
		] as const) {
			expect(
				nextSessionState(signedIn, event, fakeSession, false).recovering,
			).toBe(false);
		}
	});

	it("error guessing: sessions whose token names no session are told apart by the login alone", () => {
		const bare = nextSessionState(
			signedOut,
			"PASSWORD_RECOVERY",
			fakeSession,
			false,
		);
		expect(
			nextSessionState(bare, "TOKEN_REFRESHED", fakeSession, false).recovering,
		).toBe(true);
		expect(
			nextSessionState(
				bare,
				"TOKEN_REFRESHED",
				{ user: { id: "u2" } } as unknown as Session,
				false,
			).recovering,
		).toBe(false);
	});
});

describe("safeReturnPath (security: no open redirect)", () => {
	it.each([
		["/bao-cao/ngay?store=1", "/bao-cao/ngay?store=1"],
		["/cai-dat/cua-hang", "/cai-dat/cua-hang"],
	])("keeps the in-app route %s", (input, expected) => {
		expect(safeReturnPath(input)).toBe(expected);
	});

	it.each([
		["https://evil.example/", "/"],
		["//evil.example/x", "/"],
		["/\\evil.example", "/"],
		["javascript:alert(1)", "/"],
		["/bao-cao\n", "/"],
		["/dang-nhap", "/"],
		["/mat-khau-moi?x=1", "/"],
		[42, "/"],
		[undefined, "/"],
	])("refuses %j", (input, expected) => {
		expect(safeReturnPath(input)).toBe(expected);
	});

	it("reads the router state defensively", () => {
		expect(returnStateOf(null)).toEqual({ from: "/", expired: false });
		expect(returnStateOf({ from: "/x", expired: "yes" })).toEqual({
			from: "/x",
			expired: false,
		});
	});
});

const session = vi.hoisted(() => ({
	value: {
		status: "signed-out",
		recovering: false,
		expired: true,
	} as Record<string, unknown>,
}));
vi.mock("./session", async (importOriginal) => ({
	...(await importOriginal<typeof import("./session")>()),
	useSession: () => session.value,
}));
vi.mock("../app-mode/app-mode", () => ({
	useAppMode: () => ({ mode: "live", isConfigured: true }),
}));
vi.mock("../shell/app-shell", () => ({ AppShell: () => <p>shell</p> }));

function LoginProbe() {
	return null;
}

async function landOnLogin(expired: boolean) {
	session.value = { status: "signed-out", recovering: false, expired };
	const router = createMemoryRouter(
		[
			{ path: "/dang-nhap", element: <LoginProbe />, loader: () => null },
			{ path: "*", element: <ProtectedShell /> },
		],
		{ initialEntries: ["/bao-cao/ngay?store=s1"] },
	);
	renderWithLanguage(<RouterProvider router={router} />);
	await vi.waitFor(() =>
		expect(router.state.location.pathname).toBe("/dang-nhap"),
	);
	return router.state.location.state;
}

describe("ProtectedShell on an ended session", () => {
	it("sends an expired session to sign-in with the current route kept", async () => {
		expect(await landOnLogin(true)).toEqual({
			from: "/bao-cao/ngay?store=s1",
			expired: true,
		});
	});

	it("keeps no route after the user's own sign-out", async () => {
		expect(await landOnLogin(false)).toBeNull();
	});
});

describe("LoginPage after an expired session", () => {
	function renderLogin(state: unknown) {
		const signInWithPassword = vi.fn(async () => ({ error: null }));
		session.value = {
			status: "signed-out",
			recovering: false,
			expired: true,
			client: { auth: { signInWithPassword } },
			clientFailed: false,
		};
		const router = createMemoryRouter(
			[
				{ path: "/dang-nhap", element: <LoginPage /> },
				{ path: "*", element: <p>elsewhere</p> },
			],
			{ initialEntries: [{ pathname: "/dang-nhap", state }] },
		);
		renderWithLanguage(<RouterProvider router={router} />);
		return { router, signInWithPassword };
	}

	async function signIn() {
		fireEvent.change(screen.getByLabelText("E-mail"), {
			target: { value: "a@example.com" },
		});
		fireEvent.change(screen.getByLabelText("Mật khẩu"), {
			target: { value: "pw" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Đăng nhập" }));
	}

	it("says the session ended and returns to the kept route after sign-in", async () => {
		const { router, signInWithPassword } = renderLogin({
			from: "/bao-cao/ngay?store=s1",
			expired: true,
		});
		expect(screen.getByTestId("session-expired")).toHaveTextContent(
			"Phiên đăng nhập đã hết hạn",
		);
		await signIn();
		await vi.waitFor(() =>
			expect(router.state.location.pathname).toBe("/bao-cao/ngay"),
		);
		expect(router.state.location.search).toBe("?store=s1");
		expect(signInWithPassword).toHaveBeenCalledOnce();
	});

	it("goes home instead of to a foreign address in the state", async () => {
		const { router } = renderLogin({ from: "//evil.example/", expired: true });
		await signIn();
		await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
	});

	it("shows no expiry note on a plain visit", () => {
		renderLogin(undefined);
		expect(screen.queryByTestId("session-expired")).toBeNull();
	});
});
