import { formatVnd } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { useEffect, useId, useRef, useState } from "react";
import { RpcError, rpc } from "../lib/rpc";
import { useMember, useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { clockOf, dayAndClock } from "../lib/time";
import { Dialog } from "../ui/dialog";
import {
	CopyIcon,
	MapPinIcon,
	PhoneIcon,
	ScooterIcon,
	TrashIcon,
} from "../ui/icons";
import { button, card, field, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import {
	type DeliveryAction,
	type DeliveryShippers,
	deliveryAct,
	deliveryShippers,
	refund,
	refundMethod,
	refundOwed,
	refundPending,
} from "./api";
import {
	deliverable,
	deliveryFailable,
	deliveryStep,
	isClosed,
} from "./board-model";
import {
	checkFailureReason,
	contactAt,
	contactReloadAt,
	contactVisible,
	DELIVERY_FAILURE_REASONS,
	deliveryPlace,
	deliveryRefusalKey,
	etaWords,
	FAILURE_TEXT_MAX,
	failureWords,
	mapsUrl,
	moneyHeld,
	phoneToCopy,
	phoneWords,
	telHref,
} from "./delivery";
import { TillGate } from "./till-bill-ui";
import { gateOf, hasTillBill, tillPaymentToUndo } from "./till-bill-view";
import type { ActAnswer, DeliveryFailureReason, Order } from "./types";

// The counter's delivery screens (ADR-078), drawn for the tablet and for a staff member's phone at the door: the zone
// chip of a queue card, the delivery card of an order (the address and the receiver large, "Gọi", "Mở bản đồ", the
// copy buttons and the note, only while the privacy window keeps them visible), the steps "Bắt đầu giao", "Đã giao"
// and "Giao không thành công", and their two dialogs. Every customer text is plain text (React escapes it); a link is
// only ever built from an E.164 phone (tel:) or the encoded address under Google Maps' fixed search address.

type Translate = (
	key: string,
	params?: Record<string, string | number>,
) => string;

/** The zone of a delivery on its queue card, with the scooter: the order is to be delivered, and where. */
export function DeliveryChip({ order }: { readonly order: Order }) {
	const { t } = useI18n();
	if (order.type !== "delivery") return null;
	const zone = order.delivery?.zone_name ?? null;
	return (
		<span
			className="inline-flex max-w-full items-center gap-1 rounded-full bg-badge px-2.5 py-1 text-xs leading-tight font-bold text-badge-ink"
			data-testid="delivery-chip"
		>
			<ScooterIcon size={16} />
			<span className="min-w-0 break-words">
				{zone === null || zone === ""
					? t("order.delivery")
					: t("delivery.place", { zone })}
			</span>
		</span>
	);
}

/** The delivery's progress in words: when it should arrive, who took it out and when, why it failed. */
export function deliveryFacts(
	order: Order,
	now: number,
	t: Translate,
): string[] {
	const delivery = order.delivery;
	if (delivery === null || delivery === undefined) return [];
	const facts: string[] = [];
	const eta =
		order.status === "delivery_failed" ? null : etaWords(order, now, t);
	if (eta !== null && order.status !== "completed") facts.push(eta);
	if (delivery.shipper !== null && delivery.shipper !== undefined)
		facts.push(t("delivery.shipper", { name: delivery.shipper.name }));
	if (delivery.out_for_delivery_at !== null)
		facts.push(
			t("delivery.leftAt", { time: clockOf(delivery.out_for_delivery_at) }),
		);
	if (delivery.failed_at !== null)
		facts.push(t("delivery.failedAt", { time: clockOf(delivery.failed_at) }));
	return facts;
}

function useCopy() {
	const { t } = useI18n();
	const { show } = useToast();
	return (text: string, done: string) => {
		const clipboard =
			typeof navigator === "undefined" ? undefined : navigator.clipboard;
		if (clipboard === undefined) {
			show(t("delivery.copyFailed"));
			return;
		}
		clipboard.writeText(text).then(
			() => show(done),
			() => show(t("delivery.copyFailed")),
		);
	};
}

const linkButton =
	"inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-control px-4 text-body font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

/**
 * The delivery card of an order: the zone, the times and the shipper, why it failed; and the contact as the privacy
 * window allows. While visible: the address and the receiver large, "Mở bản đồ" (Google Maps' search for the address,
 * in a new tab without the opener), "Gọi" (tel: the E.164 phone, nothing for any other text), a copy button for each,
 * and the shipper's note. Masked: the receiver's initial and the phone's last digits, and why. Blanked: that they were
 * deleted. Drawn first on the phone, where the shipper reads it at the door.
 */
export function DeliveryCard({
	order,
	now,
}: {
	readonly order: Order;
	readonly now: number;
}) {
	const { t } = useI18n();
	const id = useId();
	const copy = useCopy();
	if (order.type !== "delivery") return null;
	// past visible_until on the counter's clock the contact hides, even before the order is read again
	const contact = contactAt(order.delivery_contact, now);
	const facts = deliveryFacts(order, now, t);
	const failure = failureWords(order, t);
	const visible = contactVisible(contact) ? contact : null;
	// a failed delivery that held money owes it back: all the counter still owes (the due refunds and those a provider
	// failed) is said here, and "Hoàn tiền" on the order settles them one at a time (refundOffer); a refund already
	// sent through a payment gateway only waits for its answer
	const owing = order.payment_status === "refund_pending";
	const owed = owing ? refundOwed(order) : 0;
	const waiting = owing && owed === 0 ? refundPending(order) : 0;
	const map = visible === null ? null : mapsUrl(visible.address);
	const tel = visible === null ? null : telHref(visible.receiver_phone);
	const phoneCopy =
		visible === null ? null : phoneToCopy(visible.receiver_phone);
	return (
		<section
			className={`${card} flex flex-col gap-4 p-5`}
			aria-labelledby={`${id}-title`}
			data-testid="delivery-card"
			data-contact={contact?.state ?? "none"}
		>
			<div className="flex flex-wrap items-center gap-2">
				<ScooterIcon />
				<h2
					id={`${id}-title`}
					className="min-w-0 flex-1 text-lg font-extrabold break-words"
					data-testid="delivery-place"
				>
					{deliveryPlace(order, t)}
				</h2>
			</div>
			{facts.length === 0 ? null : (
				<p className="text-body font-bold" data-testid="delivery-facts">
					{facts.join(" · ")}
				</p>
			)}
			{failure === null ? null : (
				<p
					className="rounded-card-xl bg-negative-soft px-4 py-3 text-body font-bold"
					data-testid="delivery-failure"
				>
					{t("delivery.failedReason", { reason: failure })}
				</p>
			)}
			{owed > 0 ? (
				<p
					className="rounded-card-xl bg-warning-soft px-4 py-3 text-body font-bold"
					data-testid="delivery-refund-owed"
				>
					{t("delivery.refundOwed", { amount: formatVnd(owed) })}
				</p>
			) : waiting > 0 ? (
				<p
					className="rounded-card-xl bg-warning-soft px-4 py-3 text-body font-bold"
					data-testid="delivery-refund-pending"
				>
					{t("refund.pending", { amount: formatVnd(waiting) })}
				</p>
			) : null}
			{visible !== null ? (
				<>
					<div className="flex flex-col gap-2">
						<p className="text-sm font-bold text-ink-muted">
							{t("delivery.address")}
						</p>
						<p
							className="text-2xl leading-snug font-extrabold break-words whitespace-pre-wrap"
							data-testid="delivery-address"
						>
							{visible.address}
						</p>
						<div className="flex flex-wrap gap-2">
							{map === null ? null : (
								<a
									href={map}
									target="_blank"
									rel="noopener noreferrer"
									className={`${linkButton} bg-inverse text-inverse-ink`}
									aria-label={t("delivery.mapAria")}
									data-testid="delivery-map"
								>
									<MapPinIcon />
									{t("delivery.map")}
								</a>
							)}
							<button
								type="button"
								className={`${linkButton} border-outline border-edge bg-surface-raised text-ink`}
								onClick={() =>
									copy(visible.address, t("delivery.copiedAddress"))
								}
								data-testid="delivery-copy-address"
							>
								<CopyIcon />
								{t("delivery.copyAddress")}
							</button>
						</div>
					</div>
					<div className="flex flex-col gap-2">
						<p className="text-sm font-bold text-ink-muted">
							{t("delivery.receiver")}
						</p>
						<p
							className="text-2xl leading-snug font-extrabold break-words"
							data-testid="delivery-receiver"
						>
							{visible.receiver_name}
						</p>
						<p
							className="text-xl font-bold tabular-nums"
							data-testid="delivery-phone"
						>
							{phoneWords(visible.receiver_phone)}
						</p>
						<div className="flex flex-wrap gap-2">
							{tel === null ? null : (
								<a
									href={tel}
									className={`${linkButton} bg-positive text-surface-raised`}
									aria-label={t("delivery.callAria", {
										phone: phoneWords(visible.receiver_phone),
									})}
									data-testid="delivery-call"
								>
									<PhoneIcon />
									{t("delivery.call")}
								</a>
							)}
							{phoneCopy === null ? null : (
								<button
									type="button"
									className={`${linkButton} border-outline border-edge bg-surface-raised text-ink`}
									onClick={() => copy(phoneCopy, t("delivery.copiedPhone"))}
									data-testid="delivery-copy-phone"
								>
									<CopyIcon />
									{t("delivery.copyPhone")}
								</button>
							)}
						</div>
					</div>
					{visible.note === null || visible.note === "" ? null : (
						<div
							className="flex flex-col gap-1 rounded-card-xl bg-warning-soft p-3"
							data-testid="delivery-note"
						>
							<p className="text-sm font-bold">{t("delivery.note")}</p>
							<p className="text-lg font-bold break-words whitespace-pre-wrap">
								{visible.note}
							</p>
						</div>
					)}
					{visible.visible_until === null ? null : (
						<p
							className="text-sm text-ink-muted"
							data-testid="delivery-visible-until"
						>
							{t("delivery.visibleUntil", {
								time: dayAndClock(visible.visible_until),
							})}
						</p>
					)}
				</>
			) : contact?.state === "masked" ? (
				<div className="flex flex-col gap-1" data-testid="delivery-masked">
					<p className="text-lg font-bold">
						{t("delivery.maskedReceiver", {
							name: contact.receiver_name_hint,
							phone: contact.receiver_phone_hint,
						})}
					</p>
					<p className="text-body text-ink-muted">{t("delivery.masked")}</p>
				</div>
			) : contact?.state === "blanked" ? (
				<p className="text-body text-ink-muted" data-testid="delivery-blanked">
					{t("delivery.blanked")}
				</p>
			) : null}
		</section>
	);
}

/**
 * Reads the order again one second after its contact's visible_until (24 hours after it ended), so a detail left open
 * hides the address and the phone as the server does; the timer goes with the page or a new contact.
 */
export function useContactReload(
	contact: Order["delivery_contact"],
	load: () => unknown,
): void {
	const reload = useRef(load);
	reload.current = load;
	const at = contactReloadAt(contact);
	useEffect(() => {
		if (at === null) return;
		const timer = setTimeout(
			() => void reload.current(),
			Math.min(2_147_483_647, Math.max(0, at - Date.now())),
		);
		return () => clearTimeout(timer);
	}, [at]);
}

function answerWords(answer: ActAnswer, t: Translate): string {
	return answer.state === "conflict"
		? t("order.conflict")
		: t(deliveryRefusalKey(answer.refusal));
}

/**
 * The delivery's steps on its order, by state: ready → "Bắt đầu giao" (the person who presses it goes; "Người khác đi
 * giao" picks someone else from the store's roster); on its way → "Đã giao" (once paid: "Thu tiền" stays the
 * payment dialog's, and an unpaid order says why) and "Giao không thành công". Each refusal in words; a conflict
 * reloads the order.
 */
export function DeliveryActions({
	order,
	onChanged,
}: {
	readonly order: Order;
	readonly onChanged: (order: Order, message?: string) => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	const [dialog, setDialog] = useState<"shipper" | "failed" | null>(null);
	const payFirstId = useId();
	const gateId = useId();
	const step = deliveryStep(order);
	if (step === null && !deliveryFailable(order)) return null;
	// the iPOS bill step (ADR-079): "Bắt đầu giao" waits for the saved bill (or a manager's "Nhập sau")
	const gated = step === "out_for_delivery" && gateOf(order) === "delivery";
	// "Đã giao" once the money is taken (whole, or partly refunded since); why not, in words, otherwise
	const blocked = step === "delivered" && !deliverable(order);
	const why =
		order.payment_status === "unpaid"
			? "delivery.payFirst"
			: "delivery.refundFirst";
	const run = async (action: DeliveryAction) => {
		setBusy(true);
		setMessage(null);
		try {
			const answer = await deliveryAct(client, order, action);
			if (answer.state === "ok")
				onChanged(
					answer.order,
					t(
						action === "out_for_delivery"
							? "delivery.startedToast"
							: "delivery.deliveredToast",
						{ order: answer.order.display_no ?? "" },
					),
				);
			else if (answer.state === "conflict")
				onChanged(answer.order, t("order.conflict"));
			else setMessage(answerWords(answer, t));
		} catch (error) {
			setMessage(
				t(
					error instanceof RpcError && error.network
						? "common.network"
						: "common.failed",
				),
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="flex flex-col gap-3" data-testid="delivery-actions">
			{step === "out_for_delivery" ? (
				<>
					<button
						type="button"
						className={button.primary}
						disabled={busy || gated}
						onClick={() => void run("out_for_delivery")}
						aria-describedby={gated ? gateId : undefined}
						data-testid="act-out_for_delivery"
					>
						<ScooterIcon />
						{t("delivery.start")}
					</button>
					{gated ? (
						<TillGate
							order={order}
							kind="delivery"
							id={gateId}
							onChanged={onChanged}
						/>
					) : null}
					<button
						type="button"
						className={button.secondary}
						disabled={busy || gated}
						aria-describedby={gated ? gateId : undefined}
						onClick={() => setDialog("shipper")}
						data-testid="pick-shipper"
					>
						{t("delivery.pickShipper")}
					</button>
				</>
			) : null}
			{step === "delivered" ? (
				<>
					<button
						type="button"
						className={button.positive}
						disabled={busy || blocked}
						onClick={() => void run("delivered")}
						data-testid="act-delivered"
						aria-describedby={blocked ? payFirstId : undefined}
					>
						{t("delivery.delivered")}
					</button>
					{blocked ? (
						<p
							id={payFirstId}
							className="rounded-card-xl bg-warning-soft px-4 py-3 text-body"
							data-testid="delivery-pay-first"
						>
							{t(why)}
						</p>
					) : null}
				</>
			) : null}
			{deliveryFailable(order) ? (
				<button
					type="button"
					className={button.danger}
					disabled={busy}
					onClick={() => setDialog("failed")}
					data-testid="open-delivery-failed"
				>
					{t("delivery.fail")}
				</button>
			) : null}
			{message === null ? null : (
				<PlainNote tone="negative" testId="delivery-message">
					{message}
				</PlainNote>
			)}
			{dialog === "shipper" ? (
				<ShipperDialog
					order={order}
					onClose={() => setDialog(null)}
					onDone={(next, words) => {
						setDialog(null);
						onChanged(next, words);
					}}
				/>
			) : null}
			{dialog === "failed" ? (
				<DeliveryFailedDialog
					order={order}
					onClose={() => setDialog(null)}
					onDone={(next, words) => {
						setDialog(null);
						onChanged(next, words);
					}}
				/>
			) : null}
		</div>
	);
}

type ShippersLoad =
	| { readonly status: "loading" }
	| { readonly status: "failed" }
	| { readonly status: "ready"; readonly answer: DeliveryShippers };

/**
 * "Người khác đi giao": the store's roster, the caller first chosen (their own entry; an owner who is not on the
 * roster chooses someone). Choosing oneself sends no shipper, as "Bắt đầu giao" does; anyone else sends their entry.
 */
export function ShipperDialog({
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
	// the queue and its orders are the device's store's: its roster is the one to choose from
	const { store } = useStore();
	const [seen] = useState(order);
	const [load, setLoad] = useState<ShippersLoad>({ status: "loading" });
	const [chosen, setChosen] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		deliveryShippers(client, store.id).then(
			(answer) => {
				if (!live) return;
				if (!Array.isArray(answer?.shippers)) {
					setLoad({ status: "failed" });
					return;
				}
				setLoad({ status: "ready", answer });
				setChosen(answer.me);
			},
			() => {
				if (live) setLoad({ status: "failed" });
			},
		);
		return () => {
			live = false;
		};
	}, [client, store.id]);
	const me = load.status === "ready" ? load.answer.me : null;
	const submit = async () => {
		if (chosen === null) return;
		setBusy(true);
		setMessage(null);
		try {
			const answer = await deliveryAct(
				client,
				seen,
				"out_for_delivery",
				chosen === me ? {} : { shipper: chosen },
			);
			if (answer.state === "ok")
				onDone(
					answer.order,
					t("delivery.startedToast", { order: answer.order.display_no ?? "" }),
				);
			else if (answer.state === "conflict")
				onDone(answer.order, t("order.conflict"));
			else setMessage(answerWords(answer, t));
		} catch (error) {
			setMessage(
				t(
					error instanceof RpcError && error.network
						? "common.network"
						: "common.failed",
				),
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<Dialog
			title={t("delivery.shipperTitle", { order: order.display_no ?? "" })}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			size="sm"
			testId="shipper-dialog"
			footer={
				<button
					type="button"
					className={`${button.primary} w-full sm:w-auto`}
					disabled={chosen === null || busy}
					onClick={() => void submit()}
					data-testid="shipper-submit"
				>
					<ScooterIcon />
					{t("delivery.start")}
				</button>
			}
		>
			{load.status === "loading" ? (
				<p className="text-ink-muted" role="status">
					{t("app.loading")}
				</p>
			) : load.status === "failed" ? (
				<PlainNote tone="negative">{t("common.failed")}</PlainNote>
			) : (
				<div className="flex flex-col gap-3">
					{load.answer.me === null ? (
						<p className="text-body text-ink-muted">
							{t("delivery.shipperNotOnRoster")}
						</p>
					) : null}
					{load.answer.shippers.length === 0 ? (
						<PlainNote>{t("delivery.shipperNone")}</PlainNote>
					) : (
						<fieldset className="flex flex-col gap-1">
							<legend className="pb-2 font-extrabold">
								{t("delivery.shipperLegend")}
							</legend>
							{load.answer.shippers.map((shipper) => (
								<label
									key={shipper.id}
									className="flex min-h-12 items-center gap-3 rounded-card-xl px-2 hover:bg-surface-sunken"
								>
									<input
										type="radio"
										name="delivery-shipper"
										className="size-6"
										checked={chosen === shipper.id}
										onChange={() => setChosen(shipper.id)}
										data-testid="shipper-option"
									/>
									<span className="font-semibold break-words">
										{shipper.id === load.answer.me
											? t("delivery.shipperMe", { name: shipper.name })
											: shipper.name}
									</span>
								</label>
							))}
						</fieldset>
					)}
					{message === null ? null : (
						<PlainNote tone="negative" testId="shipper-message">
							{message}
						</PlainNote>
					)}
				</div>
			)}
		</Dialog>
	);
}

/**
 * "Giao không thành công": one of four reasons, "Lý do khác" with the shipper's words (at most 100 characters on one
 * line, never a phone number or the address), refused while a transfer is still open (payment_pending). Money taken
 * at the door is owed back: the server opens a due refund, and the dialog settles it in the same step as a paid
 * cancellation does (counter_refund of the whole amount held; cash from the drawer needs the person's shift). When it
 * cannot be settled now, the order says what is still owed and "Hoàn tiền" settles it later. Written to the order's
 * log with who and when.
 */
export function DeliveryFailedDialog({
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
	const [seen] = useState(order);
	const [reason, setReason] = useState<DeliveryFailureReason | null>(null);
	const [text, setText] = useState("");
	const [tried, setTried] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<string | null>(null);
	// what the order still holds: the due refund the failure opens, going back the way it was paid
	// money taken for an iPOS bill (ADR-079) is never refunded here: the server refuses the failure until it is undone
	// ("Bỏ khoản đã thu" on the order), and a bill already saved is voided on iPOS
	const till = hasTillBill(seen);
	const held = till ? 0 : moneyHeld(seen);
	const tillPaid = till ? tillPaymentToUndo(seen) : null;
	const tillBillNo =
		till && seen.till_bill?.state === "saved" ? seen.till_bill.bill_no : null;
	const amount = formatVnd(held);
	const method = refundMethod(seen);
	const check = checkFailureReason(reason, text);
	const textError =
		!check.ok && reason === "other" && (tried || check.error !== "required")
			? t(`delivery.failError.${check.error}`)
			: null;
	const submit = async () => {
		setTried(true);
		if (!check.ok) return;
		setBusy(true);
		setMessage(null);
		try {
			const answer = await deliveryAct(client, seen, "delivery_failed", {
				reason: check.code,
			});
			const number = answer.order.display_no ?? "";
			if (answer.state === "conflict") {
				onDone(answer.order, t("order.conflict"));
				return;
			}
			if (answer.state !== "ok") {
				setMessage(answerWords(answer, t));
				return;
			}
			if (held > 0 && answer.order.payment_status === "refund_pending") {
				const why =
					reason === "other" && check.code.startsWith("other:")
						? check.code.slice(6)
						: t(`delivery.failReason.${reason ?? "other"}`);
				const open = t("delivery.failedRefundOpen", { order: number, amount });
				try {
					const refunded = await refund(
						client,
						seen.id,
						held,
						[...t("delivery.refundReason", { reason: why })]
							.slice(0, 200)
							.join(""),
					);
					// handed back (cash, card, the shop's transfer) only when it succeeded; a gateway's refund waits for
					// its answer; anything else leaves it owed on the order
					if (refunded.state === "succeeded")
						onDone(
							refunded.order,
							t("delivery.failedRefunded", { order: number, amount }),
						);
					else if (refunded.state === "pending")
						onDone(
							refunded.order,
							`${t("delivery.failedToast", { order: number })} ${t("refund.pending", { amount })}`,
						);
					else onDone(answer.order, open);
				} catch {
					onDone(answer.order, open);
				}
				return;
			}
			onDone(answer.order, t("delivery.failedToast", { order: number }));
		} catch (error) {
			setMessage(
				t(
					error instanceof RpcError && error.network
						? "common.network"
						: "common.failed",
				),
			);
		} finally {
			setBusy(false);
		}
	};
	const count = [...text.replace(/^ +| +$/g, "")].length;
	return (
		<Dialog
			title={t("delivery.failTitle", { order: order.display_no ?? "" })}
			onClose={onClose}
			closeLabel={t("common.close")}
			busy={busy}
			testId="delivery-failed-dialog"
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
						disabled={reason === null || busy || tillPaid !== null}
						aria-describedby={tillPaid === null ? undefined : `${id}-till-paid`}
						onClick={() => void submit()}
						data-testid="delivery-failed-submit"
					>
						<TrashIcon />
						{held > 0
							? t("delivery.failSubmitRefund", { amount })
							: t("delivery.failSubmit")}
					</button>
				</>
			}
		>
			<div className="flex flex-col gap-4">
				<fieldset className="flex flex-col gap-1">
					<legend className="pb-2 font-extrabold">
						{t("delivery.failLegend")}
					</legend>
					{DELIVERY_FAILURE_REASONS.map((value) => (
						<label
							key={value}
							className="flex min-h-12 items-center gap-3 rounded-card-xl px-2 hover:bg-surface-sunken"
						>
							<input
								type="radio"
								name="delivery-failed-reason"
								className="size-6"
								checked={reason === value}
								onChange={() => setReason(value)}
								data-testid={`delivery-failed-reason-${value}`}
							/>
							<span className="font-semibold">
								{t(`delivery.failReason.${value}`)}
							</span>
						</label>
					))}
				</fieldset>
				{reason === "other" ? (
					<div className="flex flex-col gap-1">
						<label htmlFor={`${id}-other`} className="font-bold">
							{t("delivery.failOtherLabel")}
						</label>
						<input
							id={`${id}-other`}
							className={field}
							value={text}
							onChange={(event) => setText(event.target.value)}
							aria-invalid={textError !== null}
							aria-describedby={
								textError === null
									? `${id}-other-hint`
									: `${id}-other-hint ${id}-other-error`
							}
							data-testid="delivery-failed-other"
							data-autofocus
						/>
						<p
							id={`${id}-other-hint`}
							className="flex flex-wrap justify-between gap-2 text-sm text-ink-muted"
						>
							<span>{t("delivery.failOtherHint")}</span>
							<span data-testid="delivery-failed-count">
								{t("delivery.failCount", {
									count,
									max: FAILURE_TEXT_MAX,
								})}
							</span>
						</p>
						{textError === null ? null : (
							<p
								id={`${id}-other-error`}
								className="text-sm font-bold text-negative"
								data-testid="delivery-failed-error"
							>
								{textError}
							</p>
						)}
					</div>
				) : null}
				{tried && reason === null ? (
					<p className="text-sm font-bold text-negative">
						{t("delivery.failError.reason")}
					</p>
				) : null}
				{held > 0 ? (
					<section
						className="flex flex-col gap-2 rounded-card-xl border-card border-line p-4"
						data-testid="delivery-failed-refund"
					>
						<h3 className="font-extrabold">{t("delivery.refundTitle")}</h3>
						<p className="font-bold">{t("delivery.refundAll", { amount })}</p>
						{method === "vietqr" ? (
							<p
								className="rounded-card-xl bg-warning-soft px-3 py-2 text-body font-bold"
								data-testid="delivery-failed-vietqr"
							>
								{t("refund.vietqrTransfer", { amount })}
							</p>
						) : null}
						<p className="text-sm text-ink-muted">
							{t(
								method === "cash"
									? "delivery.refundHintCash"
									: "delivery.refundHint",
							)}
						</p>
					</section>
				) : null}
				{tillPaid === null ? null : (
					<p
						id={`${id}-till-paid`}
						className="rounded-card-xl bg-warning-soft px-4 py-3 text-body font-bold"
						data-testid="delivery-failed-till-paid"
					>
						{t("delivery.failTillPaid", {
							amount: formatVnd(tillPaid.amount),
						})}
					</p>
				)}
				{tillBillNo === null ? null : (
					<p
						className="rounded-card-xl bg-warning-soft px-4 py-3 text-body"
						data-testid="delivery-failed-till-bill"
					>
						{t("delivery.failTillBill", { billNo: tillBillNo })}
					</p>
				)}
				<p className="text-sm text-ink-muted">
					{t("delivery.failAudit", { name: member.display_name })}
				</p>
				{message === null ? null : (
					<PlainNote tone="negative" testId="delivery-failed-message">
						{message}
					</PlainNote>
				)}
			</div>
		</Dialog>
	);
}

/**
 * "Xoá liên hệ" (design proposal 2.10, ADR-086): the customer asks the shop to forget their address and phone. A
 * closed order is blanked at once; an open one keeps them for the shipper and is blanked when it ends. Asked once more
 * before it goes, since it cannot be undone.
 */
export function ForgetContact({
	order,
	onDone,
}: {
	readonly order: Order;
	readonly onDone: () => void;
}) {
	const { t } = useI18n();
	const { client } = useSession();
	const { show } = useToast();
	const [asking, setAsking] = useState(false);
	const [busy, setBusy] = useState(false);
	const state = order.delivery_contact?.state;
	if (order.type !== "delivery" || state === undefined || state === "blanked")
		return null;
	const forget = async () => {
		setBusy(true);
		try {
			const answer = await rpc<{ state: "blanked" | "waiting" | "no_contact" }>(
				client,
				"counter_forget_contact",
				{ p_order: order.id },
			);
			show(t(`contact.forget.${answer.state}`));
			setAsking(false);
			onDone();
		} catch (error) {
			show(
				t(
					error instanceof RpcError && error.network
						? "common.network"
						: "common.failed",
				),
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<>
			<button
				type="button"
				className={`${button.secondary} self-start`}
				onClick={() => setAsking(true)}
				data-testid="forget-contact"
			>
				{t("contact.forget.action")}
			</button>
			{asking ? (
				<Dialog
					title={t("contact.forget.title")}
					onClose={() => setAsking(false)}
					closeLabel={t("common.close")}
					busy={busy}
					size="sm"
					testId="forget-contact-dialog"
					footer={
						<button
							type="button"
							className={button.destructive}
							disabled={busy}
							onClick={() => void forget()}
							data-testid="forget-contact-confirm"
						>
							{t("contact.forget.confirm")}
						</button>
					}
				>
					<p className="text-body">
						{t(
							isClosed(order)
								? "contact.forget.bodyClosed"
								: "contact.forget.bodyOpen",
						)}
					</p>
				</Dialog>
			) : null}
		</>
	);
}
