import { deliveryMemory } from "@fnb/ordering";
import { zaloStorage } from "./zalo-storage";

// The delivery details kept on this phone (ADR-078): the logic lives in @fnb/ordering (modes/delivery/memory.ts); here
// it is bound to Zalo's Native Storage, the Mini App's storage port.

export {
	DELIVERY_MEMORY_KEY,
	type DeliveryDetails,
	detailsOfAnotherLogin,
	EMPTY_DELIVERY,
	sessionLogin,
} from "@fnb/ordering";

const memory = deliveryMemory(zaloStorage);

/** Whether the customer chose to keep their details on this phone (a valid memory is there). */
export const deliveryRemembered = (): boolean => memory.remembered();

/** The login the kept details belong to, or null when none is named. */
export const rememberedLogin = (): string | null => memory.rememberedLogin();

/** The details kept on this phone, or the empty form. */
export const rememberedDelivery = () => memory.rememberedDelivery();

/** Keeps the details of a delivery just placed for the next one, for the login that placed it (when known). */
export const rememberDelivery: typeof memory.remember = (details, login) =>
	memory.remember(details, login);

/** Forgets the details (unticked, the account deleted or asked to be deleted, another login). */
export const forgetDelivery = (): void => memory.forget();
