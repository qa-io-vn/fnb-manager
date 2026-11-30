import type { LegalDocument } from "@fnb/zalo-mini";
import { I18nProvider } from "@fnb/zalo-mini/react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { catalogs } from "../i18n/catalog";
import { renderCustomerApp } from "../test/render-app";
import { renderOrderingApp } from "../test/render-ordering";
import {
	LegalContent,
	type LegalState,
	legalTitle,
	pickDocument,
} from "./legal-popups";
import { MarkdownText, markdownBlocks } from "./markdown";

const DOCUMENTS: readonly LegalDocument[] = [
	{
		kind: "privacy_notice",
		language: "vi",
		version: "p-1",
		title: "Chính sách",
		bodyMarkdown: "x",
		publishedAt: "2026-11-01T00:00:00Z",
	},
	{
		kind: "mini_app_terms",
		language: "en",
		version: "t-1",
		title: "Terms",
		bodyMarkdown: "y",
		publishedAt: "2026-11-01T00:00:00Z",
	},
];

describe("Privacy and Terms popups", () => {
	it("are titled with the Mini App's name in both languages", () => {
		const t = (
			key: string,
			params?: Readonly<Record<string, string | number>>,
		) => `${key}:${String(params?.app)}`;
		expect(legalTitle(t, "privacy_notice", "Thành viên Mẫu")).toBe(
			"legal.privacyTitle:Thành viên Mẫu",
		);
		expect(legalTitle(t, "mini_app_terms", "Thành viên Mẫu")).toBe(
			"legal.termsTitle:Thành viên Mẫu",
		);
	});

	it("pick the document in the app's language, else Vietnamese, else any", () => {
		expect(pickDocument(DOCUMENTS, "privacy_notice", "en")?.version).toBe(
			"p-1",
		);
		expect(pickDocument(DOCUMENTS, "mini_app_terms", "vi")?.version).toBe(
			"t-1",
		);
		expect(pickDocument([], "mini_app_terms", "vi")).toBeNull();
	});

	it("name the legal entity and the version, in English too", async () => {
		renderCustomerApp({ language: "en" });
		await screen.findByRole("heading", { name: "Thành viên Quán Mẫu Một" });
		fireEvent.click(screen.getByRole("button", { name: "Privacy policy" }));
		const dialog = await screen.findByRole("dialog");
		expect(dialog).toHaveAccessibleName(
			"Privacy policy of the Mini App Thành viên Quán Mẫu Một",
		);
		expect(within(dialog).getByTestId("legal-entity")).toHaveTextContent(
			"Responsible business: Hộ kinh doanh Quán Mẫu Một",
		);
		expect(within(dialog).getByTestId("legal-version")).toHaveTextContent(
			"Version privacy-demo-1, published on 01/11/2026",
		);
		expect(
			within(dialog).getByRole("heading", { name: "Placeholder" }),
		).toBeInTheDocument();
	});

	it("render links in the text as words, never as links", () => {
		render(
			<MarkdownText
				markdown={
					"See [the site](https://example.com) or **call**.\n\n- one\n- two"
				}
			/>,
		);
		expect(screen.queryByRole("link")).not.toBeInTheDocument();
		expect(screen.getByText(/See the site or/)).toBeInTheDocument();
		expect(
			screen.getAllByRole("listitem").map((item) => item.textContent),
		).toEqual(["one", "two"]);
		expect(markdownBlocks("# A\ntext").map((block) => block.kind)).toEqual([
			"heading",
			"paragraph",
		]);
	});
});

// Deep dive B20: a text the shop has not published is not a failure to retry. Decision table of the state of the texts
// (loading, read with the text, read without it, not read) x the language: the words shown and whether a retry is
// offered (only when the texts could not be read).
describe("a text that is not published, or not read", () => {
	const legal = (documents: readonly LegalDocument[]) => ({
		entityName: "Hộ kinh doanh Mẫu",
		policyVersion: "p-1",
		documents,
	});
	function show(state: LegalState, language: "vi" | "en" = "vi") {
		const onRetry = vi.fn();
		render(
			<I18nProvider language={language} catalogs={catalogs}>
				<LegalContent state={state} kind="mini_app_terms" onRetry={onRetry} />
			</I18nProvider>,
		);
		return onRetry;
	}

	it("says the shop has not published it, with no alert and no retry", () => {
		show({ status: "ready", legal: legal(DOCUMENTS.slice(0, 1)) });
		expect(screen.getByTestId("legal-unpublished")).toHaveTextContent(
			"Quán chưa công bố văn bản này.",
		);
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("says it in English too", () => {
		show({ status: "ready", legal: legal([]) }, "en");
		expect(screen.getByTestId("legal-unpublished")).toHaveTextContent(
			"The shop has not published this text yet.",
		);
	});

	it("shows a published text without either message", () => {
		show({ status: "ready", legal: legal(DOCUMENTS) });
		expect(screen.getByTestId("legal-document")).toBeInTheDocument();
		expect(screen.queryByTestId("legal-unpublished")).not.toBeInTheDocument();
	});

	it("keeps the retry for texts that could not be read", () => {
		const onRetry = show({ status: "failed" });
		expect(screen.getByRole("alert")).toHaveTextContent(
			"Chưa tải được văn bản. Hãy thử lại sau.",
		);
		fireEvent.click(screen.getByRole("button", { name: "Thử lại" }));
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it("says it is loading meanwhile", () => {
		show({ status: "loading" });
		expect(screen.getByRole("status")).toBeInTheDocument();
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});
});

// The texts come with the home, and a failed sign-in loads no home: the popup's Thử lại must sign in again, as the
// home's own Thử lại does, or it does nothing. State transition on the ordering home, which shows the legal buttons
// whatever the session: sign-in refused -> the popup's retry -> signed in -> the text in the same popup.
describe("the legal popup after a failed sign-in", () => {
	it("signs in again from the popup's Thử lại, then shows the text", async () => {
		renderOrderingApp({ settings: { sessionRefused: "once" } });
		await screen.findByTestId("failed");
		fireEvent.click(screen.getByRole("button", { name: "Chính sách bảo mật" }));
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByRole("alert")).toHaveTextContent(
			"Chưa tải được văn bản. Hãy thử lại sau.",
		);
		fireEvent.click(within(dialog).getByRole("button", { name: "Thử lại" }));
		expect(await within(dialog).findByTestId("legal-document")).toBeVisible();
		expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
		// the home behind it loaded too: the retry was the sign-in's, not a reload of a home it could not ask for
		expect(screen.queryByTestId("failed")).not.toBeInTheDocument();
	}, 30_000);
});
