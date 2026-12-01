import type { BrandCopy } from "@fnb/zalo-mini/app-config";
import { I18nProvider } from "@fnb/zalo-mini/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { catalogs } from "../i18n/catalog";
import type { Member } from "../lib/zalo-login";
import { MenuEditorPage } from "../manager/menu-page";
import { ME, STORE, TENANT } from "./menu-editor-fixture";

// The page of Quản lý → "Thực đơn và giá" in the providers it runs in (queries, the catalogues, the router at an
// address), for the component tests. Each test file mocks lib/session, lib/store and ui/toast itself (vi.mock is per
// file) with `sessionOf` and `STORE_CHOICE`.

export function memberOf(role: Member["role"] = "manager"): Member {
	return {
		display_name: "Quản lý thử",
		role,
		stores: ["Cửa hàng mẫu A"],
		store_ids: [STORE],
		tenant_id: TENANT,
	};
}

/** What the mocked useSession and useMember answer: the fake server's client and a signed-in member. */
export function sessionOf(client: unknown, member: Member = memberOf()) {
	return {
		client,
		state: { phase: "signed-in" as const, member, userId: ME },
		member,
		userId: ME,
	};
}

export const STORE_CHOICE = { store: { id: STORE, name: "Cửa hàng mẫu A" } };

// jsdom draws no layout and has no Element.scrollTo, which the page calls to show a new place from its top
if (typeof Element.prototype.scrollTo !== "function")
	Element.prototype.scrollTo = () => undefined;

function Where() {
	const location = useLocation();
	return (
		<output data-testid="where" hidden>
			{`${location.pathname}${location.search}`}
		</output>
	);
}

export function renderEditor(
	path = "/quan-ly/thuc-don",
	options: {
		readonly copy?: BrandCopy | null;
		readonly language?: "vi" | "en";
	} = {},
) {
	const queries = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={queries}>
			<I18nProvider
				language={options.language ?? "vi"}
				catalogs={catalogs}
				copy={options.copy ?? null}
			>
				<MemoryRouter initialEntries={[path]}>
					<Routes>
						<Route path="/quan-ly/thuc-don/*" element={<MenuEditorPage />} />
						<Route path="*" element={<p data-testid="elsewhere" />} />
					</Routes>
					<Where />
				</MemoryRouter>
			</I18nProvider>
		</QueryClientProvider>,
	);
}

/** Where the router is now ("/quan-ly/thuc-don/mon/…"). */
export function where(): string {
	return screen.getByTestId("where").textContent ?? "";
}

/** The list's row of an item by its name. */
export function itemRow(name: string): HTMLElement {
	const row = screen
		.getAllByTestId("menu-item-row")
		.find((each) => each.getAttribute("data-item") === name);
	if (row === undefined) throw new Error(`no row ${name}`);
	return row;
}

/** The list's card of a group by its name. */
export function groupCard(name: string): HTMLElement {
	const card = screen
		.getAllByTestId("menu-group")
		.find((each) => each.getAttribute("data-group") === name);
	if (card === undefined) throw new Error(`no group ${name}`);
	return card;
}

/** The names of the items of a group, in the order drawn. */
export function namesIn(groupName: string): string[] {
	return within(groupCard(groupName))
		.queryAllByTestId("menu-item-row")
		.map((row) => row.getAttribute("data-item") ?? "");
}

/** The names of the groups, in the order drawn. */
export function groupNames(): string[] {
	return screen
		.getAllByTestId("menu-group")
		.map((card) => card.getAttribute("data-group") ?? "");
}
