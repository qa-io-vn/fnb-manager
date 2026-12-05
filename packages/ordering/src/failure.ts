import { RestError, refusalCode } from "@fnb/zalo-mini";
import { REFUSAL_NOT_MEMBER } from "@fnb/zalo-mini/loyalty";

// How a failed data call is told to the customer, and the state of a load (moved from the customer Mini App's
// data/source.ts and data/customer-data.tsx, which re-export them): shared by the ordering screens and the host app.

export type Failure = "network" | "session" | "not-member" | "unknown";

/** A read the screen waits for: loading, ready with its data, or failed with the failure to tell. */
export type Load<T> =
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly data: T }
	| {
			readonly status: "failed";
			readonly failure: Failure;
			readonly detail?: string;
	  };

/** A short technical code for a Development build's error line: the status and code of a data error, never data. */
export function failureDetailOf(error: unknown): string {
	if (error instanceof RestError) {
		return `data ${error.status}${error.code === null ? "" : ` ${error.code.slice(0, 40)}`}`;
	}
	if (error instanceof Error) return `app ${error.name.slice(0, 40)}`;
	return "app error";
}

export function failureOf(error: unknown): Failure {
	if (!(error instanceof RestError)) return "unknown";
	if (error.status === 0) return "network";
	if (error.status === 401) return "session";
	if (refusalCode(error) === REFUSAL_NOT_MEMBER) return "not-member";
	if (error.status === 403) return "session";
	return "unknown";
}
