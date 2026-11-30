import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { ChipGroup, kitButton, StatusPill } from "@fnb/zalo-mini/ui-kit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { RpcError } from "../lib/rpc";
import { useMember, useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { clockOf, dayAndClock } from "../lib/time";
import {
	billNoValid,
	checkTillBill,
	checkTillText,
	fixTillBill,
	type ManagerBillAnswer,
	TILL_TEXT_MAX,
	type TillBillCandidates,
	type TillBillItem,
	tillBillCandidates,
	tillBillPhoto,
	tillBillQueue,
} from "../orders/till-bill";
import { typedBillNo } from "../orders/till-bill-view";
import { Dialog } from "../ui/dialog";
import { AlertIcon } from "../ui/icons";
import { button, card, field, Loading, PageTitle, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import {
	checkable,
	extraWords,
	fixable,
	iposWords,
	openBills,
	placeWords,
	shortDate,
	shownState,
	stampsChoices,
	stateTone,
	TILL_BILL_FILTERS,
	type TillBillFilter,
	typedWords,
	whoWords,
} from "./till-bills";

// Quản lý → "Hóa đơn cần đối chiếu" (ADR-079, docs/api.md 3.36; Design 1 screens 12 to 14): after every iPOS sync the
// server matches each app order's bill against the synced invoices; the bills it could not match wait here ("Cần
// xem", the badge of Quản lý): not found on iPOS, a different total, voided there, never given a number, or a
// cancelled order's bill still sold. A manager corrects the number (with the suggestions the synced data offers and the
// bill's photo) or marks it checked with a note, crediting or taking back the customer's stamps. A phone shows cards,
// a tablet a table. Owners and managers of the store only: the database refuses anyone else (42501).

type Translate = (
	key: string,
	params?: Record<string, string | number>,
) => string;

/** The store's queue counts for the badges (one read a minute, by owners and managers only). */
export function useTillBillCounts(enabled: boolean) {
	const { client } = useSession();
	const { store } = useStore();
	return useQuery({
		queryKey: ["till-bills", store.id, "counts"],
		queryFn: () => tillBillQueue(client, store.id, "open"),
		refetchInterval: 60_000,
		retry: (count, error) =>
			!(error instanceof RpcError && error.forbidden) && count < 1,
		enabled,
	});
}

/** How many bills wait for a manager ("Cần xem"), for the badge of Quản lý and the section's pill. */
export function useOpenTillBills(enabled: boolean): number {
	return openBills(useTillBillCounts(enabled).data);
}

function refusalWords(
	answer: ManagerBillAnswer,
	billNo: string | null,
	t: Translate,
): string {
	const refusal = answer.refusal ?? "failed";
	if (refusal === "bill_no_taken")
		return answer.taken_by?.display_no
			? t("tillBills.refusal.bill_no_taken", {
					billNo: billNo ?? "",
					order: answer.taken_by.display_no,
				})
			: t("tillBills.refusal.bill_no_takenUnknown", { billNo: billNo ?? "" });
	return t(`tillBills.refusal.${refusal}`, { billNo: billNo ?? "" });
}

function failureWords(error: unknown, t: Translate): string {
	if (error instanceof RpcError) {
		if (error.network) return t("common.network");
		if (error.code === "22023") return t("tillBills.refusal.invalid");
		if (error.forbidden) return t("manager.only");
	}
	return t("tillBills.refusal.failed");
}

function RowActions({
	item,
	onFix,
	onCheck,
	stacked,
}: {
	readonly item: TillBillItem;
	readonly onFix: () => void;
	readonly onCheck: () => void;
	readonly stacked: boolean;
}) {
	const { t } = useI18n();
	const place = placeWords(item, t);
	const fix = fixable(item);
	const check = checkable(item);
	if (!fix && !check) return null;
	const size = stacked ? "px-4! whitespace-nowrap" : "px-2!";
	return (
		<div className={stacked ? "flex flex-col gap-2" : "grid grid-cols-2 gap-2"}>
			{fix ? (
				<button
					type="button"
					className={`${kitButton.secondary} ${size}`}
					aria-label={t("tillBills.fixAria", { order: place })}
					onClick={onFix}
					data-testid="till-bill-fix"
				>
					{t("tillBills.fix")}
				</button>
			) : null}
			{check ? (
				<button
					type="button"
					className={`${kitButton.secondary} ${size}`}
					aria-label={t("tillBills.checkAria", { order: place })}
					onClick={onCheck}
					data-testid="till-bill-check"
				>
					{t("tillBills.check")}
				</button>
			) : null}
		</div>
	);
}

function StatePill({ item }: { readonly item: TillBillItem }) {
	const { t } = useI18n();
	const state = shownState(item);
	return (
		<StatusPill tone={stateTone(state)} testId="till-bill-state">
			<span className="whitespace-nowrap" data-state={state}>
				{t(`tillBills.state.${state}`)}
			</span>
		</StatusPill>
	);
}

/** One bill as a card (the phone). */
function BillCard({
	item,
	onFix,
	onCheck,
}: {
	readonly item: TillBillItem;
	readonly onFix: () => void;
	readonly onCheck: () => void;
}) {
	const { t } = useI18n();
	const ipos = iposWords(item, t);
	const extra = extraWords(item, t);
	return (
		<li
			className={`${card} flex flex-col gap-3 p-4`}
			data-testid="till-bill-row"
			data-bill={item.id}
			data-state={item.match_state}
		>
			<div className="flex flex-col gap-1">
				<div className="flex flex-wrap items-center gap-2">
					<Link
						to={`/don/${item.order.id}`}
						className="text-xl font-extrabold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-focus"
						data-testid="till-bill-order"
					>
						{placeWords(item, t)}
					</Link>
					<StatePill item={item} />
				</div>
				<p className="text-sm text-ink-muted">
					{t("tillBills.placedAt", { time: dayAndClock(item.order.placed_at) })}
				</p>
			</div>
			<dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-body">
				<div>
					<dt className="text-sm text-ink-muted">{t("tillBills.typed")}</dt>
					<dd className="font-bold tabular-nums" data-testid="till-bill-typed">
						{typedWords(item, t)}
					</dd>
				</div>
				<div>
					<dt className="text-sm text-ink-muted">{t("tillBills.who")}</dt>
					<dd className="font-bold break-words">{whoWords(item, t)}</dd>
				</div>
				<div>
					<dt className="text-sm text-ink-muted">
						{t("tillBills.orderTotal")}
					</dt>
					<dd className="font-bold tabular-nums">
						{formatVnd(item.order_total)}
					</dd>
				</div>
				<div>
					<dt className="text-sm text-ink-muted">{t("tillBills.iposTotal")}</dt>
					<dd className="font-bold tabular-nums" data-testid="till-bill-ipos">
						{ipos.amount}
						{ipos.difference === null ? null : (
							<span className="font-normal"> {ipos.difference}</span>
						)}
					</dd>
				</div>
			</dl>
			{extra.length === 0 ? null : (
				<p className="text-sm text-ink-muted break-words">
					{extra.join(" · ")}
				</p>
			)}
			<RowActions item={item} onFix={onFix} onCheck={onCheck} stacked={false} />
		</li>
	);
}

/** The bills as a table (the tablet). */
function BillTable({
	items,
	onFix,
	onCheck,
}: {
	readonly items: readonly TillBillItem[];
	readonly onFix: (item: TillBillItem) => void;
	readonly onCheck: (item: TillBillItem) => void;
}) {
	const { t } = useI18n();
	return (
		<div className={`${card} overflow-hidden`}>
			<table className="w-full text-left text-body">
				<thead className="bg-surface-sunken text-sm text-ink-muted">
					<tr>
						<th scope="col" className="px-4 py-3 font-bold">
							{t("tillBills.order")}
						</th>
						<th scope="col" className="px-3 py-3 font-bold">
							{t("tillBills.typed")}
						</th>
						<th scope="col" className="px-3 py-3 text-right font-bold">
							{t("tillBills.orderTotal")}
						</th>
						<th scope="col" className="px-3 py-3 text-right font-bold">
							{t("tillBills.iposTotal")}
						</th>
						<th scope="col" className="px-3 py-3 font-bold">
							{t("tillBills.who")}
						</th>
						<th scope="col" className="px-4 py-3 font-bold">
							<span className="sr-only">{t("tillBills.actions")}</span>
						</th>
					</tr>
				</thead>
				<tbody className="divide-y divide-line">
					{items.map((item) => {
						const ipos = iposWords(item, t);
						const extra = extraWords(item, t);
						return (
							<tr
								key={item.id}
								className="align-top"
								data-testid="till-bill-tr"
								data-bill={item.id}
								data-state={item.match_state}
							>
								<td className="px-4 py-3">
									<Link
										to={`/don/${item.order.id}`}
										className="font-extrabold underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-focus"
									>
										{placeWords(item, t)}
									</Link>
									<p className="text-sm text-ink-muted">
										{dayAndClock(item.order.placed_at)}
									</p>
									<p className="pt-1">
										<StatePill item={item} />
									</p>
								</td>
								<td className="px-3 py-3 font-bold tabular-nums">
									{typedWords(item, t)}
								</td>
								<td className="px-3 py-3 text-right font-bold tabular-nums">
									{formatVnd(item.order_total)}
								</td>
								<td className="px-3 py-3 text-right font-bold tabular-nums">
									{ipos.amount}
									{ipos.difference === null ? null : (
										<span className="block font-normal">{ipos.difference}</span>
									)}
								</td>
								<td className="px-3 py-3">
									<span className="font-bold">{whoWords(item, t)}</span>
									{extra.length === 0 ? null : (
										<p className="text-sm text-ink-muted break-words">
											{extra.join(" · ")}
										</p>
									)}
								</td>
								<td className="px-4 py-3">
									<RowActions
										item={item}
										onFix={() => onFix(item)}
										onCheck={() => onCheck(item)}
										stacked
									/>
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

export function TillBillsPage() {
	const { t } = useI18n();
	const { client } = useSession();
	const { store } = useStore();
	const { show } = useToast();
	const queryClient = useQueryClient();
	const [filter, setFilter] = useState<TillBillFilter>("open");
	const [fixing, setFixing] = useState<TillBillItem | null>(null);
	const [checking, setChecking] = useState<TillBillItem | null>(null);
	const [message, setMessage] = useState<string | null>(null);
	const list = useQuery({
		queryKey: ["till-bills", store.id, "list", filter],
		queryFn: () => tillBillQueue(client, store.id, filter),
		refetchInterval: 30_000,
	});
	const data = list.data;
	const reload = () =>
		void queryClient.invalidateQueries({ queryKey: ["till-bills", store.id] });
	const closeWith = (words: string, asMessage = false) => {
		setFixing(null);
		setChecking(null);
		if (asMessage) setMessage(words);
		else show(words);
		reload();
	};
	return (
		<div
			className="mx-auto flex max-w-5xl flex-col gap-4"
			data-testid="till-bills-page"
		>
			<PageTitle>{t("tillBills.title")}</PageTitle>
			{data === undefined ? (
				list.isError ? (
					<PlainNote tone="negative" testId="till-bills-failed">
						{failureWords(list.error, t)}
					</PlainNote>
				) : (
					<Loading label={t("app.loading")} />
				)
			) : (
				<>
					<p
						className="-mt-2 text-body text-ink-muted"
						data-testid="till-bills-lead"
					>
						{data.last_sync_at === null
							? t("tillBills.leadNoSync")
							: t("tillBills.lead", { time: dayAndClock(data.last_sync_at) })}
					</p>
					<div className="-mx-4 md:mx-0">
						<ChipGroup
							label={t("tillBills.filters")}
							chips={TILL_BILL_FILTERS.map((key) => ({
								key,
								label: t(`tillBills.filter.${key}`, {
									count: data.counts[key],
								}),
							}))}
							selected={filter}
							onSelect={(key) => {
								setFilter(key as TillBillFilter);
								setMessage(null);
							}}
							testId="till-bills-filter"
						/>
					</div>
					{message === null ? null : (
						<PlainNote tone="warning" testId="till-bills-message">
							{message}
						</PlainNote>
					)}
					{data.items.length === 0 ? (
						<PlainNote testId="till-bills-empty">
							{t(`tillBills.empty.${filter}`)}
						</PlainNote>
					) : (
						<>
							<ul
								className="flex flex-col gap-3 md:hidden"
								data-testid="till-bills-list"
							>
								{data.items.map((item) => (
									<BillCard
										key={item.id}
										item={item}
										onFix={() => setFixing(item)}
										onCheck={() => setChecking(item)}
									/>
								))}
							</ul>
							<div className="hidden md:block" data-testid="till-bills-table">
								<BillTable
									items={data.items}
									onFix={setFixing}
									onCheck={setChecking}
								/>
							</div>
						</>
					)}
					{data.items.length >= 200 ? (
						<p className="text-sm text-ink-muted">
							{t("tillBills.limited", { count: 200 })}
						</p>
					) : null}
					<p className="text-sm text-ink-muted">{t("tillBills.privacy")}</p>
				</>
			)}
			{fixing === null ? null : (
				<FixDialog
					item={fixing}
					onClose={() => setFixing(null)}
					onDone={closeWith}
				/>
			)}
			{checking === null ? null : (
				<CheckDialog
					item={checking}
					onClose={() => setChecking(null)}
					onDone={closeWith}
				/>
			)}
		</div>
	);
}

type PhotoLoad =
	| { readonly state: "idle" | "loading" | "failed" | "removed" }
	| { readonly state: "ready"; readonly url: string };

/** The bill's photo for a manager: a 60-second signed link, asked for when the dialog opens; tap to enlarge. */
function BillPhoto({ item }: { readonly item: TillBillItem }) {
	const { t } = useI18n();
	const { client } = useSession();
	const [load, setLoad] = useState<PhotoLoad>({
		state: item.photo_removed ? "removed" : "loading",
	});
	const [large, setLarge] = useState(false);
	useEffect(() => {
		if (!item.photo || item.photo_removed) return;
		let live = true;
		(async () => {
			try {
				const answer = await tillBillPhoto(client, item.id);
				if (answer.state !== "ok") {
					if (live)
						setLoad({
							state: answer.refusal === "photo_removed" ? "removed" : "failed",
						});
					return;
				}
				const signed = await client.storage
					.from(answer.photo.bucket)
					.createSignedUrl(answer.photo.path, answer.photo.signed_seconds);
				if (!live) return;
				if (signed.error || !signed.data?.signedUrl)
					setLoad({ state: "failed" });
				else setLoad({ state: "ready", url: signed.data.signedUrl });
			} catch {
				if (live) setLoad({ state: "failed" });
			}
		})();
		return () => {
			live = false;
		};
	}, [client, item.id, item.photo, item.photo_removed]);
	if (!item.photo && !item.photo_removed) return null;
	const who = item.captured?.name ?? t("till.someone");
	const alt = t("tillBills.photoAlt", { order: placeWords(item, t) });
	return (
		<div
			className="flex flex-col gap-2 rounded-card-xl bg-surface-sunken p-2"
			data-testid="till-bill-photo"
			data-state={load.state}
		>
			{load.state === "ready" ? (
				<button
					type="button"
					className="flex items-center gap-3 rounded-card-xl text-left focus-visible:outline-2 focus-visible:outline-focus"
					aria-expanded={large}
					onClick={() => setLarge((value) => !value)}
					data-testid="till-bill-photo-toggle"
				>
					<img
						src={load.url}
						alt={alt}
						className="h-[74px] w-14 shrink-0 rounded-tile border border-line object-cover"
					/>
					<span className="min-w-0 flex-1">
						<span className="block font-bold">
							{t("tillBills.photo", { name: who })}
						</span>
						<span className="block text-sm text-ink-muted">
							{large ? t("tillBills.photoClose") : t("tillBills.photoOpen")}
						</span>
					</span>
				</button>
			) : (
				<p className="px-2 py-1 text-sm text-ink-muted" role="status">
					{load.state === "removed"
						? t("tillBills.photoRemoved")
						: load.state === "failed"
							? t("tillBills.photoFailed")
							: t("tillBills.photoLoading")}
				</p>
			)}
			{large && load.state === "ready" ? (
				<img
					src={load.url}
					alt={alt}
					className="max-h-[60vh] w-full rounded-tile border border-line object-contain"
					data-testid="till-bill-photo-large"
				/>
			) : null}
		</div>
	);
}

type CandidatesLoad =
	| { readonly state: "loading" }
	| { readonly state: "failed" }
	| { readonly state: "ready"; readonly answer: TillBillCandidates };

/**
 * "Sửa số hóa đơn": what was typed and why it did not match, the bill's photo, the suggestions from the synced iPOS data
 * (same total, the app's source, near the order's time, not linked to another order) and the right number, typed or
 * taken from a suggestion. Saving matches the bill again at once against the data already synced (no iPOS call).
 */
export function FixDialog({
	item,
	onClose,
	onDone,
}: {
	readonly item: TillBillItem;
	readonly onClose: () => void;
	readonly onDone: (message: string, asMessage?: boolean) => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { member } = useMember();
	const id = useId();
	const [candidates, setCandidates] = useState<CandidatesLoad>({
		state: "loading",
	});
	const [choice, setChoice] = useState<string>("other");
	const [number, setNumber] = useState("");
	const [tried, setTried] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const input = useRef<HTMLInputElement>(null);
	useEffect(() => {
		let live = true;
		tillBillCandidates(client, item.id).then(
			(answer) => {
				if (!live) return;
				const list = Array.isArray(answer?.candidates) ? answer.candidates : [];
				setCandidates({
					state: "ready",
					answer: { ...answer, candidates: list },
				});
				const first = list.find((each) => !each.linked_here);
				if (first !== undefined) {
					setChoice(first.invoice_id);
					setNumber(first.receipt_no);
				}
			},
			() => {
				if (live) setCandidates({ state: "failed" });
			},
		);
		return () => {
			live = false;
		};
	}, [client, item.id]);
	const typed = typedBillNo(number);
	const valid = billNoValid(typed);
	const error =
		tried && !valid
			? t(
					typed === ""
						? "tillBills.error.billNo.required"
						: "tillBills.error.billNo.digits",
				)
			: null;
	const place = placeWords(item, t);
	const state = shownState(item);
	const submit = async () => {
		setTried(true);
		setMessage(null);
		if (!valid) {
			input.current?.focus();
			return;
		}
		setBusy(true);
		try {
			const answer = await fixTillBill(client, item, typed);
			if (answer.state === "fixed") {
				onDone(
					answer.bill.match_state === "matched"
						? t("tillBills.fixedMatched", { order: place })
						: t("tillBills.fixedOther", {
								order: place,
								state: t(`tillBills.state.${shownState(answer.bill)}`),
							}),
				);
				return;
			}
			if (answer.state === "conflict") {
				onDone(t("tillBills.refusal.conflict"), true);
				return;
			}
			setMessage(refusalWords(answer, typed, t));
			input.current?.focus();
		} catch (failure) {
			setMessage(failureWords(failure, t));
		} finally {
			setBusy(false);
		}
	};
	const lead =
		item.bill_no === null
			? t("tillBills.fixLeadNoNumber", { amount: formatVnd(item.order_total) })
			: t("tillBills.fixLead", {
					billNo: item.bill_no,
					amount: formatVnd(item.order_total),
					name: item.captured?.name ?? t("till.someone"),
					time: item.captured === null ? "" : dayAndClock(item.captured.at),
				});
	const why =
		state === "not_found"
			? t("tillBills.why.not_found", { date: shortDate(item.business_date) })
			: state === "amount_differs" && item.invoice !== null
				? t("tillBills.why.amount_differs", {
						amount: formatVnd(item.invoice.net_amount),
					})
				: state === "voided" ||
						state === "missing" ||
						state === "not_voided" ||
						state === "earned_elsewhere"
					? t(`tillBills.why.${state}`)
					: null;
	return (
		<Dialog
			title={t("tillBills.fixTitle", { order: place })}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			size="sm"
			testId="till-fix-dialog"
			footer={
				<>
					<button
						type="button"
						className={button.secondary}
						onClick={onClose}
						disabled={busy}
					>
						{t("common.back")}
					</button>
					<button
						type="button"
						className={button.primary}
						onClick={() => void submit()}
						disabled={busy}
						aria-busy={busy}
						data-testid="till-fix-submit"
					>
						{t("tillBills.fixSubmit")}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-4">
				<p className="text-body break-words" data-testid="till-fix-lead">
					{lead}
					{why === null ? null : ` ${why}`}
				</p>
				<BillPhoto item={item} />
				<fieldset
					className="flex flex-col gap-1"
					data-testid="till-fix-candidates"
				>
					<legend className="pb-1 font-extrabold">
						{t("tillBills.candidates")}
					</legend>
					{candidates.state === "loading" ? (
						<p className="text-sm text-ink-muted" role="status">
							{t("tillBills.candidatesLoading")}
						</p>
					) : candidates.state === "failed" ? (
						<p className="text-sm text-ink-muted">
							{t("tillBills.candidatesFailed")}
						</p>
					) : (
						<>
							<p className="pb-1 text-sm text-ink-muted">
								{candidates.answer.candidates.length === 0
									? t("tillBills.candidatesNone")
									: t("tillBills.candidatesLead", {
											source:
												candidates.answer.source === null
													? ""
													: t("tillBills.candidatesSource", {
															source: candidates.answer.source,
														}),
											from: clockOf(candidates.answer.window.from),
											to: clockOf(candidates.answer.window.to),
											date: shortDate(item.business_date),
										})}
							</p>
							{candidates.answer.candidates.map((each) => (
								<label
									key={each.invoice_id}
									className={`flex min-h-14 items-center gap-3 rounded-card-xl px-3 ${choice === each.invoice_id ? "border-card border-accent bg-surface-raised" : ""}`}
								>
									<input
										type="radio"
										name={`${id}-candidate`}
										className="size-6 shrink-0 accent-[var(--accent)]"
										checked={choice === each.invoice_id}
										onChange={() => {
											setChoice(each.invoice_id);
											setNumber(each.receipt_no);
										}}
										data-testid="till-fix-candidate"
									/>
									<span className="min-w-0 flex-1 break-words">
										<span className="font-bold tabular-nums">
											#{each.receipt_no}
										</span>{" "}
										· {clockOf(each.sold_at)} · {formatVnd(each.net_amount)}
										{each.linked_here
											? ` · ${t("tillBills.candidateHere")}`
											: ""}
										{each.earned_elsewhere === true ? (
											<span
												className="block text-sm font-bold text-ink"
												data-testid="till-fix-candidate-earned"
											>
												{t("tillBills.candidateEarned")}
											</span>
										) : null}
									</span>
									{each.source_name === null ? null : (
										<StatusPill tone="positive">{each.source_name}</StatusPill>
									)}
								</label>
							))}
							<label
								className={`flex min-h-14 items-center gap-3 rounded-card-xl px-3 ${choice === "other" ? "border-card border-accent bg-surface-raised" : ""}`}
							>
								<input
									type="radio"
									name={`${id}-candidate`}
									className="size-6 shrink-0 accent-[var(--accent)]"
									checked={choice === "other"}
									onChange={() => {
										setChoice("other");
										input.current?.focus();
									}}
									data-testid="till-fix-other"
								/>
								<span className="flex-1">{t("tillBills.otherNumber")}</span>
							</label>
						</>
					)}
				</fieldset>
				<div className="flex flex-col gap-1">
					<label htmlFor={`${id}-number`} className="font-bold">
						{t("tillBills.rightNumber")}
					</label>
					<input
						id={`${id}-number`}
						ref={input}
						className={`${field} text-2xl font-bold tabular-nums ${error === null ? "" : "border-2 border-negative"}`}
						inputMode="numeric"
						autoComplete="off"
						maxLength={40}
						value={number}
						onChange={(event) => {
							setNumber(event.target.value);
							const value = typedBillNo(event.target.value);
							const match =
								candidates.state === "ready"
									? candidates.answer.candidates.find(
											(each) => each.receipt_no === value,
										)
									: undefined;
							setChoice(match?.invoice_id ?? "other");
						}}
						aria-invalid={error !== null}
						aria-describedby={error === null ? undefined : `${id}-number-error`}
						data-testid="till-fix-number"
					/>
					{error === null ? null : (
						<p
							id={`${id}-number-error`}
							className="flex items-start gap-1 text-sm font-bold text-negative"
							data-testid="till-fix-error"
						>
							<AlertIcon size={16} />
							<span>{error}</span>
						</p>
					)}
				</div>
				<p className="text-sm text-ink-muted">
					{t("tillBills.fixAudit", { name: member.display_name })}
				</p>
				{message === null ? null : (
					<PlainNote tone="negative" testId="till-fix-message">
						{message}
					</PlainNote>
				)}
			</div>
		</Dialog>
	);
}

/**
 * "Đã kiểm tra": a note (one line, 1 to 200 characters, no phone number) and, for a member's order, what to do with
 * the stamps held, pending or earned. It stays checked while the nightly match finds the same problem.
 */
export function CheckDialog({
	item,
	onClose,
	onDone,
}: {
	readonly item: TillBillItem;
	readonly onClose: () => void;
	readonly onDone: (message: string, asMessage?: boolean) => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { member } = useMember();
	const id = useId();
	const choices = stampsChoices(item);
	const [stamps, setStamps] = useState<"keep" | "confirm" | "reverse">("keep");
	const [note, setNote] = useState("");
	const [tried, setTried] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const input = useRef<HTMLInputElement>(null);
	const check = checkTillText(note, TILL_TEXT_MAX);
	const error =
		!check.ok && (tried || check.error !== "required")
			? t(`tillBills.error.${check.error}`)
			: null;
	const place = placeWords(item, t);
	const submit = async () => {
		setTried(true);
		setMessage(null);
		if (!check.ok) {
			input.current?.focus();
			return;
		}
		setBusy(true);
		try {
			const answer = await checkTillBill(
				client,
				item,
				check.text,
				stamps === "keep" ? null : stamps,
			);
			if (answer.state === "checked") {
				onDone(t("tillBills.checkedToast", { order: place }));
				return;
			}
			if (answer.state === "conflict") {
				onDone(t("tillBills.refusal.conflict"), true);
				return;
			}
			if (
				answer.refusal === "already_checked" ||
				answer.refusal === "nothing_to_check"
			) {
				onDone(refusalWords(answer, item.bill_no, t), true);
				return;
			}
			setMessage(refusalWords(answer, item.bill_no, t));
		} catch (failure) {
			setMessage(failureWords(failure, t));
		} finally {
			setBusy(false);
		}
	};
	return (
		<Dialog
			title={t("tillBills.checkTitle", { order: place })}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			size="sm"
			testId="till-check-dialog"
			footer={
				<>
					<button
						type="button"
						className={button.secondary}
						onClick={onClose}
						disabled={busy}
					>
						{t("common.back")}
					</button>
					<button
						type="button"
						className={button.primary}
						onClick={() => void submit()}
						disabled={busy}
						aria-busy={busy}
						data-testid="till-check-submit"
					>
						{t("tillBills.checkSubmit")}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-4">
				<p className="flex flex-wrap items-center gap-2 text-body">
					<StatePill item={item} />
					<span className="font-bold tabular-nums">{typedWords(item, t)}</span>
					<span>· {formatVnd(item.order_total)}</span>
				</p>
				<div className="flex flex-col gap-1">
					<label htmlFor={`${id}-note`} className="font-bold">
						{t("tillBills.checkNote")}
					</label>
					<input
						id={`${id}-note`}
						ref={input}
						className={`${field} ${error === null ? "" : "border-2 border-negative"}`}
						value={note}
						autoComplete="off"
						maxLength={TILL_TEXT_MAX + 40}
						onChange={(event) => setNote(event.target.value)}
						aria-invalid={error !== null}
						aria-describedby={
							error === null
								? `${id}-note-hint`
								: `${id}-note-hint ${id}-note-error`
						}
						data-testid="till-check-note"
						data-autofocus
					/>
					<p id={`${id}-note-hint`} className="text-sm text-ink-muted">
						{t("tillBills.checkNoteHint")}
					</p>
					{error === null ? null : (
						<p
							id={`${id}-note-error`}
							className="flex items-start gap-1 text-sm font-bold text-negative"
							data-testid="till-check-error"
						>
							<AlertIcon size={16} />
							<span>{error}</span>
						</p>
					)}
				</div>
				{choices.length === 0 ? null : (
					<fieldset
						className="flex flex-col gap-1"
						data-testid="till-check-stamps"
					>
						<legend className="pb-1 font-extrabold">
							{t("tillBills.stampsLegend")}
						</legend>
						{choices.map((value) => (
							<label
								key={value}
								className="flex min-h-12 items-center gap-3 rounded-card-xl px-2 hover:bg-surface-sunken"
							>
								<input
									type="radio"
									name={`${id}-stamps`}
									className="size-6 shrink-0 accent-[var(--accent)]"
									checked={stamps === value}
									onChange={() => setStamps(value)}
									data-testid={`till-check-stamps-${value}`}
								/>
								<span className="font-semibold">
									{t(`tillBills.stampsChoice.${value}`)}
								</span>
							</label>
						))}
					</fieldset>
				)}
				<p className="text-sm text-ink-muted">
					{t("tillBills.checkAudit", { name: member.display_name })}
				</p>
				{message === null ? null : (
					<PlainNote tone="negative" testId="till-check-message">
						{message}
					</PlainNote>
				)}
			</div>
		</Dialog>
	);
}
