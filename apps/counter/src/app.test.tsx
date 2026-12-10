import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./app";
import type { CounterEnvironment } from "./env";
import { useSession } from "./lib/session";

// counter:component/app-start: what the app draws while its session's client is made, and after (the client is made
// once the keys of before are settled, lib/session.tsx).
// - equivalence partitioning: a build that is not set up (no environment), one whose API address is no address, and
//   one that is set up;
// - state transitions: the loading line -> the screen inside; the loading line -> the not-configured message (a
//   client that cannot be made never leaves the loading line on the screen);
// - error guessing: the worker's turn (onKeysSettled) comes once for a build with an environment, whether its client
//   could be made or not, and is left to the caller for a build without one.

const NOT_CONFIGURED = /chưa được cấu hình máy chủ/;
const ENVIRONMENT: CounterEnvironment = {
	supabaseUrl: "https://p1.example.com",
	publishableKey: "sb_publishable_p1",
	sessionUrl: "https://p1.example.com/functions/v1/counter-session",
	checkoutUrl: "https://p1.example.com/functions/v1/checkout-order",
	brand: "brand-1",
	systemId: "p1",
	signInMethods: "pin",
};

const clients = new Set<SupabaseClient>();

function Inside() {
	const { client } = useSession();
	clients.add(client);
	return <p data-testid="inside">bên trong</p>;
}

beforeEach(() => {
	window.localStorage.clear();
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => {
			throw new Error("nothing is sent at the start");
		}),
	);
});

afterEach(async () => {
	cleanup();
	for (const client of clients) await client.auth.stopAutoRefresh();
	clients.clear();
	vi.unstubAllGlobals();
});

describe("the start of the app", () => {
	it("says a build without an environment is not set up, and leaves the worker to the caller", () => {
		const onKeysSettled = vi.fn();
		render(
			<App environment={null} onKeysSettled={onKeysSettled}>
				<Inside />
			</App>,
		);
		expect(screen.getByText(NOT_CONFIGURED)).toBeInTheDocument();
		expect(screen.queryByTestId("inside")).toBeNull();
		expect(onKeysSettled).not.toHaveBeenCalled();
	});

	it("draws the loading line, then the screen inside, and says once that the keys are settled", async () => {
		const onKeysSettled = vi.fn();
		render(
			<App environment={ENVIRONMENT} onKeysSettled={onKeysSettled}>
				<Inside />
			</App>,
		);
		expect(screen.getByText("Đang tải…")).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.getByTestId("inside")).toBeInTheDocument(),
		);
		expect(screen.queryByText("Đang tải…")).toBeNull();
		expect(onKeysSettled).toHaveBeenCalledTimes(1);
	});

	// error guessing: VITE_SUPABASE_URL typed without its scheme, or with a space in it
	it.each(["p1.example.com", "https://p1 .example.com", "not an address"])(
		"says the build is not set up when its API address is %j, instead of the loading line for ever",
		async (supabaseUrl) => {
			const onKeysSettled = vi.fn();
			render(
				<App
					environment={{ ...ENVIRONMENT, supabaseUrl }}
					onKeysSettled={onKeysSettled}
				>
					<Inside />
				</App>,
			);
			await waitFor(() =>
				expect(screen.getByText(NOT_CONFIGURED)).toBeInTheDocument(),
			);
			expect(screen.queryByText("Đang tải…")).toBeNull();
			expect(screen.queryByTestId("inside")).toBeNull();
			expect(onKeysSettled).toHaveBeenCalledTimes(1);
		},
	);
});
