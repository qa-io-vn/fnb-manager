import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { catalogParity, createTranslator } from "@fnb/zalo-mini";
import type { VoucherDetail } from "@fnb/zalo-mini/ordering";
import { render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
	type OrderingHost,
	OrderingHostProvider,
	type OrderingSlots,
	useOfferRefusalText,
	useOrderingConfig,
	useOrderingHost,
	useOrderingSlots,
} from "../src/host/host";
import { orderingCatalogs, orderingHostCatalogs } from "../src/i18n/catalog";
import { refusalKey } from "../src/order-view";
import { restOrderingSource } from "../src/source";

// Test design (ISTQB) for the Host seam and the package's messages:
// - the Host: useOrderingHost outside a provider fails loudly (a screen never runs on a guessed host); the provider's
//   customer, config and slots reach the screens as given;
// - the member-only slots, equivalence classes "slot given" and "slot left out" (a web guest): the offer refusal's
//   words come from the host's offers slot when there is one, else from the server's plain reason, with no price;
// - the messages: Vietnamese and English hold the same keys and placeholders, in both the screens' catalogue and the
//   host messages it carries for a web host; every key the sources name literally is in one of them; no key is in
//   both; the registry's spelling (no "hoá", "huỷ", "tuỳ", "xoá") and the neutral voice (no "em").

function host(slots: OrderingSlots, onlinePayments = false): OrderingHost {
	return {
		customer: {
			sessionState: { status: "ready" } as never,
			session: null,
			home: { status: "loading" },
			recover: () => "unknown",
			reloadHome: () => {},
			retrySession: () => {},
		},
		storeLink: { currentStore: "mau-1", opening: null },
		source: restOrderingSource({
			rest: () => ({ select: async () => [], rpc: async () => null }),
		}),
		config: { channel: "web", onlinePayments },
		legal: { appName: "Quán mẫu" },
		slots,
	};
}

function wrapper(value: OrderingHost) {
	return ({ children }: { readonly children: ReactNode }) => (
		<OrderingHostProvider host={value}>{children}</OrderingHostProvider>
	);
}

const DETAIL = {} as VoucherDetail;

/** An order screen's slot as the order screen reads it. */
function Cards() {
	const Stamps = useOrderingSlots().orderCards?.Stamps;
	return Stamps === undefined ? <p>none</p> : <Stamps order={{} as never} />;
}

function StampsCard() {
	return <p>stamps</p>;
}
const t = createTranslator(orderingCatalogs.vi);

describe("the Host seam", () => {
	it("fails loudly outside a provider", () => {
		expect(() => renderHook(() => useOrderingHost())).toThrow(
			"useOrderingHost needs an OrderingHostProvider",
		);
	});

	it("gives the screens the host's config and slots as given", () => {
		const given = host({ offlineWifi: () => null }, true);
		const { result } = renderHook(
			() => ({ config: useOrderingConfig(), slots: useOrderingSlots() }),
			{ wrapper: wrapper(given) },
		);
		expect(result.current.config).toEqual({
			channel: "web",
			onlinePayments: true,
		});
		expect(result.current.slots).toBe(given.slots);
	});

	it("a web guest's host (no slots): a refused offer reads as the server's plain reason, with no price", () => {
		const { result } = renderHook(() => useOfferRefusalText(), {
			wrapper: wrapper(host({})),
		});
		expect(result.current("voucher_min_bill", DETAIL, t)).toEqual({
			text: t(refusalKey("voucher_min_bill")),
			price: null,
		});
	});

	it("a member's host: the offers slot words the refusal, with its price", () => {
		const offers: OrderingSlots["offers"] = {
			pickPath: "/uu-dai",
			refusalText: (refusal) => ({ text: `slot ${refusal}`, price: 50_000 }),
		};
		const { result } = renderHook(() => useOfferRefusalText(), {
			wrapper: wrapper(host({ offers })),
		});
		expect(result.current("voucher_min_bill", DETAIL, t)).toEqual({
			text: "slot voucher_min_bill",
			price: 50_000,
		});
	});

	it("an order card slot renders where the host gives one, and nothing where it does not", () => {
		const member = render(
			<OrderingHostProvider host={host({ orderCards: { Stamps: StampsCard } })}>
				<Cards />
			</OrderingHostProvider>,
		);
		expect(screen.getByText("stamps")).toBeTruthy();
		member.unmount();
		render(
			<OrderingHostProvider host={host({})}>
				<Cards />
			</OrderingHostProvider>,
		);
		expect(screen.getByText("none")).toBeTruthy();
	});
});

const SRC = join(import.meta.dirname, "..", "src");

function sources(dir: string = SRC): readonly string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return sources(path);
		return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
	});
}

describe("the package's messages", () => {
	it.each([
		["the screens' catalogue", orderingCatalogs],
		["the host messages for a web host", orderingHostCatalogs],
	])(
		"%s: every Vietnamese key has an English message with the same placeholders",
		(_n, catalogs) => {
			expect(catalogParity(catalogs.vi, catalogs.en)).toEqual({
				missingInEnglish: [],
				missingInVietnamese: [],
				placeholderMismatches: [],
				empty: [],
			});
		},
	);

	it("holds every key the sources name literally, once", () => {
		const named = new Set<string>();
		for (const file of sources())
			for (const match of readFileSync(file, "utf8").matchAll(
				/\bt\(\s*"([A-Za-z][\w.-]*)"/g,
			))
				if (match[1] !== undefined) named.add(match[1]);
		expect(named.size).toBeGreaterThan(200);
		const missing = [...named].filter(
			(key) =>
				!Object.hasOwn(orderingCatalogs.vi, key) &&
				!Object.hasOwn(orderingHostCatalogs.vi, key),
		);
		expect(missing).toEqual([]);
		const both = Object.keys(orderingHostCatalogs.vi).filter((key) =>
			Object.hasOwn(orderingCatalogs.vi, key),
		);
		expect(both).toEqual([]);
	});

	it("follows the registry's spelling and speaks neutrally (no em)", () => {
		const vietnamese = Object.values(orderingCatalogs.vi).join("\n");
		expect(vietnamese).not.toMatch(/hoá|huỷ|tuỳ|[Xx]oá/);
		const pronoun = /(^|[^\p{L}])(các\s+)?em(?![\p{L}])/iu;
		expect(
			Object.values(orderingCatalogs.vi).filter((message) =>
				pronoun.test(message),
			),
		).toEqual([]);
	});
});
