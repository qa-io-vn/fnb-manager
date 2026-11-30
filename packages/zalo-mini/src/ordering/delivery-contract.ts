// Delivery's fields on the wire (ADR-078, online-ordering.md section 8 as built): the limits customer_place_order
// checks, the receiver's phone read as the database reads it (app.delivery_phone), and the request's delivery object.
// The app checks the fields here first so a field says what is wrong before anything is sent; the server checks every
// one again, prices the order and computes the fee. Nothing here stores or logs a field.

/** An address is one line of 1 to 200 characters once trimmed (app.order_deliveries). */
export const DELIVERY_ADDRESS_MAX = 200;
/** The receiver's name: 1 to 60 characters. */
export const RECEIVER_NAME_MAX = 60;
/** The note for the shipper: at most 100 characters, optional. */
export const DELIVERY_NOTE_MAX = 100;

/** Why a delivery failed (app.delivery_failure_reasons); another code is worded as "other". */
export const DELIVERY_FAILURE_REASONS = [
	"not_reachable",
	"refused",
	"address_wrong",
	"other",
] as const;
export type DeliveryFailureReason = (typeof DELIVERY_FAILURE_REASONS)[number];

/** The state customer_check_cart gives a delivery basket: no zone chosen, a zone not served, under its minimum, ok. */
export const DELIVERY_CHECK_STATES = [
	"no_zone",
	"zone_not_served",
	"below_minimum",
	"ok",
] as const;
export type DeliveryCheckState = (typeof DELIVERY_CHECK_STATES)[number];

/** The fields of C05's delivery block, in the order the screen shows them. */
export const DELIVERY_FIELDS = [
	"zone",
	"address",
	"receiverName",
	"receiverPhone",
	"note",
] as const;
export type DeliveryField = (typeof DELIVERY_FIELDS)[number];

export type DeliveryFieldProblem =
	| "required"
	| "too_long"
	| "control"
	| "invalid";

/** The refusals of customer_place_order that name one field, and that field (the screen focuses it). */
export const DELIVERY_FIELD_REFUSALS: Readonly<Record<string, DeliveryField>> =
	{
		zone_not_served: "zone",
		delivery_address_invalid: "address",
		receiver_name_invalid: "receiverName",
		receiver_phone_invalid: "receiverPhone",
		delivery_note_invalid: "note",
	};

/** What the customer typed, as the screen holds it. */
export interface DeliveryInput {
	readonly zone: string | null;
	readonly address: string;
	readonly receiverName: string;
	readonly receiverPhone: string;
	readonly note: string;
}

/** The request's delivery object (customer_place_order): strings or null, no other key. */
export interface DeliveryRequest {
	readonly zone: string | null;
	readonly address: string | null;
	readonly receiver_name: string | null;
	readonly receiver_phone: string | null;
	readonly note: string | null;
	readonly policy_version: string | null;
}

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLICY_VERSION_PATTERN = /^[a-z0-9][a-z0-9.-]{0,39}$/;
const LINE_BREAKS = /\r\n|[\r\n\t\v\f\u0085\u2028\u2029]/g;
/** A Vietnamese mobile in E.164: +84, then 3, 5, 7, 8 or 9 and eight digits (app.delivery_phone). */
const MOBILE_E164 = /^\+84[35789]\d{8}$/;

/** Characters as the database counts them (char_length): by code point, so an emoji is one. */
function characterCount(text: string): number {
	return [...text].length;
}

/** A control character or a bidirectional override, which the database refuses in a delivery field. */
function hasForbiddenCharacter(text: string): boolean {
	for (const character of text) {
		const code = character.codePointAt(0) ?? 0;
		if (
			code <= 0x1f ||
			(code >= 0x7f && code <= 0x9f) ||
			code === 0x200e ||
			code === 0x200f ||
			(code >= 0x202a && code <= 0x202e) ||
			(code >= 0x2066 && code <= 0x2069)
		)
			return true;
	}
	return false;
}

/** A field as it is sent: line breaks and tabs become a space, and the ends are trimmed (one line). */
export function oneLine(text: string): string {
	return text.replace(LINE_BREAKS, " ").trim();
}

/**
 * The receiver's phone in E.164 as the database reads it, or null: spaces, dots, dashes and brackets dropped, then
 * 0xxxxxxxxx (10 digits), 84xxxxxxxxx, +84xxxxxxxxx or 0084xxxxxxxxx with a mobile prefix (3, 5, 7, 8 or 9). A
 * landline (02x), an old 01x number, letters, 9 or 11 digits, or another country are null.
 */
export function deliveryPhone(text: string): string | null {
	let phone = text.replace(/[\s().-]/g, "");
	if (phone === "") return null;
	if (phone.startsWith("00")) phone = `+${phone.slice(2)}`;
	else if (/^0[1-9]\d{8,9}$/.test(phone)) phone = `+84${phone.slice(1)}`;
	else if (/^84[1-9]\d{8,9}$/.test(phone)) phone = `+${phone}`;
	return MOBILE_E164.test(phone) ? phone : null;
}

function textProblem(
	value: string,
	max: number,
	required: boolean,
): DeliveryFieldProblem | null {
	const line = oneLine(value);
	if (line === "") return required ? "required" : null;
	if (hasForbiddenCharacter(line)) return "control";
	if (characterCount(line) > max) return "too_long";
	return null;
}

/**
 * What is wrong with each field, as customer_place_order would refuse it: a zone is needed, the address (1-200) and
 * the receiver (1-60) are required, the phone is a Vietnamese mobile, the note is optional (at most 100). A field
 * without a problem is absent.
 */
export function deliveryProblems(
	input: DeliveryInput,
): Partial<Record<DeliveryField, DeliveryFieldProblem>> {
	const problems: Partial<Record<DeliveryField, DeliveryFieldProblem>> = {};
	if (input.zone === null || !UUID_PATTERN.test(input.zone))
		problems.zone = "required";
	const address = textProblem(input.address, DELIVERY_ADDRESS_MAX, true);
	if (address !== null) problems.address = address;
	const name = textProblem(input.receiverName, RECEIVER_NAME_MAX, true);
	if (name !== null) problems.receiverName = name;
	if (oneLine(input.receiverPhone) === "") problems.receiverPhone = "required";
	else if (deliveryPhone(input.receiverPhone) === null)
		problems.receiverPhone = "invalid";
	const note = textProblem(input.note, DELIVERY_NOTE_MAX, false);
	if (note !== null) problems.note = note;
	return problems;
}

/** The first field with a problem, in the screen's order, or null when every field is right. */
export function firstProblemField(
	problems: Partial<Record<DeliveryField, DeliveryFieldProblem>>,
): DeliveryField | null {
	return DELIVERY_FIELDS.find((field) => problems[field] !== undefined) ?? null;
}

/**
 * The request's delivery object: each text on one line and trimmed, the phone in E.164, an empty note as null, and
 * the version of the privacy notice the customer was shown. Refuses (throws) fields with a problem or a malformed
 * version, so a request the server would refuse as malformed is never built.
 */
export function deliveryRequest(
	input: DeliveryInput,
	policyVersion: string,
): DeliveryRequest {
	if (firstProblemField(deliveryProblems(input)) !== null)
		throw new Error("a delivery field has a problem");
	if (!POLICY_VERSION_PATTERN.test(policyVersion))
		throw new Error("the privacy notice's version is malformed");
	const note = oneLine(input.note);
	return {
		zone: input.zone,
		address: oneLine(input.address),
		receiver_name: oneLine(input.receiverName),
		receiver_phone: deliveryPhone(input.receiverPhone),
		note: note === "" ? null : note,
		policy_version: policyVersion,
	};
}
