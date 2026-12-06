import {
	latestOnly,
	useOrdering,
	useOrderingCustomer,
	usePageVisible,
} from "@fnb/ordering";
import {
	MENU_POLL_MS,
	type TableTab,
	type TableTabAnswer,
} from "@fnb/zalo-mini/ordering";
import { useCallback, useEffect, useRef, useState } from "react";
import { useGuest } from "../session/guest-provider";

// "Bàn 5 đã gọi" (2.3 table screen 7): the table's tab from customer_table_orders, asked again every 3 s while the page
// is on show (paused while hidden, 2.5) and at once after a round is placed or a call is made. The other phones of the
// table see each other's rounds through it, and the call's reasons until staff clear the call.

export type TabState =
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly tab: TableTab }
	| {
			readonly status: "refused";
			readonly refusal: string;
	  }
	| { readonly status: "failed" };

export const TAB_POLL_MS = MENU_POLL_MS;

export function useTableTab(): {
	readonly state: TabState;
	readonly reload: () => void;
} {
	const { client } = useOrdering();
	const { recover } = useOrderingCustomer();
	const guest = useGuest();
	const visible = usePageVisible();
	const store = guest.store;
	const token = guest.table?.token ?? null;
	const [state, setState] = useState<TabState>({ status: "loading" });
	const asks = useRef(latestOnly());
	const reload = useCallback(() => {
		if (client === null || store === null || token === null) return;
		const question = asks.current.next();
		client.tableOrders(store, token).then(
			(answer: TableTabAnswer) => {
				if (!asks.current.latest(question)) return;
				setState(
					answer.state === "ok"
						? { status: "ready", tab: answer.tab }
						: { status: "refused", refusal: answer.refusal },
				);
			},
			(error: unknown) => {
				if (!asks.current.latest(question)) return;
				recover(error);
				// a tab already shown stays: a missed poll is not news
				setState((before) =>
					before.status === "ready" ? before : { status: "failed" },
				);
			},
		);
	}, [client, store, token, recover]);
	useEffect(() => {
		if (!visible) return;
		reload();
		const timer = setInterval(reload, TAB_POLL_MS);
		return () => clearInterval(timer);
	}, [visible, reload]);
	return { state, reload };
}
