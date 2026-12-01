import config from "virtual:mini-app-config";
import { fromZmpNativeStorage, type Language } from "@fnb/zalo-mini";
import type { BrandCopy } from "@fnb/zalo-mini/app-config";
import { MiniApp } from "@fnb/zalo-mini/react";
import { resetMockSdk } from "@fnb/zalo-mini/testing/mock-sdk";
import { render } from "@testing-library/react";
import { nativeStorage } from "zmp-sdk";
import { demoSessionClient, resetDemoWorld } from "../data/source";
import type { DemoTill } from "../demo/ordering-world";
import {
	DEMO_DEFAULTS,
	type DemoSettings,
	type DemoWorld,
} from "../demo/world";
import {
	OrderingGate,
	orderingAboveTabs,
	orderingCatalogs,
	orderingRoutes,
	orderingTabs,
} from "../ordering/ordering-app";
import { demoOrderingWorld } from "../ordering/source";
import { setSearch } from "./render-app";

export interface OrderingRenderOptions {
	readonly settings?: Partial<DemoSettings>;
	/** the address the app opens with, such as ?store=mau-1&src=table&t=demo-table-12 */
	readonly search?: string;
	readonly language?: Language;
	readonly now?: () => number;
	/** a brand's copy pack, as the build would embed it */
	readonly copy?: BrandCopy;
	/** what the phone's Native Storage already holds when the app starts (an earlier visit), written after the reset */
	readonly storage?: Readonly<Record<string, string>>;
}

export interface RenderedOrderingApp {
	readonly world: DemoWorld;
	readonly till: DemoTill;
}

/** The ordering build's shell (VITE_ORDERING=on) on the demo world, as renderCustomerApp renders the loyalty build. */
export function renderOrderingApp(
	options: OrderingRenderOptions = {},
): RenderedOrderingApp {
	setSearch(options.search ?? "");
	resetMockSdk();
	nativeStorage.clear();
	for (const [key, value] of Object.entries(options.storage ?? {}))
		nativeStorage.setItem(key, value);
	const world = resetDemoWorld(
		{ ...DEMO_DEFAULTS, ...options.settings },
		options.now,
	);
	const ordering = demoOrderingWorld(world);
	const storage = fromZmpNativeStorage(nativeStorage);
	render(
		<MiniApp
			language={options.language ?? "vi"}
			languageStorage={storage}
			catalogs={orderingCatalogs}
			copy={options.copy ?? null}
			customerSessionClient={demoSessionClient(storage)}
			routes={orderingRoutes}
			tabs={orderingTabs}
			standInHeader={config.app}
			gate={OrderingGate}
			aboveTabs={orderingAboveTabs}
		/>,
	);
	return { world, till: ordering.till };
}
