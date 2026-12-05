import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	MENU_POLL_MS,
	type Menu,
	type OrderingClient,
	type OrderList,
	type PaymentClient,
	type PlaceAnswer,
	type PlaceRequest,
} from "@fnb/zalo-mini/ordering";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type AddOutcome,
	addToCart,
	againstMenu,
	type Cart,
	EMPTY_CART,
	type NewLine,
	type PriceChange,
	removeLine,
	replaceLine,
	requestLines,
	setQuantity,
} from "./cart";
import type { CartOffer } from "./cart-offer";
import type { Load } from "./failure";
import { useOrderingHost } from "./host/host";
import { deliveryAvailable } from "./modes/delivery/delivery";
import {
	type DeliveryDetails,
	deliveryMemory,
	detailsOfAnotherLogin,
	EMPTY_DELIVERY,
	sessionLogin,
} from "./modes/delivery/memory";
import {
	type TableLink,
	tableLinkFromEvent,
	tableLinkFromText,
} from "./modes/table/table-link";
import {
	type Fulfilment,
	type PickupChoice,
	takeawayOffered,
} from "./modes/takeaway/takeaway";
import { useOnline } from "./offline";
import type { CheckoutPort } from "./payment-port";
import { usePlatform } from "./platform/context";
import {
	applyReorder,
	type ReorderMode,
	type ReorderPlan,
	type ReorderReport,
} from "./reorder";
import type { DataAuth } from "./source";
import { usePageVisible } from "./use-visible";

// The ordering state of the app (design spec 6.1, C01 to C07): the store it orders from, the table the server named
// for the scanned QR, the menu and its version poll, the basket in memory, the request being placed (one request_id
// for every retry of the same basket, criterion 3) and the customer's orders for the strip above the tabs.

export type TableContext =
	| {
			readonly state: "checking";
			readonly store: string;
			readonly token: string;
	  }
	| {
			readonly state: "ok";
			readonly store: string;
			readonly token: string;
			readonly label: string;
			readonly area: string | null;
	  }
	| {
			readonly state: "refused";
			readonly store: string;
			readonly refusal: string;
	  }
	| {
			readonly state: "failed";
			readonly store: string;
			readonly token: string;
	  };

interface PendingPlacement {
	readonly signature: string;
	readonly request: PlaceRequest;
}

interface PollRegistry {
	start(): void;
	stop(): void;
}

export interface OrderingValue {
	readonly client: OrderingClient | null;
	/** the online payment function (checkout-order) with the session */
	readonly payments: PaymentClient | null;
	/** Zalo's Checkout SDK, or the browser's stand-in */
	readonly checkout: CheckoutPort;
	/** the store orders go to: the table's, the linked store, else the first store of the brand */
	readonly store: string | null;
	readonly table: TableContext | null;
	readonly menu: Load<Menu>;
	/** items the store does not sell now (sold out, not offered, gone from the menu) */
	readonly unavailable: ReadonlySet<string>;
	/**
	 * of the basket's unavailable items, those removed from the app's menu (ADR-080: archived, hidden from the app, or a
	 * size that no longer exists), which the basket words as removed, not sold out
	 */
	readonly removed: ReadonlySet<string>;
	readonly cart: Cart;
	readonly priceChanges: readonly PriceChange[];
	readonly orders: Load<OrderList>;
	readonly polls: PollRegistry;
	/**
	 * How the customer receives the order (C05 "Nhận món"): at the table the server named, takeaway, which the app
	 * offers where the store takes it and the build pays online (takeaway is prepaid), or delivery (ADR-078), offered
	 * away from a table where the store delivers. Without a table the app starts on takeaway when it is offered, else
	 * on delivery; a scanned table starts on the table again.
	 */
	readonly fulfilment: Fulfilment;
	/** whether the store offers takeaway to this build now */
	readonly takeaway: boolean;
	/**
	 * whether the store offers delivery at all, paid at the door (the counter method; it may still not take one now:
	 * its ordering state for delivery)
	 */
	readonly delivery: boolean;
	setFulfilment(fulfilment: Fulfilment): void;
	/**
	 * C05's delivery details as the customer typed them, kept while they go back and forth and filled from the last
	 * delivery kept on this phone (delivery-memory)
	 */
	readonly deliveryDraft: DeliveryDetails;
	setDeliveryDraft(draft: DeliveryDetails): void;
	/**
	 * "Lưu thông tin giao cho lần sau": unticked unless the customer kept their details before; unticking forgets them
	 * from the phone at once, ticking keeps the next delivery's when it is placed
	 */
	readonly deliverySave: boolean;
	setDeliverySave(save: boolean): void;
	/** the login of the session (its token's subject), whose details the phone keeps; null when unknown */
	readonly login: string | null;
	/** forgets every delivery detail of this phone and of this screen (the account deleted or asked to be deleted) */
	forgetDeliveryDetails(): void;
	/** the pick-up chosen on C17, kept while the customer goes back and forth (C17-E4) until the order is placed */
	readonly pickup: PickupChoice | null;
	setPickup(pickup: PickupChoice | null): void;
	reloadMenu(): void;
	add(line: NewLine): AddOutcome;
	replace(key: string, line: NewLine): void;
	setQuantity(key: string, quantity: number): void;
	remove(key: string): void;
	clearCart(): void;
	/** "Đặt lại" (C14): an earlier order's plan in place of the basket or with it; null without a store */
	reorder(plan: ReorderPlan, mode: ReorderMode): ReorderReport | null;
	acknowledgePriceChanges(): void;
	/**
	 * C13 "Dùng ngay": the offer the basket carries (a voucher or the stamp reward), priced by the server on the basket
	 * (C04) and at placement (C05); it goes with the order placed and with an emptied basket
	 */
	readonly offer: CartOffer | null;
	setOffer(offer: CartOffer | null): void;
	/** the request for this basket: the one made before when the basket is the same, so a retry replays it */
	placement(
		signature: string,
		build: (requestId: string) => PlaceRequest,
	): PlaceRequest;
	/**
	 * An answer came back: the request is spent (an order) or refused; the next tap makes a new one. An order empties
	 * the basket, unless it was placed from elsewhere (an order placed again to pay at the counter keeps the basket).
	 */
	settlePlacement(
		answer: PlaceAnswer,
		options?: { readonly keepCart?: boolean },
	): void;
	reloadOrders(): void;
	retryTable(): void;
	/** a scanned code: a table's link sets the table (checked by the server); answers whether it was one */
	scanTable(content: string): boolean;
}

const OrderingContext = createContext<OrderingValue | null>(null);

export function useOrdering(): OrderingValue {
	const value = useContext(OrderingContext);
	if (value === null) throw new Error("useOrdering needs an OrderingProvider");
	return value;
}

export function newRequestId(): string {
	if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
	const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0"));
	return [
		hex.slice(0, 4).join(""),
		hex.slice(4, 6).join(""),
		hex.slice(6, 8).join(""),
		hex.slice(8, 10).join(""),
		hex.slice(10).join(""),
	].join("-");
}

function union(
	a: ReadonlySet<string>,
	b: ReadonlySet<string>,
): ReadonlySet<string> {
	return new Set([...a, ...b]);
}

export function OrderingProvider({
	children,
}: {
	readonly children: ReactNode;
}) {
	const host = useOrderingHost();
	const { session, home, recover } = host.customer;
	const { currentStore, opening } = host.storeLink;
	const { source } = host;
	const { channel, onlinePayments } = host.config;
	const { language } = useI18n();
	const online = useOnline();
	const platform = usePlatform();
	// the host's customer session (the Mini App's Zalo login, a web guest) is the DataAuth of every ordering call
	const auth = useMemo<DataAuth | null>(
		() =>
			session === null ? null : { channel, accessToken: session.accessToken },
		[session, channel],
	);
	const client = useMemo(
		() => (auth === null ? null : source.clientFor(auth)),
		[auth, source],
	);
	const payments = useMemo(
		() => (auth === null ? null : source.paymentsFor(auth)),
		[auth, source],
	);
	const checkout = platform.payment.checkout;
	// the delivery details kept on the device, through the Platform's storage port only
	const memory = useMemo(
		() => deliveryMemory(platform.storage),
		[platform.storage],
	);

	const [table, setTable] = useState<TableContext | null>(null);
	const [tableAttempt, setTableAttempt] = useState(0);
	const [tableLink, setTableLink] = useState<TableLink | null>(null);
	// a link that opened the app (at launch or through OpenApp) with a table's token; another link keeps the table
	useEffect(() => {
		const found = opening === null ? null : tableLinkFromEvent(opening.data);
		if (found !== null) setTableLink(found);
	}, [opening]);
	const [chosenFulfilment, setChosenFulfilment] = useState<Fulfilment | null>(
		null,
	);
	const [pickup, setPickup] = useState<PickupChoice | null>(null);
	const [deliveryDraft, setDeliveryDraft] = useState<DeliveryDetails>(() =>
		memory.rememberedDelivery(),
	);
	const [deliverySave, setSave] = useState(() => memory.remembered());
	const setDeliverySave = useCallback(
		(save: boolean) => {
			setSave(save);
			// unticked: the details kept on the phone go at once (this order's form keeps what was typed)
			if (!save) memory.forget();
		},
		[memory],
	);
	const forgetDeliveryDetails = useCallback(() => {
		memory.forget();
		setSave(false);
		setDeliveryDraft(EMPTY_DELIVERY);
	}, [memory]);
	// the details belong to the login that kept them: another login on this phone (the old one deleted, or another
	// person's) starts empty, and so does a login that changes while the app runs
	const login = session === null ? null : sessionLogin(session.accessToken);
	const lastLogin = useRef<string | null>(null);
	useEffect(() => {
		if (login === null) return;
		const before = lastLogin.current;
		lastLogin.current = login;
		if (detailsOfAnotherLogin(before, login, memory.rememberedLogin()))
			forgetDeliveryDetails();
	}, [login, forgetDeliveryDetails, memory]);
	// a new table link (opened or scanned) starts on the table again
	useEffect(() => {
		if (tableLink !== null) setChosenFulfilment(null);
	}, [tableLink]);
	const scanTable = useCallback((content: string): boolean => {
		const found = tableLinkFromText(content);
		if (found !== null) setTableLink(found);
		return found !== null;
	}, []);
	// a new table QR replaces the table: the label is always the server's answer for the token, never the address's
	useEffect(() => {
		if (tableLink === null || client === null) return;
		void tableAttempt;
		let live = true;
		setTable({
			state: "checking",
			store: tableLink.store,
			token: tableLink.token,
		});
		client.table(tableLink.store, tableLink.token).then(
			(answer) => {
				if (!live) return;
				setTable(
					answer.state === "ok"
						? {
								state: "ok",
								store: tableLink.store,
								token: tableLink.token,
								label: answer.label,
								area: answer.area,
							}
						: {
								state: "refused",
								store: tableLink.store,
								refusal: answer.refusal,
							},
				);
			},
			(error: unknown) => {
				if (!live) return;
				recover(error);
				setTable({
					state: "failed",
					store: tableLink.store,
					token: tableLink.token,
				});
			},
		);
		return () => {
			live = false;
		};
	}, [tableLink, client, recover, tableAttempt]);

	const homeStore =
		home.status === "ready" ? (home.data.stores[0]?.code ?? null) : null;
	const store = table?.store ?? currentStore ?? homeStore;

	const [menu, setMenu] = useState<Load<Menu>>({ status: "loading" });
	const [polled, setPolled] = useState<ReadonlySet<string>>(() => new Set());
	const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
	const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
	const [cart, setCart] = useState<Cart>(EMPTY_CART);
	const cartRef = useRef(cart);
	cartRef.current = cart;
	const [priceChanges, setPriceChanges] = useState<readonly PriceChange[]>([]);
	const [offer, setOffer] = useState<CartOffer | null>(null);
	const menuGeneration = useRef(0);
	const loadedVersion = useRef<number | null>(null);

	const reloadMenu = useCallback(() => {
		if (client === null || store === null) return;
		menuGeneration.current += 1;
		const current = menuGeneration.current;
		setMenu((previous) =>
			previous.status === "failed" ? { status: "loading" } : previous,
		);
		client.menu(store, null).then(
			(data) => {
				if (menuGeneration.current !== current) return;
				loadedVersion.current = data.menuVersion;
				setMenu({ status: "ready", data });
				setPolled(new Set(data.unavailableItems));
				const basket = cartRef.current;
				if (basket.store === store && basket.lines.length > 0) {
					const checked = againstMenu(basket, data);
					cartRef.current = checked.cart;
					setCart(checked.cart);
					setGone(checked.gone);
					setRemoved(checked.removed);
					if (checked.changes.length > 0)
						setPriceChanges((known) => [...known, ...checked.changes]);
				} else {
					setGone(new Set());
					setRemoved(new Set());
				}
			},
			(error: unknown) => {
				if (menuGeneration.current !== current) return;
				const failure = recover(error);
				setMenu((previous) =>
					previous.status === "ready"
						? previous
						: { status: "failed", failure },
				);
			},
		);
	}, [client, store, recover]);

	useEffect(() => {
		loadedVersion.current = null;
		reloadMenu();
	}, [reloadMenu]);

	const [orders, setOrders] = useState<Load<OrderList>>({ status: "loading" });
	const ordersGeneration = useRef(0);
	const reloadOrders = useCallback(() => {
		if (client === null) return;
		ordersGeneration.current += 1;
		const current = ordersGeneration.current;
		client.orders(null).then(
			(data) => {
				if (ordersGeneration.current === current)
					setOrders({ status: "ready", data });
			},
			(error: unknown) => {
				if (ordersGeneration.current !== current) return;
				const failure = recover(error);
				setOrders((previous) =>
					previous.status === "ready"
						? previous
						: { status: "failed", failure },
				);
			},
		);
	}, [client, recover]);
	useEffect(() => {
		reloadOrders();
	}, [reloadOrders]);

	// the cheap version poll, every 3 s while a screen asks for it: a sold-out item leaves at once and a new version
	// reads the menu again (criterion 2: within 5 seconds)
	const [pollers, setPollers] = useState(0);
	// and only while the page is on show (2.5: polls pause when hidden)
	const visible = usePageVisible();
	useEffect(() => {
		if (
			pollers === 0 ||
			client === null ||
			store === null ||
			!online ||
			!visible
		)
			return;
		let live = true;
		const timer = setInterval(() => {
			client.menuVersion(store).then(
				(answer) => {
					if (!live) return;
					setPolled(new Set(answer.unavailableItems));
					setMenu((previous) =>
						previous.status === "ready"
							? {
									status: "ready",
									data: { ...previous.data, ordering: answer.ordering },
								}
							: previous,
					);
					if (
						loadedVersion.current !== null &&
						answer.menuVersion !== loadedVersion.current
					)
						reloadMenu();
				},
				() => undefined,
			);
		}, MENU_POLL_MS);
		return () => {
			live = false;
			clearInterval(timer);
		};
	}, [pollers, client, store, online, visible, reloadMenu]);
	const polls = useMemo<PollRegistry>(
		() => ({
			start: () => setPollers((count) => count + 1),
			stop: () => setPollers((count) => Math.max(0, count - 1)),
		}),
		[],
	);

	const pending = useRef<PendingPlacement | null>(null);
	const placement = useCallback(
		(signature: string, build: (requestId: string) => PlaceRequest) => {
			const known = pending.current;
			if (known !== null && known.signature === signature) return known.request;
			const request = build(newRequestId());
			pending.current = { signature, request };
			return request;
		},
		[],
	);
	const settlePlacement = useCallback(
		(answer: PlaceAnswer, options?: { readonly keepCart?: boolean }) => {
			pending.current = null;
			if (answer.state !== "refused") {
				// the pick-up went with the order; the next takeaway chooses its own
				setPickup(null);
				if (options?.keepCart !== true) {
					cartRef.current = EMPTY_CART;
					setCart(EMPTY_CART);
					setPriceChanges([]);
					setOffer(null);
				}
				reloadOrders();
			}
		},
		[reloadOrders],
	);

	const add = useCallback(
		(line: NewLine): AddOutcome => {
			if (store === null) return "invalid";
			const result = addToCart(cartRef.current, store, line);
			cartRef.current = result.cart;
			setCart(result.cart);
			return result.outcome;
		},
		[store],
	);
	const change = useCallback((next: (cart: Cart) => Cart) => {
		const updated = next(cartRef.current);
		cartRef.current = updated;
		setCart(updated);
	}, []);
	const reorder = useCallback(
		(plan: ReorderPlan, mode: ReorderMode): ReorderReport | null => {
			if (store === null) return null;
			const applied = applyReorder(
				cartRef.current,
				store,
				plan,
				mode,
				language,
			);
			cartRef.current = applied.cart;
			setCart(applied.cart);
			// the replaced basket's price notices belong to lines that are gone
			if (mode === "replace") setPriceChanges([]);
			return applied.report;
		},
		[store, language],
	);

	const unavailable = useMemo(() => union(polled, gone), [polled, gone]);
	const takeaway =
		menu.status === "ready" &&
		takeawayOffered(menu.data.ordering, onlinePayments);
	const delivery = menu.status === "ready" && deliveryAvailable(menu.data);
	const atTable = table !== null && table.state !== "refused";
	const fulfilment = fulfilmentOf(chosenFulfilment, {
		atTable,
		tableLink: table !== null,
		takeaway,
		delivery,
	});
	const value = useMemo<OrderingValue>(
		() => ({
			client,
			payments,
			checkout,
			store,
			table,
			menu,
			unavailable,
			removed,
			cart,
			priceChanges,
			orders,
			polls,
			fulfilment,
			takeaway,
			delivery,
			setFulfilment: setChosenFulfilment,
			deliveryDraft,
			setDeliveryDraft,
			deliverySave,
			setDeliverySave,
			login,
			forgetDeliveryDetails,
			pickup,
			setPickup,
			reloadMenu,
			add,
			replace: (key, line) =>
				change((previous) => replaceLine(previous, key, line)),
			setQuantity: (key, quantity) =>
				change((previous) => setQuantity(previous, key, quantity)),
			remove: (key) => change((previous) => removeLine(previous, key)),
			clearCart: () => {
				change(() => EMPTY_CART);
				setOffer(null);
			},
			reorder,
			acknowledgePriceChanges: () => setPriceChanges([]),
			offer,
			setOffer,
			placement,
			settlePlacement,
			reloadOrders,
			retryTable: () => setTableAttempt((count) => count + 1),
			scanTable,
		}),
		[
			client,
			payments,
			checkout,
			store,
			table,
			menu,
			unavailable,
			removed,
			cart,
			priceChanges,
			orders,
			polls,
			fulfilment,
			takeaway,
			delivery,
			deliveryDraft,
			deliverySave,
			setDeliverySave,
			login,
			forgetDeliveryDetails,
			pickup,
			reloadMenu,
			add,
			change,
			reorder,
			offer,
			placement,
			settlePlacement,
			reloadOrders,
			scanTable,
		],
	);
	return (
		<OrderingContext.Provider value={value}>
			{children}
		</OrderingContext.Provider>
	);
}

/**
 * How the order is received: the customer's choice while the store still offers it, else the table the app is at,
 * else takeaway where offered, else delivery where offered, else the table (C05). Delivery is never the way while a
 * table's link is there, even one the server refused or could not check: the table's problem and its scan stay on show.
 */
export function fulfilmentOf(
	chosen: Fulfilment | null,
	offered: {
		readonly atTable: boolean;
		/** a table's link opened or scanned, whatever its state (checking, ok, refused, failed) */
		readonly tableLink: boolean;
		readonly takeaway: boolean;
		readonly delivery: boolean;
	},
): Fulfilment {
	const delivery = offered.delivery && !offered.tableLink;
	if (chosen === "takeaway" && offered.takeaway) return "takeaway";
	if (chosen === "delivery" && delivery) return "delivery";
	if (chosen === "table" || offered.atTable) return "table";
	if (offered.takeaway) return "takeaway";
	if (delivery) return "delivery";
	return "table";
}

/** Keeps the menu's version poll running while the calling screen is on show (the menu, an item, the basket). */
export function useMenuPoll(): void {
	const { polls } = useOrdering();
	useEffect(() => {
		polls.start();
		return () => polls.stop();
	}, [polls]);
}

/** The basket's identity for a placement: the same lines and choices make the same request. */
export function basketSignature(
	cart: Cart,
	extra: Readonly<Record<string, unknown>>,
): string {
	return JSON.stringify({ lines: requestLines(cart), ...extra });
}
