import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type DataPack, lintPlan, planRecord } from "@fnb/datapack";
import { miniPack, samplePlan } from "@fnb/datapack/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { storeNameRewrite } from "../../data/shown-names";
import { rememberPack } from "../../datapack/pack-cache";
import type { PlanDetail } from "../../plans/source";
import type { PlansContext } from "../../plans/use-plans";
import { renderWithLanguage } from "../../test/render";
import { PastePage } from "./paste-page";
import { PlanDetailPage } from "./plan-detail-page";

// web:unit/plan-pages store names (ADR-081 and the second review of 2026-12-01, #2 and #4): the two pages that show a
// plan, as the app wires them, with the tenant scope's rewrite. A pack and a plan made before a store was renamed hold
// the store's iPOS name: the paste page's preview and the plan's page show its name now, in the plan's text, in its
// table and in its citation chips (text and label), and a shown name holding '|' keeps the plan's table as written.
// Techniques: error guessing of the wiring (a page that drops the rewrite, or rewrites the Markdown source again,
// fails here though every part passes on its own); equivalence partitions of where the store's name stands (the
// text, a table cell beside a citation, a cited text cell).

const POS_NAME = "Demo Tea House";
const SHOWN_NAME = "Xô | Mới";

vi.mock("../../state/store-name-rewrite", () => ({
	useStoreNameRewrite: () =>
		storeNameRewrite([{ name: "Xô | Mới", posName: "Demo Tea House" }]),
}));

const TENANT = {
	id: "33333333-3333-4333-8333-333333333333",
	name: "Thương hiệu mẫu",
	currencyCode: "VND",
	timeZone: "Asia/Ho_Chi_Minh",
	countryCode: "VN",
};

vi.mock("../../state/tenant-scope", () => ({
	useReadyTenantScope: () => ({
		tenant: TENANT,
		stores: [],
		selectedStores: [],
		namedStores: [],
	}),
}));

vi.mock("../../settings/queries", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../settings/queries")>()),
	useMembership: () => ({
		status: "success",
		data: { role: "owner", storeIds: null },
	}),
}));

const current: { context: PlansContext | null } = { context: null };

vi.mock("../../plans/use-plans", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../plans/use-plans")>()),
	usePlansContext: () => current.context,
}));

vi.mock("../../plans/follow-up", () => ({
	planFollowUp: async () => ({ kpis: [] }),
}));

const MINI_PACK_TEXT = readFileSync(
	join(
		import.meta.dirname,
		"..",
		"..",
		"..",
		"..",
		"..",
		"packages",
		"datapack",
		"test",
		"fixtures",
		"plans",
		"mini-pack.json",
	),
	"utf8",
);
const pack = JSON.parse(MINI_PACK_TEXT) as DataPack;

const MENU_LINE = "Giữ các món dẫn đầu, xem lại các món bán chậm sau bốn tuần.";

/** the sample plan, with the store named in its text, cited, and in a table beside a cited cell */
function planText(): string {
	const text = samplePlan(miniPack());
	if (!text.includes(MENU_LINE)) throw new Error("the sample plan changed");
	return text.replace(
		MENU_LINE,
		[
			`Giữ các món dẫn đầu ở ${POS_NAME} ([[stores:S1:name]]), xem lại các món bán chậm sau bốn tuần.`,
			"",
			"| Cửa hàng | Chỗ ngồi |",
			"|---|---|",
			`| ${POS_NAME} | [[stores:S1:seats]] |`,
		].join("\n"),
	);
}

function context(plan: PlanDetail | null): PlansContext {
	return {
		plans: {
			kind: "demo",
			get: async () => plan,
			list: async () => [],
		},
		reports: {},
		stores: [],
		asOfFor: () => pack.request.as_of,
	} as unknown as PlansContext;
}

function renderPage(path: string, element: React.ReactElement) {
	return renderWithLanguage(
		<QueryClientProvider
			client={
				new QueryClient({ defaultOptions: { queries: { retry: false } } })
			}
		>
			<MemoryRouter initialEntries={[path]}>
				<Routes>
					<Route path="/ke-hoach/dan" element={element} />
					<Route path="/ke-hoach/:planId" element={element} />
				</Routes>
			</MemoryRouter>
		</QueryClientProvider>,
	);
}

/** the plan's shown text, its citation chips and its table, as the page draws them */
function expectShownWithNameNow(body: HTMLElement) {
	expect(body).toHaveTextContent(`Giữ các món dẫn đầu ở ${SHOWN_NAME} (`);
	expect(body).not.toHaveTextContent(POS_NAME);
	const chip = within(body)
		.getAllByTestId("plan-cite")
		.find((element) => element.getAttribute("data-ref") === "stores:S1:name");
	expect(chip).toHaveTextContent(SHOWN_NAME);
	expect(chip?.getAttribute("aria-label")).toContain(SHOWN_NAME);
	expect(chip?.getAttribute("aria-label")).not.toContain(POS_NAME);
	const row = body.querySelector("tbody tr");
	const cells = row?.querySelectorAll("td") ?? [];
	expect(cells).toHaveLength(2);
	expect(cells[0]).toHaveTextContent(SHOWN_NAME);
	expect(cells[1]?.querySelector("[data-testid='plan-cite']")).toHaveAttribute(
		"data-ref",
		"stores:S1:seats",
	);
}

beforeEach(() => {
	localStorage.clear();
	current.context = context(null);
});

describe("the paste page's preview and a renamed store", () => {
	it("shows the store's name now in the preview's text, table and chips, never its iPOS name", async () => {
		const text = planText();
		expect(lintPlan(text, pack).ok).toBe(true);
		rememberPack(pack.pack_id, MINI_PACK_TEXT);
		renderPage("/ke-hoach/dan", <PastePage />);
		fireEvent.change(await screen.findByTestId("plan-text"), {
			target: { value: text },
		});
		await userEvent.click(screen.getByTestId("plan-check"));
		const preview = await screen.findByTestId("plan-preview");
		expect(preview).toHaveAccessibleName("Xem trước kế hoạch");
		expectShownWithNameNow(within(preview).getByTestId("plan-body"));
	});
});

describe("a plan's page and a renamed store", () => {
	it("shows the store's name now in the plan's text, table and chips, never its iPOS name", async () => {
		const content = planText();
		const lint = lintPlan(content, pack);
		if (lint.plan === null) throw new Error("the plan does not parse");
		const record = planRecord(lint.plan, pack, lint, "pasted");
		current.context = context({
			id: "plan-1",
			title: `Kế hoạch ${POS_NAME}`,
			storeIds: pack.request.stores.map((store) => store.id),
			createdAt: "2026-11-11T00:00:00Z",
			asOf: record.p_as_of_date,
			horizon: record.p_horizon,
			language: record.p_language,
			via: "pasted",
			kpis: record.p_kpis,
			lint: record.p_lint,
			archivedAt: null,
			promptVersion: record.p_prompt_version,
			packId: record.p_pack_id,
			content,
			pack,
		});
		renderPage("/ke-hoach/plan-1", <PlanDetailPage />);
		const detail = await screen.findByTestId("plan-detail");
		expect(within(detail).getByRole("heading", { level: 1 })).toHaveTextContent(
			`Kế hoạch ${SHOWN_NAME}`,
		);
		expectShownWithNameNow(within(detail).getByTestId("plan-body"));
	});
});
