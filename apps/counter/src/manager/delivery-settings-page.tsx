import { useI18n } from "@fnb/zalo-mini/i18n";
import { StatusPill } from "@fnb/zalo-mini/ui-kit";
import {
	type FormEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { Link } from "react-router-dom";
import { useMember, useSession } from "../lib/session";
import { useStore } from "../lib/store";
import { BackIcon, PlusIcon, ScooterIcon } from "../ui/icons";
import { button, card, field, Loading, PageTitle, PlainNote } from "../ui/kit";
import { useToast } from "../ui/toast";
import {
	checkZone,
	type DeliveryZone,
	deliveryOn,
	deliveryWarnings,
	deliveryWriteError,
	EMPTY_ZONE_FORM,
	insertZone,
	loadOrderingSettings,
	loadZones,
	type OrderingSettings,
	saveDeliveryOn,
	updateZone,
	withDelivery,
	ZONE_FIELDS,
	type ZoneError,
	type ZoneField,
	type ZoneForm,
	zoneFormOf,
	zoneTerms,
} from "./delivery-settings";

type Load =
	| { readonly status: "loading" }
	| { readonly status: "failed" }
	| { readonly status: "none" }
	| {
			readonly status: "ready";
			readonly settings: OrderingSettings;
			readonly zones: readonly DeliveryZone[];
	  };

interface Editor {
	/** the zone being edited, or null for a new one */
	readonly editing: string | null;
	readonly form: ZoneForm;
	readonly errors: Readonly<Partial<Record<ZoneField, ZoneError>>>;
}

/**
 * Quản lý → Thực đơn và giá → Giao hàng (ADR-078), for owners and managers of the store this device works for, on the
 * tablet and the phone: the switch "Nhận đơn giao hàng" (delivery among the store's order types), the warnings that
 * customers do not see delivery while no zone is on or the store does not take payment at the counter (a delivery is
 * paid at the door), and the zones: each with its areas, its fee or "Miễn phí giao",
 * "Miễn phí giao từ …", the minimum and the minutes, edited in a form that refuses in words under each field what the
 * table would, and switched off or on (a zone is never deleted). The server's refusals (another store's, a bound, a
 * name taken by an active zone) are said in words. Only managers reach the page; RLS is the control.
 */
export function DeliverySettingsPage() {
	const { t } = useI18n();
	const { client } = useSession();
	const { member } = useMember();
	const { store } = useStore();
	const { show } = useToast();
	const [load, setLoad] = useState<Load>({ status: "loading" });
	const [editor, setEditor] = useState<Editor | null>(null);
	const [message, setMessage] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const read = useCallback(async () => {
		try {
			const [settings, zones] = await Promise.all([
				loadOrderingSettings(client, store.id),
				loadZones(client, store.id),
			]);
			setLoad(
				settings === null
					? { status: "none" }
					: { status: "ready", settings, zones },
			);
		} catch {
			setLoad({ status: "failed" });
		}
	}, [client, store.id]);

	useEffect(() => {
		setLoad({ status: "loading" });
		setEditor(null);
		void read();
	}, [read]);

	const write = async (work: () => Promise<string>) => {
		setBusy(true);
		setMessage(null);
		try {
			show(await work());
			await read();
			return true;
		} catch (error) {
			setMessage(t(deliveryWriteError(error)));
			return false;
		} finally {
			setBusy(false);
		}
	};

	if (load.status === "loading") return <Loading label={t("app.loading")} />;

	const ready = load.status === "ready" ? load : null;
	const on = ready !== null && deliveryOn(ready.settings.orderTypes);
	const warnings =
		ready === null ? [] : deliveryWarnings(ready.settings, ready.zones);

	const toggleDelivery = () => {
		if (ready === null) return;
		if (on && withDelivery(ready.settings.orderTypes, false).length === 0) {
			setMessage(t("deliverySettings.onlyType"));
			return;
		}
		void write(async () => {
			await saveDeliveryOn(client, store.id, ready.settings.orderTypes, !on);
			return t(on ? "deliverySettings.turnedOff" : "deliverySettings.turnedOn");
		});
	};

	const toggleZone = (zone: DeliveryZone) => {
		if (ready === null) return;
		// two active zones may not share a name: said before the server's 23505
		if (
			!zone.active &&
			ready.zones.some(
				(other) =>
					other.active &&
					other.id !== zone.id &&
					other.name.toLowerCase() === zone.name.toLowerCase(),
			)
		) {
			setMessage(t("deliverySettings.error.duplicate"));
			return;
		}
		void write(async () => {
			const saved = await updateZone(client, zone.id, {
				active: !zone.active,
			});
			return t(
				saved.active
					? "deliverySettings.zoneTurnedOn"
					: "deliverySettings.zoneTurnedOff",
				{ name: saved.name },
			);
		});
	};

	const saveZone = async (form: ZoneForm): Promise<Editor["errors"] | null> => {
		if (ready === null || editor === null) return null;
		const check = checkZone(form, {
			zones: ready.zones,
			editing: editor.editing,
		});
		if (!check.ok) return check.errors;
		const editing = editor.editing;
		const done = await write(async () => {
			const saved =
				editing === null
					? await insertZone(
							client,
							{ tenantId: member.tenant_id, storeId: store.id },
							check.value,
						)
					: await updateZone(client, editing, check.value);
			return t("deliverySettings.saved", { name: saved.name });
		});
		if (done) setEditor(null);
		return {};
	};

	return (
		<div
			className="mx-auto flex max-w-3xl flex-col gap-4"
			data-testid="delivery-settings"
		>
			<Link
				to="/quan-ly/thuc-don"
				className={`${button.quiet} self-start`}
				data-testid="delivery-settings-back"
			>
				<BackIcon />
				{t("deliverySettings.back")}
			</Link>
			<PageTitle>{t("deliverySettings.title")}</PageTitle>
			<p className="text-body text-ink-muted">{t("deliverySettings.lead")}</p>
			{load.status === "failed" ? (
				<PlainNote tone="negative">{t("common.failed")}</PlainNote>
			) : load.status === "none" ? (
				<PlainNote testId="delivery-settings-none">
					{t("deliverySettings.none")}
				</PlainNote>
			) : null}
			{ready === null ? null : (
				<>
					<section
						className={`${card} flex flex-col gap-2 p-4`}
						data-testid="delivery-switch-card"
					>
						<label className="flex min-h-12 cursor-pointer items-center gap-3">
							<input
								type="checkbox"
								role="switch"
								className="size-7 shrink-0 accent-[var(--positive)]"
								checked={on}
								disabled={busy}
								aria-checked={on}
								onChange={toggleDelivery}
								data-testid="delivery-switch"
							/>
							<span className="text-lg font-extrabold">
								{t("deliverySettings.switch")}
							</span>
						</label>
						<p className="text-body" data-testid="delivery-switch-state">
							{t(
								on ? "deliverySettings.switchOn" : "deliverySettings.switchOff",
							)}
						</p>
					</section>
					{warnings.includes("noActiveZone") ? (
						<PlainNote tone="warning" testId="delivery-no-zone">
							{t("deliverySettings.noActiveZone")}
						</PlainNote>
					) : null}
					{warnings.includes("noCounterPayment") ? (
						<PlainNote tone="warning" testId="delivery-no-counter-payment">
							{t("deliverySettings.noCounterPayment")}
						</PlainNote>
					) : null}
					{message === null ? null : (
						<PlainNote tone="negative" testId="delivery-settings-message">
							{message}
						</PlainNote>
					)}
					<section
						className={`${card} flex flex-col gap-3 p-4`}
						aria-labelledby="delivery-zones-title"
						data-testid="delivery-zones"
					>
						<div className="flex flex-wrap items-center gap-3">
							<h2
								id="delivery-zones-title"
								className="min-w-0 flex-1 text-lg font-extrabold"
							>
								{t("deliverySettings.zones")}
							</h2>
							{editor === null ? (
								<button
									type="button"
									className={button.secondary}
									onClick={() => {
										setMessage(null);
										setEditor({
											editing: null,
											form: EMPTY_ZONE_FORM,
											errors: {},
										});
									}}
									data-testid="zone-add"
								>
									<PlusIcon />
									{t("deliverySettings.add")}
								</button>
							) : null}
						</div>
						{editor === null ? null : (
							<ZoneEditor
								key={editor.editing ?? "new"}
								editor={editor}
								busy={busy}
								onChange={(form, key) => {
									// a field changed since the last check: its refusal goes until the next save
									const { [key]: _changed, ...errors } = editor.errors;
									setEditor({ ...editor, form, errors });
								}}
								onSave={async (form) => {
									const errors = await saveZone(form);
									if (errors !== null && Object.keys(errors).length > 0)
										setEditor({ ...editor, form, errors });
									return errors;
								}}
								onCancel={() => setEditor(null)}
								title={
									editor.editing === null
										? t("deliverySettings.add")
										: t("deliverySettings.editTitle", {
												name:
													ready.zones.find((zone) => zone.id === editor.editing)
														?.name ?? "",
											})
								}
							/>
						)}
						{ready.zones.length === 0 ? (
							<PlainNote testId="zones-empty">
								{t("deliverySettings.zonesEmpty")}
							</PlainNote>
						) : (
							<ul className="flex flex-col gap-3">
								{ready.zones.map((zone) => (
									<ZoneRow
										key={zone.id}
										zone={zone}
										busy={busy}
										onEdit={() => {
											setMessage(null);
											setEditor({
												editing: zone.id,
												form: zoneFormOf(zone),
												errors: {},
											});
										}}
										onToggle={() => toggleZone(zone)}
									/>
								))}
							</ul>
						)}
					</section>
				</>
			)}
		</div>
	);
}

function ZoneRow({
	zone,
	busy,
	onEdit,
	onToggle,
}: {
	readonly zone: DeliveryZone;
	readonly busy: boolean;
	readonly onEdit: () => void;
	readonly onToggle: () => void;
}) {
	const { t } = useI18n();
	return (
		<li
			className={`flex flex-col gap-2 rounded-card-xl border-card p-3 ${zone.active ? "border-line" : "border-dashed border-line-strong bg-surface-sunken"}`}
			data-testid="zone-row"
			data-zone-id={zone.id}
			data-active={zone.active ? "true" : "false"}
		>
			<div className="flex flex-wrap items-center gap-2">
				<ScooterIcon />
				<h3
					className="min-w-0 flex-1 text-lg font-extrabold break-words"
					data-testid="zone-name"
				>
					{zone.name}
				</h3>
				<StatusPill
					tone={zone.active ? "positive" : "neutral"}
					testId="zone-state"
				>
					{t(
						zone.active
							? "deliverySettings.zoneOn"
							: "deliverySettings.zoneOff",
					)}
				</StatusPill>
			</div>
			<p
				className="text-sm break-words text-ink-muted"
				data-testid="zone-areas"
			>
				{zone.area_names.join(", ")}
			</p>
			<p className="text-body font-bold" data-testid="zone-terms">
				{zoneTerms(zone, t).join(" · ")}
			</p>
			<div className="flex flex-wrap gap-2">
				<button
					type="button"
					className={`${button.secondary} min-h-12 flex-1`}
					disabled={busy}
					onClick={onEdit}
					aria-label={t("deliverySettings.editAria", { name: zone.name })}
					data-testid="zone-edit"
				>
					{t("deliverySettings.edit")}
				</button>
				<button
					type="button"
					className={`${button.secondary} min-h-12 flex-1`}
					disabled={busy}
					onClick={onToggle}
					aria-label={t(
						zone.active
							? "deliverySettings.turnOffAria"
							: "deliverySettings.turnOnAria",
						{ name: zone.name },
					)}
					data-testid="zone-toggle"
				>
					{t(
						zone.active
							? "deliverySettings.turnOff"
							: "deliverySettings.turnOn",
					)}
				</button>
			</div>
		</li>
	);
}

/** What a field of the zone's form receives: its id, whether it is refused and what describes it. */
interface FieldProps {
	readonly id: string;
	readonly "aria-invalid": boolean;
	readonly "aria-describedby": string;
	readonly "data-testid": string;
}

/** The zone's form: each field labelled with its bounds beneath, each refusal in words under its field, the first focused. */
function ZoneEditor({
	editor,
	title,
	busy,
	onChange,
	onSave,
	onCancel,
}: {
	readonly editor: Editor;
	readonly title: string;
	readonly busy: boolean;
	readonly onChange: (form: ZoneForm, field: ZoneField) => void;
	readonly onSave: (form: ZoneForm) => Promise<Editor["errors"] | null>;
	readonly onCancel: () => void;
}) {
	const { t } = useI18n();
	const id = useId();
	const fields = useRef<
		Partial<Record<ZoneField, HTMLInputElement | HTMLTextAreaElement | null>>
	>({});
	const form = editor.form;
	const errors = editor.errors;
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		const refused = await onSave(form);
		if (refused === null) return;
		const first = ZONE_FIELDS.find((key) => refused[key] !== undefined);
		if (first !== undefined) fields.current[first]?.focus();
	};
	const describedBy = (key: ZoneField) =>
		errors[key] === undefined
			? `${id}-${key}-hint`
			: `${id}-${key}-hint ${id}-${key}-error`;
	const control = (
		key: ZoneField,
		label: string,
		hint: string,
		input: (props: FieldProps) => ReactNode,
	) => {
		const error = errors[key];
		return (
			<div className="flex min-w-0 flex-col gap-1">
				<label htmlFor={`${id}-${key}`} className="font-bold">
					{label}
				</label>
				{input({
					id: `${id}-${key}`,
					"aria-invalid": error !== undefined,
					"aria-describedby": describedBy(key),
					"data-testid": `zone-${key}`,
				})}
				<p id={`${id}-${key}-hint`} className="text-sm text-ink-muted">
					{hint}
				</p>
				{error === undefined ? null : (
					<p
						id={`${id}-${key}-error`}
						className="text-sm font-bold text-negative"
						data-testid={`zone-${key}-error`}
					>
						{t(
							error.key,
							error.params === undefined ? undefined : { ...error.params },
						)}
					</p>
				)}
			</div>
		);
	};
	const text =
		(key: Exclude<ZoneField, "areas">, numeric = false) =>
		(props: FieldProps) => (
			<input
				{...props}
				ref={(node) => {
					fields.current[key] = node;
				}}
				className={field}
				inputMode={numeric ? "numeric" : undefined}
				value={form[key]}
				onChange={(event) =>
					onChange({ ...form, [key]: event.target.value }, key)
				}
			/>
		);
	return (
		<form
			className="flex flex-col gap-3 rounded-card-xl border-card border-line-strong p-4"
			noValidate
			onSubmit={(event) => void submit(event)}
			aria-labelledby={`${id}-title`}
			data-testid="zone-form"
		>
			<h3 id={`${id}-title`} className="font-extrabold">
				{title}
			</h3>
			{control(
				"name",
				t("deliverySettings.name"),
				t("deliverySettings.nameHint"),
				text("name"),
			)}
			{control(
				"areas",
				t("deliverySettings.areas"),
				t("deliverySettings.areasHint"),
				(props) => (
					<textarea
						{...props}
						ref={(node) => {
							fields.current.areas = node;
						}}
						className={`${field} min-h-28 py-2`}
						rows={4}
						value={form.areas}
						onChange={(event) =>
							onChange({ ...form, areas: event.target.value }, "areas")
						}
					/>
				),
			)}
			<div className="grid gap-3 sm:grid-cols-2">
				{control(
					"fee",
					t("deliverySettings.fee"),
					t("deliverySettings.feeHint"),
					text("fee", true),
				)}
				{control(
					"freeFrom",
					t("deliverySettings.freeFrom"),
					t("deliverySettings.freeFromHint"),
					text("freeFrom", true),
				)}
				{control(
					"minOrder",
					t("deliverySettings.minOrder"),
					t("deliverySettings.minOrderHint"),
					text("minOrder", true),
				)}
				{control(
					"eta",
					t("deliverySettings.eta"),
					t("deliverySettings.etaHint"),
					text("eta", true),
				)}
			</div>
			<div className="flex flex-wrap gap-2">
				<button
					type="submit"
					className={`${button.primary} flex-1`}
					disabled={busy}
					data-testid="zone-save"
				>
					{t("deliverySettings.save")}
				</button>
				<button
					type="button"
					className={`${button.secondary} flex-1`}
					disabled={busy}
					onClick={onCancel}
					data-testid="zone-cancel"
				>
					{t("deliverySettings.cancel")}
				</button>
			</div>
		</form>
	);
}
