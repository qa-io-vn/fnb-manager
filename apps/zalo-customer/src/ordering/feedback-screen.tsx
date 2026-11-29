import {
	cleanFeedback,
	FEEDBACK_DAILY_MAX,
	FEEDBACK_RATING_MAX,
	FEEDBACK_RATING_MIN,
	FEEDBACK_TEXT_MAX,
	type Feedback,
	feedbackTextProblem,
	type MyFeedback,
} from "@fnb/zalo-mini/ordering";
import {
	kitButton,
	StatusPill,
	type StatusPillTone,
	useI18n,
} from "@fnb/zalo-mini/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useCustomerData } from "../data/customer-data";
import { isoDateIn, shownDate } from "../data/dates";
import { CheckControl, Failed, Loading } from "../ui";
import { newRequestId, useOrdering } from "./ordering-data";
import { clock, FlowBack, Notice, Panel, Problem } from "./parts";

// C18 Góp ý `/gop-y` (ADR-076): a text of 1 to 500 characters for the store, an optional rating of 1 to 5 and an
// optional link to the customer's latest order there; at most 3 in 24 hours. One request id is kept per text, so a
// double tap or a retry after a lost answer is one feedback. Under the form, the customer's own feedback with its
// state and the store's answer. Texts and answers are drawn as text, line breaks kept.

const REFUSALS = [
	"daily_limit",
	"rate_limited",
	"text_invalid",
	"rating_invalid",
	"unknown_order",
	"store_unknown",
	"request_conflict",
];

export function feedbackRefusalKey(refusal: string): string {
	return REFUSALS.includes(refusal)
		? `feedback.refusal.${refusal}`
		: "feedback.refusal.other";
}

const TONE: Readonly<Record<Feedback["status"], StatusPillTone>> = {
	new: "neutral",
	read: "badge",
	answered: "positive",
};

function when(iso: string): string {
	return `${clock(iso)} ${shownDate(isoDateIn(Date.parse(iso)))}`;
}

function FeedbackCard({ feedback }: { readonly feedback: Feedback }) {
	const { t } = useI18n();
	return (
		<li>
			<Panel testId="feedback-row">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span className="text-[13px] text-ink-muted">
						{when(feedback.createdAt)}
						{feedback.orderNo === null
							? ""
							: ` · ${t("feedback.order", { number: feedback.orderNo })}`}
						{feedback.rating === null
							? ""
							: ` · ${t("feedback.star", { count: feedback.rating })}`}
					</span>
					<span data-testid="feedback-status" data-status={feedback.status}>
						<StatusPill tone={TONE[feedback.status]}>
							{t(`feedback.status.${feedback.status}`)}
						</StatusPill>
					</span>
				</div>
				<p
					className="text-body text-ink wrap-anywhere whitespace-pre-wrap"
					data-testid="feedback-row-text"
				>
					{feedback.text}
				</p>
				{feedback.answer === null ? null : (
					<div
						className="flex flex-col gap-1 rounded-card bg-surface-sunken px-3 py-2"
						data-testid="feedback-answer"
					>
						<span className="text-[13px] font-bold text-ink">
							{t("feedback.answer")}
						</span>
						<p className="text-body text-ink wrap-anywhere whitespace-pre-wrap">
							{feedback.answer}
						</p>
					</div>
				)}
			</Panel>
		</li>
	);
}

export function FeedbackScreen() {
	const { t } = useI18n();
	const { client, store, orders } = useOrdering();
	const { recover } = useCustomerData();
	const [mine, setMine] = useState<MyFeedback | null>(null);
	const [failed, setFailed] = useState(false);
	const [text, setText] = useState("");
	const [rating, setRating] = useState<number | null>(null);
	const [aboutOrder, setAboutOrder] = useState(false);
	const [tried, setTried] = useState(false);
	const [busy, setBusy] = useState(false);
	const [refusal, setRefusal] = useState<string | null>(null);
	const [sent, setSent] = useState(false);
	const pending = useRef<{ signature: string; id: string } | null>(null);
	const live = useRef(true);
	const textId = useId();
	const countId = useId();
	const orderId = useId();
	useEffect(() => {
		live.current = true;
		return () => {
			live.current = false;
		};
	}, []);
	const reload = useCallback(() => {
		if (client === null) return;
		client.myFeedback().then(
			(answer) => {
				if (!live.current) return;
				setMine(answer);
				setFailed(false);
			},
			(error: unknown) => {
				if (!live.current) return;
				recover(error);
				setFailed(true);
			},
		);
	}, [client, recover]);
	useEffect(() => {
		reload();
	}, [reload]);
	if (mine === null)
		return failed ? <Failed failure="network" onRetry={reload} /> : <Loading />;
	const latest =
		orders.status === "ready"
			? (orders.data.orders.find((order) => order.displayNo !== null) ?? null)
			: null;
	const problem = feedbackTextProblem(text);
	const length = [...cleanFeedback(text)].length;
	const max = mine.maxLength || FEEDBACK_TEXT_MAX;
	const blocked = mine.leftToday === 0;
	const send = () => {
		setTried(true);
		setSent(false);
		if (client === null || store === null || problem !== null || blocked)
			return;
		const order = aboutOrder && latest !== null ? latest.id : null;
		const signature = JSON.stringify([text, rating, order]);
		if (pending.current?.signature !== signature)
			pending.current = { signature, id: newRequestId() };
		setBusy(true);
		setRefusal(null);
		client
			.sendFeedback({
				requestId: pending.current.id,
				store,
				text,
				rating,
				order,
			})
			.then(
				(answer) => {
					if (!live.current) return;
					setBusy(false);
					pending.current = null;
					if (answer.state === "sent") {
						setText("");
						setRating(null);
						setAboutOrder(false);
						setTried(false);
						setSent(true);
					} else {
						setRefusal(feedbackRefusalKey(answer.refusal));
					}
					reload();
				},
				() => {
					if (!live.current) return;
					// the answer was lost: the same id goes again with the next tap
					setBusy(false);
					setRefusal("customer.error.network");
				},
			);
	};
	const shownProblem = tried && problem !== null;
	return (
		<section className="flex flex-col gap-4 px-4 py-4" data-testid="feedback">
			<FlowBack to="/tai-khoan" />
			<h1 className="font-display text-[22px] font-extrabold text-ink">
				{t("feedback.title")}
			</h1>
			{sent ? (
				<p
					role="status"
					className="rounded-card bg-positive-soft px-4 py-3 text-body text-ink"
					data-testid="feedback-done"
				>
					{t("feedback.sent")}
				</p>
			) : null}
			{refusal === null ? null : (
				<Problem testId="feedback-refused">{t(refusal)}</Problem>
			)}
			{blocked ? (
				<Notice testId="feedback-limit">
					{mine.nextAt === null
						? t("feedback.limitNoTime", { max: FEEDBACK_DAILY_MAX })
						: t("feedback.limit", {
								max: FEEDBACK_DAILY_MAX,
								time: when(mine.nextAt),
							})}
				</Notice>
			) : (
				<div className="flex flex-col gap-3">
					<div className="flex flex-col gap-2">
						<label htmlFor={textId} className="text-[15px] font-bold text-ink">
							{t("feedback.label")}
						</label>
						<textarea
							id={textId}
							rows={5}
							value={text}
							onChange={(event) => setText(event.target.value)}
							aria-describedby={countId}
							aria-invalid={shownProblem}
							className="w-full rounded-field border-field border-line-strong bg-surface-raised px-4 py-3 text-base text-ink"
							data-testid="feedback-text"
						/>
						<p
							id={countId}
							className={`text-sm ${shownProblem || problem === "too_long" ? "text-negative" : "text-ink-muted"}`}
							data-testid="feedback-count"
							data-problem-kind={problem ?? ""}
						>
							{problem === "too_long"
								? t("feedback.tooLong", { max })
								: shownProblem && problem === "control"
									? t("feedback.control")
									: shownProblem && problem === "empty"
										? t("feedback.empty")
										: t("feedback.count", { count: length, max })}
						</p>
					</div>
					<fieldset className="flex flex-col gap-2">
						<legend className="text-[15px] font-bold text-ink">
							{t("feedback.rating")}
						</legend>
						<div className="flex gap-1" data-testid="feedback-rating">
							{Array.from(
								{ length: FEEDBACK_RATING_MAX - FEEDBACK_RATING_MIN + 1 },
								(_unused, index) => index + FEEDBACK_RATING_MIN,
							).map((value) => (
								<button
									key={value}
									type="button"
									aria-pressed={rating === value}
									aria-label={t("feedback.star", { count: value })}
									onClick={() => setRating(rating === value ? null : value)}
									className={`inline-flex size-11 items-center justify-center rounded-control border-outline text-[15px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${rating === value ? "border-accent bg-accent text-accent-ink" : "border-edge bg-surface-raised text-ink"}`}
									data-testid="feedback-rating-value"
								>
									{value}
								</button>
							))}
						</div>
					</fieldset>
					{latest === null || latest.displayNo === null ? null : (
						<div className="flex items-center gap-3">
							<CheckControl
								id={orderId}
								kind="checkbox"
								checked={aboutOrder}
								disabled={busy}
								testId="feedback-order"
								onChange={setAboutOrder}
							/>
							<label htmlFor={orderId} className="text-body text-ink">
								{t("feedback.order", { number: latest.displayNo })}
							</label>
						</div>
					)}
					<button
						type="button"
						className={`${kitButton.primary} w-full`}
						onClick={send}
						disabled={busy}
						aria-busy={busy}
						data-testid="feedback-submit"
					>
						{t("feedback.submit")}
					</button>
					<p className="text-[13px] text-ink-muted" data-testid="feedback-left">
						{t("feedback.left", { count: mine.leftToday })}
					</p>
				</div>
			)}
			{mine.feedback.length === 0 ? null : (
				<div className="flex flex-col gap-3">
					<h2 className="text-[17px] font-bold text-ink">
						{t("feedback.mine")}
					</h2>
					<ul className="flex flex-col gap-3" data-testid="feedback-list">
						{mine.feedback.map((entry) => (
							<FeedbackCard key={entry.id} feedback={entry} />
						))}
					</ul>
				</div>
			)}
		</section>
	);
}
