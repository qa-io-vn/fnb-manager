import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { Button } from "../../components/ui/button";
import { type MessageKey, type Translate, useT } from "../../i18n";
import type { Formatters } from "../../lib/format";
import { useFormatters } from "../../state/formatters";
import { useReadyTenantScope } from "../../state/tenant-scope";
import { AuditLine } from "../forms/audit-line";
import { controlClass, Field } from "../forms/field";
import { SaveBar } from "../forms/save-bar";
import { settingsQueryKey, useStoreCustomerInfo } from "../queries";
import type {
	SettingsSource,
	StoreCustomerInfo,
	StoreCustomerInfoChange,
	StoreProfile,
} from "../source";
import { useSettingsAccess } from "../use-settings-access";
import { useSettingsMutation } from "../use-settings-mutation";
import {
	CUSTOMER_INFO_MAX,
	type CustomerInfoDraft,
	type CustomerInfoField,
	type CustomerInfoIssue,
	customerInfoDraftOf,
	readCustomerInfoDraft,
	refusedField,
} from "./customer-info";
import {
	type ProfileOutcome,
	profileOutcomeOf,
	profileStatusOf,
} from "./profile-outcome";

// "Thông tin cho khách trong ứng dụng" under each store of Cài đặt → Cửa hàng (C08, ADR-076): the phone, the Wi-Fi and
// the seller's information customers read on Tôi in the Mini App, through the same two functions the counter's
// Quản lý → Cửa hàng uses, so both edit the same data. Only owners and managers of the store read it (the database
// refuses everyone else), so for anyone else the section is not there at all: no request, no password.

const ISSUE_KEYS: Readonly<Record<CustomerInfoIssue, MessageKey>> = {
	phone: "settings.store.customer.issue.phone",
	tooLong: "settings.store.customer.issue.tooLong",
	controlChars: "settings.store.customer.issue.controlChars",
	registration: "settings.store.customer.issue.registration",
	needsName: "settings.store.customer.issue.needsName",
};

const LABEL_KEYS: Readonly<Record<CustomerInfoField, MessageKey>> = {
	contactPhone: "settings.store.customer.phone.label",
	wifiName: "settings.store.customer.wifiName.label",
	wifiPassword: "settings.store.customer.wifiPassword.label",
	sellerName: "settings.store.customer.seller.label",
	sellerRegistrationNo: "settings.store.customer.registration.label",
	sellerAddress: "settings.store.customer.address.label",
};

const HINT_KEYS: Readonly<Record<CustomerInfoField, MessageKey>> = {
	contactPhone: "settings.store.customer.phone.hint",
	wifiName: "settings.store.customer.wifiName.hint",
	wifiPassword: "settings.store.customer.wifiPassword.hint",
	sellerName: "settings.store.customer.seller.hint",
	sellerRegistrationNo: "settings.store.customer.registration.hint",
	sellerAddress: "settings.store.customer.address.hint",
};

const TEST_IDS: Readonly<Record<CustomerInfoField, string>> = {
	contactPhone: "store-customer-phone",
	wifiName: "store-customer-wifi-name",
	wifiPassword: "store-customer-wifi-password",
	sellerName: "store-customer-seller-name",
	sellerRegistrationNo: "store-customer-registration",
	sellerAddress: "store-customer-address",
};

export function customerInfoIssueText(
	t: Translate,
	field: CustomerInfoField,
	issue: CustomerInfoIssue | undefined,
): string | null {
	if (issue === undefined) return null;
	return t(ISSUE_KEYS[issue], { max: CUSTOMER_INFO_MAX[field] });
}

export interface StoreCustomerInfoFormProps {
	readonly storeId: string;
	readonly storeName: string;
	readonly info: StoreCustomerInfo;
	readonly formatters: Formatters;
	readonly timeZone: string;
	readonly saving: boolean;
	readonly outcome: ProfileOutcome;
	readonly onSave: (change: StoreCustomerInfoChange) => void;
	readonly onEdit: () => void;
}

export function StoreCustomerInfoForm({
	storeId,
	storeName,
	info,
	formatters,
	timeZone,
	saving,
	outcome,
	onSave,
	onEdit,
}: StoreCustomerInfoFormProps) {
	const t = useT();
	const id = `store-customer-${storeId.replace(/[^A-Za-z0-9_-]/g, "-")}`;
	const saved = useMemo(() => customerInfoDraftOf(info), [info]);
	const savedKey = JSON.stringify(saved);
	const [syncedKey, setSyncedKey] = useState(savedKey);
	const [draft, setDraft] = useState<CustomerInfoDraft>(saved);
	if (syncedKey !== savedKey) {
		setSyncedKey(savedKey);
		setDraft(saved);
	}
	const reading = readCustomerInfoDraft(info, draft);
	const refused =
		outcome.kind === "refused" ? refusedField(outcome.constraint) : null;
	const edit = (field: CustomerInfoField, text: string) => {
		if (saving) return;
		setDraft({ ...draft, [field]: text });
		onEdit();
	};
	const errorOf = (field: CustomerInfoField): string | null =>
		customerInfoIssueText(t, field, reading.issues[field]) ??
		(refused === field && reading.changed.includes(field)
			? t("settings.store.customer.issue.refused")
			: null);
	const input = (field: CustomerInfoField, type: "text" | "tel" = "text") => (
		<Field
			id={`${id}-${field}`}
			label={t(LABEL_KEYS[field])}
			hint={t(HINT_KEYS[field])}
			error={errorOf(field)}
		>
			{(control) => (
				<input
					{...control}
					type={type}
					inputMode={type === "tel" ? "tel" : undefined}
					autoComplete="off"
					spellCheck={false}
					value={draft[field]}
					onChange={(event) => edit(field, event.target.value)}
					className={controlClass}
					data-testid={TEST_IDS[field]}
				/>
			)}
		</Field>
	);
	const group = (legend: MessageKey, children: ReactNode) => (
		<fieldset className="min-w-0 space-y-3">
			<legend className="text-sm font-semibold">{t(legend)}</legend>
			<div className="grid gap-4 sm:grid-cols-2">{children}</div>
		</fieldset>
	);
	return (
		<section
			aria-labelledby={`${id}-title`}
			className="min-w-0 space-y-4 rounded-xl border border-line bg-surface-raised p-4"
			data-testid="store-customer-info"
			data-store={storeId}
		>
			<h4 id={`${id}-title`} className="font-semibold">
				{t("settings.store.customer.title")}
			</h4>
			<p className="text-sm text-ink-muted">
				{t("settings.store.customer.intro")}
			</p>
			<div className="grid gap-4 sm:grid-cols-2">
				{input("contactPhone", "tel")}
			</div>
			{group(
				"settings.store.customer.wifiTitle",
				<>
					{input("wifiName")}
					{input("wifiPassword")}
				</>,
			)}
			{group(
				"settings.store.customer.sellerTitle",
				<>
					{input("sellerName")}
					{input("sellerRegistrationNo")}
					<div className="sm:col-span-2">{input("sellerAddress")}</div>
				</>,
			)}
			<AuditLine
				entry={
					info.updatedAt === null
						? null
						: { changedAt: info.updatedAt, author: { kind: "unknown" } }
				}
				formatters={formatters}
				timeZone={timeZone}
			/>
			<SaveBar
				label={t("settings.store.customer.saveBar", { store: storeName })}
				pendingCount={reading.changed.length}
				canSave={reading.changes !== null}
				saving={saving}
				onSave={() => {
					if (reading.changes !== null) onSave(reading.changes);
				}}
				onCancel={() => {
					setDraft(saved);
					onEdit();
				}}
				status={profileStatusOf(
					t,
					outcome,
					reading.changed.length,
					Object.keys(reading.issues).length > 0,
				)}
			/>
		</section>
	);
}

interface InfoWrite {
	readonly storeId: string;
	readonly change: StoreCustomerInfoChange;
}

/** The section of one store: nothing for a caller who may not read it, else the form on the saved information. */
export function StoreCustomerInfoSection({
	profile,
}: {
	readonly profile: StoreProfile;
}) {
	const t = useT();
	const { tenant } = useReadyTenantScope();
	const formatters = useFormatters(tenant);
	const access = useSettingsAccess("storeCustomerInfo", profile.storeId);
	const info = useStoreCustomerInfo(profile.storeId, access.canWrite);
	const queryClient = useQueryClient();
	const write = useCallback(
		async (source: SettingsSource, tenantId: string, args: InfoWrite) => {
			const saved = await source.updateStoreCustomerInfo(
				tenantId,
				args.storeId,
				args.change,
			);
			queryClient.setQueryData<StoreCustomerInfo>(
				settingsQueryKey(
					source.kind,
					tenantId,
					"storeCustomerInfo",
					args.storeId,
				),
				saved,
			);
		},
		[queryClient],
	);
	const mutation = useSettingsMutation(write);
	if (!access.canWrite) return null;
	if (info.data === undefined) {
		return info.status === "error" ? (
			<div
				role="alert"
				className="space-y-2"
				data-testid="store-customer-info-load-failed"
			>
				<p>{t("settings.store.customer.loadFailed")}</p>
				<Button
					tone="secondary"
					size="compact"
					onClick={() => void info.refetch()}
				>
					{t("app.retry")}
				</Button>
			</div>
		) : (
			<p role="status">{t("app.loading")}</p>
		);
	}
	const outcome = profileOutcomeOf(mutation);
	return (
		<StoreCustomerInfoForm
			storeId={profile.storeId}
			storeName={profile.name}
			info={info.data}
			formatters={formatters}
			timeZone={profile.timeZone}
			saving={mutation.saving}
			outcome={outcome}
			onSave={(change) =>
				void mutation.save({ storeId: profile.storeId, change })
			}
			onEdit={() => {
				if (outcome.kind !== "idle" && !mutation.saving) mutation.reset();
			}}
		/>
	);
}
