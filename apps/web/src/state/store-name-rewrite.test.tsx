import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NamedStore, RowSource, StoreRow } from "../data/row-source";
import { defaultPeriod } from "../lib/period";
import { PreferencesProvider } from "./preferences";
import { useStoreNameRewrite } from "./store-name-rewrite";
import { TenantScopeProvider, useTenantScope } from "./tenant-scope";

// web:unit/store-name-rewrite (ADR-081 and the review of 2026-12-01, #13): old alerts, digests and plans are shown with
// the names of every store the member reads, closed ones too, through the tenant scope.
// Techniques: equivalence partitions of the store named in old text (active and renamed, closed and renamed, not
// renamed); a source without storeNames (the active list stands in); error guessing of a failed read of the names:
// the scope fails (the app offers to try again) rather than show the old names.

const current = vi.hoisted(() => ({ state: { status: "loading" } as unknown }));

vi.mock("../data/row-source-context", () => ({
	useRowSourceState: () => current.state,
}));

const TENANT = {
	id: "33333333-3333-4333-8333-333333333333",
	name: "Thương hiệu mẫu",
	currencyCode: "VND",
	timeZone: "Asia/Ho_Chi_Minh",
	countryCode: "VN",
};

const OPEN: StoreRow = {
	id: "55555555-5555-4555-8555-000000000001",
	tenantId: TENANT.id,
	name: "Bờ Hồ",
	posName: "Sao Mai Q1",
	displayName: "Bờ Hồ",
	code: null,
	timeZone: "Asia/Ho_Chi_Minh",
	businessDayStartMinutes: 0,
	posAccountId: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
};

const CLOSED: NamedStore = {
	id: "55555555-5555-4555-8555-000000000009",
	name: "Chi nhánh cũ",
	posName: "Sao Mai Q9",
};

function source(storeNames?: RowSource["storeNames"]): RowSource {
	return {
		kind: "supabase",
		tenants: async () => [TENANT],
		stores: async () => [OPEN],
		...(storeNames === undefined ? {} : { storeNames }),
		paymentMethods: async () => [],
		excludedDates: async () => [],
		invoices: async () => [],
		invoiceLines: async () => [],
		payments: async () => [],
		freshness: async () => ({ kind: "never" }),
		verification: async () => ({ kind: "sample" }),
	};
}

function Shown({ text }: { text: string }) {
	const scope = useTenantScope();
	if (scope.status === "failed") return <p>failed</p>;
	if (scope.status !== "ready") return <p>loading</p>;
	return <Rewritten text={text} />;
}

function Rewritten({ text }: { text: string }) {
	const rewrite = useStoreNameRewrite();
	return <p data-testid="shown">{rewrite(text)}</p>;
}

function renderWith(rowSource: RowSource, text: string) {
	current.state = { status: "ready", source: rowSource };
	render(
		<QueryClientProvider
			client={
				new QueryClient({ defaultOptions: { queries: { retry: false } } })
			}
		>
			<PreferencesProvider
				initial={{
					language: "vi",
					languageChosen: true,
					activeSystemId: null,
					scopes: {},
					tenantId: TENANT.id,
					storeIds: null,
					period: defaultPeriod("2026-12-01"),
					periodSetOn: "2026-12-01",
					themePreset: null,
					csvDialect: "comma",
				}}
			>
				<TenantScopeProvider>
					<Shown text={text} />
				</TenantScopeProvider>
			</PreferencesProvider>
		</QueryClientProvider>,
	);
}

describe("useStoreNameRewrite", () => {
	afterEach(() => {
		current.state = { status: "loading" };
	});

	it("rewrites an open store's and a closed store's old names (#13)", async () => {
		renderWith(
			source(async () => [
				{ id: OPEN.id, name: OPEN.name, posName: "Sao Mai Q1" },
				CLOSED,
			]),
			"Sao Mai Q1 và Sao Mai Q9 giảm; Sao Mai Q12 không đổi",
		);
		expect(await screen.findByTestId("shown")).toHaveTextContent(
			"Bờ Hồ và Chi nhánh cũ giảm; Sao Mai Q12 không đổi",
		);
	});

	it("falls back to the active stores for a source without storeNames", async () => {
		renderWith(source(), "Sao Mai Q1 và Sao Mai Q9");
		expect(await screen.findByTestId("shown")).toHaveTextContent(
			"Bờ Hồ và Sao Mai Q9",
		);
	});

	it("fails the scope when the names cannot be read, never showing the old names", async () => {
		renderWith(
			source(async () => {
				throw new Error("offline");
			}),
			"Sao Mai Q9",
		);
		expect(await screen.findByText("failed")).toBeInTheDocument();
		expect(screen.queryByTestId("shown")).toBeNull();
	});
});
