import type { RestClient } from "@fnb/zalo-mini";
import type { PaymentClient } from "@fnb/zalo-mini/ordering";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { noCheckoutPort } from "../src/payment-port";
import { PlatformProvider, usePlatform } from "../src/platform/context";
import { type Platform, platformMethods } from "../src/platform/platform";
import { type DataAuth, restOrderingSource } from "../src/source";

// Test design (ISTQB) for the seams a host app fills:
// - OrderingSource: the injected client gets the DataAuth's token and nothing else; a Zalo session and a web guest
//   are told apart only by their channel; without a payments client the source answers none (the web);
// - the Platform: usePlatform outside a provider fails loudly; a provider's platform reaches the screens;
// - payment: the methods a customer may choose are the store's offered ∩ the platform's, in the store's order (decision
//   table); the port of a platform without a wallet answers unavailable to every call.

function rest(): RestClient & { readonly calls: unknown[][] } {
	const calls: unknown[][] = [];
	return {
		calls,
		select: async () => [],
		rpc: async (...args: unknown[]) => {
			calls.push(args);
			return null;
		},
	};
}

describe("OrderingSource", () => {
	it.each([
		["a Zalo session", { channel: "zalo", accessToken: "token-zalo" }],
		["a web guest", { channel: "web", accessToken: "token-web" }],
	] as const)(
		"%s: the injected client gets the session's token",
		(_n, auth: DataAuth) => {
			const tokens: string[] = [];
			const source = restOrderingSource({
				rest: (accessToken) => {
					tokens.push(accessToken);
					return rest();
				},
			});
			source.clientFor(auth);
			expect(tokens).toEqual([auth.accessToken]);
		},
	);

	it("the ordering client calls the database's functions through the injected client", async () => {
		const client = rest();
		const source = restOrderingSource({ rest: () => client });
		await source
			.clientFor({ channel: "web", accessToken: "t" })
			.menu("mau-1", null)
			.catch(() => undefined);
		expect(client.calls[0]?.[0]).toBe("customer_menu");
	});

	it("without a payments client the source has none (a platform that takes only the counter)", () => {
		const source = restOrderingSource({ rest: () => rest() });
		expect(source.paymentsFor({ channel: "web", accessToken: "t" })).toBeNull();
	});

	it("with one, it is made for the session's token", () => {
		const payments = vi.fn((_token: string) => ({}) as PaymentClient);
		const source = restOrderingSource({ rest: () => rest(), payments });
		expect(
			source.paymentsFor({ channel: "zalo", accessToken: "token-z" }),
		).not.toBeNull();
		expect(payments).toHaveBeenCalledWith("token-z");
	});
});

function webPlatform(): Platform {
	return {
		kind: "web",
		storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
		openExternal: async () => {},
		share: async () => false,
		vibrate: () => {},
		scanQr: null,
		navigationChrome: "plain",
		payment: { methods: ["counter"], checkout: noCheckoutPort() },
	};
}

function Kind() {
	const platform = usePlatform();
	return (
		<p>
			{platform.kind} {platform.navigationChrome}{" "}
			{platform.scanQr === null ? "no-camera" : "camera"}
		</p>
	);
}

describe("the Platform", () => {
	it("reaches the screens through its provider", () => {
		render(
			<PlatformProvider platform={webPlatform()}>
				<Kind />
			</PlatformProvider>,
		);
		expect(screen.getByText("web plain no-camera")).toBeInTheDocument();
	});

	it("is required: a screen outside a provider fails loudly", () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(() => render(<Kind />)).toThrow(/PlatformProvider/);
		spy.mockRestore();
	});
});

describe("the ways to pay: store's offer × platform", () => {
	it.each([
		[["counter", "zalo_checkout", "vietqr"], ["counter"], ["counter"]],
		[["zalo_checkout", "vietqr"], ["counter"], []],
		[["counter"], ["counter", "zalo_checkout", "vietqr"], ["counter"]],
		[
			["vietqr", "counter"],
			["counter", "zalo_checkout", "vietqr"],
			["vietqr", "counter"],
		],
		[[], ["counter"], []],
	] as const)("offered %j, platform %j → %j", (offered, methods, chosen) => {
		expect(platformMethods(offered, { methods })).toEqual(chosen);
	});

	it("a platform without a wallet answers unavailable to every call", async () => {
		const port = noCheckoutPort();
		expect(port.kind).toBe("none");
		expect(
			await port.openWallet("o-1", {
				amount: 1,
				desc: "d",
				item: [],
				extradata: "",
				method: null,
				mac: "m",
			} as never),
		).toEqual({ kind: "unavailable" });
		expect(await port.walletResult("p-1", new AbortController().signal)).toBe(
			"unknown",
		);
		expect(await port.openTransfer("o-1", {} as never)).toEqual({
			kind: "unavailable",
		});
	});
});
