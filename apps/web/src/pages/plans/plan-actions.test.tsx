import { lintPlan, planRecord } from "@fnb/datapack";
import { miniPack, samplePlan } from "@fnb/datapack/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { storeNameRewrite } from "../../data/shown-names";
import type { PlanDetail } from "../../plans/source";
import type { PlansContext } from "../../plans/use-plans";
import { renderWithLanguage } from "../../test/render";
import { PlanActions } from "./plan-detail-page";

// web:unit/plan-actions (ADR-081 and the review of 2026-12-01, #3): "Đổi tên" of a plan whose title was written before
// a store was renamed. Techniques: state transitions of the rename field (closed → opened with the title as the page
// shows it → edited → saved); error guessing of the old name coming back (the field never shows it, and a save never
// writes it back); a title that names no renamed store stays as it is.

vi.mock("../../state/store-name-rewrite", () => ({
	useStoreNameRewrite: () =>
		storeNameRewrite([{ name: "Bờ Hồ", posName: "Sao Mai Q1" }]),
}));

const pack = miniPack();
const lint = lintPlan(samplePlan(pack), pack);
if (lint.plan === null) throw new Error("the sample plan does not parse");
const record = planRecord(lint.plan, pack, lint, "pasted");

function plan(title: string): PlanDetail {
	return {
		id: "plan-1",
		title,
		storeIds: pack.request.stores.map((store) => store.id),
		createdAt: "2026-11-01T00:00:00Z",
		asOf: record.p_as_of_date,
		horizon: record.p_horizon,
		language: record.p_language,
		via: "pasted",
		kpis: record.p_kpis,
		lint: record.p_lint,
		archivedAt: null,
		promptVersion: record.p_prompt_version,
		packId: record.p_pack_id,
		content: record.p_content_markdown,
		pack,
	};
}

function renderActions(title: string) {
	const rename = vi.fn(async () => undefined);
	const context = { plans: { rename } } as unknown as PlansContext;
	renderWithLanguage(
		<QueryClientProvider client={new QueryClient()}>
			<MemoryRouter>
				<PlanActions
					plan={plan(title)}
					context={context}
					membership={{ role: "owner", storeIds: null }}
				/>
			</MemoryRouter>
		</QueryClientProvider>,
	);
	return { rename };
}

describe("renaming a plan written before a store was renamed", () => {
	it("opens the field with the title as the page shows it, never the old name", async () => {
		const user = userEvent.setup();
		renderActions("Kế hoạch Sao Mai Q1 tháng 12");
		await user.click(screen.getByTestId("plan-rename"));
		const input = screen.getByTestId("plan-title-input");
		expect(input).toHaveValue("Kế hoạch Bờ Hồ tháng 12");
		expect((input as HTMLInputElement).value).not.toContain("Sao Mai Q1");
	});

	it("saves a title edited by one word with the store's name now, so the old name is not written back", async () => {
		const user = userEvent.setup();
		const { rename } = renderActions("Kế hoạch Sao Mai Q1 tháng 12");
		await user.click(screen.getByTestId("plan-rename"));
		await user.type(screen.getByTestId("plan-title-input"), " (sửa)");
		await user.click(screen.getByTestId("plan-title-save"));
		expect(rename).toHaveBeenCalledWith(
			"plan-1",
			"Kế hoạch Bờ Hồ tháng 12 (sửa)",
		);
		const [, saved] = rename.mock.calls[0] as unknown as [string, string];
		expect(saved).not.toContain("Sao Mai Q1");
	});

	it("leaves a title that names no renamed store as it is", async () => {
		const user = userEvent.setup();
		renderActions("Kế hoạch Sao Mai Q12");
		await user.click(screen.getByTestId("plan-rename"));
		expect(screen.getByTestId("plan-title-input")).toHaveValue(
			"Kế hoạch Sao Mai Q12",
		);
	});
});
