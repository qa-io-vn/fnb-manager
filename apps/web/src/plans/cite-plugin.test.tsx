import { miniPack } from "@fnb/datapack/testing";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { storeNameRewrite } from "../data/shown-names";
import { I18nProvider } from "../i18n";
import { vndFormatters } from "../test/render";
import {
	citationView,
	PlanMarkdown,
	planBody,
	shownCitationText,
	splitCitations,
} from "./cite-plugin";

const pack = miniPack();
const formatters = vndFormatters();

function renderPlan(content: string) {
	return render(
		<I18nProvider language="vi" onLanguageChange={() => undefined}>
			<PlanMarkdown content={content} pack={pack} formatters={formatters} />
		</I18nProvider>,
	);
}

const front = '---\n{"format": "fnb-plan/1"}\n---\n';

describe("the citation plugin", () => {
	it("splits text around each [[table:row:column]]", () => {
		expect(
			splitCitations("a [[kpi:ALL/avg_ticket:w28]] b").map((node) => node.type),
		).toEqual(["text", "planCite", "text"]);
	});

	it("drops the front matter before rendering", () => {
		expect(planBody(`${front}## 1. Tóm tắt\n`)).toBe("## 1. Tóm tắt\n");
		expect(planBody("no front matter")).toBe("no front matter");
	});

	it("draws a citation as a chip holding the cell's value from the stored pack", () => {
		renderPlan(`${front}Giá trị [[kpi:ALL/avg_ticket:w28]] mỗi hóa đơn.\n`);
		const chip = screen.getByTestId("plan-cite");
		expect(chip.tagName).toBe("CITE");
		expect(chip).toHaveAttribute("data-resolved", "true");
		const view = citationView(pack, formatters, "kpi:ALL/avg_ticket:w28");
		expect(view.text).not.toBeNull();
		expect(chip.textContent).toBe(view.text);
		expect(chip.getAttribute("aria-label")).toContain(
			pack.tables.kpi?.title ?? "kpi",
		);
	});

	it("outlines a reference that points nowhere", () => {
		renderPlan(`${front}Sai [[kpi:ALL/khong_co:w28]].\n`);
		const chip = screen.getByTestId("plan-cite");
		expect(chip).toHaveAttribute("data-resolved", "false");
		expect(chip.className).toContain("border-negative");
	});

	it("produces no element for a <cite> typed into the plan", () => {
		const { container } = renderPlan(
			`${front}Chữ <cite data-plan-ref="kpi:ALL/avg_ticket:w28">giả</cite> ở đây.\n`,
		);
		expect(container.querySelector("cite")).toBeNull();
		expect(screen.queryByTestId("plan-cite")).toBeNull();
	});

	it("shows injected HTML, a javascript: link and an image as plain text without elements", () => {
		const { container } = renderPlan(
			`${front}<img src=x onerror="alert(1)">\n\n<script>alert(1)</script>\n\n[bấm](javascript:alert(1)) và ![ảnh](https://example.com/a.png)\n`,
		);
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector("script")).toBeNull();
		expect(container.querySelector("a")).toBeNull();
		expect(container.innerHTML).not.toContain("javascript:");
		expect(container).toHaveTextContent("bấm");
	});

	it("keeps the allowed elements: headings, lists, tables and emphasis", () => {
		const { container } = renderPlan(
			`${front}## Mục\n\n- **đậm** và *nghiêng*\n\n| a | b |\n|---|---|\n| 1 | 2 |\n`,
		);
		for (const tag of ["h2", "ul", "li", "strong", "em", "table", "td"]) {
			expect(container.querySelector(tag)).not.toBeNull();
		}
	});
});

// web:unit/cite-plugin store names (ADR-081, the review of 2026-12-01, #4): a pack saved before a store was renamed
// holds the store's iPOS name in its stores table, and a chip citing it shows the store's name now, in its text and its
// label. Techniques: equivalence partitions of a cited cell (text, number), the rewrite left out (the default), and a
// number the rewrite would match never changed.
describe("the citation plugin and the store names", () => {
	const rewrite = storeNameRewrite([
		{ name: "Tên mới 1", posName: "Demo Tea House" },
		{ name: "Hai mươi bốn", posName: "24" },
	]);

	it("rewrites a cited text cell and never a number", () => {
		expect(
			shownCitationText(pack, formatters, "stores:S1:name", rewrite).text,
		).toBe("Tên mới 1");
		const seats = shownCitationText(
			pack,
			formatters,
			"stores:S1:seats",
			rewrite,
		);
		expect(seats.text).toBe(
			citationView(pack, formatters, "stores:S1:seats").text,
		);
		expect(seats.text).not.toContain("Hai mươi");
	});

	it("draws the chip with the store's name now, in its text and its label", () => {
		render(
			<I18nProvider language="vi" onLanguageChange={() => undefined}>
				<PlanMarkdown
					content={`${front}Cửa hàng [[stores:S1:name]] có [[stores:S1:seats]] chỗ.\n`}
					pack={pack}
					formatters={formatters}
					rewrite={rewrite}
				/>
			</I18nProvider>,
		);
		const [name, seats] = screen.getAllByTestId("plan-cite");
		expect(name).toHaveTextContent("Tên mới 1");
		expect(name?.getAttribute("aria-label")).toContain("Tên mới 1");
		expect(name?.getAttribute("aria-label")).not.toContain("Demo Tea House");
		expect(seats?.textContent).toBe(
			citationView(pack, formatters, "stores:S1:seats").text,
		);
		expect(screen.getByTestId("plan-body")).not.toHaveTextContent(
			"Demo Tea House",
		);
	});

	it("shows the pack's text as it is without a rewrite", () => {
		renderPlan(`${front}Cửa hàng [[stores:S1:name]].\n`);
		expect(screen.getByTestId("plan-cite")).toHaveTextContent("Demo Tea House");
	});
});

// web:unit/cite-plugin store names in the plan's own text (the second review of 2026-12-01, #4): the page hands
// PlanMarkdown the plan as it was written and the rewrite swaps a renamed store's iPOS name inside the parsed text, so a
// shown name holding Markdown never changes how the plan reads. Techniques: equivalence partitions of where a name
// stands (a paragraph, a table cell beside a citation, inline code, a code block); error guessing of shown names that
// hold Markdown ('|' splitting a table row and dropping its cited cell, '*' and '_' starting emphasis, '[…](…)' a
// link) and of a renamed store whose iPOS name is part of a citation's reference.
describe("the plan's own text and the store names", () => {
	function renderWith(content: string, shownName: string, posName: string) {
		return render(
			<I18nProvider language="vi" onLanguageChange={() => undefined}>
				<PlanMarkdown
					content={`${front}${content}`}
					pack={pack}
					formatters={formatters}
					rewrite={storeNameRewrite([{ name: shownName, posName }])}
				/>
			</I18nProvider>,
		);
	}

	it("names a renamed store by its name now in the plan's text, its inline code and its code blocks", () => {
		renderWith(
			"Demo Tea House giữ giờ mở cửa; mã `Demo Tea House`.\n\n```\nDemo Tea House\n```\n",
			"Tên mới 1",
			"Demo Tea House",
		);
		const body = screen.getByTestId("plan-body");
		expect(body).toHaveTextContent("Tên mới 1 giữ giờ mở cửa");
		expect(body.querySelector("p code")).toHaveTextContent("Tên mới 1");
		expect(body.querySelector("pre")).toHaveTextContent("Tên mới 1");
		expect(body).not.toHaveTextContent("Demo Tea House");
	});

	it("keeps a table row's cells, its cited cell too, when the shown name holds '|'", () => {
		renderWith(
			"| Cửa hàng | Chỗ |\n|---|---|\n| Demo Tea House | [[stores:S1:seats]] |\n",
			"Xô | Tea",
			"Demo Tea House",
		);
		const rows = screen.getByTestId("plan-body").querySelectorAll("tbody tr");
		expect(rows).toHaveLength(1);
		const cells = rows[0]?.querySelectorAll("td") ?? [];
		expect(cells).toHaveLength(2);
		expect(cells[0]).toHaveTextContent("Xô | Tea");
		expect(
			cells[1]?.querySelector("[data-testid='plan-cite']"),
		).toHaveTextContent(
			citationView(pack, formatters, "stores:S1:seats").text ?? "",
		);
	});

	it("shows a shown name holding '*', '_' or a link as it is written, never as emphasis or a link", () => {
		renderWith(
			"Cửa hàng Demo Tea House mở cửa.\n",
			"*Xô* _mới_ [Tea](https://example.com)",
			"Demo Tea House",
		);
		const body = screen.getByTestId("plan-body");
		expect(body).toHaveTextContent(
			"Cửa hàng *Xô* _mới_ [Tea](https://example.com) mở cửa.",
		);
		expect(body.querySelector("em, strong, a")).toBeNull();
	});

	it("leaves a citation to its chip even when a renamed store's iPOS name is part of its reference", () => {
		renderWith("Chỗ ngồi [[stores:S1:seats]].\n", "Tên mới", "seats");
		const chip = screen.getByTestId("plan-cite");
		expect(chip).toHaveAttribute("data-ref", "stores:S1:seats");
		expect(chip).toHaveAttribute("data-resolved", "true");
	});
});
