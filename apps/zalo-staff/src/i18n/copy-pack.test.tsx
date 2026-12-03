/// <reference types="node" />
import { join } from "node:path";
import {
	type BrandCopy,
	copyCatalogProblems,
	type MiniAppBuildConfig,
} from "@fnb/zalo-mini/app-config";
import { I18nProvider, useI18n } from "@fnb/zalo-mini/react";
import {
	catalogFolders,
	loadAppCatalogs,
	loadMiniAppConfig,
	miniAppCopy,
	miniAppSettings,
} from "@fnb/zalo-mini/vite";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BillTexts, billCatalogs } from "../bills/texts";
import { catalogs } from "./catalog";

// Integration (ISTQB) of the staff app's messages with the copy pack of a brand (ADR-077; the staff app shares the
// customer app's i18n layer, so a brand may reword it too):
// - the catalogues the build and the app-config command find by convention (every folder named i18n under src) are
//   exactly the ones the staff screens load, the bill screens' lazily loaded ones included;
// - decision table of a staff pack against those catalogues: a first-load key, a key of the lazy bill catalogue, an
//   unknown key, other placeholders;
// - the pack reaches the provider nested for the bill screens' own messages;
// - regression: no synthetic brand has a staff pack, and this test build carries none.
const appRoot = join(import.meta.dirname, "..", "..");

const PACK: BrandCopy = {
	vi: {
		"bills.title": "Ghi hóa đơn của quán thử",
		"session.retry": "Thử lần nữa",
	},
	en: {},
};

function Show({ keys }: { readonly keys: readonly string[] }) {
	const { t } = useI18n();
	return (
		<ul>
			{keys.map((key) => (
				<li key={key} data-testid={key}>
					{t(key)}
				</li>
			))}
		</ul>
	);
}

describe("the staff catalogues a copy pack is checked against", () => {
	it("are the ones the app loads, with the bill screens' own", () => {
		expect(catalogFolders(appRoot)).toEqual([
			"src/bills/i18n",
			"src/i18n",
			"src/loyalty/i18n",
			"src/loyalty/screens/i18n",
			"src/shift/i18n",
			"src/team/i18n",
		]);
		expect(loadAppCatalogs(appRoot)).toEqual(billCatalogs);
		expect(loadAppCatalogs(appRoot, { without: ["src/bills/i18n"] })).toEqual(
			catalogs,
		);
	});

	it("accept a pack of staff messages and refuse an unknown key or other placeholders (decision table)", () => {
		const all = loadAppCatalogs(appRoot);
		expect(copyCatalogProblems(PACK, all)).toEqual([]);
		expect(
			copyCatalogProblems(
				{
					vi: { "bills.gone": "Chào", "session.greeting": "Chào {ten}" },
					en: {},
				},
				all,
			),
		).toEqual([
			'theme.copy.vi "bills.gone" is not a message of the app',
			'theme.copy.vi "session.greeting" must keep the placeholders of the app\'s text ({name}); it has {ten}',
		]);
	});
});

describe("a brand's pack in the staff screens", () => {
	it("rewords the first-load messages and the bill screens' lazily loaded ones", () => {
		render(
			<I18nProvider language="vi" catalogs={catalogs} copy={PACK}>
				<Show keys={["session.retry"]} />
				<BillTexts>
					<Show keys={["bills.title", "bills.loading"]} />
				</BillTexts>
			</I18nProvider>,
		);
		expect(screen.getAllByTestId("session.retry")[0]).toHaveTextContent(
			"Thử lần nữa",
		);
		expect(screen.getByTestId("bills.title")).toHaveTextContent(
			"Ghi hóa đơn của quán thử",
		);
		// a bill message the pack leaves alone is the catalogue's
		expect(screen.getByTestId("bills.loading")).toHaveTextContent(
			billCatalogs.vi["bills.loading"] ?? "",
		);
	});

	it("leaves the bill screens as they were without a pack (regression)", () => {
		render(
			<I18nProvider language="vi" catalogs={catalogs}>
				<BillTexts>
					<Show keys={["bills.title"]} />
				</BillTexts>
			</I18nProvider>,
		);
		expect(screen.getByTestId("bills.title")).toHaveTextContent(
			billCatalogs.vi["bills.title"] ?? "",
		);
	});
});

describe("the staff builds of the synthetic brands", () => {
	it("carry no copy pack (regression)", async () => {
		const settings = {
			...miniAppSettings({}, "build", appRoot),
			appConfigPath: join(appRoot, "no-such-app-config.json"),
		};
		for (const brand of ["brand-1", "brand-2", "brand-3"]) {
			const config = loadMiniAppConfig({ ...settings, brand }, "staff");
			expect(miniAppCopy(config, appRoot), brand).toBeNull();
		}
		const config = (await import("virtual:mini-app-config"))
			.default as MiniAppBuildConfig;
		expect(config.copy ?? null).toBeNull();
	});
});
