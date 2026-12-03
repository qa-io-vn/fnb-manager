import appEnv from "zmp-sdk/apis/appEnv/index.js";
import storage from "zmp-sdk/apis/common/apis/general/storage/index.js";
import notFound from "zmp-sdk/apis/common/notFound.js";
import { isAPISupport } from "zmp-sdk/apis/common/utils.js";
import { functionHandler } from "zmp-sdk/apis/utils/decorator.js";
import { apiResponse } from "zmp-sdk/apis/utils/response.js";

/** What zod's safeParse answers, as the SDK's functionHandler reads it. */
export type Parsed =
	| { readonly success: true; readonly data: string }
	| {
			readonly success: false;
			readonly error: {
				readonly issues: readonly {
					readonly code: string;
					readonly message: string;
					readonly path: readonly (string | number)[];
				}[];
			};
	  };

export interface ArgumentCheck {
	safeParse(value: unknown): Parsed;
}

function kindOf(value: unknown): string {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	if (typeof value === "number" && Number.isNaN(value)) return "nan";
	return typeof value;
}

/**
 * The SDK's own checks of nativeStorage's arguments, zod's string().trim() and string().trim().min(1), without zod
 * (about 50 kB of script on the first screen, G-107): the same answers, the same trimmed data and the same issue
 * codes and messages, which the SDK turns into its bad-request error.
 */
export function trimmedString(minimum: 0 | 1): ArgumentCheck {
	return {
		safeParse(value) {
			if (typeof value !== "string") {
				return {
					success: false,
					error: {
						issues: [
							{
								code: "invalid_type",
								message:
									value === undefined
										? "Required"
										: `Expected string, received ${kindOf(value)}`,
								path: [],
							},
						],
					},
				};
			}
			const data = value.trim();
			if (data.length < minimum) {
				return {
					success: false,
					error: {
						issues: [
							{
								code: "too_small",
								message: `String must contain at least ${minimum} character(s)`,
								path: [],
							},
						],
					},
				};
			}
			return { success: true, data };
		},
	};
}

const KEY = [trimmedString(1)];
const KEY_AND_VALUE = [trimmedString(1), trimmedString(0)];

function supported<T>(name: string, call: () => T): T {
	if (appEnv.isMp || appEnv.isMpWeb) {
		if (isAPISupport(757, 625)) return call();
		throw apiResponse.error.clientNotSupport();
	}
	throw notFound(name, {});
}

/**
 * zmp-sdk 2.53.3's apis/native-storage, each API as the SDK writes it, with the argument checks above. As in the SDK,
 * functionHandler calls the API with the arguments as given (the checked ones follow them), so a key is not trimmed.
 */
export const nativeStorage: typeof import("zmp-sdk").nativeStorage = {
	getItem: (key) =>
		functionHandler("getItem", KEY, [key], (given: string) =>
			supported("getItem", () => storage.getItem(given)),
		),
	setItem: (key, value) =>
		functionHandler(
			"setItem",
			KEY_AND_VALUE,
			[key, value],
			(givenKey: string, givenValue: string) =>
				supported("setItem", () => storage.setItem(givenKey, givenValue)),
		),
	removeItem: (key) =>
		functionHandler("removeItem", KEY, [key], (given: string) =>
			supported("removeItem", () => storage.removeItem(given)),
		),
	clear: () =>
		functionHandler("clear", [], [], () =>
			supported("clear", () => storage.clearStorageSync()),
		),
	getStorageInfo: () =>
		functionHandler("getStorageInfoSync", [], [], () =>
			supported("getStorageInfoSync", () => storage.getStorageInfoSync()),
		),
};
