// @fnb/ordering: customer ordering without a platform (phase 2C). See README.md for what lives here and what stays in
// the customer Mini App. The seams a host app fills: OrderingSource with its DataAuth (source.ts) and the Platform port
// (platform/); the mode modules (modes/); the mode-agnostic ordering logic (the rest).

export * from "./call-shop";
export * from "./cart";
export * from "./cart-offer";
export * from "./copy-action";
export * from "./failure";
export * from "./host/host";
export * from "./legal/legal";
export * from "./legal/legal-popup-view";
export * from "./legal/markdown";
export * from "./legal/use-legal-popup";
export * from "./menu-text";
export * from "./modes/delivery/delivery-form";
export * from "./modes/delivery/index";
export {
	type ConfirmField,
	type ModeEntry,
	type ModeId,
	modeShown,
	type OrderingMode,
	PAYMENT_COPY_KEYS,
	type PaymentCopy,
	type PaymentCopyField,
	type PaymentCopyKey,
	paymentWords,
	registerModes,
} from "./modes/mode";
export * from "./modes/table/index";
export * from "./modes/takeaway/index";
export * from "./offline";
export * from "./order-view";
export * from "./ordering-data";
export * from "./parts";
export * from "./payment-port";
export * from "./payment-step";
export { PlatformProvider, usePlatform } from "./platform/context";
export {
	type NavigationChrome,
	type PaymentPort,
	type Platform,
	type PlatformStorage,
	platformMethods,
	type ScanResult,
	type ShareInput,
} from "./platform/platform";
export * from "./price-mark";
export * from "./reorder";
export * from "./reorder-report";
export * from "./search";
export {
	type DataAuth,
	type OrderingSource,
	type RestOrderingSourceOptions,
	restOrderingSource,
} from "./source";
export * from "./states";
export * from "./store-info";
export * from "./store-sheets";
export * from "./time";
export {
	BackButton,
	Badge,
	Card,
	CheckControl,
	dangerButton,
	Failed,
	failureKey as loadFailureKey,
	fieldClass,
	HomeSkeleton,
	IconBadge,
	Loading,
	NoStores,
	primaryButton,
	quietButton,
	rowButton,
	Screen,
	SectionTitle,
	Spinner,
	secondaryButton,
} from "./ui";
export * from "./use-now";
export * from "./use-visible";
