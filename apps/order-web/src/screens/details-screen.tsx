import {
	chosenZone,
	DeliveryForm,
	FlowBack,
	primaryButton,
	Screen,
	useLegalPopup,
	useMenuPoll,
	useOrdering,
} from "@fnb/ordering";
import { useI18n } from "@fnb/zalo-mini/i18n";
import {
	type DeliveryField,
	deliveryProblems,
	firstProblemField,
} from "@fnb/zalo-mini/ordering";
import { useCallback, useId, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useGuest } from "../session/guest-provider";

// #/dat-mon: the delivery's details (design proposal 2.3, mockups "details"): the zone (the only one, or a choice), the
// address (up to 200 characters), the receiver (up to 60), a Vietnamese mobile number (required), a note for the
// shipper (up to 100), the privacy line with its notice, and "Lưu thông tin giao cho lần sau", unticked by default.
// Every field says what is wrong before the guest moves on; the first one takes the focus. A field the shop refused
// at placement comes back here marked with the refusal's words.

export interface DetailsLocationState {
	readonly refused?: {
		readonly field: DeliveryField;
		readonly message: string;
	};
}

export function DetailsScreen() {
	const { t } = useI18n();
	const navigate = useNavigate();
	const location = useLocation();
	const { legal } = useGuest();
	const { open, popup } = useLegalPopup();
	const {
		cart,
		store,
		menu,
		deliveryDraft,
		setDeliveryDraft,
		deliverySave,
		setDeliverySave,
	} = useOrdering();
	useMenuPoll();
	const titleId = useId();
	const [tried, setTried] = useState(false);
	const [left, setLeft] = useState<ReadonlySet<DeliveryField>>(() => new Set());
	const refused =
		(location.state as DetailsLocationState | null)?.refused ?? null;
	const fieldRefs = useRef<Partial<Record<DeliveryField, HTMLElement | null>>>(
		{},
	);
	const fieldRef = useCallback(
		(field: DeliveryField) => (element: HTMLElement | null) => {
			fieldRefs.current[field] = element;
		},
		[],
	);

	if (cart.lines.length === 0 || store === null)
		return (
			<Screen testId="details">
				<FlowBack to="/thuc-don" />
				<p className="text-body text-ink">{t("cart.empty.body")}</p>
			</Screen>
		);

	const zones = menu.status === "ready" ? menu.data.delivery.zones : [];
	const zone = chosenZone(zones, deliveryDraft.zone);
	const input = { ...deliveryDraft, zone: zone?.id ?? null };
	const problems = deliveryProblems(input);
	const shown = Object.fromEntries(
		Object.entries(problems).filter(
			([field]) =>
				tried || (field !== "zone" && left.has(field as DeliveryField)),
		),
	) as typeof problems;
	const policyMissing =
		legal.status === "ready" && legal.data.policyVersion === null;
	const subtotal = cart.lines.reduce(
		(sum, line) =>
			sum +
			(line.unitPrice +
				line.options.reduce((more, option) => more + option.price, 0)) *
				line.quantity,
		0,
	);

	const next = () => {
		const first = firstProblemField(problems);
		if (first !== null) {
			setTried(true);
			requestAnimationFrame(() => fieldRefs.current[first]?.focus());
			return;
		}
		// the zone the order goes to is kept with the draft (the only zone, chosen for the guest)
		if (deliveryDraft.zone !== input.zone) setDeliveryDraft(input);
		navigate("/xac-nhan");
	};

	return (
		<Screen testId="details">
			<FlowBack to="/gio-hang" />
			<h1 id={titleId} className="text-[20px] font-semibold text-ink">
				{t("web.details.title")}
			</h1>
			<DeliveryForm
				zones={zones}
				zone={zone}
				draft={deliveryDraft}
				onChange={setDeliveryDraft}
				onBlur={(field) => setLeft((before) => new Set(before).add(field))}
				problems={shown}
				refused={refused}
				subtotal={subtotal}
				disabled={false}
				policyMissing={policyMissing}
				fieldRef={fieldRef}
				onPrivacy={() => open("privacy_notice")}
				save={deliverySave}
				onSave={setDeliverySave}
				labelledBy={titleId}
			/>
			{legal.status === "loading" ? (
				<p role="status" className="text-[13px] text-ink-muted">
					{t("web.details.legalLoading")}
				</p>
			) : null}
			<button
				type="button"
				className={primaryButton}
				data-action="primary"
				disabled={policyMissing}
				onClick={next}
				data-testid="details-continue"
			>
				{t("web.details.continue")}
			</button>
			{popup}
		</Screen>
	);
}
