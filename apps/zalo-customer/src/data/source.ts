import {
	type CustomerSessionClient,
	createRestClient,
	createZaloCustomerSessionClient,
	type DataEndpoint,
	type NativeStorage,
} from "@fnb/zalo-mini";
import {
	type CustomerSession,
	createRestLoyaltyClient,
	type LoyaltyClient,
} from "@fnb/zalo-mini/loyalty";
import { getAccessToken } from "zmp-sdk";
import {
	createDemoWorld,
	type DemoSettings,
	type DemoWorld,
	demoSettingsFrom,
} from "../demo/world";

let world: DemoWorld | null = null;

/** The browser's demo data. A Zalo build never reads it, and leaves it out of its first-load script (G-107). */
export function demoWorld(): DemoWorld {
	if (import.meta.env.VITE_ZALO_RUNTIME === "zalo") {
		throw new Error("a Zalo build holds no demo data");
	}
	if (world === null) {
		world = createDemoWorld(
			demoSettingsFrom(
				typeof window === "undefined" ? "" : window.location.search,
			),
		);
	}
	return world;
}

export function resetDemoWorld(
	settings?: DemoSettings,
	now?: () => number,
): DemoWorld {
	world = createDemoWorld(settings, now);
	return world;
}

export function demoSessionClient(
	storage: NativeStorage,
): CustomerSessionClient {
	return createZaloCustomerSessionClient({
		endpoint: "stand-in:zalo-session",
		brandKey: "stand-in",
		publishableKey: "stand-in",
		storage,
		getAccessToken: () => getAccessToken(),
		fetch: (input, init) => demoWorld().sessionFetch(input, init),
	});
}

export type LoyaltySourceFactory = (
	endpoint: DataEndpoint,
	session: CustomerSession,
) => LoyaltyClient;

export const loyaltyClientFor: LoyaltySourceFactory = (endpoint, session) =>
	createRestLoyaltyClient(
		endpoint.kind === "stand-in"
			? demoWorld().rest(session.accessToken)
			: createRestClient({
					url: endpoint.url,
					publishableKey: endpoint.publishableKey,
					accessToken: session.accessToken,
				}),
	);

export {
	type Failure,
	failureDetailOf,
	failureOf,
} from "@fnb/ordering";
