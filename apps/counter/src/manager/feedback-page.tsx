import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	ChipGroup,
	StatusPill,
	type StatusPillTone,
} from "@fnb/zalo-mini/ui-kit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { dayAndClock } from "../lib/time";
import { Dialog } from "../ui/dialog";
import { button, card, field, Loading, PageTitle, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import {
	ANSWER_MAX,
	answerFeedback,
	answerLength,
	answerProblem,
	answerRefusalKey,
	type Feedback,
	feedbackError,
	feedbackList,
	feedbackOrder,
	isOpen,
	readFeedback,
} from "./feedback";

/** The feedback of the device's store, shared by the page and the Quản lý card (one query, polled every 20 s). */
export function useFeedback(enabled = true) {
	const { client } = useSession();
	const { store } = useStore();
	return useQuery({
		queryKey: ["feedback", store.id],
		queryFn: () => feedbackList(client, store.id),
		refetchInterval: 20_000,
		enabled,
	});
}

const TONE: Readonly<Record<Feedback["status"], StatusPillTone>> = {
	new: "badge",
	read: "neutral",
	answered: "positive",
};

function Facts({ feedback }: { readonly feedback: Feedback }) {
	const { t } = useI18n();
	return (
		<span className="text-sm text-ink-muted">
			{[
				dayAndClock(feedback.created_at),
				feedback.order_no === null
					? null
					: t("feedback.order", { number: feedback.order_no }),
				feedback.rating === null
					? null
					: t("feedback.rating", { rating: feedback.rating }),
			]
				.filter((part) => part !== null)
				.join(" · ")}
		</span>
	);
}

function FeedbackDialog({
	feedback,
	onClose,
	onChanged,
}: {
	readonly feedback: Feedback;
	readonly onClose: () => void;
	readonly onChanged: () => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { show } = useToast();
	const id = useId();
	const [current, setCurrent] = useState(feedback);
	const [answer, setAnswer] = useState("");
	const [reading, setReading] = useState(feedback.status === "new");
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const changed = useRef(onChanged);
	changed.current = onChanged;
	const session = useRef(client);
	session.current = client;
	const opened = feedback.status === "new" ? feedback.id : null;

	// opening a new feedback records who read it, once; the answer then names the version the read answered
	useEffect(() => {
		if (opened === null) return;
		let live = true;
		readFeedback(session.current, opened).then(
			(result) => {
				if (live) {
					setCurrent(result.feedback);
					setReading(false);
				}
				if (result.changed) changed.current();
			},
			() => {
				if (live) setReading(false);
			},
		);
		return () => {
			live = false;
		};
	}, [opened]);

	const problem = answerProblem(answer);
	const length = answerLength(answer);

	const submit = async () => {
		if (problem !== null || busy || reading) return;
		setBusy(true);
		setFailure(null);
		try {
			const result = await answerFeedback(client, current, answer);
			if (result.state === "answered") {
				setCurrent(result.feedback);
				show(t("feedback.sent"));
				changed.current();
				return;
			}
			if (result.feedback !== null) setCurrent(result.feedback);
			setFailure(t(answerRefusalKey(result)));
			changed.current();
		} catch (error) {
			setFailure(t(feedbackError(error)));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog
			title={t("feedback.dialogTitle", {
				time: dayAndClock(current.created_at),
			})}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			testId="feedback-dialog"
		>
			<div className="flex flex-col gap-3">
				<div className="flex flex-wrap items-center gap-2">
					<StatusPill
						tone={TONE[current.status]}
						testId="feedback-dialog-status"
					>
						{t(`feedback.status.${current.status}`)}
					</StatusPill>
					<Facts feedback={current} />
				</div>
				<p
					className="rounded-card-xl bg-surface-sunken p-3 whitespace-pre-line break-words"
					data-testid="feedback-dialog-text"
				>
					{current.text}
				</p>
				{current.status === "answered" ? (
					<section
						className="flex flex-col gap-1 rounded-card-xl bg-positive-soft p-3"
						data-testid="feedback-answer"
					>
						<h3 className="font-extrabold">{t("feedback.answerTitle")}</h3>
						<p
							className="whitespace-pre-line break-words"
							data-testid="feedback-answer-text"
						>
							{current.answer}
						</p>
						{current.answered_at === null ? null : (
							<p className="text-sm text-ink" data-testid="feedback-answer-by">
								{current.answered_by_name === null
									? t("feedback.answeredAt", {
											time: dayAndClock(current.answered_at),
										})
									: t("feedback.answeredBy", {
											name: current.answered_by_name,
											time: dayAndClock(current.answered_at),
										})}
							</p>
						)}
						<p className="text-sm text-ink">{t("feedback.customerReads")}</p>
					</section>
				) : (
					<>
						<label htmlFor={`${id}-answer`} className="font-bold">
							{t("feedback.answerLabel")}
						</label>
						<textarea
							id={`${id}-answer`}
							className={`${field} min-h-28 py-2`}
							value={answer}
							aria-invalid={problem === "too_long" || problem === "invalid"}
							aria-describedby={`${id}-count ${id}-hint`}
							onChange={(event) => {
								setAnswer(event.target.value);
								setFailure(null);
							}}
							data-testid="feedback-answer-input"
						/>
						<div className="flex flex-wrap items-start justify-between gap-2">
							<p id={`${id}-hint`} className="text-sm text-ink-muted">
								{problem === "too_long"
									? t("feedback.tooLong", { max: ANSWER_MAX })
									: problem === "invalid"
										? t("feedback.answerInvalid")
										: t("feedback.answerHint")}
							</p>
							<p
								id={`${id}-count`}
								className={`text-sm font-bold ${length > ANSWER_MAX ? "text-negative" : "text-ink-muted"}`}
								data-testid="feedback-answer-count"
							>
								{t("feedback.count", { count: length, max: ANSWER_MAX })}
							</p>
						</div>
						{failure === null ? null : (
							<PlainNote tone="negative" testId="feedback-failure">
								{failure}
							</PlainNote>
						)}
						<button
							type="button"
							className={button.primary}
							disabled={problem !== null || busy || reading}
							onClick={() => void submit()}
							data-testid="feedback-answer-send"
						>
							{t("feedback.send")}
						</button>
					</>
				)}
				{current.status === "answered" && failure !== null ? (
					<PlainNote tone="warning" testId="feedback-failure">
						{failure}
					</PlainNote>
				) : null}
			</div>
		</Dialog>
	);
}

/**
 * Quản lý → Góp ý (C18 from the counter, GA-054): the store's feedback from the app, the new first; opening one marks
 * it read, an answer goes to the customer's app and closes it. Every text is the customer's or a manager's own words
 * and is shown as text, line breaks kept.
 */
export function FeedbackPage() {
	const { t } = useI18n();
	const queries = useQueryClient();
	const { store } = useStore();
	const [open, setOpen] = useState(true);
	const [chosen, setChosen] = useState<Feedback | null>(null);
	const list = useFeedback();
	const all = list.data?.feedback ?? [];
	const openCount = all.filter(isOpen).length;
	const shown = feedbackOrder(all.filter((item) => isOpen(item) === open));
	const reload = () =>
		void queries.invalidateQueries({ queryKey: ["feedback", store.id] });
	return (
		<div
			className="mx-auto flex max-w-4xl flex-col gap-4"
			data-testid="feedback-page"
		>
			<PageTitle>{t("feedback.title")}</PageTitle>
			<p className="text-body text-ink-muted">{t("feedback.lead")}</p>
			{list.data === undefined ? (
				list.isError ? (
					<PlainNote tone="negative" testId="feedback-load-failed">
						{t(feedbackError(list.error))}
					</PlainNote>
				) : (
					<Loading label={t("app.loading")} />
				)
			) : (
				<>
					<div className="flex flex-wrap gap-2" data-testid="feedback-summary">
						<StatusPill
							tone={list.data.new > 0 ? "badge" : "neutral"}
							testId="feedback-new"
						>
							{t("feedback.newCount", { count: list.data.new })}
						</StatusPill>
					</div>
					<div className="-mx-4">
						<ChipGroup
							label={t("feedback.filter")}
							chips={[
								{
									key: "open",
									label: `${t("feedback.open")} · ${openCount}`,
								},
								{
									key: "answered",
									label: `${t("feedback.done")} · ${all.length - openCount}`,
								},
							]}
							selected={open ? "open" : "answered"}
							onSelect={(key) => setOpen(key === "open")}
							testId="feedback-filter"
						/>
					</div>
					{shown.length === 0 ? (
						<PlainNote testId="feedback-empty">
							{t(open ? "feedback.emptyOpen" : "feedback.emptyDone")}
						</PlainNote>
					) : (
						<ul className="flex flex-col gap-2">
							{shown.map((item) => (
								<li key={item.id}>
									<button
										type="button"
										onClick={() => setChosen(item)}
										className={`${card} flex w-full flex-col items-start gap-2 p-4 text-left focus-visible:outline-2 focus-visible:outline-focus`}
										data-testid="feedback-row"
										data-status={item.status}
									>
										<span className="flex w-full flex-wrap items-center gap-2">
											{item.status === "new" ? (
												<span
													className="size-2.5 shrink-0 rounded-full bg-accent"
													data-testid="feedback-unread"
												>
													<span className="sr-only">
														{t("feedback.unreadMark")}
													</span>
												</span>
											) : null}
											<StatusPill tone={TONE[item.status]}>
												{t(`feedback.status.${item.status}`)}
											</StatusPill>
											<Facts feedback={item} />
										</span>
										<span
											className="line-clamp-3 whitespace-pre-line break-words text-body text-ink"
											data-testid="feedback-text"
										>
											{item.text}
										</span>
									</button>
								</li>
							))}
						</ul>
					)}
				</>
			)}
			{chosen === null ? null : (
				<FeedbackDialog
					feedback={chosen}
					onClose={() => setChosen(null)}
					onChanged={reload}
				/>
			)}
		</div>
	);
}
