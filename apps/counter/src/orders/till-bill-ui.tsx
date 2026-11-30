import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { kitButton, StatusPill } from "@fnb/zalo-mini/ui-kit";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { RpcError } from "../lib/rpc";
import { isManager, useMember, useSession } from "../lib/session";
import { clockOf } from "../lib/time";
import { Dialog } from "../ui/dialog";
import {
	AlertIcon,
	BankIcon,
	CameraIcon,
	CashIcon,
	CheckIcon,
	NoteIcon,
	ReceiptIcon,
	StarIcon,
	TrashIcon,
} from "../ui/icons";
import { button, card, field, PlainNote } from "../ui/kit";
import { useNow } from "./order-bits";
import {
	checkBillForm,
	checkTillText,
	DIFFERENCE_NOTE_MAX,
	DIFFERENCE_REASONS,
	type DifferenceReason,
	needsReason,
	releaseTillBill,
	type SaveTillBillAnswer,
	saveTillBill,
	TILL_TEXT_MAX,
	type TillBill,
	voidTillPayment,
} from "./till-bill";
import {
	boardChip,
	cardMode,
	doorPayment,
	editDay,
	editOffered,
	hasTillBill,
	parseTotal,
	signedVnd,
	tillPaymentToUndo,
	totalText,
	typedBillNo,
	undoAllowed,
	voidOnIposReminder,
} from "./till-bill-view";
import { type PhotoProblem, preparePhoto, uploadBillPhoto } from "./till-photo";
import type { Order } from "./types";

// The counter's screens of the iPOS bill step (ADR-079, the owner's Design 1 of 2026-11-30, screens 01 to 11): the
// "Hóa đơn iPOS" card of an order (the number as printed, the total prefilled with the order's, an optional photo taken
// with the camera, "Lưu hóa đơn", the how-to line; beyond 1.000đ of difference a reason, a short note and a
// confirmation; the saved bill with "Sửa" until the end of the business day), the board's chips ("Chưa nhập iPOS",
// "HĐ #…"), the gate's line under a held "Bắt đầu giao" or "Hoàn thành" with a manager's "Nhập sau", and the door
// money's line. Every text a person typed is shown as text (React escapes it); the photo is never shown back to staff
// once saved (only managers read it, through the managers' list).

type Translate = (
	key: string,
	params?: Record<string, string | number>,
) => string;

/** A sentinel the translator keeps as it is, to set one part of a sentence in bold. */
const MARK = "\u0001";

function withBold(
	t: Translate,
	key: string,
	name: string,
	bold: string,
	params: Record<string, string | number> = {},
): ReactNode {
	const [before = "", after = ""] = t(key, { ...params, [name]: MARK }).split(
		MARK,
	);
	return (
		<>
			{before}
			<span className="font-bold">{bold}</span>
			{after}
		</>
	);
}

function failureWords(error: unknown, t: Translate, prefix: string): string {
	if (error instanceof RpcError) {
		if (error.network) return t("common.network");
		if (error.code === "22023") return t(`${prefix}.invalid`);
	}
	return t(`${prefix}.failed`);
}

/** The chip of the board's card and the order's head: "Chưa nhập iPOS", or "HĐ #001235" once saved. */
export function TillBillChip({
	order,
	savedToo = true,
}: {
	readonly order: Order;
	/** false on the order's head, where the card shows the saved bill */
	readonly savedToo?: boolean;
}) {
	const { t } = useI18n();
	const chip = boardChip(order);
	if (chip === null) return null;
	if (chip.kind === "missing")
		return (
			<StatusPill tone="warning" testId="till-chip">
				<span className="inline-flex items-center gap-1" data-kind="missing">
					<ReceiptIcon size={14} />
					{t("till.chip.missing")}
				</span>
			</StatusPill>
		);
	if (!savedToo) return null;
	return (
		<span
			className="inline-flex items-center gap-1 text-sm font-bold text-ink-muted tabular-nums"
			data-testid="till-chip"
			data-kind="saved"
		>
			<CheckIcon size={16} />
			<span className="sr-only">{t("till.chip.savedSr")} </span>
			{t("till.chip.saved", { billNo: chip.billNo })}
		</span>
	);
}

/**
 * "Đã thu tiền mặt 75.000đ · tiền vào két iPOS": the money taken for the bill, never the app's drawer. With onChanged,
 * "Bỏ khoản đã thu" undoes it (counter_void_payment) for the person who recorded it within 10 minutes or an owner or
 * manager, until the order completes; anyone else is told to ask a manager. Undone, the order may be cancelled or its
 * delivery reported as failed (the server refuses both while the money stands).
 */
export function DoorMoneyLine({
	order,
	onChanged,
}: {
	readonly order: Order;
	readonly onChanged?: (order: Order, message?: string) => void;
}) {
	const { t } = useI18n();
	const { member, userId } = useMember();
	const now = useNow(30_000);
	const [undoing, setUndoing] = useState(false);
	const paid = doorPayment(order);
	if (paid === null || order.payment_status === "unpaid") return null;
	const payment = onChanged === undefined ? null : tillPaymentToUndo(order);
	const allowed =
		payment === null
			? null
			: undoAllowed(payment, isManager(member), userId, now);
	return (
		<div className="flex flex-col gap-2">
			<p
				className="flex items-center gap-2 rounded-card-xl bg-positive-soft px-4 py-3 text-body font-bold"
				data-testid="till-door-paid"
				data-method={paid.method}
			>
				{paid.method === "transfer" ? <BankIcon /> : <CashIcon />}
				{t(`till.doorPaid.${paid.method}`, { amount: formatVnd(paid.amount) })}
			</p>
			{allowed === "yes" ? (
				<button
					type="button"
					className={`${kitButton.secondary} self-start px-4`}
					onClick={() => setUndoing(true)}
					data-testid="till-undo-open"
				>
					<TrashIcon size={20} />
					{t("till.undo.open")}
				</button>
			) : allowed === "manager" ? (
				<p className="text-sm text-ink-muted" data-testid="till-undo-manager">
					{t("till.undo.managerOnly")}
				</p>
			) : null}
			{undoing && payment !== null && onChanged !== undefined ? (
				<TillUndoDialog
					order={order}
					payment={payment}
					onClose={() => setUndoing(false)}
					onDone={(next, words) => {
						setUndoing(false);
						onChanged(next, words);
					}}
				/>
			) : null}
		</div>
	);
}

/**
 * "Bỏ khoản đã thu": the reason (one line, 1 to 200 characters, never a phone number), what happens to the order, and
 * the reminder that a bill not sold is voided on iPOS; the server decides who may (manager_required) and when.
 */
export function TillUndoDialog({
	order,
	payment,
	onClose,
	onDone,
}: {
	readonly order: Order;
	readonly payment: { readonly id: string; readonly amount: number };
	readonly onClose: () => void;
	readonly onDone: (order: Order, message: string) => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { member } = useMember();
	const id = useId();
	const [reason, setReason] = useState("");
	const [tried, setTried] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const input = useRef<HTMLInputElement>(null);
	const check = checkTillText(reason, TILL_TEXT_MAX);
	const error =
		!check.ok && (tried || check.error !== "required")
			? t(`till.undo.error.${check.error}`)
			: null;
	const amount = formatVnd(payment.amount);
	const billNo =
		order.till_bill?.state === "saved" ? order.till_bill.bill_no : null;
	const submit = async () => {
		setTried(true);
		setMessage(null);
		if (!check.ok) {
			input.current?.focus();
			return;
		}
		setBusy(true);
		try {
			const answer = await voidTillPayment(client, payment.id, check.text);
			if (answer.state === "voided") {
				onDone(
					answer.order,
					billNo === null
						? t("till.undo.toastNoNumber", { amount })
						: t("till.undo.toast", { amount, billNo }),
				);
				return;
			}
			setMessage(t(`till.undo.refusal.${answer.refusal ?? "failed"}`));
		} catch (failure) {
			setMessage(
				failure instanceof RpcError && failure.code === "22023"
					? t("till.undo.error.oneLine")
					: failureWords(failure, t, "till.undo.refusal"),
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<Dialog
			title={t("till.undo.title", { order: order.display_no ?? "" })}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			size="sm"
			testId="till-undo-dialog"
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
						className={button.destructive}
						onClick={() => void submit()}
						disabled={busy}
						aria-busy={busy}
						data-testid="till-undo-submit"
					>
						{t("till.undo.submit", { amount })}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-4">
				<p className="text-body">{t("till.undo.lead", { amount })}</p>
				<div className="flex flex-col gap-1">
					<label htmlFor={`${id}-reason`} className="font-bold">
						{t("till.undo.reason")}
					</label>
					<input
						id={`${id}-reason`}
						ref={input}
						className={`${field} ${error === null ? "" : "border-2 border-negative"}`}
						value={reason}
						autoComplete="off"
						maxLength={TILL_TEXT_MAX + 40}
						onChange={(event) => setReason(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								void submit();
							}
						}}
						aria-invalid={error !== null}
						aria-describedby={
							error === null
								? `${id}-reason-hint`
								: `${id}-reason-hint ${id}-reason-error`
						}
						data-testid="till-undo-reason"
						data-autofocus
					/>
					<p id={`${id}-reason-hint`} className="text-sm text-ink-muted">
						{t("till.undo.reasonHint")}
					</p>
					{error === null ? null : (
						<p
							id={`${id}-reason-error`}
							className="flex items-start gap-1 text-sm font-bold text-negative"
							data-testid="till-undo-error"
						>
							<AlertIcon size={16} />
							<span>{error}</span>
						</p>
					)}
				</div>
				<p
					className="rounded-card-xl bg-warning-soft px-4 py-3 text-body break-words"
					data-testid="till-undo-ipos"
				>
					{billNo === null
						? t("till.undo.iposNoNumber")
						: t("till.undo.ipos", { billNo })}
				</p>
				<p className="text-sm text-ink-muted">
					{t("till.undo.audit", { name: member.display_name })}
				</p>
				{message === null ? null : (
					<PlainNote tone="negative" testId="till-undo-message">
						{message}
					</PlainNote>
				)}
			</div>
		</Dialog>
	);
}

/** Where the order's stamps are on the one card, the phone programme, as the staff should know it. */
function StampsLine({ bill }: { readonly bill: TillBill }) {
	const { t } = useI18n();
	const state = bill.stamps.member ? bill.stamps.state : "not_member";
	return (
		<p
			className="flex items-start gap-2 rounded-card-xl bg-surface-sunken px-4 py-3 text-body"
			data-testid="till-stamps"
			data-state={state}
		>
			<StarIcon size={20} />
			{state === "waiting" ? (
				<span>
					<span className="font-bold">{t("till.stamps.waitingStrong")}</span>{" "}
					{t("till.stamps.waitingRest")}
				</span>
			) : (
				<span>{t(`till.stamps.${state}`, { count: bill.stamps.stamps })}</span>
			)}
		</p>
	);
}

/**
 * The bill card of an order of the step: nothing for any other order; the form until a number is saved (also for an
 * order a manager let go with "Nhập sau"); the saved bill afterwards, with "Sửa" while the person may still edit it.
 */
export function TillBillCard({
	order,
	onChanged,
}: {
	readonly order: Order;
	readonly onChanged: (order: Order, message?: string) => void;
}) {
	const { member } = useMember();
	const manager = isManager(member);
	const now = useNow(30_000);
	const [editing, setEditing] = useState(false);
	const mode = cardMode(order, editing);
	const bill = order.till_bill;
	if (mode === "none" || bill === null || bill === undefined) return null;
	if (mode === "saved")
		return (
			<SavedBill
				order={order}
				bill={bill}
				canEdit={editOffered(order, bill, manager, now)}
				manager={manager}
				now={now}
				onEdit={() => setEditing(true)}
				onChanged={onChanged}
			/>
		);
	return (
		<BillForm
			key={`${bill.id ?? "new"}-${bill.version}`}
			order={order}
			bill={bill}
			onCancel={editing ? () => setEditing(false) : null}
			onSaved={(next, words) => {
				setEditing(false);
				onChanged(next, words);
			}}
		/>
	);
}

function SavedBill({
	order,
	bill,
	canEdit,
	manager,
	now,
	onEdit,
	onChanged,
}: {
	readonly order: Order;
	readonly bill: TillBill;
	readonly canEdit: boolean;
	readonly manager: boolean;
	readonly now: number;
	readonly onEdit: () => void;
	readonly onChanged: (order: Order, message?: string) => void;
}) {
	const { t } = useI18n();
	const id = useId();
	const day = editDay(bill.editable_until);
	const inWindow = now < Date.parse(bill.editable_until);
	const unsold =
		order.status === "cancelled" || order.status === "delivery_failed";
	// an order that ended unsold: its bill is still a sale on iPOS until someone voids it there
	const reminder = voidOnIposReminder(order);
	const who = [
		bill.captured_at === null
			? null
			: t("till.savedBy", {
					name: bill.captured_by_name ?? t("till.someone"),
					time: clockOf(bill.captured_at),
				}),
		bill.edited_at === null
			? null
			: t("till.editedBy", {
					name: bill.edited_by_name ?? t("till.someone"),
					time: clockOf(bill.edited_at),
				}),
		bill.photo ? t("till.withPhoto") : null,
	].filter((part): part is string => part !== null);
	return (
		<section
			className={`${card} flex flex-col gap-3 p-5`}
			aria-labelledby={`${id}-title`}
			data-testid="till-bill-card"
			data-state="saved"
		>
			<div className="flex items-center gap-3">
				<span
					aria-hidden="true"
					className="flex size-9 shrink-0 items-center justify-center rounded-full bg-positive text-surface-raised"
				>
					<CheckIcon size={20} />
				</span>
				<div className="min-w-0 flex-1">
					<h2
						id={`${id}-title`}
						className="text-lg leading-snug font-extrabold break-words"
						data-testid="till-saved-title"
					>
						<span className="sr-only">{t("till.savedSr")} </span>
						{t("till.savedTitle", {
							billNo: bill.bill_no ?? "",
							amount: formatVnd(bill.bill_total ?? bill.order_total),
						})}
					</h2>
					{who.length === 0 ? null : (
						<p className="text-sm text-ink-muted" data-testid="till-saved-by">
							{who.join(" · ")}
						</p>
					)}
				</div>
			</div>
			{bill.difference_reason === null || bill.bill_total === null ? null : (
				<p
					className="rounded-card-xl bg-warning-soft px-4 py-3 text-body break-words"
					data-testid="till-saved-differs"
				>
					{t("till.savedDiffers", {
						bill: formatVnd(bill.bill_total),
						order: formatVnd(bill.order_total),
						reason: t(`till.reason.${bill.difference_reason}`),
						note: bill.difference_note ?? "",
					})}
				</p>
			)}
			{reminder === null ? null : (
				<p
					className="flex items-start gap-2 rounded-card-xl bg-warning-soft px-4 py-3 text-body font-bold break-words"
					data-testid="till-void-reminder"
					data-kind={reminder.kind}
				>
					<AlertIcon />
					<span>
						{t(`till.voidReminder.${reminder.kind}`, {
							billNo: reminder.billNo,
						})}
					</span>
				</p>
			)}
			<DoorMoneyLine order={order} onChanged={onChanged} />
			{unsold ? null : <StampsLine bill={bill} />}
			{unsold ? null : (
				<div className="flex flex-wrap items-center gap-3">
					<p
						className="min-w-0 flex-1 text-sm text-ink-muted"
						data-testid="till-edit-window"
					>
						{inWindow
							? t("till.editUntil", { date: day })
							: t(manager ? "till.editManager" : "till.editManagerOnly", {
									date: day,
								})}
					</p>
					{canEdit ? (
						<button
							type="button"
							className={`${kitButton.secondary} shrink-0 px-4`}
							aria-label={t("till.editAria")}
							onClick={onEdit}
							data-testid="till-edit"
						>
							<NoteIcon size={20} />
							{t("till.edit")}
						</button>
					) : null}
				</div>
			)}
		</section>
	);
}

type Photo =
	| { readonly kind: "none" }
	| {
			readonly kind: "working";
			readonly blob: Blob | null;
			readonly at: number;
	  }
	| {
			readonly kind: "ready";
			readonly blob: Blob;
			readonly at: number;
			readonly path: string;
			readonly hash: string;
	  }
	| { readonly kind: "failed"; readonly problem: PhotoProblem };

/** The blob's address for the thumbnail, revoked when the photo changes or the card goes. */
function useBlobUrl(blob: Blob | null): string | null {
	const [url, setUrl] = useState<string | null>(null);
	useEffect(() => {
		if (blob === null) {
			setUrl(null);
			return;
		}
		const made = URL.createObjectURL(blob);
		setUrl(made);
		return () => URL.revokeObjectURL(made);
	}, [blob]);
	return url;
}

type FieldName = "billNo" | "total" | "reason" | "note" | "confirm";

function BillForm({
	order,
	bill,
	onCancel,
	onSaved,
}: {
	readonly order: Order;
	readonly bill: TillBill;
	readonly onCancel: (() => void) | null;
	readonly onSaved: (order: Order, message?: string) => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const id = useId();
	const orderTotal = bill.order_total;
	const [billNo, setBillNo] = useState(bill.bill_no ?? "");
	const [total, setTotal] = useState(totalText(bill.bill_total ?? orderTotal));
	const [reason, setReason] = useState<DifferenceReason | null>(
		bill.difference_reason,
	);
	const [note, setNote] = useState(bill.difference_note ?? "");
	const [confirmed, setConfirmed] = useState(false);
	const [photo, setPhoto] = useState<Photo>({ kind: "none" });
	const [dropKept, setDropKept] = useState(false);
	const [tried, setTried] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [serverField, setServerField] = useState<FieldName | null>(null);
	const picker = useRef<HTMLInputElement>(null);
	const refs = {
		billNo: useRef<HTMLInputElement>(null),
		total: useRef<HTMLInputElement>(null),
		reason: useRef<HTMLInputElement>(null),
		note: useRef<HTMLInputElement>(null),
		confirm: useRef<HTMLInputElement>(null),
	};
	const thumb = useBlobUrl(
		photo.kind === "ready" || photo.kind === "working" ? photo.blob : null,
	);
	const typedTotal = parseTotal(total);
	const differs = typedTotal !== null && needsReason(typedTotal, orderTotal);
	const check = checkBillForm(
		{
			billNo: typedBillNo(billNo),
			total: typedTotal,
			reason: differs ? reason : null,
			note: differs ? note : "",
		},
		orderTotal,
	);
	const fieldError = (name: FieldName): string | null => {
		if (name === "confirm")
			return tried && differs && !confirmed
				? t("till.error.confirm.required")
				: null;
		if (!tried || check.ok || check.field !== name) return null;
		return t(`till.error.${name}.${check.error}`);
	};
	const errors = {
		billNo: fieldError("billNo"),
		total: fieldError("total"),
		reason: fieldError("reason"),
		note: fieldError("note"),
		confirm: fieldError("confirm"),
	};
	const describedBy = (name: FieldName, hint: string | null) =>
		[hint, errors[name] === null ? null : `${id}-${name}-error`]
			.filter((part): part is string => part !== null)
			.join(" ") || undefined;
	const errorLine = (name: FieldName) =>
		errors[name] === null ? null : (
			<p
				id={`${id}-${name}-error`}
				className="flex items-start gap-1 text-sm font-bold text-negative"
				data-testid={`till-error-${name}`}
			>
				<AlertIcon size={16} />
				<span>{errors[name]}</span>
			</p>
		);

	const take = () => picker.current?.click();
	const chosen = async (file: File | undefined) => {
		if (file === undefined) return;
		setDropKept(false);
		setPhoto({ kind: "working", blob: null, at: Date.now() });
		const prepared = await preparePhoto(file);
		if (!prepared.ok) {
			setPhoto({ kind: "failed", problem: prepared.problem });
			return;
		}
		const at = Date.now();
		setPhoto({ kind: "working", blob: prepared.blob, at });
		const uploaded = await uploadBillPhoto(client, order.id, prepared.blob);
		setPhoto(
			uploaded.ok
				? {
						kind: "ready",
						blob: prepared.blob,
						at,
						path: uploaded.path,
						hash: uploaded.hash,
					}
				: { kind: "failed", problem: uploaded.problem },
		);
	};

	const submit = async () => {
		setTried(true);
		setMessage(null);
		setServerField(null);
		if (!check.ok) {
			refs[check.field].current?.focus();
			return;
		}
		if (differs && !confirmed) {
			refs.confirm.current?.focus();
			return;
		}
		if (photo.kind === "working") return;
		setBusy(true);
		try {
			const answer: SaveTillBillAnswer = await saveTillBill(client, order, {
				billNo: check.billNo,
				total: check.total,
				reason: check.reason,
				note: check.note,
				photo:
					photo.kind === "ready"
						? { path: photo.path, hash: photo.hash }
						: dropKept
							? { remove: true }
							: null,
			});
			if (answer.state === "saved") {
				onSaved(
					answer.order,
					t("till.savedToast", {
						billNo: check.billNo,
						order: answer.order.display_no ?? "",
					}),
				);
				return;
			}
			if (answer.state === "conflict") {
				onSaved(answer.order, t("till.refusal.conflict"));
				return;
			}
			const refusal = answer.refusal ?? "failed";
			if (refusal === "bill_no_taken") {
				setServerField("billNo");
				refs.billNo.current?.focus();
				setMessage(
					answer.taken_by?.display_no
						? t("till.refusal.bill_no_taken", {
								billNo: check.billNo,
								order: answer.taken_by.display_no,
							})
						: t("till.refusal.bill_no_takenUnknown", {
								billNo: check.billNo,
							}),
				);
				return;
			}
			if (refusal === "reason_required") refs.reason.current?.focus();
			if (refusal === "note_required" || refusal === "note_invalid")
				refs.note.current?.focus();
			setMessage(t(`till.refusal.${refusal}`, { billNo: check.billNo }));
		} catch (error) {
			setMessage(failureWords(error, t, "till.refusal"));
		} finally {
			setBusy(false);
		}
	};

	const stampsLine =
		bill.stamps.member && bill.stamps.state === "waiting"
			? t(
					order.type === "delivery"
						? "till.memberLine.delivery"
						: "till.memberLine.takeaway",
				)
			: null;
	const later = bill.state === "later" ? bill.later : null;
	const hasKept = bill.photo && photo.kind === "none";
	return (
		<section
			className={`${card} flex flex-col gap-4 border-l-[6px] border-l-warning p-5`}
			aria-labelledby={`${id}-title`}
			data-testid="till-bill-card"
			data-state="form"
		>
			<div className="flex flex-wrap items-center gap-2">
				<ReceiptIcon />
				<h2
					id={`${id}-title`}
					className="min-w-0 flex-1 text-lg font-extrabold"
				>
					{t("till.title")}
				</h2>
				<StatusPill tone="warning" testId="till-unsaved">
					{t("till.unsaved")}
				</StatusPill>
			</div>
			{later === null ? null : (
				<div
					className="flex flex-col gap-1 rounded-card-xl bg-warning-soft px-4 py-3"
					data-testid="till-later-line"
				>
					<p className="text-body font-bold break-words">
						{t("till.later.line", {
							name: later.by_name ?? t("till.someone"),
							time: clockOf(later.at),
							reason: later.reason,
						})}
					</p>
					<p className="text-sm">{t("till.later.hint")}</p>
				</div>
			)}
			<p className="text-body" data-testid="till-how-to">
				{withBold(t, "till.howTo", "source", t("till.source"))}
			</p>
			{/* money taken before the number is typed (a takeaway paid at the counter while still Mới) */}
			<DoorMoneyLine order={order} onChanged={onSaved} />
			<div className="grid gap-4 sm:grid-cols-2">
				<div className="flex flex-col gap-1">
					<label htmlFor={`${id}-billNo`} className="font-bold">
						{t("till.billNo")}
					</label>
					<input
						id={`${id}-billNo`}
						ref={refs.billNo}
						className={`${field} text-2xl font-bold tabular-nums ${errors.billNo !== null || serverField === "billNo" ? "border-2 border-negative" : ""}`}
						inputMode="numeric"
						autoComplete="off"
						maxLength={40}
						placeholder={t("till.billNoPlaceholder")}
						value={billNo}
						onChange={(event) => {
							setBillNo(event.target.value);
							setServerField(null);
						}}
						aria-invalid={errors.billNo !== null || serverField === "billNo"}
						aria-describedby={describedBy("billNo", `${id}-billNo-hint`)}
						data-testid="till-bill-no"
					/>
					<p id={`${id}-billNo-hint`} className="text-sm text-ink-muted">
						{t("till.billNoHint")}
					</p>
					{errorLine("billNo")}
				</div>
				<div className="flex flex-col gap-1">
					<label htmlFor={`${id}-total`} className="font-bold">
						{t("till.total")}
					</label>
					<input
						id={`${id}-total`}
						ref={refs.total}
						className={`${field} text-2xl font-bold tabular-nums ${errors.total !== null ? "border-2 border-negative" : differs ? "border-2 border-warning" : ""}`}
						inputMode="numeric"
						autoComplete="off"
						maxLength={20}
						value={total}
						onChange={(event) => {
							setTotal(event.target.value);
							setConfirmed(false);
						}}
						onBlur={() => {
							const value = parseTotal(total);
							if (value !== null) setTotal(totalText(value));
						}}
						aria-invalid={errors.total !== null}
						aria-describedby={describedBy(
							"total",
							differs ? `${id}-differs-title` : `${id}-total-hint`,
						)}
						data-testid="till-total"
					/>
					{differs ? null : (
						<p id={`${id}-total-hint`} className="text-sm text-ink-muted">
							{t("till.totalHint")}
						</p>
					)}
					{errorLine("total")}
				</div>
			</div>
			<input
				ref={picker}
				type="file"
				accept="image/*"
				capture="environment"
				className="sr-only"
				tabIndex={-1}
				aria-hidden="true"
				onChange={(event) => {
					const file = event.target.files?.[0];
					event.target.value = "";
					void chosen(file);
				}}
				data-testid="till-photo-input"
			/>
			<PhotoBlock
				photo={photo}
				thumb={thumb}
				kept={hasKept}
				dropKept={dropKept}
				onTake={take}
				onRemove={() => {
					if (photo.kind === "none" && bill.photo) setDropKept(true);
					else setPhoto({ kind: "none" });
				}}
				onKeep={() => setDropKept(false)}
			/>
			{differs && typedTotal !== null ? (
				<div
					className="flex flex-col gap-3 rounded-card-xl bg-warning-soft p-4"
					data-testid="till-differs"
				>
					<p
						id={`${id}-differs-title`}
						className="flex gap-2 font-bold"
						role="status"
					>
						<AlertIcon />
						<span>
							{t("till.differs.title", {
								bill: formatVnd(typedTotal),
								order: formatVnd(orderTotal),
								difference: signedVnd(typedTotal - orderTotal),
							})}
						</span>
					</p>
					<p className="text-body">
						{withBold(t, "till.differs.pays", "amount", formatVnd(orderTotal))}
					</p>
					<fieldset
						className="flex flex-col"
						aria-describedby={
							errors.reason === null ? undefined : `${id}-reason-error`
						}
					>
						<legend className="sr-only">{t("till.differs.legend")}</legend>
						{DIFFERENCE_REASONS.map((value, index) => (
							<label
								key={value}
								className="flex min-h-12 items-center gap-3 rounded-card-xl px-1"
							>
								<input
									ref={index === 0 ? refs.reason : undefined}
									type="radio"
									name={`${id}-reason`}
									className="size-6 shrink-0 accent-[var(--accent)]"
									checked={reason === value}
									onChange={() => setReason(value)}
									aria-invalid={errors.reason !== null}
									data-testid={`till-reason-${value}`}
								/>
								<span className="font-semibold">
									{t(`till.reason.${value}`)}
								</span>
							</label>
						))}
					</fieldset>
					{errorLine("reason")}
					<div className="flex flex-col gap-1">
						<label htmlFor={`${id}-note`} className="font-bold">
							{t("till.differs.note")}
						</label>
						<input
							id={`${id}-note`}
							ref={refs.note}
							className={`${field} ${errors.note !== null ? "border-2 border-negative" : ""}`}
							autoComplete="off"
							maxLength={DIFFERENCE_NOTE_MAX + 40}
							value={note}
							onChange={(event) => setNote(event.target.value)}
							aria-invalid={errors.note !== null}
							aria-describedby={describedBy("note", `${id}-note-hint`)}
							data-testid="till-note"
						/>
						<p id={`${id}-note-hint`} className="text-sm">
							{t("till.differs.noteHint")}
						</p>
						{errorLine("note")}
					</div>
					<label className="flex min-h-12 items-center gap-3">
						<input
							ref={refs.confirm}
							type="checkbox"
							className="size-6 shrink-0 accent-[var(--accent)]"
							checked={confirmed}
							onChange={(event) => setConfirmed(event.target.checked)}
							aria-invalid={errors.confirm !== null}
							aria-describedby={
								errors.confirm === null ? undefined : `${id}-confirm-error`
							}
							data-testid="till-confirm"
						/>
						<span className="font-bold">
							{t("till.differs.confirm", { amount: formatVnd(typedTotal) })}
						</span>
					</label>
					{errorLine("confirm")}
				</div>
			) : null}
			<button
				type="button"
				className={`${button.primary} w-full`}
				disabled={busy || photo.kind === "working"}
				aria-busy={busy}
				onClick={() => void submit()}
				data-testid="till-save"
			>
				{busy
					? t("till.saving")
					: differs && typedTotal !== null
						? t("till.saveWithTotal", { amount: formatVnd(typedTotal) })
						: t("till.save")}
			</button>
			{onCancel === null ? null : (
				<button
					type="button"
					className={`${button.quiet} self-start`}
					onClick={onCancel}
					disabled={busy}
					data-testid="till-cancel-edit"
				>
					{t("till.cancelEdit")}
				</button>
			)}
			{message === null ? null : (
				<PlainNote tone="negative" testId="till-message">
					{message}
				</PlainNote>
			)}
			{stampsLine === null ? null : (
				<p className="text-sm text-ink-muted" data-testid="till-member-line">
					{stampsLine}
				</p>
			)}
		</section>
	);
}

function PhotoBlock({
	photo,
	thumb,
	kept,
	dropKept,
	onTake,
	onRemove,
	onKeep,
}: {
	readonly photo: Photo;
	readonly thumb: string | null;
	readonly kept: boolean;
	readonly dropKept: boolean;
	readonly onTake: () => void;
	readonly onRemove: () => void;
	readonly onKeep: () => void;
}) {
	const { t } = useI18n();
	const retake = (
		<button
			type="button"
			className={`${button.quiet} -ml-3`}
			onClick={onTake}
			data-testid="till-photo-retake"
		>
			<CameraIcon size={20} />
			<span className="pl-1">{t("till.photoRetake")}</span>
		</button>
	);
	const remove = (
		<button
			type="button"
			className={`${button.quiet} text-negative`}
			onClick={onRemove}
			data-testid="till-photo-remove"
		>
			<TrashIcon size={20} />
			<span className="pl-1">{t("till.photoRemove")}</span>
		</button>
	);
	if (photo.kind === "working" || photo.kind === "ready")
		return (
			<div
				className="flex items-start gap-3 rounded-card-xl bg-surface-sunken p-3"
				data-testid="till-photo"
				data-state={photo.kind}
			>
				{thumb === null ? (
					<span className="h-[84px] w-16 shrink-0 rounded-tile border border-line bg-surface-raised" />
				) : (
					<img
						src={thumb}
						alt={t("till.photoAlt")}
						className="h-[84px] w-16 shrink-0 rounded-tile border border-line object-cover"
						data-testid="till-photo-thumb"
					/>
				)}
				<div className="flex min-w-0 flex-1 flex-col">
					<p className="font-bold">
						{t("till.photoTaken", { time: clockOf(photo.at) })}
					</p>
					<p className="text-sm text-ink-muted" role="status">
						{photo.kind === "working"
							? t("till.photoUploading")
							: t("till.photoWho")}
					</p>
					{photo.kind === "ready" ? (
						<div className="flex flex-wrap gap-1 pt-1">
							{retake}
							{remove}
						</div>
					) : null}
				</div>
			</div>
		);
	if (kept)
		return (
			<div
				className="flex flex-col gap-1 rounded-card-xl bg-surface-sunken p-3"
				data-testid="till-photo"
				data-state={dropKept ? "dropping" : "kept"}
			>
				<p className="font-bold">{t("till.photo")}</p>
				<p className="text-sm text-ink-muted" role="status">
					{dropKept ? t("till.photoWillGo") : t("till.photoKept")}
				</p>
				<div className="flex flex-wrap gap-1 pt-1">
					{retake}
					{dropKept ? (
						<button
							type="button"
							className={button.quiet}
							onClick={onKeep}
							data-testid="till-photo-keep"
						>
							{t("till.photoUndo")}
						</button>
					) : (
						remove
					)}
				</div>
			</div>
		);
	return (
		<div
			className="flex flex-col gap-2"
			data-testid="till-photo"
			data-state={photo.kind}
		>
			<div className="flex items-center gap-3">
				<div className="min-w-0 flex-1">
					<p className="font-bold">{t("till.photo")}</p>
					<p className="text-sm text-ink-muted">{t("till.photoHint")}</p>
				</div>
				<button
					type="button"
					className={`${kitButton.secondary} shrink-0 px-4`}
					onClick={onTake}
					data-testid="till-photo-take"
				>
					<CameraIcon />
					{t("till.photoTake")}
				</button>
			</div>
			{photo.kind === "failed" ? (
				<p
					className="flex items-start gap-1 text-sm font-bold text-negative"
					role="alert"
					data-testid="till-photo-error"
				>
					<AlertIcon size={16} />
					<span>{t(`till.photoError.${photo.problem}`)}</span>
				</p>
			) : null}
		</div>
	);
}

/**
 * The gate's line under a held "Bắt đầu giao" or "Hoàn thành": what to do, and for an owner or manager "Nhập sau" to let
 * the order go without its bill (iPOS down, a queue at the till), with a reason. Staff see the line only.
 */
export function TillGate({
	order,
	kind,
	id,
	onChanged,
	compact = false,
}: {
	readonly order: Order;
	readonly kind: "delivery" | "takeaway";
	/** the id the held button names in aria-describedby */
	readonly id: string;
	readonly onChanged: (order: Order, message?: string) => void;
	/** the board's card: the line only, smaller */
	readonly compact?: boolean;
}) {
	const { t } = useI18n();
	const { member } = useMember();
	const [open, setOpen] = useState(false);
	if (compact)
		return (
			<p
				id={id}
				className="w-full text-sm font-bold"
				data-testid="till-gate"
				data-kind={kind}
			>
				{t(`till.gate.${kind}`)}
			</p>
		);
	return (
		<>
			<p
				id={id}
				className="flex items-center gap-2 rounded-card-xl bg-warning-soft px-4 py-3 text-body font-bold"
				data-testid="till-gate"
				data-kind={kind}
			>
				<AlertIcon />
				{t(`till.gate.${kind}`)}
			</p>
			{isManager(member) && hasTillBill(order) ? (
				<button
					type="button"
					className={button.secondary}
					onClick={() => setOpen(true)}
					data-testid="till-later-open"
				>
					{t("till.later.open")}
				</button>
			) : null}
			{open ? (
				<LaterDialog
					order={order}
					onClose={() => setOpen(false)}
					onDone={(next, words) => {
						setOpen(false);
						onChanged(next, words);
					}}
				/>
			) : null}
		</>
	);
}

/** "Nhập sau": a manager's reason (one line, 1 to 200 characters, never a phone number), logged with who and when. */
export function LaterDialog({
	order,
	onClose,
	onDone,
}: {
	readonly order: Order;
	readonly onClose: () => void;
	readonly onDone: (order: Order, message: string) => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { member } = useMember();
	const id = useId();
	const [reason, setReason] = useState("");
	const [tried, setTried] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const input = useRef<HTMLInputElement>(null);
	const check = checkTillText(reason, TILL_TEXT_MAX);
	const error =
		!check.ok && (tried || check.error !== "required")
			? t(`till.later.error.${check.error}`)
			: null;
	const submit = async () => {
		setTried(true);
		setMessage(null);
		if (!check.ok) {
			input.current?.focus();
			return;
		}
		setBusy(true);
		try {
			const answer = await releaseTillBill(client, order.id, check.text);
			if (answer.state === "released") {
				onDone(
					answer.order,
					t("till.later.toast", { order: answer.order.display_no ?? "" }),
				);
				return;
			}
			setMessage(t(`till.later.refusal.${answer.refusal ?? "failed"}`));
		} catch (failure) {
			setMessage(
				failure instanceof RpcError && failure.code === "22023"
					? t("till.later.error.oneLine")
					: failureWords(failure, t, "till.later.refusal"),
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<Dialog
			title={t("till.later.title", { order: order.display_no ?? "" })}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			size="sm"
			testId="till-later-dialog"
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
						data-testid="till-later-submit"
					>
						{t("till.later.submit")}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-4">
				<p className="text-body">{t("till.later.lead")}</p>
				<div className="flex flex-col gap-1">
					<label htmlFor={`${id}-reason`} className="font-bold">
						{t("till.later.reason")}
					</label>
					<input
						id={`${id}-reason`}
						ref={input}
						className={`${field} ${error === null ? "" : "border-2 border-negative"}`}
						value={reason}
						autoComplete="off"
						maxLength={TILL_TEXT_MAX + 40}
						onChange={(event) => setReason(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								void submit();
							}
						}}
						aria-invalid={error !== null}
						aria-describedby={
							error === null
								? `${id}-reason-hint`
								: `${id}-reason-hint ${id}-reason-error`
						}
						data-testid="till-later-reason"
						data-autofocus
					/>
					<p id={`${id}-reason-hint`} className="text-sm text-ink-muted">
						{t("till.later.reasonHint")}
					</p>
					{error === null ? null : (
						<p
							id={`${id}-reason-error`}
							className="flex items-start gap-1 text-sm font-bold text-negative"
							data-testid="till-later-error"
						>
							<AlertIcon size={16} />
							<span>{error}</span>
						</p>
					)}
				</div>
				<p className="text-sm text-ink-muted">
					{t("till.later.audit", { name: member.display_name })}
				</p>
				{message === null ? null : (
					<PlainNote tone="negative" testId="till-later-message">
						{message}
					</PlainNote>
				)}
			</div>
		</Dialog>
	);
}
