import type { MessageKey } from "../../i18n";
import {
	MENU_IMPORT_STORE_NOT_IN_BRAND,
	type MenuImportAnswer,
	type MenuImportCounts,
	SettingsWriteError,
} from "../source";

// The owner's one-time import of a brand's menu from the POS catalogue of one of its stores (ADR-060), as Cài đặt →
// Thương hiệu drives it: the answer of import_menu_from_pos read as strictly as the counter reads it
// (apps/counter/src/menu/menu-api.ts, parseImportAnswer), and the steps of the flow: idle, confirming, running, then
// done with the counts, refused for good, or failed to try again.

/** The answer was not one this app knows: no counts are shown, the import is said to have failed. */
export class MenuImportAnswerError extends Error {
	constructor() {
		super("the import answered nothing usable");
		this.name = "MenuImportAnswerError";
	}
}

/** The wire names of the counts, in the order the result lists them. */
const COUNT_FIELDS = [
	["categories", "categories"],
	["items", "items"],
	["sizes", "sizes"],
	["option_groups", "optionGroups"],
	["options", "options"],
	["restricted", "restricted"],
] as const satisfies readonly (readonly [string, keyof MenuImportCounts])[];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The function's answer, checked: a count that is not a whole number of at least zero, a missing count, a state or a
 * refusal this app does not know, or anything that is not an object is no answer (MenuImportAnswerError), so the page
 * says the import failed instead of showing numbers that mean nothing.
 */
export function parseMenuImportAnswer(value: unknown): MenuImportAnswer {
	if (!isRecord(value)) throw new MenuImportAnswerError();
	if (value.state === "refused") {
		if (
			value.refusal === "already_imported" ||
			value.refusal === "menu_not_empty"
		) {
			return { state: "refused", refusal: value.refusal };
		}
		throw new MenuImportAnswerError();
	}
	if (value.state !== "imported" || !isRecord(value.counts)) {
		throw new MenuImportAnswerError();
	}
	const counts: Record<string, number> = {};
	for (const [wire, field] of COUNT_FIELDS) {
		const count = value.counts[wire];
		if (
			typeof count !== "number" ||
			!Number.isSafeInteger(count) ||
			count < 0
		) {
			throw new MenuImportAnswerError();
		}
		counts[field] = count;
	}
	return {
		state: "imported",
		counts: counts as unknown as MenuImportCounts,
	};
}

/** A refusal that trying again cannot change: said in place of the action, which is gone. */
export type ImportRefusal =
	| "alreadyImported"
	| "menuNotEmpty"
	| "notOwner"
	| "notInBrand";

/** A failure that may pass: said in the confirmation, which offers to try again. */
export type ImportFailure = "network" | "failed";

export const IMPORT_REFUSAL_KEYS: Readonly<Record<ImportRefusal, MessageKey>> =
	{
		alreadyImported: "settings.brands.import.refusal.alreadyImported",
		menuNotEmpty: "settings.brands.import.refusal.menuNotEmpty",
		notOwner: "settings.brands.import.refusal.notOwner",
		notInBrand: "settings.brands.import.refusal.notInBrand",
	};

export const IMPORT_FAILURE_KEYS: Readonly<Record<ImportFailure, MessageKey>> =
	{
		network: "settings.brands.import.failure.network",
		failed: "settings.brands.import.failure.failed",
	};

/** The counts the result lists, by their words, in the counter's order. */
export const IMPORT_COUNT_KEYS: readonly (readonly [
	keyof MenuImportCounts,
	MessageKey,
])[] = [
	["categories", "settings.brands.import.count.categories"],
	["items", "settings.brands.import.count.items"],
	["sizes", "settings.brands.import.count.sizes"],
	["optionGroups", "settings.brands.import.count.optionGroups"],
	["options", "settings.brands.import.count.options"],
	["restricted", "settings.brands.import.count.restricted"],
];

/** A thrown call by what the server said: 42501 and 22023 are refusals for good, the rest may pass. */
export function importOutcomeOfError(
	error: unknown,
):
	| { readonly kind: "refused"; readonly refusal: ImportRefusal }
	| { readonly kind: "failed"; readonly failure: ImportFailure } {
	if (error instanceof SettingsWriteError) {
		if (error.code === "forbidden") {
			return { kind: "refused", refusal: "notOwner" };
		}
		if (
			error.code === "invalid" &&
			error.constraint === MENU_IMPORT_STORE_NOT_IN_BRAND
		) {
			return { kind: "refused", refusal: "notInBrand" };
		}
		if (error.code === "network") {
			return { kind: "failed", failure: "network" };
		}
	}
	return { kind: "failed", failure: "failed" };
}

export type ImportFlowState =
	| { readonly step: "idle" }
	| { readonly step: "confirming"; readonly storeId: string }
	| { readonly step: "running"; readonly storeId: string }
	| {
			readonly step: "done";
			readonly storeId: string;
			readonly counts: MenuImportCounts;
	  }
	| { readonly step: "refused"; readonly refusal: ImportRefusal }
	| {
			readonly step: "failed";
			readonly storeId: string;
			readonly failure: ImportFailure;
	  };

export type ImportFlowEvent =
	| { readonly type: "ask"; readonly storeId: string }
	| { readonly type: "cancel" }
	| { readonly type: "confirm" }
	| { readonly type: "answered"; readonly answer: MenuImportAnswer }
	| { readonly type: "threw"; readonly error: unknown };

export const IMPORT_IDLE: ImportFlowState = { step: "idle" };

const REFUSAL_OF_ANSWER = {
	already_imported: "alreadyImported",
	menu_not_empty: "menuNotEmpty",
} as const satisfies Record<string, ImportRefusal>;

/**
 * The flow's transitions. Asking opens the confirmation for one store; Cancel closes it (and a failure) without a call;
 * confirming (or trying again after a failure) runs the one call; while it runs nothing but its answer moves the flow;
 * done and refused are final until the page is opened again.
 */
export function importFlow(
	state: ImportFlowState,
	event: ImportFlowEvent,
): ImportFlowState {
	switch (event.type) {
		case "ask":
			return state.step === "idle"
				? { step: "confirming", storeId: event.storeId }
				: state;
		case "cancel":
			return state.step === "confirming" || state.step === "failed"
				? IMPORT_IDLE
				: state;
		case "confirm":
			return state.step === "confirming" || state.step === "failed"
				? { step: "running", storeId: state.storeId }
				: state;
		case "answered":
			if (state.step !== "running") return state;
			return event.answer.state === "imported"
				? { step: "done", storeId: state.storeId, counts: event.answer.counts }
				: {
						step: "refused",
						refusal: REFUSAL_OF_ANSWER[event.answer.refusal],
					};
		case "threw": {
			if (state.step !== "running") return state;
			const outcome = importOutcomeOfError(event.error);
			return outcome.kind === "refused"
				? { step: "refused", refusal: outcome.refusal }
				: { step: "failed", storeId: state.storeId, failure: outcome.failure };
		}
	}
}
