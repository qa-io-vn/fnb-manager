export const MEMBER_ROLES = [
	"owner",
	"manager",
	"staff",
	"viewer",
	"publisher",
] as const;

export type MemberRole = (typeof MEMBER_ROLES)[number];

export const UNPAIRED_REASONS = [
	"code_refused",
	"wait",
	"notice_outdated",
] as const;

export type UnpairedReason = (typeof UNPAIRED_REASONS)[number];

export interface MemberProfile {
	readonly displayName: string;
	readonly role: MemberRole;
	readonly stores: readonly string[];
	readonly storeIds?: readonly string[];
	readonly tenantId?: string;
}

export interface StaffNotice {
	readonly version: string;
	readonly title: string;
	readonly bodyMarkdown: string;
	readonly publishedAt: string;
}

export const LEGAL_DOCUMENT_KINDS = [
	"privacy_notice",
	"mini_app_terms",
] as const;

export type LegalDocumentKind = (typeof LEGAL_DOCUMENT_KINDS)[number];

export interface LegalDocument {
	readonly kind: LegalDocumentKind;
	readonly language: "vi" | "en";
	readonly version: string;
	readonly title: string;
	readonly bodyMarkdown: string;
	readonly publishedAt: string;
}

export interface PublishedTexts {
	readonly documents: readonly LegalDocument[];
	readonly contact: string | null;
}

export interface NoticeAcceptance {
	readonly version: string;
	readonly shownAt: number;
}

export interface StoredSession {
	readonly accessToken: string;
	readonly refreshToken: string;
	readonly expiresAt: number;
	readonly member: MemberProfile;
	/**
	 * When zalo-session last read the member (ms since the epoch). A session renewed with its refresh token keeps the
	 * member and this time; once it is PROFILE_MAX_AGE_MS old the app signs in through Zalo again, which reads the role
	 * and the stores afresh. Left out by older builds, which then sign in through Zalo at the next renewal.
	 */
	readonly profileAt?: number;
}

export type SessionFailure = "zalo" | "network" | "refused";

/**
 * Why the staff app could not sign in, worded apart on the failed screen: Zalo's SDK (zalo), no network (network), a
 * refusal (refused: a 401, any other 4xx or an answer the app cannot read), a 403 (forbidden), or the server or its
 * Zalo relay out for a while (unavailable: a 5xx or a 429). The stored session is kept on network and unavailable.
 */
export type StaffSessionFailure = SessionFailure | "forbidden" | "unavailable";

export type SessionState =
	| { readonly status: "new" }
	| { readonly status: "connecting" }
	| { readonly status: "signed-in"; readonly session: StoredSession }
	| {
			readonly status: "unpaired";
			readonly codeRejected: boolean;
			readonly notice?: StaffNotice;
			readonly reason?: UnpairedReason;
			readonly retryAfterSeconds?: number;
			readonly contact?: string;
	  }
	| {
			readonly status: "notice-required";
			readonly notice: StaffNotice | null;
			readonly contact?: string;
	  }
	| {
			readonly status: "failed";
			readonly reason: StaffSessionFailure;
			/** A short technical code for a Development build's error line ("session 503 zalo_unavailable", "zalo-sdk -1401"): never a token or personal data. */
			readonly detail?: string;
	  };

export interface SessionClient {
	connect(): Promise<SessionState>;
	start(): Promise<SessionState>;
	bind(code: string): Promise<SessionState>;
	pair(code: string, acceptance: NoticeAcceptance): Promise<SessionState>;
	acceptNotice(acceptance: NoticeAcceptance): Promise<SessionState>;
	texts(): Promise<PublishedTexts | null>;
	forget(): void;
}
