import { formatPhone } from "@fnb/zalo-mini/format";
import { useI18n } from "@fnb/zalo-mini/i18n";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { dayAndClock } from "../lib/time";
import { button, card, field, Loading, PageTitle, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import {
	checkStoreInfo,
	formOf,
	loadStoreInfo,
	refusalPlace,
	SELLER_ADDRESS_MAX,
	SELLER_NAME_MAX,
	type StoreInfoPage as StoreInfoData,
	type StoreInfoField,
	type StoreInfoForm,
	saveStoreInfo,
	storeInfoError,
	WIFI_MAX,
} from "./store-info";
import { StoreNamesCard } from "./store-names-card";

type Load =
	| { readonly status: "loading" }
	| { readonly status: "failed"; readonly key: string }
	| { readonly status: "ready"; readonly data: StoreInfoData };

const EMPTY: StoreInfoForm = {
	contact_phone: "",
	wifi_name: "",
	wifi_password: "",
	seller_name: "",
	seller_registration_no: "",
	seller_address: "",
};

const ORDER: readonly StoreInfoField[] = [
	"contact_phone",
	"wifi_name",
	"wifi_password",
	"seller_name",
	"seller_registration_no",
	"seller_address",
];

/**
 * Quản lý → Cửa hàng (C08, ADR-076): the phone, the Wi-Fi and the seller the store's customers read in the app's Tôi
 * (the sheets "Gọi cho quán" and "Wi-Fi của quán", the screen "Thông tin người bán"). The design draws no manager
 * screen for them, so this is the smallest form: six labelled fields in three groups, each refusal in words under its
 * field, the server's other refusals above the button. Only owners and managers reach it; the server is the control.
 * Above it, for owners only, the brand's and the store's display names (StoreNamesCard, ADR-081).
 */
export function StoreInfoPage() {
	const { t } = useI18n();
	const { client } = useSession();
	const { store } = useStore();
	const { show } = useToast();
	const id = useId();
	const [load, setLoad] = useState<Load>({ status: "loading" });
	const [form, setForm] = useState<StoreInfoForm>(EMPTY);
	const [errors, setErrors] = useState<
		Readonly<Partial<Record<StoreInfoField, string>>>
	>({});
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const inputs = useRef<
		Partial<Record<StoreInfoField, HTMLInputElement | null>>
	>({});
	// the information is read once per store, whatever the session's client object does between renders
	const session = useRef(client);
	session.current = client;

	useEffect(() => {
		let live = true;
		setLoad({ status: "loading" });
		loadStoreInfo(session.current, store.id).then(
			(data) => {
				if (!live) return;
				setForm(formOf(data.info));
				setLoad({ status: "ready", data });
			},
			(error: unknown) => {
				if (live) setLoad({ status: "failed", key: storeInfoError(error) });
			},
		);
		return () => {
			live = false;
		};
	}, [store.id]);

	const focusFirst = (
		found: Readonly<Partial<Record<StoreInfoField, string>>>,
	) => {
		const first = ORDER.find((key) => found[key] !== undefined);
		if (first !== undefined) inputs.current[first]?.focus();
	};

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (load.status !== "ready") return;
		setMessage(null);
		const check = checkStoreInfo(form);
		if (!check.ok) {
			setErrors(check.errors);
			focusFirst(check.errors);
			return;
		}
		setErrors({});
		setBusy(true);
		try {
			const answer = await saveStoreInfo(client, store.id, check.value);
			if (answer.state === "saved") {
				setForm(formOf(answer.info));
				setLoad({ status: "ready", data: { ...load.data, info: answer.info } });
				show(t("storeInfo.saved"));
				return;
			}
			const place = refusalPlace(answer);
			if (place.field === null) setMessage(t(place.key));
			else {
				const found = { [place.field]: place.key };
				setErrors(found);
				focusFirst(found);
			}
		} catch (error) {
			setMessage(t(storeInfoError(error)));
		} finally {
			setBusy(false);
		}
	};

	const describedBy = (key: StoreInfoField) =>
		errors[key] === undefined
			? `${id}-${key}-hint`
			: `${id}-${key}-hint ${id}-${key}-error`;

	const input = (
		key: StoreInfoField,
		label: string,
		hint: string,
		extra: {
			readonly inputMode?: "tel" | "text";
			readonly autoComplete?: string;
		} = {},
	) => (
		<div
			className="flex flex-col gap-1"
			data-testid={`store-info-field-${key}`}
		>
			<label htmlFor={`${id}-${key}`} className="font-bold">
				{label}
			</label>
			<input
				id={`${id}-${key}`}
				ref={(node) => {
					inputs.current[key] = node;
				}}
				className={field}
				value={form[key]}
				inputMode={extra.inputMode ?? "text"}
				autoComplete={extra.autoComplete ?? "off"}
				spellCheck={false}
				aria-invalid={errors[key] !== undefined}
				aria-describedby={describedBy(key)}
				onChange={(event) => setForm({ ...form, [key]: event.target.value })}
				data-testid={`store-info-${key}`}
			/>
			<p id={`${id}-${key}-hint`} className="text-sm text-ink-muted">
				{hint}
			</p>
			{errors[key] === undefined ? null : (
				<p
					id={`${id}-${key}-error`}
					className="text-sm font-bold text-negative"
					data-testid={`store-info-error-${key}`}
				>
					{t(errors[key] ?? "common.failed")}
				</p>
			)}
		</div>
	);

	return (
		<div
			className="mx-auto flex max-w-3xl flex-col gap-4"
			data-testid="store-info"
		>
			<PageTitle>{t("storeInfo.title")}</PageTitle>
			<p className="text-body text-ink-muted">
				{t("storeInfo.lead", {
					store: load.status === "ready" ? load.data.store.name : store.name,
				})}
			</p>
			{load.status === "ready" &&
			(load.data.can_name_store === true ||
				load.data.can_name_brand === true) ? (
				<StoreNamesCard
					key={load.data.store.id}
					data={load.data}
					onSaved={(next) => setLoad({ status: "ready", data: next })}
				/>
			) : null}
			{load.status === "loading" ? (
				<Loading label={t("app.loading")} />
			) : load.status === "failed" ? (
				<PlainNote tone="negative" testId="store-info-failed">
					{t(load.key)}
				</PlainNote>
			) : (
				<form
					className="flex flex-col gap-4"
					noValidate
					onSubmit={(event) => void submit(event)}
					data-testid="store-info-form"
				>
					<fieldset className={`${card} flex flex-col gap-3 p-4`}>
						<legend className="px-1 font-extrabold">
							{t("storeInfo.contact")}
						</legend>
						{input(
							"contact_phone",
							t("storeInfo.phone"),
							load.data.info.contact_phone === null
								? t("storeInfo.phoneHint")
								: t("storeInfo.phoneSaved", {
										phone: formatPhone(load.data.info.contact_phone),
									}),
							{ inputMode: "tel", autoComplete: "tel" },
						)}
					</fieldset>
					<fieldset className={`${card} flex flex-col gap-3 p-4`}>
						<legend className="px-1 font-extrabold">
							{t("storeInfo.wifi")}
						</legend>
						{input(
							"wifi_name",
							t("storeInfo.wifiName"),
							t("storeInfo.wifiNameHint", { max: WIFI_MAX }),
						)}
						{input(
							"wifi_password",
							t("storeInfo.wifiPassword"),
							t("storeInfo.wifiPasswordHint", { max: WIFI_MAX }),
						)}
					</fieldset>
					<fieldset className={`${card} flex flex-col gap-3 p-4`}>
						<legend className="px-1 font-extrabold">
							{t("storeInfo.seller")}
						</legend>
						<p className="text-sm text-ink-muted">
							{t("storeInfo.sellerLead")}
						</p>
						{input(
							"seller_name",
							t("storeInfo.sellerName"),
							load.data.entity_name === null
								? t("storeInfo.sellerNameHintNone", { max: SELLER_NAME_MAX })
								: t("storeInfo.sellerNameHint", {
										name: load.data.entity_name,
										max: SELLER_NAME_MAX,
									}),
						)}
						{input(
							"seller_registration_no",
							t("storeInfo.registration"),
							t("storeInfo.registrationHint"),
						)}
						{input(
							"seller_address",
							t("storeInfo.sellerAddress"),
							load.data.store.address === null
								? t("storeInfo.sellerAddressHintNone", {
										max: SELLER_ADDRESS_MAX,
									})
								: t("storeInfo.sellerAddressHint", {
										address: load.data.store.address,
										max: SELLER_ADDRESS_MAX,
									}),
						)}
					</fieldset>
					{message === null ? null : (
						<PlainNote tone="negative" testId="store-info-message">
							{message}
						</PlainNote>
					)}
					{load.data.info.updated_at === null ? null : (
						<p
							className="text-sm text-ink-muted"
							data-testid="store-info-updated"
						>
							{t("storeInfo.updated", {
								time: dayAndClock(load.data.info.updated_at),
							})}
						</p>
					)}
					<button
						type="submit"
						className={button.primary}
						disabled={busy}
						data-testid="store-info-save"
					>
						{t("storeInfo.save")}
					</button>
				</form>
			)}
		</div>
	);
}
