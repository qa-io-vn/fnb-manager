import type { RestClient } from "@fnb/zalo-mini";
import {
	createRestOrderingClient,
	type OrderingClient,
	type PaymentClient,
} from "@fnb/zalo-mini/ordering";

// OrderingSource (design proposal "multi-system and web ordering" 2.8): the ordering functions of the database
// (customer_menu, customer_place_order, ...) with a data client the host app injects, for the session its DataAuth
// names. The customer Mini App signs in with Zalo (the SDK's access token exchanged by the zalo-session function); the
// web ordering app will hold a web guest's session minted by web-order-session after a gate (ADR-086). Either way the
// ordering code sees only a channel and an access token: the sign-in itself stays in the host app.

/** Who the ordering calls act as. */
export interface DataAuth {
	/** `zalo`: the Mini App's customer session; `web`: a web guest's session (ADR-086), which member functions refuse */
	readonly channel: "zalo" | "web";
	/** the session's access token (a new session makes a new DataAuth, and with it new clients) */
	readonly accessToken: string;
}

export interface OrderingSource {
	/** the ordering functions for one session */
	clientFor(auth: DataAuth): OrderingClient;
	/** the checkout-order function for one session; null where the platform takes only the counter */
	paymentsFor(auth: DataAuth): PaymentClient | null;
}

export interface RestOrderingSourceOptions {
	/** the injected data client for an access token: the Supabase Data API, or a stand-in's */
	readonly rest: (accessToken: string) => RestClient;
	/** the checkout-order client for an access token; left out where only the counter is taken */
	readonly payments?: (accessToken: string) => PaymentClient;
}

/** An OrderingSource over the Data API's RPCs with an injected client. */
export function restOrderingSource(
	options: RestOrderingSourceOptions,
): OrderingSource {
	const payments = options.payments;
	return {
		clientFor: (auth) =>
			createRestOrderingClient(options.rest(auth.accessToken)),
		paymentsFor: (auth) =>
			payments === undefined ? null : payments(auth.accessToken),
	};
}
