import {
	type CustomerLanguage,
	readCustomerLanguage,
	type SetLanguageAnswer,
} from "../ordering/language-contract";
import type { LegalDocument } from "../session/types";
import {
	NOTICE_VERSION_PATTERN,
	readLegalDocument,
} from "../session/zalo-session-client";

export const CUSTOMER_FUNCTIONS = {
	home: "customer_home",
	wallet: "customer_wallet",
	memberCode: "customer_member_code",
	submitClaim: "customer_submit_claim",
	stopMarketing: "customer_stop_marketing",
	requestDeletion: "customer_request_deletion",
	rewards: "customer_coupons",
	redeem: "customer_redeem",
	vouchers: "customer_vouchers",
	confirmBill: "customer_confirm_bill",
	disputeBill: "customer_dispute_bill",
	submitCounterClaim: "customer_submit_counter_claim",
} as const;

export type CustomerFunction =
	(typeof CUSTOMER_FUNCTIONS)[keyof typeof CUSTOMER_FUNCTIONS];

export const CUSTOMER_SESSION_KIND = "customer";
export const CUSTOMER_SIGN_IN_FUNCTION = "zalo_customer_sign_in";
export const CUSTOMER_JOIN_FUNCTION = "customer_join";

export const MEMBER_CODE_REFRESH_SECONDS = 60;
export const MEMBER_CODE_VALID_SECONDS = 120;
export const MEMBER_CODE_PATTERN = /^\d{6}$/;
export const MAX_CLAIMS_PER_DAY = 3;
export const CLAIM_WINDOW_HOURS = 72;
export const MAX_CLAIM_AMOUNT = 100_000_000;
export const RECEIPT_NO_MAX_LENGTH = 40;
export const RECEIPT_NO_PATTERN = /^[^\s\p{Cc}]{1,40}$/u;
export const STORE_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const POLICY_VERSION_PATTERN = NOTICE_VERSION_PATTERN;
export const SCREEN_VERSION_PATTERN = NOTICE_VERSION_PATTERN;
export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const REFUSAL_NOT_MEMBER = "42501";
export const REFUSAL_INVALID = "22023";

export const WEEKDAYS = [
	"mon",
	"tue",
	"wed",
	"thu",
	"fri",
	"sat",
	"sun",
] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export type OpeningSpan = readonly [string, string];
export type OpeningHours = Readonly<Record<Weekday, readonly OpeningSpan[]>>;

export const LEDGER_KINDS = [
	"welcome",
	"earn",
	"redeem",
	"adjust",
	"expire",
	"reversal",
] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export const WELCOME_REASON = "welcome";

export const LEDGER_STATES = ["pending", "confirmed", "reversed"] as const;
export type LedgerState = (typeof LEDGER_STATES)[number];

export const MATCHED_PATHS = [
	"welcome",
	"phone",
	"member_code",
	"receipt_claim",
	"voucher",
	"manual",
	"bill",
] as const;
export type MatchedPath = (typeof MATCHED_PATHS)[number];

export const CLAIM_STATES = [
	"pending",
	"matched",
	"queued",
	"rejected",
	"expired",
] as const;
export type ClaimState = (typeof CLAIM_STATES)[number];

export const CLAIM_REASONS = [
	"daily_cap",
	"outside_window",
	"already_claimed",
	"already_earned",
	"amount_mismatch",
	"no_matching_invoice",
	"invoice_not_completed",
	"membership_inactive",
	"programme_inactive",
	"below_minimum",
	"excluded_phone",
	"excluded_source",
	"dismissed",
	"staff_mode",
] as const;
export type KnownClaimReason = (typeof CLAIM_REASONS)[number];

export const REWARD_KINDS = [
	"free_item",
	"percent_off",
	"amount_off",
	"free_upgrade",
] as const;
export type RewardKind = (typeof REWARD_KINDS)[number];

export const REDEEM_REFUSALS = [
	"membership_inactive",
	"store_unavailable",
	"programme_inactive",
	"coupon_unavailable",
	"rail_not_ready",
	"already_held",
	"member_limit_reached",
	"insufficient_stamps",
	"insufficient_points",
	"no_code_available",
] as const;
export type KnownRedeemRefusal = (typeof REDEEM_REFUSALS)[number];

export const VOUCHER_STATES = [
	"held",
	"expired",
	"used",
	"returned",
	"cancelled",
] as const;
export type VoucherState = (typeof VOUCHER_STATES)[number];

export const REDEEM_PAYLOAD_PREFIX = "fnb-redeem:1:";

export const DELETION_STATUSES = [
	"received",
	"in_progress",
	"completed",
	"rejected",
] as const;
export type DeletionStatus = (typeof DELETION_STATUSES)[number];

export const JOIN_REFUSALS = [
	"loyalty_consent_required",
	"policy_outdated",
	"unknown_store",
	"phone_in_use",
	"phone_token_used",
	"phone_token_refused",
	"zalo_unavailable",
	"no_programme",
] as const;
export type JoinRefusal = (typeof JOIN_REFUSALS)[number];

export type IsoDate = string;

export const PROGRAMME_STATUSES = ["active", "paused", "ended"] as const;
export type ProgrammeStatus = (typeof PROGRAMME_STATUSES)[number];

export interface ProgrammeTier {
	readonly code: string;
	readonly name: string;
	readonly minPoints: number;
}

export interface Programme {
	readonly name: string;
	readonly status: ProgrammeStatus | null;
	readonly startsOn: IsoDate | null;
	readonly endsOn: IsoDate | null;
	readonly stampsPerCard: number;
	readonly welcomeStamps: number;
	readonly stampValidityMonths: number | null;
	readonly pointsEnabled: boolean;
	readonly pointsExpiryMonths: number | null;
	readonly claimsPerDay: number;
	readonly claimWindowHours: number;
	readonly summary: string | null;
	readonly stampRule: string | null;
	readonly pointsRule: string | null;
	readonly rewardSummary: string | null;
	readonly retentionMonths: number | null;
	readonly tiers: readonly ProgrammeTier[];
}

export const RECEIPT_NUMBER_RESETS = [
	"daily",
	"yearly",
	"never",
	"unknown",
] as const;
export type ReceiptNumbersReset = (typeof RECEIPT_NUMBER_RESETS)[number];

/**
 * How a store confirms an earn: pos_sync matches the POS's synced invoices (paths A to C); staff has a staff member
 * record the paper bill and the customer confirm its total blind (path E, no POS).
 */
export const STORE_CONFIRMATIONS = ["pos_sync", "staff"] as const;
export type StoreConfirmation = (typeof STORE_CONFIRMATIONS)[number];

export interface CustomerStore {
	readonly code: string;
	readonly name: string;
	readonly address: string | null;
	readonly openingHours: OpeningHours;
	readonly receiptNumbersReset: ReceiptNumbersReset;
	readonly confirmation: StoreConfirmation;
	/** the store shows a rotating counter QR the customer claims with (staff mode with self claims) */
	readonly counterClaims: boolean;
	/** what the store tells its customers (C08, ADR-076), each only when the store set it */
	readonly contactPhone: string | null;
	readonly wifi: StoreWifi | null;
	readonly seller: StoreSeller | null;
	readonly booking: StoreBooking | null;
}

/** A store's Wi-Fi: the network and its password (null for an open network). */
export interface StoreWifi {
	readonly name: string;
	readonly password: string | null;
}

/** The seller's information of the Mini App agreement: any of them may be unset. */
export interface StoreSeller {
	readonly name: string | null;
	readonly registrationNo: string | null;
	readonly address: string | null;
}

/** A store that takes bookings: the minutes it promises to answer one in. */
export interface StoreBooking {
	readonly answerMinutes: number | null;
}

/** A phone as the server keeps it: E.164. */
export const E164_PATTERN = /^[+][1-9][0-9]{7,14}$/;

export interface MenuHighlight {
	readonly id: string;
	readonly name: string;
	readonly description: string | null;
	readonly category: string | null;
	readonly storeCodes: readonly string[] | null;
}

export interface CustomerLegal {
	readonly entityName: string | null;
	readonly policyVersion: string | null;
	readonly documents: readonly LegalDocument[];
}

export const NO_LEGAL: CustomerLegal = {
	entityName: null,
	policyVersion: null,
	documents: [],
};

export interface CustomerHome {
	readonly programme: Programme | null;
	readonly oaId: string | null;
	readonly legal: CustomerLegal;
	readonly stores: readonly CustomerStore[];
	readonly menu: readonly MenuHighlight[];
	/**
	 * the language the signed-in customer chose (ADR-080), which a phone that never chose adopts; the reader always
	 * fills it (follow_zalo from a server before it)
	 */
	readonly language?: CustomerLanguage;
}

export interface MemberCard {
	readonly programmeName: string;
	readonly displayName: string;
	readonly phoneMasked: string;
	readonly memberSince: IsoDate;
	readonly purchases: number;
}

export interface StampCard {
	readonly id: string;
	readonly name: string;
	readonly stamps: number;
	readonly stampsPerCard: number;
	readonly pending: number;
	/**
	 * ADR-047: the last day the next stamp to end is valid ("valid through"), a
	 * date the app shows as it is, never with a time.
	 */
	readonly validThrough: IsoDate | null;
	/** The instant it ends (the midnight closing that day); null from an older server. */
	readonly expiresAt: number | null;
}

/** The next points to end: how many, the last day they are valid and the instant they end. */
export interface ExpiringPoints {
	readonly points: number;
	readonly validThrough: IsoDate;
	readonly expiresAt: number | null;
}

export interface PointsBalance {
	readonly balance: number;
	readonly pending: number;
	readonly expiring: ExpiringPoints | null;
}

export interface TierStatus {
	readonly code: string;
	readonly name: string;
	readonly nextName: string | null;
	readonly pointsToNext: number | null;
}

export interface LedgerEntry {
	readonly id: string;
	readonly at: string;
	readonly kind: LedgerKind;
	readonly state: LedgerState;
	readonly stamps: number;
	readonly points: number;
	readonly reason: string | null;
	readonly storeName: string | null;
	readonly receiptNo: string | null;
	readonly matchedPath: MatchedPath | null;
}

export interface ClaimRecord {
	readonly id: string;
	readonly storeName: string;
	readonly receiptNo: string;
	readonly businessDate: IsoDate;
	readonly submittedAt: string;
	readonly state: ClaimState;
	readonly reason: string | null;
}

/** A staff-recorded bill waiting for the customer's blind total: it never carries the total the staff member typed. */
export interface BillToConfirm {
	readonly id: string;
	readonly storeName: string;
	readonly billNo: string;
	readonly recordedAt: string;
	readonly confirmBy: string;
}

export const COUNTER_CLAIM_RECORD_STATES = [
	"awaiting_staff",
	"queued",
	"confirmed",
	"rejected",
	"expired",
	"reversed",
] as const;
export type CounterClaimRecordState =
	(typeof COUNTER_CLAIM_RECORD_STATES)[number];

/**
 * A bill the customer claimed with the counter QR, as the wallet lists it (G-92): those still waiting, and those sent
 * in the last 7 days. It never carries a total.
 */
export interface CounterClaimRecord {
	readonly id: string;
	readonly storeName: string;
	readonly billNo: string;
	readonly submittedAt: string;
	readonly state: CounterClaimRecordState;
	/** until when a staff member can answer it, while it waits for one */
	readonly waitingUntil: string | null;
	readonly decidedAt: string | null;
}

export interface Wallet {
	readonly card: MemberCard;
	readonly stampCards: readonly StampCard[];
	readonly points: PointsBalance;
	readonly tier: TierStatus | null;
	readonly marketingConsent: boolean;
	/** the language the member chose in Tôi → Cài đặt (ADR-080): follow_zalo until they choose */
	readonly language: CustomerLanguage;
	readonly history: readonly LedgerEntry[];
	readonly claims: readonly ClaimRecord[];
	readonly claimsToday: number;
	readonly claimsPerDay: number;
	readonly billsToConfirm: readonly BillToConfirm[];
	readonly counterClaims: readonly CounterClaimRecord[];
	readonly deletionRequest: DeletionRequest | null;
}

export interface MemberCode {
	readonly code: string;
	readonly qrPayload: string;
	readonly storeCode: string;
	readonly storeName: string;
	readonly issuedAt: number;
	readonly refreshAt: number;
	readonly expiresAt: number;
}

export interface ClaimInput {
	readonly store: string;
	readonly receiptNo: string;
	readonly amount: number;
	readonly businessDate: IsoDate;
}

export interface ClaimResult {
	readonly claimId: string | null;
	readonly state: ClaimState;
	readonly reason: string | null;
	readonly claimsLeftToday: number;
}

export interface MarketingStop {
	readonly marketingConsent: false;
	readonly stoppedAt: string;
}

export interface DeletionRequest {
	readonly requestId: string;
	readonly status: DeletionStatus;
	readonly requestedAt: string;
	readonly firstResponseDueAt: string | null;
	readonly completionDueAt: string | null;
}

export interface CustomerProfile {
	readonly tenantId: string;
	readonly customerId: string | null;
	readonly displayName: string | null;
}

export interface CustomerSession {
	readonly accessToken: string;
	readonly refreshToken: string;
	readonly expiresAt: number;
	readonly customer: CustomerProfile;
	/** When zalo-session last read the customer (ms since the epoch); see StoredSession.profileAt. */
	readonly profileAt?: number;
}

export interface JoinRequest {
	readonly phoneToken: string;
	readonly loyaltyConsent: true;
	readonly marketingConsent: boolean;
	readonly policyVersion: string;
	readonly screenVersion: string;
	readonly store: string | null;
	readonly shownAt: number;
}

export interface JoinOutcome {
	readonly membershipId: string;
	readonly welcomeStamps: number;
	readonly alreadyMember: boolean;
}

export interface CustomerSessionAnswer {
	readonly session: CustomerSession;
	readonly joined: JoinOutcome | null;
}

export interface Reward {
	readonly id: string;
	readonly rewardKey: string;
	readonly name: string;
	readonly description: string | null;
	readonly kind: RewardKind;
	readonly percent: number | null;
	readonly itemNames: readonly string[];
	readonly costStamps: number;
	readonly costPoints: number;
	readonly storeCodes: readonly string[] | null;
	readonly validFrom: IsoDate | null;
	readonly validUntil: IsoDate | null;
	readonly holdHours: number;
	readonly perMemberLimit: number | null;
	readonly redeemed: number;
	readonly liveRedemptionId: string | null;
	readonly affordable: boolean;
	readonly stampsShort: number;
	readonly pointsShort: number;
	readonly available: boolean;
	readonly unavailableReason: string | null;
}

export interface HeldVoucher {
	readonly redemptionId: string;
	readonly couponId: string;
	readonly code: string;
	readonly qrPayload: string;
	readonly storeCode: string | null;
	readonly storeName: string | null;
	readonly heldAt: number;
	readonly holdExpiresAt: number;
	readonly stampsSpent: number;
	readonly pointsSpent: number;
}

export type RedeemResult =
	| {
			readonly outcome: "held";
			readonly voucher: HeldVoucher;
			readonly stamps: number | null;
			readonly points: number | null;
	  }
	| {
			readonly outcome: "refused";
			readonly refusal: string;
			readonly stamps: number | null;
			readonly points: number | null;
	  };

export interface Voucher {
	readonly redemptionId: string;
	readonly couponId: string;
	readonly name: string;
	readonly kind: RewardKind;
	readonly percent: number | null;
	readonly storeCode: string | null;
	readonly storeName: string | null;
	readonly code: string | null;
	readonly qrPayload: string | null;
	readonly state: VoucherState;
	readonly heldAt: number;
	readonly holdExpiresAt: number | null;
	readonly verified: boolean;
	readonly confirmedAt: number | null;
	readonly releasedAt: number | null;
	readonly stampsSpent: number;
	readonly pointsSpent: number;
}

export const MAX_EVIDENCE_LEVEL = 3;

export const BILL_CONFIRM_STATES = [
	"confirmed",
	"queued",
	"awaiting_customer",
	"refused",
] as const;
export type BillConfirmState = (typeof BILL_CONFIRM_STATES)[number];

export const BILL_REFUSALS = [
	"unknown_bill",
	"already_answered",
	"too_late",
] as const;
export type KnownBillRefusal = (typeof BILL_REFUSALS)[number];

export interface BillConfirmResult {
	readonly state: BillConfirmState;
	readonly refusal: string | null;
	readonly evidenceLevel: number | null;
}

export const BILL_DISPUTE_STATES = ["reversed", "refused"] as const;
export type BillDisputeState = (typeof BILL_DISPUTE_STATES)[number];

export interface BillDisputeResult {
	readonly state: BillDisputeState;
	readonly refusal: string | null;
}

export const COUNTER_QR_PREFIX = "fnb-counter:1:";
/** fnb-counter:1:<store code>:<12 characters of A-H, J-N, P-Z and 2-9>, as customer_submit_counter_claim reads it */
export const COUNTER_QR_PATTERN =
	/^fnb-counter:1:[A-Za-z0-9][A-Za-z0-9._-]{0,63}:[A-HJ-NP-Z2-9]{12}$/;

export interface CounterQr {
	readonly payload: string;
	readonly storeCode: string;
}

export const COUNTER_CLAIM_STATES = [
	"awaiting_staff",
	"confirmed",
	"refused",
] as const;
export type CounterClaimState = (typeof COUNTER_CLAIM_STATES)[number];

export const COUNTER_CLAIM_REFUSALS = [
	"locked",
	"code_unknown",
	"wrong_store",
	"not_available",
	"code_expired",
	"code_used",
	"daily_limit",
	"staff_phone",
	"over_bill_limit",
	"bill_used",
	"bill_conflict",
	"below_minimum",
	"membership_inactive",
	"no_programme",
	"store_daily_cap",
] as const;
export type KnownCounterClaimRefusal = (typeof COUNTER_CLAIM_REFUSALS)[number];

export interface CounterClaimInput {
	readonly qr: string;
	readonly billNo: string;
	readonly total: number;
}

export interface CounterClaimResult {
	readonly state: CounterClaimState;
	readonly refusal: string | null;
	readonly billId: string | null;
	readonly evidenceLevel: number | null;
	readonly stampsEarned: number | null;
	readonly pointsEarned: number | null;
	readonly expiresAt: number | null;
	readonly retryAt: number | null;
}

export interface LoyaltyClient {
	home(): Promise<CustomerHome>;
	rewards(store: string | null): Promise<readonly Reward[]>;
	redeem(couponId: string, store: string): Promise<RedeemResult>;
	vouchers(): Promise<readonly Voucher[]>;
	wallet(): Promise<Wallet>;
	memberCode(store: string): Promise<MemberCode>;
	submitClaim(input: ClaimInput): Promise<ClaimResult>;
	stopMarketing(): Promise<MarketingStop>;
	requestDeletion(): Promise<DeletionRequest>;
	confirmBill(billId: string, total: number): Promise<BillConfirmResult>;
	disputeBill(billId: string): Promise<BillDisputeResult>;
	submitCounterClaim(input: CounterClaimInput): Promise<CounterClaimResult>;
	/** Tôi → Cài đặt → "Ngôn ngữ" (ADR-080): keeps the member's language on their login (customer_set_language) */
	setLanguage(language: CustomerLanguage): Promise<SetLanguageAnswer>;
}

type Row = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Row {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(what: string): never {
	throw new Error(`the loyalty answer has no valid ${what}`);
}

function record(value: unknown, what: string): Row {
	return isRecord(value) ? value : invalid(what);
}

function list(value: unknown, what: string): readonly unknown[] {
	return Array.isArray(value) ? value : invalid(what);
}

function text(value: unknown, what: string): string {
	return typeof value === "string" && value.trim() !== ""
		? value
		: invalid(what);
}

function optionalText(value: unknown, what: string): string | null {
	if (value === null || value === undefined) return null;
	return typeof value === "string" ? value.trim() || null : invalid(what);
}

function count(value: unknown, what: string): number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0
		? value
		: invalid(what);
}

function optionalCount(value: unknown, what: string): number | null {
	return value === null || value === undefined ? null : count(value, what);
}

function signedCount(value: unknown, what: string): number {
	return typeof value === "number" && Number.isInteger(value)
		? value
		: invalid(what);
}

function flag(value: unknown, what: string): boolean {
	return typeof value === "boolean" ? value : invalid(what);
}

function isoDate(value: unknown, what: string): IsoDate {
	return typeof value === "string" && ISO_DATE_PATTERN.test(value)
		? value
		: invalid(what);
}

function optionalIsoDate(value: unknown, what: string): IsoDate | null {
	return value === null || value === undefined ? null : isoDate(value, what);
}

function instant(value: unknown, what: string): string {
	return typeof value === "string" && !Number.isNaN(Date.parse(value))
		? value
		: invalid(what);
}

function optionalDay(value: unknown, what: string): IsoDate | null {
	if (value === null || value === undefined) return null;
	return typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)
		? value.slice(0, 10)
		: invalid(what);
}

function instantMs(value: unknown, what: string): number {
	return Date.parse(instant(value, what));
}

function oneOf<T extends string>(
	allowed: readonly T[],
	value: unknown,
	what: string,
): T {
	return allowed.find((candidate) => candidate === value) ?? invalid(what);
}

function optionalOneOf<T extends string>(
	allowed: readonly T[],
	value: unknown,
	what: string,
): T | null {
	return value === null || value === undefined
		? null
		: oneOf(allowed, value, what);
}

const REASON_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

function optionalReason(value: unknown, what: string): string | null {
	if (value === null || value === undefined) return null;
	return typeof value === "string" && REASON_PATTERN.test(value)
		? value
		: invalid(what);
}

export function knownClaimReason(
	reason: string | null,
): KnownClaimReason | null {
	return CLAIM_REASONS.find((name) => name === reason) ?? null;
}

const OPENING_TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$|^24:00$/;

export function readOpeningHours(value: unknown): OpeningHours {
	const hours = isRecord(value) ? value : {};
	return Object.fromEntries(
		WEEKDAYS.map((weekday) => {
			const spans = Array.isArray(hours[weekday]) ? hours[weekday] : [];
			return [
				weekday,
				(spans as readonly unknown[]).flatMap((span) => {
					if (!Array.isArray(span)) return [];
					const [open, close] = span;
					return typeof open === "string" &&
						typeof close === "string" &&
						OPENING_TIME.test(open) &&
						OPENING_TIME.test(close)
						? [[open, close] as const]
						: [];
				}),
			];
		}),
	) as unknown as OpeningHours;
}

function readTier(value: unknown): ProgrammeTier {
	const row = record(value, "tier");
	return {
		code: text(row.code, "tier code"),
		name: text(row.name, "tier name"),
		minPoints: count(row.min_points, "tier threshold"),
	};
}

export function readProgramme(value: unknown): Programme {
	const row = record(value, "programme");
	const stampsPerCard = count(row.stamps_per_card, "stamps per card");
	if (stampsPerCard < 1) invalid("stamps per card");
	const claimWindowHours = count(
		row.receipt_claim_window_hours ?? CLAIM_WINDOW_HOURS,
		"claim window",
	);
	if (claimWindowHours < 1) invalid("claim window");
	const pointsRule = optionalText(row.points_rule, "points rule");
	return {
		name: text(row.name, "programme name"),
		status: optionalOneOf(PROGRAMME_STATUSES, row.status, "programme status"),
		startsOn: optionalIsoDate(row.starts_on, "programme start"),
		endsOn: optionalIsoDate(row.ends_on, "programme end"),
		stampsPerCard,
		welcomeStamps: count(row.welcome_stamps, "welcome stamps"),
		stampValidityMonths: optionalCount(
			row.stamp_validity_months,
			"stamp validity",
		),
		pointsEnabled:
			row.points_enabled === undefined || row.points_enabled === null
				? pointsRule !== null
				: flag(row.points_enabled, "points flag"),
		pointsExpiryMonths: optionalCount(
			row.points_expiry_months,
			"points expiry",
		),
		claimsPerDay: count(
			row.receipt_claims_per_day ?? MAX_CLAIMS_PER_DAY,
			"claims per day",
		),
		claimWindowHours,
		summary: optionalText(row.summary, "programme summary"),
		stampRule: optionalText(row.stamp_rule, "stamp rule"),
		pointsRule,
		rewardSummary: optionalText(row.reward_summary, "reward summary"),
		retentionMonths: optionalCount(row.retention_months, "retention"),
		tiers: list(row.tiers ?? [], "tiers").map(readTier),
	};
}

export function readCustomerStore(value: unknown): CustomerStore {
	const row = record(value, "store");
	const code = text(row.code, "store code");
	if (!STORE_CODE_PATTERN.test(code)) invalid("store code");
	return {
		code,
		name: text(row.name, "store name"),
		address: optionalText(row.address, "store address"),
		openingHours: readOpeningHours(row.opening_hours),
		receiptNumbersReset: readReceiptNumbersReset(row.receipt_numbers_reset),
		confirmation:
			row.confirmation === null || row.confirmation === undefined
				? "pos_sync"
				: oneOf(STORE_CONFIRMATIONS, row.confirmation, "store confirmation"),
		counterClaims:
			row.counter_claims === null || row.counter_claims === undefined
				? false
				: flag(row.counter_claims, "store counter claims"),
		contactPhone: readContactPhone(row.contact_phone),
		wifi: readStoreWifi(row.wifi),
		seller: readStoreSeller(row.seller),
		booking: readStoreBooking(row.booking),
	};
}

function readContactPhone(value: unknown): string | null {
	if (value === null || value === undefined) return null;
	return typeof value === "string" && E164_PATTERN.test(value)
		? value
		: invalid("store phone");
}

function readStoreWifi(value: unknown): StoreWifi | null {
	if (value === null || value === undefined) return null;
	const row = record(value, "store Wi-Fi");
	const password = optionalText(row.password, "store Wi-Fi password");
	return {
		name: text(row.name, "store Wi-Fi name"),
		password: password === "" ? null : password,
	};
}

function readStoreSeller(value: unknown): StoreSeller | null {
	if (value === null || value === undefined) return null;
	const row = record(value, "store seller");
	return {
		name: optionalText(row.name, "seller name"),
		registrationNo: optionalText(row.registration_no, "seller number"),
		address: optionalText(row.address, "seller address"),
	};
}

function readStoreBooking(value: unknown): StoreBooking | null {
	if (value === null || value === undefined) return null;
	const row = record(value, "store booking");
	return {
		answerMinutes: optionalCount(row.answer_minutes, "booking answer minutes"),
	};
}

export function readReceiptNumbersReset(value: unknown): ReceiptNumbersReset {
	return RECEIPT_NUMBER_RESETS.find((reset) => reset === value) ?? "unknown";
}

export function readMenuHighlight(value: unknown): MenuHighlight {
	const row = record(value, "menu highlight");
	const stores =
		row.store_codes === null || row.store_codes === undefined
			? null
			: list(row.store_codes, "menu stores").map((code) =>
					text(code, "menu store"),
				);
	return {
		id: text(row.id, "menu id"),
		name: text(row.name, "menu name"),
		description: optionalText(row.description, "menu description"),
		category: optionalText(row.category, "menu category"),
		storeCodes: stores,
	};
}

export function readCustomerLegal(value: unknown): CustomerLegal {
	if (value === null || value === undefined) return NO_LEGAL;
	const row = record(value, "legal texts");
	const policyVersion = optionalText(row.policy_version, "policy version");
	if (policyVersion !== null && !POLICY_VERSION_PATTERN.test(policyVersion))
		invalid("policy version");
	return {
		entityName: optionalText(row.entity_name, "legal entity"),
		policyVersion,
		documents: list(row.documents ?? [], "legal documents").map(
			(document) => readLegalDocument(document) ?? invalid("legal document"),
		),
	};
}

export function readCustomerHome(value: unknown): CustomerHome {
	const row = record(value, "home");
	return {
		programme:
			row.programme === null || row.programme === undefined
				? null
				: readProgramme(row.programme),
		oaId: optionalText(row.oa_id, "Official Account"),
		legal: readCustomerLegal(row.legal),
		stores: list(row.stores, "stores").map(readCustomerStore),
		menu: list(row.menu ?? [], "menu").map(readMenuHighlight),
		language: readCustomerLanguage(row.language),
	};
}

function readMemberCard(value: unknown): MemberCard {
	const row = record(value, "member card");
	return {
		programmeName: text(row.programme_name, "card programme"),
		displayName: text(row.display_name, "card name"),
		phoneMasked: text(row.phone_masked, "card phone"),
		memberSince: isoDate(row.member_since, "member since"),
		purchases: count(row.purchases, "purchases"),
	};
}

function readStampCard(value: unknown): StampCard {
	const row = record(value, "stamp card");
	const stampsPerCard = count(row.stamps_per_card, "stamps per card");
	if (stampsPerCard < 1) invalid("stamps per card");
	return {
		id: text(row.id, "stamp card id"),
		name: text(row.name, "stamp card name"),
		stamps: count(row.stamps, "stamps"),
		stampsPerCard,
		pending: count(row.pending ?? 0, "pending stamps"),
		// valid_through since ADR-047; expires_on carries the same last day
		validThrough: optionalDay(
			row.valid_through ?? row.expires_on,
			"stamp expiry",
		),
		expiresAt: optionalInstantMs(row.expires_at, "stamp expiry instant"),
	};
}

function readPoints(value: unknown): PointsBalance {
	const row = record(value, "points");
	const expiring =
		row.expiring === null || row.expiring === undefined
			? null
			: record(row.expiring, "expiring points");
	return {
		balance: signedCount(row.balance, "points balance"),
		pending: count(row.pending ?? 0, "pending points"),
		expiring:
			expiring === null
				? null
				: {
						points: count(expiring.points, "expiring points"),
						validThrough: isoDate(
							expiring.valid_through ?? expiring.on,
							"points expiry",
						),
						expiresAt: optionalInstantMs(
							expiring.expires_at,
							"points expiry instant",
						),
					},
	};
}

function readTierStatus(value: unknown): TierStatus | null {
	if (value === null || value === undefined) return null;
	const row = record(value, "tier");
	return {
		code: text(row.code, "tier code"),
		name: text(row.name, "tier name"),
		nextName: optionalText(row.next_name, "next tier"),
		pointsToNext:
			row.points_to_next === null || row.points_to_next === undefined
				? null
				: count(row.points_to_next, "points to the next tier"),
	};
}

export function readLedgerEntry(value: unknown): LedgerEntry {
	const row = record(value, "history entry");
	return {
		id: text(row.id, "history id"),
		at: instant(row.at, "history time"),
		kind: oneOf(LEDGER_KINDS, row.kind, "history kind"),
		state: oneOf(LEDGER_STATES, row.state, "history state"),
		stamps: signedCount(row.stamps ?? 0, "history stamps"),
		points: signedCount(row.points ?? 0, "history points"),
		reason: optionalText(row.reason, "history reason"),
		storeName: optionalText(row.store_name, "history store"),
		receiptNo: optionalText(row.receipt_no, "history receipt"),
		matchedPath: optionalOneOf(MATCHED_PATHS, row.matched_path, "match path"),
	};
}

export function readClaimRecord(value: unknown): ClaimRecord {
	const row = record(value, "claim");
	return {
		id: text(row.id, "claim id"),
		storeName: text(row.store_name, "claim store"),
		receiptNo: text(row.receipt_no, "claim receipt"),
		businessDate: isoDate(row.business_date, "claim date"),
		submittedAt: instant(row.submitted_at, "claim time"),
		state: oneOf(CLAIM_STATES, row.state, "claim state"),
		reason: optionalReason(row.reason, "claim reason"),
	};
}

export function readBillToConfirm(value: unknown): BillToConfirm {
	const row = record(value, "bill to confirm");
	const id = text(row.id, "bill id");
	if (!UUID_PATTERN.test(id)) invalid("bill id");
	const billNo = text(row.bill_no, "bill number");
	if (!RECEIPT_NO_PATTERN.test(billNo)) invalid("bill number");
	const recordedAt = instant(row.recorded_at, "bill time");
	const confirmBy = instant(row.confirm_by, "bill deadline");
	if (Date.parse(confirmBy) <= Date.parse(recordedAt)) invalid("bill deadline");
	// Only these fields are kept: a total in the row (the staff member's reading) never reaches the screen.
	return {
		id,
		storeName: text(row.store_name, "bill store"),
		billNo,
		recordedAt,
		confirmBy,
	};
}

export function readCounterClaimRecord(value: unknown): CounterClaimRecord {
	const row = record(value, "counter claim");
	const id = text(row.id, "counter claim id");
	if (!UUID_PATTERN.test(id)) invalid("counter claim id");
	const billNo = text(row.bill_no, "counter claim number");
	if (!RECEIPT_NO_PATTERN.test(billNo)) invalid("counter claim number");
	const state = oneOf(
		COUNTER_CLAIM_RECORD_STATES,
		row.state,
		"counter claim state",
	);
	const waitingUntil = optionalInstant(
		row.waiting_until,
		"counter claim deadline",
	);
	if ((state === "awaiting_staff") !== (waitingUntil !== null))
		invalid("counter claim deadline");
	// Only these fields are kept: a total in the row never reaches the screen.
	return {
		id,
		storeName: text(row.store_name, "counter claim store"),
		billNo,
		submittedAt: instant(row.submitted_at, "counter claim time"),
		state,
		waitingUntil,
		decidedAt: optionalInstant(row.decided_at, "counter claim decision"),
	};
}

export function readWallet(value: unknown): Wallet {
	const row = record(value, "wallet");
	return {
		card: readMemberCard(row.card),
		stampCards: list(row.stamp_cards, "stamp cards").map(readStampCard),
		points: readPoints(row.points),
		tier: readTierStatus(row.tier),
		marketingConsent: flag(row.marketing_consent, "marketing consent"),
		language: readCustomerLanguage(row.language),
		history: list(row.history, "history").map(readLedgerEntry),
		claims: list(row.claims ?? [], "claims").map(readClaimRecord),
		claimsToday: count(row.claims_today, "claims today"),
		claimsPerDay: count(
			row.claims_per_day ?? MAX_CLAIMS_PER_DAY,
			"claims per day",
		),
		billsToConfirm: list(row.bills_to_confirm ?? [], "bills to confirm").map(
			readBillToConfirm,
		),
		counterClaims: list(row.counter_claims ?? [], "counter claims").map(
			readCounterClaimRecord,
		),
		deletionRequest:
			row.deletion_request === null || row.deletion_request === undefined
				? null
				: readDeletionRequest(row.deletion_request),
	};
}

export function readMemberCode(value: unknown): MemberCode {
	const row = record(value, "member code");
	const code = text(row.code, "member code");
	if (!MEMBER_CODE_PATTERN.test(code)) invalid("member code");
	const expiresAt = instantMs(row.expires_at, "member code expiry");
	const issuedAt =
		row.issued_at === null || row.issued_at === undefined
			? expiresAt - MEMBER_CODE_VALID_SECONDS * 1000
			: instantMs(row.issued_at, "member code issue time");
	const refreshAt =
		row.refresh_at === null || row.refresh_at === undefined
			? Math.min(issuedAt + MEMBER_CODE_REFRESH_SECONDS * 1000, expiresAt)
			: instantMs(row.refresh_at, "member code refresh time");
	if (!(issuedAt <= refreshAt && refreshAt <= expiresAt))
		invalid("member code times");
	return {
		code,
		qrPayload: optionalText(row.qr_payload, "member code payload") ?? code,
		storeCode: text(row.store_code, "member code store"),
		storeName: text(row.store_name, "member code store name"),
		issuedAt,
		refreshAt,
		expiresAt,
	};
}

export function readClaimResult(value: unknown): ClaimResult {
	const row = record(value, "claim result");
	const state = oneOf(CLAIM_STATES, row.state, "claim result state");
	const reason = optionalReason(row.reason, "claim reason");
	if (state === "rejected" && reason === null) invalid("claim reason");
	return {
		claimId: optionalText(row.claim_id, "claim id"),
		state,
		reason,
		claimsLeftToday: count(row.claims_left_today, "claims left today"),
	};
}

export function readMarketingStop(value: unknown): MarketingStop {
	const row = record(value, "marketing answer");
	if (row.marketing_consent !== false) invalid("marketing answer");
	return {
		marketingConsent: false,
		stoppedAt: instant(row.stopped_at, "marketing stop time"),
	};
}

export function readDeletionRequest(value: unknown): DeletionRequest {
	const row = record(value, "deletion request");
	return {
		requestId: text(row.request_id, "deletion request id"),
		status:
			row.status === undefined && row.state === "open"
				? "received"
				: oneOf(DELETION_STATUSES, row.status, "deletion request status"),
		requestedAt: instant(row.requested_at, "deletion request time"),
		firstResponseDueAt: optionalInstant(
			row.first_response_due_at,
			"deletion reply deadline",
		),
		completionDueAt: optionalInstant(
			row.completion_due_at,
			"deletion deadline",
		),
	};
}

function optionalInstant(value: unknown, what: string): string | null {
	return value === null || value === undefined ? null : instant(value, what);
}

function numberOrNull(value: unknown, what: string): number | null {
	if (value === null || value === undefined) return null;
	const parsed =
		typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	return typeof parsed === "number" && Number.isFinite(parsed)
		? parsed
		: invalid(what);
}

function textList(value: unknown, what: string): readonly string[] {
	if (value === null || value === undefined) return [];
	return list(value, what).map((entry) => text(entry, what));
}

function optionalInstantMs(value: unknown, what: string): number | null {
	return value === null || value === undefined ? null : instantMs(value, what);
}

export function knownRedeemRefusal(
	refusal: string | null,
): KnownRedeemRefusal | null {
	return REDEEM_REFUSALS.find((name) => name === refusal) ?? null;
}

export function readReward(value: unknown): Reward {
	const row = record(value, "reward");
	const costStamps = count(row.cost_stamps ?? 0, "reward stamps");
	const costPoints = count(row.cost_points ?? 0, "reward points");
	if (costStamps === 0 && costPoints === 0) invalid("reward cost");
	return {
		id: text(row.coupon_id, "reward id"),
		rewardKey: text(row.reward_key, "reward key"),
		name: text(row.name, "reward name"),
		description: optionalText(row.description, "reward description"),
		kind: oneOf(REWARD_KINDS, row.reward_kind, "reward kind"),
		percent: numberOrNull(row.reward_percent, "reward percentage"),
		itemNames: textList(row.reward_item_names, "reward items"),
		costStamps,
		costPoints,
		storeCodes:
			row.store_codes === null || row.store_codes === undefined
				? null
				: textList(row.store_codes, "reward stores"),
		validFrom: optionalIsoDate(row.valid_from, "reward start"),
		validUntil: optionalIsoDate(row.valid_until, "reward end"),
		holdHours: count(row.hold_hours ?? 24, "hold hours"),
		perMemberLimit: optionalCount(row.per_member_limit, "member limit"),
		redeemed: count(row.redeemed ?? 0, "redeemed count"),
		liveRedemptionId: optionalText(row.live_redemption_id, "live redemption"),
		affordable: flag(row.affordable, "affordability"),
		stampsShort: count(row.stamps_short ?? 0, "stamps short"),
		pointsShort: count(row.points_short ?? 0, "points short"),
		available: flag(row.available, "availability"),
		unavailableReason: optionalReason(
			row.unavailable_reason,
			"unavailable reason",
		),
	};
}

export function readRewards(value: unknown): readonly Reward[] {
	return list(value, "rewards").map(readReward);
}

function balanceOrNull(value: unknown, what: string): number | null {
	return value === null || value === undefined
		? null
		: signedCount(value, what);
}

export function readRedeemResult(value: unknown): RedeemResult {
	const row = record(value, "redemption");
	const stamps = balanceOrNull(row.stamps, "stamps after redeeming");
	const points = balanceOrNull(row.points, "points after redeeming");
	if (row.state !== "held") {
		const refusal = optionalReason(row.refusal, "redemption refusal");
		if (refusal === null) invalid("redemption refusal");
		return { outcome: "refused", refusal, stamps, points };
	}
	const code = text(row.code, "reward code");
	const heldAt = instantMs(row.held_at, "hold time");
	const holdExpiresAt = instantMs(row.hold_expires_at, "hold end");
	if (holdExpiresAt <= heldAt) invalid("hold end");
	return {
		outcome: "held",
		voucher: {
			redemptionId: text(row.redemption_id, "redemption id"),
			couponId: text(row.coupon_id, "reward id"),
			code,
			qrPayload:
				optionalText(row.qr_payload, "reward QR payload") ??
				`${REDEEM_PAYLOAD_PREFIX}${code}`,
			storeCode: optionalText(row.store_code, "reward store"),
			storeName: optionalText(row.store_name, "reward store name"),
			heldAt,
			holdExpiresAt,
			stampsSpent: count(row.stamps_spent ?? 0, "stamps spent"),
			pointsSpent: count(row.points_spent ?? 0, "points spent"),
		},
		stamps,
		points,
	};
}

export function readVoucher(value: unknown): Voucher {
	const row = record(value, "voucher");
	const state = oneOf(VOUCHER_STATES, row.display_state, "voucher state");
	const code = state === "held" ? optionalText(row.code, "voucher code") : null;
	if (state === "held" && code === null) invalid("voucher code");
	return {
		redemptionId: text(row.redemption_id, "voucher id"),
		couponId: text(row.coupon_id, "voucher reward"),
		name: text(row.coupon_name, "voucher name"),
		kind: oneOf(REWARD_KINDS, row.reward_kind, "voucher kind"),
		percent: numberOrNull(row.reward_percent, "voucher percentage"),
		storeCode: optionalText(row.store_code, "voucher store"),
		storeName: optionalText(row.store_name, "voucher store name"),
		code,
		qrPayload:
			code === null
				? null
				: (optionalText(row.qr_payload, "voucher QR payload") ??
					`${REDEEM_PAYLOAD_PREFIX}${code}`),
		state,
		heldAt: instantMs(row.held_at, "voucher hold time"),
		holdExpiresAt: optionalInstantMs(row.hold_expires_at, "voucher hold end"),
		verified: row.verified === true,
		confirmedAt: optionalInstantMs(row.confirmed_at, "voucher use time"),
		releasedAt: optionalInstantMs(row.released_at, "voucher return time"),
		stampsSpent: count(row.stamps_spent ?? 0, "voucher stamps"),
		pointsSpent: count(row.points_spent ?? 0, "voucher points"),
	};
}

export function readVouchers(value: unknown): readonly Voucher[] {
	return list(value, "vouchers").map(readVoucher);
}

function evidenceLevel(value: unknown, what: string): number | null {
	const level = optionalCount(value, what);
	return level !== null && level > MAX_EVIDENCE_LEVEL ? invalid(what) : level;
}

/** A refusal is required for a refused answer and refused on any other. */
function refusalFor(
	refused: boolean,
	value: unknown,
	what: string,
): string | null {
	const refusal = optionalReason(value, what);
	if (refused !== (refusal !== null)) invalid(what);
	return refusal;
}

export function knownBillRefusal(
	refusal: string | null,
): KnownBillRefusal | null {
	return BILL_REFUSALS.find((name) => name === refusal) ?? null;
}

export function knownCounterClaimRefusal(
	refusal: string | null,
): KnownCounterClaimRefusal | null {
	return COUNTER_CLAIM_REFUSALS.find((name) => name === refusal) ?? null;
}

export function readBillConfirmResult(value: unknown): BillConfirmResult {
	const row = record(value, "bill answer");
	const state = oneOf(BILL_CONFIRM_STATES, row.state, "bill answer state");
	return {
		state,
		refusal: refusalFor(state === "refused", row.refusal, "bill refusal"),
		evidenceLevel: evidenceLevel(row.evidence_level, "evidence level"),
	};
}

export function readBillDisputeResult(value: unknown): BillDisputeResult {
	const row = record(value, "bill dispute");
	const state = oneOf(BILL_DISPUTE_STATES, row.state, "bill dispute state");
	return {
		state,
		refusal: refusalFor(state === "refused", row.refusal, "dispute refusal"),
	};
}

/** The counter QR in a scanned text, trimmed as the server reads it, or null when the text is not one. */
export function readCounterQr(raw: string): CounterQr | null {
	const payload = raw.trim();
	if (!COUNTER_QR_PATTERN.test(payload)) return null;
	return {
		payload,
		storeCode: payload.slice(COUNTER_QR_PREFIX.length).split(":")[0] ?? "",
	};
}

export function readCounterClaimResult(value: unknown): CounterClaimResult {
	const row = record(value, "counter claim answer");
	const state = oneOf(COUNTER_CLAIM_STATES, row.state, "counter claim state");
	const refused = state === "refused";
	const billId = optionalText(row.bill_id, "counter claim bill");
	if (!refused && billId === null) invalid("counter claim bill");
	return {
		state,
		refusal: refusalFor(refused, row.refusal, "counter claim refusal"),
		billId: refused ? null : billId,
		evidenceLevel: evidenceLevel(row.evidence_level, "evidence level"),
		stampsEarned: optionalCount(row.stamps_earned, "stamps earned"),
		pointsEarned: optionalCount(row.points_earned, "points earned"),
		expiresAt: optionalInstantMs(row.expires_at, "counter claim deadline"),
		retryAt: optionalInstantMs(row.retry_at, "retry time"),
	};
}

export function confirmBillArgs(
	billId: string,
	total: number,
): Readonly<Record<string, unknown>> {
	return { p_bill_id: billId, p_total: total };
}

export function disputeBillArgs(
	billId: string,
): Readonly<Record<string, unknown>> {
	return { p_bill_id: billId };
}

export function counterClaimArgs(
	input: CounterClaimInput,
): Readonly<Record<string, unknown>> {
	return {
		p_qr: input.qr.trim(),
		p_bill_no: input.billNo.trim(),
		p_total: input.total,
	};
}

export function rewardsArgs(
	store: string | null,
): Readonly<Record<string, unknown>> {
	return { p_store: store };
}

export function redeemArgs(
	couponId: string,
	store: string,
): Readonly<Record<string, unknown>> {
	return { p_coupon: couponId, p_store: store };
}

export function claimArgs(
	input: ClaimInput,
): Readonly<Record<string, unknown>> {
	return {
		p_store: input.store,
		p_receipt_no: input.receiptNo,
		p_amount: input.amount,
		p_business_date: input.businessDate,
	};
}

export function memberCodeArgs(
	store: string,
): Readonly<Record<string, unknown>> {
	return { p_store: store };
}

export function joinBody(
	request: JoinRequest,
): Readonly<Record<string, unknown>> {
	return {
		phone_token: request.phoneToken,
		loyalty_consent: request.loyaltyConsent,
		marketing_consent: request.marketingConsent,
		policy_version: request.policyVersion,
		screen_version: request.screenVersion,
		store: request.store,
		shown_at: new Date(request.shownAt).toISOString(),
	};
}

export function readCustomerProfile(value: unknown): CustomerProfile | null {
	if (!isRecord(value)) return null;
	const { tenantId, customerId, displayName } = value;
	if (typeof tenantId !== "string" || tenantId === "") return null;
	if (
		customerId !== null &&
		(typeof customerId !== "string" || customerId === "")
	)
		return null;
	if (displayName !== null && typeof displayName !== "string") return null;
	return {
		tenantId,
		customerId,
		displayName:
			displayName === null || displayName.trim() === "" ? null : displayName,
	};
}

export function readCustomerSession(value: unknown): CustomerSession | null {
	if (!isRecord(value)) return null;
	const { accessToken, refreshToken, expiresAt } = value;
	if (typeof accessToken !== "string" || accessToken === "") return null;
	if (typeof refreshToken !== "string") return null;
	if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null;
	const customer = readCustomerProfile(value.customer);
	if (customer === null) return null;
	const { profileAt } = value;
	// a profile time that cannot be read is left out: the next renewal then signs in through Zalo
	return typeof profileAt === "number" && Number.isFinite(profileAt)
		? { accessToken, refreshToken, expiresAt, customer, profileAt }
		: { accessToken, refreshToken, expiresAt, customer };
}

function readJoinOutcome(value: unknown): JoinOutcome | null | undefined {
	if (value === undefined || value === null) return undefined;
	if (!isRecord(value)) return null;
	const { membership_id, welcome_stamps, already_member } = value;
	if (typeof membership_id !== "string" || membership_id === "") return null;
	if (
		typeof welcome_stamps !== "number" ||
		!Number.isInteger(welcome_stamps) ||
		welcome_stamps < 0
	)
		return null;
	if (typeof already_member !== "boolean") return null;
	return {
		membershipId: membership_id,
		welcomeStamps: welcome_stamps,
		alreadyMember: already_member,
	};
}

export function parseCustomerSessionAnswer(
	value: unknown,
): CustomerSessionAnswer | null {
	if (!isRecord(value) || value.status !== CUSTOMER_SESSION_KIND) return null;
	if (!isRecord(value.customer)) return null;
	const session = readCustomerSession({
		accessToken: value.access_token,
		refreshToken: value.refresh_token,
		expiresAt: value.expires_at,
		customer: {
			tenantId: value.customer.tenant_id,
			customerId: value.customer.customer_id ?? null,
			displayName: value.customer.display_name ?? null,
		},
	});
	if (session === null) return null;
	const joined = readJoinOutcome(value.joined);
	if (joined === null) return null;
	if (joined !== undefined && session.customer.customerId === null) return null;
	return { session, joined: joined ?? null };
}

export function joinRefusalOf(code: unknown): JoinRefusal | null {
	return JOIN_REFUSALS.find((name) => name === code) ?? null;
}
