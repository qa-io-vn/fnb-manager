import type { SupabaseClient } from "@supabase/supabase-js";
import { RpcError, rpc } from "../lib/rpc";

// Quản lý → Góp ý (C18 seen from the counter, GA-054, ADR-076): what customers told the device's store from the app
// ("Góp ý cho quán"), read and answered by its owners and managers. A feedback is new until someone opens it (read),
// and answered once someone answers it (final); the customer reads the answer in the app. It never says who the
// customer is. A list of its own, not a kind of the M01 requests inbox: M01 draws the website's requests with a contact,
// an answer timer and accept / propose / decline, none of which a feedback has.

export const FEEDBACK_PATH = "/quan-ly/gop-y";

/** app.feedback_text's bound for the answer. */
export const ANSWER_MAX = 500;

export type FeedbackStatus = "new" | "read" | "answered";

/** A feedback as manager_feedback answers it. */
export interface Feedback {
	readonly id: string;
	readonly store: string | null;
	readonly status: FeedbackStatus;
	/** plain text with line breaks; shown as text, never as markup */
	readonly text: string;
	readonly rating: number | null;
	readonly order_no: string | null;
	readonly order_id: string | null;
	readonly created_at: string;
	readonly read_at: string | null;
	readonly read_by_name: string | null;
	readonly answer: string | null;
	readonly answered_at: string | null;
	readonly answered_by_name: string | null;
	readonly version: number;
}

export interface FeedbackList {
	readonly feedback: readonly Feedback[];
	/** nobody opened them yet */
	readonly new: number;
	/** new or read, not answered */
	readonly open: number;
}

export type ReadAnswer = {
	readonly state: "read";
	readonly changed: boolean;
	readonly feedback: Feedback;
};

export type AnswerResult =
	| {
			readonly state: "answered";
			readonly feedback: Feedback;
	  }
	| {
			/** someone read or answered it since it was opened: the feedback as it is now */
			readonly state: "conflict";
			readonly feedback: Feedback;
	  }
	| {
			readonly state: "refused";
			/** already_answered, answer_invalid, rate_limited */
			readonly refusal: string;
			readonly retry_at: string | null;
			readonly feedback: Feedback | null;
	  };

export const feedbackList = (client: SupabaseClient, store: string) =>
	rpc<FeedbackList>(client, "manager_feedback", {
		p_store: store,
		p_status: null,
		p_limit: 200,
	});

/** Opening a feedback: a new one becomes read with who and when; any other is left as it is. */
export const readFeedback = (client: SupabaseClient, feedback: string) =>
	rpc<ReadAnswer>(client, "manager_read_feedback", { p_feedback: feedback });

export const answerFeedback = (
	client: SupabaseClient,
	feedback: Pick<Feedback, "id" | "version">,
	answer: string,
) =>
	rpc<AnswerResult>(client, "manager_answer_feedback", {
		p_feedback: feedback.id,
		p_answer: answer,
		p_expected_version: feedback.version,
	});

const RANK: Readonly<Record<FeedbackStatus, number>> = {
	new: 0,
	read: 1,
	answered: 2,
};

/** The new first, then the read, then the answered; each newest first (as manager_feedback lists them). */
export function feedbackOrder(list: readonly Feedback[]): Feedback[] {
	return [...list].sort((a, b) => {
		if (RANK[a.status] !== RANK[b.status])
			return RANK[a.status] - RANK[b.status];
		if (a.created_at !== b.created_at)
			return b.created_at.localeCompare(a.created_at);
		return a.id.localeCompare(b.id);
	});
}

/** Whether it waits for an answer ("Chưa trả lời"). */
export function isOpen(feedback: Pick<Feedback, "status">): boolean {
	return feedback.status !== "answered";
}

/** The new ones nobody opened, for the Quản lý card; 0 for anything the server did not answer as a count. */
export function newCount(list: Pick<FeedbackList, "new"> | undefined): number {
	if (list === undefined) return 0;
	return Number.isSafeInteger(list.new) && list.new > 0 ? list.new : 0;
}

/** The answer as the database keeps it: CR LF read as a line break, spaces and line breaks around it dropped. */
export function answerText(text: string): string {
	return text
		.replace(/\r\n?/g, "\n")
		.normalize("NFC")
		.replace(/^[ \n\t]+|[ \n\t]+$/g, "");
}

/** How many characters of the answer count (code points of the kept text), for the "n/500" under the box. */
export function answerLength(text: string): number {
	return [...answerText(text)].length;
}

// a control character other than the line break: app.feedback_text refuses it
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are what the check looks for
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

/** Why an answer cannot be sent yet: empty, over 500 characters, a control character; null when it can. */
export function answerProblem(
	text: string,
): "empty" | "too_long" | "invalid" | null {
	const kept = answerText(text);
	if (kept === "") return "empty";
	if ([...kept].length > ANSWER_MAX) return "too_long";
	if (CONTROL.test(kept)) return "invalid";
	return null;
}

/** The words of an answer the server did not take. */
export function answerRefusalKey(result: AnswerResult): string {
	if (result.state === "conflict") return "feedback.conflict";
	if (result.state === "answered") return "feedback.answered";
	switch (result.refusal) {
		case "already_answered":
			return "feedback.alreadyAnswered";
		case "answer_invalid":
			return "feedback.answerInvalid";
		case "rate_limited":
			return "feedback.rateLimited";
		default:
			return "feedback.refused";
	}
}

/** The words of a call that failed. */
export function feedbackError(error: unknown): string {
	if (error instanceof RpcError && error.forbidden) return "common.forbidden";
	if (error instanceof RpcError && error.network) return "common.network";
	return "common.failed";
}
