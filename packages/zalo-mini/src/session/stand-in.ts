import type { NativeStorage } from "../storage/native-storage";
import type {
	LegalDocument,
	MemberProfile,
	SessionClient,
	StaffNotice,
} from "./types";
import { createZaloSessionClient } from "./zalo-session-client";

/**
 * The stand-in's answers, chosen with ?session=: a paired member (bound), a person to pair (unpaired), a paired person
 * who has not accepted the notice (notice), a shop with no staff notice published (no-notice), and the failures the
 * failed screen words apart (S2): no network (failed), a refused Zalo token (refused, 401), a disabled app (forbidden,
 * 403) and a Zalo relay that is out (outage, 503).
 */
export const STAND_IN_SCENARIOS = [
	"bound",
	"unpaired",
	"notice",
	"no-notice",
	"failed",
	"refused",
	"forbidden",
	"outage",
] as const;

export type StandInScenario = (typeof STAND_IN_SCENARIOS)[number];

/** The refused answers of the stand-in's failure scenarios: the HTTP status and zalo-session's error code. */
export const STAND_IN_REFUSALS: Readonly<
	Partial<
		Record<StandInScenario, { readonly status: number; readonly error: string }>
	>
> = {
	refused: { status: 401, error: "zalo_token_refused" },
	forbidden: { status: 403, error: "app_disabled" },
	outage: { status: 503, error: "zalo_unavailable" },
};

/** Where the stand-in answers a refresh of its session, as Auth would (B16). */
export const STAND_IN_REFRESH_ENDPOINT = "stand-in:auth-refresh";

export const STAND_IN_REJECTED_CODE = "000000";
export const STAND_IN_WAIT_CODE = "999999";
export const STAND_IN_WAIT_SECONDS = 900;
export const STAND_IN_NOTICE: StaffNotice = {
	version: "stand-in-notice-1",
	title: "Thông báo cho nhân viên (bản thử)",
	bodyMarkdown: "Văn bản giữ chỗ của bản thử, không phải văn bản pháp lý.",
	publishedAt: "2026-11-01T00:00:00+00:00",
};
export const STAND_IN_NEW_NOTICE: StaffNotice = {
	version: "stand-in-notice-2",
	title: "Thông báo cho nhân viên (bản thử, phiên bản mới)",
	bodyMarkdown:
		"Phiên bản mới của văn bản giữ chỗ, không phải văn bản pháp lý.",
	publishedAt: "2026-11-02T00:00:00+00:00",
};
export const STAND_IN_STORES: readonly {
	readonly id: string;
	readonly name: string;
}[] = [
	{ id: "00000000-0000-4000-8000-0000000005a1", name: "Cửa hàng Mẫu 1" },
	{ id: "00000000-0000-4000-8000-0000000005a2", name: "Cửa hàng Mẫu 2" },
];
export const STAND_IN_CONTACT =
	"Văn bản liên hệ giữ chỗ của bản thử: hãy hỏi quản lý cửa hàng tại quầy.";

const STAND_IN_PUBLISHED_AT = "2026-11-01T00:00:00+00:00";
const STAND_IN_BODY_VI =
	"Văn bản giữ chỗ của bản thử, không phải văn bản pháp lý.";
const STAND_IN_BODY_EN = "Placeholder text of the stand-in, not a legal text.";

export const STAND_IN_LEGAL_DOCUMENTS: readonly LegalDocument[] = [
	{
		kind: "privacy_notice",
		language: "vi",
		version: "stand-in-privacy-1",
		title: "Chính sách quyền riêng tư (bản thử)",
		bodyMarkdown: STAND_IN_BODY_VI,
		publishedAt: STAND_IN_PUBLISHED_AT,
	},
	{
		kind: "privacy_notice",
		language: "en",
		version: "stand-in-privacy-1",
		title: "Privacy notice (stand-in)",
		bodyMarkdown: STAND_IN_BODY_EN,
		publishedAt: STAND_IN_PUBLISHED_AT,
	},
	{
		kind: "mini_app_terms",
		language: "vi",
		version: "stand-in-terms-1",
		title: "Điều khoản sử dụng (bản thử)",
		bodyMarkdown: STAND_IN_BODY_VI,
		publishedAt: STAND_IN_PUBLISHED_AT,
	},
	{
		kind: "mini_app_terms",
		language: "en",
		version: "stand-in-terms-1",
		title: "Terms of use (stand-in)",
		bodyMarkdown: STAND_IN_BODY_EN,
		publishedAt: STAND_IN_PUBLISHED_AT,
	},
];

export interface StandInSettings {
	readonly scenario: StandInScenario;
	readonly delayMs: number;
	readonly noticeChange?: boolean;
}

const MAX_STAND_IN_DELAY_MS = 10_000;
const STAND_IN_SESSION_SECONDS = 3600;

export function standInSettingsFrom(search: string): StandInSettings {
	const params = new URLSearchParams(search);
	const requested = params.get("session") ?? "";
	const scenario = STAND_IN_SCENARIOS.find((name) => name === requested);
	const delay = Number(params.get("delay") ?? "0");
	const delayMs =
		Number.isInteger(delay) && delay > 0
			? Math.min(delay, MAX_STAND_IN_DELAY_MS)
			: 0;
	return {
		scenario: scenario ?? "bound",
		delayMs,
		...(params.get("notice") === "changed" ? { noticeChange: true } : {}),
	};
}

export interface StandInSessionOptions {
	readonly settings: StandInSettings;
	readonly member: MemberProfile;
	readonly storage: NativeStorage;
	readonly getAccessToken: () => Promise<string>;
	readonly now?: () => number;
	readonly onboarding?: boolean;
}

interface StandInRequest {
	readonly texts: boolean;
	readonly bindingCode: string | null;
	readonly pairingCode: string | null;
	readonly noticeVersion: string | null;
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function textField(record: object, key: string): string | null {
	const value = (record as Record<string, unknown>)[key];
	return typeof value === "string" ? value : null;
}

function requestOf(init: RequestInit | undefined): StandInRequest {
	const body: unknown =
		typeof init?.body === "string" ? JSON.parse(init.body) : null;
	if (typeof body !== "object" || body === null) {
		return {
			texts: false,
			bindingCode: null,
			pairingCode: null,
			noticeVersion: null,
		};
	}
	const notice = (body as Record<string, unknown>).notice;
	return {
		texts: (body as Record<string, unknown>).texts === true,
		bindingCode: textField(body, "binding_code"),
		pairingCode: textField(body, "pairing_code"),
		noticeVersion:
			typeof notice === "object" && notice !== null
				? textField(notice, "version")
				: null,
	};
}

export function standInStoreIds(member: MemberProfile): readonly string[] {
	return (
		member.storeIds ??
		member.stores.flatMap((name) => {
			const store = STAND_IN_STORES.find((entry) => entry.name === name);
			return store === undefined ? [] : [store.id];
		})
	);
}

function noticeAnswer(notice: StaffNotice): Record<string, unknown> {
	return {
		version: notice.version,
		title: notice.title,
		body_markdown: notice.bodyMarkdown,
		published_at: notice.publishedAt,
	};
}

const textsAnswer = {
	status: "texts",
	documents: STAND_IN_LEGAL_DOCUMENTS.map((document) => ({
		kind: document.kind,
		language: document.language,
		version: document.version,
		title: document.title,
		body_markdown: document.bodyMarkdown,
		published_at: document.publishedAt,
	})),
	contact: STAND_IN_CONTACT,
};

export function createStandInSessionClient(
	options: StandInSessionOptions,
): SessionClient {
	const now = options.now ?? Date.now;
	const scenario = options.settings.scenario;
	let bound = scenario === "bound" || scenario === "notice";
	let noticeAccepted = scenario !== "notice";
	let notice = STAND_IN_NOTICE;
	let noticeChangePending = options.settings.noticeChange === true;

	function unpaired(
		reason?: string,
		retryAfter?: number,
	): Record<string, unknown> {
		return {
			status: "unpaired",
			...(reason === undefined ? {} : { reason }),
			...(retryAfter === undefined ? {} : { retry_after: retryAfter }),
			// a shop that has published no staff notice answers without one: nobody can pair until it does
			...(scenario === "no-notice" ? {} : { notice: noticeAnswer(notice) }),
			contact: STAND_IN_CONTACT,
		};
	}

	function boundAnswer(): Record<string, unknown> {
		return {
			status: "bound",
			access_token: "stand-in-session",
			refresh_token: "stand-in-refresh",
			expires_at: Math.floor(now() / 1000) + STAND_IN_SESSION_SECONDS,
			member: {
				display_name: options.member.displayName,
				role: options.member.role,
				stores: options.member.stores,
				store_ids: standInStoreIds(options.member),
				...(options.member.tenantId === undefined
					? {}
					: { tenant_id: options.member.tenantId }),
			},
		};
	}

	function answerTo(request: StandInRequest): Record<string, unknown> {
		if (request.texts) return textsAnswer;
		const accepted = request.noticeVersion === notice.version;
		if (bound) {
			if (!noticeAccepted && !accepted) {
				return {
					status: "notice_required",
					notice: noticeAnswer(notice),
					contact: STAND_IN_CONTACT,
				};
			}
			noticeAccepted = true;
			return boundAnswer();
		}
		if (request.pairingCode !== null) {
			if (accepted && noticeChangePending) {
				noticeChangePending = false;
				notice = STAND_IN_NEW_NOTICE;
				return unpaired("notice_outdated");
			}
			if (!accepted) return unpaired("notice_outdated");
			if (request.pairingCode === STAND_IN_WAIT_CODE)
				return unpaired("wait", STAND_IN_WAIT_SECONDS);
			if (request.pairingCode === STAND_IN_REJECTED_CODE)
				return unpaired("code_refused");
			bound = true;
			noticeAccepted = true;
			return boundAnswer();
		}
		if (
			request.bindingCode !== null &&
			request.bindingCode !== STAND_IN_REJECTED_CODE
		) {
			bound = true;
			return boundAnswer();
		}
		return unpaired();
	}

	const answer = (status: number, body: unknown): Response =>
		new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json" },
		});

	/** Auth's side of a refresh: new tokens for a paired person, a refusal once the pairing is gone (B16). */
	function refreshAnswer(): Response {
		if (!bound) return answer(400, { error_code: "refresh_token_not_found" });
		const expiresAt = Math.floor(now() / 1000) + STAND_IN_SESSION_SECONDS;
		return answer(200, {
			access_token: "stand-in-session",
			token_type: "bearer",
			expires_in: STAND_IN_SESSION_SECONDS,
			expires_at: expiresAt,
			refresh_token: "stand-in-refresh",
		});
	}

	const standInFetch: typeof fetch = async (input, init) => {
		if (options.settings.delayMs > 0) await wait(options.settings.delayMs);
		if (scenario === "failed") {
			throw new TypeError("stand-in network failure");
		}
		if (String(input) === STAND_IN_REFRESH_ENDPOINT) return refreshAnswer();
		const request = requestOf(init);
		const refusal = STAND_IN_REFUSALS[scenario];
		if (refusal !== undefined && !request.texts) {
			return answer(refusal.status, {
				error: refusal.error,
				request_id: "stand-in",
			});
		}
		return answer(200, answerTo(request));
	};
	const client = createZaloSessionClient({
		endpoint: "stand-in:zalo-session",
		refreshEndpoint: STAND_IN_REFRESH_ENDPOINT,
		brandKey: "stand-in",
		publishableKey: "stand-in",
		storage: options.storage,
		getAccessToken: options.getAccessToken,
		fetch: standInFetch,
		now,
		onboarding:
			options.onboarding === true &&
			(scenario === "unpaired" || scenario === "no-notice"),
	});
	return {
		...client,
		forget() {
			bound = false;
			noticeAccepted = false;
			client.forget();
		},
	};
}
